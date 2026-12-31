import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, previewChatAction, previewDefenseBreakdown } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { HYBRID_COMBAT_DEFAULTS as hybrid } from '../modules/engine/interpretation.js';
import { ruleChanges, previewRuleChanges } from '../modules/engine/turnRules.js';
import { buildOwnershipRows, CONTROL_PRESETS } from '../modules/setup/controlPanel.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (k, d) => '<!-- RPG_' + k + ' ' + JSON.stringify(d) + ' -->';
const gm = mes => ({ mes, is_user: false });
const user = mes => ({ mes, is_user: true });
const setup = (cls = 'NORMAL BATTLE') => gm(tag('JOIN', { name: 'Mira' }) +
    tag('GIVE', { item: 'Mirror', slot: 'item' }) +
    tag('GIVE', { item: 'Pearl', slot: 'item', consumable: true, qty: 2 }) +
    tag('GIVE', { item: 'Small Bomb', qty: 2 }) +
    tag('ENCOUNTER', { class: cls, ambush: false, enemies: [{ name: 'Scout' }, { name: 'Knight', size: 'strong' }] }));
const run = (chat, opts = {}) => replayChat(chat, { ...hybrid, pcName: 'Sol', ...opts }).state;
const qty = (state, item) => state.inventory.find(i => i.name === item)?.qty ?? 0;
const item = (opts = {}) => tag('ITEM', { actor: 'Sol', item: 'Mirror', target: 'Scout', effect: 'status',
    status: 'BLINDED', verdict: 'hit', ...opts });
const mirror = user('I angle my Mirror to flash sunlight into the Scout’s eyes.');

test('Hybrid core is selectable with AI-led decisions while code and pure narrative options remain available', () => {
    const rows = buildOwnershipRows({ settings: { enabled: true, engine: { ...hybrid } } });
    const core = rows.find(row => row.id === 'core_engine');
    assert.equal(core.choices.length, 4);
    assert.match(core.choices.find(c => c.active).label, /Hybrid/);
    assert.equal(rows.find(r => r.id === 'chatProfile').badge, 'AI-led');
    assert.equal(rows.find(r => r.id === 'auto_statuses').owner, 'hybrid');
    for (const key of ['enemy_traits', 'defense_habits', 'enemy_adapt', 'gear_scaling']) {
        assert.equal(rows.find(r => r.id === key).owner, 'ai');
    }
    const fixes = CONTROL_PRESETS.find(p => p.id === 'full_code').fixes;
    assert.equal(fixes.find(f => f.setting === 'engine.contextualCombat').value, false);
    for (const preset of [loadPreset(), loadSimplePreset()].filter(Boolean)) {
        const bridge = preset.prompts.find(p => p.identifier === 'momentum-bridge').content;
        assert.match(bridge, /Hybrid GM mode/);
        assert.match(bridge, /improvised ITEM/);
    }
});

test('Hybrid carries actor, phase and available statuses through chat and HUD. A mirror can blind without being spent', () => {
    for (const attempt of [mirror, user('[Sol ITEM → Scout] Mirror | Reflect sunlight')]) {
        const before = run([setup()]);
        const pending = run([setup(), attempt]);
        const prompt = buildStatePrompt(pending);
        assert.match(prompt, /Hybrid GM · Acting: Sol · Ready in order: Sol, Mira/);
        assert.match(prompt, /Improvised ITEM by Sol using Mirror on Scout/);
        assert.match(prompt, /Enemy statuses: .*BLINDED/);
        assert.match(prompt, /status setup or follow-up/);
        assert.match(previewChatAction(before, attempt.mes), /GM judges use/);
        assert.deepEqual(before.inventory, pending.inventory);
        const state = run([setup(), attempt, gm(item() + tag('STATUS', { target: 'Scout', status: 'STUNNED' }) +
            tag('TAKE', { item: 'Mirror' }) + tag('ATTACK', { attacker: 'Knight', target: 'Mira', name: 'Bash' }))]);
        assert.equal(qty(state, 'Mirror'), 1);
        assert.deepEqual(state.combat.acted, ['Sol']);
        assert.deepEqual(state.combat.enemies[0].statuses, { BLINDED: 2 });
        assert.equal(state.combat.attacks.length, 0);
        assert.equal(state.party[0].momentum, before.party[0].momentum);
        assert.match(buildStatePrompt(state), /Scout: BLINDED \(blinded/);
    }
});

test('bad item verdicts, changed targets, invented stacks and duplicate actions cannot cost a turn or apply secondary events', () => {
    for (const invalid of ['', item({ actor: 'Mira' }), item({ item: 'Other' }), item({ target: 'Knight' }),
        item({ target: 'All enemies' }), item({ team: ['Sol', 'Mira'] }), item({ target: { name: 'Scout' } }), item({ status: 'INVENTED' }), item({ status: 'FEAR' }), item({ status: 'TEASED' }),
        item({ verdict: 'auto' }), item({ effect: 'heal' }), item() + item(), item() + tag('FIGHT', { target: 'Scout' })]) {
        const start = setup('BOSS');
        const state = run([start, mirror, gm(invalid + tag('TAKE', { item: 'Mirror' }) + tag('ATTACK', { attacker: 'Knight', target: 'Sol' }))]);
        assert.equal(qty(state, 'Mirror'), 1);
        assert.deepEqual(state.combat.acted, []);
        assert.deepEqual(state.combat.enemies[0].statuses, {});
        assert.equal(state.combat.attacks.length, 0);
    }
});

test('Hybrid limits improvised damage and duration, keeps stock through replay and allows a buff or utility action', () => {
    const start = setup();
    const cache = {};
    const act = user('[ITEM → Scout] Pearl | scatter fragments');
    const chat = [start, act, gm(item({ item: 'Pearl', effect: 'damage', status: undefined, damage: 9999, consume: false }))];
    const state = run(chat, { cache });
    const foe = state.combat.enemies[0];
    assert.equal(foe.maxHp - foe.hp, 6);
    assert.equal(qty(state, 'Pearl'), 1);
    chat.pop();
    assert.equal(qty(run(chat, { cache }), 'Pearl'), 2);
    chat.push(gm(item({ item: 'Pearl', verdict: 'glancing', turns: 99 })));
    assert.deepEqual(run(chat, { cache }), run(chat));
    assert.equal(run(chat).combat.enemies[0].statuses.BLINDED, 1);
    const buff = run([start, user('[ITEM → Mira] Mirror | watch the flank'), gm(item({ effect: 'buff', target: 'Mira', status: 'FOCUSED' }))]);
    assert.equal(buff.party[1].statuses.FOCUSED, 2);
    const utility = run([start, mirror, gm(item({ effect: 'utility', status: undefined, consume: true }))]);
    assert.deepEqual(utility.combat.acted, ['Sol']);
    assert.equal(qty(utility, 'Mirror'), 0);
    assert.deepEqual(utility.combat.enemies[0].statuses, {});
});

test('registered offensive items take a contextual verdict, never invented item stats', () => {
    for (const mes of ['[ITEM → Scout] Small Bomb', 'I throw the Small Bomb at Scout.']) {
        for (const [verdict, damage] of [['hit', 6], ['glancing', 3], ['miss', 0], ['unknown', 0]]) {
            const next = run([setup(), user(mes), gm(item({ item: 'Small Bomb', verdict, damage: 10000, inflict: 'STUNNED' }))]);
            const foe = next.combat.enemies[0];
            assert.equal(foe.maxHp - foe.hp, damage);
            assert.deepEqual(foe.statuses, {});
            assert.equal(qty(next, 'Small Bomb'), verdict === 'unknown' ? 2 : 1);
        }
    }
});

test('freeform attacks may be tricks. The GM cannot redirect the action or choose surrender instead', () => {
    const chat = [setup(), user('I kick loose sand into Scout’s eyes.')];
    const prompt = buildStatePrompt(run(chat));
    assert.match(prompt, /RPG_FIGHT or RPG_TALK/);
    const result = data => run([...chat, gm(data)]);
    const trick = result(tag('ACT', { target: 'Scout', verdict: 'meaningful' }));
    assert.deepEqual(trick.combat.acted, ['Sol']);
    assert.ok(trick.combat.enemies[0].resolve > 0);
    for (const bad of [tag('FIGHT', { target: 'Knight', verdict: 'hit' }), tag('YIELD', { verdict: 'accepted' })]) {
        assert.deepEqual(result(bad).combat.acted, []);
    }
});

test('Hybrid requires explicit enemy traits and attack effects, and clean defense blocks the hit effect', () => {
    const opening = gm(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: true,
        enemies: [{ name: 'Armored Knight', size: 'strong', armored: true }] }) +
        tag('ATTACK', { attacker: 'Armored Knight', target: 'Sol', name: 'Flame Breath', status: 'BLINDED' }));
    const before = run([opening]);
    assert.equal(before.combat.enemies[0].armored, true);
    assert.ok(!before.combat.enemies[0].cleave);
    assert.match(buildStatePrompt(before), /AI owns repetition/);
    const defend = verdict => run([opening, user('I dive behind the wall.'), gm(tag('DEFEND', {
        results: [{ attacker: 'Armored Knight', target: 'Sol', verdict, move: 'cover' }],
    }))]);
    assert.ok(!defend('clean').party[0].statuses.BLINDED);
    assert.ok(defend('full').party[0].statuses.BLINDED);
    assert.ok(!defend('full').party[0].statuses.BURNING);
});

