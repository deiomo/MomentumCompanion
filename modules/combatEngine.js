import { revealSource, renameProblem } from './engine/npcIdentity.js';
import { createCommandSender } from './chatDraft.js';
import { trackingPlan } from './trackers/coverage.js';
import { HYBRID_COMBAT_DEFAULTS } from './engine/interpretation.js';
// Connects the pure engine to SillyTavern: replays the chat, feeds the AI, draws the HUD.

import { extension_prompt_roles, extension_prompt_types, saveSettingsDebounced } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { previewChatAction, replayChat, findCombatant, snapshotState, parseFixCommand } from './engine/core.js';
export { parseFixCommand };
import {
    BATTLE_DENSITY_LABELS,
    BATTLE_DENSITY_MODES,
    BATTLE_LENGTH_LABELS,
    BATTLE_LENGTH_MODES,
    buildSamplePreviewPrompt,
    buildStatePrompt,
    fxStateFromEngine,
    getPromptSectionDefaults,
    hasHornyEnemiesPrompt,
    isSimplePresetPrompts,
} from './engine/prompt.js';
export { BATTLE_DENSITY_LABELS, BATTLE_DENSITY_MODES, BATTLE_LENGTH_LABELS, BATTLE_LENGTH_MODES };
import { extractPresetPrompts } from './engine/planPrefill.js';
import { gateMessages, rulePhases } from './engine/ruleGate.js';
import { findChoices, lastAiReplyBefore } from './engine/choices.js';
import { applyRuleChanges, previewRuleChanges, ruleChanges, ruleSummary, turnRules } from './engine/turnRules.js';
import { storyIndex, isSystemMessage, identityKey } from './engine/text.js';
import { undoRange } from './engine/undo.js';
import { ENCOUNTER_DEFAULTS, ENCOUNTER_METHODS, encounterMethod, NSFW_DEFAULTS, chatChoices, chatEncounterSettings, encounterLine, resolveEncounterRules } from './engine/encounters.js';
import { clampMaxCompanions, DEFAULT_REWARD_BASE, MAX_REWARD_BASE, rewardBase, victoryReward } from './engine/rules.js';
import { activeSpottedEncounter } from './sceneBadges.js';
import { handleHudKey, renderHud, renderMessageResults, removeHud } from './engineHud.js';
import { openShopScreen } from './shopUi.js';
import { canFloat, defaultRect } from './hudWindow.js';
import { MASTER_CONFIG, deepClone, onMasterConfigChange } from './masterConfig.js';

const PROMPT_KEY = 'momentum_engine_state';
let tagCache = new WeakMap();
const replayCache = {};

export const ENGINE_DEFAULTS = {
    ...HYBRID_COMBAT_DEFAULTS,
    baseMaxHp: 20,
    maxCompanions: 3,
    tagPrefix: 'RPG_',
    // Blank: the AI names the setting's currency (RPG_SETUP), or it reads as "money".
    currency: '',
    sendOnClick: true,
    showResults: true,
    battleBox: true,
    hudCollapsed: false,
    depth: 0,
    noGameOver: false,
    keyboard: true,
    // Optional per-section prompt overrides for [MOMENTUM ENGINE] ({ key: customString }).
    promptOverrides: {},
    // Numbered choices at the end of a story reply become buttons in the HUD.
    storyChoices: true,
    // While the AI writes, shrink the HUD to its top row: 'phone', 'always' or 'never'.
    shrinkWhileWriting: 'phone',
    // Mid-battle prose response length & paragraph density ('match' = match story preset / auto-pair on Simple).
    battleLength: 'match',
    battleDensity: 'match',
    encounters: { ...ENCOUNTER_DEFAULTS },
    nsfw: { ...NSFW_DEFAULTS, off: [] },
    // 'docked' above the chat box, or 'floating' as a window (desktop only).
    hudLayout: 'docked',
    hudSkin: 'classic',
    hudWindow: { x: null, y: null, w: null, h: null },
};

function syncEngineDefaultsFromMasterConfig(cfg = MASTER_CONFIG) {
    const d = cfg?.defaults;
    if (!d) return;
    if (d.engine) Object.assign(ENGINE_DEFAULTS, deepClone(d.engine));
    if (d.encounters) ENGINE_DEFAULTS.encounters = { ...ENCOUNTER_DEFAULTS, ...deepClone(d.encounters) };
    if (d.nsfw) ENGINE_DEFAULTS.nsfw = { ...NSFW_DEFAULTS, off: [], ...deepClone(d.nsfw) };
}
syncEngineDefaultsFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncEngineDefaultsFromMasterConfig);

export const SHRINK_MODES = ['phone', 'always', 'never'];
export const HUD_SKINS = ['classic', 'slate', 'duskfall'];

let getSettingsRef = () => ({ engine: ENGINE_DEFAULTS });
let latest = null;
let renderTimer = null;
let writing = false;
let checkSetup = null;
let showGuide = null;
let showCodex = null;
let showControl = null;
let showPrompts = null;
let onContinue = null;
let onDebug = null;
let getCodexInfo = null;
let getZone = () => null;
let getScene = () => null;
let onFixSaved = null;
// The rule phases of the reply being generated (set before each generation).
let phasesNow = null;

function engineSettings() {
    return getSettingsRef().engine ?? ENGINE_DEFAULTS;
}

function worldTrackersActive() {
    const settings = getSettingsRef();
    return Boolean(settings.enabled && settings.world?.enabled);
}

function worldBarShown() {
    const settings = getSettingsRef();
    return Boolean(worldTrackersActive() && settings.world?.showBar !== false);
}

function storyChoicesActive(presetPrompts = null) {
    if (engineSettings().storyChoices === false) return false;
    if (Array.isArray(presetPrompts) && presetPrompts.some((p) => p?.identifier === 'momentum-choices' && p.enabled === false)) {
        return false;
    }
    return true;
}

function liveRuleOptions(playerMessage, messageIndex, presetPrompts = null) {
    return {
        sheets: trackingPlan(getSettingsRef(), presetPrompts ?? []).inline,
        choices: storyChoicesActive(presetPrompts),
        trimStatusRef: true,
        trimDirector: true,
        messageIndex,
    };
}

function isOn() {
    const settings = getSettingsRef();
    return Boolean(settings.enabled && settings.engine?.enabled);
}

/** True when a chat is open (per-chat choices need somewhere to be saved). */
function hasChat() {
    return Boolean(getContext().getCurrentChatId?.());
}

/**
 * The encounter, NSFW, and battle prose length settings the open chat uses: the extension's, with this chat's own
 * choices (chat metadata `momentum`) on top. Also used by Check my setup.
 */
export function chatBattleSettings() {
    const settings = engineSettings();
    const baseBattleLength = BATTLE_LENGTH_MODES.includes(settings.battleLength) ? settings.battleLength : 'match';
    const baseBattleDensity = BATTLE_DENSITY_MODES.includes(settings.battleDensity) ? settings.battleDensity : 'match';
    return chatEncounterSettings(
        settings.encounters,
        settings.nsfw,
        hasChat() ? getContext().chatMetadata?.momentum : null,
        { battleLength: baseBattleLength, battleDensity: baseBattleDensity },
    );
}

