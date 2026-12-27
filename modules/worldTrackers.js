// World trackers: after story replies, a separate AI call updates the scene, A-Life, NPCs,
// locations and news. Updates are saved on the message they describe, so swipes, edits and
// deletes stay correct, and a short world block is sent to the story AI before each reply.

import { extension_prompt_roles, extension_prompt_types } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { makeStored, readTrackerReply, replayWorld, snapshotWorld, storedUpdate, trackerText } from './trackers/core.js';
import { isOutOfCharacter, isSystemMessage, nameKey, identityKey } from './engine/text.js';
import { mergeEntries, duplicatePairs, mergeCorrections } from './trackers/merges.js';
import { requestKey, prefixKeys, staleReports, restorePlan, takeSnapshot, undoPlan, saveTimeline } from './trackers/timeline.js';
import { codexCorrections, reviewRoster } from './trackers/review.js';
import { profile, labels } from './trackers/profiles.js';
import { buildTrackerRequest, buildWorldPrompt } from './trackers/prompt.js';
import { openCodex, openReply, removeWorldBar, renderWorldBar } from './worldUi.js';
import { getConnectionProfiles } from './profileSwitcher.js';

const PROMPT_KEY = 'momentum_world_state';
const MAX_WAIT_MS = 120000;

export const WORLD_DEFAULTS = {
    enabled: false,
    frequency: 1,
    profile: '',
    contextMessages: 6,
    maxTokens: 4000,
    injectPrompt: true,
    depth: 1,
    readSheets: true,
    waitForUpdate: true,
    showBar: true,
    pixelStyle: false,
    barOpen: false,
};

let getSettingsRef = () => ({ world: WORLD_DEFAULTS });
let isInCombat = () => false;
let npcInfo = () => null;
let onFixRef = null;
let onIdentityUpdate = null;
let pending = null;
let status = { kind: 'idle', text: '' };
let latest = null;
let lastReply = null;
let drawTimer = null;
let sheetCache = new WeakMap();
const replayCache = {};

function worldSettings() {
    return getSettingsRef().world ?? WORLD_DEFAULTS;
}

function isOn() {
    const settings = getSettingsRef();
    return Boolean(settings.enabled && settings.world?.enabled);
}

/** The player's NPC tier pins for this chat: {name key: 'major'|'minor'}. */
function chatPins() {
    const pins = getContext().chatMetadata?.momentum_npc_pins;
    return pins && typeof pins === 'object' && !Array.isArray(pins) ? pins : {};
}

function tierInput(upTo, previewChat = null) {
    let engine = null;
    try {
        engine = npcInfo(upTo, previewChat);
    } catch (error) {
        console.warn('[Momentum Companion] Could not read the party for NPC tiers.', error);
    }
    return { party: engine?.party ?? [], companions: engine?.companions ?? [], foes: engine?.foes ?? [], pins: chatPins(), renames: engine?.renames, actors: engine?.actors, repairs: engine?.repairs, life: engine?.life };
}

/** Pins an NPC as major or minor in this chat (null unpins), then recomputes. Returns the new world. */
function pinNpc(npc, tier) {
    const context = getContext();
    const meta = context.chatMetadata;
    if (!meta || !npc?.name) return latest?.world ?? null;
    const pins = { ...chatPins() };
    for (const label of [npc.name, npc.nickname, ...(npc.aliases ?? [])]) if (label) delete pins[nameKey(label)];
    if (tier) pins[nameKey(npc.name)] = tier;
    if (Object.keys(pins).length) meta.momentum_npc_pins = pins;
    else delete meta.momentum_npc_pins;
    context.saveMetadata?.();
    refreshWorld();
    return latest?.world ?? null;
}

function setAutoMerge(enabled) {
    const context = getContext();
    if (!context.chatMetadata || !context.getCurrentChatId?.()) return false;
    context.chatMetadata.momentum_auto_merge = enabled;
    if (context.saveMetadataDebounced) context.saveMetadataDebounced();
    else context.saveMetadata?.();
    return true;
}

