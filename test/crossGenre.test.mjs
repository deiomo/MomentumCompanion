import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTags, replayChat, snapshotState, detectStoryOpeningStrike } from '../modules/engine/core.js';
import { skillScope } from '../modules/engine/momentum.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { normalizeSceneZone, normalizeSceneCaptive } from '../modules/engine/rules.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';
import { applyRuleChanges, ruleChanges } from '../modules/engine/turnRules.js';
import { parseCombatState } from '../modules/combatState.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const ai = (mes, extra) => ({ mes, is_user: false, extra });
const user = (mes, extra) => ({ mes, is_user: true, extra });
const notice = () => ({ ...ai('Rain begins.', { type: 'narrator' }), is_system: true, name: 'SillyTavern System' });
const tag = (name, data) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
const encounter = (name = 'Watcher') => tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name, size: 'strong' }] });
const play = (chat, options = {}) => replayChat(chat, { pcName: 'Sol', forgiving: true, ...options }).state;
const death = '<!-- game_over -->';
const gold = tag('GOLD', { amount: 50 });
const fence = '\x60\x60\x60';
const battle = ai(encounter());

test('quoted, archived, drafted and unfinished examples do not execute in either death mode', () => {
    for (const wrap of [
        x => '"Console reads ' + x + '"', x => '“' + x + '”', x => '「' + x + '」',
        x => '“Archive\n' + x + '\nend”', x => '<blockquote>\n' + x + '\n</blockquote>',
        x => '> Archive: ' + x, x => fence + 'text\n' + x + '\n' + fence,
        x => '~~~\r\n' + x + '\r\n~~~', x => fence + '\n' + x,
        x => '[PLAN]' + x + '[/PLAN]', x => '[PLAN]\n' + x,
        x => '<details><details>old</details>' + x + '</details>', x => '<pre>' + x + '</pre>',
        x => '<think>possible outcome\n' + x,
    ]) {
        for (const noGameOver of [false, true]) {
            const chat = [ai(tag('JOIN', { name: 'Mira' })), user('I read a log.'), ai(wrap(death))];
            const state = play(chat, { noGameOver });
            assert.equal(state.gameOver, false, wrap(death));
            assert.deepEqual(state.party.map(m => m.hp), [20, 18]);
            assert.equal(parseCombatState(chat).isGameOver, false);
        }
        assert.deepEqual(parseTags(wrap(gold)), []);
        assert.deepEqual(parseTags(wrap(gold.replace('RPG_', 'MOM_'))), []);
    }
});

test('live events after examples still work and only a final dedicated marker ends play', () => {
    const text = fence + '\n' + gold + '\n' + death + '\n' + fence + '\n' + gold;
    assert.equal(play([ai(text)]).gold, 50);
    assert.equal(parseTags(text)[0].at, text.lastIndexOf('RPG_GOLD'));
    assert.equal(play([ai('You read ' + death)]).gameOver, false);
    assert.equal(play([ai(death + '\nYou keep going.')]).gameOver, false);
    const end = [ai('The end.\r\n' + death + '\n')];
    assert.equal(play(end).gameOver, true);
    assert.equal(parseCombatState(end).isGameOver, true);
    assert.equal(play(end, { noGameOver: true }).party[0].hp, 1);
    assert.equal(play([ai('The guards’ hands relax. ' + gold)]).gold, 50);
    assert.equal(play([ai("The guards' hands relax. " + gold)]).gold, 50);
    const archive = ai(fence + '\n## Archive joined the party.\n' + fence);
    assert.equal(play([archive]).party.length, 1);
});

