// Bundled in both companions so either can be installed alone.
export const plain = (s, limit = 400) => typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
const escapeLabel = label => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function namePattern(label, flags = 'iu') {
    const literal = escapeLabel(label);
    return new RegExp('(?<![\\p{L}\\p{M}\\p{N}_])' + literal + '(?![\\p{L}\\p{M}\\p{N}_])', flags);
}

function passageOffset(story, quote, labels) {
    if (!quote || !labels.every(n => n && namePattern(n).test(quote))) return -1;
    if (labels.length === 2) {
        // "Tomas Vale" alone is not two separate references to Tomas and Tomas Vale.
        const [long, short] = [...labels].sort((a, b) => b.length - a.length);
        if (!namePattern(short).test(quote.replace(namePattern(long, 'giu'), ' '))) return -1;
    }
    // Check the boundaries in the reply too. A truncated quote ending just
    // before the "ina" in Tomasina must never validate Tomas.
    let offset = story.indexOf(quote);
    while (offset !== -1) {
        const end = offset + quote.length;
        const split = /[\p{L}\p{M}\p{N}_]$/u;
        const starts = /^[\p{L}\p{M}\p{N}_]/u;
        if (!(split.test(story.slice(0, offset)) && starts.test(quote)) &&
            !(split.test(quote) && starts.test(story.slice(end)))) return offset;
        offset = story.indexOf(quote, offset + 1);
    }
    return -1;
}

export function verifiedPassage(text, evidence, ...labels) {
    return passageOffset(plain(text, Infinity), plain(evidence), labels) !== -1;
}

// Seeing two names together is not proof. Bind both ends of a direct
// assertion, and inspect the surrounding sentence too: a tracker may quote
// just "A is B" from "Could it be that A is B?".
const DOUBT = /\b(?:not|never|isn['’]t|wasn['’]t|aren['’]t|is\s+no|unrelated|different|den(?:y|ies|ied)|impostor|pretend(?:s|ed|ing)?|no\s+es|n['’]est\s+pas|ist\s+nicht|might|could|if|perhaps|maybe|possibly|rumou?r(?:ed|s)?|suspect(?:s|ed)?|claim(?:s|ed)?|lie[sd]?|liars?|lying|jok(?:e[sd]?|ing)|or so|false|impersonat(?:es|ed|ing)|disguised as|posing as|twins?|clones?|lookalike)\b|[?？]|ではない|じゃない|不是|并非/iu;
const ASSERTION = /^(?:(?:is|was|es|est|ist|era)(?: (?:really|actually|in fact|also known as|the same (?:person|place) as))?|(?:is|was|has been) (?:revealed|unmasked|identified) (?:as|to be)|(?:reveals?|revealed|identifies|identified) (?:himself|herself|themself|themselves|itself) as|(?:turns?|turned) out to be|(?:also )?known as|aka|alias|goes by|(?:is |was )?(?:now )?(?:renamed|called)|['’]s (?:real |true |full )?name (?:is|was)|my (?:real |true |full )?name is|i am|i['’]m|=)$/iu;

