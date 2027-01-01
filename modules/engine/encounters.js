// Random encounters rolled in code instead of by the AI: the chance, the rest after a fight,
// the number of foes and an optional theme and gender are picked here, and the AI is only
// told to start a fight when the roll hits. Pure (no SillyTavern imports), so it's tested.

import { NSFW_THEMES, migrateNsfwOff } from './nsfwThemes.js';
import { MASTER_CONFIG, deepClone, onMasterConfigChange } from '../masterConfig.js';
import {
    MAX_COMPANIONS,
    clampMaxCompanions,
    hordeThresholdForCompanions,
    maxEnemiesForCompanions,
    normalizeSceneActivity,
    normalizeSceneCaptive,
} from './rules.js';

/** The presets' old frequency prompts, as modes. `cooldown` counts story replies after a fight. */
export const ENCOUNTER_MODES = {
    normal: { chance: 30, anywhere: false, cooldown: 5, interrupt: false },
    anywhere: { chance: 30, anywhere: true, cooldown: 1, interrupt: true },
    chaos: { chance: 50, anywhere: false, cooldown: 0, interrupt: false },
};

// Opening method is independent of roll frequency, scene gates and cooldowns.
export const ENCOUNTER_METHODS = Object.freeze({
    mixed: 'Mixed',
    field: 'On-Field Only',
    classic: 'Classic Sudden Only',
});

export function encounterMethod(value) {
    return typeof value === 'string' && Object.hasOwn(ENCOUNTER_METHODS, value) ? value : 'mixed';
}

export const ENCOUNTER_DEFAULTS = {
    method: 'mixed',
    mode: 'normal', // off | normal | anywhere | chaos | custom
    chance: 30,
    conversationChance: 10,
    anywhere: false,
    cooldown: 5,
    themes: '',
    pickGender: false,
};

/** NSFW battles: the built-in themes (minus the unticked ones), your own, and the gender mix. */
export const NSFW_DEFAULTS = {
    enabled: false,
    female: 50, // % of random encounters with a female foe
    off: [], // built-in themes left out
    mine: '', // your own themes, one per line
};

/** The themes NSFW battles roll from: built-ins still ticked, then your own. */
export function nsfwThemeList(nsfw) {
    const off = new Set(migrateNsfwOff(nsfw?.off));
    return [...NSFW_THEMES.filter((theme) => !off.has(theme.text)), ...parseWeightedList(nsfw?.mine)];
}

let foeCountWeights = [8, 4, 3, 2, 1];

/**
 * Builds the weighted random-encounter foe count table for a given companion limit:
 * 3 companions (default) → 1..4 enemies + 5+ horde; 4 companions → 1..5 enemies + 6+ horde, etc.
 */
export function foeCountsForCompanions(maxCompanions = MAX_COMPANIONS) {
    const maxEnemies = maxEnemiesForCompanions(maxCompanions);
    const hordeMin = hordeThresholdForCompanions(maxCompanions);
    const baseWeights = [0, foeCountWeights[0] ?? 8, foeCountWeights[1] ?? 4, foeCountWeights[2] ?? 3, foeCountWeights[3] ?? 2];
    const counts = [];
    for (let n = 1; n <= maxEnemies; n++) {
        counts.push({
            text: n === 1 ? '1 enemy' : `${n} enemies`,
            weight: baseWeights[n] ?? 1,
        });
    }
    counts.push({
        text: `a horde (${hordeMin}+ foes fought as one enemy, "size":"horde")`,
        weight: foeCountWeights[4] ?? 1,
    });
    return counts;
}

/** Default foe counts for the standard 3-companion limit (1..4 enemies + 5+ horde). */
export const FOE_COUNTS = foeCountsForCompanions(MAX_COMPANIONS);

/** Default SFW encounter angles rolled in code so small models vary fight openings automatically. */
export const ENCOUNTER_FLAVORS = [
    { text: 'hostile threat or ambush', weight: 5 },
    { text: 'rival or duel challenge', weight: 3 },
    { text: 'competitive or rowdy brawl', weight: 2 },
    { text: 'petty or absurd provocation', weight: 2 },
];

