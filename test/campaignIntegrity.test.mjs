import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, replayChat, snapshotState, previewDefenseBreakdown } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';
import { findChoices, resolveSelectedChoice } from '../modules/engine/choices.js';
import { applyRuleChanges, previewRuleChanges, ruleChanges, ruleSummary, turnRules } from '../modules/engine/turnRules.js';
import { extractPresetPrompts } from '../modules/engine/planPrefill.js';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { renderControlPanelHtml } from '../modules/setup/controlPanel.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (name, data) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
const ai = (mes, extra) => ({ is_user: false, mes, ...(extra && { extra }) });
const user = (mes, extra) => ({ is_user: true, mes, ...(extra && { extra }) });
const play = (chat, options) => replayChat(chat, { pcName: 'Sol', forgiving: true, ...options }).state;
const menu = (first) => 'What will you do?\n1. ' + first + '\n2. Wait here.\n3. Signal Mira.\n4. Retreat quietly.\n5. Talk.';
const drink = 'Drink the healing potion.';
const start = () => ai(tag('GIVE', { item: 'Healing Potion', heal: 10 }) + menu(drink),
    { momentum_fixes: [{ op: 'hp', target: 'Sol', value: 6 }] });
const stats = (s) => [s.party[0].hp, s.inventory.length];
const menus = (chat, options = {}) => buildStatePrompt(play(chat, options), {
    playerMessage: chat.at(-1).mes, lastAiMessage: chat.at(-2).mes, ...options,
});

test('Continue restores all stacks across the old 100-stack boundary with effects and equipment intact', () => {
    for (const count of [99, 100, 101, 125, 300]) {
        const chat = Array.from({ length: count - 2 }, (_, i) => ai(tag('GIVE', { item: 'Relic ' + i, qty: 2 })));
        chat.push(ai(tag('GIVE', { item: 'Field Dressing', heal: 7, qty: 3 }) +
            tag('GIVE', { item: 'Vault Key' }) + tag('GIVE', { item: 'Iron Sword', slot: 'weapon', atk: 3, equip: true })));
        const original = play(chat);
        assert.equal(original.inventory.length, count);
        const carry = JSON.parse(JSON.stringify(snapshotState(original)));
        const restored = play([], { carry });
        assert.deepEqual(restored.inventory, original.inventory);
        assert.deepEqual(restored.party[0].equipment, original.party[0].equipment);
        assert.equal(restored.inventory.at(-1).name, 'Vault Key');
    }
});

test('Continue validates and merges malformed stacks beyond entry 100', () => {
    const inventory = Array.from({ length: 100 }, (_, i) => ({ name: 'Token ' + i, qty: 1 }));
    inventory.push(null, {}, { name: 'Token 3', qty: 7 }, { name: 'Ruined', qty: -1 }, { name: 'Vault Key', qty: 1 });
    const s = play([], { carry: { inventory } });
    assert.equal(s.inventory.length, 101);
    assert.equal(s.inventory[3].qty, 8);
    assert.equal(s.inventory.at(-1).name, 'Vault Key');
});

test('item suggestions, questions, negation and conversation neither prompt nor auto-consume', () => {
    for (const text of [
        "I don't drink the healing potion.", 'I won’t drink the potion.', 'Can I drink the healing potion?',
        'I tell Mira not to drink the healing potion.', 'I think about drinking the healing potion.',
        'I consider using the potion.', 'If I drink the potion, we might survive.',
        'I ask “Drink the potion?”', '"Drink the healing potion!"', 'I put the potion down.',
        "I don't drink it. I hand the healing potion to Mira.", 'Without drinking the potion I hide.',
        'If I get hurt, I drink the potion.', 'I take a healing potion from my bag.', 'I dont drink the potion.',
    ]) {
        const chat = [start(), user(text)];
        assert.doesNotMatch(menus(chat), /Item action detected/, text);
        assert.deepEqual(stats(play([...chat, ai('The light fades.')])), [6, 1], text);
    }
    for (const reply of ['You leave the bottle untouched.', 'Before you can drink it, the cork breaks.']) {
        assert.deepEqual(stats(play([start(), user(drink), ai(reply)])), [6, 1]);
    }
});