/** What the HUD's "This chat" panel and the wand-menu popup show. */
function chatPanelInfo() {
    const context = getContext();
    const settings = engineSettings();
    const baseBattleLength = BATTLE_LENGTH_MODES.includes(settings.battleLength) ? settings.battleLength : 'match';
    const baseBattleDensity = BATTLE_DENSITY_MODES.includes(settings.battleDensity) ? settings.battleDensity : 'match';
    const simplePreset = isSimplePresetPrompts(extractPresetPrompts(context.chatCompletionSettings));
    return {
        choices: chatChoices(context.chatMetadata?.momentum),
        defaults: {
            encounters: settings.encounters?.mode ?? ENCOUNTER_DEFAULTS.mode,
            encounterMethod: encounterMethod(settings.encounters?.method),
            nsfw: Boolean(settings.nsfw?.enabled),
            battleLength: baseBattleLength,
            battleDensity: baseBattleDensity,
        },
        simplePreset,
        overridden: chatBattleSettings().overridden,
        onChoice: setChatChoice,
        onFullSettings: openChatBattles,
        onSetupCheck: checkSetup,
        onMasterControl: showControl,
        onPlayerGuide: showGuide,
    };
}

function activeSetupNudge() {
    if (!checkSetup || !hasChat() || latest?.state?.combat || latest?.state?.gameOver) return null;
    if (engineSettings().dismissedHints?.['setup-nudge']) return null;
    const context = getContext();
    if (context.mainApi && context.mainApi !== 'openai') {
        return 'Switch your SillyTavern API to Chat Completion to use Momentum RPG.';
    }
    const prompts = extractPresetPrompts(context.chatCompletionSettings);
    if (prompts.length && !prompts.some((p) => p.identifier === 'momentum-bridge')) {
        return 'Momentum RPG preset is not selected in Chat Completion.';
    }
    if (prompts.some((p) => p.identifier === 'momentum-bridge' && !p.enabled)) {
        return 'Momentum Engine Bridge prompt is turned off in your preset.';
    }
    return null;
}

/** Saves one of this chat's choices ("default" = use the extension settings) with the chat. */
export function setChatChoice(key, value) {
    const context = getContext();
    if (!hasChat()) {
        toastr.info('Open a chat first.', 'Momentum');
        return;
    }
    const meta = context.chatMetadata;
    const next = chatChoices({ ...chatChoices(meta.momentum), [key]: value });
    if (
        next.encounters === 'default' &&
        next.encounterMethod === 'default' &&
        next.nsfw === 'default' &&
        next.battleLength === 'default' &&
        next.battleDensity === 'default'
    ) {
        delete meta.momentum;
    } else {
        meta.momentum = next;
    }
    if (typeof context.saveMetadataDebounced === 'function') context.saveMetadataDebounced();
    else context.saveMetadata?.();
    refreshEngine();
    document.querySelectorAll('.momentum-chat-popup').forEach((popup) => syncChatPopup(popup));
}

function syncChatPopup(popup) {
    const info = chatPanelInfo();
    for (const select of popup.querySelectorAll('select[data-key]')) select.value = info.choices[select.dataset.key];
    const lenDefault = popup.querySelector('option[data-default="battleLength"]');
    if (lenDefault) lenDefault.textContent = `Use the settings (${BATTLE_LENGTH_LABELS[info.defaults.battleLength] ?? 'Match story'})`;
    const denDefault = popup.querySelector('option[data-default="battleDensity"]');
    if (denDefault) denDefault.textContent = `Use the settings (${BATTLE_DENSITY_LABELS[info.defaults.battleDensity] ?? 'Match story'})`;
    const encDefault = popup.querySelector('option[data-default="encounters"]');
    if (encDefault) encDefault.textContent = `Use the settings (${info.defaults.encounters})`;
    const methodDefault = popup.querySelector('option[data-default="encounterMethod"]');
    if (methodDefault) methodDefault.textContent = `Use the settings (${ENCOUNTER_METHODS[info.defaults.encounterMethod]})`;
    const nsfwDefault = popup.querySelector('option[data-default="nsfw"]');
    if (nsfwDefault) nsfwDefault.textContent = `Use the settings (${info.defaults.nsfw ? 'on' : 'off'})`;
}

function rewardSettings() {
    const ctx = getContext();
    const chat = ctx.chat;
    const id = ctx.getCurrentChatId?.();
    const { state } = computeEngine();
    const unit = state.currency || 'local units';
    const section = document.createElement('div');
    const row = document.createElement('label');
    row.className = 'momentum-chat-popup-row';
    const title = document.createElement('span');
    title.textContent = 'Typical victory reward (' + unit + ')';
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '1';
    input.max = String(MAX_REWARD_BASE);
    input.step = '1';
    input.className = 'text_pole';
    input.value = String(state.rewardBase ?? DEFAULT_REWARD_BASE);
    const hint = document.createElement('small');
    hint.setAttribute('aria-live', 'polite');
    const controls = document.createElement('div');
    const save = document.createElement('button');
    const reset = document.createElement('button');
    save.type = reset.type = 'button';
    save.className = reset.className = 'menu_button';
    save.textContent = 'Set reward';
    reset.textContent = 'Use local meal price';
    let busy = false;
    const preview = (status = 'Preview') => {
        const base = rewardBase(input.value);
        save.disabled = !base || busy;
        const amount = roll => victoryReward(roll, 'NORMAL BATTLE', base).toLocaleString();
        hint.textContent = base ? status + ' · Normal ' + amount(7) + '–' + amount(25) + ' ' + unit +
            '. Mini-boss ×2. Boss and Climax ×3. Only future victories change.' :
            'Enter a whole number from 1 to ' + MAX_REWARD_BASE.toLocaleString() + '.';
    };
    const apply = async value => {
        if (busy || !value) return;
        const live = getContext();
        if (live.chat !== chat || live.getCurrentChatId?.() !== id || computeEngine().state.currency !== state.currency) {
            toastr.warning('Chat or currency changed. Reopen This Chat’s Battles.', 'Momentum');
            return;
        }
        busy = input.disabled = reset.disabled = save.disabled = true;
        try {
            if (await applyEngineFix({ op: 'reward', value })) {
                input.value = String(value === 'auto' ? DEFAULT_REWARD_BASE : value);
                preview(value === 'auto' ? 'Auto · waiting for the AI to estimate a basic meal' : 'Saved');
            }
        } finally {
            busy = input.disabled = reset.disabled = false;
            save.disabled = !rewardBase(input.value);
        }
    };
    input.addEventListener('input', () => preview());
    save.addEventListener('click', () => apply(rewardBase(input.value)));
    reset.addEventListener('click', () => apply('auto'));
    preview(state.rewardManual ? 'Manual' : state.rewardBase ? 'Local meal price' : 'Auto · waiting for the AI to estimate a basic meal');
    row.append(title, input);
    controls.append(save, reset);
    section.append(row, hint, controls);
    return section;
}

