import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, snapshotState, parseFixCommand } from '../modules/engine/core.js';
import { makeStored, normalizeUpdate, replayWorld, snapshotWorld } from '../modules/trackers/core.js';

const tag = (event, data) => '<!-- RPG_' + event + ' ' + JSON.stringify(data) + ' -->';
const gm = (mes, scene, fixes) => ({ mes, extra: {
    momentum_world: scene && makeStored({ mes }, normalizeUpdate({ scene })), momentum_fixes: fixes,
} });
const save = data => JSON.parse(JSON.stringify(data));

test('chapter transfer preserves explicit damage and non-offensive items with explosive names', () => {
    const items = [
        { item: 'Smoke Bomb', damage: true },
        { item: 'Flashbang', damage: true, inflict: 'BURNING' },
        { item: 'Fire Grenade', offense: false, consumable: true },
        { item: 'Sleep Grenade' },
    ];
    const { state } = replayChat([gm(items.map(item => tag('GIVE', item)).join(''))]);
    assert.equal(state.inventory.length, 4);
    assert.equal(state.inventory[0].offense, 'area');
    assert.notEqual(state.inventory[0].damage, false);
    assert.equal(state.inventory[2].offense, undefined);
    assert.equal(state.inventory[3].damage, false);
    const restored = replayChat([], { carry: save(snapshotState(state)) }).state;
    assert.deepEqual(restored.inventory, state.inventory);
});

test('a badge correction survives continuation until travel or an explicit scene decision', () => {
    const chat = [gm(tag('SCENE', { location: 'Bay' }), null, [{ op: 'scene', zone: 'Dangerous' }])];
    const carry = save(snapshotState(replayChat(chat).state));
    const start = save(snapshotWorld(replayWorld(chat).world));
    const stale = gm('The fog clears.', { location: 'Bay', zone: 'Safe' });
    for (const [extra, zone] of [
        [[], 'Dangerous'],
        [[gm('We enter.', { location: 'Shelter', zone: 'Safe' })], 'Safe'],
        [[gm(tag('SCENE', { zone: 'Safe' }))], 'Safe'],
    ]) {
        const next = [stale, ...extra];
        assert.equal(replayChat(next, { carry }).state.scene.zone, zone);
        assert.equal(replayWorld(next, { start }).world.scene.zone, zone);
    }
});

test('malformed scene flags fall back to valid tracker fields and accepted aliases agree', () => {
    const chat = [gm(tag('SCENE', { place: 'Bay', zone: '???', activity: 'unclear', captivity: 'Captive' }),
        { location: 'Boat', activity: 'Resting', zone: 'Dangerous', captive: false })];
    const expected = { location: 'Bay', activity: 'Resting', zone: 'Dangerous', captive: true };
    assert.deepEqual(replayWorld(chat).world.scene, expected);
    assert.deepEqual(replayChat(chat).state.scene, expected);
});

test('payments and manual corrections cannot create an imprecise balance before continuation', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const chat = [gm(tag('GOLD', { amount: max - 1 })), gm(tag('GOLD', { amount: 500 })),
        gm('A torn receipt.', null, [{ op: 'gold', value: 1e25 }]), gm(tag('GOLD', { amount: -12 }))];
    const { state } = replayChat(chat);
    assert.equal(state.gold, max - 13);
    assert.equal(replayChat([], { carry: save(snapshotState(state)) }).state.gold, state.gold);
    assert.equal(parseFixCommand('gold 9999999999999999999999'), null);
});

test('a victory at the level ceiling does not grant temporary levels or HP', () => {
    const carry = { level: 2000, xp: 79999, party: [
        { pc: true, hp: 8016, maxHp: 8016, lvBonus: 7996 },
        { name: 'Mira', level: 2000, xp: 79999, hp: 8012, maxHp: 8012, lvBonus: 7996 },
        { name: 'Ren', level: 1999, xp: 79959, hp: 9998, maxHp: 9998, lvBonus: 7992 },
    ] };
    const chat = [gm(tag('ENCOUNTER', { enemies: ['Guard'] })), gm(tag('JOIN', { name: 'Guard' }))];
    const { state } = replayChat(chat, { carry });
    assert.equal(state.aftermath.outcome, 'victory');
    assert.equal(state.level, 2000);
    assert.equal(state.xp, 79999);
    assert.equal(state.party[1].xp, 79999);
    assert.deepEqual(state.party.slice(0, 3).map(m => m.maxHp), [8016, 8012, 9999]);
    assert.equal(state.party[2].lvBonus, 7993);
    const stats = s => s.party.map(({ level, xp, hp, maxHp, lvBonus }) => ({ level, xp, hp, maxHp, lvBonus }));
    assert.deepEqual(stats(replayChat([], { carry: save(snapshotState(state)) }).state), stats(state));
});

test('tracker previews and the live Codex never share a cached life decision on an untracked reply', () => {
    const chat = [gm('The messenger returns.')];
    const start = { npcs: [{ name: 'Ada', lifeState: 'deceased' }] };
    const tiers = { life: [{ name: 'Ada', lifeState: 'alive' }] };
    const cache = {};
    for (const skipStoredAt of [-1, 0, -1]) {
        const options = { start, tiers, skipStoredAt };
        const fresh = replayWorld(chat, options);
        assert.equal(fresh.world.npcs[0].lifeState, skipStoredAt === 0 ? 'deceased' : 'alive');
        assert.deepEqual(replayWorld(chat, { ...options, cache }), fresh);
    }
});
