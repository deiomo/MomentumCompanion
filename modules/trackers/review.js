// Diagnostics are read-only. A matching first name is a review lead, never
// sufficient evidence to link two profiles.
import { identityKey } from '../engine/text.js';
import { PROFILE_KINDS, profile, placeProfile, suggestionIndex } from './profiles.js';

export function scanCodex(world) {
    const issues = [];
    for (const kind of PROFILE_KINDS) {
        const entries = world[kind];
        const suggestions = suggestionIndex(entries);
        const current = kind === 'locations' && (placeProfile(entries, world.scene?.location, world.scene?.region)
            ?? placeProfile(entries, world.scene?.location));
        const ids = new Set(entries.map(e => e.id));
        const seen = new Set();
        for (const entry of entries) {
            const flag = reason => issues.push({ kind, entry, reason });
            for (const other of suggestions(entry)) {
                if (kind === 'locations' && entry.region && other.region && identityKey(entry.region) !== identityKey(other.region)) continue;
                const pair = [entry.id ?? entry.name, other.id ?? other.name].sort().join('|');
                if (seen.has(pair)) continue;
                seen.add(pair);
                flag('Possible duplicate of ' + other.name);
            }
            for (const report of entry.identities ?? []) {
                if (['suspected', 'claimed', 'unknown'].includes(report.status)) {
                    const other = profile(entries, report.to);
                    if (other === entry || entry.apart?.includes(other?.id)) continue;
                    flag('Unresolved ' + report.status + ' identity · ' + report.to);
                }
            }
            if (entry.apart?.some(id => !ids.has(id))) flag('A separated profile is no longer in the Codex');
            if (entry.lifeReview) flag(entry.lifeReview);
            if (entry.actorReview) flag('Actor ID differs from the current roster');
            if (current === entry && entry.region && world.scene?.region &&
                identityKey(entry.region) !== identityKey(world.scene.region)) {
                flag('Region differs from the current scene · ' + world.scene.region);
            }
            if (entry.lifeState === 'deceased' && world.scene?.npcs?.some(n => profile(entries, n) === entry)) {
                flag('Deceased but listed in the current scene');
            }
            for (const note of entry.bonds ?? []) {
                const subject = note.match(/^(.+?)\s+—\s+/u)?.[1];
                if (subject && !profile(entries, subject) && !/^(you|player|pc|me)$/i.test(subject)) {
                    flag('Relationship without a matching profile · ' + subject);
                }
            }
            if (entry.wrongBelief?.some(b => entry.knows?.some(k => identityKey(k) === identityKey(b)))) {
                flag('A mistaken belief is also recorded as knowledge');
            }
        }
    }
    return issues;
}

const editable = fix => fix?.op === 'codex' || fix?.op === 'rename';

export function codexCorrections(chat, metadata) {
    const result = [];
    function collect(extra, index, message) {
        if (!Array.isArray(extra?.momentum_fixes)) return;
        extra.momentum_fixes.forEach((fix, position) => {
            if (editable(fix)) result.push({ index, position, message, swipe: message?.swipe_id, fix });
        });
    }
    collect(metadata, -1);
    chat.forEach((message, index) => collect(message?.extra, index, message));
    return result.reverse();
}

// Use object identity as well as the swipe and index. Never remove an
// unrelated correction if a message changed while the popup was open.
export function withoutCorrection(context, row) {
    const message = context.chat[row.index];
    const previous = (row.index === -1 ? context.chatMetadata : message?.extra)?.momentum_fixes;
    if (message !== row.message || message?.swipe_id !== row.swipe || !editable(row.fix) ||
        previous?.[row.position] !== row.fix) throw new Error('The correction changed. Reopen the Codex.');
    const next = previous.slice();
    // Later combat corrections use their position as part of their RNG seed.
    next[row.position] = { op: 'undone' };
    while (next.at(-1)?.op === 'undone') next.pop();
    return next;
}

// Only deterministic fixes are offered in bulk. Ambiguous names, identities,
// contradictory facts and life states always stay with the player.
export function reviewRoster(world, tiers, carry, restored) {
    const issues = [];
    const repairs = [];
    const seen = new Map();
    const actors = new Map((tiers.actors ?? []).map(a => [identityKey(a.name), a.id]));
    for (const kind of PROFILE_KINDS) {
        const ids = new Set(world[kind].map(e => e.id));
        for (const e of world[kind]) {
            if (e.apart?.some(id => !ids.has(id))) {
                repairs.push({ op: 'codex', kind, action: 'cleanLinks', from: e.name, id: e.id });
            }
            if (kind !== 'npcs' || !e.actorId) continue;
            if (seen.has(e.actorId)) issues.push(e.name + ' shares a party or enemy ID with ' + seen.get(e.actorId));
            seen.set(e.actorId, e.name);
        }
        for (const e of Array.isArray(carry?.world?.[kind]) ? carry.world[kind] : []) {
            if (!e?.name) continue;
            const copy = restored?.[kind]?.find(p => p.name === e.name && (!e.id || p.id === e.id));
            if (!copy || (e.id && e.id !== copy.id) || (e.actorId && e.actorId !== copy.actorId) ||
                e.publicName !== copy.publicName || e.locks?.some?.(key => !copy.locks?.includes(key))) {
                issues.push('Earlier chat · review carried profile ' + e.name);
            }
        }
    }
    for (const actor of Array.isArray(carry?.engine?.npcActors) ? carry.engine.npcActors : []) {
        if (!actor?.name) continue;
        const carried = profile(restored?.npcs ?? [], actor.name);
        if (carried?.actorId && carried.actorId !== actor.id) issues.push('Earlier chat · conflicting actor ID for ' + actor.name);
    }
    for (const name of tiers.companions ?? []) {
        const actorId = actors.get(identityKey(name));
        const entry = profile(world.npcs, name);
        if (!entry) {
            issues.push(name + ' is in the party without a Codex profile');
            repairs.push({ op: 'codex', kind: 'npcs', action: 'roster', from: name, actorId });
            continue;
        }
        if (identityKey(entry.publicName || entry.name) !== identityKey(name)) issues.push(name + ' is listed under another public name · ' + (entry.publicName || entry.name));
        if (actorId && entry.actorId && actorId !== entry.actorId) issues.push(name + ' has conflicting actor IDs');
        if (entry.archived) {
            issues.push(name + ' is active but archived');
            repairs.push({ op: 'codex', kind: 'npcs', action: 'archive', from: entry.name, id: entry.id, value: false });
        }
    }
    return { issues, repairs };
}