async function mergeNpcs(chat, selections, automatic = false) {
    if (!onFixRef || getContext().chat !== chat || !isOn() || !selections.length) return null;
    try {
        const tiers = tierInput();
        const { world } = compute(undefined, undefined, tiers);
        const fixes = mergeCorrections(world.npcs, selections, tiers.companions, automatic);
        if (await onFixRef({ op: 'mergeProfiles', fixes }) && getContext().chat === chat) {
            if (automatic) toastr.info('Merged ' + fixes.length + ' verified NPC pair(s). Undo in Codex → Correction history.', 'Momentum');
            return latest?.world ?? null;
        }
    } catch (err) {
        toastr.warning(err.message, 'Momentum');
    }
    return null;
}

function showCodex() {
    refreshWorld();
    const chat = getContext().chat;
    const chatId = getContext().getCurrentChatId?.();
    let saving = false;
    const current = () => getContext().chat === chat && getContext().getCurrentChatId?.() === chatId && isOn();
    const snapshots = () => {
        const saved = getContext().chatMetadata?.momentum_codex_snapshots;
        return Array.isArray(saved) ? saved.filter(s => Array.isArray(s?.messages) && s.initial) : [];
    };
    const inspect = () => {
        if (!current()) return null;
        const tiers = tierInput();
        const { world, suspended } = compute(undefined, undefined, tiers);
        const carry = getContext().chatMetadata?.momentum_carry;
        const restored = carry?.world && replayWorld([], { start: carry.world }).world;
        return { ...reviewRoster(world, tiers, carry, restored), world, suspended, snapshots: snapshots(), stale: staleReports(chat) };
    };
    const perform = async (action, input) => {
        if (saving || pending || !current()) {
            toastr.warning('Wait for the current update or reopen the Codex in this chat.', 'Momentum');
            return null;
        }
        saving = true;
        try {
            const context = getContext();
            const saved = snapshots();
            let changes;
            if (action === 'undo') {
                changes = undoPlan(context, input.row, input.choice, input.affected);
            } else if (action === 'snapshot') {
                if (saved.length >= 5) throw new Error('Remove an older snapshot first.');
                changes = new Map([[-1, { momentum_codex_snapshots: [...saved, takeSnapshot(context)] }]]);
            } else if (action === 'restore' || action === 'remove') {
                if (!saved.includes(input)) throw new Error('The snapshot list changed. Review it again.');
                changes = action === 'restore' ? restorePlan(context, input) :
                    new Map([[-1, { momentum_codex_snapshots: saved.filter(s => s !== input) }]]);
            } else if (action === 'repair') {
                const { repairs } = inspect();
                if (JSON.stringify(repairs) !== JSON.stringify(input)) throw new Error('The party or profiles changed. Scan again.');
                const index = chat.length - 1;
                const original = index < 0 ? context.chatMetadata : chat[index].extra;
                changes = new Map([[index, { momentum_fixes: [...(original?.momentum_fixes ?? []), ...repairs] }]]);
            } else if (action === 'regenerate') {
                const match = staleReports(chat).find(r => r.index === input.index && r.message === input.message &&
                    r.key === input.key && r.report === input.report);
                if (!match || !trackerText(chat, match.index)) throw new Error('This reply changed or has no story text. Scan again.');
                if (!await runUpdate(match.index, true)) throw new Error('Could not replace the update. Check the tracker status.');
                return current() && latest?.world;
            } else if (action !== 'rebuild') throw new Error('Unknown Codex action.');
            if (changes?.size) await saveTimeline(context, changes);
            if (!current()) return null;
            replayCache.current = null;
            sheetCache = new WeakMap();
            onIdentityUpdate?.(true);
            refreshWorld();
            return latest?.world;
        } catch (error) {
            toastr.warning(error.message, 'Momentum');
            return null;
        } finally {
            saving = false;
        }
    };
    if (latest) openCodex(latest.world, {
        onPin: (npc, tier) => current() && !saving ? pinNpc(npc, tier) : null, getPins: chatPins,
        getCompanions: () => tierInput().companions,
        onMerge: onFixRef && (pairs => current() && !saving && mergeNpcs(chat, pairs)),
        autoMerge: () => getContext().chatMetadata?.momentum_auto_merge === true,
        setAutoMerge: enabled => current() && !saving && setAutoMerge(enabled),
        corrections: () => {
            if (!current()) return [];
            const { suspended } = compute();
            return codexCorrections(chat, getContext().chatMetadata).map(row => ({
                ...row, skipped: suspended.find(s => s.index === row.index && s.position === row.position)?.reason,
            }));
        },
        onUndo: onFixRef && ((row, choice, affected) => perform('undo', { row, choice, affected })),
        health: { inspect, perform },
        onCorrect: onFixRef && (async fix => {
            const entry = latest?.world[fix.kind]?.find(e => e.name === fix.from);
            if (!current() || saving || !entry || entry.id !== fix.id) {
                toastr.warning('The chat changed. Reopen the Codex before editing.', 'Momentum');
                return null;
            }
            if (fix.op === 'rename') {
                const keep = mergeEntries(latest.world.npcs, tierInput().companions).find(n => identityKey(n.name) === identityKey(fix.to));
                if (keep) return mergeNpcs(chat, [{ drop: entry, keep }]);
            }
            if (fix.fields?.lifeState === 'deceased' && tierInput().companions.some(name => profile(latest.world.npcs, name) === entry)) {
                toastr.warning('Remove this companion from the active party before marking them deceased.', 'Momentum');
                return null;
            }
            const saved = await onFixRef(fix);
            return saved && getContext().chat === chat ? latest?.world : null;
        }),
    });
}

