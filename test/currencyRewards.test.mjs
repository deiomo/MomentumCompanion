import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, parseFixCommand, snapshotState } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { rewardBase, victoryReward, REWARD_MULTIPLIER } from '../modules/engine/rules.js';

const event = (type, data) => ({ is_user: false, mes: '<!-- RPG_' + type + ' ' + JSON.stringify(data) + ' -->' });
const setup = (currency, mealPrice) => event('SETUP', { currency, mealPrice });
const play = (chat, opts = {}) => replayChat(chat, { pcName: 'El', ...opts }).state;
const win = [
    event('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Mara' }] }),
    event('JOIN', { name: 'Mara' }),
];

test('whole-unit local payouts keep the old dice distribution and encounter multipliers', () => {
    for (const [cls, mult] of Object.entries(REWARD_MULTIPLIER)) {
        for (let roll = 7; roll <= 25; roll++) {
            assert.equal(victoryReward(roll, cls), roll * mult);
            assert.equal(victoryReward(roll, cls, 1600), roll * mult * 100);
        }
    }
    assert.equal(victoryReward(7, 'NORMAL BATTLE', 1), 1);
    assert.equal(victoryReward(16, 'BOSS', 80000), 240000);
    assert.equal(victoryReward(25, 'CLIMAX BATTLE', 1_000_000_000), 4687500000);
});

test('real and fictional economies use the first local estimate without awarding or spending money', () => {
    for (const [unit, price] of [['¥', 1600], ['銅貨', 55], ['station credits', 67000], ['shells', 3]]) {
        const state = play([setup(unit, price), setup(unit, 9)]);
        assert.equal(state.currency, unit);
        assert.equal(state.rewardBase, price);
        assert.equal(state.gold, 0);
        assert.match(buildStatePrompt(state), /Never repeat the reward/);
    }
    assert.equal(play([setup('coins', 4), setup('zeds', 300)]).rewardBase, 300);
    assert.match(buildStatePrompt(play([setup('yen')])), /mealPrice/);
    for (const value of [true, null, {}, 1.2, 0, -1, '1e3', Infinity, 1000000001]) assert.equal(rewardBase(value), null);
});

test('victory money scales independently of XP, item rolls and story transactions', () => {
    const old = play([setup('yen'), ...win]);
    const now = play([setup('yen', 1600), ...win]);
    assert.ok(old.gold >= 7 && old.gold <= 25);
    assert.equal(now.gold, 100 * old.gold);
    assert.equal(now.aftermath.gold, now.gold);
    assert.equal(now.xp, old.xp);
    assert.equal(now.aftermath.drop, old.aftermath.drop);
    assert.equal(play([setup('yen', 1600), event('GOLD', { amount: 400 }), event('GOLD', { amount: -125 })]).gold, 275);
});

test('manual reward corrections are prospective, swipe-safe and carried forward', () => {
    const fix = value => ({ extra: { momentum_fixes: [parseFixCommand('reward ' + value)] }, is_user: false, mes: 'Camp.' });
    const cache = {};
    const chat = [setup('credits', 5), ...win];
    const old = play(chat, { cache }).gold;
    chat.push(fix(300), setup('credits', 1));
    const manual = play(chat, { cache });
    assert.equal(manual.gold, old);
    assert.equal(manual.rewardBase, 300);
    const carry = snapshotState(manual);
    assert.ok(carry);
    const resumed = play([setup('credits', 2)], { carry: { ...carry, gold: 200000000 } });
    assert.equal(resumed.rewardBase, 300);
    assert.equal(resumed.gold, 200000000);
    assert.equal(play([fix('auto'), setup('credits', 17)], { carry }).rewardBase, 17);
    chat.splice(3, 1);
    assert.equal(play(chat, { cache }).rewardBase, 5);
    assert.equal(parseFixCommand('reward -1'), null);
});

test('currency aliases preserve the first local meal price and payout, including after carry', () => {
    for (const names of [['JPY', '¥', 'yen', '円'], ['EUR', '€', 'euros'], ['KRW', '₩', 'won']]) {
        const start = [setup(names[0], 900)];
        const chat = [...start, ...names.slice(1).map(label => setup(label))];
        assert.equal(play(chat).rewardBase, 900);
        // Match reply indexes so the victory uses the same dice.
        const baseline = names.map(() => setup(names[0], 900));
        assert.equal(play([...chat, ...win]).gold, play([...baseline, ...win]).gold);
        assert.equal(play([...chat, setup(names[0], 2)]).rewardBase, 900);
    }
    const unit = event('SETUP', { currency: 'Lunar chits', currencyAliases: ['LC', '月貨'], mealPrice: 2500 });
    const carry = snapshotState(play([unit, setup('LC')]));
    assert.equal(play([setup('月貨', 5)], { carry }).rewardBase, 2500);
    assert.equal(play([setup('station dollars', 77)], { carry }).rewardBase, 77);
    assert.equal(play([setup('JPY', 900), setup('¥'), setup('CNY', 25)]).rewardBase, 25);
});