test('a saved turn keeps contextual rules on a swipe and old snapshots keep structured item results', () => {
    const chat = [setup(), user('[ITEM → Scout] Small Bomb'), gm(item({ item: 'Small Bomb', verdict: 'miss' }))];
    const saved = previewRuleChanges(chat, ruleChanges(chat, hybrid));
    const cache = {};
    const replay = () => run(saved, { contextualCombat: false, cache });
    const foe = replay().combat.enemies[0];
    assert.equal(foe.hp, foe.maxHp);
    saved[2] = gm(item({ item: 'Small Bomb', verdict: 'glancing' }));
    assert.equal(replay().combat.enemies[0].hp, foe.maxHp - 3);
    delete saved[1].extra.momentum_rules.contextualCombat;
    assert.equal(run(saved).combat.enemies[0].hp, foe.maxHp - 6);
});

test('Hybrid hands the last actor back to enemy telegraphs and respects intent across languages', () => {
    const start = gm(tag('GIVE', { item: '手鏡', slot: 'item' }) +
        tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Scout'], ambush: false }));
    const attempt = user('手鏡で光を反射する');
    const prompt = buildStatePrompt(run([start, attempt]));
    assert.match(prompt, /Improvised ITEM by Sol using 手鏡/);
    assert.match(prompt, /RPG_ATTACK .*"status":"party debuff"/);
    const result = run([start, attempt, gm(item({ item: '手鏡' }) +
        tag('ATTACK', { attacker: 'Scout', name: 'dust', target: 'Sol', status: 'BLINDED' }))]);
    assert.equal(result.combat.phase, 'defense');
    assert.equal(result.combat.enemies[0].statuses.BLINDED, 2);
    assert.equal(qty(result, '手鏡'), 1);
    for (const mes of ['I shoot Scout while holding my Mirror.', 'I shoot Scout then use my Mirror.']) {
        assert.ok(!run([setup(), user(mes)]).combat.pending.hint?.improvise);
    }
});


const incoming = (condition, name = 'Strike', status) => gm(
    tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: true, enemies: ['Scout'] }) +
    (condition ? tag('STATUS', { target: 'Sol', status: condition, turns: 99, independent: true }) : '') +
    tag('ATTACK', { attacker: 'Scout', target: 'Sol', name, status }));
const defend = (verdict = 'full') => [user('I roll away.'), gm(tag('DEFEND', {
    results: [{ attacker: 'Scout', target: 'Sol', verdict, move: 'roll' }],
}))];

test('Hybrid GM sees the active condition and survival, while the HUD and engine retain the calculation', () => {
    const opts = { nsfw: true };
    const first = incoming('STRIPPED');
    const before = run([first], opts);
    const plain = run([incoming(), ...defend()], opts);
    const after = run([first, ...defend()], opts);
    assert.equal(before.party[0].statuses.STRIPPED, 1, 'the GM cannot assign a 99-turn duration');
    assert.equal(plain.party[0].hp, 14);
    assert.equal(after.party[0].hp, 12);
    assert.ok(after.lastEvents.some(e => e.detail?.includes('STRIPPED ×1.25')));
    assert.equal(previewDefenseBreakdown(before)[0].full.hpLeft, after.party[0].hp);
    assert.match(buildStatePrompt(before), /full = still fighting/);
    for (const state of [before, after, run([first, ...defend(), user('[FIGHT → Scout] punch')], opts)]) {
        const prompt = buildStatePrompt(state);
        assert.match(prompt, /Sol: STRIPPED \(clothing torn away or removed/);
        assert.doesNotMatch(prompt, /×1\.25|\d+ turns?\b|STRIPPED\(\d+t\)|HP FORECAST|took \d+|up to 6\)|\d+ dmg|\d+\/20/);
    }
    assert.doesNotMatch(buildStatePrompt(run([first])), /STRIPPED/);
    assert.equal(run([first, ...defend('clean')], opts).party[0].hp, 20);
});

