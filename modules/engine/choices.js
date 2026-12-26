// Finds the numbered choices a story reply ends with ("What will you do? 1. Swim... 5. Drink the
// whole pool."), so the HUD can offer them as buttons. Only a list at the very end of the reply
// counts, numbered 1, 2, 3... without gaps, from 2 to 9 choices, on separate lines or one line.

import { isSystemMessage } from './text.js';

const MAX_CHOICE = 280;
const TAIL = 3000;

export function lastAiReplyBefore(chat, upTo) {
    for (let i = Math.min(upTo, chat.length - 1); i >= 0; i--) {
        const msg = chat[i];
        if (!msg || isSystemMessage(msg)) continue;
        return msg.is_user ? '' : msg.mes ?? '';
    }
    return '';
}

function clean(text) {
    return String(text)
        .replace(/\*\*|__|`/g, '')
        .replace(/^[*_\s]+|[*_\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

const MAX_FOOTER_LINES = 2;
const MAX_FOOTER_LINE = 80;

/** A line or two after the list that the choices can still end the reply above. */
function isFooter(lines, before) {
    if (lines.length > MAX_FOOTER_LINES || lines.some((line) => line.length > MAX_FOOTER_LINE)) return false;
    // What comes right before "1.": a question, possibly in italics or quotes ("*What will you do?*").
    return /\?[*_"'”’)\]]*$/.test(before.trimEnd());
}

/**
 * @param {string} message the reply's text
 * @returns {string[]} the choices, or [] when the reply doesn't end with a numbered list
 */
export function findChoices(message) {
    if (typeof message !== 'string' || !message) return [];
    // Hidden sheets and engine tags are HTML comments; [PLAN], <details>, WBU trackers, and SVG are markup.
    const text = message
        .replace(/<!--[\s\S]*?(-->|$)/g, '')
        .replace(/\[PLAN\][\s\S]*?\[\/PLAN\]/gi, '')
        .replace(/<(details|svt|trk|bst|svg)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\r/g, '')
        .trimEnd();
    const list = choiceList(text);
    return list?.items ?? [];
}

/**
 * If the player typed a bare choice number ("3", "3.", "#3", "[3]"), resolves it against the
 * previous AI reply's choice menu (or an already-extracted choices array).
 * @returns {{number: number, text: string, total: number, unchosen: number[]}|null}
 */
export function resolveSelectedChoice(playerMessage, lastAiMessageOrChoices) {
    const match = /^\s*(?:#|choice\s+|option\s+)?\[?([1-9])\]?[.)]?\s*$/i.exec(String(playerMessage ?? ''));
    if (!match) return null;
    const number = Number(match[1]);
    const list = Array.isArray(lastAiMessageOrChoices)
        ? lastAiMessageOrChoices
        : findChoices(String(lastAiMessageOrChoices ?? ''));
    if (!list.length || number < 1 || number > list.length) return null;
    const unchosen = [];
    for (let i = 1; i <= list.length; i++) {
        if (i !== number) unchosen.push(i);
    }
    return { number, text: list[number - 1], total: list.length, unchosen };
}

/** Split only a suggestion menu from visible GM text. A numbered list alone might be story facts. */
export function splitStoryChoices(text) {
    if (!/what will you do\?/i.test(text)) return null;
    const list = choiceList(text);
    if (!list) return null;
    const before = text.slice(0, list.start);
    const question = /(?:^|\s)[*_"'“‘]*what will you do\?[*_"'”’]*\s*$/i.exec(before);
    if (!question) return null;
    // A chapter heading or countdown below the menu is still part of the scene.
    const story = [before.slice(0, question.index).trimEnd(), text.slice(list.end).trimStart()].filter(Boolean).join('\n\n');
    return { story, items: list.items };
}

/** Positions refer to the original visible text, even for replies longer than the search window. */
function choiceList(visible) {
    const offset = Math.max(0, visible.length - TAIL);
    const text = visible.slice(offset);

    // Every "N." / "N)" marker that starts a line or follows a space (optionally in bold).
    const markers = [...text.matchAll(/(^|[\s(])(?:\*\*)?([1-9])(?:\*\*)?[.)](?:\*\*)?[ \t]+(?=\S)/gm)].map((match) => ({
        n: Number(match[2]),
        start: match.index + match[1].length,
        body: match.index + match[0].length,
    }));
    // Walk back from the last "1." that begins an unbroken 1, 2, 3... run reaching the end.
    for (let i = markers.length - 1; i >= 0; i--) {
        if (markers[i].n !== 1) continue;
        const run = [markers[i]];
        for (let j = i + 1; j < markers.length && markers[j].n === run.length + 1; j++) run.push(markers[j]);
        if (run.length < 2) continue;
        const items = run.map((marker, k) => text.slice(marker.body, k + 1 < run.length ? run[k + 1].start : text.length));
        // The last choice is its own line. After it, only a short footer may follow (a countdown or
        // a chapter line, such as "180 Days to New Parallax"), and only when the list answers a
        // question ("What will you do?"); anything longer means the list isn't the reply's end.
        const lastLines = items[items.length - 1].split('\n');
        const footer = lastLines.slice(1).map((line) => line.trim()).filter(Boolean);
        if (footer.length && !isFooter(footer, text.slice(0, run[0].start))) continue;
        items[items.length - 1] = lastLines[0];
        // A choice spread over several paragraphs isn't a choice list.
        if (items.some((item) => /\n\s*\n/.test(item.trim()))) continue;
        // Markers in later lines that aren't part of the run (a "7." after "3.") mean it's not one list.
        if (markers.slice(i + run.length).length) continue;
        // A list on one line ("What will you do? 1. Swim 2. Dive") must follow a question or a
        // colon, and each choice must be one sentence; otherwise it's likely narration.
        const inline = run.some((marker) => marker.start > 0 && text[marker.start - 1] !== '\n');
        if (inline) {
            const lineStart = text.lastIndexOf('\n', run[0].start - 1) + 1;
            const lead = text.slice(lineStart, run[0].start);
            if (lead.trim() && !/[?:][*_]*\s*$/.test(lead)) continue;
            if (items.some((item) => /[.!?]["'”’)]?\s+["'“‘(]?[A-Z]/.test(item.trim()))) continue;
        }
        const choices = items.map(clean).filter(Boolean);
        if (choices.length !== run.length) continue;
        if (choices.some((choice) => choice.length > MAX_CHOICE)) continue;
        return { items: choices, start: offset + run[0].start, end: offset + run.at(-1).body + lastLines[0].length };
    }
    return null;
}
