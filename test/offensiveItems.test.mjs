import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, snapshotState, previewChatAction, parseFixCommand, previewOffensiveItem, previewTurn } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { chatProfile } from '../modules/engine/interpretation.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const ai = (mes, fixes = []) => ({ is_user: false, mes, extra: { momentum_fixes: fixes } });
const user = mes => ({ is_user: true, mes });
const tag = (key, data) => '<!-- RPG_' + key + ' ' + JSON.stringify(data) + ' -->';
const give = (item, data = {}) => tag('GIVE', { item, qty: 2, ...data });
const use = (item, target, data = {}) => tag('ITEM', { item, actor: 'Sol', target, ...data });
const bomb = 'Small Bomb';
const all = 'All enemies';
const setup = (items = give(bomb), fixes = [], solo = false) => ai(
    (solo ? '' : tag('JOIN', { name: 'Mira' })) + items +
    tag('ENCOUNTER', { ambush: false, enemies: ['Raider', 'Scout'].map(name => ({ name, size: 'strong' })) }),
    [{ op: 'momentum', target: 'Sol', value: 0 }, ...fixes]);
// The structured engine forecasts a registered stack before the reply.
// Hybrid item verdicts have their own coverage in hybridCombat.test.mjs.
const run = (chat, settings = {}) => replayChat(chat, { pcName: 'Sol', ...chatProfile('hybrid'),
    codeAutoStatuses: true, codeGearScaling: false, forgiving: true, ambushes: true, enemyTraits: false, ...settings }).state;
const damage = state => state.combat.enemies.map(e => e.maxHp - e.hp);
const result = s => ({ damage: damage(s), qty: s.inventory.map(i => i.qty), acted: s.combat.acted,
    momentum: s.party.map(m => m.momentum), statuses: s.combat.enemies.map(e => e.statuses) });

test('HUD, chat and AI decisions spend one item and the active turn at zero Momentum', () => {
    const start = setup();
    const repeated = use(bomb, 'Scout', { damage: 9999, inflict: 'STUNNED' }).repeat(2) +
        tag('TAKE', { item: bomb }) + tag('STATUS', { target: 'Scout', status: 'STUNNED' });
    const expected = run([start, user('[Sol ITEM → Scout] Small Bomb'), ai('Boom.')]);
    assert.deepEqual(damage(expected), [0, 6]);
    assert.deepEqual(expected.combat.acted, ['Sol']);
    assert.equal(expected.inventory[0].qty, 1);
    assert.equal(expected.party[0].momentum, 0);
    for (const mode of ['code', 'hybrid', 'ai']) for (const chatRecovery of ['strict', 'conservative']) {
        const opts = { ...chatProfile(mode), chatRecovery };
        const input = 'I throw my Small Bomb at the Scout.';
        const before = run([start], opts);
        assert.match(previewChatAction(before, input), /Small Bomb ×2 → Scout.*0 M/);
        assert.equal(before.inventory[0].qty, 2);
        const after = run([start, user(input), ai(repeated)], opts);
        assert.deepEqual(result(after), result(expected));
    }
});

test('area aim scales damage per foe, costs one charge, and matches the GM forecast', () => {
    const chat = [setup(), user('I lob my Small Bomb at all enemies!')];
    const s = run(chat);
    const before = structuredClone(s);
    const forecast = previewOffensiveItem(s);
    const prompt = buildStatePrompt(s);
    assert.deepEqual(s, before);
    assert.match(prompt, /Confirmed ITEM result/);
    assert.match(prompt, /"target":"All enemies"/);
    const after = run([...chat, ai('Boom!')]);
    assert.deepEqual(damage(after), [4, 4]);
    assert.equal(after.inventory[0].qty, 1);
    assert.deepEqual(forecast.foes.map(e => e.hp), after.combat.enemies.map(e => e.hp));
    const high = run([setup(give(bomb), [{ op: 'lv', target: 'Sol', value: 4 }]), user('[ITEM → Scout] Small Bomb'), ai('Boom!')]);
    assert.ok(damage(high)[1] > 6);
});

test('a lethal area attack ends the battle and forecasts no retaliation', () => {
    const chat = [setup(give(bomb, { qty: 1 }), ['Raider', 'Scout'].map(target => ({ op: 'hp', target, value: 1 })), true),
        user('[ITEM → All enemies] Small Bomb')];
    const state = run(chat);
    assert.match(buildStatePrompt(state), /Victory. End the battle after RPG_ITEM/);
    assert.equal(previewTurn(state).attacksDue, false);
    const after = run([...chat, ai(use(bomb, all) + tag('ATTACK', { attacker: 'Scout', target: 'Sol', name: 'Slash' }))]);
    assert.equal(after.combat, null);
    assert.equal(after.aftermath.outcome, 'victory');
    assert.equal(after.inventory.length, 0);
});

