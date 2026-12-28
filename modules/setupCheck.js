// "Is everything set up right?": gathers the live preset and profiles for checkSetup()
// (modules/setup/check.js), shows the result in a popup, and runs its "Fix it" buttons.

import { saveSettingsDebounced } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { promptManager } from '../../../../openai.js';
import { getConnectionProfiles } from './profileSwitcher.js';
import { checkSetup } from './setup/check.js';
import { getLiveEnginePromptPreview, previewHistoryRecalculation, protectHistory, refreshEngine, setChatChoice } from './combatEngine.js';
import { extractPresetPrompts } from './engine/planPrefill.js';
import { PROMPT_SECTION_DEFS, normalizePromptOverrides } from './engine/prompt.js';
import { formatPlayerGuideText, renderPlayerGuideHtml } from './setup/guide.js';
import {
    CONTROL_PRESETS,
    buildOwnershipRows,
    formatControlPanelText,
    renderControlPanelHtml,
    renderPromptEditorHtml,
} from './setup/controlPanel.js';

// Chat Completion presets keep the global prompt order under this dummy character id.
const GLOBAL_ORDER_ID = '100001';

// Settings a fix may change, and the control in the settings panel that saves each one.
// Keep mounted controls in sync and let their listeners update dependent UI.
const SETTING_INPUTS = {
    enabled: '#momentum_enabled',
    'engine.enabled': '#momentum_engine_enabled',
    'engine.noGameOver': '#momentum_engine_nogameover',
    'engine.storyChoices': '#momentum_engine_choices',
    'engine.trimRules': '#momentum_engine_trim_rules',
    'engine.deltaScene': '#momentum_engine_deltascene',
    'engine.forgiving': '#momentum_engine_forgiving',
    'engine.battleLength': '#momentum_engine_battlelength',
    'engine.battleDensity': '#momentum_engine_battledensity',
    'engine.encounters.mode': '#momentum_enc_mode',
    'engine.nsfw.enabled': '#momentum_nsfw_enabled',
    'world.enabled': '#momentum_world_enabled',
    'modelSwitcher.enabled': '#momentum_ms_enabled',
};

const VALID_TABS = new Set(['setup', 'control', 'prompts', 'guide']);

function globalOrder(oai) {
    const orders = Array.isArray(oai?.prompt_order) ? oai.prompt_order : [];
    return orders.find((entry) => String(entry.character_id) === GLOBAL_ORDER_ID)?.order ?? orders[0]?.order ?? [];
}

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
}

/** Turns preset prompts on or off, the way the Prompt Manager's own toggles do. */
export function setPrompts(wanted) {
    const manager = promptManager;
    const oai = getContext().chatCompletionSettings;
    const fallback = new Map(globalOrder(oai).map((entry) => [entry.identifier, entry]));
    let changed = false;
    for (const [identifier, on] of Object.entries(wanted)) {
        const nextVal = Boolean(on);
        const mgrEntry = manager?.getPromptOrderEntry?.(manager.activeCharacter, identifier);
        const fbEntry = fallback.get(identifier);
        if (mgrEntry && Boolean(mgrEntry.enabled) !== nextVal) {
            mgrEntry.enabled = nextVal;
            changed = true;
        }
        if (fbEntry && fbEntry !== mgrEntry && Boolean(fbEntry.enabled) !== nextVal) {
            fbEntry.enabled = nextVal;
            changed = true;
        }
    }
    if (!changed) return false;
    if (manager) {
        manager.render?.();
        // Not awaited, like the Prompt Manager's own toggles: it saves in the background.
        Promise.resolve(manager.saveServiceSettings?.()).catch((error) => console.warn('[Momentum Companion] Could not save the prompt change.', error));
    } else {
        saveSettingsDebounced();
    }
    return true;
}

// A quick preset can change many rules. Write the whole profile before any
// drawer listener replays the campaign and batch settings without listeners.
function applyFixes(settings, fixes) {
    const inputs = [];
    const prompts = {};
    let direct = false;
    for (const fix of fixes) {
        if (fix.prompts) Object.assign(prompts, fix.prompts);
        if (!fix.setting) continue;
        const keys = fix.setting.split('.');
        const leaf = keys.pop();
        let target = settings;
        for (const key of keys) {
            if (!target[key] || typeof target[key] !== 'object') target[key] = {};
            target = target[key];
        }
        if (target[leaf] === fix.value) continue;
        target[leaf] = fix.value;
        const selector = SETTING_INPUTS[fix.setting];
        const input = selector && document.querySelector(selector);
        if (input) {
            if (input.type === 'checkbox') input.checked = Boolean(fix.value);
            else input.value = String(fix.value);
        }
        // These two listeners would asynchronously protect history a second
        // time. Here it was already saved and choice prompts are in the fix.
        if (!input || fix.setting === 'engine.forgiving' || fix.setting === 'engine.storyChoices') direct = true;
        else inputs.push(input);
    }
    const changedPrompts = Object.keys(prompts).length > 0 && setPrompts(prompts);
    for (const input of inputs) input.dispatchEvent(new Event('change', { bubbles: true }));
    for (const fix of fixes) if (fix.chat) setChatChoice(fix.chat, fix.value);
    if (direct) {
        saveSettingsDebounced();
        refreshEngine();
    }
    return changedPrompts;
}

