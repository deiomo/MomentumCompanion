// A prefix or shared nickname can suggest a pair,
// but neither is evidence for unattended identity changes.
import { identityKey, numberedRole } from '../engine/text.js';
import { nameChange } from '../engine/npcIdentity.js';
import { apart, labels, profile, suggestionIndex, PROFILE_LISTS } from './profiles.js';
import { NPC_FIELDS, LOCATION_FIELDS, LIST_LENGTH } from './schema.js';

export const mergeExplanation = 'Merge fixes duplicate Codex entries for the same character (not for fusing demons — yet!). Pick the public name to keep. The other name stays searchable. Choose individual values on review. Locked fields take priority. If both lock it, the other profile’s lock wins. Shorten oversized lists before merging. A companion keeps their party slot, stats and gear. Undo in Correction history.';

// A recruit can join before the tracker writes a profile. Make the party
// name available in the picker without creating a permanent empty record.
export function mergeEntries(npcs, companions = []) {
    return [...npcs, ...companions.filter(name => !profile(npcs, name))
        .map(name => ({ name, id: 'party:' + identityKey(name), rosterOnly: true }))];
}

export function conflicts(a, b, kind = 'npcs') {
    const fields = kind === 'locations' ? LOCATION_FIELDS : NPC_FIELDS;
    return fields.filter(k => !['name', 'aliases'].includes(k) && a[k] && b[k] &&
        JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

// Only explicitly conflicting scalar fields are selectable. Combat life
// status has its own validation and cannot be changed by a profile choice.
export function selectable(a, b, key, kind = 'npcs') {
    return key !== 'lifeState' && !PROFILE_LISTS.includes(key) && !a.locks?.includes(key)
        && !b.locks?.includes(key) && conflicts(a, b, kind).includes(key);
}

export function overflowProblem(a, b) {
    const full = PROFILE_LISTS.filter(k => new Set([...(a[k] ?? []), ...(b[k] ?? [])]).size > LIST_LENGTH);
    return full.length ? 'Shorten these lists before merging (maximum ' + LIST_LENGTH + ' unique items) · ' + full.join(', ') : '';
}

export function mergeBlock(a, b, companions = []) {
    if (!a || !b || !nameChange(a.name, b.name)) return 'Choose two different NPC names of up to 40 characters.';
    if (a.publicName || b.publicName) return 'Resolve private identities before merging public names.';
    if (apart(a, b)) return 'Marked Keep separate. Undo that correction first.';
    const active = companions.map(identityKey);
    const party = [a, b].filter(e => active.includes(identityKey(e.publicName || e.name)));
    if (party.length > 1) return 'Two active companions cannot be merged.';
    if (party.length && [a, b].some(e => e.lifeState === 'deceased')) return 'Correct the death record before merging with a companion.';
    return overflowProblem(a, b);
}

function aliasOf(owner, other) {
    return labels(owner).some(n => identityKey(n) === identityKey(other.name));
}

export function duplicatePairs(entries, companions = []) {
    const pairs = [];
    const suggestions = suggestionIndex(entries);
    const seen = new Set();
    const counts = new Map();
    const positions = new Map(entries.map((e, i) => [e, i]));
    for (const entry of entries) {
        for (const other of suggestions(entry)) {
            const key = [positions.get(entry), positions.get(other)].sort().join('/');
            if (seen.has(key)) continue;
            seen.add(key);
            for (const e of [entry, other]) counts.set(e, (counts.get(e) ?? 0) + 1);
            const owner = aliasOf(entry, other) ? entry : aliasOf(other, entry) ? other : null;
            const keep = owner ?? (other.name.length > entry.name.length ? other : entry);
            const drop = keep === entry ? other : entry;
            const block = mergeBlock(drop, keep, companions);
            const nickname = [entry, other].some(e => e.nickname && identityKey(e.nickname) === identityKey(e === entry ? other.name : entry.name));
            const claim = [entry, other].some(e => e.identities?.some(r => r.status !== 'false' &&
                identityKey(r.to) === identityKey(e === entry ? other.name : entry.name)));
            const reason = owner ? 'Recorded alias' : claim ? 'Identity report' : nickname ? 'Matching nickname' : 'Shared name or prefix';
            pairs.push({ drop, keep, block, reason, auto: false, aiEligible: false });
        }
    }
    for (const pair of pairs) {
        const { drop, keep, block } = pair;
        if (block || conflicts(drop, keep).length || (keep.actorId && drop.actorId && keep.actorId !== drop.actorId)) continue;
        const safe = [keep, drop].every(e => counts.get(e) === 1 && !e.publicName && !e.hidden &&
            !e.apart?.length && !e.locks?.length && !e.actorReview && !e.lifeReview && e.lifeState !== 'deceased' &&
            !numberedRole(e.name) && !companions.some(n => identityKey(n) === identityKey(e.name)));
        // AI review can investigate a public suspicion about this exact pair.
        // It cannot resolve a disputed identity, revive an NPC or change the party.
        pair.aiEligible = safe && keep.id !== drop.id && [keep, drop].every(e =>
            e.id && !e.rosterOnly && !e.archived && !e.archive &&
            !e.identities?.some(r => r.conflict || r.public !== true || (r.status !== 'confirmed' &&
                (!['suspected', 'claimed'].includes(r.status) ||
                 identityKey(r.to) !== identityKey(e === drop ? keep.name : drop.name)))));
        if (!aliasOf(keep, drop) || aliasOf(drop, keep)) continue;
        // The shorter name alone never qualifies. A known public identity
        // must also be backed by an accepted reveal or the same actor ID.
        const verified = (keep.actorId && drop.actorId === keep.actorId) ||
            keep.identities?.some(r => r.status === 'confirmed' && r.public === true && !r.conflict &&
                identityKey(r.from) === identityKey(drop.name) && identityKey(r.to) === identityKey(keep.name));
        if (!verified) continue;
        pair.reason = keep.actorId && drop.actorId === keep.actorId ? 'Same actor ID and recorded alias' : 'Confirmed public identity and recorded alias';
        pair.auto = safe && [keep, drop].every(e =>
            !e.identities?.some(r => r.status !== 'confirmed' || r.conflict || r.public !== true));
    }
    return pairs;
}

// Validate all selections against the current timeline before saving any.
// Each pair gets its own normal, independently undoable correction.
export function mergeCorrections(entries, selections, companions, automatic = false) {
    entries = mergeEntries(entries, companions);
    const allowed = automatic ? duplicatePairs(entries, companions).filter(p => p.auto) : null;
    const used = new Set();
    const fixes = [];
    for (const { drop, keep, take = [] } of selections) {
        const find = original => entries.find(e => e.id === original.id && e.name === original.name);
        const a = find(drop);
        const b = find(keep);
        if (!a || !b || !a.id || !b.id) throw new Error('Profiles changed. Reopen the Codex.');
        if (JSON.stringify(a) !== JSON.stringify(drop) || JSON.stringify(b) !== JSON.stringify(keep)) {
            throw new Error('Profile details changed. Review the latest records before merging.');
        }
        if (allowed && !allowed.some(pair => pair.keep === b && pair.drop === a)) {
            throw new Error('This pair requires manual review.');
        }
        const problem = mergeBlock(a, b, companions);
        if (problem) throw new Error(problem);
        for (const e of [a, b]) {
            if (used.has(e.id)) throw new Error('Select each NPC only once per batch.');
            used.add(e.id);
        }
        if (take.some(key => automatic || !selectable(a, b, key))) throw new Error('Review the conflicting fields again.');
        fixes.push({ ...(take.length && { take }), op: 'rename', action: 'rename', kind: 'npcs', merge: true, automatic,
            from: a.name, to: b.name, id: a.id, targetId: b.id,
            keepParty: companions.some(n => identityKey(n) === identityKey(b.name)) });
    }
    return fixes;
}
