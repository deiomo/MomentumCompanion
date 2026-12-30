import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, hashString, makeRng, parseFixCommand, replayChat } from '../modules/engine/core.js';
import { buildStatePrompt, isOpenWorldLocation } from '../modules/engine/prompt.js';
import { encounterLines, resolveEncounterRules, rollEncounter, sceneEncounterMultiplier } from '../modules/engine/encounters.js';
import { normalizeSceneActivity, normalizeSceneCaptive, normalizeSceneZone } from '../modules/engine/rules.js';
import { cleanScene, parseSheets, replayWorld } from '../modules/trackers/core.js';

const tag = (name, data) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;
const ai = (mes, extra) => ({ mes, is_user: false, ...(extra ? { extra } : {}) });
const user = (mes, send_date = mes) => ({ mes, is_user: true, send_date });
const encounterTag = tag('ENCOUNTER', { class: 'NORMAL BATTLE', random: false, enemies: [{ name: 'Warden', size: 'weak' }] });

const NORMAL = resolveEncounterRules({ mode: 'normal' });
const CHAOS = resolveEncounterRules({ mode: 'chaos' });
const ANYWHERE = resolveEncounterRules({ mode: 'anywhere' });
// Normal-paced custom rules that always hit, so any roll that is allowed shows up.
const SURE = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: false, cooldown: 0 });

test('scene normalizers: zone, primary-focus activity, captive, and copied option lists', () => {
    assert.equal(normalizeSceneZone('safe'), 'Safe');
    assert.equal(normalizeSceneZone('Hostile wilds'), 'Dangerous');
    assert.equal(normalizeSceneActivity('heart-to-heart by the fire'), 'Conversation');
    assert.equal(normalizeSceneActivity('Making camp'), 'Resting');
    assert.equal(normalizeSceneActivity('Searching the ruins'), 'Exploring');
    assert.equal(normalizeSceneActivity('Exploring / Conversation / Resting'), '', 'a copied template list picks nothing');
    assert.equal(normalizeSceneActivity('gibberish'), '');
    assert.equal(normalizeSceneCaptive(true), true);
    assert.equal(normalizeSceneCaptive('Captive'), true);
    assert.equal(normalizeSceneCaptive('locked up in the brig'), true);
    assert.equal(normalizeSceneCaptive('Free'), false);
    assert.equal(normalizeSceneCaptive('escaped'), false);
    assert.equal(normalizeSceneCaptive('Free / Captive'), null, 'a copied menu does not change captivity');
    assert.equal(normalizeSceneCaptive('maybe'), null);
});

test('sceneEncounterMultiplier matches the Activity × Mode matrix and Captive rules', () => {
    const cases = [
        [{ activity: 'Exploring' }, 1, 1, 1],
        [{ activity: 'Conversation' }, 10 / 30, 10 / 50, 1],
        [{ activity: 'Resting' }, 0.25, 0.5, 1],
        [{ captive: true }, 0, 0, 1],
        [{ captive: true, activity: 'Resting' }, 0, 0, 1],
        [{}, 1, 1, 1],
    ];
    for (const [scene, normal, chaos, anywhere] of cases) {
        const label = JSON.stringify(scene);
        assert.equal(sceneEncounterMultiplier(NORMAL, scene), normal, `Normal ${label}`);
        assert.equal(sceneEncounterMultiplier(CHAOS, scene), chaos, `Chaos ${label}`);
        assert.equal(sceneEncounterMultiplier(ANYWHERE, scene), anywhere, `Anywhere ${label}`);
    }
    assert.equal(
        sceneEncounterMultiplier(resolveEncounterRules({ mode: 'normal', conversationChance: 0 }), { activity: 'Conversation' }),
        0,
    );
    assert.equal(
        sceneEncounterMultiplier(resolveEncounterRules({ mode: 'normal', conversationChance: 25 }), { activity: 'Conversation' }),
        25 / 30,
    );
    assert.equal(sceneEncounterMultiplier({ ...ANYWHERE, captiveAnywhere: false }, { captive: true }), 0);
    assert.equal(sceneEncounterMultiplier(NORMAL, null), 1);
    assert.equal(sceneEncounterMultiplier({ ...NORMAL, chance: 0 }, { activity: 'Exploring' }), 0);
    // Safe zones keep their old behaviour: the roll can hit and is held, hidden by encounterLines.
    assert.equal(sceneEncounterMultiplier(NORMAL, { zone: 'Safe' }), 1);
});