/** The wand menu's "This chat's battles": the same choices as the HUD, for chats without a HUD yet. */
export async function openChatBattles() {
    const context = getContext();
    const chatId = context.getCurrentChatId?.();
    const chat = context.chat;
    if (!hasChat()) {
        toastr.info('Open a chat first.', 'Momentum');
        return;
    }
    const simplePreset = isSimplePresetPrompts(extractPresetPrompts(context.chatCompletionSettings));
    const box = document.createElement('div');
    box.className = 'momentum-chat-popup';
    const field = (label, key, options) => {
        const row = document.createElement('label');
        row.className = 'momentum-chat-popup-row';
        const text = document.createElement('span');
        text.textContent = label;
        const select = document.createElement('select');
        select.className = 'text_pole';
        select.dataset.key = key;
        for (const [value, name] of options) {
            const option = new Option(name, value);
            if (value === 'default') option.dataset.default = key;
            select.append(option);
        }
        select.addEventListener('change', () => {
            const live = getContext();
            if (live.chat !== chat || live.getCurrentChatId?.() !== chatId) {
                toastr.warning('Chat changed. Reopen this chat’s battle settings.', 'Momentum');
                return;
            }
            setChatChoice(key, select.value);
        });
        row.append(text, select);
        box.append(row);
    };
    const title = document.createElement('h3');
    title.textContent = 'This chat\'s battles';
    box.append(title);
    field('Battle response length', 'battleLength', [
        ['default', ''],
        ['match', 'Match story length'],
        ['short', simplePreset ? 'Short (<4 paragraphs · Minimal density)' : 'Short (under 4 paragraphs)'],
        ['adaptive_short', simplePreset ? 'Adaptive Short (Light density)' : 'Adaptive Short'],
        ['medium', simplePreset ? 'Medium (<8 paragraphs · Standard density)' : 'Medium (under 8 paragraphs)'],
        ['adaptive_medium', simplePreset ? 'Adaptive Medium (Standard density)' : 'Adaptive Medium'],
        ['long', simplePreset ? 'Long (4–12+ paragraphs · Dense)' : 'Long (4 minimum paragraphs, allowed to be 12+)'],
        ['adaptive_long', simplePreset ? 'Adaptive Long (Full density)' : 'Adaptive Long'],
        ['open', simplePreset ? 'No set limit (Adaptive density)' : 'No set limit'],
    ]);
    if (!simplePreset) {
        field('Battle paragraph density', 'battleDensity', [
            ['default', ''],
            ['match', 'Match story density'],
            ['minimal', 'Minimal (1–2 sentences per paragraph)'],
            ['light', 'Light (2–3 sentences per paragraph)'],
            ['standard', 'Standard (2–5 sentences per paragraph)'],
            ['full', 'Full (3–8 sentences per paragraph)'],
            ['dense', 'Dense (8+ sentences per paragraph)'],
            ['adaptive', 'Adaptive (scales with combat beat)'],
            ['none', 'Off (no density rule)'],
        ]);
    }
    field('Random encounters', 'encounters', [['default', ''], ['off', 'Off'], ['normal', 'Normal'], ['anywhere', 'Fight anywhere'], ['chaos', 'Chaos']]);
    field('Encounter Method', 'encounterMethod', [['default', ''], ...Object.entries(ENCOUNTER_METHODS)]);
    field('NSFW battles (18+)', 'nsfw', [['default', ''], ['on', 'On'], ['off', 'Off']]);
    if (isOn()) box.append(rewardSettings());
    const hint = document.createElement('small');
    hint.textContent = 'Saved with this chat only; other chats keep using the extension settings. Encounters already rolled stay as they were. Also on the battle HUD (the ⚙ button, even mid-battle).';
    box.append(hint);
    syncChatPopup(box);
    await context.callGenericPopup(box, context.POPUP_TYPE?.TEXT ?? 1, '', { okButton: 'Close' });
}

/** Replays the chat (optionally stopping early) into the engine state. */
export function computeEngine(upTo, previewChat = null) {
    const context = getContext();
    const settings = engineSettings();
    const battles = chatBattleSettings();
    const choices = chatChoices(context.chatMetadata?.momentum);
    const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
    const hornyPromptOn = choices.nsfw !== 'off' && hasHornyEnemiesPrompt(presetPrompts);
    const nsfwEnabled = Boolean(battles.nsfw?.enabled);
    const maxCompanions = clampMaxCompanions(settings.maxCompanions ?? ENGINE_DEFAULTS.maxCompanions);
    const rules = turnRules(settings, ENGINE_DEFAULTS);
    return replayChat(previewChat ?? context.chat ?? [], {
        pcName: context.name1,
        baseMaxHp: Number(settings.baseMaxHp) || ENGINE_DEFAULTS.baseMaxHp,
        maxCompanions,
        currency: settings.currency || ENGINE_DEFAULTS.currency,
        noGameOver: Boolean(settings.noGameOver || nsfwEnabled || hornyPromptOn),
        nsfw: nsfwEnabled,
        suppressBloodied: Boolean(nsfwEnabled || hornyPromptOn),
        ...rules,
        storyChoices: storyChoicesActive(presetPrompts),
        encounters: resolveEncounterRules(battles.encounters, battles.nsfw, {
            maxCompanions,
            ambushes: rules.ambushes,
        }),
        readSheets: getSettingsRef().world?.readSheets !== false,
        carry: context.chatMetadata?.momentum_carry?.engine ?? null,
        worldStart: context.chatMetadata?.momentum_carry?.world ?? null,
        initialFixes: context.chatMetadata?.momentum_fixes ?? null,
        upTo,
        tagCache,
        cache: previewChat ? undefined : replayCache,
    });
}

function currentRules() {
    const prompts = extractPresetPrompts(getContext().chatCompletionSettings);
    return turnRules({ ...ENGINE_DEFAULTS, ...engineSettings(), storyChoices: storyChoicesActive(prompts) });
}

async function saveRuleChanges(context, changes) {
    if (!changes.length) return;
    const undo = applyRuleChanges(changes);
    try {
        await context.saveChat();
    } catch (error) {
        undo();
        throw error;
    }
}

// Before a switch changes, give legacy turns in the open chat a baseline.
// Existing snapshots and defense decisions always take precedence.
export async function protectHistory() {
    if (!isOn() || !hasChat()) return;
    const context = getContext();
    await saveRuleChanges(context, ruleChanges(context.chat ?? [], currentRules()));
}

// A greeting or an unsolicited reply can grant gear without a player turn.
export function recordReplyRules(messageId) {
    if ((!isOn() && !worldTrackersActive()) || !hasChat()) return;
    const chat = getContext().chat ?? [];
    const index = Number(messageId);
    if (!chat[index] || chat[index].is_user) return;
    const message = chat[index];
    if (/(?:MOM|RPG)_(?:RENAME|JOIN)/i.test(message.mes)) {
        (message.extra ??= {}).momentum_identity = 1;
        const swipe = message.swipe_info?.[message.swipe_id];
        if (swipe) (swipe.extra ??= {}).momentum_identity = 1;
        scheduleEngineSave();
    }
    if (!isOn()) return;
    const changes = ruleChanges(chat, currentRules(), { start: index, end: index + 1 });
    if (!changes.length) return;
    applyRuleChanges(changes);
    scheduleEngineSave();
}

