import test from 'node:test';
import assert from 'node:assert/strict';
import { alifeSubjects, applyUpdate, cleanTier, createWorld, makeStored, normalizeUpdate, rankNpcs, replayWorld, snapshotWorld, tierNames } from '../modules/trackers/core.js';
import { buildTrackerRequest, buildWorldPrompt } from '../modules/trackers/prompt.js';
import { replayChat } from '../modules/engine/core.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';

const ai = (mes, extra) => ({ mes, is_user: false, extra });
const user = (mes) => ({ mes, is_user: true });

/** An AI message with a saved tracker update. */
function tracked(text, update) {
    const message = ai(text);
    message.extra = { momentum_world: makeStored(message, update) };
    return message;
}

const scene = (location, date, npcs) => ({ scene: { location, date, npcs } });
const npc = (name, more = {}) => ({ name, psychology: `${name} thinks a lot`, traits: `${name} traits`, ...more });

test('tier words: major and minor from what AIs write', () => {
    assert.equal(cleanTier('Major'), 'major');
    assert.equal(cleanTier('recurring antagonist'), 'major');
    assert.equal(cleanTier('minor'), 'minor');
    assert.equal(cleanTier('background'), 'minor');
    assert.equal(cleanTier('who knows'), '');
    const update = normalizeUpdate({ npcs: [{ name: 'Bram', Tier: 'MAJOR' }, { name: 'Pip', importance: 'minor' }, { name: 'Odd', tier: 'huge' }] });
    assert.deepEqual(update.npcs.map((n) => n.tier), ['major', 'minor', undefined]);
});

test('A-Life lines name who they are about', () => {
    assert.deepEqual(alifeSubjects('Jimble & Bram — rivals now'), ['Jimble', 'Bram']);
    assert.deepEqual(alifeSubjects('Toriel: wants the hall pass back'), ['Toriel']);
    assert.deepEqual(alifeSubjects('Ari and Mossie - friends'), ['Ari', 'Mossie']);
});

test('an NPC seen in 3 different scenes becomes major; one scene stays minor', () => {
    const chat = [
        tracked('a', { ...scene('Market', 'Day 1', ['Bram', 'Pip']), npcs: [npc('Bram'), npc('Pip')] }),
        tracked('b', scene('Market', 'Day 1', ['Bram', 'Pip'])), // same scene again: no new count
        tracked('c', scene('Bakery', 'Day 1', ['Bram'])),
        tracked('d', scene('Bakery', 'Day 2', ['Bram'])),
    ];
    const { world } = replayWorld(chat);
    const bram = world.npcs.find((n) => n.name === 'Bram');
    const pip = world.npcs.find((n) => n.name === 'Pip');
    assert.equal(bram.major, true);
    assert.equal(bram.majorWhy, 'recurring');
    assert.equal(pip.major, false);
});

test('scenes listed before the NPC sheet arrives still count', () => {
    const chat = [
        tracked('a', scene('Market', 'Day 1', ['Bram'])),
        tracked('b', scene('Bakery', 'Day 1', ['Bram'])),
        tracked('c', { ...scene('Well', 'Day 1', ['Bram']), npcs: [npc('Bram')] }),
    ];
    assert.equal(replayWorld(chat).world.npcs[0].majorWhy, 'recurring');
});

test('party members, A-Life threads and the AI word make an NPC major; the AI cannot demote', () => {
    const chat = [
        tracked('a', { npcs: [npc('Ari'), npc('Bram'), npc('Cass', { tier: 'major' }), npc('Dot')] }),
        tracked('b', { alife: { goals: ['Bram — wants revenge on the PC'] }, npcs: [npc('Cass', { tier: 'minor' })] }),
    ];
    const { world } = replayWorld(chat, { tiers: { party: ['Ari'] } });
    const why = Object.fromEntries(world.npcs.map((n) => [n.name, n.majorWhy]));
    assert.deepEqual(why, { Ari: 'party', Bram: 'story thread', Cass: 'story AI', Dot: '' });
});

test('random-encounter foes stay minor on the AI word, but not once they recur or join', () => {
    const chat = [
        tracked('a', { ...scene('Path', 'Day 1', ['Mossie']), npcs: [npc('Mossie', { tier: 'major' })], alife: { relations: ['Mossie — grateful after being spared'] } }),
    ];
    let world = replayWorld(chat, { tiers: { foes: ['Mossie'] } }).world;
    assert.equal(world.npcs[0].major, false);
    world = replayWorld(chat, { tiers: { foes: ['Mossie'], party: ['Mossie'] } }).world;
    assert.equal(world.npcs[0].majorWhy, 'party');
    chat.push(tracked('b', scene('Inn', 'Day 2', ['Mossie'])), tracked('c', scene('Inn', 'Day 3', ['Mossie'])));
    world = replayWorld(chat, { tiers: { foes: ['Mossie'] } }).world;
    assert.equal(world.npcs[0].majorWhy, 'recurring');
});

test('the player\'s pins win over everything', () => {
    const chat = [tracked('a', { npcs: [npc('Ari'), npc('Pip')] })];
    const { world } = replayWorld(chat, { tiers: { party: ['Ari'], pins: { ari: 'minor', Pip: 'major' } } });
    assert.deepEqual(world.npcs.map((n) => [n.name, n.major, n.majorWhy]), [['Ari', false, ''], ['Pip', true, 'pinned']]);
});

