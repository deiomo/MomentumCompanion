import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';
import { TAG_NAMES } from '../modules/engine/tags.js';
import { RULE_PHASES, gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { extractPresetPrompts, parsePlanSettings } from '../modules/engine/planPrefill.js';
import { checkSetup } from '../modules/setup/check.js';
import { HYBRID_COMBAT_DEFAULTS } from '../modules/engine/interpretation.js';

const primer = '7c2b6c2f-a6c9-45ce-99de-11e1eeaa2dca';
const tones = '50d600d4-17c8-44da-8eb3-cd620accd048';
const custom = '25bc372f-b0ae-4a7d-a172-14b593c1c65c';
const profanity = '9c21d703-fb8c-44fc-a9ab-47043b21afa8';
const editions = [['Simple', loadSimplePreset()], ['Unlimited', loadPreset()]];

for (const [name, preset] of editions) {
    const simple = name === 'Simple';
    const prompts = extractPresetPrompts(preset);
    const options = { skip: !preset && 'Sibling MomentumRPG preset unavailable' };

    test(name + ' uses recognized tags and phases and preserves narrator boundaries in story and battle', options, () => {
        const ids = preset.prompts.map(p => p.identifier);
        assert.equal(new Set(ids).size, ids.length);
        for (const group of preset.prompt_order) {
            assert.deepEqual(group.order.map(p => p.identifier), ids);
            assert.equal(group.order.find(p => p.identifier === primer).enabled, true);
        }
        for (const prompt of prompts) {
            const text = prompt.content ?? '';
            for (const [, tag] of text.matchAll(/\bRPG_([A-Z_]+)\b/g)) {
                assert.ok(TAG_NAMES.includes(tag), prompt.name + ' uses unknown tag ' + tag);
            }
            const blocks = [...text.matchAll(/<!--\s*Momentum rules:\s*(.*?)\s*-->/gi)];
            assert.equal(blocks.length, (text.match(/<!--\s*\/Momentum rules\s*-->/gi) ?? []).length, prompt.name);
            for (const [, labels] of blocks) for (const label of labels.split(/[,\s]+/)) {
                assert.ok(RULE_PHASES.includes(label), prompt.name + ' uses unknown phase ' + label);
            }
        }
        const voice = prompts.find(p => p.identifier === primer).content;
        for (const state of [{}, { combat: { phase: 'defense', enemies: [] } }]) {
            const text = gateText(voice, rulePhases(state));
            for (const rule of [/diction/i, /humor/i, /POV/, /player agency/i, /roleplay/i, /private/i, /secrets/i, /confirmed/i, /in-world character/i]) {
                assert.match(text, rule);
            }
            assert.doesNotMatch(text, /priority over .*POV/i);
        }
    });

    test(name + ' resolves every world and narrator pairing without changing other settings', options, () => {
        const between = (first, last) => {
            const start = prompts.findIndex(p => p.identifier === first);
            const end = prompts.findIndex(p => p.identifier === last);
            assert.ok(start >= 0 && end > start);
            return prompts.slice(start + 1, end);
        };
        const worlds = between(tones, primer);
        const premades = prompts.filter(p => /^\* active tone:? /i.test(p.content));
        const voices = premades.concat(simple
            ? prompts.filter(p => /^\* \*\*narrator — /i.test(p.content))
            : between(custom, profanity));
        assert.ok(worlds.length >= (simple ? 11 : 35));
        assert.ok(voices.length >= (simple ? 14 : 39));
        const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS }, world: { enabled: false } };
        const names = new Set();
        const palettes = new Set();
        for (const world of worlds) for (const voice of voices) {
            const active = prompts.map(p => p === world || p === voice ? { ...p, enabled: true } : p);
            const plan = parsePlanSettings(active);
            assert.equal(plan?.mode, name.toLowerCase());
            assert.ok(plan.beats.length && plan.narrator, world.name + ' with ' + voice.name);
            names.add(plan.narrator);
            palettes.add(simple ? plan.theme : plan.beats[0]);
            const warnings = checkSetup({ settings, presetName: name, prompts: active }).filter(r => r.level === 'warn');
            assert.deepEqual(warnings.map(r => r.text), [], world.name + ' with ' + voice.name);
        }
        assert.equal(names.size, voices.length);
        assert.equal(palettes.size, worlds.length);
        for (const label of ['Paige', 'Sola', 'Hana', 'Xavier', 'Uncle Ikaika']) assert.ok(names.has(label));
        if (!simple) {
            assert.ok(names.has('spicy'));
            assert.ok(palettes.has('sexual'));
            assert.ok(!palettes.has('spicy'));
        }
    });
}

test('both editions use the same narrator guidance and premade voice text', { skip: editions.some(([, preset]) => !preset) }, () => {
    const shared = ([, preset]) => Object.fromEntries(preset.prompts
        .filter(p => p.identifier === primer || /^\* active tone:? /i.test(p.content))
        .map(p => [p.identifier, p.identifier === primer ? p.content.slice(p.content.indexOf('\n')) : p.content]));
    assert.deepEqual(shared(editions[0]), shared(editions[1]));
});
