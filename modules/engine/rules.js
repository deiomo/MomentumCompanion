// Fixed Momentum numbers. The AI picks verdicts; these tables turn them into results.

import { MASTER_CONFIG, deepClone, onMasterConfigChange } from '../masterConfig.js';

export const BATTLE_CLASSES = ['NORMAL BATTLE', 'MINI-BOSS', 'BOSS', 'CLIMAX BATTLE'];

export let MAX_COMPANIONS = 3;
export const MIN_COMPANION_LIMIT = 0;
export let MAX_COMPANION_LIMIT = 12;

/** Clamps the configurable max recruitable companions setting (default 3, range 0–12). */
export function clampMaxCompanions(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return MAX_COMPANIONS;
    const n = Number(value);
    if (!Number.isFinite(n)) return MAX_COMPANIONS;
    return Math.min(MAX_COMPANION_LIMIT, Math.max(MIN_COMPANION_LIMIT, Math.trunc(n)));
}

/** Max distinct active enemies in an encounter: 3 companions → 4 enemies, 4 → 5, etc. */
export function maxEnemiesForCompanions(maxCompanions = MAX_COMPANIONS) {
    return clampMaxCompanions(maxCompanions) + 1;
}

/** Minimum foe group size that counts as a single `"size":"horde"` enemy: 3 companions → 5+, 4 → 6+, etc. */
export function hordeThresholdForCompanions(maxCompanions = MAX_COMPANIONS) {
    return maxEnemiesForCompanions(maxCompanions) + 1;
}

export const MAX_LEVEL = 2000;
export const MAX_PARTY_HP = 9999;
export let HP_PER_LV = 4;
export let DEFAULT_PC_MAX_HP = 20;
export let XP_PER_LV_STEP = 40;
export let PC_ATK_PER_LV = 2;
export let COMPANION_ATK_PER_LV = 1;
export let COMPANION_HP_SHARE = 0.9;
// No default currency: the AI names it with RPG_SETUP in the first reply, or you set one.
export let DEFAULT_CURRENCY = '';

// Victory rewards use one ordinary local meal as their average purchasing
// power. Keep the original 2d10 + 5 distribution and RNG consumption.
export let DEFAULT_REWARD_BASE = 16;
export const MAX_REWARD_BASE = 1_000_000_000;
export function rewardBase(value) {
    if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) value = Number(value);
    return Number.isSafeInteger(value) && value >= 1 && value <= MAX_REWARD_BASE ? value : null;
}

export function victoryReward(roll, cls, base) {
    const normal = (rewardBase(base) ?? DEFAULT_REWARD_BASE) * roll / 16;
    return Math.max(1, Math.round(normal * REWARD_MULTIPLIER[cls]));
}

/** "5 G", or "5 money" while no currency has been named. */
export function money(amount, currency) {
    return `${amount} ${currency || DEFAULT_CURRENCY || 'money'}`;
}

/**
 * How much enemies grow per LV above 1, by class: max HP and attack damage.
 * Keeps mid/high-LV foes and uncapped story veterans sturdy against PC +2 ATK/LV + weapon scaling.
 */
export const ENEMY_GROWTH_PER_LV = {
    'NORMAL BATTLE': { hp: 0.22, attack: 0 },
    'MINI-BOSS': { hp: 0.25, attack: 0.03 },
    BOSS: { hp: 0.28, attack: 0.05 },
    'CLIMAX BATTLE': { hp: 0.28, attack: 0.05 },
};

/** Extra max HP per standing party member that outnumbers the active enemy group (capped at MAX_OUTNUMBERED_HP_MULT). */
export const OUTNUMBERED_HP_PER_ALLY = {
    'NORMAL BATTLE': 0.25,
    'MINI-BOSS': 0.2,
    BOSS: 0,
    'CLIMAX BATTLE': 0,
};
export let MAX_OUTNUMBERED_HP_MULT = 2;

export function outnumberedEnemyHpMult(cls, standingPartyCount = 1, enemyGroupCount = 1) {
    const bonus = OUTNUMBERED_HP_PER_ALLY[cls] ?? 0;
    if (bonus <= 0) return 1;
    const partyN = Math.max(1, Math.floor(Number(standingPartyCount) || 1));
    const foeN = Math.max(1, Math.floor(Number(enemyGroupCount) || 1));
    if (partyN <= foeN) return 1;
    return Math.min(MAX_OUTNUMBERED_HP_MULT, 1 + (partyN - foeN) * bonus);
}

/** Enemy max HP range at LV 1, scaled up by the enemy's LV and party outnumbering. */
export const ENEMY_HP = {
    'NORMAL BATTLE': [10, 20],
    'MINI-BOSS': [30, 45],
    BOSS: [90, 135],
    'CLIMAX BATTLE': [120, 165],
};

export const ENEMY_SIZE = { weak: 0.6, normal: 1, strong: 1.4, horde: 2 };

/** Share of the target's max HP before LV bonuses that one enemy attack deals on a full hit. */
export const ATTACK_POWER = {
    'NORMAL BATTLE': 0.3,
    'MINI-BOSS': 0.42,
    BOSS: 0.6,
    'CLIMAX BATTLE': 0.65,
};
export let SWEEP_DAMAGE_MULT = 0.75;
export let BOSS_MULTI_ACTION_MULT = 0.75;

/**
 * Max RPG_ATTACK actions an enemy can take in a single round.
 * - CLIMAX BATTLE: up to 2 actions every round.
 * - BOSS: up to 2 actions when solo (1 active enemy) or below/at 50% HP (Phase 2).
 * - NORMAL / MINI-BOSS: 1 action.
 * SLOWED, SUPPRESSED, or OFF-BALANCE strips a multi-action boss back to 1 action for the round.
 */
export function enemyMaxActionsPerRound(cls, enemy, activeEnemyCount = 1) {
    let actions = 1;
    if (cls === 'CLIMAX BATTLE') {
        actions = 2;
    } else if (cls === 'BOSS') {
        const solo = activeEnemyCount <= 1;
        const phase2 = Boolean(enemy && enemy.maxHp > 0 && enemy.hp <= Math.ceil(enemy.maxHp * 0.5));
        if (solo || phase2) actions = 2;
    }
    if (actions > 1 && enemy?.statuses) {
        if (enemy.statuses.SLOWED > 0 || enemy.statuses.SUPPRESSED > 0 || enemy.statuses['OFF-BALANCE'] > 0) {
            return 1;
        }
    }
    return actions;
}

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
export let ITEM_HEAL_CAP = 0.5;
export let MIN_ITEM_HEAL_CAP = 4;

// Offensive consumables add the user's level-based fight power, without weapon stats.
export let ITEM_BASE_POWER = 5;
export let ITEM_AREA_MULT = 0.65;

/** FIGHT damage is (1d6 + attack) times this. */
export const FIGHT_VERDICTS = { miss: 0, glancing: 0.5, hit: 1, critical: 1.5 };

/** Damage multiplier for each defense verdict. */
export const DEFENSE_VERDICTS = { full: 1, glancing: 0.65, clean: 0, counter: 0 };
export let SENSITIVE_GLANCING_MULT = 0.85;
export let SUBMISSIVE_GLANCING_MULT = 0.8;
export let COUNTER_DAMAGE_MULT = 0.5;
export let RIPOSTE_COUNTER_MULT = 0.75;
export let GUARD_DAMAGE_MULT = 0.5;
export let GUARD_MOMENTUM_GAIN = 20;
export let AMBUSH_MOMENTUM_GAIN = 25;
export let VARIED_DEFENSE_BONUS = 5;
export let MARKED_HIT_MOMENTUM_BONUS = 10;
export let AMBUSH_CHANCE = 0.3;
export let ENEMY_TRAIT_CHANCE = 0.3;
export let NEMESIS_RETURN_CHANCE = 0.2;
export const FLEE_MIN_ROLL = { normal: 4, miniBoss: 5 };

/**
 * Consecutive FIGHTs by the same party member without using any SKILL give enemies an
 * escalating chance to read their rhythm and either dodge (miss) or raise GUARDED:
 * 1st FIGHT = 0%, 2nd = 10%, 3rd = 20%, 4th = 30%, 5th = 40%, 6th+ = 50%.
 */
export let FIGHT_STREAK_BASE_CHANCE = 0.1;
export let FIGHT_STREAK_STEP_CHANCE = 0.1;
export let FIGHT_STREAK_MAX_CHANCE = 0.5;

export function fightStreakAdaptChance(priorFights) {
    const n = Math.floor(Number(priorFights) || 0);
    if (n <= 0) return 0;
    return Math.min(FIGHT_STREAK_MAX_CHANCE, FIGHT_STREAK_BASE_CHANCE + (n - 1) * FIGHT_STREAK_STEP_CHANCE);
}

// Full Code infers base effects and combos. Hybrid uses explicit base
// effects but still resolves combos. An incoming attack owns its rules.
export function statusCombosEnabled(state, attack) {
    return attack?.autoCombos ?? attack?.autoStatuses ??
        (state.codeAutoStatuses !== false || state.codeStatusCombos === true);
}

// These conditions can be applied to either side.
export const SETUP_STATUSES = ['SOAKED', 'OILED', 'BRITTLE', 'UNNERVED'];
export const PARTY_BUFFS = [
    'SHIELDED',
    'EMPOWERED',
    'INSPIRED',
    'BRACED',
    'FOCUSED',
    'REGENERATING',
    'SURGING',
    'RIPOSTE',
    'TAUNTING',
    'CONCEALED',
    'OVERWATCH',
    'STEADFAST',
    'FINISHER',
    'WARDED',
];
export const NSFW_PARTY_BUFFS = ['ALLURING'];
export const PARTY_DEBUFFS = [
    'BOUND',
    'RATTLED',
    'BURNING',
    'POISONED',
    'EXHAUSTED',
    'BLEEDING',
    'BLINDED',
    'CHILLED',
    'SUNDERED',
    'SILENCED',
    'DISARMED',
    'SUPPRESSED',
    'CONCUSSED',
    ...SETUP_STATUSES,
];
export const NSFW_PARTY_DEBUFFS = [
    'AROUSED',
    'ON-THE-EDGE',
    'STRIPPED',
    'APHRODISIAC',
    'HYPNOTIZED',
    'EDGED',
    'SHAMED',
    'SENSITIVE',
    'MOUNTED',
    'SUBMISSIVE',
];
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
    'BLEEDING',
    'BLINDED',
    'MARKED',
    'PROVOKED',
    'CORRODED',
    'SLOWED',
    'CHILLED',
    'DISARMED',
    'SUPPRESSED',
    'SHOCKED',
    'HESITANT',
    ...SETUP_STATUSES,
];
export const NSFW_ENEMY_STATUSES = [
    'LUST-DRUNK',
    'TEASED',
    'SATISFIED',
    'ENTHRALLED',
    'UNDRESSED',
    'OVERSTIMULATED',
    'SMITTEN',
];
export const TICK_STATUSES = ['BURNING', 'POISONED', 'APHRODISIAC'];
export const TICK_DAMAGE = [2, 4];
export let BLEED_SHARE = 0.1;
export let REGEN_SHARE = 0.1;
export let APHRODISIAC_MOMENTUM_DRAIN = 10;

/** A CONFUSED enemy's attack each round: chance to miss everyone, hit itself or hit another enemy (else it attacks normally). */
export const CONFUSED_ODDS = { miss: 0.3, self: 0.2, ally: 0.2 };
/** A wild hit takes this share of the target's max HP (never below 1 HP). */
export const CONFUSED_DAMAGE = [0.1, 0.2];

/** Number of resolved defenses remembered independently for each party member. */
export let DEFENSE_LOG_SIZE = 3;

/** Classes a random encounter may be; a stronger fight starting at the same time is the story's own. */
export const RANDOM_ENCOUNTER_CLASSES = ['NORMAL BATTLE', 'MINI-BOSS'];
export let MAX_STATUS_TURNS = 3;

/** Maximum levels above the PC that fresh AI-tagged companions or random-encounter foes may be assigned (story foes are uncapped). */
export let MAX_RELATIVE_LV_OFFSET = 10;
/** Per-level damage bonus (+8%/LV) when an enemy outlevels the defending party member. */
export let ENEMY_LV_ADVANTAGE_PER_LV = 0.08;
/** Per-level damage reduction (-5%/LV, down to ×0.6) when a party member outlevels the attacking enemy. */
export let ENEMY_LV_DISADVANTAGE_PER_LV = 0.05;
export let MIN_ENEMY_LV_MULT = 0.6;
/** Bonus XP per average enemy LV above the PC (+20%/LV, up to ×2.5). */
export let UNDERDOG_XP_PER_LV = 0.2;
export let MAX_UNDERDOG_XP_MULT = 2.5;

const LEVEL_TIER_OFFSETS = {
    rookie: -1,
    novice: -1,
    green: -1,
    apprentice: -1,
    trainee: -1,
    squire: -1,
    weak: -1,
    minion: -1,
    lesser: -1,
    young: -1,
    juvenile: -1,
    normal: 0,
    standard: 0,
    regular: 0,
    peer: 0,
    average: 0,
    seasoned: 1,
    experienced: 1,
    skilled: 1,
    trained: 1,
    professional: 1,
    veteran: 2,
    hardened: 2,
    grizzled: 2,
    mercenary: 2,
    knight: 2,
    dire: 2,
    alpha: 2,
    captain: 3,
    monstrous: 3,
    giant: 3,
    elite: 4,
    champion: 4,
    commander: 4,
    master: 4,
    inquisitor: 4,
    apex: 4,
    colossal: 4,
    elder: 5,
    boss: 5,
    legendary: 6,
    mythic: 6,
    grandmaster: 6,
    archmage: 6,
    warlord: 6,
    ancient: 6,
    deadly: 6,
    lethal: 6,
    titan: 8,
    titanic: 8,
    overwhelming: 10,
    calamity: 12,
    catastrophic: 12,
    demigod: 15,
    godlike: 15,
};

/**
 * Parses an AI or command level specification (integer, "LV 5", "+2", "-1", or word tier like "veteran")
 * and clamps it to [1, baseLv + MAX_RELATIVE_LV_OFFSET] (or [1, 2000] when uncapped).
 * Returns null when no valid level specification was given.
 */
export function parseEntityLevel(raw, baseLv = 1, { uncapped = false } = {}) {
    if (raw === null || raw === undefined || typeof raw === 'boolean' || typeof raw === 'object') return null;
    const base = Math.max(1, Math.floor(Number(baseLv) || 1));
    const maxLv = uncapped ? MAX_LEVEL : Math.min(MAX_LEVEL, base + MAX_RELATIVE_LV_OFFSET);
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw) || raw < 1) return null;
        return Math.min(maxLv, Math.max(1, Math.round(raw)));
    }
    if (typeof raw === 'string') {
        const s = raw.trim();
        if (!s) return null;
        const rel = s.match(/^([+-])\s*(\d{1,4})$/);
        if (rel) {
            const delta = (rel[1] === '-' ? -1 : 1) * Number(rel[2]);
            return Math.min(maxLv, Math.max(1, base + delta));
        }
        const num = s.match(/^(?:lv\.?|level)?\s*(\d{1,6})$/i);
        if (num) {
            const n = Number(num[1]);
            return n >= 1 ? Math.min(maxLv, Math.max(1, n)) : null;
        }
        const key = s.toLowerCase().replace(/[^a-z]/g, '');
        if (key && Object.hasOwn(LEVEL_TIER_OFFSETS, key)) {
            return Math.min(maxLv, Math.max(1, base + LEVEL_TIER_OFFSETS[key]));
        }
    }
    return null;
}

/** Enemy incoming-damage multiplier from the level difference between attacker and defending party member. */
export function enemyLevelDamageMult(enemyLv, memberLv) {
    const delta = (Math.floor(Number(enemyLv)) || 1) - (Math.floor(Number(memberLv)) || 1);
    if (delta > 0) return 1 + delta * ENEMY_LV_ADVANTAGE_PER_LV;
    if (delta < 0) return Math.max(MIN_ENEMY_LV_MULT, 1 + delta * ENEMY_LV_DISADVANTAGE_PER_LV);
    return 1;
}

/** Victory XP multiplier when defeated enemies' average level exceeds the PC's level. */
export function underdogXpMultiplier(pcLv, enemyLevels) {
    if (!Array.isArray(enemyLevels) || !enemyLevels.length) return 1;
    const base = Math.max(1, Math.floor(Number(pcLv) || 1));
    const avg = enemyLevels.reduce((sum, lv) => sum + (Math.floor(Number(lv)) || base), 0) / enemyLevels.length;
    const delta = avg - base;
    if (delta <= 0) return 1;
    return Math.min(MAX_UNDERDOG_XP_MULT, 1 + delta * UNDERDOG_XP_PER_LV);
}

/** FIGHT attack: LV (or STR when Character Stats are active) makes the PC much stronger; companions grow more slowly. */
export function fightPower(lv, isPc = true, str = null) {
    const step = isPc ? PC_ATK_PER_LV : COMPANION_ATK_PER_LV;
    if (str !== null && str !== undefined) {
        const s = Math.max(MIN_STAT_VALUE, Math.floor(Number(str) || 1));
        return Math.max(0, 1 + step * (s - 2));
    }
    return 1 + step * (Math.max(1, Math.floor(Number(lv) || 1)) - 1);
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

export function parseBattleClass(value) {
    const text = String(value ?? '')
        .toUpperCase()
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) return null;
    if (BATTLE_CLASSES.includes(text)) return text;
    if (/CLIMAX/.test(text)) return 'CLIMAX BATTLE';
    if (/MINI/.test(text)) return 'MINI-BOSS';
    if (/BOSS/.test(text)) return 'BOSS';
    if (/^(NORMAL|ORDINARY|STANDARD|MINION|MOBS?|FODDER|GRUNT|WEAK)$/.test(text) || /NORMAL/.test(text)) {
        return 'NORMAL BATTLE';
    }
    return null;
}