/** Natural level-tier distribution for random encounters so wild threats aren't always locked to exact PC LV. */
export const RANDOM_ENCOUNTER_TIERS = [
    { text: 'peer', weight: 55 },
    { text: 'rookie', weight: 15 },
    { text: 'seasoned', weight: 20 },
    { text: 'veteran', weight: 10 },
];

/** Chance that a non-ambush solo ("1 enemy") random encounter spawns as a wandering MINI-BOSS elite/monster. */
export let SOLO_MINIBOSS_CHANCE = 0.12;
/** Enemy surprise chance on Mixed and Classic rolls, when automatic ambushes are enabled. */
export let ON_FIELD_AMBUSH_CHANCE = 0.1;
/** Random turn range an On-Field Encounter roams/lurks nearby before moving on (2–4 turns). */
export let ON_FIELD_MIN_TURNS = 2;
export let ON_FIELD_MAX_TURNS = 4;

const RANDOM_TIER_NOTES = {
    rookie: 'threat tier is "rookie" (-1 LV lesser/green foe — add `"tier":"rookie"`)',
    seasoned: 'threat tier is "seasoned" (+1 LV tougher foe — add `"tier":"seasoned"`)',
    veteran: 'threat tier is "veteran" (+2 LV hardened threat — add `"tier":"veteran"`)',
};

/** How many replies the AI may hold a rolled encounter (for a scene it shouldn't break). */
export let HOLD_REPLIES = 2;

function syncEncountersFromMasterConfig(cfg = MASTER_CONFIG) {
    const enc = cfg?.balance?.encounters ?? {};
    const defEnc = cfg?.defaults?.encounters;
    const defNsfw = cfg?.defaults?.nsfw;
    const fl = cfg?.prompts?.flavor ?? {};

    if (enc.modes) Object.assign(ENCOUNTER_MODES, deepClone(enc.modes));
    if (defEnc) Object.assign(ENCOUNTER_DEFAULTS, deepClone(defEnc));
    if (defNsfw) Object.assign(NSFW_DEFAULTS, deepClone(defNsfw));
    if (Array.isArray(enc.foeCountWeights) && enc.foeCountWeights.length >= 5) {
        foeCountWeights = enc.foeCountWeights.map((w) => Math.max(0, Number(w) || 0));
    }
    const rebuilt = foeCountsForCompanions(MAX_COMPANIONS);
    FOE_COUNTS.splice(0, FOE_COUNTS.length, ...rebuilt);

    if (Array.isArray(fl.encounterFlavors) && fl.encounterFlavors.length > 0) {
        ENCOUNTER_FLAVORS.splice(
            0,
            ENCOUNTER_FLAVORS.length,
            ...fl.encounterFlavors
                .filter((f) => f && typeof f.text === 'string' && f.text.trim())
                .map((f) => ({ text: f.text.trim(), weight: Math.max(0, Number(f.weight) || 1) })),
        );
    }
    if (enc.tierWeights) {
        RANDOM_ENCOUNTER_TIERS.splice(
            0,
            RANDOM_ENCOUNTER_TIERS.length,
            { text: 'peer', weight: Math.max(0, Number(enc.tierWeights.peer ?? 55)) },
            { text: 'rookie', weight: Math.max(0, Number(enc.tierWeights.rookie ?? 15)) },
            { text: 'seasoned', weight: Math.max(0, Number(enc.tierWeights.seasoned ?? 20)) },
            { text: 'veteran', weight: Math.max(0, Number(enc.tierWeights.veteran ?? 10)) },
        );
    }
    if (Number.isFinite(enc.soloMinibossChance)) SOLO_MINIBOSS_CHANCE = enc.soloMinibossChance;
    if (Number.isFinite(enc.onFieldAmbushChance)) ON_FIELD_AMBUSH_CHANCE = enc.onFieldAmbushChance;
    if (Number.isFinite(enc.onFieldMinTurns)) ON_FIELD_MIN_TURNS = Math.max(1, Math.trunc(enc.onFieldMinTurns));
    if (Number.isFinite(enc.onFieldMaxTurns)) ON_FIELD_MAX_TURNS = Math.max(ON_FIELD_MIN_TURNS, Math.trunc(enc.onFieldMaxTurns));
    if (Number.isFinite(enc.holdReplies)) HOLD_REPLIES = Math.max(0, Math.trunc(enc.holdReplies));
}
syncEncountersFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncEncountersFromMasterConfig);

