import { recordFields, evidenceContext, namePattern } from '../identityReview.js';
// Profile metadata is derived from the timeline or player corrections. It
// must never be accepted as ordinary fields from a tracker completion.
import { identityKey } from '../engine/text.js';
import { cleanIdentity, supportedReturn } from '../engine/npcIdentity.js';

export const NOTES = ['bonds', 'memories', 'knows', 'wrongBelief', 'secrets'];
// Named links describe the current location. A new list replaces the old one.
export const PROFILE_LISTS = [...NOTES, 'tags', 'people', 'contains'];
export const PROFILE_KINDS = ['npcs', 'locations'];
export const labels = entry => [entry.name, ...(entry.aliases ?? []), ...(entry.formerNames ?? []), entry.publicName].filter(Boolean);
export const matches = (entry, name) => labels(entry).some(n => identityKey(n) === identityKey(name));
// A venue can share its name with a venue in a different region. Only
// exact and verified labels carry game rules. null means ambiguous, while
// undefined means a genuinely new place may be recorded.
export function placeProfile(list, name, region, parent) {
    const key = identityKey(name);
    if (!key) return;
    const area = identityKey(region);
    const container = identityKey(parent);
    let best, score = -1;
    for (const entry of list) {
        const primary = identityKey(entry.name) === key;
        if (!primary && !(entry.aliases || entry.publicName || entry.formerNames)) continue;
        if (!primary && !matches(entry, name)) continue;
        if (area && entry.region && identityKey(entry.region) !== area) continue;
        if (container && entry.partOf && identityKey(entry.partOf) !== container) continue;
        const rank = (primary ? 4 : 0) + (area && entry.region ? 2 : 0) + (container && entry.partOf ? 1 : 0);
        if (rank > score) {
            score = rank;
            best = entry;
        } else if (rank === score) best = null;
    }
    return best;
}

export function changedPlace(before, after, places) {
    if (before?.region && after?.region && identityKey(before.region) !== identityKey(after.region)) return true;
    if (!before?.location || !after?.location || identityKey(before.location) === identityKey(after.location)) return false;
    const old = placeProfile(places, before.location, before.region);
    return !old || old !== placeProfile(places, after.location, after.region);
}

export function profile(list, name) {
    const key = identityKey(name);
    if (!key) return;
    let former;
    for (const e of list) {
        if (identityKey(e.name) === key) return e;
        if ((e.aliases || e.formerNames || e.publicName) && matches(e, name)) former ??= e;
    }
    return former;
}

export function apart(a, b) {
    return !!(a?.apart?.includes(b?.id) || b?.apart?.includes(a?.id));
}

function union(a = [], b = [], limit = 16) {
    return [...new Set([...a, ...b])].slice(-limit);
}

function history(entry, key, before, after, at) {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    const describe = value => String(value ?? '').slice(0, 250);
    entry.history = [...(entry.history ?? []), { at, key, before: describe(before), after: describe(after) }].slice(-60);
}

export function observe(entry, patch, at, prose, manual = false, reportedName = patch.name) {
    recordFields(entry, patch, at);
    for (const [key, value] of Object.entries(patch)) {
        if (key === 'lifeEvidence' || (!manual && entry.locks?.includes(key))) continue;
        if (!manual && key === 'lifeState' && entry.lifeState === 'deceased' && value !== 'deceased' &&
            !(value === 'alive' && supportedReturn(prose, patch.lifeEvidence, reportedName))) {
            entry.lifeReview = 'Unverified return from death';
            continue;
        }
        if (key === 'lifeState') delete entry.lifeReview;
        let next = value;
        if (!manual && NOTES.includes(key)) {
            let prior = entry[key] ?? [];
            if (key === 'bonds') {
                // A changed relationship replaces only that person's current
                // bond. The previous wording remains in development history.
                const subject = note => identityKey(note.match(/^(.+?)\s+—\s+/u)?.[1]);
                const revised = new Set(value.map(subject).filter(Boolean));
                prior = prior.filter(note => !revised.has(subject(note)));
            }
            next = union(prior, value, 8);
        }
        if (entry.id && key !== 'tier') history(entry, key, entry[key], next, at);
        if (next == null) delete entry[key];
        else entry[key] = next;
    }
    entry.updatedAt = at;
}