test('utility items blind without damage, and explicit statuses work with automatic procs disabled', () => {
    for (const item of ['Flashbang', 'Smoke Bomb', 'Prism of Silence']) {
        const custom = item.startsWith('Prism');
        const start = setup(give(item, custom ? { offense: 'area', damage: false, inflict: 'BLINDED' } : {}));
        const after = run([start, user('[ITEM → All enemies] ' + item), ai('A flash!')], { codeAutoStatuses: false });
        assert.deepEqual(damage(after), [0, 0]);
        assert.deepEqual(after.combat.enemies.map(e => e.statuses.BLINDED), [1, 1]);
        assert.equal(after.inventory[0].qty, 1);
    }
});

test('elemental items use existing combo rules exactly once and honor the switch', () => {
    for (const [name, prime, label, status] of [['Shock Grenade', 'CHILLED', 'Conductive Shock', 'STUNNED'],
        ['Fire Bomb', 'POISONED', 'Volatile Ignition', 'BURNING']]) {
        const start = setup(give(name));
        start.mes += tag('STATUS', { status: prime, target: 'Raider', turns: 2 });
        const chat = [start, user('[ITEM → Raider] ' + name), ai('Bang!')];
        const on = run(chat);
        assert.equal(on.lastEvents.filter(e => e.text.includes(label)).length, 1);
        assert.ok(on.combat.enemies[0].statuses[status]);
        const off = run(chat, { codeAutoStatuses: false });
        assert.ok(!off.combat.enemies[0].statuses[status]);
        assert.ok(damage(on)[0] > damage(off)[0]);
    }
});

test('reject missing stock, friendly fire, wrong side, invalid scope, aborted and hypothetical throws', () => {
    const start = setup(give(bomb) + give('Throwing Knife') + give('Medkit', { heal: 6 }));
    const before = result(run([start]));
    for (const text of ['[ITEM → Mira] Small Bomb', '[ITEM → Ghost] Small Bomb', '[ITEM → All enemies] Throwing Knife',
        '[ITEM → Scout] Medkit', '[ITEM → Raider] Missing Bomb', 'I throw a missing bomb at Scout.',
        'I throw my Small Bomb at Mira.', 'I throw my Small Bomb at everyone except Scout.',
        'I throw my Small Bomb at Scout if he moves.', 'I do not throw my Small Bomb at Scout.',
        'I throw my Small Bomb at Scout. Actually, cancel that.', 'Should I throw my Small Bomb at Scout?',
        'I throw my Small Bomb at Scout, but I stop.', 'I think about throwing my Small Bomb at Scout.',
        'I toss the Small Bomb to Mira for later.', 'I plan to lob my Small Bomb at the Scout.']) {
        const after = run([start, user(text), ai(use(bomb, 'Scout') + tag('TAKE', { item: bomb }))]);
        assert.deepEqual(result(after), before, text);
    }
});

test('AI may resolve ambiguous carried items and foreign-language uses without overriding named choices', () => {
    const start = setup(give(bomb) + give('Fire Bomb') + give('雪の印', { offense: 'single', inflict: 'CHILLED' }));
    const before = result(run([start]));
    const input = user('I throw a bomb at Scout.');
    const valid = run([start, input, ai(use('Fire Bomb', 'Scout'))]);
    assert.deepEqual(valid.inventory.map(i => i.qty), [2, 1, 2]);
    for (const bad of [use('Fire Bomb', 'Raider'), use('Fire Bomb', all), use('雪の印', 'Scout'), use('Fire Bomb', 'Scout', { targets: ['Raider'] }), '…']) {
        assert.deepEqual(result(run([start, input, ai(bad)])), before);
    }
    const foreign = run([start, user('雪の印を偵察兵に投げる。'), ai(use('雪の印', 'Scout'))]);
    assert.equal(foreign.combat.enemies[1].statuses.CHILLED, 1);
    assert.equal(foreign.inventory[2].qty, 1);
});

test('offensive items are unavailable as free story or defensive actions', () => {
    const story = [ai(give(bomb))];
    const defense = [ai(give(bomb) + tag('ENCOUNTER', { ambush: true, enemies: ['Raider'] }) +
        tag('ATTACK', { attacker: 'Raider', name: 'Slash', target: 'Sol' }))];
    for (const chat of [story, defense]) {
        const after = run([...chat, user('I use the Small Bomb on myself.'), ai(use(bomb, 'Sol'))]);
        assert.equal(after.inventory[0].qty, 2);
        if (after.combat) assert.deepEqual(damage(after), [0]);
    }
});