test('rollEncounter stays RNG-identical with no scene or a plain Exploring/Free scene', () => {
    const a = makeRng(42);
    const b = makeRng(42);
    const c = makeRng(42);
    for (let i = 0; i < 500; i++) {
        const plain = rollEncounter(CHAOS, a);
        const exploring = rollEncounter(CHAOS, b, { zone: 'Dangerous', activity: 'Exploring', captive: false });
        const empty = rollEncounter(CHAOS, c, null);
        assert.deepEqual(exploring, plain);
        assert.deepEqual(empty, plain);
    }
});

test('rollEncounter rates scale by activity (Resting in Chaos ≈ 25%, Conversation default ≈ 10%, configurable 0–100%)', () => {
    const rng = makeRng(9);
    const zeroConv = resolveEncounterRules({ mode: 'normal', conversationChance: 0 });
    const highConv = resolveEncounterRules({ mode: 'normal', conversationChance: 40 });
    let resting = 0;
    let talkingDefault = 0;
    let talkingZero = 0;
    let talkingHigh = 0;
    for (let i = 0; i < 4000; i++) {
        if (rollEncounter(CHAOS, rng, { activity: 'Resting' }).hit) resting++;
        if (rollEncounter(NORMAL, rng, { activity: 'Conversation' }).hit) talkingDefault++;
        if (rollEncounter(zeroConv, rng, { activity: 'Conversation' }).hit) talkingZero++;
        if (rollEncounter(highConv, rng, { activity: 'Conversation' }).hit) talkingHigh++;
    }
    assert.ok(resting > 850 && resting < 1150, `resting hits ${resting}`);
    assert.ok(talkingDefault > 300 && talkingDefault < 500, `default 10% conversation hits ${talkingDefault}`);
    assert.equal(talkingZero, 0);
    assert.ok(talkingHigh > 1450 && talkingHigh < 1750, `40% conversation hits ${talkingHigh}`);
});

test('encounterLines hides held encounters on Safe, Captive, and Conversation when conversationChance is disabled', () => {
    const pending = { foes: '2 enemies', anywhere: false, interrupt: false };
    assert.ok(encounterLines(pending, { zone: 'Dangerous', activity: 'Exploring' }).length);
    assert.equal(encounterLines(pending, 'Safe').length, 0);
    assert.equal(encounterLines(pending, { zone: 'Dangerous', captive: true }).length, 0);
    assert.ok(encounterLines(pending, { zone: 'Dangerous', activity: 'Conversation' }).length, 'default 10% allows conversation encounters');
    assert.equal(
        encounterLines({ ...pending, conversation: false }, { zone: 'Dangerous', activity: 'Conversation' }).length,
        0,
        'conversationChance=0 suppresses held encounters during Conversation',
    );
    assert.ok(encounterLines({ ...pending, conversation: false, interrupt: true }, { zone: 'Dangerous', activity: 'Conversation' }).length);
    assert.ok(encounterLines({ ...pending, anywhere: true, interrupt: true }, { zone: 'Safe', captive: true }).length);
});