const clampInt = (value, min, max, fallback) => {
    const number = Math.round(Number(value));
    return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

/**
 * "one per line", with an optional weight at the end: "Vanilla x25". Blank lines and lines
 * starting with # are skipped.
 * @returns {{text: string, weight: number}[]}
 */
export function parseWeightedList(text) {
    const out = [];
    for (const raw of (typeof text === 'string' ? text : '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const match = line.match(/^(.*?)\s+[x×]\s*(\d+)$/i);
        const item = (match ? match[1] : line)
            .replace(/[\r\n<>]+/g, ' ')
            .trim()
            .slice(0, 120);
        // "x0" switches a line off without deleting it.
        if (!item || (match && Number(match[2]) === 0)) continue;
        out.push({ text: item, weight: match ? clampInt(match[2], 1, 1000, 1) : 1 });
    }
    return out;
}

export function pickWeighted(list, rng) {
    const total = list.reduce((sum, entry) => sum + entry.weight, 0);
    if (!total) return null;
    let point = rng() * total;
    for (const entry of list) {
        point -= entry.weight;
        if (point < 0) return entry.text;
    }
    return list[list.length - 1].text;
}

/**
 * Settings → the rules replayChat uses, or null when random encounters are off.
 * @param {object} [settings] the engine's `encounters` settings
 * @param {object} [nsfw] the engine's `nsfw` settings: when on, its themes and gender mix
 *   replace the general ones
 * @param {{maxCompanions?: number, ambushes?: boolean}} [extra]
 */
export function resolveEncounterRules(settings, nsfw = null, { maxCompanions = null, ambushes = null } = {}) {
    const s = { ...ENCOUNTER_DEFAULTS, ...(settings ?? {}) };
    if (s.mode === 'off') return null;
    const rawCap = maxCompanions ?? settings?.maxCompanions ?? null;
    const capPart = rawCap !== null && rawCap !== undefined ? { maxCompanions: clampMaxCompanions(rawCap) } : {};
    const rawAmb = ambushes ?? settings?.ambushes;
    const ambPart = typeof rawAmb === 'boolean' ? { ambushes: rawAmb } : {};
    const resolvedMode = s.mode === 'custom' ? 'custom' : Object.hasOwn(ENCOUNTER_MODES, s.mode) ? s.mode : ENCOUNTER_DEFAULTS.mode;
    const base =
        resolvedMode === 'custom'
            ? {
                  mode: 'custom',
                  chance: clampInt(s.chance, 0, 100, ENCOUNTER_DEFAULTS.chance),
                  anywhere: Boolean(s.anywhere),
                  cooldown: clampInt(s.cooldown, 0, 50, ENCOUNTER_DEFAULTS.cooldown),
                  interrupt: Boolean(s.anywhere),
              }
            : { mode: resolvedMode, ...ENCOUNTER_MODES[resolvedMode] };
    base.conversationChance = clampInt(s.conversationChance, 0, 100, ENCOUNTER_DEFAULTS.conversationChance);
    base.method = encounterMethod(s.method);
    if (nsfw?.enabled) {
        const female = clampInt(nsfw.female, 0, 100, NSFW_DEFAULTS.female);
        return { ...base, themes: nsfwThemeList(nsfw), pickGender: true, female, ...capPart, ...ambPart };
    }
    return { ...base, themes: parseWeightedList(s.themes), pickGender: Boolean(s.pickGender), female: 50, ...capPart, ...ambPart };
}

function resolveConversationChance(rules) {
    return clampInt(rules?.conversationChance, 0, 100, ENCOUNTER_DEFAULTS.conversationChance);
}

function effectiveEncounterChance(rules, scene = null) {
    if (!rules) return 0;
    const baseChance = clampInt(rules.chance, 0, 100, 0);
    if (!scene || typeof scene !== 'object') return baseChance;
    const isAnywhere = Boolean(rules.anywhere);
    const captive = normalizeSceneCaptive(scene.captive ?? scene.freedom) === true;
    if (captive) return isAnywhere && rules.captiveAnywhere !== false ? baseChance : 0;
    if (isAnywhere) return baseChance;
    const activity = normalizeSceneActivity(scene.activity) || 'Exploring';
    if (activity === 'Conversation') return resolveConversationChance(rules);
    const isFrequent =
        rules.mode === 'chaos' ||
        Boolean(rules.interrupt) ||
        (!rules.mode && ((rules.cooldown ?? 5) === 0 || (rules.chance ?? 30) >= 45));
    if (activity === 'Resting') return Math.round(baseChance * (isFrequent ? 0.5 : 0.25));
    return baseChance;
}

/**
 * Random-encounter probability multiplier for the current Scene State (`activity`, `captive`):
 * - Safe zone is NOT handled here: rolls still happen there and the encounter is held
 *   (encounterLines hides it) until the party steps somewhere dangerous, as before.
 * - Captive: 0 in Normal & Chaos/Frequent; 1 in Fight Anywhere (unless `rules.captiveAnywhere === false`)
 * - Exploring: 1.0 in all modes
 * - Conversation: `conversationChance / chance` (default 10% absolute chance; 1.0 in Fight Anywhere)
 * - Resting: 0.25 in Normal, 0.50 in Chaos/Frequent, 1.0 in Fight Anywhere
 */
export function sceneEncounterMultiplier(rules, scene = null) {
    if (!rules || (rules.chance ?? 0) <= 0) return 0;
    if (!scene || typeof scene !== 'object') return 1;
    const isAnywhere = Boolean(rules.anywhere);
    const captive = normalizeSceneCaptive(scene.captive ?? scene.freedom) === true;
    if (captive) {
        if (isAnywhere) return rules.captiveAnywhere === false ? 0 : 1;
        return 0;
    }
    if (isAnywhere) return 1;
    const activity = normalizeSceneActivity(scene.activity) || 'Exploring';
    if (activity === 'Conversation') return resolveConversationChance(rules) / rules.chance;
    const isFrequent =
        rules.mode === 'chaos' ||
        Boolean(rules.interrupt) ||
        (!rules.mode && ((rules.cooldown ?? 5) === 0 || (rules.chance ?? 30) >= 45));
    if (activity === 'Resting') return isFrequent ? 0.5 : 0.25;
    return 1;
}

/** One d100 roll and, on a hit, what the encounter is. */
export function rollEncounter(rules, rng, scene = null) {
    const roll = 1 + Math.floor(rng() * 100);
    const effectiveChance = effectiveEncounterChance(rules, scene);
    const result = { roll, hit: effectiveChance > 0 && roll <= effectiveChance };
    if (!result.hit) return result;
    const foeTable =
        rules?.maxCompanions !== undefined && rules?.maxCompanions !== null
            ? foeCountsForCompanions(rules.maxCompanions)
            : FOE_COUNTS;
    result.foes = pickWeighted(foeTable, rng);
    const female = (rules.female ?? 50) / 100;
    result.gender = rules.pickGender ? (rng() < female ? 'female' : 'male') : null;
    result.theme = rules.themes.length ? pickWeighted(rules.themes, rng) : null;
    // A Classic opening skips the sighting, but need not give enemies
    // initiative. Store only the outcome so later settings never reinterpret it.
    const ambushMult = Number.isFinite(rules?.ambushChanceMult) ? Math.max(0, rules.ambushChanceMult) : 1;
    const ambushChance = Math.min(0.75, ON_FIELD_AMBUSH_CHANCE * ambushMult);
    result.ambush = rules.method !== 'field' && rules.ambushes !== false && rng() < ambushChance;
    if (rules.method !== 'classic' && !result.ambush) {
        result.onField = true;
        const lurkBonus = Number.isFinite(rules?.lurkBonus) ? Math.max(0, Math.trunc(rules.lurkBonus)) : 0;
        result.lurkTurns =
            ON_FIELD_MIN_TURNS + Math.floor(rng() * (ON_FIELD_MAX_TURNS - ON_FIELD_MIN_TURNS + 1)) + lurkBonus;
    }
    if (!result.theme) result.flavor = pickWeighted(ENCOUNTER_FLAVORS, rng);
    const rolledTier = pickWeighted(RANDOM_ENCOUNTER_TIERS, rng);
    if (rolledTier && rolledTier !== 'peer') result.tier = rolledTier;
    if (result.foes === '1 enemy' && !result.ambush && rng() < SOLO_MINIBOSS_CHANCE) {
        result.cls = 'MINI-BOSS';
    }
    return result;
}

function unpackSceneContext(zoneOrScene, extraScene = null) {
    if (zoneOrScene && typeof zoneOrScene === 'object') {
        return {
            zone: zoneOrScene.zone ?? extraScene?.zone ?? null,
            activity: normalizeSceneActivity(zoneOrScene.activity ?? extraScene?.activity),
            captive: normalizeSceneCaptive(zoneOrScene.captive ?? zoneOrScene.freedom ?? extraScene?.captive) === true,
            pcLv: zoneOrScene.pcLv ?? extraScene?.pcLv ?? null,
        };
    }
    return {
        zone: zoneOrScene ?? extraScene?.zone ?? null,
        activity: normalizeSceneActivity(extraScene?.activity),
        captive: normalizeSceneCaptive(extraScene?.captive ?? extraScene?.freedom) === true,
        pcLv: extraScene?.pcLv ?? null,
    };
}

/**
 * The engine block's line for a rolled encounter, or '' when there is none or the scene
 * suppresses random encounters (Safe zone, Captive state, or Conversation when conversationChance is 0).
 * @param {object|null} pending state.encounter.pending
 * @param {'Safe'|'Dangerous'|string|object|null} zoneOrScene zone string or `{zone, activity, captive}`
 * @param {object|null} [extraScene] optional fallback scene object
 */
export function encounterLines(pending, zoneOrScene = null, extraScene = null) {
    if (!pending) return [];
    const ctx = unpackSceneContext(zoneOrScene, extraScene);
    const safe = /safe/i.test(ctx.zone ?? '');
    const dangerous = /danger/i.test(ctx.zone ?? '');
    if (!pending.anywhere && safe) return [];
    if (!pending.anywhere && ctx.captive) return [];
    const allowConversation =
        pending.anywhere ||
        pending.interrupt ||
        pending.spotted ||
        (pending.conversation !== undefined ? Boolean(pending.conversation) : ENCOUNTER_DEFAULTS.conversationChance > 0);
    if (!allowConversation && ctx.activity === 'Conversation') return [];
    const allowEscalation = ctx.pcLv === null || ctx.pcLv >= 2;
    const encClass = allowEscalation && pending.cls === 'MINI-BOSS' ? 'MINI-BOSS' : 'NORMAL BATTLE';
    const tierNote =
        allowEscalation && pending.tier && Object.hasOwn(RANDOM_TIER_NOTES, pending.tier)
            ? RANDOM_TIER_NOTES[pending.tier]
            : '';
    const details = [
        pending.gender ? `the foe is ${pending.gender}` : '',
        pending.theme ? `theme is "${pending.theme}" throughout` : pending.flavor ? `angle is "${pending.flavor}"` : '',
        tierNote,
        pending.ambush ? 'AMBUSH ("ambush":true — enemy strikes first!)' : '',
    ].filter(Boolean);

    if (pending.onField && !pending.ambush) {
        const turns = Math.max(1, pending.turnsLeft ?? pending.lurkTurns ?? 3);
        const turnWord = turns === 1 ? '1 turn' : `${turns} turns`;
        const classHint = encClass === 'MINI-BOSS' ? ' (`"class":"MINI-BOSS"`)' : '';
        const detailBit = details.length ? `; ${details.join('; ')}` : '';
        const lines = [];
        if (!pending.spotted) {
            lines.push(
                `RANDOM ENCOUNTER: ON-FIELD SPOTTED (${turnWord} until leaving): introduce ${pending.foes} (${encClass}${detailBit}) roaming, patrolling, or lurking nearby in the story prose WITHOUT opening battle yet (do NOT emit \`RPG_ENCOUNTER\` on this spotting reply unless pc is already attacking on sight) — let the party spot them first so the player can choose to ambush (\`"playerAmbush":true\`), confront or parley, sneak away (\`RPG_EVADE {}\`), or wait them out. Append \`RPG_SPOT {"foes":"short name of spotted threat"}\` after prose.`,
                'when the player starts a different fight instead, run that fight with `"random": false` in `RPG_ENCOUNTER`.',
            );
            if (pending.nemesis?.name) {
                lines.push(
                    `NEMESIS RETURN: feature returning rival "${pending.nemesis.name}" (previously ${pending.nemesis.outcome || 'defeated'}) adapted with a grudge or new counter-tactic.`,
                );
            }
            if (!pending.anywhere && !dangerous) {
                lines.push('fire in dangerous places (public areas, travel, wilderness); hold in homes, private rooms, and sanctuaries.');
            }
            if (pending.interrupt) lines.push('this encounter may interrupt conversations and emotional scenes.');
            else if ((pending.waited ?? 0) >= HOLD_REPLIES - 1) lines.push('already held for one scene. introduce them on the field now.');
            else lines.push('during a major emotional scene or conversation, you may delay one reply.');
            return lines;
        }
        const who = pending.label ? `"${pending.label}" (${pending.foes})` : pending.foes;
        if (turns > 1) {
            lines.push(
                `RANDOM ENCOUNTER: ON-FIELD LURKING (${turnWord} until leaving): ${who} (${encClass}${detailBit}) remain roaming nearby. If pc ambushes or strikes from stealth/cover, open ${encClass} with \`RPG_ENCOUNTER\`${classHint} + \`"playerAmbush":true\` (+ \`RPG_FIGHT\`/\`RPG_SHOOT\` for a direct strike or \`RPG_ITEM\` for a carried offensive item), \`RPG_ENV\`, and \`RPG_OPTIONS\`. If pc confronts them and hostilities start, fails stealth, or gets caught, open ${encClass} with \`RPG_ENCOUNTER\`${classHint} (add \`"ambush":true\` + opening \`RPG_ATTACK\` only if foes catch the party flat-footed), \`RPG_ENV\`, and \`RPG_OPTIONS\`. If pc slips completely past unseen OR talks/bribes/intimidates them into leaving without a fight, narrate it and emit \`RPG_EVADE {}\`. If pc stays hidden, observes, or waits in place without being seen, keep them lurking nearby in prose without starting combat.`,
            );
        } else {
            lines.push(
                `RANDOM ENCOUNTER: ON-FIELD FINAL TURN (1 turn until leaving): ${who} (${encClass}${detailBit}) are about to move on! If pc ambushes (\`"playerAmbush":true\`), attacks, provokes a fight, or blows stealth and gets caught on this turn, open ${encClass} via \`RPG_ENCOUNTER\`${classHint}, \`RPG_ENV\`, and \`RPG_OPTIONS\` now; otherwise, if pc stays hidden, sneaks past, talks them down, or waits them out, narrate them wandering off / leaving the area by the end of this reply (do NOT open combat — the encounter clears after this reply).`,
            );
        }
        lines.push('when the player starts a different fight instead, run that fight with `"random": false` in `RPG_ENCOUNTER`.');
        if (pending.nemesis?.name) {
            lines.push(
                `NEMESIS RETURN: feature returning rival "${pending.nemesis.name}" (previously ${pending.nemesis.outcome || 'defeated'}) adapted with a grudge or new counter-tactic.`,
            );
        }
        return lines;
    }

    const lines = [
        pending.ambush
            ? `RANDOM ENCOUNTER: open a ${encClass} in this reply with ${pending.foes}; ${details.join('; ')}. fit foes to the scene, write \`RPG_ENCOUNTER\` (with \`"ambush":true\`), \`RPG_ENV\`, and opening \`RPG_ATTACK\` tag(s) pausing right before impact so the party defends first.`
            : `RANDOM ENCOUNTER: open a ${encClass} in this reply with ${pending.foes}${details.length ? `; ${details.join('; ')}` : ''}. fit foes to the scene (hostile, playful, competitive, or absurd). write \`RPG_ENCOUNTER\`${encClass === 'MINI-BOSS' ? ' (`"class":"MINI-BOSS"`)' : ''}, \`RPG_ENV\` and \`RPG_OPTIONS\`.`,
        'when the player starts a fight instead, run that fight with `"random": false` in `RPG_ENCOUNTER`.',
    ];
    if (pending.nemesis?.name) {
        lines.push(
            `NEMESIS RETURN: feature returning rival "${pending.nemesis.name}" (previously ${pending.nemesis.outcome || 'defeated'}) adapted with a grudge or new counter-tactic.`,
        );
    }
    if (!pending.anywhere && !dangerous) {
        lines.push('fire in dangerous places (public areas, travel, wilderness); hold in homes, private rooms, and sanctuaries.');
    }
    if (pending.interrupt) lines.push('this encounter may interrupt conversations and emotional scenes.');
    else if ((pending.waited ?? 0) >= HOLD_REPLIES - 1) lines.push('already held for one scene. start it now.');
    else lines.push('during a major emotional scene or conversation, you may delay one reply.');
    return lines;
}

/** The encounter instructions as one text (empty when the AI is told nothing). */
export function encounterLine(pending, zoneOrScene = null, extraScene = null) {
    return encounterLines(pending, zoneOrScene, extraScene).join(' ');
}

/** Per-chat choices (saved in the chat's metadata) that win over the extension settings. */
export const CHAT_ENCOUNTER_CHOICES = ['default', 'off', 'normal', 'anywhere', 'chaos'];
const CHAT_METHOD_CHOICES = ['default', ...Object.keys(ENCOUNTER_METHODS)];
export const CHAT_NSFW_CHOICES = ['default', 'on', 'off'];
export const CHAT_BATTLE_LENGTH_CHOICES = [
    'default',
    'match',
    'short',
    'adaptive_short',
    'medium',
    'adaptive_medium',
    'long',
    'adaptive_long',
    'open',
];

export const CHAT_BATTLE_DENSITY_CHOICES = [
    'default',
    'match',
    'minimal',
    'light',
    'standard',
    'full',
    'dense',
    'adaptive',
    'none',
];

/** Cleans a chat's saved choices; anything unknown counts as "default" (use the settings). */
export function chatChoices(saved) {
    const pick = (value, list) => (list.includes(value) ? value : 'default');
    return {
        encounters: pick(saved?.encounters, CHAT_ENCOUNTER_CHOICES),
        encounterMethod: pick(saved?.encounterMethod, CHAT_METHOD_CHOICES),
        nsfw: pick(saved?.nsfw, CHAT_NSFW_CHOICES),
        battleLength: pick(saved?.battleLength, CHAT_BATTLE_LENGTH_CHOICES),
        battleDensity: pick(saved?.battleDensity, CHAT_BATTLE_DENSITY_CHOICES),
    };
}

/**
 * The encounter, NSFW, and battle prose length/density settings this chat uses: the extension's, with the chat's choices on top.
 * @returns {{encounters: object, nsfw: object, battleLength: string, battleDensity: string, overridden: boolean}}
 */
export function chatEncounterSettings(
    encounters,
    nsfw,
    saved,
    { battleLength = 'match', battleDensity = 'match' } = {},
) {
    if (
        saved === undefined &&
        nsfw &&
        !('female' in nsfw) &&
        ('encounters' in nsfw || 'encounterMethod' in nsfw || 'nsfw' in nsfw || 'battleLength' in nsfw || 'battleDensity' in nsfw)
    ) {
        saved = nsfw;
        nsfw = null;
    }
    const choice = chatChoices(saved);
    const baseLength =
        CHAT_BATTLE_LENGTH_CHOICES.includes(battleLength) && battleLength !== 'default' ? battleLength : 'match';
    const baseDensity =
        CHAT_BATTLE_DENSITY_CHOICES.includes(battleDensity) && battleDensity !== 'default' ? battleDensity : 'match';
    return {
        encounters: {
            ...ENCOUNTER_DEFAULTS,
            ...encounters,
            ...(choice.encounters !== 'default' ? { mode: choice.encounters } : {}),
            method: choice.encounterMethod === 'default' ? encounterMethod(encounters?.method) : choice.encounterMethod,
        },
        nsfw:
            choice.nsfw === 'default'
                ? { ...NSFW_DEFAULTS, ...(nsfw ?? {}) }
                : { ...NSFW_DEFAULTS, ...(nsfw ?? {}), enabled: choice.nsfw === 'on' },
        battleLength: choice.battleLength === 'default' ? baseLength : choice.battleLength,
        battleDensity: choice.battleDensity === 'default' ? baseDensity : choice.battleDensity,
        overridden:
            choice.encounters !== 'default' ||
            choice.encounterMethod !== 'default' ||
            choice.nsfw !== 'default' ||
            choice.battleLength !== 'default' ||
            choice.battleDensity !== 'default',
    };
}