test('Hybrid checks incoming combos once, including a matching explicit tag, and honors saved attack rules', () => {
    for (const status of [undefined, 'BOUND']) {
        const first = incoming('CHILLED', 'Shock Strike', status);
        const pending = run([first]);
        const prompt = buildStatePrompt(pending);
        assert.match(prompt, /Conductive Shock \(BOUND\)/);
        assert.doesNotMatch(prompt, /×1\.25|No automatic combo/);
        const resolved = run([first, ...defend()]);
        assert.equal(resolved.party[0].hp, 12);
        assert.equal(resolved.party[0].statuses.BOUND, 1);
        assert.equal(resolved.lastEvents.filter(e => e.text.includes('SYNERGY')).length, 1);
        assert.doesNotMatch(buildStatePrompt(resolved), /×1\.25|took 8|1 turn\b/);
        const clean = run([first, ...defend('clean')]);
        assert.equal(clean.party[0].hp, 20);
        assert.ok(!clean.party[0].statuses.BOUND);
    }
    const chat = [incoming('CHILLED', 'Shock Strike'), ...defend()];
    const cache = {};
    const saved = previewRuleChanges(chat, ruleChanges(chat.slice(0, 1), hybrid));
    assert.equal(run(saved, { cache, codeStatusCombos: false }).party[0].hp, 12);
    delete saved[0].extra.momentum_rules.codeStatusCombos;
    const previous = run(saved, { cache });
    assert.equal(previous.party[0].hp, 14);
    assert.ok(!previous.party[0].statuses.BOUND);
    assert.equal(run(chat, { cache, codeStatusCombos: false }).party[0].hp, 14);
    assert.equal(run(chat, { cache }).party[0].hp, 12);
});

test('Hybrid calculates party item combinations with a single inventory debit and no duplicate status', () => {
    const chat = [
        gm(tag('GIVE', { item: 'Shock Grenade', qty: 2 }) +
            tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: ['Scout'] }) +
            tag('STATUS', { target: 'Scout', status: 'CHILLED' })),
        user('[ITEM → Scout] Shock Grenade'),
        gm(tag('ITEM', { item: 'Shock Grenade', actor: 'Sol', target: 'Scout', verdict: 'hit' })),
    ];
    const state = run(chat);
    assert.equal(qty(state, 'Shock Grenade'), 1);
    assert.equal(state.combat.enemies[0].hp, run(chat, { codeStatusCombos: false }).combat.enemies[0].hp - 2);
    assert.equal(state.lastEvents.filter(e => e.text.includes('STUNNED')).length, 1);
    assert.equal(state.combat.phase, 'player');
    assert.doesNotMatch(buildStatePrompt(state), /×1\.25|dealt 8|1 round\b/);
});

test('expiring STRIPPED ends the combat penalty and preserves the recorded outfit across replay', () => {
    const first = gm(tag('CLOTHING', { target: 'Sol', outfit: 'torn blue coat over a shirt' }) + incoming('STRIPPED').mes);
    const chat = [first, ...defend('clean'), user('[DEFEND]'),
        gm(tag('GUARD', {}) + tag('ATTACK', { attacker: 'Scout', name: 'Strike', target: 'Sol' })),
        ...defend('clean')];
    const opts = { nsfw: true, cache: {} };
    const state = run(chat, opts);
    assert.equal(state.party[0].statuses.STRIPPED, undefined);
    assert.equal(state.party[0].clothing, 'torn blue coat over a shirt');
    const prompt = buildStatePrompt(state);
    assert.match(prompt, /Clothing: Sol: torn blue coat/);
    assert.doesNotMatch(prompt, /Active status cues: Sol: STRIPPED/);
    assert.equal(run(chat.slice(0, 3), opts).party[0].statuses.STRIPPED, 1);
    assert.deepEqual(run(chat, opts), run(chat, { nsfw: true }));
});

test('Hybrid RPG_ITEM accepts mixed-case verdicts/effects/statuses and name fallback while still rejecting invalid values', () => {
    const improvised = run([
        setup(),
        mirror,
        gm(tag('ITEM', { actor: 'Sol', name: 'Mirror', target: 'Scout', effect: 'Status', status: 'off balance', verdict: 'GLANCING' })),
    ]);
    assert.deepEqual(improvised.combat.acted, ['Sol']);
    assert.deepEqual(improvised.combat.enemies[0].statuses, { 'OFF-BALANCE': 1 });

    const bomb = run([
        setup(),
        user('[ITEM → Scout] Small Bomb'),
        gm(tag('ITEM', { actor: 'Sol', name: 'Small Bomb', target: 'Scout', verdict: 'Glancing' })),
    ]);
    assert.equal(bomb.combat.enemies[0].maxHp - bomb.combat.enemies[0].hp, 3);
    assert.equal(qty(bomb, 'Small Bomb'), 1);

    const freeformBomb = run([
        setup(),
        user('I throw the Small Bomb at Scout.'),
        gm(tag('ITEM', { actor: 'Sol', name: 'Small Bomb', target: 'Scout', verdict: 'HIT' })),
    ]);
    assert.equal(freeformBomb.combat.enemies[0].maxHp - freeformBomb.combat.enemies[0].hp, 6);
    assert.equal(qty(freeformBomb, 'Small Bomb'), 1);
});

