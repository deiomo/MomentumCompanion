// Connects the pure engine to SillyTavern: replays the chat, feeds the AI, draws the HUD.

import { extension_prompt_roles, extension_prompt_types, saveSettingsDebounced } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { replayChat, findMember, snapshotState } from './engine/core.js';
import { buildStatePrompt, fxStateFromEngine } from './engine/prompt.js';
import { gateMessages, rulePhases } from './engine/ruleGate.js';
import { findChoices } from './engine/choices.js';
import { isSystemMessage } from './engine/text.js';
import { undoRange } from './engine/undo.js';
import { ENCOUNTER_DEFAULTS, NSFW_DEFAULTS, chatChoices, chatEncounterSettings, encounterLine, resolveEncounterRules } from './engine/encounters.js';
import { handleHudKey, renderHud, renderMessageResults, removeHud } from './engineHud.js';
import { canFloat, defaultRect } from './hudWindow.js';

const PROMPT_KEY = 'momentum_engine_state';
const tagCache = new WeakMap();
const replayCache = {};

export const ENGINE_DEFAULTS = {
    enabled: true,
    baseMaxHp: 20,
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
    // Send only the marked preset blocks that match the next phase.
    trimRules: true,
    // Numbered choices at the end of a story reply become buttons in the HUD.
    storyChoices: true,
    // While the AI writes, shrink the HUD to its top row: 'phone', 'always' or 'never'.
    shrinkWhileWriting: 'phone',
    encounters: { ...ENCOUNTER_DEFAULTS },
    nsfw: { ...NSFW_DEFAULTS, off: [] },
    // 'docked' above the chat box, or 'floating' as a window (desktop only).
    hudLayout: 'docked',
    hudSkin: 'classic',
    hudWindow: { x: null, y: null, w: null, h: null },
};

export const SHRINK_MODES = ['phone', 'always', 'never'];
export const HUD_SKINS = ['classic', 'slate', 'duskfall'];

let getSettingsRef = () => ({ engine: ENGINE_DEFAULTS });
let latest = null;
let renderTimer = null;
let writing = false;
let checkSetup = null;
let onContinue = null;
let onDebug = null;
let getZone = () => null;
// The rule phases of the reply being generated (set before each generation).
let phasesNow = null;

function engineSettings() {
    return getSettingsRef().engine ?? ENGINE_DEFAULTS;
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
 * The encounter and NSFW settings the open chat uses: the extension's, with this chat's own
 * choices (chat metadata `momentum`) on top. Also used by Check my setup.
 */
export function chatBattleSettings() {
    const settings = engineSettings();
    return chatEncounterSettings(settings.encounters, settings.nsfw, hasChat() ? getContext().chatMetadata?.momentum : null);
}

/** What the HUD's "This chat" panel and the wand-menu popup show. */
function chatPanelInfo() {
    const settings = engineSettings();
    return {
        choices: chatChoices(getContext().chatMetadata?.momentum),
        defaults: { encounters: settings.encounters?.mode ?? ENCOUNTER_DEFAULTS.mode, nsfw: Boolean(settings.nsfw?.enabled) },
        overridden: chatBattleSettings().overridden,
        onChoice: setChatChoice,
    };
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
    if (next.encounters === 'default' && next.nsfw === 'default') delete meta.momentum;
    else meta.momentum = next;
    if (typeof context.saveMetadataDebounced === 'function') context.saveMetadataDebounced();
    else context.saveMetadata?.();
    refreshEngine();
    document.querySelectorAll('.momentum-chat-popup').forEach((popup) => syncChatPopup(popup));
}

function syncChatPopup(popup) {
    const info = chatPanelInfo();
    for (const select of popup.querySelectorAll('select[data-key]')) select.value = info.choices[select.dataset.key];
    const encDefault = popup.querySelector('option[data-default="encounters"]');
    if (encDefault) encDefault.textContent = `Use the settings (${info.defaults.encounters})`;
    const nsfwDefault = popup.querySelector('option[data-default="nsfw"]');
    if (nsfwDefault) nsfwDefault.textContent = `Use the settings (${info.defaults.nsfw ? 'on' : 'off'})`;
}

/** The wand menu's "This chat's battles": the same choices as the HUD, for chats without a HUD yet. */
export async function openChatBattles() {
    const context = getContext();
    if (!hasChat()) {
        toastr.info('Open a chat first.', 'Momentum');
        return;
    }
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
        select.addEventListener('change', () => setChatChoice(key, select.value));
        row.append(text, select);
        box.append(row);
    };
    const title = document.createElement('h3');
    title.textContent = 'This chat\'s battles';
    box.append(title);
    field('Random encounters', 'encounters', [['default', ''], ['off', 'Off'], ['normal', 'Normal'], ['anywhere', 'Fight anywhere'], ['chaos', 'Chaos']]);
    field('NSFW battles (18+)', 'nsfw', [['default', ''], ['on', 'On'], ['off', 'Off']]);
    const hint = document.createElement('small');
    hint.textContent = 'Saved with this chat only; other chats keep using the extension settings. Encounters already rolled stay as they were. Also on the battle HUD (the ⚙ button).';
    box.append(hint);
    syncChatPopup(box);
    await context.callGenericPopup(box, context.POPUP_TYPE?.TEXT ?? 1, '', { okButton: 'Close' });
}

