import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';

import { replayWorld, makeStored, normalizeUpdate } from '../modules/trackers/core.js';
import { replayChat } from '../modules/engine/core.js';

function reply(mes, raw) {
    const message = { mes, is_user: false, extra: { momentum_identity: 1 } };
    message.extra.momentum_world = makeStored(message, normalizeUpdate(raw));
    return message;
}
function read(chat, cache) {
    const { state } = replayChat(chat, { pcName: 'Aria' });
    return replayWorld(chat, { cache, tiers: { renames: state.npcRenames ?? [] } }).world;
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

function claim(evidence, from = names[0].name, name = names[1].name, props = {}) {
    return { kind: 'npcs', from, name, evidence, status: 'confirmed', public: true, ...props };
}

function assign(world, target, index = 0) {
    const entry = world.npcs.find(n => n.name === target);
    return correction({ choice: 'assign', target: entry.id, name: entry.name, observation: world.unresolved[index].id });
}

test('co-occurrence, a clipped question, possessives, speculation and denials do not prove identity', () => {
    for (const [story, evidence = story] of [
        ['Tomas Vale handed Tomas Grey a letter.'],
        ['Tomas Vale and Tomas Grey are two different men.'],
        ['Tomas Vale is Tomas Grey’s double.', 'Tomas Vale is Tomas Grey'],
        ['What if Tomas Vale is Tomas Grey?', 'Tomas Vale is Tomas Grey'],
        ['The captor lied that Tomas Vale is Tomas Grey.', 'Tomas Vale is Tomas Grey.'],
        ['Tomas Vale is Tomas Grey, said the liar.', 'Tomas Vale is Tomas Grey'],
        ['“Tomas Vale is Tomas Grey.” she lied.', 'Tomas Vale is Tomas Grey.'],
        ['NotTomas Vale is Tomas Grey. Tomas Vale is Tomas Grey’s brother.', 'Tomas Vale is Tomas Grey'],
        ['Tomas Grey met Tomas Vale.'],
        ['Tomas Vale is Tomas Grey in the play.'],
    ]) {
        const world = read([reply('At the gate.', { npcs: names }), reply(story, { identities: [claim(evidence)] })]);
        assert.equal(world.npcs.length, 2, story);
    }
    for (const story of ['Tomas Vale revealed himself as Tomas Grey.', 'Tomas Grey was also known as Tomas Vale.']) {
        assert.equal(read([reply('Both.', { npcs: names }), reply(story, { identities: [claim(story)] })]).npcs.length, 1);
    }
});

test('unreliable links never create a placeholder that steals a shared observation', () => {
    for (const status of ['suspected', 'claimed', 'false', 'confirmed']) {
        const mes = 'Tomas handed Tomas Grey a letter.';
        const chat = [reply('Both.', { npcs: names }), reply(mes, {
            npcs: [{ name: 'Tomas', condition: 'Hurt' }], identities: [claim(mes, 'Tomas', names[1].name, { status })],
        })];
        const world = read(chat);
        assert.equal(world.npcs.length, 2, status);
        assert.equal(world.unresolved.length, 1);
        assert.ok(world.npcs.every(n => !n.condition));
    }
});

test('a later observation wins per field even across name changes, reload and earlier deletions', () => {
    const chat = [reply('Fog.', { scene: { weather: 'Fog' } }), reply('Both.', { npcs: names }),
        reply('He fell.', { npcs: [{ name: 'Tomas', condition: 'Hurt', statusWhere: 'Pier' }] })];
    const report = 'Tomas Vale is Rowan.';
    chat.push(reply(report, { identities: [claim(report, names[0].name, 'Rowan')] }));
    chat.push(reply('A doctor arrives.', { npcs: [{ name: 'Rowan', condition: 'Recovered' }] }));
    const pending = read(chat);
    assert.equal(pending.unresolved.length, 1);
    chat.push(assign(pending, 'Rowan'));
    for (const copy of [chat, JSON.parse(JSON.stringify(chat.slice(1)))]) {
        const result = read(copy);
        const actor = result.npcs.find(n => n.name === 'Rowan');
        assert.equal(result.unresolved.length, 0);
        assert.equal(actor.condition, 'Recovered');
        assert.equal(actor.statusWhere, 'Pier');
    }
});

test('resolving two observations out of order keeps the newer one', () => {
    const chat = [reply('Both.', { npcs: names }), wound(), reply('Tomas is well.', { npcs: [{ name: 'Tomas', condition: 'Well' }] })];
    const pending = read(chat);
    const first = assign(pending, names[1].name), second = assign(pending, names[1].name, 1);
    for (const order of [[second, first], [first, second]]) {
        const result = read([...chat, ...order]);
        assert.equal(result.npcs[1].condition, 'Well');
        assert.equal(result.unresolved.length, 0);
    }
});

test('the drowned archive · 2,400 story messages, repeated radio traffic, false reveals and a lost page', () => {
    const chat = [], cache = {};
    const crew = ['Renée', 'Renee', 'Jin Sun', 'Jinsun', 'K-9', 'K9', '琴', '琴音', 'Dr. Nox', 'A-12', 'A1.2', 'O’Toole', 'OTOole'];
    const ports = ['Saint Anne', 'Saint-Anne', 'Méridien', 'Meridien'];
    const roster = [...names, ...crew.map((name, i) => ({ name, tone: 'Voice ' + i }))];
    const send = (mes, data) => {
        chat.push({ is_user: true, mes: 'Follow the next signal.' });
        chat.push({ ...reply(mes, data), send_date: 'watch-' + chat.length });
    };
    send('Fog settles over the archive.', { scene: { weather: 'Fog' } });
    send('The search party boards.', { npcs: roster, locations: ports.map(name => ({ name })) });
    const ids = new Map(read(chat).npcs.map(n => [n.name, n.id]));
    assert.equal(ids.size, roster.length);
    assert.equal(new Set(ids.values()).size, roster.length);
    for (let day = 2; day < 1200; day++) {
        const port = ports[day % ports.length], actor = crew[day % crew.length];
        const scene = { location: port, date: 'Watch ' + day, npcs: [actor] };
        if (day % 100 === 3) {
            const report = 'Tomas calls for help.';
            send(report, { scene, npcs: [{ name: 'Tomas', condition: 'Injured', statusWhere: port }],
                identities: [claim(report, 'Tomas', 'Tomas Grey', { status: 'suspected' })] });
        } else if (day % 100 === 50) {
            send('The doctor clears the baker.', { scene, npcs: [{ name: 'Tomas Grey', condition: 'Fit for duty' }] });
        } else if (day % 100 === 80) {
            const world = read(chat, cache);
            assert.equal(world.unresolved.length, 1);
            chat.push(assign(world, 'Tomas Grey'), { is_user: true, mes: 'Resume the search.' });
            const after = read(chat, cache);
            assert.equal(after.unresolved.length, 0);
            const baker = after.npcs.find(n => n.name === 'Tomas Grey');
            assert.equal(baker.condition, 'Fit for duty');
            assert.equal(baker.statusWhere, ports[3]);
        } else if (day % 31 === 0) {
            const story = 'Tomas Vale is Tomas Grey’s brother.';
            send(story, { scene, identities: [claim('Tomas Vale is Tomas Grey')] });
        } else {
            send(actor + ' retrieves a ledger from ' + port + '.', { scene,
                npcs: [{ name: actor, statusWhere: port, condition: 'Watch ' + day }],
                locations: [{ name: port, layout: 'Flood level ' + day }] });
        }
    }
    assert.equal(chat.length, 2400);
    for (const lost of [false, true]) {
        if (lost) chat.splice(0, 2);
        const result = read(chat, cache);
        assert.deepEqual(result, read(JSON.parse(JSON.stringify(chat))));
        assert.equal(result.unresolved.length, 0);
        assert.equal(result.locations.length, ports.length);
        assert.equal(result.npcs.length, ids.size);
        for (const n of result.npcs) assert.equal(n.id, ids.get(n.name), n.name);
        for (const [i, name] of crew.entries()) assert.equal(result.npcs.find(n => n.name === name).tone, 'Voice ' + i);
    }
});

test('a verified short name keeps new details on reveal day despite an unrelated namesake', () => {
    const intro = reply('Surveyor 7 signs up.', { npcs: [{ name: 'Surveyor 7', tone: 'Soft' }, { name: 'Mio Kuroda', tone: 'Loud' }] });
    const story = 'Surveyor 7 is Mio.';
    const world = read([intro, reply(story, { identities: [claim(story, 'Surveyor 7', 'Mio')],
        npcs: [{ name: 'Mio', condition: 'On duty', memories: ['Carried the beacon'] }] })]);
    assert.equal(world.npcs.length, 2);
    const scout = world.npcs.find(n => n.name === 'Mio');
    assert.equal(scout.tone, 'Soft');
    assert.equal(scout.condition, 'On duty');
    assert.deepEqual(scout.memories, ['Carried the beacon']);
    assert.ok(!world.npcs.find(n => n.name === 'Mio Kuroda').condition);
    assert.ok(!world.unresolved?.length);
});

test('a full-name report in the same scene takes priority over a deferred short name', () => {
    const short = { name: 'Tomas', condition: 'Hurt', statusWhere: 'Pier' };
    const direct = { name: 'Tomas Grey', condition: 'Fine' };
    for (const npcs of [[short, direct], [direct, short]]) {
        const chat = [reply('Both.', { npcs: names }), reply('Only one is hurt.', { npcs })];
        const before = read(chat);
        const result = read([...chat, assign(before, direct.name)]);
        assert.equal(result.npcs[1].condition, 'Fine');
        assert.equal(result.npcs[1].statusWhere, 'Pier');
        assert.equal(result.unresolved.length, 0);
    }
});

test('old saved decisions still apply, while identical prose on a different swipe needs a fresh decision', () => {
    const cache = {};
    const chat = [reply('Both meet.', { npcs: names }), wound()];
    const world = read(chat, cache);
    const target = world.npcs[1];
    const legacy = correction({ choice: 'assign', observation: world.unresolved[0].legacyId, name: target.name, target: target.id });
    assert.equal(read([...chat, legacy]).npcs[1].condition, 'Hurt');
    chat.push(assign(world, target.name));
    assert.equal(read(chat, cache).npcs[1].condition, 'Hurt');
    chat[1].swipe_id = 1;
    const alternate = read(chat, cache);
    assert.ok(!alternate.npcs[1].condition);
    assert.equal(alternate.unresolved.length, 1);
    assert.deepEqual(alternate, read(JSON.parse(JSON.stringify(chat))));
    chat[1].swipe_id = 0;
    assert.equal(read(chat, cache).npcs[1].condition, 'Hurt');
});

test('longer names win only where they overlap in story text', () => {
    for (const [short, long] of [['Kana', 'Kana Ito'], ['雪', '雪子'], ['Dr. Quill', 'Dr. Quill Junior']]) {
        const world = read([reply('Meet.', { npcs: [
            { name: short, memories: ['Submarine'] }, { name: long, memories: ['Radio'] },
        ] })]);
        const prompt = mentions => buildWorldPrompt(world, { mentions });
        assert.match(prompt(long + ' departs.'), /Radio/);
        assert.doesNotMatch(prompt(long + ' departs.'), /Submarine/);
        assert.match(prompt(short + ' follows ' + long + '.'), /Radio/);
        assert.match(prompt(short + ' follows ' + long + '.'), /Submarine/);
    }
});

test('observationRows hides Create when the ambiguous label matches an existing alias or differs only in case', async () => {
    const { observationRows } = await import('../modules/observationUi.js');
    const prevDoc = globalThis.document;
    globalThis.document = {
        createElement(tagName) {
            return {
                tagName,
                children: [],
                textContent: '',
                addEventListener() {},
                append(...nodes) { this.children.push(...nodes); },
            };
        },
    };
    try {
        const world = {
            npcs: [
                { id: 'n1', name: 'Sora Vale', role: 'Pilot', statusWhere: 'Hangar', aliases: ['Ghost'] },
                { id: 'n2', name: 'Ren Sato', role: 'Mechanic', formerNames: ['Ghost'] },
            ],
            unresolved: [
                { id: 'o1', at: 0, row: { name: 'ghost', condition: 'Hurt', statusWhere: 'Dockside' }, targets: ['n1', 'n2'], newer: [['statusWhere'], []] },
                { id: 'o2', at: 1, row: { name: 'Sora', condition: 'Tired' }, targets: ['n1'], newer: [[]] },
            ],
        };
        const rows = observationRows(world, async () => {});
        const buttons = row => row.children.filter(c => c.tagName === 'button').map(b => b.textContent);
        const allText = row => row.children.map(c => c.textContent).join(' | ');
        assert.ok(!buttons(rows[0]).some(t => t.startsWith('Create ')), 'alias collision must not offer Create');
        assert.ok(buttons(rows[1]).includes('Create Sora'), 'unused short name still offers Create');
        assert.match(allText(rows[0]), /LAST KNOWN WHEREABOUTS · Dockside/);
        assert.doesNotMatch(allText(rows[0]), /\bstatusWhere ·/);
        assert.match(allText(rows[0]), /\(Pilot · at Hangar\)/);
        assert.match(allText(rows[0]), /Keeping newer LAST KNOWN WHEREABOUTS/);
    } finally {
        globalThis.document = prevDoc;
    }
});