test('peaceful story actions preserve encounter rolls, prompts and HP across genres', () => {
    const encounters = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0, themes: 'Raid' });
    for (const mes of [
        'I cast a healing spell on Mira.', 'I shoot a photo of the evidence.', 'I throw a coin into the fountain.',
        'I kick the ball toward the goal.', 'I attack the premise of the treaty.', 'I give Mira a flu shot.',
        'I toss another log into the fire.', 'I remember how the monster attacked us.', 'I cast my line into the sea.',
        'I refuse to attack the Watcher.', 'I fire up the engines.', 'I strike a chord on the piano.',
        'Can I attack the Watcher?', 'I watch the guard attack us.', 'I hear the enemy shoot.', 'I think about shooting him.',
        'I never attack civilians.', 'I decline to shoot.', 'They attack the village.', 'I prepare to attack.',
        'I shoot a roll of film.', 'My opponent lands a punch.', 'I cast an invisibility spell on Mira.',
        'I don’t shoot the guard.', 'I cast a protective ward on Mira.', 'I shoot a group portrait.',
    ]) {
        const chat = [ai(tag('JOIN', { name: 'Mira' })), user(mes)];
        const before = play(chat, { encounters });
        assert.ok(before.encounter.pending, mes);
        assert.doesNotMatch(buildStatePrompt(before, { playerMessage: mes }), /OPENING STRIKE DETECTED/, mes);
        const after = play([...chat, battle]);
        const foe = after.combat.enemies[0];
        assert.equal(foe.hp, foe.maxHp, mes);
        assert.ok(after.party.every(m => !m.momentum), mes);
    }
    for (const mes of ['I cast a fireball at the Watcher.', 'I punch the Watcher.', 'I hurl a grenade into the patrol.']) {
        assert.ok(detectStoryOpeningStrike(play([]), mes), mes);
    }
});

test('a peaceful combat gesture or refusal cannot become a forgiving strike', () => {
    for (const mes of ['I raise a white flag.', "I don't attack.", 'I refuse to fight.', 'I lay my sword on the ground.',
        'I never attack civilians.', 'I decline to shoot.', 'They attack the village.', 'I prepare to attack.',
        'I shoot a roll of film.', 'My opponent lands a punch.', 'I cast an invisibility spell on Mira.',
        "I don't want to fight.", 'Can I attack the Watcher?', 'I watch the guard attack us.',
        'I bow.', 'I sign for a ceasefire.', 'I show the envoy my credentials.', 'I shoot a photo of the Watcher.']) {
        const chat = [battle, user(mes)];
        assert.equal(play(chat).combat.pending.action, 'TALK', mes);
        const after = play([...chat, ai('The Watcher listens quietly.')]);
        const foe = after.combat.enemies[0];
        assert.equal(foe.hp, foe.maxHp);
    }
});

test('unknown language waits for a decision and explicit tags or commands still resolve', () => {
    for (const mes of ['Me rindo.', 'Je me rends.', '降参します。', 'I sing a lullaby.']) {
        const chat = [battle, user(mes)];
        const pending = play(chat);
        const prompt = buildStatePrompt(pending, { playerMessage: mes });
        assert.match(prompt, /ask for clarification/);
        assert.doesNotMatch(prompt, /DAMAGE & HP FORECAST|FIGHT flavour/);
        const after = play([...chat, ai('A quiet moment.')]);
        const foe = after.combat.enemies[0];
        assert.equal(foe.hp, foe.maxHp);
        assert.equal(after.combat.phase, 'player');
        assert.equal(after.party[0].momentum, 0);
        assert.equal(after.combat.acted.length, 0);
        assert.match(after.lastEvents.map(e => e.text).join(' '), /turn is still open/);
    }
    assert.equal(play([battle, user('Me rindo.'), ai(tag('YIELD', { verdict: 'accepted' }))]).combat, null);
    for (const mes of ['[FIGHT → Watcher] Strike', 'I punch the Watcher.']) {
        const enemy = play([battle, user(mes), ai('It connects.')]).combat.enemies[0];
        assert.ok(enemy.hp < enemy.maxHp);
    }
});

test('system notes preserve the selected action and rules through a cached replay, only once', () => {
    const setup = ai(tag('GIVE', { item: 'Healing Potion', qty: 2, heal: 10 }) + '\n1. Drink the healing potion.\n2. Wait.',
        { momentum_fixes: [{ op: 'hp', target: 'Sol', value: 6 }] });
    for (const mes of ['1', 'Drink the healing potion.']) {
        const cache = {};
        const chat = [structuredClone(setup), user(mes), notice(), notice()];
        applyRuleChanges(ruleChanges(chat, { storyChoices: true, forgiving: true }));
        play(chat, { cache });
        const reply = ai('You finish the healing potion.');
        chat.push(reply, notice(), structuredClone(reply));
        applyRuleChanges(ruleChanges(chat, { forgiving: false }));
        const state = play(chat, { cache, forgiving: false });
        assert.equal(state.party[0].hp, 16);
        assert.equal(state.inventory[0].qty, 1);
        assert.deepEqual(state, play(chat, { forgiving: false }));
        assert.equal(reply.extra?.momentum_rules, undefined);
    }
    const hidden = { ...ai(gold), is_system: true };
    assert.equal(play([notice(), hidden]).gold, 50);
});

