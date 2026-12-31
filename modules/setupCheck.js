// "Is everything set up right?": gathers the live preset and profiles for checkSetup()
// (modules/setup/check.js), shows the result in a popup, and runs its "Fix it" buttons.

import { saveSettingsDebounced } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { promptManager } from '../../../../openai.js';
import { getConnectionProfiles } from './profileSwitcher.js';
import { checkSetup } from './setup/check.js';
import { chatOverrides, combatSummary, presetChanges, scopeLabel, starterStyle, trackerPlan } from './setup/quickStart.js';
import { getLiveEnginePromptPreview, previewHistoryRecalculation, protectHistory, refreshEngine, setChatChoice } from './combatEngine.js';
import { extractPresetPrompts, globalOrder } from './engine/planPrefill.js';
import { isSimplePresetPrompts, PROMPT_SECTION_DEFS, normalizePromptOverrides } from './engine/prompt.js';
import { formatPlayerGuideText, renderPlayerGuideHtml } from './setup/guide.js';
import {
    CONTROL_PRESETS,
    buildOwnershipRows,
    formatControlPanelText,
    renderControlPanelHtml,
    renderPromptEditorHtml,
} from './setup/controlPanel.js';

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
    'world.frequency': '#momentum_world_frequency',
    'modelSwitcher.enabled': '#momentum_ms_enabled',
};

const VALID_TABS = new Set(['setup', 'control', 'prompts', 'guide']);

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
    for (const input of inputs) {
        if (input.type === 'number') input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }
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
        hasChat: Boolean(context.getCurrentChatId?.()),
    });
}

const ICON = { ok: '✔', warn: '⚠', info: 'ℹ' };

function setupKey() {
    const ctx = getContext();
    const oai = ctx.chatCompletionSettings;
    return JSON.stringify([ctx.getCurrentChatId?.(), ctx.mainApi, oai?.preset_settings_openai,
        globalOrder(oai).map(e => [e?.identifier, e?.enabled])]);
}

async function confirmChange(box, okButton) {
    const ctx = getContext();
    const result = await ctx.callGenericPopup(box, ctx.POPUP_TYPE?.CONFIRM ?? 2, '', {
        okButton, cancelButton: 'Cancel', allowVerticalScrolling: true,
    });
    return result === true || result === 1;
}

// Preview only. No model requests, prompt edits or extension writes until Apply.
export async function showTrackerOptions(getSettings, desired, enableCompanion = false) {
    const ctx = getContext();
    const key = setupKey();
    const { world, enabled } = getSettings();
    const prompts = extractPresetPrompts(ctx.chatCompletionSettings);
    const profiles = getConnectionProfiles();
    const initial = !world.enabled ? 'off' : Number(world.frequency) === 0 ? 'manual' : 'auto';
    const box = document.createElement('div');
    box.className = 'momentum-check';
    box.innerHTML = `<h3>Codex &amp; tracking</h3>
        <p>Choose how Momentum tracks people, places and world events:</p>
        <ul>
            <li><b>Off (0 extra AI calls):</b> Lightweight <code>RPG_SCENE</code> tags track location &amp; danger. You can still open the Codex to view saved notes and any enabled inline Story Sheets.</li>
            <li><b>Manual Codex (1 AI call when you click ↻):</b> Updates NPCs, locations and news only on demand.</li>
            <li><b>Automatic Codex (1 background AI call every N replies):</b> Updates automatically outside combat (works well with a fast/cheap Connection Profile).</li>
        </ul>
        <label>Update method · All chats
            <select class="text_pole momentum-track-mode">
                <option value="off">Off · 0 extra calls (saved &amp; inline story sheets only)</option>
                <option value="manual">Manual Codex · Update on request (↻)</option>
                <option value="auto">Automatic Codex · Background updates</option>
            </select>
        </label>
        <div class="momentum-track-preview" aria-live="polite"></div>`;
    const select = box.querySelector('.momentum-track-mode');
    const preview = box.querySelector('.momentum-track-preview');
    select.value = desired === 'auto' ? 'auto' : !world.enabled && desired === 'manual' ? 'manual' : desired === false ? 'off'
        : desired === true && !world.enabled ? (Number(world.frequency) === 0 ? 'manual' : 'auto') : initial;
    let plan;
    const update = () => {
        plan = trackerPlan(world, prompts, select.value, profiles);
        const profile = plan.connection || 'Missing profile. Choose a connection in World Trackers.';
        preview.innerHTML = `${!enabled && select.value !== 'off' ? '<p>' + (enableCompanion
            ? 'This also enables Momentum Companion for all chats.' : 'Updates will start once you enable Momentum Companion.') + '</p>' : ''}
            <p>${escapeHtml(plan.schedule)}</p>
            <p>Connection · ${escapeHtml(profile)}<br>Change the profile or interval in Extensions → Momentum Companion → World Trackers.</p>
            ${plan.labels.length ? `<label class="checkbox_label"><input type="checkbox" class="momentum-sync-sheets">Also update the current preset</label>
                <ul>${plan.labels.map(text => '<li>' + escapeHtml(text) + '</li>').join('')}</ul>
                <small>Leave unchecked to keep the current prompts. If you apply these edits, choose Update current preset to keep them after switching presets.</small>` : ''}
            <p>Saved profiles and chat history stay intact.</p>`;
    };
    select.addEventListener('change', update);
    update();
    if (!await confirmChange(box, 'Apply tracking settings')) return null;
    const current = getSettings();
    const live = trackerPlan(current.world, extractPresetPrompts(getContext().chatCompletionSettings), select.value, getConnectionProfiles());
    if (key !== setupKey() || current.enabled !== enabled || JSON.stringify(live) !== JSON.stringify(plan)) {
        toastr.warning('Settings or chat changed. Reopen tracking settings to review them.', 'Momentum');
        return null;
    }
    if (select.value !== 'off' && !plan.connection) {
        toastr.warning('Choose an available connection under World Trackers first.', 'Momentum');
        return null;
    }
    const fixes = [...plan.fixes];
    if (enableCompanion && select.value !== 'off') fixes.unshift({ setting: 'enabled', value: true });
    if (preview.querySelector('.momentum-sync-sheets')?.checked) fixes.push({ prompts: plan.changes });
    const changed = applyFixes(current, fixes);
    if (changed) toastr.info('Prompt edits are live. Use Update current preset to keep them.', 'Momentum');
    return { changed, enabled: current.world.enabled };
}