function compute(upTo, skipStoredAt, tiers = tierInput(upTo)) {
    const context = getContext();
    return replayWorld(context.chat ?? [], {
        start: context.chatMetadata?.momentum_carry?.world ?? null,
        initialFixes: context.chatMetadata?.momentum_fixes ?? null,
        tiers,
        upTo,
        skipStoredAt,
        readSheets: worldSettings().readSheets !== false,
        sheetCache,
        cache: replayCache,
    });
}

/** The last two story messages up to `end`: the names in them get full codex notes. */
function mentionText(end) {
    const chat = getContext().chat ?? [];
    const last = Math.min(chat.length - 1, end ?? chat.length - 1);
    const texts = [];
    for (let i = last; i >= 0 && texts.length < 2; i--) {
        const text = trackerText(chat, i, 3000);
        if (text) texts.unshift(text);
    }
    return texts.join('\n');
}

function worldBlock(world, end) {
    return buildWorldPrompt(world, { mentions: mentionText(end), battle: isInCombat() });
}

function setPrompt(text) {
    const depth = Math.max(0, Math.min(10, Number(worldSettings().depth) || 0));
    getContext().setExtensionPrompt(PROMPT_KEY, text, extension_prompt_types.IN_CHAT, depth, false, extension_prompt_roles.SYSTEM);
}

function setStatus(kind, text = '') {
    status = { kind, text };
    scheduleDraw();
}

function nextUpdateText(repliesSince) {
    const frequency = Math.max(0, Number(worldSettings().frequency) || 0);
    if (frequency === 0) return 'Manual updates';
    const left = frequency - repliesSince;
    return left > 1 ? `Next update in ${left} replies` : 'Updates after the next reply';
}

function draw() {
    const settings = worldSettings();
    document.body.classList.toggle('momentum-pixel-world', settings.pixelStyle !== false);
    if (!isOn()) {
        removeWorldBar();
        return;
    }
    const idleText = latest ? nextUpdateText(latest.repliesSince) : '';
    renderWorldBar(latest?.world, {
        show: settings.showBar !== false,
        inCombat: isInCombat(),
        status: status.kind === 'idle' ? { kind: 'idle', text: idleText } : status,
        open: Boolean(settings.barOpen),
        onToggle: () => {
            // Read the settings again: SillyTavern may have replaced the object since this draw.
            const current = worldSettings();
            current.barOpen = !current.barOpen;
            getContext().saveSettingsDebounced();
            scheduleDraw();
        },
        onUpdate: () => updateWorldNow(),
        onCodex: () => showCodex(),
        onShowReply: lastReply ? () => openReply(lastReply) : null,
        onFix: onFixRef ? (fix) => onFixRef(fix) : null,
    });
}