test('Conversation encounters roll at default 10%, pause when conversationChance is 0, and custom percentage works in replay', () => {
    const pausedRules = resolveEncounterRules({ mode: 'custom', chance: 100, conversationChance: 0, anywhere: false, cooldown: 0 });
    const chat = [ai(`The bandit camp is near. ${tag('SCENE', { location: 'Ridge', zone: 'Dangerous', activity: 'Conversation' })}`)];
    for (let i = 0; i < 60; i++) {
        chat.push(user(`Tell me more about your past (${i})`), ai(`She keeps talking quietly. (${i})`));
    }
    const paused = replayChat(chat, { pcName: 'Rowan', encounters: pausedRules }).state;
    assert.equal(paused.scene.activity, 'Conversation');
    assert.equal(paused.encounter.pending, null, 'no encounter rolled during 60 turns when conversationChance=0');
    assert.equal(paused.combat, null);

    // With default conversationChance (10%) on SURE, conversations can roll encounters in a Dangerous zone.
    const defaultConv = replayChat(chat.slice(0, 2).concat([user('We keep chatting by the ridge.')]), {
        pcName: 'Rowan',
        encounters: resolveEncounterRules({ mode: 'custom', chance: 30, conversationChance: 100, anywhere: false, cooldown: 0 }),
    }).state;
    assert.ok(defaultConv.encounter.pending, '100% conversationChance rolls immediately during Conversation');
    assert.match(buildStatePrompt(defaultConv, { encounter: { zone: 'Dangerous', activity: 'Conversation' } }), /RANDOM ENCOUNTER:/);

    chat.push(ai(`We set off again. ${tag('SCENE', { activity: 'Exploring' })}`), user('We scout the ridge.'));
    const exploring = replayChat(chat, { pcName: 'Rowan', encounters: pausedRules }).state;
    assert.equal(exploring.scene.activity, 'Exploring');
    assert.ok(exploring.encounter.pending, 'rolling resumes once the party explores');
    assert.match(buildStatePrompt(exploring, { encounter: { zone: 'Dangerous' } }), /RANDOM ENCOUNTER:/);
});

test('Captive pauses random encounters but scripted captor/escape fights still open combat', () => {
    const chat = [
        ai(`Chains rattle. ${tag('SCENE', { location: 'Cell Block', zone: 'Dangerous', captive: true, activity: 'Resting' })}`),
    ];
    for (let i = 0; i < 30; i++) chat.push(user(`I test the bars (${i})`), ai(`The bars hold. (${i})`));
    const held = replayChat(chat, { pcName: 'Rowan', encounters: SURE }).state;
    assert.equal(held.scene.captive, true);
    assert.equal(held.encounter.pending, null);
    assert.match(buildStatePrompt(held), /CAPTIVE STATE ACTIVE/);

    chat.push(user('I jump the guard when he opens the door!'), ai(`The warden draws steel! ${encounterTag}`));
    const fight = replayChat(chat, { pcName: 'Rowan', encounters: SURE }).state;
    assert.ok(fight.combat, 'scripted fight opens even while captive');
    assert.notEqual(fight.combat.random, true, 'a story fight, not a random roll');

    // Fight Anywhere still rolls while captive.
    const anywhere = replayChat(chat.slice(0, 3), {
        pcName: 'Rowan',
        encounters: resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0 }),
    }).state;
    assert.ok(anywhere.encounter.pending);
});

