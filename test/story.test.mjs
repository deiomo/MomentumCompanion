import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, currentActor, parseTags, previewOutcome, replayChat } from '../modules/engine/core.js';
import { gateMessages, gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { checkSetup } from '../modules/setup/check.js';
import { findChoices } from '../modules/engine/choices.js';
import { parseSheets, storyText, replayWorld, trackerText } from '../modules/trackers/core.js';
import { ENCOUNTER_DEFAULTS, encounterLines, resolveEncounterRules } from '../modules/engine/encounters.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const preset = loadPreset();
const simplePreset = loadSimplePreset();
const tag = (name, body) => '<!-- RPG_' + name + ' ' + JSON.stringify(body) + ' -->';
const byId = new Map((preset?.prompts ?? []).map((p) => [p.identifier, p]));
function enabled(group, extras = []) {
    const ids = new Set(group.order.filter((p) => p.enabled).map((p) => p.identifier).concat(extras));
    return preset.prompts.filter((p) => ids.has(p.identifier)).map((p) => ({ ...p, enabled: true }));
}
function play() {
    const state = createState({ pcName: 'Sol' });
    let index = 0;
    const send = (mes, is_user = false) => applyMessage(state, { mes, is_user }, index++);
    return { state, send, user: (mes) => send(mes, true) };
}

test('both prompt orders retain WBU voice, world tones, and prose through combat while pausing story-only rules', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const narratorWarm = '66280dac-9b5a-4689-95ff-3accf2f252a7'; // Warm (narrator)
    const worldWonder = '9ff60a7b-b786-49a8-aa32-0c7c8a03d5d1'; // Wondrous (World)
    const scenePlan = '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5'; // 🔮Scene Plan 🔮
    const respShort = 'c8ed6bc6-3c44-4371-bba2-9b2d3264315a'; // Adaptive Short
    for (const group of preset.prompt_order) {
        assert.equal(group.order.length, preset.prompts.length);
        const prompts = enabled(group, [narratorWarm, worldWonder, respShort]);
        const { state, send, user } = play();
        const context = () => {
            const messages = structuredClone(prompts);
            gateMessages(messages, rulePhases(state));
            return messages.map((m) => m.content).join('\n');
        };
        const moduleText = (id) => gateText(byId.get(id).content, null).trim();
        const shared = [narratorWarm, worldWonder].map(moduleText);
        const storyOnly = [scenePlan, 'momentum-choices', respShort].map(moduleText);
        const battleOnly = moduleText('momentum-battle');
        const aftermath = moduleText('momentum-after');
        for (const block of [...shared, ...storyOnly]) assert.ok(context().includes(block));
        assert.ok(!context().includes(battleOnly));
        assert.ok(!context().includes(aftermath));
        send(tag('ENCOUNTER', { enemies: ['Drone'] }));
        user('[SKILL Quick → Drone] Jam its sensor');
        for (const block of [...shared, battleOnly]) assert.ok(context().includes(block));
        for (const block of [...storyOnly, aftermath]) assert.ok(!context().includes(block));
        assert.doesNotMatch(context(), /what will you do|momentum rules/i);
        send(tag('SKILL', { effect: 'status', status: 'stunned', verdict: 'clean' }));
        state.combat.enemies[0].hp = 1;
        user('[DEMAND SURRENDER → Drone]');
        send(tag('SURRENDER', { enemy: 'Drone', verdict: 'yields' }));
        assert.equal(state.xp, 10);
        assert.ok(context().includes(aftermath));
        assert.ok(!context().includes(battleOnly));
        for (const block of [...shared, ...storyOnly]) assert.ok(context().includes(block));
        assert.match(buildStatePrompt(state), /"yielded":\["Drone"\]/);
        send('The lights dim.');
        assert.ok(!context().includes(aftermath));
    }
});

test('all WBU NSFW toggles and adult tones are preserved verbatim as opt-ins in both prompt orders', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const nsfwIds = [
        '04acaa73-f3b2-4eec-ba3e-b383a98c5229', // 🔞Allow Explicit Content Toggle🔞
        'ad329e8c-45d0-4e18-a678-eae110517100', // 🫦 Sexual Variety
        'fdceef22-a740-4a74-baac-22fd0c81ac2a', // ❤️Random Chance Ecchi Moments (Softcore)❤️
        'c06767b4-9985-4351-9451-c257a82262a7', // 😍Sexual Fantasy
        '4cd65b85-ce94-4e26-95b9-a2840423ca7e', // ❤️‍🔥Sexual Realism
        '0544a7b9-a161-49f8-801a-2befe87ed8bd', // Pregnancy Tracker
        'dd29a67d-591c-4904-b9df-57ca18cf37a1', // 🥵Horny/Hentai🥵
        '44fea23d-4f64-40b6-98d8-31d295af391c', // 😳Perverted😳(Softcore/Ecchi Anime Inspired)
        '9ef53796-6184-448c-805e-f6d4b37cf568', // 😍Sexual (World)😍
        'c6b61271-7648-4409-8e91-3fa10467d1a9', // 😍Spicy 😍 (narrator)
    ];
    for (const id of nsfwIds) {
        assert.ok(byId.has(id), `missing NSFW prompt ${id}`);
        for (const group of preset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === id)?.enabled, false, `${id} should default off`);
        }
    }
    assert.match(byId.get('04acaa73-f3b2-4eec-ba3e-b383a98c5229').content, /render violence, gore, horror, profanity, and sexual acts as explicit/i);
});

