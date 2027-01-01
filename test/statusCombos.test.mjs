import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, previewDamageBreakdown, previewDefenseBreakdown, previewOffensiveItem } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { PURE_AI_DEFAULTS } from '../modules/engine/interpretation.js';
import { detectSkillSynergy, detectEnemyAttackSynergy, SETUP_COMBOS, SETUP_STATUSES, inferSkillStatus, normalizeStatusName, statusInfo, SYNERGY_MULTS } from '../modules/engine/rules.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (name, data = {}) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
const moves = [
    ['SOAKED', 'Ice lance', 'Snap Freeze', 'SLOWED', 'BOUND', 1, 1.2],
    ['SOAKED', 'Lightning bolt', 'Short Circuit', 'SHOCKED', 'CONCUSSED', 1, 1.25],
    ['OILED', 'Flame burst', 'Flashover', 'BURNING', 'BURNING', 3, 1.3],
    ['OILED', 'Trip', 'Slip Up', 'OFF-BALANCE', 'BOUND', 1, 1.15],
    ['BRITTLE', 'Hammer slam', 'Fault Line', 'EXPOSED', 'SUNDERED', 1, 1.3],
    ['BRITTLE', 'Sword slash', 'Splinter', 'BLEEDING', 'BLEEDING', 2, 1.2],
    ['UNNERVED', 'Psychic scream', 'Panic Spiral', 'CONFUSED', 'RATTLED', 1, 1.15],
    ['UNNERVED', 'Grapple', 'Shakedown', 'DISARMED', 'DISARMED', 1, 1.2],
];
const status = (target, status) => tag('STATUS', { target, status, turns: 2 });

function fight(settings = {}, prep = '') {
    const state = createState({ pcName: 'Kai', baseMaxHp: 100, ...settings });
    let index = 0;
    const send = (mes, is_user = false) => applyMessage(state, { mes, is_user }, index++);
    const user = mes => send(mes, true);
    send(prep + tag('ENCOUNTER', { enemies: ['Guard'] }));
    const actor = state.party[0], foe = state.combat.enemies[0];
    actor.momentum = 100;
    foe.hp = foe.maxHp = 200;
    return { state, actor, foe, send, user };
}

function incoming(setup, name, settings = {}, prep = '') {
    const f = fight(settings, prep);
    f.send(status('Kai', setup));
    f.user('[SKIP]');
    f.send(tag('SKIP') + tag('ATTACK', { attacker: 'Guard', target: 'Kai', name }));
    return f;
}