function scheduleDraw() {
    clearTimeout(drawTimer);
    drawTimer = setTimeout(draw, 30);
}

/** Recomputes the trackers from the chat and redraws (after chat events). */
export function refreshWorld() {
    if (!isOn()) {
        replayCache.current = null;
        latest = null;
        clearTimeout(drawTimer);
        setPrompt('');
        removeWorldBar();
        return;
    }
    latest = compute();
    if (worldSettings().injectPrompt !== false) setPrompt(worldBlock(latest.world));
    else setPrompt('');
    scheduleDraw();
}

/** Sends the tracker request. Returns the reply and, for thinking models, the reasoning. */
async function requestTrackers(messages) {
    const settings = worldSettings();
    const context = getContext();
    const maxTokens = Math.max(200, Math.min(16000, Number(settings.maxTokens) || WORLD_DEFAULTS.maxTokens));
    if (settings.profile) {
        if (!getConnectionProfiles().some((profile) => profile.id === settings.profile)) {
            throw new Error('The tracker connection profile no longer exists. Pick another one in the settings.');
        }
        const result = await context.ConnectionManagerRequestService.sendRequest(settings.profile, messages, maxTokens, {
            stream: false, extractData: true, includePreset: true,
        });
        if (typeof result === 'string') return { content: result, reasoning: '' };
        return { content: result?.content ?? '', reasoning: result?.reasoning ?? '' };
    }
    try {
        return { content: await context.generateRaw({ prompt: messages, responseLength: maxTokens, trimNames: false }), reasoning: '' };
    } catch (error) {
        // generateRaw throws when the model returned only thinking.
        if (/no message generated/i.test(error?.message ?? '')) return { content: '', reasoning: '' };
        throw error;
    }
}

/** Reads the reply, falling back to the thinking text, and explains what went wrong. */
function readReply({ content, reasoning }) {
    const fromContent = readTrackerReply(content);
    if (fromContent.update) return fromContent;
    const fromReasoning = readTrackerReply(reasoning);
    if (fromReasoning.update) return fromReasoning;
    const tokens = 'raise "Max tracker reply length" in the World Trackers settings';
    if (!String(content ?? '').trim()) {
        throw new Error(String(reasoning ?? '').trim()
            ? `The tracker AI used its whole budget on thinking and never answered. ${tokens[0].toUpperCase()}${tokens.slice(1)}, or turn its reasoning off.`
            : `The tracker AI sent an empty reply. If it is a thinking model, ${tokens}.`);
    }
    if (fromContent.hadJson) throw new Error(`The tracker AI's JSON was cut off or broken beyond repair. Try again, or ${tokens}.`);
    throw new Error('The tracker AI did not reply with JSON. A different model may follow the format better.');
}