export function normalizeClass(value) {
    return parseBattleClass(value) ?? 'NORMAL BATTLE';
}

/** Returns an individual enemy's combat tier, falling back to the encounter's battle class. */
export function enemyBattleClass(enemy, encounterCls) {
    return parseBattleClass(enemy?.cls ?? enemy?.class) ?? normalizeClass(encounterCls);
}

const STATUS_SYNONYMS = {
    BURN: 'BURNING',
    BURNED: 'BURNING',
    BURNT: 'BURNING',
    ABLAZE: 'BURNING',
    FIRE: 'BURNING',
    'ON-FIRE': 'BURNING',
    IGNITED: 'BURNING',
    SCORCHED: 'BURNING',
    POISON: 'POISONED',
    VENOM: 'POISONED',
    ENVENOMED: 'POISONED',
    TOXIC: 'POISONED',
    BLIGHTED: 'POISONED',
    BLEED: 'BLEEDING',
    LACERATED: 'BLEEDING',
    HEMORRHAGE: 'BLEEDING',
    GASHED: 'BLEEDING',
    WOUNDED: 'BLEEDING',
    CHILL: 'CHILLED',
    COLD: 'CHILLED',
    FROST: 'CHILLED',
    FROSTED: 'CHILLED',
    FROSTBITE: 'CHILLED',
    BLIND: 'BLINDED',
    DAZZLED: 'BLINDED',
    FLASHED: 'BLINDED',
    BIND: 'BOUND',
    PINNED: 'BOUND',
    TRAPPED: 'BOUND',
    ENTANGLED: 'BOUND',
    ENSNARED: 'BOUND',
    ROOTED: 'BOUND',
    WEBBED: 'BOUND',
    GRAPPLED: 'BOUND',
    RESTRAINED: 'BOUND',
    IMMOBILIZED: 'BOUND',
    DISTRACT: 'DISTRACTED',
    FEINTED: 'DISTRACTED',
    BAITED: 'DISTRACTED',
    MARK: 'MARKED',
    TARGETED: 'MARKED',
    HUNTED: 'MARKED',
    SILENCE: 'SILENCED',
    MUTED: 'SILENCED',
    GAGGED: 'SILENCED',
    ENRAGE: 'ENRAGED',
    FURIOUS: 'ENRAGED',
    FURY: 'ENRAGED',
    CHARM: 'CHARMED',
    BEWITCHED: 'CHARMED',
    SHIELD: 'SHIELDED',
    BARRIER: 'SHIELDED',
    PROTECTED: 'SHIELDED',
    WARD: 'WARDED',
    'STATUS-WARD': 'WARDED',
    AEGIS: 'WARDED',
    DEADEYE: 'OVERWATCH',
    'SNIPER-STANCE': 'OVERWATCH',
    EMPOWER: 'EMPOWERED',
    STRENGTHENED: 'EMPOWERED',
    BOOSTED: 'EMPOWERED',
    'ATTACK-UP': 'EMPOWERED',
    INSPIRE: 'INSPIRED',
    RALLIED: 'INSPIRED',
    FOCUS: 'FOCUSED',
    AIMING: 'FOCUSED',
    POISED: 'FOCUSED',
    COUNTER: 'RIPOSTE',
    'COUNTER-STANCE': 'RIPOSTE',
    REGEN: 'REGENERATING',
    REGENERATION: 'REGENERATING',
    MENDING: 'REGENERATING',
    SURGE: 'SURGING',
    HASTE: 'SURGING',
    CHARGED: 'SURGING',
    STEALTH: 'CONCEALED',
    HIDDEN: 'CONCEALED',
    INVISIBLE: 'CONCEALED',
    CLOAKED: 'CONCEALED',
    VANISHED: 'CONCEALED',
    LUSTDRUNK: 'LUST-DRUNK',
    EDGE: 'ON-THE-EDGE',
    ONTHEEDGE: 'ON-THE-EDGE',
    BRINK: 'ON-THE-EDGE',
    SENSITIZED: 'SENSITIVE',
    HUMILIATED: 'SHAMED',
    ASHAMED: 'SHAMED',
    DRUGGED: 'APHRODISIAC',
    PHEROMONES: 'APHRODISIAC',
    ALLURE: 'ALLURING',
    SEDUCTIVE: 'ALLURING',
};

/**
 * Maps near-miss or synonym status names from smaller models onto canonical Momentum status names,
 * adapting role-specific equivalents (e.g. enemy `CORRODED` vs party `SUNDERED`, enemy `SHOCKED` vs party `CONCUSSED`).
 */