test('Hybrid mid-battle recruitment ends combat when the sole enemy joins via RPG_JOIN, RPG_SURRENDER+JOIN, or banner', () => {
    const solo = gm(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: [{ name: 'Vera', level: 3 }] }));
    const sway = [
        solo,
        user('[TALK → Vera] Lower your weapon, we share the same enemy.'),
        gm(tag('TALK', { actor: 'Sol', target: 'Vera', verdict: 'breakthrough' })),
        user('[TALK → Vera] We can end this together without more bloodshed.'),
        gm(tag('TALK', { actor: 'Sol', target: 'Vera', verdict: 'breakthrough' })),
    ];
    assert.equal(run(sway).combat.enemies[0].resolve, 100);

    // 1. Freeform chat recruitment where GM emits only RPG_JOIN (no separate RPG_TALK)
    const joinOnly = run([...sway, user('Join us, Vera! Fight beside me.'), gm('Vera sheaths her blade. ' + tag('JOIN', { name: 'Vera' }))]);
    assert.equal(joinOnly.combat, null, 'sole enemy defecting ends the battle');
    assert.equal(joinOnly.aftermath?.outcome, 'victory');
    const vera = joinOnly.party.find(m => m.name === 'Vera');
    assert.ok(vera, 'Vera joined the party');
    assert.equal(vera.level, 3, 'recruited enemy keeps her level');

    // 2. DEMAND SURRENDER + RPG_JOIN in the same reply preserves enemy level and ends combat
    const surrenderJoin = run([
        ...sway,
        user('[SURRENDER → Vera]'),
        gm(tag('SURRENDER', { enemy: 'Vera', verdict: 'yields' }) + tag('JOIN', { name: 'Vera' })),
    ]);
    assert.equal(surrenderJoin.combat, null);
    assert.equal(surrenderJoin.party.find(m => m.name === 'Vera')?.level, 3);

    // 3. Forgiving party-banner recovery without RPG_JOIN tag
    const bannerJoin = run([
        ...sway,
        user('Come with me, Vera.'),
        gm('Vera nods and lowers her blade.\n## Vera joined the party.'),
    ]);
    assert.equal(bannerJoin.combat, null);
    assert.ok(bannerJoin.party.some(m => m.name === 'Vera'));

    // 4. Recruiting one enemy while another remains keeps combat going without the defected foe
    const duo = gm(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: [{ name: 'Vera' }, { name: 'Bandit' }] }));
    const partial = run([
        duo,
        user('Vera, switch sides and help me!'),
        gm(tag('JOIN', { name: 'Vera' }) + tag('ATTACK', { attacker: 'Bandit', name: 'Slash', target: 'Sol' })),
    ]);
    assert.ok(partial.combat, 'combat continues while Bandit is still active');
    assert.ok(partial.party.some(m => m.name === 'Vera'));
    assert.equal(partial.combat.enemies.find(e => e.name === 'Vera').defected, true);
    assert.equal(partial.combat.phase, 'defense');
});

test('item verdicts keep identity, movement, clothing and a separate incoming debuff', () => {
    const evidence = 'Pointman 2 is Tomas.';
    for (const input of ['[ITEM → Scout] Small Bomb', 'I throw the Small Bomb at Scout.', mirror.mes]) {
        const isProp = input === mirror.mes;
        const name = isProp ? 'Mirror' : 'Small Bomb';
        const start = gm(tag('JOIN', { name: 'Pointman 2' }) + tag('GIVE', { item: name, qty: 2 }) +
            tag('ENCOUNTER', { enemies: ['Scout'], ambush: false }));
        const result = gm(evidence + item({ item: name }) + tag('RENAME', { from: 'Pointman 2', to: 'Tomas', public: true, evidence }) +
            tag('POS', { target: 'Sol', pos: 'cover', spot: 'barricade' }) + tag('ENV', { objects: ['barricade'] }) +
            tag('CLOTHING', { target: 'Sol', outfit: 'Torn shirt' }) + tag('TAKE', { item: name }) +
            tag('STATUS', { target: 'Scout', status: 'STUNNED' }));
        const state = run([start, user(input), result]);
        assert.equal(state.party[1].name, 'Tomas');
        assert.equal(state.party[0].pos, 'cover');
        assert.equal(state.party[0].clothing, 'Torn shirt');
        assert.equal(qty(state, name), isProp ? 2 : 1);
        assert.ok(!state.combat.enemies[0].statuses.STUNNED);
        const attack = tag('ATTACK', { attacker: 'Knight', target: 'Sol', name: 'Dust Toss' }) +
            tag('STATUS', { attacker: 'Knight', target: 'Sol', status: 'BLINDED' });
        const solo = gm(tag('GIVE', { item: name }) + tag('ENCOUNTER', { enemies: ['Scout', 'Knight'], ambush: false }));
        for (const verdict of ['clean', 'full']) {
            const after = run([solo, user(input), gm(item({ item: name }) + attack), user('I roll.'),
                gm(tag('DEFEND', { results: [{ attacker: 'Knight', target: 'Sol', verdict, move: 'roll' }] }))]);
            assert.equal(after.party[0].statuses.BLINDED, verdict === 'full' ? 2 : undefined);
        }
    }
});

test('target and scenery words cannot authorize using a carried prop', () => {
    for (const [prop, target, action] of [['Mirror', 'Mirror Golem', 'I attack Mirror Golem with my sword.'],
        ['鏡', '鏡の騎士', '鏡の騎士を斬る'], ['Ash', 'Ash', 'I punch Ash.'], ['Glass', 'Scout', 'I kick Scout through a glass door.']]) {
        const base = [gm(tag('JOIN', { name: 'Mira' }) + tag('GIVE', { item: prop, slot: 'item' }) +
            tag('ENCOUNTER', { enemies: [target], ambush: false })), user(action)];
        const attacked = run([...base, gm(tag('FIGHT', { target, verdict: 'hit' }))]);
        assert.deepEqual(attacked.combat.acted, ['Sol'], action);
        const denied = run([...base, gm(item({ item: prop, target, consume: true }))]);
        assert.equal(qty(denied, prop), 1);
        assert.deepEqual(denied.combat.acted, []);
    }
});

test('chat and HUD both spend a released miss and preserve an intercepted throw', () => {
    for (const input of ['[ITEM → Scout] Small Bomb', 'I throw my Small Bomb at Scout.']) {
        for (const [line, spent] of [['You throw it but Scout walks away untouched.', true],
            ['Scout pins your wrist before you can throw the bomb.', false]]) {
            const s = run([setup(), user(input), gm(line + item({ item: 'Small Bomb', verdict: 'miss' }))]);
            assert.equal(qty(s, 'Small Bomb'), spent ? 1 : 2);
            assert.equal(s.combat.acted.includes('Sol'), spent);
        }
    }
});

test('an on-field item ambush resolves the stack once and keeps the first turn through swipes', () => {
    const start = gm(tag('SCENE', { zone: 'Dangerous' }) + tag('GIVE', { item: 'Small Bomb', qty: 2 }) +
        tag('SPOT', { foes: 'Lookout', turns: 4 }));
    const input = user('From hiding I throw my Small Bomb at Lookout.');
    const encounter = tag('ENCOUNTER', { enemies: ['Lookout'], ambush: false });
    const duplicate = tag('TAKE', { item: 'Small Bomb' }) + tag('FIGHT', { actor: 'Sol', target: 'Lookout', verdict: 'hit' }) +
        tag('STATUS', { target: 'Lookout', status: 'STUNNED' }) + tag('ATTACK', { attacker: 'Lookout', target: 'Sol' });
    const cache = {};
    const first = run([start], { cache });
    assert.match(previewChatAction(first, input.mes), /Opening item/);
    const prompt = buildStatePrompt(first, { playerMessage: input.mes });
    assert.match(prompt, /Opening item attack.*RPG_ITEM/);
    assert.doesNotMatch(prompt, /OPENING STRIKE DETECTED/);
    const mixed = run([start, input, gm(encounter + tag('ITEM', {
        name: 'Small Bomb', target: 'Lookout', verdict: 'Glancing',
    }) + duplicate)]);
    const lookout = mixed.combat.enemies[0];
    assert.equal(lookout.maxHp - lookout.hp, 3);
    assert.equal(qty(mixed, 'Small Bomb'), 1);
    assert.deepEqual(mixed.combat.acted, []);
    for (const [verdict, damage] of [['hit', 6], ['glancing', 3], ['miss', 0], ['unknown', 0]]) {
        const chat = [start, input, gm(encounter + item({ item: 'Small Bomb', target: 'Lookout', verdict }) + duplicate)];
        const state = run(chat, { cache });
        const foe = state.combat.enemies[0];
        assert.equal(foe.maxHp - foe.hp, damage);
        assert.equal(qty(state, 'Small Bomb'), verdict === 'unknown' ? 2 : 1);
        assert.equal(state.party[0].momentum, 25);
        assert.deepEqual(state.combat.acted, []);
        assert.equal(state.combat.phase, 'player');
        assert.equal(foe.statuses.STUNNED, undefined);
        assert.deepEqual(state, run(chat));
        assert.deepEqual(run([start], { cache }), first);
    }
});