// Keep one origin per current note. Old values remain in bounded history.
// Use matching text rather than array offsets so evictions and merges are safe.
export function traceNotes(entry, at) {
    const previous = entry.sources ?? [];
    const sources = [];
    for (const key of NOTES) {
        for (const value of entry[key] ?? []) {
            const existing = previous.find(s => s.key === key && s.value === value);
            sources.push(existing ?? { key, value, at });
        }
    }
    if (sources.length) entry.sources = sources;
    else delete entry.sources;
}

export function noteReport(entry, report, at) {
    report = { ...report, at };
    const previous = entry.identities ?? [];
    entry.identities = [...previous.filter(r => identityKey(r.to) !== identityKey(report.to) ||
        (r.status === 'confirmed' && report.status !== 'confirmed')), report].slice(-24);
}

export function combineProfiles(old, target, next, link, at) {
    next.firstSeen = Math.min(old?.firstSeen ?? at, target?.firstSeen ?? at);
    if (old?.sources || target?.sources) next.sources = [...(old?.sources ?? []), ...(target?.sources ?? [])].sort((a,b) => a.at - b.at);
    if (old?.id) next.id = old.id;
    if (old?.actorId) next.actorId = old.actorId;
    const retained = new Set([next.name, ...(next.aliases ?? [])].map(identityKey));
    const overflow = union(old ? labels(old) : [], target ? labels(target) : [], Infinity)
        .filter(n => !retained.has(identityKey(n)));
    if (overflow.length) next.formerNames = overflow;
    else delete next.formerNames;
    const locks = union(target?.locks, old?.locks, 64);
    if (locks.length) next.locks = locks;
    for (const key of PROFILE_LISTS) {
        if (old?.[key] || target?.[key]) next[key] = union(old?.[key], target?.[key], 8);
    }
    for (const key of locks) {
        const owner = old?.locks?.includes(key) ? old : target;
        if (owner[key] == null) delete next[key];
        else next[key] = owner[key];
    }
    if (old?.apart || target?.apart) next.apart = union(old?.apart, target?.apart, 300);
    if (old?.history || target?.history) next.history = [...(old?.history ?? []), ...(target?.history ?? [])].slice(-60);
    if (old?.identities || target?.identities) next.identities = [...(old?.identities ?? []), ...(target?.identities ?? [])].slice(-24);
    if (old?.id || target?.id) history(next, 'name', old?.name ?? link.from, next.name, at);
    // Keep a separate list from the bounded display aliases. Eviction from
    // the history must never turn a previous private name into a public one.
    const hidden = { ...target?.hidden, ...old?.hidden };
    if (link.private || link.public === false) {
        next.publicName = old?.publicName || old?.name || link.from;
        hidden[next.name] = link.knownBy ?? [];
    } else {
        delete next.publicName;
        for (const name of Object.keys(hidden)) if (identityKey(name) === identityKey(next.name)) delete hidden[name];
    }
    if (Object.keys(hidden).length) next.hidden = hidden;
    else delete next.hidden;
}

