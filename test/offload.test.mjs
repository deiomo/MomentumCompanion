import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    createState,
    applyMessage,
    replayChat,
    snapshotState,
    currentActor,
    activeEnemies,
    isNonAttackFreeform,
    getMemberLv,
    parseFixCommand,
    previewOutcome,
} from '../modules/engine/core.js';
import {
    buildStatePrompt,
    analyzeDefenseHabits,
    activeStatusCues,
    conditionCue,
} from '../modules/engine/prompt.js';
import {
    extractPresetPrompts,
    parsePlanSettings,
    buildPlanPrefill,
} from '../modules/engine/planPrefill.js';
import { resolveSelectedChoice } from '../modules/engine/choices.js';
import { hasParentheticalDirection } from '../modules/engine/text.js';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { ENCOUNTER_FLAVORS, resolveEncounterRules } from '../modules/engine/encounters.js';
import { fightPower } from '../modules/engine/rules.js';
import { checkSetup } from '../modules/setup/check.js';
import { PLAYER_GUIDE_SECTIONS, formatPlayerGuideText, renderPlayerGuideHtml } from '../modules/setup/guide.js';

const SIMPLE_PATH = new URL('../../MomentumRPG/Momentum RPG (Simple).json', import.meta.url);
const UNLIM_PATH = new URL('../../MomentumRPG/Momentum RPG Unlimited.json', import.meta.url);
const simplePreset = fs.existsSync(SIMPLE_PATH) ? JSON.parse(fs.readFileSync(SIMPLE_PATH, 'utf8')) : null;
const unlimPreset = fs.existsSync(UNLIM_PATH) ? JSON.parse(fs.readFileSync(UNLIM_PATH, 'utf8')) : null;

const tag = (name, obj) => `<!-- RPG_${name} ${JSON.stringify(obj)} -->`;

function play(opts = { pcName: 'Sol' }) {
    const state = createState(opts);
    return {
        state,
        send: (mes) => applyMessage(state, { is_user: false, mes }),
        user: (mes) => applyMessage(state, { is_user: true, mes }),
    };
}

function enableByMatchers(prompts, matchers) {
    return prompts.map((p) => {
        const trimmedName = String(p.name ?? '').trim();
        const body = String(p.content ?? '');
        return {
            ...p,
            enabled: p.enabled || matchers.some((fn) => (typeof fn === 'function' ? fn(p, trimmedName, body) : fn.test(trimmedName) || fn.test(body))),
        };
    });
}