test('item matching distinguishes declined and accepted actions in one message', () => {
    const chat = [start(), ai(tag('GIVE', { item: 'Blue Tonic', heal: 2 })),
        user("I don't drink the healing potion, but I use the Blue Tonic.")];
    assert.match(menus(chat), /Item action detected \("Blue Tonic"/);
    const s = play([...chat, ai('You finish the tonic.')], { codeGearScaling: false });
    assert.deepEqual(stats(s), [8, 1]);
    assert.equal(s.inventory[0].name, 'Healing Potion');
});

test('typed menu numbers use the same story item cues and recovery as the full HUD action', () => {
    for (const input of [drink, '1', '[1]', '#1.', 'choice 1', 'Option 1']) {
        const chat = [start(), user(input)];
        assert.match(menus(chat), /Item action detected/);
        for (const event of ['', tag('TAKE', { item: 'Healing Potion' }), tag('ITEM', { item: 'Healing Potion' })]) {
            assert.deepEqual(stats(play([...chat, ai('You finish the bottle.' + event)])), [16, 0], input);
        }
        assert.equal(chat[1].mes, input);
    }
});

test('choice expansion respects disabled menus, invalid numbers, OOC and edited menus in cached replay', () => {
    const chat = [start(), user('1'), ai('You act.')];
    const cache = {};
    assert.deepEqual(stats(play(chat, { cache })), [16, 0]);
    assert.deepEqual(stats(play(chat, { cache, storyChoices: false })), [6, 1]);
    for (const input of ['8', '1 gold', '[OOC] 1']) {
        assert.deepEqual(stats(play([start(), user(input), chat[2]], { cache })), [6, 1]);
    }
    assert.deepEqual(stats(play(chat, { cache })), [16, 0]);
    chat[0].mes = chat[0].mes.replace(drink, 'Wait.');
    assert.deepEqual(stats(play(chat, { cache })), [6, 1]);
    const long = 'Follow the wall and '.repeat(8) + 'drink the healing potion.';
    assert.equal(findChoices(menu(long))[0], long);
    assert.equal(resolveSelectedChoice('1', menu(long)).text, long);
});

test('numbered opening strikes suppress random encounters and recover the same omitted shot', () => {
    const shot = 'I shoot the guard in the hallway.';
    const setup = ai(tag('GIVE', { item: 'Makarov PM', slot: 'ranged', equip: true, atk: 3 }) + menu(shot));
    const encounters = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0, themes: 'Raid' });
    const reply = ai('The bullet clips the guard.' + tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Facility Guard', size: 'strong' }] }));
    for (const input of ['1', shot]) {
        const chat = [setup, user(input)];
        assert.match(menus(chat), /OPENING STRIKE DETECTED/);
        assert.equal(play(chat, { encounters }).encounter.pending, null);
        const state = play([...chat, reply], { encounters });
        assert.equal(state.combat.enemies[0].hp, 9);
        assert.equal(state.party[0].momentum, 15);
    }
});

const incoming = (name, fields = {}, tail = '') => ai(
    tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: true, enemies: ['Rogue'] }) +
    tag('ATTACK', { attacker: 'Rogue', target: 'Sol', name, ...fields }) + tail);
const defend = (verdict) => ai(tag('DEFEND', { results: [{ attacker: 'Rogue', target: 'Sol', verdict, move: 'duck' }] }));
const explicit = { codeAutoStatuses: false };
const poison = tag('STATUS', { target: 'Sol', status: 'POISONED', turns: 3 });

test('attack fields, trailing status tags and duplicates all wait for defense and apply once', () => {
    for (const verdict of ['clean', 'counter', 'glancing', 'full']) {
        const field = { status: 'POISONED' };
        const outcomes = [];
        for (const attack of [incoming('Arrow Shot', field), incoming('Arrow Shot', {}, poison), incoming('Arrow Shot', field, poison)]) {
            const chat = [attack, user('I duck.')];
            const pending = play(chat, explicit);
            assert.deepEqual(pending.party[0].statuses, {});
            const s = play([...chat, defend(verdict)], explicit);
            outcomes.push([s.party[0].hp, s.party[0].statuses.POISONED]);
        }
        assert.deepEqual(outcomes[1], outcomes[0]);
        assert.deepEqual(outcomes[2], outcomes[0]);
        if (['clean', 'counter'].includes(verdict)) assert.deepEqual(outcomes[0], [20, undefined]);
        if (verdict === 'full') assert.deepEqual(outcomes[0], [10, 2]);
    }
});

