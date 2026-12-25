// "Is everything set up right?": gathers the live preset and profiles for checkSetup()
// (modules/setup/check.js), shows the result in a popup, and runs its "Fix it" buttons.

import { saveSettingsDebounced } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { promptManager } from '../../../../openai.js';
import { getConnectionProfiles } from './profileSwitcher.js';
import { checkSetup } from './setup/check.js';
import { setChatChoice } from './combatEngine.js';
import { extractPresetPrompts } from './engine/planPrefill.js';
import { formatPlayerGuideText, renderPlayerGuideHtml } from './setup/guide.js';

// Chat Completion presets keep the global prompt order under this dummy character id.
const GLOBAL_ORDER_ID = '100001';

// Settings a fix may change, and the control in the settings panel that saves each one.
// The fix changes the control and fires its change event, so the panel's own code saves it
// and updates whatever depends on it, exactly as if you had clicked it.
const SETTING_INPUTS = {
    enabled: '#momentum_enabled',
    'engine.enabled': '#momentum_engine_enabled',
    'engine.noGameOver': '#momentum_engine_nogameover',
    'engine.storyChoices': '#momentum_engine_choices',
    'engine.battleLength': '#momentum_engine_battlelength',
    'engine.battleDensity': '#momentum_engine_battledensity',
    'engine.encounters.mode': '#momentum_enc_mode',
    'engine.nsfw.enabled': '#momentum_nsfw_enabled',
    'world.enabled': '#momentum_world_enabled',
    'modelSwitcher.enabled': '#momentum_ms_enabled',
};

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

function setSetting(getSettings, path, value) {
    const input = document.querySelector(SETTING_INPUTS[path] ?? '#momentum-none');
    if (input) {
        if (input.type === 'checkbox') input.checked = Boolean(value);
        else input.value = String(value);
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return;
    }
    // No settings panel (it failed to load): change the value directly.
    const keys = path.split('.');
    let target = getSettings();
    for (const key of keys.slice(0, -1)) target = target?.[key];
    if (target) target[keys[keys.length - 1]] = value;
    saveSettingsDebounced();
}

/** Runs one fix from checkSetup(). Returns true if it touched the preset's prompts. */
async function applyFix(getSettings, fix) {
    let touchedPrompts = false;
    if (fix.prompts) touchedPrompts = setPrompts(fix.prompts);
    if (fix.setting) setSetting(getSettings, fix.setting, fix.value);
    if (fix.chat) setChatChoice(fix.chat, fix.value);
    return touchedPrompts;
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
 * Runs the check on the live setup and shows it in a popup with "Fix it" buttons and a built-in Player Guide tab.
 * Returns the plain-text list (for /momentum check) or guide text (for /momentum guide).
 * @param {() => object} getSettings the extension settings (read again after every fix)
 * @param {{initialTab?: 'setup'|'guide'}} [options]
 */
export async function showSetupCheck(getSettings, { initialTab = 'setup' } = {}) {
    const read = typeof getSettings === 'function' ? getSettings : () => getSettings;
    const context = getContext();
    const box = document.createElement('div');
    box.className = 'momentum-check';
    let activeTab = initialTab === 'guide' ? 'guide' : 'setup';
    let promptsChanged = false;
    let busy = false;
    let results = [];

    const fixAndRedraw = async (fixes) => {
        if (busy) return;
        busy = true;
        try {
            for (const fix of fixes) {
                if (await applyFix(read, fix)) promptsChanged = true;
            }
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

    function draw() {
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

        const tabsHtml = `
            <div class="momentum-modal-tabs" role="tablist" aria-label="Momentum Setup and Player Guide">
                <button type="button" role="tab" class="menu_button momentum-modal-tab${activeTab === 'setup' ? ' is-active' : ''}" data-tab="setup" aria-selected="${activeTab === 'setup' ? 'true' : 'false'}">
                    ⚙ Setup Check${problems.length ? ` (${problems.length})` : ''}
                </button>
                <button type="button" role="tab" class="menu_button momentum-modal-tab${activeTab === 'guide' ? ' is-active' : ''}" data-tab="guide" aria-selected="${activeTab === 'guide' ? 'true' : 'false'}">
                    📖 How to Play (Player Guide)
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
                    <button type="button" class="menu_button momentum-modal-tab" data-tab="setup">⚙ Go to Setup Check &amp; Style Picker</button>
                </div>`;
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
                const nextTab = node.dataset.tab === 'guide' ? 'guide' : 'setup';
                if (nextTab !== activeTab) {
                    activeTab = nextTab;
                    draw();
                }
            }),
        );
        box.querySelectorAll('.momentum-check-fix').forEach((node) =>
            node.addEventListener('click', () => {
                const fix = results[Number(node.dataset.item)]?.fixes?.[Number(node.dataset.fix)];
                if (fix) fixAndRedraw([fix]);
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
    return initialTab === 'guide'
        ? formatPlayerGuideText()
        : results.map((r) => `${ICON[r.level]} ${r.text}`).join('\n');
}

/** Opens the Setup Check / Guide popup directly on the Player Guide tab. */
export async function showPlayerGuide(getSettings) {
    return showSetupCheck(getSettings, { initialTab: 'guide' });
}