/** Replays the chat (optionally stopping early) into the engine state. */
export function computeEngine(upTo) {
    const context = getContext();
    const settings = engineSettings();
    const battles = chatBattleSettings();
    return replayChat(context.chat ?? [], {
        pcName: context.name1,
        baseMaxHp: Number(settings.baseMaxHp) || ENGINE_DEFAULTS.baseMaxHp,
        currency: settings.currency || ENGINE_DEFAULTS.currency,
        noGameOver: Boolean(settings.noGameOver),
        encounters: resolveEncounterRules(battles.encounters, battles.nsfw),
        carry: context.chatMetadata?.momentum_carry?.engine ?? null,
        upTo,
        tagCache,
        cache: replayCache,
    });
}

/** What Copy debug info reports about the engine (null when it's off). */
export function engineDebug() {
    if (!isOn()) return null;
    const { state, events } = computeEngine();
    const chat = getContext().chat ?? [];
    const trimming = engineSettings().trimRules !== false;
    return {
        usesEngine: Boolean(state.usesEngine),
        combat: state.combat ? `${state.combat.cls ?? 'battle'}, ${state.combat.phase} phase, round ${state.combat.round ?? '?'}` : '',
        gameOver: Boolean(state.gameOver),
        carried: Boolean(state.carried),
        phases: trimming ? [...rulePhases(state)] : [],
        prompt: buildStatePrompt(state, { tagPrefix:engineSettings().tagPrefix, encounter: { zone: safeZone(chat.length - 1) } }),
        events,
    };
}

/**
 * Names the World Trackers use to rank NPCs: everyone in or ever in the party, and the
 * random-encounter foes. Null when the engine is off.
 */
export function engineNpcInfo() {
    if (!isOn()) return null;
    // Always the open chat: `latest` can still hold the last chat's state right after a switch.
    const { state } = computeEngine();
    const log = state.npcLog ?? { party: [], foes: [] };
    return { party: [...new Set([...state.party.map((m) => m.name), ...log.party])], foes: [...log.foes] };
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
    return { snapshot: state.usesEngine ? snapshotState(state) : null, reason: '' };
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
    const chat = getContext().chat ?? [];
    const dropLast = (type === 'swipe' || type === 'continue') && chat.length && !chat[chat.length - 1].is_user;
    const upTo = dropLast ? chat.length - 2 : chat.length - 1;
    const { state } = computeEngine(dropLast ? upTo : undefined);
    const answering = chat[upTo];
    saveRoll(state, answering, upTo);
    // Writing as you (impersonate) or quietly is no time to spring an encounter.
    const encounter = state.paused || type === 'impersonate' || type === 'quiet' || !state.encounter?.pending ? null : { zone: safeZone(upTo) };
    markEncounterTold(state, answering, encounter);
    const playerMessage = answering?.is_user ? answering.mes : '';
    setPrompt(buildStatePrompt(state, { tagPrefix:engineSettings().tagPrefix, playerMessage, encounter }));
    phasesNow = rulePhases(state, playerMessage);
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
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => getContext().saveChat?.().catch?.((error) => console.warn('[Momentum Companion] Could not save the encounter roll.', error)), 500);
}