test('opening items respect area, status-only, actor, target and enemy surprise', () => {
    const start = gm(tag('GIVE', { item: 'Flashbang', qty: 2 }) + tag('GIVE', { item: 'Small Bomb', qty: 2 }));
    const encounter = tag('ENCOUNTER', { enemies: ['Scout', 'Knight'], playerAmbush: true });
    const group = user('I lob a Flashbang at all enemies.');
    const reply = item({ item: 'Flashbang', target: 'All enemies' });
    const hit = run([start, group, gm(encounter + reply)]);
    assert.equal(qty(hit, 'Flashbang'), 1);
    for (const foe of hit.combat.enemies) {
        assert.equal(foe.hp, foe.maxHp);
        assert.ok(foe.statuses.BLINDED);
    }
    for (const response of [reply + reply, item({ item: 'Flashbang' }), item({ item: 'Small Bomb', target: 'All enemies' }),
        item({ item: 'Flashbang', actor: 'Mira', target: 'All enemies' }), 'You fail to throw it.' + reply, '']) {
        const state = run([start, group, gm(encounter + response)]);
        assert.deepEqual(state.inventory.map(it => it.qty), [2, 2]);
        assert.ok(state.combat.enemies.every(e => e.hp === e.maxHp && !e.statuses.BLINDED));
    }
    const enemy = run([start, group, gm(tag('ENCOUNTER', { enemies: ['Scout'], ambush: true }) + reply)]);
    assert.equal(qty(enemy, 'Flashbang'), 2);
    assert.equal(enemy.combat.phase, 'defense');
});

test('normal opening throws use an action, ambushes keep it, and refused throws spend nothing', () => {
    const start = gm(tag('GIVE', { item: 'Small Bomb', qty: 2 }) +
        tag('SPOT', { foes: 'Scout', turns: 4 }) + tag('JOIN', { name: 'Mira' }));
    const opening = tag('ENCOUNTER', { enemies: ['Scout'], ambush: false });
    const use = tag('ITEM', { item: 'Small Bomb', actor: 'Sol', target: 'Scout', verdict: 'hit' });
    const play = (text, decision = use, opts) => run([start, user(text), gm(opening + decision)], opts);
    for (const text of ['I throw my Small Bomb at Scout.', '[ITEM → Scout] Small Bomb']) {
        const s = play(text);
        assert.equal(qty(s, 'Small Bomb'), 1);
        assert.deepEqual(s.combat.acted, ['Sol']);
    }
    for (const text of ['I ambush the Scout with a Small Bomb.', 'From cover I use my Small Bomb on Scout.']) {
        const s = play(text);
        assert.equal(s.combat.playerAmbush, true);
        assert.equal(qty(s, 'Small Bomb'), 1);
        assert.deepEqual(s.combat.acted, []);
    }
    for (const text of ['I do not throw my Small Bomb at Scout.', 'Should I throw the Small Bomb at Scout?',
        'I throw my Small Bomb at Scout if he moves.', 'I throw my Small Bomb at Mira.', '[Mira ITEM → Scout] Small Bomb']) {
        const s = play(text);
        assert.equal(qty(s, 'Small Bomb'), 2, text);
        assert.deepEqual(s.combat.acted, []);
    }
    const code = play('I lob my Small Bomb at Scout.', '', { contextualCombat: false, chatItem: 'code', chatTarget: 'code' });
    assert.equal(qty(code, 'Small Bomb'), 1);
    assert.deepEqual(code.combat.acted, ['Sol']);
});

const deputy = 'Compliance Deputy';
const miyu = 'Miyu';
const riku = 'Riku Asmodeus';
const appeal = tag('TALK', { actor: miyu, target: deputy, act: 'Distract him', verdict: 'meaningful' });
const hesitation = tag('STATUS', { target: deputy, status: 'HESITANT' });
const noMove = 'His knees lock. The deputy stands still. Riku holds the cane behind the desk.';
const jab = tag('ATTACK', { attacker: deputy, name: 'Left jab', target: riku });
const pass = tag('ATTACK', { attacker: deputy, name: 'Stays still', kind: 'skip' });

function officeFight() {
    const round = (disarm = false) => [
        user('[Akane SKIP]'), gm(tag('SKIP', {})), user('[Riku Asmodeus SKIP]'),
        gm(tag('SKIP', {}) + (disarm ? tag('STATUS', { target: deputy, status: 'DISARMED' }) : '')),
        user('[Miyu TALK/ACT → Compliance Deputy] Distract him'),
    ];
    return [gm(tag('JOIN', { name: riku }) + tag('JOIN', { name: miyu }) +
        tag('ENCOUNTER', { class: 'MINI-BOSS', ambush: false, enemies: [deputy] })),
        ...round(), gm(noMove + appeal), ...round(true)];
}

