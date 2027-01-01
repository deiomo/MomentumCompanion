// Synthetic tracker replies through the same two replays as the live HUD.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, snapshotState, findMember } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { makeStored, normalizeUpdate, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { suggestions } from '../modules/trackers/profiles.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';

const tag = (event, data) => '<!-- RPG_' + event + ' ' + JSON.stringify(data) + ' -->';
function reply(mes, update, fixes) {
    const message = { mes, is_user: false, extra: { momentum_identity: 1 } };
    if (update) message.extra.momentum_world = makeStored(message, normalizeUpdate(update));
    if (fixes) message.extra.momentum_fixes = fixes;
    return message;
}
const from = 'Pointman 2';
const to = 'Tomas';
const cast = [from, 'Pointman 20'];
const reveal = 'Pointman 2 is Tomas.';
const claim = (evidence = reveal, extra = {}) => ({ kind: 'npcs', from, name: to, status: 'confirmed', public: true, evidence, ...extra });
const report = (mes, ...identities) => reply(mes, { identities });
const recruit = () => reply(tag('JOIN', { name: from }), { npcs: cast.map(name => ({ name })), scene: { npcs: cast } });
const fix = (action, extra = {}) => reply('A pause.', null, [{ op: 'codex', kind: 'npcs', from, action, ...extra }]);
function run(chat, { cache, worldCache, carry, start, upTo } = {}) {
    const { state } = replayChat(chat, { pcName: 'Alex', forgiving: true, carry, cache, upTo });
    const tiers = { party: state.npcLog.party, renames: state.npcRenames ?? [] };
    const { world } = replayWorld(chat, { tiers, cache: worldCache, start, upTo });
    return { state, world };
}
const names = world => world.npcs.map(n => n.name).sort();
const transfer = ({ state, world }) => ({ carry: snapshotState(state), start: snapshotWorld(world) });

test('a verified reveal keeps the stable profile, scene and roster through cache changes, edits and carry', () => {
    const chat = [recruit(), reply(reveal)];
    const opts = { cache: {}, worldCache: {} };
    const before = run(chat, opts);
    chat[1] = report(reveal, claim());
    const after = run(chat, opts);
    assert.equal(after.state.party[1].name, to);
    const npc = after.world.npcs.find(n => n.name === to);
    assert.equal(npc.id, before.world.npcs[0].id);
    assert.equal(npc.id, run([], transfer(after)).world.npcs.find(n => n.name === to).id);
    assert.deepEqual(npc.aliases, [from]);
    assert.deepEqual(after.world.scene.npcs, [to, cast[1]]);
    assert.deepEqual(after, run(chat));
    assert.equal(run(chat, { ...opts, upTo: 0 }).state.party[1].name, from);
    chat[1].mes = 'No answer.';
    assert.deepEqual(run(chat, opts), before);
});

test('require both complete names in one visible quote in the newest reply', () => {
    for (const [text, evidence = text] of [
        ['“My name is Tomas.”'], ['Pointman 20 is Tomas.'], ['Pointman 2 is Tomasina.'],
        ['Pointman 2 is Tomasina.', 'Pointman 2 is Tomas'], ['Pointman 2 is Tomas猫.'],
        ['[PLAN]' + reveal + '[/PLAN]', reveal], ['<!-- ' + reveal + ' -->', reveal],
        ['The scout refuses.', reveal], ['<details>' + reveal + '</details>', reveal],
    ]) {
        const chat = [recruit(), report(text, claim(evidence))];
        const result = run(chat);
        assert.equal(result.state.party[1].name, from, text);
        for (const world of [result.world, replayWorld(chat).world]) {
            assert.deepEqual(names(world), cast);
            assert.equal(world.npcs[0].identities[0].status, 'suspected');
        }
    }
});

test('many-to-one and one-to-many conflicts require review in both replays', () => {
    for (const [evidence, extra] of [['Pointman 20 is Tomas.', { from: cast[1] }], ['Pointman 2 is Elias.', { name: 'Elias' }]]) {
        const chat = [recruit(), report(reveal + ' ' + evidence, claim(), claim(evidence, extra))];
        const { state, world } = run(chat);
        assert.equal(state.party[1].name, from);
        assert.deepEqual(names(world), cast);
        assert.deepEqual(names(replayWorld(chat).world), cast);
        assert.equal(world.npcs[0].identities[0].conflict, true);
    }
});

