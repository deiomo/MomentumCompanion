// Diagnostics are read-only. A matching first name is a review lead, never
// sufficient evidence to link two profiles.
import { identityKey } from '../engine/text.js';
import { PROFILE_KINDS, profile, suggestions } from './profiles.js';

export function scanCodex(world) {
    const issues = [];
    for (const kind of PROFILE_KINDS) {
        const entries = world[kind];
        const ids = new Set(entries.map(e => e.id));
        const seen = new Set();
        for (const entry of entries) {
            const flag = reason => issues.push({ kind, entry, reason });
            for (const other of suggestions(entries, entry)) {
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