test('Hybrid never invents an attack on Riku when Miyu gets a second meaningful TALK and the deputy stays still', () => {
    const chat = officeFight();
    const opts = { pcName: 'Akane', nsfw: true, cache: {} };
    const before = run(chat, opts);
    assert.equal(before.combat.round, 2);
    assert.equal(before.combat.enemies[0].hesitantRound, 1);
    assert.equal(before.combat.enemies[0].hesitantSkipRound, 1);
    const reply = gm(noMove + appeal + hesitation);
    chat.push(reply);
    const held = run(chat, opts);
    assert.equal(held.combat.phase, 'enemy');
    assert.deepEqual(held.combat.attacks, []);
    assert.equal(held.combat.enemies[0].statuses.HESITANT, undefined, 'same enemy cannot get HESITANT two rounds in a row');
    assert.equal(held.lastEvents.filter(e => e.text.includes('is HESITANT')).length, 0);
    assert.ok(held.lastEvents.some(e => e.text.includes('cannot become HESITANT twice in a row')));
    assert.ok(held.combat.enemies[0].resolve > before.combat.enemies[0].resolve);
    assert.ok(held.lastEvents.some(e => e.text.includes('ENEMY TURN')));
    assert.deepEqual(held.party.map(m => m.hp), before.party.map(m => m.hp));
    const prompt = buildStatePrompt(before);
    assert.match(prompt, /Compliance Deputy.*hesitated last round and cannot become HESITANT again this round/);
    assert.match(prompt, /"kind":"skip"/);

    for (const followup of [pass, jab, noMove, tag('ATTACK', {}), tag('ATTACK', { attacker: deputy })]) {
        const s = run([...chat, user('(Wait for the enemies to make their move.)'), gm(followup)], opts);
        assert.equal(s.combat.enemies[0].resolve, held.combat.enemies[0].resolve);
        assert.equal(s.combat.phase, followup === pass ? 'player' : followup === jab ? 'defense' : 'enemy');
        assert.equal(s.combat.round, followup === pass ? 3 : 2);
        if (followup === jab) {
            assert.equal(s.combat.attacks[0].hits[0].name, riku);
            assert.equal(s.combat.attacks[0].hits[0].damage, 4);
            assert.ok(s.lastEvents.some(e => e.detail?.includes('DISARMED ×0.5')));
            assert.ok(!s.lastEvents.some(e => e.detail?.includes('HESITANT ×0.75')));
        } else assert.deepEqual(s.combat.attacks, []);
    }
    // SillyTavern changes the active swipe in place. All variants start at the same decision.
    for (const [i, addition] of [jab, '', pass, hesitation, jab].entries()) {
        reply.swipe_id = i;
        reply.mes = noMove + appeal + addition;
        const state = run(chat, opts);
        assert.deepEqual(state, run(chat, { ...opts, cache: undefined }));
        assert.equal(state.combat.phase, addition === jab ? 'defense' : addition === pass ? 'player' : 'enemy');
    }
});