export async function previewHistoryRecalculation() {
    if (!isOn() || !hasChat()) {
        toastr.info('Open a chat with the engine enabled first.', 'Momentum');
        return;
    }
    const context = getContext();
    const id = context.getCurrentChatId();
    const chat = context.chat;
    const rules = currentRules();
    const changes = ruleChanges(chat, rules, { recalculate: true });
    if (!changes.length) return;
    const fingerprint = () => JSON.stringify(chat.map((m) => [m.mes, m.is_user, m.swipe_id, m.extra]));
    const original = fingerprint();
    const before = computeEngine().state;
    const after = computeEngine(undefined, previewRuleChanges(chat, changes)).state;
    const preview = document.createElement('div');
    preview.className = 'momentum-check';
    preview.innerHTML = '<h3>Recalculate this chat?</h3>' +
        '<p>This replaces saved turn rules, including defense decisions, with the current settings. Chat text and saved encounter rolls stay intact. Earlier outcomes may change.</p>' +
        '<h4>Current campaign</h4><p>' + escapeHtml(ruleSummary(before)) + '</p>' +
        '<h4>After recalculation</h4><p>' + escapeHtml(ruleSummary(after)) + '</p>';
    const answer = await context.callGenericPopup(preview, context.POPUP_TYPE?.CONFIRM ?? 2, '', {
        okButton: 'Recalculate this chat', cancelButton: 'Keep saved rules',
    });
    if (answer !== (context.POPUP_RESULT?.AFFIRMATIVE ?? 1)) return;
    const now = getContext();
    if (now.getCurrentChatId?.() !== id || now.chat !== chat || original !== fingerprint() ||
        changes.some(({ index, message }) => chat[index] !== message) ||
        JSON.stringify(currentRules()) !== JSON.stringify(rules)) {
        toastr.warning('This chat or its settings changed. Preview again before applying.', 'Momentum');
        return;
    }
    await saveRuleChanges(now, changes);
    refreshEngine();
    onFixSaved?.();
    toastr.success('Saved the recalculated rules for this chat.', 'Momentum');
}

/** What Copy debug info reports about the engine (null when it's off). */
export function engineDebug() {
    if (!isOn()) return null;
    const { state, events } = computeEngine();
    const context = getContext();
    const chat = context.chat ?? [];
    const upTo = storyIndex(chat, chat.length - 1);
    const playerMessage = chat[upTo]?.is_user ? chat[upTo].mes : '';
    const trimming = engineSettings().trimRules !== false;
    const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
    return {
        usesEngine: Boolean(state.usesEngine),
        combat: state.combat ? `${state.combat.cls ?? 'battle'}, ${state.combat.phase} phase, round ${state.combat.round ?? '?'}` : '',
        gameOver: Boolean(state.gameOver),
        carried: Boolean(state.carried),
        phases: trimming ? [...rulePhases(state, playerMessage, liveRuleOptions(playerMessage, Math.max(0, upTo), presetPrompts))] : [],
        prompt: buildStatePrompt(state, {
            tagPrefix: engineSettings().tagPrefix,
            playerMessage,
            lastAiMessage: lastAiReplyBefore(chat, upTo - 1),
            presetPrompts,
            messageIndex: Math.max(0, upTo),
            battleLength: chatBattleSettings().battleLength,
            battleDensity: chatBattleSettings().battleDensity,
            storyChoices: storyChoicesActive(presetPrompts),
            encounter: mergedScene(upTo, state),
            promptOverrides: engineSettings().promptOverrides,
        }),
        events,
    };
}

/**
 * Computes live `[MOMENTUM ENGINE]` prompt text and dynamic section defaults for the Master Control / Prompt Editor modal.
 * Supports `mode`: `'live'` (current open chat, falling back to `'story'` when no chat is open) or sample phases
 * (`'story'`, `'combat_action'`, `'combat_defense'`, `'aftermath'`).
 */
export function getLiveEnginePromptPreview({ mode = 'live', promptOverrides = undefined } = {}) {
    const context = getContext();
    const settings = engineSettings();
    const battles = chatBattleSettings();
    const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
    const hornyPromptOn = hasHornyEnemiesPrompt(presetPrompts);
    const nsfwEnabled = Boolean(battles.nsfw?.enabled);
    const maxCompanions = clampMaxCompanions(settings.maxCompanions ?? ENGINE_DEFAULTS.maxCompanions);
    const overrides = promptOverrides !== undefined ? promptOverrides : settings.promptOverrides;
    const choicesOn = storyChoicesActive(presetPrompts);
    const openChat = hasChat();
    const engineActive = isOn();

    const stateOptions = {
        pcName: context.name1 || 'Hero',
        baseMaxHp: Number(settings.baseMaxHp) || ENGINE_DEFAULTS.baseMaxHp,
        maxCompanions,
        currency: settings.currency || 'Gold',
        noGameOver: Boolean(settings.noGameOver || nsfwEnabled || hornyPromptOn),
        nsfw: nsfwEnabled,
        suppressBloodied: Boolean(nsfwEnabled || hornyPromptOn),
        ...turnRules(settings, ENGINE_DEFAULTS),
    };
    const promptOptions = {
        tagPrefix: settings.tagPrefix,
        presetPrompts,
        battleLength: battles.battleLength,
        battleDensity: battles.battleDensity,
        storyChoices: choicesOn,
        promptOverrides: overrides,
    };

    if (mode === 'live' && openChat) {
        const chat = context.chat ?? [];
        const upTo = storyIndex(chat, chat.length - 1);
        const answering = chat[upTo];
        const playerMessage = answering?.is_user ? answering.mes : '';
        const { state } = computeEngine();
        const phaseLabel = state.combat
            ? `Live Chat · ${state.combat.cls} (${state.combat.phase} phase, round ${state.combat.round})`
            : state.aftermath
              ? `Live Chat · Post-battle aftermath (${state.aftermath.outcome})`
              : 'Live Chat · Story mode';
        return {
            prompt: buildStatePrompt(state, {
                ...promptOptions,
                playerMessage,
                lastAiMessage: lastAiReplyBefore(chat, answering?.is_user ? upTo - 1 : upTo),
                messageIndex: Math.max(0, upTo),
                encounter: mergedScene(upTo, state),
            }),
            defaults: getPromptSectionDefaults(state, { storyChoices: choicesOn, presetPrompts }),
            phaseLabel,
            hasOpenChat: true,
            engineActive,
        };
    }

    const sampleMode = mode === 'live' ? 'story' : mode;
    const sampleLabels = {
        story: openChat ? 'Sample Preview · Story mode' : 'Sample Preview · Story mode (no chat open)',
        combat_action: 'Sample Preview · Combat (Player Action & Enemy Turn)',
        combat_defense: 'Sample Preview · Combat (Defense Phase)',
        aftermath: 'Sample Preview · Post-Battle Aftermath',
    };
    const sampleResult = replayChat([], stateOptions);
    return {
        prompt: buildSamplePreviewPrompt(sampleMode, {
            pcName: stateOptions.pcName,
            stateOptions,
            promptOptions,
        }),
        defaults: getPromptSectionDefaults(sampleResult.state, { storyChoices: choicesOn, presetPrompts }),
        phaseLabel: sampleLabels[sampleMode] ?? sampleLabels.story,
        hasOpenChat: openChat,
        engineActive,
    };
}

/**
 * Names the World Trackers use to rank NPCs: everyone in or ever in the party, and the
 * random-encounter foes. Null when the engine is off.
 */
