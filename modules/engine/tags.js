// Shared parsing for combat and tracker replay. Neither replay owns the input format.
import { eventText, GAME_OVER } from './eventText.js';
import { splitStoryChoices } from './choices.js';

export const TAG_NAMES = [
    'ENCOUNTER',
    'OPTIONS',
    'FIGHT',
    'SHOOT',
    'SKILL',
    'ITEM',
    'SURRENDER',
    'YIELD',
    'FLEE',
    'GUARD',
    'SKIP',
    'TALK',
    'ACT',
    'ATTACK',
    'DEFEND',
    'END',
    'STATUS',
    'GIVE',
    'TAKE',
    'GOLD',
    'TRADE',
    'SHOP',
    'JOIN',
    'RENAME',
    'LEAVE',
    'SETUP',
    'CLOTHING',
    'EQUIP',
    'UNEQUIP',
    'ENV',
    'SCENE',
    'REST',
    'POS',
    'SPOT',
    'EVADE',
];

const COMMENT_TAG = /<!--\s*RPG_[A-Z_]+\b[\s\S]*?-->/g;
const UNCLOSED_COMMENT_TAG = /<!--\s*RPG_[A-Z_]+\b(?:(?!-->)[\s\S])*$/;
const ZERO_ARG_TAGS = new Set(['SKIP', 'TALK', 'ACT', 'FLEE', 'YIELD', 'GUARD', 'REST', 'END', 'SPOT', 'EVADE']);
const LINE_TAG =
    /^[ \t]*(?:[-*•][ \t]+)?(?:\*{1,2}|`+)?(\[)?RPG_([A-Z_]+)\b(?:[ \t]*:?[ \t]*(\{[^\r\n]*\}))?[ \t]*(\])?(?:\*{1,2}|`+)?[ \t]*$/gm;

export const THINK_BLOCK = /<think(?:ing)?\b[^>]*>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi;
const MOM_TAG_PREFIX = new RegExp(`\\bMOM_(?=(?:${TAG_NAMES.join('|')})\\b)`, 'g');


// ---------- parsing ----------

function extractFirstObject(text) {
    const start = text.indexOf('{');
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (c === '\\') escaped = true;
            else if (c === '"') inString = false;
            continue;
        }
        if (c === '"') inString = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
    }
    return null;
}

function prevNonSpace(str, index) {
    for (let j = index - 1; j >= 0; j--) {
        if (!/\s/.test(str[j])) return str[j];
    }
    return '';
}

function nextNonSpace(str, index) {
    for (let j = index + 1; j < str.length; j++) {
        if (!/\s/.test(str[j])) return str[j];
    }
    return '';
}

/** Converts single-quoted JSON strings into double-quoted strings without breaking apostrophes in unquoted words. */
function convertSingleQuotedStrings(input) {
    let out = '';
    let quote = null;
    let escaped = false;
    for (let i = 0; i < input.length; i++) {
        const c = input[i];
        if (quote === '"') {
            out += c;
            if (escaped) escaped = false;
            else if (c === '\\') escaped = true;
            else if (c === '"') quote = null;
            continue;
        }
        if (quote === "'") {
            if (escaped) {
                escaped = false;
                out += c === "'" ? "'" : c === '"' ? '\\"' : '\\' + c;
            } else if (c === '\\') {
                escaped = true;
            } else if (c === "'") {
                const next = nextNonSpace(input, i);
                // Closing quote of a JSON key or value sits right before :, ,, }, ], or end-of-input.
                if (!next || /^[:,}\]]$/.test(next)) {
                    out += '"';
                    quote = null;
                } else {
                    out += "'";
                }
            } else if (c === '"') {
                out += '\\"';
            } else {
                out += c;
            }
            continue;
        }
        if (c === '"') {
            quote = '"';
            out += c;
        } else if (c === "'") {
            const prev = prevNonSpace(input, i);
            if (!prev || /^[{[:,]$/.test(prev)) {
                quote = "'";
                out += '"';
            } else {
                out += c;
            }
        } else {
            out += c;
        }
    }
    if (quote === "'") out += '"';
    return out;
}