/** Runs one tracker call for the AI message at `index`. Only one runs at a time. */
function runUpdate(index, repair = false) {
    if (pending) return pending;
    const initialChat = getContext().chat ?? [];
    if (!trackerText(initialChat, index)) return null;
    pending = (async () => {
        const context = getContext();
        const chat = context.chat ?? [];
        const chatId = context.getCurrentChatId?.();
        const message = chat[index];
        if (!message || message.is_user || isSystemMessage(message)) return;
        const textBefore = message.mes;
        const swipeBefore = message.swipe_id;
        lastReply = null;
        setStatus('busy', 'Updating trackers…');
        try {
            // The outgoing request must not learn the identity or life
            // status from the very update it is attempting to replace.
            let preview = null;
            if (message.extra?.momentum_world) {
                preview = chat.slice(0, index + 1);
                preview[index] = { ...message, extra: { ...message.extra, momentum_world: undefined } };
            }
            const tiers = tierInput(index, preview);
            const { world } = compute(index, index, tiers);
            const count = Math.max(1, Math.min(30, Number(worldSettings().contextMessages) || WORLD_DEFAULTS.contextMessages));
            const recent = [];
            for (let i = Math.max(0, index - count + 1); i <= index; i++) {
                const m = chat[i];
                const text = trackerText(chat, i);
                // A reply consisting only of suggestions supplies no new event to track.
                if (i === index && !text) {
                    setStatus('idle');
                    return;
                }
                if (text) recent.push({ name: m.is_user ? (context.name1 || 'Player') : (m.name || context.name2 || 'GM'), text });
            }
            const version = requestKey(context, index);
            const prefix = prefixKeys(chat, index)[index];
            const reply = await requestTrackers(buildTrackerRequest(world, recent, tiers.companions));
            const now = getContext();
            if (!isOn() || now.getCurrentChatId?.() !== chatId || now.chat !== chat || chat[index] !== message ||
                message.mes !== textBefore || message.swipe_id !== swipeBefore || requestKey(now, index) !== version) {
                setStatus('idle');
                return false;
            }
            lastReply = reply;
            const { update, truncated } = readReply(reply);
            if (repair && truncated) throw new Error('Incomplete replacement. The previous update was kept.');
            if (truncated) console.info('[Momentum Companion] The tracker reply was cut off; kept what was complete.');
            const previous = storedUpdate(message) ?? message.extra?.momentum_world?.update;
            await saveTimeline(now, new Map([[index, { momentum_world: { ...makeStored(message, update), prefix } }]]));
            if (getContext().chat?.[index] === message && [previous, update].some(u => u?.identities?.length || u?.npcs?.length)) {
                onIdentityUpdate?.();
            }
            // Only run on a fresh tracker result at the live tip, never on
            // replay, opening the Codex, switching chats or undoing a fix.
            const live = getContext();
            if (!repair && live.chat === chat && live.getCurrentChatId?.() === chatId && live.chat.at(-1) === message &&
                message.swipe_id === swipeBefore && message.mes === textBefore &&
                live.chatMetadata?.momentum_auto_merge === true && isOn() && !isInCombat() && !staleReports(chat).length) {
                const current = tierInput();
                const { world: updated } = compute(undefined, undefined, current);
                const verified = duplicatePairs(updated.npcs, current.companions).filter(pair => pair.auto);
                if (verified.length) await mergeNpcs(chat, verified, true);
            }
            setStatus('idle');
            return true;
        } catch (error) {
            console.error('[Momentum Companion] Tracker update failed.', error, lastReply);
            const reason = error?.cause?.message ?? error?.message ?? 'Unknown error';
            setStatus('error', `Tracker update failed: ${reason}`);
        }
    })().finally(() => {
        pending = null;
        refreshWorld();
    });
    return pending;
}

/** Updates the trackers from the newest AI message (the ↻ button and /momentum-world update). */
export function updateWorldNow() {
    if (!isOn()) {
        toastr.warning('Turn on World Trackers in Extensions → Momentum Companion first.');
        return null;
    }
    const chat = getContext().chat ?? [];
    let index = chat.length - 1;
    while (index >= 0 && (chat[index]?.is_user || isSystemMessage(chat[index]))) index--;
    if (index < 0) {
        toastr.info('There is no AI message to read yet.');
        return null;
    }
    return runUpdate(index);
}

/** After a new story reply: update when enough replies have passed and no battle or OOC pause is on. */
export function onWorldMessageReceived(messageId, type) {
    if (!isOn() || type === 'first_message') return;
    const received = getContext().chat?.[Number(messageId)];
    setTimeout(() => {
        if (!isOn() || pending || isInCombat()) return;
        const chat = getContext().chat ?? [];
        const index = Number(messageId);
        const message = chat[index];
        if (!message || message !== received || message.is_user || isSystemMessage(message) || index !== chat.length - 1) return;
        const frequency = Math.max(0, Number(worldSettings().frequency) || 0);
        if (frequency === 0 || storedUpdate(message) || !trackerText(chat, index)) return;
        // The chat event already refreshed the bar and prompt. Only check the count if
        // the tracker can actually skip this reply.
        if (frequency > 1) {
            const { repliesSince, lastTracked } = compute();
            if (repliesSince < frequency && lastTracked >= 0) return;
        }
        runUpdate(index);
    }, 50);
}