test('Hybrid chat and HUD keep missing enemy decisions open without HESITANT, including a partial group skip', () => {
    const start = gm(tag('ENCOUNTER', { enemies: ['Scout', 'Knight'], ambush: false }));
    const skip = tag('ATTACK', { attacker: 'Scout', kind: 'skip' });
    const cast = tag('ATTACK', { attacker: 'Knight', name: 'Net', damage: false, status: 'BOUND', target: 'Sol' });
    for (const input of ['[TALK/ACT → Scout] Check', 'I ask Scout to move aside.']) {
        const chat = [start, user(input), gm('Both guards exchange looks.' + tag('TALK', { actor: 'Sol', target: 'Scout', verdict: 'check' }))];
        const state = run(chat);
        assert.equal(state.combat.phase, 'enemy');
        assert.deepEqual(state.combat.attacks, []);
        chat.push(user('Wait.'), gm('Scout stays put.' + skip));
        const pending = run(chat);
        assert.equal(pending.combat.phase, 'enemy');
        assert.deepEqual(pending.combat.skippedAttackers, ['Scout']);
        const prompt = buildStatePrompt(pending);
        assert.match(prompt, /Already passed this round.*Scout/);
        assert.doesNotMatch(prompt, /RPG_ATTACK \{"attacker":"Scout"/);
        const defense = run([...chat, user('Wait.'), gm('The Knight throws a net.' + cast)]);
        assert.equal(defense.combat.phase, 'defense');
        assert.equal(defense.combat.attacks.length, 1);
        assert.equal(defense.combat.attacks[0].attacker, 'Knight');
        assert.equal(defense.combat.attacks[0].nonDamaging, true);
        const next = run([...chat, user('Wait.'), gm(tag('ATTACK', { attacker: 'Knight', kind: 'skip' }))]);
        assert.equal(next.combat.round, 2);
        assert.equal(next.combat.phase, 'player');
    }
});

test('legacy defenses survive replay while an unanswered old swipe no longer generates an attack', () => {
    const chat = [gm(tag('ENCOUNTER', { enemies: ['Scout'], ambush: false })), user('[SKIP]'),
        gm('Scout studies the doorway.' + tag('SKIP', {}))];
    const saved = previewRuleChanges(chat, ruleChanges(chat, hybrid));
    const opts = { cache: {} };
    const defense = user('I sidestep.');
    const turns = [defense, gm(tag('DEFEND', { results: [{ attacker: 'Scout', target: 'Sol', verdict: 'full' }] }))];
    const recorded = previewRuleChanges(turns, ruleChanges(turns, hybrid));
    recorded[0].extra.momentum_defense_code = false;
    const log = [...saved, ...recorded];
    assert.equal(run(log, opts).combat.phase, 'enemy', 'New snapshots cannot resurrect an untagged move after an edit.');
    for (const m of log) if (m.extra?.momentum_rules) delete m.extra.momentum_rules.taggedEnemyMoves;
    assert.equal(run(log, opts).combat.round, 2);
    assert.equal(run(log, opts).party[0].hp, 14);
    assert.deepEqual(run(log, opts), run(log));
    assert.equal(run(log, { ...opts, upTo: 2 }).combat.phase, 'enemy');
    log.splice(3);
    assert.deepEqual(run(log, opts), run(log));
    assert.equal(run(log, opts).combat.phase, 'enemy');
    assert.equal(run(log, opts).party[0].hp, 20);
});

test('Hybrid explains hesitation for a freeform appeal and requires a recorded move even from a boss', () => {
    const foe = 'Archivist';
    const start = gm(tag('ENCOUNTER', { class: 'BOSS', enemies: [foe], ambush: false }));
    const chat = [start, user('I ask the Archivist to put down the sword.')];
    const cue = buildStatePrompt(run(chat));
    assert.match(cue, /"kind":"skip"/);
    assert.match(cue, /HESITANT weakens a boss/);
    const talk = tag('TALK', { actor: 'Sol', target: foe, act: 'Offer terms', verdict: 'meaningful' });
    const stand = 'The Archivist mutters and stands motionless.';
    const echo = tag('STATUS', { target: foe, status: 'HESITANT' });
    const stalled = run([...chat, gm(stand + talk + echo)]);
    assert.equal(stalled.combat.phase, 'enemy');
    assert.equal(stalled.lastEvents.filter(e => e.text.includes('is HESITANT')).length, 1);
    const strike = tag('ATTACK', { attacker: foe, name: 'Lunge', target: 'Sol' });
    const resolved = run([...chat, gm('The Archivist lunges!' + talk + strike + echo), user('I duck.'),
        gm(tag('DEFEND', { results: [{ attacker: foe, target: 'Sol', verdict: 'clean', move: 'duck' }] }))]);
    assert.equal(resolved.combat.round, 2);
    assert.equal(resolved.combat.enemies[0].statuses.HESITANT, undefined);
});

test('Hybrid typed strikes and offensive items emit number-free SURVIVAL LOCK, VITAL-AIM REDIRECT, and OUTCOME PREVIEW', () => {
    const noNums = /×1\.25|\d+ turns?\b|HP FORECAST|took \d+|up to 6\)|\d+ dmg|\d+\/\d+/;
    const bossStart = gm(
        tag('EQUIP', { target: 'Sol', slot: 'ranged', item: 'Hunting Bow', atk: 1 }) +
        tag('GIVE', { item: 'Small Bomb', qty: 3 }) +
        tag('ENCOUNTER', { class: 'BOSS', ambush: false, enemies: [{ name: 'Warden', size: 'boss' }] }),
    );
    for (const attempt of [
        'I aim for the Warden’s head and shoot!',
        'I throw my Small Bomb at the Warden’s throat!',
        '[ITEM → Warden] Small Bomb',
    ]) {
        const s = run([bossStart, user(attempt)]);
        const prompt = buildStatePrompt(s, { playerMessage: attempt });
        assert.match(prompt, /SURVIVAL LOCK: Warden SURVIVES this turn/);
        if (attempt.includes('head') || attempt.includes('throat')) {
            assert.match(prompt, /VITAL-AIM REDIRECT/);
        }
        assert.doesNotMatch(prompt, noNums);
    }

    // Weakened sole Scout (weak enemy: 8 HP; hit once with Small Bomb for 6 dmg -> 2 HP left)
    const soloStart = gm(
        tag('EQUIP', { target: 'Sol', slot: 'ranged', item: 'Hunting Bow', atk: 2 }) +
        tag('GIVE', { item: 'Small Bomb', qty: 3 }) +
        tag('ENCOUNTER', { ambush: false, enemies: [{ name: 'Scout', size: 'weak' }] }),
    );
    const woundedChat = [
        soloStart,
        user('[ITEM → Scout] Small Bomb'),
        gm('The bomb scorches Scout!' +
            tag('ITEM', { actor: 'Sol', item: 'Small Bomb', target: 'Scout', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Scout', kind: 'skip' })),
    ];
    const beforeFinish = run(woundedChat);
    assert.ok(beforeFinish.combat.enemies[0].hp > 0 && beforeFinish.combat.enemies[0].hp <= 6);

    const shotState = run([...woundedChat, user('I shoot Scout!')]);
    assert.equal(shotState.combat.pending.needsIntent, true);
    const shotPrompt = buildStatePrompt(shotState);
    assert.match(shotPrompt, /OUTCOME PREVIEW:.*Scout is DEFEATED and the BATTLE ENDS IMMEDIATELY.*emit RPG_SHOOT/);
    assert.match(shotPrompt, /or resolved as non-attack RPG_TALK\/RPG_ACT\/RPG_GUARD/);
    assert.match(shotPrompt, /Narrate defeat and victory directly when your verdict matches the OUTCOME PREVIEW below/);
    assert.doesNotMatch(shotPrompt, noNums);

    for (const bombFinish of ['[ITEM → Scout] Small Bomb', 'I hurl a Small Bomb at Scout!']) {
        const bombState = run([...woundedChat, user(bombFinish)]);
        const bombPrompt = buildStatePrompt(bombState);
        assert.match(bombPrompt, /OUTCOME PREVIEW: if RPG_ITEM verdict is (?:glancing or )?hit, Scout is DEFEATED and the BATTLE ENDS IMMEDIATELY/);
        assert.match(bombPrompt, /Narrate defeat and victory directly when your verdict matches the OUTCOME PREVIEW below/);
        assert.doesNotMatch(bombPrompt, noNums);
    }
});

test('Hybrid typed needsIntent turns include [PLAN] lock when enabled and preserve reposition moveCues', () => {
    const start = gm(
        tag('EQUIP', { target: 'Sol', slot: 'ranged', item: 'Hunting Bow', atk: 2 }) +
        tag('ENCOUNTER', { ambush: false, enemies: ['Scout'] }) +
        tag('ENV', { objects: ['Stone pillar'] }),
    );
    const state = run([start, user('I duck behind the stone pillar and shoot Scout!')]);
    assert.equal(state.combat.pending.needsIntent, true);
    assert.equal(state.combat.moved?.Sol, 'cover');
    const prompt = buildStatePrompt(state, {
        presetPrompts: [{ identifier: 'scene-plan', content: '## rule: scene plan', enabled: true }],
    });
    assert.match(prompt, /Open with a 2-line \[PLAN\]\.\.\.\[\/PLAN\] locking the verdict and who remains in the fight\./);
    assert.match(prompt, /Sol just ducked into COVER behind [Ss]tone pillar before acting — weave that reposition into the prose\./);
});

test('Hybrid alternatives prompt includes RPG_TALK verdicts and RPG_JOIN while omitting strike verdicts on dialogue turns', () => {
    const start = gm(tag('ENCOUNTER', { ambush: false, enemies: ['Scout'] }));
    const talkTurn = run([start, user('I ask Scout to lower her blade and join our party instead.')]);
    assert.equal(talkTurn.combat.pending.needsIntent, true);
    assert.deepEqual(talkTurn.combat.pending.hint.alternatives, ['TALK', 'DEFEND']);
    const talkPrompt = buildStatePrompt(talkTurn);
    assert.match(talkPrompt, /check, ineffective, minor, meaningful, breakthrough, hostile/);
    assert.match(talkPrompt, /RPG_JOIN \{"name":"Exact Name"\}/);
    assert.doesNotMatch(talkPrompt, /miss, glancing, hit, critical/);
    assert.doesNotMatch(talkPrompt, /SURVIVAL LOCK|OUTCOME PREVIEW/);

    const strikeTurn = run([start, user('I slash at Scout!')]);
    assert.deepEqual(strikeTurn.combat.pending.hint.alternatives, ['FIGHT', 'TALK', 'DEFEND']);
    const strikePrompt = buildStatePrompt(strikeTurn);
    assert.match(strikePrompt, /check, ineffective, minor, meaningful, breakthrough, hostile/);
    assert.match(strikePrompt, /RPG_JOIN \{"name":"Exact Name"\}/);
    assert.match(strikePrompt, /RPG_LEAVE \{"name":"Exact Name"\}/);
    assert.match(strikePrompt, /For a strike include target and verdict \(miss, glancing, hit, critical\)\./);
});

test('letting enemies flee or enemies retreating ends combat with victory recap, XP, and Nemesis tracking without misparsing as player FLEE', () => {
    const solo = gm(
        tag('JOIN', { name: 'Mira' }) +
        tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: [{ name: 'Vane the Red', level: 4 }] }),
    );

    // Enemy-directed flee phrases must never trigger player FLEE
    for (const phrase of [
        'I lower my blade and let Vane the Red flee.',
        'I let the enemies flee the battle.',
        'Get out of here before I change my mind!',
        'Run away while you still can!',
    ]) {
        const pendingState = run([solo, user(phrase)], { chatAction: 'code' });
        assert.equal(pendingState.combat.pending.action, 'TALK', `expected TALK for: ${phrase}`);
    }
    assert.equal(run([solo, user('I turn and flee the battle!')], { chatAction: 'code' }).combat.pending.action, 'FLEE');

    // 1. Freeform chat letting enemy flee with RPG_LEAVE alone (even while companion Mira still hasn't acted)
    const leaveOnly = run([
        solo,
        user('I lower my weapon and let Vane the Red flee.'),
        gm('Vane scrambles into the treeline. ' + tag('LEAVE', { name: 'Vane the Red' })),
    ]);
    assert.equal(leaveOnly.combat, null, 'combat ends immediately in victory when sole active enemy flees');
    assert.equal(leaveOnly.aftermath?.outcome, 'victory');
    assert.deepEqual(leaveOnly.aftermath?.recap?.fled, ['Vane the Red']);
    assert.ok(leaveOnly.aftermath?.xp > 0, 'awards victory XP');
    assert.equal(leaveOnly.nemeses?.[0]?.name, 'Vane the Red');
    assert.equal(leaveOnly.nemeses?.[0]?.outcome, 'fled');
    assert.match(buildStatePrompt(leaveOnly), /"fled":\["Vane the Red"\]/);

    // 2. RPG_TALK + RPG_LEAVE (or RPG_LEAVE All enemies) on a multi-foe group
    const duo = gm(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: ['Raider 1', 'Raider 2'] }));
    const groupLeave = run([
        duo,
        user('Drop everything and get out of here!'),
        gm('Both raiders bolt into the brush. ' +
            tag('TALK', { actor: 'Sol', target: 'Raider 1', verdict: 'breakthrough' }) +
            tag('LEAVE', { name: 'All enemies' })),
    ]);
    assert.equal(groupLeave.combat, null);
    assert.deepEqual(groupLeave.aftermath?.recap?.fled, ['Raider 1', 'Raider 2']);

    // 3. RPG_ATTACK with kind:"flee" on enemy turn
    const atkFlee = run([
        solo,
        user('[FIGHT → Vane the Red]'),
        gm('Vane staggers and bolts! ' +
            tag('FIGHT', { actor: 'Sol', target: 'Vane the Red', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Vane the Red', name: 'Bolts into the brush', kind: 'flee' })),
    ]);
    assert.equal(atkFlee.combat, null);
    assert.deepEqual(atkFlee.aftermath?.recap?.fled, ['Vane the Red']);

    // 4. Forgiving prose fallback when small model narrates enemy flight without RPG_LEAVE or RPG_ATTACK
    const forgivingFlee = run([
        solo,
        user('I let them run away.'),
        gm('Vane the Red turns tail and bolts away into the dark jungle.' +
            tag('TALK', { actor: 'Sol', target: 'Vane the Red', verdict: 'breakthrough' })),
    ]);
    assert.equal(forgivingFlee.combat, null, 'forgiving mode closes combat when player lets foes flee and AI narrates flight');
    assert.deepEqual(forgivingFlee.aftermath?.recap?.fled, ['Vane the Red']);

    const taglessFlee = run([
        solo,
        user('I let Vane the Red flee.'),
        gm('Vane the Red scrambles away into the undergrowth without looking back.'),
    ]);
    assert.equal(taglessFlee.combat, null, 'tagless forgiving reply also closes combat cleanly');

    // 5. Partial flight keeps combat active for remaining attackers
    const partial = run([
        duo,
        user('Run while you can!'),
        gm(tag('TALK', { actor: 'Sol', target: 'Raider 1', verdict: 'meaningful' }) +
            tag('LEAVE', { name: 'Raider 1' }) +
            tag('ATTACK', { attacker: 'Raider 2', name: ' desperate slash', target: 'Sol' })),
    ]);
    assert.ok(partial.combat, 'combat continues while Raider 2 remains active');
    assert.equal(partial.combat.enemies.find(e => e.name === 'Raider 1')?.state, 'fled');
    assert.equal(partial.combat.phase, 'defense');

    // 6. Conditional offer ("if ...") and story-locked fights never auto-flee enemies
    const conditional = run([
        solo,
        user('I will let Vane the Red flee if he drops the key.'),
        gm('Vane hesitates, eyeing your blade, and bolts away? No, he waits for your move.' +
            tag('TALK', { actor: 'Sol', target: 'Vane the Red', verdict: 'minor' })),
    ]);
    assert.ok(conditional.combat, 'withheld condition cannot auto-flee an enemy without an explicit tag');

    const locked = gm(tag('ENCOUNTER', { class: 'BOSS', surrender: false, enemies: [{ name: 'Apex Warden', level: 12 }] }));
    const lockedTry = run([
        locked,
        user('[TALK → Apex Warden] Leave us!'),
        gm(tag('TALK', { actor: 'Sol', target: 'Apex Warden', verdict: 'minor' }) +
            tag('LEAVE', { name: 'Apex Warden' }) +
            tag('ATTACK', { attacker: 'Apex Warden', name: 'Crushing Sweep', target: 'Sol' })),
    ]);
    assert.ok(lockedTry.combat, 'story-locked encounter blocks enemy flight');
    assert.equal(lockedTry.combat.enemies[0].state, 'active');
    assert.equal(lockedTry.combat.enemies[0].level, 12);
});

test('story encounter prompt requires explicit enemy level/tier above PC LV and parses high threat tiers', () => {
    const storyPrompt = buildStatePrompt(run([]));
    assert.match(storyPrompt, /enemies do NOT auto-scale above pc unless tagged — omitting "level"\/"tier" defaults foes to PC LV/);
    assert.match(storyPrompt, /"overwhelming"\|"calamity"/);

    const apex = run([
        gm(tag('ENCOUNTER', {
            class: 'BOSS',
            random: false,
            enemies: [{ name: 'Jungle Behemoth', tier: 'overwhelming', size: 'strong' }],
        })),
    ]);
    const foe = apex.combat.enemies[0];
    assert.equal(foe.level, 11, 'overwhelming tier adds +10 LV on uncapped story foe');
    assert.ok(foe.maxHp >= 450, `expected high-LV strong BOSS HP >= 450, got ${foe.maxHp}`);
});