export function engineNpcInfo(upTo, previewChat = null) {
    if (!isOn()) return null;
    // Always the open chat: `latest` can still hold the last chat's state right after a switch.
    const { state } = computeEngine(upTo, previewChat);
    const log = state.npcLog ?? { party: [], foes: [] };
    return {
        party: [...new Set([...state.party.map(m => m.name), ...log.party])],
        companions: state.party.slice(1).map(m => m.name),
        foes: [...log.foes],
        renames: state.npcRenames ?? [],
        actors: state.npcActors ?? [],
        repairs: state.npcRepairs ?? [],
        life: state.npcLife ?? [],
    };
}

/**
 * The engine state to carry into a new chat. `reason` says why it can't be carried now;
 * a null snapshot with no reason means the engine is off or unused in this chat.
 */
export function engineSnapshot() {
    if (!isOn()) return { snapshot: null, reason: '' };
    const { state } = computeEngine();
    if (state.combat) return { snapshot: null, reason: 'Finish or end this battle first, then continue in a new chat.' };
    if (state.gameOver) return { snapshot: null, reason: 'The party has fallen. Load an earlier message (or /momentum revive) before continuing in a new chat.' };
    const snapshot = state.usesEngine ? snapshotState(state) : null;
    if (snapshot) {
        const restored = replayChat([], {
            carry: snapshot, pcName: state.party[0].name, nsfw: state.nsfw, maxCompanions: state.maxCompanions,
        }).state;
        const counts = new Map(restored.inventory.map((item) => [item.name, item.qty]));
        const missing = snapshot.inventory.filter((item) => counts.get(item.name) !== item.qty);
        if (missing.length) {
            return { snapshot: null, reason: 'Could not transfer the full inventory. Check ' + missing.map((item) => item.name).join(', ') + '.' };
        }
    }
    return { snapshot, reason: '' };
}

function setPrompt(text) {
    const depth = Math.max(0, Math.min(4, Number(engineSettings().depth) || 0));
    getContext().setExtensionPrompt(PROMPT_KEY, text, extension_prompt_types.IN_CHAT, depth, false, extension_prompt_roles.SYSTEM);
}

/**
 * Runs before every generation: the AI sees the state as of the messages it is answering.
 * Registered as the manifest's generate_interceptor.
 */
export async function engineInterceptor(_chat, _contextSize, _abort, type) {
    if (!isOn()) {
        setPrompt('');
        phasesNow = null;
        return;
    }
    const context = getContext();
    const chat = context.chat ?? [];
    const tail = storyIndex(chat, chat.length - 1);
    const dropLast = (type === 'swipe' || type === 'continue' || type === 'regenerate') && tail >= 0 && !chat[tail].is_user;
    const last = dropLast ? tail - 1 : chat.length - 1;
    const upTo = storyIndex(chat, last);
    const { state } = computeEngine(dropLast ? last : undefined);
    const answering = chat[upTo];
    saveRoll(state, answering, upTo);
    if (type !== 'quiet' && type !== 'impersonate' && !state.paused && answering?.is_user) {
        const changes = ruleChanges(chat, currentRules(), { start: Math.max(0, storyIndex(chat, upTo - 1)), end: upTo + 1 });
        if (changes.length) {
            applyRuleChanges(changes);
            if (state.combat?.phase === 'defense' && answering.extra.momentum_defense_code == null) {
                answering.extra.momentum_defense_code = state.codeDefenseHabits !== false;
            }
            scheduleEngineSave();
        }
    }
    const sceneCtx = mergedScene(upTo, state);
    // Writing as you (impersonate) or quietly is no time to spring an encounter.
    const encounter = state.paused || type === 'impersonate' || type === 'quiet' || !state.encounter?.pending ? null : sceneCtx;
    markEncounterTold(state, answering, encounter);
    const playerMessage = answering?.is_user ? answering.mes : '';
    const lastAiMessage = lastAiReplyBefore(chat, answering?.is_user ? upTo - 1 : upTo);
    const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
    const msgIdx = Math.max(0, upTo);
    setPrompt(
        buildStatePrompt(state, {
            tagPrefix: engineSettings().tagPrefix,
            playerMessage,
            lastAiMessage,
            presetPrompts,
            messageIndex: msgIdx,
            battleLength: chatBattleSettings().battleLength,
            battleDensity: chatBattleSettings().battleDensity,
            storyChoices: storyChoicesActive(presetPrompts),
            encounter,
            placeLabels: sceneCtx.placeLabels,
            promptOverrides: engineSettings().promptOverrides,
        }),
    );
    phasesNow = rulePhases(state, playerMessage, liveRuleOptions(playerMessage, msgIdx, presetPrompts));
}

/**
 * Runs on every chat-completion request (CHAT_COMPLETION_PROMPT_READY): drops the marked
 * preset rules this reply doesn't need. With the engine or the option off, every rule is
 * sent and only the markers are removed.
 */
export function gateRulePrompts(eventData) {
    try {
        const trim = isOn() && engineSettings().trimRules !== false && phasesNow;
        const removed = gateMessages(eventData?.chat, trim ? phasesNow : null);
        if (trim && removed && !eventData?.dryRun) console.debug(`[Momentum Companion] Rules for ${[...phasesNow].join(', ')}: skipped ${removed} characters of preset rules and markers.`);
    } catch (error) {
        console.warn('[Momentum Companion] Could not trim the preset rules, sending all of them.', error);
    }
}

let saveTimer = null;

function scheduleEngineSave() {
    const context = getContext();
    const chatId = context.getCurrentChatId?.();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        if (chatId !== getContext().getCurrentChatId?.()) return;
        context.saveChat?.().catch?.((error) => console.warn('[Momentum Companion] Could not save turn metadata.', error));
    }, 500);
}

/**
 * Saves the encounter roll on the message the AI is answering, the first time it's used.
 * Later changes to the theme list, the gender mix or the mode then leave this fight alone.
 */
function saveRoll(state, message, index) {
    const roll = state.encounter?.lastRoll;
    if (!roll || roll.stored || roll.at !== index || !message?.is_user || message.extra?.momentum_encounter) return;
    message.extra ??= {};
    // tracked: this chat also notes whether the AI was told (see markEncounterTold).
    message.extra.momentum_encounter = { ...roll.result, tracked: true };
    scheduleEngineSave();
}

/**
 * Notes on the message being answered whether this reply's AI is told about the rolled
 * encounter, so a fight it starts takes the roll's theme only if it knew about the roll.
 * Quiet and impersonate generations don't count: the reply that matters comes after them.
 */
function markEncounterTold(state, message, encounter) {
    const pending = state.encounter?.pending;
    if (!encounter || !message || !pending || state.combat) return;
    const told = Boolean(encounterLine(pending, encounter));
    const before = message.extra?.momentum_enc_told;
    const seed = pending.seed ?? pending.at;
    if (told ? before === seed : before === undefined) return;
    message.extra ??= {};
    if (told) message.extra.momentum_enc_told = seed;
    else delete message.extra.momentum_enc_told;
    scheduleEngineSave();
}

/** Safe/Dangerous from World Trackers, when they run; null when unknown. */
function safeZone(upTo) {
    try {
        return getZone(upTo) ?? null;
    } catch (error) {
        console.warn('[Momentum Companion] Could not read the zone.', error);
        return null;
    }
}

