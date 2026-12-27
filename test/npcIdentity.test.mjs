import test from 'node:test';
import assert from 'node:assert/strict';
import { findMember, parseFixCommand, replayChat, snapshotState } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { makeStored, normalizeUpdate, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { buildTrackerRequest, buildWorldPrompt } from '../modules/trackers/prompt.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (type, data) => '<!-- RPG_' + type + ' ' + JSON.stringify(data) + ' -->';
const ai = (mes, update) => ({ mes, is_user: false, extra: update ? { momentum_world: makeStored({ mes }, normalizeUpdate(update)) } : {} });
const user = mes => ({ mes, is_user: true });
const options = { pcName: 'Alex', forgiving: true };
const role = 'Pointman 2';
const reveal = tag('RENAME', { from: role, to: 'Tomas' });
const join = name => tag('JOIN', { name });
const recruit = () => [
    ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: role, level: 4 }] })),
    ai(join(role), { scene: { location: 'Depot', npcs: [role] }, npcs: [{ name: role, traits: 'loyal', psychology: 'quiet' }] }),
];
function play(chat, { cache, worldCache, pins, carry, start, ...rules } = {}) {
    const { state } = replayChat(chat, { ...options, cache, carry, ...rules });
    const tiers = { party: state.npcLog.party, foes: state.npcLog.foes, renames: state.npcRenames ?? [], pins };
    const { world } = replayWorld(chat, { tiers, cache: worldCache, start, upTo: rules.upTo });
    return { state, world };
}

test('a recruited numbered enemy reveals his name without losing his slot, stats or Codex history', () => {
    const chat = [...recruit(), ai(tag('EQUIP', { target: role, item: 'Service rifle', slot: 'ranged', atk: 4 }))];
    chat.at(-1).extra.momentum_fixes = [parseFixCommand('hp Pointman 2 11')];
    const before = play(chat).state.party[1];
    assert.equal(before.level, 4);
    assert.equal(before.hp, 11);
    assert.equal(before.equipment.ranged.name, 'Service rifle');
    chat.push(user('What is your name?'), ai('Tomas. ' + reveal, {
        npcs: [{ name: 'Tomas', sociology: 'scout' }], scene: { npcs: [role, 'Tomas'] },
    }));
    const { state, world } = play(chat);
    assert.deepEqual(state.party.map(m => m.name), ['Alex', 'Tomas']);
    assert.deepEqual(state.party[1], { ...before, name: 'Tomas' });
    assert.equal(findMember(state, role), state.party[1]);
    assert.deepEqual(state.npcLevels, [{ name: 'Tomas', level: 4, xp: before.xp, actorId: before.actorId }]);
    assert.deepEqual(state.npcLog.party, ['Tomas']);
    assert.deepEqual(world.scene.npcs, ['Tomas']);
    assert.equal(world.npcs.length, 1);
    assert.equal(world.npcs[0].majorWhy, 'party');
    assert.equal(world.npcs[0].traits, 'loyal');
    assert.equal(world.npcs[0].sociology, 'scout');
    assert.deepEqual(world.npcs[0].aliases, [role]);
    assert.match(buildStatePrompt(state), /Pointman 2 → Tomas/);
    assert.match(buildWorldPrompt(world), /Tomas \(formerly Pointman 2\)/);
});

