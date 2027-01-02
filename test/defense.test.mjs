import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, previewDefenseBreakdown, replayChat } from '../modules/engine/core.js';
import { applyEvasionCap, assessDefense, defenseInputs, evaluateDefenseEvasion, formatEvasionLog, logDefenses, recentDefenses } from '../modules/engine/defense.js';
import { analyzeDefenseHabits, buildStatePrompt } from '../modules/engine/prompt.js';
import { buildOwnershipRows } from '../modules/setup/controlPanel.js';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (name, data) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;
const incoming = (attacker, name, target = 'Aiko') => tag('ATTACK', { attacker, name, target });
const result = (attacker, move, target = 'Aiko') => ({ attacker, target, move, verdict: 'clean', varied: true });

function duel({
    input = 'I dodge left.', next = input, move = 'dodge left', label = move, code = true,
    attack = 'Rifle Burst', second = attack, attacker = 'Rifleman', verdict = 'clean',
    predictable = false, hp = 20, props = ['Concrete wall'], updatedProps,
} = {}) {
    const start = tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [attacker] }) + tag('ENV', { objects: props });
    const initial = tag('DEFEND', { results: [result(attacker, move)] });
    const change = updatedProps ? tag('ENV', { objects: updatedProps }) : '';
    const reply = tag('DEFEND', { results: [{ ...result(attacker, label), verdict, predictable }] });
    const chat = [
        start, '[SKIP]', tag('SKIP', {}) + incoming(attacker, attack), input, initial,
        '[SKIP]', tag('SKIP', {}) + change + incoming(attacker, second), next, reply,
    ].map((mes, i) => ({ mes, is_user: i % 2 === 1 }));
    const options = { pcName: 'Aiko', codeDefenseHabits: code, initialFixes: [{ op: 'hp', value: hp }] };
    const before = replayChat(chat, { ...options, upTo: 7 }).state;
    const prompt = buildStatePrompt(before, { playerMessage: next });
    const forecast = previewDefenseBreakdown(before)?.[0];
    const { state, events } = replayChat(chat, options);
    const gain = state.party[0].momentum - before.party[0].momentum;
    return {
        chat, before, state, prompt, forecast, gain, hp: state.party[0].hp,
        entry: state.combat?.defenses.at(-1), events: events.get(8).map((e) => e.text).join('\n'),
    };
}

test('a repeat at 4 HP forecasts the actual knockout, including the reason for the downgrade', () => {
    const d = duel({ hp: 4 });
    assert.match(d.prompt, /clean → glancing = 4 dmg → 0\/20 HP left \(DOWNED\)/);
    assert.doesNotMatch(d.prompt, /clean\/counter = 0 dmg/);
    assert.match(d.events, /repeat: clean → glancing.*took 4/);
    assert.equal(d.forecast.clean.hpLeft, d.hp);
    assert.equal(d.state.gameOver, true);
});

test('a confirmed repeat and a model flag together use just one step for all four base verdicts', () => {
    for (const [base, final] of Object.entries({ counter: 'clean', clean: 'glancing', glancing: 'full', full: 'full' })) {
        const d = duel({ verdict: base, predictable: true });
        assert.equal(d.entry.baseVerdict, base);
        assert.equal(d.entry.verdict, final);
        assert.equal(d.forecast[base].verdict, final);
        assert.equal(d.forecast[base].hpLeft, d.hp);
        assert.equal(d.gain, { clean: 15, glancing: 10, full: -10 }[final]);
    }
});

test('direction and actual input take priority over inconsistent or generic labels', () => {
    for (const changed of [
        { label: 'avoid rifle fire' },
        { next: 'I dive to my left!', label: 'dive left' },
        { next: 'I throw myself leftward!', label: 'leap' },
        { input: 'I duck under it.', next: 'I crouch low.', move: 'duck', label: 'crouch' },
    ]) {
        const d = duel(changed);
        assert.equal(d.hp, 16);
        assert.equal(d.gain, 10);
        assert.equal(d.forecast.clean.hpLeft, d.hp);
        assert.match(d.prompt, /REPEATED tactic/);
    }
    for (const changed of [
        { move: 'dodge', next: 'I dodge right.' },
        { move: 'dodge left', next: 'I dive right.' },
        { move: 'block', input: 'I block with my sword.', next: 'I block with my staff.' },
        { move: 'block', input: 'I parry left.', next: 'I block left.' },
    ]) {
        const d = duel(changed);
        assert.equal(d.hp, 20);
        assert.equal(d.gain, 20);
        assert.doesNotMatch(d.prompt, /REPEATED tactic/);
    }
});

