// World trackers: after story replies, a separate AI call updates the scene, A-Life, NPCs,
// locations and news. Updates are saved on the message they describe, so swipes, edits and
// deletes stay correct, and a short world block is sent to the story AI before each reply.

import { extension_prompt_roles, extension_prompt_types } from '../../../../../script.js';
import { getContext } from '../../../../extensions.js';
import { makeStored, readTrackerReply, replayWorld, snapshotWorld, storedUpdate, trackerText } from './trackers/core.js';
import { isOutOfCharacter, isSystemMessage, nameKey, identityKey } from './engine/text.js';
import { mergeEntries, duplicatePairs, mergeCorrections } from './trackers/merges.js';
import { nextReview, reviewPairs, reviewedCorrection } from './trackers/mergeReview.js';
import { requestKey, prefixKeys, staleReports, restorePlan, takeSnapshot, undoPlan, saveTimeline } from './trackers/timeline.js';
import { codexCorrections, reviewRoster } from './trackers/review.js';
import { profile, labels, placeProfile } from './trackers/profiles.js';
import { selectReport } from './trackers/coverage.js';
import { buildTrackerRequest, buildWorldPrompt } from './trackers/prompt.js';
import { openCodex, openReply, removeWorldBar, renderWorldBar } from './worldUi.js';
import { getActiveConnectionProfileId, getConnectionProfiles } from './profileSwitcher.js';
import { MASTER_CONFIG, deepClone, onMasterConfigChange } from './masterConfig.js';

const PROMPT_KEY = 'momentum_world_state';
const MAX_WAIT_MS = 120000;
const REVIEW_TIMEOUT_MS = 45000;

export const WORLD_DEFAULTS = {
    enabled: false,
    autoMerge: true,
    frequency: 1,
    profile: '',
    contextMessages: 6,
    maxTokens: 4000,
    injectPrompt: true,
    depth: 1,
    readSheets: true,
    trackProfiles: true,
    trackNews: true,
    trackAlife: true,
    waitForUpdate: true,
    showBar: true,
    pixelStyle: false,
    barOpen: false,
};

function syncWorldDefaultsFromMasterConfig(cfg = MASTER_CONFIG) {
    if (cfg?.defaults?.world) Object.assign(WORLD_DEFAULTS, deepClone(cfg.defaults.world));
}
syncWorldDefaultsFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncWorldDefaultsFromMasterConfig);

let getSettingsRef = () => ({ world: WORLD_DEFAULTS });
let isInCombat = () => false;
let getSpottedEncounter = null;
let npcInfo = () => null;
let onFixRef = null;
let onIdentityUpdate = null;
let pending = null;
let queuedReply = null;
let status = { kind: 'idle', text: '' };
let latest = null;
let lastReply = null;
let drawTimer = null;
let sheetCache = new WeakMap();
const replayCache = {};
const reviewedPairs = new WeakMap();

function worldSettings() {
    return getSettingsRef().world ?? WORLD_DEFAULTS;
}

function isOn() {
    const settings = getSettingsRef();
    return Boolean(settings.enabled && settings.world?.enabled);
}

function isAutoMergeEnabled(ctx = getContext()) {
    const chatChoice = ctx.chatMetadata?.momentum_auto_merge;
    if (typeof chatChoice === 'boolean') return chatChoice;
    return worldSettings().autoMerge !== false;
}

