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
    'NORMAL BATTLE': 0.3,
    'MINI-BOSS': 0.42,
    BOSS: 0.6,
    'CLIMAX BATTLE': 0.65,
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
export const DEFENSE_VERDICTS = { full: 1, glancing: 0.65, clean: 0, counter: 0 };
export const SENSITIVE_GLANCING_MULT = 0.85;
export const AMBUSH_CHANCE = 0.3;
export const ENEMY_TRAIT_CHANCE = 0.3;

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
];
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
];
export const NSFW_ENEMY_STATUSES = [
    'LUST-DRUNK',
    'TEASED',
    'SATISFIED',
    'ENTHRALLED',
    'UNDRESSED',
];
export const TICK_STATUSES = ['BURNING', 'POISONED', 'APHRODISIAC'];
export const TICK_DAMAGE = [2, 4];
export const BLEED_SHARE = 0.1;
export const REGEN_SHARE = 0.1;
export const APHRODISIAC_MOMENTUM_DRAIN = 10;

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
    GUARDED: 'Receives half damage (non-armored stances also deal half damage); cracked by SKILL hits, counters, CORRODED, PROVOKED, or UNDRESSED.',
    FLUSTERED: 'Deals ×0.85 damage (in NSFW mode, re-applying upgrades to LUST-DRUNK).',
    CHARMED: 'Deals ×0.85 damage.',
    ENRAGED: 'Deals ×1.25 damage.',
    RATTLED: 'FIGHT damage ×0.75.',
    EXHAUSTED: 'FIGHT damage ×0.75 (lingers after being DOWNED until cured or rested).',
    BRACED: 'The next hit taken deals ×0.5. Used up by that hit.',
    FOCUSED: 'Wider defense timing: the AI judges clean and counter defenses more generously.',
    'OFF-BALANCE': 'Takes ×1.25 FIGHT damage, and its next attack is clumsier.',
    DISTRACTED: 'Its attack deals ×0.85 and is simpler (no follow-up, feint or hazard).',
    FEAR: "Skips its attack. Doesn't work on MINI-BOSS or stronger enemies.",
    REGENERATING: 'Restores 10% max HP at the start of each round.',
    SURGING: 'Doubles Momentum gained from attacks and defenses.',
    RIPOSTE: 'Counter damage ×1.5; a clean defense automatically triggers a counter-strike (used up).',
    TAUNTING: 'Draws single-target enemy attacks and takes ×0.75 damage.',
    CONCEALED: 'Avoids single-target attacks while allies stand; next attack deals ×1.5 (used up).',
    SUNDERED: 'Takes ×1.35 damage from incoming attacks.',
    SILENCED: 'Cannot use SKILL commands until it wears off.',
    MARKED: 'Takes ×1.25 damage and grants +10 bonus Momentum when hit or countered.',
    PROVOKED: 'Forced to target the provoker with single-target attacks and drops GUARDED.',
    CORRODED: 'Drops GUARDED and takes ×1.35 damage.',
    SLOWED: 'Cannot use multi-target ALL sweeps; single-target attacks only.',
    AROUSED: 'Takes ×1.25 pleasure damage and gains +5 bonus Momentum. Re-applying upgrades to ON-THE-EDGE.',
    'ON-THE-EDGE': 'Takes ×1.5 pleasure damage; defenses are judged strictly.',
    STRIPPED: 'Clothing compromised: takes ×1.25 pleasure damage.',
    APHRODISIAC: `Takes ${TICK_DAMAGE[0]}–${TICK_DAMAGE[1]} pleasure damage and loses ${APHRODISIAC_MOMENTUM_DRAIN} Momentum each round.`,
    HYPNOTIZED: 'FIGHT damage ×0.5 and cannot counter-attack during defense.',
    EDGED: 'Momentum is capped at 75 (blocks Ultimate skills).',
    SHAMED: 'FIGHT damage ×0.75 and cannot DEMAND SURRENDER.',
    SENSITIVE: 'Glancing defenses take ×0.85 damage instead of ×0.65.',
    'LUST-DRUNK': 'Deals ×1.2 reckless pleasure damage, but raises surrender line by +15%.',
    TEASED: 'Raises surrender line by +10% and makes persuade/intimidate skills ×1.5 stronger.',
    SATISFIED: 'Deals ×0.5 damage and cannot use multi-target ALL attacks.',
    ENTHRALLED: 'Skips attacking in NORMAL and MINI-BOSS fights (deals ×0.75 in BOSS/CLIMAX).',
    UNDRESSED: 'Drops GUARDED, takes ×1.25 damage, and deals ×0.8 attack damage.',
};

/** One status explained, for a party member or an enemy. */
export function statusInfo(status, isEnemy = false) {
    const name = String(status ?? '').toUpperCase();
    if (name === 'BOUND')
        return isEnemy
            ? "Takes ×1.15 FIGHT damage, and can't dodge, flee or charge."
            : "Can't move: only BLOCK, ITEM or an ally's help work as defenses.";
    if (name === 'BLEEDING')
        return `Takes 10% max HP damage at the start of each round${isEnemy ? ' (never below 1 HP)' : ' (cured by healing items)'}.`;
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

export const EQUIP_SLOTS = ['weapon', 'armor', 'accessory'];
export const EQUIP_TIERS = ['common', 'uncommon', 'rare', 'epic'];
export const SLOT_ICONS = { weapon: '⚔', armor: '🛡', accessory: '◈' };
export const SLOT_LABELS = { weapon: 'Weapon', armor: 'Armor', accessory: 'Accessory' };

/** Each point of DEF reduces incoming enemy hit damage by 6%, capped at 7 total DEF (42% reduction). */
export const DEF_MITIGATION_PER_POINT = 0.06;
export const MAX_TOTAL_DEF = 7;

export const GEAR_TIER_RANGES = {
    common: { weaponAtk: [1, 2], armorDef: [1, 2], accStat: [1, 1], chance: 30 },
    uncommon: { weaponAtk: [2, 3], armorDef: [2, 3], accStat: [1, 2], chance: 35 },
    rare: { weaponAtk: [3, 4], armorDef: [3, 4], accStat: [2, 2], chance: 45 },
    epic: { weaponAtk: [4, 6], armorDef: [4, 5], accStat: [2, 3], chance: 55 },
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