const JSON_NUMBER_RE = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function quoteBareToken(raw) {
    const trimmed = raw.trim();
    if (!trimmed || /^(?:true|false|null)$/i.test(trimmed) || JSON_NUMBER_RE.test(trimmed)) return raw;
    return raw.replace(trimmed, `"${trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
}

/** Repairs small-model pseudo-JSON: single quotes, unquoted keys/values, +numbers, True/False/None, and cut-off '}'. */
function repairLooseJson(raw) {
    const start = raw.indexOf('{');
    if (start < 0) return '';
    let s = convertSingleQuotedStrings(raw.slice(start));
    // Split into alternating [outsideDoubleQuotes, insideDoubleQuotes, ...] segments.
    const parts = [];
    let cur = '';
    let inStr = false;
    let esc = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            cur += c;
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') {
                parts.push({ str: true, text: cur });
                cur = '';
                inStr = false;
            }
        } else if (c === '"') {
            if (cur) parts.push({ str: false, text: cur });
            cur = '"';
            inStr = true;
        } else {
            cur += c;
        }
    }
    if (cur) parts.push({ str: inStr, text: cur });

    let joined = parts
        .map((p) => {
            if (p.str) return p.text;
            return p.text
                .replace(/\bTrue\b/g, 'true')
                .replace(/\bFalse\b/g, 'false')
                .replace(/\bNone\b/g, 'null')
                .replace(/([:,\[][\s]*)\+(\d)/g, '$1$2')
                .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_-]*)(\s*:)/g, '$1"$2"$3');
        })
        .join('');

    // Re-scan outside quotes to wrap bareword scalar/array values (e.g. {target: Goblin Scout, resist: [BURNING, POISONED]}).
    const parts2 = [];
    cur = '';
    inStr = false;
    esc = false;
    for (let i = 0; i < joined.length; i++) {
        const c = joined[i];
        if (inStr) {
            cur += c;
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') {
                parts2.push({ str: true, text: cur });
                cur = '';
                inStr = false;
            }
        } else if (c === '"') {
            if (cur) parts2.push({ str: false, text: cur });
            cur = '"';
            inStr = true;
        } else {
            cur += c;
        }
    }
    if (cur) parts2.push({ str: inStr, text: cur });

    joined = parts2
        .map((p) => {
            if (p.str) return p.text;
            return p.text
                .replace(/(:\s*)([^\s"{}\[\],][^"{}\[\],]*)(?=[,}\]]|$)/g, (_m, pre, val) => pre + quoteBareToken(val))
                .replace(/(\[\s*)([^\s"{}\[\]][^"{}\[\]]*)(\])/g, (_m, open, inner, close) => {
                    const fixed = inner
                        .split(',')
                        .map((tok) => (tok.trim() ? quoteBareToken(tok) : tok))
                        .join(',');
                    return open + fixed + close;
                })
                .replace(/,\s*([}\]])/g, '$1');
        })
        .join('');

    return joined;
}

function parseJsonLoose(body) {
    const text = String(body ?? '')
        .trim()
        .replace(/^```(?:json|js|html)?\s*/i, '')
        .replace(/```$/, '')
        .trim();
    if (!text) return {};
    const cleaned = text
        .replace(/[“”]/g, '"')
        .replace(/[‘’]/g, "'")
        .replace(/,\s*([}\]])/g, '$1');
    const attempts = [text, cleaned];
    const extracted = extractFirstObject(cleaned);
    if (extracted && extracted !== cleaned) attempts.push(extracted);
    const repaired = repairLooseJson(cleaned);
    if (repaired) {
        attempts.push(repaired);
        const repExtracted = extractFirstObject(repaired);
        if (repExtracted && repExtracted !== repaired) attempts.push(repExtracted);
        if (repaired.includes(':') && !repExtracted) attempts.push(repaired.replace(/,\s*$/, '') + '}');
    }
    for (const attempt of attempts) {
        try {
            const value = JSON.parse(attempt);
            if (value && typeof value === 'object' && !Array.isArray(value)) return value;
        } catch {
            /* try the next form */
        }
    }
    return null;
}

const INNER_TAG = /RPG_([A-Z_]+)\b/g;

/** Splits one HTML comment that may hold several tags, ignoring tag words inside JSON strings. */
function readComment(body, offset, raw, found) {
    const starts = [];
    let quote = null;
    let escaped = false;
    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (quote) {
            if (escaped) escaped = false;
            else if (c === '\\') escaped = true;
            else if (quote === '"' && (c === '"' || c === '”')) quote = null;
            else if (quote === "'" && (c === "'" || c === '’')) quote = null;
            continue;
        }
        if (c === '"' || c === '“' || c === '”') {
            quote = '"';
            continue;
        }
        if (c === "'") {
            const prev = prevNonSpace(body, i);
            if (!prev || /^[{[:,]$/.test(prev)) {
                quote = "'";
                continue;
            }
        }
        if (c === 'R' && body.startsWith('RPG_', i) && (i === 0 || !/[A-Za-z0-9_]/.test(body[i - 1]))) {
            INNER_TAG.lastIndex = i;
            const match = INNER_TAG.exec(body);
            if (match && match.index === i) {
                const name = match[1].toUpperCase();
                if (TAG_NAMES.includes(name)) {
                    starts.push({ at: i, name, len: match[0].length });
                    i += match[0].length - 1;
                }
            }
        }
    }
    starts.forEach((start, i) => {
        const end = i + 1 < starts.length ? starts[i + 1].at : body.length;
        const json = body.slice(start.at + start.len, end);
        found.push({
            name: start.name,
            data: parseJsonLoose(json),
            at: offset + start.at,
            raw: starts.length > 1 ? `RPG_${start.name}${json}`.trim() : raw,
        });
    });
}

function extractTagsFromSource(source) {
    const found = [];
    const covered = [];
    COMMENT_TAG.lastIndex = 0;
    let match;
    while ((match = COMMENT_TAG.exec(source))) {
        covered.push([match.index, match.index + match[0].length]);
        const bodyStart = match[0].indexOf('RPG_');
        readComment(match[0].slice(bodyStart, -3), match.index + bodyStart, match[0], found);
    }
    const unclosed = UNCLOSED_COMMENT_TAG.exec(source);
    if (unclosed && !covered.some(([from, to]) => unclosed.index >= from && unclosed.index < to)) {
        covered.push([unclosed.index, source.length]);
        const bodyStart = unclosed[0].indexOf('RPG_');
        readComment(unclosed[0].slice(bodyStart), unclosed.index + bodyStart, unclosed[0].trim(), found);
    }
    LINE_TAG.lastIndex = 0;
    while ((match = LINE_TAG.exec(source))) {
        const at = match.index;
        if (covered.some(([from, to]) => at >= from && at < to)) continue;
        const [, openBracket, rawName, jsonBody, closeBracket] = match;
        const name = rawName.toUpperCase();
        if (!TAG_NAMES.includes(name)) continue;
        const hasWrapper = Boolean((openBracket && closeBracket) || /[`*]/.test(match[0]));
        if (!jsonBody && !hasWrapper && !ZERO_ARG_TAGS.has(name)) continue;
        found.push({ name, data: jsonBody ? parseJsonLoose(jsonBody) : {}, at, raw: match[0].trim() });
    }
    if (GAME_OVER.test(source)) {
        found.push({ name: 'GAME_OVER', data: {}, at: source.search(GAME_OVER), raw: '<!-- game_over -->' });
    }
    return found.sort((a, b) => a.at - b.at);
}

// Drafts, examples and archived events never become authoritative on a tagless reply.
export function parseTags(text) {
    return extractTagsFromSource(eventText(text).replace(MOM_TAG_PREFIX, 'RPG_'));
}

// ---------- dice ----------

export function hashString(value) {
    let hash = 2166136261 >>> 0;
    const text = String(value);
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

export function identityProse(mes) {
    const visible = liveProse(mes).replace(/<(style|script|svt|trk|bst|svg)\b[\s\S]*?<\/\1>/gi, '');
    return splitStoryChoices(visible)?.story ?? visible;
}

export function liveProse(mes) {
    return eventText(mes)
        .replace(MOM_TAG_PREFIX, 'RPG_')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, '\n')
        .replace(LINE_TAG, '\n');
}
