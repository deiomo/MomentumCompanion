// Random encounters rolled in code instead of by the AI: the chance, the rest after a fight,
// the number of foes and an optional theme and gender are picked here, and the AI is only
// told to start a fight when the roll hits. Pure (no SillyTavern imports), so it's tested.

/** The presets' old frequency prompts, as modes. `cooldown` counts story replies after a fight. */
export const ENCOUNTER_MODES = {
    normal: { chance: 30, anywhere: false, cooldown: 2, interrupt: false },
    anywhere: { chance: 30, anywhere: true, cooldown: 1, interrupt: true },
    chaos: { chance: 50, anywhere: false, cooldown: 0, interrupt: false },
};

export const ENCOUNTER_DEFAULTS = {
    mode: 'normal', // off | normal | anywhere | chaos | custom
    chance: 30,
    anywhere: false,
    cooldown: 2,
    themes: 'Bandits\nWildlife\nRivals\nPatrols',
    pickGender: false,
};

/** Foe counts, weighted like the presets' old {{random}} lists (8 : 4 : 3 : 1). */
export const FOE_COUNTS = [
    { text: '1 enemy', weight: 8 },
    { text: '2 enemies', weight: 4 },
    { text: '3 enemies', weight: 3 },
    { text: 'a horde (5+ foes fought as one enemy, "size":"horde")', weight: 1 },
];

/** How many replies the AI may hold a rolled encounter (for a scene it shouldn't break). */
export const HOLD_REPLIES = 2;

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
 */
export function resolveEncounterRules(settings) {
    const s = { ...ENCOUNTER_DEFAULTS, ...(settings ?? {}) };
    if (s.mode === 'off') return null;
    const base =
        s.mode === 'custom'
            ? {
                  chance: clampInt(s.chance, 0, 100, ENCOUNTER_DEFAULTS.chance),
                  anywhere: Boolean(s.anywhere),
                  cooldown: clampInt(s.cooldown, 0, 50, ENCOUNTER_DEFAULTS.cooldown),
                  interrupt: Boolean(s.anywhere),
              }
            : (ENCOUNTER_MODES[s.mode] ?? ENCOUNTER_MODES[ENCOUNTER_DEFAULTS.mode]);
    return { ...base, themes: parseWeightedList(s.themes), pickGender: Boolean(s.pickGender), female: 50 };
}

/** One d100 roll and, on a hit, what the encounter is. */
export function rollEncounter(rules, rng) {
    const roll = 1 + Math.floor(rng() * 100);
    const result = { roll, hit: roll <= rules.chance };
    if (!result.hit) return result;
    result.foes = pickWeighted(FOE_COUNTS, rng);
    const female = (rules.female ?? 50) / 100;
    result.gender = rules.pickGender ? (rng() < female ? 'female' : 'male') : null;
    result.theme = rules.themes.length ? pickWeighted(rules.themes, rng) : null;
    return result;
}

/**
 * The engine block's line for a rolled encounter, or '' when there is none or the place
 * is known to be safe in a dangerous-places-only mode.
 * @param {object|null} pending state.encounter.pending
 * @param {'Safe'|'Dangerous'|string|null} zone from World Trackers, when they run
 */
export function encounterLines(pending, zone = null) {
    if (!pending) return [];
    const safe = /safe/i.test(zone ?? '');
    const dangerous = /danger/i.test(zone ?? '');
    if (!pending.anywhere && safe) return [];
    const details = [
        pending.gender ? `the foe is ${pending.gender}` : '',
        pending.theme ? `adapt "${pending.theme}" to a local equivalent consistent with this world` : '',
    ].filter(Boolean);
    const lines = [
        `RANDOM ENCOUNTER: start a NORMAL BATTLE in this reply with ${pending.foes}${details.length ? `; ${details.join('; ')}` : ''}. fit foes to the scene. write \`RPG_ENCOUNTER\`, \`RPG_ENV\` and \`RPG_OPTIONS\`.`,
        'when the player starts a fight, skip this roll. mark any replacement fight with `"random": false` in `RPG_ENCOUNTER`.',
    ];
    if (!pending.anywhere && !dangerous) {
        lines.push(
            'Only start this encounter where the scene supports a credible threat of attack. Public places and travel can be safe. If unsure, skip the roll.',
        );
    }
    if (pending.interrupt) lines.push('this encounter may interrupt conversations and emotional scenes.');
    else if ((pending.waited ?? 0) >= HOLD_REPLIES - 1) lines.push('Last chance for this roll. Skip it if the scene no longer qualifies.');
    else lines.push('when a major emotional scene or conversation is underway, you may delay one reply.');
    return lines;
}

/** The encounter instructions as one text (empty when the AI is told nothing). */
export function encounterLine(pending, zone = null) {
    return encounterLines(pending, zone).join(' ');
}

/** Per-chat choices (saved in the chat's metadata) that win over the extension settings. */
export const CHAT_ENCOUNTER_CHOICES = ['default', 'off', 'normal', 'anywhere', 'chaos'];

/** Cleans a chat's saved choices; anything unknown counts as "default" (use the settings). */
export function chatChoices(saved) {
    const pick = (value, list) => (list.includes(value) ? value : 'default');
    return {
        encounters: pick(saved?.encounters, CHAT_ENCOUNTER_CHOICES),
    };
}

/**
 */
export function chatEncounterSettings(encounters, saved) {
    const choice = chatChoices(saved);
    return {
        encounters:
            choice.encounters === 'default'
                ? { ...ENCOUNTER_DEFAULTS, ...(encounters ?? {}) }
                : { ...ENCOUNTER_DEFAULTS, ...(encounters ?? {}), mode: choice.encounters },
        overridden: choice.encounters !== 'default',
    };
}
