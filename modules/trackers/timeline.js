// Timeline operations work on the active swipe. Never splice other fixes:
// their positions are part of the combat RNG seeds.
import { hashString } from '../engine/tags.js';
import { identityKey, isSystemMessage } from '../engine/text.js';
import { codexCorrections, withoutCorrection } from './review.js';

const editable = fix => fix?.op === 'codex' || fix?.op === 'rename';
const key = message => [message?.send_date, message?.name, !!message?.is_user, message && isSystemMessage(message), message?.swipe_id ?? 0, message?.mes];
export const messageKey = message => hashString(JSON.stringify(key(message))).toString(36);

// A prefix digest catches changes outside the small recent-message window.
// Saved provenance covers prose; in-flight checks also cover tracker inputs.
export function prefixKeys(chat, end = chat.length - 1) {
    const keys = ['start'];
    for (let i = 0; i <= end; i++) keys.push(hashString(keys[i] + '/' + messageKey(chat[i])).toString(36));
    return keys;
}

export function requestKey(context, end) {
    const meta = context.chatMetadata;
    let digest = hashString(JSON.stringify([context.name1, context.name2, meta?.momentum_carry, meta?.momentum_fixes, meta?.momentum_npc_pins]));
    for (let i = 0; i <= end; i++) {
        const m = context.chat[i];
        const extra = m?.extra;
        digest = hashString(JSON.stringify([digest, key(m), !!m?.is_system, !!extra?.tool_invocations, extra?.momentum_world, extra?.momentum_fixes,
            extra?.momentum_identity, extra?.momentum_rules, extra?.momentum_encounter]));
    }
    return digest;
}

export function staleReports(chat) {
    const keys = prefixKeys(chat);
    const stale = [];
    chat.forEach((m, index) => {
        const report = m?.extra?.momentum_world;
        if (!report || m.is_user || isSystemMessage(m)) return;
        const reason = report.hash !== hashString(m.mes ?? '') ? 'Reply edited' :
            report.prefix && report.prefix !== keys[index] ? 'Earlier story changed' : '';
        if (reason) stale.push({ index, reason, message: m, key: messageKey(m), report });
    });
    return stale;
}

export function undoDependencies(rows, row) {
    if (row.fix.action === 'separate' || (!row.fix.to && row.fix.action !== 'roster')) return [];
    const names = new Set([identityKey(row.fix.to || row.fix.from)]);
    const ids = new Set([row.fix.id, row.fix.targetId].filter(Boolean));
    const affected = [];
    for (const later of [...rows].reverse()) {
        if (later.index < row.index || (later.index === row.index && later.position <= row.position)) continue;
        const f = later.fix;
        if ((f.kind ?? 'npcs') !== (row.fix.kind ?? 'npcs')) continue;
        const depends = (name, id) => {
            if (id && ids.has(id)) return true;
            // Legacy corrections refer to positions. Edits saved after an
            // upgrade can refer to the same profile by its stable ID.
            const legacy = [...ids].some(key => /^(npcs|locations)-[a-z0-9]+$/.test(key));
            return (!id || !ids.size || legacy) && name && names.has(identityKey(name));
        };
        if (!depends(f.from, f.id) && !depends(f.to, f.targetId)) continue;
        affected.push(later);
        if (f.to && f.action !== 'separate') {
            names.add(identityKey(f.to));
            if (f.id) ids.add(f.id);
            if (f.targetId) ids.add(f.targetId);
        }
    }
    return affected;
}

export function undoPlan(context, row, choice, expected = []) {
    const affected = undoDependencies(codexCorrections(context.chat, context.chatMetadata), row);
    if (affected.length !== expected.length || affected.some((r, i) =>
        r.fix !== expected[i].fix || r.message !== expected[i].message || r.swipe !== expected[i].swipe ||
        r.index !== expected[i].index || r.position !== expected[i].position)) {
        throw new Error('Later corrections changed. Review the undo again.');
    }
    const changes = new Map([[row.index, { momentum_fixes: withoutCorrection(context, row) }]]);
    const target = choice === 'source' ? [row.fix.from, row.fix.id] :
        choice === 'destination' ? [row.fix.to, row.fix.targetId] : null;
    if (affected.length && !target && choice !== 'remove') throw new Error('Choose what to do with later corrections.');
    for (const next of affected) {
        withoutCorrection(context, next); // Also validates the original swipe and object identity.
        const original = next.message?.extra ?? context.chatMetadata;
        const patch = changes.get(next.index) ?? { momentum_fixes: original.momentum_fixes.slice() };
        if (target && (!target[1] || target[1].startsWith('party:') || !['edit', 'archive'].includes(next.fix.action))) {
            throw new Error('Undo the later identity changes first.');
        }
        patch.momentum_fixes[next.position] = target
            ? { ...next.fix, from: target[0], id: target[1] } : { op: 'undone' };
        changes.set(next.index, patch);
    }
    for (const patch of changes.values()) {
        while (patch.momentum_fixes.at(-1)?.op === 'undone') patch.momentum_fixes.pop();
    }
    if (row.fix.automatic || affected.some(r => r.fix.automatic)) {
        changes.set(-1, { ...changes.get(-1), momentum_auto_merge: false, momentum_merge_profile: '' });
    }
    return changes;
}