test('modern tracker aliases and unsupported tags stay provisional, legacy saves still replay', () => {
    const tagOnly = tag('RENAME', { from, to });
    for (const entry of [{ previousName: from }, { nickname: from }, { aliases: [from] }]) {
        const { state, world } = run([recruit(), reply('Tomas.', { npcs: [{ name: to, ...entry }] })]);
        assert.equal(state.party[1].name, from);
        assert.equal(world.npcs.length, 3);
    }
    for (const status of ['claimed', 'false', 'unknown', 'suspected']) {
        const { state, world } = run([recruit(), report(reveal, claim(reveal, { status }))]);
        assert.equal(state.party[1].name, from);
        assert.equal(world.npcs[0].identities[0].status, status);
    }
    assert.equal(run([recruit(), reply(tagOnly)]).state.party[1].name, from);
    assert.equal(run([recruit(), { mes: tagOnly }]).state.party[1].name, to);
    assert.equal(run([recruit(), reply(reveal + tag('RENAME', { from, to, public: true, evidence: reveal }))]).state.party[1].name, to);
});

test('multiple private disclosures retain the public roster and separate witnesses through continuation', () => {
    const second = 'Tomas is Elias Vale.';
    const first = claim(reveal, { public: false, knownBy: ['Mara'] });
    const next = claim(second, { from: to, name: 'Elias Vale', public: false, knownBy: ['Nia'] });
    const chat = [recruit(), report(reveal, first), report(second, next),
        reply('They wait.', { scene: { npcs: cast }, news: [{ name: 'Report', event: 'Tomas saw Elias Vale.' }] })];
    const result = run(chat);
    for (const { state, world } of [result, run([], transfer(result))]) {
        assert.equal(state.party[1].name, from);
        assert.equal(findMember(state, 'Elias Vale'), state.party[1]);
        assert.ok(world.npcs.some(n => n.name === 'Elias Vale'));
        assert.doesNotMatch(buildWorldPrompt(world), /Tomas|Elias Vale/);
        assert.match(buildWorldPrompt(world), /Pointman 2\b/);
        assert.doesNotMatch(buildStatePrompt(state), /Tomas|Elias Vale/);
    }
    const { world } = run([reply('Mara enters.', { scene: { npcs: [from, 'Mara'] } })], transfer(result));
    assert.match(buildWorldPrompt(world), /Tomas.*Mara/);
    assert.doesNotMatch(buildWorldPrompt(world), /Elias Vale/);
    const line = 'Pointman 2 is Elias Vale.';
    const open = run([report(line, claim(line, { name: 'Elias Vale' }))], transfer(result));
    assert.equal(open.state.party[1].name, 'Elias Vale');
    assert.doesNotMatch(buildWorldPrompt(open.world), /Tomas/);
});

test('Keep separate blocks inferred and confirmed links across chats, manual merge is deliberate', () => {
    const chat = [recruit(), reply('A stranger.', { npcs: [{ name: to }] }), report(reveal, claim(reveal, { status: 'claimed' }))];
    const { world } = run(chat);
    assert.deepEqual(suggestions(world.npcs, world.npcs[0]).map(n => n.name), [to]);
    const kept = run([...chat, fix('separate', { to })]);
    const later = run([report(reveal, claim())], transfer(kept));
    assert.equal(later.state.party[1].name, from);
    assert.equal(later.world.npcs.length, 3);
    assert.deepEqual(suggestions(later.world.npcs, later.world.npcs[0]), []);
    const merged = run([reply('', null, [{ op: 'rename', from, to }])], transfer(later));
    assert.equal(merged.state.party[1].name, to);
    assert.equal(merged.world.npcs.length, 2);
});