/** Before every generation: wait for a running update, then give the story AI the world block. */
export async function worldInterceptor(_chat, _contextSize, _abort, type) {
    if (!isOn() || worldSettings().injectPrompt === false) {
        setPrompt('');
        return;
    }
    const chat = getContext().chat ?? [];
    const redo = (type === 'swipe' || type === 'continue' || type === 'regenerate') && chat.length && !chat[chat.length - 1].is_user;
    const end = redo ? chat.length - 2 : chat.length - 1;
    const ooc = chat[end]?.is_user && isOutOfCharacter(chat[end]);
    if (pending && !redo && !ooc && type !== 'quiet' && worldSettings().waitForUpdate !== false) {
        let timer;
        try {
            await Promise.race([pending, new Promise((resolve) => { timer = setTimeout(resolve, MAX_WAIT_MS); })]);
        } finally {
            clearTimeout(timer);
        }
    }
    const upTo = redo ? chat.length - 2 : undefined;
    const { world } = compute(upTo);
    setPrompt(worldBlock(world, upTo));
}

/** The scene's Safe/Dangerous zone as of message `end` (null when trackers are off or it's unknown). */
/** The trackers as they stand now, for Continue in a new chat (null when they're off or empty). */
export function currentWorldSnapshot() {
    if (!isOn()) return null;
    const world = compute().world;
    const empty = !world.scene && !world.alife && !world.npcs.length && !world.locations.length && !world.news.length;
    return empty ? null : snapshotWorld(world);
}

export function getWorldZone(end) {
    if (!isOn()) return null;
    return compute(end).world?.scene?.zone || null;
}

export function getWorldScene(end) {
    if (!isOn()) return null;
    const world = compute(end).world;
    const scene = world.scene;
    if (!scene?.location) return scene ?? null;
    const place = profile(world.locations, scene.location);
    if (!place?.aliases?.length) return scene;
    const location = place.publicName || place.name;
    return { ...scene, location, placeLabels: labels(place).filter(n => n !== location).map(from => ({ from, to: location })) };
}

export function getWorldStatePrompt() {
    return worldBlock(compute().world);
}

function registerCommand() {
    const { SlashCommandParser, SlashCommand, SlashCommandArgument, ARGUMENT_TYPE } = getContext();
    if (!SlashCommandParser?.addCommandObject) return;
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'momentum-world',
        returns: 'the world block for "state", otherwise nothing',
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({ description: 'update, codex or state', typeList: [ARGUMENT_TYPE.STRING], enumList: ['update', 'codex', 'state'] }),
        ],
        helpString: '<div>Momentum Companion world trackers: <code>update</code> runs a tracker update now, <code>codex</code> opens the NPC, location and news codex, <code>state</code> returns what the story AI is told.</div>',
        callback: async (_args, value) => {
            const what = String(value ?? '').trim().toLowerCase() || 'update';
            if (!isOn()) {
                toastr.warning('Turn on World Trackers in Extensions → Momentum Companion first.');
                return '';
            }
            if (what === 'state') return getWorldStatePrompt();
            if (what === 'codex') {
                showCodex();
                return '';
            }
            await updateWorldNow();
            return '';
        },
    }));
}

export function initWorld(getSettings, { inCombat, npcInfo: readNpcInfo, onFix, onIdentity } = {}) {
    getSettingsRef = getSettings;
    // 1.2.0 allowed 1500 tokens, too little for thinking models: move that default up once.
    const world = getSettings().world;
    if (world && world.tokenDefaults !== 2) {
        if (Number(world.maxTokens) === 1500) world.maxTokens = WORLD_DEFAULTS.maxTokens;
        world.tokenDefaults = 2;
        getContext().saveSettingsDebounced();
    }
    isInCombat = inCombat;
    if (readNpcInfo) npcInfo = readNpcInfo;
    onFixRef = onFix ?? null;
    onIdentityUpdate = onIdentity ?? null;
    try {
        registerCommand();
    } catch (error) {
        console.error('[Momentum Companion] Could not register /momentum-world.', error);
    }
}
