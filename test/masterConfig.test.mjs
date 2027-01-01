import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    MASTER_CONFIG,
    FACTORY_MASTER_CONFIG,
    applyMasterConfig,
    resetMasterConfig,
    computeMasterDiff,
    buildMasterOverrideCss,
    serializeMasterConfigSource,
    parseMasterOverridesFromSource,
} from '../modules/masterConfig.js';
import * as R from '../modules/engine/rules.js';
import * as M from '../modules/engine/momentum.js';
import * as SH from '../modules/engine/shops.js';
import { createState, applyMessage } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { rulePhases } from '../modules/engine/ruleGate.js';
import { buildTrackerRequest } from '../modules/trackers/prompt.js';
import { createWorld } from '../modules/trackers/schema.js';
import { buildZipBlob } from '../studio/zipWriter.js';
import { STUDIO_SECTIONS } from '../studio/editorSchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('MASTER_CONFIG factory baseline produces zero diff and zero CSS overrides', () => {
    resetMasterConfig();
    assert.equal(computeMasterDiff(MASTER_CONFIG, FACTORY_MASTER_CONFIG), undefined);
    assert.equal(buildMasterOverrideCss(MASTER_CONFIG), '');
});

test('every field path in STUDIO_SECTIONS resolves to a valid setting in FACTORY_MASTER_CONFIG', () => {
    const getPath = (obj, p) => p.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), obj);
    let checked = 0;
    for (const sec of STUDIO_SECTIONS) {
        for (const card of sec.cards || []) {
            for (const field of card.fields || []) {
                const val = getPath(FACTORY_MASTER_CONFIG, field.path);
                assert.notEqual(val, undefined, `Missing FACTORY_MASTER_CONFIG path: ${field.path}`);
                checked++;
            }
        }
    }
    assert.ok(checked >= 150, `Expected 150+ schema fields, verified ${checked}`);
});

test('applyMasterConfig live-updates Character Stats (STR / VIT / DEF / SPD) budgets, perks, and UI labels', (t) => {
    t.after(() => resetMasterConfig());

    applyMasterConfig({
        balance: {
            stats: {
                pointsPerLv: 6,
                capBase: 4,
                capPerLv: 3,
                vitDotReduction: 3,
                specializedGuardMult: 0.25,
                spdCleanMomLead2: 7,
                spdFleeBonus1: 2,
            },
            economy: {
                shops: {
                    defaultRestockDays: 7,
                    defaultBuybackRate: 0.75,
                    maxShops: 80,
                },
            },
        },
        uiText: {
            stats: {
                labels: { str: 'PWR', spd: 'AGI' },
                builds: { striker: 'Berserker' },
            },
        },
    });

    assert.equal(R.statBudgetForLv(1), 12);
    assert.equal(R.maxStatForLv(1), 7);
    assert.equal(R.vitDotReduction(4, 1), 3);
    assert.equal(R.defGuardMultiplier(4, 1), 0.25);
    assert.equal(R.spdDefenseMomentumBonus(4, 1, 'clean'), 7);
    assert.equal(R.spdFleeBonus(4, 1), 2);
    assert.equal(R.STAT_LABELS.str, 'PWR');
    assert.equal(R.STAT_LABELS.spd, 'AGI');
    assert.equal(R.STAT_BUILD_LABELS.striker, 'Berserker');
    assert.equal(SH.DEFAULT_RESTOCK_DAYS, 7);
    assert.equal(SH.DEFAULT_BUYBACK_RATE, 0.75);
    assert.equal(SH.MAX_SHOPS, 80);

    resetMasterConfig();
    assert.equal(R.statBudgetForLv(1), 8);
    assert.equal(R.maxStatForLv(1), 5);
    assert.equal(R.defGuardMultiplier(4, 1), 0.4);
    assert.equal(R.STAT_LABELS.str, 'STR');
    assert.equal(R.STAT_BUILD_LABELS.striker, 'Striker');
    assert.equal(SH.DEFAULT_RESTOCK_DAYS, 3);
    assert.equal(SH.DEFAULT_BUYBACK_RATE, 0.5);
    assert.equal(SH.MAX_SHOPS, 60);
});