test('1. [PLAN] LOCK pre-computes theme, narrator, pacing/rhythm, adherence, vocab, volatility, plot momentum, and beat palettes for Simple and Unlimited presets', (t) => {
    if (!simplePreset || !unlimPreset) return t.skip('MomentumRPG presets not present alongside MomentumCompanion');

    const simpleBase = extractPresetPrompts(simplePreset);
    assert.equal(buildPlanPrefill(simpleBase), null, 'returns null when user has not toggled any tone/pacing options yet');

    // Simple preset: mix two themes (Grimdark [stable] + Gritty Scoundrel [shifting] -> shifting), Wry GM lens, Snappy Light Novel length, Active Persona mode (active plot momentum)
    const simpleConfigured = enableByMatchers(
        simpleBase.map((p) => (p.identifier === '0e04db61-8e92-4153-b817-e7746e572639' ? { ...p, enabled: false } : p)),
        [
            /Grimdark \/ Soulslike/i,
            /Gritty Sword & Scoundrel/i,
            /Wry \/ Sardonic GM/i,
            /Snappy \/ Light Novel/i,
            /Active Persona/i,
        ],
    );
    const parsedSimple = parsePlanSettings(simpleConfigured, { seed: 42 });
    assert.equal(parsedSimple.mode, 'simple');
    assert.equal(parsedSimple.theme, 'grimdark + gritty scoundrel');
    assert.equal(parsedSimple.narrator, 'wry gm');
    assert.equal(parsedSimple.pacing, 'snappy light novel');
    assert.equal(parsedSimple.adherence, '');
    assert.equal(parsedSimple.vocab, '');
    assert.equal(parsedSimple.volatility, 'shifting');
    assert.equal(parsedSimple.plotMomentum, 'active');
    assert.deepEqual(parsedSimple.beats, ['bleak', 'dark', 'merciless', 'melancholic', 'cynical', 'serious', 'hostile', 'cruel']);
    assert.equal(parsedSimple.suggestedBeats.length, 3);
    for (const b of parsedSimple.suggestedBeats) assert.ok(parsedSimple.beats.includes(b));

    const simpleLine = buildPlanPrefill(simpleConfigured, { seed: 42 });
    assert.match(simpleLine, /^\[PLAN\] LOCK/);
    assert.match(simpleLine, /theme: grimdark \+ gritty scoundrel/);
    assert.match(simpleLine, /narrator: wry gm/);
    assert.match(simpleLine, /pacing: snappy light novel/);
    assert.doesNotMatch(simpleLine, /character trait adherence:|narration vocabulary level:/);
    assert.match(simpleLine, /final="[^"]+, active"/);

    // Stable theme (Cozy Tavern & Trail + Grimdark, default Roleplay mode -> responsive) switches to steady blend guidance
    const simpleStable = enableByMatchers(simpleBase, [/Grimdark \/ Soulslike/i, /Cozy Tavern & Trail/i, /Paige/i]);
    const stableParsed = parsePlanSettings(simpleStable, { seed: 5 });
    assert.equal(stableParsed.volatility, 'stable');
    assert.equal(stableParsed.plotMomentum, 'responsive');
    const stableLine = buildPlanPrefill(simpleStable, { seed: 5 });
    assert.match(stableLine, /narrator: Paige/);
    assert.match(stableLine, /Allowed beat palette \(blend steadily\): \[bleak, dark, merciless, melancholic, cozy, warm, chill, tender\]/);

    // Unlimited preset: Story & World Tones + Build-Your-Own Narrator Voice Tones + Sentence Rhythm
    const unlimBase = extractPresetPrompts(unlimPreset);
    const unlimConfigured = enableByMatchers(unlimBase, [
        (_p, name) => /^Bleak \(World\)$/i.test(name),
        (_p, name) => /^Warm \(World\)$/i.test(name),
        (_p, name) => /^Sardonic$/i.test(name),
        (_p) => _p.identifier === '66280dac-9b5a-4689-95ff-3accf2f252a7',
        /^Percussive$/i,
        (_p, _name, body) => /## rule: trait adherence — exaggerated/i.test(body),
        /Plain\/CEFR A2/i,
        /^Whiplash/i,
        /^Active \(/i,
    ]);
    const unlimLine = buildPlanPrefill(unlimConfigured, { seed: 11 });
    assert.match(unlimLine, /narrator voice: sardonic, warm/);
    assert.match(unlimLine, /sentence rhythm: percussive/);
    assert.match(unlimLine, /character trait adherence: exaggerated/);
    assert.match(unlimLine, /narration vocabulary level: cefr a2/);
    assert.match(unlimLine, /Allowed beat tags: \[bleak, warm\]/);

    // Injected during story turns, omitted during combat or when Scene Plan is disabled
    const { state, send } = play();
    const storyPrompt = buildStatePrompt(state, { presetPrompts: simpleConfigured, messageIndex: 42 });
    assert.match(storyPrompt, /\[PLAN\] LOCK.*theme: grimdark \+ gritty scoundrel/);

    const planOff = simpleConfigured.map((p) =>
        p.identifier === '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5' ? { ...p, enabled: false } : p,
    );
    assert.equal(buildPlanPrefill(planOff, { seed: 42 }), null);

    send(tag('ENCOUNTER', { enemies: ['Bandit'] }));
    const combatPrompt = buildStatePrompt(state, { presetPrompts: simpleConfigured, messageIndex: 43 });
    assert.doesNotMatch(combatPrompt, /\[PLAN\] LOCK/);
});

test('2. Active-only status cues, compact status cheat-sheet, synonym normalization, SKILL status auto-inference, and status_ref trimming work together', (t) => {
    const { state: s, send, user } = play();
    send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Warden', guarded: true }] }));
    user('[DEFEND]');

    // Only GUARDED is on the field -> only GUARDED cue is emitted
    const prompt1 = buildStatePrompt(s);
    assert.match(prompt1, /Active status cues: Warden: GUARDED/);
    assert.doesNotMatch(activeStatusCues(s), /POISONED|RIPOSTE|CONCEALED/);
    assert.match(prompt1, /Party buffs: .*RIPOSTE.*CONCEALED/);
    assert.match(prompt1, /Party debuffs: .*POISONED/);
    assert.match(prompt1, /Class pattern \(MINI-BOSS\): multi-part or pressured attacks/);
    assert.doesNotMatch(prompt1, /Class pattern \(NORMAL BATTLE\)/);

    // Clear GUARDED -> zero Active status cues line
    s.combat.enemies[0].statuses = {};
    assert.equal(activeStatusCues(s), null);
    assert.doesNotMatch(buildStatePrompt(s), /Active status cues:/);

    // Apply FOCUSED to Sol and ENRAGED to Warden -> both appear concisely
    s.party[0].statuses.FOCUSED = 2;
    s.combat.enemies[0].statuses.ENRAGED = 2;
    const cue = activeStatusCues(s);
    assert.match(cue, /Sol: FOCUSED \(widened defense timing/);
    assert.match(cue, /Warden: ENRAGED \(enraged/);

    // Small-model synonym normalization on RPG_STATUS (e.g. during a creative defense counter)
    const syn = play();
    syn.send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Warden', guarded: true }] }));
    syn.send(
        tag('STATUS', { target: 'Warden', status: 'acid', turns: 2 }) +
            tag('STATUS', { target: 'Warden', status: 'tripped', turns: 1 }) +
            tag('STATUS', { target: 'Warden', status: 'on_fire', turns: 2 }) +
            tag('STATUS', { target: 'Sol', status: 'cracked', turns: 1 }),
    );
    assert.equal(syn.state.combat.enemies[0].statuses.CORRODED, 2, '"acid" maps to enemy CORRODED');
    assert.equal(syn.state.combat.enemies[0].statuses.GUARDED, undefined, 'CORRODED shatters GUARDED');
    assert.equal(syn.state.combat.enemies[0].statuses['OFF-BALANCE'], 1, '"tripped" maps to enemy OFF-BALANCE');
    assert.equal(syn.state.combat.enemies[0].statuses.BURNING, 2, '"on_fire" maps to BURNING');
    assert.equal(syn.state.party[0].statuses.SUNDERED, 1, '"cracked" maps to party SUNDERED');

    // Small-model SKILL status auto-inference when "status" / "buff" sub-field is omitted or uses a synonym
    const sk = play();
    sk.send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: ['Knight'] }));
    sk.state.party[0].momentum = 75;
    sk.user('[SKILL Quick → Knight] Throw pocket sand into his eyes');
    sk.send(tag('SKILL', { actor: 'Sol', name: 'Pocket Sand', effect: 'status', targets: ['Knight'], verdict: 'clean' }) + ' ' + tag('ATTACK', { attacker: 'Knight', target: 'Sol', name: 'Swing' }));
    assert.equal(sk.state.combat.enemies[0].statuses.BLINDED, 1, 'inferred BLINDED from skill description when "status" field was omitted');

    sk.user('duck');
    sk.send(tag('DEFEND', { results: [{ attacker: 'Knight', target: 'Sol', verdict: 'clean', move: 'duck' }] }));
    sk.user('[SKILL Quick → Sol] Vanish into the shadows');
    sk.send(tag('SKILL', { actor: 'Sol', name: 'Shadow Cloak', effect: 'buff', targets: ['Sol'], verdict: 'clean' }) + ' ' + tag('ATTACK', { attacker: 'Knight', target: 'Sol', name: 'Swing' }));
    assert.equal(sk.state.party[0].statuses.CONCEALED, 1, 'inferred CONCEALED buff when "buff" field was omitted');

    // Explicit FEAR on MINI-BOSS still properly fizzles
    sk.user('duck');
    sk.send(tag('DEFEND', { results: [{ attacker: 'Knight', target: 'Sol', verdict: 'clean', move: 'duck' }] }));
    sk.state.party[0].momentum = 25;
    sk.user('[SKILL Quick → Knight] Terrifying roar');
    const fizzEv = sk.send(tag('SKILL', { actor: 'Sol', name: 'Roar', effect: 'status', status: 'FEAR', targets: ['Knight'], verdict: 'clean' }));
    assert.equal(sk.state.combat.enemies[0].statuses.FEAR, undefined);
    assert.ok(fizzEv.some((e) => /Skill fizzled/.test(e.text)));

    if (!simplePreset) return t.skip('MomentumRPG preset not present');
    const byId = new Map(simplePreset.prompts.map((p) => [p.identifier, p]));
    const statusContent = byId.get('momentum-statuses').content;
    const defenseContent = byId.get('momentum-defense').content;

    const fullPhases = rulePhases(s, '[DEFEND]', { trimStatusRef: false });
    const trimmedPhases = rulePhases(s, '[DEFEND]', { trimStatusRef: true });

    const fullText = gateText(statusContent + '\n' + defenseContent, fullPhases);
    const trimmedText = gateText(statusContent + '\n' + defenseContent, trimmedPhases);

    assert.match(fullText, /\*\*enemy statuses\*\*:/);
    assert.match(fullText, /## Rule: attack patterns & habits/);
    assert.match(trimmedText, /## Rule: status effects/);
    assert.match(trimmedText, /`OFF-BALANCE` \(tripped/);
    assert.match(trimmedText, /`CORRODED` \(armor cracked/);
    assert.match(trimmedText, /`RIPOSTE` \(clean→counter\)/);
    assert.match(trimmedText, /## Rule: enemy attacks/);
    assert.doesNotMatch(trimmedText, /\*\*enemy statuses\*\*:/);
    assert.doesNotMatch(trimmedText, /## Rule: attack patterns & habits/);
    assert.ok(fullText.length - trimmedText.length > 2400, `expected >2400 chars saved, got ${fullText.length - trimmedText.length}`);
});

test('3. JS defense habit detector replaces raw JSON arrays and emits explicit Habit check verdicts', () => {
    const { state: s, send, user } = play();
    send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: ['Duelist'] }));

    // Round 1: Sol dodges left
    user('[DEFEND]');
    send(tag('ATTACK', { attacker: 'Duelist', target: 'Sol', name: 'Thrust' }));
    user('sidestep left');
    send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Sol', verdict: 'clean', move: 'sidestep left', varied: true }] }));

    // Attack-turn summary uses plain English with quoted moves (no raw JSON array)
    user('[DEFEND]');
    const attackPrompt = buildStatePrompt(s);
    assert.match(attackPrompt, /Recent defenses: Sol \(dodge: "sidestep left"\)\./);
    assert.doesNotMatch(attackPrompt, /\[\{"round":/);

    // Round 2 defense: exact / near-identical move -> REPEATED tactic verdict
    send(tag('ATTACK', { attacker: 'Duelist', target: 'Sol', name: 'Lunge' }));
    const repeatPrompt = buildStatePrompt(s, { playerMessage: 'I sidestep left again!' });
    assert.match(repeatPrompt, /Habit check: REPEATED tactic matching "sidestep left" \(round 1\) — engine applies one downgrade, return the physical verdict and set "varied":false\./);

    // Rewording the same physical direction/move ("I throw myself off toward my left side to evade") is ALSO caught as a disguised repeat!
    const disguisedLeft = buildStatePrompt(s, { playerMessage: 'I throw myself off toward my left side to evade' });
    assert.match(
        disguisedLeft,
        /Habit check: REPEATED tactic matching "sidestep left" \(round 1, same move\/direction disguised in new wording\) — engine applies one downgrade/,
    );

    // Record a second dodge in Round 2, then try a 3rd dodge in Round 3 -> recycled dodge habit penalized!
    user('roll aside');
    send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Sol', verdict: 'glancing', move: 'roll aside', varied: false }] }));
    user('[DEFEND]');
    send(tag('ATTACK', { attacker: 'Duelist', target: 'Sol', name: 'Overhead Cleave' }));

    const familyRepeat = analyzeDefenseHabits(s.combat, { targetNames: ['Sol'], playerMessage: 'I weave and evade away from the blade', isDefense: true });
    assert.match(familyRepeat, /Habit check: recycled dodge habit \(2 of last 2 defenses\) — flag "predictable":true only for a genuinely repeated tell/);

    // Switching to an environmental counter or shield block -> fresh approach eligible for varied:true
    const freshPrompt = buildStatePrompt(s, { playerMessage: 'I kick the brazier into his shins to trip his lunge' });
    assert.match(freshPrompt, /Habit check: fresh approach vs prior defenses — eligible for "varied":true if effective\./);

    // Engine also auto-downgrades reworded non-cover dodges when the AI normalizes both to the same move ("dive left")
    const rewordedDodge = play({ pcName: 'Sol' });
    rewordedDodge.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Duelist'] }));
    rewordedDodge.user('[SKIP]');
    rewordedDodge.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Duelist', target: 'Sol', name: 'Slash' }));
    rewordedDodge.user('I dive to the left');
    rewordedDodge.send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Sol', verdict: 'clean', move: 'dive left', varied: true }] }));
    assert.equal(rewordedDodge.state.party[0].hp, 20);
    rewordedDodge.user('[SKIP]');
    rewordedDodge.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Duelist', target: 'Sol', name: 'Slash' }));
    rewordedDodge.user('I leap off toward my left side');
    rewordedDodge.send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Sol', verdict: 'clean', move: 'dive left', varied: false }] }));
    assert.ok(rewordedDodge.state.party[0].hp < 20, 'reworded "dive left" was tightened from clean to glancing');

    // Firefight realism: 3 consecutive rounds of taking cover against un-flanked gunfire keep full "clean" (0 dmg)
    // even when the AI summarizes every RPG_DEFEND row with the identical short label "move":"duck behind cover"!
    const gunfight = play({ pcName: 'Aiko' });
    gunfight.send(
        tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Rifleman'] }) +
            tag('ENV', { objects: ['Overturned desk', 'Concrete half-wall', 'Steel pillar'], factors: ['Corridor'] }),
    );
    let roundIdx = 0;
    for (const coverText of [
        'I dive behind the overturned desk as his rifle snaps up',
        'I drop flat behind the concrete half-wall to stay out of the burst',
        'I shift behind the steel pillar and tuck my shoulders in',
    ]) {
        roundIdx++;
        gunfight.user('[SKIP]');
        gunfight.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Rifleman', target: 'Aiko', name: 'Rifle Burst' }));
        gunfight.user(coverText);
        const defPrompt = buildStatePrompt(gunfight.state, { playerMessage: coverText });
        assert.doesNotMatch(defPrompt, /Habit check: REPEATED tactic/, `distinct cover "${coverText}" must not be flagged REPEATED`);
        if (roundIdx === 3) {
            assert.match(defPrompt, /Habit check: realistic cover in firefight.*DO NOT penalize logical hard cover/);
        }
        gunfight.send(
            tag('DEFEND', {
                results: [{ attacker: 'Rifleman', target: 'Aiko', verdict: 'clean', move: 'duck behind cover', varied: false }],
            }),
        );
        assert.equal(gunfight.state.party[0].hp, 20, 'colliding AI move summary "duck behind cover" never downgraded clean cover defense');
    }

    // Once the Rifleman counters cover with a Frag Grenade (or literal copy-paste), repeating static cover IS tightened!
    gunfight.user('[SKIP]');
    gunfight.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Rifleman', target: 'Aiko', name: 'Frag Grenade' }));
    gunfight.user('I stay tucked behind the steel pillar');
    const nadePrompt = buildStatePrompt(gunfight.state, { playerMessage: 'I stay tucked behind the steel pillar' });
    assert.match(nadePrompt, /Habit check: REPEATED tactic matching "duck behind cover \(Steel pillar\)"/, 'explosive/flank removes the firefight static-cover exemption');
    gunfight.send(tag('DEFEND', { results: [{ attacker: 'Rifleman', target: 'Aiko', verdict: 'clean', move: 'duck behind cover', varied: false }] }));
    assert.ok(gunfight.state.party[0].hp < 20, 'static cover against a Frag Grenade lost exemption and tightened');
});

test('4. Bare choice number expansion and parenthetical Director override detection & gating work in code', (t) => {
    const lastAi = [
        'The iron gate stands ajar above the flooded vault.',
        '',
        '1. Pry the rusted lever on the wall.',
        '2. Slip quietly down the spiral stairs.',
        '3. Call out into the dark chamber.',
        '4. Inspect the fresh bootprints in the mud.',
        '5. Retreat back to the courtyard.',
    ].join('\n');

    const picked = resolveSelectedChoice('3', lastAi);
    assert.deepEqual(picked, {
        number: 3,
        text: 'Call out into the dark chamber.',
        unchosen: [1, 2, 4, 5],
        total: 5,
    });
    assert.equal(resolveSelectedChoice('#2.', lastAi)?.number, 2);
    assert.equal(resolveSelectedChoice('[5]', lastAi)?.text, 'Retreat back to the courtyard.');
    assert.equal(resolveSelectedChoice('9', lastAi), null);
    assert.equal(resolveSelectedChoice('3 gold coins please', lastAi), null);

    // Parenthetical stage direction detection ignores empty parens and (OOC: ...)
    assert.equal(hasParentheticalDirection('I draw my cloak tighter.'), false);
    assert.equal(hasParentheticalDirection('(OOC: what level am I?)'), false);
    assert.equal(hasParentheticalDirection('(Skip ahead to nightfall at the inn)'), true);
    assert.equal(hasParentheticalDirection('I nod slowly. (Have Mira interrupt with urgent news)'), true);

    const s = createState({ pcName: 'Sol' });
    const prompt = buildStatePrompt(s, {
        playerMessage: '2',
        lastAiMessage: lastAi,
    });
    assert.match(prompt, /Chosen action \(#2\): "Slip quietly down the spiral stairs\." — enact ONLY this choice \(options 1, 3, 4, 5 were NOT chosen\)\./);
    assert.doesNotMatch(prompt, /Director override:/);

    const dirPrompt = buildStatePrompt(s, {
        playerMessage: '(Cut to the guildhall the next morning)',
        lastAiMessage: lastAi,
    });
    assert.match(dirPrompt, /Director override: execute the parenthetical \(\.\.\.\) stage direction/);

    // Rule gating with trimDirector: true skips 80f88f02 unless parentheses are present
    const noDirPhases = rulePhases(s, 'I walk down the road.', { trimDirector: true });
    const withDirPhases = rulePhases(s, '(Time-skip to dawn)', { trimDirector: true });
    assert.equal(noDirPhases.has('director'), false);
    assert.equal(withDirPhases.has('director'), true);

    if (!simplePreset) return t.skip('MomentumRPG preset not present');
    const dirRule = simplePreset.prompts.find((p) => p.identifier === '80f88f02-c8b7-484a-b5de-bd053e5fd389').content;
    assert.equal(gateText(dirRule, noDirPhases).trim(), '');
    assert.match(gateText(dirRule, withDirPhases), /## rule: parenthetical director override/);
});

test('5. Nemesis ledger persists surviving named foes across battles & chat carry-over, rolls deterministic encounter flavors, and gates 1-in-6 ecchi phase', (t) => {
    const { state: s, send, user } = play();

    // Fight 1: Named foe "Vane the Red" yields (recorded in state.nemeses); generic "Bandit 1" ignored
    send(tag('ENCOUNTER', { enemies: ['Vane the Red', 'Bandit 1'] }));
    s.combat.enemies[0].hp = 2;
    s.combat.enemies[1].hp = 1;
    user('[FIGHT → Bandit 1]');
    send(tag('FIGHT', { actor: 'Sol', target: 'Bandit 1', verdict: 'hit', lethal: true }) + ' ' + tag('ATTACK', { attacker: 'Vane the Red', target: 'Sol', name: 'Cut' }));
    user('parry');
    send(tag('DEFEND', { results: [{ attacker: 'Vane the Red', target: 'Sol', verdict: 'clean', move: 'parry' }] }));
    user('[DEMAND SURRENDER → Vane the Red]');
    send(tag('SURRENDER', { enemy: 'Vane the Red', verdict: 'yields' }));

    assert.equal(s.nemeses?.length, 1);
    assert.equal(s.nemeses[0].name, 'Vane the Red');
    assert.equal(s.nemeses[0].outcome, 'yielded');
    assert.equal(s.nemeses[0].count, 1);

    // Snapshot & carry into a new chat preserves nemeses
    const snap = snapshotState(s);
    assert.equal(snap.nemeses?.length, 1);

    // Replay a chat with 100% encounter chance until deterministic nemesis return & flavor fire
    const rules = resolveEncounterRules({ mode: 'custom', chance: 100, cooldown: 0, anywhere: true }, { enabled: false });
    let sawNemesis = false;
    let sawFlavor = false;
    for (let i = 0; i < 30; i++) {
        const chat = [
            { is_user: false, mes: 'The road stretches ahead.' },
            { is_user: true, mes: `Walk along milepost ${i}` },
        ];
        const { state: replayed } = replayChat(chat, { pcName: 'Sol', carry: snap, encounters: rules });
        const pending = replayed.encounter?.pending;
        if (pending?.flavor && ENCOUNTER_FLAVORS.some((f) => f.text === pending.flavor)) sawFlavor = true;
        if (pending?.nemesis?.name === 'Vane the Red') {
            sawNemesis = true;
            const p = buildStatePrompt(replayed, { encounter: { zone: 'Dangerous' } });
            assert.match(p, /NEMESIS RETURN: feature returning rival "Vane the Red" \(previously yielded/);
        }
    }
    assert.equal(sawFlavor, true, 'expected deterministic SFW encounter flavor');
    assert.equal(sawNemesis, true, 'expected ~20% Nemesis return across 30 deterministic seeds');

    // Killing Vane in a rematch removes Vane from state.nemeses
    user('Continue');
    send(tag('ENCOUNTER', { enemies: ['Vane the Red'] }));
    s.combat.enemies[0].hp = 1;
    user('[FIGHT → Vane the Red]');
    send(tag('FIGHT', { actor: 'Sol', target: 'Vane the Red', verdict: 'critical', lethal: true }));
    assert.equal(s.nemeses, undefined);

    // Deterministic 1-in-6 ecchi phase gating (never active in combat)
    let ecchiHits = 0;
    for (let idx = 0; idx < 120; idx++) {
        if (rulePhases(s, 'Look around', { trimDirector: true, messageIndex: idx }).has('ecchi')) ecchiHits++;
    }
    assert.ok(ecchiHits >= 10 && ecchiHits <= 35, `expected ~1/6 ecchi rate over 120 turns, got ${ecchiHits}`);

    send(tag('ENCOUNTER', { enemies: ['Slime'] }));
    for (let idx = 0; idx < 30; idx++) {
        assert.equal(rulePhases(s, '[FIGHT]', { trimDirector: true, messageIndex: idx }).has('ecchi'), false);
    }

    if (!simplePreset) return t.skip('MomentumRPG preset not present');
    const ecchiPrompt = simplePreset.prompts.find((p) => p.identifier === 'fdceef22-a740-4a74-baac-22fd0c81ac2a').content;
    assert.doesNotMatch(ecchiPrompt, /\{\{random::/);
    assert.match(ecchiPrompt, /<!-- Momentum rules: ecchi -->/);
});

test('6. Automatic physical Condition cues and lightweight RPG_SCENE (MOM_SCENE) delta tracker + Safe zone encounter suppression', () => {
    const { state: s, send } = play({ pcName: 'Sol', baseMaxHp: 20 });
    assert.equal(conditionCue(s), null, 'healthy uninjured party emits no Condition clutter');

    // Battered (<=65% HP), badly hurt (<=35% HP), lingering wound, and torn clothing
    s.party[0].hp = 12; // 60%
    assert.match(conditionCue(s), /Sol is battered/);

    s.party[0].hp = 6; // 30%
    s.party[0].wounded = true;
    s.party[0].clothing = 'torn leather tunic';
    const severe = conditionCue(s);
    assert.match(severe, /Sol is badly hurt and carrying a lingering EXHAUSTED wound and compromised outfit \(torn leather tunic\)/);
    assert.match(buildStatePrompt(s), /Condition: Sol is badly hurt/);

    // Delta RPG_SCENE updates merge fields incrementally, normalize Safe/Dangerous zone, and persist across snapshot/carry
    send('We reach the inn.\n' + tag('SCENE', { location: 'The Brass Lantern', time: 'Midnight', weather: 'Heavy rain', zone: 'safe' }));
    assert.deepEqual(s.scene, {
        location: 'The Brass Lantern',
        time: 'Midnight',
        weather: 'Heavy rain',
        zone: 'Safe',
    });

    // Delta update changes only time + zone, keeping location & weather
    send('At dawn we step outside the walls.\n<!-- MOM_SCENE {"time":"Dawn","zone":"Dangerous"} -->');
    assert.deepEqual(s.scene, {
        location: 'The Brass Lantern',
        time: 'Dawn',
        weather: 'Heavy rain',
        zone: 'Dangerous',
    });
    assert.match(buildStatePrompt(s), /Scene: The Brass Lantern · Dawn · Heavy rain · Dangerous zone/);
    assert.match(buildStatePrompt(s, { tagPrefix: 'MOM_' }), /MOM_SCENE/);

    // Safe zone in state.scene suppresses normal random encounters even when World Trackers are off
    const encRules = resolveEncounterRules({ mode: 'custom', chance: 100, cooldown: 0, anywhere: false }, { enabled: false });
    const safeChat = [
        { is_user: false, mes: 'Welcome home. ' + tag('SCENE', { location: 'Sanctuary', zone: 'Safe' }) },
        { is_user: true, mes: 'Rest by the hearth' },
    ];
    const { state: safeReplayed } = replayChat(safeChat, { pcName: 'Sol', encounters: encRules });
    assert.ok(safeReplayed.encounter?.pending, 'roll occurred');
    const safePrompt = buildStatePrompt(safeReplayed, { encounter: {} });
    assert.doesNotMatch(safePrompt, /RANDOM ENCOUNTER:/, 'Safe zone from RPG_SCENE suppresses random encounter prompt');

    // Dangerous zone allows the encounter prompt through
    const dangerChat = [
        { is_user: false, mes: 'Into the mire. ' + tag('SCENE', { location: 'Black Fen', zone: 'Dangerous' }) },
        { is_user: true, mes: 'Wade deeper' },
    ];
    const { state: dangerReplayed } = replayChat(dangerChat, { pcName: 'Sol', encounters: encRules });
    const dangerPrompt = buildStatePrompt(dangerReplayed, { encounter: {} });
    assert.match(dangerPrompt, /RANDOM ENCOUNTER:/);

    // Snapshot & carry preserves state.scene
    const carried = replayChat([{ is_user: false, mes: 'New chapter.' }], {
        pcName: 'Sol',
        carry: snapshotState(s),
    }).state;
    assert.deepEqual(carried.scene, s.scene);

    // Sheets phase suppression (sheets: false) hides the 3 bulky inline tracker sheet prompts
    const noSheetPhases = rulePhases(s, 'Look around', { sheets: false, trimDirector: true });
    assert.equal(noSheetPhases.has('sheets'), false);
});

test('7. Setup check reminds Simple users to pick a Campaign Theme & Narrator and Unlimited users to pick Story/World Tones & Narrator Personality', (t) => {
    if (!simplePreset || !unlimPreset) return t.skip('MomentumRPG presets not present alongside MomentumCompanion');
    const settings = { enabled: true, engine: { enabled: true } };

    // Simple: nothing turned on -> offers optional Campaign Theme and Narrator choices
    const simpleBase = extractPresetPrompts(simplePreset);
    const simpleEmpty = checkSetup({ settings, mainApi: 'openai', presetName: 'Momentum RPG (Simple)', prompts: simpleBase });
    assert.deepEqual(simpleEmpty.filter(r => r.level === 'warn'), []);
    const simpleEmptySuggestions = simpleEmpty.filter(r => r.section === 'style' && r.level === 'info').map((r) => r.text);
    assert.equal(simpleEmptySuggestions.length, 2);
    assert.ok(simpleEmptySuggestions.some((w) => /No Campaign Theme is turned on/i.test(w)));
    assert.ok(simpleEmptySuggestions.some((w) => /No Narrator Lens or Premade Narrator is turned on/i.test(w)));

    // Simple: 1 Campaign Theme + 1 Narrator Lens -> zero warnings and OK lines
    const simpleReady = enableByMatchers(simpleBase, [/Classic JRPG/i, /Warm \/ Empathetic Storyteller/i]);
    const simpleOk = checkSetup({ settings, mainApi: 'openai', presetName: 'Momentum RPG (Simple)', prompts: simpleReady });
    assert.deepEqual(simpleOk.filter((r) => r.level === 'warn'), []);
    assert.ok(simpleOk.some((r) => r.level === 'ok' && /Campaign Theme:.*Classic JRPG/i.test(r.text)));
    assert.ok(simpleOk.some((r) => r.level === 'ok' && /Narrator:.*Warm/i.test(r.text)));

    // Unlimited: nothing turned on -> offers optional Story & World Tones and Narrator Personality
    const unlimBase = extractPresetPrompts(unlimPreset);
    const unlimEmpty = checkSetup({ settings, mainApi: 'openai', presetName: 'Momentum RPG Unlimited', prompts: unlimBase });
    assert.deepEqual(unlimEmpty.filter(r => r.level === 'warn'), []);
    const unlimEmptySuggestions = unlimEmpty.filter(r => r.section === 'style' && r.level === 'info').map((r) => r.text);
    assert.equal(unlimEmptySuggestions.length, 2);
    assert.ok(unlimEmptySuggestions.some((w) => /No Story & World Tones are turned on/i.test(w)));
    assert.ok(unlimEmptySuggestions.some((w) => /No Narrator Personality is turned on/i.test(w)));

    // Unlimited: Story & World Tone + Build-Your-Own Narrator tags -> zero warnings
    const unlimReady = enableByMatchers(unlimBase, [
        (_p, name) => /^Bleak \(World\)$/i.test(name),
        (_p, name) => /^Sardonic$/i.test(name),
    ]);
    const unlimOk = checkSetup({ settings, mainApi: 'openai', presetName: 'Momentum RPG Unlimited', prompts: unlimReady });
    assert.deepEqual(unlimOk.filter((r) => r.level === 'warn'), []);
    assert.ok(unlimOk.some((r) => r.level === 'ok' && /Story & World Tones:.*Bleak/i.test(r.text)));
    assert.ok(unlimOk.some((r) => r.level === 'ok' && /Narrator Personality:.*Sardonic/i.test(r.text)));

    // Unlimited: mixing Premade Narrator + Build-Your-Own Narrator tags warns
    const unlimMixedNarrator = enableByMatchers(unlimReady, [/Paige/i]);
    const unlimMixWarns = checkSetup({ settings, mainApi: 'openai', prompts: unlimMixedNarrator }).filter((r) => r.level === 'warn');
    assert.equal(unlimMixWarns.length, 1);
    assert.match(unlimMixWarns[0].text, /Both a Premade Narrator.*and custom Narrator Personality tags/i);
});

test('7b. Simple preset setup check provides interactive buttons to select PoV, Narrative Mode, Response Length, Tense, Campaign Theme, and Narrator', (t) => {
    if (!simplePreset) return t.skip('MomentumRPG (Simple) preset not present alongside MomentumCompanion');
    const settings = { enabled: true, engine: { enabled: true } };
    let prompts = extractPresetPrompts(simplePreset).map((p) => ({ ...p }));

    const run = () => checkSetup({ settings, mainApi: 'openai', presetName: 'Momentum RPG (Simple)', prompts });
    const clickButton = (rowMatcher, buttonMatcher) => {
        const res = run();
        const row = res.find((r) => rowMatcher.test(r.text));
        assert.ok(row && Array.isArray(row.fixes) && row.fixes.length > 0, `Expected setup row with buttons matching ${rowMatcher}`);
        const fix = row.fixes.find((f) => buttonMatcher.test(f.label));
        assert.ok(fix?.prompts || fix?.setting, `Expected button matching ${buttonMatcher} in [${row.fixes.map((f) => f.label).join(', ')}]`);
        if (fix.prompts) {
            prompts = prompts.map((p) =>
                Object.hasOwn(fix.prompts, p.identifier) ? { ...p, enabled: Boolean(fix.prompts[p.identifier]) } : p,
            );
        }
        if (fix.setting) {
            const [group, key] = fix.setting.split('.');
            settings[group] = { ...(settings[group] ?? {}), [key]: fix.value };
        }
        return run();
    };

    // Initial state exposes buttons for Campaign Theme, Narrator, Narrative Mode (Roleplay active), Response Length, PoV, and Tense
    const initial = run();
    const initMode = initial.find((r) => /^Narrative Mode:/i.test(r.text));
    const initLen = initial.find((r) => /^Response Length:/i.test(r.text));
    const initPov = initial.find((r) => /^PoV:/i.test(r.text));
    const initTense = initial.find((r) => /^Tense:/i.test(r.text));
    assert.ok(initMode?.fixes?.some((f) => /Roleplay/i.test(f.label) && f.active));
    assert.ok(initLen?.fixes?.some((f) => /Default/i.test(f.label) && f.active));
    assert.ok(initPov?.fixes?.some((f) => /Card default/i.test(f.label) && f.active));
    assert.ok(initTense?.fixes?.some((f) => /Card default/i.test(f.label) && f.active));

    // Pick Campaign Theme (mix 2) and Narrator via setup buttons -> 0 warnings
    clickButton(/No Campaign Theme/i, /Classic JRPG/i);
    clickButton(/^Campaign Theme:/i, /Cozy/i);
    let after = clickButton(/No Narrator Lens/i, /Warm/i);
    assert.deepEqual(after.filter((r) => r.level === 'warn'), []);
    assert.ok(after.some((r) => /^Campaign Theme:.*Classic JRPG.*\+.*Cozy/i.test(r.text)));

    // Switch Narrative Mode: Roleplay -> Active Persona -> Vessel & Soul (mutually exclusive)
    after = clickButton(/^Narrative Mode:/i, /Active Persona/i);
    assert.ok(after.some((r) => /^Narrative Mode:.*Active Persona/i.test(r.text)));
    after = clickButton(/^Narrative Mode:/i, /Vessel & Soul/i);
    const modeRow = after.find((r) => /^Narrative Mode:.*Vessel & Soul/i.test(r.text));
    assert.ok(modeRow);
    assert.equal(modeRow.fixes.filter((f) => f.active).length, 1);
    assert.match(modeRow.fixes.find((f) => f.active).label, /Vessel & Soul/i);

    // Select Response Length -> Balanced RPG, then Snappy, then back to Default (off)
    after = clickButton(/^Response Length:/i, /Balanced RPG/i);
    assert.ok(after.some((r) => /^Response Length:.*Balanced RPG/i.test(r.text)));
    after = clickButton(/^Response Length:/i, /Snappy/i);
    assert.ok(after.some((r) => /^Response Length:.*Snappy/i.test(r.text)));
    after = clickButton(/^Response Length:/i, /Default/i);
    assert.ok(after.some((r) => /^Response Length: Default/i.test(r.text)));

    // Select PoV -> 3rd Person -> 1st Person -> Shifting 3rd POV
    after = clickButton(/^PoV:/i, /3rd Person$/i);
    assert.ok(after.some((r) => /^PoV: 3rd Person\./i.test(r.text)));
    after = clickButton(/^PoV:/i, /1st Person/i);
    assert.ok(after.some((r) => /^PoV: 1st Person\./i.test(r.text)));
    after = clickButton(/^PoV:/i, /Shifting 3rd POV/i);
    assert.ok(after.some((r) => /^PoV: Shifting 3rd POV/i.test(r.text)));

    // Select Tense -> Past-Tense -> Present-Tense
    after = clickButton(/^Tense:/i, /Past-Tense/i);
    assert.ok(after.some((r) => /^Tense: Past-Tense\./i.test(r.text)));
    after = clickButton(/^Tense:/i, /Present-Tense/i);
    assert.ok(after.some((r) => /^Tense: Present-Tense\./i.test(r.text)));
    assert.deepEqual(after.filter((r) => r.level === 'warn'), []);

    // Style rows carry section='style' grouping metadata, and large pickers (Theme & Narrator) mark collapsible=true
    const styleRows = after.filter((r) => r.section === 'style');
    assert.deepEqual(
        styleRows.map((r) => r.key),
        ['theme', 'narrator', 'mode', 'length', 'pov', 'tense', 'battleLength', 'storyChoices'],
    );
    assert.equal(styleRows.find((r) => r.key === 'theme')?.collapsible, true);
    assert.equal(styleRows.find((r) => r.key === 'narrator')?.collapsible, true);
    assert.equal(Boolean(styleRows.find((r) => r.key === 'pov')?.collapsible), false);

    // Toggle CYOA Story Choices Off -> disables both engine.storyChoices and momentum-choices prompt, gates out 5-choice rules, and suppresses CYOA in engine prompt
    assert.ok(after.some((r) => /^CYOA Story Choices: On/i.test(r.text)));
    after = clickButton(/^CYOA Story Choices:/i, /Off \(no CYOA\)/i);
    assert.ok(after.some((r) => /^CYOA Story Choices: Off/i.test(r.text)));
    assert.equal(settings.engine.storyChoices, false);
    assert.equal(prompts.find((p) => p.identifier === 'momentum-choices')?.enabled, false);
    const storySt = createState({ pcName: 'Sol' });
    const noCyoaPhases = rulePhases(storySt, 'Look around', { choices: false });
    assert.equal(noCyoaPhases.has('choices'), false);
    const choicesPromptContent = prompts.find((p) => p.identifier === 'momentum-choices')?.content ?? '';
    const replyStructContent = prompts.find((p) => p.identifier === 'momentum-reply-struct')?.content ?? '';
    assert.equal(gateText(choicesPromptContent, noCyoaPhases).trim(), '');
    assert.doesNotMatch(gateText(replyStructContent, noCyoaPhases), /5 numbered choices/i);
    assert.match(buildStatePrompt(storySt, { storyChoices: false }), /CYOA story choices disabled:/);
    storySt.aftermath = { outcome: 'victory', recap: { yielded: [], defeated: ['Bandit'], killed: [] } };
    assert.doesNotMatch(buildStatePrompt(storySt, { storyChoices: false }), /and story choices/);
    after = clickButton(/^CYOA Story Choices:/i, /On \(5 choices\)/i);
    assert.ok(after.some((r) => /^CYOA Story Choices: On/i.test(r.text)));
    assert.equal(settings.engine.storyChoices, true);
    assert.equal(prompts.find((p) => p.identifier === 'momentum-choices')?.enabled, true);

    // Select Battle Response Length on Simple -> Long (+ Dense density combined, no separate Battle Paragraph Density row) -> Match story
    assert.equal(after.some((r) => /^Battle Paragraph Density:/i.test(r.text)), false, 'Simple combines density into Battle Response Length');
    after = clickButton(/^Battle Response Length:/i, /^Long \(4–12\+ ¶\)$/i);
    assert.ok(after.some((r) => /^Battle Response Length: Long \(4–12\+ ¶\) \+ Dense density\./i.test(r.text)));
    assert.equal(settings.engine.battleLength, 'long');
    after = clickButton(/^Battle Response Length:/i, /^Match story$/i);
    assert.ok(after.some((r) => /^Battle Response Length: Match story\./i.test(r.text)));
    assert.equal(settings.engine.battleLength, 'match');

    // On Unlimited preset, checkSetup exposes a dedicated Battle Paragraph Density row with 1-click WBU density buttons
    const unlimRows = checkSetup({
        settings: { enabled: true, engine: { enabled: true, battleLength: 'medium', battleDensity: 'dense' } },
        mainApi: 'openai',
        presetName: 'Momentum RPG Unlimited',
        prompts: unlimPreset ? extractPresetPrompts(unlimPreset) : [],
    });
    const unlimDenRow = unlimRows.find((r) => /^Battle Paragraph Density: Dense \(8\+\)\./i.test(r.text));
    assert.ok(unlimDenRow, 'Unlimited setup check shows dedicated Battle Paragraph Density row');
    assert.ok(unlimDenRow.fixes.some((f) => f.label === 'Dense (8+)' && f.active));

    // Conflict recovery: if two Tenses are enabled at once, the warning row offers 1-click fix buttons
    prompts = prompts.map((p) =>
        p.identifier === '75496cc1-24a3-417d-a5dd-876d3468762a' ? { ...p, enabled: true } : p,
    );
    assert.equal(run().filter((r) => r.level === 'warn').length, 1);
    after = clickButton(/Choose one writing option/i, /Past-Tense/i);
    assert.deepEqual(after.filter((r) => r.level === 'warn'), []);
    assert.ok(after.some((r) => /^Tense: Past-Tense\./i.test(r.text)));
});

test('8. [TALK] button command & freeform recruitment/dialogue turns do not trigger automatic PC attacks, and RPG_JOIN / join headings immediately add companions to the battle HUD', () => {
    // 1. Freeform non-attack / recruitment detection vs real attack freeform
    assert.equal(isNonAttackFreeform('I ask Mira to join the party!'), true);
    assert.equal(isNonAttackFreeform('Hey Mira, join us and help me fight!'), true);
    assert.equal(isNonAttackFreeform('"Come over to our side, you don\'t owe him anything!"'), true);
    assert.equal(isNonAttackFreeform('Talk to the mercenary captain'), true);
    assert.equal(isNonAttackFreeform('I slash the bandit across the chest'), false);
    assert.equal(isNonAttackFreeform('I tell him "Too slow!" and stab his shoulder'), false);

    // 2. Explicit [TALK -> Mira] command: PC does NOT attack, prompt shows addressed TALK cue, companion joins HUD immediately
    const g0 = play({ pcName: 'Sol', forgiving: true });
    g0.send(tag('ENCOUNTER', { enemies: ['Brute'] }) + tag('ENV', { bystanders: ['Mira'] }));
    const g0BruteHp = g0.state.combat.enemies[0].hp;
    g0.user('[TALK → Mira] Come fight alongside me, we can split the bounty!');
    assert.equal(g0.state.combat.pending?.action, 'TALK');
    assert.equal(g0.state.combat.pending?.target, 'Mira');
    const explicitTalkPrompt = buildStatePrompt(g0.state);
    assert.match(explicitTalkPrompt, /Non-attack \/ dialogue turn \(addressed to Mira\): "Come fight alongside me, we can split the bounty!"/);
    assert.match(explicitTalkPrompt, /do NOT emit RPG_FIGHT/);
    const g0Ev = g0.send(
        'Mira grins, flips her blade, and Vaults down beside Sol!\n' +
            tag('JOIN', { name: 'Mira' }) +
            tag('ATTACK', { attacker: 'Brute', target: 'Sol', name: 'Smash' }),
    );
    assert.equal(g0.state.combat.enemies[0].hp, g0BruteHp, '[TALK] never damages the enemy');
    assert.ok(g0Ev.some((e) => e.text === 'Sol spoke to Mira.'));
    assert.deepEqual(g0.state.party.map((m) => m.name), ['Sol', 'Mira']);

    // 3. Freeform recruitment mid-battle + enemy attacks in same reply: also routes to TALK without attacking
    const g1 = play({ pcName: 'Sol', forgiving: true });
    g1.send(tag('ENCOUNTER', { enemies: ['Brute'] }));
    const bruteHp = g1.state.combat.enemies[0].hp;

    g1.user('I ask Mira to join my party and help me fight!');
    assert.equal(g1.state.combat.pending?.action, 'TALK');
    const talkPrompt = buildStatePrompt(g1.state);
    assert.match(talkPrompt, /Non-attack \/ dialogue turn.*do NOT emit RPG_FIGHT/i);
    assert.match(talkPrompt, /RPG_JOIN/);

    g1.send(
        'Mira Vaults over the railing and draws her twin daggers beside Sol! Brute roars and swings!\n' +
            tag('JOIN', { name: 'Mira' }) +
            tag('ATTACK', { attacker: 'Brute', target: 'Sol', name: 'Club Smash' }),
    );
    assert.equal(g1.state.combat.enemies[0].hp, bruteHp, 'PC did not auto-attack on a recruitment turn');
    assert.deepEqual(
        g1.state.party.map((m) => m.name),
        ['Sol', 'Mira'],
        'Mira immediately joined state.party / battle HUD mid-fight',
    );
    assert.equal(g1.state.combat.phase, 'defense', 'enemy attack proceeded cleanly to defense phase');

    // After defense, Round 2 begins with both Sol and Mira in turn order
    g1.user('sidestep');
    g1.send(tag('DEFEND', { results: [{ attacker: 'Brute', target: 'Sol', verdict: 'clean', move: 'sidestep' }] }));
    assert.equal(g1.state.combat.round, 2);
    assert.equal(currentActor(g1.state)?.name, 'Sol');
    g1.user('[SKIP]');
    g1.send(tag('SKIP', {}));
    assert.equal(currentActor(g1.state)?.name, 'Mira', 'newly joined companion acts in party turn order');

    // 4. Recruiting mid-battle when AI pauses WITHOUT RPG_ATTACK: newly joined companion gets a turn immediately!
    const g2 = play({ pcName: 'Sol', forgiving: true });
    g2.send(tag('ENCOUNTER', { enemies: ['Bandit'] }));
    const banditHp = g2.state.combat.enemies[0].hp;
    g2.user('"Join us, Lyra!"');
    g2.send('Lyra nods and steps into formation!\n## Lyra joined the party.');
    assert.equal(g2.state.combat.enemies[0].hp, banditHp, 'PC did not auto-attack');
    assert.deepEqual(g2.state.party.map((m) => m.name), ['Sol', 'Lyra'], 'recovered ## Lyra joined the party. heading even without RPG_JOIN tag');
    assert.equal(g2.state.combat.phase, 'player');
    assert.equal(currentActor(g2.state)?.name, 'Lyra', 'Lyra can immediately take her turn');

    // 5. Defecting enemy joining the party mid-fight leaves the enemy side and joins state.party
    const g3 = play({ pcName: 'Sol', forgiving: true });
    g3.send(tag('ENCOUNTER', { enemies: ['Boss', 'Sera'] }));
    g3.user('[TALK → Sera] Switch sides and join our party!');
    g3.send(
        'Sera lowers her spear and turns on her former boss!\n' +
            tag('JOIN', { name: 'Sera' }) +
            tag('ATTACK', { attacker: 'Boss', target: 'Sol', name: 'Cleave' }),
    );
    assert.deepEqual(g3.state.party.map((m) => m.name), ['Sol', 'Sera']);
    assert.deepEqual(activeEnemies(g3.state).map((e) => e.name), ['Boss'], 'defecting enemy left active enemies');
});

test('Companion & enemy levels: veteran recruits, PC LV + 10 cap, individual XP curves, level-gap damage, underdog XP, and npcLevels persistence', () => {
    const g = play({ pcName: 'Sol' });

    // 1. Recruit a hardened mercenary (LV 4) alongside a LV 1 PC, plus cap extreme AI numbers at PC LV + 10 (LV 11)
    g.send(
        tag('JOIN', { name: 'Garrick', level: 4 }) +
            tag('JOIN', { name: 'Archmage', level: 99 }) +
            tag('JOIN', { name: 'Pip', tier: 'veteran' }),
    );
    assert.equal(g.state.level, 1);
    assert.equal(getMemberLv(g.state.party[0], g.state), 1);
    assert.equal(getMemberLv(g.state.party[1], g.state), 4, 'Garrick joins at LV 4');
    assert.equal(g.state.party[1].maxHp, 30, 'LV 4 mercenary gets 18 base + 12 LV bonus = 30 HP');
    assert.equal(getMemberLv(g.state.party[2], g.state), 11, 'Hallucinated level 99 clamped to PC LV + 10 = 11');
    assert.equal(getMemberLv(g.state.party[3], g.state), 3, 'Word tier "veteran" resolves to PC LV + 2 = 3');

    // Dismiss Archmage & Pip; keep LV 1 Sol + LV 4 Garrick
    g.send(tag('LEAVE', { name: 'Archmage' }) + tag('LEAVE', { name: 'Pip' }));

    // 2. Hardened story enemy (LV 6) hits LV 1 PC much harder than LV 4 Garrick, and LV 4 Garrick can cast Ultimate while LV 1 PC cannot
    g.send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Captain Vane', level: 6 }] }));
    const vane = g.state.combat.enemies[0];
    assert.equal(vane.level, 6);
    assert.ok(vane.maxHp >= 52, `LV 6 MINI-BOSS scales HP by ×1.75 (got ${vane.maxHp})`);

    // Prompt displays [LV 4] on Garrick and [LV 6] on Captain Vane
    const battlePrompt = buildStatePrompt(g.state);
    assert.match(battlePrompt, /Garrick \[LV 4\]/);
    assert.match(battlePrompt, /Captain Vane \[LV 6\]/);

    // LV 1 Sol tries Ultimate (100M) -> blocked because Sol is LV 1 (< 3)
    g.state.party[0].momentum = 100;
    g.user('[SKILL Ultimate → Captain Vane] Meteor');
    assert.ok(g.state.combat.pending.invalid, 'LV 1 PC cannot cast Ultimate');

    // Sol skips; now it is LV 4 Garrick's turn -> Ultimate (100M) succeeds!
    g.user('[SKIP]');
    g.send(tag('SKIP', {}));
    assert.equal(currentActor(g.state)?.name, 'Garrick');
    g.state.party[1].momentum = 100;
    vane.hp = 999;
    vane.maxHp = 999;
    g.user('[SKILL Ultimate → Captain Vane] Mercenary Guillotine');
    assert.ok(!g.state.combat.pending.invalid, 'LV 4 companion unlocks Ultimate immediately');
    g.send(
        tag('SKILL', { actor: 'Garrick', name: 'Mercenary Guillotine', effect: 'damage', verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Captain Vane', target: 'ALL', name: ' Whirling Halberd' }),
    );
    assert.equal(g.state.combat.phase, 'defense');

    // Verify level-gap incoming damage: LV 6 Vane vs LV 1 Sol (+40% gap on 20 baseHp) > LV 6 Vane vs LV 4 Garrick (+16% gap on 18 baseHp)
    const incomingHits = g.state.combat.attacks[0].hits;
    const solHit = incomingHits.find((h) => h.name === 'Sol');
    const garrickHit = incomingHits.find((h) => h.name === 'Garrick');
    assert.ok(solHit.damage > garrickHit.damage, `LV 1 PC faces higher damage (${solHit.damage}) than LV 4 veteran (${garrickHit.damage})`);

    // Finish Captain Vane and verify Underdog XP bonus (+5 LV above PC = ×2.0 -> 25 * 2 = 50 XP!) & individual XP catch-up
    g.user('parry');
    g.send(
        tag('DEFEND', {
            results: [
                { attacker: 'Captain Vane', target: 'Sol', verdict: 'clean', move: 'dodge' },
                { attacker: 'Captain Vane', target: 'Garrick', verdict: 'clean', move: 'parry' },
            ],
        }),
    );
    vane.hp = 1;
    g.user('[FIGHT → Captain Vane] Finishing thrust');
    g.send(tag('FIGHT', { actor: 'Sol', target: 'Captain Vane', verdict: 'critical' }));

    assert.equal(g.state.combat, null, 'Battle won');
    assert.equal(g.state.aftermath.xp, 50, 'MINI-BOSS (25 XP) at LV 6 vs LV 1 PC awards ×2.0 Underdog XP = 50 XP');
    // Sol needed 40 XP for LV 1 -> LV 2, leaving 10/80 XP; Garrick (LV 4) needed 160 XP, so he is at 50/160 XP!
    assert.equal(g.state.level, 2, 'LV 1 PC leveled up to LV 2');
    assert.equal(g.state.xp, 10, 'PC carries 10/80 XP toward LV 3');
    assert.equal(g.state.party[1].level, 4, 'LV 4 Garrick stays LV 4 (needs 160 XP)');
    assert.equal(g.state.party[1].xp, 50, 'Garrick tracks his own 50/160 XP');

    // 3. Persistent npcLevels ledger: Garrick leaves and rejoins later WITHOUT "level", keeping LV 4 and 50 XP!
    g.send(tag('LEAVE', { name: 'Garrick' }));
    assert.equal(g.state.party.length, 1);
    g.send(tag('JOIN', { name: 'Garrick' }));
    assert.equal(g.state.party[1].level, 4, 'Rejoining companion restores saved LV 4 without AI tag');
    assert.equal(g.state.party[1].xp, 50, 'Rejoining companion restores saved 50 XP');

    // 4. Recurring named enemy & mid-battle recruitment remember Captain Vane's LV 6 even after carry-over!
    const snap = snapshotState(g.state);
    const carried = replayChat(
        [
            {
                is_user: false,
                mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Captain Vane' }, { name: 'Bodyguard' }] }),
            },
        ],
        { pcName: 'Sol', carry: snap },
    ).state;
    assert.equal(carried.party[0].level, 2);
    assert.equal(carried.party[1].level, 4);
    assert.equal(carried.party[1].xp, 50);
    assert.equal(carried.combat.enemies[0].level, 6, 'Recurring rival Captain Vane keeps LV 6 across carry-over');
    assert.equal(carried.combat.enemies[1].level, 2, 'Untagged new Bodyguard defaults to PC LV 2');

    // Recruit Captain Vane mid-fight without specifying "level" on RPG_JOIN -> joins at his enemy LV 6!
    applyMessage(carried, { is_user: true, mes: '[TALK → Captain Vane] Fight with us!' }, 1);
    applyMessage(
        carried,
        {
            is_user: false,
            mes: tag('JOIN', { name: 'Captain Vane' }) + tag('ATTACK', { attacker: 'Bodyguard', target: 'Sol', name: 'Jab' }),
        },
        2,
    );
    const recruitedVane = carried.party.find((m) => m.name === 'Captain Vane');
    assert.ok(recruitedVane, 'Captain Vane joined mid-battle');
    assert.equal(recruitedVane.level, 6, 'Defecting foe keeps LV 6 on mid-battle join');

    // 5. /momentum lv and /momentum join <name> lv <n> slash command fixes
    assert.deepEqual(parseFixCommand('lv Garrick 7'), { op: 'lv', target: 'Garrick', value: 7 });
    assert.deepEqual(parseFixCommand('lv 5'), { op: 'lv', target: 'PC', value: 5 });
    assert.deepEqual(parseFixCommand('join Sir Brom lv 15 60'), { op: 'join', name: 'Sir Brom', level: 15, maxHp: 60 });
    applyMessage(carried, { is_user: false, mes: 'Fix.', extra: { momentum_fixes: [parseFixCommand('lv Garrick 7')] } }, 3);
    assert.equal(carried.party.find((m) => m.name === 'Garrick').level, 7);
});

test('11. Creative SKILL bonuses, dual-effect status riders, 5/10/20 Momentum refunds, and anti-verbosity / anti-repeat gates', () => {
    const g = play({ pcName: 'Sol' });
    g.state.level = 3;
    g.state.party[0].level = 3;
    g.send(
        tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Iron Duelist' }, { name: 'Bodyguard' }] }) +
            tag('ENV', { objects: ['Wooden chair', 'Chandelier'], factors: ['Stone hall'] }),
    );
    const duelist = g.state.combat.enemies[0];
    const guard = g.state.combat.enemies[1];
    duelist.hp = 200;
    duelist.maxHp = 200;
    guard.hp = 200;
    guard.maxHp = 200;

    // 1. Anti-sycophancy gate: "I cast a fireball." gets NO rider and NO refund even if a model sets creative: true!
    g.state.party[0].momentum = 50;
    g.user('[SKILL Quick → Iron Duelist] I cast a fireball.');
    assert.equal(g.state.party[0].momentum, 25);
    g.send(
        tag('SKILL', { actor: 'Sol', name: 'Fireball', effect: 'damage', verdict: 'clean', creative: true }) +
            tag('ATTACK', { attacker: 'Iron Duelist', target: 'Sol', name: 'Slash' }),
    );
    assert.equal(g.state.party[0].momentum, 25, 'plain "I cast a fireball" receives 0 refund even with creative:true');
    assert.equal(duelist.statuses.BURNING, undefined, 'plain "I cast a fireball" applies no creative rider');
    g.user('dodge aside');
    g.send(tag('DEFEND', { results: [{ attacker: 'Iron Duelist', target: 'Sol', verdict: 'clean', move: 'sidestep' }] }));

    // 2. Concise 6-word creative tactic: "I magnetize his sword toward his armor." -> damage + DISARMED rider + +5M Quick refund (even under SURGING, refund stays raw +5)
    g.state.party[0].statuses.SURGING = 2;
    g.state.party[0].momentum = 25;
    g.user('[SKILL Quick → Iron Duelist] I magnetize his sword toward his armor.');
    const magPrompt = buildStatePrompt(g.state);
    assert.match(magPrompt, /Creative tactic check:/);
    g.send(
        tag('SKILL', {
            actor: 'Sol',
            name: 'Magnetic Pull',
            effect: 'damage',
            status: 'DISARMED',
            verdict: 'clean',
            creative: true,
        }) + tag('ATTACK', { attacker: 'Iron Duelist', target: 'Sol', name: 'Pommel Jab' }),
    );
    assert.equal(duelist.statuses.DISARMED, 1, 'DISARMED applied as 1-turn secondary rider on creative damage skill');
    assert.equal(g.state.party[0].momentum, 5, 'Quick creative skill refunded raw +5 Momentum (not doubled by SURGING)');
    delete g.state.party[0].statuses.SURGING;
    g.user('parry');
    g.send(tag('DEFEND', { results: [{ attacker: 'Iron Duelist', target: 'Sol', verdict: 'clean', move: 'parry' }] }));

    // 3. Repeating the exact same creative skill next round is vetoed (0 refund, no rider refresh)
    delete duelist.statuses.DISARMED;
    g.state.party[0].momentum = 25;
    g.user('[SKILL Quick → Iron Duelist] I magnetize his sword toward his armor.');
    g.send(
        tag('SKILL', { actor: 'Sol', name: 'Magnetic Pull', effect: 'damage', verdict: 'clean', creative: true }) +
            tag('ATTACK', { attacker: 'Iron Duelist', target: 'Sol', name: 'Thrust' }),
    );
    assert.equal(g.state.party[0].momentum, 0, 'repeated skill gets no creative refund');
    assert.equal(duelist.statuses.DISARMED, undefined, 'repeated skill gets no creative rider');
    g.user('duck');
    g.send(tag('DEFEND', { results: [{ attacker: 'Iron Duelist', target: 'Sol', verdict: 'clean', move: 'duck' }] }));

    // 4. Cheap-model arena safety net + Strong (+10M) & Ultimate (+20M) refunds:
    // Strong skill referencing "Wooden chair" from RPG_ENV WITHOUT creative:true still grants 2t OFF-BALANCE + +10M!
    g.state.party[0].momentum = 50;
    g.user('[SKILL Strong → Iron Duelist] Kick the chair underneath him');
    const chairPrompt = buildStatePrompt(g.state);
    assert.match(chairPrompt, /"creative":true/, 'arena prop match pre-fills creative:true for small models');
    g.send(
        tag('SKILL', { actor: 'Sol', name: 'Chair Sweep', effect: 'damage', verdict: 'clean' }) +
            tag('ENV', { objects: ['Shattered chair', 'Chandelier'] }) +
            tag('ATTACK', { attacker: 'Iron Duelist', target: 'Sol', name: 'Lunge' }),
    );
    assert.equal(duelist.statuses['OFF-BALANCE'], 2, 'Strong arena-hook damage skill inferred 2t OFF-BALANCE rider');
    assert.equal(g.state.party[0].momentum, 10, 'Strong creative skill refunded +10 Momentum');
    assert.deepEqual(g.state.combat.env.objects, ['Shattered chair', 'Chandelier']);
    g.user('roll left');
    g.send(tag('DEFEND', { results: [{ attacker: 'Iron Duelist', target: 'Sol', verdict: 'clean', move: 'roll' }] }));

    // Ultimate AoE creative skill ("I collapse the ceiling above the group.") -> AoE damage + 2t OFF-BALANCE on both foes + +20M refund!
    delete duelist.statuses['OFF-BALANCE'];
    g.state.party[0].momentum = 100;
    g.user('[SKILL Ultimate → All enemies] I collapse the ceiling above the group.');
    g.send(
        tag('SKILL', { actor: 'Sol', name: 'Ceiling Collapse', effect: 'damageall', verdict: 'clean', creative: true }) +
            tag('ATTACK', { attacker: 'Iron Duelist', target: 'Sol', name: 'Slash' }),
    );
    assert.equal(duelist.statuses['OFF-BALANCE'], 2);
    assert.equal(guard.statuses['OFF-BALANCE'], 2);
    assert.equal(g.state.party[0].momentum, 20, 'Ultimate creative skill refunded +20 Momentum');
});

test('12. Smart-Enemy Adaptation vs Mindless foes and Elemental & Party Skill Synergies with exact previewOutcome parity', () => {
    // Part A: Mindless Slime NEVER adapts, whereas smart Battlemage adapts after 2 FIRE skills (×0.7 on 3rd) and breaks on ICE!
    const g = play({ pcName: 'Sol' });
    g.send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Acid Slime' }, { name: 'Battlemage' }] }));
    const slime = g.state.combat.enemies[0];
    const mage = g.state.combat.enemies[1];
    slime.hp = 300;
    slime.maxHp = 300;
    mage.hp = 300;
    mage.maxHp = 300;

    // Hit Slime with 3 consecutive FIRE skills -> never adapts
    for (let i = 0; i < 3; i++) {
        g.state.party[0].momentum = 25;
        g.user('[SKILL Quick → Acid Slime] Firebolt');
        g.send(
            tag('SKILL', { actor: 'Sol', name: 'Firebolt', effect: 'damage', verdict: 'clean' }) +
                tag('ATTACK', { attacker: 'Acid Slime', target: 'Sol', name: 'Splash' }),
        );
        assert.equal(slime.adapt, undefined, 'mindless Acid Slime never develops tactical adaptation');
        g.user(`step ${i}`);
        g.send(tag('DEFEND', { results: [{ attacker: 'Acid Slime', target: 'Sol', verdict: 'clean', move: `step-${i}` }] }));
    }

    // Hit Battlemage with 2 FIRE skills -> full damage on Hit 1 & Hit 2, then ADAPTED: FIRE activates!
    for (let i = 0; i < 2; i++) {
        g.state.party[0].momentum = 25;
        g.user(`[SKILL Quick → Battlemage] ${i === 0 ? 'Firebolt' : 'Flame Whip'}`);
        g.send(
            tag('SKILL', { actor: 'Sol', name: i === 0 ? 'Firebolt' : 'Flame Whip', effect: 'damage', verdict: 'clean' }) +
                tag('ATTACK', { attacker: 'Battlemage', target: 'Sol', name: 'Arcane Dart' }),
        );
        if (i === 0) assert.equal(mage.adapt?.active, false, 'Hit 1 records approach without activating adaptation');
        else assert.equal(mage.adapt?.active, true, 'Hit 2 activates ADAPTED: FIRE for future fire skills');
        g.user(`weave ${i}`);
        g.send(tag('DEFEND', { results: [{ attacker: 'Battlemage', target: 'Sol', verdict: 'clean', move: `weave-${i}` }] }));
    }
    assert.equal(mage.adapt.label, 'FIRE');
    assert.match(buildStatePrompt(g.state), /\[ADAPTED:FIRE\]/);

    // Hit 3 with FIRE: prompt warns ENEMY ADAPTED, damage is ×0.7, and previewOutcome matches exact ×0.7 kill math!
    g.state.party[0].momentum = 25;
    g.user('[SKILL Quick → Battlemage] Scorching Ray');
    const adaptPrompt = buildStatePrompt(g.state);
    assert.match(adaptPrompt, /ENEMY ADAPTED: Battlemage is actively adapted against FIRE skills/);
    const roll3 = g.state.combat.pending.roll;
    const pcPwr = fightPower(1, true);
    const allyPwr = fightPower(1, false);
    const base3 = roll3 + pcPwr;
    const expectedAdaptedDmg = Math.max(1, Math.round(base3 * 1.5 * 0.7));
    const fullUnadaptedDmg = Math.max(1, Math.round(base3 * 1.5));
    assert.ok(expectedAdaptedDmg < fullUnadaptedDmg);
    // Set Battlemage HP between adapted damage and full damage: previewOutcome must NOT falsely predict a clean kill!
    slime.state = 'defeated';
    slime.hp = 0;
    mage.hp = expectedAdaptedDmg + 1;
    assert.equal(previewOutcome(g.state), null, 'previewOutcome accounts for ×0.7 adaptation and does not overpredict lethal');
    const hpBefore3 = mage.hp;
    g.send(
        tag('SKILL', { actor: 'Sol', name: 'Scorching Ray', effect: 'damage', verdict: 'clean', creative: true }) +
            tag('ATTACK', { attacker: 'Battlemage', target: 'Sol', name: 'Bolt' }),
    );
    assert.equal(hpBefore3 - mage.hp, expectedAdaptedDmg, 'adapted 3rd FIRE skill dealt ×0.7 damage');
    assert.equal(g.state.party[0].momentum, 0, 'adapted target blocks creative refund');
    g.user('sidestep bolt');
    g.send(tag('DEFEND', { results: [{ attacker: 'Battlemage', target: 'Sol', verdict: 'clean', move: 'sidestep-b' }] }));

    // Hit 4 with ICE: breaks FIRE adaptation at full 100% power!
    mage.hp = 100;
    g.state.party[0].momentum = 25;
    g.user('[SKILL Quick → Battlemage] Freeze the stones under his boots');
    assert.match(buildStatePrompt(g.state), /ADAPTATION BROKEN:/);
    g.send(
        tag('SKILL', { actor: 'Sol', name: 'Frost Snap', effect: 'damage', verdict: 'clean', creative: true }) +
            tag('ATTACK', { attacker: 'Battlemage', target: 'Sol', name: 'Staff' }),
    );
    assert.equal(mage.adapt?.key, 'ICE');
    assert.equal(mage.adapt?.active, false, 'switching to ICE broke FIRE adaptation');
    assert.equal(mage.statuses.CHILLED, 1, 'creative ICE skill applied CHILLED rider');
    assert.equal(g.state.party[0].momentum, 5, 'unadapted creative skill granted +5M refund');

    // Part B: All 4 Skill Synergies (Shatter, Volatile Ignition, Conductive Shock, Party Crossfire)
    const syn = play({ pcName: 'Sol' });
    syn.send(
        tag('SCENE', { location: 'Docks', weather: 'Heavy rain' }) +
            tag('JOIN', { name: 'Mira' }) +
            tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Harbor Warlord' }] }) +
            tag('ENV', { objects: ['Spilled oil cask'], factors: ['Rain-soaked planks'] }),
    );
    const boss = syn.state.combat.enemies[0];
    boss.hp = 400;
    boss.maxHp = 400;

    // 1) Conductive Shock: Lightning in Heavy rain / Rain-soaked planks -> ×1.25 damage + 1t STUNNED + +5M refund
    syn.state.party[0].momentum = 25;
    syn.user('[SKILL Quick → Harbor Warlord] Arc lightning across the wet planks');
    assert.match(buildStatePrompt(syn.state), /SKILL SYNERGY: Conductive Shock/);
    const shockRoll = syn.state.combat.pending.roll;
    const expectedShock = Math.round((shockRoll + pcPwr) * 1.5 * 1.25);
    const hp0 = boss.hp;
    syn.send(tag('SKILL', { actor: 'Sol', name: 'Arc Lightning', effect: 'damage', verdict: 'clean' }));
    assert.equal(hp0 - boss.hp, expectedShock, 'Conductive Shock dealt ×1.25 damage');
    assert.equal(boss.statuses.STUNNED, 1, 'Conductive Shock inflicted 1t STUNNED');
    assert.equal(syn.state.party[0].momentum, 5, 'Synergy granted +5M creative refund');

    // 2) Volatile Ignition (Mira's turn): Fire + Spilled oil cask -> ×1.25 damage + 3t BURNING + +5M refund
    syn.state.party[1].momentum = 25;
    syn.user('[SKILL Quick → Harbor Warlord] Ignite the spilled oil beneath him');
    assert.match(buildStatePrompt(syn.state), /SKILL SYNERGY: Volatile Ignition/);
    const fireRoll = syn.state.combat.pending.roll;
    const expectedFire = Math.round((fireRoll + allyPwr) * 1.5 * 1.25);
    const hp1 = boss.hp;
    // Warlord is STUNNED so skips attack -> round 2 starts immediately and ticks BURNING from 3t -> 2t!
    syn.send(tag('SKILL', { actor: 'Mira', name: 'Oil Ignition', effect: 'damage', verdict: 'clean' }));
    assert.equal(syn.state.combat.round, 2);
    assert.ok(hp1 - boss.hp >= expectedFire + 2, 'Volatile Ignition dealt ×1.25 damage plus round-start BURNING tick');
    assert.equal(boss.statuses.BURNING, 2, '3t BURNING lasted into round 2 with 2 turns remaining after tick');
    assert.equal(syn.state.party[1].momentum, 5);

    // 3) Shatter: CHILLED target + Blunt smash -> consumes CHILLED for ×1.35 damage!
    syn.state.combat.env = { objects: [], bystanders: [], factors: [] };
    syn.state.scene.weather = 'Clear';
    boss.statuses.CHILLED = 2;
    const hp2 = boss.hp;
    syn.state.party[0].momentum = 25;
    syn.user('[SKILL Quick → Harbor Warlord] Overhead warhammer smash');
    assert.match(buildStatePrompt(syn.state), /SKILL SYNERGY: Shatter/);
    const shatterRoll = syn.state.combat.pending.roll;
    const expectedShatter = Math.round((shatterRoll + pcPwr) * 1.5 * 1.35);
    syn.send(tag('SKILL', { actor: 'Sol', name: 'Hammer Smash', effect: 'damage', verdict: 'clean' }));
    assert.equal(hp2 - boss.hp, expectedShatter, 'Shatter dealt ×1.35 damage');
    assert.equal(boss.statuses.CHILLED, undefined, 'Shatter consumed CHILLED');

    // 4) Party Crossfire: Sol has TAUNTING (or provoked boss), Mira strikes -> ×1.25 damage + +5 Crossfire M + +5 refund = +10M!
    syn.state.party[0].statuses.TAUNTING = 2;
    syn.state.party[1].momentum = 25;
    const hp3 = boss.hp;
    syn.user('[SKILL Quick → Harbor Warlord] Drive a spear into his exposed flank');
    assert.match(buildStatePrompt(syn.state), /SKILL SYNERGY: Party Crossfire/);
    const crossRoll = syn.state.combat.pending.roll;
    const expectedCross = Math.round((crossRoll + allyPwr) * 1.5 * 1.25);
    syn.send(
        tag('SKILL', { actor: 'Mira', name: 'Flanking Thrust', effect: 'damage', verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Harbor Warlord', target: 'Sol', name: 'Cleave' }),
    );
    assert.equal(hp3 - boss.hp, expectedCross, 'Party Crossfire dealt ×1.25 damage');
    assert.equal(syn.state.party[1].momentum, 10, 'Party Crossfire awarded +5 Crossfire Momentum + +5 creative refund');
});

test('13. Adjustable maxCompanions setting scales recruitment cap, encounter active enemy cap (maxCompanions + 1), horde threshold (maxCompanions + 2), prompts, and carry-over', () => {
    // 1. Default maxCompanions = 3 -> max 3 companions, max 4 active enemies, 5+ = horde
    const def = play({ pcName: 'Sol' });
    assert.match(buildStatePrompt(def.state), /companions 0\/3 max/);
    assert.match(buildStatePrompt(def.state), /up to 4 distinct enemies, or 5\+ foes fought as one enemy with "size":"horde"/);
    for (const ally of ['Mira', 'Garrick', 'Lyra', 'Overflow4']) {
        def.send(tag('JOIN', { name: ally }));
    }
    assert.deepEqual(
        def.state.party.map((m) => m.name),
        ['Sol', 'Mira', 'Garrick', 'Lyra'],
        'default limit caps companions at 3',
    );
    const defEncEv = def.send(
        tag('ENCOUNTER', { enemies: ['Goblin 1', 'Goblin 2', 'Goblin 3', 'Goblin 4', 'Goblin 5'] }),
    );
    assert.equal(def.state.combat.enemies.length, 4, 'default limit caps distinct active enemies at 4');
    assert.ok(defEncEv.some((e) => /Enemy limit reached \(4 active enemies; 5\+ foes/.test(e.text)));

    // 2. maxCompanions = 4 -> max 4 companions, max 5 active enemies, 6+ = horde!
    const four = play({ pcName: 'Sol', maxCompanions: 4 });
    assert.match(buildStatePrompt(four.state), /companions 0\/4 max/);
    assert.match(buildStatePrompt(four.state), /up to 5 distinct enemies, or 6\+ foes fought as one enemy with "size":"horde"/);
    for (const ally of ['Mira', 'Garrick', 'Lyra', 'Vex', 'Overflow5']) {
        four.send(tag('JOIN', { name: ally }));
    }
    assert.deepEqual(
        four.state.party.map((m) => m.name),
        ['Sol', 'Mira', 'Garrick', 'Lyra', 'Vex'],
        'maxCompanions=4 allows 4 recruited companions',
    );

    // Carry-over into a chat with maxCompanions=4 preserves all 4 companions; carrying into maxCompanions=2 trims to 2
    const snap4 = snapshotState(four.state);
    const carried4 = replayChat([], { pcName: 'Sol', maxCompanions: 4, carry: snap4 }).state;
    assert.equal(carried4.party.length, 5, 'carry-over keeps all 4 companions when maxCompanions=4');
    const carried2 = replayChat([], { pcName: 'Sol', maxCompanions: 2, carry: snap4 }).state;
    assert.equal(carried2.party.length, 3, 'carry-over respects lowered maxCompanions=2');

    // Encounter with 6 distinct enemies under maxCompanions=4 spawns 5 and warns about 6+ horde
    const fourEncEv = four.send(
        tag('ENCOUNTER', { enemies: ['Raider 1', 'Raider 2', 'Raider 3', 'Raider 4', 'Raider 5', 'Raider 6'] }),
    );
    assert.equal(four.state.combat.enemies.length, 5, 'maxCompanions=4 allows 5 distinct active enemies');
    assert.ok(fourEncEv.some((e) => /Enemy limit reached \(5 active enemies; 6\+ foes/.test(e.text)));
    assert.match(buildStatePrompt(four.state), /max 4 companions.*max 5 active enemies, 6\+ = "size":"horde"/);

    // Once 1 of the 5 enemies is defeated, a mid-fight reinforcement can fill back up to 5 active enemies
    four.state.combat.enemies[0].state = 'defeated';
    four.state.combat.enemies[0].hp = 0;
    four.send(tag('ENCOUNTER', { enemies: ['Captain', 'ExtraThug'] }));
    assert.equal(activeEnemies(four.state).length, 5, 'reinforcement fills active enemies back to 5 without exceeding cap');
    assert.ok(activeEnemies(four.state).some((e) => e.name === 'Captain'));
    assert.ok(!activeEnemies(four.state).some((e) => e.name === 'ExtraThug'));

    // 3. Solo mode: maxCompanions = 0 -> 0 companions allowed, max 1 distinct enemy, 2+ = horde
    const solo = play({ pcName: 'Sol', maxCompanions: 0 });
    assert.match(buildStatePrompt(solo.state), /solo limit: 0 companions allowed/);
    assert.match(buildStatePrompt(solo.state), /up to 1 distinct enemy, or 2\+ foes fought as one enemy with "size":"horde"/);
    const joinEv = solo.send(tag('JOIN', { name: 'Mira' }));
    assert.equal(solo.state.party.length, 1, 'maxCompanions=0 blocks companion recruitment');
    assert.ok(joinEv.some((e) => /Solo party limit \(0 companions\)/.test(e.text)));
    const soloEncEv = solo.send(tag('ENCOUNTER', { enemies: ['Duelist', 'Second Foe'] }));
    assert.equal(solo.state.combat.enemies.length, 1, 'maxCompanions=0 caps distinct active enemies at 1');
    assert.ok(soloEncEv.some((e) => /1 active enemy; 2\+ foes/.test(e.text)));
});

test('14. Enemy elemental synergies affect PC and companions (Conductive Shock -> BOUND, Volatile Ignition -> 3t BURNING, Shatter -> consumes CHILLED), are avoided on clean dodge, and respect gear resist wards', () => {
    const g = play({ pcName: 'Sol' });
    g.send(
        tag('SCENE', { location: 'Sewers', weather: 'Heavy rain' }) +
            tag('JOIN', { name: 'Mira' }) +
            tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Storm Witch' }] }) +
            tag('ENV', { objects: ['Spilled oil'], factors: ['Flooded floor'] }),
    );
    const sol = g.state.party[0];
    const mira = g.state.party[1];
    sol.maxHp = 100;
    sol.hp = 100;
    mira.maxHp = 100;
    mira.hp = 100;

    // 1. Conductive Shock on PC (Sol) vs clean dodge on Companion (Mira):
    // NORMAL BATTLE ALL sweep base = round(100 * (0.3 * 0.75)) = 22; Conductive Shock full hit = round(22 * 1.25) = 28 + 1t BOUND!
    g.user('[SKIP]');
    g.send(tag('SKIP', { actor: 'Sol' }));
    g.user('[SKIP]');
    g.send(
        tag('SKIP', { actor: 'Mira' }) +
            tag('ATTACK', { attacker: 'Storm Witch', name: 'Chain Lightning', target: 'ALL' }),
    );
    const defPrompt1 = buildStatePrompt(g.state);
    assert.match(defPrompt1, /INCOMING SYNERGY DANGER:.*Chain Lightning → Sol: Conductive Shock/);
    g.user('Mira leaps onto dry crate while Sol is caught in the water!');
    g.send(
        tag('DEFEND', {
            results: [
                { attacker: 'Storm Witch', target: 'Sol', verdict: 'full', move: 'stumble' },
                { attacker: 'Storm Witch', target: 'Mira', verdict: 'clean', move: 'leap onto crate' },
            ],
        }),
    );
    assert.equal(100 - sol.hp, 28, 'Sol took ×1.25 Conductive Shock damage (22 -> 28)');
    assert.equal(sol.statuses.BOUND, 1, 'Conductive Shock bound Sol for 1 round');
    assert.equal(mira.hp, 100, 'Mira clean dodge completely avoided Conductive Shock');
    assert.equal(mira.statuses.BOUND, undefined);

    // 2. Volatile Ignition on Mira (full hit -> ×1.25 + 3t BURNING, ticks 1x at round start -> 2t left)
    // vs Dragon Cloak (resists BURNING) on Sol blocking BOTH the ×1.25 synergy multiplier AND BURNING!
    delete sol.statuses.BOUND;
    sol.hp = 100;
    mira.hp = 100;
    g.send(tag('EQUIP', { target: 'Sol', item: 'Dragon Cloak', slot: 'accessory', def: 0, resist: ['BURNING'] }));
    // Ensure def is 0 so damage comparison is pure
    sol.equipment.accessory.def = 0;
    g.user('[SKIP]');
    g.send(tag('SKIP', { actor: 'Sol' }));
    g.user('[SKIP]');
    g.send(
        tag('SKIP', { actor: 'Mira' }) +
            tag('ATTACK', { attacker: 'Storm Witch', name: 'Fireball Volley', target: 'ALL' }),
    );
    g.user('Both brace');
    const ignEv = g.send(
        tag('DEFEND', {
            results: [
                { attacker: 'Storm Witch', target: 'Sol', verdict: 'full', move: 'stand' },
                { attacker: 'Storm Witch', target: 'Mira', verdict: 'full', move: 'stand' },
            ],
        }),
    );
    assert.equal(100 - sol.hp, 22, 'Sol Dragon Cloak (resists BURNING) warded off ×1.25 Volatile Ignition bonus damage');
    assert.equal(sol.statuses.BURNING, undefined, 'Sol Dragon Cloak blocked BURNING');
    assert.ok(ignEv.some((e) => /Dragon Cloak warded off Volatile Ignition/.test(e.text)));
    // Mira took 28 hit + 1 round-start BURNING tick (2..4) and keeps 3 fresh rounds of BURNING
    assert.ok(100 - mira.hp >= 30 && 100 - mira.hp <= 32, `Mira took 28 + burn tick (actual HP ${mira.hp})`);
    assert.equal(mira.statuses.BURNING, 3, '3t Volatile Ignition BURNING stays at 3t across immediate round transition (markFresh)');

    // 3. Shatter on CHILLED companion (Mira): single-target NORMAL BATTLE base = round(100 * 0.3) = 30; Shatter ×1.35 = 41 and consumes CHILLED!
    delete mira.statuses.BURNING;
    mira.hp = 100;
    mira.statuses.CHILLED = 2;
    g.user('[SKIP]');
    g.send(tag('SKIP', { actor: 'Sol' }));
    g.user('[SKIP]');
    g.send(
        tag('SKIP', { actor: 'Mira' }) +
            tag('ATTACK', { attacker: 'Storm Witch', name: 'Warhammer Smash', target: 'Mira' }),
    );
    assert.match(buildStatePrompt(g.state), /INCOMING SYNERGY DANGER: Warhammer Smash → Mira: Shatter/);
    g.user('fail to dodge');
    g.send(tag('DEFEND', { results: [{ attacker: 'Storm Witch', target: 'Mira', verdict: 'full', move: 'freeze' }] }));
    assert.equal(100 - mira.hp, 41, 'Enemy Shatter dealt ×1.35 damage (30 -> 41) to CHILLED companion');
    assert.equal(mira.statuses.CHILLED, undefined, 'Enemy Shatter consumed CHILLED on companion');
});

test('15. Built-in Player Guide renders structured sections for extension menu & setup check, and README stays updated', () => {
    assert.ok(PLAYER_GUIDE_SECTIONS.length >= 6, 'Player Guide has 6 scannable sections');
    const html = renderPlayerGuideHtml();
    const txt = formatPlayerGuideText();
    for (const needle of [
        'Momentum RPG (Simple)',
        'Momentum RPG Unlimited',
        'Color-coded Battle HUD (Recommended)',
        'can still be finicky',
        'TEAM SKILL',
        'TALK/ACT',
        'Resolve',
        'Positioning (Front / Back / Cover)',
        '/momentum guide',
    ]) {
        assert.ok(html.includes(needle), `Player Guide HTML covers ${needle}`);
        assert.ok(txt.includes(needle), `Player Guide text covers ${needle}`);
    }

    const settingsHtml = fs.readFileSync(new URL('../settings.html', import.meta.url), 'utf8');
    assert.match(settingsHtml, /id="momentum_guide"/, 'settings.html exposes How to play (Player guide) button');

    const companionReadme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    assert.match(companionReadme, /## How to Play/);
    assert.match(companionReadme, /can still be finicky/i);
    assert.match(companionReadme, /recommend mainly using the Battle HUD/i);
    assert.match(companionReadme, /TEAM SKILL/);
    assert.match(companionReadme, /TALK\/ACT/);
    assert.match(companionReadme, /\/momentum guide/);
    const rpgReadmePath = new URL('../../MomentumRPG/README.md', import.meta.url);
    if (fs.existsSync(rpgReadmePath)) {
        assert.equal(companionReadme, fs.readFileSync(rpgReadmePath, 'utf8'), 'Both repositories share identical updated README.md');
    }
});