test('WBU prose, tones, and NSFW toggles stay active through defense while story pacing/trackers pause even in merged system messages', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const shared = [
        '66280dac-9b5a-4689-95ff-3accf2f252a7', // Narrator: Warm
        '9337bbb2-f7a1-44b0-a601-9e36e61ec8a0', // Sentence Rhythm: Dynamic
        '0ddf4b72-49f8-40f3-ae2e-4ea437f2a677', // Dialogue Naturalism: Verbatim
        'c8971f39-9ae3-44e2-8953-e4e7f6f4c0a4', // World: Bleak
        'dd29a67d-591c-4904-b9df-57ca18cf37a1', // World: Horny/Hentai
        '04acaa73-f3b2-4eec-ba3e-b383a98c5229', // Allow Explicit Content Toggle
        '425ce9a6-31b6-4a35-8249-7be50f2bc06e', // Combat Choreography: Cinematic
    ];
    const story = [
        '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5', // Scene Plan
        '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5', // Active Persona
        '80f88f02-c8b7-484a-b5de-bd053e5fd389', // Director mode Parenthesis Override (kept)
        'e1167c02-4839-42be-ad1c-c3c7eee282d4', // Montage
        '218f5630-0109-47d8-8734-3b3f848d1fa3', // Dense (8+ sentences)
        '64f022e8-f581-40e1-b16c-ba841f48e3ab', // Dialogue Depth: Layered
        'cd9c2ef8-7321-4e9a-9a79-231931171f09', // Simple Director's Notes (kept)
        '0544a7b9-a161-49f8-801a-2befe87ed8bd', // Pregnancy Tracker (kept)
        'd62fca08-8ff7-467c-b323-d89dae49e6bc', // Plot Threads Tracker (kept)
    ];
    // Pruned redundant trackers, relics, gimmicks, non-RPG formats, assistants, and Director mode
    for (const removed of [
        '582516d9-f5f1-47dd-be64-1245aebf7a82', // (README! Trackers)
        'dae905da-c624-448d-8cff-d0835dff28f9', // Simple Roleplay Tracker
        '15e902fb-62ee-4420-a982-5f5946bd3ee0', // CYOA Director choices
        'fa2c8d9b-10ec-4a17-b44f-9728bddb2220', // Director mode
        'a7f9c955-24ae-4fc4-bc44-36a75f420587', // Pose Visuals
        '96c4d2f2-fbae-49df-8cc7-0ccbb51680e7', // Kimi relic
        'ccf5d4f0-c7c3-407e-98b9-9ef17b9f50f5', // Plot Director
        'abca6ddc-85b4-432d-b745-1edcc455e2d8', // Charmed
        '4e2f33b2-aac2-49e2-b584-9f404d549b21', // Consequence Persistence: Reset
    ]) {
        assert.ok(!byId.has(removed), `pruned prompt ${removed} should be removed`);
    }
    const battle = ['momentum-battle'];
    const selections = [...shared, ...story, ...battle];
    for (const id of selections) assert.ok(byId.get(id)?.content, id);
    const merged = selections.map((id) => byId.get(id).content).join('\n');
    const { state, send, user } = play();
    function check(active) {
        const text = gateText(merged, rulePhases(state));
        assert.doesNotMatch(text, /momentum rules/i);
        for (const id of selections) {
            const body = gateText(byId.get(id).content, null).trim();
            assert.equal(text.includes(body), shared.includes(id) || active.includes(id), id);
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

test('WBU Scene Plan and inline trackers are stripped cleanly from storyText and choice detection', () => {
    const reply = [
        '[PLAN]',
        '- narrator voice: warm',
        '- dark | footsteps echo in the corridor',
        '[/PLAN]',
        'The lantern gutters out near the gate.',
        '<details><summary>World Tracker</summary>Location: Gate</details>',
        '<svt><lc>Gate</lc><tm>Night</tm></svt>',
        'What will you do?',
        '1. Light another match.',
        '2. Step into the shadows.',
    ].join('\n');
    assert.deepEqual(findChoices(reply), ['Light another match.', 'Step into the shadows.']);
    assert.equal(storyText(reply), 'The lantern gutters out near the gate.');
});

test('setup check accepts independent WBU tones and flags conflicting pick-one options', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const check = (...extras) => checkSetup({
        settings: { enabled: true, engine: { enabled: true } },
        prompts: enabled(preset.prompt_order[1], extras),
    }).filter((x) => x.level === 'warn');
    // Defaults + warm narrator + dark world + explicit toggle + 3rd person + past tense = zero conflicts
    assert.deepEqual(check(
        '66280dac-9b5a-4689-95ff-3accf2f252a7',
        '67334ee2-8728-4b7f-9829-07ae313c9a10',
        '04acaa73-f3b2-4eec-ba3e-b383a98c5229',
        'ad8639a1-3a06-46eb-b209-876776265d6d',
        '75496cc1-24a3-417d-a5dd-876d3468762a',
    ), []);
    // Two PoVs (1st + 3rd) and two Narrative Modes (default Roleplay + Active Persona) = 2 warnings
    assert.equal(check(
        'dcc61800-5e09-4671-a74e-09d617ca1a19',
        'ad8639a1-3a06-46eb-b209-876776265d6d',
        '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5',
    ).length, 2);
});

test('a prepaid skill restricts the effect list and offers ideas for the next actor', () => {
    const {state, send, user} = play();
    send(tag('JOIN', {name:'Paz'}) + tag('ENCOUNTER', {class:'BOSS', enemies:['Warden'], surrender:false}));
    state.party[0].momentum = 25;
    state.party[1].momentum = 25;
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
    state.party[0].momentum = 25;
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

test('VOHAD battle frequency rules: dangerous public/travel zones, held rolls fire, and absurd fights encouraged in story', () => {
    assert.equal(ENCOUNTER_DEFAULTS.themes, '');
    const pending = { foes: '1 enemy', theme: 'Prank war' };
    assert.deepEqual(encounterLines(pending, 'Safe'), []);
    assert.match(encounterLines({ ...pending, anywhere: true }, 'Safe').join(' '), /RPG_ENCOUNTER/);
    assert.match(encounterLines(pending).join(' '), /public areas, travel, wilderness/i);
    assert.match(encounterLines(pending).join(' '), /theme is "Prank war" throughout/);
    assert.match(encounterLines({ ...pending, waited: 1 }).join(' '), /already held for one scene\. start it now\./i);

    const { state, send } = play();
    assert.match(buildStatePrompt(state), /ridiculous reasons or no reason at all/i);
    if (preset) {
        const encPrompt = byId.get('momentum-encounters');
        assert.ok(encPrompt, 'momentum-encounters prompt should exist');
        assert.match(encPrompt.content, /ridiculous reasons or no reason at all/i);
        for (const group of preset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === 'momentum-encounters')?.enabled, true);
        }
        assert.ok(gateText(encPrompt.content, rulePhases(state)).includes('## Rule: encounters'));
        send(tag('ENCOUNTER', { enemies: ['Grumpy Baker'] }));
        assert.equal(gateText(encPrompt.content, rulePhases(state)).trim(), '');
    }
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
    assert.equal(currentActor(state).momentum, 0);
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

test('CLIMAX HP exceeds BOSS, enemy sizes scale weak/strong/horde, and mid-fight reinforcements/phase shifts work', () => {
    const { state: s1, send: send1 } = play();
    send1(tag('ENCOUNTER', {
        class: 'NORMAL BATTLE',
        enemies: [
            { name: 'Imp', size: 'weak' },
            { name: 'Brute', size: 'strong' },
            { name: 'Swarm', size: 'horde' },
        ],
    }));
    const [imp, brute, swarm] = s1.combat.enemies;
    assert.ok(imp.maxHp >= 6 && imp.maxHp <= 12, `weak HP ${imp.maxHp}`);
    assert.ok(brute.maxHp >= 14 && brute.maxHp <= 28, `strong HP ${brute.maxHp}`);
    assert.ok(swarm.maxHp >= 20 && swarm.maxHp <= 40, `horde HP ${swarm.maxHp}`);

    // Mid-fight reinforcement and phase shift to CLIMAX BATTLE
    send1(tag('ENCOUNTER', { class: 'CLIMAX BATTLE', enemies: [{ name: 'Overlord' }] }));
    assert.equal(s1.combat.cls, 'CLIMAX BATTLE');
    const overlord = s1.combat.enemies.find((e) => e.name === 'Overlord');
    assert.ok(overlord && overlord.maxHp >= 120 && overlord.maxHp <= 165, `CLIMAX HP ${overlord?.maxHp}`);
});

test('STUNNED, FEAR, and CONFUSED wild swings are reported to the AI in enemy attack prompts', () => {
    const { state, send, user } = play();
    send(tag('ENCOUNTER', { enemies: ['StunnedFoe', 'AfraidFoe', 'ConfusedFoe', 'NormalFoe'] }));
    send(
        tag('STATUS', { target: 'StunnedFoe', status: 'STUNNED', turns: 2 }) +
        tag('STATUS', { target: 'AfraidFoe', status: 'FEAR', turns: 2 }) +
        tag('STATUS', { target: 'ConfusedFoe', status: 'CONFUSED', turns: 2 }),
    );
    // Find a round where ConfusedFoe swings wildly so we verify wild-swing narration cue
    for (let r = 1; r <= 30; r++) {
        state.combat.round = r;
        user('[DEFEND]');
        const prompt = buildStatePrompt(state);
        assert.match(prompt, /StunnedFoe is STUNNED and skips attacking/);
        assert.match(prompt, /AfraidFoe has FEAR and skips attacking/);
        if (/ConfusedFoe is CONFUSED: its attack goes wild/.test(prompt)) {
            assert.match(prompt, /NormalFoe/);
            return;
        }
        state.combat.pending = null;
    }
    assert.fail('Expected ConfusedFoe to roll a wild swing within 30 rounds');
});

test('new combat rules and opt-in DoL mode exist in both prompt orders with correct phase gating', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const activeIds = ['momentum-classes', 'momentum-defense', 'momentum-statuses', 'momentum-party', 'momentum-gameover'];
    for (const id of activeIds) {
        assert.ok(byId.has(id), `missing ${id}`);
        for (const group of preset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === id)?.enabled, true, `${id} should default on`);
        }
    }
    assert.ok(byId.has('momentum-dol'));
    for (const group of preset.prompt_order) {
        assert.equal(group.order.find((p) => p.identifier === 'momentum-dol')?.enabled, false, 'momentum-dol should default off');
    }
    const { state, send, user } = play();
    // Story phase: opening rules active, defense/statuses/party paused
    assert.match(gateText(byId.get('momentum-classes').content, rulePhases(state)), /\*\*opening\*\*/);
    assert.doesNotMatch(gateText(byId.get('momentum-classes').content, rulePhases(state)), /\*\*mid-fight changes\*\*/);
    assert.equal(gateText(byId.get('momentum-defense').content, rulePhases(state)).trim(), '');
    assert.equal(gateText(byId.get('momentum-statuses').content, rulePhases(state)).trim(), '');
    assert.equal(gateText(byId.get('momentum-party').content, rulePhases(state)).trim(), '');

    // Combat player turn (with attack due): mid-fight changes, enemy attacks, statuses, party active
    send(tag('ENCOUNTER', { enemies: ['Rival'] }));
    user('[DEFEND]');
    const turnPhases = rulePhases(state, '[DEFEND]');
    assert.match(gateText(byId.get('momentum-classes').content, turnPhases), /\*\*mid-fight changes\*\*/);
    assert.match(gateText(byId.get('momentum-defense').content, turnPhases), /## Rule: enemy attacks/);
    assert.doesNotMatch(gateText(byId.get('momentum-defense').content, turnPhases), /## Rule: defense resolution/);
    assert.match(gateText(byId.get('momentum-statuses').content, turnPhases), /## Rule: status effects/);
    assert.match(gateText(byId.get('momentum-party').content, turnPhases), /## Rule: party & companion combat/);

    // Defense phase: defense resolution & attack patterns active, enemy attacks paused
    send(tag('ATTACK', { attacker: 'Rival', target: 'Sol', name: 'Slash' }));
    const defPhases = rulePhases(state);
    assert.match(gateText(byId.get('momentum-defense').content, defPhases), /## Rule: defense resolution/);
    assert.doesNotMatch(gateText(byId.get('momentum-defense').content, defPhases), /## Rule: enemy attacks/);
});

test('A-Life, Nemesis, and Codex tracker sheets parse directly into MomentumCompanion and pause during combat', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const onIds = ['momentum-alife-detailed', 'momentum-reply-struct', 'momentum-sheet-scene', 'momentum-sheet-alife', 'momentum-sheet-codex'];
    const offIds = ['momentum-alife-simple', 'momentum-companion-trackers'];
    for (const id of onIds) {
        assert.ok(byId.has(id), `missing ${id}`);
        for (const group of preset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === id)?.enabled, true, `${id} should default on`);
        }
    }
    for (const id of offIds) {
        assert.ok(byId.has(id), `missing ${id}`);
        for (const group of preset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === id)?.enabled, false, `${id} should default off`);
        }
    }
    // Verify the exact sheet templates embedded in the preset parse cleanly into scene, alife, npcs, locations, and news
    const combinedTemplates = [
        byId.get('momentum-sheet-scene').content,
        byId.get('momentum-sheet-alife').content,
        byId.get('momentum-sheet-codex').content,
    ].join('\n');
    const parsed = parseSheets(combinedTemplates);
    assert.ok(parsed?.scene?.location);
    assert.ok(parsed?.alife?.online?.length);
    assert.equal(parsed?.npcs?.length, 1);
    assert.equal(parsed?.locations?.length, 1);
    assert.equal(parsed?.news?.length, 1);

    // Inline sheets AND A-Life prompts pause during combat and return in story mode
    const { state, send } = play();
    const storyGatedIds = ['momentum-alife-detailed', 'momentum-alife-simple', 'momentum-sheet-scene', 'momentum-sheet-alife', 'momentum-sheet-codex'];
    for (const id of storyGatedIds) {
        assert.ok(gateText(byId.get(id).content, rulePhases(state)).trim().length > 0, `${id} should be active in story`);
    }
    send(tag('ENCOUNTER', { enemies: ['Scout'] }));
    for (const id of storyGatedIds) {
        assert.equal(gateText(byId.get(id).content, rulePhases(state)).trim(), '', `${id} should pause in combat`);
    }

    // Prompt cache optimization: zero default-ON pos=0 gated prompts before chatHistory
    const order = preset.prompt_order[1].order;
    const chatIdx = order.findIndex((o) => o.identifier === 'chatHistory');
    assert.ok(chatIdx > 0);
    const preChatGated = order.slice(0, chatIdx).filter((o) => {
        if (!o.enabled) return false;
        const p = byId.get(o.identifier);
        return p && (p.injection_position ?? 0) === 0 && /<!--\s*Momentum rules:/i.test(p.content || '');
    });
    assert.deepEqual(preChatGated, [], 'no default-ON pos=0 gated prompts should sit before chatHistory');

    // Setup check validates unconfigured tone/narrator reminders, World Trackers <-> preset sheets, A-Life exclusivity, and DoL / NSFW Battles
    const rawPresetPrompts = () => order.map((o) => ({ ...byId.get(o.identifier), enabled: o.enabled }));
    const unconfigured = checkSetup({
        settings: { enabled: true, engine: { enabled: true }, world: { enabled: false } },
        prompts: rawPresetPrompts(),
    });
    assert.deepEqual(unconfigured.filter(x => x.level === 'warn'), []);
    const suggestions = unconfigured.filter(x => x.section === 'style' && x.level === 'info');
    assert.equal(suggestions.length, 2);
    assert.ok(suggestions.some((w) => /No Story & World Tones are turned on/i.test(w.text)));
    assert.ok(suggestions.some((w) => /No Narrator Personality is turned on/i.test(w.text)));

    const baseTones = {
        '67334ee2-8728-4b7f-9829-07ae313c9a10': true, // Dark (World)
        '66280dac-9b5a-4689-95ff-3accf2f252a7': true, // Warm (Narrator)
    };
    const withOverrides = (overrides = {}) => {
        const merged = { ...baseTones, ...overrides };
        return order.map((o) => ({
            ...byId.get(o.identifier),
            enabled: Object.hasOwn(merged, o.identifier) ? merged[o.identifier] : o.enabled,
        }));
    };
    assert.deepEqual(
        checkSetup({ settings: { enabled: true, engine: { enabled: true }, world: { enabled: false } }, prompts: withOverrides() })
            .filter((x) => x.level === 'warn'),
        [],
    );
    const worldChecks = trimRules => checkSetup({
        settings: { enabled: true, engine: { enabled: true, trimRules }, world: { enabled: true } },
        prompts: withOverrides(),
    });
    assert.equal(worldChecks(true).filter(x => x.level === 'warn').length, 0);
    assert.equal(worldChecks(true).filter(x => x.level === 'info' && x.fixes?.[0]?.prompts).length, 2);
    assert.equal(worldChecks(false).filter(x => x.level === 'warn').length, 2);

    const dolAndAlifeWarns = checkSetup({
        settings: { enabled: true, engine: { enabled: true, noGameOver: false, nsfw: { enabled: false } }, world: { enabled: false } },
        prompts: withOverrides({ 'momentum-alife-simple': true, 'momentum-dol': true }),
    }).filter((x) => x.level === 'warn');
    assert.equal(dolAndAlifeWarns.length, 3); // both A-Life modes + DoL needs noGameOver + NSFW battles off

    const nsfwNoDolWarns = checkSetup({
        settings: { enabled: true, engine: { enabled: true, noGameOver: true, encounters: { mode: 'off' }, nsfw: { enabled: true } }, world: { enabled: false } },
        prompts: withOverrides(),
    }).filter((x) => x.level === 'warn');
    assert.equal(nsfwNoDolWarns.length, 2); // DoL prompt off + encounters off

    const nsfwClean = checkSetup({
        settings: { enabled: true, engine: { enabled: true, noGameOver: true, encounters: { mode: 'anywhere' }, nsfw: { enabled: true } }, world: { enabled: false } },
        prompts: withOverrides({ 'momentum-dol': true }),
    });
    assert.deepEqual(nsfwClean.filter((x) => x.level === 'warn'), []);
    assert.ok(nsfwClean.some((x) => x.level === 'ok' && /NSFW battles:/i.test(x.text)));
});

test('winning a battle ends combat cleanly: SURRENDER excludes yielding foes and aftermath omits combat-opening boilerplate', () => {
    const { state, send, user } = play();
    send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Raider', size: 'weak' }] }));
    state.combat.enemies[0].hp = 1;
    user('[DEMAND SURRENDER → Raider] Drop it!');
    const surrPrompt = buildStatePrompt(state);
    assert.match(surrPrompt, /battle is over — stop after RPG_SURRENDER/i);
    assert.match(surrPrompt, /excluding Raider if they yield/i);

    // Even if the AI accidentally appends an RPG_ATTACK from the yielding foe, combat ends cleanly in VICTORY.
    send(tag('SURRENDER', { enemy: 'Raider', verdict: 'yields' }) + tag('ATTACK', { attacker: 'Raider', target: 'Sol', name: 'Cheap Shot' }));
    assert.equal(state.combat, null);
    assert.equal(state.aftermath?.outcome, 'victory');

    // On the aftermath turn, the engine explicitly declares BATTLE OVER — VICTORY and omits RPG_ENCOUNTER / RPG_OPTIONS boilerplate.
    const afterPrompt = buildStatePrompt(state);
    assert.match(afterPrompt, /BATTLE OVER — VICTORY/);
    assert.match(afterPrompt, /ignore any unfinished enemy attack cue/i);
    assert.doesNotMatch(afterPrompt, /RPG_ENCOUNTER/);
    assert.doesNotMatch(afterPrompt, /Offer two short, feasible skill ideas/);

    // With two enemies, demanding surrender from one excludes them while naming the other as still fighting.
    const dual = play();
    dual.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Scout', 'Brute'] }));
    dual.state.combat.enemies[0].hp = 1;
    dual.user('[DEMAND SURRENDER → Scout] Give up.');
    const dualPrompt = buildStatePrompt(dual.state);
    assert.match(dualPrompt, /still fighting: Brute/i);
    assert.match(dualPrompt, /excluding Scout if they yield/i);
});

test('pre-rolled FIGHT and SKILL outcome preview tells the AI when a killing blow ends the fight immediately', () => {
    // 1. Solo foe at low HP (unmarked player attack -> implicit FIGHT): pre-roll predicts exact kill verdicts.
    const solo = play();
    solo.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Squirrel-Girl Peepers'] }));
    // High HP first: no outcome preview, standard open-defeat wording.
    solo.state.combat.enemies[0].hp = 99;
    solo.user('Kou shoves them back.');
    assert.equal(previewOutcome(solo.state), null);
    const highPrompt = buildStatePrompt(solo.state);
    assert.doesNotMatch(highPrompt, /OUTCOME PREVIEW/);
    assert.match(highPrompt, /Leave injuries, defeat and victory open/);
    solo.send(tag('FIGHT', { actor: 'Sol', target: 'Squirrel-Girl Peepers', verdict: 'miss' }));
    // Clear enemy phase back to player for next test step.
    solo.state.combat.phase = 'player';
    solo.state.combat.acted = [];

    // Drop HP to 2 so every non-miss verdict kills, matching the user's finishing-blow scenario.
    solo.state.combat.enemies[0].hp = 2;
    solo.user('Kou lands a decisive strike.');
    const soloOutcome = previewOutcome(solo.state);
    assert.ok(soloOutcome);
    assert.equal(soloOutcome.action, 'FIGHT');
    assert.equal(soloOutcome.endsFight, true);
    assert.ok(soloOutcome.killsOn.includes('hit'));
    assert.deepEqual(soloOutcome.survivesOn, ['miss']);
    const soloPrompt = buildStatePrompt(solo.state);
    assert.match(soloPrompt, /OUTCOME PREVIEW: if verdict is .*Squirrel-Girl Peepers is DEFEATED and the BATTLE ENDS IMMEDIATELY/);
    assert.match(soloPrompt, /OMIT RPG_ATTACK/);
    assert.match(soloPrompt, /Narrate defeat and victory directly when your verdict matches the OUTCOME PREVIEW/);
    // Applying the lowest predicted lethal verdict uses the exact pre-rolled die and ends combat in victory.
    solo.send(tag('FIGHT', { actor: 'Sol', target: 'Squirrel-Girl Peepers', verdict: soloOutcome.killsOn[0] }));
    assert.equal(solo.state.combat, null);
    assert.equal(solo.state.aftermath?.outcome, 'victory');

    // 2. Multi-enemy FIGHT: killing one foe does not end combat, but excludes the defeated foe from RPG_ATTACK.
    const dual = play();
    dual.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Scout', 'Brute'] }));
    dual.state.combat.enemies[0].hp = 2;
    dual.state.combat.enemies[1].hp = 50;
    dual.user('[FIGHT → Scout] Quick slash');
    const dualOutcome = previewOutcome(dual.state);
    assert.equal(dualOutcome?.endsFight, false);
    assert.deepEqual(dualOutcome?.remaining, ['Brute']);
    const dualPrompt = buildStatePrompt(dual.state);
    assert.match(dualPrompt, /OUTCOME PREVIEW: if verdict is .*Scout is DEFEATED immediately/);
    assert.match(dualPrompt, /still fighting: Brute/);
    assert.match(dualPrompt, /excluding Scout if verdict is/);

    // 3. AoE SKILL wiping all remaining enemies: predicts endsOnClean and omits RPG_ATTACK.
    const aoe = play();
    aoe.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Imp A', 'Imp B'] }));
    aoe.state.party[0].momentum = 25;
    aoe.state.combat.enemies[0].hp = 3;
    aoe.state.combat.enemies[1].hp = 3;
    aoe.user('[SKILL Quick → All enemies] Sweeping arc');
    const aoeOutcome = previewOutcome(aoe.state);
    assert.equal(aoeOutcome?.action, 'SKILL');
    assert.equal(aoeOutcome?.endsOnClean, true);
    const aoePrompt = buildStatePrompt(aoe.state);
    assert.match(aoePrompt, /OUTCOME PREVIEW: if effect is damage/);
    assert.match(aoePrompt, /BATTLE ENDS IMMEDIATELY/);
    assert.match(aoePrompt, /OMIT RPG_ATTACK/);
    aoe.send(tag('SKILL', { actor: 'Sol', name: 'Sweeping arc', effect: 'damage', targets: ['All enemies'], verdict: 'clean' }));
    assert.equal(aoe.state.combat, null);
    assert.equal(aoe.state.aftermath?.outcome, 'victory');
});

test('prompt and ruleGate optimizations: omit empty fields, send Recent defenses on attack turns, and skip attack rules when stunned', () => {
    const { state, send, user } = play();
    // Existing adventures with a currency still need a local price reference.
    assert.match(buildStatePrompt(state), /RPG_SETUP/);
    send(tag('SETUP', { currency: 'Gil' }));
    assert.match(buildStatePrompt(state), /mealPrice/);
    send(tag('SETUP', { currency: 'Gil', mealPrice: 16 }));
    assert.doesNotMatch(buildStatePrompt(state), /RPG_SETUP/);

    // Round 1 with empty env and no prior defenses: compact Arena, no empty Recent defenses: []
    send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: ['Duelist'] }));
    user('[SKIP]');
    const r1AttackPrompt = buildStatePrompt(state);
    assert.match(r1AttackPrompt, /Arena: open ground/);
    assert.doesNotMatch(r1AttackPrompt, /Recent defenses/);
    assert.ok(rulePhases(state).has('attack'));

    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Duelist', target: 'Sol', name: 'Lunge' }));
    assert.doesNotMatch(buildStatePrompt(state), /Recent defenses/);
    user('I sidestep left');
    send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Sol', verdict: 'clean', move: 'sidestep left', varied: true }] }));

    // Round 2 attack turn: Recent defenses now appear BEFORE the enemy telegraphs RPG_ATTACK so bosses can bait habits!
    user('[SKIP]');
    const r2AttackPrompt = buildStatePrompt(state);
    assert.match(r2AttackPrompt, /Recent defenses: .*"sidestep left"/);

    // If all active enemies are STUNNED, rulePhases omits 'attack' so enemy attack rule blocks are skipped completely.
    state.combat.enemies[0].statuses.STUNNED = 1;
    assert.equal(rulePhases(state).has('attack'), false);
});