function resolveAutoMergeProfile(ctx = getContext()) {
    const meta = ctx.chatMetadata;
    if (meta && Object.hasOwn(meta, 'momentum_merge_profile')) {
        return meta.momentum_merge_profile || '';
    }
    if (!isAutoMergeEnabled(ctx)) return '';
    return worldSettings().profile || getActiveConnectionProfileId() || '';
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

function setMergeOption(key, value) {
    const context = getContext();
    if (!context.chatMetadata || !context.getCurrentChatId?.()) return false;
    if (value === undefined) delete context.chatMetadata[key];
    else context.chatMetadata[key] = value;
    if (key === 'momentum_merge_profile') reviewedPairs.delete(context.chat);
    if (context.saveMetadataDebounced) context.saveMetadataDebounced();
    else context.saveMetadata?.();
    return true;
}

// One review per fresh tracker update. Never route a missing profile
// through generateRaw or change the player's active connection.
async function reviewDuplicate(chat, chatId, message, profileId) {
    if (!profileId || !onFixRef) return;
    const index = chat.length - 1;
    const current = () => {
        const ctx = getContext();
        return ctx.chat === chat && ctx.getCurrentChatId?.() === chatId && chat.length === index + 1 &&
            chat[index] === message && resolveAutoMergeProfile(ctx) === profileId &&
            isOn() && !isInCombat() && worldSettings().trackProfiles !== false;
    };
    if (!current()) return;
    const ctx = getContext();
    const tiers = tierInput();
    const { world } = compute(undefined, undefined, tiers);
    const pairs = reviewPairs(world, tiers, ctx.name1);
    if (!pairs.length) return;
    const seen = reviewedPairs.get(chat) ?? new Set();
    reviewedPairs.set(chat, seen);
    const request = nextReview(chat, pairs, profileId, seen);
    if (!request) return;
    const available = () => getConnectionProfiles().some(p => p.id === profileId);
    if (!available() || !ctx.ConnectionManagerRequestService?.sendRequest) {
        toastr.warning('AI auto-merge unavailable. Check the connection profile under Codex → Merge duplicates.', 'Momentum');
        return;
    }
    const version = requestKey(ctx, index);
    setStatus('busy', 'Checking a possible duplicate NPC…');
    // Count attempted calls too. A broken connection must not be billed
    // again on every new turn for the same pair and unchanged evidence.
    seen.add(request.key);
    if (seen.size > 300) seen.delete(seen.values().next().value);
    let result, timer;
    try {
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('AI review timed out')), REVIEW_TIMEOUT_MS);
        });
        result = await Promise.race([ctx.ConnectionManagerRequestService.sendRequest(profileId, request.messages, 1200, {
            stream: false, extractData: true, includePreset: false,
        }), timeout]);
    } finally {
        clearTimeout(timer);
    }
    if (!current() || !available() || reviewedPairs.get(chat) !== seen || requestKey(getContext(), index) !== version) return;
    const live = tierInput();
    const updated = compute(undefined, undefined, live).world;
    const fix = reviewedCorrection(chat, request, typeof result === 'string' ? result : result?.content, updated, live, ctx.name1);
    if (fix && await onFixRef({ op: 'mergeProfiles', fixes: [fix] }) && current()) {
        toastr.info('AI review merged two NPCs. See the source message or undo in Codex → Correction history.', 'Momentum');
    }
}

async function mergeNpcs(chat, selections, automatic = false) {
    if (!onFixRef || getContext().chat !== chat || getSettingsRef().enabled === false || !selections.length) return null;
    try {
        const tiers = tierInput();
        const { world } = compute(undefined, undefined, tiers);
        const fixes = mergeCorrections(world.npcs, selections, tiers.companions, automatic);
        if (await onFixRef({ op: 'mergeProfiles', fixes }) && getContext().chat === chat) {
            if (automatic) toastr.info('Merged ' + fixes.length + ' verified NPC pair(s). Undo in Codex → Correction history.', 'Momentum');
            return (isOn() ? latest : compute())?.world ?? null;
        }
    } catch (err) {
        toastr.warning(err.message, 'Momentum');
    }
    return null;
}

/** Lightweight summary of Codex entries & items awaiting review (unresolved names + verified alias merges). */
export function getCodexSummary() {
    if (getSettingsRef().enabled === false || !getContext().getCurrentChatId?.()) {
        return { hasEntries: false, reviewCount: 0, unresolvedCount: 0, verifiedMergeCount: 0, trackingEnabled: false };
    }
    const data = isOn() ? (latest ?? compute()) : compute();
    const world = data?.world;
    if (!world) {
        return { hasEntries: false, reviewCount: 0, unresolvedCount: 0, verifiedMergeCount: 0, trackingEnabled: isOn() };
    }
    const companions = tierInput().companions;
    const unresolvedCount = world.unresolved?.length ?? 0;
    const pairs = duplicatePairs(mergeEntries(world.npcs ?? [], companions), companions);
    const verifiedMergeCount = pairs.filter(p => p.auto).length;
    const hasEntries = Boolean(world.npcs?.length || world.locations?.length || world.news?.length || unresolvedCount);
    return {
        hasEntries,
        reviewCount: unresolvedCount + verifiedMergeCount,
        unresolvedCount,
        verifiedMergeCount,
        duplicateCount: pairs.length,
        trackingEnabled: isOn(),
    };
}