for (const [setup, name, label, enemy, party, turns, mult] of moves) {
    test(label + ' on a skill consumes only the matched condition and agrees with the forecast', () => {
        const { state, foe, send, user } = fight();
        send(status('Guard', setup) + status('Guard', 'MARKED'));
        assert.equal(detectSkillSynergy({ target: foe, skillText: name }).mult, mult);
        user('[SKILL Quick → Guard] ' + name);
        assert.ok(buildStatePrompt(state).includes(label));
        const predicted = previewDamageBreakdown(state).targets[0].outcomes.find(o => o.verdict === 'clean');
        assert.equal(foe.statuses[setup], 2);
        const events = send(tag('SKILL', { name, effect: 'damage', verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Guard', target: 'Kai', name: 'Strike' }));
        assert.ok(events.some(e => e.text.includes(label)));
        assert.equal(foe.hp, predicted.hpLeft);
        assert.ok(foe.statuses[enemy] > 0);
        assert.ok(foe.statuses.MARKED > 0);
        assert.equal(foe.statuses[setup], undefined);
    });

    test(label + ' against the party waits for defense, respects clean avoids and applies once', () => {
        for (const verdict of ['full', 'glancing', 'clean', 'counter']) {
            const { state, actor, send, user } = incoming(setup, name);
            user('Sidestep left');
            const forecast = previewDefenseBreakdown(state)[0][verdict];
            assert.equal(actor.statuses[setup], 2);
            const events = send(tag('DEFEND', { results: [{ attacker: 'Guard', target: 'Kai', verdict, move: 'sidestep left' }] }));
            const landed = verdict === 'full' || verdict === 'glancing';
            assert.equal(events.filter(e => e.text.includes(label)).length, Number(landed), verdict);
            assert.equal(Boolean(actor.statuses[setup]), !landed, verdict);
            assert.equal(actor.statuses[party], landed ? Math.max(1, turns - Number(verdict === 'glancing')) : undefined);
            const impact = events.find(e => e.text.includes(' vs Kai:'));
            assert.ok(impact.detail.endsWith('→ ' + forecast.damage), impact.detail);
        }
    });
}

test('both presets, skill inference, HUD help and defaults cover each new effect', () => {
    for (const preset of [loadSimplePreset(), loadPreset()].filter(Boolean)) {
        const list = preset.prompts.find(p => p.identifier === 'momentum-statuses').content;
        for (const combo of SETUP_COMBOS) assert.ok(list.includes(combo.label));
        for (const name of [...SETUP_STATUSES, 'FINISHER', 'STEADFAST']) assert.ok(list.includes(name));
    }
    for (const [word, expected] of [['Drench', 'SOAKED'], ['Oil spray', 'OILED'], ['Crystallize', 'BRITTLE'], ['Unnerving gaze', 'UNNERVED']]) {
        assert.equal(inferSkillStatus(word), expected);
        for (const isEnemy of [true, false]) {
            assert.equal(normalizeStatusName(expected, { isEnemy }), expected);
            assert.ok(!statusInfo(expected, isEnemy).includes('story status'));
        }
    }
    for (const row of SETUP_COMBOS) assert.ok(SYNERGY_MULTS[row.id] > 1);
});

test('an insulated accessory blocks the Short Circuit combo and preserves the setup', () => {
    const gear = tag('EQUIP', { item: 'Safety band', slot: 'accessory', resist: ['CONCUSSED'] });
    const { state, actor, send, user } = incoming('SOAKED', 'Lightning', {}, gear);
    const forecast = previewDefenseBreakdown(state)[0].full;
    user('I stand still');
    const events = send(tag('DEFEND', { target: 'Kai', verdict: 'full' }));
    assert.ok(events.some(e => e.text.includes('warded off Short Circuit')));
    assert.ok(actor.statuses.SOAKED);
    assert.equal(actor.statuses.CONCUSSED, undefined);
    assert.equal(actor.hp, forecast.hpLeft);
});

test('Hybrid permits explicit setups, explicit-only mode and fizzles leave them intact', () => {
    for (const enabled of [false, true]) for (const verdict of ['clean', 'fizzle']) {
        const { user, send, foe } = fight({ contextualCombat: true, codeAutoStatuses: false, codeStatusCombos: enabled });
        send(status('Guard', 'SOAKED'));
        user('[SKILL Quick → Guard] Ice lance');
        send(tag('SKILL', { actor: 'Kai', name: 'Ice lance', effect: 'damage', verdict }));
        const triggered = enabled && verdict === 'clean';
        assert.equal(Boolean(foe.statuses.SLOWED), triggered);
        assert.equal(Boolean(foe.statuses.SOAKED), !triggered);
    }
});

test('a damaging item can spend a setup and its preview cannot consume inventory', () => {
    const { user, send, state, foe } = fight({}, tag('GIVE', { item: 'Fire Bomb', qty: 2 }));
    send(status('Guard', 'OILED'));
    user('[ITEM → Guard] Fire Bomb');
    const forecast = previewOffensiveItem(state);
    assert.match(forecast.summary, /Flashover/);
    assert.equal(state.inventory[0].qty, 2);
    assert.equal(foe.statuses.OILED, 2);
    send(tag('ITEM', { item: 'Fire Bomb', target: 'Guard' }));
    assert.equal(state.inventory[0].qty, 1);
    assert.equal(foe.statuses.OILED, undefined);
    assert.equal(foe.statuses.BURNING, 3);
    assert.equal(foe.hp, forecast.foes[0].hp);
});

test('FINISHER only boosts wounded targets, and BRITTLE stacks on basic melee hits', () => {
    function hit(hp, finisher, brittle) {
        const { state, user, foe, send } = fight({}, tag('EQUIP', { slot: 'weapon', item: 'Saber', atk: 8 }));
        foe.hp = hp;
        if (finisher) send(status('Kai', 'FINISHER'));
        if (brittle) send(status('Guard', 'BRITTLE'));
        user('[FIGHT → Guard]');
        state.combat.pending.roll = 6;
        const row = previewDamageBreakdown(state).targets[0].outcomes.find(o => o.verdict === 'hit');
        send(tag('FIGHT', { target: 'Guard', verdict: 'hit' }));
        assert.equal(foe.hp, row.hpLeft);
        return row.damage;
    }
    const base = hit(70, false, false);
    assert.equal(hit(71, true, false), base);
    assert.equal(hit(70, true, false), Math.round(base * 1.3));
    assert.equal(hit(70, true, true), Math.round(base * 1.3 * 1.2));
});

test('STEADFAST reduces only glancing damage and BRITTLE increases only full hits', () => {
    const { state, send } = incoming('BRITTLE', 'Strike');
    const before = previewDefenseBreakdown(state)[0];
    send(status('Kai', 'STEADFAST'));
    const after = previewDefenseBreakdown(state)[0];
    assert.equal(after.full.damage, 36);
    assert.equal(before.full.damage, after.full.damage);
    assert.equal(before.glancing.damage, 20);
    assert.equal(after.glancing.damage, 14);
});

test('water and oil change burning ticks, with a minimum of one and no compound penalty', () => {
    function tick(effects) {
        const { user, actor, send } = fight();
        send(['BURNING', ...effects].map(s => status('Kai', s)).join(''));
        user('[SKIP]');
        send(tag('SKIP') + tag('ATTACK', { attacker: 'Guard', target: 'Kai', name: 'Strike' }));
        user('Dodge left');
        send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));
        return actor.maxHp - actor.hp;
    }
    const base = tick([]);
    assert.ok(base >= 2 && base <= 4);
    assert.equal(tick(['SOAKED']), Math.max(1, base - 2));
    assert.equal(tick(['OILED']), base + 2);
    assert.equal(tick(['OILED', 'SOAKED']), base);
});

test('UNNERVED makes the speaker less persuasive and the listener easier to sway', () => {
    const talk = target => {
        const { foe, send, user } = fight();
        send(target ? status(target, 'UNNERVED') : 'A pause.');
        user('[TALK → Guard] Offer safe passage.');
        send(tag('TALK', { actor: 'Kai', target: 'Guard', verdict: 'meaningful' }));
        return foe.resolve;
    };
    const base = talk();
    assert.ok(talk('Guard') > base);
    assert.ok(talk('Kai') < base);
});

test('a solo Quick setup survives the round boundary for the next skill', () => {
    const { user, send, foe } = fight();
    user('[SKILL Quick → Guard] Water jet');
    send(tag('SKILL', { name: 'Water jet', effect: 'status', verdict: 'clean' }) +
        tag('ATTACK', { attacker: 'Guard', target: 'Kai', name: 'Strike' }));
    user('Roll away');
    send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));
    assert.equal(foe.statuses.SOAKED, 1);
    user('[SKILL Quick → Guard] Lightning bolt');
    send(tag('SKILL', { name: 'Lightning bolt', effect: 'damage', verdict: 'clean' }));
    assert.ok(foe.statuses.SHOCKED);
    assert.equal(foe.statuses.SOAKED, undefined);
});

