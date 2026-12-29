import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, hashString } from '../modules/engine/core.js';
import { makeStored, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { mergeCorrections, duplicatePairs } from '../modules/trackers/merges.js';
import { codexCorrections, reviewRoster, scanCodex } from '../modules/trackers/review.js';
import { prefixKeys, requestKey, staleReports, undoDependencies, undoPlan, restorePlan, takeSnapshot, saveTimeline } from '../modules/trackers/timeline.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';

function reply(mes, ...npcs) {
    const m = { mes, send_date: '2026-12-01T10:00:' + String(hashString(mes) % 60).padStart(2, '0'), is_user: false, extra: {}, swipe_id: 0, swipe_info: [{ extra: { other: true } }, {}] };
    if (npcs.length) m.extra.momentum_world = makeStored(m, { npcs });
    return m;
}

function read(chat, cache) {
    const { state } = replayChat(chat, { pcName: 'Ana', cache: cache?.engine });
    const tiers = { actors: state.npcActors, companions: state.party.slice(1).map(n => n.name),
        renames: state.npcRenames ?? [], repairs: state.npcRepairs };
    return { state, tiers, ...replayWorld(chat, { tiers, cache: cache?.world }) };
}

function example() {
    const chat = [reply('Travel.'), reply('<!-- RPG_JOIN {"name":"Riku"} -->', { name: 'Riku', memories: ['The gate'] }),
        reply('At the gate.', { name: 'Riku Asmodeius', secrets: ['Blue key'] }), reply('Dusk.')];
    const { world, tiers } = read(chat);
    const [drop, keep] = world.npcs;
    chat[3].extra.momentum_fixes = mergeCorrections(world.npcs, [{ drop, keep }], tiers.companions);
    return { chat, chatMetadata: {}, saveChat: async () => {} };
}

test('deleting earlier filler preserves the merge, deleting its source or target suspends it in both replays', () => {
    for (const missing of [0, 1]) {
        const { chat } = example();
        const cache = { engine: {}, world: {} };
        const before = read(chat, cache);
        assert.deepEqual(before.tiers.companions, ['Riku Asmodeius']);
        chat.shift();
        assert.equal(read(chat, cache).world.npcs[0].id, before.world.npcs[0].id);
        const removed = chat.splice(missing, 1)[0];
        const after = read(chat, cache);
        assert.deepEqual(after.tiers.companions, missing ? ['Riku'] : []);
        assert.equal(after.world.npcs.length, 1);
        assert.equal(after.suspended.length, 1);
        assert.deepEqual(after, read(chat));
        chat.splice(missing, 0, removed);
        assert.deepEqual(read(chat, cache).tiers.companions, ['Riku Asmodeius']);
    }
});

test('a different swipe of the same dated reply cannot inherit the old profile correction', () => {
    const { chat } = example();
    const cache = { engine: {}, world: {} };
    assert.equal(read(chat, cache).suspended.length, 0);
    chat[1].swipe_id++;
    const changed = read(chat, cache);
    assert.equal(changed.world.npcs.length, 2);
    assert.equal(changed.suspended.length, 1);
    assert.deepEqual(changed.tiers.companions, ['Riku']);
});

test('legacy position-based IDs still match on their original timeline', () => {
    const { chat } = example();
    const fix = chat[3].extra.momentum_fixes[0];
    fix.id = 'npcs-' + hashString('1|riku').toString(36);
    fix.targetId = 'npcs-' + hashString('2|riku asmodeius').toString(36);
    assert.deepEqual(read(chat).tiers.companions, ['Riku Asmodeius']);
});

test('current note sources survive merges without exposing secrets, rewind and carry mark the correct origin', () => {
    const { chat } = example();
    const { world } = read(chat);
    const npc = world.npcs[0];
    assert.deepEqual(npc.sources.map(s => [s.value, s.at]), [['The gate', 1], ['Blue key', 2]]);
    assert.doesNotMatch(buildWorldPrompt(world), /Blue key/);
    const start = snapshotWorld(world);
    assert.equal(start.npcs[0].sources, undefined);
    const carried = replayWorld([], { start }).world.npcs[0];
    assert.ok(carried.sources.every(s => s.at === -1));
    assert.ok(carried.history.every(h => h.at === -1));
    chat.length = 2;
    assert.deepEqual(read(chat).world.npcs[0].sources.map(s => s.value), ['The gate']);
});

for (const choice of ['source', 'destination', 'remove']) {
    test('undo merge with later edits, locks and archive across swipes · ' + choice, async () => {
        const ctx = example();
        const { chat } = ctx;
        const fix = chat[3].extra.momentum_fixes[0];
        const edit = { op: 'codex', action: 'edit', kind: 'npcs', from: fix.to, id: fix.id, fields: { traits: 'Kind' }, locks: ['traits'] };
        const unrelated = { op: 'gold', amount: 2 };
        chat[3].extra.momentum_fixes.push(unrelated, edit);
        chat.push(reply('Later.'));
        chat[4].extra.momentum_fixes = [{ ...edit, action: 'archive', value: true }];
        const rows = codexCorrections(chat);
        const row = rows.at(-1);
        const affected = undoDependencies(rows, row);
        assert.equal(affected.length, 2);
        assert.throws(() => undoPlan(ctx, row, choice), /changed/);
        await saveTimeline(ctx, undoPlan(ctx, row, choice, affected));
        assert.equal(chat[3].extra.momentum_fixes[1], unrelated);
        assert.equal(chat[3].swipe_info[1].extra, undefined);
        assert.equal(chat[3].swipe_info[0].extra.other, true);
        const { world, suspended } = read(chat);
        assert.equal(suspended.length, 0);
        for (const [i, npc] of world.npcs.entries()) {
            if (choice === ['source', 'destination'][i]) {
                assert.equal(npc.traits, 'Kind');
                assert.deepEqual(npc.locks, ['traits']);
                assert.equal(npc.archived, true);
            } else assert.equal(npc.traits, undefined);
        }
    });
}

test('undo refuses a changed dependency or a different swipe and disables automatic merging on successful undo', async () => {
    const ctx = example();
    const row = codexCorrections(ctx.chat)[0];
    row.fix.automatic = true;
    ctx.chatMetadata.momentum_auto_merge = true;
    row.message.swipe_id = 1;
    assert.throws(() => undoPlan(ctx, row, 'remove'), /changed/);
    row.message.swipe_id = 0;
    const plan = undoPlan(ctx, row, 'remove');
    await saveTimeline(ctx, plan);
    assert.equal(ctx.chatMetadata.momentum_auto_merge, false);
});

test('failed multi-message save rolls back metadata, tracker data, correction and swipe mirrors', async () => {
    const ctx = example();
    const original = structuredClone(ctx.chat);
    ctx.saveChat = async () => { throw Error('Disk full'); };
    await assert.rejects(saveTimeline(ctx, new Map([[-1, { momentum_auto_merge: false }], [1, { momentum_world: undefined }],
        [3, { momentum_fixes: [] }]])), /Disk full/);
    assert.deepEqual(ctx.chat, original);
    assert.deepEqual(ctx.chatMetadata, {});
});

test('snapshots restore only Codex data through the saved point and reject timeline or command conflicts', async () => {
    const ctx = example();
    ctx.chatMetadata.momentum_npc_pins = { riku: 'major' };
    const snap = takeSnapshot(ctx);
    const { chat } = ctx;
    const last = chat.at(-1);
    last.swipe_id++;
    assert.throws(() => restorePlan(ctx, snap), /swipes/);
    last.swipe_id--;
    last.extra.momentum_fixes = [{ op: 'hp' }];
    assert.throws(() => restorePlan(ctx, snap), /combat/);
    last.extra.momentum_fixes.unshift({ op: 'undone' });
    delete ctx.chatMetadata.momentum_npc_pins;
    delete chat[1].extra.momentum_world;
    chat.push(reply('Next day', { name: 'Kaori' }));
    await saveTimeline(ctx, restorePlan(ctx, snap));
    assert.deepEqual(ctx.chatMetadata.momentum_npc_pins, { riku: 'major' });
    assert.equal(last.extra.momentum_fixes[1].op, 'hp');
    assert.deepEqual(read(chat).world.npcs.map(n => n.name), ['Riku Asmodeius', 'Kaori']);
});

test('staleness detects earlier prose, deletions, swipe switches and direct edits while tolerating appends', () => {
    const ctx = example();
    const { chat } = ctx;
    const keys = prefixKeys(chat);
    for (const i of [1, 2]) chat[i].extra.momentum_world.prefix = keys[i];
    const key = requestKey(ctx, 2);
    chat.push(reply('Later'));
    assert.equal(requestKey(ctx, 2), key);
    assert.deepEqual(staleReports(chat), []);
    chat[0].swipe_id++;
    assert.equal(staleReports(chat).length, 2);
    assert.notEqual(requestKey(ctx, 2), key);
    chat[0].swipe_id--;
    chat[1].mes += ' Revised';
    assert.deepEqual(staleReports(chat).map(r => r.reason), ['Reply edited', 'Earlier story changed']);
    chat.splice(1, 1);
    assert.equal(staleReports(chat)[0].index, 1);
    const version = requestKey(ctx, 1);
    ctx.chatMetadata.momentum_npc_pins = { eva: 'minor' };
    assert.notEqual(requestKey(ctx, 1), version);
});

test('repair creates only a missing companion profile and does not resurrect a deleted recruit', () => {
    const chat = [reply('<!-- RPG_JOIN {"name":"Riku"} -->'), reply('Next.')];
    const { world, tiers } = read(chat);
    const report = reviewRoster(world, tiers);
    assert.deepEqual(report.repairs.map(f => f.action), ['roster']);
    chat[1].extra.momentum_fixes = report.repairs;
    const repaired = read(chat);
    assert.equal(repaired.world.npcs[0].actorId, tiers.actors[0].id);
    assert.deepEqual(reviewRoster(repaired.world, repaired.tiers).repairs, []);
    chat.shift();
    assert.equal(read(chat).world.npcs.length, 0);
    assert.equal(read(chat).suspended.length, 1);
});

test('health check flags carry conflicts without automatically guessing an identity', () => {
    const { world, tiers } = read(example().chat);
    const carry = { world: snapshotWorld(world), engine: { npcActors: [{ name: 'Riku Asmodeius', id: 'actor-1-wrong' }] } };
    const restored = replayWorld([], { start: carry.world }).world;
    const report = reviewRoster(world, tiers, carry, restored);
    assert.match(report.issues.join(' '), /conflicting actor/);
    assert.deepEqual(report.repairs, []);
    assert.equal(duplicatePairs([{name: 'Riku'}, {name: 'Riku Asmodeius'}])[0].reason, 'Shared name or prefix');
    assert.equal(duplicatePairs([{name: 'Mara'}, {name: 'Eve', nickname:'Mara'}])[0].reason, 'Matching nickname');
});

test('a missing profile suspends its death correction in the roster and Codex', () => {
    const chat = [reply('Beyond the gate.', { name: 'Sora' }), reply('A loss.')];
    const { id } = read(chat).world.npcs[0];
    chat[1].extra.momentum_fixes = [
        { op: 'gold', amount: 1 },
        { op: 'codex', action: 'edit', kind: 'npcs', id, from: 'Sora', fields: { lifeState: 'deceased' } },
    ];
    assert.equal(read(chat).state.npcLife[0].lifeState, 'deceased');
    chat.shift();
    const { state, world, suspended } = read(chat);
    assert.equal(state.npcLife?.length ?? 0, 0);
    assert.equal(world.npcs.length, 0);
    assert.equal(suspended[0].position, 1);
});

test('local repairs leave an ambiguous location untouched and restore an archived companion', () => {
    const chat = [reply('<!-- RPG_JOIN {"name":"Mina"} -->', { name: 'Mina' }), reply('At the harbor.')];
    chat[1].extra.momentum_world = makeStored(chat[1], {
        scene: { location: 'Harbor', region: 'East' }, locations: [{ name: 'Harbor', region: 'West' }],
    });
    const { id } = read(chat).world.npcs[0];
    chat[1].extra.momentum_fixes = [{ op: 'codex', action: 'archive', kind: 'npcs', id, from: 'Mina', value: true }];
    const { world, tiers } = read(chat);
    assert.ok(scanCodex(world).some(r => r.reason.includes('Region differs')));
    const { repairs } = reviewRoster(world, tiers);
    assert.deepEqual(repairs.map(r => r.action), ['archive']);
    chat[1].extra.momentum_fixes.push(...repairs);
    const repaired = read(chat);
    assert.equal(!!repaired.world.npcs[0].archived, false);
    assert.equal(repaired.world.locations[0].region, 'West');
});

test('undo aborts when a dependent edit moves to a different active swipe', () => {
    const ctx = example();
    const fix = ctx.chat[3].extra.momentum_fixes[0];
    const later = reply('Evening.');
    later.extra.momentum_fixes = [{ op: 'codex', action: 'archive', kind: 'npcs', id: fix.id, from: fix.to, value: true }];
    ctx.chat.push(later);
    const rows = codexCorrections(ctx.chat);
    const affected = undoDependencies(rows, rows[1]);
    later.swipe_id++;
    assert.throws(() => undoPlan(ctx, rows[1], 'remove', affected), /changed/);
});

test('restorePlan pads earlier trimmed slots with undone markers instead of sparse array holes', () => {
    const msg = reply('At the inn.', { name: 'Mina' });
    const { id } = read([msg]).world.npcs[0];
    msg.extra.momentum_fixes = [
        { op: 'undone' },
        { op: 'undone' },
        { op: 'codex', action: 'archive', kind: 'npcs', id, from: 'Mina', value: true },
    ];
    const ctx = { chat: [msg], chatMetadata: {} };
    const snap = takeSnapshot(ctx);
    msg.extra.momentum_fixes = [];
    const changes = restorePlan(ctx, snap);
    const restored = changes.get(0).momentum_fixes;
    assert.equal(restored.length, 3);
    assert.deepEqual(restored[0], { op: 'undone' });
    assert.deepEqual(restored[1], { op: 'undone' });
    assert.equal(0 in restored && 1 in restored, true, 'array must have no sparse holes');
    assert.equal(restored[2].action, 'archive');
});
