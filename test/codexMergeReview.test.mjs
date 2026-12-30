import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat } from '../modules/engine/core.js';
import { makeStored, replayWorld } from '../modules/trackers/core.js';
import { nextReview, reviewPairs, reviewedCorrection } from '../modules/trackers/mergeReview.js';
import { codexCorrections } from '../modules/trackers/review.js';
import { saveTimeline, undoPlan } from '../modules/trackers/timeline.js';

const quote = 'Riku is Riku Asmodeius.';
const verdict = { decision: 'same', public: true, confidence: 0.98, message: 1, quote };
const story = mes => ({ mes, is_user: false });
function campaign() {
    const chat = [story(quote), story('They reached the river.')];
    chat[1].extra = { momentum_world: makeStored(chat[1], { npcs: [
        { name: 'Riku', role: 'Pilot', secrets: ['Profile secret'] },
        { name: 'Riku Asmodeius', traits: 'Cautious' },
        { name: 'Unrelated', role: 'Do not send this profile' },
    ] }) };
    const { world } = replayWorld(chat);
    const pairs = reviewPairs(world, {});
    assert.equal(pairs.length, 1);
    assert.equal(pairs[0].auto, false);
    return { chat, world, pairs, request: nextReview(chat, pairs, 'review', new Set()) };
}

test('long campaign review retrieves early evidence, bounds context and excludes hidden and unrelated data', () => {
    const { chat, pairs } = campaign();
    for (let i = 0; i < 1000; i++) chat.push(story('Riku walked on. ' + 'La '.repeat(400)));
    chat.push({ is_user: true, mes: 'I ask Riku about the river.' },
        { ...story('Riku hidden.'), is_system: true }, { is_user: true, mes: '((OOC: Riku secret))' },
        story('Riku aside.'), story('Riku returns. <think>reasoning</think> <!-- RPG_JOIN {"name":"Private"} -->'));
    const request = nextReview(chat, pairs, 'review', new Set());
    const text = request.messages[1].content;
    const data = JSON.parse(text);
    assert.deepEqual(data.profiles, [{ name: 'Riku', role: 'Pilot' }, { name: 'Riku Asmodeius', traits: 'Cautious' }]);
    assert.equal(data.history.length, 8);
    assert.equal(data.history[0].text, quote);
    assert.ok(data.history.every(r => r.text.length <= 1100));
    assert.ok(data.history.some(r => r.source === 'player'));
    assert.match(text, /Riku returns/);
    assert.doesNotMatch(text, /secret|hidden|aside|reasoning|Private|JOIN|Unrelated|Do not send|OOC/);
    const seen = new Set([request.key]);
    chat.push(story('The rain stops.'));
    assert.equal(nextReview(chat, pairs, 'review', seen), null);
    chat.push(story('Riku Asmodeius is Riku.'));
    assert.ok(nextReview(chat, pairs, 'review', seen));
});

test('namesakes, rumors, weak claims, prompts and player assertions cannot establish identity', () => {
    const { pairs } = campaign();
    for (const line of ['Riku Asmodeius arrived.', 'Riku meets Riku Asmodeius.', 'Riku is not Riku Asmodeius.',
        'Riku is Riku Asmodeius?', 'Riku is Riku Asmodeius’s twin.', 'Riku is Riku Asmodeius Junior.',
        '“Riku is Riku Asmodeius.” she lied.', '[PLAN]' + quote + '[/PLAN]', '<!-- ' + quote + ' -->',
        '<think>' + quote + '</think>', '> ' + quote]) {
        assert.equal(nextReview([story(line)], pairs, 'p', new Set()), null, line);
    }
    for (const patch of [{ is_user: true }, { is_system: true }, { extra: { tool_invocations: [{}] } }]) {
        assert.equal(nextReview([{ ...story(quote), ...patch }], pairs, 'p', new Set()), null);
    }
});

test('a public suspicion can be investigated without an existing alias, one distinct pair per update', () => {
    const world = { npcs: [
        { id: 'a', name: 'Moth', identities: [{ from: 'Moth', to: 'Avery', status: 'suspected', public: true }] },
        { id: 'b', name: 'Avery' }, { id: 'c', name: 'Sam' }, { id: 'd', name: 'Sam Lane' },
    ] };
    const chat = [story('Moth is Avery.'), story('The report was a forgery.'), story('Sam is Sam Lane.')];
    const pairs = reviewPairs(world, {});
    const seen = new Set();
    const first = nextReview(chat, pairs, 'review', seen);
    assert.ok(first.history.some(r => r.text === 'The report was a forgery.'));
    assert.equal(reviewedCorrection(chat, first, '{"decision":"different"}', world, {}), null);
    seen.add(first.key);
    const next = nextReview(chat, pairs, 'review', seen);
    assert.equal(next.pair.drop.name, 'Sam');
    assert.ok(reviewedCorrection(chat, next, JSON.stringify({ ...verdict, message: 3, quote: chat[2].mes }), world, {}));
    seen.add(next.key);
    assert.equal(nextReview(chat, pairs, 'review', seen), null);
});