// Snapshot only tracker data and correction slots. Dialogue, other extensions,
// encounter rolls and non-Codex commands are never restored from a snapshot.
function capture(extra) {
    const fixes = [];
    extra?.momentum_fixes?.forEach((fix, i) => { if (editable(fix)) fixes.push([i, fix]); });
    return { fixes, report: extra?.momentum_world };
}

export function takeSnapshot(context) {
    const { chat, chatMetadata: meta } = context;
    return structuredClone({
        at: Date.now(), pins: meta.momentum_npc_pins, initial: capture(meta),
        messages: chat.map(message => ({ key: messageKey(message), ...capture(message.extra) })),
    });
}

export function restorePlan(context, snapshot) {
    const { chat, chatMetadata: meta } = context;
    const changes = new Map();
    const restore = (i, extra, saved) => {
        const fixes = (extra?.momentum_fixes ?? []).map(f => editable(f) ? { op: 'undone' } : f);
        for (const [position, fix] of saved.fixes) {
            if (!Number.isInteger(position) || position < 0 || position > 100000 || !editable(fix)) throw new Error('Invalid snapshot.');
            if (fixes[position] && fixes[position].op !== 'undone') throw new Error('A combat correction occupies that slot.');
            while (fixes.length < position) fixes.push({ op: 'undone' });
            fixes[position] = structuredClone(fix);
        }
        while (fixes.at(-1)?.op === 'undone') fixes.pop();
        const patch = {};
        if (fixes.length || extra?.momentum_fixes) patch.momentum_fixes = fixes;
        if (i >= 0 && (extra?.momentum_world || saved.report)) patch.momentum_world = structuredClone(saved.report);
        if (i < 0) patch.momentum_npc_pins = structuredClone(snapshot.pins);
        if (Object.keys(patch).length) changes.set(i, patch);
    };
    restore(-1, meta, snapshot.initial);
    snapshot.messages.forEach((saved, i) => {
        if (!chat[i] || saved.key !== messageKey(chat[i])) throw new Error('The saved messages or swipes changed. Restore the original timeline first.');
        restore(i, chat[i].extra, saved);
    });
    return changes;
}

// One save for a whole batch. Mirror corrections on active swipes and roll
// back all touched values in memory on error, including metadata-only chats.
export async function saveTimeline(context, changes) {
    const rollback = [];
    const replace = (object, key, value) => {
        const existed = Object.hasOwn(object, key);
        const previous = object[key];
        rollback.push(() => {
            if (object[key] !== value) return;
            if (existed) object[key] = previous;
            else delete object[key];
        });
        if (value === undefined) delete object[key];
        else object[key] = value;
    };
    try {
        for (const [index, patch] of changes) {
            if (index === -1) {
                for (const [key, value] of Object.entries(patch)) replace(context.chatMetadata, key, value);
                continue;
            }
            const m = context.chat[index];
            if (!m) throw new Error('Message missing. Reopen the Codex.');
            if (!m.extra) replace(m, 'extra', {});
            for (const [key, value] of Object.entries(patch)) replace(m.extra, key, value);
            const swipe = m.swipe_info?.[m.swipe_id];
            if (swipe && typeof swipe === 'object') {
                const next = { ...swipe.extra, ...patch };
                for (const key of Object.keys(patch)) if (patch[key] === undefined) delete next[key];
                replace(swipe, 'extra', structuredClone(next));
            }
        }
        if (changes.size === 1 && changes.has(-1) && context.saveMetadata) await context.saveMetadata();
        else await context.saveChat();
    } catch (err) {
        for (const undo of rollback.reverse()) undo();
        throw err;
    }
}