test('independent status effects remain immediate and attack debuffs are scoped to the targeted hit', () => {
    const independent = tag('STATUS', { target: 'Sol', status: 'POISONED', independent: true, turns: 3 });
    assert.equal(play([incoming('Arrow Shot', {}, independent)], explicit).party[0].statuses.POISONED, 3);
    const area = ai(tag('JOIN', { name: 'Mira' }) + incoming('Arrow Shot', { target: 'ALL' }, poison).mes);
    const s = play([area], explicit);
    const hits = s.combat.attacks[0].hits;
    assert.equal(hits.find((h) => h.name === 'Sol').explicitStatus, 'POISONED');
    assert.equal(hits.find((h) => h.name === 'Mira').explicitStatus, undefined);
});

test('explicit tactical attacks need a declared status and still allow interruption', () => {
    const flash = (fields, verdict, mode) => play([incoming('Flashbang Toss', fields), user('I duck.'), defend(verdict)], mode).party[0];
    assert.deepEqual(flash({}, 'full', explicit).statuses, {});
    assert.equal(flash({}, 'full', {}).statuses.BLINDED, 2);
    assert.equal(flash({ damage: false, status: 'BLINDED' }, 'full', explicit).statuses.BLINDED, 2);
    assert.deepEqual(flash({ status: 'BLINDED' }, 'clean', explicit).statuses, {});
    assert.deepEqual(play([incoming('Radio Call'), user('I duck.'), defend('full')], explicit).party[0].statuses, {});
});

test('saved status rules protect history, attack forecasts and swipes after a mode switch', () => {
    const chat = [incoming('Knife Slash'), user('I duck.'), defend('full')];
    const cache = {};
    const original = play(chat, { cache });
    assert.equal(original.party[0].hp, 12);
    applyRuleChanges(ruleChanges(chat, { codeAutoStatuses: true, forgiving: true }));
    assert.equal(play(chat, { ...explicit, cache }).party[0].hp, 12);
    assert.equal(play(chat, { ...explicit, cache }).codeAutoStatuses, false, 'next action uses live settings');
    chat[2] = defend('clean');
    assert.equal(play(chat, { ...explicit, cache }).party[0].hp, 20);
    chat[2] = defend('full');
    assert.equal(play(chat, { ...explicit, cache }).party[0].hp, 12);
    chat[0].extra.momentum_rules.codeAutoStatuses = false;
    assert.equal(play(chat, { cache }).party[0].hp, 14, 'in-place rule edits invalidate cached history');
    assert.deepEqual(play(chat, { cache }), play(chat));
    const pending = play(chat.slice(0, 2));
    assert.equal(previewDefenseBreakdown(pending)[0].full.hpLeft, 14);
});

test('preserving earlier turns, previewing and applying a recalculation are separate operations', () => {
    const chat = [ai(tag('GIVE', { item: 'Star Blade', slot: 'weapon', atk: 25, equip: true })), user('Search.'),
        ai(tag('GIVE', { item: 'Elixir of Life', heal: 50 }))];
    const original = structuredClone(chat);
    const prior = { codeGearScaling: true, forgiving: true };
    const now = { ...prior, codeGearScaling: false };
    const rollback = applyRuleChanges(ruleChanges(chat, prior));
    assert.equal(ruleChanges(chat, now).length, 0);
    const saved = structuredClone(chat);
    const changes = ruleChanges(chat, now, { recalculate: true });
    const preview = previewRuleChanges(chat, changes);
    const items = (history) => {
        const s = play(history, now);
        return [s.party[0].equipment.weapon.atk, s.inventory[0].heal];
    };
    assert.deepEqual(items(chat), [10, 10]);
    assert.deepEqual(items(preview), [25, 50]);
    assert.match(ruleSummary(play(preview, now)), /Star Blade \+25 ATK.*Elixir of Life \+50 HP/);
    assert.deepEqual(chat, saved, 'preview leaves history untouched');
    const undo = applyRuleChanges(changes);
    assert.deepEqual(items(chat), [25, 50]);
    undo();
    assert.deepEqual(chat, saved);
    rollback();
    assert.deepEqual(chat, original);
});