test('a model can identify a disguised tell without turning a whole family into automatic repeats', () => {
    const opts = { next: 'I weave away from the barrel.', label: 'weave' };
    assert.equal(duel(opts).hp, 20);
    const flagged = duel({ ...opts, predictable: true });
    assert.equal(flagged.hp, 16);
    assert.equal(flagged.gain, 10);
    const ai = duel({ ...opts, predictable: true, code: false });
    assert.equal(ai.hp, 20);
    assert.equal(ai.gain, 15);
    assert.equal(duel({ code: false, verdict: 'glancing' }).hp, 16);
});

const held = [
    ['I stay behind the concrete wall.', 'Rifleman', 'Rifle Burst', 'Flanking Rifle Burst'],
    ['I hold my shield up.', 'Archer', 'Arrow Volley', 'Shield-piercing Arrow'],
    ['I stay behind my shield.', 'Archer', 'Arrow', 'Shield Breaker'],
    ['I maintain a magical barrier.', 'Mage', 'Frost Bolt', 'Dispel Magic Bolt'],
    ['I keep a high guard.', 'Boxer', 'Jab', 'Body Punch'],
    ['I brace the doorway.', 'Raider', 'Door Push', 'Breaching Ram'],
    ['I remain outside his reach.', 'Bandit', 'Sword Swing', 'Dashing Slash'],
];
for (const [input, attacker, attack, second] of held) {
    test(`${input} Normal Momentum against ${attack}, no exemption for ${second}`, () => {
        const base = { input, move: input, attacker, attack, predictable: true };
        const d = duel(base);
        assert.equal(d.hp, 20);
        assert.equal(d.gain, 15);
        assert.equal(d.forecast.clean.verdict, 'clean');
        assert.match(d.prompt, /Habit check: maintained/);
        const partial = duel({ ...base, verdict: 'glancing' });
        assert.equal(partial.entry.verdict, 'glancing', 'the exemption cannot promote an incomplete defense');
        const broken = duel({ ...base, second });
        assert.ok(broken.hp < 20);
        assert.equal(broken.entry.verdict, 'glancing');
        // Arrow, bolt and slash hits may also cause a separate bleed tick at the next round start.
        const bleed = Number(broken.events.match(/bled for (\d+) damage/)?.[1] ?? 0);
        assert.equal(broken.forecast.clean.hpLeft, broken.hp + bleed);
    });
}

test('cover needs an intact barrier and the attack must still be ranged', () => {
    for (const input of ['I take cover again.', 'I cover my ears and dodge left.', 'I leave cover and dodge left.']) {
        assert.equal(duel({ input, move: 'take cover' }).hp, 16);
    }
    const wall = { input: 'I stay behind the concrete wall.', move: 'stay behind wall' };
    for (const updatedProps of [[], ['Destroyed concrete wall'], ['Intact desk']]) {
        assert.equal(duel({ ...wall, updatedProps }).hp, 16);
    }
    const melee = duel({ ...wall, second: 'Bayonet Thrust' });
    assert.equal(melee.forecast.clean.verdict, 'glancing');
    assert.equal(melee.hp, duel({ ...wall, second: 'Bayonet Thrust', attacker: 'Fighter' }).hp);
    const shifted = duel({ ...wall, props: ['Concrete wall', 'Desk'], next: 'I shift behind the desk.', move: 'hide' });
    assert.equal(shifted.gain, 20);
});

test('the same sweep can punish a dodge and exempt a different party member holding cover', () => {
    const state = createState({ pcName: 'Aiko' });
    let i = 0;
    const send = (mes, is_user = false) => applyMessage(state, { is_user, mes }, i++);
    send(tag('JOIN', { name: 'Bo' }) + tag('ENCOUNTER', { enemies: ['Rifleman'] }) + tag('ENV', { objects: ['Concrete wall'] }));
    const boHp = state.party[1].hp;
    for (const text of [
        'Aiko dodges left. Bo stays behind the concrete wall.',
        'DODGE: I dive left while Bo holds behind the concrete wall.',
    ]) {
        send('[SKIP]', true);
        send(tag('SKIP', { actor: 'Aiko' }));
        send('[SKIP]', true);
        send(tag('SKIP', { actor: 'Bo' }) + incoming('Rifleman', 'Rifle Burst', 'ALL'));
        send(text, true);
        if (state.combat.round === 2) {
            const prompt = buildStatePrompt(state);
            assert.match(prompt, /Aiko vs Rifleman — Habit check: REPEATED/);
            assert.match(prompt, /Bo vs Rifleman — Habit check: maintained cover/);
            assert.deepEqual(previewDefenseBreakdown(state).map((r) => r.clean.hpLeft), [17, boHp]);
        }
        send(tag('DEFEND', { results: [result('Rifleman', 'dodge'), result('Rifleman', 'hide', 'Bo')] }));
    }
    assert.deepEqual(state.party.map((m) => m.hp), [17, boHp]);
    assert.ok(recentDefenses(state.combat, 'Aiko').every((e) => !e.playerInput.includes('wall')));
    assert.equal(recentDefenses(state.combat, 'Bo').at(-1).verdict, 'clean');
});

