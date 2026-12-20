import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMessage, createState, currentActor, parseTags, replayChat } from '../modules/engine/core.js';
import { gateMessages, gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { checkSetup } from '../modules/setup/check.js';
import { replayWorld, trackerText } from '../modules/trackers/core.js';
import { encounterLines, resolveEncounterRules } from '../modules/engine/encounters.js';

const preset = JSON.parse(readFileSync(new URL('../Momentum RPG.json', import.meta.url)));
const tag = (name, body) => '<!-- RPG_' + name + ' ' + JSON.stringify(body) + ' -->';
function enabled(group, extras = []) {
    const ids = new Set(group.order.filter((p) => p.enabled).map((p) => p.identifier).concat(extras));
    return preset.prompts.filter((p) => ids.has(p.identifier)).map((p) => ({...p, enabled: true}));
}
function play() {
    const state = createState({ pcName: 'Sol' });
    let index = 0;
    const send = (mes, is_user = false) => applyMessage(state, { mes, is_user }, index++);
    return {state, send, user: (mes) => send(mes, true)};
}

test('both prompt orders retain the selected voice through a nonlethal encounter and restore story choices', () => {
    for (const group of preset.prompt_order) {
        const prompts = enabled(group, ['momentum-voice-dry', 'momentum-mood-wonder']);
        const {state, send, user} = play();
        const context = () => {
            const messages = structuredClone(prompts);
            gateMessages(messages, rulePhases(state));
            return messages.map((m) => m.content).join('\n');
        };
        const moduleText = (id) => {
            const content = prompts.find((p) => p.identifier === 'momentum-' + id).content;
            return content.split('\n').filter((line) => !line.startsWith('<!--')).join('\n');
        };
        const voice = moduleText('voice-dry');
        const storyOnly = ['mood-wonder', 'choices', 'pace'].map(moduleText);
        const aftermath = moduleText('after');
        assert.ok(context().includes(voice));
        for (const block of storyOnly) assert.ok(context().includes(block));
        assert.ok(!context().includes(aftermath));
        send(tag('ENCOUNTER', { enemies: ['Drone'] }));
        user('[SKILL Quick → Drone] Jam its sensor');
        assert.ok(context().includes(voice));
        for (const block of [...storyOnly, aftermath]) assert.ok(!context().includes(block));
        assert.doesNotMatch(context(), /what will you do|momentum rules/i);
        send(tag('SKILL', {effect:'status', status:'stunned', verdict:'clean'}));
        state.combat.enemies[0].hp = 1;
        user('[DEMAND SURRENDER → Drone]');
        send(tag('SURRENDER', {enemy:'Drone', verdict:'yields'}));
        assert.equal(state.xp, 10);
        assert.ok(context().includes(aftermath));
        for (const block of storyOnly) assert.ok(context().includes(block));
        assert.match(buildStatePrompt(state), /"yielded":\["Drone"\]/);
        send('The lights dim.');
        assert.ok(!context().includes(aftermath));
    }
});

test('adult world tones are independent opt-ins in both prompt orders', () => {
    const names = ['hentai', 'perverted', 'spicy'];
    const tones = preset.prompts.filter((p) => names.includes(p.name));
    assert.deepEqual(tones.map((p) => p.name).sort(), names);
    for (const group of preset.prompt_order) {
        for (const tone of tones) {
            assert.equal(group.order.find((p) => p.identifier === tone.identifier)?.enabled, false);
            const selected = enabled(group, [tone.identifier]).filter((p) => names.includes(p.name));
            assert.deepEqual(selected.map((p) => p.name), [tone.name]);
        }
    }
});

test('Unlimited keeps prose choices through defense and pauses story targets even in merged system messages', () => {
    const options = new Map();
    let group;
    for (const row of preset.prompts) {
        if (row.identifier.startsWith('mu-group-')) group = row.identifier.slice('mu-group-'.length);
        if (row.content) options.set(group + '/' + row.name, row.content);
    }
    const shared = ['narrator-tone/warm', 'rhythm/dynamic', 'dialogue-naturalism/verbatim'];
    const story = ['world-tone/bleak', 'world-tone/hentai', 'world-tone/perverted', 'world-tone/spicy',
        'mode/director', 'time/montage', 'density/dense · 8+',
        'dialogue-depth/layered', 'fortune/charmed', 'persistence/episodic reset'];
    const battle = ['choreography/cinematic'];
    const selections = [...shared, ...story, ...battle];
    for (const key of selections) assert.ok(options.get(key), key);
    const merged = selections.map((key) => options.get(key)).join('\n');
    const { state, send, user } = play();
    function check(active) {
        const text = gateText(merged, rulePhases(state));
        assert.doesNotMatch(text, /momentum rules/i);
        for (const key of selections) {
            const body = gateText(options.get(key), null).trim();
            assert.equal(text.includes(body), shared.includes(key) || active.includes(key), key);
        }
    }
    check(story);
    send(tag('ENCOUNTER', { enemies: ['Drone'] }));
    check(battle);
    user('[DEFEND]');
    send(tag('ATTACK', { attacker: 'Drone', target: 'Sol' }));
    assert.equal(state.combat.phase, 'defense');
    check(battle);
    user('I duck');
    send(tag('DEFEND', { target: 'Sol', move: 'duck', verdict: 'clean' }));
    state.combat.enemies[0].hp = 1;
    user('[DEMAND SURRENDER → Drone]');
    send(tag('SURRENDER', { enemy: 'Drone', verdict: 'yields' }));
    assert.equal(state.aftermath.outcome, 'victory');
    check(story);
});

test('setup check distinguishes independent voice and mood from conflicting writing options', () => {
    const check = (...extras) => checkSetup({
        settings: { enabled: true, engine: {enabled:true} },
        prompts: enabled(preset.prompt_order[1], extras.map((x) => 'momentum-' + x)),
    }).filter((x) => x.level === 'warn');
    assert.deepEqual(check('voice-warm', 'mood-tension', 'lens-third', 'lens-past'), []);
    assert.equal(check('lens-first', 'lens-third', 'brief').length, 2);
});

test('a prepaid skill restricts the effect list and offers ideas for the next actor', () => {
    const {state, send, user} = play();
    send(tag('JOIN', {name:'Paz'}) + tag('ENCOUNTER', {class:'BOSS', enemies:['Warden'], surrender:false}));
    user('[SKILL Quick → Warden] Redirect');
    const prompt = () => buildStatePrompt(state, { tagPrefix:'MOM_' });
    assert.doesNotMatch(prompt(), /heal —|persuade or intimidate|escape —|FEAR|MOM_ATTACK|RPG_/);
    assert.match(prompt(), /MOM_OPTIONS {"actor":"Paz"/);
    send(tag('SKILL', {effect:'damage', verdict:'clean'}));
    user('[SKILL Quick → Sol] Cover');
    assert.match(prompt(), /heal — one member/);
    assert.doesNotMatch(prompt(), /damage —|debuff —/);
    assert.match(prompt(), /MOM_ATTACK/);
    assert.equal(parseTags(prompt()).find((t) => t.name === 'SKILL').data.actor, 'Paz');
});

test('unusable verdicts refund a prepaid skill and ignore premature attacks, explicit fizzle costs half', () => {
    const {state, send, user} = play();
    send(tag('ENCOUNTER', {enemies:['Rival']}));
    for (const verdict of [undefined, 'unknown', 'fizzle']) {
        user('[SKILL Quick → Rival] Sweep');
        assert.equal(state.party[0].momentum, 0);
        send(tag('SKILL', {effect:'damage', verdict}) + tag('ATTACK', {attacker:'Rival', target:'Sol'}));
        if (verdict !== 'fizzle') {
            assert.equal(currentActor(state).momentum, 25);
            assert.equal(state.combat.attacks.length, 0);
        }
    }
    assert.equal(state.party[0].momentum, 12.5);
    assert.equal(state.combat.phase, 'defense');
});

test('defense prompt supplies one row for each attack and target and no story menu or skill rules', () => {
    const {state, send, user} = play();
    send(tag('JOIN', {name:'Paz'}) + tag('ENCOUNTER', {enemies:['Red','Blue']}));
    user('[DEFEND]');
    send('');
    user('[DEFEND]');
    send(tag('ATTACK', {attacker:'Red', target:'ALL'}) + tag('ATTACK', {attacker:'Blue', target:'Paz'}));
    const prompt = buildStatePrompt(state);
    const rows = parseTags(prompt).find((t) => t.name === 'DEFEND').data.results;
    assert.deepEqual(rows.map((r) => [r.attacker,r.target]), [['Red','Sol'],['Red','Paz'],['Blue','Paz']]);
    assert.doesNotMatch(prompt, /RPG_SKILL|RPG_ATTACK|What will you do/);
});

test('ordinary encounter rolls respect a safe scene, with an explicit anywhere override', () => {
    const pending = {foes:'1 enemy', theme:'Patrols'};
    assert.deepEqual(encounterLines(pending, 'Safe'), []);
    assert.match(encounterLines({...pending, anywhere:true}, 'Safe').join(' '), /RPG_ENCOUNTER/);
    assert.match(encounterLines(pending).join(' '), /credible threat/);
});

test('explicit OOC questions cannot roll an encounter, spend a turn or answer an incoming attack', () => {
    const question = { is_user: true, mes: 'OOC: What would that do?' };
    const answer = { mes: tag('ENCOUNTER', { enemies: ['Example'] }) };
    const encounters = resolveEncounterRules({ mode: 'custom', chance: 100 });
    const story = replayChat([question, answer], { encounters }).state;
    assert.deepEqual(story, createState());
    const chat = [{mes:'What will you do?\n1. Wait.\n2. Run.'}, question, answer, {is_user:true, mes:'2'}];
    assert.equal(replayWorld(chat).repliesSince, 1);
    assert.equal(trackerText(chat, 1), '');
    assert.equal(trackerText(chat, 2), '');
    assert.equal(trackerText(chat, 3), '2 → Run.');
    const { state, send, user } = play();
    send(tag('ENCOUNTER', { enemies: ['Drone'] }));
    user('[OOC] Can I take cover?');
    assert.match(buildStatePrompt(state), /Play paused/);
    assert.equal(rulePhases(state).size, 0);
    send(tag('FIGHT', { verdict: 'hit', target: 'Drone' }));
    assert.equal(currentActor(state).momentum, 25);
    user('I shove it back');
    send(tag('FIGHT', { verdict: 'hit', target: 'Drone' }) + tag('ATTACK', { attacker: 'Drone', target: 'Sol' }));
    assert.equal(state.combat.phase, 'defense');
    user('(OOC: Who is targeted?)');
    send(tag('DEFEND', { target:'Sol', verdict:'full' }));
    assert.equal(state.combat.phase, 'defense');
    assert.equal(state.party[0].hp, 20);
    user('I duck');
    send(tag('DEFEND', { target:'Sol', verdict:'clean' }));
    assert.equal(state.combat.round, 2);
});
