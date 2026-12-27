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