test('a short name ("Jimble") counts toward the full-named NPC', () => {
    const chat = [
        tracked('a', { npcs: [npc('Jimble Pebblesworth')] }),
        tracked('b', scene('A', 'Day 1', ['Jimble'])),
        tracked('c', scene('B', 'Day 1', ['Jimble'])),
        tracked('d', scene('C', 'Day 1', ['Jimble Pebblesworth'])),
    ];
    assert.equal(replayWorld(chat).world.npcs[0].majorWhy, 'recurring');
});

test('at the NPC cap minor NPCs are dropped first and majors are kept', () => {
    const world = createWorld();
    const names = tierNames({ party: ['Hero Zero'] });
    applyUpdate(world, { npcs: [npc('Hero Zero'), npc('Old Major', { tier: 'major' })] }, 0, names);
    for (let i = 0; i < 320; i++) applyUpdate(world, { npcs: [npc(`Extra ${i}`)] }, i + 1, names);
    assert.equal(world.npcs.length, 300);
    assert.ok(world.npcs.some((n) => n.name === 'Hero Zero'));
    assert.ok(world.npcs.some((n) => n.name === 'Old Major'));
    assert.ok(!world.npcs.some((n) => n.name === 'Extra 0'), 'the oldest minor went first');
    assert.ok(world.npcs.some((n) => n.name === 'Extra 319'));
});

test('the story AI sees every major NPC and only recent minors', () => {
    const world = createWorld();
    for (let i = 0; i < 40; i++) applyUpdate(world, { npcs: [npc(`Minor ${i}`)] }, i);
    applyUpdate(world, { npcs: [npc('Ancient Ally', { tier: 'major' })] }, 0);
    // Move the major to the front: met long ago.
    world.npcs.unshift(world.npcs.pop());
    rankNpcs(world, tierNames({}));
    const block = buildWorldPrompt(world);
    assert.match(block, /Other known NPCs: Ancient Ally/);
    assert.match(block, /Minor NPCs met recently: Minor 30, .*Minor 39/);
    assert.doesNotMatch(block, /Minor 29\b/);
});

test('present minors get a one-line note, majors their full notes, majors first', () => {
    const world = createWorld();
    applyUpdate(world, { ...scene('Market', 'Day 1', ['Pip', 'Bram']), npcs: [npc('Pip', { psychology: 'x'.repeat(400) }), npc('Bram', { tier: 'major', strengths: 'baking' })] }, 0);
    rankNpcs(world, tierNames({}));
    const block = buildWorldPrompt(world);
    const lines = block.split('\n');
    const at = lines.indexOf('**NPCs present** :');
    assert.equal(lines[at + 1], '### Bram');
    assert.match(lines[at + 2], /^- \*\*Personality & behavior:\*\*/);
    assert.match(lines[at + 3], /^- \*\*Strengths & weaknesses:\*\* strengths: baking/);
    assert.match(lines[at + 4], /^\*  Pip \(minor\): Pip traits$/);
});

test('the tracker request splits known NPCs by tier and asks for a tier', () => {
    const world = createWorld();
    applyUpdate(world, { npcs: [npc('Bram', { tier: 'major' }), npc('Pip')] }, 0);
    rankNpcs(world, tierNames({}));
    const [system, request] = buildTrackerRequest(world, [{ name: 'GM', text: 'hi' }]);
    assert.match(system.content, /"tier"/);
    assert.match(request.content, /Known NPCs \(major\): Bram/);
    assert.match(request.content, /Known NPCs \(minor, recent\): Pip/);
});

test('a carried snapshot keeps tiers, not the evidence behind them', () => {
    const chat = [
        tracked('a', { ...scene('A', 'Day 1', ['Bram']), npcs: [npc('Bram'), npc('Pip')] }),
        tracked('b', scene('B', 'Day 1', ['Bram'])),
        tracked('c', scene('C', 'Day 1', ['Bram'])),
    ];
    const snap = snapshotWorld(replayWorld(chat).world);
    assert.deepEqual(snap.npcs.map((n) => [n.name, n.tier]), [['Bram', 'major'], ['Pip', 'minor']]);
    for (const n of snap.npcs) assert.ok(!('seen' in n) && !('major' in n) && !('majorWhy' in n));
    const next = replayWorld([user('hi')], { start: JSON.parse(JSON.stringify(snap)) }).world;
    assert.deepEqual(next.npcs.map((n) => [n.name, n.major]), [['Bram', true], ['Pip', false]]);
});

test('the engine logs party members ever and random-encounter foes', () => {
    const tag = (name, data) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;
    const always = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0 });
    const chat = [
        ai(`Ari joins. ${tag('JOIN', { name: 'Ari', hp: 20 })}`),
        ai(`Ari leaves. ${tag('LEAVE', { name: 'Ari' })}`),
        user('We walk on.'),
        ai(`A wild Glep! ${tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Glep' }] })}`),
        ai(tag('END', { outcome: 'truce' })),
        user('Onward.'),
        ai(`Toriel blocks the way. ${tag('ENCOUNTER', { class: 'BOSS BATTLE', enemies: [{ name: 'Toriel' }] })}`),
    ];
    const { state } = replayChat(chat, { encounters: always });
    assert.deepEqual(state.npcLog.party, ['Ari']);
    assert.equal(state.party.length, 1);
    assert.deepEqual(state.npcLog.foes, ['Glep'], 'the boss is the story\'s own fight, not a random foe');
});