test('profile locks, personal knowledge, history and bonds survive merge and continuation', () => {
    const actor = { name: from, traits: 'grim', memories: ['spared at the gate'], secrets: ['secret vault'],
        knows: ['key code'], wrongBelief: ['gate is open'], bonds: ['Mara — betrayed me'], ambition: 'freedom' };
    const first = run([recruit(), reply('At the gate.', { npcs: [actor] }),
        fix('edit', { fields: { traits: 'kind' }, locks: ['traits'] }),
        reply(reveal, { npcs: [{ name: to, traits: 'angry', memories: ['met Nia'] }], identities: [claim()] })]);
    const result = run([reply('Next.', { npcs: [{ name: from, traits: 'cold', loyalty: 'rebel' }] })], transfer(first));
    const npc = result.world.npcs.find(n => n.name === to);
    assert.equal(npc.traits, 'kind');
    assert.deepEqual(npc.memories, ['spared at the gate', 'met Nia']);
    assert.ok(npc.history.some(h => h.before === 'grim' && h.after === 'kind'));
    const prompt = buildWorldPrompt(result.world, { battle: true });
    for (const value of ['spared at the gate', 'betrayed me', 'mistakenly believes', 'freedom', 'rebel', 'key code']) assert.ok(prompt.includes(value));
    assert.doesNotMatch(prompt, /secret vault/);
});

test('a missing or defeated actor is distinct from a deceased one, returns need a named explanation', () => {
    const name = 'Dara';
    const update = (lifeState, lifeEvidence) => reply(lifeEvidence ?? 'News arrives.', { npcs: [{ name, lifeState, lifeEvidence }] });
    const join = reply(tag('JOIN', { name }));
    const fight = reply(tag('ENCOUNTER', { enemies: [name] }));
    const start = transfer(run([update('deceased')]));
    assert.equal(run([join], start).state.party.length, 1);
    assert.equal(run([fight], start).state.combat, null);
    assert.equal(run([update('alive'), join], start).state.party.length, 1);
    assert.equal(run([update('missing')], start).world.npcs[0].lifeState, 'deceased');
    const back = run([update('alive', 'The shrine revived Dara.'), join], start);
    assert.equal(back.world.npcs[0].lifeState, 'alive');
    assert.equal(back.state.party[1].name, name);
    assert.equal(run([update('missing'), join]).state.party[1].name, name);
});

test('a location reveal preserves the map, id, old label, scene and locks', () => {
    const line = 'Station 9 is Haven.';
    const start = reply('Docking.', { scene: { location: 'Station 9' }, locations: [{ name: 'Station 9', layout: 'ring' }] });
    const id = run([start]).world.locations[0].id;
    const world = run([start, report(line, claim(line, { kind: 'locations', from: 'Station 9', name: 'Haven' }))]).world;
    assert.equal(world.locations[0].id, id);
    assert.deepEqual(world.locations[0].aliases, ['Station 9']);
    assert.equal(world.scene.location, 'Haven');
    const later = run([reply('We return.', { scene: { location: 'Station 9' } })], { start: snapshotWorld(world) });
    assert.equal(later.world.scene.location, 'Haven');
    assert.equal(later.world.locations[0].layout, 'ring');
});

test('30 inactive tracker updates archive only minor NPCs, reappearance and restore work after carry', () => {
    const first = reply('Market.', { npcs: [{ name: 'Kai' }, { name: 'Kai Lake' }, { name: 'Una', tier: 'major' }] });
    const turns = Array.from({ length: 30 }, () => reply('Night.', { scene: { time: 'Night', npcs: ['Kai Lake'] } }));
    assert.equal(run([first, ...turns.slice(1)]).world.npcs[0].archived, undefined);
    const after = run([first, ...turns]);
    assert.deepEqual(after.world.npcs.filter(n => n.archived).map(n => n.name), ['Kai']);
    const restored = run([fix('archive', { from: 'Kai', value: false })], transfer(after));
    assert.equal(restored.world.npcs[0].archived, undefined);
    const returned = run([reply('Kai returns.', { scene: { npcs: ['Kai'] } })], transfer(after));
    assert.equal(returned.world.npcs[0].archived, undefined);
});

