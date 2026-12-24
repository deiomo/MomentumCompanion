import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState, applyMessage, replayChat, snapshotState, currentActor, makeRng, previewOutcome, previewTurn, waitingMembers } from '../modules/engine/core.js';
import { findChoices } from '../modules/engine/choices.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { canDemand, canFlee, command } from '../modules/engine/momentum.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';
import { checkSetup } from '../modules/setup/check.js';
import { undoRange } from '../modules/engine/undo.js';
import { fightPower } from '../modules/engine/rules.js';
import { loadPreset } from './loadPreset.mjs';

const preset = loadPreset();
const tag = (name, data = {}) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
const attack = tag('ATTACK', { attacker: 'Guard', target: 'Kai' });
const skill = (effect, verdict = 'clean', extra = {}) => tag('SKILL', { effect, verdict, ...extra });
function game(cls = 'NORMAL BATTLE', extra = {}, team = false) {
    const s = createState({ pcName: 'Kai' });
    const chat = [];
    const send = (mes, is_user = false) => {
        chat.push({ mes, is_user });
        return applyMessage(s, chat.at(-1), chat.length - 1);
    };
    if (team) send(tag('JOIN', { name: 'Rin' }));
    send(tag('ENCOUNTER', { class: cls, enemies: ['Guard'], ...extra }));
    return { s, send, user: (t) => send(t, true), chat, a: s.party[0], e: s.combat.enemies[0] };
}
test('preset imports with matching orders, story gate, setup check and choices', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const ids = preset.prompts.map((p) => p.identifier);
    assert.equal(new Set(ids).size, ids.length);
    for (const o of preset.prompt_order)
        assert.deepEqual(
            o.order.map((x) => x.identifier),
            ids,
        );
    const active = preset.prompts
        .filter((p, i) => preset.prompt_order[1].order[i].enabled)
        .map((x) => ({ ...x, enabled: true }));
    const text = active.map((p) => p.content).join('\n');
    assert.doesNotMatch(text, /VOHD_|RPG_SKILL|MERCY|UNDERTALE/i);
    const story = gateText(text, rulePhases(createState()));
    const example = story.match(/^what will you do\?\n1\. .+\n2\. .+\n3\. .+$/im);
    assert.ok(example, 'the preset includes a three-line choice menu');
    assert.equal(findChoices(example[0]).length, 3);
    assert.doesNotMatch(gateText(text, rulePhases(game().s)), /what will you do/i);
    assert.deepEqual(findChoices('What will you do?\n1. Ask\n2. Leave\n3. Hide'), ['Ask', 'Leave', 'Hide']);
    assert.ok(
        checkSetup({ settings: { enabled: true, engine: { enabled: true } }, mainApi: 'openai', prompts: active }).every(
            (x) => x.level === 'ok',
        ),
    );
});
test('prepayment, command ownership, prompt gating, deterministic replay and undo', () => {
    const { s, a, user, send, chat, e } = game();
    assert.doesNotMatch(buildStatePrompt(s), /RPG_SKILL/);
    assert.equal(a.momentum, 0);
    user('[DEFEND]');
    send(attack);
    user('sidestep');
    send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));
    assert.equal(a.momentum, 35);
    user('[SKILL Quick → Guard] Slice');
    assert.equal(a.momentum, 10);
    assert.match(buildStatePrompt(s), /Quick already paid/);
    const hp = e.hp;
    send(skill('damage', 'clean', { tier: 'Ultimate', damage: 999, targets: ['Kai'] }) + attack);
    assert.ok(hp - e.hp >= 3 && hp - e.hp <= 11);
    assert.doesNotMatch(buildStatePrompt(s), /RPG_SKILL/);
    assert.deepEqual(replayChat(chat, { pcName: 'Kai' }).state, s);
    assert.deepEqual(undoRange(chat), [6, 5]);
    assert.equal(replayChat(chat.slice(0, -2), { pcName: 'Kai' }).state.party[0].momentum, 35);
});
test('partial, fizzle, invalid and missing verdict recovery', () => {
    for (const [v, expected] of [
        ['partial', 0],
        ['fizzle', 12.5],
        [null, 25],
    ]) {
        const { user, send, a } = game();
        a.hp = 5;
        a.momentum = 25;
        user('[SKILL Quick → Kai] mend');
        send(v ? skill('heal', v) : '<!-- RPG_SKILL { -->');
        assert.equal(a.momentum, expected);
        assert.equal(a.hp, v === 'partial' ? 8 : 5);
    }
    const { user, send, a, s } = game();
    a.momentum = 25;
    for (const t of ['Strong', 'Ultimate']) {
        user('[SKILL ' + t + ' → Guard] overpower');
        send(skill('damage') + attack);
        assert.equal(a.momentum, 25);
        assert.equal(currentActor(s), a);
    }
});
test('party turn ownership, no early or duplicate attacks, guard, creative counter and repetition', () => {
    const { s, user, send, a, e } = game('BOSS', {}, true);
    user('[DEFEND]');
    send(attack);
    assert.equal(currentActor(s).name, 'Rin');
    user('[FIGHT → Guard]');
    send(tag('FIGHT', { actor: 'Kai', verdict: 'miss' }) + attack + attack);
    assert.equal(s.combat.attacks.length, 1);
    assert.equal(s.party[1].momentum, 5);
    const hp = e.hp;
    user('turn');
    send(tag('DEFEND', { target: 'Kai', move: 'turn', verdict: 'counter', varied: true }));
    assert.ok(e.hp < hp);
    assert.equal(a.momentum, 45);
    user('[SKIP]');
    send('');
    user('[SKIP]');
    send(attack);
    user('turn');
    send(tag('DEFEND', { target: 'Kai', move: 'turn', verdict: 'glancing', varied: true }));
    assert.equal(a.hp, 14);
    assert.equal(a.momentum, 35);
});
test('surrender awards XP and level gains apply to everyone and survive carry', () => {
    const { s, user, send, e } = game('NORMAL BATTLE', {}, true);
    s.xp = 30;
    e.hp = 1;
    assert.ok(canDemand(e));
    user('[DEMAND SURRENDER → Guard]');
    send(tag('SURRENDER', { verdict: 'yields' }) + attack);
    assert.equal(s.level, 2);
    assert.equal(s.xp, 0);
    assert.equal(s.party[1].maxHp, 22);
    assert.equal(s.aftermath.outcome, 'victory');
    assert.equal(s.party[0].momentum, 0);
    assert.equal(replayChat([], { carry: snapshotState(s) }).state.level, 2);
    assert.equal(fightPower(2, true), 3);
    assert.equal(fightPower(2, false), 2);
});
test('story locks and class limits survive forged tags', () => {
    for (const cls of ['NORMAL BATTLE', 'MINI-BOSS', 'BOSS', 'CLIMAX BATTLE']) {
        const { s, user, send, e, a } = game(cls, { surrender: false });
        s.level = 3;
        a.momentum = 100;
        e.hp = 1;
        assert.ok(!canDemand(e) && !canFlee(s.combat));
        user('[SKILL Ultimate → Kai] escape');
        send(skill('escape') + tag('END', { outcome: 'escape' }));
        assert.ok(s.combat);
        assert.equal(a.momentum, 50);
    }
});
test('flee is rolled before narration, no XP on escape', () => {
    const { s, user, send } = game();
    for (let i = 0; s.combat && i < 30; i++) {
        user('[FLEE]');
        const expected = s.combat.pending.success;
        send(tag('FLEE', { success: !expected }) + attack);
        assert.equal(!s.combat, expected);
        if (s.combat) {
            user('duck');
            send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));
        }
    }
    assert.equal(s.aftermath.outcome, 'escape');
    assert.equal(s.xp, 0);
});
test('revive with item preserves charge, Strong group healing and multi-target damage', () => {
    const { s, a, user, send } = game('BOSS', { enemies: ['Guard', 'Officer'] }, true);
    const ally = s.party[1];
    a.momentum = 10;
    ally.hp = 0;
    ally.downed = true;
    ally.momentum = 65;
    s.inventory.push({ name: 'Tea', qty: 1, heal: 5, consumable: true });
    user('[ITEM → Rin] Tea');
    send('');
    assert.equal(ally.hp, 5);
    assert.equal(ally.momentum, 65);
    user('[SKILL Strong → Party] Heal');
    send(skill('heal') + attack);
    assert.equal(ally.hp, 10);
    user('duck');
    send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));
    user('[SKILL Quick → All enemies] Wave');
    send(skill('damage'));
    assert.ok(s.combat.enemies.every((e) => e.hp < e.maxHp));
});
test('status duration, persuasion, skill recovery, unlock and victory', () => {
    const { s, user, send, e, a } = game();
    a.momentum = 25;
    user('[SKILL Quick → Guard] Trip');
    send(skill('status', 'clean', { status: 'stunned', name: 'Trip' }) + attack);
    assert.equal(s.combat.round, 2);
    assert.equal(a.recent[0].name, 'Trip');
    a.momentum = 100;
    user('[SKILL Ultimate → Guard] Truce');
    send(skill('persuade'));
    assert.equal(a.momentum, 100);
    s.level = 3;
    user('[SKILL Ultimate → Guard] Truce');
    send(skill('persuade'));
    assert.equal(e.state, 'yielded');
    assert.equal(s.xp, 10);
});
test('random encounters and malformed tag fuzzing', () => {
    const rng = makeRng(34),
        openRules = resolveEncounterRules({ mode: 'custom', chance: 100 }),
        themedRules = resolveEncounterRules({ mode: 'custom', chance: 100, themes: 'Duel of honour\nPrank war' });
    const open = replayChat([{ mes: 'hello', is_user: true }], { encounters: openRules }).state;
    assert.ok(open.encounter.pending.foes);
    assert.equal(open.encounter.pending.theme, null);
    const { state } = replayChat([{ mes: 'hello', is_user: true }], { encounters: themedRules });
    assert.ok(state.encounter.pending.theme);
    const bad = [null, [], {}, true, 0, 1e12, '__proto__', 'constructor', '<tag>'];
    for (let i = 0; i < 1000; i++) {
        const value = bad[Math.floor(rng() * bad.length)];
        const { s, a, user, send } = game();
        a.momentum = 25;
        user('[SKILL Quick → Guard] test');
        send(skill(value, value, { name: value, status: value }) + tag('ATTACK', { attacker: value, target: value }));
        assert.ok(s.party.every((m) => Number.isFinite(m.hp) && m.momentum >= 0 && m.momentum <= 100));
    }
});
test('alternate prefix replays consistently and history cleaner leaves visible prose intact', () => {
    const mes = tag('ENCOUNTER', { enemies: ['Guard'] });
    const other = mes.replace('RPG_', 'MOM_');
    assert.deepEqual(replayChat([{ mes }]).state, replayChat([{ mes: other }]).state);
    assert.match(buildStatePrompt(createState(), { tagPrefix: 'MOM_' }), /MOM_ENCOUNTER/);
    if (preset) {
        const pattern = preset.extensions.regex_scripts[0].findRegex;
        assert.equal(('Scene' + mes + other).replace(new RegExp(pattern.slice(1, -2), 'g'), ''), 'Scene');
    }
});
test('shield, empowered, exposure, weakened and persuasion scale with tier', () => {
    for (const [effect, key, target] of [
        ['buff', 'shielded', 'Kai'],
        ['buff', 'empowered', 'Kai'],
        ['debuff', 'weakened', 'Guard'],
        ['debuff', 'exposed', 'Guard'],
        ['persuade', null, 'Guard'],
    ]) {
        const { a, e, user, send } = game();
        a.momentum = 50;
        user('[SKILL Strong → ' + target + '] test');
        send(skill(effect, 'clean', { [effect]: key }) + attack);
        if (key) assert.equal((target === 'Kai' ? a : e).statuses[key.toUpperCase()], 2);
        else assert.equal(e.line, 55);
        user('block');
        send(tag('DEFEND', { target: 'Kai', verdict: 'full' }));
        assert.equal(a.hp, key === 'shielded' ? 17 : key === 'weakened' ? 16 : 14);
    }
});
test('party wipe clears Momentum, defeat option and safe rest recover HP', () => {
    for (const safe of [true, false]) {
        const { s, a, user, send } = game('BOSS');
        s.noGameOver = safe;
        a.hp = 1;
        user('[SKIP]');
        send(attack);
        user('fail');
        send(tag('DEFEND', { target: 'Kai', verdict: 'full' }));
        assert.equal(s.gameOver, !safe);
        assert.equal(a.momentum, 0);
        send(tag('REST'));
        assert.equal(a.hp, safe ? 20 : 0);
    }
});