test('existing duplicate profiles merge via a message correction, and undo restores the split', () => {
    const chat = [...recruit(), ai('I’m Tomas.', { npcs: [{ name: 'Tomas', psychology: 'outgoing', nickname: 'Tom' }] })];
    const opts = { cache: {}, worldCache: {}, pins: { pointman2: 'minor' } };
    const before = play(chat, opts);
    assert.equal(before.world.npcs.length, 2);
    const fix = parseFixCommand('rename Pointman 2 -> Tomas');
    assert.deepEqual(fix, { op: 'rename', from: role, to: 'Tomas' });
    chat.at(-1).extra.momentum_fixes = [fix];
    const { state, world } = play(chat, opts);
    assert.equal(state.party[1].name, 'Tomas');
    assert.equal(world.npcs.length, 1);
    assert.equal(world.npcs[0].traits, 'loyal');
    assert.equal(world.npcs[0].psychology, 'outgoing');
    assert.equal(world.npcs[0].nickname, 'Tom');
    assert.equal(world.npcs[0].major, false);
    assert.deepEqual(world.npcs[0].seen, ['depot']);
    assert.deepEqual(replayWorld(chat).world.npcs[0].aliases, [role]);
    delete chat.at(-1).extra.momentum_fixes;
    assert.deepEqual(play(chat, opts), before);
});

test('late tracker-only identity updates invalidate the combat cache, edits and earlier swipes drop them', () => {
    const chat = [...recruit(), user('Your name?'), ai('Tomas.')];
    const opts = { cache: {}, worldCache: {} };
    const before = play(chat, opts);
    for (const labels of [{ previousName: role }, { nickname: role }, { aliases: [role] }]) {
        chat.at(-1).extra.momentum_world = makeStored(chat.at(-1), normalizeUpdate({ npcs: [{ name: 'Tomas', ...labels }] }));
        // Pre-evidence saves did not include a version marker.
        delete chat.at(-1).extra.momentum_world.identityVersion;
        const linked = play(chat, opts);
        assert.equal(linked.state.party[1].name, 'Tomas');
        assert.deepEqual(linked.world.npcs.map(n => n.name), ['Tomas']);
        assert.deepEqual(linked.world.npcs[0].aliases, [role]);
        assert.deepEqual(linked, play(chat));
        assert.equal(play(chat, { ...opts, upTo: 2 }).state.party[1].name, role);
        chat.at(-1).mes = 'He refuses to answer.';
        assert.deepEqual(play(chat, opts), before);
        chat.at(-1).mes = 'Tomas.';
    }
    chat.at(-1).extra = {};
    assert.deepEqual(play(chat, opts), before);
});

test('old labels survive carry-over, do not duplicate a recruit and route later updates to the right profile', () => {
    const original = play([...recruit(), ai(reveal), ai(tag('RENAME', { from: 'Tomas', to: 'Tomás Cruz' }))]);
    const carry = snapshotState(original.state);
    carry.party[1].xp = 37;
    const start = snapshotWorld(original.world);
    const chat = [
        ai(join(role), { scene: { npcs: [role] }, npcs: [{ name: role, traits: 'alert' }] }),
        ai(tag('LEAVE', { name: 'Tomás Cruz' })), ai(join(role)),
    ];
    const { state, world } = play(chat, { carry, start });
    assert.deepEqual(state.party.map(m => m.name), ['Alex', 'Tomás Cruz']);
    assert.equal(state.party[1].xp, 37);
    assert.equal(state.party[1].level, 4);
    assert.deepEqual(world.npcs.map(n => n.name), ['Tomás Cruz']);
    assert.equal(world.npcs[0].traits, 'alert');
    assert.deepEqual(world.scene.npcs, ['Tomás Cruz']);
    assert.deepEqual(world.npcs[0].aliases, ['Tomas', role]);
    assert.match(buildWorldPrompt({ ...world, scene: null }, { mentions: 'I ask Pointman 2 about it.' }), /alert/);
    assert.match(buildTrackerRequest(world, [], ['Tomás Cruz'])[1].content, /Current party companions: Tomás Cruz/);
});

test('same-reply recruitment resolves the enemy before changing their name and redundant joins keep existing stats', () => {
    for (const content of [join(role) + reveal, reveal + join('Tomas'), tag('JOIN', { name: 'Tomas', previousName: role })]) {
        const { state } = play([recruit()[0], ai(content)]);
        assert.equal(state.combat, null);
        assert.equal(state.party[1].name, 'Tomas');
        assert.equal(state.party[1].level, 4);
    }
    const { state } = play([...recruit(), ai(tag('LEAVE', { name: role }) + join('Tomas') + reveal)]);
    assert.equal(state.party.length, 2);
    assert.equal(state.party[1].level, 4);
});

