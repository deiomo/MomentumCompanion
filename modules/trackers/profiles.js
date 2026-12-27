// Profile metadata is derived from the timeline or player corrections. It
// must never be accepted as ordinary fields from a tracker completion.
import { identityKey } from '../engine/text.js';
import { cleanIdentity, verifiedPassage } from '../engine/npcIdentity.js';

export const NOTES = ['bonds', 'memories', 'knows', 'wrongBelief', 'secrets'];
export const PROFILE_KINDS = ['npcs', 'locations'];
export const labels = entry => [entry.name, ...(entry.aliases ?? []), entry.publicName].filter(Boolean);
export const matches = (entry, name) => labels(entry).some(n => identityKey(n) === identityKey(name));
export const profile = (list, name) => list.find(e => identityKey(e.name) === identityKey(name)) ??
    list.find(e => matches(e, name));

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

export function observe(entry, patch, at, prose, manual = false) {
    for (const [key, value] of Object.entries(patch)) {
        if (key === 'lifeEvidence' || (!manual && entry.locks?.includes(key))) continue;
        if (!manual && key === 'lifeState' && entry.lifeState === 'deceased' && value !== 'deceased' &&
            !(value === 'alive' && prose && verifiedPassage(prose(), patch.lifeEvidence, patch.name))) continue;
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

export function noteReport(entry, report) {
    const previous = entry.identities ?? [];
    entry.identities = [...previous.filter(r => identityKey(r.to) !== identityKey(report.to) ||
        (r.status === 'confirmed' && report.status !== 'confirmed')), report].slice(-24);
}

export function combineProfiles(old, target, next, link, at) {
    if (old?.id) next.id = old.id;
    const locks = union(target?.locks, old?.locks, 32);
    if (locks.length) next.locks = locks;
    for (const key of NOTES) {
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
    if (Number.isSafeInteger(raw.lastSeen)) entry.lastSeen = raw.lastSeen;
    if (raw.archive === true || raw.archive === false) entry.archive = raw.archive;
    if (Array.isArray(raw.locks)) entry.locks = raw.locks.filter(k => fields.includes(k) && !['name','aliases'].includes(k));
    if (Array.isArray(raw.apart)) entry.apart = raw.apart.filter(s => typeof s === 'string').slice(-300);
    if (Array.isArray(raw.history)) entry.history = raw.history.filter(h => typeof h?.key === 'string').slice(-60).map(h => ({ ...h }));
    if (Array.isArray(raw.identities)) entry.identities = raw.identities.map(cleanIdentity).filter(Boolean).slice(-24);
    if (typeof raw.publicName === 'string' && raw.publicName) entry.publicName = raw.publicName;
    if (raw.hidden && typeof raw.hidden === 'object') {
        entry.hidden = Object.fromEntries(Object.entries(raw.hidden).filter(([k,v]) => k && Array.isArray(v))
            .map(([k,v]) => [k, v.filter(n => typeof n === 'string').slice(0, 12)]));
    }
}

export function suggestions(list, entry) {
    const names = e => [...labels(e), e.nickname].filter(Boolean).map(identityKey);
    const own = names(entry);
    const claims = (entry.identities ?? []).filter(r => r.status !== 'false' && r.status !== 'confirmed').map(r => identityKey(r.to));
    return list.filter(other => other !== entry && !apart(entry, other) && names(other).some(n =>
        claims.includes(n) || own.some(k => n === k || n.startsWith(k + ' ') || k.startsWith(n + ' '))));
}