test('legacy defense mode, custom extras and swipe metadata survive protection and rollback', () => {
    const chat = [user('Duck.', { momentum_defense_code: false, vendor: { option: 1 } })];
    chat[0].swipe_id = 0;
    chat[0].swipe_info = [{ extra: structuredClone(chat[0].extra) }];
    const before = structuredClone(chat);
    const undo = applyRuleChanges(ruleChanges(chat, { codeDefenseHabits: true }));
    assert.equal(chat[0].extra.momentum_rules.codeDefenseHabits, false);
    assert.deepEqual(chat[0].swipe_info[0].extra, chat[0].extra);
    assert.notEqual(chat[0].swipe_info[0].extra, chat[0].extra);
    const preview = previewRuleChanges(chat, ruleChanges(chat, { codeDefenseHabits: true }, { recalculate: true }));
    assert.equal(preview[0].extra.momentum_defense_code, true);
    undo();
    assert.deepEqual(chat, before);
    assert.ok(renderControlPanelHtml({ settings: { enabled: true, engine: {} } }).includes('Preview recalculation'));
});

test('saved menu and forgiving rules apply to the answer only, including cached reply edits', () => {
    const chat = [start(), user('1'), ai('You drain the bottle.')];
    const options = { storyChoices: false, forgiving: false, cache: {} };
    applyRuleChanges(ruleChanges(chat, { storyChoices: true, forgiving: true }));
    assert.deepEqual(stats(play(chat, options)), [16, 0]);
    const pending = play(chat, { ...options, upTo: 1 });
    assert.match(buildStatePrompt(pending, { playerMessage: '1', lastAiMessage: chat[0].mes, storyChoices: false }), /Item action detected/);
    assert.equal(play(chat, options).forgiving, undefined);
    chat[1].extra.momentum_rules.storyChoices = false;
    assert.deepEqual(stats(play(chat, options)), [6, 1]);
    assert.deepEqual(play(chat, options), play(chat, { ...options, cache: undefined }));
    chat[1].extra.momentum_rules = { codeGearScaling: 'false', codeAutoStatuses: 0, hp: 999, nsfw: true };
    assert.deepEqual(turnRules(chat[1].extra.momentum_rules), turnRules({}));
});

test('explicit mode disables inferred skill effects and combos in both presets and the engine', (t) => {
    const presets = [loadSimplePreset(), loadPreset()];
    if (presets.some((p) => !p)) return t.skip('Sibling MomentumRPG presets unavailable');
    for (const preset of presets) {
        const presetPrompts = extractPresetPrompts(preset);
        const s = createState({ pcName: 'Sol', ...explicit });
        applyMessage(s, ai(tag('SCENE', { weather: 'Heavy rain' }) +
            tag('ENCOUNTER', { class: 'BOSS', enemies: ['Harbor Warlord'] }) +
            tag('ENV', { factors: ['Rain-soaked planks'] })), 0);
        s.party[0].momentum = 25;
        const playerMessage = '[SKILL Quick → Harbor Warlord] Arc lightning across the wet planks';
        applyMessage(s, user(playerMessage), 1);
        const prompt = buildStatePrompt(s, { presetPrompts, playerMessage });
        assert.doesNotMatch(prompt, /SKILL SYNERGY: Conductive Shock/);
        assert.match(prompt, /automatic status inference is off/);
        const phases = rulePhases(s, playerMessage, { trimStatusRef: true });
        const content = presetPrompts.filter((p) => p.enabled).map((p) => gateText(p.content ?? '', phases)).join('\n');
        assert.match(content, /When inference is off, specify any intended debuff on .RPG_ATTACK/);
        assert.doesNotMatch(content, /landing hits automatically inflict|enemy hits can apply .RPG_STATUS/);
        applyMessage(s, ai(tag('SKILL', { actor: 'Sol', name: 'Arc Lightning', effect: 'damage', verdict: 'clean' })), 2);
        assert.equal(s.combat.enemies[0].statuses.STUNNED, undefined);
    }
});

test('explicit mode never invents a missing skill status from the name', () => {
    function cast(fields) {
        const s = createState({ pcName: 'Sol', ...explicit });
        applyMessage(s, ai(tag('ENCOUNTER', { class: 'BOSS', enemies: ['Rogue'] })), 0);
        s.party[0].momentum = 25;
        applyMessage(s, user('[SKILL Quick → Rogue] Throw pocket sand into his eyes'), 1);
        applyMessage(s, ai(tag('SKILL', { actor: 'Sol', name: 'Throw pocket sand into his eyes', effect: 'status', verdict: 'clean', ...fields })), 2);
        return s.combat.enemies[0].statuses;
    }
    assert.equal(cast({}).BLINDED, undefined);
    assert.ok(cast({ status: 'BLINDED' }).BLINDED);
});