export function restoreProfile(entry, raw, fields) {
    if (!raw) return;
    if (typeof raw.id === 'string' && /^[a-z]+-[a-z0-9-]+$/i.test(raw.id)) entry.id = raw.id;
    if (typeof raw.actorId === 'string' && /^actor-[0-9]+-[a-z0-9]+$/.test(raw.actorId)) entry.actorId = raw.actorId;
    if (Array.isArray(raw.formerNames)) entry.formerNames = raw.formerNames.filter(n => typeof n === 'string' && n.length <= 60);
    if (typeof raw.lifeReview === 'string') entry.lifeReview = raw.lifeReview.slice(0, 120);
    if (Number.isSafeInteger(raw.lastSeen)) entry.lastSeen = raw.lastSeen;
    if (raw.archive === true || raw.archive === false) entry.archive = raw.archive;
    if (Array.isArray(raw.locks)) entry.locks = raw.locks.filter(k => fields.includes(k) && !['name','aliases'].includes(k));
    if (Array.isArray(raw.apart)) entry.apart = raw.apart.filter(s => typeof s === 'string').slice(-300);
    if (Array.isArray(raw.history)) entry.history = raw.history.filter(h => typeof h?.key === 'string').slice(-60).map(h => ({ ...h, at: -1 }));
    if (Array.isArray(raw.identities)) entry.identities = raw.identities.map(cleanIdentity).filter(Boolean).slice(-24).map(r => ({ ...r, at: -1 }));
    if (typeof raw.publicName === 'string' && raw.publicName) entry.publicName = raw.publicName;
    if (raw.hidden && typeof raw.hidden === 'object') {
        entry.hidden = Object.fromEntries(Object.entries(raw.hidden).filter(([k,v]) => k && Array.isArray(v))
            .map(([k,v]) => [k, v.filter(n => typeof n === 'string').slice(0, 12)]));
    }
}

// Build once for a full review. Index complete labels and word prefixes
// separately, so "Mio" can suggest "Mio A" but "Mio A" cannot suggest
// "Mio B" merely because their first words coincide.
export function suggestionIndex(list) {
    const exact = new Map(), longer = new Map(), names = new Map();
    function add(map, key, entry) {
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(entry);
    }
    function prefixes(key, visit) {
        for (let i = key.indexOf(' '); i >= 0; i = key.indexOf(' ', i + 1)) visit(key.slice(0, i));
    }
    for (const entry of list) {
        const keys = new Set([...labels(entry), entry.nickname].filter(Boolean).map(identityKey));
        names.set(entry, keys);
        for (const key of keys) {
            add(exact, key, entry);
            prefixes(key, prefix => add(longer, prefix, entry));
        }
    }
    return entry => {
        const candidates = new Set();
        const collect = matches => matches?.forEach(e => candidates.add(e));
        for (const key of names.get(entry) ?? []) {
            collect(exact.get(key));
            collect(longer.get(key));
            prefixes(key, prefix => collect(exact.get(prefix)));
        }
        for (const r of entry.identities ?? []) {
            if (r.status !== 'false' && r.status !== 'confirmed') collect(exact.get(identityKey(r.to)));
        }
        candidates.delete(entry);
        return candidates.size ? list.filter(e => candidates.has(e) && !apart(entry, e)) : [];
    };
}

export function suggestions(list, entry) {
    return suggestionIndex(list)(entry);
}

// Store the current public subject in relationship notes before a numbered
// role can be reassigned. Never rewrite prose memories or the player's locks.
export function resolveBonds(list, at) {
    for (const owner of list) {
        if (!owner.bonds || owner.locks?.includes('bonds')) continue;
        const bonds = new Map();
        for (const note of owner.bonds) {
            const pair = note.match(/^(.+?)\s+—\s+(.+)$/u);
            const other = pair && profile(list, pair[1]);
            if (other) bonds.set(other, (other.publicName || other.name) + ' — ' + pair[2]);
            else bonds.set(note, note);
        }
        const next = [...bonds.values()];
        if (owner.id) history(owner, 'bonds', owner.bonds, next, at);
        owner.bonds = next;
    }
}