test('forgiving recovery requires an attributed introduction by a numbered recruit', () => {
    for (const text of ['Pointman 2: “My name is Tomas.”', 'Pointman 2’s real name is Tomas.', 'Pointman 2 replies, "Name’s Tomas."']) {
        const chat = [...recruit(), ai(text)];
        assert.equal(play(chat).state.party[1].name, 'Tomas');
        assert.equal(play(chat, { forgiving: false }).state.party[1].name, role);
    }
    for (const text of ['My name is Tomas.', 'Pointman 1: "My name is Tomas."', 'If Pointman 2’s name is Tomas.', 'Pointman 2: "My name is not Tomas."', '[PLAN]Pointman 2’s name is Tomas.[/PLAN]']) {
        assert.equal(play([...recruit(), ai(text)]).state.party[1].name, role);
    }
});

test('reject ambiguous or unsafe renames, player input, OOC and collisions with existing actors', () => {
    for (const to of ['Alex', 'PC', 'party', '__proto__', 'all', ' ', 'T'.repeat(41), '<b>Tomas</b>']) {
        assert.equal(play([...recruit(), ai(tag('RENAME', { from: role, to }))]).state.party[1].name, role);
    }
    const conflicting = reveal + tag('RENAME', { from: role, to: 'Someone Else' });
    for (const extra of [[ai(conflicting)], [user(reveal)], [user('((OOC: names?))'), ai(reveal)]]) {
        assert.equal(play([...recruit(), ...extra]).state.party[1].name, role);
    }
    const chat = [...recruit(), ai(join('Tomas'), { npcs: [{ name: 'Tomas' }] }), ai(reveal)];
    const { state, world } = play(chat);
    assert.deepEqual(state.party.map(m => m.name), ['Alex', role, 'Tomas']);
    assert.deepEqual(world.npcs.map(n => n.name), [role, 'Tomas']);
    assert.equal(parseFixCommand('rename Pointman 2 -> __proto__'), null);
});

test('a mid-battle rename preserves queued hits, turn order and incoming damage', () => {
    const chat = [...recruit(), ai(tag('ENCOUNTER', { enemies: ['Raider'], ambush: true }) +
        tag('ATTACK', { attacker: 'Raider', target: role, name: 'Arcane Bolt' }))];
    const before = play(chat).state.combat;
    const defend = name => [user(name + ' fails to dodge.'), ai(tag('DEFEND', { results: [{ attacker: 'Raider', target: name, verdict: 'full', move: 'duck' }] }))];
    const original = play([...chat, ...defend(role)]).state.party[1];
    chat.at(-1).extra.momentum_fixes = [parseFixCommand('rename Pointman 2 -> Tomas')];
    const after = play(chat).state.combat;
    assert.deepEqual(after.acted, before.acted.map(n => n === role ? 'Tomas' : n));
    assert.deepEqual(after.attacks[0].hits[0], { ...before.attacks[0].hits[0], name: 'Tomas' });
    chat.push(...defend('Tomas'));
    const { state } = play(chat);
    assert.equal(state.combat.defenses.at(-1).name, 'Tomas');
    assert.ok(original.hp < original.maxHp);
    assert.deepEqual(state.party[1], { ...original, name: 'Tomas' });
});

test('both presets and the engine ask for the same unambiguous reveal event', t => {
    const presets = [loadSimplePreset(), loadPreset()];
    if (presets.some(p => !p)) return t.skip('Sibling presets unavailable');
    for (const preset of presets) {
        assert.match(preset.prompts.find(p => p.identifier === 'momentum-bridge').content, /RPG_RENAME .*"from".*"to"/);
    }
    assert.match(buildStatePrompt(play(recruit()).state), /RPG_RENAME .*"from".*"to"/);
});
