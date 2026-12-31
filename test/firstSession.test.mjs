import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommandSender } from '../modules/chatDraft.js';
import { checkSetup } from '../modules/setup/check.js';
import { chatOverrides, combatSummary, presetChanges, scopeLabel, starterStyle, trackerPlan } from '../modules/setup/quickStart.js';
import { CONTROL_PRESETS } from '../modules/setup/controlPanel.js';
import { chatProfile, HYBRID_COMBAT_DEFAULTS } from '../modules/engine/interpretation.js';
import { extractPresetPrompts } from '../modules/engine/planPrefill.js';
import { previewChatAction, replayChat } from '../modules/engine/core.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

function chatBox(t) {
    const old = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
    t.after(() => {
        for (const [key, value] of Object.entries(old)) {
            if (value === undefined) delete globalThis[key];
            else globalThis[key] = value;
        }
    });
    const input = { value: '', focus() {}, setSelectionRange() {}, dispatchEvent() { box.edits++; } };
    const button = { display: 'block', click() { box.sent.push(input.value); } };
    const box = { edits: 0, sent: [], input, button, auto: true, id: 'A', chat: [{ mes: 'Choose', swipe_id: 0 }] };
    globalThis.document = { getElementById: id => id === 'send_but' ? button : box.input };
    globalThis.getComputedStyle = element => element;
    box.getCurrentChatId = () => box.id;
    box.send = createCommandSender(() => box, () => box.busy, () => box.auto);
    return box;
}

test('Only auto-send enabled actions into an empty chat box with a working send button', async t => {
    const box = chatBox(t);
    for (const [auto, action, disabled, display] of [[false, true], [true, false], [true, true, true], [true, true, false, 'none']]) {
        box.input.value = '';
        box.auto = auto;
        Object.assign(box.button, { disabled, display });
        assert.equal(await box.send('Wait', action), true);
        assert.equal(box.input.value, 'Wait');
        assert.deepEqual(box.sent, []);
    }
    box.button.display = 'block';
    box.input.value = '';
    assert.equal(await box.send('Search the room', true), true);
    assert.equal(await box.send('Search the room', true), true);
    assert.deepEqual(box.sent, ['Search the room']);
});

test('Cancel preserves text and replacing a draft never sends, including for numbered shortcuts', async t => {
    const box = chatBox(t);
    for (const auto of [true, false]) {
        box.auto = auto;
        for (const answer of [false, 0, null, -1, true, 1]) {
            const edits = box.edits;
            box.input.value = 'My unfinished reply';
            box.callGenericPopup = async (text, type, value, options) => {
                assert.equal(options.okButton, 'Replace draft');
                assert.equal(options.cancelButton, 'Keep writing');
                return answer;
            };
            const replaced = answer === 1 || answer === true;
            assert.equal(await box.send('Follow Scout', true), replaced);
            assert.equal(box.input.value, replaced ? 'Follow Scout' : 'My unfinished reply');
            assert.equal(box.edits, edits + Number(replaced));
            assert.deepEqual(box.sent, []);
        }
    }
});

test('A stale draft prompt cannot overwrite edits, a new chat, a regenerated reply or a turn in progress', async t => {
    const box = chatBox(t);
    for (const change of [
        () => { box.input.value += ' in progress'; },
        () => { box.input = { ...box.input }; },
        () => { box.id = 'B'; },
        () => { box.chat = [...box.chat]; },
        () => { box.chat.at(-1).swipe_id++; },
        () => { box.chat.at(-1).mes = 'Edited'; },
        () => { box.chat.push({ mes: 'Next' }); },
        () => { box.busy = true; },
    ]) {
        let resolve;
        box.input.value = 'My draft';
        box.callGenericPopup = () => new Promise(done => { resolve = done; });
        const pending = box.send('First option', true);
        assert.equal(await box.send('Second option', true), false);
        change();
        const current = box.input.value;
        resolve(1);
        assert.equal(await pending, false);
        assert.equal(box.input.value, current);
    }
    assert.equal(box.edits, 0);
    assert.deepEqual(box.sent, []);
});

const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS, encounters: { mode: 'off' } }, world: { enabled: false } };
const check = (prompts, mainApi = 'openai', hasChat = true) => checkSetup({ prompts, settings, mainApi, hasChat });

test('The first setup step distinguishes API, missing preset, disabled bridge and missing chat', () => {
    const bridge = [{ identifier: 'momentum-bridge', enabled: true }];
    const first = (...args) => check(...args).find(row => row.prerequisite);
    assert.match(first(bridge, '').text, /Connection type unknown/);
    assert.match(first(bridge, 'textgenerationwebui').text, /Pick Chat Completion/);
    assert.match(first([]).text, /Import or select.*Simple/);
    assert.deepEqual(first([{ ...bridge[0], enabled: false }]).fixes[0].prompts, { 'momentum-bridge': true });
    assert.match(first(bridge, 'openai', false).text, /Open a character chat/);
    assert.equal(first(bridge), undefined);
});

