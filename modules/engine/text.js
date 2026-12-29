// Text helpers shared by the engine and the world trackers. Pure (tested in Node).

/**
 * What an AI meant by a value that should be text: a string or number as is, an object by its
 * name ({"name": "Mossie"}), a list joined with commas. Anything else is empty.
 */
export function textOf(value) {
    if (value === null || value === undefined || typeof value === 'boolean') return '';
    if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join(', ');
    if (typeof value === 'object') return textOf(value.name ?? value.text ?? value.label ?? '');
    if (typeof value === 'number' && !Number.isFinite(value)) return '';
    return String(value);
}

/**
 * A key for comparing names: any case, Latin accents ignored ("Zoë" = "zoe"), spaces and
 * punctuation dropped. Letters of every script count, so "Слизь" and "アリ" have keys too.
 */
export function nameKey(value) {
    return textOf(value).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
}

// Unlike a search alias, a storage key must preserve accents, punctuation,
// decimal points and symbols. Canonically equivalent Unicode still matches.
export const identityKey = (value) => textOf(value).normalize('NFC').trim().toLowerCase();

export function exactMatches(list, name) {
    const key = identityKey(name);
    if (!key) return [];
    return list.filter((entry) => identityKey(entry.name) === key);
}

// Roster queries can use a loose spelling only if there is no exact match.
export function rosterMatches(list, name) {
    const exact = exactMatches(list, name);
    if (exact.length) return exact;
    const alias = nameKey(name);
    return alias ? list.filter((entry) => nameKey(entry.name) === alias) : [];
}

/** Scripts written without spaces between words, where names can't be found by word edges. */
export const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

// A numeric suffix is a spawn label only after a separator or in a script
// commonly written without spaces. Preserve IDs such as K-9 and C3.
export function numberedRole(name) {
    if (typeof name !== 'string') return false;
    return /(?:\s|#|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}])\p{Nd}+$/u.test(name);
}

/** Only explicit author questions pause play. Unclear actions stay in play. */
export function isOutOfCharacter(message) {
    return Boolean(message?.is_user && /^\s*(?:\[ooc\]|(?:\[|\({1,2})?\s*ooc\s*:)/i.test(message.mes));
}

/** True when player input includes a non-OOC parenthetical stage direction like "(skip to nightfall)". */
export function hasParentheticalDirection(text) {
    const raw = typeof text === 'string' ? text : textOf(text);
    if (!raw || isOutOfCharacter({ is_user: true, mes: raw })) return false;
    return /\([^()\r\n]{2,}\)/.test(raw);
}

/**
 * A story message you (or a memory / summary extension) hid with SillyTavern's /hide or the
 * eye button. Hiding only sets `is_system`, so the AI stops seeing it, but it is still part of
 * the game: its HP changes, items and fights count. Real system messages (/sys narration,
 * /comment, tool calls, SillyTavern's own notices) carry a type or come from "SillyTavern System".
 */
export function isHiddenMessage(message) {
    return Boolean(message?.is_system)
        && !message.extra?.type
        && !message.extra?.tool_invocations
        && message.name !== 'SillyTavern System';
}

/** A real system message: not part of the story (a hidden story message is not one). */
export function isSystemMessage(message) {
    return Boolean(message?.is_system) && !isHiddenMessage(message);
}

// Hidden story turns count. Narrator notes, tool messages and comments do not own replies.
export function storyIndex(chat, index) {
    while (index >= 0 && (!chat[index] || isSystemMessage(chat[index]))) index--;
    return index;
}