export function normalizeStatusName(raw, { isEnemy = true, isBuff = false, nsfw = false } = {}) {
    const cleaned = String(raw ?? '')
        .trim()
        .toUpperCase()
        .replace(/[_/\s]+/g, '-')
        .replace(/[^A-Z-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    if (!cleaned) return '';

    const partyBuffPool = nsfw ? [...PARTY_BUFFS, ...NSFW_PARTY_BUFFS] : PARTY_BUFFS;
    const enemyPool = nsfw ? [...ENEMY_STATUSES, ...NSFW_ENEMY_STATUSES] : ENEMY_STATUSES;
    const partyDebuffPool = nsfw ? [...PARTY_DEBUFFS, ...NSFW_PARTY_DEBUFFS] : PARTY_DEBUFFS;

    if (isBuff && partyBuffPool.includes(cleaned)) return cleaned;
    if (isEnemy && !isBuff && enemyPool.includes(cleaned)) return cleaned;
    if (!isEnemy && !isBuff && (partyDebuffPool.includes(cleaned) || partyBuffPool.includes(cleaned))) return cleaned;

    if (!isBuff) {
        if (['DRENCHED', 'WET', 'WATERLOGGED'].includes(cleaned)) return 'SOAKED';
        if (['OIL-SLICKED', 'GREASED', 'OIL-COATED'].includes(cleaned)) return 'OILED';
        if (['FRAGILE', 'EMBRITTLED'].includes(cleaned)) return 'BRITTLE';
        if (['UNSETTLED', 'NERVE-SHAKEN'].includes(cleaned)) return 'UNNERVED';
    }
    // Context-aware synonyms
    if (['LOCKED-ON', 'LOCK-ON', 'OVERWATCH', 'DEADEYE', 'SNIPING'].includes(cleaned)) {
        return isBuff || !isEnemy ? 'OVERWATCH' : 'MARKED';
    }
    if (['DISARM', 'DISARMED', 'WEAPONLESS', 'UNARMED'].includes(cleaned)) {
        return 'DISARMED';
    }
    if (['SHOCK', 'SHOCKED', 'ELECTROCUTED', 'JOLTED', 'TASED', 'ZAPPED', 'CONCUSS', 'CONCUSSED', 'SHELLSHOCKED', 'RINGING'].includes(cleaned)) {
        return isEnemy ? 'SHOCKED' : 'CONCUSSED';
    }
    if (nsfw && !isEnemy && ['MOUNT', 'MOUNTED', 'GRAPPLING', 'STRADDLED', 'PINNED-DOWN'].includes(cleaned)) {
        return 'MOUNTED';
    }
    if (['SUPPRESS', 'SUPPRESSED', 'PINNED', 'PINNED-DOWN', 'COVER-PINNED'].includes(cleaned)) {
        return 'SUPPRESSED';
    }
    if (['FREEZE', 'FROZEN', 'PARALYZED', 'STUN', 'STUNNED', 'DAZED', 'KO'].includes(cleaned)) {
        return isEnemy ? 'STUNNED' : 'BOUND';
    }
    if (['TRIPPED', 'STAGGERED', 'UNBALANCED', 'PRONE', 'TOPPLED', 'OFFBALANCE', 'OFF-BALANCE'].includes(cleaned)) {
        return isEnemy ? 'OFF-BALANCE' : 'RATTLED';
    }
    if (['CONFUSE', 'CONFUSED', 'DISORIENTED', 'DIZZY', 'BEFUDDLED'].includes(cleaned)) {
        return isEnemy ? 'CONFUSED' : 'RATTLED';
    }
    if (['SCARED', 'AFRAID', 'TERRIFIED', 'FRIGHTENED', 'PANICKED', 'INTIMIDATED', 'FEAR'].includes(cleaned)) {
        return isEnemy ? 'FEAR' : 'RATTLED';
    }
    if (['RATTLE', 'SHAKEN', 'RATTLED'].includes(cleaned)) {
        return isEnemy ? 'OFF-BALANCE' : 'RATTLED';
    }
    if (['ACID', 'MELTED', 'RUSTED', 'CORRODE', 'CORRODED', 'SUNDER', 'SUNDERED', 'ARMOR-BROKEN', 'SHATTERED', 'CRACKED'].includes(cleaned)) {
        return isEnemy ? 'CORRODED' : 'SUNDERED';
    }
    if (['VULNERABLE', 'OPEN', 'EXPOSE', 'EXPOSED'].includes(cleaned)) {
        return isEnemy ? 'EXPOSED' : 'SUNDERED';
    }
    if (['WEAK', 'WEAKEN', 'WEAKENED', 'CRIPPLED', 'DEBILITATED', 'MAGNETIZED', 'JAMMED'].includes(cleaned)) {
        return isEnemy ? 'WEAKENED' : 'EXHAUSTED';
    }
    if (['TIRED', 'FATIGUED', 'WINDED', 'DRAINED', 'EXHAUST', 'EXHAUSTED'].includes(cleaned)) {
        return isEnemy ? 'TIRED' : 'EXHAUSTED';
    }
    if (['SLOW', 'SLOWED', 'HOBBLED', 'HAMSTRUNG'].includes(cleaned)) {
        return isEnemy ? 'SLOWED' : 'CHILLED';
    }
    if (['TAUNT', 'TAUNTED', 'TAUNTING', 'PROVOKE', 'PROVOKED', 'AGGRAVATED', 'GOADED', 'MOCKED'].includes(cleaned)) {
        if (isBuff) return 'TAUNTING';
        return isEnemy ? 'PROVOKED' : nsfw ? 'SHAMED' : 'RATTLED';
    }
    if (['BRACE', 'BRACED', 'FORTIFIED', 'GUARD', 'GUARDING', 'GUARDED'].includes(cleaned)) {
        return isBuff || !isEnemy ? 'BRACED' : 'GUARDED';
    }
    if (['FLUSTER', 'FLUSTERED', 'BLUSHING', 'EMBARRASSED'].includes(cleaned)) {
        return isEnemy ? 'FLUSTERED' : nsfw ? 'SHAMED' : 'RATTLED';
    }
    if (['HESITANT', 'HESITATE', 'HESITATING', 'WAVER', 'WAVERING', 'CONFLICTED', 'DOUBTFUL', 'DOUBTING', 'SECOND-THOUGHTS', 'RELUCTANT'].includes(cleaned)) {
        return isEnemy ? 'HESITANT' : 'RATTLED';
    }
    if (nsfw) {
        if (['ALLURE', 'ALLURING', 'SEDUCTIVE', 'ENTICE', 'ENTICING'].includes(cleaned)) {
            return isBuff || !isEnemy ? 'ALLURING' : 'TEASED';
        }
        if (['OVERSTIMULATE', 'OVERSTIMULATED', 'ON-THE-BRINK', 'OVERLOADED'].includes(cleaned)) {
            return isEnemy ? 'OVERSTIMULATED' : 'ON-THE-EDGE';
        }
        if (['SMITTEN', 'OBSESSED', 'INFATUATED', 'BESOTTED'].includes(cleaned)) {
            return isEnemy ? 'SMITTEN' : 'SUBMISSIVE';
        }
        if (['SUBMIT', 'SUBMISSIVE', 'OBEDIENT', 'DOCILE', 'PLIANT'].includes(cleaned)) {
            return isEnemy ? 'SATISFIED' : 'SUBMISSIVE';
        }
        if (['HORNY', 'LUST', 'LUSTFUL', 'AROUSED', 'TURNED-ON'].includes(cleaned)) {
            return isEnemy ? 'LUST-DRUNK' : 'AROUSED';
        }
        if (['STRIP', 'STRIPPED', 'UNDRESS', 'UNDRESSED', 'NAKED', 'BARE'].includes(cleaned)) {
            return isEnemy ? 'UNDRESSED' : 'STRIPPED';
        }
        if (['TEASE', 'TEASED', 'SEDUCED', 'TEMPTED'].includes(cleaned)) {
            return isEnemy ? 'TEASED' : 'EDGED';
        }
        if (['TRANCE', 'MESMERIZED', 'HYPNO', 'HYPNOTIZED', 'ENTHRALL', 'ENTHRALLED'].includes(cleaned)) {
            return isEnemy ? 'ENTHRALLED' : 'HYPNOTIZED';
        }
        if (['SATED', 'SPENT', 'SATISFIED', 'CLIMAXED'].includes(cleaned)) {
            return isEnemy ? 'SATISFIED' : 'EXHAUSTED';
        }
    } else if (cleaned === 'SMITTEN') {
        return isEnemy ? 'CHARMED' : 'RATTLED';
    }

    const mapped = STATUS_SYNONYMS[cleaned] ?? cleaned;
    if (
        !nsfw &&
        (NSFW_PARTY_BUFFS.includes(mapped) || NSFW_PARTY_DEBUFFS.includes(mapped) || NSFW_ENEMY_STATUSES.includes(mapped))
    ) {
        return '';
    }
    return mapped;
}

// Match the move itself, never a target's or attacker's name.
export function inferSetupStatus(text) {
    if (/\b(?:soak(?:ed|ing)?|drench\w*|water (?:jet|blast|cannon)|tidal wave)\b/i.test(text)) return 'SOAKED';
    if (/\b(?:oiled|oil (?:slick|spray|flasks?|bombs?|grenades?|spill)|grease (?:trap|spray))\b/i.test(text)) return 'OILED';
    if (/\b(?:brittle|embrittl\w*|crystalli[sz]\w*)\b/i.test(text)) return 'BRITTLE';
    if (/\b(?:unnerv\w*|unsettling (?:glare|whisper)|dread aura)\b/i.test(text)) return 'UNNERVED';
    return null;
}

/**
 * Fallback status/buff picker when a smaller model emits `RPG_SKILL` with `"effect":"status"|"debuff"|"buff"`
 * or a creative `"effect":"damage"` rider without naming a valid canonical `"status"` / `"buff"` field.
 */
export function inferSkillStatus(text, { isBuff = false, nsfw = false, ordinary = true } = {}) {
    const cue = String(text ?? '');
    if (isBuff) {
        if (/\b(?:steadfast|hold the line)\b/i.test(cue)) return 'STEADFAST';
        if (/\b(?:finisher|execution stance)\b/i.test(cue)) return 'FINISHER';
        if (nsfw && /\b(allur|seduc|sultry|entic|flaunt|glamour)/i.test(cue)) return 'ALLURING';
        if (/\b(overwatch|lock(?:ed)?[- ]on|deadeye|snipe|crosshair|scope)/i.test(cue)) return 'OVERWATCH';
        if (/\b(status\s+ward|warded|purify|aegis|immun)/i.test(cue)) return 'WARDED';
        if (/\b(stealth|hide|hidden|shadow|cloak|vanish|camouflag|ambush|conceal)/i.test(cue)) return 'CONCEALED';
        if (/\b(taunt|draw|challenge|aggro|intercept|bodyguard)/i.test(cue)) return 'TAUNTING';
        if (/\b(riposte|parry|counter)/i.test(cue)) return 'RIPOSTE';
        if (/\b(regen|mend|pray|hymn|soothe|triage|salve)/i.test(cue)) return 'REGENERATING';
        if (/\b(surge|charge|haste|tempo|momentum|overdrive)/i.test(cue)) return 'SURGING';
        if (/\b(focus|aim|sight|breathe|steady|read|analyze)/i.test(cue)) return 'FOCUSED';
        if (/\b(brace|bunker|hunker|crouch|cover)/i.test(cue)) return 'BRACED';
        if (/\b(shield|ward|barrier|dome|guard|protect)/i.test(cue)) return 'SHIELDED';
        if (/\b(inspire|cheer|rally|song|bolster)/i.test(cue)) return 'INSPIRED';
        return 'EMPOWERED';
    }
    const setup = inferSetupStatus(cue);
    if (setup) return setup;
    if (nsfw) {
        if (/\b(overstimulat|brink|overload\s+pleasure)/i.test(cue)) return 'OVERSTIMULATED';
        if (/\b(smitten|obsess|infatuat|devot)/i.test(cue)) return 'SMITTEN';
        if (/\b(strip|tear|rip|unbutton|undress|disrobe|tug)/i.test(cue)) return 'UNDRESSED';
        if (/\b(mesmer|hypno|trance|gaze|siren|stare)/i.test(cue)) return 'ENTHRALLED';
        if (/\b(satisf|climax|finish|release|milk)/i.test(cue)) return 'SATISFIED';
        if (/\b(teas|flaunt|wink|sway|beckon|tempt)/i.test(cue)) return 'TEASED';
        if (/\b(kiss|caress|fondl|grop|lick|seduc|lust|pleasur)/i.test(cue)) return 'LUST-DRUNK';
    }
    if (/\b(disarm|knock\s+(?:his|her|its|their|the)?\s*(?:gun|pistol|rifle|weapon|blade|sword)|shoot\s+(?:the\s+)?(?:gun|weapon))/i.test(cue))
        return 'DISARMED';
    if (/\b(suppress|pin(?:ning)?\s+fire|cover(?:ing)?\s+fire|barrage|keep\s+(?:his|her|their)\s+head\s+down)/i.test(cue))
        return 'SUPPRESSED';
    if (/\b(shock|lightning|volt|taser|electr|jolt)/i.test(cue)) return 'SHOCKED';
    if (/\b(magnetiz|jam\b|jamm)/i.test(cue)) return 'WEAKENED';
    if (/\b(acid|corrod|rust|melt|sunder|crack|shatter|breach|(break|strip|pierce|crush)\s+(his|her|their|its|the)?\s*armor)/i.test(cue))
        return 'CORRODED';
    if (/\b(fire|flam|burn|ember|scorch|ignite|torch|blaz)/i.test(cue)) return 'BURNING';
    if (/\b(poison|venom|toxic|blight|miasma|dart)/i.test(cue)) return 'POISONED';
    if (/\b(bleed|gash|rend|lacerat|artery|hemorrhag)/i.test(cue)) return 'BLEEDING';
    if (/\b(frost|ice\b|icy|chill|cold|rime|snow|freez)/i.test(cue)) return 'CHILLED';
    if (/\b(stun|concuss|daze|knockout|thunder|bash|slam)/i.test(cue)) return 'STUNNED';
    if (/\b(blind|sand|dust|smoke|flash|flare|ink|mud|eyes)/i.test(cue)) return 'BLINDED';
    if (/\b(bind|bound|net\b|chain|rope|vine|snare|pin\b|web|grappl|root)/i.test(cue)) return 'BOUND';
    if (/\b(slow|hamstring|hobbl|leg|ankle|tendon|mire)/i.test(cue)) return 'SLOWED';
    if (/\b(confus|dizzy|disorient|spin|bell|hallucin)/i.test(cue)) return 'CONFUSED';
    if (ordinary && /\b(fear|terrif|scare|roar|intimidat|dread|panic)/i.test(cue)) return 'FEAR';
    if (/\b(provok|taunt|mock|insult|goad|jeer)/i.test(cue)) return 'PROVOKED';
    if (/\b(mark|spot|paint|tag|flare|target|expose weakness)/i.test(cue)) return 'MARKED';
    if (/\b(trip|sweep|stagger|shove|push|kick|collapse|topple|chandelier|ceiling|rubble|off-balance|unbalanc)/i.test(cue))
        return 'OFF-BALANCE';
    if (/\b(feint|distract|decoy|divert|bluff)/i.test(cue)) return 'DISTRACTED';
    if (/\b(hesitat|waver|second[- ]thoughts|doubt|reluctan)/i.test(cue)) return 'HESITANT';
    if (/\b(charm|wink|flirt|smile|sweet)/i.test(cue)) return 'CHARMED';
    if (/\b(fluster|blush|embarrass)/i.test(cue)) return 'FLUSTERED';
    if (/\b(tire|exhaust|sap\b|drain|winded|wear)/i.test(cue)) return 'TIRED';
    if (/\b(weaken|crippl|wrist|arm|armor)/i.test(cue)) return 'WEAKENED';
    return 'EXPOSED';
}

/**
 * What each status does, for the HUD (tap a status to read it). Numbers are the engine's; the
 * parts in plain words are judged by the AI.
 */
export const STATUS_INFO = {
    STEADFAST: 'Glancing hits deal ×0.7 of their usual damage.',
    FINISHER: 'FIGHT and SHOOT deal ×1.3 damage against enemies at or below 35% HP.',
    BRITTLE: 'Foes take ×1.2 melee FIGHT damage. Allies take ×1.2 damage on full hits. Follow with a slam for Fault Line or a slash for Splinter.',
    UNNERVED: 'TALK/ACT gains ×1.25 Resolve against an unnerved foe or ×0.75 from an unnerved speaker. Follow with a mind attack for Panic Spiral or a grapple for Shakedown.',
    SOAKED: 'BURNING deals 2 less damage per tick (minimum 1). Follow with ice for Snap Freeze or shock for Short Circuit.',
    OILED: 'BURNING deals 2 more damage per tick. Follow with fire for Flashover or a trip for Slip Up.',
    SHIELDED: 'Takes half damage.',
    EMPOWERED: 'Deals ×1.5 damage.',
    STUNNED: 'Skips the attack.',
    EXPOSED: 'Takes ×1.5 damage.',
    WEAKENED: 'Deals ×0.6 damage.',
    INSPIRED: 'Next FIGHT deals ×1.5 damage, or next TALK/ACT gains ×1.5 Resolve (used up).',
    TIRED: 'Deals ×0.75 damage and TALK/ACT gains ×1.25 Resolve.',
    GUARDED: 'Receives half damage and ×0.5 Resolve from solo TALK/ACT (non-armored stances also deal half damage); cracked by SKILL hits, counters, CORRODED, PROVOKED, DISARMED, SHOCKED, or UNDRESSED.',
    FLUSTERED: 'Deals ×0.85 damage and TALK/ACT gains ×1.5 Resolve (in NSFW mode, re-applying upgrades to LUST-DRUNK).',
    CHARMED: 'Deals ×0.85 damage and TALK/ACT gains ×1.5 Resolve.',
    HESITANT:
        'Wavering from TALK/ACT: skips attacking in NORMAL and MINI-BOSS fights (cannot skip two rounds in a row; deals ×0.75 on grace rounds and in BOSS/CLIMAX), raises surrender line by +15%, and TALK/ACT gains ×1.25 Resolve. Snaps off if attacked.',
    ENRAGED: 'Deals ×1.25 damage and ignores minor TALK/ACT appeals.',
    RATTLED: 'FIGHT damage and TALK/ACT Resolve ×0.75.',
    EXHAUSTED: 'FIGHT damage ×0.75 (lingers after being DOWNED until cured or rested).',
    BRACED: 'The next hit taken deals ×0.5. Used up by that hit.',
    FOCUSED: 'Wider defense timing: the AI judges clean and counter defenses more generously.',
    'OFF-BALANCE': 'Takes ×1.25 FIGHT damage, ×1.25 Resolve from TALK/ACT, and its next attack is clumsier.',
    DISTRACTED: 'Its attack deals ×0.85 and is simpler (no follow-up, feint or hazard), and TALK/ACT gains ×1.25 Resolve.',
    FEAR: "Skips its attack. Doesn't work on MINI-BOSS or stronger enemies.",
    REGENERATING: 'Restores 10% max HP at the start of each round.',
    SURGING: 'Doubles Momentum gained from attacks, TALK/ACT, and defenses.',
    RIPOSTE: 'Counter damage ×1.5; a clean defense automatically triggers a counter-strike (used up).',
    TAUNTING: 'Draws single-target enemy attacks and takes ×0.75 damage.',
    CONCEALED: 'Avoids single-target attacks while allies stand; next attack deals ×1.5 (used up).',
    OVERWATCH: 'Next SHOOT or ranged SKILL deals ×1.5 damage and ignores enemy COVER and GUARDED mitigation (used up).',
    WARDED: 'Blocks and consumes the next incoming debuff or status effect.',
    SUNDERED: 'Takes ×1.35 damage from incoming attacks.',
    SILENCED: 'Cannot use SKILL commands until it wears off.',
    CONCUSSED: 'Loses 10 Momentum when hit and cannot counter-attack during defense.',
    SHOCKED: 'Drops GUARDED and takes ×1.25 damage. Re-applying overloads into STUNNED.',
    MARKED: 'Takes ×1.25 damage and grants +10 bonus Momentum when hit or countered.',
    PROVOKED: 'Forced to target the provoker with single-target attacks and drops GUARDED.',
    CORRODED: 'Drops GUARDED and takes ×1.35 damage.',
    SLOWED: 'Cannot use multi-target ALL sweeps; single-target attacks only.',
    ALLURING: 'Boosts TALK/ACT Resolve and persuade skills by ×1.5; clean or counter defenses against single-target attacks inflict TEASED.',
    AROUSED: 'Takes ×1.25 pleasure damage and gains +5 bonus Momentum. Re-applying upgrades to ON-THE-EDGE.',
    'ON-THE-EDGE': 'Takes ×1.5 pleasure damage; defenses are judged strictly.',
    STRIPPED: 'Clothing compromised: takes ×1.25 pleasure damage.',
    APHRODISIAC: `Takes ${TICK_DAMAGE[0]}–${TICK_DAMAGE[1]} pleasure damage and loses ${APHRODISIAC_MOMENTUM_DRAIN} Momentum each round.`,
    HYPNOTIZED: 'FIGHT damage ×0.5 and cannot counter-attack during defense.',
    EDGED: 'Momentum is capped at 75 (blocks Ultimate skills).',
    SHAMED: 'FIGHT damage and TALK/ACT Resolve ×0.75, and cannot DEMAND SURRENDER.',
    SENSITIVE: 'Glancing defenses take ×0.85 damage instead of ×0.65.',
    MOUNTED: 'Pinned at close range (NEAR): takes ×1.35 pleasure damage and cannot reposition, DODGE, or FLEE (broken by a counter).',
    SUBMISSIVE: 'FIGHT/SHOOT and SKILL damage ×0.6, TALK/ACT Resolve ×0.75, and glancing defenses take ×0.8 damage.',
    'LUST-DRUNK': 'Deals ×1.2 reckless pleasure damage, raises surrender line by +15%, and TALK/ACT gains ×1.5 Resolve.',
    TEASED: 'Raises surrender line by +10% and makes persuade/intimidate skills and TALK/ACT Resolve ×1.5 stronger. Re-applying escalates to OVERSTIMULATED.',
    OVERSTIMULATED: 'Takes ×1.5 pleasure damage, deals ×0.75 shaky attacks, raises surrender line by +20%, and boosts TALK/ACT Resolve & persuade skills by ×1.5.',
    SMITTEN: 'Fixated on one party member (single-target only, ×0.75 attack damage) and takes ×1.75 TALK/ACT Resolve from them.',
    SATISFIED: 'Deals ×0.5 damage and cannot use multi-target ALL attacks.',
    ENTHRALLED: 'Skips attacking in NORMAL and MINI-BOSS fights (deals ×0.75 in BOSS/CLIMAX) and TALK/ACT gains ×1.5 Resolve.',
    UNDRESSED: 'Drops GUARDED, takes ×1.25 damage, and deals ×0.8 attack damage.',
};

/** One status explained, for a party member or an enemy. */
export function statusInfo(status, isEnemy = false) {
    const name = String(status ?? '').toUpperCase();
    const overrides = MASTER_CONFIG.prompts?.flavor?.statusInfoOverrides;
    if (overrides) {
        const specificKey = `${name}:${isEnemy ? 'enemy' : 'party'}`;
        if (typeof overrides[specificKey] === 'string' && overrides[specificKey].trim()) return overrides[specificKey].trim();
        if (typeof overrides[name] === 'string' && overrides[name].trim()) return overrides[name].trim();
    }
    if (name === 'BOUND')
        return isEnemy
            ? "Takes ×1.15 FIGHT damage, and can't dodge, flee or charge."
            : "Can't move: only BLOCK, ITEM or an ally's help work as defenses.";
    if (name === 'DISARMED')
        return isEnemy
            ? 'Weapon lost: drops GUARDED, deals ×0.5 damage, raises surrender line by +15%, and TALK/ACT gains ×1.5 Resolve.'
            : 'Weapon knocked loose: disables equipped weapon +ATK bonus and blocks SHOOT until it wears off.';
    if (name === 'SUPPRESSED')
        return isEnemy
            ? 'Pinned under fire: deals ×0.7 attack damage and cannot use multi-target ALL sweeps.'
            : 'Pinned down: cannot reposition or FLEE, and rushing into melee FIGHT deals ×0.6 (SHOOT, DEFEND, ITEM, and TALK/ACT work normally).';
    if (name === 'BLEEDING')
        return `Takes ${Math.round(BLEED_SHARE * 100)}% max HP damage at the start of each round${isEnemy ? ' (never below 1 HP)' : ' (cured by healing items)'}.`;
    if (name === 'BLINDED')
        return isEnemy
            ? 'Deals ×0.7 attack damage with wild, readable swings.'
            : 'FIGHT and SKILL damage ×0.6.';
    if (name === 'CHILLED')
        return isEnemy
            ? 'Deals ×0.85 damage. Re-applying freezes solid (STUNNED).'
            : 'Halves Momentum gains. Re-applying freezes in place (BOUND).';
    if (name === 'BURNING' || name === 'POISONED')
        return `Takes ${TICK_DAMAGE[0]}–${TICK_DAMAGE[1]} damage at the start of each round${isEnemy ? ' (never below 1 HP)' : ''}.`;
    if (name === 'CONFUSED') {
        const pct = (n) => Math.round(n * 100);
        return `Each round its attack may go wild: ${pct(CONFUSED_ODDS.miss)}% it misses everyone, ${pct(CONFUSED_ODDS.self)}% it hits itself, ${pct(CONFUSED_ODDS.ally)}% it hits another enemy (${pct(CONFUSED_DAMAGE[0])}–${pct(CONFUSED_DAMAGE[1])}% of max HP, never below 1). Otherwise it attacks normally.`;
    }
    return STATUS_INFO[name] ?? 'A story status: the AI decides what it does.';
}

// ---------- weapons, armor & accessories ----------

export const EQUIP_SLOTS = ['weapon', 'ranged', 'armor', 'accessory'];
export const EQUIP_TIERS = ['common', 'uncommon', 'rare', 'epic'];
export const SLOT_ICONS = { weapon: '⚔', ranged: '🏹', armor: '🛡', accessory: '◈' };
export const SLOT_LABELS = { weapon: 'Weapon', ranged: 'Ranged', armor: 'Armor', accessory: 'Accessory' };

/** Ranged SHOOT pierces enemy GUARDED better than basic melee FIGHT (×0.75 vs ×0.5). */
export let RANGED_GUARDED_MULT = 0.75;

/** Each point of DEF reduces incoming enemy hit damage by 6%, capped at 7 total DEF (42% reduction). */
export let DEF_MITIGATION_PER_POINT = 0.06;
export let MAX_TOTAL_DEF = 7;

export const GEAR_TIER_RANGES = {
    common: { weaponAtk: [2, 3], armorDef: [1, 2], accStat: [1, 1], chance: 30 },
    uncommon: { weaponAtk: [3, 4], armorDef: [2, 3], accStat: [1, 2], chance: 35 },
    rare: { weaponAtk: [4, 6], armorDef: [3, 4], accStat: [2, 2], chance: 45 },
    epic: { weaponAtk: [6, 8], armorDef: [4, 5], accStat: [2, 3], chance: 55 },
};

/** Compact stat summary for an equipment item (used in prompts, HUD, and carry-over). */
export function formatGearStats(item, { showMitigation = false } = {}) {
    if (!item || !item.slot) return '';
    const parts = [];
    if (item.atk > 0) parts.push(`+${item.atk} ATK`);
    if (item.def > 0) {
        const pct = Math.round(item.def * DEF_MITIGATION_PER_POINT * 100);
        parts.push(showMitigation ? `+${item.def} DEF (-${pct}%)` : `+${item.def} DEF`);
    }
    if (item.inflict) parts.push(`${item.inflict} ${item.chance ?? 35}%`);
    if (Array.isArray(item.resist) && item.resist.length) parts.push(`resists ${item.resist.join('/')}`);
    return parts.join(', ');
}

// ---------- creative skills, synergies & smart-enemy adaptation ----------

/** 20% Momentum refund on clean creative SKILL casts (Quick: 5, Strong: 10, Ultimate: 20). */
export const CREATIVE_SKILL_REFUNDS = [5, 10, 20];

/** Damage multiplier when a smart enemy is actively adapted against the repeated SKILL approach. */
export let ADAPTED_SKILL_MULT = 0.7;

export const SYNERGY_MULTS = {
    SNAP_FREEZE: 1.2,
    SHORT_CIRCUIT: 1.25,
    FLASHOVER: 1.3,
    SLIP_UP: 1.15,
    FAULT_LINE: 1.3,
    SPLINTER: 1.2,
    PANIC_SPIRAL: 1.15,
    SHAKEDOWN: 1.2,
    SHATTER: 1.35,
    TAKEDOWN: 1.3,
    CONDUCTIVE_SHOCK: 1.25,
    VOLATILE_IGNITION: 1.25,
    CROSSFIRE: 1.25,
    PIN_AND_FLANK: 1.25,
    DEEPEN_WOUND: 1.25,
    WEAKPOINT_BREACH: 1.25,
    FLASH_AND_CLEAR: 1.2,
    RELENTLESS_PIN: 1.25,
    BREAK_WILL: 1.2,
};

const MINDLESS_FOE_RE =
    /\b(slime|ooze|jelly|blob|pudding|amoeba|rat|rats|mouse|vermin|wolf|wolves|hound|dog|bear|boar|hog|spider|beetle|wasp|hornet|bee|bees|insect|bug|roach|ant|ants|worm|grub|leech|maggot|bat|bats|crab|scorpion|frog|toad|snake|viper|fish|shark|swarm|horde|zombie|zombies|skeleton|skeletons|ghoul|ghouls|corpse|shambler|drone|turret|automaton|construct|golem|mannequin|puppet|dummy|tentacle|tentacles|vine|vines|plant|fungus|mushroom|spore|mold|boulder|hazard|trap|traps|snare|mine|mines|minefield|mechanism|pendulum|spikes|pitfall|canister|laser\s+grid)\b/i;

const INANIMATE_TRAP_RE =
    /\b(trap|traps|hazard|mechanism|minefield|pendulum|pitfall|canister|laser\s+grid)\b/i;

/** True when an enemy represents an inanimate trap or environmental hazard mechanism (cannot yield/surrender). */
export function isTrapHazardName(name) {
    return INANIMATE_TRAP_RE.test(String(name ?? ''));
}

/**
 * True when an enemy has the tactical intelligence to adapt to repeated SKILL approaches.
 * Mindless beasts, oozes, shambling undead, constructs, turrets, traps, and `"mindless": true` foes never adapt.
 */
export function isSmartEnemy(enemy) {
    if (!enemy) return false;
    if (enemy.mindless === true) return false;
    if (enemy.mindless === false) return true;
    return !MINDLESS_FOE_RE.test(String(enemy.name ?? ''));
}

const APPROACH_STOP_WORDS = new Set([
    'i',
    'me',
    'my',
    'we',
    'our',
    'you',
    'your',
    'he',
    'him',
    'his',
    'she',
    'her',
    'they',
    'them',
    'their',
    'it',
    'its',
    'a',
    'an',
    'the',
    'at',
    'to',
    'on',
    'in',
    'of',
    'for',
    'with',
    'from',
    'into',
    'onto',
    'upon',
    'and',
    'or',
    'cast',
    'use',
    'do',
    'make',
    'try',
    'perform',
    'unleash',
    'launch',
    'channel',
    'target',
    'enemy',
    'enemies',
    'all',
]);

/**
 * Classifies an offensive enemy-targeting SKILL description into a canonical approach family
 * (`FIRE`, `ICE`, `SHOCK`, `TOXIN`, `MIND`, `CONTROL`, `BLUNT`, `BLADE`, or `SKILL:<words>`).
 */
export function classifySkillApproach(text) {
    const cue = String(text ?? '').trim();
    if (
        /\b(shock\w*|lightning|thunder\w*|volt\w*|electric\w*|electrif\w*|spark\w*|zap\w*|static|arc\s*flash|jolt\w*|galvan\w*|plasma)\b/i.test(
            cue,
        )
    )
        return { key: 'SHOCK', label: 'SHOCK' };
    if (/\b(ice|icy|frost\w*|freez\w*|frozen|chill\w*|blizzard|glaci\w*|cryo\w*|rime|icicle\w*|hail|snow|subzero)\b/i.test(cue))
        return { key: 'ICE', label: 'ICE' };
    if (
        /\b(fire\w*|flam\w*|burn\w*|ignit\w*|scorch\w*|ember\w*|blaz\w*|infern\w*|pyro\w*|magma|lava|torch\w*|incinerat\w*|combust\w*|sear\w*|hellfire|conflagrat\w*)\b/i.test(
            cue,
        )
    )
        return { key: 'FIRE', label: 'FIRE' };
    if (/\b(poison\w*|venom\w*|toxic\w*|toxin\w*|acid\w*|corrod\w*|corros\w*|caustic|blight\w*|miasma|plague|spore\w*|fumes|bile)\b/i.test(cue))
        return { key: 'TOXIN', label: 'TOXIN' };
    if (
        /\b(psychic|mental|mind|hypno\w*|trance|mesmer\w*|illusion\w*|fear|terrif\w*|intimidat\w*|taunt\w*|mock\w*|provok\w*|goad\w*|charm\w*|seduc\w*|teas\w*|flirt\w*|fluster\w*|whisper\w*|hex\w*|curs\w*|banshee|siren)\b/i.test(
            cue,
        )
    )
        return { key: 'MIND', label: 'MIND' };
    if (/\b(trip\w*|net|chains?|ropes?|vines?|bind\w*|snar\w*|grappl\w*|pin|pinn\w*|disarm\w*|magnetiz\w*|blind\w*|sand|dust|smoke|mud|pull\w*|yank\w*|shov\w*)\b/i.test(cue))
        return { key: 'CONTROL', label: 'CONTROL' };
    if (
        /\b(smash\w*|slam\w*|crush\w*|hammer\w*|maul\w*|mace|club\w*|stomp\w*|ram|ramm\w*|battering|boulder\w*|dropkick\w*|tackl\w*|bash\w*|concuss\w*|haymaker\w*|uppercut\w*|pummel\w*|bludgeon\w*|collaps\w*|toppl\w*|chandelier|ceiling|pillar)\b/i.test(
            cue,
        )
    )
        return { key: 'BLUNT', label: 'BLUNT' };
    if (
        /\b(slash\w*|stab\w*|thrust\w*|pierc\w*|impal\w*|cleav\w*|slic\w*|lung\w*|ripost\w*|cut|cutt\w*|rend\w*|gash\w*|arrows?|shoot\w*|shots?|daggers?|swords?|spears?|lances?|axes?|blades?|flurr\w*)\b/i.test(
            cue,
        )
    )
        return { key: 'BLADE', label: 'BLADE' };

    const words = (cue.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !APPROACH_STOP_WORDS.has(w));
    const sig = (words.length ? words : (cue.toLowerCase().match(/[a-z0-9]+/g) ?? ['skill'])).slice(0, 2);
    const label = sig.join(' ').toUpperCase().slice(0, 18) || 'SKILL';
    return { key: `SKILL:${sig.join('-')}`, label };
}

const ARENA_STOP_WORDS = new Set([
    ...APPROACH_STOP_WORDS,
    'near',
    'over',
    'under',
    'underneath',
    'beneath',
    'above',
    'below',
    'behind',
    'around',
    'across',
    'through',
    'between',
    'against',
    'toward',
    'towards',
    'some',
    'that',
    'this',
    'these',
    'those',
    'area',
    'room',
    'hall',
    'floor',
    'ground',
    'wall',
    'walls',
    'side',
    'left',
    'right',
    'center',
    'middle',
    'old',
    'big',
    'small',
    'large',
    'heavy',
    'broken',
    'dark',
    'dim',
    'bright',
]);

function stemWord(word) {
    const w = String(word ?? '').toLowerCase();
    if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
    if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
    if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    return w;
}

/**
 * Checks if a SKILL description directly interacts with an active `RPG_ENV` prop or hazard factor.
 * Returns the matched environment entry string (e.g. `"Oil barrel"`) or `null`.
 */
export function findArenaHook(text, env) {
    if (!text || !env) return null;
    const entries = [...(Array.isArray(env.objects) ? env.objects : []), ...(Array.isArray(env.factors) ? env.factors : [])];
    if (!entries.length) return null;
    const actionTokens = (String(text).toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(
        (w) => !ARENA_STOP_WORDS.has(w),
    );
    if (!actionTokens.length) return null;
    const actionStems = new Set(actionTokens.map(stemWord));

    for (const entry of entries) {
        const envWords = (String(entry).toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(
            (w) => !ARENA_STOP_WORDS.has(w),
        );
        if (envWords.some((w) => actionTokens.includes(w) || actionStems.has(stemWord(w)))) {
            return entry;
        }
    }
    return null;
}

const PLAIN_SKILL_SENTENCE_RE =
    /^(?:i\s+)?(cast|use|shoot|throw|swing|slash|stab|hit|strike|attack|blast|punch|kick|fire|unleash|launch)s?\s+(?:a\s+|an\s+|my\s+|the\s+)?([a-z-]+)(?:\s+(?:at|on|against|into)\s+[a-z0-9\s'-]+)?[.!]*$/i;

const PLAIN_ATTACK_NOUN_RE =
    /^(fireball|firebolt|fire|flame|ice|frost|lightning|thunder|shock|bolt|blast|beam|magic|spell|attack|strike|slash|stab|shot|arrow|bullet|sword|blade|dagger|axe|spear|bow|hammer|mace|staff|wand|fist|punch|kick|skill|move|power|energy|wave|surge|lance)$/i;

/**
 * Vetoes generic 1-word commands ("Strike", "Firebolt") and plain spell/weapon attacks ("I cast a fireball")
 * so sycophantic models cannot award creative refunds/riders to non-tactical attacks, while still allowing
 * concise 3–5 word creative actions ("Kick the chair underneath him", "Shoot the chandelier").
 */
export function hasTacticalSkillIntent(text) {
    const raw = String(text ?? '').trim();
    if (!raw) return false;
    const contentWords = (raw.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).filter((w) => !APPROACH_STOP_WORDS.has(w));
    if (contentWords.length < 2) return false;
    const plainMatch = raw.match(PLAIN_SKILL_SENTENCE_RE);
    if (plainMatch && PLAIN_ATTACK_NOUN_RE.test(plainMatch[2])) return false;
    return true;
}

const WET_ARENA_RE =
    /\b(wet|water|rain|raining|rainy|downpour|drizzle|storm|stormy|puddle|puddles|flood|flooded|soaked|drenched|damp|slick|marsh|swamp|river|stream|lake|pond|fountain|canal|sewer|surf|tide|shallow)\b/i;

const FLAMMABLE_ARENA_RE =
    /\b(oil|oily|tar|pitch|grease|greasy|fuel|gas|gasoline|fumes|methane|miasma|powder|gunpowder|keg|barrel|cask|alcohol|rum|ale|whiskey|wine|liquor|spirits|web|webs|cobweb|hay|straw|brazier|lantern|lamp|torch|coal|tinder|parchment|crates)\b/i;

export function hasWetArena(env, scene = null) {
    const envBlob = [
        ...(Array.isArray(env?.objects) ? env.objects : []),
        ...(Array.isArray(env?.factors) ? env.factors : []),
        scene?.weather ?? '',
        scene?.location ?? '',
    ].join(' ');
    return WET_ARENA_RE.test(envBlob);
}

export function hasFlammableArena(env) {
    const envBlob = [
        ...(Array.isArray(env?.objects) ? env.objects : []),
        ...(Array.isArray(env?.factors) ? env.factors : []),
    ].join(' ');
    return FLAMMABLE_ARENA_RE.test(envBlob);
}

const STEALTH_FLANK_RE =
    /\b(stealth\w*|ambush\w*|backstab\w*|flank\w*|blind\s*side\w*|blindspot|behind|shadow\w*|sneak\w*|unseen|feint\w*|pincer|crossfire)\b/i;

const CQC_FLANK_RE =
    /\b(flank\w*|rush\w*|charg\w*|breach\w*|grenad\w*|frag|explos\w*|blast\w*|shotgun\w*|buckshot|melee|close|tackl\w*|lung\w*|slash\w*|stab\w*|kick\w*|knee\w*|elbow\w*|pincer|advanc\w*|flush\w*|cleav\w*|impal\w*|rend\w*|gash\w*|ripost\w*|flurr\w*|bayonet\w*|ambush\w*|surround\w*)\b/i;

const TAKEDOWN_RE =
    /\b(takedown\w*|slam\w*|smash\w*|suplex\w*|throw\w*|sweep\w*|trip\w*|grappl\w*|wrestl\w*|chok\w*|pin|pinn\w*|baton\w*|club\w*|hammer\w*|maul\w*|kick\w*|knee\w*|elbow\w*|punch\w*|uppercut\w*|headbutt\w*|buttstroke\w*|pistol-?whip\w*|crush\w*|stomp\w*|bash\w*|tackl\w*|lung\w*|yank\w*|pull\w*|shov\w*|bind\w*|snar\w*|chains?|ropes?|net)\b/i;

const SLASH_PIERCE_RE =
    /\b(slash\w*|slic\w*|cut|cutt\w*|sever\w*|rend\w*|cleav\w*|stab\w*|thrust\w*|pierc\w*|impal\w*|goug\w*|tear\w*|rip|ripp\w*|claw\w*|bit(?:e|es|ing)|fangs?|talons?|blades?|swords?|knife|knives|daggers?|katanas?|axes?|spears?|arrows?|bolts?|shotguns?|buckshot|hollow-?point\w*|shrapnel|saw|chainsaw\w*|lung\w*|ripost\w*|gash\w*|flurr\w*|shred\w*|lacerat\w*|eviscerat\w*|bayonet\w*)\b/i;

const BREACH_RE =
    /\b(snip\w*|headshot\w*|weak\s*points?|weakpoints?|aim|aimed|aiming|pierc\w*|armor-?pierc\w*|penetrat\w*|breach\w*|shatter\w*|crack\w*|heavy|shots?|shoot\w*|fire|fired|firing|rifles?|shotguns?|magnums?|railguns?|cannons?|lances?|hammers?|maul\w*|crush\w*|execut\w*|deadeye|arrows?|bolts?|bows?|crossbows?|pistols?|revolvers?|carbines?|smgs?|muskets?|blasters?|volleys?|quickdraw|impal\w*|thrust\w*|stab\w*|vitals?|throat|eyes?|heart|spine)\b/i;

const NSFW_PIN_EXPLOIT_RE =
    /\b(grind\w*|thrust\w*|hump\w*|caress\w*|fondl\w*|grop\w*|strok\w*|lick\w*|tongu\w*|teas\w*|strip\w*|rip|ripp\w*|tear\w*|unbutton\w*|undress\w*|pleasur\w*|seduc\w*|mount\w*|pin|pinn\w*|straddl\w*|rub|rubb\w*|vibe\w*|vibrat\w*|tentacl\w*)\b/i;

const NSFW_DOM_EXPLOIT_RE =
    /\b(command\w*|order\w*|obey\w*|heel|kneel\w*|beg|begg\w*|dominat\w*|humiliat\w*|mock\w*|jeer\w*|taunt\w*|sham\w*|collar\w*|leash\w*|spank\w*|crop\w*|whip\w*|lash\w*|slap\w*|degrad\w*|master|mistress)\b/i;

// A single targeted setup wins over ambient terrain. Only the matching
// condition is consumed. Each side uses its own legal outcome and duration.
export const SETUP_COMBOS = [
    { id: 'SNAP_FREEZE', label: 'Snap Freeze', setup: 'SOAKED', approach: 'ICE', enemy: 'SLOWED', party: 'BOUND', turns: 1 },
    { id: 'SHORT_CIRCUIT', label: 'Short Circuit', setup: 'SOAKED', approach: 'SHOCK', enemy: 'SHOCKED', party: 'CONCUSSED', turns: 1 },
    { id: 'FLASHOVER', label: 'Flashover', setup: 'OILED', approach: 'FIRE', enemy: 'BURNING', party: 'BURNING', turns: 3 },
    { id: 'SLIP_UP', label: 'Slip Up', trigger: /\b(?:trip(?:s|ped|ping)?|shov(?:e[ds]?|ing)|pull\w*|yank\w*)\b/i, setup: 'OILED', approach: 'CONTROL', enemy: 'OFF-BALANCE', party: 'BOUND', turns: 1 },
    { id: 'FAULT_LINE', label: 'Fault Line', setup: 'BRITTLE', approach: 'BLUNT', enemy: 'EXPOSED', party: 'SUNDERED', turns: 1 },
    { id: 'SPLINTER', label: 'Splinter', setup: 'BRITTLE', approach: 'BLADE', enemy: 'BLEEDING', party: 'BLEEDING', turns: 2 },
    { id: 'PANIC_SPIRAL', label: 'Panic Spiral', setup: 'UNNERVED', approach: 'MIND', enemy: 'CONFUSED', party: 'RATTLED', turns: 1 },
    { id: 'SHAKEDOWN', label: 'Shakedown', trigger: /\b(?:grappl|disarm|bind|pin)\w*/i, setup: 'UNNERVED', approach: 'CONTROL', enemy: 'DISARMED', party: 'DISARMED', turns: 1 },
];

function setupCombo(statuses, approach, incoming, move) {
    // Shooting a gun and setting something alight both use the word "fire".
    if (approach === 'FIRE' && /\b(?:(?:rifle|pistol|gun|covering|suppressive|rapid|automatic|machine gun) fire|fire (?:a |the |my |his |her |their )?(?:rifle|gun|pistol|shot|bullet)s?)\b/i.test(move)) return null;
    const row = SETUP_COMBOS.find(c => c.approach === approach && statuses[c.setup] > 0 &&
        (!c.trigger || c.trigger.test(move)));
    if (!row) return null;
    const { id, label, setup, turns } = row;
    const common = { id, label, mult: SYNERGY_MULTS[id], consumeStatus: setup };
    return incoming
        ? { ...common, status: row.party, fullTurns: turns, glancingTurns: Math.max(1, turns - 1) }
        : { ...common, status: row.enemy, turns, bonusMomentum: 0 };
}

/**
 * Deterministic Elemental, Tactical & Party Skill Synergy detector.
 * Depends ONLY on `state` + `pending` (`skillText`, `tierIndex`, `actor`, `target`, `party`, `env`, `scene`)
 * so `previewOutcome` and `skill()` always calculate identical damage multipliers.
 */
export function detectSkillSynergy({
    approach = null,
    tierIndex = 0,
    actor = null,
    teamMembers = null,
    target = null,
    party = null,
    env = null,
    scene = null,
    skillText = '',
} = {}) {
    if (!target) return null;
    const text = String(skillText ?? '');
    const app = approach ?? classifySkillApproach(text);
    const statuses = target.statuses ?? {};
    const participants = Array.isArray(teamMembers) && teamMembers.length >= 2 ? teamMembers : actor ? [actor] : [];

    const combo = setupCombo(statuses, app.key, false, text);
    if (combo) return combo;

    // 1. Conductive Shock: Lightning/Shock + Wet arena/weather OR Chilled target → ×1.25 damage + 1t STUNNED
    if (app.key === 'SHOCK') {
        if ((statuses.CHILLED ?? 0) > 0 || hasWetArena(env, scene)) {
            return {
                id: 'CONDUCTIVE_SHOCK',
                label: 'Conductive Shock',
                mult: SYNERGY_MULTS.CONDUCTIVE_SHOCK,
                status: 'STUNNED',
                turns: 1,
                consumeStatus: null,
                bonusMomentum: 0,
            };
        }
    }

    // 2. Volatile Ignition: Fire + Flammable arena prop/hazard OR Poisoned target → ×1.25 damage + 3t BURNING
    if (app.key === 'FIRE') {
        if ((statuses.POISONED ?? 0) > 0 || hasFlammableArena(env)) {
            return {
                id: 'VOLATILE_IGNITION',
                label: 'Volatile Ignition',
                mult: SYNERGY_MULTS.VOLATILE_IGNITION,
                status: 'BURNING',
                turns: 3,
                consumeStatus: null,
                bonusMomentum: 0,
            };
        }
    }

    // 3. Shatter: Chilled/Frozen target + Blunt impact (any tier) or Strong/Ultimate physical strike → ×1.35 + consumes CHILLED
    if (
        (statuses.CHILLED ?? 0) > 0 &&
        (app.key === 'BLUNT' || (tierIndex >= 1 && !['ICE', 'SHOCK', 'FIRE', 'MIND'].includes(app.key)))
    ) {
        return {
            id: 'SHATTER',
            label: 'Shatter',
            mult: SYNERGY_MULTS.SHATTER,
            status: null,
            turns: 0,
            consumeStatus: 'CHILLED',
            bonusMomentum: 0,
        };
    }

    // 4. Party Crossfire / Blindside Ambush
    const allyProvoked =
        (statuses.PROVOKED ?? 0) > 0 &&
        Boolean(target.provokedBy && participants.some((m) => m?.name && m.name !== target.provokedBy));
    const allyTaunting =
        Array.isArray(party) &&
        party.some(
            (m) =>
                m &&
                !m.downed &&
                (m.statuses?.TAUNTING ?? 0) > 0 &&
                participants.some((p) => p?.name && p.name !== m.name),
        );
    const anyConcealed = participants.some((m) => (m?.statuses?.CONCEALED ?? 0) > 0);
    const blindsideAmbush =
        ((statuses.BLINDED ?? 0) > 0 || (statuses.DISTRACTED ?? 0) > 0) &&
        (anyConcealed || STEALTH_FLANK_RE.test(text));

    if (allyProvoked || allyTaunting || blindsideAmbush) {
        return {
            id: 'CROSSFIRE',
            label: blindsideAmbush && !allyProvoked && !allyTaunting ? 'Blindside Ambush' : 'Party Crossfire',
            mult: SYNERGY_MULTS.CROSSFIRE,
            status: null,
            turns: 0,
            consumeStatus: null,
            bonusMomentum: 5,
        };
    }

    // 5. Takedown (non-elemental): OFF-BALANCE or DISARMED foe + blunt/grapple/CQC SKILL → ×1.30 + 1t STUNNED (consumes OFF-BALANCE)
    if (
        ((statuses['OFF-BALANCE'] ?? 0) > 0 || (statuses.DISARMED ?? 0) > 0) &&
        (app.key === 'BLUNT' || TAKEDOWN_RE.test(text))
    ) {
        return {
            id: 'TAKEDOWN',
            label: 'Takedown',
            mult: SYNERGY_MULTS.TAKEDOWN,
            status: 'STUNNED',
            turns: 1,
            consumeStatus: (statuses['OFF-BALANCE'] ?? 0) > 0 ? 'OFF-BALANCE' : null,
            bonusMomentum: 0,
        };
    }

    // 6. Pin & Flank (non-elemental): SUPPRESSED foe + close-quarters / flanking / explosive SKILL → ×1.25 + 1t EXPOSED
    if ((statuses.SUPPRESSED ?? 0) > 0 && (app.key === 'BLUNT' || CQC_FLANK_RE.test(text))) {
        return {
            id: 'PIN_AND_FLANK',
            label: 'Pin & Flank',
            mult: SYNERGY_MULTS.PIN_AND_FLANK,
            status: 'EXPOSED',
            turns: 1,
            consumeStatus: null,
            bonusMomentum: 0,
        };
    }

    // 7. Deepen the Wound (non-elemental): BLEEDING foe + slash/pierce/shotgun SKILL → ×1.25 + 1t WEAKENED & refreshes BLEEDING (3t)
    if ((statuses.BLEEDING ?? 0) > 0 && SLASH_PIERCE_RE.test(text)) {
        return {
            id: 'DEEPEN_WOUND',
            label: 'Deepen the Wound',
            mult: SYNERGY_MULTS.DEEPEN_WOUND,
            status: 'WEAKENED',
            turns: 1,
            refreshStatus: 'BLEEDING',
            refreshTurns: 3,
            consumeStatus: null,
            bonusMomentum: 0,
        };
    }

    // 8. Weakpoint Breach (non-elemental): MARKED or CORRODED foe + ranged/pierce/heavy SKILL → ×1.25 + +10 Momentum
    if (
        ((statuses.MARKED ?? 0) > 0 || (statuses.CORRODED ?? 0) > 0) &&
        (app.key === 'BLUNT' || BREACH_RE.test(text))
    ) {
        return {
            id: 'WEAKPOINT_BREACH',
            label: 'Weakpoint Breach',
            mult: SYNERGY_MULTS.WEAKPOINT_BREACH,
            status: null,
            turns: 0,
            consumeStatus: null,
            bonusMomentum: 10,
        };
    }

    // 9. Flash & Clear (non-elemental): BLINDED foe + ranged/rush/strike SKILL → ×1.20 + 1t OFF-BALANCE
    if (
        (statuses.BLINDED ?? 0) > 0 &&
        (app.key === 'BLADE' || app.key === 'BLUNT' || CQC_FLANK_RE.test(text) || BREACH_RE.test(text))
    ) {
        return {
            id: 'FLASH_AND_CLEAR',
            label: 'Flash & Clear',
            mult: SYNERGY_MULTS.FLASH_AND_CLEAR,
            status: 'OFF-BALANCE',
            turns: 1,
            consumeStatus: null,
            bonusMomentum: 0,
        };
    }

    return null;
}

/**
 * Deterministic Elemental, Tactical & (when nsfw) Lewd Synergy detector for incoming enemy attacks:
 * - Elemental: Conductive Shock (SHOCK + Wet/CHILLED), Volatile Ignition (FIRE + Flammable/POISONED), Shatter (BLUNT + CHILLED)
 * - Non-elemental: Pin & Flank (SUPPRESSED + flank/breach/CQC), Takedown (BOUND/DISARMED/RATTLED + blunt/grapple),
 *   Deepen the Wound (BLEEDING + slash/pierce/buckshot), Flash & Clear (BLINDED + follow-up attack)
 * - NSFW-only (when `nsfw === true`): Relentless Pin (MOUNTED/BOUND + lewd press), Break Will (SUBMISSIVE/STRIPPED + dom/humiliation)
 */
export function detectEnemyAttackSynergy({
    attackName = '',
    attackerName = '',
    attackText = '',
    member = null,
    env = null,
    scene = null,
    nsfw = false,
} = {}) {
    if (!member || member.downed) return null;
    const primary = String(attackName || attackText || '').trim();
    const combined = `${attackerName} ${primary}`.trim();
    let app = classifySkillApproach(primary);
    const statuses = member.statuses ?? {};
    const combo = setupCombo(statuses, app.key, true, primary);
    if (combo) return combo;
    if (app.key.startsWith('SKILL:') && attackerName) {
        app = classifySkillApproach(combined);
    }

    if (app.key === 'SHOCK') {
        if ((statuses.CHILLED ?? 0) > 0 || hasWetArena(env, scene)) {
            return {
                id: 'CONDUCTIVE_SHOCK',
                label: 'Conductive Shock',
                mult: SYNERGY_MULTS.CONDUCTIVE_SHOCK,
                status: 'BOUND',
                fullTurns: 1,
                glancingTurns: 1,
                consumeStatus: null,
            };
        }
    }

    if (app.key === 'FIRE') {
        if ((statuses.POISONED ?? 0) > 0 || hasFlammableArena(env)) {
            return {
                id: 'VOLATILE_IGNITION',
                label: 'Volatile Ignition',
                mult: SYNERGY_MULTS.VOLATILE_IGNITION,
                status: 'BURNING',
                fullTurns: 3,
                glancingTurns: 2,
                consumeStatus: null,
            };
        }
    }

    if ((statuses.CHILLED ?? 0) > 0 && app.key === 'BLUNT') {
        return {
            id: 'SHATTER',
            label: 'Shatter',
            mult: SYNERGY_MULTS.SHATTER,
            status: null,
            fullTurns: 0,
            glancingTurns: 0,
            consumeStatus: 'CHILLED',
        };
    }

    // Non-elemental enemy combos (work in modern, sci-fi, martial arts, noir, and fantasy alike)
    if ((statuses.SUPPRESSED ?? 0) > 0 && (app.key === 'BLUNT' || CQC_FLANK_RE.test(primary))) {
        return {
            id: 'PIN_AND_FLANK',
            label: 'Pin & Flank',
            mult: SYNERGY_MULTS.PIN_AND_FLANK,
            status: 'SUNDERED',
            fullTurns: 2,
            glancingTurns: 1,
            consumeStatus: null,
        };
    }

    if (
        ((statuses.BOUND ?? 0) > 0 || (statuses.DISARMED ?? 0) > 0 || (statuses.RATTLED ?? 0) > 0) &&
        (app.key === 'BLUNT' || TAKEDOWN_RE.test(primary))
    ) {
        return {
            id: 'TAKEDOWN',
            label: 'Takedown',
            mult: SYNERGY_MULTS.TAKEDOWN,
            status: 'CONCUSSED',
            fullTurns: 2,
            glancingTurns: 1,
            consumeStatus: (statuses.RATTLED ?? 0) > 0 ? 'RATTLED' : null,
        };
    }

    if ((statuses.BLEEDING ?? 0) > 0 && SLASH_PIERCE_RE.test(primary)) {
        return {
            id: 'DEEPEN_WOUND',
            label: 'Deepen the Wound',
            mult: SYNERGY_MULTS.DEEPEN_WOUND,
            status: 'EXHAUSTED',
            fullTurns: 2,
            glancingTurns: 1,
            consumeStatus: null,
        };
    }

    if (
        (statuses.BLINDED ?? 0) > 0 &&
        (app.key === 'BLADE' || app.key === 'BLUNT' || CQC_FLANK_RE.test(primary) || BREACH_RE.test(primary))
    ) {
        return {
            id: 'FLASH_AND_CLEAR',
            label: 'Flash & Clear',
            mult: SYNERGY_MULTS.FLASH_AND_CLEAR,
            status: 'RATTLED',
            fullTurns: 2,
            glancingTurns: 1,
            consumeStatus: null,
        };
    }

    // NSFW-only enemy combos (strictly gated on nsfw === true)
    if (nsfw) {
        if (((statuses.MOUNTED ?? 0) > 0 || (statuses.BOUND ?? 0) > 0) && NSFW_PIN_EXPLOIT_RE.test(primary)) {
            return {
                id: 'RELENTLESS_PIN',
                label: 'Relentless Pin',
                mult: SYNERGY_MULTS.RELENTLESS_PIN,
                status: 'AROUSED',
                fullTurns: 2,
                glancingTurns: 1,
                consumeStatus: null,
            };
        }
        if (((statuses.SUBMISSIVE ?? 0) > 0 || (statuses.STRIPPED ?? 0) > 0) && NSFW_DOM_EXPLOIT_RE.test(primary)) {
            return {
                id: 'BREAK_WILL',
                label: 'Break Will',
                mult: SYNERGY_MULTS.BREAK_WILL,
                status: 'SHAMED',
                fullTurns: 2,
                glancingTurns: 1,
                consumeStatus: null,
            };
        }
    }

    return null;
}

// ---------- Combat Positioning (NEAR, FAR, COVER — no FLYING) ----------

export const POSITIONS = ['near', 'far', 'cover'];
export const DEFAULT_POSITION = 'near';

export const POS_LABELS = {
    near: 'NEAR',
    far: 'FAR',
    cover: 'COVER',
};

/** Melee rush break-through multiplier against an enemy screened in FAR (also pulls target to NEAR). */
export let FIGHT_VS_FAR_MULT = 0.75;

/** Melee FIGHT multiplier when the attacker breaks out of their own COVER to strike (also moves them to NEAR). */
export let FIGHT_FROM_COVER_MULT = 0.8;

/** Solo single-target melee SKILL multiplier when the attacker breaks out of their own COVER (AoE/Team/counters exempt). */
export let SKILL_MELEE_FROM_COVER_MULT = 0.9;

/** Ranged SHOOT point-blank crowding penalty when shooter is in NEAR during a multi-combatant brawl. */
export let SHOOT_CROWDED_MULT = 0.85;

/** Ranged SHOOT clear line-of-sight bonus from Backline (FAR). */
export let SHOOT_FAR_MULT = 1.1;

/** Ranged SHOOT multiplier against an enemy in COVER. */
export let SHOOT_VS_COVER_MULT = 0.65;

/** Ranged single-target SKILL multiplier against an enemy in COVER (AoE & melee skills bypass/flush cover). */
export let SKILL_RANGED_VS_COVER_MULT = 0.75;

/** Incoming damage multipliers for a party member in COVER or screened in Backline (FAR). */
export let COVER_RANGED_TAKE_MULT = 0.65;
export let COVER_MELEE_TAKE_MULT = 0.85;
export let BACKLINE_SCREENED_MELEE_MULT = 0.75;

const BACKLINE_FOE_RE =
    /\b(archer|sniper|gunner|rifleman|marksman|crossbow(?:man)?|bowman|pistoleer|sharpshooter|turret|artillerist|slinger)\b/i;

const RANGED_ENEMY_ATTACK_RE =
    /\b(shots?|shoot\w*|arrows?|bolts?|bullets?|volley|burst|gunfire|beams?|blast|fireball|ray|throw\w*|hurl\w*|spit|jet|spray|grenade|bomb|missile|orb|darts?|laser|plasma|acid\s+stream|flame\s+jet|breath)\b/i;
const MELEE_ENEMY_ATTACK_RE =
    /\b(melee|bayonet|rifle\s+butt|pistol[- ]whip|stabs?|thrusts?|slash\w*|punch\w*|jabs?|kicks?|grappl\w*|tackl\w*|headbutt\w*|uppercut\w*|bashes|bash|swing\w*|lung(?:e|es|ing))\b/i;

/** Normalizes a raw position token to 'near', 'far', or 'cover' (or null if unrecognized; flying is omitted). */
export function normalizePosition(raw) {
    const s = String(raw ?? '')
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, '-');
    if (!s) return null;
    if (['near', 'front', 'frontline', 'front-row', 'close', 'melee', 'engaged'].includes(s)) return 'near';
    if (['far', 'back', 'backline', 'back-row', 'ranged', 'distant', 'distance', 'rear'].includes(s)) return 'far';
    if (['cover', 'covered', 'behind-cover', 'in-cover', 'sheltered'].includes(s)) return 'cover';
    return null;
}

const DESTROYED_PROP_RE =
    /\b(destroyed|shattered|smashed|splintered|collapsed|ruined|pulverized|blown\s+apart|demolished|obliterated)\b/i;

const COVER_PROP_GENERIC_WORDS = new Set([
    ...ARENA_STOP_WORDS,
    'cover',
    'open',
    'closed',
    'metal',
    'steel',
    'iron',
    'stone',
    'concrete',
    'wooden',
    'wood',
    'brick',
    'glass',
    'tall',
    'low',
    'wide',
    'thick',
    'solid',
    'sturdy',
    'overturned',
    'rusted',
    'damaged',
]);

/** True when an arena object string is physical cover and has not been marked destroyed/shattered/collapsed. */
export function isUsableCoverProp(prop) {
    const s = String(prop ?? '').trim();
    if (!s) return false;
    return !DESTROYED_PROP_RE.test(s);
}

/** Returns all currently intact/usable cover objects from `combat.env`. */
export function usableCoverProps(env) {
    if (!Array.isArray(env?.objects)) return [];
    return env.objects.map((o) => String(o ?? '').trim()).filter(isUsableCoverProp);
}

/** True when the arena currently lists at least one physical object usable as cover. */
export function hasCoverProps(env) {
    return usableCoverProps(env).length > 0;
}

function propTokens(text, { dropGeneric = false } = {}) {
    const raw = (String(text ?? '').toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(
        (w) => !ARENA_STOP_WORDS.has(w),
    );
    if (!dropGeneric) return raw;
    const specific = raw.filter((w) => !COVER_PROP_GENERIC_WORDS.has(w));
    return specific.length ? specific : raw;
}

/**
 * Matches freeform movement/spot text (e.g. `"behind the desk"` or `"steel pillar"`) against intact
 * `env.objects` entries, returning the best canonical object string from `env.objects` or `null`.
 */
export function matchCoverProp(text, env) {
    const props = usableCoverProps(env);
    if (!props.length || !text) return null;
    const q = String(text).trim().toLowerCase();
    if (!q) return null;

    for (const p of props) {
        const pl = p.toLowerCase();
        if (pl === q || q.includes(pl)) return p;
    }

    const qSpecific = propTokens(q, { dropGeneric: true });
    const qAll = propTokens(q, { dropGeneric: false });
    if (!qAll.length) return null;
    const qSpecificStems = new Set(qSpecific.map(stemWord));
    const qAllStems = new Set(qAll.map(stemWord));

    let best = null;
    let bestScore = 0;
    for (const p of props) {
        const pSpecific = propTokens(p, { dropGeneric: true });
        const pAll = propTokens(p, { dropGeneric: false });
        const specificHits = pSpecific.filter((w) => qSpecific.includes(w) || qSpecificStems.has(stemWord(w))).length;
        const allHits = pAll.filter((w) => qAll.includes(w) || qAllStems.has(stemWord(w))).length;
        const score = specificHits * 10 + allHits;
        if (specificHits > 0 && score > bestScore) {
            bestScore = score;
            best = p;
        }
    }
    return best;
}

/**
 * Checks whether a combatant's bound `coverProp` still exists intact in `env.objects`.
 * Returns the live canonical prop name (tolerating minor AI label edits like `"Desk with radio"` -> `"Desk"`)
 * or `null` when that specific prop was removed or marked destroyed/shattered/collapsed.
 */
export function findIntactCoverProp(coverProp, env) {
    if (!coverProp) return null;
    const props = usableCoverProps(env);
    if (!props.length) return null;
    const targetLower = String(coverProp).trim().toLowerCase();
    const exact = props.find((p) => p.toLowerCase() === targetLower);
    if (exact) return exact;
    return matchCoverProp(coverProp, env);
}

/** True when an enemy name matches a dedicated ranged/backline archetype. */
export function isBacklineEnemyName(name) {
    return BACKLINE_FOE_RE.test(String(name ?? ''));
}

/** True when an incoming enemy attack is ranged (either from a ranged attacker or a projectile/beam/spray move). */
export function isRangedEnemyAttack(attackerName, attackName) {
    // The named move takes priority. Even a sniper can use a bayonet at close range.
    const move = String(attackName ?? '');
    if (RANGED_ENEMY_ATTACK_RE.test(move)) return true;
    return !MELEE_ENEMY_ATTACK_RE.test(move) && isBacklineEnemyName(attackerName);
}

const DAMAGING_STRIKE_WORD_RE =
    /\b(slash\w*|stab\w*|slic\w*|cut\b|cutting|cleav\w*|lung\w*|thrust\w*|impal\w*|shot\b|shoot\w*|firing|volley|barrage|strik\w*|smash\w*|bash\w*|slam\w*|crush\w*|pound\w*|pummel\w*|punch\w*|kick\w*|bit(?:e|es|ing)|claw\w*|maul\w*|gor(?:e|ing)|rend\w*|whip\w*|lash\w*|blast\w*|bolt\w*|beam\w*|ray\b|fireball\w*|flam(?:e|es|ing)|burn\w*|scorch\w*|shock\w*|lightning|thunder\w*|frost\s+(?:bolt|lance|blast|nova|strike)|ice\s+(?:shard|lance|spike|bolt|blast)|acid\w*|venom\w*|sting\w*|spit\w*|stomp\w*|tackl\w*|ram(?:s|ming)?\b|boulder|explosion|detonat\w*)\b/i;

const ENEMY_ALARM_MOVE_RE =
    /\b(radio(?:\s+(?:call|in|for|check|alert|transmission|request))?|reach(?:ing)?\s+for\s+(?:his\s+|her\s+|their\s+|the\s+|a\s+)?(?:radio|alarm|commlink|horn|whistle|flare)|walkie(?:-talkie)?|transmitt?er|commlink|comms?\b|intercom|call(?:ing)?\s+(?:for\s+|in\s+)?(?:backup|reinforcements?|help|guards?|security|units?|support|patrol)|backup\s+(?:call|signal|request)|distress\s+(?:call|signal|beacon)|(?:sound|trigger|pull|hit|press|raise|ring)(?:ing)?\s+(?:the\s+)?alarm|alarm\s+(?:bell|button|call|switch|panel|siren)|klaxon|signal\s+flare|flare\s+signal|blow(?:ing)?\s+(?:the\s+|a\s+|his\s+|her\s+)?(?:horn|war\s*horn|whistle|bugle)|war\s*horn|summon(?:ing)?\s+(?:backup|reinforcements?|allies|guards?|minions?|thralls?|pack|swarm|help)|alert(?:ing)?\s+(?:security|guards?|backup|patrol|the\s+base))\b/i;

const ENEMY_BUFF_MOVE_RE =
    /\b(reload(?:ing)?|re-?arm(?:ing)?|guard\s+stance|defensive\s+stance|rais(?:e|ing)\s+(?:his\s+|her\s+|their\s+|a\s+|the\s+)?(?:shield|guard)|brac(?:e|ing)\s+(?:shield|guard|for\s+impact)|hunker(?:ing)?\s+down|fortify(?:ing)?|drink(?:ing)?\s+(?:a\s+|his\s+|her\s+)?(?:potion|elixir|flask|stim|tonic|draught)|quaff(?:ing)?\s+(?:a\s+)?(?:potion|elixir|flask)|inject(?:ing)?\s+stim|self-?heal(?:ing)?|healing\s+(?:prayer|salve|draught|chant|light)|mend(?:ing)?\s+wounds?|bandag(?:e|ing)|power(?:ing)?\s+up|charg(?:e|ing)\s+up|channel(?:ing)?\s+(?:power|mana|ritual|energy|aura)|rally(?:\s+cry|\s+troops|\s+shout)?|battle\s+cry|war\s+cry|focus(?:ing)?\s+stance|(?:take|taking|duck(?:ing)?\s+into|retreat(?:ing)?\s+to)\s+cover)\b/i;

const ENEMY_STATUS_TRICK_RE =
    /\b(flash\s*bang|stun\s+grenade|smoke\s+(?:bomb|screen|grenade|canister)|tear\s+gas|chaff\s+cloud|pocket\s+sand|throw(?:ing)?\s+(?:sand|dirt|ash|dust)|blinding\s+(?:flash|powder|dust|flare)|entangling\s+net|capture\s+net|throw(?:n|ing)?\s+(?:a\s+)?net|bola\s+toss|web\s+snare|sleep(?:ing)?\s+(?:powder|gas|spores?|mist)|hypnotic\s+(?:gaze|pendulum|whisper|trance|spiral)|mesmeriz(?:e|ing)(?:\s+gaze)?|siren(?:'s)?\s+song|intimidat(?:e|ing|ion)(?:\s+(?:glare|shout|roar|stare))?|menacing\s+(?:taunt|glare)|mocking\s+taunt|taunt(?:ing)?\s+jeer|distract(?:ing|ion)\s+feint)\b/i;

const ENEMY_SKIP_MOVE_RE =
    /\b((?:weapon|gun|pistol|rifle|crossbow|bow)\s+jam(?:s|med|ming)?|jammed\s+(?:weapon|gun|pistol|rifle|trigger)|misfire[sd]?|cower(?:s|ing)?(?:\s+in\s+(?:fear|terror|corner))?|hesitat(?:e|es|ed|ing)|stagger(?:s|ed|ing)?\s+back|reel(?:s|ed|ing)?\s+back|catch(?:es|ing)?\s+(?:his|her|its|their)\s+breath|gasping\s+for\s+(?:air|breath)|fumble[sd]?\s+(?:weapon|blade|gun|reload))\b/i;

const ENEMY_FLEE_MOVE_RE =
    /\b(?:flee(?:s|ing)?(?:\s+(?:the\s+)?(?:fight|battle|combat|scene|field|room|woods|alley|into\b|from\b))?|run(?:s|ning)?\s+away|ran\s+away|bolt(?:s|ing)?\s+(?:from|out\s+of|into\b)|turn(?:s|ed|ing)?\s+tail(?:\s+and\s+(?:run|flee|bolt)\w*)?|rout(?:ed|s)?|make(?:s|ing)?\s+a\s+run\s+for\s+it|escape(?:s|d|ing)?\s+(?:the\s+)?(?:fight|battle|combat|scene|field))\b/i;

const SKIP_TURN_KINDS = new Set(['skip', 'pass', 'wait', 'none', 'idle', 'hesitate', 'stagger', 'jam', 'fumble']);
const FLEE_COMBAT_KINDS = new Set(['flee', 'fled', 'escape', 'escaped', 'rout', 'routed']);

const NON_DAMAGING_KINDS = new Set([
    'tactical',
    'alarm',
    'summon',
    'reinforce',
    'reinforcement',
    'backup',
    'buff',
    'prep',
    'prepare',
    'reload',
    'heal',
    'status',
    'debuff',
    'utility',
    'non-damaging',
    'nondamaging',
]);

function inferNonDamagingStatus(name, explicitStatus, nsfw = false) {
    const cleanExp = normalizeStatusName(explicitStatus, { isEnemy: false, isBuff: false, nsfw });
    if (cleanExp && (PARTY_DEBUFFS.includes(cleanExp) || (nsfw && NSFW_PARTY_DEBUFFS.includes(cleanExp)))) {
        return cleanExp;
    }
    const s = String(name ?? '');
    const setup = inferSetupStatus(s);
    if (setup) return setup;
    if (nsfw && /\b(hypno|mesmer|trance|pendulum|siren|spiral)\b/i.test(s)) return 'HYPNOTIZED';
    if (nsfw && /\b(mount|straddl|pin(?:ned)?\s+down)\b/i.test(s)) return 'MOUNTED';
    if (nsfw && /\b(heel\b|obey|submit|dominat)\b/i.test(s)) return 'SUBMISSIVE';
    if (/\b(stun\s+grenade|concuss|sonic)\b/i.test(s)) return 'CONCUSSED';
    if (/\b(flash\s*bang|smoke|tear\s+gas|chaff|sand|dirt|ash|dust|blinding)\b/i.test(s)) return 'BLINDED';
    if (/\b(suppress|pin(?:ning)?)\b/i.test(s)) return 'SUPPRESSED';
    if (/\b(disarm)\b/i.test(s)) return 'DISARMED';
    if (/\b(net\b|bola|web\s+snare|entangl|restrain|shackl)\b/i.test(s)) return 'BOUND';
    if (/\b(sleep|drows|slumber|gas|spore)\b/i.test(s)) return 'EXHAUSTED';
    if (/\b(silenc|gag|mute)\b/i.test(s)) return 'SILENCED';
    return 'RATTLED';
}

/**
 * Classifies an incoming enemy `RPG_ATTACK` so non-damaging tactical actions (radio calls, alarms,
 * backup summons, enemy self-buffs/reloads/heals, or 0-damage status tricks like flashbangs/nets)
 * can be interrupted or countered during Defense without dealing phantom HP damage or flushing cover,
 * and `"kind":"skip"` turns spend the enemy's turn without forcing a defense phase.
 */
export function classifyEnemyMove(attackName, data = {}, { nsfw = false } = {}) {
    const name = String(attackName ?? '').trim();
    const rawDamage = data?.damage;
    const explicitNoDamage =
        rawDamage === false ||
        rawDamage === 0 ||
        /^(false|no|none|0)$/i.test(String(rawDamage ?? '').trim());
    const explicitHasDamage =
        rawDamage === true || /^(true|yes)$/i.test(String(rawDamage ?? '').trim());
    const rawKind = String(data?.kind ?? data?.type ?? data?.category ?? '')
        .trim()
        .toLowerCase();
    const coverRetreat =
        /\b(?:take|taking|duck(?:ing)?\s+into|retreat(?:ing)?\s+to|fall(?:ing)?\s+back\s+to)\s+(?:cover|range|far|the\s+back(?:line)?)\b/i.test(
            name,
        );
    const explicitSkip =
        SKIP_TURN_KINDS.has(rawKind) ||
        data?.skip === true ||
        /^(true|yes|1)$/i.test(String(data?.skip ?? '').trim());
    const hasStrikeWord = DAMAGING_STRIKE_WORD_RE.test(name);
    const explicitFlee =
        FLEE_COMBAT_KINDS.has(rawKind) ||
        (rawKind === 'retreat' && !coverRetreat) ||
        data?.flee === true ||
        data?.fled === true ||
        data?.escaped === true ||
        /^(true|yes|1)$/i.test(String(data?.flee ?? data?.fled ?? '').trim());
    const inferredFlee =
        !explicitHasDamage &&
        !hasStrikeWord &&
        !coverRetreat &&
        (explicitSkip || explicitNoDamage || (!data?.target && !data?.targets?.length)) &&
        ENEMY_FLEE_MOVE_RE.test(name);
    if (explicitFlee || inferredFlee) {
        return {
            nonDamaging: true,
            skipTurn: true,
            fleeCombat: true,
            kind: 'flee',
            status: null,
            selfStatus: null,
            selfHeal: false,
        };
    }
    if (explicitSkip || (!explicitHasDamage && !hasStrikeWord && ENEMY_SKIP_MOVE_RE.test(name))) {
        return {
            nonDamaging: true,
            skipTurn: true,
            kind: 'skip',
            status: null,
            selfStatus: null,
            selfHeal: false,
        };
    }

    const explicitNonDamagingKind = NON_DAMAGING_KINDS.has(rawKind);

    if (explicitHasDamage && !explicitNonDamagingKind) {
        return { nonDamaging: false, skipTurn: false, kind: 'attack', status: null, selfStatus: null, selfHeal: false };
    }

    const isAlarm =
        ['alarm', 'summon', 'reinforce', 'reinforcement', 'backup'].includes(rawKind) ||
        (!hasStrikeWord && ENEMY_ALARM_MOVE_RE.test(name));
    const isBuff =
        ['buff', 'prep', 'prepare', 'reload', 'heal'].includes(rawKind) ||
        (!hasStrikeWord && ENEMY_BUFF_MOVE_RE.test(name));
    const isStatusTrick =
        ['status', 'debuff'].includes(rawKind) ||
        (!hasStrikeWord && ENEMY_STATUS_TRICK_RE.test(name));

    if (!explicitNoDamage && !explicitNonDamagingKind && !isAlarm && !isBuff && !isStatusTrick) {
        return { nonDamaging: false, skipTurn: false, kind: 'attack', status: null, selfStatus: null, selfHeal: false };
    }

    if (isBuff) {
        const selfHeal =
            rawKind === 'heal' ||
            /\b(potion|elixir|flask|stim|tonic|draught|self-?heal|healing|mend|bandag)\b/i.test(name);
        const isCoverMove = /\b(take|taking|duck(?:ing)?\s+into|retreat(?:ing)?\s+to)\s+cover\b/i.test(name);
        const isGuardMove =
            /\b(guard|shield|brace|bracing|hunker|fortify|defensive)\b/i.test(name) || isCoverMove;
        const isPowerMove = /\b(power|charg|channel|rally|battle\s+cry|war\s+cry)\b/i.test(name);
        return {
            nonDamaging: true,
            kind: 'buff',
            status: null,
            selfStatus: selfHeal ? null : isGuardMove ? 'GUARDED' : isPowerMove ? 'ENRAGED' : 'FOCUSED_FOE',
            selfHeal,
            selfCover: isCoverMove,
        };
    }

    if (isAlarm) {
        return {
            nonDamaging: true,
            kind: 'alarm',
            status: 'RATTLED',
            selfStatus: null,
            selfHeal: false,
        };
    }

    return {
        nonDamaging: true,
        kind: isStatusTrick ? 'status' : 'tactical',
        status: inferNonDamagingStatus(name, data?.status, nsfw),
        selfStatus: null,
        selfHeal: false,
    };
}

// ---------- Team SKILL Combos ----------

/** Guarded enemy damage multiplier against a combined multi-member Team SKILL (pierces GUARDED better than solo 0.5x before shattering it). */
export let TEAM_SKILL_GUARDED_MULT = 0.75;

/** Whole-party healing share unlocked when 2+ party members combine into a Quick Team SKILL. */
export let TEAM_QUICK_PARTY_HEAL = 0.15;

export const TEAM_SKILL_MULTS = { two: 1.2, three: 1.35, fourPlus: 1.5 };

/**
 * Team SKILL combo synergy multiplier applied on top of the summed base power of all participating members
 * (or applied to healing / persuade output for support Team SKILLs):
 * 2 members = ×1.2, 3 members = ×1.35, 4+ members = ×1.5.
 */
export function teamSkillMultiplier(teamSize) {
    const n = Math.floor(Number(teamSize) || 1);
    if (n <= 1) return 1;
    if (n === 2) return TEAM_SKILL_MULTS.two;
    if (n === 3) return TEAM_SKILL_MULTS.three;
    return TEAM_SKILL_MULTS.fourPlus;
}

// ---------- Non-Violent TALK/ACT & Enemy Resolve (0–100%) ----------

/** Resolve % rolled per TALK/ACT verdict against an active enemy. Reaching 100% unlocks DEMAND SURRENDER at any HP. */
export const RESOLVE_VERDICTS = {
    check: [0, 0],
    ineffective: [0, 0],
    minor: [5, 15],
    meaningful: [20, 40],
    breakthrough: [50, 100],
    hostile: [-20, -5],
};

/** Momentum awarded to each acting member on an enemy-targeted TALK/ACT verdict. */
export const RESOLVE_MOMENTUM_GAIN = {
    check: 5,
    ineffective: 0,
    minor: 10,
    meaningful: 15,
    breakthrough: 20,
    hostile: 0,
};

/**
 * Highest Resolve % a single solo TALK/ACT can add before status bonuses, by battle class and verdict.
 * `null` = uncapped. Combined Team TALK/ACT multiplies non-zero caps by `teamResolveCapMultiplier(teamSize)`.
 */
export const RESOLVE_CAPS = {
    'NORMAL BATTLE': { minor: null, meaningful: null, breakthrough: null },
    'MINI-BOSS': { minor: 10, meaningful: 25, breakthrough: 50 },
    BOSS: { minor: 5, meaningful: 10, breakthrough: 15 },
    'CLIMAX BATTLE': { minor: 0, meaningful: 0, breakthrough: 0 },
};

/** Combined positive status multiplier cap on TALK/ACT Resolve gain. */
export let MAX_RESOLVE_STATUS_BONUS = 2;

export function teamResolveCapMultiplier(teamSize) {
    const n = Math.floor(Number(teamSize) || 1);
    if (n <= 1) return 1;
    if (n === 2) return 2;
    return 2.5;
}

export function normalizeResolveVerdict(value, fallback = null) {
    const key = String(value ?? '')
        .toLowerCase()
        .replace(/[^a-z]/g, '');
    if (!key) return fallback;
    if (Object.hasOwn(RESOLVE_VERDICTS, key)) return key;
    const aliases = {
        inspect: 'check',
        examine: 'check',
        scan: 'check',
        appraise: 'check',
        study: 'check',
        none: 'ineffective',
        fail: 'ineffective',
        failed: 'ineffective',
        fizzle: 'ineffective',
        ignored: 'ineffective',
        miss: 'ineffective',
        small: 'minor',
        slight: 'minor',
        glancing: 'minor',
        partial: 'minor',
        weak: 'minor',
        solid: 'meaningful',
        good: 'meaningful',
        clean: 'meaningful',
        hit: 'meaningful',
        effective: 'meaningful',
        moderate: 'meaningful',
        critical: 'breakthrough',
        crit: 'breakthrough',
        major: 'breakthrough',
        great: 'breakthrough',
        decisive: 'breakthrough',
        strong: 'breakthrough',
        backfire: 'hostile',
        anger: 'hostile',
        provoke: 'hostile',
        offend: 'hostile',
        enrage: 'hostile',
    };
    return aliases[key] ?? fallback;
}

/** True when an enemy can be swayed non-violently via TALK/ACT Resolve in this encounter. */
export function canBuildResolve(combat, enemy) {
    if (!combat || !enemy || enemy.state !== 'active') return false;
    if (combat.locked || combat.surrender === false || combat.cls === 'CLIMAX BATTLE') return false;
    if (enemy.noResolve) return false;
    if (isTrapHazardName(enemy.name) && combat.surrender !== true) return false;
    return true;
}

/**
 * Enemy attack terms (including inflected forms like "Flanking", "Breaching", "Explosive", "Flushing")
 * that defeat or flush static firefight cover and remove the maintained-cover repetition exemption.
 */
export const COVER_COUNTER_ATTACK_RE =
    /\b(flank\w*|surround\w*|encircl\w*|pincer\w*|breach\w*|grenad\w*|frag\w*|explos\w*|flashbang\w*|smoke\w*|gas|molotov\w*|incendiar\w*|mortar\w*|rocket\w*|missil\w*|artiller\w*|flush\w*|rush\w*|charg\w*|tackl\w*|grappl\w*|lung(?:e|es|ed|ing))\b/i;

export const SCENE_ZONES = ['Safe', 'Dangerous'];
export const SCENE_ACTIVITIES = ['Exploring', 'Conversation', 'Resting'];

// Read the polarity of each phrase before interpreting aliases. A copied
// option list or a contradictory description is not a scene transition.
function sceneFlag(text, tokens, positive) {
    let value = null;
    for (const match of text.matchAll(tokens)) {
        const prefix = text.slice(Math.max(0, match.index - 48), match.index);
        const negated = /\b(?:not|never|no(?:\s+longer)?|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\s+(?:(?:a|an|the|being|held|currently|still|in|considered)\s+)*$/i.test(prefix);
        const next = positive.test(match[0]) !== negated;
        if (value !== null && next !== value) return null;
        value = next;
    }
    return value;
}

export function normalizeSceneZone(raw) {
    const value = sceneFlag(String(raw ?? ''), /\b(?:safe|unsafe|danger(?:ous)?|hostile|hazard(?:ous)?|wild(?:erness)?)\b/gi, /^safe$/i);
    return value === null ? '' : value ? 'Safe' : 'Dangerous';
}

const SCENE_ACTIVITY_PATTERNS = [
    [
        'Conversation',
        /\b(convers\w*|dialog\w*|talk(?:ing)?|chat(?:ting)?|social\w*|negotiat\w*|interrogat\w*|bond(?:ing)?|plan(?:ning)?|parley|council|debate|confess\w*|heart[- ]to[- ]heart)\b/i,
    ],
    [
        'Resting',
        /\b(rest(?:ing)?(?!\s+of\b)|camp(?:ing)?|sleep(?:ing)?|slumber\w*|nap(?:ping)?|eat(?:ing)?|meal|dine|dining|recover\w*|recuperat\w*|downtime|relax\w*|heal(?:ing)?\s+up)\b/i,
    ],
    [
        'Exploring',
        /\b(explor\w*|travel\w*|walk(?:ing)?|march\w*|roam\w*|investigat\w*|search\w*|scaveng\w*|patrol\w*|sneak\w*|infiltrat\w*|scout\w*|climb\w*|trek\w*|delv\w*|navigat\w*)\b/i,
    ],
];

/**
 * Free text → 'Exploring' | 'Conversation' | 'Resting' | ''. The activity named first wins
 * ("Exploring while chatting" is Exploring, "Resting, planning tomorrow" is Resting), since
 * the AI leads with the primary focus and tacks side activity on after it.
 */
export function normalizeSceneActivity(raw) {
    const s = String(raw ?? '').trim();
    if (!s) return '';
    // A copied option list ("Exploring / Conversation / Resting") picks nothing.
    if (/\b(?:exploring|conversation|resting)\s*[/|]\s*(?:exploring|conversation|resting)\b/i.test(s)) return '';
    let best = '';
    let bestAt = Infinity;
    for (const [activity, re] of SCENE_ACTIVITY_PATTERNS) {
        const m = re.exec(s);
        if (m && m.index < bestAt) {
            best = activity;
            bestAt = m.index;
        }
    }
    return best;
}

export function normalizeSceneCaptive(raw) {
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw === 1 ? true : raw === 0 ? false : null;
    const s = String(raw ?? '').trim();
    if (!s) return null;
    if (/^(true|1|yes|y)$/i.test(s)) return true;
    if (/^(false|0|no|n)$/i.test(s)) return false;
    if (/^(?:true|false|yes|no)\s*[/|]\s*(?:true|false|yes|no)$/i.test(s)) return null;
    return sceneFlag(
        s,
        /\b(?:captive|captivity|prisoner|imprison\w*|caged|jailed|detain\w*|captured|enslav\w*|hostage|chained|shackled|locked\s+up|in\s+custody|under\s+guard|restrained|free|freed|escaped|released|liberty|at\s+large|unrestrained|uncaptured)\b/gi,
        /^(?!free|escaped|released|liberty|at\s+large|unrestrained|uncaptured)/i,
    );
}

// ---------- character stats (STR / VIT / DEF / SPD) ----------

export const STAT_KEYS = ['str', 'vit', 'def', 'spd'];
export const STAT_LABELS = { str: 'STR', vit: 'VIT', def: 'DEF', spd: 'SPD' };
export const STAT_BUILDS = ['balanced', 'striker', 'tank', 'agile'];
export const STAT_BUILD_LABELS = {
    balanced: 'Balanced',
    striker: 'Striker',
    tank: 'Tank',
    agile: 'Agile',
};
export const MIN_STAT_VALUE = 1;
export const MAX_STAT_LEVEL = MAX_LEVEL;
/** Points above balanced (LV + 1) needed to count as specialized for perks and AI build cues (stat >= LV + 3). */
export let STAT_SPECIAL_LEAD = 2;
let STAT_POINTS_PER_LV = 4;
let STAT_CAP_BASE = 3;
let STAT_CAP_PER_LV = 2;
let VIT_DOT_REDUCTION = 1;
let DEF_DUMP_PENALTY = -0.05;
let DEF_CURVE_HALF_POINT = 20;
let SPECIALIZED_GUARD_MULT = 0.4;
let SPD_CLEAN_MOM_LEAD2 = 3;
let SPD_CLEAN_MOM_LEAD3 = 5;
let SPD_DUMP_CLEAN_MOM_PENALTY = -3;
let SPD_FLEE_BONUS_1 = 1;
let SPD_FLEE_BONUS_2 = 2;
let SPD_DUMP_FLEE_PENALTY = -1;
let SPD_SCOUT_AMBUSH_MULT = 0.5;
let SPD_SLOW_PARTY_AMBUSH_MULT = 1.35;
let SPD_SCOUT_LURK_BONUS = 1;

function clampStatLv(lv) {
    const n = Number(lv);
    return Number.isFinite(n) ? Math.min(MAX_STAT_LEVEL, Math.max(1, Math.floor(n))) : 1;
}

/** Total stat points available at a given level: 8 at LV 1 (+4 per level above 1). */
export function statBudgetForLv(lv = 1) {
    return STAT_POINTS_PER_LV * (clampStatLv(lv) + 1);
}

/** Maximum points allowed in any single stat at a given level: 5 at LV 1, 7 at LV 2, 13 at LV 5, 23 at LV 10. */
export function maxStatForLv(lv = 1) {
    return STAT_CAP_PER_LV * clampStatLv(lv) + STAT_CAP_BASE;
}

/** Normalizes loose AI or command build names onto one of STAT_BUILDS, or null if unrecognized. */
export function normalizeStatBuild(value) {
    const s = String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/[_\s]+/g, '-');
    if (!s) return null;
    if (['balanced', 'balance', 'even', 'all-rounder', 'allrounder', 'default'].includes(s)) return 'balanced';
    if (['striker', 'strike', 'power', 'powerhouse', 'attacker', 'offense', 'warrior', 'berserker', 'fighter', 'brawler'].includes(s))
        return 'striker';
    if (['tank', 'defender', 'defense', 'guardian', 'bulwark', 'knight', 'heavy', 'protector', 'sentinel'].includes(s))
        return 'tank';
    if (['agile', 'speed', 'speedster', 'fast', 'quick', 'rogue', 'scout', 'skirmisher', 'ranger', 'thief', 'assassin'].includes(s))
        return 'agile';
    return null;
}

/** Builds a complete, budget-accurate STR/VIT/DEF/SPD spread for a given level and archetype preset. */
export function defaultStatsForLv(lv = 1, build = 'balanced') {
    const l = clampStatLv(lv);
    const base = Math.max(MIN_STAT_VALUE, Math.floor(statBudgetForLv(l) / 4));
    const kind = normalizeStatBuild(build) ?? 'balanced';
    if (kind === 'balanced') {
        return sanitizeStatsForLv({ str: base, vit: base, def: base, spd: base }, l, { fillBudget: true });
    }
    const cap = maxStatForLv(l);
    const cut = Math.max(1, Math.floor((l + 1) / 2));
    const freed = 2 * cut;
    const primaryAdd = Math.min(cap - base, Math.max(2, Math.round((freed * 2) / 3)));
    const secondaryAdd = Math.max(0, freed - primaryAdd);
    if (kind === 'striker') {
        return sanitizeStatsForLv({ str: base + primaryAdd, vit: base - cut, def: base - cut, spd: base + secondaryAdd }, l);
    }
    if (kind === 'tank') {
        return sanitizeStatsForLv({ str: base - cut, vit: base + secondaryAdd, def: base + primaryAdd, spd: base - cut }, l);
    }
    return sanitizeStatsForLv({ str: base + secondaryAdd, vit: base - cut, def: base - cut, spd: base + primaryAdd }, l);
}

/** True when all four stats sit at the balanced baseline (LV + 1 each). */
export function isDefaultBalancedStats(stats, lv = 1) {
    if (!stats || typeof stats !== 'object') return true;
    const balanced = defaultStatsForLv(clampStatLv(lv), 'balanced');
    return STAT_KEYS.every((k) => Math.floor(Number(stats[k]) || 0) === balanced[k]);
}

/** Returns which preset build matches `stats` exactly at `lv`, or `'custom'` when manually tuned. */
export function detectStatBuild(stats, lv = 1) {
    if (!stats || typeof stats !== 'object') return 'balanced';
    const l = clampStatLv(lv);
    for (const build of STAT_BUILDS) {
        const preset = defaultStatsForLv(l, build);
        if (STAT_KEYS.every((k) => stats[k] === preset[k])) return build;
    }
    return 'custom';
}

/**
 * Validates and clamps a stat object against `[MIN_STAT_VALUE, maxStatForLv(lv)]` and `statBudgetForLv(lv)`.
 * Allows unspent points (`sum < budget`) unless `fillBudget` is true, so HUD `−` / `+` buttons can free and spend points step-by-step.
 */
export function sanitizeStatsForLv(raw, lv = 1, { fillBudget = false } = {}) {
    const l = clampStatLv(lv);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return defaultStatsForLv(l, 'balanced');
    }
    const cap = maxStatForLv(l);
    const budget = statBudgetForLv(l);
    const base = Math.max(MIN_STAT_VALUE, Math.floor(budget / 4));
    const out = {};
    for (const k of STAT_KEYS) {
        const n = Number(raw[k]);
        const v = Number.isFinite(n) ? Math.round(n) : base;
        out[k] = Math.min(cap, Math.max(MIN_STAT_VALUE, v));
    }
    let sum = STAT_KEYS.reduce((acc, k) => acc + out[k], 0);
    while (sum > budget) {
        let bestKey = null;
        for (const k of STAT_KEYS) {
            if (out[k] > MIN_STAT_VALUE && (!bestKey || out[k] > out[bestKey])) bestKey = k;
        }
        if (!bestKey) break;
        out[bestKey] -= 1;
        sum -= 1;
    }
    if (fillBudget && sum < budget) {
        let guard = 0;
        while (sum < budget && guard++ < 10000) {
            let lowestKey = null;
            for (const k of STAT_KEYS) {
                if (out[k] < cap && (!lowestKey || out[k] < out[lowestKey])) lowestKey = k;
            }
            if (!lowestKey) break;
            out[lowestKey] += 1;
            sum += 1;
        }
    }
    return out;
}

/** Number of unspent stat points remaining at `lv`. */
export function unspentStatPoints(stats, lv = 1) {
    const l = clampStatLv(lv);
    const budget = statBudgetForLv(l);
    const clean = sanitizeStatsForLv(stats, l);
    const spent = STAT_KEYS.reduce((acc, k) => acc + clean[k], 0);
    return Math.max(0, budget - spent);
}

/**
 * Updates a member's stats across a level change:
 * - Level-up (`newLv > oldLv`): auto-adds `+1 STR / +1 VIT / +1 DEF / +1 SPD` per level gained (preserving custom distribution and any unspent points).
 * - Level-down (`newLv < oldLv`): keeps preset archetypes exact or scales custom spreads proportionally into the lower budget.
 */
export function scaleStatsOnLevelChange(stats, oldLv = 1, newLv = 1) {
    const prevLv = clampStatLv(oldLv);
    const nextLv = clampStatLv(newLv);
    if (!stats || typeof stats !== 'object') return defaultStatsForLv(nextLv, 'balanced');
    const current = sanitizeStatsForLv(stats, prevLv);
    if (nextLv === prevLv) return current;
    if (nextLv > prevLv) {
        const delta = nextLv - prevLv;
        return sanitizeStatsForLv(
            {
                str: current.str + delta,
                vit: current.vit + delta,
                def: current.def + delta,
                spd: current.spd + delta,
            },
            nextLv,
        );
    }
    const matchingBuild = detectStatBuild(current, prevLv);
    if (matchingBuild !== 'custom') return defaultStatsForLv(nextLv, matchingBuild);
    const prevExtra = STAT_KEYS.map((k) => Math.max(0, current[k] - MIN_STAT_VALUE));
    const totalPrevExtra = prevExtra.reduce((a, b) => a + b, 0);
    const nextBudgetExtra = Math.max(0, statBudgetForLv(nextLv) - 4 * MIN_STAT_VALUE);
    if (totalPrevExtra <= 0 || nextBudgetExtra <= 0) return defaultStatsForLv(nextLv, 'balanced');
    const ratio = Math.min(1, nextBudgetExtra / totalPrevExtra);
    const scaled = {};
    STAT_KEYS.forEach((k, idx) => {
        scaled[k] = MIN_STAT_VALUE + Math.round(prevExtra[idx] * ratio);
    });
    return sanitizeStatsForLv(scaled, nextLv);
}

/** Max HP delta from VIT: 0 at VIT 2, -4 at VIT 1, +4 per point above 2 (matches +4 HP/LV at balanced VIT = LV + 1). */
export function vitHpBonus(vit = 2) {
    const n = Number(vit);
    const v = Number.isFinite(n) ? Math.min(maxStatForLv(MAX_STAT_LEVEL), Math.max(MIN_STAT_VALUE, Math.floor(n))) : 2;
    return HP_PER_LV * (v - 2);
}

/** Flat DoT tick reduction from specialized VIT (reduces BURNING / POISONED start-of-round tick by 1, min 1). */
export function vitDotReduction(vit = 2, lv = 1) {
    const l = clampStatLv(lv);
    const n = Number(vit);
    const v = Number.isFinite(n) ? Math.max(MIN_STAT_VALUE, Math.floor(n)) : 2;
    return v >= l + 1 + STAT_SPECIAL_LEAD ? VIT_DOT_REDUCTION : 0;
}

/**
 * Innate mitigation fraction from DEF stat (separate from equipped armor DEF, applied multiplicatively so mitigation never reaches 100%):
 * - DEF = 1 (dump): -0.05 (+5% incoming damage taken)
 * - DEF = 2 (LV 1 balanced): 0 (0% innate mitigation)
 * - DEF > 2: diminishing hyperbolic curve rewarding both natural level growth and specialized DEF investment.
 */
export function innateDefMitigation(def = 2, lv = 1) {
    const n = Number(def);
    const d = Number.isFinite(n) ? Math.min(maxStatForLv(MAX_STAT_LEVEL), Math.max(MIN_STAT_VALUE, Math.floor(n))) : 2;
    if (d <= 1) return DEF_DUMP_PENALTY;
    if (d === 2) return 0;
    const l = clampStatLv(lv);
    const pts = Math.max(0, d - 2);
    const spec = Math.max(0, d - (l + 1));
    const score = 0.5 * pts + spec;
    return score / (score + Math.max(1, DEF_CURVE_HALF_POINT));
}

/** Incoming damage multiplier for an active [DEFEND] guard: ×0.4 when DEF is specialized (DEF >= LV + 3), else GUARD_DAMAGE_MULT (×0.5). */
export function defGuardMultiplier(def = 2, lv = 1) {
    const l = clampStatLv(lv);
    const n = Number(def);
    const d = Number.isFinite(n) ? Math.max(MIN_STAT_VALUE, Math.floor(n)) : 2;
    return d >= l + 1 + STAT_SPECIAL_LEAD ? SPECIALIZED_GUARD_MULT : GUARD_DAMAGE_MULT;
}

/** Signed SPD lead relative to the balanced baseline (LV + 1): 0 when balanced, positive when specialized, negative when below baseline. */
export function spdLead(spd = 2, lv = 1) {
    const l = clampStatLv(lv);
    const n = Number(spd);
    const s = Number.isFinite(n) ? Math.min(maxStatForLv(MAX_STAT_LEVEL), Math.max(MIN_STAT_VALUE, Math.floor(n))) : 2;
    return s - (l + 1);
}

/** Bonus (or penalty) Momentum on clean/counter defenses from SPD: +3 at lead >= 2, +5 at lead >= 3, -3 on clean when SPD = 1. */
export function spdDefenseMomentumBonus(spd = 2, lv = 1, verdict = 'clean') {
    if (verdict !== 'clean' && verdict !== 'counter') return 0;
    const n = Number(spd);
    const s = Number.isFinite(n) ? Math.max(MIN_STAT_VALUE, Math.floor(n)) : 2;
    if (s <= 1) return verdict === 'clean' ? SPD_DUMP_CLEAN_MOM_PENALTY : 0;
    const lead = spdLead(s, lv);
    if (lead >= STAT_SPECIAL_LEAD + 1) return SPD_CLEAN_MOM_LEAD3;
    if (lead >= STAT_SPECIAL_LEAD) return SPD_CLEAN_MOM_LEAD2;
    return 0;
}

/** Modifier added to 1d6 FLEE rolls from the acting member's SPD: +1 at lead >= 2 (or SPD >= 6), +2 at lead >= 4 (or SPD >= 10), -1 at SPD = 1. */
export function spdFleeBonus(spd = 2, lv = 1) {
    const n = Number(spd);
    const s = Number.isFinite(n) ? Math.max(MIN_STAT_VALUE, Math.floor(n)) : 2;
    if (s <= 1) return SPD_DUMP_FLEE_PENALTY;
    const lead = spdLead(s, lv);
    if (lead >= STAT_SPECIAL_LEAD + 2 || s >= 10) return SPD_FLEE_BONUS_2;
    if (lead >= STAT_SPECIAL_LEAD || s >= 6) return SPD_FLEE_BONUS_1;
    return 0;
}

/** Multiplier on random enemy ambush chance based on the party's best SPD lead (halved when an agile scout has lead >= 2; +35% if whole party is slow). */
export function spdAmbushChanceMult(bestLead = 0, allSlow = false) {
    if (bestLead >= STAT_SPECIAL_LEAD) return SPD_SCOUT_AMBUSH_MULT;
    if (allSlow && bestLead < 0) return SPD_SLOW_PARTY_AMBUSH_MULT;
    return 1;
}

/** Extra roaming/lurking turns granted on spotted ON-FIELD encounters when the party has an agile scout (lead >= 2). */
export function spdOnFieldLurkBonus(bestLead = 0) {
    return bestLead >= STAT_SPECIAL_LEAD ? SPD_SCOUT_LURK_BONUS : 0;
}

/**
 * Qualitative, number-free build traits for AI prompt cues (emits empty traits for balanced stats so prompts stay compact).
 */
export function describeMemberBuildTraits(stats, lv = 1) {
    const l = clampStatLv(lv);
    const clean = sanitizeStatsForLv(stats, l);
    const highAt = l + 1 + STAT_SPECIAL_LEAD;
    const high = {
        str: clean.str >= highAt,
        vit: clean.vit >= highAt,
        def: clean.def >= highAt,
        spd: clean.spd >= highAt,
    };
    const dumped = {
        str: clean.str <= 1,
        vit: clean.vit <= 1,
        def: clean.def <= 1,
        spd: clean.spd <= 1,
    };
    const traits = [];
    if (high.str) traits.push('powerhouse');
    else if (dumped.str) traits.push('light-hitting');
    if (high.vit && high.def) traits.push('heavily built');
    else {
        if (high.vit) traits.push('hardy');
        else if (dumped.vit) traits.push('glass-jawed');
        if (high.def) traits.push('heavily built');
        else if (dumped.def) traits.push('fragile guard');
    }
    if (high.spd) traits.push('agile');
    else if (dumped.spd) traits.push('heavy-footed');
    return { traits, high, dumped };
}

// ---------- Master Config Live Sync ----------

export function syncRulesFromMasterConfig(cfg = MASTER_CONFIG) {
    const b = cfg?.balance;
    if (!b) return;
    const p = b.party ?? {};
    const cs = b.stats ?? {};
    const e = b.enemies ?? {};
    const m = b.momentum ?? {};
    const c = b.combat ?? {};
    const d = b.diplomacy ?? {};
    const ec = b.economy ?? {};

    if (Number.isFinite(p.maxCompanions)) MAX_COMPANIONS = Math.max(0, Math.trunc(p.maxCompanions));
    if (Number.isFinite(p.maxCompanionLimit)) MAX_COMPANION_LIMIT = Math.max(1, Math.trunc(p.maxCompanionLimit));
    if (Number.isFinite(p.hpPerLv)) HP_PER_LV = p.hpPerLv;
    if (Number.isFinite(p.defaultPcMaxHp)) DEFAULT_PC_MAX_HP = p.defaultPcMaxHp;
    if (Number.isFinite(p.xpPerLvStep)) XP_PER_LV_STEP = Math.max(1, Math.trunc(p.xpPerLvStep));
    if (Number.isFinite(p.pcAtkPerLv)) PC_ATK_PER_LV = p.pcAtkPerLv;
    if (Number.isFinite(p.companionAtkPerLv)) COMPANION_ATK_PER_LV = p.companionAtkPerLv;
    if (Number.isFinite(p.companionHpShare)) COMPANION_HP_SHARE = p.companionHpShare;
    if (Number.isFinite(p.underdogXpPerLv)) UNDERDOG_XP_PER_LV = p.underdogXpPerLv;
    if (Number.isFinite(p.maxUnderdogXpMult)) MAX_UNDERDOG_XP_MULT = p.maxUnderdogXpMult;
    if (Number.isFinite(p.maxRelativeLvOffset)) MAX_RELATIVE_LV_OFFSET = Math.max(0, Math.trunc(p.maxRelativeLvOffset));

    if (Number.isFinite(cs.specialLead)) STAT_SPECIAL_LEAD = Math.max(1, Math.trunc(cs.specialLead));
    if (Number.isFinite(cs.pointsPerLv)) STAT_POINTS_PER_LV = Math.max(2, Math.trunc(cs.pointsPerLv));
    if (Number.isFinite(cs.capBase)) STAT_CAP_BASE = Math.max(1, Math.trunc(cs.capBase));
    if (Number.isFinite(cs.capPerLv)) STAT_CAP_PER_LV = Math.max(1, Math.trunc(cs.capPerLv));
    if (Number.isFinite(cs.vitDotReduction)) VIT_DOT_REDUCTION = Math.max(0, Math.trunc(cs.vitDotReduction));
    if (Number.isFinite(cs.defDumpPenalty)) DEF_DUMP_PENALTY = cs.defDumpPenalty;
    if (Number.isFinite(cs.defCurveHalfPoint)) DEF_CURVE_HALF_POINT = Math.max(1, cs.defCurveHalfPoint);
    if (Number.isFinite(cs.specializedGuardMult)) SPECIALIZED_GUARD_MULT = cs.specializedGuardMult;
    if (Number.isFinite(cs.spdCleanMomLead2)) SPD_CLEAN_MOM_LEAD2 = Math.trunc(cs.spdCleanMomLead2);
    if (Number.isFinite(cs.spdCleanMomLead3)) SPD_CLEAN_MOM_LEAD3 = Math.trunc(cs.spdCleanMomLead3);
    if (Number.isFinite(cs.spdDumpCleanMomPenalty)) SPD_DUMP_CLEAN_MOM_PENALTY = Math.trunc(cs.spdDumpCleanMomPenalty);
    if (Number.isFinite(cs.spdFleeBonus1)) SPD_FLEE_BONUS_1 = Math.trunc(cs.spdFleeBonus1);
    if (Number.isFinite(cs.spdFleeBonus2)) SPD_FLEE_BONUS_2 = Math.trunc(cs.spdFleeBonus2);
    if (Number.isFinite(cs.spdDumpFleePenalty)) SPD_DUMP_FLEE_PENALTY = Math.trunc(cs.spdDumpFleePenalty);
    if (Number.isFinite(cs.spdScoutAmbushMult)) SPD_SCOUT_AMBUSH_MULT = cs.spdScoutAmbushMult;
    if (Number.isFinite(cs.spdSlowPartyAmbushMult)) SPD_SLOW_PARTY_AMBUSH_MULT = cs.spdSlowPartyAmbushMult;
    if (Number.isFinite(cs.spdScoutLurkBonus)) SPD_SCOUT_LURK_BONUS = Math.max(0, Math.trunc(cs.spdScoutLurkBonus));

    const uiStats = cfg?.uiText?.stats;
    if (uiStats?.labels) Object.assign(STAT_LABELS, deepClone(uiStats.labels));
    if (uiStats?.builds) Object.assign(STAT_BUILD_LABELS, deepClone(uiStats.builds));

    if (e.enemyGrowthPerLv) Object.assign(ENEMY_GROWTH_PER_LV, deepClone(e.enemyGrowthPerLv));
    if (e.outnumberedHpPerAlly) Object.assign(OUTNUMBERED_HP_PER_ALLY, deepClone(e.outnumberedHpPerAlly));
    if (Number.isFinite(e.maxOutnumberedHpMult)) MAX_OUTNUMBERED_HP_MULT = e.maxOutnumberedHpMult;
    if (e.enemyHp) Object.assign(ENEMY_HP, deepClone(e.enemyHp));
    if (e.enemySize) Object.assign(ENEMY_SIZE, deepClone(e.enemySize));
    if (e.attackPower) Object.assign(ATTACK_POWER, deepClone(e.attackPower));
    if (Number.isFinite(e.sweepDamageMult)) SWEEP_DAMAGE_MULT = e.sweepDamageMult;
    if (Number.isFinite(e.enemyLvAdvantagePerLv)) ENEMY_LV_ADVANTAGE_PER_LV = e.enemyLvAdvantagePerLv;
    if (Number.isFinite(e.enemyLvDisadvantagePerLv)) ENEMY_LV_DISADVANTAGE_PER_LV = e.enemyLvDisadvantagePerLv;
    if (Number.isFinite(e.minEnemyLvMult)) MIN_ENEMY_LV_MULT = e.minEnemyLvMult;
    if (Number.isFinite(e.ambushChance)) AMBUSH_CHANCE = e.ambushChance;
    if (Number.isFinite(e.enemyTraitChance)) ENEMY_TRAIT_CHANCE = e.enemyTraitChance;
    if (Number.isFinite(e.nemesisReturnChance)) NEMESIS_RETURN_CHANCE = e.nemesisReturnChance;

    if (Number.isFinite(m.guardMomentumGain)) GUARD_MOMENTUM_GAIN = m.guardMomentumGain;
    if (Number.isFinite(m.ambushMomentumGain)) AMBUSH_MOMENTUM_GAIN = m.ambushMomentumGain;
    if (Number.isFinite(m.variedDefenseBonus)) VARIED_DEFENSE_BONUS = m.variedDefenseBonus;
    if (Number.isFinite(m.markedHitMomentumBonus)) MARKED_HIT_MOMENTUM_BONUS = m.markedHitMomentumBonus;
    if (Array.isArray(m.creativeSkillRefunds) && m.creativeSkillRefunds.length === 3) {
        CREATIVE_SKILL_REFUNDS.splice(0, 3, ...m.creativeSkillRefunds);
    }
    if (m.teamSkillMults) Object.assign(TEAM_SKILL_MULTS, deepClone(m.teamSkillMults));
    if (Number.isFinite(m.teamSkillGuardedMult)) TEAM_SKILL_GUARDED_MULT = m.teamSkillGuardedMult;
    if (Number.isFinite(m.teamQuickPartyHeal)) TEAM_QUICK_PARTY_HEAL = m.teamQuickPartyHeal;
    if (Number.isFinite(m.adaptedSkillMult)) ADAPTED_SKILL_MULT = m.adaptedSkillMult;
    if (m.synergyMults) Object.assign(SYNERGY_MULTS, deepClone(m.synergyMults));

    if (c.fightVerdicts) Object.assign(FIGHT_VERDICTS, deepClone(c.fightVerdicts));
    if (c.defenseVerdicts) Object.assign(DEFENSE_VERDICTS, deepClone(c.defenseVerdicts));
    if (Number.isFinite(c.sensitiveGlancingMult)) SENSITIVE_GLANCING_MULT = c.sensitiveGlancingMult;
    if (Number.isFinite(c.submissiveGlancingMult)) SUBMISSIVE_GLANCING_MULT = c.submissiveGlancingMult;
    if (Number.isFinite(c.counterDamageMult)) COUNTER_DAMAGE_MULT = c.counterDamageMult;
    if (Number.isFinite(c.riposteCounterMult)) RIPOSTE_COUNTER_MULT = c.riposteCounterMult;
    if (Number.isFinite(c.guardDamageMult)) GUARD_DAMAGE_MULT = c.guardDamageMult;
    if (Number.isFinite(c.defenseLogSize)) DEFENSE_LOG_SIZE = Math.max(1, Math.trunc(c.defenseLogSize));
    if (Number.isFinite(c.fightStreakBaseChance)) FIGHT_STREAK_BASE_CHANCE = c.fightStreakBaseChance;
    if (Number.isFinite(c.fightStreakStepChance)) FIGHT_STREAK_STEP_CHANCE = c.fightStreakStepChance;
    if (Number.isFinite(c.fightStreakMaxChance)) FIGHT_STREAK_MAX_CHANCE = c.fightStreakMaxChance;
    if (Number.isFinite(c.rangedGuardedMult)) RANGED_GUARDED_MULT = c.rangedGuardedMult;

    const pos = c.positioning ?? {};
    if (Number.isFinite(pos.fightVsFarMult)) FIGHT_VS_FAR_MULT = pos.fightVsFarMult;
    if (Number.isFinite(pos.fightFromCoverMult)) FIGHT_FROM_COVER_MULT = pos.fightFromCoverMult;
    if (Number.isFinite(pos.skillMeleeFromCoverMult)) SKILL_MELEE_FROM_COVER_MULT = pos.skillMeleeFromCoverMult;
    if (Number.isFinite(pos.shootCrowdedMult)) SHOOT_CROWDED_MULT = pos.shootCrowdedMult;
    if (Number.isFinite(pos.shootFarMult)) SHOOT_FAR_MULT = pos.shootFarMult;
    if (Number.isFinite(pos.shootVsCoverMult)) SHOOT_VS_COVER_MULT = pos.shootVsCoverMult;
    if (Number.isFinite(pos.skillRangedVsCoverMult)) SKILL_RANGED_VS_COVER_MULT = pos.skillRangedVsCoverMult;
    if (Number.isFinite(pos.coverRangedTakeMult)) COVER_RANGED_TAKE_MULT = pos.coverRangedTakeMult;
    if (Number.isFinite(pos.coverMeleeTakeMult)) COVER_MELEE_TAKE_MULT = pos.coverMeleeTakeMult;
    if (Number.isFinite(pos.backlineScreenedMeleeMult)) BACKLINE_SCREENED_MELEE_MULT = pos.backlineScreenedMeleeMult;

    const st = c.statuses ?? {};
    if (Number.isFinite(st.maxStatusTurns)) MAX_STATUS_TURNS = Math.max(1, Math.trunc(st.maxStatusTurns));
    if (Array.isArray(st.tickDamage) && st.tickDamage.length === 2) TICK_DAMAGE.splice(0, 2, ...st.tickDamage);
    if (Number.isFinite(st.bleedShare)) BLEED_SHARE = st.bleedShare;
    if (Number.isFinite(st.regenShare)) REGEN_SHARE = st.regenShare;
    if (Number.isFinite(st.aphrodisiacMomentumDrain)) APHRODISIAC_MOMENTUM_DRAIN = st.aphrodisiacMomentumDrain;
    if (st.confusedOdds) Object.assign(CONFUSED_ODDS, deepClone(st.confusedOdds));
    if (Array.isArray(st.confusedDamage) && st.confusedDamage.length === 2) CONFUSED_DAMAGE.splice(0, 2, ...st.confusedDamage);

    if (d.fleeMinRoll) Object.assign(FLEE_MIN_ROLL, deepClone(d.fleeMinRoll));
    if (d.resolveVerdicts) Object.assign(RESOLVE_VERDICTS, deepClone(d.resolveVerdicts));
    if (d.resolveMomentumGain) Object.assign(RESOLVE_MOMENTUM_GAIN, deepClone(d.resolveMomentumGain));
    if (d.resolveCaps) Object.assign(RESOLVE_CAPS, deepClone(d.resolveCaps));
    if (Number.isFinite(d.maxResolveStatusBonus)) MAX_RESOLVE_STATUS_BONUS = d.maxResolveStatusBonus;

    if (typeof ec.defaultCurrency === 'string') DEFAULT_CURRENCY = ec.defaultCurrency;
    if (Number.isFinite(ec.defaultRewardBase)) DEFAULT_REWARD_BASE = ec.defaultRewardBase;
    if (ec.rewardMultiplier) Object.assign(REWARD_MULTIPLIER, deepClone(ec.rewardMultiplier));
    if (ec.itemDropChance) Object.assign(ITEM_DROP_CHANCE, deepClone(ec.itemDropChance));
    if (Number.isFinite(ec.itemHealCap)) ITEM_HEAL_CAP = ec.itemHealCap;
    if (Number.isFinite(ec.minItemHealCap)) MIN_ITEM_HEAL_CAP = ec.minItemHealCap;
    if (Number.isFinite(ec.offensiveItemBasePower)) ITEM_BASE_POWER = ec.offensiveItemBasePower;
    if (Number.isFinite(ec.offensiveItemAreaMult)) ITEM_AREA_MULT = ec.offensiveItemAreaMult;
    if (Number.isFinite(ec.defMitigationPerPoint)) DEF_MITIGATION_PER_POINT = ec.defMitigationPerPoint;
    if (Number.isFinite(ec.maxTotalDef)) MAX_TOTAL_DEF = ec.maxTotalDef;
    if (ec.gearTierRanges) Object.assign(GEAR_TIER_RANGES, deepClone(ec.gearTierRanges));
}

syncRulesFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncRulesFromMasterConfig);