test('two foes get independent verdicts, and hits in one volley cannot create a repeat', () => {
    const state = createState({ pcName: 'Aiko' });
    let i = 0;
    const send = (mes, is_user = false) => applyMessage(state, { is_user, mes }, i++);
    send(tag('ENCOUNTER', { enemies: ['Archer', 'Bandit'] }));
    for (let round = 1; round <= 2; round++) {
        send('[SKIP]', true);
        send(tag('SKIP', {}) + incoming('Archer', 'Arrow Volley') + incoming('Bandit', 'Flanking Arrow'));
        send('I keep my shield raised.', true);
        const forecast = previewDefenseBreakdown(state);
        const before = structuredClone(state);
        buildStatePrompt(state);
        assert.deepEqual(state, before, 'preview must not consume real guards or modify history');
        const events = send(tag('DEFEND', { results: [result('Archer', 'hold shield'), result('Bandit', 'hold shield')] }));
        const bleed = events.find((e) => e.text.includes('bled for'));
        assert.equal(state.party[0].hp + Number(bleed?.text.match(/bled for (\d+)/)?.[1] ?? 0), forecast[1].clean.hpLeft);
        const entries = state.combat.defenses.filter((e) => e.round === round);
        assert.deepEqual(entries.map((e) => [e.attacker, e.verdict]), [
            ['Archer', 'clean'], ['Bandit', round === 1 ? 'clean' : 'glancing'],
        ]);
    }
});

test('each member keeps three defenses even in a large party, with separate input per attacker', () => {
    const names = ['Aiko', 'Bo', 'Vee', 'Jo', 'Lee'];
    const combat = {
        defenses: [],
        attacks: ['Archer', 'Guard'].map((attacker) => ({ attacker, name: 'Arrow', hits: [{ name: 'Aiko' }] })),
    };
    for (let round = 1; round <= 4; round++) {
        logDefenses(combat, names.map((name) => ({ name, round, move: ['duck', 'roll left', 'jump', 'parry'][round - 1] })));
    }
    assert.equal(combat.defenses.length, 15);
    const party = names.map((name, i) => ({ name, pc: i === 0 }));
    const inputs = defenseInputs(combat, 'I roll left against Guard and hold my shield against Archer.', party);
    const [archer, guard] = combat.attacks.map((a) => assessDefense(combat, party[0], a, inputs));
    assert.equal(archer.protectedBy, 'shield');
    assert.equal(guard.protectedBy, null);
    assert.equal(guard.match.round, 2);
    const check = analyzeDefenseHabits(combat, { targetNames: names, playerMessage: 'I roll left.', isDefense: true, party });
    assert.match(check, /Aiko vs Guard — Habit check: REPEATED tactic matching "roll left"/);
});

test('custom rubrics preserve the owner, including replay after switching modes and cache invalidation', () => {
    const { chat } = duel();
    const cache = {};
    for (const code of [false, true]) {
        chat[7].extra = { momentum_defense_code: code };
        const options = { pcName: 'Aiko', codeDefenseHabits: !code, cache };
        const { state } = replayChat(chat, { ...options, upTo: 7 });
        const prompt = buildStatePrompt(state, { promptOverrides: { defenseJudge: 'Judge the timing.' } });
        assert.match(prompt, /Judge the timing\./);
        assert.ok(prompt.includes(code ? 'CODE owns repetition' : 'AI owns repetition'));
        assert.equal(prompt.includes('"predictable":false'), code);
        assert.equal(replayChat(chat, options).state.party[0].hp, code ? 16 : 20);
        chat[7].extra.momentum_defense_code = !code;
        assert.equal(replayChat(chat, options).state.party[0].hp, code ? 20 : 16);
    }
});