// Resolve a numbered label locally to its latest holder. The previous
// profile keeps its history, relationships and persistent actor ID.
export function reassignRole(world, actor, at) {
    const old = profile(world.npcs, actor.origin);
    if (!old || old.actorId === actor.id) return;
    const same = n => identityKey(n) === identityKey(actor.origin);
    for (const key of ['aliases', 'formerNames']) {
        if (old[key]) old[key] = old[key].filter(n => !same(n));
    }
    if (same(old.nickname)) delete old.nickname;
    if (same(old.name) || same(old.publicName)) {
        let suffix = 1;
        let past;
        do {
            past = actor.origin + ' (earlier' + (suffix === 1 ? '' : ' ' + suffix) + ')';
            suffix++;
        } while (profile(world.npcs, past));
        if (same(old.publicName)) old.publicName = past;
        if (same(old.name)) old.name = past;
        old.archive = true;
    }
    for (const place of world.locations) {
        if (!place.people?.some(same) || place.locks?.includes('people')) continue;
        const people = [...new Set(place.people.map(n => same(n) ? old.publicName || old.name : n))];
        observe(place, { people }, at);
    }
    history(old, 'role reassigned', actor.origin, old.name, at);
    world.npcs.push({ name: actor.origin, legacyId: actor.id, actorId: actor.id, firstSeen: at, updatedAt: at });
}

// All three values must appear in the cited passage, with a directed
// disclosure. Merely mentioning someone nearby does not tell them a secret.
function disclosedTo(story, row, fact) {
    const context = evidenceContext(story, row.evidence, row.from, row.to, fact);
    if (!context) return false;
    // Negation within the known fact is allowed ("the door is not locked").
    // Strip the literal fact first, then check the communication itself.
    const factPattern = namePattern(fact);
    if (/\b(?:not|never|didn['’]t|doesn['’]t|would|could|might|if|unless|will|plans? to|refused|denied|no)\b|[?？]/iu.test(
        context.sentence.replace(factPattern, ''))) return false;
    // Mark exact spans once. Punctuation in names (e.g. Guard #2) must
    // remain matchable, while literal punctuation cannot stand in for a name.
    const tokens = [factPattern, namePattern(row.from), namePattern(row.to)].map(p => '(' + p.source + ')');
    const marked = context.quote.replace(new RegExp(tokens.join('|') + '|[@#~]', 'giu'),
        (_, message, sender, receiver) => message ? '~' : sender ? '@' : receiver ? '#' : ' ');
    return /@\s+(?:\w+ly\s+)?(?:told|tells?|informed|informs?|warned|warns?|showed|shows?|whisper(?:ed|s)? to|said to|says to|confided in|dit à|dijo a|sagte zu)\s+#(?!['’]s)\s*[:,“"«-]*\s*(?:that |about |que |dass )?[“"«]?~/iu.test(marked) ||
        /@\s+(?:shared|shares|revealed|reveals|whispered|whispers|sent|sends|explained|explains)\s+~\s+(?:to|with)\s+#(?!['’]s)/iu.test(marked) ||
        /#\s+(?:(?:learned|learnt|heard|learns|hears) from|was (?:told|informed) by)\s+@\s+(?:that )?~/iu.test(marked);
}

export function updateKnowledge(world, update, at, prose) {
    const remove = (npc, field, notes) => {
        if (!npc?.[field]?.length || npc.locks?.includes(field) || !notes?.length) return;
        const known = new Set(notes.map(identityKey));
        const next = npc[field].filter(note => !known.has(identityKey(note)));
        if (next.length < npc[field].length) observe(npc, { [field]: next }, at, null, true);
    };
    for (const row of update.npcs ?? []) {
        if (!row.correctedBeliefs && !row.disclosedSecrets) continue;
        const npc = profile(world.npcs, row.name);
        remove(npc, 'wrongBelief', row.correctedBeliefs);
        remove(npc, 'secrets', row.disclosedSecrets);
    }
    for (const row of update.transfers ?? []) {
        const source = profile(world.npcs, row.from);
        const target = profile(world.npcs, row.to);
        if (!source || !target || source === target || !prose || target.locks?.includes('knows')) continue;
        const fact = [...(source.knows ?? []), ...(source.secrets ?? [])].find(note => identityKey(note) === identityKey(row.fact));
        if (!fact || !disclosedTo(prose(), row, fact)) continue;
        observe(target, { knows: [fact] }, at, prose);
    }
}
