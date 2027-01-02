import test from 'node:test';
import assert from 'node:assert/strict';

import { replayChat } from '../modules/engine/core.js';
import { HYBRID_COMBAT_DEFAULTS } from '../modules/engine/interpretation.js';
import { ENCOUNTER_DEFAULTS, resolveEncounterRules } from '../modules/engine/encounters.js';
import { previewRuleChanges, ruleChanges, turnRules } from '../modules/engine/turnRules.js';
import {
    PROMPT_SECTION_DEFS,
    buildSamplePreviewPrompt,
    buildStatePrompt,
    getPromptSectionDefaults,
    normalizePromptOverrides,
} from '../modules/engine/prompt.js';
import {
    CONTROL_PRESETS,
    buildOwnershipRows,
    formatControlPanelText,
    renderControlPanelHtml,
    renderPromptEditorHtml,
} from '../modules/setup/controlPanel.js';

test('codeDefenseHabits switch toggles deterministic defense repetition downgrade vs AI verdict authority', () => {
    const chat = [
        {
            is_user: false,
            mes: 'Duel!<!-- RPG_ENCOUNTER {"class":"BOSS","ambush":true,"enemies":[{"name":"Duelist"}]} --><!-- RPG_ATTACK {"attacker":"Duelist","name":"Rapier Lunge","target":"Sol"} -->',
        },
        { is_user: true, mes: 'I sidestep left!' },
        {
            is_user: false,
            mes: 'Clean dodge!<!-- RPG_DEFEND {"results":[{"attacker":"Duelist","target":"Sol","verdict":"clean","move":"sidestep left"}]} -->',
        },
        { is_user: true, mes: '[ACTION: FIGHT | Target: Duelist]' },
        {
            is_user: false,
            mes: 'Clash, and he lunges again!<!-- RPG_FIGHT {"actor":"Sol","target":"Duelist","verdict":"miss"} --><!-- RPG_ATTACK {"attacker":"Duelist","name":"Rapier Lunge","target":"Sol"} -->',
        },
        { is_user: true, mes: 'I sidestep left again!' },
        {
            is_user: false,
            mes: 'Repeated sidestep!<!-- RPG_DEFEND {"results":[{"attacker":"Duelist","target":"Sol","verdict":"clean","move":"sidestep left"}]} -->',
        },
    ];

    const cache = {};
    const hybrid = { pcName: 'Sol', ...turnRules(HYBRID_COMBAT_DEFAULTS), defenseEvasionRoll: false, cache };
    const codeEnforced = replayChat(chat, { ...hybrid, codeDefenseHabits: true });
    const repeat = codeEnforced.state.combat.defenses.at(-1);
    assert.equal(repeat.baseVerdict, 'clean');
    assert.equal(repeat.verdict, 'glancing');
    assert.ok(codeEnforced.state.party[0].hp < 20, 'Code control applies glancing damage on a repeated clean dodge');

    const aiOwned = replayChat(chat, { ...hybrid, codeDefenseHabits: false });
    assert.equal(aiOwned.state.party[0].hp, 20, 'AI mode respects the AI verdict without auto-downgrading');

    // Verify prompt rubric reflects who enforces repeated moves
    const midFight = replayChat(chat.slice(0, 6), { pcName: 'Sol', codeDefenseHabits: false });
    const defPromptAi = buildStatePrompt(midFight.state, { playerMessage: 'I sidestep left again!' });
    assert.match(defPromptAi, /Downgrade repeated moves directly in your verdict\./);
    assert.doesNotMatch(defPromptAi, /The engine tightens repeated moves itself\./);
});