test('Momentum RPG Simple (Nocturne) preset validates baked-in SMT III theme, Response Lengths, Narrative Modes, combat gating, and setup check limits', (t) => {
    if (!simplePreset) return t.skip('Momentum RPG Simple (Nocturne).json not present alongside MomentumCompanion');
    const simpleById = new Map(simplePreset.prompts.map((p) => [p.identifier, p]));
    const activeGroup = simplePreset.prompt_order.at(-1);
    const simpleEnabled = (group, extras = []) => {
        const ids = new Set(group.order.filter((p) => p.enabled).map((p) => p.identifier).concat(extras));
        return simplePreset.prompts.filter((p) => ids.has(p.identifier)).map((p) => ({ ...p, enabled: true }));
    };

    // Prompt order alignment, uniqueness, no legacy leak, cache-friendly pre-chat placement, clean default setup check
    const ids = simplePreset.prompts.map((p) => p.identifier);
    assert.equal(new Set(ids).size, ids.length);
    for (const group of simplePreset.prompt_order) {
        assert.deepEqual(group.order.map((x) => x.identifier), ids);
    }
    const defaultActive = simpleEnabled(activeGroup);
    assert.doesNotMatch(defaultActive.map((p) => p.content).join('\n'), /VOHD_|RPG_SKILL|MERCY|UNDERTALE/i);
    const defaultSetup = checkSetup({
        settings: { enabled: true, engine: { enabled: true } },
        mainApi: 'openai',
        presetName: 'Momentum RPG Simple (Nocturne)',
        prompts: defaultActive,
    });
    assert.ok(defaultSetup.every((x) => x.level === 'ok'), 'Simple (Nocturne) ships 100% ok out of the box');
    assert.ok(defaultSetup.some((x) => /SMT III: Nocturne/i.test(x.text)));

    const order = activeGroup.order;
    const chatIdx = order.findIndex((o) => o.identifier === 'chatHistory');
    assert.ok(chatIdx > 0);
    const preChatGated = order.slice(0, chatIdx).filter((o) => {
        if (!o.enabled) return false;
        const p = simpleById.get(o.identifier);
        return p && (p.injection_position ?? 0) === 0 && /<!--\s*Momentum rules:/i.test(p.content || '');
    });
    assert.deepEqual(preChatGated.map((o) => o.identifier), ['b3085632-a193-4a4a-95c6-ac5ba8bef228']);

    // [PLAN] blocks and choices still strip cleanly in engine storyText / findChoices
    const sampleReply = [
        '[PLAN]',
        '- theme: nocturne minimalist',
        '- pacing: medium',
        '[/PLAN]',
        'The lantern gutters out near the gate.',
        'What will you do?',
        '1. Light another match.',
        '2. Step into the shadows.',
    ].join('\n');
    assert.deepEqual(findChoices(sampleReply), ['Light another match.', 'Step into the shadows.']);
    assert.equal(storyText(sampleReply), 'The lantern gutters out near the gate.');

    // Baked-in SMT III: Nocturne core prompts, Adult Mode, and Elastic Time Cadence default ON; README, Thought addons, and DoL mode default OFF
    const nocturneCoreIds = [
        'momentum-simple-core',
        'momentum-simple-tone',
        'momentum-simple-npc',
        'momentum-simple-dialogue',
        '623970b9-fc24-4b60-96f9-01c09c06ec50',
    ];
    for (const id of [...nocturneCoreIds, '26787120-0e33-4d0c-b0e8-271cb8debb2a', 'b3085632-a193-4a4a-95c6-ac5ba8bef228']) {
        assert.ok(simpleById.has(id), `missing default-ON prompt ${id}`);
        for (const group of simplePreset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === id)?.enabled, true, `${id} should default ON`);
        }
    }
    assert.match(simpleById.get('momentum-simple-readme').content, /Momentum RPG Simple \(Nocturne\)/);
    for (const offId of ['momentum-simple-readme', '2a4cea32-c39e-4b6e-92d5-c046d66d9378', '855e5712-3d77-4eef-acf9-53a5de03d200', 'momentum-dol']) {
        assert.ok(simpleById.has(offId), `missing prompt ${offId}`);
        for (const group of simplePreset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === offId)?.enabled, false, `${offId} should default OFF`);
        }
    }

    // All 4 Response Lengths exist; Medium defaults ON and carries story-gated paragraph pacing
    const pacingIds = [
        'momentum-pacing-micro',
        'momentum-pacing-balanced',
        'momentum-pacing-novel',
        'momentum-pacing-adaptive',
    ];
    for (const id of pacingIds) {
        assert.ok(simpleById.has(id), `missing response length preset ${id}`);
        assert.match(simpleById.get(id).content, /Leave \*\*dialogue\*\* free/i);
        assert.match(simpleById.get(id).content, /<!-- Momentum rules: story -->[\s\S]*\*\*story pacing\*\*:/i);
        const expectedOn = id === 'momentum-pacing-balanced';
        for (const group of simplePreset.prompt_order) {
            assert.equal(group.order.find((p) => p.identifier === id)?.enabled, expectedOn, `${id} default enabled=${expectedOn}`);
        }
    }

    // Narrative Modes & PoV exist with Roleplay and 2nd Person enabled by default
    assert.match(simpleById.get('0e04db61-8e92-4153-b817-e7746e572639').content, /player controls all of \{\{user\}\}'s actions/i);
    assert.match(simpleById.get('50757c3a-90ad-47bf-ad78-8d6c4f68d7b5').content, /narrative mode \(active persona\)/i);
    assert.match(simpleById.get('9c5ddc84-fc02-4ff7-ac6a-02533def5f36').content, /narrative mode \(vessel & soul\)/i);
    assert.ok(simpleById.has('37ed65f8-ecdc-4e3f-ad94-c77f60cbe6bd'), 'PoV section preserved');
    assert.equal(order.find((o) => o.identifier === '0e04db61-8e92-4153-b817-e7746e572639')?.enabled, true);
    assert.equal(order.find((o) => o.identifier === '4bf7e55b-a9e7-4634-b6a1-1e45b03ac1b5')?.enabled, true);

    // Grand Voyage exists in Optional Modes / Narrative Addons on both editions, active in story and paused in combat
    for (const [pLabel, pById, pOrder, hdrId, endId] of [
        ['Simple (Nocturne)', simpleById, order, 'momentum-hdr-modes', 'momentum-hdr-trait'],
        ['Unlimited', byId, preset.prompt_order[0].order, 'f96be0ef-fa66-43a1-85c9-c282e4f9f133', 'f519072a-79b0-419d-919d-afb7e31abbc7'],
    ]) {
        const gv = pById.get('5aeb747e-9047-48e8-b72e-80992b4d5bf7');
        assert.ok(gv, `${pLabel} includes Grand Voyage Addon`);
        assert.match(gv.name, /Grand Voyage/);
        assert.match(gv.content, /grand voyage pacing[\s\S]*established distances and travel times/i);
        const startIdx = pOrder.findIndex((o) => o.identifier === hdrId);
        const stopIdx = pOrder.findIndex((o) => o.identifier === endId);
        const gvIdx = pOrder.findIndex((o) => o.identifier === '5aeb747e-9047-48e8-b72e-80992b4d5bf7');
        assert.ok(gvIdx > startIdx && gvIdx < stopIdx, `${pLabel} places Grand Voyage inside optional addons`);
        assert.equal(pOrder[gvIdx].enabled, false, `${pLabel} Grand Voyage defaults off`);
        const storyState = play().state;
        assert.ok(gateText(gv.content, rulePhases(storyState)).trim().length > 0, `${pLabel} Grand Voyage active in story`);
        storyState.combat = { cls: 'NORMAL BATTLE', round: 1, phase: 'player', enemies: [{ name: 'Foe', state: 'active', hp: 10, maxHp: 10 }], acted: [], attacks: [] };
        assert.equal(gateText(gv.content, rulePhases(storyState)).trim(), '', `${pLabel} Grand Voyage pauses during combat`);
    }

    // Nocturne core prompts & Response Length narration rules persist into combat while story pacing paragraph caps pause
    const { state, send } = play();
    const merged = [...nocturneCoreIds, 'momentum-pacing-balanced', 'momentum-battle']
        .map((id) => simpleById.get(id).content)
        .join('\n');
    const storyTextGated = gateText(merged, rulePhases(state));
    assert.match(storyTextGated, /## Rule: response length \(medium\)/i);
    assert.match(storyTextGated, /\*\*story pacing\*\*:/i);

    send(tag('ENCOUNTER', { enemies: ['Drone'] }));
    const combatText = gateText(merged, rulePhases(state));
    for (const id of nocturneCoreIds) {
        assert.ok(combatText.includes(simpleById.get(id).content.trim()), `${id} stays active in combat`);
    }
    assert.match(combatText, /## Rule: response length \(medium\)/i, 'narration & dialogue tone persists into combat');
    assert.doesNotMatch(combatText, /\*\*story pacing\*\*:/i, 'story paragraph caps pause in combat');

    // Setup check warns on mutually exclusive conflicts (2 Response Lengths, 2 Narrative Modes, 2 Trait Adherence, 2 Consequences)
    const warns = (...extras) => checkSetup({
        settings: { enabled: true, engine: { enabled: true } },
        presetName: 'Momentum RPG Simple (Nocturne)',
        prompts: simpleEnabled(activeGroup, extras),
    }).filter((x) => x.level === 'warn');
    assert.deepEqual(warns(), []);
    assert.deepEqual(warns('af96c808-9f06-4c9f-be6c-80d39fae1acb', '2f1e8d78-830c-4792-b58a-cd835283cd9d'), []);
    assert.equal(
        warns(
            'momentum-pacing-micro', // conflicts with default-on momentum-pacing-balanced
            '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5', // conflicts with default-on Roleplay
            'af96c808-9f06-4c9f-be6c-80d39fae1acb', '6c95ea74-3504-438b-a595-cb5c1c59926d', // 2 Trait Adherence
            '2f1e8d78-830c-4792-b58a-cd835283cd9d', '66fe58ed-c602-4e43-965d-ac09db43615b', // 2 Consequences
        ).length,
        4,
    );
});

test('noGameOver is off by default, auto-activates when NSFW battles are on, syncs <!-- game_over --> HP, and warns against instant trap deaths', () => {
    // 1. Default state: noGameOver is false; story prompt warns against instant trap deaths and omits No-game-over cue
    const sfw = replayChat(
        [
            { is_user: true, mes: 'Inspect the pouch.' },
            {
                is_user: false,
                mes: 'Boiling fluid erupts.\n<!-- game_over -->',
            },
        ],
        { pcName: 'Hana' },
    );
    assert.equal(sfw.state.noGameOver, false);
    assert.equal(sfw.state.gameOver, true);
    assert.equal(sfw.state.party[0].hp, 0);
    assert.equal(sfw.state.party[0].downed, true);

    // /momentum revive clears gameOver and restores 1 HP
    const revived = replayChat(
        [
            { is_user: true, mes: 'Inspect the pouch.' },
            {
                is_user: false,
                mes: 'Boiling fluid erupts.\n<!-- game_over -->',
                extra: { momentum_fixes: [{ op: 'revive' }] },
            },
        ],
        { pcName: 'Hana' },
    );
    assert.equal(revived.state.gameOver, false);
    assert.equal(revived.state.party[0].hp, 1);
    assert.equal(revived.state.party[0].downed, false);
    const sfwPrompt = buildStatePrompt(revived.state);
    assert.doesNotMatch(sfwPrompt, /No-game-over mode active/);
    assert.match(sfwPrompt, /lethal trap or sudden hazard triggers/);
    assert.match(sfwPrompt, /never kill a healthy pc instantly in one story message without a defense turn/);

    // 2. NSFW battles automatically enable noGameOver even when noGameOver option is false/omitted
    const nsfwChat = replayChat(
        [
            { is_user: true, mes: 'Step into the snare.' },
            { is_user: false, mes: '<!-- game_over -->' },
        ],
        { pcName: 'Hana', nsfw: true },
    );
    assert.equal(nsfwChat.state.noGameOver, true);
    assert.equal(nsfwChat.state.gameOver, false);
    assert.equal(nsfwChat.state.party[0].hp, 1);
    assert.equal(nsfwChat.state.party[0].wounded, true);
    assert.equal(nsfwChat.state.party[0].statuses.EXHAUSTED, 1);
    assert.ok(nsfwChat.events.get(1)?.some((e) => /survived lethal trauma at 1 HP/i.test(e.text)));
    assert.match(buildStatePrompt(nsfwChat.state), /No-game-over mode active: NEVER permanently kill the PC or emit <!-- game_over -->/);

    // 3. Setup check does NOT nag for noGameOver when NSFW battles are enabled even if settings.engine.noGameOver is false
    const nsfwAutoNoGo = checkSetup({
        settings: {
            enabled: true,
            engine: { enabled: true, noGameOver: false, encounters: { mode: 'anywhere' }, nsfw: { enabled: true } },
            world: { enabled: false },
        },
        prompts: preset.prompts.map((p) => (p.identifier === 'momentum-dol' ? { ...p, enabled: true } : p)),
    }).filter((x) => x.level === 'warn');
    assert.equal(
        nsfwAutoNoGo.some((w) => /No game over on party wipe/i.test(w.text)),
        false,
    );
});

test('Roleplay narrative mode stays enforced during combat in both presets and [MOMENTUM ENGINE]', (t) => {
    const { state, send, user } = play();
    send(tag('ENCOUNTER', { enemies: ['Bandit'] }));
    user('[FIGHT → Bandit] Slash');

    const roleplayPrompt = [
        { identifier: '0e04db61-8e92-4153-b817-e7746e572639', enabled: true, content: '## rule: narrative mode — roleplay' },
    ];
    const activePersonaPrompt = [
        { identifier: '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5', enabled: true, content: '## rule: narrative mode — active persona' },
    ];

    const combatRp = buildStatePrompt(state, { presetPrompts: roleplayPrompt });
    assert.match(combatRp, /Roleplay mode active:.*NEVER invent dialogue, quips, internal thoughts.*for Sol/i);
    assert.doesNotMatch(buildStatePrompt(state, { presetPrompts: activePersonaPrompt }), /Roleplay mode active:/);

    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const simple = loadSimplePreset();
    for (const [label, pr] of [
        ['Unlimited', preset],
        ['Simple', simple],
    ].filter(([, x]) => x)) {
        const rp = pr.prompts.find((p) => p.identifier === '0e04db61-8e92-4153-b817-e7746e572639');
        assert.ok(rp, `${label}: Roleplay mode prompt exists`);
        const combatGated = gateText(rp.content, rulePhases(state));
        assert.match(
            combatGated,
            /narrative mode (?:— roleplay \(combat\)|\(roleplay combat\))/i,
            `${label}: combat Roleplay block survives combat phase gating`,
        );
        assert.match(combatGated, /(?:never invent dialogue, quips, internal thoughts|leave all of \{\{user\}\}'s speech, quips, thoughts)/i);
        assert.doesNotMatch(combatGated, /(?:plot momentum — responsive|as \*\*gm\*\*, narrate npcs, locations, and world consequences only)/i, `${label}: story-only Roleplay block still gated out in combat`);
    }
});

test('Player Ambush & story opening strikes: prompt cue, playerAmbush bonus + free opening shot, and forgiving damage when AI omits RPG_SHOOT', () => {
    // 1. Prompt cue fires for direct story shots/ambushes and ignores negated intents
    const base = createState({ pcName: 'Aiko', forgiving: true });
    applyMessage(base, { is_user: false, mes: tag('GIVE', { item: 'Makarov PM', slot: 'ranged', atk: 3, equip: true }) }, 0);
    const shotPrompt = buildStatePrompt(base, { playerMessage: 'I ambush the facility guard from cover and shoot him.' });
    assert.match(shotPrompt, /OPENING STRIKE DETECTED: if Aiko's direct shot opens combat against a foe/);
    assert.match(shotPrompt, /RPG_SHOOT \{"actor":"Aiko","target":"Enemy","verdict":"hit"\}/);
    assert.match(shotPrompt, /Add `"playerAmbush":true` on `RPG_ENCOUNTER`/);
    assert.doesNotMatch(
        buildStatePrompt(base, { playerMessage: "I don't shoot the guard; I stay hidden." }),
        /OPENING STRIKE DETECTED/,
    );

    // 2. Explicit playerAmbush:true + opening RPG_SHOOT: +25M (+15M hit = 40M), OFF-BALANCE, real damage, free Round 1 turn, stray RPG_ATTACK blocked
    const amb = replayChat(
        [
            { is_user: false, mes: tag('GIVE', { item: 'Makarov PM', slot: 'ranged', atk: 3, equip: true }) },
            { is_user: true, mes: 'I ambush the guard from behind cover and shoot him!' },
            {
                is_user: false,
                mes:
                    'Your round punches into his shoulder before he can turn!' +
                    tag('ENCOUNTER', { class: 'NORMAL BATTLE', playerAmbush: true, enemies: [{ name: 'Facility Guard', size: 'strong' }] }) +
                    tag('SHOOT', { actor: 'Aiko', target: 'Facility Guard', verdict: 'hit' }) +
                    tag('ATTACK', { attacker: 'Facility Guard', target: 'Aiko', name: 'Stray Shot' }),
            },
        ],
        { pcName: 'Aiko', forgiving: true },
    ).state;
    const guard = amb.combat.enemies[0];
    assert.equal(amb.combat.playerAmbush, true);
    assert.equal(amb.combat.phase, 'player', 'Player Ambush keeps Round 1 on player phase and blocks stray opening RPG_ATTACK');
    assert.equal(amb.combat.acted.length, 0, 'Pre-emptive opening shot is free (does not spend Round 1 turn)');
    assert.ok(guard.hp < guard.maxHp, `Opening shot dealt real damage (${guard.hp}/${guard.maxHp})`);
    assert.equal(guard.statuses['OFF-BALANCE'], 1, 'Surprised guard starts OFF-BALANCE');
    assert.equal(amb.party[0].momentum, 40, 'Aiko gained +25 ambush Momentum + 15 hit Momentum = 40');

    // 3. Forgiving fallback: player shoots a facility guard in story, AI narrates the hit + RPG_ENCOUNTER but forgets RPG_SHOOT -> guard still takes real damage instead of full HP!
    const fg = replayChat(
        [
            { is_user: false, mes: tag('GIVE', { item: 'Makarov PM', slot: 'ranged', atk: 3, equip: true }) },
            { is_user: true, mes: 'I shoot the guard in the hallway.' },
            {
                is_user: false,
                mes:
                    'The Makarov barks and the bullet clips the Facility Guard across the ribs, staggering him back against the concrete wall!' +
                    tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Facility Guard', size: 'strong' }] }),
            },
        ],
        { pcName: 'Aiko', forgiving: true },
    ).state;
    const fgGuard = fg.combat.enemies[0];
    assert.ok(fgGuard.hp < fgGuard.maxHp, `Forgiving opening shot damaged Facility Guard (${fgGuard.hp}/${fgGuard.maxHp})`);
    assert.equal(fg.combat.phase, 'player', 'Stays cleanly on player turn when no RPG_ATTACK was emitted');
    assert.ok(fg.party[0].momentum >= 15, 'Aiko still earned opening hit Momentum');
});

test('Opening-strike & On-Field blindspot guards: idioms/quotes ignored, solo face-to-face stays in player phase, trailing RPG_GIVE equips before shot, one-shot kills clear spotted encounters, and Chaos aftermath never rolls', () => {
    // 1. Everyday idioms & dialogue quotes never false-trigger OPENING STRIKE DETECTED
    const barState = createState({ pcName: 'Aiko', forgiving: true });
    applyMessage(
        barState,
        {
            is_user: false,
            mes:
                tag('GIVE', { item: 'Glock 19', slot: 'ranged', atk: 3, equip: true }) +
                tag('JOIN', { name: 'Hana Kuroda', level: 2 }) +
                tag('EQUIP', { item: 'Heavy Iron Crowbar', slot: 'weapon', atk: 3, target: 'Hana Kuroda' }),
        },
        0,
    );
    for (const mundane of [
        'I sit at the counter, kick off my boots, and order a shot of whiskey while I strike up a conversation.',
        'I shoot Hana a quick glance and punch in the keypad code.',
        'We had a blast at the market, though we stay careful in case of an ambush.',
        '"What if they ambush us or shoot at us?" I whisper while holding still.',
    ]) {
        assert.doesNotMatch(
            buildStatePrompt(barState, { playerMessage: mundane }),
            /OPENING STRIKE DETECTED/,
            `Mundane prose must not trigger opening strike: ${mundane}`,
        );
    }

    // Multi-word projectiles and companion-led attacks ARE detected cleanly
    const grenadePrompt = buildStatePrompt(barState, { playerMessage: 'From cover, I throw a frag grenade at the patrol!' });
    assert.match(grenadePrompt, /OPENING STRIKE DETECTED: if Aiko's direct shot opens combat/);
    const compPrompt = buildStatePrompt(barState, { playerMessage: 'Hana swings at the bandit with her crowbar!' });
    assert.match(compPrompt, /OPENING STRIKE DETECTED: if Hana Kuroda's direct strike opens combat/);

    // 2. Solo face-to-face opening RPG_SHOOT (no playerAmbush, no RPG_ATTACK) deals weapon damage & stays in player phase; trailing RPG_GIVE equips BEFORE shot!
    const soloFace = replayChat(
        [
            { is_user: true, mes: 'I grab the shotgun off the rack and shoot the mercenary!' },
            {
                is_user: false,
                mes:
                    'You rack a shell and blast him back!' +
                    tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Mercenary', size: 'strong' }] }) +
                    tag('SHOOT', { actor: 'Aiko', target: 'Mercenary', verdict: 'hit' }) +
                    tag('GIVE', { item: 'Pump Shotgun', slot: 'ranged', atk: 5, equip: true }) +
                    tag('OPTIONS', { actor: 'Aiko', options: ['Follow up', 'Duck behind rack'] }),
            },
        ],
        { pcName: 'Aiko', forgiving: true },
    );
    assert.equal(soloFace.state.combat.phase, 'player', 'Solo face-to-face opening strike without RPG_ATTACK stays in player phase');
    assert.ok(
        soloFace.events.get(1).some((e) => /shot Mercenary with Pump Shotgun/.test(e.text)),
        'Trailing RPG_GIVE equipped Pump Shotgun before opening RPG_SHOOT rolled damage',
    );

    // 3. Player-initiated opening strike does NOT roll a colliding random encounter, and Chaos mode (cooldown:0) does NOT roll on BATTLE OVER aftermath
    const alwaysRoll = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0, themes: 'Tentacle Trap' });
    const noCollide = replayChat(
        [
            { is_user: false, mes: tag('SCENE', { location: 'Hallway', zone: 'Dangerous', activity: 'Exploring' }) },
            { is_user: true, mes: 'I punch the facility guard in the jaw!' },
        ],
        { pcName: 'Aiko', encounters: alwaysRoll },
    ).state;
    assert.equal(noCollide.encounter.pending, null, 'Opening-strike turn does not roll a colliding random encounter');

    // 4. One-shot opening kill on a spotted On-Field Encounter clears pending spotted radar, logs foe, resets calm, and suppresses Chaos aftermath roll
    const oneShotChat = [
        {
            is_user: false,
            mes:
                tag('SCENE', { location: 'Roof', zone: 'Dangerous', activity: 'Exploring' }) +
                tag('GIVE', { item: 'Anti-Materiel Rifle', slot: 'ranged', atk: 10, equip: true }),
        },
        {
            is_user: true,
            mes: 'We scan the opposing roof.',
            extra: {
                momentum_encounter: {
                    roll: 3,
                    hit: true,
                    foes: '1 enemy',
                    theme: 'Sniper Duel',
                    onField: true,
                    lurkTurns: 3,
                    ambush: false,
                    tracked: true,
                },
                momentum_enc_told: 1,
            },
        },
        { is_user: false, mes: 'A lone lookout paces below. ' + tag('SPOT', { foes: 'Roof Lookout' }) },
        { is_user: true, mes: 'From hiding, I snipe the Roof Lookout!' },
        {
            is_user: false,
            mes:
                'One clean shot drops him instantly!' +
                tag('ENCOUNTER', { class: 'NORMAL BATTLE', playerAmbush: true, enemies: [{ name: 'Roof Lookout', size: 'weak' }] }) +
                tag('SHOOT', { actor: 'Aiko', target: 'Roof Lookout', verdict: 'critical' }),
        },
    ];
    const oneShot = replayChat(oneShotChat, { pcName: 'Aiko', encounters: alwaysRoll });
    assert.equal(oneShot.state.combat, null, 'One-shot critical ended combat immediately');
    assert.equal(oneShot.state.aftermath?.outcome, 'victory');
    assert.equal(oneShot.state.encounter.pending, null, 'Spotted encounter cleared on one-shot opening victory');
    assert.ok(oneShot.state.npcLog.foes.includes('Roof Lookout'), 'Random foe logged even on one-shot victory');
    assert.equal(oneShot.battle.get(4), 'reply', 'One-shot battle reply marked in battle map');

    // Immediate aftermath message in Chaos mode (cooldown:0) does NOT roll a new encounter while BATTLE OVER is active
    oneShotChat.push({ is_user: true, mes: 'I reload and check the rooftop.' });
    const postOneShot = replayChat(oneShotChat, { pcName: 'Aiko', encounters: alwaysRoll }).state;
    assert.equal(postOneShot.encounter.pending, null, 'No random roll during BATTLE OVER aftermath turn');
    assert.doesNotMatch(buildStatePrompt(postOneShot, { encounter: { zone: 'Dangerous' } }), /RANDOM ENCOUNTER:/);

    // 5. Alternate RPG_SPOT clear forms (turns:0, left:true, foes:"none") clear active spotted state
    for (const clearPayload of [{ turns: 0 }, { left: true }, { foes: 'none' }]) {
        const spotClear = replayChat(
            [
                { is_user: false, mes: tag('SPOT', { foes: 'Night Patrol', turns: 3 }) },
                { is_user: true, mes: 'I bribe them to look the other way.' },
                { is_user: false, mes: 'They pocket the coins and leave. ' + tag('SPOT', clearPayload) },
            ],
            { pcName: 'Aiko' },
        ).state;
        assert.equal(spotClear.encounter.pending, null, `RPG_SPOT ${JSON.stringify(clearPayload)} clears spotted state`);
    }
});