/**
 * Shows the unified Setup Check / Master Control / Prompt Editor / Player Guide modal.
 * @param {() => object} getSettings the extension settings (read again after every fix)
 * @param {{initialTab?: 'setup'|'control'|'prompts'|'guide', onOpenCodex?: (() => void)|null}} [options]
 */
export async function showSetupCheck(getSettings, { initialTab = 'setup', onOpenCodex = null } = {}) {
    const read = typeof getSettings === 'function' ? getSettings : () => getSettings;
    const context = getContext();
    const box = document.createElement('div');
    box.className = 'momentum-check';
    let activeTab = VALID_TABS.has(initialTab) ? initialTab : 'setup';
    let previewMode = 'live';
    let promptsChanged = false;
    let busy = false;
    let results = [];
    let drawnKey;
    let hideSuggestion = false;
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

    const fixAndRedraw = async (fixes, preview = null) => {
        if (busy) return;
        busy = true;
        try {
            if (drawnKey !== setupKey()) {
                toastr.warning('Chat or preset changed. Review the current options.', 'Momentum');
                return;
            }
            const tracking = fixes.find(f => f.setting === 'world.enabled');
            if (tracking) {
                const result = await showTrackerOptions(read, tracking.value, fixes.some(f => f.setting === 'enabled' && f.value));
                if (result?.changed) promptsChanged = true;
                return;
            }
            if (preview) {
                const key = drawnKey;
                const changes = presetChanges(read(), fixes);
                const dialog = document.createElement('div');
                dialog.className = 'momentum-check';
                dialog.innerHTML = `<h3>${escapeHtml(preview.label)}</h3><p>${escapeHtml(preview.description)}</p>
                    <b>All chats · Future turns</b>
                    <ul>${changes.map(text => '<li>' + escapeHtml(text) + '</li>').join('') || '<li>These settings already match.</li>'}</ul>
                    <p>Chat overrides and past rolls stay in place.</p>`;
                if (!await confirmChange(dialog, 'Apply preset')) return;
                if (key !== setupKey() || JSON.stringify(changes) !== JSON.stringify(presetChanges(read(), fixes))) {
                    toastr.warning('The chat or rules changed. Preview the preset again.', 'Momentum');
                    return;
                }
            }
            if (fixes.some((fix) => /^engine\.(contextualCombat|aiOutcomes|code|chat|forgiving|storyChoices|enemyTraits|ambushes)/.test(fix.setting ?? '') ||
                fix.prompts?.['momentum-choices'] !== undefined)) await protectHistory();
            if (drawnKey !== setupKey()) return;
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
        const canCollapse = Boolean(hasFixes && !r.picker && r.section === 'style' && r.level !== 'warn' && r.key);
        const isOpen = !canCollapse || expandedKeys.has(r.key);
        const toggleHtml = canCollapse
            ? `<button type="button" class="menu_button momentum-check-toggle" data-toggle-key="${escapeHtml(r.key)}" aria-expanded="${isOpen ? 'true' : 'false'}">${isOpen ? 'Hide ▴' : 'Change ▾'}</button>`
            : '';
        return `<li class="momentum-check-${r.level}${r.section === 'style' ? ' is-style-row' : ''}">
                <span aria-hidden="true">${ICON[r.level]}</span>
                <span class="momentum-check-text">
                    <span class="momentum-check-row-head">
                        <span>${escapeHtml(r.text)}${hasFixes ? '<small class="momentum-scope">' + scopeLabel(r.fixes) + '</small>' : ''}</span>
                        ${toggleHtml}
                    </span>
                    ${hasFixes && r.picker ? `<select class="text_pole momentum-style-picker" data-item="${i}" aria-label="${escapeHtml(r.picker)}">
                        <option value="">${escapeHtml(r.picker)}…</option>
                        ${r.fixes.map((f, n) => `<option value="${n}">${f.active ? '✓ ' : ''}${escapeHtml(f.label)}</option>`).join('')}
                    </select>` : hasFixes && isOpen ? renderFixButtons(r, i) : ''}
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
        box.querySelectorAll('details[data-setup-section]').forEach(el => {
            if (el.open) expandedKeys.add(el.dataset.setupSection);
            else expandedKeys.delete(el.dataset.setupSection);
        });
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
        drawnKey = setupKey();
        results = runCheck(read);
        const problems = results.filter((r) => r.level === 'warn');
        const oneFix = problems.filter((r) => r.fixes?.length === 1 && !r.prerequisite && !r.fixes[0].setting && r.fixes[0].prompts);
        const indexed = results.map((r, i) => ({ r, i }));
        const presetPrompts = extractPresetPrompts(getContext().chatCompletionSettings);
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
            const settings = read();
            const list = rows => rows.length ? '<ul>' + rows.map(({ r, i }) => renderRow(r, i)).join('') + '</ul>' : '';
            const section = (key, label, content) => content ?
                `<details class="momentum-check-section" data-setup-section="${key}" ${expandedKeys.has(key) ? 'open' : ''}>
                    <summary>${label}</summary>${content}</details>` : '';
            const prerequisites = indexed.filter(({ r }) => r.prerequisite);
            const warnings = indexed.filter(({ r }) => !r.prerequisite && r.level === 'warn');
            const normal = indexed.filter(({ r }) => !r.prerequisite && r.level !== 'warn');
            const hasPreset = presetPrompts.some(p => p.identifier === 'momentum-bridge');
            const styles = hasPreset ? normal.filter(({ r }) => r.section === 'style') : [];
            const simple = hasPreset && isSimplePresetPrompts(presetPrompts);
            const isNocturneSimple = simple && presetPrompts.some(p => p.identifier === 'momentum-simple-core');
            const variant = isNocturneSimple ? 'Simple (Nocturne)' : simple ? 'Simple' : styles.some(({ r }) => r.key === 'tones') ? 'Unlimited' : '';
            const starter = !hideSuggestion && simple ? starterStyle(results) : [];
            const ready = !prerequisites.length && !warnings.length;
            const engine = settings.engine ?? {};
            const choices = engine.enabled && engine.storyChoices !== false &&
                !presetPrompts.some(p => p.identifier === 'momentum-choices' && !p.enabled);
            const overrides = chatOverrides(getContext().chatMetadata?.momentum, simple);
            const voice = styles.filter(({ r }) => ['theme', 'narrator', 'tones', 'voice'].includes(r.key));
            const other = styles.filter(entry => !voice.includes(entry));
            const saved = promptsChanged ? '<p class="momentum-check-note" role="status">Prompt changes are live. Choose <b>Update current preset</b> in Chat Completion Presets to keep them when switching presets.</p>' : '';
            const tracking = !settings.world?.enabled ? 'Off (0 extra calls · saved & inline sheets)' :
                Number(settings.world.frequency) === 0 ? 'Manual updates (↻)' : 'Automatic updates';
            const hasOpenChat = Boolean(getContext().getCurrentChatId?.());
            box.innerHTML = `
                <div class="momentum-modal-head"><h3>Momentum setup check</h3>${tabsHtml}</div>
                <div class="momentum-check-sum" role="status">
                    <strong>${ready ? 'Ready to play' : prerequisites.length ? 'Start here' : 'Review your settings'}${variant ? ' · ' + variant : ''}</strong>
                    ${oneFix.length > 1 ? `<button type="button" class="menu_button momentum-check-all">Apply ${oneFix.length} preset fixes</button>` : ''}
                </div>
                ${list(prerequisites)}${list(warnings)}
                ${settings.enabled ? `<div class="momentum-check-row-head"><span class="momentum-mode-summary">${escapeHtml(combatSummary(settings))}</span>
                    <button type="button" class="menu_button momentum-modal-tab" data-tab="control">Change mode</button></div>` : ''}
                ${ready ? `<div class="momentum-first-step">Type what you do${choices ? ' or pick a numbered choice when one appears' : ''}.
                    Try “I ask the innkeeper about the missing caravan.”</div>` : ''}
                ${overrides.length && engine.enabled && settings.enabled ? `<div class="momentum-check-section"><b>This chat · Overrides</b>
                    ${overrides.map(({ key, label }) => `<div class="momentum-check-row-head"><span>${escapeHtml(label)}</span>
                        <button type="button" class="menu_button momentum-inherit" data-override="${key}">Use global setting</button></div>`).join('')}</div>` : ''}
                ${saved}
                ${starter.length ? `<div class="momentum-check-section momentum-style-suggestion">
                    <strong>Optional starter style · Current preset</strong>
                    <p>Grand Adventure + Classic Chronicler. An adventurous campaign with a classic storyteller.</p>
                    <div class="momentum-check-fixes"><button type="button" class="menu_button momentum-use-style">Use this style</button>
                    <button type="button" class="menu_button momentum-own-style">Choose my own</button>
                    <button type="button" class="menu_button momentum-keep-style">Keep current settings</button></div></div>` : ''}
                ${section('writing', simple ? 'Campaign theme &amp; narrator' : 'Story tones &amp; narrator', list(voice))}
                ${section('options', 'Writing, battle length &amp; story choices', list(other))}
                ${settings.enabled ? `<div class="momentum-check-row-head momentum-check-section"><span>Codex · ${tracking}</span>
                    <span class="momentum-check-fixes">${hasOpenChat && onOpenCodex ? '<button type="button" class="menu_button momentum-setup-open-codex">Open Codex</button>' : ''}<button type="button" class="menu_button momentum-choose-tracking">Tracking options</button></span></div>` : ''}
                ${section('report', 'Detailed setup report', list(normal.filter(({ r }) => r.section !== 'style')))}`;
            box.querySelector('.momentum-use-style')?.addEventListener('click', () => fixAndRedraw(starter));
            box.querySelector('.momentum-own-style')?.addEventListener('click', () => {
                hideSuggestion = true;
                const writing = box.querySelector('[data-setup-section="writing"]');
                if (writing) writing.open = true;
                draw();
            });
            box.querySelector('.momentum-keep-style')?.addEventListener('click', () => {
                hideSuggestion = true;
                draw();
            });
            box.querySelector('.momentum-choose-tracking')?.addEventListener('click', () => fixAndRedraw([{ setting: 'world.enabled' }]));
            box.querySelector('.momentum-setup-open-codex')?.addEventListener('click', () => onOpenCodex?.());
            box.querySelectorAll('.momentum-inherit').forEach(node => node.addEventListener('click', () =>
                fixAndRedraw([{ chat: node.dataset.override, value: 'default' }])));
            box.querySelectorAll('.momentum-style-picker').forEach(node => node.addEventListener('change', () => {
                if (!node.value) return;
                const fix = results[Number(node.dataset.item)]?.fixes?.[Number(node.value)];
                if (fix) fixAndRedraw([fix]);
            }));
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
                if (preset?.fixes?.length) fixAndRedraw(preset.fixes, preset);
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
    await context.callGenericPopup(box, context.POPUP_TYPE?.TEXT ?? 1, '', {
        allowVerticalScrolling: true, okButton: initialTab === 'setup' && context.getCurrentChatId?.() ? 'Return to chat' : 'Close',
    });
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
