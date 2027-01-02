// Regression cases from scripts/codexStress.mjs plus deliberately ambiguous casts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, snapshotState } from '../modules/engine/core.js';
import { makeStored, normalizeUpdate, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { buildWorldPrompt, buildTrackerRequest } from '../modules/trackers/prompt.js';
import { duplicatePairs } from '../modules/trackers/merges.js';
import { suggestionIndex, labels, apart } from '../modules/trackers/profiles.js';
import { identityKey } from '../modules/engine/text.js';

function reply(mes, update) {
    const m = { mes, is_user: false, extra: { momentum_identity: 1 } };
    if (update) m.extra.momentum_world = makeStored(m, normalizeUpdate(update));
    return m;
}

function reveal(from, to, options = {}) {
    const evidence = from + ' is ' + to + '.';
    return reply(evidence, { identities: [{ from, to, status: 'confirmed', public: true, evidence, ...options }] });
}

function run(chat, prev, cache = {}) {
    const { state } = replayChat(chat, { pcName: 'Arlo', carry: prev?.engine, worldStart: prev?.world, cache: cache.engine });
    const tiers = { party: state.npcLog.party, companions: state.party.slice(1).map(m => m.name),
        renames: state.npcRenames ?? [], actors: state.npcActors ?? [], life: state.npcLife ?? [] };
    const { world } = replayWorld(chat, { tiers, start: prev?.world, cache: cache.world });
    return { state, world };
}

const snapshot = ({ state, world }) => JSON.parse(JSON.stringify({ engine: snapshotState(state), world: snapshotWorld(world) }));
const tag = (key, value) => '<!-- RPG_' + key + ' ' + JSON.stringify(value) + ' -->';

test('shared first names, accent pairs, abbreviations and radio callsigns cannot expose bystander knowledge', () => {
    for (const [first, second] of [
        ['Riku', 'Riku Asmodeius'], ['Renée', 'Renee'], ['A-12', 'A1.2'], ['船長', '副船長'], ['K-9', 'K9'],
    ]) {
        const npcs = [{ name: first, knows: ['gate opens at dusk'] }, { name: second, knows: ['other password'] }];
        for (const order of [npcs, [...npcs].reverse()]) {
            const { world } = run([reply('Roll call.', { npcs: order, scene: { npcs: [first] } })]);
            assert.equal(world.npcs.length, 2);
            assert.equal(duplicatePairs(world.npcs).some(pair => pair.auto), false);
            for (const battle of [true, false]) {
                const prompt = buildWorldPrompt(world, { battle, mentions: first });
                assert.match(prompt, /gate opens at dusk/);
                assert.doesNotMatch(prompt, /other password/);
            }
        }
    }
});

test('an ambiguous speaker gives neither namesake a speaking part or access to private facts', () => {
    const npcs = ['Mira Green', 'Mira Black'].map(name => ({ name, nickname: 'Doc', knows: ['classified'], traits: 'physician' }));
    for (const label of ['Mira', 'Doc']) {
        const { world } = run([reply('A voice on the radio.', { npcs, scene: { npcs: [label] } })]);
        assert.doesNotMatch(buildWorldPrompt(world, { mentions: label }), /classified|physician/);
    }
    const { world } = run([reply('One voice left.', { npcs: [npcs[0]], scene: { npcs: ['Doc'] } })]);
    assert.match(buildWorldPrompt(world), /classified/);
});

test('an unverified nickname does not become an authoritative former name on a reveal', () => {
    const first = run([reply('The medic arrives.', { npcs: [{ name: 'Medic 4', nickname: 'Doc', traits: 'surgeon' }] }),
        reveal('Medic 4', 'Yuna')]);
    const { world } = run([reply('Doc returns from the mines.', { scene: { npcs: ['Doc'] },
        npcs: [{ name: 'Doc', traits: 'miner' }, { name: 'Medic 4', condition: 'healthy' }] })], snapshot(first));
    assert.deepEqual(world.npcs.map(n => [n.name, n.traits, n.condition]), [['Yuna', 'surgeon', 'healthy'], ['Doc', 'miner', undefined]]);
    assert.doesNotMatch(buildWorldPrompt(world, { mentions: 'Doc' }), /surgeon/);
});

test('repeated identical spawns have distinct IDs through reveals, continuation, rollback and re-recruitment', () => {
    const role = 'Guard 2';
    const names = Array.from({ length: 12 }, (_, i) => 'Agent ' + String.fromCharCode(65 + i));
    const chat = [];
    const caches = { engine: {}, world: {} };
    let start;
    const ids = [];
    for (const [i, name] of names.entries()) {
        if (i === 6) {
            start = snapshot(run(chat, start));
            chat.length = 0;
        }
        const spawn = reply(tag('ENCOUNTER', { enemies: [{ name: role, level: 6 }] }), { npcs: [{ name: role }] });
        const recruit = reply(tag('JOIN', { name: role }), { npcs: [{ name: role, memories: ['oath ' + i] }] });
        chat.push(spawn, recruit, reveal(role, name));
        const result = run(chat, start, caches);
        assert.deepEqual(result, run(chat, start));
        const { state, world } = result;
        const current = world.npcs.find(n => n.name === name);
        assert.equal(state.party[1].name, name);
        assert.equal(current.actorId, state.party[1].actorId);
        assert.equal(world.npcs.length, i + 1);
        assert.equal(world.npcs.filter(n => n.aliases?.includes(role)).length, 1);
        ids.push(current.id);
        assert.equal(new Set(ids).size, i + 1);
        assert.deepEqual(world.npcs.map(n => n.id), ids);
        for (const [j, n] of world.npcs.entries()) assert.deepEqual(n.memories, ['oath ' + j]);
        const last = chat.pop();
        assert.equal(run(chat, start, caches).state.party[1].name, role);
        chat.push(last, reply(tag('LEAVE', { name })));
    }
});

test('a full cast of majors keeps the party, the current visitor and locked profiles', () => {
    const chat = [reply(tag('JOIN', {name:'Sen'}), { npcs: [{ name: 'Sen' }, { name: 'Witness' }] })];
    const { world } = run(chat);
    const lock = reply('Protect the record.');
    lock.extra.momentum_fixes = [{ op: 'codex', kind: 'npcs', action: 'edit', id: world.npcs[1].id,
        from: 'Witness', fields: { traits: 'masked' }, locks: ['traits'] }];
    chat.push(lock);
    for (let i = 0; i < 40; i++) {
        chat.push(reply('Delegation ' + i, { npcs: Array.from({length: 8}, (_, j) => ({name: 'Delegate ' + (i*8+j), tier: 'major'})) }));
    }
    chat.push(reply('A courier arrives.', { scene: { npcs: ['Courier'] }, npcs: [{name:'Courier', traits:'injured'}] }));
    const after = run(chat);
    for (const w of [after.world, run([], snapshot(after)).world]) {
        assert.equal(w.npcs.length, 300);
        assert.deepEqual(w.npcs.find(n => n.name === 'Witness').locks, ['traits']);
        assert.equal(w.npcs.find(n => n.name === 'Sen').actorId, after.state.party[1].actorId);
        assert.match(buildWorldPrompt(w), /injured/);
    }
});

test('revisiting the oldest district updates its news, condition and owner before eviction', () => {
    const locations = Array.from({length: 200}, (_, i) => ({name: 'Port ' + i, condition: 'frozen'}));
    const news = Array.from({length: 150}, (_, i) => ({name: 'Dispatch ' + i, event: 'frozen'}));
    const chat = [reply('Winter.', { locations, news })];
    const id = run(chat).world.locations[0].id;
    chat.push(reply('The harbor thaws.', {
        locations: [{ name:'Port 0', owner:'Union', condition:'open' }, { name:'New Port' }],
        news: [{name:'Dispatch 0',event:'trade resumes'}, {name:'Dispatch 150',event:'election'}],
        scene: { location:'Port 0' },
    }));
    const { world } = run(chat);
    assert.equal(world.locations.find(n => n.name === 'Port 0').id, id);
    assert.match(buildWorldPrompt(world), /### This place: Port 0\n- \*\*Condition & ownership:\*\* open; owner: Union/);
    assert.match(buildWorldPrompt(world), /Dispatch 0: trade resumes/);
    assert.match(buildTrackerRequest(world, [])[1].content, /Dispatch 0/);
});

test('A-Life updates only verified subjects, preserves quoted events, respects private names and explicit clears', () => {
    const first = reply('The pact.', { npcs: [{ name: 'Echo 3' }, { name: 'Mist' }],
        alife: { relations: ['Echo 3 & Mist — signed as Echo 3'], goals: ['Echo 3 — visit Mist'] } });
    const chat = [first, reveal('Echo 3', '霞'), reveal('Mist', 'Kiri', { public: false, knownBy: ['Nia'] })];
    const prev = run(chat);
    assert.deepEqual(prev.world.alife.relations, ['霞 & Mist — signed as Echo 3']);
    const update = reply('A new watch.', { scene: { npcs: ['霞', 'Echo 3', 'Mist'] },
        alife: { goals: [], online: ['Echo 3 — on watch', '霞 — on watch', 'Kiri — standing by'], offline: [] } });
    const { world } = run([update], snapshot(prev));
    assert.deepEqual(world.alife.online, ['霞 — on watch', 'Mist — standing by']);
    assert.deepEqual(world.alife.goals, []);
    assert.deepEqual(world.scene.npcs, ['霞', 'Mist']);
    assert.doesNotMatch(buildWorldPrompt(world), /Kiri|visit Mist/);
});

test('indexed duplicate suggestions agree with exhaustive review for ambiguous names, aliases and disputed identities', () => {
    const list = Array.from({ length: 300 }, (_, i) => ({ name: 'Unit ' + i, id: String(i) }));
    Object.assign(list[0], { nickname: 'Eva', apart: ['1'] });
    Object.assign(list[1], { aliases: ['Eva', 'Unit 8'] });
    Object.assign(list[2], { formerNames: ['Eva Jane', 'Unit 7 Prime'] });
    Object.assign(list[3], { identities: [{ status: 'claimed', to: 'Unit 4' }, {status:'false',to:'Unit 6'}] });
    Object.assign(list[4], { name: 'Unit 4', publicName: 'Unit 2' });
    const names = e => [...labels(e), e.nickname].filter(Boolean).map(identityKey);
    const lookup = suggestionIndex(list);
    for (const entry of list) {
        const claims = (entry.identities ?? []).filter(r => !['false','confirmed'].includes(r.status)).map(r => identityKey(r.to));
        const expected = list.filter(other => other !== entry && !apart(entry, other) && names(other).some(n =>
            claims.includes(n) || names(entry).some(k => n === k || n.startsWith(k + ' ') || k.startsWith(n + ' '))));
        assert.deepEqual(lookup(entry), expected);
    }
});

test('explicit escapes, clear tags and changed zones outrank stale tracker fields on the same reply', () => {
    const cell = { location: 'Cell', captive: true, zone: 'Safe', activity: 'Resting', weather: 'rain' };
    const escaped = { location: 'Courtyard', captive: false, zone: 'Dangerous', activity: 'Exploring' };
    const chat = [reply('Imprisoned.', {scene: cell}), reply('The party escapes.' + tag('SCENE', escaped), { scene: cell })];
    const { state, world } = run(chat);
    assert.deepEqual(world.scene, { ...escaped, weather: 'rain' });
    assert.deepEqual(state.scene, world.scene);
    chat.push(reply('Fade to black.' + tag('SCENE', {clear: true}), { scene: cell, news: [{name:'Escape'}] }));
    const after = run(chat);
    assert.equal(after.world.scene, null);
    assert.equal(after.state.scene, undefined);
    assert.equal(after.world.news[0].name, 'Escape');
    const pinned = reply('Night falls.', {scene: cell});
    pinned.extra.momentum_fixes = [{op:'scene',zone:'Safe'}];
    const next = run([pinned, reply(tag('SCENE',{zone:'Dangerous'})), reply('Wolves circle.',{scene:{zone:'Dangerous'}})]);
    assert.equal(next.state.scene.zone, 'Dangerous');
    assert.equal(next.world.scene.zone, 'Dangerous');
});

test('partial A-Life transitions retire only the opposite entry for that actor, including verified aliases', () => {
    const chat = [reply('A day away.', {npcs:[{name:'Fox 4'}], alife:{offline:['Fox 4 — away','Fox 40 — busy','Rain fell.']}}),
        reveal('Fox 4','Nao'), reply('She returns.', {alife:{online:['Fox 4 — back']}})];
    const {world} = run(chat);
    assert.deepEqual(world.alife, {online:['Nao — back'], offline:['Fox 40 — busy','Rain fell.']});
    chat.push(reply('She departs.', {alife:{offline:['Nao — left']}}));
    assert.deepEqual(run(chat).world.alife, {online:[], offline:['Nao — left']});
});

test('many manual life changes validate at their own turn after deletion and cached replay', () => {
    const cache = { engine: {}, world: {} };
    const chat = [];
    for (let i = 0; i < 30; i++) {
        const name = 'Delegate ' + i;
        const m = reply('Meet ' + name, { npcs: [{name}] });
        const {id} = replayWorld([m]).world.npcs[0];
        const next = reply('Absent ' + i);
        next.extra.momentum_fixes = [{op:'codex',kind:'npcs',action:'edit',from:name,id,fields:{lifeState:'missing'}}];
        chat.push(m, next);
    }
    assert.equal(run(chat, undefined, cache).state.npcLife.length, 30);
    chat.splice(14, 1);
    const after = run(chat, undefined, cache);
    assert.equal(after.state.npcLife.length, 29);
    assert.ok(!after.state.npcLife.some(n => n.name === 'Delegate 7'));
    assert.deepEqual(after, run(chat));
    assert.ok(after.world.npcs.every(n => n.lifeState === 'missing'));
});

test('swiping between incompatible identity reveals, deleting and restoring keeps one recruited actor', () => {
    const role = 'Pointman 2';
    const chat = [
        reply(tag('ENCOUNTER', { enemies: [{ name: role, level: 6 }] }), { npcs: [{ name: role }] }),
        reply(tag('JOIN', { name: role }), { npcs: [{ name: role, memories: ['rescued at the bridge'] }], scene: { npcs: [role] } }),
    ];
    const caches = { engine: {}, world: {} };
    const base = run(chat, undefined, caches);
    const actor = base.state.party[1].actorId;
    assert.ok(actor);
    const alternatives = [reveal(role, 'Tomas'), reveal(role, 'Emi'), reply('He declines to answer.')];
    const message = { swipes: alternatives.map(m => m.mes) };
    chat.push(message);
    for (const i of [0, 1, 2, 1, 0]) {
        Object.assign(message, structuredClone(alternatives[i]), { swipe_id: i });
        const current = run(chat, undefined, caches);
        assert.deepEqual(current, run(chat));
        const { state, world } = current;
        const name = ['Tomas', 'Emi', role][i];
        assert.equal(state.party[1].name, name);
        assert.equal(state.party[1].actorId, actor);
        assert.deepEqual(world.npcs.map(n => [n.name, n.actorId, n.memories]), [[name, actor, ['rescued at the bridge']]]);
        assert.deepEqual(duplicatePairs(world.npcs), []);
        const prompt = buildWorldPrompt(world, { mentions: name });
        for (const other of ['Tomas', 'Emi'].filter(n => n !== name)) {
            assert.ok(!labels(world.npcs[0]).includes(other));
            assert.ok(!prompt.includes(other));
        }
    }
    chat.pop();
    assert.deepEqual(run(chat, undefined, caches), base);
    chat.push(message);
    assert.deepEqual(run(chat, undefined, caches), run(chat));
});
