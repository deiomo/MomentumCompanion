// Read-only links. Resolving these on demand keeps activity and news on
// their original timelines, including after a swipe, correction or undo.
import { labelIndex, shortName } from './core.js';
import { labels } from './profiles.js';
import { NO_SPACES } from '../engine/text.js';

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const boundaryRegexCache = new Map();
const MAX_REGEX_CACHE = 512;

function boundaryRegex(word, flags) {
    const key = `${flags}|${word}`;
    let regex = boundaryRegexCache.get(key);
    if (!regex) {
        if (boundaryRegexCache.size >= MAX_REGEX_CACHE) boundaryRegexCache.clear();
        const literal = escapeRegex(word);
        regex = new RegExp(`(^|[^\\p{L}\\p{N}])${literal}(?=$|[^\\p{L}\\p{N}])`, flags);
        boundaryRegexCache.set(key, regex);
    }
    return regex;
}

/**
 * Whether `text` names this NPC or place: the full name or nickname (any case), or the first
 * word (3+ letters) of a longer name when written capitalised ("Jimble" for "Jimble Pebblesworth").
 */
export function isMentioned(entry, text, textLower = text ? text.toLowerCase() : '', lookup = null) {
    if (!text) return false;
    // Japanese, Chinese and Thai don't put spaces between words: any occurrence counts there.
    const found = (word, caseInsensitive) => {
        if (caseInsensitive) {
            if (!textLower.includes(word.toLowerCase())) return false;
            return NO_SPACES.test(word) ? true : boundaryRegex(word, 'iu').test(text);
        }
        if (!text.includes(word)) return false;
        return NO_SPACES.test(word) ? true : boundaryRegex(word, 'u').test(text);
    };
    for (const label of [...labels(entry), entry.nickname]) {
        const value = String(label ?? '').trim();
        if (value.length >= 2 && found(value, true) && (!lookup || lookup(value) === entry)) return true;
    }
    const short = shortName(entry.name);
    return Boolean(short) && /^\p{Lu}/u.test(short) && found(short, false) && (!lookup || lookup(short) === entry);
}

export function placeLinks(world, place, people = labelIndex(world.npcs), locations = labelIndex(world.locations)) {
    const links = (names, kind, index, childrenOnly = false) => {
        const values = new Map();
        for (const label of names) {
            const target = index.lookup(label, false);
            if (target === place) continue;
            if (childrenOnly && target?.partOf && locations.lookup(target.partOf, false) !== place) continue;
            values.set(target ?? label, { kind, target, label: target?.publicName || target?.name || label });
        }
        return [...values.values()];
    };
    const parents = place.partOf ? [place.partOf] : [];
    if (!parents.length) {
        const candidates = world.locations.filter(p => p !== place && p.contains?.some(n => locations.lookup(n, false) === place));
        if (candidates.length === 1) parents.push(candidates[0].name);
    }
    const children = world.locations.filter(p => p.partOf && locations.lookup(p.partOf, false) === place);
    return {
        partOf: links(parents, 'locations', locations),
        contains: links([...(place.contains ?? []), ...children.map(p => p.name)], 'locations', locations, true),
        people: links(place.people ?? [], 'npcs', people),
    };
}

export function relatedActivity(world, kind, entry) {
    const { lookup } = labelIndex(world[kind]);
    // Ignore loose first names, nicknames and ambiguous former labels.
    const aliases = labels(entry).filter(label => lookup(label, false) === entry);
    const mentions = text => isMentioned({ name: '', aliases }, text);
    const activity = Object.entries(world.alife ?? {}).flatMap(([key, rows]) =>
        rows.filter(mentions).map(text => ({ key, text })));
    const news = world.news.filter(n => [n.origin, n.involved, n.event].some(mentions)).reverse();
    return { activity, news };
}