test('only matching moves spend a setup, even in a wet or flammable arena', () => {
    const target = { statuses: { OILED: 1, UNNERVED: 2, SOAKED: 1 } };
    const skill = (skillText, objects = []) => detectSkillSynergy({ target, skillText, env: { objects } });
    for (const move of ['Rifle fire', 'Fire my pistol', 'Sand', 'Triple slash']) {
        assert.equal(skill(move), null, move);
        assert.equal(detectEnemyAttackSynergy({ member: target, attackName: move, attackerName: 'Fire Guard' }), null, move);
    }
    assert.equal(detectEnemyAttackSynergy({ member: target, attackName: 'Jab', attackerName: 'Fire Guard' }), null);
    assert.equal(skill('Shove').consumeStatus, 'OILED');
    assert.equal(skill('Disarm').consumeStatus, 'UNNERVED');
    assert.equal(skill('Fireball', ['Oil barrel']).label, 'Flashover');
    assert.equal(skill('Lightning', ['Puddle']).label, 'Short Circuit');
});

test('Pure AI keeps reported damage and does not apply a second outcome', () => {
    const { user, send, foe } = fight(PURE_AI_DEFAULTS);
    foe.statuses.SOAKED = 2;
    user('[SKILL Quick → Guard] Lightning bolt');
    send(tag('SKILL', { actor: 'Kai', name: 'Lightning bolt', verdict: 'clean', targets: ['Guard'],
        changes: [{ target: 'Guard', hp: -11 }] }));
    assert.equal(foe.hp, 189);
    assert.equal(foe.statuses.SHOCKED, undefined);
    assert.ok(foe.statuses.SOAKED);
});

test('an Oil Bomb sets up a solo follow-up after defense with automatic statuses on', () => {
    for (const codeAutoStatuses of [true, false]) {
        const { user, send, foe } = fight({ codeAutoStatuses }, tag('GIVE', { item: 'Oil Bomb', qty: 1 }));
        user('[ITEM → Guard] Oil Bomb');
        send(tag('ITEM', { target: 'Guard', item: 'Oil Bomb' }) +
            tag('ATTACK', { attacker: 'Guard', target: 'Kai', name: 'Strike' }));
        user('Dodge');
        send(tag('DEFEND', { target: 'Kai', verdict: 'clean' }));
        assert.equal(Boolean(foe.statuses.OILED), codeAutoStatuses);
    }
});