test('stored dice inputs survive insertion, removal, reload, swipe and recalculation', () => {
    const chat = [battle, user('[FIGHT → Watcher] Punch'), ai(tag('FIGHT', { actor: 'Sol', target: 'Watcher', verdict: 'hit' }))].map(m => structuredClone(m));
    const result = history => {
        const before = play(history.slice(0, -1));
        const after = play(history);
        const foe = after.combat.enemies[0];
        return [before.combat.pending.roll, foe.maxHp, foe.hp];
    };
    const old = result(chat);
    applyRuleChanges(ruleChanges(chat, { forgiving: true }));
    assert.deepEqual(result(chat), old);
    const saved = JSON.parse(JSON.stringify(chat));
    saved.unshift(notice(), notice());
    saved.splice(-1, 0, notice());
    saved[saved.length - 1] = ai('A different line of prose. ' + chat.at(-1).mes);
    applyRuleChanges(ruleChanges(saved, { forgiving: true }, { recalculate: true }));
    assert.deepEqual(result(saved), old);
    saved.shift();
    assert.deepEqual(result(saved), old);
});

test('similar spellings resolve exactly, identical names require a side', () => {
    for (const [ally, enemy] of [['Ren', 'Rén'], ['R2-D2', 'R2D2'], ['王', '王子'], ['Ash', 'Ash']]) {
        const begin = ai(tag('JOIN', { name: ally }) + encounter(enemy));
        const status = extra => ai(tag('STATUS', { target: enemy, status: 'BURNING', turns: 2, ...extra }));
        const after = play([begin, status({})]);
        assert.deepEqual(after.party[1].statuses, {});
        assert.equal(after.combat.enemies[0].statuses.BURNING, ally === enemy ? undefined : 2);
        assert.equal(play([begin, status({ targetSide: 'enemy' })]).combat.enemies[0].statuses.BURNING, 2);
        if (ally === enemy) assert.equal(play([begin, status({ targetSide: 'party' })]).party[1].statuses.BURNING, 2);
    }
});

test('skills, freeform attacks, status and position agree on distinct roster spellings', () => {
    const setup = ai(tag('JOIN', { name: 'Ren' }) + tag('JOIN', { name: 'Rén' })
        + tag('ENCOUNTER', { enemies: ['Unit-1', 'Unit1'] }));
    const s = play([setup]);
    assert.deepEqual(s.party.map(m => m.name), ['Sol', 'Ren', 'Rén']);
    assert.deepEqual(s.combat.enemies.map(m => m.name), ['Unit-1', 'Unit1']);
    assert.equal(skillScope(s, { target: 'Rén' }).ally, s.party[2]);
    assert.equal(skillScope(s, { target: 'Rèn' }).ally, undefined);
    assert.equal(skillScope(s, { target: 'Unit1' }).enemy, s.combat.enemies[1]);
    assert.equal(skillScope(s, { target: 'Unit 1' }).enemy, undefined);
    assert.equal(play([setup, user('I attack Unit1.')]).combat.pending.target, 'Unit1');
    assert.ok(play([setup, user('I attack Unit 1.')]).combat.pending.invalid);
    const mirror = play([ai(tag('JOIN', { name: 'Ash' }) + tag('ENCOUNTER', { enemies: ['Ash', 'Guard'] })
        + tag('POS', { target: 'Ash', targetSide: 'enemy', pos: 'far' }))]);
    assert.equal(mirror.combat.enemies[0].pos, 'far');
    assert.equal(mirror.party[1].pos, 'near');
    const mixed = play([ai(tag('JOIN', { name: 'Ren' }) + encounter('Rén'))]);
    assert.equal(skillScope(mixed, { target: 'Rén' }).ally, undefined);
    assert.equal(skillScope(mixed, { target: 'Ren' }).enemy, undefined);
});