test('applyMasterConfig live-updates combat math, Momentum gains, XP curves, and restores cleanly', (t) => {
    t.after(() => resetMasterConfig());

    applyMasterConfig({
        balance: {
            party: {
                defaultPcMaxHp: 35,
                hpPerLv: 10,
                xpPerLvStep: 20,
                xpAwards: { 'NORMAL BATTLE': 25 },
            },
            momentum: {
                gain: { hit: 40 },
                guardMomentumGain: 35,
            },
        },
    });

    assert.equal(R.DEFAULT_PC_MAX_HP, 35);
    assert.equal(R.HP_PER_LV, 10);
    assert.equal(R.XP_PER_LV_STEP, 20);
    assert.equal(M.gain.hit, 40);

    const state = createState({ pcName: 'Kai', baseMaxHp: R.DEFAULT_PC_MAX_HP });
    assert.equal(state.party[0].maxHp, 35);

    applyMessage(state, { mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":["Goblin"]} -->' }, 1);
    state.combat.enemies[0].hp = 99;
    state.combat.enemies[0].maxHp = 99;

    applyMessage(state, { mes: '[FIGHT → Goblin]', is_user: true }, 2);
    applyMessage(state, { mes: '<!-- RPG_FIGHT {"verdict":"hit"} --><!-- RPG_ATTACK {"attacker":"Goblin","target":"Kai"} -->' }, 3);
    assert.equal(state.party[0].momentum, 40);

    // Defeat enemy and verify 25 XP levels up across custom 20 XP threshold (+10 HP per LV)
    applyMessage(state, { mes: 'dodge left', is_user: true }, 4);
    applyMessage(state, { mes: '<!-- RPG_DEFEND {"target":"Kai","verdict":"clean","move":"dodge left"} -->' }, 5);
    state.combat.enemies[0].hp = 1;
    applyMessage(state, { mes: '[FIGHT → Goblin]', is_user: true }, 6);
    applyMessage(state, { mes: '<!-- RPG_FIGHT {"verdict":"critical"} -->' }, 7);

    assert.equal(state.level, 2);
    assert.equal(state.xp, 5);
    assert.equal(state.party[0].maxHp, 45);

    resetMasterConfig();
    assert.equal(R.DEFAULT_PC_MAX_HP, 20);
    assert.equal(R.HP_PER_LV, 4);
    assert.equal(R.XP_PER_LV_STEP, 40);
    assert.equal(M.gain.hit, 15);
});

test('applyMasterConfig updates engine prompts, tracker prompts, rule gates, status info, and visual CSS', (t) => {
    t.after(() => resetMasterConfig());

    applyMasterConfig({
        prompts: {
            engineSections: {
                storyExtra: 'CUSTOM_STORY_RULE_MARKER: Always describe weather vividly.',
            },
            tracker: {
                extraInstructions: 'CUSTOM_TRACKER_RULE_MARKER: Keep emotions poetic.',
            },
            ruleGates: {
                alwaysKeepPhases: ['climax'],
                forceDisablePhases: ['choices'],
            },
            flavor: {
                statusInfoOverrides: {
                    SHIELDED: 'Custom golden barrier halves incoming damage.',
                },
            },
        },
        visuals: {
            hudLayout: { hudFontScale: 115, barHeightPx: 11 },
            skins: {
                classic: { accent: '#00ffcc', partyHpBar: '#22ee88' },
            },
        },
    });

    const st = createState({ pcName: 'Kai' });
    const promptText = buildStatePrompt(st);
    assert.ok(promptText.includes('CUSTOM_STORY_RULE_MARKER: Always describe weather vividly.'));

    const phases = rulePhases(st, 'hello');
    assert.ok(phases.has('climax'));
    assert.ok(!phases.has('choices'));

    const req = buildTrackerRequest(createWorld(), [{ name: 'GM', text: 'Rain falls.' }]);
    assert.ok(req[0].content.includes('CUSTOM_TRACKER_RULE_MARKER: Keep emotions poetic.'));

    assert.equal(R.statusInfo('SHIELDED'), 'Custom golden barrier halves incoming damage.');

    const css = buildMasterOverrideCss(MASTER_CONFIG);
    assert.ok(css.includes('#momentum-hud[data-skin="classic"]'));
    assert.ok(css.includes('#00ffcc'));
    assert.ok(css.includes('#22ee88'));
    assert.ok(css.includes('height: 11px'));
});

test('serializeMasterConfigSource, parseMasterOverridesFromSource, zipWriter, and built editor.html work end-to-end', async () => {
    const rawSource = readFileSync(path.join(ROOT, 'modules/masterConfig.js'), 'utf8');
    const sampleOverrides = {
        manifest: { version: '1.2.0' },
        balance: { party: { defaultPcMaxHp: 30 } },
        uiText: { commands: { fight: 'STRIKE' } },
    };

    const serialized = serializeMasterConfigSource(rawSource, sampleOverrides);
    const parsedBack = parseMasterOverridesFromSource(serialized);
    assert.deepEqual(parsedBack, sampleOverrides);

    const zipBlob = buildZipBlob([
        { path: 'modules/masterConfig.js', content: serialized },
        { path: 'manifest.json', content: '{"version":"1.2.0"}' },
    ]);
    const bytes = new Uint8Array(await zipBlob.arrayBuffer());
    // PK\x03\x04 local file header magic
    assert.equal(bytes[0], 0x50);
    assert.equal(bytes[1], 0x4b);
    assert.equal(bytes[2], 0x03);
    assert.equal(bytes[3], 0x04);

    assert.ok(existsSync(path.join(ROOT, 'editor.html')), 'editor.html should be built in repo root');
});
