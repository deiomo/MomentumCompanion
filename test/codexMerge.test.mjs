import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat } from '../modules/engine/core.js';
import { renameProblem } from '../modules/engine/npcIdentity.js';
import { replayWorld, makeStored } from '../modules/trackers/core.js';
import { duplicatePairs, mergeCorrections, mergeEntries } from '../modules/trackers/merges.js';
import { codexCorrections, withoutCorrection } from '../modules/trackers/review.js';

const short = { name: 'Riku', traits: 'kind' };
const full = { name: 'Riku Asmodeius', backstory: 'swordsman' };

function campaign(npcs) {
    const message = { mes: 'Joined. <!-- RPG_JOIN {"name":"Riku","level":4} -->', is_user: false, extra: {} };
    message.extra.momentum_world = makeStored(message, { npcs });
    const chat = [message];
    const read = () => {
        const { state } = replayChat(chat, { pcName: 'Ana' });
        const companions = state.party.slice(1).map(m => m.name);
        const tiers = { companions, actors: state.npcActors, renames: state.npcRenames ?? [] };
        const { world } = replayWorld(chat, { tiers });
        return { state, companions, entries: world.npcs };
    };
    return { read, chat, extra: message.extra };
}

for (const keepShort of [true, false]) {
    for (const rosterOnly of [true, false]) {
        test('Codex merge preserves the active companion, keepShort=' + keepShort + ', rosterOnly=' + rosterOnly, () => {
            const { read, extra, chat } = campaign(rosterOnly ? [full] : [short, full]);
            const { entries, companions, state } = read();
            const [pair] = duplicatePairs(mergeEntries(entries, companions), companions);
            assert.equal(pair.auto, false);
            const pick = keepShort ? { keep: pair.drop, drop: pair.keep } : pair;
            extra.momentum_fixes = mergeCorrections(entries, [pick], companions);
            const after = read();
            assert.deepEqual(after.state.party[1], { ...state.party[1], name: pick.keep.name });
            assert.equal(after.state.npcActors[0].id, state.npcActors[0].id);
            assert.equal(after.entries.length, 1);
            assert.equal(after.entries[0].name, pick.keep.name);
            assert.equal(after.entries[0].backstory, full.backstory);
            assert.ok(after.entries[0].aliases.includes(pick.drop.name));
            if (!rosterOnly) {
                assert.equal(after.entries[0].traits, short.traits);
                assert.equal(after.entries[0].id, entries[0].id);
            }
            extra.momentum_fixes = withoutCorrection({ chat }, codexCorrections(chat)[0]);
            assert.deepEqual(read().entries, entries);
            assert.deepEqual(read().state.party, state.party);
        });
    }
}

test('only explicit merges can target one active companion, never the player or a second companion', () => {
    const state = { party: [{name: 'Ana'}, short] };
    const change = { from: full.name, to: short.name, op: 'rename' };
    assert.ok(renameProblem(state, change));
    change.merge = true;
    assert.equal(renameProblem(state, change), '');
    assert.ok(renameProblem(state, { ...change, to: 'Ana' }));
    state.combat = { enemies: [full] };
    assert.ok(renameProblem(state, change));
    delete state.combat;
    state.party.push(full);
    assert.ok(renameProblem(state, change));
    assert.ok(renameProblem(state, { ...change, from: short.name, to: full.name }));
});

test('bulk corrections save individually and reject overlap, stale pairs and uncertainty', () => {
    const { read, extra, chat } = campaign([short, full, { name: 'Mara' }, { name: 'Mara Quinn' }]);
    const { entries, companions } = read();
    const pairs = duplicatePairs(entries, companions);
    assert.equal(pairs.length, 2);
    assert.throws(() => mergeCorrections(entries, pairs, companions, true), /manual/);
    assert.throws(() => mergeCorrections(entries, [pairs[0], pairs[0]], companions), /once/);
    assert.throws(() => mergeCorrections(entries.slice(1), pairs, companions), /changed/);
    extra.momentum_fixes = mergeCorrections(entries, pairs, companions);
    assert.equal(read().entries.length, 2);
    extra.momentum_fixes = withoutCorrection({ chat }, codexCorrections(chat)[0]);
    assert.equal(read().entries.length, 3);
});

test('automatic matching needs a unique verified public alias and respects exclusions', () => {
    const a = { id: 'old', name: 'Sparrow' };
    const b = { id: 'new', name: 'Mara', aliases: [a.name],
        identities: [{ from: a.name, to: 'Mara', status: 'confirmed', public: true }] };
    const auto = (entries, party = []) => duplicatePairs(entries, party).filter(p => p.auto);
    assert.equal(auto([a,b]).length, 1);
    assert.equal(mergeCorrections([a,b], auto([a,b]), [], true)[0].automatic, true);
    assert.equal(auto([a,b], ['Mara']).length, 0);
    assert.equal(auto([a,b,{ id: 'other', name: 'Mara Quinn' }]).length, 0);
    for (const patch of [{ apart: ['old'] }, { locks: ['traits'] }, { hidden: { Sparrow: [] } },
        { lifeState: 'deceased' }, { identities: [] }, { identities: [{ ...b.identities[0], public: false }] },
        { identities: [{ ...b.identities[0], status: 'suspected' }] }]) {
        assert.equal(auto([a, { ...b, ...patch }]).length, 0);
    }
    assert.equal(auto([{ ...a, traits: 'quiet' }, { ...b, traits: 'loud' }]).length, 0);
});

test('manual merge uses reviewed scalar fields, preserves locks and rejects oversized lists', () => {
    const { read, extra } = campaign([{ ...short, role: 'Guard', tone: 'Quiet' }, { ...full, role: 'Baker', tone: 'Loud' }]);
    const { entries, companions } = read();
    const [drop, keep] = entries;
    const pair = { drop, keep, take: ['role'] };
    extra.momentum_fixes = mergeCorrections(entries, [pair], companions);
    assert.equal(read().entries.length, 1);
    assert.equal(read().entries[0].role, 'Guard');
    assert.equal(read().entries[0].tone, 'Loud');
    assert.equal(read().state.party[1].name, keep.name);
    keep.locks = ['role'];
    assert.throws(() => mergeCorrections(entries, [pair], companions), /conflicting fields/);
    drop.memories = Array.from({ length: 8 }, (_, i) => 'memory ' + i);
    keep.memories = ['One more'];
    assert.throws(() => mergeCorrections(entries, [pair], companions), /Shorten/);
});