test('stack identity survives restore, exact removal and canonical Unicode spelling', () => {
    const names = ['Key A-1', 'Key A1', 'Dose 1.5 mg', 'Dose 15 mg', '⚙️', '🗝️', '🍎', '🍊', 'A+B', 'AB', 'Café', 'Cafe'];
    const chat = [ai([...names, 'Cafe\u0301'].map(item => tag('GIVE', { item })).join(''))];
    const original = play(chat);
    assert.deepEqual(original.inventory.map(i => i.name), names);
    assert.equal(original.inventory.at(-2).qty, 2);
    const carry = JSON.parse(JSON.stringify(snapshotState(original)));
    assert.deepEqual(play([], { carry }).inventory, original.inventory);
    const taken = play([ai(tag('TAKE', { item: 'Dose 15 mg' }))], { carry });
    assert.ok(taken.inventory.some(i => i.name === 'Dose 1.5 mg'));
    assert.ok(!taken.inventory.some(i => i.name === 'Dose 15 mg'));
});

test('zone and custody negations are directional, copied menus preserve previous facts', () => {
    for (const phrase of ['Not safe', 'Unsafe', 'No longer safe']) assert.equal(normalizeSceneZone(phrase), 'Dangerous');
    assert.equal(normalizeSceneZone('Not dangerous'), 'Safe');
    for (const phrase of ['No longer captive', 'Not a prisoner', 'Not restrained', 'Not captured']) {
        assert.equal(normalizeSceneCaptive(phrase), false);
    }
    assert.equal(normalizeSceneCaptive('Not free'), true);
    const scene = data => ai(tag('SCENE', data));
    const s = play([scene({ zone: 'Dangerous', captive: true }), scene({ zone: 'Safe / Dangerous', captive: 'Captive / Free' })]);
    assert.equal(s.scene.zone, 'Dangerous');
    assert.equal(s.scene.captive, true);
});

test('props stay ordinary unless the GM specifies equipment', () => {
    const give = (item, data = {}) => play([ai(tag('GIVE', { item, ...data }))]).inventory[0];
    for (const item of ['Hair Bow', 'Silk Bow', 'Bow Tie', 'Glue Gun', 'Prop Sword', 'Water Gun']) {
        assert.ok(!give(item).slot, item);
    }
    assert.equal(give('Bow Tie', { slot: 'accessory' }).slot, 'accessory');
    assert.equal(give('Hunting Bow').slot, 'ranged');
    assert.ok(!give('Laser Rifle', { slot: 'item' }).slot);
});

test('a short prompt retains requested, quest and recent items without editing the full bag', () => {
    const inventory = Array.from({ length: 500 }, (_, n) => ({ name: 'Navigation data crystal ' + n, qty: 1 }));
    inventory[1].name = 'Vault Key';
    const s = play([], { carry: { inventory } });
    const before = structuredClone(s.inventory);
    const line = options => buildStatePrompt(s, options).split('\n').find(l => l.startsWith('Inventory:'));
    const text = line({ playerMessage: 'I inspect Navigation data crystal 3.' });
    assert.ok(text.length < 2500);
    assert.match(text, /Navigation data crystal 3 ×1/);
    assert.match(text, /Vault Key ×1/);
    assert.match(text, /Navigation data crystal 499 ×1/);
    assert.match(text, /more stacks in HUD/);
    assert.match(line({ playerMessage: '1', lastAiMessage: '1. Read Navigation data crystal 7.\n2. Leave.' }), /crystal 7 ×1/);
    assert.deepEqual(s.inventory, before);
});

test('both presets teach terminal, intent, scene, identity and prop rules', t => {
    const presets = [loadPreset(), loadSimplePreset()];
    if (presets.some(p => !p)) return t.skip('Install both sibling presets to check integration');
    for (const preset of presets) {
        const rules = Object.fromEntries(preset.prompts.map(p => [p.identifier, p.content]));
        assert.match(rules['momentum-gameover'], /alone on the final line/);
        assert.match(rules['momentum-battle'], /leave the turn open/);
        assert.match(rules['momentum-battle'], /exactly one matching player event/);
        assert.match(rules['momentum-battle'], /unconditional party surrender/);
        assert.match(rules['momentum-bridge'], /exact carried item and party recipient/);
        assert.match(rules['momentum-classes'], /hostile intent/);
        assert.match(rules['momentum-statuses'], /targetSide/);
        assert.match(rules['momentum-bridge'], /"slot":"item"/);
        assert.match(rules['momentum-bridge'], /choose one zone/);
    }
});