let trackingOptionsHandler = null;
export function setTrackingOptionsHandler(fn) {
    trackingOptionsHandler = typeof fn === 'function' ? fn : null;
}

export function showCodex({ onTrackingOptions = trackingOptionsHandler } = {}) {
    if (getSettingsRef().enabled === false || !getContext().getCurrentChatId?.()) {
        toastr.info('Open a character chat and enable Momentum Companion to view its Codex.', 'Momentum');
        return;
    }
    if (isOn()) refreshWorld();
    const chat = getContext().chat;
    const chatId = getContext().getCurrentChatId?.();
    let saving = false;
    const current = () => getContext().chat === chat && getContext().getCurrentChatId?.() === chatId && getSettingsRef().enabled !== false;
    const readActiveWorld = () => (isOn() ? (latest ?? compute()) : compute())?.world ?? null;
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
                if (!isOn()) throw new Error('Enable World Trackers first to send an AI tracker update.');
                const match = staleReports(chat).find(r => r.index === input.index && r.message === input.message &&
                    r.key === input.key && r.report === input.report);
                if (!match || !trackerText(chat, match.index)) throw new Error('This reply changed or has no story text. Scan again.');
                if (!await runUpdate(match.index, true)) throw new Error('Could not replace the update. Check the tracker status.');
                return current() && readActiveWorld();
            } else if (action !== 'rebuild') throw new Error('Unknown Codex action.');
            if (changes?.size) await saveTimeline(context, changes);
            if (!current()) return null;
            replayCache.current = null;
            sheetCache = new WeakMap();
            onIdentityUpdate?.(true);
            refreshWorld();
            return readActiveWorld();
        } catch (error) {
            toastr.warning(error.message, 'Momentum');
            return null;
        } finally {
            saving = false;
        }
    };
    const initialWorld = readActiveWorld();
    if (initialWorld) openCodex(initialWorld, {
        onPin: (npc, tier) => {
            if (!current() || saving) return null;
            pinNpc(npc, tier);
            return readActiveWorld();
        },
        getPins: chatPins,
        getCompanions: () => tierInput().companions,
        trackingEnabled: () => isOn(),
        onTrackingOptions: onTrackingOptions ? async () => {
            await onTrackingOptions();
            return current() ? readActiveWorld() : null;
        } : null,
        onUpdateNow: async () => {
            if (!current() || saving) return null;
            if (!isOn()) {
                if (onTrackingOptions) {
                    const res = await onTrackingOptions();
                    if (!res?.enabled || !current()) return current() ? readActiveWorld() : null;
                } else {
                    toastr.info('Enable World Trackers first to scan scenes with the tracker AI.', 'Momentum');
                    return null;
                }
            }
            const ok = await updateWorldNow();
            return ok && current() ? readActiveWorld() : null;
        },
        onMerge: onFixRef && (async pairs => {
            if (!current() || saving) return null;
            saving = true;
            try { return await mergeNpcs(chat, pairs); }
            finally { saving = false; }
        }),
        autoMerge: () => isAutoMergeEnabled(),
        setAutoMerge: enabled => current() && !saving && setMergeOption('momentum_auto_merge', Boolean(enabled)),
        mergeProfiles: getConnectionProfiles,
        mergeProfile: () => resolveAutoMergeProfile(),
        mergeProfileOverride: () => {
            const meta = getContext().chatMetadata;
            return meta && Object.hasOwn(meta, 'momentum_merge_profile') ? (meta.momentum_merge_profile || '') : 'auto';
        },
        setMergeProfile: id => current() && !saving &&
            (id === 'auto'
                ? setMergeOption('momentum_merge_profile', undefined)
                : (!id || getConnectionProfiles().some(p => p.id === id)) && setMergeOption('momentum_merge_profile', id)),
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
            const activeWorld = readActiveWorld();
            const entry = activeWorld?.[fix.kind]?.find(e => (e.name === fix.from || e.publicName === fix.from) && (!fix.id || e.id === fix.id));
            if (fix.action === 'resolve') {
                if (!current() || saving || !compute().world.unresolved?.some(r => r.id === fix.observation)
                    || (fix.choice === 'assign' && (!entry || entry.id !== fix.id))
                    || (fix.choice === 'create' && profile(activeWorld?.npcs ?? [], fix.from))) {
                    throw new Error('Observation or profile changed. Reopen the Codex.');
                }
                saving = true;
                try {
                    return await onFixRef(fix) && current() ? readActiveWorld() : null;
                } finally { saving = false; }
            }
            if (!current() || saving || !entry || entry.id !== fix.id) {
                toastr.warning('The chat changed. Reopen the Codex before editing.', 'Momentum');
                return null;
            }
            if (fix.fields?.lifeState === 'deceased' && tierInput().companions.some(name => profile(activeWorld?.npcs ?? [], name) === entry)) {
                toastr.warning('Remove this companion from the active party before marking them deceased.', 'Momentum');
                return null;
            }
            saving = true;
            try {
                if (fix.op === 'rename') {
                    const keep = mergeEntries(activeWorld?.npcs ?? [], tierInput().companions).find(n => identityKey(n.name) === identityKey(fix.to));
                    if (keep && keep.id !== entry.id) return await mergeNpcs(chat, [{ drop: entry, keep, take: fix.take }]);
                }
                const saved = await onFixRef(fix);
                return saved && getContext().chat === chat ? readActiveWorld() : null;
            } finally {
                saving = false;
            }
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
    const summary = getCodexSummary();
    renderWorldBar(latest?.world, {
        show: settings.showBar !== false,
        inCombat: isInCombat(),
        spotted: getSpottedEncounter?.(latest?.world?.scene),
        status: status.kind === 'idle' ? { kind: 'idle', text: idleText } : status,
        open: Boolean(settings.barOpen),
        reviewCount: summary.reviewCount,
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

/** Only the final answer can establish facts. Keep reasoning for diagnostics. */
function readReply({ content, reasoning }) {
    const fromContent = readTrackerReply(content);
    if (fromContent.update) return fromContent;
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
            const selection = { ...worldSettings() };
            const mergeProfile = resolveAutoMergeProfile(context);
            const reply = await requestTrackers(buildTrackerRequest(world, recent, tiers.companions, selection));
            const now = getContext();
            if (!isOn() || now.getCurrentChatId?.() !== chatId || now.chat !== chat || chat[index] !== message ||
                message.mes !== textBefore || message.swipe_id !== swipeBefore || requestKey(now, index) !== version) {
                setStatus('idle');
                return false;
            }
            lastReply = reply;
            const { update: rawUpdate, truncated } = readReply(reply);
            // A paused section of an existing report survives a manual refresh.
            const currentSettings = worldSettings();
            for (const key of ['trackProfiles', 'trackAlife', 'trackNews']) {
                if (currentSettings[key] === false) selection[key] = false;
            }
            const update = selectReport(rawUpdate, selection, storedUpdate(message));
            if (repair && truncated) throw new Error('Incomplete replacement. The previous update was kept.');
            if (truncated) console.info('[Momentum Companion] The tracker reply was cut off; kept what was complete.');
            const previous = storedUpdate(message) ?? message.extra?.momentum_world?.update;
            await saveTimeline(now, new Map([[index, { momentum_world: { ...makeStored(message, update), prefix } }]]));
            if (getContext().chat?.[index] === message && [previous, update].some(u => u?.scene || u?.identities?.length || u?.npcs?.length)) {
                onIdentityUpdate?.();
            }
            // Only run on a fresh tracker result at the live tip, never on
            // replay, opening the Codex, switching chats or undoing a fix.
            const live = getContext();
            const local = isAutoMergeEnabled(live);
            const activeMergeProfile = resolveAutoMergeProfile(live) === mergeProfile ? mergeProfile : '';
            if ((local || activeMergeProfile) && !repair && live.chat === chat && live.getCurrentChatId?.() === chatId && live.chat.at(-1) === message &&
                message.swipe_id === swipeBefore && message.mes === textBefore &&
                selection.trackProfiles !== false && isOn() && !isInCombat() && !staleReports(chat).length) {
                if (local) {
                    const current = tierInput();
                    const { world: updated } = compute(undefined, undefined, current);
                    const verified = duplicatePairs(updated.npcs, current.companions).filter(pair => pair.auto);
                    if (verified.length) await mergeNpcs(chat, verified, true);
                }
                if (activeMergeProfile && !truncated) {
                    try {
                        await reviewDuplicate(chat, chatId, message, activeMergeProfile);
                    } catch {
                        // The tracker report has already been saved successfully.
                        if (getContext().chat === chat && resolveAutoMergeProfile(getContext()) === activeMergeProfile) {
                            toastr.warning('AI duplicate review failed. Reselect the connection profile in Merge duplicates to retry on the next update.', 'Momentum');
                        }
                    }
                }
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
        const next = queuedReply;
        queuedReply = null;
        refreshWorld();
        if (next) tryAutoUpdate(next);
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

// Keep only the newest eligible story reply while a request is in flight.
// Recheck the live chat, swipe and frequency after the previous save.
function tryAutoUpdate(candidate) {
    if (!isOn() || isInCombat()) return false;
    const context = getContext();
    const { chat, chatId, index, message, text, swipe } = candidate;
    if (context.chat !== chat || context.getCurrentChatId?.() !== chatId || chat[index] !== message ||
        message.mes !== text || message.swipe_id !== swipe || storedUpdate(message)) return false;
    // The next player command may already have arrived.
    for (let i = index + 1; i < chat.length; i++) {
        if (!chat[i]?.is_user && !isSystemMessage(chat[i])) return false;
    }
    const frequency = Math.max(0, Number(worldSettings().frequency) || 0);
    if (!frequency || !trackerText(chat, index)) return false;
    if (pending) {
        queuedReply = candidate;
        return true;
    }
    if (frequency > 1) {
        const { repliesSince, lastTracked } = compute(index);
        if (repliesSince < frequency && lastTracked >= 0) return false;
    }
    runUpdate(index);
    return true;
}

async function tryInlineAutoMerge(candidate) {
    if (pending || !onFixRef || getSettingsRef().enabled === false || isInCombat() || worldSettings().readSheets === false) return;
    const ctx = getContext();
    const { chat, chatId, index, message, text, swipe } = candidate;
    if (!isAutoMergeEnabled(ctx) || ctx.chat !== chat || ctx.getCurrentChatId?.() !== chatId ||
        chat.at(-1) !== message || chat[index] !== message || message.mes !== text || message.swipe_id !== swipe ||
        storedUpdate(message) || staleReports(chat).length) return;
    const current = tierInput();
    const { world: updated } = compute(undefined, undefined, current);
    const verified = duplicatePairs(updated.npcs, current.companions).filter(pair => pair.auto);
    if (verified.length) await mergeNpcs(chat, verified, true);
}

export function onWorldMessageReceived(messageId, type) {
    if (getSettingsRef().enabled === false || type === 'first_message') return;
    const context = getContext();
    const chat = context.chat;
    const index = Number(messageId);
    const message = chat?.[index];
    if (!message || message.is_user || isSystemMessage(message)) return;
    const candidate = { chat, chatId: context.getCurrentChatId?.(), index, message, text: message.mes, swipe: message.swipe_id };
    setTimeout(() => {
        if (!tryAutoUpdate(candidate)) {
            tryInlineAutoMerge(candidate).catch(err => console.warn('[Momentum Companion] Inline auto-merge failed.', err));
        }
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
            const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(true), MAX_WAIT_MS); });
            while (pending && getContext().chat === chat) {
                if (await Promise.race([pending.then(() => false), timeout])) break;
            }
        } finally {
            clearTimeout(timer);
        }
    }
    if (!isOn() || getContext().chat !== chat || worldSettings().injectPrompt === false) return;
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
    const place = placeProfile(world.locations, scene.location, scene.region);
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
            if (what === 'codex') {
                showCodex();
                return '';
            }
            if (!isOn()) {
                toastr.warning('Turn on World Trackers in Extensions → Momentum Companion first.');
                return '';
            }
            if (what === 'state') return getWorldStatePrompt();
            await updateWorldNow();
            return '';
        },
    }));
}

export function initWorld(getSettings, { inCombat, spottedEncounter, npcInfo: readNpcInfo, onFix, onIdentity } = {}) {
    getSettingsRef = getSettings;
    // 1.2.0 allowed 1500 tokens, too little for thinking models: move that default up once.
    const world = getSettings().world;
    if (world && world.tokenDefaults !== 2) {
        if (Number(world.maxTokens) === 1500) world.maxTokens = WORLD_DEFAULTS.maxTokens;
        world.tokenDefaults = 2;
        getContext().saveSettingsDebounced();
    }
    isInCombat = inCombat;
    getSpottedEncounter = spottedEncounter ?? null;
    if (readNpcInfo) npcInfo = readNpcInfo;
    onFixRef = onFix ?? null;
    onIdentityUpdate = onIdentity ?? null;
    try {
        registerCommand();
    } catch (error) {
        console.error('[Momentum Companion] Could not register /momentum-world.', error);
    }
}
