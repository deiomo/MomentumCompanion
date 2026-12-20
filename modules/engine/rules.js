// Fixed Momentum numbers. The AI picks verdicts; these tables turn them into results.

export const BATTLE_CLASSES = ['NORMAL BATTLE', 'MINI-BOSS', 'BOSS', 'CLIMAX BATTLE'];

export const MAX_COMPANIONS = 3;
export const HP_PER_LV = 4;
export const DEFAULT_PC_MAX_HP = 20;
// No default currency: the AI names it with RPG_SETUP in the first reply, or you set one.
export const DEFAULT_CURRENCY = '';

/** "5 G", or "5 money" while no currency has been named. */
export function money(amount, currency) {
    return `${amount} ${currency || 'money'}`;
}

/**
 * How much enemies grow per LV above 1, by class: max HP and attack damage.
 * Bosses grow faster so they stay dangerous for a high-LV PC.
 */
export const ENEMY_GROWTH_PER_LV = {
    'NORMAL BATTLE': { hp: 0.1, attack: 0 },
    'MINI-BOSS': { hp: 0.15, attack: 0.03 },
    BOSS: { hp: 0.2, attack: 0.05 },
    'CLIMAX BATTLE': { hp: 0.2, attack: 0.05 },
};

/** Enemy max HP range at LV 1, scaled up by the party's LV. */
export const ENEMY_HP = {
    'NORMAL BATTLE': [10, 20],
    'MINI-BOSS': [30, 45],
    BOSS: [90, 135],
    'CLIMAX BATTLE': [120, 165],
};

export const ENEMY_SIZE = { weak: 0.6, normal: 1, strong: 1.4, horde: 2 };

/** Share of the target's max HP before LV bonuses that one enemy attack deals on a full hit. */
export const ATTACK_POWER = {
    'NORMAL BATTLE': 0.2,
    'MINI-BOSS': 0.3,
    BOSS: 0.5,
    'CLIMAX BATTLE': 0.5,
};

export const REWARD_MULTIPLIER = {
    'NORMAL BATTLE': 1,
    'MINI-BOSS': 2,
    BOSS: 3,
    'CLIMAX BATTLE': 3,
};

/** Chance (on 1d100) that a victory drops an item, by class. */
export const ITEM_DROP_CHANCE = {
    'NORMAL BATTLE': 30,
    'MINI-BOSS': 60,
    BOSS: 100,
    'CLIMAX BATTLE': 100,
};

/** A healing item from the story heals at most this share of the PC's max HP (at least MIN_ITEM_HEAL_CAP). */
export const ITEM_HEAL_CAP = 0.5;
export const MIN_ITEM_HEAL_CAP = 4;

/** FIGHT damage is (1d6 + attack) times this. */
export const FIGHT_VERDICTS = { miss: 0, glancing: 0.5, hit: 1, critical: 1.5 };

/** Damage multiplier for each defense verdict. */
export const DEFENSE_VERDICTS = { full: 1, glancing: 0.5, clean: 0, counter: 0 };

export const PARTY_BUFFS = ['SHIELDED', 'EMPOWERED', 'INSPIRED', 'BRACED', 'FOCUSED'];
export const PARTY_DEBUFFS = ['BOUND', 'RATTLED', 'BURNING', 'POISONED', 'EXHAUSTED'];
export const ENEMY_STATUSES = [
    'STUNNED',
    'EXPOSED',
    'WEAKENED',
    'OFF-BALANCE',
    'DISTRACTED',
    'FEAR',
    'FLUSTERED',
    'CHARMED',
    'TIRED',
    'ENRAGED',
    'CONFUSED',
    'BOUND',
    'GUARDED',
    'BURNING',
    'POISONED',
];
export const TICK_STATUSES = ['BURNING', 'POISONED'];
export const TICK_DAMAGE = [2, 4];

/** A CONFUSED enemy's attack each round: chance to miss everyone, hit itself or hit another enemy (else it attacks normally). */
export const CONFUSED_ODDS = { miss: 0.3, self: 0.2, ally: 0.2 };
/** A wild hit takes this share of the target's max HP (never below 1 HP). */
export const CONFUSED_DAMAGE = [0.1, 0.2];

/** Defenses remembered per fight (the engine block shows the last 3 per member). */
export const DEFENSE_LOG_SIZE = 12;

/** Classes a random encounter may be; a stronger fight starting at the same time is the story's own. */
export const RANDOM_ENCOUNTER_CLASSES = ['NORMAL BATTLE', 'MINI-BOSS'];
export const MAX_STATUS_TURNS = 3;

