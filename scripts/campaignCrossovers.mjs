// node scripts/campaignCrossovers.mjs [chapters] [expeditions per chapter]
// A single campaign with JSON save boundaries. Rotate ownership of combat,
// edit old receipts, and compare both cached projections to a fresh load.
import assert from 'node:assert/strict';
import { replayChat, currentActor, snapshotState } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { HYBRID_COMBAT_DEFAULTS, PURE_AI_DEFAULTS, chatProfile } from '../modules/engine/interpretation.js';
import { turnRules } from '../modules/engine/turnRules.js';
import { makeStored, normalizeUpdate, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';

const chapters = Number(process.argv[2] ?? 12);
const trips = Number(process.argv[3] ?? 40);
for (const n of [chapters, trips]) assert.ok(Number.isSafeInteger(n) && n > 0);
const tag = (event, data = {}) => '<!-- RPG_' + event + ' ' + JSON.stringify(data) + ' -->';
const save = value => JSON.parse(JSON.stringify(value));
const modes = [chatProfile('code'), HYBRID_COMBAT_DEFAULTS, PURE_AI_DEFAULTS];
const routes = ['石門', 'Île d’Or', 'Gate 9', 'Gate 90'];
let carry, start, actorId, profileId;
let messages = 0, victories = 0, comparisons = 0, defenses = 0;

for (let chapter = 0; chapter < chapters; chapter++) {
    const chat = [], cache = {}, worldCache = {}, tagCache = new WeakMap(), sheetCache = new WeakMap();
    const options = { pcName: 'Sol', carry, worldStart: start };
    const read = () => replayChat(chat, { ...options, cache, tagCache }).state;
    const world = () => replayWorld(chat, { start, cache: worldCache, sheetCache }).world;
    const verify = () => {
        assert.deepEqual(read(), replayChat(save(chat), options).state);
        assert.deepEqual(world(), replayWorld(save(chat), { start }).world);
        comparisons++;
    };
    let rules;
    function send(mes, { user = false, update, fixes, system = false } = {}) {
        const extra = { momentum_rules: rules, momentum_seed: messages, momentum_identity: 1 };
        const message = { mes, is_user: user, is_system: system, send_date: 't' + messages++, extra };
        if (system) extra.type = 'comment';
        if (update) extra.momentum_world = makeStored(message, normalizeUpdate(update));
        if (fixes) extra.momentum_fixes = fixes;
        chat.push(message);
        return message;
    }
    if (chapter) {
        const restored = read();
        assert.deepEqual(restored.inventory, carry.inventory);
        assert.equal(restored.gold, carry.gold);
        assert.equal(restored.rewardBase, carry.rewardBase);
        assert.equal(restored.party[1].actorId, actorId);
        assert.equal(world().npcs.find(n => n.name === 'Mira Vale').id, profileId);
        send('Still at the checkpoint.', { update: { scene: { zone: 'Safe' } } });
        assert.equal(read().scene.zone, 'Dangerous');
        assert.equal(world().scene.zone, 'Dangerous');
    } else {
        send(tag('SETUP', { currency: 'Lunar chits', currencyAliases: ['LC', '月貨'], mealPrice: 250 }) +
            tag('GOLD', { amount: 100000 }) + tag('GIVE', { item: 'Smoke Bomb', damage: true, qty: 5 }) +
            tag('CLOTHING', { target: 'Scout 7', outfit: 'Grey cloak' }) + tag('JOIN', { name: 'Scout 7' }),
            { update: { npcs: [{ name: 'Scout 7' }, { name: 'Mira Grey' }] } });
        const evidence = 'Scout 7 is Mira Vale.';
        send(evidence + tag('RENAME', { from: 'Scout 7', to: 'Mira Vale', public: true, evidence }));
        actorId = read().party[1].actorId;
        profileId = world().npcs.find(n => n.name === 'Mira Vale').id;
        assert.ok(actorId && profileId);
    }
    let receipt;
    for (let trip = 0; trip < trips; trip++) {
        const day = chapter * trips + trip;
        rules = turnRules(modes[day % modes.length]);
        const location = routes[day % routes.length];
        const scene = { location, region: 'Sector ' + chapter, zone: 'Safe', activity: 'Resting' };
        send(tag('REST') + tag('SETUP', { currency: day % 2 ? 'LC' : '月貨' }) + tag('SCENE', scene), {
            update: { scene, locations: [{ name: location, region: scene.region, layout: 'pier ' + day }],
                npcs: [{ name: 'Mira Vale', condition: 'watch ' + day }],
                alife: { online: ['Mira Vale: patrol ' + day] }, news: [{ name: 'Report ' + day, event: location }] },
        });
        const before = read().gold;
        const item = 'Transit Seal ' + day;
        send('I buy two seals.', { user: true });
        const sale = send(tag('TRADE', { side: 'buy', item, qty: 2, total: 7, slot: 'item' }));
        receipt ??= sale;
        send(tag('TRADE', { side: 'sell', item, qty: 1, total: 3 }));
        assert.equal(read().gold, before - 4);
        assert.equal(read().rewardBase, 250);
        send('[OOC] What would happen if I spent the money?', { user: true });
        send(tag('GOLD', { amount: -11 }) + tag('SCENE', { zone: 'Dangerous' }));
        assert.equal(read().gold, before - 4);
        assert.equal(read().scene.zone, 'Safe');
        send('I head back out.', { user: true });
        const foe = day % 2 ? 'Guard 7' : 'Guard 70';
        send(tag('SCENE', { zone: 'Dangerous', activity: 'Exploring' }) +
            tag('ENCOUNTER', { class: 'MINI-BOSS', ambush: false, enemies: [{ name: foe, hp: 34 }] }));
        let state = read();
        assert.ok(state.combat);
        for (let step = 0; state.combat; step++) {
            assert.ok(step < 90, 'combat stalled on day ' + day);
            const actor = currentActor(state);
            const target = state.party[state.combat.round % 2].name;
            if (actor) {
                send('[' + actor.name + ' FIGHT → ' + foe + ']', { user: true });
                if (step === 0) send('Saved.', { system: true });
                send(tag('FIGHT', { actor: actor.name, target: foe, verdict: 'hit',
                    changes: [{ target: foe, hp: -8 }, { target: actor.name, momentum: 15 }] }) +
                    (state.combat.acted.length ? tag('ATTACK', { attacker: foe, name: 'Low sweep', target, damage: 3, status: 'BURNING' }) : ''));
            } else {
                const move = ['parry high', 'dodge left', 'duck low', 'dodge right', 'leap back'][state.combat.round % 5];
                send(move, { user: true });
                send(tag('DEFEND', { target, verdict: 'clean', move,
                    changes: [], results: [{ attacker: foe, target, verdict: 'clean', move, damage: 0 }] }));
                defenses++;
            }
            state = read();
            for (const member of state.party) {
                assert.ok(member.hp >= 0 && member.hp <= member.maxHp);
                assert.ok(member.momentum >= 0 && member.momentum <= 100);
            }
        }
        assert.equal(state.aftermath?.outcome, 'victory');
        victories++;
        assert.equal(state.inventory.find(i => i.name === item)?.qty, 1);
        assert.equal(state.party[1].actorId, actorId);
        if (trip % 10 === 0) {
            assert.doesNotMatch(buildStatePrompt(state), /\b(?:NaN|Infinity)\b/);
            assert.ok(buildWorldPrompt(world(), { mentions: 'Mira Vale' }).includes('watch ' + day));
            assert.equal(world().scene.zone, state.scene.zone);
        }
    }
    send('Camp.', { fixes: [{ op: 'scene', zone: 'Dangerous' }] });
    verify();
    const original = read(), text = receipt.mes;
    receipt.mes = text.replace('"total":7', '"total":8');
    assert.equal(read().gold, original.gold - 1);
    verify();
    receipt.mes = text;
    assert.deepEqual(read(), original);
    verify();
    carry = save(snapshotState(read()));
    start = save(snapshotWorld(world()));
    console.log({ chapter: chapter + 1, messages, victories, defenses, comparisons });
}