test('No-Game-Over defeat aftermath offers the capture hook; captive:false clears it', () => {
    const state = createState({ pcName: 'Rowan' });
    state.aftermath = { outcome: 'defeat', recap: { yielded: [], defeated: [], killed: [] } };
    assert.match(buildStatePrompt(state), /emit RPG_SCENE \{"captive":true/);
    state.aftermath = { outcome: 'victory', recap: { yielded: [], defeated: [], killed: [] } };
    assert.doesNotMatch(buildStatePrompt(state), /emit RPG_SCENE \{"captive":true/);

    const s = createState({ pcName: 'Rowan' });
    applyMessage(s, ai(`They drag you to a cell. ${tag('SCENE', { captive: true })}`));
    assert.equal(s.scene.captive, true);
    assert.match(buildStatePrompt(s), /CAPTIVE STATE ACTIVE/);
    applyMessage(s, ai(`You slip the lock and run! ${tag('SCENE', { captive: false, activity: 'Exploring' })}`));
    assert.equal(s.scene.captive, false);
    assert.doesNotMatch(buildStatePrompt(s), /CAPTIVE STATE ACTIVE/);
});

test('scene fixes: /momentum scene commands and badge fixes update state.scene', () => {
    assert.deepEqual(parseFixCommand('activity resting'), { op: 'scene', activity: 'Resting' });
    assert.deepEqual(parseFixCommand('zone safe'), { op: 'scene', zone: 'Safe' });
    assert.deepEqual(parseFixCommand('captive'), { op: 'scene', captive: true });
    assert.deepEqual(parseFixCommand('freedom'), { op: 'scene', captive: false });
    assert.deepEqual(parseFixCommand('scene clear'), { op: 'scene', clear: true });
    const combo = parseFixCommand('scene dangerous conversation');
    assert.equal(combo.zone, 'Dangerous');
    assert.equal(combo.activity, 'Conversation');

    const chat = [
        ai(`Road. ${tag('SCENE', { zone: 'Dangerous' })}`, {
            momentum_fixes: [
                { op: 'scene', activity: 'Conversation' },
                { op: 'scene', captive: true },
            ],
        }),
    ];
    const s = replayChat(chat, { pcName: 'Rowan' }).state;
    assert.equal(s.scene.zone, 'Dangerous');
    assert.equal(s.scene.activity, 'Conversation');
    assert.equal(s.scene.captive, true);
});

test('inline scene sheets and tracker JSON carry activity and captive', () => {
    const s = createState({ pcName: 'Rowan' });
    applyMessage(s, ai('We camp.\n<!--\n**scene**:\n* location: Pine Hollow\n* zone: Dangerous\n* activity: Resting\n* captive: Free\n-->'));
    assert.equal(s.scene.location, 'Pine Hollow');
    assert.equal(s.scene.activity, 'Resting');
    assert.notEqual(s.scene.captive, true, 'Free is the default and is not stored as noise');

    const sheet = parseSheets('<!--\n**scene**:\n* location: Keep\n* activity: Conversation\n* captive: Captive\n-->');
    assert.equal(sheet.scene.activity, 'Conversation');
    assert.equal(sheet.scene.captive, true);
    const cleaned = cleanScene({ location: 'Keep', activity: 'talking with the duke', captive: false });
    assert.equal(cleaned.activity, 'Conversation');
    assert.equal(cleaned.captive, false);
});

test('activity labels: the first-named activity wins and "rest of the party" is not Resting', () => {
    assert.equal(normalizeSceneActivity('Exploring while chatting'), 'Exploring');
    assert.equal(normalizeSceneActivity('Exploring, light banter and talking'), 'Exploring');
    assert.equal(normalizeSceneActivity('Traveling and talking'), 'Exploring');
    assert.equal(normalizeSceneActivity('Resting, planning tomorrow'), 'Resting');
    assert.equal(normalizeSceneActivity('Talking while walking'), 'Conversation');
    assert.equal(normalizeSceneActivity('Negotiating over dinner'), 'Conversation');
    assert.equal(normalizeSceneActivity('the rest of the party searches the hall'), 'Exploring');
});

test('a routine RPG_SCENE without "captive" never frees a captive party; the prompt keeps captive out of the example', () => {
    const s = createState({ pcName: 'Rowan' });
    applyMessage(s, ai(`Shackled. ${tag('SCENE', { captive: true })}`));
    applyMessage(s, ai(`Night falls in the cell. ${tag('SCENE', { time: 'Night', activity: 'Resting' })}`));
    assert.equal(s.scene.captive, true);
    const prompt = buildStatePrompt(s);
    assert.doesNotMatch(prompt, /"activity":"Exploring"\|"Conversation"\|"Resting","captive":false\}/);
    assert.match(prompt, /omit "captive" from every other RPG_SCENE/);
    assert.match(prompt, /no RPG_REST full heal while captive/);
});

test('stale Conversation/Resting gets a SCENE CHECK after 6 un-updated story replies; re-stating resets it', () => {
    const s = createState({ pcName: 'Rowan' });
    applyMessage(s, ai(`They sit to talk. ${tag('SCENE', { zone: 'Dangerous', activity: 'Conversation' })}`));
    assert.equal(s.sceneActivityAge, 0);
    for (let i = 0; i < 5; i++) {
        applyMessage(s, user(`More (${i})`));
        applyMessage(s, ai(`They keep talking (${i}).`));
    }
    assert.equal(s.sceneActivityAge, 5);
    assert.doesNotMatch(buildStatePrompt(s), /SCENE CHECK/);
    applyMessage(s, user('And then?'));
    applyMessage(s, ai('Still talking.'));
    assert.equal(s.sceneActivityAge, 6);
    assert.match(buildStatePrompt(s), /SCENE CHECK: activity has been "Conversation" for 6 replies.*RPG_SCENE \{"activity":"Exploring"\}/);

    // Re-stating the same activity resets the count.
    applyMessage(s, ai(`Deep in conversation. ${tag('SCENE', { activity: 'Conversation' })}`));
    assert.equal(s.sceneActivityAge, 0);
    assert.doesNotMatch(buildStatePrompt(s), /SCENE CHECK/);

    // A badge/slash fix counts as stating it too.
    for (let i = 0; i < 7; i++) applyMessage(s, ai(`Talk ${i}`));
    assert.match(buildStatePrompt(s), /SCENE CHECK/);
    applyMessage(s, user('ok', 'fix'), undefined);
    applyMessage(s, { is_user: false, mes: 'Fine.', extra: { momentum_fixes: [{ op: 'scene', activity: 'Exploring' }] } });
    assert.equal(s.scene.activity, 'Exploring');
    assert.equal(s.sceneActivityAge, undefined);
    assert.doesNotMatch(buildStatePrompt(s), /SCENE CHECK/);

    // Captive scenes never get the check (captivity has its own guidance).
    const c = createState({ pcName: 'Rowan' });
    applyMessage(c, ai(`Locked up. ${tag('SCENE', { captive: true, activity: 'Resting' })}`));
    for (let i = 0; i < 10; i++) applyMessage(c, ai(`Waiting ${i}`));
    assert.doesNotMatch(buildStatePrompt(c), /SCENE CHECK/);
});

test('specific AM/PM clock time ("6:02 PM") is instructed in prompts and supported in tags, sheets, and /momentum time', () => {
    const s = createState({ pcName: 'Rowan' });
    assert.match(buildStatePrompt(s), /specific clock time like "6:02 PM" or "8:15 AM"/);
    applyMessage(s, ai(`Dusk settles. ${tag('SCENE', { location: 'Harbor', time: '6:02 PM', zone: 'Dangerous' })}`));
    assert.equal(s.scene.time, '6:02 PM');
    assert.match(buildStatePrompt(s), /Scene: Harbor · 6:02 PM · Dangerous zone/);
    assert.deepEqual(parseFixCommand('time 6:02 PM'), { op: 'scene', time: '6:02 PM' });
    assert.deepEqual(parseFixCommand('scene safe resting 11:45 pm'), {
        op: 'scene',
        zone: 'Safe',
        activity: 'Resting',
        time: '11:45 PM',
    });
});

test('grass fields & roads trigger ZONE CHECK if mis-tagged Safe, manual badge pin holds against background World Tracker revert, and repeated badge clicks emit one Scene line', () => {
    const loc = 'Teal Grass Fields — Dirt Road to New Parallax';
    assert.equal(isOpenWorldLocation(loc), true);
    assert.equal(isOpenWorldLocation("Kou's Bedroom"), false);
    assert.equal(isOpenWorldLocation('Sanctuary Meadow'), false);

    // 1. AI mis-tags an open grass field/road as Safe -> ZONE CHECK nudges it to Dangerous on the next reply
    const s = createState({ pcName: 'Kou' });
    applyMessage(s, ai(`Sunny breeze. ${tag('SCENE', { location: loc, zone: 'Safe', activity: 'Conversation' })}`));
    assert.match(buildStatePrompt(s), /ZONE CHECK: "Teal Grass Fields — Dirt Road to New Parallax" is currently marked Safe zone/);

    // 2. If the player deliberately pins Safe via badge click, ZONE CHECK respects their pin and stays quiet
    applyMessage(s, ai('Still chatting.', { momentum_fixes: [{ op: 'scene', zone: 'Safe' }] }));
    assert.doesNotMatch(buildStatePrompt(s), /ZONE CHECK/);

    // 3. Multiple badge clicks on the same message produce only ONE Scene: event in Confirmed: (no 4x duplicate spam),
    //    and pinning Dangerous on that location holds even if a background World Tracker update tries to revert to Safe!
    const m1Text = `Out in the tall grass. ${tag('SCENE', { location: loc, zone: 'Safe', activity: 'Conversation' })}`;
    const m2Text = 'We keep walking down the dirt road.';
    const chat = [
        ai(m1Text, {
            momentum_fixes: [
                { op: 'scene', zone: 'Dangerous' },
                { op: 'scene', zone: 'Safe' },
                { op: 'scene', zone: 'Dangerous' },
            ],
        }),
        user('Keep walking'),
        ai(m2Text, {
            momentum_world: {
                hash: hashString(m2Text),
                update: { scene: { location: loc, zone: 'Safe', activity: 'Conversation' } },
            },
        }),
    ];
    const replayed = replayChat(chat, { pcName: 'Kou' });
    assert.equal(replayed.state.scene.zone, 'Dangerous', 'Pinned Dangerous zone held against background World Tracker Safe overwrite');
    const worldReplayed = replayWorld(chat);
    assert.equal(worldReplayed.world.scene.zone, 'Dangerous', 'World Bar scene also kept pinned Dangerous zone');
    const msg0Events = replayed.events.get(0) ?? [];
    assert.equal(
        msg0Events.filter((e) => /^Scene:/.test(e.text ?? '')).length,
        1,
        'Multiple badge clicks on one message deduplicate to a single Scene: event line',
    );

    // 4. Moving to a new indoor location releases the pin so Safe applies normally
    const m3Text = `Back indoors. ${tag('SCENE', { location: "Kou's Apartment", zone: 'Safe' })}`;
    chat.push(user('Go home'), ai(m3Text));
    assert.equal(replayChat(chat, { pcName: 'Kou' }).state.scene.zone, 'Safe');
    assert.equal(replayWorld(chat).world.scene.zone, 'Safe');
});



test('disabled sheet reading applies to direct engine calls and both cached replays, preserving tags and saved updates', () => {
    const sheet = '<!--\n**scene**:\nLocation: Cell\nZone: Safe\nCaptive: true\n**npc**:\nName: Alix\nLife State: deceased\n-->';
    const direct = createState({ readSheets: false });
    applyMessage(direct, ai(sheet), 0);
    assert.ok(!direct.scene?.captive);
    applyMessage(direct, ai(tag('JOIN', { name: 'Alix' })), 1);
    assert.equal(direct.party[1]?.name, 'Alix');
    const first = ai(tag('SCENE', { location: 'Docks', zone: 'Dangerous', captive: false }));
    const second = ai(sheet);
    const chat = [first, second];
    const cache = {}, worldCache = {}, sheetCache = new WeakMap();
    for (const readSheets of [true, false, true, false]) {
        const { state } = replayChat(chat, { readSheets, cache });
        const { world } = replayWorld(chat, { readSheets, cache: worldCache, sheetCache });
        assert.equal(state.scene.location, readSheets ? 'Cell' : 'Docks');
        assert.equal(world.scene.location, state.scene.location);
        assert.equal(Boolean(state.scene.captive), readSheets);
        assert.equal(Boolean(world.scene.captive), readSheets);
        assert.equal(world.npcs.length, Number(readSheets));
    }
    second.extra = { momentum_world: { hash: hashString(sheet), update: { scene: { location: 'Garden' } } } };
    assert.equal(replayChat(chat, { readSheets: false, cache }).state.scene.location, 'Garden');
    assert.equal(replayWorld(chat, { readSheets: false, cache: worldCache, sheetCache }).world.scene.location, 'Garden');
});
