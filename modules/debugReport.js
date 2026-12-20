// Builds the "Copy debug info" text. Pure (no SillyTavern imports) so it can be tested in Node.
// It never holds story text or secrets: settings are redacted, and of the messages only the
// engine tags and what the engine made of them are kept.

const SECRET_KEY = /key|token|secret|passw|auth|cookie|proxy/i;
const MAX_STRING = 160;
const MAX_LIST = 12;

/** A copy of the settings fit to paste in public: secrets out, long strings and lists cut. */
export function redactSettings(value, depth = 0) {
    if (depth > 6) return '[…]';
    if (typeof value === 'string') {
        if (value.startsWith('data:')) return `[data, ${value.length} chars]`;
        return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}… [${value.length} chars]` : value;
    }
    if (Array.isArray(value)) {
        const shown = value.slice(0, MAX_LIST).map((item) => redactSettings(item, depth + 1));
        if (value.length > MAX_LIST) shown.push(`[+${value.length - MAX_LIST} more]`);
        return shown;
    }
    if (value && typeof value === 'object') {
        const out = {};
        for (const [key, item] of Object.entries(value)) out[key] = SECRET_KEY.test(key) ? '[hidden]' : redactSettings(item, depth + 1);
        return out;
    }
    return value;
}

function clip(text, max) {
    const value = String(text ?? '').replace(/\s+/g, ' ').trim();
    return value.length > max ? `${value.slice(0, max)}…` : value;
}

const ICON = { ok: '✔', warn: '⚠', info: 'ℹ' };

/**
 * @param {object} data everything gathered from the live page (see debugInfo.js)
 * @returns {string} a plain-text report in a code block, ready to paste in an issue
 */
export function buildDebugReport(data = {}) {
    const lines = [];
    const add = (...more) => lines.push(...more);
    const section = (title) => add('', `## ${title}`);

    add('Momentum Companion debug report');
    add(`Made: ${data.at ?? new Date().toISOString()}`);
    add(`Extension: ${data.extVersion ?? '?'} · ${data.stVersion ?? 'SillyTavern ?'}`);
    add(`API: ${data.mainApi ?? '?'}${data.source ? ` / ${data.source}` : ''}${data.model ? ` · model ${data.model}` : ''}`);
    add(`Preset: ${data.preset || '?'}${data.squash === undefined ? '' : ` · squash system messages ${data.squash ? 'on' : 'off'}`}`);
    add(`Chat: ${data.chatLength ?? 0} message${data.chatLength === 1 ? '' : 's'} (${data.hiddenCount ?? 0} hidden)${data.carried ? ' · carried over from an earlier chat' : ''}${data.group ? ' · group chat' : ''}`);

    section('Setup check');
    const check = Array.isArray(data.check) ? data.check : [];
    if (!check.length) add('(not run)');
    for (const item of check) add(`${ICON[item.level] ?? '-'} ${item.text}`);

    section('Engine');
    const engine = data.engine;
    if (!engine) {
        add('Off.');
    } else {
        add(`In use: ${engine.usesEngine ? 'yes' : 'no'} · ${engine.combat ? `in a fight (${engine.combat})` : 'no fight'}${engine.gameOver ? ' · GAME OVER' : ''}`);
        add(`Rules sent: ${engine.phases?.length ? engine.phases.join(', ') : 'all (trimming off, or the preset has no rule markers)'}`);
        add('State the AI is told:');
        add(...String(engine.prompt ?? '').split('\n').map((line) => `  ${line}`));
    }

    section('World Trackers');
    const world = data.world;
    add(world ? `NPCs ${world.npcs}${world.majors !== undefined ? ` (${world.majors} major)` : ''} · places ${world.locations} · news ${world.news} · scene ${world.scene ? 'yes' : 'no'}` : 'Off.');

    section('Last AI replies (engine tags only, no story text)');
    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (!messages.length) add('(none)');
    for (const message of messages) {
        add(`#${message.index}${message.swipe ? ` (swipe ${message.swipe})` : ''} · ${message.length ?? 0} chars${message.choices ? ` · ${message.choices} story choices` : ''}`);
        if (!message.tags?.length) add('  tags: none');
        for (const tag of message.tags ?? []) add(`  tag: ${clip(tag, 400)}`);
        for (const event of message.events ?? []) add(`  → ${clip(event.text, 200)}${event.detail ? ` [${clip(event.detail, 200)}]` : ''}`);
    }

    section('Settings');
    add(JSON.stringify(redactSettings(data.settings ?? {}), null, 1));

    return ['```', ...lines, '```'].join('\n');
}