test('codeEnemyAdapt switch toggles SKILL approach adaptation and consecutive FIGHT/SHOOT reads', () => {
    const skillChat = [
        {
            is_user: false,
            mes: 'Battle!<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Archmage"}]} -->',
        },
        // Build Momentum via two counter defenses or /momentum fix
        {
            is_user: true,
            mes: '[ACTION: FIGHT | Target: Archmage]',
            extra: { momentum_fixes: [{ op: 'maxhp', target: 'Archmage', value: 200 }, { op: 'hp', target: 'Archmage', value: 200 }] },
        },
        {
            is_user: false,
            mes: 'Hit!<!-- RPG_FIGHT {"actor":"Sol","target":"Archmage","verdict":"critical"} --><!-- RPG_ATTACK {"attacker":"Archmage","name":"Arcane Bolt","target":"Sol"} -->',
        },
        { is_user: true, mes: 'I deflect with my bracer!' },
        {
            is_user: false,
            mes: 'Counter!<!-- RPG_DEFEND {"results":[{"attacker":"Archmage","target":"Sol","verdict":"counter","move":"bracer parry","varied":true}]} -->',
        },
        { is_user: true, mes: '[ACTION: SKILL | Tier: Quick | Cost: 25 | Target: Archmage] Fireball blast' },
        {
            is_user: false,
            mes: 'Fire 1!<!-- RPG_SKILL {"actor":"Sol","tier":"quick","name":"Fireball","effect":"damage","targets":["Archmage"],"verdict":"clean"} --><!-- RPG_ATTACK {"attacker":"Archmage","name":"Arcane Bolt","target":"Sol"} -->',
        },
        { is_user: true, mes: 'I vault over the bolt!' },
        {
            is_user: false,
            mes: 'Clean!<!-- RPG_DEFEND {"results":[{"attacker":"Archmage","target":"Sol","verdict":"counter","move":"vault over","varied":true}]} -->',
        },
        { is_user: true, mes: '[ACTION: SKILL | Tier: Quick | Cost: 25 | Target: Archmage] Flame lance' },
        {
            is_user: false,
            mes: 'Fire 2!<!-- RPG_SKILL {"actor":"Sol","tier":"quick","name":"Flame Lance","effect":"damage","targets":["Archmage"],"verdict":"clean"} -->',
        },
    ];

    const withAdapt = replayChat(skillChat, { pcName: 'Sol', codeEnemyAdapt: true });
    assert.equal(withAdapt.state.combat.enemies[0].adapt?.active, true, 'Code mode activates ADAPTED after 2 fire skills');

    const withoutAdapt = replayChat(skillChat, { pcName: 'Sol', codeEnemyAdapt: false });
    assert.equal(withoutAdapt.state.combat.enemies[0].adapt, undefined, 'AI mode leaves enemy skill adaptation off');

    // Also verify consecutive basic-attack streak reads never trigger when codeEnemyAdapt is false
    const spamChat = [
        {
            is_user: false,
            mes: 'Battle!<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Swordmaster"}]} -->',
            extra: { momentum_fixes: [{ op: 'maxhp', target: 'Swordmaster', value: 300 }, { op: 'hp', target: 'Swordmaster', value: 300 }] },
        },
    ];
    for (let i = 0; i < 8; i++) {
        spamChat.push({ is_user: true, mes: '[ACTION: FIGHT | Target: Swordmaster]' });
        spamChat.push({
            is_user: false,
            mes: 'Strike!<!-- RPG_FIGHT {"actor":"Sol","target":"Swordmaster","verdict":"hit"} --><!-- RPG_ATTACK {"attacker":"Swordmaster","name":"Quick Cut","target":"Sol"} -->',
        });
        spamChat.push({ is_user: true, mes: `Dodge ${i}` });
        spamChat.push({
            is_user: false,
            mes: `Dodge!<!-- RPG_DEFEND {"results":[{"attacker":"Swordmaster","target":"Sol","verdict":"clean","move":"dodge ${i}"}]} -->`,
        });
    }
    const spamNoAdapt = replayChat(spamChat, { pcName: 'Sol', codeEnemyAdapt: false });
    const allEvents = [...spamNoAdapt.events.values()].flat().map((e) => e.text).join('\n');
    assert.doesNotMatch(allEvents, /read Sol's repeated FIGHTs/);
});

test('codeAutoStatuses switch disables keyword-inferred status/combo procs while preserving explicit AI status tags', () => {
    const autoChat = [
        {
            is_user: false,
            mes: 'Ambush!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","ambush":true,"enemies":[{"name":"Pyromancer"}]} --><!-- RPG_ATTACK {"attacker":"Pyromancer","name":"Flame Breath","target":"Sol"} -->',
        },
        { is_user: true, mes: 'I try to duck!' },
        {
            is_user: false,
            mes: 'Hit!<!-- RPG_DEFEND {"results":[{"attacker":"Pyromancer","target":"Sol","verdict":"full","move":"late duck"}]} -->',
        },
    ];

    const codeStatuses = replayChat(autoChat, { pcName: 'Sol', codeAutoStatuses: true });
    assert.ok(codeStatuses.state.party[0].statuses.BURNING > 0, 'Code mode auto-infers BURNING from Flame Breath');

    const aiStatusesNoTag = replayChat(autoChat, { pcName: 'Sol', codeAutoStatuses: false });
    assert.equal(
        Object.keys(aiStatusesNoTag.state.party[0].statuses).length,
        0,
        'AI mode does not auto-infer BURNING when no explicit status field or RPG_STATUS tag is present',
    );

    // When AI explicitly adds "status":"POISONED" on RPG_ATTACK or emits RPG_STATUS, it applies in AI mode!
    const explicitChat = [
        {
            is_user: false,
            mes: 'Ambush!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","ambush":true,"enemies":[{"name":"Assassin"}]} --><!-- RPG_ATTACK {"attacker":"Assassin","name":"Hidden Strike","target":"Sol","status":"POISONED"} -->',
        },
        { is_user: true, mes: 'I brace!' },
        {
            is_user: false,
            mes: 'Hit!<!-- RPG_DEFEND {"results":[{"attacker":"Assassin","target":"Sol","verdict":"full","move":"brace"}]} --><!-- RPG_STATUS {"target":"Assassin","status":"EXPOSED","turns":2} -->',
        },
        { is_user: true, mes: '[ACTION: FIGHT | Target: Assassin]' },
    ];
    const aiExplicit = replayChat(explicitChat, { pcName: 'Sol', codeAutoStatuses: false });
    assert.equal(aiExplicit.state.party[0].statuses.POISONED, 2);
    assert.equal(aiExplicit.state.combat.enemies[0].statuses.EXPOSED, 2);
    assert.match(buildStatePrompt(aiExplicit.state), /automatic status inference is off/);
});

test('codeGearScaling switch toggles class/LV stat clamping vs uncapped AI gear and heal stats', () => {
    const lootChat = [
        {
            is_user: false,
            mes: 'Relics!<!-- RPG_GIVE {"item":"Godslayer Blade","slot":"weapon","tier":"epic","atk":25,"equip":true} --><!-- RPG_GIVE {"item":"Elixir of Life","heal":50} -->',
        },
    ];

    const codeLocked = replayChat(lootChat, { pcName: 'Sol', baseMaxHp: 20, codeGearScaling: true });
    assert.equal(codeLocked.state.party[0].equipment.weapon.atk, 10, 'LV 1 weapon ATK is clamped to 10 in Code mode');
    const lockedPotion = codeLocked.state.inventory.find((i) => i.name === 'Elixir of Life');
    assert.equal(lockedPotion.heal, 10, 'Consumable heal is clamped to half PC max HP (10) in Code mode');

    const aiUncapped = replayChat(lootChat, { pcName: 'Sol', baseMaxHp: 20, codeGearScaling: false });
    assert.equal(aiUncapped.state.party[0].equipment.weapon.atk, 25, 'Explicit AI ATK 25 is respected in AI mode');
    const uncappedPotion = aiUncapped.state.inventory.find((i) => i.name === 'Elixir of Life');
    assert.equal(uncappedPotion.heal, 50, 'Explicit AI heal 50 is respected in AI mode');
    assert.match(buildStatePrompt(aiUncapped.state), /AI defines gear and consumable stats via tags/);
});

test('promptOverrides customize every [MOMENTUM ENGINE] section and preserve dynamic tags across all phases', () => {
    assert.equal(PROMPT_SECTION_DEFS.length, 9);
    const overrides = normalizePromptOverrides({
        header: 'Custom Engine Header Rule.',
        storyRules: 'Custom story tag instructions.',
        combatOpen: 'Custom combat open trigger.',
        aftermath: 'Custom aftermath transition instruction.',
        combatArena: 'Custom arena pacing. {OUTCOME_RULE} Custom midfight note.',
        defenseJudge: 'Custom defense rubric.{TACTICAL_NOTE}',
        enemyTactics: 'Custom enemy aggression rule!',
        storyExtra: 'EXTRA STORY RULE: emphasize campfire atmosphere.',
        combatExtra: 'EXTRA COMBAT RULE: keep swordplay grounded.',
    });

    const storyPreview = buildSamplePreviewPrompt('story', {
        pcName: 'Kou',
        promptOptions: { promptOverrides: overrides },
    });
    assert.match(storyPreview, /^\[MOMENTUM ENGINE\] Custom Engine Header Rule\./);
    assert.match(storyPreview, /Custom story tag instructions\./);
    assert.match(storyPreview, /Custom combat open trigger\./);
    assert.match(storyPreview, /RPG_OPTIONS \{"actor":"Kou"/, 'Dynamic RPG_OPTIONS tag remains intact');
    assert.match(storyPreview, /EXTRA STORY RULE: emphasize campfire atmosphere\./);

    const actionPreview = buildSamplePreviewPrompt('combat_action', {
        pcName: 'Kou',
        promptOptions: { promptOverrides: overrides },
    });
    assert.match(actionPreview, /Custom arena pacing\./);
    assert.match(actionPreview, /Custom enemy aggression rule!/);
    assert.match(actionPreview, /EXTRA COMBAT RULE: keep swordplay grounded\./);

    const defPreview = buildSamplePreviewPrompt('combat_defense', {
        pcName: 'Kou',
        promptOptions: { promptOverrides: overrides },
    });
    assert.match(defPreview, /Custom defense rubric\./);
    assert.match(defPreview, /RPG_DEFEND \{"results":/, 'Required RPG_DEFEND tag remains intact');
    assert.match(defPreview, /EXTRA COMBAT RULE: keep swordplay grounded\./);

    const aftermathPreview = buildSamplePreviewPrompt('aftermath', {
        pcName: 'Kou',
        promptOptions: { promptOverrides: overrides },
    });
    assert.match(aftermathPreview, /BATTLE OVER — VICTORY\./);
    assert.match(aftermathPreview, /Custom aftermath transition instruction\./);
    assert.match(aftermathPreview, /EXTRA STORY RULE: emphasize campfire atmosphere\./);

    // Blank / whitespace overrides normalize away cleanly so built-in defaults return
    const cleared = normalizePromptOverrides({ header: '   ', storyExtra: '\n' });
    assert.deepEqual(cleared, {});
});

test('controlPanel ownership matrix, presets, and HTML renderers report accurate badges and escape XSS', () => {
    const defaultRows = buildOwnershipRows({
        settings: { enabled: true, engine: { enabled: true }, world: { enabled: true } },
    });
    assert.equal(defaultRows.length, 23);
    assert.equal(defaultRows.find((r) => r.id === 'character_stats')?.owner, 'hybrid');
    assert.equal(defaultRows.find((r) => r.id === 'defense_habits')?.owner, 'ai');
    assert.equal(defaultRows.find((r) => r.id === 'world_trackers')?.owner, 'code');

    // Applying Hybrid restores the fresh-install combat settings.
    const hybridSettings = { enabled: true, engine: { enabled: true, encounters: {} }, world: { enabled: false } };
    const hybridPreset = CONTROL_PRESETS.find((p) => p.id === 'hybrid_light');
    for (const fix of hybridPreset.fixes) {
        const parts = fix.setting.split('.');
        let cur = hybridSettings;
        for (const k of parts.slice(0, -1)) cur = cur[k];
        cur[parts[parts.length - 1]] = fix.value;
    }
    const hybridRows = buildOwnershipRows({ settings: hybridSettings });
    assert.equal(hybridRows.find((r) => r.id === 'core_engine')?.owner, 'hybrid');
    assert.equal(hybridRows.find((r) => r.id === 'defense_habits')?.owner, 'ai');
    assert.equal(hybridRows.find((r) => r.id === 'enemy_adapt')?.owner, 'ai');
    assert.equal(hybridRows.find((r) => r.id === 'auto_statuses')?.owner, 'hybrid');
    assert.equal(hybridRows.find((r) => r.id === 'gear_scaling')?.owner, 'ai');

    const cpHtml = renderControlPanelHtml({ settings: hybridSettings });
    assert.match(cpHtml, /Code \/ Hybrid/);
    assert.match(cpHtml, /AI-Owned/);

    const defaults = getPromptSectionDefaults(null);
    const peHtml = renderPromptEditorHtml({
        overrides: { storyExtra: '<script>alert("xss")</script>' },
        defaults,
        previewPrompt: '[MOMENTUM ENGINE] <img onerror=alert(1)>',
        previewMode: 'live',
        phaseLabel: 'Live Chat · Story mode',
    });
    assert.doesNotMatch(peHtml, /<script>alert/);
    assert.doesNotMatch(peHtml, /<img onerror/);
    assert.match(peHtml, /&lt;script&gt;alert/);
    assert.match(peHtml, /CUSTOMIZED/);

    const summaryText = formatControlPanelText({
        settings: { ...hybridSettings, engine: { ...hybridSettings.engine, promptOverrides: { storyExtra: 'hi' } } },
    });
    assert.match(summaryText, /Prompt overrides \(1\): storyExtra/);
});

test('chatbar profiles preserve the engine and gear controls and expose independent options', () => {
    const rows = buildOwnershipRows();
    const presets = rows.find(r => r.id === 'chatProfile');
    assert.equal(presets.choices.find(c => c.active).label, 'AI-led');
    assert.equal(rows.find(r => r.id === 'showChatPreview').badge, 'On');
    for (const choice of presets.choices) {
        const entries = Object.fromEntries(choice.fixes.map(fix => [fix.setting, fix.value]));
        assert.equal(entries['engine.enabled'], true);
        assert.equal(entries['engine.codeGearScaling'], undefined);
        assert.equal(entries['engine.showChatPreview'], undefined);
        assert.equal(entries['engine.enemyTraits'], undefined);
        assert.equal(entries['engine.codeAutoStatuses'], undefined);
        assert.equal(entries['engine.codeEnemyAdapt'], choice.mode !== 'ai');
        assert.equal(entries['engine.codeDefenseHabits'], choice.mode !== 'ai');
        assert.equal(entries['engine.chatRecovery'], 'conservative');
    }
    const custom = buildOwnershipRows({ settings: { engine: { chatSkill: 'ai', chatItem: 'code' } } });
    assert.equal(custom.find(r => r.id === 'chatProfile').badge, 'Custom');
    assert.equal(custom.find(r => r.id === 'chatSkill').owner, 'ai');
});

test('Hybrid keeps preview and encounter rolls and delegates tactics to the GM on install and re-selection', () => {
    const hybrid = CONTROL_PRESETS.find(p => p.id === 'hybrid_light');
    assert.match(hybrid.label, /Hybrid .*AI judgement for combat rules.*Recommended/);
    assert.deepEqual(CONTROL_PRESETS.filter(p => p.label.includes('Recommended')), [hybrid]);
    const fresh = { ...HYBRID_COMBAT_DEFAULTS, encounters: { ...ENCOUNTER_DEFAULTS } };
    const settings = { enabled: true, engine: {
        encounters: { mode: 'off' }, showChatPreview: false, enemyTraits: false,
        codeEnemyAdapt: false, codeAutoStatuses: false, codeDefenseHabits: false, codeGearScaling: true,
    } };
    const savedRows = buildOwnershipRows({ settings });
    assert.equal(savedRows.find(r => r.id === 'showChatPreview').badge, 'Off');
    for (const id of ['enemy_traits', 'enemy_adapt', 'auto_statuses', 'defense_habits']) {
        assert.equal(savedRows.find(r => r.id === id).owner, 'ai', id);
    }
    settings.enabled = false;
    settings.engine.enabled = false;
    for (const { setting, value } of hybrid.fixes) {
        const path = setting.split('.');
        const key = path.pop();
        path.reduce((obj, part) => obj[part], settings)[key] = value;
    }
    assert.equal(settings.enabled, true);
    assert.equal(settings.engine.showChatPreview, true);
    assert.equal(settings.engine.encounters.mode, fresh.encounters.mode);
    for (const [key, value] of Object.entries(HYBRID_COMBAT_DEFAULTS)) assert.equal(settings.engine[key], value);
    const rules = turnRules({}, fresh);
    assert.equal(rules.enemyTraits, false);
    assert.equal(rules.codeEnemyAdapt, false);
    assert.equal(rules.codeAutoStatuses, false);
    assert.equal(rules.codeDefenseHabits, false);
    assert.equal(rules.codeGearScaling, false);
    assert.equal('showChatPreview' in rules, false, 'preview is local and stays out of saved turn rules');
    const enc = resolveEncounterRules(fresh.encounters, null, rules);
    assert.equal(enc.mode, 'normal');
    assert.equal(enc.ambushes, true);
    assert.equal(enc.chance, 30);
    const rows = buildOwnershipRows({ settings });
    const row = id => rows.find(r => r.id === id);
    assert.equal(row('chatProfile').badge, 'AI-led');
    assert.equal(rules.contextualCombat, true);
    assert.equal(row('showChatPreview').badge, 'On');
    assert.equal(row('gear_scaling').owner, 'ai');
    assert.equal(row('auto_statuses').owner, 'hybrid');
    assert.equal(rules.codeStatusCombos, true);
    for (const id of ['defense_habits', 'enemy_traits', 'enemy_adapt']) assert.equal(row(id).owner, 'ai', id);
    for (const id of ['enemy_ambushes', 'random_encounters']) {
        assert.equal(row(id).owner, 'code', id);
    }
    assert.deepEqual(row('random_encounters').choices.map(c => c.label), ['Code (Mixed)', 'AI Only (No Rolls)']);
    const explicit = buildOwnershipRows({ settings: { engine: { codeDefenseHabits: false, encounters: { mode: 'off' } } } });
    assert.equal(explicit.find(r => r.id === 'defense_habits').owner, 'ai');
    assert.equal(explicit.find(r => r.id === 'random_encounters').owner, 'ai');
});

test('Master Control describes the selected encounter method and surprise rules', () => {
    const rows = (method, ambushes) => buildOwnershipRows({ settings: { engine: { encounters: { method }, ambushes } } });
    const field = rows('field', true);
    assert.equal(field.find(r => r.id === 'random_encounters').choices[0].label, 'Code (On-Field Only)');
    assert.match(field.find(r => r.id === 'enemy_ambushes').detail, /skips random ambushes/);
    const classic = rows('classic', false).find(r => r.id === 'random_encounters');
    assert.equal(classic.choices[0].label, 'Code (Classic Sudden Only)');
    assert.match(classic.detail, /immediately without a surprise round/);
    assert.match(rows('classic', true).find(r => r.id === 'random_encounters').detail, /10%/);
});

test('Custom code overrides roll traits and infer effects without changing saved fights', () => {
    // This encounter rolls Armored for the Duelist without an explicit trait.
    const chat = [
        { is_user: false, mes: 'Ambush!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","ambush":true,"enemies":[{"name":"Duelist"}]} --><!-- RPG_ATTACK {"attacker":"Duelist","name":"Flame Breath","target":"Sol"} -->' },
        { is_user: true, mes: 'I try to duck!' },
        { is_user: false, mes: 'Hit!<!-- RPG_DEFEND {"results":[{"attacker":"Duelist","target":"Sol","verdict":"full","move":"late duck"}]} -->' },
    ];
    const rules = turnRules({ ...HYBRID_COMBAT_DEFAULTS, enemyTraits: true, codeAutoStatuses: true, codeDefenseHabits: true });
    const options = { pcName: 'Sol', ...rules };
    const saved = previewRuleChanges(chat, ruleChanges(chat, { ...rules, enemyTraits: false, codeAutoStatuses: false }));
    const prior = replayChat(saved, options).state;
    assert.equal(prior.combat.enemies[0].armored, undefined);
    assert.equal(prior.party[0].statuses.BURNING, undefined);

    const current = replayChat(chat, options).state;
    assert.equal(current.combat.enemies[0].armored, true);
    assert.ok(current.party[0].statuses.BURNING > 0);
    const defense = replayChat(chat.slice(0, 1), options).state;
    const prompt = buildStatePrompt(defense);
    assert.match(prompt, /CODE owns repetition\. Submit the physical verdict BEFORE any habit penalty/);
    assert.doesNotMatch(prompt, /AI owns repetition|Downgrade repeated moves directly/);
});

test('every Master Control option has a readable comparison before players switch', () => {
    for (const enabled of [true, false]) {
        const options = { settings: { engine: { enabled } } };
        const html = renderControlPanelHtml(options);
        for (const row of buildOwnershipRows(options)) {
            const comparison = html.split(`data-control="${row.id}">`)[1]?.split('</details>')[0];
            assert.ok(comparison, row.id);
            for (const choice of row.choices) {
                assert.ok(choice.help?.trim(), choice.label);
                assert.ok(comparison.includes(choice.help), choice.label);
            }
            if (row.example) assert.ok(comparison.includes(row.example));
        }
        assert.match(html, /Pure AI keeps the HUD/);
        assert.match(html, /Prose only turns the HUD off/);
    }
});

function applySettings(settings, fixes) {
    for (const { setting, value } of fixes) {
        const keys = setting.split('.');
        const leaf = keys.pop();
        keys.reduce((o, key) => o[key] ??= {}, settings)[leaf] = value;
    }
}

test('quick presets reset the matching chatbar rules from every profile and preserve independent preferences', async () => {
    const { chatProfile } = await import('../modules/engine/interpretation.js');
    const { checkSetup } = await import('../modules/setup/check.js');
    for (const from of ['code', 'hybrid', 'ai', 'custom']) {
        for (const preset of CONTROL_PRESETS) {
            const settings = {
                enabled: true,
                engine: {
                    ...(from === 'custom' ? { chatRecovery: 'strict', chatItem: 'ai' } : chatProfile(from)),
                    encounters: { mode: 'off', method: 'field' }, showChatPreview: false, baseMaxHp: 42,
                },
                world: { enabled: true, readSheets: false },
            };
            const before = structuredClone(settings);
            applySettings(settings, preset.fixes);
            const rows = buildOwnershipRows({ settings });
            const row = key => rows.find(r => r.id === key);
            const checks = checkSetup({ settings, prompts: [{ identifier: 'momentum-bridge', enabled: true }] });
            assert.deepEqual(settings.world, before.world);
            assert.equal(settings.engine.baseMaxHp, 42);
            assert.equal(settings.engine.encounters.method, 'field');
            assert.equal(row('world_trackers').owner, 'code');
            if (preset.id === 'freeform') {
                assert.deepEqual(settings.engine, { ...before.engine, enabled: false });
                assert.ok(checks.some(r => r.level === 'ok' && /Prose only/i.test(r.text)));
                assert.ok(!checks.some(r => r.level === 'warn' && r.fixes?.some(f => f.setting === 'engine.enabled')));
                assert.equal(row('chatProfile').badge, 'Engine off');
                assert.equal(row('showChatPreview').owner, 'off');
                assert.ok(!row('story_choices').badge.includes('HUD'));
                assert.ok(!row('chatProfile').choices.some(c => c.active));
                continue;
            }
            const pure = preset.id === 'pure_ai';
            assert.equal(settings.engine.aiOutcomes, pure);
            if (pure) {
                assert.equal(settings.engine.enabled, true);
                assert.equal(row('core_engine').badge, 'PURE AI + HUD');
                assert.ok(checks.some(r => /Pure AI/.test(r.text)));
            }
            const mode = preset.id === 'full_code' ? 'code' : 'ai';
            for (const [key, value] of Object.entries(chatProfile(mode))) assert.equal(settings.engine[key], value, from + ' → ' + mode + ' ' + key);
            assert.equal(row('chatProfile').choices.find(c => c.active)?.mode, mode);
            assert.ok(checks.some(r => r.text.includes('Chatbar profile') && r.text.includes(row('chatProfile').badge)));
            assert.equal(settings.engine.showChatPreview, mode === 'ai');
            assert.equal(settings.engine.codeGearScaling, mode === 'code');
            assert.equal(settings.engine.encounters.mode, 'normal');
            assert.equal(row('random_encounters').owner, 'code');
        }
    }
    const freshPure = { enabled: true, engine: { encounters: { mode: 'off' } } };
    applySettings(freshPure, CONTROL_PRESETS.find(p => p.id === 'pure_ai').fixes);
    const encRow = buildOwnershipRows({ settings: freshPure }).find(r => r.id === 'random_encounters');
    assert.equal(encRow.owner, 'code');
    assert.equal(encRow.choices.find(c => c.active)?.label, 'Code (Mixed)');
});

test('all 1,944 chatbar and habit combinations show exactly their matching profile or Custom', () => {
    const choices = ['code', 'hybrid', 'ai'];
    for (let i = 0; i < 3 ** 5; i++) {
        const values = Array.from({ length: 5 }, (_, k) => choices[Math.floor(i / (3 ** k)) % 3]);
        const [chatAction, chatTarget, chatItem, chatSkill, chatEnvironment] = values;
        for (let flags = 0; flags < 8; flags++) {
            const engine = { chatAction, chatTarget, chatItem, chatSkill, chatEnvironment,
                chatRecovery: flags & 1 ? 'strict' : 'conservative',
                codeDefenseHabits: !!(flags & 2), codeEnemyAdapt: !!(flags & 4) };
            const rows = buildOwnershipRows({ settings: { enabled: true, engine } });
            const profile = rows.find(r => r.id === 'chatProfile');
            const expected = flags === 6 && values.every(v => v === 'code') ? 'Code-led'
                : flags === 0 && values.every(v => v === 'ai') ? 'AI-led'
                : flags === 6 && values.slice(0, 4).every(v => v === 'hybrid') && chatEnvironment === 'ai' ? 'Direct commands + AI fallback' : 'Custom';
            assert.equal(profile.badge, expected);
            assert.deepEqual(profile.choices.filter(c => c.active).map(c => c.label), expected === 'Custom' ? [] : [expected]);
        }
    }
});

test('Prose only reports only enabled prose choices and never promises a HUD or active scene deltas', () => {
    for (const storyChoices of [true, false]) for (const enabled of [true, false, undefined]) {
        const settings = { enabled: true, engine: { enabled: false, storyChoices, deltaScene: true } };
        const prompts = enabled === undefined ? [] : [{ identifier: 'momentum-choices', enabled }];
        const rows = buildOwnershipRows({ settings, prompts });
        const choice = rows.find(r => r.id === 'story_choices');
        assert.equal(choice.badge, enabled ? 'ON (PROSE ONLY)' : 'OFF (OPEN PROSE)');
        const scene = rows.find(r => r.id === 'scene_tracking');
        assert.doesNotMatch(scene.detail, /engine remembers/i);
        assert.doesNotMatch(scene.badge, /SHEETS/);
    }
});