/** FIGHT attack: LV makes the PC much stronger; companions grow more slowly. */
export function fightPower(lv, isPc = true) {
    return 1 + (isPc ? 2 : 1) * (lv - 1);
}

/** Reads loose AI wording into one key of a verdict table. */
export function normalizeVerdict(value, table, fallback) {
    const key = String(value ?? '')
        .toLowerCase()
        .replace(/[^a-z]/g, '');
    if (Object.hasOwn(table, key)) return key;
    const aliases = {
        partial: 'glancing',
        graze: 'glancing',
        weak: 'glancing',
        crit: 'critical',
        strong: 'critical',
        fullhit: 'full',
        hitfull: 'full',
        direct: 'full',
        cleanavoid: 'clean',
        avoid: 'clean',
        negate: 'clean',
        dodged: 'clean',
        blocked: 'clean',
        creativecounter: 'counter',
        creative: 'counter',
        none: 'ineffective',
        noeffect: 'ineffective',
        zero: 'ineffective',
        small: 'minor',
        positive: 'minor',
        minorpositive: 'minor',
        good: 'meaningful',
        major: 'meaningful',
        huge: 'breakthrough',
        negative: 'hostile',
        bad: 'hostile',
    };
    const alias = aliases[key];
    return alias && Object.hasOwn(table, alias) ? alias : fallback;
}

export function normalizeClass(value) {
    const text = String(value ?? '')
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .trim();
    if (BATTLE_CLASSES.includes(text)) return text;
    if (/CLIMAX/.test(text)) return 'CLIMAX BATTLE';
    if (/MINI/.test(text)) return 'MINI-BOSS';
    if (/BOSS/.test(text)) return 'BOSS';
    return 'NORMAL BATTLE';
}

/**
 * What each status does, for the HUD (tap a status to read it). Numbers are the engine's; the
 * parts in plain words are judged by the AI.
 */
const STATUS_INFO = {
    SHIELDED: 'Takes half damage.',
    EMPOWERED: 'Deals ×1.5 damage.',
    STUNNED: 'Skips the attack.',
    EXPOSED: 'Takes ×1.5 damage.',
    WEAKENED: 'Deals ×0.6 damage.',
    INSPIRED: 'Next FIGHT deals ×1.5 damage.',
    TIRED: 'Deals ×0.75 damage.',
    GUARDED: 'Deals and receives half FIGHT damage.',
    FLUSTERED: 'Deals ×0.85 damage.',
    CHARMED: 'Deals ×0.85 damage.',
    ENRAGED: 'Deals ×1.25 damage.',
    RATTLED: 'FIGHT damage ×0.75.',
    EXHAUSTED: 'FIGHT damage ×0.75.',
    BRACED: 'The next hit taken deals ×0.5. Used up by that hit.',
    FOCUSED: 'Wider defense timing: the AI judges clean and counter defenses more generously.',
    'OFF-BALANCE': 'Takes ×1.25 FIGHT damage, and its next attack is clumsier.',
    DISTRACTED: 'Its attack deals ×0.85 and is simpler (no follow-up, feint or hazard).',
    FEAR: "Skips its attack. Doesn't work on MINI-BOSS or stronger enemies.",
};

/** One status explained, for a party member or an enemy. */
export function statusInfo(status, isEnemy = false) {
    const name = String(status ?? '').toUpperCase();
    if (name === 'BOUND')
        return isEnemy
            ? "Takes ×1.15 FIGHT damage, and can't dodge, flee or charge."
            : "Can't move: only BLOCK, ITEM or an ally's help work as defenses.";
    if (TICK_STATUSES.includes(name))
        return `Takes ${TICK_DAMAGE[0]}–${TICK_DAMAGE[1]} damage at the start of each round${isEnemy ? ' (never below 1 HP)' : ''}.`;
    if (name === 'CONFUSED') {
        const pct = (n) => Math.round(n * 100);
        return `Each round its attack may go wild: ${pct(CONFUSED_ODDS.miss)}% it misses everyone, ${pct(CONFUSED_ODDS.self)}% it hits itself, ${pct(CONFUSED_ODDS.ally)}% it hits another enemy (${pct(CONFUSED_DAMAGE[0])}–${pct(CONFUSED_DAMAGE[1])}% of max HP, never below 1). Otherwise it attacks normally.`;
    }
    return STATUS_INFO[name] ?? 'A story status: the AI decides what it does.';
}