// Do not let a truncated quotation hide a denial, the rest of someone's
// name, or a qualification immediately following a line of dialogue.
export function evidenceContext(story, evidence, ...labels) {
    const quote = plain(evidence);
    const text = plain(story, Infinity);
    const offset = passageOffset(text, quote, labels);
    if (offset < 0) return null;
    // Look at complete sentences, even if the supplied quote ends before
    // a possessive or a qualifying noun ("A is B's brother").
    const left = text.slice(0, offset).split(/[.!?。！？]/u).at(-1);
    const right = /[.!?。！？]$/u.test(quote) ? '' : text.slice(offset + quote.length).match(/^[^.!?。！？]*[.!?。！？]?/u)[0];
    // Include an attribution following a closed quotation, e.g. “A is B.”
    // she lied. A later unrelated sentence should not affect the result.
    const after = text.slice(offset + quote.length + right.length);
    const attribution = after.match(/^[”"»][^.!?。！？]{0,120}/u)?.[0] ?? '';
    const sentence = left + quote + right + attribution;
    if (/\b(?:dream(?:s|ed|t|ing)?|hallucinat(?:ion|ed|ing)|forged (?:document|letter|record|certificate)|decoy|mistakenly|lied|lying)\b/iu.test(sentence)) return null;
    return { sentence, quote, right };
}

export function verifiedIdentity(story, evidence, from, to) {
    if (!from || !to || !evidence || key(from) === key(to)) return false;
    const context = evidenceContext(story, evidence, from, to);
    if (!context || DOUBT.test(context.sentence)) return false;
    const { quote, right } = context;
    for (const [a, b] of [[from, to], [to, from]]) {
        const first = namePattern(a).exec(quote);
        if (!first) continue;
        const tail = quote.slice(first.index + first[0].length);
        const last = namePattern(b).exec(tail);
        if (!last) continue;
        const link = tail.slice(0, last.index).replace(/[:,“”"«»*]/gu, ' ').replace(/\s+/g, ' ').trim();
        if (!ASSERTION.test(link.replace(/ the$/iu, ''))) continue;
        const rest = tail.slice(last.index + last[0].length) + right;
        if (/^[”"»*]*\s*(?:$|[.,!;。！])/u.test(rest)) return true;
    }
    return false;
}

const key = name => String(name ?? '').normalize('NFC').trim().toLowerCase();

// A first name is an observation hint, never a permanent alias. In particular,
// a second namesake arriving later must make the next short mention ambiguous.
export function reviewNames(world, rows, at, { shortName, aliases, hash, origin, source, reserved, preparePending }) {
    const accepted = [];
    for (const row of rows) {
        const label = key(row.name);
        if (world.npcs.some(n => key(n.name) === label) || reserved?.has(label)) {
            accepted.push(row);
            continue;
        }
        const owners = world.npcs.filter(n => aliases(n).some(a => key(a) === label));
        if (owners.length === 1) {
            accepted.push(row);
            continue;
        }
        const candidates = owners.length ? owners : world.npcs.filter(n => key(shortName(n.name)) === label);
        // A second namesake can be introduced in the same report, even
        // after the ambiguous observation. Do not depend on row order.
        if (!owners.length && rows.length > 1) {
            const incoming = rows.filter(n => key(shortName(n.name)) === label);
            if (candidates.length || incoming.length > 1) {
                for (const other of incoming) {
                    if (!candidates.some(n => key(n.name) === key(other.name))) candidates.push(other);
                }
            }
        }
        if (!candidates.length) {
            accepted.push(row);
            continue;
        }
        const [match] = candidates;
        const privateName = match.identity?.status === 'confirmed' && !match.identity.public;
        const conflict = ['role', 'race', 'age', 'lifeState', 'fullName'].some(k => row[k] && match[k] && key(row[k]) !== key(match[k]));
        if (candidates.length === 1 && !conflict && !privateName && !match.publicName && !match.hidden
            && !match.apart?.length && !match.lifeReview && match.lifeState !== 'deceased'
            && !row.lifeState && !row.aliases && !row.fullName && !row.previousName
            && !row.secrets && !row.knows && !row.wrongBelief && !row.disclosedSecrets && !row.correctedBeliefs
            && !rows.some(r => key(r.name) === key(match.name))) {
            accepted.push({ ...row, name: match.name });
            continue;
        }
        // Rebuild the inbox from the active timeline. An edit or new tracker
        // report must not inherit a decision for different observations.
        const names = candidates.map(n => n.name);
        const legacyId = [at, origin, hash(JSON.stringify([row, names]))].join('/');
        const inbox = world.unresolved ??= [];
        if (inbox.some(item => item.legacyId === legacyId)) continue;
        const fingerprint = hash(JSON.stringify([source, origin, Object.entries(row).sort(), [...names].sort()]));
        const occurrences = world.observationCounts ??= new Map();
        const count = (occurrences.get(fingerprint) ?? 0) + 1;
        occurrences.set(fingerprint, count);
        const id = 'obs/' + fingerprint + '/' + count;
        const pending = { ...row };
        preparePending?.(pending);
        // An explicitly named row on this turn outranks a short name
        // resolved later. Protect only the fields it actually reported.
        const direct = rows.filter(r => names.some(n => key(n) === key(r.name)));
        inbox.push({ id, legacyId, at, row: pending, candidates: names, direct });
    }
    return accepted;
}

// Bind after new profiles have been stamped. Do not offer an unrelated
// replacement with the same display name after a rename or eviction.
export function bindObservations(world, at) {
    for (let i = (world.unresolved?.length ?? 0) - 1; i >= 0; i--) {
        const item = world.unresolved[i];
        if (item.at !== at || item.targets) break;
        item.targets = item.candidates.map(name => {
            const entry = world.npcs.find(n => key(n.name) === key(name));
            if (!entry?.id) return null;
            entry.reviewWrites ??= {};
            for (const patch of item.direct) {
                if (key(patch.name) === key(name)) recordFields(entry, patch, at);
            }
            return entry.id;
        });
        delete item.direct;
    }
}

// Only profiles with an outstanding observation need per-field timestamps.
// A repeated observation counts even when the field did not change value.
export function recordFields(entry, patch, at) {
    if (!entry?.reviewWrites) return;
    for (const field of Object.keys(patch)) {
        if (field !== 'name' && field !== 'reviewWrites') entry.reviewWrites[field] = at;
    }
}

function newerFields(item, target, locksFor) {
    if (!target) return [];
    const locks = locksFor?.(target) ?? target.locks ?? [];
    return Object.keys(item.row).filter(k => target.reviewWrites?.[k] >= item.at || locks.includes(k));
}

export function finishObservations(world, locksFor) {
    delete world.observationCounts;
    if (!world.unresolved) return;
    const byId = new Map(world.npcs.map(n => [n.id, n]));
    for (const item of world.unresolved) {
        item.newer = item.targets.map(id => newerFields(item, byId.get(id), locksFor));
    }
    for (const npc of world.npcs) delete npc.reviewWrites;
}

export function observation(world, id) {
    return world.unresolved?.find(item => item.id === id || item.legacyId === id);
}

// A decision applies once. Preserve later writes, including explicit clears,
// without discarding unrelated fields from the earlier report.
export function resolveObservation(world, decision, apply, locksFor) {
    const item = observation(world, decision.observation);
    if (!item || !['assign', 'create', 'dismiss'].includes(decision.choice)) return false;
    if (decision.choice !== 'dismiss') {
        const target = world.npcs.find(n => n.id === decision.target);
        const create = decision.choice === 'create';
        if (create ? world.npcs.some(n => key(n.name) === key(item.row.name))
            : !target || !item.targets.includes(target.id) || key(target.name) !== key(decision.name)) return false;
        const { aliases, fullName, previousName, lifeState, lifeEvidence, nickname, ...data } = item.row;
        if (!create) for (const field of newerFields(item, target, locksFor)) delete data[field];
        if (create || Object.keys(data).some(k => k !== 'name')) {
            apply({ ...data, name: create ? item.row.name : target.name }, create);
            if (!create) recordFields(target, data, item.at);
        }
    }
    world.unresolved = world.unresolved.filter(r => r !== item);
    return true;
}

// Prefer the longest label at each position. "Kana Ito" must not inject
// Kana's profile, but "Kana met Kana Ito" should select both people.
export function mentionedProfiles(list, text, { labels, lookup, shortName, unspaced }) {
    const selected = new Set();
    if (!text) return selected;
    const source = text.normalize('NFC');
    const lower = source.toLowerCase();
    const spans = [];
    function collect(entry, name, exactCase) {
        const word = name?.normalize('NFC').trim();
        if (!word || (word.length < 2 && !unspaced.test(word))) return;
        if (exactCase ? !source.includes(word) : !lower.includes(word.toLowerCase())) return;
        if (lookup(word) !== entry) return;
        const flags = exactCase ? 'gu' : 'giu';
        const pattern = unspaced.test(word) ? new RegExp(escapeLabel(word), flags) : namePattern(word, flags);
        for (const match of source.matchAll(pattern)) {
            spans.push({ entry, start: match.index, length: match[0].length });
        }
    }
    for (const entry of list) {
        for (const label of labels(entry)) collect(entry, label, false);
        const short = shortName(entry.name);
        if (/^\p{Lu}/u.test(short)) collect(entry, short, true);
    }
    const used = new Uint8Array(source.length);
    for (const { entry, start, length } of spans.sort((a, b) => b.length - a.length)) {
        if (used.subarray(start, start + length).includes(1)) continue;
        used.fill(1, start, start + length);
        selected.add(entry);
    }
    return selected;
}
