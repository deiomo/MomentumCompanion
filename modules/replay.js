// Shared by combat and World Trackers. SillyTavern edits messages and their extras in
// place, so neither the chat length nor message identity is enough to reuse a replay.
import { isSystemMessage } from './engine/text.js';

function role(message) {
    if (!message) return 'missing';
    if (isSystemMessage(message)) return message.is_user ? 'system-user' : 'system';
    return message.is_user ? 'user' : 'assistant';
}

/**
 * With a cache, keep one read-only result and one checkpoint just before the newest
 * turn. An append, swipe or change to that turn can resume there. An older change or
 * different settings rebuilds from scratch. Metadata keys cover only what apply reads.
 * Without a cache, replay directly (also the reference implementation for tests).
 */
export function replayMessages(chat, last, { cache, settings, metadata, create, apply, copy = structuredClone, finish = (value) => value }) {
    const length = Math.max(0, last + 1);
    if (!cache) {
        const value = create();
        for (let i = 0; i < length; i++) apply(value, chat[i], i);
        return finish(value);
    }

    const key = JSON.stringify(settings);
    const previous = cache.current?.chat === chat && cache.current.key === key ? cache.current : null;
    let same = 0;
    if (previous) {
        const limit = Math.min(length, previous.inputs.length);
        while (same < limit) {
            const message = chat[same];
            const saved = previous.inputs[same];
            if (saved.text !== message?.mes || saved.role !== role(message) || saved.extra !== metadata(message, same)) break;
            same++;
        }
        if (same === length && same === previous.inputs.length) return previous.result;
    }

    const inputs = previous ? previous.inputs.slice(0, same) : [];
    for (let i = same; i < length; i++) {
        const message = chat[i];
        inputs.push({ text: message?.mes, role: role(message), extra: metadata(message, i) });
    }
    const resume = previous && same >= previous.count;
    const checkpoint = resume ? previous.checkpoint : create();
    let count = resume ? previous.count : 0;
    // Invalidate before advancing the checkpoint in case a malformed message throws.
    cache.current = null;
    for (; count < length - 2; count++) apply(checkpoint, chat[count], count);
    const value = copy(checkpoint);
    for (let i = count; i < length; i++) apply(value, chat[i], i);
    const result = finish(value);
    cache.current = { chat, key, inputs, count, checkpoint, result };
    return result;
}
