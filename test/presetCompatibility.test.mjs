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
const nocturneCoreIds = [
    'momentum-simple-core',
    'momentum-simple-tone',
    'momentum-simple-npc',
    'momentum-simple-dialogue',
    '623970b9-fc24-4b60-96f9-01c09c06ec50',
];
const editions = [['Simple (Nocturne)', loadSimplePreset()], ['Unlimited', loadPreset()]];

for (const [name, preset] of editions) {
    const simple = name.startsWith('Simple');
    const prompts = extractPresetPrompts(preset);
    const options = { skip: !preset && 'Sibling MomentumRPG preset unavailable' };

    test(name + ' uses recognized tags and phases and preserves narrator boundaries in story and battle', options, () => {
        const ids = preset.prompts.map(p => p.identifier);
        assert.equal(new Set(ids).size, ids.length);
        for (const group of preset.prompt_order) {
            assert.deepEqual(group.order.map(p => p.identifier), ids);
            if (simple) {
                assert.deepEqual(group.order.map(p => p.enabled), preset.prompts.map(p => p.enabled));
                for (const id of nocturneCoreIds) {
                    assert.equal(group.order.find(p => p.identifier === id)?.enabled, true, `${id} enabled by default`);
                }
            } else {
                assert.equal(group.order.find(p => p.identifier === primer).enabled, true);
            }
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
        if (simple) {
            const combined = [...nocturneCoreIds, '0e04db61-8e92-4153-b817-e7746e572639']
                .map(id => prompts.find(p => p.identifier === id)?.content ?? '')
                .join('\n');
            for (const state of [{}, { combat: { phase: 'defense', enemies: [] } }]) {
                const text = gateText(combined, rulePhases(state));
                for (const rule of [
                    /Shin Megami Tensei III: Nocturne/i,
                    /player agency/i,
                    /confirmed/i,
                    /in-world/i,
                    /private|unspoken thoughts as hidden/i,
                    /plain, direct/i,
                    /player controls|player's hands/i,
                ]) {
                    assert.match(text, rule);
                }
            }
        } else {
            const voice = prompts.find(p => p.identifier === primer).content;
            for (const state of [{}, { combat: { phase: 'defense', enemies: [] } }]) {
                const text = gateText(voice, rulePhases(state));
                for (const rule of [/diction/i, /humor/i, /POV/, /player agency/i, /roleplay/i, /private/i, /secrets/i, /confirmed/i, /in-world character/i]) {
                    assert.match(text, rule);
                }
                assert.doesNotMatch(text, /priority over .*POV/i);
            }
        }
    });

    if (simple) {
        test(name + ' resolves every Response Length, Narrative Mode, and POV combination cleanly', options, () => {
            const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS }, world: { enabled: false } };
            const lengths = [null, 'momentum-pacing-micro', 'momentum-pacing-balanced', 'momentum-pacing-novel', 'momentum-pacing-adaptive'];
            const modes = ['0e04db61-8e92-4153-b817-e7746e572639', '50757c3a-90ad-47bf-ad78-8d6c4f68d7b5', '9c5ddc84-fc02-4ff7-ac6a-02533def5f36'];
            const povs = [null, 'dcc61800-5e09-4671-a74e-09d617ca1a19', '4bf7e55b-a9e7-4634-b6a1-1e45b03ac1b5', 'ad8639a1-3a06-46eb-b209-876776265d6d'];
            const managed = new Set([...lengths, ...modes, ...povs].filter(Boolean));
            for (const len of lengths) for (const mode of modes) for (const pov of povs) {
                const chosen = new Set([len, mode, pov].filter(Boolean));
                const active = prompts.map(p => managed.has(p.identifier) ? { ...p, enabled: chosen.has(p.identifier) } : p);
                const rows = checkSetup({ settings, presetName: 'Momentum RPG Simple (Nocturne)', prompts: active });
                const warnings = rows.filter(r => r.level === 'warn');
                assert.deepEqual(warnings.map(r => r.text), [], `${len ?? 'default-len'} / ${mode} / ${pov ?? 'card-pov'}`);
                assert.ok(rows.some(r => r.level === 'ok' && /SMT III: Nocturne/i.test(r.text)));
            }
        });
    } else {
        test(name + ' resolves every world and narrator pairing without changing other settings', options, () => {
            const between = (first, last) => {
                const start = prompts.findIndex(p => p.identifier === first);
                const end = prompts.findIndex(p => p.identifier === last);
                assert.ok(start >= 0 && end > start);
                return prompts.slice(start + 1, end);
            };
            const worlds = between(tones, primer);
            const premades = prompts.filter(p => /^\* active tone:? /i.test(p.content));
            const voices = premades.concat(between(custom, profanity));
            assert.ok(worlds.length >= 35);
            assert.ok(voices.length >= 39);
            const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS }, world: { enabled: false } };
            const names = new Set();
            const palettes = new Set();
            for (const world of worlds) for (const voice of voices) {
                const active = prompts.map(p => p === world || p === voice ? { ...p, enabled: true } : p);
                const plan = parsePlanSettings(active);
                assert.equal(plan?.mode, 'unlimited');
                assert.ok(plan.beats.length && plan.narrator, world.name + ' with ' + voice.name);
                names.add(plan.narrator);
                palettes.add(plan.beats[0]);
                const warnings = checkSetup({ settings, presetName: name, prompts: active }).filter(r => r.level === 'warn');
                assert.deepEqual(warnings.map(r => r.text), [], world.name + ' with ' + voice.name);
            }
            assert.equal(names.size, voices.length);
            assert.equal(palettes.size, worlds.length);
            for (const label of ['Paige', 'Sola', 'Hana', 'Xavier', 'Uncle Ikaika']) assert.ok(names.has(label));
            assert.ok(names.has('spicy'));
            assert.ok(palettes.has('sexual'));
            assert.ok(!palettes.has('spicy'));
        });
    }
}

test('both editions share all Momentum engine, combat, CYOA, and world tracker prompt identifiers', { skip: editions.some(([, preset]) => !preset) }, () => {
    const requiredShared = [
        'momentum-choices',
        'momentum-reply-struct',
        'momentum-sheet-scene',
        'momentum-sheet-alife',
        'momentum-sheet-codex',
        'momentum-companion-trackers',
        'momentum-bridge',
        'momentum-encounters',
        'momentum-classes',
        'momentum-battle',
        'momentum-defense',
        'momentum-statuses',
        'momentum-party',
        'momentum-after',
        'momentum-gameover',
    ];
    for (const [name, preset] of editions) {
        const ids = new Set(preset.prompts.map(p => p.identifier));
        for (const id of requiredShared) {
            assert.ok(ids.has(id), `${name} includes ${id}`);
        }
    }
});
