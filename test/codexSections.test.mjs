import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';
import { createWorld, makeStored, normalizeUpdate, parseSheets, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { NPC_FIELDS, LOCATION_FIELDS } from '../modules/trackers/schema.js';
import { buildTrackerRequest, buildWorldPrompt, TRACKER_INSTRUCTIONS } from '../modules/trackers/prompt.js';
import { placeLinks, relatedActivity } from '../modules/trackers/references.js';

function reply(mes, report, fixes) {
    const message = { mes, is_user: false, extra: { momentum_identity: 1 } };
    if (report) message.extra.momentum_world = makeStored(message, normalizeUpdate(report));
    if (fixes) message.extra.momentum_fixes = fixes;
    return message;
}
const read = (chat, options) => replayWorld(chat, options).world;
const codex = p => p.prompts.find(row => row.identifier === 'momentum-sheet-codex').content;
const simple = loadSimplePreset(), unlimited = loadPreset();

test('both inline sheets request every grouped profile field supported by the background tracker',
    { skip: !simple || !unlimited }, () => {
        assert.equal(codex(simple), codex(unlimited));
        const sheet = parseSheets(codex(simple));
        const example = JSON.parse(TRACKER_INSTRUCTIONS.split('**example** :\n').at(-1));
        for (const [kind, fields] of [['npcs', NPC_FIELDS], ['locations', LOCATION_FIELDS]]) {
            assert.equal(new Set(fields).size, fields.length);
            for (const key of fields) {
                if (key === 'aliases') continue; // requires a verified identity report
                assert.ok(Object.hasOwn(example[kind][0], key), key);
                // Placeholders are descriptions, so colour and lifeState do not parse.
                if (!['colour', 'lifeState'].includes(key)) assert.ok(sheet[kind][0][key], key);
            }
        }
    });

const first = () => reply('Nami says, “Don’t run; the tide turns.”', {
    scene: { location: 'Gate', npcs: ['Nami'], time: '7 PM' },
    npcs: [{ name: 'Nami', tier: 'major', age: 32, species: 'merfolk', occupation: 'pilot',
        whereabouts: 'pier', emotionalState: 'nervous', connection: 'former guide', triggers: 'bells → hides',
        voice: 'quiet', dialogue: 'Don’t run; the tide turns.', secrets: ['lost the map'] }],
    locations: [{ name: 'Bay' }, { name: 'Gate', type: 'harbor', scale: 'building', partOf: 'Bay',
        contains: ['Office'], traffic: 'sailors', people: ['Nami', 'Unknown guest'], actions: 'ferry',
        access: 'bridge to Hill', objects: 'rope', rules: 'no flames', time: 'closed at high tide' }],
    alife: { online: ['Nami — Gate — waiting'], offline: ['Namika — Gateway — cooking'] },
    news: [{ name: 'Storm', origin: 'Gate', involved: 'Nami', type: 'Rumour' }, { name: 'Frost', event: 'Namika at Gateway' }],
});

test('voice and place details respect scene presence, battle, tracker switches and separate knowledge', () => {
    const world = read([first()]);
    const block = buildWorldPrompt(world);
    for (const term of ['merfolk', 'pilot', 'age 32', 'nervous', 'former guide', 'bells → hides', 'quiet', 'Don’t run;',
        'no flames', 'rope', 'closed at high tide', 'bridge to Hill', 'ferry']) assert.ok(block.includes(term), term);
    assert.doesNotMatch(block, /lost the map|last known: pier/);
    const battle = buildWorldPrompt(world, { battle: true });
    assert.match(battle, /bells → hides/);
    assert.match(battle, /no flames.*rope/);
    assert.doesNotMatch(battle, /Don’t run|ferry|Unknown guest/);
    const recent = [{ name: 'GM', text: 'Nami departs.' }];
    assert.match(buildTrackerRequest(world, recent)[1].content, /closed at high tide/);
    assert.doesNotMatch(JSON.stringify(buildTrackerRequest(world, recent, [], { trackProfiles: false })), /closed at high tide|statusWhere|merfolk/);
    world.scene.npcs = [];
    const away = buildWorldPrompt(world, { mentions: 'Where is Nami?' });
    assert.match(away, /last known: pier/);
    assert.doesNotMatch(away, /NPCs present|Don’t run|bells → hides|mood: nervous/);
    assert.equal(world.npcs.length, 1);
    assert.equal(world.locations.length, 2);
});

test('speech samples require visible dialogue, survive carry, and cannot be invented in a later sheet', () => {
    const sheet = line => '<!--\n**npc**:\n* name: Nami\n* status feel: tired\n* dialogue: ' + line + '\n-->';
    for (const text of ['<!-- “No.” -->', '[PLAN]“No.”[/PLAN]', 'Nami thinks No.', 'Rin: “No.”']) {
        const msg = reply(text + sheet('No.'));
        assert.equal(read([msg]).npcs[0].dialogue, undefined, text);
        assert.equal(read([first(), msg]).npcs[0].dialogue, 'Don’t run; the tide turns.');
    }
    const world = read([reply('Nami: 再见！\n' + sheet('再见！'))]);
    assert.equal(world.npcs[0].dialogue, '再见！');
    assert.equal(read([], { start: snapshotWorld(world) }).npcs[0].dialogue, '再见！');
    assert.equal(world.npcs[0].statusFeel, 'tired');
});

test('current conditions and links replace, explicitly clear, lock and roll back on the active timeline', () => {
    const cache = {};
    const chat = [first(), reply('Edit.', null, [
        { op: 'codex', kind: 'npcs', from: 'Nami', action: 'edit', fields: { tone: 'soft' }, locks: ['tone'] },
        { op: 'codex', kind: 'locations', from: 'Gate', action: 'edit', fields: { rules: 'no fires' }, locks: ['rules'] },
    ]), reply('Flood.', { npcs: [{ name: 'Nami', tone: 'loud', statusFeel: '[clear]' }],
        locations: [{ name: 'Gate', rules: '[clear]', objects: '[clear]', people: ['Rin'], contains: [] }] })];
    const flood = read(chat, { cache });
    const gate = flood.locations.at(-1);
    assert.equal(gate.rules, 'no fires');
    assert.equal(gate.objects, undefined);
    assert.deepEqual(gate.people, ['Rin']);
    assert.deepEqual(gate.contains, ['Office']);
    assert.equal(flood.npcs[0].tone, 'soft');
    assert.equal(flood.npcs[0].statusFeel, undefined);
    assert.ok(gate.history.some(h => h.key === 'objects' && h.before === 'rope'));
    chat[2] = reply('<!--\n**location**:\n* name: Gate\n* people: [clear]\n* contains: Dock; Bar\n-->');
    const revised = read(chat, { cache });
    assert.deepEqual(revised, read(chat));
    assert.equal(revised.locations.at(-1).people, undefined);
    assert.deepEqual(revised.locations.at(-1).contains, ['Dock', 'Bar']);
    chat.length = 1;
    assert.deepEqual(read(chat, { cache }), read([first()]));
});

test('profile navigation follows confirmed names and direct children, without linking guesses or copying news', () => {
    const before = first();
    const chat = [before, reply('Nami is Mira.', {
        identities: [{ kind: 'npcs', from: 'Nami', name: 'Mira', status: 'confirmed', evidence: 'Nami is Mira.', public: true }],
    }, [{ op: 'codex', action: 'rename', kind: 'locations', from: 'Bay', to: 'Haven' }])];
    const world = read(chat);
    const gate = world.locations.find(p => p.name === 'Gate');
    const haven = world.locations.find(p => p.name === 'Haven');
    const mira = world.npcs[0];
    assert.equal(mira.name, 'Mira');
    assert.deepEqual(gate.people, ['Mira', 'Unknown guest']);
    assert.equal(gate.partOf, 'Haven');
    assert.equal(placeLinks(world, haven).contains[0].target, gate);
    assert.equal(placeLinks(world, gate).people[0].target, mira);
    assert.equal(placeLinks(world, gate).people[1].target, undefined);
    for (const [kind, profile] of [['locations', gate], ['npcs', mira]]) {
        const related = relatedActivity(world, kind, profile);
        assert.deepEqual(related.news.map(n => n.name), ['Storm']);
        assert.equal(related.activity.length, 1);
        assert.equal(profile.news, undefined);
    }
    world.npcs.push({ name: 'Mira Two', aliases: ['Nami'] });
    assert.ok(!placeLinks(world, { people: ['Nami'] }).people[0].target);
    assert.equal(relatedActivity(world, 'npcs', mira).news.length, 0);
});

test('long descriptions stay within story and battle budgets', () => {
    const world = createWorld();
    const fill = keys => Object.fromEntries(keys.map(k => [k, 'x'.repeat(600)]));
    world.scene = { npcs: ['Ace'], location: 'Port' };
    world.npcs.push({ name: 'Ace', ...fill(['tone', 'age', 'role', 'triggers', 'connection', 'statusFeel', 'condition', 'appearance', 'presence', 'quirk']) });
    world.locations.push({ name: 'Port', ...fill(['access', 'time', 'rules', 'traffic', 'actions', 'objects', 'layout', 'atmosphere', 'condition', 'owner']) });
    const battleLines = buildWorldPrompt(world, { battle: true }).split('\n');
    assert.ok(battleLines.find(l => l.includes('This place:')).length <= 265);
    assert.ok(battleLines.find(l => l.startsWith('*  Ace:')).length <= 885);

    const story = buildWorldPrompt(world, { battle: false });
    const npcBlock = story.slice(story.indexOf('### Ace'), story.indexOf('### This place: Port')).trim();
    const placeBlock = story.slice(story.indexOf('### This place: Port'), story.indexOf('Check time and scene evidence')).trim();
    assert.ok(npcBlock.length <= 1200, `NPC block ${npcBlock.length}`);
    assert.ok(placeBlock.length <= 1100, `Place block ${placeBlock.length}`);
    // Priority budgeting ensures atmosphere/layout and condition/ownership survive even when every field is huge.
    assert.match(placeBlock, /- \*\*Atmosphere & layout:\*\*/);
    assert.match(placeBlock, /- \*\*Condition & ownership:\*\*/);
});

test('a private reveal keeps public links and locked voice through a merge, continuation and undo', () => {
    const cache = {};
    const chat = [first(), reply('Correction.', null, [
        { op: 'codex', action: 'edit', kind: 'npcs', from: 'Nami', fields: { tone: 'dry' }, locks: ['tone'] },
    ])];
    const before = read(chat, { cache });
    const evidence = 'Nami is Mira.';
    chat.push(reply(evidence, {
        identities: [{ kind: 'npcs', from: 'Nami', name: 'Mira', status: 'confirmed', evidence, public: false, knownBy: ['Ren'] }],
        npcs: [{ name: 'Mira', tone: 'loud', role: 'navigator' }],
        locations: [{ name: 'Gate', people: ['Mira', 'Nami'] }],
    }));
    const merged = read(chat, { cache });
    for (const world of [merged, read([], { start: snapshotWorld(merged) })]) {
        assert.equal(world.npcs.length, 1);
        const npc = world.npcs[0];
        assert.equal(npc.name, 'Mira');
        assert.equal(npc.tone, 'dry');
        assert.equal(npc.role, 'navigator');
        assert.equal(npc.dialogue, 'Don’t run; the tide turns.');
        const people = placeLinks(world, world.locations.at(-1)).people;
        assert.deepEqual(people.map(row => row.label), ['Nami']);
        assert.equal(people[0].target, npc);
        assert.doesNotMatch(buildWorldPrompt(world), /Mira/);
    }
    chat.pop();
    assert.deepEqual(read(chat, { cache }), before);
});

test('confirmed direct parent overrides an outdated list in both the Codex and the story', () => {
    const world = read([reply('The lab was moved.', {
        scene: { location: 'West Ring' },
        locations: [{ name: 'West Ring', contains: ['Lab', 'West Ring', 'Café'] },
            { name: 'East Ring' }, { name: 'Lab', partOf: 'East Ring' }, { name: 'Café' }],
    })]);
    const [west, east, lab, cafe] = world.locations;
    assert.deepEqual(placeLinks(world, west).contains.map(row => row.target), [cafe]);
    assert.equal(placeLinks(world, east).contains[0].target, lab);
    assert.equal(placeLinks(world, cafe).partOf[0].target, west);
    const prompt = buildWorldPrompt(world);
    const placeBlock = prompt.slice(prompt.indexOf('### This place: West Ring'), prompt.indexOf('*  Known locations:'));
    assert.match(placeBlock, /contains: Café/);
    assert.doesNotMatch(placeBlock, /Lab|West Ring\b(?!\n)/);
});

test('npc appearance, presence, quirk, and personality tags parse from JSON and inline sheets, support aliases and locks, and surface in world prompt', () => {
    const inline = parseSheets('<!--\n**npc**:\n* name: Sera\n* physical appearance: Silver bob, scarred brow, weathered leather coat\n* body language: Stands angled toward the nearest exit\n* personality tags: guarded, dry, fiercely loyal\n* habit: Taps her silver ring when thinking\n-->');
    assert.equal(inline.npcs[0].appearance, 'Silver bob, scarred brow, weathered leather coat');
    assert.equal(inline.npcs[0].presence, 'Stands angled toward the nearest exit');
    assert.deepEqual(inline.npcs[0].tags, ['guarded', 'dry', 'fiercely loyal']);
    assert.equal(inline.npcs[0].quirk, 'Taps her silver ring when thinking');

    const chat = [
        reply('Sera steps into the lantern light.', {
            scene: { location: 'Dock', npcs: ['Sera', 'Dockhand'] },
            npcs: [
                { name: 'Sera', tier: 'major', role: 'scout', looks: 'Silver bob, weathered leather coat', mannerisms: 'Keeps one hand near her belt', tags: ['guarded', 'sharp'], quirks: 'Hums off-key when nervous' },
                { name: 'Dockhand', tier: 'minor', appearance: 'Broad shoulders, salt-stained wool cap' },
            ],
        }),
        reply('Edit.', null, [
            { op: 'codex', kind: 'npcs', from: 'Sera', action: 'edit', fields: { appearance: 'Silver bob, scar over left eye, dark coat', presence: 'Uncannily still until spoken to', tags: ['guarded', 'dry', 'loyal'], quirk: 'Counts exits under her breath' }, locks: ['appearance', 'presence', 'tags', 'quirk'] },
        ]),
        reply('Later.', {
            npcs: [{ name: 'Sera', appearance: 'Changed by tracker', presence: 'Ignored update', tags: ['carefree'], quirk: 'Ignored quirk' }],
        }),
    ];
    const world = read(chat);
    const sera = world.npcs.find(n => n.name === 'Sera');
    const hand = world.npcs.find(n => n.name === 'Dockhand');
    assert.equal(sera.appearance, 'Silver bob, scar over left eye, dark coat');
    assert.equal(sera.presence, 'Uncannily still until spoken to');
    assert.deepEqual(sera.tags, ['guarded', 'dry', 'loyal']);
    assert.equal(sera.quirk, 'Counts exits under her breath');
    assert.equal(hand.appearance, 'Broad shoulders, salt-stained wool cap');

    const carried = read([], { start: snapshotWorld(world) });
    assert.equal(carried.npcs.find(n => n.name === 'Sera').appearance, 'Silver bob, scar over left eye, dark coat');
    assert.equal(carried.npcs.find(n => n.name === 'Sera').presence, 'Uncannily still until spoken to');
    assert.deepEqual(carried.npcs.find(n => n.name === 'Sera').tags, ['guarded', 'dry', 'loyal']);
    assert.equal(carried.npcs.find(n => n.name === 'Sera').quirk, 'Counts exits under her breath');

    const block = buildWorldPrompt(world);
    assert.match(block, /### Sera/);
    assert.match(block, /appearance: Silver bob, scar over left eye, dark coat; presence: Uncannily still until spoken to/);
    assert.match(block, /- \*\*Personality tags:\*\* guarded, dry, loyal/);
    assert.match(block, /quirk: Counts exits under her breath/);
    assert.match(block, /Dockhand \(minor\): Broad shoulders, salt-stained wool cap/);
});


