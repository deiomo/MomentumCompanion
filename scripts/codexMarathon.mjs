// node scripts/codexMarathon.mjs
// One continuous chat. Sample every 500 story replies, then delete a turn
// far behind the replay checkpoint and verify the entire state again.
import assert from 'node:assert/strict';
import { replayChat } from '../modules/engine/core.js';
import { makeStored, replayWorld, normalizeUpdate } from '../modules/trackers/core.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';
import { duplicatePairs } from '../modules/trackers/merges.js';
import { profile } from '../modules/trackers/profiles.js';

const crew = [
    'Renée', 'Renee', 'Mira Green', 'Mira Black', '雪', '雪子', 'นที', 'نديم', 'Олена', 'Αθηνά',
    'A-12', 'A1.2', 'Dr. Quill', 'Dr. Quill Junior', 'Kana', 'Kana Ito', 'O’Toole', 'OTOOLE',
    '혜진', 'निशा', 'C++', '紅蓮', 'C-3', 'C3', 'K-9', 'K9', 'Riku', 'Riku Asmodeius', 'Aroha', 'Juno',
];
const chat = [];
const worldCache = {}, engineCache = {};
const recent = new Map();
const ids = new Map();
const captures = [];
const role = i => 'Envoy ' + (i + 1);

function read(warm) {
    const { state } = replayChat(chat, { pcName: 'Sam', cache: warm ? engineCache : null });
    const tiers = {
        party: state.npcLog.party, companions: state.party.slice(1).map(n => n.name),
        renames: state.npcRenames ?? [], actors: state.npcActors ?? [], life: state.npcLife ?? [],
    };
    const { world } = replayWorld(chat, { tiers, cache: warm ? worldCache : null });
    return { state, world };
}

function emit(mes, data) {
    const m = { mes, is_user: false, send_date: 'day-' + chat.length, extra: { momentum_identity: 1 } };
    m.extra.momentum_world = makeStored(m, normalizeUpdate(data));
    chat.push({ mes: 'Investigate the signal.', is_user: true }, m);
}

for (const [i, name] of crew.entries()) {
    const from = role(i);
    emit('The council assembles.', { npcs: [{ name: from, tier: 'major', nickname: 'Pilot', memories: ['serial-' + i] }] });
    const evidence = from + ' is ' + name + '.';
    emit(evidence, { identities: [{ from, name, evidence, status: 'confirmed', public: true }] });
}

let seed = 34007;
let denials = 0;
for (let day = crew.length * 2 + 1; day <= 5000; day++) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const i = seed % crew.length;
    const canonical = crew[i];
    const name = day % 3 === 0 ? role(i) : day % 3 === 1 ? canonical.normalize('NFD') : canonical;
    const token = 'signal-' + day;
    recent.set(canonical, token);
    const guest = 'Spectator ' + day;
    const evidence = name + ' is not Shadow ' + day + '.';
    const identities = [];
    if (day % 19 === 0) {
        // A bad tracker certifies a denial as a confirmed reveal.
        identities.push({ from: name, to: 'Shadow ' + day, status: 'confirmed', evidence, public: true });
        denials++;
    }
    emit(evidence, {
        scene: { npcs: [name, guest], date: 'Day ' + day, location: 'Gate ' + day % 250 },
        npcs: [{ name, statusWhere: 'Gate ' + day % 250, statusFeel: token, condition: token, knows: ['manifest-' + i] }, { name: guest }],
        alife: { online: [name + ' — ' + token], offline: [] },
        identities, news: [{ name: 'signal ' + day, event: token }],
        locations: [{ name: 'Gate ' + day % 250, condition: token, partOf: 'Ring ' + day % 5,
            people: [name], time: 'night shift', objects: 'beacon ' + day }],
    });
    if (day % 500 !== 0) continue;
    const { world } = read(true);
    assert.equal(world.tick, day);
    assert.equal(world.npcs.length, 300);
    assert.equal(world.scene.npcs[0], canonical);
    assert.equal(new Set(world.npcs.map(n => n.id)).size, 300);
    assert.equal(world.npcs.some(n => n.name.startsWith('Shadow ')), false);
    for (const [j, actor] of crew.entries()) {
        const exact = world.npcs.filter(n => n.name === actor);
        assert.equal(exact.length, 1, actor);
        const person = exact[0];
        if (!ids.has(actor)) ids.set(actor, person.id);
        assert.equal(person.id, ids.get(actor));
        assert.equal(profile(world.npcs, role(j)), person);
        assert.equal(person.condition, recent.get(actor));
        assert.equal(person.statusFeel, recent.get(actor));
        assert.deepEqual(person.memories, ['serial-' + j]);
    }
    const gate = world.locations.at(-1);
    assert.deepEqual(gate.people, [canonical]);
    assert.equal(gate.name, world.npcs.find(n => n.name === canonical).statusWhere);
    assert.equal(gate.objects, 'beacon ' + day);
    const block = buildWorldPrompt(world, { mentions: chat.at(-1).mes });
    assert.deepEqual(block.match(/manifest-\d+/g), ['manifest-' + i]);
    assert.ok(block.includes(token));
    assert.equal(duplicatePairs(world.npcs).some(p => p.auto), false);
    captures.push({ day, promptChars: block.length });
}

const original = read(true);
assert.deepEqual(original, read(false));
const removed = chat.splice(1344, 2);
const shorter = read(true);
assert.equal(shorter.world.tick, 4999);
assert.deepEqual(shorter, read(false));
chat.splice(1344, 0, ...removed);
assert.deepEqual(read(true), original);
console.log({ messages: chat.length, identities: ids.size, visitors: chat.length / 2 - crew.length * 2, denials, captures });
