// "Is everything set up right?": gathers the live preset and profiles for checkSetup()
// (modules/setup/check.js), shows the result in a popup, and runs its "Fix it" buttons.

import { saveSettingsDebounced } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { promptManager } from '../../../../openai.js';
import { getConnectionProfiles } from './profileSwitcher.js';
import { checkSetup } from './setup/check.js';
import { setChatChoice } from './combatEngine.js';

// Chat Completion presets keep the global prompt order under this dummy character id.
const GLOBAL_ORDER_ID = '100001';

// Settings a fix may change, and the control in the settings panel that saves each one.
// The fix changes the control and fires its change event, so the panel's own code saves it
// and updates whatever depends on it, exactly as if you had clicked it.
const SETTING_INPUTS = {
    enabled: '#momentum_enabled',
    'engine.enabled': '#momentum_engine_enabled',
    'engine.noGameOver': '#momentum_engine_nogameover',
    'engine.encounters.mode': '#momentum_enc_mode',
    'engine.nsfw.enabled': '#momentum_nsfw_enabled',
    'world.enabled': '#momentum_world_enabled',
    'modelSwitcher.enabled': '#momentum_ms_enabled',
};

function globalOrder(oai) {
    const orders = Array.isArray(oai?.prompt_order) ? oai.prompt_order : [];
    return orders.find((entry) => String(entry.character_id) === GLOBAL_ORDER_ID)?.order ?? orders[0]?.order ?? [];
}

/** Reads the live preset: the prompts in its global order, with their on/off state. */
function currentPresetPrompts(oai) {
    const byId = new Map((oai?.prompts ?? []).map((prompt) => [prompt.identifier, prompt]));
    return globalOrder(oai)
        .filter((entry) => byId.has(entry.identifier))
        .map((entry) => ({ ...byId.get(entry.identifier), enabled: Boolean(entry.enabled) }));
}

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
}

/** Turns preset prompts on or off, the way the Prompt Manager's own toggles do. */
function setPrompts(wanted) {
    const manager = promptManager;
    const oai = getContext().chatCompletionSettings;
    const fallback = new Map(globalOrder(oai).map((entry) => [entry.identifier, entry]));
    for (const [identifier, on] of Object.entries(wanted)) {
        const entry = manager?.getPromptOrderEntry?.(manager.activeCharacter, identifier) ?? fallback.get(identifier);
        if (entry) entry.enabled = Boolean(on);
    }
    if (manager) {
        manager.render?.();
        // Not awaited, like the Prompt Manager's own toggles: it saves in the background.
        Promise.resolve(manager.saveServiceSettings?.()).catch((error) => console.warn('[Momentum Companion] Could not save the prompt change.', error));
    } else {
        saveSettingsDebounced();
    }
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
    if (fix.prompts) {
        setPrompts(fix.prompts);
        return true;
    }
    if (fix.setting) setSetting(getSettings, fix.setting, fix.value);
    if (fix.chat) setChatChoice(fix.chat, fix.value);
    return false;
}

/** The check's results on the live setup (also for Copy debug info). */
export function runCheck(getSettings) {
    const context = getContext();
    const oai = context.chatCompletionSettings;
    return checkSetup({
        settings: getSettings(),
        mainApi: context.mainApi,
        presetName: oai?.preset_settings_openai ?? '',
        prompts: currentPresetPrompts(oai),
        profiles: getConnectionProfiles(),
        chat: context.getCurrentChatId?.() ? context.chatMetadata?.momentum ?? null : null,
    });
}

const ICON = { ok: '✔', warn: '⚠', info: 'ℹ' };

/**
 * Runs the check on the live setup and shows it in a popup with "Fix it" buttons.
 * Returns the plain-text list (for /momentum check).
 * @param {() => object} getSettings the extension settings (read again after every fix)
 */
export async function showSetupCheck(getSettings) {
    const read = typeof getSettings === 'function' ? getSettings : () => getSettings;
    const context = getContext();
    const box = document.createElement('div');
    box.className = 'momentum-check';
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

    function draw() {
        results = runCheck(read);
        const problems = results.filter((r) => r.level === 'warn');
        const oneFix = problems.filter((r) => r.fixes?.length === 1);
        box.innerHTML = `
            <h3>Momentum setup check</h3>
            <div class="momentum-check-sum">
                <span>${problems.length ? `${problems.length} thing${problems.length > 1 ? 's' : ''} to fix` : 'All good.'}</span>
                ${oneFix.length > 1 ? `<button type="button" class="menu_button momentum-check-all">Fix all (${oneFix.length})</button>` : ''}
            </div>
            <ul>${results.map((r, i) => `<li class="momentum-check-${r.level}">
                <span aria-hidden="true">${ICON[r.level]}</span>
                <span class="momentum-check-text">${escapeHtml(r.text)}${r.fixes?.length ? `<span class="momentum-check-fixes">${r.fixes.map((fix, n) => `<button type="button" class="menu_button momentum-check-fix" data-item="${i}" data-fix="${n}">${escapeHtml(fix.label)}</button>`).join('')}</span>` : ''}</span>
            </li>`).join('')}</ul>
            ${promptsChanged ? '<p class="momentum-check-note">Prompt changes are live now. To keep them in the preset file too, press "Update current preset" (the save icon) in the Chat Completion presets.</p>' : ''}`;
        box.querySelectorAll('.momentum-check-fix').forEach((node) => node.addEventListener('click', () => {
            const fix = results[Number(node.dataset.item)]?.fixes?.[Number(node.dataset.fix)];
            if (fix) fixAndRedraw([fix]);
        }));
        box.querySelector('.momentum-check-all')?.addEventListener('click', () => fixAndRedraw(oneFix.map((r) => r.fixes[0])));
    }

    draw();
    await context.callGenericPopup(box, context.POPUP_TYPE?.TEXT ?? 1, '', { allowVerticalScrolling: true, okButton: 'Close' });
    return results.map((r) => `${ICON[r.level]} ${r.text}`).join('\n');
}