/** The check's results on the live setup (also for Copy debug info). */
export function runCheck(getSettings) {
    const context = getContext();
    const oai = context.chatCompletionSettings;
    return checkSetup({
        settings: getSettings(),
        mainApi: context.mainApi,
        presetName: oai?.preset_settings_openai ?? '',
        prompts: extractPresetPrompts(oai),
        profiles: getConnectionProfiles(),
        chat: context.getCurrentChatId?.() ? context.chatMetadata?.momentum ?? null : null,
    });
}

const ICON = { ok: '✔', warn: '⚠', info: 'ℹ' };

/**
 * Shows the unified Setup Check / Master Control / Prompt Editor / Player Guide modal.
 * @param {() => object} getSettings the extension settings (read again after every fix)
 * @param {{initialTab?: 'setup'|'control'|'prompts'|'guide'}} [options]
 */
export async function showSetupCheck(getSettings, { initialTab = 'setup' } = {}) {
    const read = typeof getSettings === 'function' ? getSettings : () => getSettings;
    const context = getContext();
    const box = document.createElement('div');
    box.className = 'momentum-check';
    let activeTab = VALID_TABS.has(initialTab) ? initialTab : 'setup';
    let previewMode = 'live';
    let promptsChanged = false;
    let busy = false;
    let results = [];
    let controlRows = [];
    const openPromptCards = new Set();

    const readSavedOverrides = () => normalizePromptOverrides(read()?.engine?.promptOverrides);
    let draftOverrides = { ...readSavedOverrides() };

    const persistOverrides = (nextOverrides, toastText = '') => {
        const clean = normalizePromptOverrides(nextOverrides);
        const settings = read();
        settings.engine ??= {};
        settings.engine.promptOverrides = clean;
        draftOverrides = { ...clean };
        saveSettingsDebounced();
        refreshEngine();
        if (toastText) toastr.success(toastText, 'Momentum');
    };

    const fixAndRedraw = async (fixes) => {
        if (busy) return;
        busy = true;
        try {
            if (fixes.some((fix) => /^engine\.(contextualCombat|code|chat|forgiving|storyChoices|enemyTraits|ambushes)/.test(fix.setting ?? '') ||
                fix.prompts?.['momentum-choices'] !== undefined)) await protectHistory();
            if (applyFixes(read(), fixes)) promptsChanged = true;
        } catch (error) {
            console.error('[Momentum Companion] A setup fix failed.', error);
            toastr.error(String(error?.message ?? error), 'Momentum: could not fix that');
        } finally {
            busy = false;
            draw();
        }
    };

    const expandedKeys = new Set();

    const renderFixButtons = (r, i) =>
        `<span class="momentum-check-fixes">${r.fixes
            .map(
                (fix, n) =>
                    `<button type="button" class="menu_button momentum-check-fix${fix.active ? ' is-active' : ''}" data-item="${i}" data-fix="${n}" aria-pressed="${fix.active ? 'true' : 'false'}"${fix.title ? ` title="${escapeHtml(fix.title)}"` : ''}>${fix.active ? '✓ ' : ''}${escapeHtml(fix.label)}</button>`,
            )
            .join('')}</span>`;

    const renderRow = (r, i) => {
        const hasFixes = Boolean(r.fixes?.length);
        const canCollapse = Boolean(hasFixes && r.collapsible && r.level === 'ok' && r.key);
        const isOpen = !canCollapse || expandedKeys.has(r.key);
        const toggleHtml = canCollapse
            ? `<button type="button" class="menu_button momentum-check-toggle" data-toggle-key="${escapeHtml(r.key)}" aria-expanded="${isOpen ? 'true' : 'false'}">${isOpen ? 'Hide ▴' : 'Change ▾'}</button>`
            : '';
        return `<li class="momentum-check-${r.level}${r.section === 'style' ? ' is-style-row' : ''}">
                <span aria-hidden="true">${ICON[r.level]}</span>
                <span class="momentum-check-text">
                    <span class="momentum-check-row-head">
                        <span>${escapeHtml(r.text)}</span>
                        ${toggleHtml}
                    </span>
                    ${hasFixes && isOpen ? renderFixButtons(r, i) : ''}
                </span>
            </li>`;
    };

    function syncDraftFromInputs(defaults) {
        const next = { ...draftOverrides };
        box.querySelectorAll('textarea.momentum-pe-input[data-pe-key]').forEach((ta) => {
            const key = ta.dataset.peKey;
            const def = PROMPT_SECTION_DEFS.find((d) => d.key === key);
            if (!key || !def) return;
            const val = ta.value.replace(/\r\n/g, '\n').trim();
            const defaultVal = String(defaults[key] ?? '').replace(/\r\n/g, '\n').trim();
            if (!val || (!def.isExtra && val === defaultVal)) {
                delete next[key];
            } else {
                next[key] = val;
            }
        });
        draftOverrides = next;
    }

    const openComparisons = new Set();
    function captureOpenCards() {
        box.querySelectorAll('details.momentum-cp-help').forEach((el) => {
            if (el.open) openComparisons.add(el.dataset.control);
            else openComparisons.delete(el.dataset.control);
        });
        box.querySelectorAll('details.momentum-pe-card[data-section-key]').forEach((el) => {
            const key = el.dataset.sectionKey;
            if (!key) return;
            if (el.open) openPromptCards.add(key);
            else openPromptCards.delete(key);
        });
    }

    function draw() {
        captureOpenCards();
        results = runCheck(read);
        const problems = results.filter((r) => r.level === 'warn');
        const oneFix = problems.filter((r) => r.fixes?.length === 1);
        const indexed = results.map((r, i) => ({ r, i }));
        const styleRows = indexed.filter(({ r }) => r.section === 'style');
        const systemRows = indexed.filter(({ r }) => r.section !== 'style');
        const systemSorted = [
            ...systemRows.filter(({ r }) => r.level === 'warn'),
            ...systemRows.filter(({ r }) => r.level !== 'warn'),
        ];
        const presetPrompts = extractPresetPrompts(context.chatCompletionSettings);
        const customPromptCount = Object.keys(readSavedOverrides()).length;

        const tabsHtml = `
            <div class="momentum-modal-tabs" role="tablist" aria-label="Momentum Setup, Master Control, and Player Guide">
                <button type="button" role="tab" class="menu_button momentum-modal-tab${activeTab === 'setup' ? ' is-active' : ''}" data-tab="setup" aria-selected="${activeTab === 'setup' ? 'true' : 'false'}">
                    ⚙ Setup Check${problems.length ? ` (${problems.length})` : ''}
                </button>
                <button type="button" role="tab" class="menu_button momentum-modal-tab${activeTab === 'control' ? ' is-active' : ''}" data-tab="control" aria-selected="${activeTab === 'control' ? 'true' : 'false'}">
                    🎛 Master Control
                </button>
                <button type="button" role="tab" class="menu_button momentum-modal-tab${activeTab === 'prompts' ? ' is-active' : ''}" data-tab="prompts" aria-selected="${activeTab === 'prompts' ? 'true' : 'false'}">
                    📝 Prompt Editor${customPromptCount ? ` (${customPromptCount})` : ''}
                </button>
                <button type="button" role="tab" class="menu_button momentum-modal-tab${activeTab === 'guide' ? ' is-active' : ''}" data-tab="guide" aria-selected="${activeTab === 'guide' ? 'true' : 'false'}">
                    📖 How to Play
                </button>
            </div>`;

        if (activeTab === 'guide') {
            box.innerHTML = `
                <div class="momentum-modal-head">
                    <h3>Momentum Player Guide</h3>
                    ${tabsHtml}
                </div>
                ${renderPlayerGuideHtml()}
                <div class="momentum-guide-footer">
                    <button type="button" class="menu_button momentum-modal-tab" data-tab="control">🎛 Open Master Control</button>
                    <button type="button" class="menu_button momentum-modal-tab" data-tab="setup">⚙ Go to Setup Check</button>
                </div>`;
        } else if (activeTab === 'control') {
            controlRows = buildOwnershipRows({ settings: read(), prompts: presetPrompts });
            box.innerHTML = `
                <div class="momentum-modal-head">
                    <h3>Master Control — Code vs AI</h3>
                    ${tabsHtml}
                </div>
                ${renderControlPanelHtml({ settings: read(), prompts: presetPrompts })}
                ${promptsChanged ? '<p class="momentum-check-note">Prompt changes are live now. To keep them in the preset file too, press "Update current preset" (the save icon) in Chat Completion presets.</p>' : ''}
                <div class="momentum-guide-footer">
                    <button type="button" class="menu_button momentum-modal-tab" data-tab="prompts">📝 Customize Extension Prompts →</button>
                </div>`;
            box.querySelectorAll('details.momentum-cp-help').forEach((el) => {
                el.open = openComparisons.has(el.dataset.control);
            });
        } else if (activeTab === 'prompts') {
            const preview = getLiveEnginePromptPreview({
                mode: previewMode,
                promptOverrides: draftOverrides,
            });
            box.innerHTML = `
                <div class="momentum-modal-head">
                    <h3>Extension Prompt Editor</h3>
                    ${tabsHtml}
                </div>
                ${renderPromptEditorHtml({
                    overrides: draftOverrides,
                    defaults: preview.defaults,
                    previewPrompt: preview.prompt,
                    previewMode,
                    phaseLabel: preview.phaseLabel,
                    engineActive: preview.engineActive,
                })}`;
            box.querySelectorAll('details.momentum-pe-card[data-section-key]').forEach((el) => {
                if (openPromptCards.has(el.dataset.sectionKey)) el.open = true;
            });

            box.querySelector('.momentum-pe-mode')?.addEventListener('change', (ev) => {
                syncDraftFromInputs(preview.defaults);
                previewMode = ev.target.value || 'live';
                draw();
            });
            box.querySelector('.momentum-pe-copy')?.addEventListener('click', async (ev) => {
                const btn = ev.currentTarget;
                const pre = box.querySelector('.momentum-pe-preview-pre');
                try {
                    await navigator.clipboard.writeText(pre?.textContent ?? preview.prompt);
                    const oldText = btn.textContent;
                    btn.textContent = '✓ Copied!';
                    setTimeout(() => {
                        btn.textContent = oldText;
                    }, 1400);
                } catch {
                    toastr.info('Select the preview text and copy manually.', 'Momentum');
                }
            });
            box.querySelectorAll('textarea.momentum-pe-input[data-pe-key]').forEach((ta) => {
                ta.addEventListener('input', () => {
                    syncDraftFromInputs(preview.defaults);
                    const live = getLiveEnginePromptPreview({
                        mode: previewMode,
                        promptOverrides: draftOverrides,
                    });
                    const pre = box.querySelector('.momentum-pe-preview-pre');
                    if (pre) pre.textContent = live.prompt;
                    const key = ta.dataset.peKey;
                    const badge = box.querySelector(`[data-pe-status="${key}"]`);
                    const def = PROMPT_SECTION_DEFS.find((d) => d.key === key);
                    const isCustom = Object.prototype.hasOwnProperty.call(draftOverrides, key);
                    if (badge) {
                        badge.textContent = isCustom ? 'UNSAVED EDIT' : def?.isExtra ? 'NONE' : 'DEFAULT';
                        badge.className = `momentum-cp-badge ${isCustom ? 'is-ai' : 'is-code'}`;
                    }
                });
            });
            box.querySelectorAll('.momentum-pe-save[data-pe-save]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const key = btn.dataset.peSave;
                    if (!key) return;
                    syncDraftFromInputs(preview.defaults);
                    const next = { ...readSavedOverrides() };
                    if (Object.prototype.hasOwnProperty.call(draftOverrides, key)) next[key] = draftOverrides[key];
                    else delete next[key];
                    openPromptCards.add(key);
                    persistOverrides(next, 'Prompt section saved.');
                    draw();
                });
            });
            box.querySelectorAll('.momentum-pe-reset[data-pe-reset]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const key = btn.dataset.peReset;
                    if (!key) return;
                    const next = { ...readSavedOverrides() };
                    delete next[key];
                    delete draftOverrides[key];
                    openPromptCards.add(key);
                    persistOverrides(next, 'Section reset to default.');
                    draw();
                });
            });
            box.querySelector('.momentum-pe-save-all')?.addEventListener('click', () => {
                syncDraftFromInputs(preview.defaults);
                persistOverrides(draftOverrides, 'Saved all prompt edits.');
                draw();
            });
            box.querySelector('.momentum-pe-reset-all')?.addEventListener('click', () => {
                openPromptCards.clear();
                persistOverrides({}, 'Reset all extension prompts to default.');
                draw();
            });
        } else {
            const sectionsHtml = styleRows.length
                ? `<div class="momentum-check-section">
                        <div class="momentum-check-section-head">Quick Style Setup (Simple Preset)</div>
                        <ul>${styleRows.map(({ r, i }) => renderRow(r, i)).join('')}</ul>
                   </div>
                   <div class="momentum-check-section">
                        <div class="momentum-check-section-head">Engine &amp; Preset Status</div>
                        <ul>${systemSorted.map(({ r, i }) => renderRow(r, i)).join('')}</ul>
                   </div>`
                : `<ul>${indexed.map(({ r, i }) => renderRow(r, i)).join('')}</ul>`;

            box.innerHTML = `
                <div class="momentum-modal-head">
                    <h3>Momentum setup check</h3>
                    ${tabsHtml}
                </div>
                <div class="momentum-check-sum">
                    <span>${problems.length ? `${problems.length} thing${problems.length > 1 ? 's' : ''} to fix` : 'All good — ready to play.'}</span>
                    ${oneFix.length > 1 ? `<button type="button" class="menu_button momentum-check-all">Fix all (${oneFix.length})</button>` : ''}
                </div>
                ${sectionsHtml}
                ${promptsChanged ? '<p class="momentum-check-note">Prompt changes are live now. To keep them in the preset file too, press "Update current preset" (the save icon) in Chat Completion presets.</p>' : ''}`;
        }

        box.querySelectorAll('.momentum-modal-tab').forEach((node) =>
            node.addEventListener('click', () => {
                const rawTab = node.dataset.tab;
                const nextTab = VALID_TABS.has(rawTab) ? rawTab : 'setup';
                if (nextTab !== activeTab) {
                    if (activeTab === 'prompts') draftOverrides = { ...readSavedOverrides() };
                    activeTab = nextTab;
                    draw();
                }
            }),
        );
        box.querySelectorAll('.momentum-check-fix:not(.momentum-cp-choice)').forEach((node) =>
            node.addEventListener('click', () => {
                const fix = results[Number(node.dataset.item)]?.fixes?.[Number(node.dataset.fix)];
                if (fix) fixAndRedraw([fix]);
            }),
        );
        box.querySelector('.momentum-cp-recalculate')?.addEventListener('click', async () => {
            if (busy) return;
            busy = true;
            try {
                await previewHistoryRecalculation();
            } catch (error) {
                console.error('[Momentum Companion] Could not recalculate chat.', error);
                toastr.error('Could not save recalculated rules. The previous rules were restored.', 'Momentum');
            } finally {
                busy = false;
                draw();
            }
        });
        box.querySelectorAll('.momentum-cp-choice').forEach((node) =>
            node.addEventListener('click', () => {
                const choice = controlRows[Number(node.dataset.cpRow)]?.choices?.[Number(node.dataset.cpChoice)];
                if (choice?.fixes?.length) fixAndRedraw(choice.fixes);
            }),
        );
        box.querySelectorAll('.momentum-cp-preset').forEach((node) =>
            node.addEventListener('click', () => {
                const preset = CONTROL_PRESETS[Number(node.dataset.preset)];
                if (preset?.fixes?.length) fixAndRedraw(preset.fixes);
            }),
        );
        box.querySelectorAll('.momentum-check-toggle').forEach((node) =>
            node.addEventListener('click', () => {
                const key = node.dataset.toggleKey;
                if (!key) return;
                if (expandedKeys.has(key)) expandedKeys.delete(key);
                else expandedKeys.add(key);
                draw();
            }),
        );
        box.querySelector('.momentum-check-all')?.addEventListener('click', () => fixAndRedraw(oneFix.map((r) => r.fixes[0])));
    }

    draw();
    await context.callGenericPopup(box, context.POPUP_TYPE?.TEXT ?? 1, '', { allowVerticalScrolling: true, okButton: 'Close' });
    if (initialTab === 'guide') return formatPlayerGuideText();
    if (initialTab === 'control' || initialTab === 'prompts') {
        return formatControlPanelText({
            settings: read(),
            prompts: extractPresetPrompts(context.chatCompletionSettings),
        });
    }
    return results.map((r) => `${ICON[r.level]} ${r.text}`).join('\n');
}

/** Opens the modal directly on the Master Control Panel tab. */
export async function showControlPanel(getSettings) {
    return showSetupCheck(getSettings, { initialTab: 'control' });
}

/** Opens the modal directly on the Extension Prompt Editor tab. */
export async function showPromptEditor(getSettings) {
    return showSetupCheck(getSettings, { initialTab: 'prompts' });
}

/** Opens the Setup Check / Guide popup directly on the Player Guide tab. */
export async function showPlayerGuide(getSettings) {
    return showSetupCheck(getSettings, { initialTab: 'guide' });
}