function safeWorldScene(upTo) {
    try {
        return getScene(upTo) ?? null;
    } catch (error) {
        console.warn('[Momentum Companion] Could not read the world scene.', error);
        return null;
    }
}

// Reuse the latest replay for the World Bar. Reading the world again here
// would start another tracker pass just to draw the zone badge.
export function engineSpottedEncounter(scene) {
    const state = latest?.state;
    return isOn() && state ? activeSpottedEncounter(state, { ...state.scene, ...scene }) : null;
}

function mergedScene(upTo, state) {
    const ws = safeWorldScene(upTo);
    const ss = state?.scene ?? null;
    return {
        ...(ss ?? {}),
        ...(ws ?? {}),
        zone: ws?.zone ?? safeZone(upTo) ?? ss?.zone ?? null,
        activity: ws?.activity ?? ss?.activity ?? null,
        captive: Boolean(ws?.captive ?? ss?.captive ?? false),
    };
}

const sendCommand = createCommandSender(getContext, () => writing || !isOn() || !hasChat(), () => engineSettings().sendOnClick);

/** The choices the last message ends with, if it's a story reply: {key, list}. */
function lastReplyChoices() {
    const chat = getContext().chat ?? [];
    const index = chat.length - 1;
    const message = chat[index];
    if (!message || message.is_user || isSystemMessage(message)) return null;
    const list = findChoices(message.mes);
    return list.length ? { key: `${index}|${message.swipe_id ?? 0}|${list.join('|')}`, list } : null;
}

let previewTimer;
function updateChatPreview() {
    clearTimeout(previewTimer);
    const old = document.getElementById('momentum-chat-preview');
    const input = document.getElementById('send_textarea');
    const form = document.getElementById('send_form');
    if (!latest?.state || !isOn() || !hasChat() || !engineSettings().showChatPreview || !input?.value.trim() || !form) {
        old?.remove();
        return;
    }
    const chat = getContext().chat ?? [];
    const preview = previewChatAction(latest.state, input.value, {
        previous: lastAiReplyBefore(chat, chat.length - 1),
        choices: storyChoicesActive(extractPresetPrompts(getContext().chatCompletionSettings)),
    });
    if (!preview) {
        old?.remove();
        return;
    }
    const line = old ?? document.createElement('div');
    line.id = 'momentum-chat-preview';
    line.textContent = preview;
    if (!old) form.before(line);
}

function showShop() {
    if (!hasChat() || !isOn()) return;
    return openShopScreen(getContext, {
        getState: () => latest?.state ?? null,
        getScene: () => (latest?.state ? mergedScene(undefined, latest.state) : null),
        onFix: (fix) => addFix(fix),
    });
}