/**
 * Notes on the message being answered whether this reply's AI is told about the rolled
 * encounter, so a fight it starts takes the roll's theme only if it knew about the roll.
 * Quiet and impersonate generations don't count: the reply that matters comes after them.
 */
function markEncounterTold(state, message, encounter) {
    const pending = state.encounter?.pending;
    if (!encounter || !message || !pending || state.combat) return;
    const told = Boolean(encounterLine(pending, encounter.zone));
    const before = message.extra?.momentum_enc_told;
    if (told ? before === pending.at : before === undefined) return;
    message.extra ??= {};
    if (told) message.extra.momentum_enc_told = pending.at;
    else delete message.extra.momentum_enc_told;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => getContext().saveChat?.().catch?.((error) => console.warn('[Momentum Companion] Could not save the encounter note.', error)), 500);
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

function sendCommand(text, autoSend) {
    const textarea = document.getElementById('send_textarea');
    if (!textarea) return;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    const sendButton = document.getElementById('send_but');
    const canSend = autoSend && engineSettings().sendOnClick && sendButton && getComputedStyle(sendButton).display !== 'none';
    if (canSend) {
        sendButton.click();
    } else {
        textarea.focus();
        textarea.setSelectionRange(text.length, text.length);
    }
}

/** The choices the last message ends with, if it's a story reply: {key, list}. */
function lastReplyChoices() {
    const chat = getContext().chat ?? [];
    const index = chat.length - 1;
    const message = chat[index];
    if (!message || message.is_user || isSystemMessage(message)) return null;
    const list = findChoices(message.mes);
    return list.length ? { key: `${index}|${message.swipe_id ?? 0}|${list.join('|')}`, list } : null;
}

