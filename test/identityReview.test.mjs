import test from 'node:test';
import assert from 'node:assert/strict';

import { replayWorld, makeStored, normalizeUpdate } from '../modules/trackers/core.js';
import { replayChat } from '../modules/engine/core.js';

function reply(mes, raw) {
    const message = { mes, is_user: false, extra: { momentum_identity: 1 } };
    message.extra.momentum_world = makeStored(message, normalizeUpdate(raw));
    return message;
}
function read(chat) {
    const { state } = replayChat(chat, { pcName: 'Aria' });
    return replayWorld(chat, { tiers: { renames: state.npcRenames ?? [] } }).world;
}
function correction({ choice, name, target, observation }) {
    return { mes: 'Review', is_user: true, extra: { momentum_fixes: [
        { op: 'codex', kind: 'npcs', action: 'resolve', choice, from: name, id: target, observation },
    ] } };
}

const names = [{ name: 'Tomas Vale', role: 'Guard' }, { name: 'Tomas Grey', role: 'Baker' }];
const wound = () => reply('Tomas is hurt.', { npcs: [{ name: 'Tomas', condition: 'Hurt' }] });

test('a unique short observation does not create an alias or steal future ambiguous updates', () => {
    const chat = [reply('Guard arrives.', { npcs: [names[0]] }), wound()];
    const first = read(chat);
    assert.equal(first.npcs.length, 1);
    assert.equal(first.npcs[0].condition, 'Hurt');
    assert.equal(first.npcs[0].name, names[0].name);
    assert.ok(!first.npcs[0].aliases?.length);
    chat.push(reply('A baker.', { npcs: [names[1]] }), reply('Tomas left.', { npcs: [{ name: 'Tomas', statusWhere: 'Dock' }] }));
    const world = read(chat);
    assert.equal(world.npcs.length, 2);
    assert.ok(world.npcs.every(n => !n.statusWhere));
    assert.deepEqual(world.unresolved[0].candidates, names.map(n => n.name));
});

for (const choice of ['assign', 'create', 'dismiss']) {
    test('resolve one ambiguous update and rewind · ' + choice, () => {
        const chat = [reply('Both arrive.', { npcs: names }), wound()];
        const before = read(chat);
        assert.equal(before.npcs.length, 2);
        const item = before.unresolved[0];
        assert.equal(item.row.condition, 'Hurt');
        const decision = { observation: item.id, choice, name: choice === 'assign' ? names[1].name : 'Tomas',
            target: choice === 'assign' ? before.npcs[1].id : undefined };
        chat.push(correction(decision));
        const after = read(JSON.parse(JSON.stringify(chat)));
        assert.equal(after.unresolved?.length, 0);
        assert.equal(after.npcs.length, choice === 'create' ? 3 : 2);
        assert.deepEqual(after.npcs.filter(n => n.condition === 'Hurt').map(n => n.name), choice === 'dismiss' ? [] : [decision.name]);
        assert.equal(read(chat.slice(0, 2)).unresolved.length, 1);
        chat[1] = reply('Tomas is fine.', { npcs: [{ name: 'Tomas', condition: 'Fine' }] });
        const changed = read(chat);
        assert.equal(changed.unresolved.length, 1);
        assert.equal(changed.npcs.length, 2);
        assert.ok(changed.npcs.every(n => !n.condition));
    });
}

test('separate complete names and affirmative evidence are required to collapse existing profiles', () => {
    for (const evidence of ['Tomas Vale has arrived.', 'Tomas is not Tomas Vale.', 'Tomas might be Tomas Vale.',
        'Tomas is Tomas Vale?', 'Tomas is posing as Tomas Vale.', 'Tomas is Tomas Vale.']) {
        const identities = [{ kind: 'npcs', from: 'Tomas', name: 'Tomas Vale', public: true, status: 'confirmed', evidence }];
        const world = read([reply('Two people.', { npcs: [{ name: 'Tomas' }, names[0]] }), reply(evidence, { identities })]);
        assert.equal(world.npcs.length, evidence === 'Tomas is Tomas Vale.' ? 1 : 2, evidence);
    }
});

test('a new namesake in the same update makes a short observation ambiguous in either order', () => {
    for (const npcs of [[{ name: 'Tomas', condition: 'Hurt' }, names[1]], [names[1], { name: 'Tomas', condition: 'Hurt' }]]) {
        const world = read([reply('At the gate.', { npcs: [names[0]] }), reply('Another Tomas.', { npcs })]);
        assert.equal(world.npcs.length, 2);
        assert.ok(world.npcs.every(n => !n.condition));
        assert.equal(world.unresolved.length, 1);
    }
});

test('sensitive facts and conflicting roles under a short name need review', () => {
    for (const patch of [{ role: 'Baker' }, { secrets: ['hidden key'] }, { lifeState: 'deceased' }]) {
        const world = read([reply('At the gate.', { npcs: [names[0]] }), reply('Tomas.', { npcs: [{ name: 'Tomas', ...patch }] })]);
        assert.equal(world.npcs.length, 1);
        assert.equal(world.npcs[0].role, 'Guard');
        assert.equal(world.npcs[0].secrets, undefined);
        assert.equal(world.npcs[0].lifeState, undefined);
        assert.equal(world.unresolved.length, 1);
    }
});

test('assigning a deferred update cannot introduce unsupported dialogue or replace locked details', () => {
    const chat = [reply('At the gate.', { npcs: names })];
    const target = read(chat).npcs[0];
    chat[0].extra.momentum_fixes = [{ op: 'codex', action: 'edit', kind: 'npcs', id: target.id, from: target.name,
        fields: { tone: 'Quiet' }, locks: ['tone'] }];
    chat.push(reply('Tomas waved.', { npcs: [{ name: 'Tomas', tone: 'Loud', dialogue: 'Never said', condition: 'Cold' }] }));
    const item = read(chat).unresolved[0];
    chat.push(correction({ observation: item.id, name: target.name, target: target.id, choice: 'assign' }));
    const npc = read(chat).npcs[0];
    assert.equal(npc.dialogue, undefined);
    assert.equal(npc.tone, 'Quiet');
    assert.equal(npc.condition, 'Cold');
});