test('only explicit public suspicions are eligible and all protected profiles stay manual', () => {
    const { world } = campaign();
    const [short, full] = world.npcs;
    const candidates = (patch, tiers = {}) => reviewPairs({ npcs: [{ ...short, ...patch }, full] }, tiers);
    const claim = { from: short.name, to: full.name, status: 'suspected', public: true };
    assert.equal(candidates({ identities: [claim] }).length, 1);
    for (const patch of [{ conflict: true }, { public: false }, { status: 'false' }, { to: 'A third NPC' }]) {
        assert.equal(candidates({ identities: [{ ...claim, ...patch }] }).length, 0);
    }
    for (const patch of [{ locks: ['role'] }, { lifeReview: 'Conflict' }, { lifeState: 'deceased' },
        { hidden: { Riku: ['A'] } }, { publicName: 'Pilot' }, { apart: [full.id] }, { actorReview: true },
        { archived: true }, { traits: 'Fearless' }, { rosterOnly: true }]) {
        assert.equal(candidates(patch).length, 0, JSON.stringify(patch));
    }
    assert.equal(candidates({}, { companions: ['Riku'] }).length, 0);
    assert.equal(candidates({ aliases: ['Blue'] }, { companions: ['Blue'] }).length, 0);
    assert.equal(reviewPairs(world, {}, 'Riku').length, 0);
    assert.equal(reviewPairs({ ...world, unresolved: [{ candidates: [full.name] }] }, {}).length, 0);
    assert.equal(reviewPairs({ npcs: [short, full, { name: 'Riku Grey', id: 'grey' }] }, {}).length, 0);
    assert.equal(reviewPairs({ npcs: [{ ...short, actorId: 'one' }, { ...full, actorId: 'two' }] }, {}).length, 0);
    assert.equal(reviewPairs({ npcs: [{ ...short, name: 'Pilot 2' }, { ...full, nickname: 'Pilot 2' }] }, {}).length, 0);
});

test('accepts only a final, confident, public verdict with a real story citation for this exact pair', () => {
    const { chat, request, world } = campaign();
    const check = (value, tiers = {}) => reviewedCorrection(chat, request, value, world, tiers);
    for (const value of ['', 'yes', '{}', '{"decision":"same"', JSON.stringify(verdict) + ' another answer', { reasoning: JSON.stringify(verdict) }]) {
        assert.equal(check(value), null);
    }
    for (const patch of [{ decision: 'uncertain' }, { decision: 'different' }, { public: false }, { public: 'true' },
        { confidence: 0.94 }, { confidence: 1.01 }, { confidence: '1' }, { message: 2 }, { message: '1' },
        { quote: 'Riku Asmodeius.' }, { quote: 'Riku is Riku Asmodeius’s twin.' }, { quote: 'Riku is Grey.' }]) {
        assert.equal(check(JSON.stringify({ ...verdict, ...patch })), null, JSON.stringify(patch));
    }
    assert.equal(check(JSON.stringify(verdict), { companions: ['Riku'] }), null);
    const fix = check(JSON.stringify({ ...verdict, to: 'Wrong', take: ['role'], confidence: 0.95 }));
    assert.equal(fix.automatic, true);
    assert.equal(fix.to, 'Riku Asmodeius');
    assert.equal(fix.take, undefined);
    assert.equal(fix.aiReview.message, 1);
    assert.equal(fix.aiReview.quote, undefined);
    chat[0].mes = 'Riku is not Riku Asmodeius.';
    assert.equal(check(JSON.stringify(verdict)), null);
});

test('AI correction is branch-specific in both replays and undo disables both automatic options', async () => {
    const { chat, request, world } = campaign();
    const fix = reviewedCorrection(chat, request, JSON.stringify(verdict), world, {});
    chat.at(-1).extra.momentum_fixes = [fix];
    const engineCache = {}, cache = {};
    function read() {
        const { state } = replayChat(chat, { pcName: 'Ana', cache: engineCache });
        return replayWorld(chat, { cache, tiers: { renames: state.npcRenames ?? [] } });
    }
    assert.equal(read().world.npcs.length, 2);
    assert.deepEqual(read().world.npcs.find(n => n.name === 'Riku Asmodeius').aliases, ['Riku']);
    for (const patch of [{ swipe_id: 1 }, { mes: 'The rumor was false.' }]) {
        const previous = chat[0];
        chat[0] = { ...previous, ...patch };
        assert.match(read().suspended[0].reason, /Story changed/);
        assert.equal(read().world.npcs.length, 3);
        assert.equal(replayChat(chat, { pcName: 'Ana', cache: engineCache }).state.npcRenames?.length ?? 0, 0);
        chat[0] = previous;
        assert.equal(read().world.npcs.length, 2);
    }
    const removed = chat.shift();
    assert.equal(read().world.npcs.length, 3);
    chat.unshift(removed);
    assert.equal(read().world.npcs.length, 2);
    const context = { chat, chatMetadata: { momentum_auto_merge: true, momentum_merge_profile: 'review' }, async saveChat() {} };
    await saveTimeline(context, undoPlan(context, codexCorrections(chat)[0], 'remove'));
    assert.equal(context.chatMetadata.momentum_auto_merge, false);
    assert.equal(context.chatMetadata.momentum_merge_profile, '');
    assert.equal(read().world.npcs.length, 3);
});
