// Copy debug info: gathers the live setup into one text (debugReport.js) and shows it with a
// Copy button, for pasting into a bug report.

import { displayVersion } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { engineDebug } from './combatEngine.js';
import { buildDebugReport } from './debugReport.js';
import { parseTags } from './engine/core.js';
import { findChoices } from './engine/choices.js';
import { isSystemMessage } from './engine/text.js';
import { runCheck } from './setupCheck.js';
import { currentWorldSnapshot } from './worldTrackers.js';

let extVersion = null;

async function readVersion() {
    if (extVersion) return extVersion;
    try {
        const response = await fetch(new URL('../manifest.json', import.meta.url));
        extVersion = (await response.json()).version ?? '?';
    } catch {
        extVersion = '?';
    }
    return extVersion;
}

function safely(fn, fallback) {
    try {
        return fn();
    } catch (error) {
        console.warn('[Momentum Companion] Debug info: one part failed.', error);
        return fallback;
    }
}

/** Gathers everything the report needs from the page. */
export async function gatherDebugData(getSettings) {
    const context = getContext();
    const chat = context.chat ?? [];
    const oai = context.chatCompletionSettings;
    const engine = safely(engineDebug, null);
    const world = safely(currentWorldSnapshot, null);

    const messages = [];
    for (let index = chat.length - 1; index >= 0 && messages.length < 3; index--) {
        const message = chat[index];
        if (!message || message.is_user || isSystemMessage(message)) continue;
        messages.unshift({
            index,
            swipe: message.swipe_id ?? 0,
            length: String(message.mes ?? '').length,
            tags: safely(() => parseTags(message.mes).map((tag) => tag.raw), []),
            events: engine?.events?.get(index) ?? [],
            choices: safely(() => findChoices(message.mes).length, 0),
        });
    }

    return {
        at: new Date().toISOString(),
        extVersion: await readVersion(),
        stVersion: displayVersion,
        mainApi: context.mainApi,
        source: oai?.chat_completion_source ?? '',
        model: safely(() => context.getChatCompletionModel?.() ?? '', ''),
        preset: oai?.preset_settings_openai ?? '',
        squash: oai ? Boolean(oai.squash_system_messages) : undefined,
        chatLength: chat.length,
        hiddenCount: chat.filter((message) => message?.is_system && !isSystemMessage(message)).length,
        group: Boolean(context.groupId),
        carried: Boolean(context.chatMetadata?.momentum_carry),
        check: safely(() => runCheck(getSettings), []),
        engine: engine && { ...engine, events: undefined },
        world: world && { npcs: world.npcs.length, majors: world.npcs.filter((npc) => npc.tier === 'major').length, locations: world.locations.length, news: world.news.length, scene: Boolean(world.scene) },
        messages,
        settings: getSettings(),
    };
}

async function copyText(text, area) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        // No clipboard access (plain http, old browser): select the text and copy it the old way.
        area.focus();
        area.select();
        try {
            return document.execCommand('copy');
        } catch {
            return false;
        }
    }
}

/** Wand menu, settings button and `/momentum debug`. Returns the report text. */
export async function showDebugInfo(getSettings) {
    const context = getContext();
    const report = buildDebugReport(await gatherDebugData(getSettings));
    const box = document.createElement('div');
    box.className = 'momentum-debug-popup';
    const title = document.createElement('h3');
    title.textContent = 'Momentum debug info';
    const hint = document.createElement('p');
    hint.className = 'momentum-muted';
    hint.textContent = 'Paste this into a bug report. It has no story text and no API keys, but it does show character and party names and the engine tags from the last replies: read it before you share it.';
    const area = document.createElement('textarea');
    area.className = 'text_pole momentum-debug-text';
    area.readOnly = true;
    area.rows = 16;
    area.value = report;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'menu_button momentum-debug-copy';
    copy.textContent = 'Copy';
    copy.addEventListener('click', async () => {
        const ok = await copyText(report, area);
        copy.textContent = ok ? 'Copied!' : 'Select the text and copy it';
        if (ok) toastr.success('Debug info copied.', 'Momentum');
    });
    box.append(title, hint, area, copy);
    await context.callGenericPopup(box, context.POPUP_TYPE?.TEXT ?? 1, '', { wide: true, allowVerticalScrolling: true, okButton: 'Close' });
    return report;
}