function draw() {
    updateChatPreview();
    const settings = engineSettings();
    const on = isOn();
    renderMessageResults(latest?.events ?? new Map(), {
        enabled: on && settings.showResults,
        battle: on && settings.battleBox !== false ? latest?.battle : null,
        inBattle: on && Boolean(latest?.state?.combat),
    });
    applyWritingClass();
    renderHud(latest?.state, {
        enabled: on && hasChat(),
        collapsed: settings.hudCollapsed,
        send: sendCommand,
        sendOnClick: settings.sendOnClick,
        onCodex: showCodex,
        onShop: hasChat() ? showShop : null,
        hints: settings.dismissedHints ?? {},
        onDismissHint: key => {
            (engineSettings().dismissedHints ??= {})[key] = true;
            saveSettingsDebounced();
            draw();
        },
        writing,
        keyboard: settings.keyboard !== false,
        onUndo: undoLastTurn,
        canFloat: canFloat(),
        floating: settings.hudLayout === 'floating' && canFloat(),
        skin: HUD_SKINS.includes(settings.hudSkin) ? settings.hudSkin : ENGINE_DEFAULTS.hudSkin,
        windowRect: settings.hudWindow,
        onLayout: (mode) => setHudLayout(mode),
        chat: hasChat() ? chatPanelInfo() : null,
        scene: latest?.state ? mergedScene(undefined, latest.state) : null,
        worldBarShown: worldBarShown(),
        codexReviewCount: on && hasChat() && getCodexInfo ? (getCodexInfo()?.reviewCount ?? 0) : 0,
        setupWarning: on ? activeSetupNudge() : null,
        onSetupCheck: checkSetup,
        onContinue: onContinue ? () => onContinue() : null,
        onFix: hasChat()
            ? (fix) => addFix(fix).catch((err) => toastr.warning(err?.message ?? String(err), 'Momentum'))
            : null,
        choices: storyChoicesActive(extractPresetPrompts(getContext().chatCompletionSettings)) ? lastReplyChoices() : null,
        onWindowChange: (rect) => {
            engineSettings().hudWindow = { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
            saveSettingsDebounced();
        },
        onToggle: () => {
            // Read the settings again: SillyTavern may have replaced the object since this draw.
            const current = engineSettings();
            current.hudCollapsed = !current.hudCollapsed;
            saveSettingsDebounced();
            draw();
        },
    });
}

/**
 * Recomputes the state and schedules a redraw.
 * @returns {object|null} combat state for music/FX, or null to fall back to the old markers.
 */
export function refreshEngine(rebuild = false) {
    if (rebuild === true) {
        tagCache = new WeakMap();
        replayCache.current = null;
    }
    if (!isOn()) {
        updateChatPreview();
        replayCache.current = null;
        clearTimeout(renderTimer);
        phasesNow = null;
        setPrompt('');
        if (latest) {
            latest = null;
            removeHud();
            renderMessageResults(new Map(), { enabled: true });
        }
        return null;
    }
    const context = getContext();
    const chat = context.chat ?? [];
    const upTo = storyIndex(chat, chat.length - 1);
    const answering = chat[upTo];
    const playerMessage = answering?.is_user ? answering.mes : '';
    const msgIdx = Math.max(0, upTo);
    const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
    latest = computeEngine();
    setPrompt(buildStatePrompt(latest.state, {
        tagPrefix: engineSettings().tagPrefix,
        playerMessage,
        lastAiMessage: lastAiReplyBefore(chat, answering?.is_user ? upTo - 1 : upTo),
        presetPrompts,
        messageIndex: msgIdx,
        battleLength: chatBattleSettings().battleLength,
        battleDensity: chatBattleSettings().battleDensity,
        storyChoices: storyChoicesActive(presetPrompts),
        encounter: mergedScene(upTo, latest.state),
        promptOverrides: engineSettings().promptOverrides,
    }));
    phasesNow = rulePhases(latest.state, playerMessage, liveRuleOptions(playerMessage, msgIdx, presetPrompts));
    clearTimeout(renderTimer);
    renderTimer = setTimeout(draw, 30);
    return latest.state.usesEngine ? fxStateFromEngine(latest.state) : null;
}

function appendOrCoalesceFix(list, fix) {
    const arr = Array.isArray(list) ? [...list] : [];
    const last = arr[arr.length - 1];
    if (fix?.op === 'scene' && !fix.clear && last?.op === 'scene' && !last.clear) {
        arr[arr.length - 1] = { ...last, ...fix };
        return arr;
    }
    arr.push(fix);
    return arr;
}

/** Records a manual correction on the last message (or chat metadata before the first message), then saves. */
async function addFix(fix) {
    const context = getContext();
    const message = context.chat?.at(-1);
    // Validate the whole selection first. Store ordinary corrections in a
    // single save, so a failed save rolls back the batch and Undo stays per pair.
    const batch = fix.op === 'mergeProfiles' ? fix.fixes : null;
    if (batch || fix.op === 'rename') {
        const state = computeEngine().state;
        const seen = new Set();
        for (const item of batch ?? [fix]) {
            const from = revealSource(state, item.from);
            if (batch) {
                if (item.op !== 'rename' || !item.merge || from !== item.from) {
                    throw new Error('Use the public identity in the Codex before merging.');
                }
                for (const name of [from, item.to]) {
                    if (seen.has(identityKey(name))) throw new Error('Select each NPC only once per batch.');
                    seen.add(identityKey(name));
                }
            }
            const problem = renameProblem(state, { ...item, from });
            if (problem) throw new Error(problem);
        }
    }
    const updated = previous => batch
        ? [...(Array.isArray(previous) ? previous : []), ...batch]
        : appendOrCoalesceFix(previous, fix);
    if (message) {
        message.extra ??= {};
        const previous = message.extra.momentum_fixes;
        const active = message.swipe_info?.[message.swipe_id];
        const swipe = ['codex', 'rename', 'mergeProfiles'].includes(fix.op) && active && typeof active === 'object' ? active : null;
        const oldSwipe = swipe?.extra;
        message.extra.momentum_fixes = updated(previous);
        try {
            if (swipe) swipe.extra = { ...oldSwipe, ...message.extra, momentum_fixes: structuredClone(message.extra.momentum_fixes) };
            if (await context.saveChat() === false) throw new Error('Chat save failed.');
        } catch (error) {
            if (previous === undefined) delete message.extra.momentum_fixes;
            else message.extra.momentum_fixes = previous;
            if (swipe) swipe.extra = oldSwipe;
            throw error;
        }
    } else if (hasChat() && context.chatMetadata) {
        const previous = context.chatMetadata.momentum_fixes;
        context.chatMetadata.momentum_fixes = updated(previous);
        try {
            if (typeof context.saveMetadata === 'function') await context.saveMetadata();
            else context.saveMetadataDebounced?.();
        } catch (error) {
            context.chatMetadata.momentum_fixes = previous;
            throw error;
        }
    } else {
        throw new Error('Start a chat first.');
    }
    refreshEngine();
    onFixSaved?.();
}

export function applyEngineFix(fix) {
    return addFix(fix).then(() => true).catch(err => {
        toastr.warning(err?.message ?? String(err), 'Momentum');
        return false;
    });
}

/** Docks or floats the HUD (its Float/Dock button). */
export function setHudLayout(mode) {
    engineSettings().hudLayout = mode === 'floating' ? 'floating' : 'docked';
    saveSettingsDebounced();
    if (isOn() && latest) draw();
}

/** Moves a floating HUD back to its default spot. */
export function resetHudWindow() {
    const rect = defaultRect();
    engineSettings().hudWindow = { x: null, y: null, w: null, h: null };
    saveSettingsDebounced();
    const hud = document.querySelector('#momentum-hud.is-floating');
    if (hud) {
        hud.classList.remove('is-floating');
        if (isOn() && latest) draw();
    }
    return rect;
}

/** body.momentum-writing shrinks the HUD while a reply is written (style.css picks phones or all). */
function applyWritingClass() {
    const mode = SHRINK_MODES.includes(engineSettings().shrinkWhileWriting) ? engineSettings().shrinkWhileWriting : 'phone';
    document.body.classList.toggle('momentum-writing', writing && isOn() && mode !== 'never');
    document.body.classList.toggle('momentum-shrink-always', mode === 'always');
}

function setWriting(next) {
    if (writing === next) return;
    writing = next;
    if (isOn() && latest) draw();
    else applyWritingClass();
}

/** True while SillyTavern generates anything (it sets body[data-generating] and shows Stop). */
function isGenerating() {
    return document.body.dataset.generating === 'true';
}

/** Deletes the last turn (the reply and the command it answered) so the engine replays without it. */
async function undoLastTurn() {
    const context = getContext();
    const chat = context.chat ?? [];
    if (isGenerating()) {
        toastr.info('Wait for the reply to finish, or stop it, first.', 'Momentum');
        return;
    }
    const chatId = context.getCurrentChatId?.();
    const length = chat.length;
    const ids = undoRange(chat);
    if (!ids.length) {
        toastr.info('There is no turn of yours to undo.', 'Momentum');
        return;
    }
    const command = chat[ids[ids.length - 1]]?.mes ?? '';
    const what = ids.length === 1 ? 'your last message' : ids.length === 2 ? 'the last reply and your command before it' : `the last ${ids.length - 1} replies and your command before them`;
    const confirmed = await context.callGenericPopup(`Undo the last turn? This deletes ${what}. Your command goes back in the chat box.`, context.POPUP_TYPE?.CONFIRM ?? 2, '', { okButton: 'Undo', cancelButton: 'Cancel' });
    if (!confirmed) return;
    // The chat may have changed while the popup was open.
    if (context.getCurrentChatId?.() !== chatId || chat.length !== length || isGenerating()) return;
    // Delete from the end down to your command (SillyTavern may take tool-call messages along).
    const keep = ids[ids.length - 1];
    for (let guard = ids.length; chat.length > keep && guard > 0; guard--) {
        if (typeof context.deleteMessage === 'function') await context.deleteMessage(chat.length - 1);
        else await context.deleteLastMessage();
    }
    if (typeof context.deleteMessage !== 'function') await context.saveChat();
    const textarea = document.getElementById('send_textarea');
    if (textarea && !textarea.value && command) {
        textarea.value = command;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    refreshEngine();
    onFixSaved?.();
}

function bindWritingEvents() {
    // SillyTavern marks every generation on body[data-generating]; quiet ones (summaries,
    // /gen, prompt previews) don't write into the chat, so the HUD stays as it is for those.
    let quiet = false;
    const { eventSource, eventTypes } = getContext();
    eventSource?.on(eventTypes?.GENERATION_STARTED, (type, options, dryRun) => {
        quiet = Boolean(dryRun || type === 'quiet' || options?.quiet_prompt);
    });
    const update = () => setWriting(isGenerating() && !quiet);
    new MutationObserver(update).observe(document.body, { attributes: true, attributeFilter: ['data-generating'] });
    update();
}

/** Ends engine combat (used by Stop / Reset Battle). */
export async function resetEngineBattle() {
    if (isOn() && latest?.state.combat) await addFix({ op: 'end' });
}

const USAGE = [
    '/momentum state: show what the AI is told',
    '/momentum hp <name> <n>, /momentum maxhp <name> <n>: set HP (party member or enemy)',
    '/momentum lv [name] <n>: set LV (PC, companion, or enemy)',
    '/momentum stats [name:] <balanced|striker|tank|agile | str <n> vit <n> def <n> spd <n> | str +1>',
    '/momentum skill [name:] <quick|strong|ultimate> [enemy|all|self|ally|party] <skill name> [| description] (or remove <name> / clear)',
    '/momentum gold <n>',
    '/momentum reward <typical normal victory amount or auto>',
    '/momentum give <item> [x<qty>] [heal <n>] [cure] [weapon|ranged|armor|accessory] [tier <common|uncommon|rare|epic>] [atk <n>] [def <n>] [inflict <status>] [resist <status>] [equip]',
    '/momentum give <item> [x<qty>] offense single|area [inflict <status>] [status-only]',
    '/momentum take <item> [x<qty>]',
    '/momentum equip [name:] <item> [weapon|ranged|armor|accessory] [atk <n>] [def <n>] [inflict <status>] [resist <status>]',
    '/momentum unequip [name:] <weapon|ranged|armor|accessory|all|item>',
    '/momentum rename Pointman 2 -> Tomas (rename a companion and merge their Codex profiles)',
    '/momentum join <name> [lv <n>] [maxhp], /momentum leave <name>',
    '/momentum pos [name:] <near|far|cover> [@ spot]: set formation outside battle or reposition in battle',
    '/momentum scene <safe|dangerous> <exploring|conversation|resting> <free|captive> (or clear)',
    '/momentum clothing [name:] <outfit> (or clear)',
    '/momentum end: stop the current battle, /momentum evade: dismiss a spotted encounter, /momentum revive: undo a game over',
    '/momentum check: check the preset and settings for setup problems',
    '/momentum control: open the Master Control Panel (Code vs AI switches & prompt editor)',
    '/momentum prompts: open the Extension Prompt Editor & Live Preview',
    '/momentum guide: open the How to Play player guide',
    '/momentum continue: start a new chat with the party, items and trackers carried over',
    '/momentum debug: copy a report to paste into a bug report',
].join('\n');

function registerCommand() {
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = getContext();
    if (!SlashCommandParser?.addCommandObject) return;
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'momentum',
        returns: 'the engine state text for "state", otherwise nothing',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: 'what to do, e.g. "hp Rowan 20"', typeList: [ARGUMENT_TYPE.STRING], isRequired: true }),
        ],
        helpString: `<div>Momentum Companion combat engine: check or correct the game state. Fixes are saved on the latest message.</div><pre>${USAGE}</pre>`,
        callback: async (_args, value) => {
            const text = String(value ?? '').trim();
            const low = text.toLowerCase();
            if (low === 'check' && checkSetup) return await checkSetup();
            if ((low === 'control' || low === 'master') && showControl) return await showControl();
            if ((low === 'prompts' || low === 'prompt') && showPrompts) return await showPrompts();
            if ((low === 'guide' || low === 'help') && showGuide) return await showGuide();
            if (low === 'debug' && onDebug) return await onDebug();
            if (low === 'continue' && onContinue) {
                await onContinue();
                return '';
            }
            if (!isOn()) {
                toastr.warning('Turn on the combat engine in Extensions → Momentum Companion (or /momentum control) first.');
                return '';
            }
            if (low === 'shop' || low === 'shops') {
                await showShop();
                return '';
            }
            if (!text || low === 'state') {
                const context = getContext();
                const chat = context.chat ?? [];
                const upTo = storyIndex(chat, chat.length - 1);
                const answering = chat[upTo];
                const playerMessage = answering?.is_user ? answering.mes : '';
                const { state } = computeEngine();
                const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
                const prompt = buildStatePrompt(state, {
                    tagPrefix: engineSettings().tagPrefix,
                    playerMessage,
                    lastAiMessage: lastAiReplyBefore(chat, answering?.is_user ? upTo - 1 : upTo),
                    presetPrompts,
                    messageIndex: Math.max(0, upTo),
                    battleLength: chatBattleSettings().battleLength,
                    battleDensity: chatBattleSettings().battleDensity,
                    storyChoices: storyChoicesActive(presetPrompts),
                    encounter: mergedScene(upTo, state),
                    promptOverrides: engineSettings().promptOverrides,
                });
                await context.callGenericPopup(`<pre class="momentum-state-popup">${escapeHtml(prompt)}</pre>`, 1);
                return prompt;
            }
            const fix = parseFixCommand(text);
            if (!fix) {
                toastr.error(USAGE.replace(/\n/g, '<br>'), 'Momentum: unknown command', { escapeHtml: false });
                return '';
            }
            if (fix.op === 'rename') {
                const { state } = computeEngine();
                if (!state.party.slice(1).some(m => identityKey(m.name) === identityKey(fix.from))) {
                    toastr.warning('Use the exact current companion name. For other NPCs, use Rename / merge in the Codex.', 'Momentum');
                } else await applyEngineFix(fix);
                return '';
            }
            if (fix.op === 'hp' || fix.op === 'maxhp' || fix.op === 'pos' || fix.op === 'stats' || fix.op === 'skill') {
                const { state } = computeEngine();
                const partyOnly = fix.op === 'stats' || fix.op === 'skill';
                if (!findCombatant(state, fix.target, partyOnly ? { side: 'party' } : undefined)) {
                    toastr.error(
                        partyOnly
                            ? `No party member called "${fix.target}".`
                            : `No party member or enemy called "${fix.target}".`,
                        'Momentum',
                    );
                    return '';
                }
                if (fix.op === 'stats' && state.combat) {
                    toastr.warning('Adjust character stats between battles.', 'Momentum');
                    return '';
                }
            }
            await addFix(fix);
            return '';
        },
    }));
}