test('recruited nemeses remember their past after leaving the encounter pool and continuing', () => {
    const name = 'Vane';
    const carry = { ...snapshotState(run([]).state), nemeses: [{ name, count: 2, outcome: 'yielded', level: 4 }] };
    const joined = run([reply(tag('JOIN', { name }))], { carry });
    assert.equal(joined.state.nemeses, undefined);
    const renamed = run([reply('', null, [{ op: 'rename', from: name, to: 'Vanessa' }])], transfer(joined));
    assert.match(buildStatePrompt(run([], transfer(renamed)).state), /Vanessa previously yielded \(2 encounters\)/);
});

test('a later conflicting reveal using an obsolete public label cannot redirect the first profile', () => {
    const other = 'Pointman 2 is Nia.';
    const chat = [recruit(), report(reveal, claim()), report(other, claim(other, { name: 'Nia' }))];
    assert.equal(run(chat).state.party[1].name, to);
    assert.deepEqual(names(replayWorld(chat).world), [cast[1], to]);
});

test('a player life lock outranks tracker reports and a correction can remove it', () => {
    const dead = fix('edit', { from: 'Nia', fields: { lifeState: 'deceased' }, locks: ['lifeState'] });
    const cameBack = 'A healer revived Nia.';
    const join = reply(tag('JOIN', { name: 'Nia' }));
    const chat = [reply('Nia.', { npcs: [{ name: 'Nia' }] }), dead, reply(cameBack, {
        npcs: [{ name: 'Nia', lifeState: 'alive', lifeEvidence: cameBack }],
    })];
    assert.equal(run([...chat, join]).state.party.length, 1);
    assert.equal(run(chat).world.npcs[0].lifeState, 'deceased');
    const unlocked = fix('edit', { from: 'Nia', fields: { lifeState: 'alive' }, locks: [] });
    assert.equal(run([...chat, unlocked, join]).state.party[1].name, 'Nia');
});

test('an already established name on another NPC goes to review even on a later turn', () => {
    const first = reply('The scouts meet.', { npcs: cast.map(name => ({ name })) });
    const second = 'Pointman 20 is Tomas.';
    const chat = [first, report(reveal, claim()), report(second, claim(second, { from: cast[1] }))];
    for (const world of [run(chat).world, replayWorld(chat).world]) {
        assert.deepEqual(names(world), [cast[1], to]);
        assert.equal(world.npcs.find(n => n.name === cast[1]).identities[0].status, 'suspected');
    }
    const manual = reply('Correction.', null, [{ op: 'rename', from: cast[1], to }]);
    assert.deepEqual(names(run([...chat, manual]).world), [to]);
});

test('a changing bond replaces the right relationship and retains the original in history', () => {
    const first = reply('An uneasy alliance.', { npcs: [{ name: 'Nia', bonds: ['Mara — trusts her', 'Jae — ally'] }] });
    const later = reply('A betrayal.', { npcs: [{ name: 'Nia', bonds: ['Mara — distrusts her'] }] });
    const npc = run([first, later]).world.npcs[0];
    assert.deepEqual(npc.bonds, ['Jae — ally', 'Mara — distrusts her']);
    assert.match(npc.history.at(-1).before, /Mara — trusts her/);
});

test('a short name embedded only in the new full name cannot prove a reveal', () => {
    const text = 'Tomas Vale has arrived.';
    const first = reply('Tomas waits.', { npcs: [{ name: 'Tomas' }] });
    const chat = [first, report(text, claim(text, { from: 'Tomas', name: 'Tomas Vale' }))];
    assert.deepEqual(names(run(chat).world), ['Tomas']);
});

test('editing an old location record revalidates later ID-bound renames in cached combat', () => {
    const first = reply('Docking.', { scene: { location: 'Bay' }, locations: [{ name: 'Bay' }] });
    const id = run([first]).world.locations[0].id;
    assert.ok(id);
    const chat = [first, fix('rename', { kind: 'locations', from: 'Bay', to: 'Haven', id }),
        ...Array.from({ length: 100 }, () => reply('Time passes.'))];
    const cache = {};
    const before = run(chat, { cache }).state;
    first.extra.momentum_world.update.locations = [];
    const fresh = run(chat).state;
    assert.equal(before.scene.location, 'Haven');
    assert.equal(fresh.scene.location, 'Bay');
    assert.deepEqual(run(chat, { cache }).state, fresh);
});