test('manual, purchased and unusual stacks retain effects across carry, deletion and cached replay', () => {
    const custom = parseFixCommand('give Rune of Winter x2 offense single inflict CHILLED status-only');
    const first = run([ai(tag('GOLD', { amount: 100 }) + tag('TRADE', { side: 'buy', item: 'Spark Coil', qty: 2,
        total: 50, offense: 'area', inflict: 'SHOCKED' }), [custom])]);
    assert.equal(first.inventory[0].offense, 'area');
    assert.equal(first.inventory[1].damage, false);
    const opts = { carry: snapshotState(first), cache: {} };
    const start = setup('');
    const chat = [start, user('[ITEM → Scout] Rune of Winter'), ai('Ice.')];
    const after = run(chat, opts);
    assert.equal(after.inventory[0].inflict, 'SHOCKED');
    assert.equal(after.inventory[1].qty, 1);
    assert.deepEqual(damage(after), [0, 0]);
    assert.equal(after.combat.enemies[1].statuses.CHILLED, 1);
    assert.equal(run(chat.slice(0, 1), opts).inventory[1].qty, 2);
    assert.deepEqual(run(chat, opts), after);
});

test('equipment and noncombat names never turn into offensive consumables', () => {
    const s = run([ai(give('Grenade Launcher', { slot: 'ranged' }) + give('Bath Bomb') +
        give('Small Bomb', { slot: 'quest' }) + give('Throwing Knife', { slot: 'weapon' }) +
        give('Fire Bomb', { consumable: false }) + give('Smoke Bomb', { heal: 4 }))]);
    assert.ok(s.inventory.every(i => !i.offense));
});

for (const [name, preset] of [['Simple', loadSimplePreset()], ['Unlimited', loadPreset()]]) {
    test(name + ' describes offensive items in player turns and limits defense to support', { skip: !preset }, () => {
        const text = id => preset.prompts.find(p => p.identifier === id).content;
        assert.match(text('momentum-bridge'), /"offense":"area"/);
        assert.match(text('momentum-bridge'), /one item and one action, zero Momentum/i);
        assert.match(text('momentum-classes'), /opens combat with a carried offensive item.*RPG_ITEM.*playerAmbush/);
        assert.match(text('momentum-defense'), /save offensive items for a player turn/);
    });
}

test('a throw in a follow-up clause never replaces the first action', () => {
    const first = run([setup(), user('I attack Scout. Then I throw my Small Bomb at Scout.')]);
    assert.equal(first.combat.pending.action, 'FIGHT');
    const after = run([setup(), user('I throw my Small Bomb at Scout then punch Raider.'), ai('Boom.')]);
    assert.deepEqual(damage(after), [0, 6]);
    assert.equal(after.inventory[0].qty, 1);
});

test('stuns suppress the forecast and exactly one enemy phase, even with an extra AI attack', () => {
    const chat = [setup(give('Stun Grenade'), [], true), user('[ITEM → All enemies] Stun Grenade')];
    const before = run(chat);
    assert.equal(previewTurn(before).attacksDue, false);
    assert.match(buildStatePrompt(before), /STUNNED/);
    const after = run([...chat, ai(tag('ATTACK', { attacker: 'Raider', target: 'Sol', name: 'Slash' }))]);
    assert.equal(after.combat.round, 2);
    assert.equal(after.combat.phase, 'player');
    assert.ok(after.combat.enemies.every(e => !e.statuses.STUNNED));
    assert.deepEqual(damage(after), [0, 0]);
    assert.equal(after.inventory[0].qty, 1);
});

test('an interrupted throw or a conflicting chat decision leaves the turn open', () => {
    const start = setup();
    for (const reply of ['You fail to throw the bomb.', use(bomb, 'Scout'), use(bomb, all), use(bomb, 'Raider', { actor: 'Mira' })]) {
        const s = run([start, user('I hurl the Small Bomb at Raider.'), ai(reply)]);
        assert.deepEqual(result(s), result(run([start])));
    }
});

test('a companion can spend the last dart without borrowing the PC’s turn, Momentum or weapon stats', () => {
    const start = setup(give('Poison Dart', { qty: 1 }), [{ op: 'momentum', target: 'Mira', value: 0 }]);
    const chat = [start, user('[DEFEND]'), ai(tag('GUARD', { actor: 'Sol' }))];
    const before = run(chat);
    const after = run([...chat, user('[Mira ITEM → Raider] Poison Dart'), ai(use('Poison Dart', 'Raider', { actor: 'Mira' }))]);
    assert.equal(after.inventory.length, 0);
    assert.equal(after.party[1].momentum, 0);
    assert.equal(after.party[0].momentum, before.party[0].momentum);
    assert.deepEqual(damage(after), [6, 0]);
    assert.equal(after.combat.enemies[0].statuses.POISONED, 1);
});

test('a matching support item keeps priority over a shared word in a bomb name', () => {
    const start = setup(give('Mist', { heal: 4 }) + give('Mist Bomb'), [{ op: 'hp', target: 'Mira', value: 4 }]);
    const after = run([start, user('I use Mist on Mira.'), ai('The mist settles.')]);
    assert.deepEqual(after.inventory.map(i => i.qty), [1, 2]);
    assert.ok(after.party[1].hp > 4);
    assert.deepEqual(damage(after), [0, 0]);
});