function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
}

export function initEngine(
    getSettings,
    { onCheck, onGuide, onControl, onPrompts, onCodex, codexInfo, zone, scene, onFixSaved: afterFix, continueChat, debug } = {},
) {
    getSettingsRef = getSettings;
    checkSetup = onCheck ?? null;
    showGuide = onGuide ?? null;
    showCodex = onCodex ?? null;
    showControl = onControl ?? null;
    showPrompts = onPrompts ?? null;
    getCodexInfo = codexInfo ?? null;
    onContinue = continueChat ?? null;
    onDebug = debug ?? null;
    if (zone) getZone = zone;
    if (scene) getScene = scene;
    onFixSaved = afterFix ?? null;
    globalThis.momentumEngineInterceptor = engineInterceptor;
    bindWritingEvents();
    window.addEventListener('input', event => {
        if (event.target?.id !== 'send_textarea' || !engineSettings().showChatPreview) return;
        clearTimeout(previewTimer);
        previewTimer = setTimeout(updateChatPreview, 140);
    });
    // Crossing into or out of the phone layout docks or floats the HUD again.
    window.matchMedia?.('(min-width: 701px) and (min-height: 561px)').addEventListener?.('change', () => {
        if (isOn() && latest) draw();
    });
    // Capture phase: SillyTavern's own arrow keys (swipes) must not see keys the HUD used.
    window.addEventListener('keydown', (event) => {
        if (!/^(?:[1-9]|Escape|Arrow(?:Left|Right|Up|Down))$/.test(event.key)) return;
        if (isOn() && handleHudKey(event, { writing: isGenerating() })) event.stopPropagation();
    }, true);
    try {
        registerCommand();
    } catch (error) {
        console.error('[Momentum Companion] Could not register /momentum.', error);
    }
}

/** Redraws without recomputing (after ST re-renders messages). */
export function redrawEngine() {
    if (!isOn() || !latest) return;
    clearTimeout(renderTimer);
    renderTimer = setTimeout(draw, 30);
}