test('both presets keep the same ownership rule with or without phase trimming', (t) => {
    const presets = [loadSimplePreset(), loadPreset()];
    if (presets.some((p) => !p)) return t.skip('Sibling MomentumRPG presets unavailable');
    const { before } = duel();
    const blocks = presets.map((p) => p.prompts.find((x) => x.identifier === 'momentum-defense').content);
    assert.equal(blocks[0], blocks[1]);
    for (const trimStatusRef of [true, false]) {
        const text = gateText(blocks[0], rulePhases(before, '', { trimStatusRef }));
        assert.match(text, /DEFENSE CONTROL/);
        assert.match(text, /In Code mode submit physical effectiveness/);
        assert.match(text, /In AI mode or without engine guidance apply at most one downgrade/);
        assert.doesNotMatch(text, /penalize repetitive habits/);
    }
});

test('the forecast removes backline protection when an earlier hit downs the last frontliner', () => {
    const state = createState({ pcName: 'Aiko', codeAutoStatuses: false });
    let index = 0;
    const send = (mes, is_user = false) => applyMessage(state, { is_user, mes }, index++);
    send(tag('JOIN', { name: 'Bo' }) + tag('ENCOUNTER', { enemies: ['Guard', 'Raider'] }));
    const [front, back] = state.party;
    front.hp = 1;
    back.pos = 'far';
    send('[SKIP]', true);
    send(tag('SKIP', { actor: 'Aiko' }));
    send('[SKIP]', true);
    send(tag('SKIP', { actor: 'Bo' }) + incoming('Guard', 'Slash') + incoming('Raider', 'Jab', 'Bo'));
    send('Aiko sidesteps. Bo parries.', true);
    const [, second] = previewDefenseBreakdown(state);
    assert.equal(second.full.damage, state.combat.attacks[1].hits[0].damage);
    assert.equal(front.downed, false, 'a simulated KO cannot affect live state');
    send(tag('DEFEND', { results: [
        { ...result('Guard', 'sidestep'), verdict: 'full' },
        { ...result('Raider', 'parry', 'Bo'), verdict: 'full' },
    ] }));
    assert.equal(front.downed, true);
    assert.equal(second.full.hpLeft, back.hp);
});

test('an interrupted tactical action has an adjusted verdict but no direct damage', () => {
    const d = duel({ attacker: 'Scout', attack: 'Radio Call', input: 'I knock his radio away.', move: 'knock radio away' });
    assert.equal(d.hp, 20);
    assert.equal(d.entry.verdict, 'glancing');
    assert.match(d.events, /partially disrupted, no damage \(repeat: clean → glancing\)/);
    assert.match(d.prompt, /TACTICAL · 0 DMG/);
    assert.match(d.prompt, /engine applies one downgrade/);
});

test('Defense Evasion Roll: pass, narrow slip (+ creative salvage), clear slip, crit fail, debuff/buff mods, and intact Cover auto-pass', () => {
    const baseState = createState({ pcName: 'Aiko', defenseEvasionRoll: true });
    const member = baseState.party[0];
    const attack = { attacker: 'Bandit', name: 'Slash', hits: [{ name: 'Aiko', damage: 6 }] };
    const attacker = { name: 'Bandit', level: 1, statuses: {} };

    // 1. Natural 1 without SHIELDED -> crit_fail (caps clean to full)
    const critFail = evaluateDefenseEvasion({ state: baseState, member, attacker, attack, roll: 1, memberLv: 1 });
    assert.equal(critFail.tier, 'crit_fail');
    assert.equal(applyEvasionCap('clean', critFail).verdict, 'full');
    assert.match(formatEvasionLog(critFail), /Evasion d10 rolled 1 vs DC 5 \(CRIT FAIL\)/);

    // 2. Narrow slip (roll 4 vs DC 5): plain clean -> glancing, creative varied:true salvages clean
    const narrow = evaluateDefenseEvasion({ state: baseState, member, attacker, attack, roll: 4, memberLv: 1 });
    assert.equal(narrow.tier, 'narrow_slip');
    assert.equal(applyEvasionCap('clean', narrow, { varied: false }).verdict, 'glancing');
    const salvaged = applyEvasionCap('clean', narrow, { varied: true, repeated: false });
    assert.equal(salvaged.verdict, 'clean');
    assert.equal(salvaged.salvaged, true);

    // 3. Clear slip (roll 2 with RATTLED -2 -> total 0 vs DC 5): hard cap at glancing even with varied:true
    const rattledMember = { ...member, statuses: { RATTLED: 1 } };
    const clearSlip = evaluateDefenseEvasion({ state: baseState, member: rattledMember, attacker, attack, roll: 2, memberLv: 1 });
    assert.equal(clearSlip.tier, 'clear_slip');
    assert.equal(applyEvasionCap('clean', clearSlip, { varied: true, repeated: false }).verdict, 'glancing');

    // 4. Attacker BLINDED (+3) turns a 2 into 5 vs DC 5 -> PASS
    const blindedFoe = { ...attacker, statuses: { BLINDED: 2 } };
    const passWithDebuff = evaluateDefenseEvasion({ state: baseState, member, attacker: blindedFoe, attack, roll: 2, memberLv: 1 });
    assert.equal(passWithDebuff.tier, 'pass');
    assert.match(formatEvasionLog(passWithDebuff), /foe BLINDED \+3/);

    // 5. Intact Cover auto-passes
    const coverPass = evaluateDefenseEvasion({
        state: baseState, member, attacker, attack, habit: { protectedBy: 'cover' }, roll: 1, memberLv: 1,
    });
    assert.equal(coverPass.tier, 'pass');
    assert.equal(coverPass.skipped, 'cover');
});

