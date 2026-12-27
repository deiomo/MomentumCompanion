// node scripts/codexStress.mjs [chapters] [turns per chapter]
// Uses saved, scripted tracker JSON. No network calls, clock assertions or live chats.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { replayChat, snapshotState } from '../modules/engine/core.js';
import { makeStored, readTrackerReply, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { buildTrackerRequest, buildWorldPrompt } from '../modules/trackers/prompt.js';
import { duplicatePairs } from '../modules/trackers/merges.js';
import { prefixKeys, requestKey, staleReports } from '../modules/trackers/timeline.js';

const chapters = Number(process.argv[2] ?? 4);
const turns = Number(process.argv[3] ?? 600);
assert.ok(Number.isSafeInteger(chapters) && chapters > 0 && Number.isSafeInteger(turns) && turns >= 10);
const hazards = [
    ['shogunate roadblock', 'released', 'Exploring'],
    ['orbital quarantine', 'cleared for travel', 'Resting'],
    ['corsair blockade', 'parley', 'Conversation'],
    ['sealed archive', 'released', 'Exploring'],
];
const regions = ['Edo', 'Lunar colony', 'Glass archipelago', 'Sunken library'];
const metrics = {};
const failures = {};
let checks = 0, checkpoints = 0, peakPrompt = 0, peakRequest = 0, peakCast = 0, peakLocations = 0, peakNews = 0;
function time(label, fn) {
    const start = performance.now();
    const result = fn();
    (metrics[label] ??= []).push(performance.now() - start);
    return result;
}
function check(value, label, day) {
    checks++;
    if (value) return;
    const entry = failures[label] ??= { firstDay: day, count: 0 };
    entry.count++;
}
const scout = 'Mio';
const role = 'Surveyor 7';
const other = 'Mio Kuroda';
const tag = (name, data) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
const npc = (name, fields) => ({ name, ...fields });
function episode(day, region, alternate = false) {
    const place = 'Station ' + (day % 227);
    const visitor = 'Courier ' + day;
    const condition = alternate ? 'quarantined' : day % 2 ? 'rebuilt' : 'flooded';
    const event = place + ' ' + condition + ' on day ' + day;
    const alias = day === 1 || day % 5 === 0 ? role : scout;
    const cast = [
        npc(alias, { condition: 'shift ' + day, memories: [event] }),
        npc(visitor, { traits: 'courier badge ' + day }),
    ];
    let mes = event + '. ' + alias + ' meets ' + visitor + '.';
    if (day === 1) {
        mes += tag('JOIN', { name: role, level: 4 });
        cast.push(npc(other, { knows: ['sealed testament'], tier: 'major' }));
    }
    const identities = [];
    if (day === 2) {
        const evidence = role + ' is ' + scout + '.';
        mes += ' ' + evidence;
        identities.push({ kind: 'npcs', from: role, name: scout, public: true, status: 'confirmed', evidence });
    }
    // Explicit story events occasionally contradict the background tracker.
    // Send real capture and release tags, keeping unrelated tracker fields.
    const [hazard, outcome, activity] = hazards[regions.indexOf(region)];
    const sceneTag = day % 41 === 0 ? { captive: true, activity: 'Resting' } :
        day % 41 === 1 && day > 1 ? { captive: false, activity } : null;
    if (sceneTag) mes += ' ' + (sceneTag.captive ? hazard : outcome) + '. ' + tag('SCENE', sceneTag);
    const news = day % 13 === 0 ? 'Tide bulletin' : 'Dispatch ' + day;
    const data = {
        npcs: cast, identities,
        scene: { npcs: [alias, visitor], region, location: place, date: 'Day ' + day,
            time: day % 2 ? '9:15 AM' : '4:55 PM', tasks: day % 7 ? ['Visit dock ' + day] : [],
            activity: day % 2 ? 'Conversation' : 'Exploring', zone: 'Dangerous' },
        alife: { online: [alias + ' — escort ' + day], offline: [other + ' — filed record ' + day],
            goals: [alias + ' — report ' + day], relations: day % 3 ? [alias + ' & ' + other + ' — pact ' + day] : [],
            developments: [event], factions: ['Tide guild — vote ' + day] },
        locations: [{ name: place, condition, owner: 'Council ' + day }],
        news: [{ name: news, type: 'Fact', event }],
    };
    const tracker = structuredClone(data);
    if (sceneTag) {
        tracker.scene.captive = !sceneTag.captive;
        tracker.scene.activity = 'Conversation';
        Object.assign(data.scene, sceneTag);
    }
    const { update, truncated } = readTrackerReply(JSON.stringify(tracker));
    assert.ok(update && !truncated);
    const message = { mes, is_user: false, name: 'GM', send_date: 'd' + day, swipe_id: Number(alternate), extra: { momentum_identity: 1 } };
    const report = makeStored(message, update);
    report.at = day;
    return { message, report, data, event, visitor };
}
function play(chat, carry, caches = {}) {
    const { state } = replayChat(chat, { pcName: 'Ari', carry: carry?.engine, worldStart: carry?.world,
        cache: caches.engine, tagCache: caches.tags });
    const companions = state.party.slice(1).map(m => m.name);
    const tiers = { party: [...new Set([...state.party.map(m => m.name), ...state.npcLog.party])],
        companions, foes: state.npcLog.foes, renames: state.npcRenames ?? [], actors: state.npcActors ?? [],
        repairs: state.npcRepairs ?? [], life: state.npcLife ?? [], pins: {} };
    const result = replayWorld(chat, { start: carry?.world, tiers, cache: caches.world, sheetCache: caches.sheets });
    return { ...result, state, companions };
}
let carry, actor, id;
for (let chapter = 0; chapter < chapters; chapter++) {
    const chat = [];
    const context = { chat, chatMetadata: { momentum_carry: carry } };
    const caches = { engine: {}, world: {}, tags: new WeakMap(), sheets: new WeakMap() };
    const cached = () => play(chat, carry, caches);
    const compare = result => {
        assert.deepEqual(result, time('coldReplay', () => play(chat, carry)));
        checkpoints++;
    };
    let result;
    const region = regions[chapter % regions.length];
    for (let turn = 1; turn <= turns; turn++) {
        const day = chapter * turns + turn;
        const { message, report, data, event, visitor } = episode(day, region);
        chat.push({ mes: 'Inspect station ' + (day % 227), is_user: true, name: 'Ari', send_date: 'u' + day }, message);
        const previous = time('beforeTracker', cached);
        const request = time('trackerPrompt', () => buildTrackerRequest(previous.world, [{name:'GM',text:message.mes}], previous.companions));
        peakRequest = Math.max(peakRequest, request[1].content.length);
        time('inputValidation', () => {
            const version = requestKey(context, chat.length - 1);
            report.prefix = prefixKeys(chat)[chat.length - 1];
            assert.equal(requestKey(context, chat.length - 1), version);
        });
        message.extra.momentum_world = report;
        result = time('afterTracker', cached);
        const { world, state } = result;
        const prompt = time('worldPrompt', () => buildWorldPrompt(world, { mentions: message.mes }));
        peakPrompt = Math.max(peakPrompt, prompt.length);
        peakCast = Math.max(peakCast, world.npcs.length);
        peakNews = Math.max(peakNews, world.news.length);
        peakLocations = Math.max(peakLocations, world.locations.length);
        const expected = day === 1 ? role : scout;
        const matches = world.npcs.filter(n => n.name === role || n.name === scout);
        const current = matches[0];
        if (day === 1) { id = current.id; actor = state.party[1].actorId; }
        check(matches.length === 1 && current.name === expected && current.id === id, 'split or replaced scout', day);
        check(state.party.length === 2 && state.party[1].name === expected && current?.actorId === actor &&
            state.party[1].actorId === actor, 'roster drift', day);
        check(world.npcs.filter(n => n.name === other).length === 1 && !current?.knows, 'merged namesakes', day);
        check(current?.condition === 'shift ' + day && current?.memories.at(-1) === event, 'outdated record', day);
        check(!prompt.includes('sealed testament'), 'absent namesake knowledge in prompt', day);
        check(prompt.includes('courier badge ' + day) && prompt.includes('shift ' + day), 'missing present NPC detail', day);
        check(prompt.includes('Council ' + day) && prompt.includes(data.locations[0].condition), 'missing current location', day);
        check(prompt.includes(data.news[0].name + ': ' + event), 'missing current news', day);
        check(world.tick === day && result.lastTracked === chat.length - 1 && result.repliesSince === 0, 'tracker lost sync', day);
        check(world.npcs.length <= 300 && world.locations.length <= 200 && world.news.length <= 150 &&
            current?.memories.length <= 8 && (current?.history?.length ?? 0) <= 60, 'storage limit', day);
        const expectedScene = { ...data.scene, npcs: [expected, visitor] };
        if (day > 41 && expectedScene.captive === undefined) expectedScene.captive = false;
        assert.deepEqual(world.scene, expectedScene);
        check(['region', 'location', 'activity', 'zone', 'date', 'time'].every(k => state.scene[k] === world.scene[k])
            && Boolean(state.scene.captive) === Boolean(world.scene.captive), 'engine and tracker scene mismatch', day);
        check(new Set(world.npcs.map(n => n.id)).size === world.npcs.length &&
            new Set(world.npcs.map(n => n.name)).size === world.npcs.length, 'duplicate profile or name', day);
        check(prompt.includes('filed record ' + day) && prompt.includes('escort ' + day) &&
            prompt.includes('vote ' + day), 'outdated A-Life in prompt', day);
        for (const [key,list] of Object.entries(data.alife)) {
            check(JSON.stringify(world.alife[key]) === JSON.stringify(list.map(line => line.replace(role, expected))), 'A-Life drift: ' + key, day);
        }
        if (turn % 100 === 0 || turn === turns) {
            compare(result);
            const snapshot = structuredClone(result.world);
            const alt = episode(day, region, true);
            alt.report.prefix = report.prefix;
            alt.message.extra.momentum_world = alt.report;
            chat[chat.length - 1] = alt.message;
            assert.deepEqual(cached().world.alife.developments, [alt.event]);
            chat.splice(-2);
            assert.equal(cached().world.tick, day - 1);
            chat.push({ mes: 'Inspect station ' + (day % 227), is_user: true, name: 'Ari', send_date: 'u' + day }, message);
            assert.deepEqual(cached().world, snapshot);
            assert.deepEqual(result.world, snapshot);
        }
    }
    assert.deepEqual(staleReports(chat), []);
    const middle = Math.floor(turns / 2) * 2;
    const saved = chat[middle].mes;
    chat[middle].mes += ' The story changed.';
    assert.equal(staleReports(chat).length, turns - middle / 2);
    compare(cached());
    chat[middle].mes = saved;
    assert.deepEqual(cached(), result);
    const pairs = time('duplicateReview', () => duplicatePairs(result.world.npcs, result.companions));
    check(!pairs.some(p => p.auto), 'unsafe automatic pair', (chapter + 1) * turns);
    carry = JSON.parse(JSON.stringify({ engine: snapshotState(result.state), world: snapshotWorld(result.world) }));
    console.log('Chapter', chapter + 1, region, 'completed');
}
const stats = Object.fromEntries(Object.entries(metrics).map(([name,times]) => {
    times.sort((a,b) => a-b);
    const at = p => Number(times[Math.floor((times.length-1)*p)].toFixed(2));
    return [name, { samples: times.length, median: at(.5), p95: at(.95), max: at(1) }];
}));
console.log(JSON.stringify({ chapters, messages: chapters * turns * 2, checks, checkpoints, peakCast, peakLocations, peakNews,
    peakPrompt, peakRequest, failures, milliseconds: stats }, null, 2));
if (Object.keys(failures).length) process.exitCode = 1;