test('Simple (Nocturne) ships ready with its baked-in theme, while starterStyle remains opt-in on theme-picker presets', t => {
    const preset = loadSimplePreset();
    if (!preset) return t.skip('Simple (Nocturne) preset unavailable');
    const prompts = extractPresetPrompts(preset);
    const rows = check(prompts);
    assert.deepEqual(starterStyle(rows), [], 'Nocturne has a built-in theme and does not nag with a starter style card');
    assert.ok(rows.some(r => r.level === 'ok' && /SMT III: Nocturne/i.test(r.text)));

    // Legacy theme-picker Simple presets still get opt-in starterStyle only when blank
    const legacyRows = [
        { key: 'theme', level: 'info', fixes: [{ prompts: { 'momentum-theme-jrpg': true } }] },
        { key: 'narrator', level: 'info', fixes: [{ prompts: { 'momentum-narrator-chronicler': true } }] },
    ];
    assert.equal(starterStyle(legacyRows).length, 2);
    assert.deepEqual(starterStyle([{ ...legacyRows[0], level: 'ok' }, legacyRows[1]]), []);
});

test('Unlimited offers individual tone edits and respects custom narrator tags', t => {
    const preset = loadPreset();
    if (!preset) return t.skip('Unlimited preset unavailable');
    const prompts = extractPresetPrompts(preset);
    const rows = check(prompts);
    assert.deepEqual(starterStyle(rows), []);
    const tone = rows.find(r => r.key === 'tones').fixes[0];
    assert.equal(Object.keys(tone.prompts).length, 1);
    assert.ok(rows.find(r => r.key === 'voice').fixes.some(f => /Paige/i.test(f.label)));
    prompts.find(p => p.identifier === '66280dac-9b5a-4689-95ff-3accf2f252a7').enabled = true;
    const voice = check(prompts).find(r => r.key === 'voice');
    assert.match(voice.text, /Custom voice active/);
    assert.equal(voice.fixes, undefined);
});

test('A preset preview discloses restored encounters and separates global, chat and preset choices', () => {
    const fixes = CONTROL_PRESETS.find(p => p.id === 'hybrid_light').fixes;
    assert.deepEqual(presetChanges(settings, fixes), ['Random encounters · Off → Normal']);
    assert.equal(settings.engine.encounters.mode, 'off');
    assert.equal(scopeLabel([fixes[0], { chat: 'encounters' }, { prompts: {} }]), 'All chats · This chat · Current preset');
    assert.match(combatSummary(settings), /Hybrid.*Typed actions · AI-led/);
    assert.match(combatSummary({ ...settings, engine: { ...settings.engine, ...chatProfile('hybrid') } }), /Hybrid.*Direct commands \+ AI fallback/);
    const saved = { encounters: 'off', battleDensity: 'full', battleLength: 'default', unrelated: true };
    assert.deepEqual(chatOverrides(saved, true).map(r => r.key), ['encounters']);
    assert.deepEqual(chatOverrides(saved, false).map(r => r.key), ['encounters', 'battleDensity']);
});

test('Tracker previews keep profiles and prompts intact and disclose the requested call schedule', () => {
    const prompts = [{ identifier: 'momentum-sheet-scene', name: 'Scene', enabled: true },
        { identifier: 'momentum-companion-trackers', name: 'Trackers', enabled: false }];
    const world = { enabled: false, profile: 'id', frequency: 4 };
    const plan = mode => trackerPlan(world, prompts, mode, [{ id: 'id', name: 'Local model' }]);
    assert.equal(plan('auto').connection, 'Local model');
    assert.match(plan('auto').schedule, /every 4 story replies/);
    assert.match(plan('manual').schedule, /one extra AI call/);
    assert.equal(plan('manual').fixes[1].value, 0);
    assert.deepEqual(plan('manual').changes, { 'momentum-sheet-scene': false, 'momentum-companion-trackers': true });
    assert.deepEqual(plan('off').changes, {});
    assert.equal(trackerPlan(world, prompts, 'manual', []).connection, undefined);
    assert.deepEqual(world, { enabled: false, profile: 'id', frequency: 4 });
    assert.equal(prompts[0].enabled, true);
});

test('Hybrid distinguishes a freeform move awaiting the AI from a locked HUD command', () => {
    const { state } = replayChat([{ is_user: false, mes: '<!-- RPG_ENCOUNTER {"enemies":["Scout","Guard"],"ambush":false} -->' }],
        { ...HYBRID_COMBAT_DEFAULTS, pcName: 'Sol' });
    assert.match(previewChatAction(state, 'I attack the Scout.'), /Freeform action.*Scout.*AI will interpret/);
    assert.equal(previewChatAction(state, '[Sol FIGHT → Scout]'), 'Sol · FIGHT · Scout');
    assert.equal(state.combat.pending, undefined);
});

test('Missing GM decision for a bomb reports what was retained and leaves one turn to retry', () => {
    const result = replayChat([
        { is_user: false, mes: '<!-- RPG_GIVE {"item":"Small Bomb","qty":1} --><!-- RPG_ENCOUNTER {"enemies":["Scout"],"ambush":false} -->' },
        { is_user: true, mes: 'I throw the Small Bomb at Scout.' },
        { is_user: false, mes: 'It sails through the air.' },
    ], { ...HYBRID_COMBAT_DEFAULTS, pcName: 'Sol' });
    assert.match(result.events.get(2)[0].text, /Small Bomb is still in your bag.*turn is still open.*ITEM/);
    assert.equal(result.state.inventory[0].qty, 1);
    assert.equal(result.state.combat.pending, undefined);
    assert.equal(result.state.combat.phase, 'player');
});