test('Defense Evasion Roll appears in pre-narration prompt and combat log, and GUARD blocks full hits & glancing statuses', () => {
    // 1. Live prompt shows EVASION ROLLS and combat log shows the transparent roll
    const state = createState({ pcName: 'Aiko', defenseEvasionRoll: true, codeAutoStatuses: false });
    applyMessage(state, { is_user: false, mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Bandit'] }) }, 0);
    applyMessage(state, { is_user: true, mes: '[SKIP]' }, 1);
    applyMessage(state, { is_user: false, mes: tag('SKIP', { actor: 'Aiko' }) + incoming('Bandit', 'Flame Slash') }, 2);
    const defPrompt = buildStatePrompt(state, { playerMessage: 'I sidestep.' });
    assert.match(defPrompt, /EVASION ROLLS \(already rolled/);
    assert.match(defPrompt, /Evasion d10 rolled \d+/);

    applyMessage(state, { is_user: true, mes: 'I sidestep.' }, 3);
    const defEvents = applyMessage(
        state,
        { is_user: false, mes: tag('DEFEND', { results: [{ ...result('Bandit', 'sidestep'), verdict: 'clean' }] }) },
        4,
    );
    const logText = defEvents.map((e) => e.text).join('\n');
    assert.match(logText, /Evasion d10 rolled \d+.*vs DC 5/, 'Transparent roll shown in combat log');

    // 2. GUARD prevents full hit and blocks glancing status effects
    const guardState = createState({ pcName: 'Aiko', defenseEvasionRoll: true, codeAutoStatuses: true });
    applyMessage(guardState, { is_user: false, mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Pyromancer'] }) }, 0);
    applyMessage(guardState, { is_user: true, mes: '[DEFEND]' }, 1);
    applyMessage(
        guardState,
        { is_user: false, mes: tag('GUARD', { actor: 'Aiko' }) + incoming('Pyromancer', 'Flame Breath') },
        2,
    );
    const guardPrompt = buildStatePrompt(guardState, { playerMessage: 'I hold my guard.' });
    assert.match(guardPrompt, /GUARD active.*glancing status debuffs blocked/i);

    applyMessage(guardState, { is_user: true, mes: 'I hold my guard.' }, 3);
    const guardEvents = applyMessage(
        guardState,
        { is_user: false, mes: tag('DEFEND', { results: [{ ...result('Pyromancer', 'hold guard'), verdict: 'full' }] }) },
        4,
    );
    const guardLog = guardEvents.map((e) => e.text).join('\n');
    assert.match(guardLog, /GUARD: full → glancing/);
    assert.match(guardLog, /GUARD blocked the glancing status effect!/);
    assert.equal(Object.keys(guardState.party[0].statuses).length, 0, 'GUARD blocked BURNING on glancing hit');

    // 3. Master Control exposes Defense Evasion Roll ON by default
    const rows = buildOwnershipRows({ settings: { enabled: true, engine: {} } });
    const row = rows.find((r) => r.id === 'defense_evasion_roll');
    assert.ok(row, 'defense_evasion_roll row present in Master Control');
    assert.equal(row.badge, 'ON (1d10)');
});