function draw() {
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
        writing,
        keyboard: settings.keyboard !== false,
        onUndo: undoLastTurn,
        canFloat: canFloat(),
        floating: settings.hudLayout === 'floating' && canFloat(),
        skin: HUD_SKINS.includes(settings.hudSkin) ? settings.hudSkin : ENGINE_DEFAULTS.hudSkin,
        windowRect: settings.hudWindow,
        onLayout: (mode) => setHudLayout(mode),
        chat: hasChat() ? chatPanelInfo() : null,
        onContinue: onContinue ? () => onContinue() : null,
        choices: settings.storyChoices === false ? null : lastReplyChoices(),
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
export function refreshEngine() {
    if (!isOn()) {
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
    latest = computeEngine();
    setPrompt(buildStatePrompt(latest.state,{tagPrefix:engineSettings().tagPrefix}));
    phasesNow = rulePhases(latest.state);
    clearTimeout(renderTimer);
    renderTimer = setTimeout(draw, 30);
    return latest.state.usesEngine ? fxStateFromEngine(latest.state) : null;
}

/** Records a manual correction on the last message, then saves the chat. */
async function addFix(fix) {
    const context = getContext();
    const message = context.chat?.[context.chat.length - 1];
    if (!message) throw new Error('Start a chat first.');
    message.extra ??= {};
    message.extra.momentum_fixes = [...(message.extra.momentum_fixes ?? []), fix];
    await context.saveChat();
    refreshEngine();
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
    '/momentum gold <n>',
    '/momentum give <item> [x<qty>] [heal <n>] [cure], /momentum take <item> [x<qty>]',
    '/momentum join <name> [maxhp], /momentum leave <name>',
    '/momentum clothing [name:] <outfit> (or clear)',
    '/momentum end: stop the current battle, /momentum revive: undo a game over',
    '/momentum check: check the preset and settings for setup problems',
    '/momentum continue: start a new chat with the party, items and trackers carried over',
    '/momentum debug: copy a report to paste into a bug report',
].join('\n');

function splitNameNumber(words) {
    const value = Number(words[words.length - 1]);
    return Number.isFinite(value) ? { name: words.slice(0, -1).join(' '), value } : { name: words.join(' '), value: null };
}

/** Parses "/momentum ..." into a fix. Exported for tests. */
export function parseFixCommand(input) {
    const words = String(input ?? '').trim().split(/\s+/).filter(Boolean);
    const op = (words.shift() ?? '').toLowerCase();
    switch (op) {
        case 'hp': case 'maxhp': {
            const { name, value } = splitNameNumber(words);
            if (value === null) return null;
            return { op, target: name || 'PC', value };
        }
        case 'gold': {
            const value = Number(words[0]);
            return Number.isFinite(value) ? { op, value } : null;
        }
        case 'give': case 'take': {
            const fix = { op, qty: 1 };
            const nameWords = [];
            for (let i = 0; i < words.length; i++) {
                const word = words[i];
                const qty = word.match(/^[x×](\d+)$/i);
                if (qty) fix.qty = Number(qty[1]);
                else if (word.toLowerCase() === 'heal' && Number.isFinite(Number(words[i + 1]))) fix.heal = Number(words[++i]);
                else if (word.toLowerCase() === 'cure') fix.cure = true;
                else nameWords.push(word);
            }
            fix.item = nameWords.join(' ');
            return fix.item ? fix : null;
        }
        case 'join': {
            const { name, value } = splitNameNumber(words);
            return name ? { op, name, maxHp: value ?? undefined } : null;
        }
        case 'leave':
            return words.length ? { op, name: words.join(' ') } : null;
        case 'clothing': case 'outfit': {
            const rest = words.join(' ').trim();
            if (!rest) return null;
            const sep = rest.match(/^([^:|]{1,40})\s*[:|]\s*(.*)$/);
            const target = sep ? sep[1].trim() : 'PC';
            const raw = (sep ? sep[2] : rest).trim();
            const clear = /^clear$/i.test(raw);
            return { op: 'clothing', target, outfit: clear ? '' : raw, clear };
        }
        case 'end': case 'revive':
            return { op };
        default:
            return null;
    }
}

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
            if (text.toLowerCase() === 'check' && checkSetup) return await checkSetup();
            if (text.toLowerCase() === 'debug' && onDebug) return await onDebug();
            if (text.toLowerCase() === 'continue' && onContinue) {
                await onContinue();
                return '';
            }
            if (!isOn()) {
                toastr.warning('Turn on the combat engine in Extensions → Momentum Companion first.');
                return '';
            }
            if (!text || text.toLowerCase() === 'state') {
                const chat = getContext().chat ?? [];
                const prompt = buildStatePrompt(computeEngine().state, { tagPrefix:engineSettings().tagPrefix, encounter: { zone: safeZone(chat.length - 1) } });
                await getContext().callGenericPopup(`<pre class="momentum-state-popup">${escapeHtml(prompt)}</pre>`, 1);
                return prompt;
            }
            const fix = parseFixCommand(text);
            if (!fix) {
                toastr.error(USAGE.replace(/\n/g, '<br>'), 'Momentum: unknown command', { escapeHtml: false });
                return '';
            }
            if (fix.op === 'hp' || fix.op === 'maxhp') {
                const { state } = computeEngine();
                const known = findMember(state, fix.target) || state.combat?.enemies.some((e) => e.name.toLowerCase().includes(fix.target.toLowerCase()));
                if (!known) {
                    toastr.error(`No party member or enemy called "${fix.target}".`, 'Momentum');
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

export function initEngine(getSettings, { onCheck, zone, continueChat, debug } = {}) {
    getSettingsRef = getSettings;
    checkSetup = onCheck ?? null;
    onContinue = continueChat ?? null;
    onDebug = debug ?? null;
    if (zone) getZone = zone;
    globalThis.momentumEngineInterceptor = engineInterceptor;
    bindWritingEvents();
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