const shop = (side, item, total, extra = {}) => event('TRADE', { side, item, total, ...extra });
const cash = amount => event('GOLD', { amount });
const pass = event('GIVE', { item: 'Entry Pass', slot: 'item' });
const bundle = (...messages) => ({ is_user: false, mes: messages.map(m => m.mes).join('\n') });
const user = mes => ({ mes, is_user: true });

test('a purchase or sale commits the exact stack and total together, including cached undo', () => {
    const cache = {};
    const chat = [cash(100), shop('buy', 'Entry Pass', 90, { qty: 2, slot: 'item' })];
    const bought = play(chat, { cache });
    assert.equal(bought.gold, 10);
    assert.equal(bought.inventory[0].qty, 2);
    chat.push(shop('sell', 'Entry Pass', 60, { qty: 3 }));
    assert.deepEqual(play(chat, { cache }).inventory, bought.inventory);
    assert.equal(play(chat, { cache }).gold, 10);
    chat.push(shop('sell', 'Entry Pass', 60, { qty: 2 }));
    assert.equal(play(chat, { cache }).gold, 70);
    assert.deepEqual(play(chat, { cache }).inventory, []);
    chat.splice(2);
    assert.deepEqual(play(chat, { cache }), bought);
    for (const val of [0, -2, 1.3, true, '1e4', [], null, Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal(play([cash(100), shop('buy', 'Entry Pass', val)]).inventory.length, 0);
    }
    const full = event('GIVE', { item: 'Entry Pass', qty: 99 });
    const maxed = play([...Array(11).fill(full), cash(100), shop('buy', 'Entry Pass', 50)]);
    assert.equal(maxed.gold, 100);
    const potion = shop('buy', 'Tonic', 10, { heal: true });
    assert.ok(play([cash(20), potion]).inventory[0].heal > 0);
    const sword = shop('buy', 'Iron Sword', 120, { slot: 'weapon', equip: true });
    assert.ok(play([cash(120), sword]).party[0].equipment.weapon);
    assert.ok(!play([cash(10), bundle(sword, event('EQUIP', { item: 'Iron Sword', slot: 'weapon' }))]).party[0].equipment.weapon);
});

test('legacy shop pairs work in either order and unrelated money and items remain independent', () => {
    for (const pair of [bundle(cash(-500), pass), bundle(pass, cash(-500))]) {
        const start = [cash(100), user('I buy a pass for 500.'), pair];
        assert.equal(play(start).gold, 100);
        assert.equal(play(start).inventory.length, 0);
        assert.equal(play([cash(600), ...start]).gold, 200);
        assert.equal(play([cash(600), ...start]).inventory[0].qty, 1);
    }
    const sale = bundle(event('TAKE', { item: 'Entry Pass' }), cash(500));
    assert.equal(play([user('I sell a pass for 500.'), sale]).gold, 0);
    assert.equal(play([pass, user('I sell a pass for 500.'), sale]).gold, 500);
    assert.equal(play([user('I pay a fine. My friend gives me a pass.'), bundle(cash(-500), pass)]).inventory.length, 1);
    const echo = bundle(shop('buy', 'Entry Pass', 50), pass, cash(-50));
    assert.equal(play([cash(100), echo]).gold, 50);
    assert.equal(play([cash(100), echo]).inventory[0].qty, 1);
});

test('repeated trade tags settle once, preserve unrelated rewards and reject partial item matches', () => {
    const buy = shop('buy', 'Ivory seal', 20);
    const reply = bundle(buy, buy, cash(17), pass);
    const receipt = play([cash(25), reply]);
    assert.equal(receipt.gold, 22);
    assert.deepEqual(receipt.inventory.map(i => [i.name, i.qty]), [['Ivory seal', 1], ['Entry Pass', 1]]);
    const sale = play([pass, shop('sell', 'Pass', 20)]);
    assert.equal(sale.gold, 0);
    assert.equal(sale.inventory.length, 1);
    assert.match(buildStatePrompt(sale), /RPG_TRADE/);
});