test('Team SKILL command parsing supports 2+ members, shorthand, and position prefixes', () => {
    assert.deepEqual(command('[TEAM SKILL Quick (Kai + Rin) → Guard] Twin slash'), {
        action: 'SKILL',
        tier: 0,
        target: 'Guard',
        description: 'Twin slash',
        team: ['Kai', 'Rin'],
    });
    assert.deepEqual(command('[POS NEAR] [TEAM SKILL Strong (Kai + Rin + Garrick) → All enemies] Crossfire storm'), {
        action: 'SKILL',
        tier: 1,
        target: 'All enemies',
        description: 'Crossfire storm',
        team: ['Kai', 'Rin', 'Garrick'],
        pos: 'near',
    });
    assert.deepEqual(command('[TEAM SKILL Quick + Rin → Guard] Pincer strike'), {
        action: 'SKILL',
        tier: 0,
        target: 'Guard',
        description: 'Pincer strike',
        team: ['Rin'],
    });
    assert.deepEqual(command('[TEAM SKILL Quick → Guard] All-in combo'), {
        action: 'SKILL',
        tier: 0,
        target: 'Guard',
        description: 'All-in combo',
        team: ['*'],
    });
});

test('Team SKILL consumes every participant turn (none can act afterwards), scales combined damage, and matches previewOutcome', () => {
    // 1. 2-person party: Kai + Rin combine into a Quick Team SKILL -> both spend 25 M and their turn, round goes straight to enemy attack
    const { s, a, e, user, send } = game('MINI-BOSS', {}, true);
    const rin = s.party[1];
    a.momentum = 40;
    rin.momentum = 35;

    // Pre-reserve previewTurn with playerMessage sees both waiting members acting -> attacksDue: true
    assert.equal(previewTurn(s, '[TEAM SKILL Quick (Kai + Rin) → Guard] Ignite oil barrel together').attacksDue, true);
    assert.equal(rulePhases(s, '[TEAM SKILL Quick (Kai + Rin) → Guard] Ignite oil barrel together').has('attack'), true);

    user('[TEAM SKILL Quick (Kai + Rin) → Guard] Cross-slash the exposed flank');
    assert.equal(a.momentum, 15, 'Kai prepaid 25 M');
    assert.equal(rin.momentum, 10, 'Rin prepaid 25 M');
    assert.equal(previewTurn(s).attacksDue, true);

    const promptText = buildStatePrompt(s);
    assert.match(promptText, /TEAM SKILL \(Kai \+ Rin · 2-member combo, ×1\.2 synergy power/);
    assert.doesNotMatch(promptText, /Rin acts next/, 'Rin already joined the Team SKILL and must NOT be prompted for another turn');
    assert.match(promptText, /RPG_ATTACK/, 'With all waiting members participating, enemy attacks are due immediately');

    // Verify exact previewOutcome parity against actual execution
    e.hp = 14;
    const outcome = previewOutcome(s);
    const startHp = e.hp;
    const cleanExpectedKill = Boolean(outcome?.cleanKills?.includes('Guard'));

    // Also equip Guard with GUARDED & active adaptation on a separate check below, first verify clean hit & turn lock
    send(skill('damage', 'clean', { creative: true }) + (cleanExpectedKill ? '' : attack));
    if (cleanExpectedKill) {
        assert.equal(s.combat, null, 'previewOutcome predicted clean kill ending the battle');
    } else {
        assert.ok(e.hp < startHp);
        assert.equal(s.combat.phase, 'defense', 'Both Kai and Rin spent their turns, advancing directly to enemy attack / defense');
    }
    // Creative refund (+5 Quick) awarded to BOTH participants (unless combat ended and cleared/kept momentum; victory resets momentum to 0)
    if (s.combat) {
        assert.equal(a.momentum, 20);
        assert.equal(rin.momentum, 15);
    }

    // 2. 3-person party: Kai + Rin combine while Garrick does NOT join -> Kai & Rin cannot act afterwards, Garrick acts next!
    const g3 = game('BOSS', {}, true);
    g3.send(tag('JOIN', { name: 'Garrick', level: 3 }));
    const [kai3, rin3, garrick3] = g3.s.party;
    kai3.momentum = 60;
    rin3.momentum = 50;
    garrick3.momentum = 50;
    g3.e.statuses.GUARDED = 2;
    g3.e.adapt = { key: 'FIRE', label: 'Fire', hits: 2, active: true };

    assert.equal(previewTurn(g3.s, '[TEAM SKILL Strong (Kai + Rin) → Guard] Twin blaze').attacksDue, false, 'Garrick still has a turn');
    g3.user('[TEAM SKILL Strong (Kai + Rin) → Guard] Twin blaze into his flank');
    const prompt3 = buildStatePrompt(g3.s);
    assert.doesNotMatch(prompt3, /Rin acts next/);
    assert.match(prompt3, /Garrick acts next/, 'Turn skips Rin (who participated) and hands directly to Garrick');
    assert.match(prompt3, /TEAM COMBO OVERWHELM/);

    const bossBefore = g3.e.hp;
    const expectedBase =
        g3.s.combat.pending.teamRolls[0] +
        fightPower(1, true) +
        g3.s.combat.pending.teamRolls[1] +
        fightPower(1, false);
    // Strong (2.5) * 2-member Team (1.2) * Team GUARDED pierce (0.75)
    const expectedDmg = Math.max(1, Math.round(expectedBase * 2.5 * 1.2 * 0.75));

    g3.send(skill('damage', 'clean', { creative: true }));
    assert.equal(bossBefore - g3.e.hp, expectedDmg, 'Team SKILL sums both rolls+attack, applies ×1.2 combo, and pierces GUARDED at ×0.75');
    assert.equal(g3.e.statuses.GUARDED, undefined, 'GUARDED shattered');
    assert.equal(g3.e.adapt.active, false, 'Enemy single-approach adaptation shattered by Team SKILL');
    assert.deepEqual(g3.s.combat.acted, ['Kai', 'Rin'], 'Both Kai and Rin consumed their turns');
    assert.deepEqual(
        waitingMembers(g3.s).map((m) => m.name),
        ['Garrick'],
        'Only Garrick still has a turn',
    );
    assert.equal(currentActor(g3.s).name, 'Garrick');
    // Creative Strong refund (+10) went to BOTH Kai (60 - 50 + 10 = 20) and Rin (50 - 50 + 10 = 10)
    assert.equal(kai3.momentum, 20);
    assert.equal(rin3.momentum, 10);

    // On Garrick's turn, trying to pull Rin (who already acted) into another Team SKILL is rejected!
    g3.user('[TEAM SKILL Quick (Garrick + Rin) → Guard] Second combo');
    assert.equal(g3.s.combat.pending.invalid, true);
    assert.equal(garrick3.momentum, 50, 'No Momentum deducted on rejected Team SKILL');
});

test('Team SKILL refunds all participants on fizzle or missing verdict, unlocks Quick party heal & party buff, and validates partner eligibility', () => {
    // 1. Fizzle refunds half to every participant AND still consumes every participant's turn
    const fz = game('BOSS', {}, true);
    fz.a.momentum = 50;
    fz.s.party[1].momentum = 50;
    fz.user('[TEAM SKILL Strong (Kai + Rin) → Guard] Overwhelming beam');
    assert.equal(fz.a.momentum, 0);
    assert.equal(fz.s.party[1].momentum, 0);
    fz.send(skill('damage', 'fizzle') + attack);
    assert.equal(fz.a.momentum, 25, 'Kai refunded half');
    assert.equal(fz.s.party[1].momentum, 25, 'Rin refunded half');
    assert.equal(fz.s.combat.phase, 'defense', 'Even on fizzle, neither participant can take another turn afterwards');

    // 2. Missing verdict refunds 100% to every participant so turn can be retried
    const mv = game('BOSS', {}, true);
    mv.a.momentum = 25;
    mv.s.party[1].momentum = 25;
    mv.user('[TEAM SKILL Quick (Kai + Rin) → Guard] Combo');
    mv.send('Prose with broken tag <!-- RPG_SKILL { -->');
    assert.equal(mv.a.momentum, 25);
    assert.equal(mv.s.party[1].momentum, 25);
    assert.equal(currentActor(mv.s).name, 'Kai');

    // 3. Quick Team SKILL unlocks whole-party healing & whole-party buffing
    const sup = game('BOSS', {}, true);
    sup.a.hp = 10;
    sup.s.party[1].hp = 10;
    sup.a.momentum = 50;
    sup.s.party[1].momentum = 50;
    sup.user('[TEAM SKILL Quick (Kai + Rin) → Party] Harmonized renewal');
    sup.send(skill('heal', 'clean') + attack);
    assert.ok(sup.a.hp > 10 && sup.s.party[1].hp > 10, 'Quick Team SKILL heals the whole party');
    sup.user('parry');
    sup.send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));

    sup.a.momentum = 50;
    sup.s.party[1].momentum = 50;
    sup.user('[TEAM SKILL Quick (Kai + Rin) → Party] Linked shield wall');
    sup.send(skill('buff', 'clean', { buff: 'shielded' }) + attack);
    assert.ok(sup.a.statuses.SHIELDED > 0 && sup.s.party[1].statuses.SHIELDED > 0, 'Team SKILL buffs the whole standing party');

    // 4. Rejects when partner lacks Momentum, is SILENCED, is DOWNED, or is under LV 3 for Ultimate
    const val = game('BOSS', {}, true);
    val.a.momentum = 100;
    val.s.party[1].momentum = 20;
    val.user('[TEAM SKILL Quick (Kai + Rin) → Guard] Short momentum');
    assert.equal(val.s.combat.pending.invalid, true);
    assert.equal(val.a.momentum, 100);

    val.s.party[1].momentum = 100;
    val.s.party[1].statuses.SILENCED = 1;
    val.user('[TEAM SKILL Quick (Kai + Rin) → Guard] Silenced partner');
    assert.equal(val.s.combat.pending.invalid, true);

    delete val.s.party[1].statuses.SILENCED;
    val.s.level = 3; // Kai is LV 3, but Rin's individual level is still 1!
    val.user('[TEAM SKILL Ultimate (Kai + Rin) → Guard] Underleveled partner Ultimate');
    assert.equal(val.s.combat.pending.invalid, true);
});

