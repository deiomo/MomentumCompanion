// Preserve offsets so the event log and tag repairs can still point into the original reply.
const blank = (text) => text.replace(/[^\r\n]/g, ' ');
const blocks = /<\/?(?:think(?:ing)?|details|pre|code|blockquote)\b[^>]*>|\[\/?PLAN\]/gi;

function hideDrafts(source) {
    const stack = [];
    let start = 0, end = 0, result = '';
    for (const match of source.matchAll(blocks)) {
        const marker = match[0];
        const kind = marker.match(/[a-z]+/i)[0].toLowerCase();
        if (marker[1] !== '/') {
            if (!stack.length) start = match.index;
            stack.push(kind);
        } else if (stack.at(-1) === kind) {
            stack.pop();
            if (stack.length) continue;
            const after = match.index + marker.length;
            result += source.slice(end, start) + blank(source.slice(start, after));
            end = after;
        }
    }
    return result + (stack.length ? source.slice(end, start) + blank(source.slice(start)) : source.slice(end));
}

// Treat a whole comment as one token. JSON string delimiters inside it are not dialogue.
function hideQuotedComments(source) {
    if (!source.includes('<!--')) return source;
    let close = '';
    return source.replace(/<!--[\s\S]*?(?:-->|$)|["“”‘’'\x60«»「」]/g, (token, at) => {
        if (token.startsWith('<!--')) return close ? blank(token) : token;
        const followsWord = at > 0 && /[\p{L}\p{N}]/u.test(source[at - 1]);
        if (!close && followsWord) return token; // inches, feet or a possessive
        if (/['’]/.test(token) && followsWord && /[\p{L}\p{N}]/u.test(source[at + 1] ?? '')) return token;
        if (token === close) close = '';
        else if (!close && !/[”’»」]/.test(token)) close = ({ '“': '”', '‘': '’', '«': '»', '「': '」' })[token] ?? token;
        return token;
    });
}

export function eventText(text) {
    let fence = '';
    const visible = String(text ?? '').replace(/[^\r\n]+/g, (line) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('>')) return blank(line);
        const marker = trimmed.match(/^(?:\x60{3,}|~{3,})/)?.[0];
        if (fence) {
            if (marker?.startsWith(fence) && !trimmed.slice(marker.length).trim()) fence = '';
            return blank(line);
        }
        if (marker) {
            fence = marker;
            return blank(line);
        }
        return line;
    });
    return hideQuotedComments(hideDrafts(visible));
}

// Only a dedicated final line can declare a terminal outcome.
export const GAME_OVER = /(?:^|(?<=\n))[ \t]*<!--\s*game_over\s*-->\s*$/i;
