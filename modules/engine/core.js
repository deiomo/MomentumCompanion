// Momentum combat engine: replays the chat's RPG tags into one authoritative game state.
// Pure module (no SillyTavern imports) so it can be tested in Node.

import {
    PC_ALIASES, PLACEHOLDER_NAMES, RESERVED_COMBAT_NAMES, nameChange, identityReports, separated, setLife, deceased,
    attributedReveals, canonicalName, revealSource, renameProblem, renameInCombat,
} from './npcIdentity.js';
import { currencyAliases, setCurrency, tradeEvents, wholeAmount } from './economy.js';
import {
    applyShopFix,
    applyShopRestock,
    applyShopTag,
    cloneShops,
    findShopForScene,
    normalizeShop,
    parseDayNumber,
    recordShopBuyback,
    shopKey,
} from './shops.js';
import { familiarOffense, offensiveFields, offensiveLabel, itemStatus } from './offensiveItems.js';
import { readChanges, readImpacts } from './aiOutcomes.js';
import * as M from './momentum.js';
import * as R from './rules.js';
import { MASTER_CONFIG, onMasterConfigChange } from '../masterConfig.js';
import {
    applyEvasionCap, assessDefense, defenseInputs, defenseText, evaluateDefenseEvasion,
    formatEvasionLog, logDefenses, resolveDefenseVerdict, shouldDowngrade,
} from './defense.js';
import { parseSheets } from '../trackers/schema.js';
import { replayMessages } from '../replay.js';
import { lastAiReplyBefore, resolveSelectedChoice } from './choices.js';
import { turnSeed, setTurnRules, turnRules } from './turnRules.js';
import { HOLD_REPLIES, encounterLine, rollEncounter } from './encounters.js';
import { chatDefaults, chatRules, actionClause, retractedAction, withheldAction, itemPostponed, protectiveStance, pendingDecision, playerEvents } from './interpretation.js';
import { identityKey, exactMatches, rosterMatches, numberedRole, storyIndex, isSystemMessage, isOutOfCharacter, nameKey, NO_SPACES, textOf } from './text.js';

import { parseTags, hashString, identityProse, liveProse, THINK_BLOCK } from './tags.js';
export { TAG_NAMES, parseTags, hashString, identityProse } from './tags.js';
import { changedPlace, placeProfile } from '../trackers/profiles.js';
import { validateReplayFixes } from '../trackers/core.js';

const MAX_ITEM_QTY = 999;
const MAX_BATTLE_ENEMIES = 32;

export function makeRng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const rollInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const toInt = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number) : null;
};
const cleanText = (value, max = 60) =>
    textOf(value)
        .replace(/[\r\n<>]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
const norm = nameKey;
const MYSTERY_NAME_RE = /^\s*\?{2,}\s*$/;
const cleanQueryName = (value, max = 40) => {
    if (typeof value === 'string' && MYSTERY_NAME_RE.test(value)) return 'Unknown Stranger';
    const cleaned = cleanText(value, max);
    if (!cleaned || PLACEHOLDER_NAMES.has(cleaned.toLowerCase())) return '';
    return cleaned;
};
const cleanEntityName = (value, max = 40) => {
    if (typeof value === 'number') return '';
    if (typeof value === 'string' && MYSTERY_NAME_RE.test(value)) return 'Unknown Stranger';
    const cleaned = cleanText(value, max);
    if (!cleaned || !norm(cleaned) || /^-\d+(?:\.\d+)?$/.test(cleaned)) return '';
    if (RESERVED_COMBAT_NAMES.has(cleaned.toLowerCase())) return '';
    return cleaned;
};
const cleanItemName = (value, max = 40) => {
    if (typeof value === 'number') return '';
    const cleaned = cleanText(value, max);
    if (!cleaned || (!norm(cleaned) && !/\p{Extended_Pictographic}/u.test(cleaned)) || /^-\d+(?:\.\d+)?$/.test(cleaned)) return '';
    if (PLACEHOLDER_NAMES.has(cleaned.toLowerCase())) return '';
    return cleaned;
};
const isBoolTrue = (val) => val === true || /^(true|yes|1)$/i.test(String(val ?? '').trim());
const isBoolFalse = (val) => val === false || /^(false|no|0)$/i.test(String(val ?? '').trim());

// ---------- state ----------

function emptyEquipment() {
    return { weapon: null, ranged: null, armor: null, accessory: null };
}

export function ensureEquipment(member) {
    if (!member || typeof member !== 'object') return emptyEquipment();
    if (!member.equipment || typeof member.equipment !== 'object' || Array.isArray(member.equipment)) {
        member.equipment = emptyEquipment();
    } else {
        for (const slot of R.EQUIP_SLOTS) {
            if (!(slot in member.equipment)) member.equipment[slot] = null;
        }
    }
    return member.equipment;
}

export function equippedItems(member) {
    const eq = member?.equipment;
    if (!eq || typeof eq !== 'object') return [];
    return R.EQUIP_SLOTS.map((slot) => eq[slot]).filter((item) => item && typeof item === 'object' && item.name);
}

const RANGED_SKILL_RE =
    /\b(shoot|shots?|fire|firing|snipe|sniping|volley|arrow|arrows|bolt|bolts|bullet|bullets|ricochet|aim|aiming|bow|longbow|shortbow|crossbow|gun|pistol|rifle|revolver|shotgun|carbine|musket|blaster|sling|slingshot|shuriken|kunai|chakram|javelin|boomerang|blowgun|throw|throwing|hurl|hurling|dart|darts|piercing\s+shot|headshot|quickdraw|fan\s+the\s+hammer)\b/i;

function activeOffensiveItems(member, mode = 'melee') {
    const eq = member?.equipment;
    if (!eq || typeof eq !== 'object') return [];
    if (member?.statuses?.DISARMED > 0) {
        return [eq.armor, eq.accessory].filter((item) => item && typeof item === 'object' && item.name);
    }
    const weaponItem = eq.weapon?.name ? eq.weapon : null;
    const rangedItem = eq.ranged?.name ? eq.ranged : null;
    let primary = null;
    if (mode === 'ranged') {
        primary = rangedItem;
    } else if (mode === 'best') {
        const wAtk = weaponItem ? Math.max(0, toInt(weaponItem.atk) ?? 0) : -1;
        const rAtk = rangedItem ? Math.max(0, toInt(rangedItem.atk) ?? 0) : -1;
        primary = rAtk > wAtk ? rangedItem : (weaponItem ?? rangedItem);
    } else {
        primary = weaponItem;
    }
    return [primary, eq.armor, eq.accessory].filter((item) => item && typeof item === 'object' && item.name);
}

/** Chooses 'ranged' vs 'melee' offensive gear for a SKILL based on equipped slots and skill text. */
export function skillAttackMode(member, skillText = '') {
    const text = String(skillText ?? '');
    if (member?.statuses?.DISARMED > 0) {
        return RANGED_SKILL_RE.test(text) ? 'ranged' : 'melee';
    }
    const eq = member?.equipment;
    const hasRanged = Boolean(eq?.ranged?.name);
    if (!hasRanged) return 'melee';
    const hasMelee = Boolean(eq?.weapon?.name);
    if (!hasMelee) return 'ranged';
    if (RANGED_SKILL_RE.test(text)) return 'ranged';
    const rangedName = cleanText(eq.ranged.name, 40).toLowerCase();
    if (rangedName && text.toLowerCase().includes(rangedName)) return 'ranged';
    return 'melee';
}

export function memberAtkBonus(member, { mode = 'melee' } = {}) {
    return activeOffensiveItems(member, mode).reduce((sum, item) => sum + Math.max(0, toInt(item.atk) ?? 0), 0);
}

/** Total ranged ATK bonus when a ranged weapon is equipped (0 if no ranged weapon is equipped). */
export function memberRangedBonus(member) {
    if (!member?.equipment?.ranged?.name) return 0;
    return memberAtkBonus(member, { mode: 'ranged' });
}

export function memberDefBonus(member) {
    const total = equippedItems(member).reduce((sum, item) => sum + Math.max(0, toInt(item.def) ?? 0), 0);
    return clamp(total, 0, R.MAX_TOTAL_DEF);
}

export function memberAllResists(member) {
    const set = new Set();
    for (const item of equippedItems(member)) {
        if (Array.isArray(item.resist)) {
            for (const st of item.resist) if (st) set.add(st);
        }
    }
    return [...set];
}

export function memberResistingGear(member, status) {
    if (!status || (!R.PARTY_DEBUFFS.includes(status) && !R.NSFW_PARTY_DEBUFFS.includes(status))) return null;
    for (const item of equippedItems(member)) {
        if (Array.isArray(item.resist) && item.resist.includes(status)) return item;
    }
    return null;
}

export function memberInflicts(state, member, { mode = 'melee' } = {}) {
    const allowed = state?.nsfw ? [...R.ENEMY_STATUSES, ...R.NSFW_ENEMY_STATUSES] : R.ENEMY_STATUSES;
    const out = [];
    for (const item of activeOffensiveItems(member, mode)) {
        if (!item.inflict || !allowed.includes(item.inflict) || item.inflict === 'GUARDED') continue;
        if (item.inflict === 'FEAR' && state?.combat && state.combat.cls !== 'NORMAL BATTLE') continue;
        out.push({ status: item.inflict, chance: clamp(toInt(item.chance) ?? 35, 1, 100), name: item.name });
    }
    return out;
}

const PRESET_SKILL_SCOPES = ['enemy', 'all', 'self', 'ally', 'party'];
let MAX_PRESET_SKILLS = 12;
function syncCoreLimitsFromMaster(cfg = MASTER_CONFIG) {
    const n = cfg?.balance?.momentum?.maxPresetSkills;
    if (Number.isFinite(n)) MAX_PRESET_SKILLS = clamp(Math.trunc(n), 1, 30);
}
syncCoreLimitsFromMaster(MASTER_CONFIG);
onMasterConfigChange(syncCoreLimitsFromMaster);

function normalizeSkillTierIndex(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return clamp(Math.trunc(raw), 0, 2);
    const s = String(raw ?? '').trim().toLowerCase();
    if (s === '0' || s === 'quick' || s === 'q' || s === '25') return 0;
    if (s === '1' || s === 'strong' || s === 's' || s === '50') return 1;
    if (s === '2' || s === 'ultimate' || s === 'ult' || s === 'u' || s === '100') return 2;
    return 0;
}

function normalizeSkillScope(raw) {
    const s = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (s === 'all' || s === 'allenemies' || s === 'aoe' || s === 'group' || s === 'foes') return 'all';
    if (s === 'self' || s === 'me') return 'self';
    if (s === 'ally' || s === 'teammate' || s === 'friend') return 'ally';
    if (s === 'party' || s === 'allallies' || s === 'team') return 'party';
    return 'enemy';
}

function normalizePresetSkill(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = cleanText(raw.name, 48);
    if (!name) return null;
    const tier = normalizeSkillTierIndex(raw.tier);
    const scope = normalizeSkillScope(raw.scope ?? raw.target);
    const description = cleanText(raw.description ?? raw.desc ?? '', 240);
    return { name, tier, scope, description };
}

export function ensurePresetSkills(member) {
    if (!member || typeof member !== 'object') return [];
    if (!Array.isArray(member.skills)) {
        member.skills = [];
        return member.skills;
    }
    const seen = new Set();
    const clean = [];
    for (const raw of member.skills) {
        const entry = normalizePresetSkill(raw);
        if (!entry) continue;
        const key = identityKey(entry.name);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        clean.push(entry);
        if (clean.length >= MAX_PRESET_SKILLS) break;
    }
    member.skills = clean;
    return member.skills;
}

function makeMember(name, maxHp, pc = false, level = 1) {
    const lv = Math.max(1, Math.floor(Number(level) || 1));
    return {
        momentum: 0,
        recent: [],
        skills: [],
        name,
        hp: maxHp,
        maxHp,
        level: lv,
        xp: 0,
        lvBonus: 0,
        stats: R.defaultStatsForLv(lv, 'balanced'),
        statuses: {},
        clothing: '',
        equipment: emptyEquipment(),
        formation: R.DEFAULT_POSITION,
        pos: R.DEFAULT_POSITION,
        downed: false,
        pc,
    };
}

export function characterStatsActive(state) {
    return state?.characterStats !== false;
}

export function ensureMemberStats(member, state = null) {
    const lv = getMemberLv(member, state);
    if (!member || typeof member !== 'object') return R.defaultStatsForLv(lv, 'balanced');
    member.stats = R.sanitizeStatsForLv(member.stats, lv);
    return member.stats;
}

export function memberEffectiveStats(state, member) {
    const lv = getMemberLv(member, state);
    if (!characterStatsActive(state)) return R.defaultStatsForLv(lv, 'balanced');
    return R.sanitizeStatsForLv(member?.stats, lv);
}

export function memberFightPower(state, member) {
    const lv = getMemberLv(member, state);
    if (!characterStatsActive(state)) return R.fightPower(lv, Boolean(member?.pc));
    const st = memberEffectiveStats(state, member);
    return R.fightPower(lv, Boolean(member?.pc), st.str);
}

function memberBaseHp(member) {
    if (!member || typeof member !== 'object') return R.DEFAULT_PC_MAX_HP;
    if (member.maxHp === 4 && Number.isFinite(member.clampedBaseHp) && member.clampedBaseHp >= 1) {
        return member.clampedBaseHp;
    }
    if (member.stats?.vit === 1 && !(member.lvBonus > 0)) {
        return Math.max(1, member.maxHp - R.vitHpBonus(1));
    }
    return Math.max(1, member.maxHp - (member.lvBonus ?? 0));
}

function applyMemberStats(state, member, nextStats) {
    const baseHp = memberBaseHp(member);
    const prevMax = Math.max(1, member.maxHp);
    const lv = getMemberLv(member, state);
    const vitBonus = characterStatsActive(state) ? R.vitHpBonus(nextStats.vit) : R.HP_PER_LV * (lv - 1);
    const unclamped = baseHp + vitBonus;
    if (unclamped < 4) member.clampedBaseHp = baseHp;
    else delete member.clampedBaseHp;
    member.stats = nextStats;
    member.maxHp = Math.max(4, unclamped);
    member.lvBonus = clamp(Math.max(0, vitBonus), 0, Math.max(0, member.maxHp - 1));
    if (member.downed) {
        member.hp = 0;
    } else if (member.hp >= prevMax) {
        member.hp = member.maxHp;
    } else {
        const scaled = Math.round((member.hp / prevMax) * member.maxHp);
        member.hp = clamp(scaled, 1, member.maxHp);
    }
}

function partySpdProfile(state) {
    if (!characterStatsActive(state) || !Array.isArray(state?.party) || !state.party.length) {
        return { ambushMult: 1, lurkBonus: 0 };
    }
    const standing = state.party.filter((m) => !m.downed);
    const pool = standing.length ? standing : state.party;
    let bestLead = -Infinity;
    let allSlow = true;
    for (const m of pool) {
        const lv = getMemberLv(m, state);
        const spd = memberEffectiveStats(state, m).spd;
        const lead = R.spdLead(spd, lv);
        if (lead > bestLead) bestLead = lead;
        if (spd > 1) allSlow = false;
    }
    return {
        ambushMult: R.spdAmbushChanceMult(bestLead, allSlow),
        lurkBonus: R.spdOnFieldLurkBonus(bestLead),
    };
}

/**
 * Checks whether a party member can freely switch to `rawPos` ('near'|'far'|'cover') right now.
 * Returns `{ ok: true, reason: '' }` or `{ ok: false, reason: '...' }` for HUD tooltips and engine guards.
 */
export function canMoveToPosition(state, member, rawPos) {
    const pos = R.normalizePosition(rawPos);
    if (!member || !pos) return { ok: false, reason: 'Invalid position' };
    if (member.downed) return { ok: false, reason: `${member.name} is downed` };
    if (!state?.combat) {
        if (pos === 'cover') return { ok: false, reason: 'Cover is only available around arena objects in battle' };
        if (pos === 'far' && (state?.party?.length ?? 0) <= 1) {
            return { ok: false, reason: 'Need at least 1 companion to set a Backline formation' };
        }
        return { ok: true, reason: '' };
    }
    const cur = member.pos ?? R.DEFAULT_POSITION;
    if (cur === pos) return { ok: true, reason: 'Current position' };
    if (hasStatus(member, 'BOUND')) {
        return { ok: false, reason: `${member.name} is BOUND and pinned in place` };
    }
    if (hasStatus(member, 'SUPPRESSED')) {
        return { ok: false, reason: `${member.name} is SUPPRESSED under fire and pinned in place` };
    }
    if (hasStatus(member, 'MOUNTED')) {
        return { ok: false, reason: `${member.name} is MOUNTED and pinned in place` };
    }
    if (pos === 'cover' && !R.hasCoverProps(state.combat.env)) {
        return { ok: false, reason: 'No arena objects available for cover' };
    }
    if (pos === 'far') {
        const standing = state.party.filter((m) => !m.downed);
        const hasFront = standing.some((m) => m !== member && (m.pos ?? R.DEFAULT_POSITION) !== 'far');
        if (!hasFront) {
            return { ok: false, reason: 'Needs an ally holding Front (NEAR) or Cover' };
        }
    }
    return { ok: true, reason: '' };
}

/** True when a ranged shooter is standing in a crowded frontline brawl (2+ NEAR enemies or an ally also in NEAR). */
export function isShooterCrowded(state, actor) {
    if ((actor?.pos ?? R.DEFAULT_POSITION) !== 'near') return false;
    const nearAllies = (state?.party ?? []).filter(
        (m) => !m.downed && m !== actor && (m.pos ?? R.DEFAULT_POSITION) === 'near',
    );
    const nearFoes = activeEnemies(state).filter((e) => (e.pos ?? R.DEFAULT_POSITION) === 'near');
    return nearAllies.length >= 1 || nearFoes.length >= 2;
}

/** Keeps out-of-combat formations valid (at least one frontliner; solo party always NEAR). */
function syncPartyFormation(state) {
    if (!state?.party?.length) return;
    if (state.party.length <= 1) {
        state.party[0].formation = 'near';
        if (!state.combat) state.party[0].pos = 'near';
        return;
    }
    for (const m of state.party) {
        m.formation = m.formation === 'far' ? 'far' : 'near';
    }
    if (!state.party.some((m) => m.formation === 'near')) {
        state.party[0].formation = 'near';
    }
    if (!state.combat) {
        for (const m of state.party) m.pos = m.formation;
    }
}

/** Enforces live combat position invariants: cover requires intact arena objects, and FAR collapses when no frontline remains. */
function collapsePositions(state, events = null, { quiet = false, allowNullEnv = false } = {}) {
    const c = state?.combat;
    if (!c) {
        syncPartyFormation(state);
        return;
    }
    if ((!allowNullEnv || c.env !== null) && !R.hasCoverProps(c.env)) {
        for (const m of state.party) {
            if (!m.downed && m.pos === 'cover') {
                m.pos = 'near';
                clearCombatSpot(m);
                if (!quiet && events) say(events, 'info', `${m.name}'s cover is gone — exposed at close range (NEAR).`);
            }
        }
        for (const e of activeEnemies(state)) {
            if (e.pos === 'cover') {
                e.pos = 'near';
                clearCombatSpot(e);
                if (!quiet && events) say(events, 'good', `${e.name}'s cover is gone — exposed at close range (NEAR)!`);
            }
        }
    } else if (c.env !== null && R.hasCoverProps(c.env)) {
        const usable = R.usableCoverProps(c.env);
        const checkEntityCover = (entity, isEnemy) => {
            if (entity.pos !== 'cover') return;
            if (!entity.coverProp) {
                const bound = R.matchCoverProp(entity.spot, c.env) ?? usable[0] ?? null;
                if (bound) {
                    entity.coverProp = bound;
                    if (!entity.spot) entity.spot = formatCoverSpot('', bound);
                }
                return;
            }
            const liveProp = R.findIntactCoverProp(entity.coverProp, c.env);
            if (liveProp) {
                if (!entity.spot || entity.spot === `behind ${entity.coverProp}`) {
                    entity.spot = `behind ${liveProp}`;
                }
                entity.coverProp = liveProp;
                return;
            }
            const lostProp = entity.coverProp;
            entity.pos = 'near';
            clearCombatSpot(entity);
            if (!quiet && events) {
                say(
                    events,
                    isEnemy ? 'good' : 'warn',
                    `${entity.name}'s cover (${lostProp}) was destroyed — exposed at close range (NEAR)!`,
                );
            }
        };
        for (const m of state.party) {
            if (!m.downed) checkEntityCover(m, false);
        }
        for (const e of activeEnemies(state)) {
            checkEntityCover(e, true);
        }
    }
    const standing = state.party.filter((m) => !m.downed);
    if (standing.length > 0 && !standing.some((m) => (m.pos ?? 'near') !== 'far')) {
        for (const m of standing) {
            m.pos = 'near';
            clearCombatSpot(m);
        }
        if (!quiet && events) {
            const names = standing.map((m) => m.name).join(', ');
            say(events, 'warn', `With no frontline standing, ${names} ${standing.length > 1 ? 'are' : 'is'} pulled into close range (NEAR)!`);
        }
    }
    const foes = activeEnemies(state);
    if (foes.length > 0 && !foes.some((e) => (e.pos ?? 'near') !== 'far')) {
        for (const e of foes) {
            e.pos = 'near';
            clearCombatSpot(e);
        }
        if (!quiet && events) {
            const names = foes.map((e) => e.name).join(', ');
            say(events, 'good', `With no frontline left, ${names} ${foes.length > 1 ? 'are' : 'is'} exposed at close range (NEAR)!`);
        }
    }
}

export function createState({
    pcName = 'You',
    baseMaxHp = R.DEFAULT_PC_MAX_HP,
    currency = R.DEFAULT_CURRENCY,
    noGameOver = false,
    nsfw = false,
    suppressBloodied = false,
    readSheets = true,
    forgiving = false,
    ambushes = false,
    enemyTraits = false,
    contextualCombat = false,
    aiOutcomes = false,
    characterStats = true,
    codeDefenseHabits = true,
    defenseEvasionRoll = false,
    codeEnemyAdapt = true,
    codeAutoStatuses = true,
    codeStatusCombos = false,
    codeGearScaling = true,
    maxCompanions = R.MAX_COMPANIONS,
    ...interpretation
} = {}) {
    const maxHp = clamp(toInt(baseMaxHp) ?? R.DEFAULT_PC_MAX_HP, 1, 999);
    const companionCap = R.clampMaxCompanions(maxCompanions);
    return {
        v: 1,
        ...chatRules(interpretation),
        currency: cleanText(currency, 20) || R.DEFAULT_CURRENCY,
        gold: 0,
        xp: 0,
        level: 1,
        party: [makeMember(cleanText(pcName, 40) || 'You', maxHp, true, 1)],
        inventory: [],
        shops: [],
        combat: null,
        gameOver: false,
        aftermath: null,
        lastEvents: [],
        usesEngine: false,
        noGameOver: Boolean(noGameOver || nsfw),
        nsfw: Boolean(nsfw),
        ...(readSheets === false ? { ignoreSheets: true } : {}),
        ...(suppressBloodied || nsfw ? { suppressBloodied: true } : {}),
        ...(forgiving ? { forgiving: true } : {}),
        ...(ambushes ? { ambushes: true } : {}),
        ...(enemyTraits ? { enemyTraits: true } : {}),
        ...(aiOutcomes === true ? { aiOutcomes: true } : {}),
        ...(contextualCombat === true ? { contextualCombat: true } : {}),
        ...(characterStats === false ? { characterStats: false } : {}),
        ...(codeDefenseHabits === false ? { codeDefenseHabits: false } : {}),
        ...(defenseEvasionRoll === true ? { defenseEvasionRoll: true } : {}),
        ...(codeEnemyAdapt === false ? { codeEnemyAdapt: false } : {}),
        ...(codeAutoStatuses === false ? { codeAutoStatuses: false } : {}),
        ...(codeStatusCombos === true ? { codeStatusCombos: true } : {}),
        ...(codeGearScaling === false ? { codeGearScaling: false } : {}),
        ...(companionCap !== R.MAX_COMPANIONS ? { maxCompanions: companionCap } : {}),
        // Random encounters: story replies since the last fight, and a rolled fight not started yet.
        encounter: { calm: 99, pending: null },
        // Names for the World Trackers' NPC tiers: everyone who ever joined, and random-encounter foes.
        npcLog: { party: [], foes: [] },
        // Persistent ledger of named companion and story-enemy levels (and companion XP on leave).
        npcLevels: [],
    };
}

const NPC_LOG_MAX = 100;

/** Adds a name to one of the npcLog lists (once, newest last, capped). */
function logNpc(state, list, name) {
    const log = state.npcLog?.[list];
    if (!log || !name) return;
    const at = log.findIndex((n) => identityKey(n) === identityKey(name));
    if (at >= 0) log.splice(at, 1);
    log.push(name);
    if (log.length > NPC_LOG_MAX) log.splice(0, log.length - NPC_LOG_MAX);
}

function trackableNpcName(state, rawName) {
    const trimmed = cleanEntityName(rawName, 40);
    if (!trimmed || (numberedRole(trimmed) && !actorFor(state, trimmed))) return '';
    return trimmed;
}

// Actor IDs persist across names and chats. An encounter ID belongs to
// just one appearance, including when a named rival returns.
function actorFor(state, name) {
    const key = identityKey(name);
    return state.npcActors?.findLast(row => identityKey(row.name) === key);
}

function bindActor(state, name, at, spawn = false) {
    const previous = actorFor(state, name);
    const freshRole = spawn && numberedRole(name);
    if (previous && !freshRole) return previous;
    const current = canonicalName(state, name);
    const recycled = freshRole && (previous || current !== name || deceased(state, name));
    if (freshRole) {
        // Retain historical links for earlier replay positions but stop using
        // this role as a live pointer to its previous holder.
        for (const link of state.npcRenames ?? []) {
            if (link.retired || identityKey(link.from) !== identityKey(name)) continue;
            if (link.private && current !== name) link.from = current;
            else link.retired = true;
        }
        if (state.npcLife) state.npcLife = state.npcLife.filter(row => identityKey(row.name) !== identityKey(name));
    }
    state.actorSerial = (state.actorSerial ?? 0) + 1;
    const id = 'actor-' + state.actorSerial + '-' + hashString(identityKey(name)).toString(36);
    const actor = { id, name, origin: name, at, ...(recycled ? { recycled: true } : {}) };
    (state.npcActors ??= []).push(actor);
    return actor;
}

function findNpcLevel(state, rawName) {
    const trimmed = trackableNpcName(state, rawName);
    if (!trimmed || !Array.isArray(state?.npcLevels)) return null;
    const key = identityKey(trimmed);
    const id = actorFor(state, trimmed)?.id;
    return state.npcLevels.find(entry => id && entry.actorId ? id === entry.actorId : identityKey(entry.name) === key) ?? null;
}

function rememberNpcLevel(state, rawName, level, xp = null, previous = null) {
    if (!state) return;
    const trimmed = trackableNpcName(state, rawName);
    if (!trimmed) return;
    const lv = clamp(Math.floor(Number(level) || 1), 1, 2000);
    state.npcLevels ??= [];
    const key = identityKey(trimmed);
    const actorId = actorFor(state, trimmed)?.id;
    const at = state.npcLevels.findIndex(entry => actorId && entry.actorId ? actorId === entry.actorId : identityKey(entry.name) === key);
    const prevXp = at >= 0 ? (state.npcLevels[at].xp ?? 0) : 0;
    const nextXp = xp === null ? (at >= 0 && state.npcLevels[at].level === lv ? prevXp : 0) : clamp(Math.floor(Number(xp) || 0), 0, R.XP_PER_LV_STEP * lv - 1);
    // Keep the last rivalry after recruitment removes a former enemy
    // from the random encounter pool.
    const record = { name: trimmed, level: lv, xp: nextXp, ...(actorId ? { actorId } : {}) };
    const prevEntry = at >= 0 ? state.npcLevels[at] : null;
    const rival = previous?.rivalOutcome ? previous : prevEntry;
    if (['defeated', 'yielded', 'fled'].includes(rival?.rivalOutcome)) {
        record.rivalOutcome = rival.rivalOutcome;
        record.rivalCount = clamp(toInt(rival.rivalCount) ?? 1, 1, 999);
    }
    const rawStats = previous?.stats ?? (prevEntry ? R.scaleStatsOnLevelChange(prevEntry.stats, prevEntry.level, lv) : null);
    if (rawStats && typeof rawStats === 'object') {
        const cleanStats = R.sanitizeStatsForLv(rawStats, lv);
        if (!R.isDefaultBalancedStats(cleanStats, lv)) record.stats = cleanStats;
    }
    const rawSkills = Array.isArray(previous?.skills) ? previous.skills : prevEntry?.skills;
    if (Array.isArray(rawSkills) && rawSkills.length) {
        const cleanSkills = rawSkills.map(normalizePresetSkill).filter(Boolean).slice(0, MAX_PRESET_SKILLS);
        if (cleanSkills.length) record.skills = cleanSkills;
    }
    if (at >= 0) state.npcLevels.splice(at, 1);
    state.npcLevels.push(record);
    if (state.npcLevels.length > NPC_LOG_MAX) {
        state.npcLevels.splice(0, state.npcLevels.length - NPC_LOG_MAX);
    }
}

// Replayed at the end of the revealing reply, after a possible defection.
// The roster object stays in place, including its gear, wounds and turn state.
function renameNpc(state, change, at, events) {
    const link = nameChange(revealSource(state, change?.from), change?.to);
    if (!link || renameProblem(state, { ...link, op: change.op, merge: change.merge })) return;
    const member = exactMatches(state.party, link.from)[0];
    const from = member?.name ?? link.from;
    const to = link.to;
    // When a duplicate is folded into a companion, keep the destination's
    // actor and roster object, including equipment, turn and progression.
    const retained = change.op === 'rename' && change.merge && !member && exactMatches(state.party, to)[0];
    const keepTarget = retained || (change.merge && !member && actorFor(state, to) && !actorFor(state, from));
    const actor = bindActor(state, keepTarget ? to : from, at);
    const record = { from, to, at, actorId: actor.id, ...(change.tracker ? { tracker: true } : {}) };
    if (change.op === 'rename') record.manual = true;
    if (change.public === false) {
        (state.npcRenames ??= []).push({ ...record, private: true });
        return;
    }
    const old = identityKey(from);
    for (const pair of state.npcApart ?? []) {
        if (identityKey(pair.from) === old) pair.from = to;
        if (identityKey(pair.to) === old) pair.to = to;
    }
    const life = state.npcLife?.find(n => identityKey(n.name) === old);
    if (life) {
        const target = state.npcLife.find(n => identityKey(n.name) === identityKey(to));
        if (target && !life.locked) state.npcLife.splice(state.npcLife.indexOf(life), 1);
        else {
            if (target) state.npcLife.splice(state.npcLife.indexOf(target), 1);
            life.name = to;
        }
    }
    const remembered = findNpcLevel(state, from);
    const fallback = findNpcLevel(state, to);
    const absorbed = actorFor(state, keepTarget ? from : to);
    if (absorbed && absorbed !== actor) {
        state.npcActors.splice(state.npcActors.indexOf(absorbed), 1);
        state.npcLevels = state.npcLevels.filter(n => n.actorId !== absorbed.id);
    }
    actor.name = to;
    if (member) {
        renameInCombat(state, from, to);
        member.name = to;
    }
    for (const list of Object.values(state.npcLog)) {
        const i = list.findIndex(name => identityKey(name) === old);
        if (i !== -1) list[i] = to;
    }
    for (const foe of state.nemeses ?? []) if (identityKey(foe.name) === old) foe.name = to;
    if (remembered && state.npcLevels.includes(remembered)) state.npcLevels.splice(state.npcLevels.indexOf(remembered), 1);
    if (retained) {
        rememberNpcLevel(state, to, retained.level, retained.xp, fallback ?? remembered);
    } else if (member || remembered || fallback) {
        const npc = member ?? remembered ?? fallback;
        rememberNpcLevel(state, to, npc.level, npc.xp, remembered ?? fallback);
    }
    state.npcRenames ??= [];
    state.npcRenames.push(record);
    if (member || change.op === 'rename') say(events, 'info', `${from} is now known as ${to}.`);
}

/** Keeps state.level/state.xp and pc.level/pc.xp aligned (including if a test mutates state.level or state.xp directly). */
function syncPcLevel(state) {
    const pc = state?.party?.[0];
    if (!pc) return;
    if (Number.isInteger(state.level) && state.level >= 1 && pc.level !== state.level) {
        const prevLv = Number.isInteger(pc.level) && pc.level >= 1 ? pc.level : 1;
        pc.stats = R.scaleStatsOnLevelChange(pc.stats, prevLv, state.level);
        pc.level = state.level;
    } else if (!Number.isInteger(pc.level) || pc.level < 1) {
        pc.level = Math.max(1, state.level || 1);
        pc.stats = R.sanitizeStatsForLv(pc.stats, pc.level);
    }
    if (Number.isFinite(state.xp) && state.xp >= 0 && pc.xp !== state.xp) {
        for (let i = 1; i < state.party.length; i++) {
            const ally = state.party[i];
            if ((ally.level ?? pc.level) === pc.level && (ally.xp ?? 0) === (pc.xp ?? 0)) {
                ally.xp = state.xp;
            }
        }
        pc.xp = state.xp;
    } else if (!Number.isFinite(pc.xp) || pc.xp < 0) {
        pc.xp = Math.max(0, state.xp || 0);
    }
}

// ---------- carrying a campaign into a new chat ----------

function cloneGearItem(item) {
    if (!item || typeof item !== 'object') return null;
    return {
        ...item,
        ...(Array.isArray(item.resist) ? { resist: [...item.resist] } : {}),
    };
}

function sanitizeCarriedItem(raw, { forceSlot = null, nsfw = true } = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const int = (value, lo, hi, fallback) => {
        const n = toInt(value);
        return n === null ? fallback : clamp(n, lo, hi);
    };
    const name = cleanItemName(raw.name, 40);
    if (!name) return null;
    const slotCandidate = forceSlot ?? cleanText(raw.slot, 16).toLowerCase();
    const slot = R.EQUIP_SLOTS.includes(slotCandidate) ? slotCandidate : null;
    if (slot) {
        const qty = forceSlot ? 1 : int(raw.qty, 0, MAX_ITEM_QTY, 0);
        if (!qty) return null;
        const tierRaw = cleanText(raw.tier, 16).toLowerCase();
        const tier = R.EQUIP_TIERS.includes(tierRaw) ? tierRaw : 'common';
        const atk = int(raw.atk, 0, 50, 0);
        const def = int(raw.def, 0, R.MAX_TOTAL_DEF, 0);
        const enemyPool = nsfw ? [...R.ENEMY_STATUSES, ...R.NSFW_ENEMY_STATUSES] : R.ENEMY_STATUSES;
        const allEnemyStatuses = enemyPool.filter((s) => s !== 'GUARDED');
        const rawInflict = cleanText(raw.inflict, 24).toUpperCase().replace(/\s+/g, '-');
        const inflict = allEnemyStatuses.includes(rawInflict) ? rawInflict : null;
        const chance = inflict ? int(raw.chance, 15, 100, R.GEAR_TIER_RANGES[tier].chance) : 0;
        const allDebuffs = nsfw ? [...R.PARTY_DEBUFFS, ...R.NSFW_PARTY_DEBUFFS] : R.PARTY_DEBUFFS;
        const rawResist = Array.isArray(raw.resist) ? raw.resist : [];
        const resist = [
            ...new Set(
                rawResist
                    .map((s) => cleanText(s, 24).toUpperCase().replace(/\s+/g, '-'))
                    .filter((s) => allDebuffs.includes(s)),
            ),
        ].slice(0, 3);
        return {
            name,
            qty,
            slot,
            tier,
            atk,
            def,
            inflict,
            chance,
            resist,
            heal: 0,
            cure: false,
            status: null,
            consumable: false,
        };
    }
    const qty = int(raw.qty, 0, MAX_ITEM_QTY, 0);
    if (!qty) return null;
    const status = cleanText(raw.status, 20).toUpperCase();
    const buffPool = nsfw ? [...R.PARTY_BUFFS, ...R.NSFW_PARTY_BUFFS] : R.PARTY_BUFFS;
    const buffStatus = buffPool.includes(status) ? status : null;
    const heal = int(raw.heal, 0, 999, 0);
    const cure = isBoolTrue(raw.cure);
    const offense = !heal && !cure && !buffStatus && offensiveFields(name, raw);
    if (offense) return { name, qty, heal: 0, cure: false, status: null, consumable: true, ...offense };
    return {
        name,
        qty,
        heal,
        cure,
        status: buffStatus,
        consumable:
            raw.consumable === undefined || raw.consumable === null
                ? Boolean(heal || cure || buffStatus)
                : !isBoolFalse(raw.consumable),
    };
}

/**
 * What carries into a new chat: the party (HP, max HP, individual LV & XP, LV bonus, clothing and equipped gear),
 * items, gold, XP, currency, and remembered NPC levels. Only between fights; null during one or after a game over.
 */
export function snapshotState(state) {
    if (!state || state.combat || state.gameOver) return null;
    syncPcLevel(state);
    return {
        v: 1,
        xp: state.xp,
        level: state.level,
        gold: state.gold,
        currency: state.currency,
        ...(state.currencyAliases ? { currencyAliases: [...state.currencyAliases] } : {}),
        ...(state.rewardBase ? { rewardBase: state.rewardBase, rewardManual: !!state.rewardManual } : {}),
        party: state.party.map((member) => {
            const eq = ensureEquipment(member);
            const lv = getMemberLv(member, state);
            const stats = ensureMemberStats(member, state);
            const skills = ensurePresetSkills(member);
            return {
                name: member.name,
                hp: member.hp,
                maxHp: member.maxHp,
                ...(member.maxHp === 4 && Number.isFinite(member.clampedBaseHp) ? { clampedBaseHp: member.clampedBaseHp } : {}),
                level: lv,
                xp: member.pc ? state.xp : clamp(toInt(member.xp) ?? 0, 0, R.XP_PER_LV_STEP * lv - 1),
                lvBonus: member.lvBonus ?? 0,
                stats: { ...stats },
                ...(skills.length ? { skills: skills.map((sk) => ({ ...sk })) } : {}),
                clothing: member.clothing || '',
                equipment: {
                    weapon: cloneGearItem(eq.weapon),
                    ranged: cloneGearItem(eq.ranged),
                    armor: cloneGearItem(eq.armor),
                    accessory: cloneGearItem(eq.accessory),
                },
                ...(member.formation === 'far' ? { formation: 'far' } : {}),
                ...(member.wounded ? { wounded: true } : {}),
                pc: Boolean(member.pc),
            };
        }),
        inventory: state.inventory.map((item) => cloneGearItem(item)),
        ...(Array.isArray(state.shops) && state.shops.length ? { shops: cloneShops(state.shops) } : {}),
        ...(state.scene ? { scene: { ...state.scene } } : {}),
        ...(Array.isArray(state.nemeses) && state.nemeses.length
            ? { nemeses: state.nemeses.map((n) => ({ ...n })) }
            : {}),
        ...(state.npcActors?.length ? {
            actorSerial: state.actorSerial, spawnSerial: state.spawnSerial ?? 0,
            // Only the latest holder of a recycled label is addressable by
            // that label in a new chat. Earlier profiles stay in the Codex.
            npcActors: [...new Map(state.npcActors.map(({ id, name }) => [identityKey(name), { id, name }])).values()],
        } : {}),
        ...(state.npcLife?.length ? { npcLife: structuredClone(state.npcLife) } : {}),
        ...(state.npcApart?.length ? { npcApart: structuredClone(state.npcApart) } : {}),
        ...(state.npcRenames?.length ? { npcRenames: state.npcRenames.filter(r => !r.retired).map(({ from, to, private: hidden }) => ({ from, to, ...(hidden ? { private: true } : {}) })) } : {}),
        ...(Array.isArray(state.npcLevels) && state.npcLevels.length
            ? {
                  npcLevels: state.npcLevels.map((n) => ({
                      ...n,
                      ...(n.stats ? { stats: { ...n.stats } } : {}),
                      ...(Array.isArray(n.skills) && n.skills.length ? { skills: n.skills.map((sk) => ({ ...sk })) } : {}),
                  })),
              }
            : {}),
    };
}

/**
 * Starts a chat from a carried snapshot (chat metadata, so it is cleaned like anything else
 * read from a file). The PC keeps this chat's name; the rest comes from the snapshot.
 */
function applyCarry(state, carry) {
    if (!carry || typeof carry !== 'object' || Array.isArray(carry)) return;
    const allowNsfw = Boolean(state?.nsfw);
    const int = (value, lo, hi, fallback) => {
        const n = toInt(value);
        return n === null ? fallback : clamp(n, lo, hi);
    };
    state.level = int(carry.level, 1, 2000, 1);
    state.xp = int(carry.xp, 0, R.XP_PER_LV_STEP * state.level - 1, 0);
    state.pcLevelCalibrated = true;
    state.gold = int(carry.gold, 0, Number.MAX_SAFE_INTEGER, 0);
    if (R.rewardBase(carry.rewardBase)) {
        state.rewardBase = R.rewardBase(carry.rewardBase);
        state.rewardManual = carry.rewardManual === true;
    }
    state.currency = cleanText(carry.currency, 20) || state.currency;
    const aliases = currencyAliases(carry.currencyAliases);
    if (aliases.length) state.currencyAliases = aliases;
    if (Array.isArray(carry.npcActors)) {
        state.actorSerial = int(carry.actorSerial, 0, 1000000000, 0);
        state.spawnSerial = int(carry.spawnSerial, 0, 1000000000, 0);
        state.npcActors = [];
        const ids = new Set();
        for (const row of carry.npcActors) {
            const name = cleanEntityName(row?.name, 40);
            if (!name || !/^actor-\d+-[a-z0-9]+$/.test(row.id) || ids.has(row.id)) continue;
            ids.add(row.id);
            state.npcActors.push({ name, origin: name, id: row.id, at: -1 });
        }
    }
    if (Array.isArray(carry.npcLevels)) {
        for (const raw of carry.npcLevels.slice(0, NPC_LOG_MAX)) {
            if (!raw || typeof raw !== 'object') continue;
            const lv = int(raw.level, 1, 2000, 0);
            if (raw.actorId && actorFor(state, raw.name)?.id !== raw.actorId) continue;
            if (lv >= 1) rememberNpcLevel(state, raw.name, lv, int(raw.xp, 0, R.XP_PER_LV_STEP * lv - 1, 0), raw);
        }
    }
    if (Array.isArray(carry.npcRenames)) {
        for (const row of carry.npcRenames) {
            const link = nameChange(row?.from, row?.to);
            if (!link || renameProblem(state, { ...link, op: 'rename' })) continue;
            (state.npcRenames ??= []).push({ ...link, at: -1, ...(row.private === true ? { private: true } : {}) });
        }
    }
    if (Array.isArray(carry.npcLife)) for (const row of carry.npcLife.slice(-300)) setLife(state, row);
    if (Array.isArray(carry.npcApart)) state.npcApart = carry.npcApart.slice(-300).map(r => nameChange(r?.from, r?.to)).filter(Boolean);
    const people = Array.isArray(carry.party) ? carry.party.filter((m) => m && typeof m === 'object') : [];
    const sizeUp = (member, from) => {
        const hasOwnLv = toInt(from.level) !== null;
        member.level = member.pc ? state.level : int(from.level, 1, 2000, state.level);
        member.xp = member.pc
            ? state.xp
            : int(from.xp, 0, R.XP_PER_LV_STEP * member.level - 1, hasOwnLv ? 0 : Math.min(state.xp, R.XP_PER_LV_STEP * member.level - 1));
        member.stats = R.sanitizeStatsForLv(from.stats, member.level);
        member.skills = Array.isArray(from.skills) ? from.skills.map(normalizePresetSkill).filter(Boolean).slice(0, MAX_PRESET_SKILLS) : [];
        member.maxHp = int(from.maxHp, 1, 9999, member.maxHp);
        member.lvBonus = int(from.lvBonus, 0, member.maxHp - 1, 0);
        if (member.maxHp === 4 && toInt(from.clampedBaseHp) !== null) {
            member.clampedBaseHp = int(from.clampedBaseHp, 1, 9999, 4);
        } else {
            delete member.clampedBaseHp;
        }
        // Between fights nobody is down: a carried 0 HP comes back as 1.
        member.hp = int(from.hp, 1, member.maxHp, member.maxHp);
        member.clothing = cleanText(from.clothing, 180);
        member.formation = R.normalizePosition(from.formation) === 'far' ? 'far' : 'near';
        member.pos = member.formation;
        member.equipment = emptyEquipment();
        if (from.equipment && typeof from.equipment === 'object' && !Array.isArray(from.equipment)) {
            for (const slot of R.EQUIP_SLOTS) {
                const gear = sanitizeCarriedItem(from.equipment[slot], { forceSlot: slot, nsfw: allowNsfw });
                if (gear) member.equipment[slot] = { ...gear, qty: 1 };
            }
        }
        if (isBoolTrue(from.wounded) && !memberResistingGear(member, 'EXHAUSTED')) {
            member.wounded = true;
            member.statuses.EXHAUSTED = 1;
        }
    };
    const pc = people.find((m) => m.pc === true) ?? people[0];
    if (pc) sizeUp(state.party[0], pc);
    else {
        state.party[0].level = state.level;
        state.party[0].xp = state.xp;
        state.party[0].stats = R.defaultStatsForLv(state.level, 'balanced');
    }
    const maxComp = R.clampMaxCompanions(state.maxCompanions);
    for (const raw of people) {
        if (raw === pc || state.party.length > maxComp) continue;
        const name = cleanEntityName(raw.name, 40);
        if (!name || state.party.some((m) => identityKey(m.name) === identityKey(name))) continue;
        const member = makeMember(name, 1);
        member.actorId = bindActor(state, name, -1).id;
        sizeUp(member, raw);
        state.party.push(member);
        logNpc(state, 'party', name);
        rememberNpcLevel(state, name, member.level, member.xp, { stats: member.stats, skills: member.skills });
    }
    syncPartyFormation(state);
    const items = Array.isArray(carry.inventory) ? carry.inventory : [];
    // Long campaigns can have hundreds of distinct items. Validate every stack
    // and merge duplicate names without repeatedly searching the whole bag.
    const stacks = new Map();
    for (const raw of items) {
        const cleaned = sanitizeCarriedItem(raw, { nsfw: allowNsfw });
        if (!cleaned) continue;
        const key = identityKey(cleaned.name);
        const same = stacks.get(key);
        if (same) {
            same.qty = Math.min(MAX_ITEM_QTY, same.qty + cleaned.qty);
            continue;
        }
        stacks.set(key, cleaned);
        state.inventory.push(cleaned);
    }
    if (Array.isArray(carry.shops)) {
        state.shops = carry.shops.map(normalizeShop).filter(Boolean).slice(0, 60);
    }
    if (carry.scene && typeof carry.scene === 'object' && !Array.isArray(carry.scene)) {
        doScene(state, carry.scene, null);
    }
    if (Array.isArray(carry.nemeses)) {
        const cleanedNemeses = [];
        for (const raw of carry.nemeses.slice(0, 16)) {
            if (!raw || typeof raw !== 'object') continue;
            const name = cleanEntityName(raw.name, 40);
            if (!name) continue;
            const outcome = raw.outcome === 'yielded' || raw.outcome === 'fled' ? raw.outcome : 'defeated';
            const cls = R.normalizeClass(raw.cls);
            const count = int(raw.count, 1, 999, 1);
            const lv = toInt(raw.level);
            if (!cleanedNemeses.some((n) => identityKey(n.name) === identityKey(name))) {
                const entry = { name, outcome, cls, count, ...(lv && lv >= 1 ? { level: clamp(lv, 1, 2000) } : {}) };
                cleanedNemeses.push(entry);
                if (entry.level) rememberNpcLevel(state, name, entry.level);
            }
        }
        if (cleanedNemeses.length) state.nemeses = cleanedNemeses;
    }
    state.usesEngine = true;
    state.carried = true;
}

export function getMaxCompanions(state) {
    return R.clampMaxCompanions(state?.maxCompanions);
}

export function getMaxEnemies(state) {
    return R.maxEnemiesForCompanions(getMaxCompanions(state));
}

export function getHordeThreshold(state) {
    return R.hordeThresholdForCompanions(getMaxCompanions(state));
}

export function getLv(state) {
    return state.level;
}

export function getMemberLv(member, state = null) {
    if (!member) return state ? getLv(state) : 1;
    if (member.pc && state && Number.isInteger(state.level) && state.level >= 1) return state.level;
    return Number.isInteger(member.level) && member.level >= 1 ? member.level : state ? getLv(state) : 1;
}

function wordKeys(value) {
    return (
        textOf(value)
            .normalize('NFKD')
            .replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .match(/[\p{L}\p{N}\p{M}]+/gu) ?? []
    );
}

function findByName(list, name) {
    const query = cleanQueryName(name, 60);
    const key = norm(query);
    if (!key) return null;
    const matches = rosterMatches(list, query);
    if (matches.length) return matches.length === 1 ? matches[0] : null;
    const qWords = wordKeys(query);
    if (qWords.length) {
        const wordHits = list.filter((item) => {
            const iWords = wordKeys(item.name);
            if (!iWords.length) return false;
            return qWords.every((w) => iWords.includes(w)) || iWords.every((w) => qWords.includes(w));
        });
        if (wordHits.length === 1) return wordHits[0];
    }
    if (NO_SPACES.test(textOf(query))) {
        const cjkHits = list.filter((item) => {
            const n = norm(item.name);
            return n && (n.includes(key) || key.includes(n));
        });
        if (cjkHits.length === 1) return cjkHits[0];
    }
    return null;
}

export function findMember(state, name) {
    if (PC_ALIASES.has(textOf(name).trim().toLowerCase())) return state.party[0];
    // A new recruit can be wearing a retired alias. An exact live name
    // always wins, including for destructive actions such as LEAVE.
    const query = cleanQueryName(name, 60);
    if (state.npcRenames) {
        const direct = exactMatches(state.party, query);
        if (direct.length) return direct.length === 1 ? direct[0] : null;
    }
    return findByName(state.party, canonicalName(state, query));
}

function findEnemy(combat, name, { activeOnly = false } = {}) {
    if (!combat) return null;
    const list = activeOnly ? combat.enemies.filter((e) => e.state === 'active') : combat.enemies;
    return findByName(list, name);
}

/** Resolves a party member or enemy, preferring exact matches across both rosters before fuzzy word matching. */
export function findCombatant(state, name, { activeEnemiesOnly = false, side = name?.side } = {}) {
    // A side plus the roster name identifies even an exact-name mirror opponent.
    if (side === 'enemy') return findEnemy(state.combat, name, { activeOnly: activeEnemiesOnly });
    if (side === 'party') return findMember(state, name);
    if (PC_ALIASES.has(textOf(name).trim().toLowerCase())) return state.party[0];
    const query = cleanQueryName(name, 60);
    if (!query) return null;
    const foes = state.combat
        ? activeEnemiesOnly
            ? state.combat.enemies.filter((e) => e.state === 'active')
            : state.combat.enemies
        : [];
    const pool = [...state.party, ...foes];
    const resolved = state.npcRenames && !exactMatches(pool, query).length ? canonicalName(state, query) : query;
    return findByName(pool, resolved);
}

export function activeEnemies(state) {
    return state.combat ? state.combat.enemies.filter((enemy) => enemy.state === 'active') : [];
}

function countCommandTeamActors(state, playerMessage) {
    const actor = currentActor(state);
    if (!actor || !playerMessage) return 1;
    const { rest: stripped } = M.extractPosPrefix(playerMessage);
    const cmd = M.command(playerMessage) ?? inferFreeformCommand(state, actor, stripped);
    if ((cmd?.action !== 'SKILL' && cmd?.action !== 'TALK') || !Array.isArray(cmd.team) || !cmd.team.length) return 1;
    const isTalk = cmd.action === 'TALK';
    if (cmd.team.length === 1 && cmd.team[0] === '*') {
        const partners = isTalk ? eligibleTalkPartners(state, actor) : eligibleTeamPartners(state, actor);
        return partners.length ? 1 + partners.length : 1;
    }
    const waiting = waitingMembers(state);
    const picked = new Set([actor]);
    for (const rawName of cmd.team) {
        const m = findMember(state, rawName);
        if (!m || !waiting.includes(m) || (!isTalk && hasStatus(m, 'SILENCED'))) return 1;
        picked.add(m);
    }
    return picked.size >= 2 ? picked.size : 1;
}

// Local draft preview. Do not write to the chat, reserve real costs, roll
// the live turn or use draft text in the extension prompt.
export function previewChatAction(state, input, { previous = '', choices = true } = {}) {
    const raw = String(input ?? '').trim();
    if (!state || !raw || raw.startsWith('/') || state.gameOver) return '';
    if (isOutOfCharacter({ is_user: true, mes: raw })) return 'OOC · Mechanics paused';
    const c = state.combat;
    const text = !c && choices ? resolveSelectedChoice(raw, previous)?.text ?? raw : raw;
    const describeItem = (it, target) => it.name + ' ×' + it.qty + ' → ' + target;
    if (!c || c.phase === 'defense') {
        const targets = new Set(c?.attacks.flatMap(a => a.hits.map(h => h.name)));
        const actor = state.party.find(m => !m.downed && targets.has(m.name)) ?? state.party[0];
        const match = matchFreeformItem(state, actor, text);
        const parts = [c ? 'Defense' : 'Story'];
        const opening = !c && openingItemAttempt(state, text);
        if (opening && !opening.invalid) parts.push('Opening item · ' + (opening.description || 'Clarify item') +
            (opening.target ? ' → ' + opening.target : '') + ' · Requires encounter');
        else if (match?.item) parts.push(describeItem(match.item, match.target.name),
            state.chatItem === 'ai' || state.chatRecovery === 'strict' ? 'The AI will interpret this when you send.' : 'Use one');
        else if (match?.invalidTarget) parts.push('Check recipient');
        else if (match?.candidates) parts.push('Clarify item');
        else if (match?.missing) parts.push('Item unavailable');
        else if (withheldAction(text)) parts.push('No action committed');
        else if (!c && detectStoryOpeningStrike(state, text)) parts.push('Possible opening strike');
        return parts.join(' · ');
    }
    if (c.phase !== 'player' || !currentActor(state)) return 'Enemy turn';
    const copy = structuredClone(state);
    const events = [];
    reserve(copy, text, 0, events);
    const p = copy.combat.pending;
    if (p.invalid) return p.invalidReason ?? events.at(-1)?.text ?? 'Check command';
    const hint = p.hint ?? p;
    const parts = [p.actor, hint.action ?? (p.needsIntent ? 'Freeform action' : 'Clarify action')];
    if (hint.action === 'ITEM') {
        const it = findItem(state, hint.description);
        parts.push(it ? describeItem(it, hint.target ?? (it.offense ? 'Clarify enemy' : p.actor)) : 'Clarify item');
        if (hint.improvise) parts.push('GM judges use · 1 action · 0 M');
        if (it?.offense) parts.push(offensiveLabel(it, state.codeAutoStatuses), '1 action', '0 M');
    } else if (hint.target && !hint.targetFlexible) parts.push(hint.multiTargets?.join(', ') ?? hint.target);
    else if (hint.targetFlexible || ['FIGHT', 'SHOOT'].includes(hint.action)) {
        const foes = activeEnemies(state);
        parts.push(foes.length === 1 ? foes[0].name : 'Clarify target');
    }
    if (hint.team) parts.push(hint.team.join(' + '));
    if (p.cost) parts.push(p.cost + ' M' + (p.team ? ' each' : ''));
    if (p.withheld) parts.push('No attack or spending');
    if (p.needsIntent || (p.freeform && state.chatRecovery === 'strict')) parts.push('The AI will interpret this when you send.');
    if (events.some(e => e.text.startsWith('One action per turn'))) parts.push('First action only');
    return parts.join(' · ');
}

export function previewTurn(state, playerMessage = '') {
    const combat = state?.combat;
    if (!combat || state.gameOver) return { attacksDue: false };
    const anyCanAttack = activeEnemies(state).some((e) => canAttack(state, e));
    if (combat.phase === 'enemy') return { attacksDue: anyCanAttack };
    if (combat.phase !== 'player') return { attacksDue: false };
    const pending = combat.pending;
    if (pending?.invalid) return { attacksDue: false };
    if (pending?.action === 'FLEE' && pending.success) return { fleeSuccess: true, attacksDue: false };
    const waiting = waitingMembers(state).length;
    const teamSize = pending
        ? (pending.action === 'SKILL' || pending.action === 'TALK') && Array.isArray(pending.team) && pending.team.length >= 2
            ? pending.team.length
            : 1
        : countCommandTeamActors(state, playerMessage);
    const due = waiting <= teamSize && anyCanAttack;
    if (due && pending?.offensive) {
        const preview = previewOffensiveItem(state);
        return { attacksDue: Boolean(preview?.foes.some(e => canAttack(preview.state, e))) };
    }
    if (pending?.action === 'SURRENDER') {
        const foes = activeEnemies(state);
        const target =
            (pending.target ? findEnemy(combat, pending.target, { activeOnly: true }) : null) ??
            (foes.length === 1 ? foes[0] : null);
        if (target && M.canDemand(target) && !combat.locked) {
            const remaining = foes.filter((e) => e !== target);
            return { surrender: { target, remaining }, attacksDue: due };
        }
    }
    return { attacksDue: due };
}

export function currentActor(state) {
    const combat = state.combat;
    if (!combat || combat.phase !== 'player') return null;
    return state.party.find((m) => !m.downed && !combat.acted.includes(m.name)) ?? null;
}

/** Party members who still have a turn this round, in order. */
export function waitingMembers(state) {
    const combat = state.combat;
    if (!combat || combat.phase !== 'player') return [];
    return state.party.filter((m) => !m.downed && !combat.acted.includes(m.name));
}

/** Ready allies who still have a turn this round and are not SILENCED, able to join `actor` in a Team SKILL. */
export function eligibleTeamPartners(state, actor = currentActor(state)) {
    if (!actor) return [];
    return waitingMembers(state).filter((m) => m !== actor && !hasStatus(m, 'SILENCED'));
}

/** Ready allies who still have a turn this round, able to join `actor` in a combined Team TALK/ACT (0 Momentum cost). */
export function eligibleTalkPartners(state, actor = currentActor(state)) {
    if (!actor) return [];
    return waitingMembers(state).filter((m) => m !== actor);
}

function hasStatus(entity, status) {
    return (entity?.statuses?.[status] ?? 0) > 0;
}

/** True when an enemy's active HESITANT status skips its attack this round (NORMAL/MINI-BOSS and not on consecutive-round skip grace). */
export function hesitantSkipsAttack(state, enemy) {
    return Boolean(
        enemy &&
            enemy.state === 'active' &&
            hasStatus(enemy, 'HESITANT') &&
            M.ordinary(R.enemyBattleClass(enemy, state?.combat?.cls)) &&
            !enemy.hesitantWeakOnly,
    );
}

/**
 * What a CONFUSED enemy's attack does this round, decided ahead so the AI can be told before it
 * writes the attacks: {kind: 'normal'|'miss'|'self'|'ally', target?}. null when not confused.
 */
export function wildAttack(state, enemy) {
    const combat = state?.combat;
    if (
        !combat ||
        !enemy ||
        enemy.state !== 'active' ||
        !hasStatus(enemy, 'CONFUSED') ||
        hasStatus(enemy, 'FEAR') ||
        (hasStatus(enemy, 'ENTHRALLED') && M.ordinary(R.enemyBattleClass(enemy, combat.cls))) ||
        hesitantSkipsAttack(state, enemy)
    )
        return null;
    const rng = makeRng(hashString(`${combat.seed ?? ''}|${combat.round}|${enemy.name}|confused`));
    const roll = rng();
    if (roll < R.CONFUSED_ODDS.miss) return { kind: 'miss' };
    if (roll < R.CONFUSED_ODDS.miss + R.CONFUSED_ODDS.self) return { kind: 'self', target: enemy.name };
    if (roll < R.CONFUSED_ODDS.miss + R.CONFUSED_ODDS.self + R.CONFUSED_ODDS.ally) {
        const others = activeEnemies(state)
            .filter((other) => other !== enemy)
            .map((other) => other.name)
            .sort();
        return others.length ? { kind: 'ally', target: others[Math.floor(rng() * others.length)] } : { kind: 'miss' };
    }
    return { kind: 'normal' };
}

/** True when this enemy attacks the party this round (active, not disabled, not confused into a wild swing). */
export function canAttack(state, enemy) {
    if (!enemy || enemy.state !== 'active' || hasStatus(enemy, 'STUNNED') || hasStatus(enemy, 'FEAR')) return false;
    if (state.combat?.skippedAttackers?.includes(enemy.name)) return false;
    if (hasStatus(enemy, 'ENTHRALLED') && M.ordinary(state?.combat?.cls)) return false;
    if (hesitantSkipsAttack(state, enemy)) return false;
    return state.aiOutcomes || (wildAttack(state, enemy)?.kind ?? 'normal') === 'normal';
}

/** Gives a status that lasts through the next full round. */
function giveStatus(state, entity, status, turns) {
    entity.statuses[status] = turns;
    if (state.combat) state.combat.fresh = [...new Set([...(state.combat.fresh ?? []), `${entity.name}|${status}`])];
}

function useUp(entity, status) {
    if (entity?.statuses) delete entity.statuses[status];
    if (status === 'PROVOKED' && entity && 'provokedBy' in entity) delete entity.provokedBy;
    if (status === 'SMITTEN' && entity && 'smittenBy' in entity) delete entity.smittenBy;
    if (status === 'HESITANT' && entity && 'hesitantWeakOnly' in entity) delete entity.hesitantWeakOnly;
    if (status === 'MOUNTED' && entity && (entity.engagedWith || /^pinned\b/i.test(entity.spot ?? ''))) {
        delete entity.spot;
        delete entity.engagedWith;
    }
}

/** Snaps a surviving enemy out of HESITANT immediately when struck by a damaging party attack. */
function breakHesitantOnHit(enemy, actorLabel, events) {
    if (!enemy || !hasStatus(enemy, 'HESITANT')) return;
    useUp(enemy, 'HESITANT');
    if (enemy.hp > 0 && enemy.state === 'active' && events) {
        say(events, 'warn', `${actorLabel}'s attack snapped ${enemy.name} out of HESITANT!`);
    }
}

/**
 * Applies a status with 2-step escalations (AROUSED → ON-THE-EDGE, CHILLED → STUNNED/BOUND,
 * FLUSTERED → LUST-DRUNK in NSFW mode), equipment resistance checks, and immediate side effects.
 */
function applyStatusEffect(state, entity, rawStatus, turns, { actor = null, markFresh = true } = {}) {
    const isEnemy = entity.line !== undefined;
    if (
        !state?.nsfw &&
        (R.NSFW_PARTY_BUFFS.includes(rawStatus) ||
            R.NSFW_PARTY_DEBUFFS.includes(rawStatus) ||
            R.NSFW_ENEMY_STATUSES.includes(rawStatus))
    ) {
        rawStatus = R.NSFW_PARTY_BUFFS.includes(rawStatus) ? 'INSPIRED' : isEnemy ? 'FLUSTERED' : 'RATTLED';
    }
    if (isEnemy && rawStatus === 'HESITANT' && !R.canBuildResolve(state?.combat, entity)) {
        return { status: rawStatus, escalatedFrom: null, blockedBy: 'unswayable nature' };
    }
    if (
        isEnemy &&
        rawStatus === 'HESITANT' &&
        state?.combat &&
        (entity.hesitantRound === state.combat.round - 1 || entity.hesitantSkipRound === state.combat.round - 1)
    ) {
        return { status: rawStatus, escalatedFrom: null, blockedBy: 'recent hesitation' };
    }
    const isPartyDebuff = !isEnemy && (R.PARTY_DEBUFFS.includes(rawStatus) || R.NSFW_PARTY_DEBUFFS.includes(rawStatus));
    if (!isEnemy) {
        const directWard = memberResistingGear(entity, rawStatus);
        if (directWard) return { status: rawStatus, escalatedFrom: null, blockedBy: directWard.name };
        if (isPartyDebuff && hasStatus(entity, 'WARDED')) {
            useUp(entity, 'WARDED');
            return { status: rawStatus, escalatedFrom: null, blockedBy: 'WARDED barrier' };
        }
    }
    if (state.aiOutcomes) {
        const duration = Math.min(2, turns);
        // A disabling status applied before this enemy acts spends its first
        // turn immediately. A counter applied during defense starts next round.
        const skipsNow = isEnemy && state.combat?.phase === 'player' &&
            ['STUNNED', 'FEAR', 'ENTHRALLED', 'HESITANT'].includes(rawStatus);
        if (markFresh && !skipsNow) giveStatus(state, entity, rawStatus, duration);
        else entity.statuses[rawStatus] = duration;
        return { status: rawStatus };
    }
    let status = rawStatus;
    let escalatedFrom = null;
    if (status === 'AROUSED' && !isEnemy && state?.nsfw && hasStatus(entity, 'AROUSED')) {
        status = 'ON-THE-EDGE';
        escalatedFrom = 'AROUSED';
    } else if (status === 'SUBMISSIVE' && !isEnemy && state?.nsfw && hasStatus(entity, 'SUBMISSIVE')) {
        status = hasStatus(entity, 'AROUSED') ? 'ON-THE-EDGE' : 'AROUSED';
        escalatedFrom = 'SUBMISSIVE';
    } else if (status === 'RATTLED' && !isEnemy && hasStatus(entity, 'RATTLED')) {
        status = 'CONCUSSED';
        escalatedFrom = 'RATTLED';
    } else if (status === 'CHILLED' && hasStatus(entity, 'CHILLED')) {
        status = isEnemy ? 'STUNNED' : 'BOUND';
        escalatedFrom = 'CHILLED';
    } else if (status === 'SHOCKED' && isEnemy && hasStatus(entity, 'SHOCKED')) {
        status = 'STUNNED';
        escalatedFrom = 'SHOCKED';
    } else if (status === 'SUPPRESSED' && isEnemy && hasStatus(entity, 'SUPPRESSED')) {
        status = state?.combat?.cls === 'NORMAL BATTLE' ? 'FEAR' : 'WEAKENED';
        escalatedFrom = 'SUPPRESSED';
    } else if (status === 'OFF-BALANCE' && isEnemy && hasStatus(entity, 'OFF-BALANCE')) {
        status = 'EXPOSED';
        escalatedFrom = 'OFF-BALANCE';
    } else if (status === 'FLUSTERED' && isEnemy && state?.nsfw && hasStatus(entity, 'FLUSTERED')) {
        status = 'LUST-DRUNK';
        escalatedFrom = 'FLUSTERED';
    } else if (status === 'TEASED' && isEnemy && state?.nsfw && hasStatus(entity, 'TEASED')) {
        status = 'OVERSTIMULATED';
        escalatedFrom = 'TEASED';
    }
    if (!isEnemy && escalatedFrom) {
        const escalatedWard = memberResistingGear(entity, status);
        if (escalatedWard) return { status, escalatedFrom: null, blockedBy: escalatedWard.name };
    }
    if (escalatedFrom) {
        useUp(entity, escalatedFrom);
        if (status === 'ON-THE-EDGE' && escalatedFrom === 'SUBMISSIVE') useUp(entity, 'AROUSED');
    }
    const alreadyHadStatus = hasStatus(entity, status);
    if (markFresh) giveStatus(state, entity, status, turns);
    else entity.statuses[status] = turns;
    if (isEnemy) {
        if (['CORRODED', 'PROVOKED', 'DISARMED', 'SHOCKED', 'UNDRESSED'].includes(status)) useUp(entity, 'GUARDED');
        if (['PROVOKED', 'ENRAGED', 'SMITTEN', 'LUST-DRUNK'].includes(status) && hasStatus(entity, 'HESITANT')) {
            useUp(entity, 'HESITANT');
        }
        if (status === 'PROVOKED' && actor?.name) entity.provokedBy = actor.name;
        if (status === 'SMITTEN' && actor?.name) entity.smittenBy = actor.name;
        if (status === 'HESITANT') {
            const onSkipGrace = Boolean(
                state?.combat &&
                    M.ordinary(state.combat.cls) &&
                    entity.hesitantSkipRound === state.combat.round - 1 &&
                    (entity.resolve ?? 0) < 100,
            );
            if (onSkipGrace) entity.hesitantWeakOnly = true;
            else delete entity.hesitantWeakOnly;
        }
        const escalatedMoraleBonus =
            escalatedFrom === 'SUPPRESSED' && status === 'WEAKENED'
                ? 15
                : escalatedFrom === 'OFF-BALANCE' && status === 'EXPOSED'
                  ? 10
                  : 0;
        if (
            (escalatedMoraleBonus > 0 ||
                ['LUST-DRUNK', 'TEASED', 'OVERSTIMULATED', 'DISARMED', 'SMITTEN'].includes(status) ||
                (status === 'HESITANT' && !alreadyHadStatus)) &&
            !state.combat?.locked &&
            entity.line > 0
        ) {
            const lineBonus =
                escalatedMoraleBonus > 0
                    ? escalatedMoraleBonus
                    : status === 'OVERSTIMULATED'
                      ? 20
                      : status === 'LUST-DRUNK' || status === 'DISARMED' || status === 'HESITANT'
                        ? 15
                        : 10;
            entity.line = Math.min(100, entity.line + lineBonus);
        }
    } else {
        if (status === 'EDGED' && entity.momentum > 75) entity.momentum = 75;
        if (status === 'CONCUSSED' && entity.momentum > 0) entity.momentum = Math.max(0, entity.momentum - 10);
        if (status === 'MOUNTED') {
            entity.pos = 'near';
            delete entity.coverProp;
            entity.spot = actor?.name ? `pinned by ${actor.name}`.slice(0, 48) : 'pinned at close range';
            entity.engagedWith = actor?.name || '__mounted__';
        }
    }
    return { status, escalatedFrom, blockedBy: null };
}

// ---------- events ----------

function say(events, kind, text, detail = '') {
    events.push(detail ? { kind, text, detail } : { kind, text });
}

/** "×1.25" with at most two decimals. */
function times(value) {
    return `×${Math.round(value * 100) / 100}`;
}

/** Running totals for the after-battle recap. Only shown to you, never sent to the AI. */
function newStats() {
    return { dealt: 0, taken: 0, healed: 0, items: 0, downs: 0 };
}
function tally(state, key, amount = 1) {
    const combat = state.combat;
    if (!combat || !amount) return;
    combat.stats ??= newStats();
    combat.stats[key] += amount;
}

function earnXp(state, count, events, underdogMult = 1) {
    syncPcLevel(state);
    const bonusNote = underdogMult > 1 ? ` (Underdog ${times(underdogMult)})` : '';
    say(events, 'good', `Party gained ${count} XP${bonusNote}.`);

    const leveled = [];
    for (const member of state.party) {
        if (state.combat?.enemies?.some((e) => e.defected && identityKey(e.name) === identityKey(member.name))) continue;
        const before = getMemberLv(member, state);
        let lv = before;
        let xp = Math.max(0, (member.pc ? state.xp : (member.xp ?? 0)) + count);
        while (xp >= R.XP_PER_LV_STEP * lv) {
            xp -= R.XP_PER_LV_STEP * lv;
            lv++;
        }
        const prevStats = ensureMemberStats(member, state);
        member.level = lv;
        member.xp = xp;
        if (member.pc) {
            state.level = lv;
            state.xp = xp;
        }
        if (lv !== before) {
            const nextStats = R.scaleStatsOnLevelChange(prevStats, before, lv);
            const prevMax = member.maxHp;
            const baseHp = memberBaseHp(member);
            const vitBonus = characterStatsActive(state) ? R.vitHpBonus(nextStats.vit) : R.HP_PER_LV * (lv - 1);
            member.stats = nextStats;
            member.maxHp = Math.max(4, baseHp + vitBonus);
            const change = member.maxHp - prevMax;
            member.lvBonus = clamp(Math.max(0, vitBonus), 0, Math.max(0, member.maxHp - 1));
            member.hp = member.downed ? 0 : clamp(member.hp + Math.max(0, change), 1, member.maxHp);
            leveled.push({ member, before, after: lv, change });
        }
        if (!member.pc) {
            rememberNpcLevel(state, member.name, lv, xp, { stats: member.stats });
        }
    }
    if (!leveled.length) return;
    const allSame =
        leveled.length === state.party.length &&
        leveled.every((entry) => entry.after === leveled[0].after && entry.change === leveled[0].change);
    if (allSame) {
        const { after, before, change } = leveled[0];
        say(events, 'good', `LV ${after > before ? 'increased' : 'set'} to ${after}. Max HP ${change > 0 ? '+' : ''}${change}.`);
    } else {
        for (const { member, after, change } of leveled) {
            say(events, 'good', `${member.name} reached LV ${after}! Max HP ${change > 0 ? '+' : ''}${change}.`);
        }
    }
}

// ---------- combat flow ----------

function enemyMaxHp(state, cls, entry, rng, enemyLv = getLv(state), { partyCount = 1, enemyCount = 1 } = {}) {
    const [min, max] = R.ENEMY_HP[cls];
    const scale = 1 + R.ENEMY_GROWTH_PER_LV[cls].hp * (Math.max(1, enemyLv) - 1);
    const sizeKey = String(entry?.size ?? '').toLowerCase();
    const size = Object.hasOwn(R.ENEMY_SIZE, sizeKey) ? R.ENEMY_SIZE[sizeKey] : 1;
    const outnumbered = R.outnumberedEnemyHpMult(cls, partyCount, enemyCount);
    const lo = Math.round(min * scale * size * outnumbered);
    const hi = Math.round(max * scale * size * outnumbered);
    if (state.aiOutcomes) {
        const hp = toInt(entry?.hp);
        return hp > 0 ? clamp(hp, 1, 9999) : Math.round((lo + hi) / 2);
    }
    return rollInt(rng, lo, hi);
}

const ARMORED_NAME_RE =
    /\b(armored|armoured|shielded|shieldbearer|plated|juggernaut|sentinel|colossus|ironclad|stoneclad|rockclad|shell|carapace)\b/i;
const CLEAVE_NAME_RE =
    /\b(cleave|cleaver|whirlwind|hydra|swarm|horde|dragon|wyvern|wyrm|giant|titan|behemoth|colossus|mammoth|leviathan|ogre|troll|cyclops|rex)\b/i;

function startOrJoinEncounter(state, data, rng, events, index = 0, answered = null) {
    if (state.gameOver) {
        say(events, 'warn', 'Ignored a new encounter after game over.');
        return;
    }
    syncPcLevel(state);
    const pcLv = getLv(state);
    const rawCls = data.class ?? data.cls;
    let cls = R.normalizeClass(rawCls);
    const list = Array.isArray(data.enemies) ? data.enemies : data.enemy ? [data.enemy] : [];
    const entries = list
        .map((entry) => (typeof entry === 'string' ? { name: entry } : entry))
        .filter((entry) => Boolean(cleanEntityName(entry?.name, 40)) && (numberedRole(entry.name) || !deceased(state, entry.name)));

    const notRandom = data.random === false || /^(false|no)$/i.test(String(data.random ?? ''));
    const pendingEnc = state.encounter?.pending;
    const hasToldPending = Boolean(
        !state.combat &&
            pendingEnc &&
            R.RANDOM_ENCOUNTER_CLASSES.includes(cls) &&
            !notRandom &&
            (!pendingEnc.tracked || !answered || encounterWasTold(pendingEnc, answered)),
    );
    if (hasToldPending && pcLv >= 2 && pendingEnc?.cls === 'MINI-BOSS' && (!rawCls || cls === 'NORMAL BATTLE')) {
        cls = 'MINI-BOSS';
    }

    if (!state.combat) {
        if (!entries.length) {
            say(events, 'warn', 'Encounter had no enemies, so it was ignored.');
            return;
        }
        syncPartyFormation(state);
        for (const m of state.party) {
            m.momentum = 0;
            m.pos = m.downed ? 'near' : (m.formation ?? 'near');
            clearCombatSpot(m);
        }
        const standingStart = state.party.filter((m) => !m.downed);
        if (standingStart.length && !standingStart.some((m) => m.pos !== 'far')) {
            for (const m of standingStart) m.pos = 'near';
        }
        // seed: ties CONFUSED/trait/ambush rolls to this fight without using the tag's dice (enemy HP stays as it was).
        const seed = hashString(`${cls}|${entries.map((entry) => cleanEntityName(entry.name, 40)).join('|')}`);
        const answeredAction = answered?.is_user ? detectStoryOpeningStrike(state, answered.mes) : null;
        const openingItem = !answeredAction && answered?.is_user && openingItemAttempt(state, answered.mes);
        const onFieldPlayerAmbush = Boolean(
            !isBoolFalse(data.playerAmbush) &&
                !isBoolTrue(data.ambush) &&
                hasToldPending &&
                pendingEnc?.onField &&
                pendingEnc?.spotted &&
                (answeredAction?.ambush || (openingItem?.offensive && STORY_PLAYER_AMBUSH_RE.test(answered.mes))),
        );
        const playerAmbush = Boolean(
            isBoolTrue(data.playerAmbush) ||
                isBoolTrue(data.preemptive) ||
                isBoolTrue(data.surprise) ||
                onFieldPlayerAmbush,
        );
        let ambush = false;
        if (!playerAmbush) {
            if (isBoolTrue(data.ambush)) ambush = true;
            else if (isBoolFalse(data.ambush)) ambush = false;
            else if (hasToldPending && typeof pendingEnc.ambush === 'boolean') ambush = pendingEnc.ambush;
            else if (state.ambushes === true && M.ordinary(cls)) {
                const ambushChance = Math.min(0.75, R.AMBUSH_CHANCE * partySpdProfile(state).ambushMult);
                ambush = makeRng(hashString(`ambush|${seed}|${index}`))() < ambushChance;
            }
        }

        const isRolledStart = Boolean(hasToldPending && !pendingEnc?.storySpot);
        state.combat = {
            cls,
            round: 1,
            phase: ambush ? 'enemy' : 'player',
            ...(ambush ? { ambush: true } : {}),
            ...(playerAmbush ? { playerAmbush: true } : {}),
            ...(isRolledStart ? { random: true } : {}),
            ...(isRolledStart && pendingEnc?.theme ? { theme: pendingEnc.theme } : {}),
            ...(isRolledStart && pendingEnc?.gender ? { foeGender: pendingEnc.gender } : {}),
            ...(isRolledStart && pcLv >= 2 && pendingEnc?.tier ? { randomTier: pendingEnc.tier } : {}),
            enemies: [],
            acted: ambush ? state.party.filter((m) => !m.downed).map((m) => m.name) : [],
            attacks: [],
            locked: data.surrender === false,
            surrender: data.surrender,
            defenses: [],
            options: null,
            env: null,
            fresh: [],
            stats: newStats(),
            seed,
        };
        // "random": false: the AI ran the player's or the story's fight instead of a rolled encounter.
        if (notRandom) state.combat.notRandom = true;
        state.aftermath = null;
        say(events, 'info', `${cls} begins!`);
        if (ambush) say(events, 'bad', 'AMBUSH! The enemy strikes first!');
        if (playerAmbush) {
            for (const m of standingStart) M.change(m, R.AMBUSH_MOMENTUM_GAIN, events);
            say(events, 'good', `PLAYER AMBUSH! Caught the enemy off-guard (+${R.AMBUSH_MOMENTUM_GAIN} Momentum; foes start OFF-BALANCE)!`);
        }
    } else if (data.class || data.cls) {
        state.combat.cls = cls;
        if (!R.RANDOM_ENCOUNTER_CLASSES.includes(cls)) {
            state.combat.random = false;
            delete state.combat.theme;
            delete state.combat.foeGender;
        }
    }

    const isRandom = Boolean((hasToldPending && !pendingEnc?.storySpot) || state.combat.random);
    const uncappedEnemyLv = !isRandom;
    const encLv = R.parseEntityLevel(data.level ?? data.lv ?? data.tier ?? data.rank, pcLv, {
        uncapped: uncappedEnemyLv,
    });
    const rolledRandomLv =
        isRandom && pcLv >= 2
            ? R.parseEntityLevel(pendingEnc?.tier ?? state.combat?.randomTier, pcLv, { uncapped: false })
            : null;
    const maxEnemies = getMaxEnemies(state);
    const hordeMin = getHordeThreshold(state);
    let droppedForCap = 0;
    const existingActive = activeEnemies(state);
    const seenSpawnKeys = new Set(state.combat.enemies.map((e) => identityKey(e.name)));
    let incomingUniqueCount = 0;
    for (const entry of entries) {
        const nm = cleanEntityName(entry?.name, 40);
        const key = nm ? identityKey(nm) : '';
        if (!key || seenSpawnKeys.has(key)) continue;
        seenSpawnKeys.add(key);
        incomingUniqueCount += 1;
    }
    const standingPartyCount = Math.max(1, state.party.filter((m) => !m.downed).length);
    const activeGroupCount = Math.max(1, Math.min(maxEnemies, existingActive.length + incomingUniqueCount));
    const resolveRawEnemyPos = (rawEntry) => {
        const exp = R.normalizePosition(rawEntry?.pos ?? rawEntry?.position ?? data.pos ?? data.position);
        if (exp) return exp;
        const nm = cleanEntityName(rawEntry?.name, 40);
        return R.isBacklineEnemyName(nm) ? 'far' : 'near';
    };
    const batchHasEnemyFront =
        existingActive.some((e) => (e.pos ?? 'near') !== 'far') ||
        entries.some((rawEntry) => resolveRawEnemyPos(rawEntry) !== 'far');

    const envForSpawn =
        state.combat.env ?? (data.env && typeof data.env === 'object' && !Array.isArray(data.env) ? data.env : null);

    for (const entry of entries) {
        if (state.combat.enemies.length >= MAX_BATTLE_ENEMIES) break;
        const name = cleanEntityName(entry.name, 40);
        if (!name || state.combat.enemies.some((e) => identityKey(e.name) === identityKey(name))) continue;
        if (activeEnemies(state).length >= maxEnemies) {
            droppedForCap += 1;
            continue;
        }
        const entryLv = R.parseEntityLevel(entry?.level ?? entry?.lv ?? entry?.tier ?? entry?.rank, pcLv, {
            uncapped: uncappedEnemyLv,
        });
        const explicitLv = entryLv ?? encLv;
        const actor = bindActor(state, name, index, true);
        state.spawnSerial = (state.spawnSerial ?? 0) + 1;
        const remembered = !isRandom ? findNpcLevel(state, name) : null;
        const foeLv = remembered
            ? Math.max(remembered.level, explicitLv ?? 0)
            : (explicitLv ?? rolledRandomLv ?? pcLv);
        if ((explicitLv !== null || remembered) && !isRandom) rememberNpcLevel(state, name, foeLv);

        const enemyCls = R.parseBattleClass(entry?.class ?? entry?.cls) ?? state.combat.cls;
        const maxHp = enemyMaxHp(state, enemyCls, entry, rng, foeLv, {
            partyCount: standingPartyCount,
            enemyCount: activeGroupCount,
        });
        const rawTrait = cleanText(entry?.trait, 24).toLowerCase();
        const sizeKey = String(entry?.size ?? '').toLowerCase();
        const isArmored =
            isBoolTrue(entry?.guarded) ||
            isBoolTrue(entry?.armored) ||
            rawTrait === 'guarded' ||
            rawTrait === 'armored' ||
            ((!state.contextualCombat || state.enemyTraits) && !isBoolFalse(entry?.guarded) &&
                !isBoolFalse(entry?.armored) &&
                (ARMORED_NAME_RE.test(name) ||
                    (state.enemyTraits === true &&
                        makeRng(hashString(`trait-guard|${state.combat.seed}|${index}|${name}`))() <
                            R.ENEMY_TRAIT_CHANCE)));
        const isCleave =
            isBoolTrue(entry?.cleave) ||
            rawTrait === 'cleave' ||
            ((!state.contextualCombat || state.enemyTraits) && !isBoolFalse(entry?.cleave) &&
                (sizeKey === 'strong' ||
                    sizeKey === 'horde' ||
                    CLEAVE_NAME_RE.test(name) ||
                    (state.enemyTraits === true &&
                        makeRng(hashString(`trait-cleave|${state.combat.seed}|${index}|${name}`))() <
                            R.ENEMY_TRAIT_CHANCE)));
        const explicitMindless =
            isBoolTrue(entry?.mindless) || isBoolTrue(data.mindless)
                ? true
                : isBoolFalse(entry?.mindless) || isBoolFalse(data.mindless)
                  ? false
                  : null;
        let foePos = resolveRawEnemyPos(entry);
        if (foePos === 'far' && !batchHasEnemyFront) foePos = 'near';
        const rawSpot = cleanSpotText(entry?.spot ?? entry?.where ?? entry?.at ?? entry?.prop ?? entry?.location);
        const spawnCoverProp =
            foePos === 'cover'
                ? R.matchCoverProp(rawSpot, envForSpawn) ?? (!rawSpot ? R.usableCoverProps(envForSpawn)[0] ?? null : null)
                : null;
        const spawnSpot = foePos === 'cover' ? formatCoverSpot(rawSpot, spawnCoverProp) : rawSpot;
        const noResolve =
            state.combat.surrender === false ||
            state.combat.cls === 'CLIMAX BATTLE' ||
            isBoolFalse(entry?.surrender) ||
            (R.isTrapHazardName(name) && state.combat.surrender !== true && !isBoolTrue(entry?.surrender));
        const foeLine =
            noResolve
                ? 0
                : M.surrenderLine(state.combat.cls, isBoolTrue(entry?.surrender) ? true : state.combat.surrender);
        const initResolve = noResolve ? 0 : clamp(toInt(entry?.resolve) ?? 0, 0, 100);
        const foeObj = {
            name, actorId: actor.id, encounterId: 'spawn-' + state.spawnSerial,
            cls: enemyCls,
            level: foeLv,
            hp: maxHp,
            maxHp,
            line: foeLine,
            resolve: initResolve,
            statuses: {},
            pos: foePos,
            state: 'active',
            ...(spawnCoverProp ? { coverProp: spawnCoverProp } : {}),
            ...(spawnSpot ? { spot: spawnSpot } : {}),
            ...(noResolve ? { noResolve: true } : {}),
            ...(isArmored ? { armored: true } : {}),
            ...(isCleave ? { cleave: true } : {}),
            ...(explicitMindless !== null ? { mindless: explicitMindless } : {}),
        };
        state.combat.enemies.push(foeObj);
        if (isArmored) {
            if (state.combat.phase !== 'player') giveStatus(state, foeObj, 'GUARDED', 2);
            else foeObj.statuses.GUARDED = 2;
        }
        if (state.combat.playerAmbush && state.combat.round === 1 && !state.combat.acted.length) {
            foeObj.statuses['OFF-BALANCE'] = 1;
        }
        const traitTags = [
            foePos !== 'near' ? R.POS_LABELS[foePos] : '',
            isArmored ? 'Armored: GUARDED' : '',
            isCleave ? 'Cleave' : '',
            foeObj.statuses['OFF-BALANCE'] ? 'OFF-BALANCE' : '',
        ].filter(Boolean);
        if (state.combat.random) logNpc(state, 'foes', name);
        const lvNote = foeLv !== pcLv ? `LV ${foeLv} · ` : '';
        say(events, 'info', `${name} appears (${lvNote}HP ${maxHp}${traitTags.length ? ` · ${traitTags.join(', ')}` : ''}).`);
    }
    if (droppedForCap > 0) {
        say(
            events,
            'warn',
            `Enemy limit reached (${maxEnemies} active ${maxEnemies === 1 ? 'enemy' : 'enemies'}; ${hordeMin}+ foes count as one "size":"horde" enemy).`,
        );
    }
    if (data.env && typeof data.env === 'object' && !Array.isArray(data.env)) setEnv(state, data.env, events);
}

function setOptions(state, data) {
    if (!state.combat) return;
    if (Array.isArray(data.options)) {
        const ideas = data.options
            .map((x) => cleanText(x, 80))
            .filter((x) => x && norm(x) && !PLACEHOLDER_NAMES.has(x.toLowerCase()) && !/^(idea [ab12]|option [ab12]|\.{2,})$/i.test(x))
            .slice(0, 4);
        if (ideas.length) state.combat.options = { actor: cleanQueryName(data.actor, 40), ideas };
    }
}

const CORPSE_PROP_RE = /\b(corpse|cadaver|dead\s+body|lifeless\s+body|dead\s+man|dead\s+woman|remains)\b/i;

/** The arena: usable props, bystanders and conditions. Each list replaces the old one when given. */
function setEnv(state, data, events = null) {
    if (!state.combat) return;
    const list = (value) =>
        (Array.isArray(value) ? value : value ? [value] : [])
            .map((entry) => cleanText(entry, 80))
            .filter((entry) => entry && norm(entry) && !PLACEHOLDER_NAMES.has(entry.toLowerCase()))
            .slice(0, 6);
    const old = state.combat.env ?? { objects: [], bystanders: [], factors: [] };
    const pick = (...keys) => {
        const key = keys.find((k) => k in data);
        return key === undefined ? null : list(data[key]);
    };
    state.combat.env = {
        objects: pick('objects', 'props', 'items') ?? old.objects,
        bystanders: pick('bystanders', 'npcs') ?? old.bystanders,
        factors: pick('factors', 'conditions', 'hazards') ?? old.factors,
    };
    const usable = R.usableCoverProps(state.combat.env);
    if (usable.length) {
        const pool = [...state.party.filter((m) => !m.downed), ...activeEnemies(state)];
        for (const entity of pool) {
            if (entity.pos === 'cover' && !entity.coverProp) {
                const matched = R.matchCoverProp(entity.spot, state.combat.env) ?? usable[0];
                if (matched) {
                    entity.coverProp = matched;
                    if (!entity.spot) entity.spot = formatCoverSpot('', matched);
                }
            }
        }
    }
    collapsePositions(state, events);
}

/**
 * Strips hallucinated mid-fight corpse props (e.g. `"Guard corpse"`) from `combat.env` whenever the
 * corresponding enemy still has `> 0` HP, while preserving any pre-existing room corpse props recorded
 * when the encounter opened and any corpses of genuinely defeated enemies.
 */
function sanitizeLivingEnemyCorpses(state, events = null) {
    const combat = state?.combat;
    if (!combat?.env) return;
    const living = activeEnemies(state);
    if (!living.length) return;
    const slain = (combat.enemies ?? []).filter((e) => e.state === 'killed' || e.state === 'defeated' || e.hp <= 0);
    const initialSet = new Set((combat.initialCorpseProps ?? []).map((s) => norm(s)));
    const tokenWords = (name) =>
        String(name ?? '')
            .toLowerCase()
            .match(/[a-z]{3,}/g) ?? [];
    const livingWords = new Set(living.flatMap((e) => tokenWords(e.name)));
    const slainWords = new Set(slain.flatMap((e) => tokenWords(e.name)));

    const shouldStrip = (entry) => {
        if (!CORPSE_PROP_RE.test(entry)) return false;
        if (initialSet.has(norm(entry))) return false;
        if (!slain.length) return true;
        const words = tokenWords(entry).filter(
            (w) => !['corpse', 'cadaver', 'dead', 'body', 'lifeless', 'man', 'woman', 'remains'].includes(w),
        );
        const matchesLiving = words.some((w) => livingWords.has(w));
        const matchesSlain = words.some((w) => slainWords.has(w));
        return matchesLiving && !matchesSlain;
    };

    const prevLen = combat.env.objects?.length ?? 0;
    combat.env.objects = (combat.env.objects ?? []).filter((entry) => !shouldStrip(entry));
    combat.env.bystanders = (combat.env.bystanders ?? []).filter((entry) => !shouldStrip(entry));
    combat.env.factors = (combat.env.factors ?? []).filter((entry) => !shouldStrip(entry));
    if ((combat.env.objects?.length ?? 0) !== prevLen) {
        collapsePositions(state, events);
    }
}

/** Who is acting: the named member if valid, else whoever is up next. */
function resolveActor(state, data, events) {
    const name = cleanQueryName(data.actor ?? data.by ?? data.member, 40);
    let member = name ? findMember(state, name) : null;
    if (name && !member) say(events, 'warn', `Unknown party member "${name}"; used whoever was up next.`);
    member ??= currentActor(state) ?? state.party.find((m) => !m.downed) ?? null;
    if (member?.downed) {
        say(events, 'warn', `${member.name} is DOWNED and can't act.`);
        return null;
    }
    return member;
}

function canTakeTurn(state, label, events) {
    if (!state.combat) {
        say(events, 'warn', `${label} outside combat was ignored.`);
        return false;
    }
    if (state.combat.phase !== 'player') {
        say(events, 'warn', `${label} came during the enemies' turn and was ignored.`);
        return false;
    }
    return true;
}

function useTurn(state, member, events) {
    const combat = state.combat;
    if (!combat || !member) return;
    if (combat.acted.includes(member.name)) {
        say(events, 'warn', `${member.name} already acted this round.`);
        return;
    }
    if (combat.moved) delete combat.moved[member.name];
    if (combat.movedSpot) delete combat.movedSpot[member.name];
    combat.acted.push(member.name);
}

const PLACEHOLDER_TARGET_RE = /^(?:intended\s+foe|foe(?:\s+name)?|distinct\s+foe|enemy(?:\s+name)?|target)$/i;

function pickTarget(state, name, events, label) {
    const c = state.combat;
    const p = c?.pending;
    if (p && (p.action === 'FIGHT' || p.action === 'SHOOT') && p.target && !p.targetFlexible) {
        const locked = findEnemy(c, p.target, { activeOnly: true });
        if (locked) return locked;
    }
    const rawQuery = cleanQueryName(name, 40);
    const query = PLACEHOLDER_TARGET_RE.test(rawQuery) ? '' : rawQuery;
    const enemy = query ? findEnemy(c, query, { activeOnly: true }) : null;
    if (enemy) return enemy;
    if (p?.target) {
        const fallback = findEnemy(c, p.target, { activeOnly: true });
        if (fallback) return fallback;
    }
    const active = activeEnemies(state);
    if (!query && (active.length === 1 || (p?.freeform && active.length > 0))) return active[0];
    say(events, 'warn', `${label}: no active enemy named "${rawQuery || '?'}".`);
    return null;
}

function tryWeaponInflict(state, actor, target, rng, events, mult = 1, { fromDefense = false, mode = 'melee' } = {}) {
    if (!target || target.state !== 'active' || target.hp <= 0) return;
    const othersWaiting = waitingMembers(state).some((m) => m !== actor);
    for (const perk of memberInflicts(state, actor, { mode })) {
        const effChance = clamp(Math.round(perk.chance * mult), 5, 95);
        if (rollInt(rng, 1, 100) > effChance) continue;
        const markFresh =
            fromDefense ||
            (['EXPOSED', 'OFF-BALANCE', 'BOUND', 'MARKED', 'CORRODED', 'UNDRESSED'].includes(perk.status) &&
                !othersWaiting);
        const { status, escalatedFrom } = applyStatusEffect(state, target, perk.status, 2, {
            actor,
            markFresh,
        });
        say(
            events,
            'good',
            escalatedFrom
                ? `${perk.name} afflicted ${target.name}: ${escalatedFrom} escalated to ${status} (2 turns)!`
                : `${perk.name} inflicted ${status} on ${target.name} (2 turns)!`,
        );
    }
}

function calcFightDamage(state, actor, target, roll, verdict, { ranged = false } = {}) {
    const actorLv = getMemberLv(actor, state);
    const power = memberFightPower(state, actor);
    const actorStr = characterStatsActive(state) ? memberEffectiveStats(state, actor).str : null;
    const statNote =
        actorStr !== null && actorStr !== actorLv + 1
            ? `STR ${actorStr}${actor.pc ? '' : ', companion'}`
            : `LV ${actorLv}${actor.pc ? '' : ', companion'}`;
    const gearAtk = memberAtkBonus(actor, { mode: ranged ? 'ranged' : 'melee' });
    let damage = (roll + power + gearAtk) * R.FIGHT_VERDICTS[verdict];
    const why = [
        `1d6 rolled ${roll} + attack ${power} (${statNote})${gearAtk ? ` + ${ranged ? 'ranged ' : ''}gear +${gearAtk}` : ''}`,
        `${verdict} ${times(R.FIGHT_VERDICTS[verdict])}`,
    ];
    const mod = (on, label, factor) => {
        if (on) {
            damage *= factor;
            why.push(`${label} ${times(factor)}`);
        }
    };
    const actorPos = actor.pos ?? 'near';
    const targetPos = target.pos ?? 'near';
    const overwatchActive = ranged && damage > 0 && hasStatus(actor, 'OVERWATCH');
    if (damage > 0 && hasStatus(actor, 'INSPIRED')) mod(true, 'INSPIRED', 1.5);
    if (damage > 0 && hasStatus(actor, 'CONCEALED')) mod(true, 'CONCEALED', 1.5);
    if (overwatchActive) mod(true, 'OVERWATCH', 1.5);
    mod(hasStatus(actor, 'EMPOWERED'), 'EMPOWERED', 1.5);
    mod(hasStatus(target, 'EXPOSED'), 'EXPOSED', 1.5);
    mod(hasStatus(actor, 'RATTLED'), 'RATTLED', 0.75);
    mod(hasStatus(actor, 'EXHAUSTED'), 'EXHAUSTED', 0.75);
    mod(hasStatus(actor, 'BLINDED'), 'BLINDED', 0.6);
    mod(!ranged && hasStatus(actor, 'SUPPRESSED'), 'SUPPRESSED (melee rush)', 0.6);
    mod(hasStatus(actor, 'HYPNOTIZED'), 'HYPNOTIZED', 0.5);
    mod(hasStatus(actor, 'SHAMED'), 'SHAMED', 0.75);
    mod(hasStatus(actor, 'SUBMISSIVE'), 'SUBMISSIVE', 0.6);
    mod(hasStatus(target, 'OFF-BALANCE'), `${target.name} OFF-BALANCE`, 1.25);
    mod(hasStatus(target, 'BOUND'), `${target.name} BOUND`, 1.15);
    mod(hasStatus(target, 'MARKED'), `${target.name} MARKED`, 1.25);
    mod(hasStatus(target, 'SHOCKED'), `${target.name} SHOCKED`, 1.25);
    mod(hasStatus(target, 'CORRODED'), `${target.name} CORRODED`, 1.35);
    mod(hasStatus(target, 'UNDRESSED'), `${target.name} UNDRESSED`, 1.25);
    mod(hasStatus(target, 'OVERSTIMULATED'), `${target.name} OVERSTIMULATED`, 1.5);
    mod(
        !overwatchActive && hasStatus(target, 'GUARDED'),
        ranged ? `${target.name} GUARDED (ranged pierce)` : `${target.name} GUARDED`,
        ranged ? R.RANGED_GUARDED_MULT : 0.5,
    );
    if (!ranged) {
        mod(targetPos === 'far', `${target.name} FAR (rush break-through)`, R.FIGHT_VS_FAR_MULT);
        mod(actorPos === 'cover', `${actor.name} breaking COVER`, R.FIGHT_FROM_COVER_MULT);
    } else {
        mod(isShooterCrowded(state, actor), 'crowded melee', R.SHOOT_CROWDED_MULT);
        mod(actorPos === 'far', 'FAR vantage', R.SHOOT_FAR_MULT);
        mod(!overwatchActive && targetPos === 'cover', `${target.name} COVER`, R.SHOOT_VS_COVER_MULT);
    }
    damage = damage > 0 ? Math.max(1, Math.round(damage)) : 0;
    return { damage, detail: `${why.join(' · ')} → ${damage}` };
}

function resolvePendingSkillTeam(state, p, actor) {
    if (!Array.isArray(p?.team) || p.team.length < 2) return [actor];
    const resolved = [];
    for (const name of p.team) {
        const m = findMember(state, name);
        if (m && !resolved.includes(m)) resolved.push(m);
    }
    return resolved.length >= 2 ? resolved : [actor];
}

function calcTeamSkillBase(state, teamMembers, rolls, description) {
    let total = 0;
    teamMembers.forEach((member, idx) => {
        const mode = skillAttackMode(member, description);
        const die = rolls?.[idx] ?? 3;
        total += die + memberFightPower(state, member) + memberAtkBonus(member, { mode });
    });
    return total;
}

function calcSkillStrike(
    actor,
    target,
    base,
    mult,
    { state = null, skillText = '', tierIndex = 0, fromDefense = false, mode = 'melee', isAoE = false, teamMembers = null } = {},
) {
    const team = Array.isArray(teamMembers) && teamMembers.length >= 2 ? teamMembers : null;
    const participants = team ?? [actor];
    const teamMult = team ? R.teamSkillMultiplier(team.length) : 1;
    const approach = !fromDefense && skillText ? R.classifySkillApproach(skillText) : null;
    const adapted =
        state?.codeEnemyAdapt !== false &&
        !team &&
        Boolean(approach && target.adapt?.active && target.adapt.key === approach.key);
    const synergy =
        state && R.statusCombosEnabled(state) && !fromDefense && !adapted && approach
            ? R.detectSkillSynergy({
                  approach,
                  tierIndex,
                  actor,
                  teamMembers: team,
                  target,
                  party: state.party,
                  env: state.combat?.env,
                  scene: state.scene,
                  skillText,
              })
            : null;
    const overwatchRanged =
        !fromDefense &&
        (team
            ? participants.some((m) => hasStatus(m, 'OVERWATCH') && skillAttackMode(m, skillText) === 'ranged')
            : mode === 'ranged' && hasStatus(actor, 'OVERWATCH'));
    const coverMitigated =
        !overwatchRanged && !fromDefense && !isAoE && !team && mode === 'ranged' && (target.pos ?? 'near') === 'cover';
    const breaksCover = !fromDefense && !isAoE && !team && mode === 'melee' && (actor.pos ?? 'near') === 'cover';
    const blindedMult = participants.every((m) => m.statuses.BLINDED)
        ? 0.6
        : participants.some((m) => m.statuses.BLINDED)
          ? 0.8
          : 1;
    const submissiveMult = participants.every((m) => m.statuses.SUBMISSIVE)
        ? 0.6
        : participants.some((m) => m.statuses.SUBMISSIVE)
          ? 0.8
          : 1;
    const guardedMult =
        !overwatchRanged && target.statuses.GUARDED ? (team ? R.TEAM_SKILL_GUARDED_MULT : 0.5) : 1;
    const scale =
        mult *
        teamMult *
        (participants.some((m) => m.statuses.EMPOWERED) ? 1.5 : 1) *
        (participants.some((m) => m.statuses.CONCEALED) ? 1.5 : 1) *
        (overwatchRanged ? 1.5 : 1) *
        blindedMult *
        submissiveMult *
        (target.statuses.EXPOSED ? 1.5 : 1) *
        (target.statuses.MARKED ? 1.25 : 1) *
        (target.statuses.SHOCKED ? 1.25 : 1) *
        (target.statuses.CORRODED ? 1.35 : 1) *
        (target.statuses.UNDRESSED ? 1.25 : 1) *
        (target.statuses.OVERSTIMULATED ? 1.5 : 1) *
        guardedMult *
        (coverMitigated ? R.SKILL_RANGED_VS_COVER_MULT : 1) *
        (breaksCover ? R.SKILL_MELEE_FROM_COVER_MULT : 1) *
        (adapted ? R.ADAPTED_SKILL_MULT : 1) *
        (synergy ? synergy.mult : 1);
    return {
        amount: Math.max(1, Math.round(base * scale)),
        scale,
        teamMult,
        adapted,
        synergy,
        approach,
        coverMitigated,
        breaksCover,
    };
}

/**
 * Tracks 1-stance offensive SKILL adaptation on intelligent enemies.
 * Hits 1 & 2 of an approach land at full power; after Hit 2 resolves on a surviving smart foe,
 * `enemy.adapt.active` turns on (`×0.7` damage & 1t max status) until broken by any different approach.
 */
function advanceEnemySkillAdaptation(state, actor, enemy, approach, events) {
    if (state?.codeEnemyAdapt === false) return;
    if (!enemy || enemy.state !== 'active' || enemy.hp <= 0 || !approach || !R.isSmartEnemy(enemy)) return;
    const prev = enemy.adapt;
    if (prev && prev.key === approach.key) {
        prev.hits += 1;
        if (!prev.active && prev.hits >= 2) {
            prev.active = true;
            say(
                events,
                'warn',
                `${enemy.name} adapted to ${approach.label} skills (${times(R.ADAPTED_SKILL_MULT)} damage & 1t max status until broken by a different skill)!`,
            );
        } else if (prev.active) {
            say(
                events,
                'warn',
                `${enemy.name} countered repeated ${approach.label} (${times(R.ADAPTED_SKILL_MULT)}) — switch skill approaches to break their stance!`,
            );
        }
    } else {
        if (prev?.active) {
            say(events, 'good', `${actor.name} broke ${enemy.name}'s ${prev.label} adaptation with ${approach.label}!`);
        }
        enemy.adapt = { key: approach.key, label: approach.label, hits: 1, active: false };
    }
}

/**
 * Predicts exact lethal outcomes for a pending FIGHT or SKILL using its pre-rolled die,
 * so the AI knows before writing whether a verdict defeats the target and ends the battle.
 */
function canEnemyAdaptFight(state, foe) {
    if (state?.codeEnemyAdapt === false) return false;
    if (!foe || foe.state !== 'active') return false;
    if (hasStatus(foe, 'STUNNED') || hasStatus(foe, 'FEAR') || hasStatus(foe, 'CONFUSED')) return false;
    if (M.ordinary(state.combat?.cls) && hasStatus(foe, 'ENTHRALLED')) return false;
    if (hesitantSkipsAttack(state, foe)) return false;
    return true;
}

function resolveFightAdaptation(state, foe, adaptRoll) {
    if (!adaptRoll?.hit || !canEnemyAdaptFight(state, foe)) return null;
    const canDodge = !hasStatus(foe, 'BOUND');
    const alreadyGuarded = hasStatus(foe, 'GUARDED');
    const kind = !canDodge ? 'guard' : adaptRoll.preferGuard ? 'guard' : 'dodge';
    if (kind === 'guard' && alreadyGuarded) return null;
    return {
        kind,
        target: foe.name,
        streak: adaptRoll.streak,
        chance: adaptRoll.chance,
    };
}

function synthesizedIntentPending(state, p, actor) {
    if (!p?.needsIntent || state.aiOutcomes || p.hint?.improvise || p.hint?.candidates?.length) return null;
    const c = state.combat;
    const h = p.hint ?? {};
    const seed = p.seed ?? 0;
    const foes = activeEnemies(state);
    if (h.offensive) {
        const target = h.target ?? (foes.length === 1 ? foes[0].name : undefined);
        return h.description && target
            ? { action: 'ITEM', offensive: true, description: h.description, target, needsIntent: true }
            : null;
    }
    if (
        h.action === 'FIGHT' ||
        h.action === 'SHOOT' ||
        h.alternatives?.includes('FIGHT') ||
        h.alternatives?.includes('SHOOT')
    ) {
        const action = h.action === 'SHOOT' || h.alternatives?.includes('SHOOT') ? 'SHOOT' : 'FIGHT';
        if (action === 'SHOOT' && (!ensureEquipment(actor).ranged?.name || hasStatus(actor, 'DISARMED'))) return null;
        if (action === 'FIGHT' && hasStatus(actor, 'BOUND') && (actor.pos ?? 'near') === 'far') return null;
        const roll = rollInt(makeRng(hashString(seed + '|roll|' + c.seed)), 1, 6);
        let adaptRoll = null;
        if (state.codeEnemyAdapt !== false) {
            const priorFights = c.fightStreaks?.[actor.name] ?? 0;
            const chance = R.fightStreakAdaptChance(priorFights);
            if (chance > 0) {
                const adaptRng = makeRng(hashString(seed + '|adapt|' + c.seed));
                if (adaptRng() < chance) {
                    adaptRoll = {
                        hit: true,
                        preferGuard: adaptRng() < 0.5,
                        streak: priorFights + 1,
                        chance: Math.round(chance * 100),
                    };
                }
            }
        }
        return {
            action,
            target: h.target,
            description: p.description,
            roll,
            adaptRoll,
            needsIntent: true,
            fromAlternatives: Boolean(h.alternatives),
        };
    }
    if (h.action === 'SKILL') {
        const teamNames = Array.isArray(h.team) && h.team.length >= 2 ? h.team : null;
        const teamMembers = teamNames ? teamNames.map((n) => findMember(state, n)).filter(Boolean) : [actor];
        if (teamNames && teamMembers.length !== teamNames.length) return null;
        if (teamMembers.some((m) => m.downed || hasStatus(m, 'SILENCED'))) return null;
        const maxTier = Math.min(maxAffordableSkillTier(state, teamMembers), h.tier ?? 2);
        if (maxTier < 0) return null;
        const roll = rollInt(makeRng(hashString(seed + '|roll|' + c.seed)), 1, 6);
        const teamRolls = teamNames
            ? teamNames.map((_, idx) =>
                  idx === 0 ? roll : rollInt(makeRng(hashString(`${seed}|troll|${idx}|${c.seed}`)), 1, 6),
              )
            : undefined;
        return {
            action: 'SKILL',
            tier: maxTier,
            exactTier: maxTier === 0,
            target: h.target ?? (!h.multiTargets?.length && foes.length === 1 ? foes[0].name : undefined),
            multiTargets: h.multiTargets,
            team: teamNames,
            description: p.description,
            roll,
            teamRolls,
            needsIntent: true,
        };
    }
    return null;
}

export function previewOutcome(state) {
    const c = state?.combat;
    if (!c || c.phase !== 'player' || state.gameOver || state.aiOutcomes) return null;
    const rawPending = c.pending;
    const actor = currentActor(state);
    if (!actor || !rawPending || rawPending.invalid) return null;
    const p = rawPending.needsIntent ? synthesizedIntentPending(state, rawPending, actor) : rawPending;
    if (!p || p.invalid) return null;
    const foes = activeEnemies(state);
    if (p.action === 'ITEM' && p.offensive && state.contextualCombat) {
        const item = findItem(state, p.description);
        if (!item?.offense || item.damage === false || !p.target) return null;
        const targets = offensiveTargets(state, item, p.target);
        if (!targets.length) return null;
        const simKills = (verdict) => {
            const copy = {
                ...state,
                ...structuredClone({ party: state.party, combat: state.combat, inventory: [item] }),
            };
            useOffensiveItem(copy, currentActor(copy), copy.inventory[0], p.target, [], verdict);
            const alive = new Set(activeEnemies(copy).map((e) => e.name));
            return foes.filter((e) => !alive.has(e.name)).map((e) => e.name);
        };
        const hitKills = simKills('hit');
        const glancingKills = simKills('glancing');
        if (!hitKills.length && !glancingKills.length) return null;
        const leftAfter = (killed) => foes.filter((e) => !killed.includes(e.name)).map((e) => e.name);
        return {
            action: 'ITEM',
            item: item.name,
            hitKills,
            glancingKills,
            endsOnHit: hitKills.length > 0 && leftAfter(hitKills).length === 0,
            endsOnGlancing: glancingKills.length > 0 && leftAfter(glancingKills).length === 0,
            remainingOnHit: leftAfter(hitKills),
            remainingOnGlancing: leftAfter(glancingKills),
        };
    }
    if (!p.roll) return null;
    if (p.action === 'FIGHT' || p.action === 'SHOOT') {
        const ranged = p.action === 'SHOOT';
        const target =
            (p.target ? findEnemy(c, p.target, { activeOnly: true }) : null) ??
            (foes.length === 1 ? foes[0] : null);
        if (!target) return null;
        const adapt = p.adaptRoll ? resolveFightAdaptation(state, target, p.adaptRoll) : null;
        if (adapt?.kind === 'dodge') return null;
        const simTarget =
            adapt?.kind === 'guard' && !hasStatus(target, 'GUARDED')
                ? { ...target, statuses: { ...target.statuses, GUARDED: 1 } }
                : target;
        const verdicts = ['glancing', 'hit', 'critical'];
        const killsOn = verdicts.filter(
            (v) => calcFightDamage(state, actor, simTarget, p.roll, v, { ranged }).damage >= target.hp,
        );
        if (!killsOn.length) return null;
        const remaining = foes.filter((e) => e !== target);
        return {
            action: p.action,
            ranged,
            target: target.name,
            killsOn,
            survivesOn: ['miss', ...verdicts.filter((v) => !killsOn.includes(v))],
            endsFight: remaining.length === 0,
            remaining: remaining.map((e) => e.name),
            ...(p.needsIntent ? { needsIntent: true } : {}),
            ...(p.fromAlternatives ? { fromAlternatives: true } : {}),
        };
    }
    if (p.action === 'SKILL') {
        if (p.needsIntent && !p.exactTier) return null;
        if (p.targetFlexible && foes.length > 1) return null;
        const t = M.tiers[p.tier];
        if (!t) return null;
        const { enemy, enemies, multi, all } = M.skillScope(state, p);
        if (!enemy && !all && !multi) return null;
        const isSplit = Boolean(all || multi);
        const targets = all ? foes : multi ? enemies : [enemy];
        const teamMembers = resolvePendingSkillTeam(state, p, actor);
        const isTeam = teamMembers.length >= 2;
        const atkMode = skillAttackMode(actor, p.description);
        const rolls = isTeam ? teamMembers.map((_, idx) => p.teamRolls?.[idx] ?? p.roll) : [p.roll];
        const base = calcTeamSkillBase(state, teamMembers, rolls, p.description);
        const strikeOpts = {
            state,
            skillText: p.description,
            tierIndex: p.tier,
            mode: atkMode,
            isAoE: isSplit,
            teamMembers: isTeam ? teamMembers : null,
        };
        const killedAt = (strength) =>
            targets
                .filter(
                    (e) =>
                        calcSkillStrike(actor, e, base, (t.damage * strength) / (isSplit ? 2 : 1), strikeOpts).amount >=
                        e.hp,
                )
                .map((e) => e.name);
        const cleanKills = killedAt(1);
        const partialKills = killedAt(0.5);
        if (!cleanKills.length && !partialKills.length) return null;
        const leftAfter = (killed) => foes.filter((e) => !killed.includes(e.name)).map((e) => e.name);
        return {
            action: 'SKILL',
            ...(isTeam ? { team: teamMembers.map((m) => m.name) } : {}),
            cleanKills,
            partialKills,
            endsOnClean: cleanKills.length > 0 && leftAfter(cleanKills).length === 0,
            endsOnPartial: partialKills.length > 0 && leftAfter(partialKills).length === 0,
            remainingOnClean: leftAfter(cleanKills),
            remainingOnPartial: leftAfter(partialKills),
        };
    }
    return null;
}

/**
 * Inverse of `previewOutcome`: returns `{ targets: string[] }` when a pending `FIGHT`, `SHOOT`,
 * offensive `ITEM`, or enemy-targeted `SKILL` mathematically CANNOT bring any targeted foe to 0 HP
 * even on the highest possible verdict (`critical`, `hit`, or `clean`), so `[MOMENTUM ENGINE]` can
 * lock out premature prose deaths (e.g. player writes "shoot him in the head" when the roll leaves 7/19 HP).
 */
export function previewSurvival(state) {
    const c = state?.combat;
    if (!c || c.phase !== 'player' || state.gameOver || state.aiOutcomes) return null;
    if (previewOutcome(state)) return null;
    const rawPending = c.pending;
    const actor = currentActor(state);
    if (!actor || !rawPending || rawPending.invalid) return null;
    const p = rawPending.needsIntent ? synthesizedIntentPending(state, rawPending, actor) : rawPending;
    if (!p || p.invalid) return null;
    const foes = activeEnemies(state);
    if (!foes.length) return null;

    if (p.action === 'ITEM' && p.offensive && state.contextualCombat) {
        const item = findItem(state, p.description);
        if (!item?.offense || item.damage === false || !p.target) return null;
        const targets = offensiveTargets(state, item, p.target);
        if (!targets.length) return null;
        return { targets: targets.map((e) => e.name) };
    }

    if (!p.roll) return null;

    if (p.action === 'FIGHT' || p.action === 'SHOOT') {
        const target =
            (p.target && !p.targetFlexible ? findEnemy(c, p.target, { activeOnly: true }) : null) ??
            (foes.length === 1 ? foes[0] : null);
        if (!target) return null;
        return { targets: [target.name] };
    }

    if (p.action === 'SKILL') {
        if (p.targetFlexible && foes.length > 1) return null;
        const t = M.tiers[p.tier];
        if (!t) return null;
        const { enemy, enemies, multi, all, persuade, escape } = M.skillScope(state, p);
        if (!enemy && !all && !multi) return null;
        // Tier-3 Ultimate can end a fight non-lethally via clean persuade or escape.
        if (p.tier === 2 && (persuade || escape)) return null;
        const isSplit = Boolean(all || multi);
        const targets = all ? foes : multi ? enemies : [enemy];
        const teamMembers = resolvePendingSkillTeam(state, p, actor);
        const isTeam = teamMembers.length >= 2;
        const atkMode = skillAttackMode(actor, p.description);
        const rolls = isTeam ? teamMembers.map((_, idx) => p.teamRolls?.[idx] ?? p.roll) : [p.roll];
        const base = calcTeamSkillBase(state, teamMembers, rolls, p.description);
        const strikeOpts = {
            state,
            skillText: p.description,
            tierIndex: p.tier,
            mode: atkMode,
            isAoE: isSplit,
            teamMembers: isTeam ? teamMembers : null,
        };
        const maxCleanScale = t.damage / (isSplit ? 2 : 1);
        if (targets.some((e) => calcSkillStrike(actor, e, base, maxCleanScale, strikeOpts).amount >= e.hp)) {
            return null;
        }
        return { targets: targets.map((e) => e.name) };
    }
    return null;
}

/**
 * Computes the exact pre-rolled damage and post-hit remaining HP for every verdict on a pending
 * `FIGHT`, `SHOOT`, or enemy-targeted `SKILL` (`TEAM SKILL` included), so `[MOMENTUM ENGINE]` can
 * show the AI how much damage each foe will take and how much HP they will have left.
 */
export function previewDamageBreakdown(state) {
    const c = state?.combat;
    if (!c || c.phase !== 'player' || state.gameOver) return null;
    const p = c.pending;
    const actor = currentActor(state);
    if (!actor || !p || p.invalid || p.needsIntent || !p.roll) return null;
    const foes = activeEnemies(state);
    if (!foes.length) return null;

    const describeRow = (foe, verdict, damage) => {
        const hpLeft = Math.max(0, foe.hp - damage);
        return {
            verdict,
            damage,
            hpLeft,
            maxHp: foe.maxHp,
            defeated: hpLeft === 0,
            bloodied: hpLeft > 0 && hpLeft * 2 <= foe.maxHp,
        };
    };

    if (p.action === 'FIGHT' || p.action === 'SHOOT') {
        const ranged = p.action === 'SHOOT';
        const locked =
            (p.target && !p.targetFlexible ? findEnemy(c, p.target, { activeOnly: true }) : null) ??
            (foes.length === 1 ? foes[0] : null);
        const targets = locked ? [locked] : foes;
        const rows = targets.map((target) => {
            const adapt = p.adaptRoll ? resolveFightAdaptation(state, target, p.adaptRoll) : null;
            if (adapt?.kind === 'dodge') {
                return {
                    name: target.name,
                    hp: target.hp,
                    maxHp: target.maxHp,
                    dodged: true,
                    outcomes: [],
                };
            }
            const simTarget =
                adapt?.kind === 'guard' && !hasStatus(target, 'GUARDED')
                    ? { ...target, statuses: { ...target.statuses, GUARDED: 1 } }
                    : target;
            const outcomes = ['glancing', 'hit', 'critical'].map((v) => {
                const dmg = calcFightDamage(state, actor, simTarget, p.roll, v, { ranged }).damage;
                return describeRow(target, v, dmg);
            });
            return {
                name: target.name,
                hp: target.hp,
                maxHp: target.maxHp,
                dodged: false,
                outcomes,
            };
        });
        return { action: p.action, zeroVerdict: 'miss', targets: rows };
    }

    if (p.action === 'SKILL') {
        const t = M.tiers[p.tier];
        if (!t) return null;
        const { enemy, enemies, multi, all } = M.skillScope(state, p);
        if (!enemy && !all && !multi) return null;
        const isSplit = Boolean(all || multi);
        const targets = all ? foes : multi ? enemies : p.targetFlexible && !p.supportFlexible && foes.length > 1 ? foes : [enemy];
        const teamMembers = resolvePendingSkillTeam(state, p, actor);
        const isTeam = teamMembers.length >= 2;
        const atkMode = skillAttackMode(actor, p.description);
        const rolls = isTeam ? teamMembers.map((_, idx) => p.teamRolls?.[idx] ?? p.roll) : [p.roll];
        const base = calcTeamSkillBase(state, teamMembers, rolls, p.description);
        const strikeOpts = {
            state,
            skillText: p.description,
            tierIndex: p.tier,
            mode: atkMode,
            isAoE: isSplit,
            teamMembers: isTeam ? teamMembers : null,
        };
        const rows = targets.filter(Boolean).map((foe) => {
            const outcomes = [
                ['partial', 0.5],
                ['clean', 1],
            ].map(([label, mult]) => {
                const dmg = calcSkillStrike(actor, foe, base, (t.damage * mult) / (isSplit ? 2 : 1), strikeOpts).amount;
                return describeRow(foe, label, dmg);
            });
            return {
                name: foe.name,
                hp: foe.hp,
                maxHp: foe.maxHp,
                dodged: false,
                outcomes,
            };
        });
        if (!rows.length) return null;
        return { action: 'SKILL', zeroVerdict: 'fizzle', targets: rows };
    }

    return null;
}

// Applies mitigation and consumes one-hit guards on the supplied member (a copy during preview).
function defenseDamage(state, member, attack, hit, verdict, isRangedAtk, isSweep) {
    const combat = state.combat;
    const glancingLabel =
        verdict === 'glancing'
            ? hasStatus(member, 'SENSITIVE')
                ? ' (SENSITIVE)'
                : hasStatus(member, 'SUBMISSIVE')
                  ? ' (SUBMISSIVE)'
                  : ''
            : '';
    const defMult =
        verdict === 'glancing'
            ? hasStatus(member, 'SENSITIVE')
                ? R.SENSITIVE_GLANCING_MULT
                : hasStatus(member, 'SUBMISSIVE')
                  ? R.SUBMISSIVE_GLANCING_MULT
                  : R.DEFENSE_VERDICTS.glancing
            : R.DEFENSE_VERDICTS[verdict];
    let damage = hit.damage * defMult;
    const why = [`up to ${hit.damage}`, `${verdict} ${times(defMult)}${glancingLabel}`];
    const memberPos = member.pos ?? 'near';
    if (damage > 0 && memberPos === 'cover') {
        const coverMult = isRangedAtk || isSweep ? R.COVER_RANGED_TAKE_MULT : R.COVER_MELEE_TAKE_MULT;
        damage *= coverMult;
        why.push(`COVER ${times(coverMult)}`);
    } else if (
        damage > 0 &&
        memberPos === 'far' &&
        !isRangedAtk &&
        !isSweep &&
        state.party.some((m) => !m.downed && m.name !== member.name && (m.pos ?? 'near') !== 'far')
    ) {
        damage *= R.BACKLINE_SCREENED_MELEE_MULT;
        why.push(`FAR backline ${times(R.BACKLINE_SCREENED_MELEE_MULT)}`);
    }
    const gearDef = memberDefBonus(member);
    if (damage > 0 && gearDef > 0) {
        const mit = 1 - gearDef * R.DEF_MITIGATION_PER_POINT;
        damage *= mit;
        why.push(`Gear DEF +${gearDef} ${times(mit)}`);
    }
    if (damage > 0 && characterStatsActive(state)) {
        const memberLv = getMemberLv(member, state);
        const defVal = memberEffectiveStats(state, member).def;
        const innateMit = R.innateDefMitigation(defVal, memberLv);
        if (innateMit !== 0) {
            const statMult = 1 - innateMit;
            damage *= statMult;
            why.push(`DEF ${defVal} ${times(statMult)}`);
        }
    }
    if (damage && member.guard) {
        const guardMult = characterStatsActive(state)
            ? R.defGuardMultiplier(memberEffectiveStats(state, member).def, getMemberLv(member, state))
            : R.GUARD_DAMAGE_MULT;
        damage *= guardMult;
        member.guard = false;
        why.push(`DEFEND ${times(guardMult)}`);
    }
    if (hasStatus(member, 'SHIELDED')) {
        damage *= 0.5;
        why.push('Shielded ×0.5');
    }
    if (hasStatus(member, 'TAUNTING')) {
        damage *= 0.75;
        why.push('TAUNTING ×0.75');
    }
    if (damage > 0 && hasStatus(member, 'BRACED')) {
        damage *= 0.5;
        why.push(`BRACED ${times(0.5)}`);
        useUp(member, 'BRACED');
    }
    if (damage > 0 && hasStatus(member, 'SUNDERED')) {
        damage *= 1.35;
        why.push('SUNDERED ×1.35');
    }
    if (damage > 0 && hasStatus(member, 'AROUSED')) {
        damage *= 1.25;
        why.push('AROUSED ×1.25');
    }
    if (damage > 0 && hasStatus(member, 'ON-THE-EDGE')) {
        damage *= 1.5;
        why.push('ON-THE-EDGE ×1.5');
    }
    if (damage > 0 && hasStatus(member, 'STRIPPED')) {
        damage *= 1.25;
        why.push('STRIPPED ×1.25');
    }
    if (damage > 0 && hasStatus(member, 'MOUNTED')) {
        damage *= 1.35;
        why.push('MOUNTED ×1.35');
    }
    const autoStatuses = attack.autoStatuses ?? (state.codeAutoStatuses !== false);
    const rawEnemySyn =
        R.statusCombosEnabled(state, attack) && damage > 0
            ? R.detectEnemyAttackSynergy({
                  attackName: attack.name ?? '',
                  attackerName: attack.attacker ?? '',
                  member,
                  env: combat.env,
                  scene: state.scene,
                  nsfw: Boolean(state.nsfw),
              })
            : null;
    const synWard = rawEnemySyn?.status ? memberResistingGear(member, rawEnemySyn.status) : null;
    const enemySyn = rawEnemySyn && !synWard ? rawEnemySyn : null;
    if (enemySyn) {
        damage *= enemySyn.mult;
        why.push(`${enemySyn.label} ${times(enemySyn.mult)}`);
    }
    damage = damage > 0 ? Math.max(1, Math.round(damage)) : 0;
    // Resolve a matching AI tag once, using the combo duration. A different
    // explicit effect keeps the usual single-effect priority.
    const tagged = hit.explicitStatus || attack.explicitStatus;
    const explicitStatus = attack.autoCombos && tagged === rawEnemySyn?.status ? null : tagged;
    return { damage, why, autoStatuses, rawEnemySyn, synWard, enemySyn, explicitStatus };
}

/**
 * Deterministic 1d10 Defense Evasion Roll for a member defending against a specific incoming attack.
 * Shared by previewDefenseBreakdown, prompt.js, and doDefend so narration and engine always match.
 */
export function defenseEvasionForHit(state, member, attack, habit = null) {
    const combat = state?.combat;
    if (!combat || !member || !attack) return evaluateDefenseEvasion({ state, member, attack, habit });
    const attacker = findEnemy(combat, attack.attacker);
    const die = Math.max(2, R.DEFENSE_EVASION_DIE);
    const seedStr = `evasion|${combat.seed ?? ''}|${combat.round ?? 1}|${attack.attacker ?? ''}|${attack.name ?? ''}|${member.name ?? ''}`;
    const roll = Math.floor(makeRng(hashString(seedStr))() * die) + 1;
    const memberLv = getMemberLv(member, state);
    const memberStats = characterStatsActive(state) ? memberEffectiveStats(state, member) : null;
    return evaluateDefenseEvasion({ state, member, attacker, attack, habit, roll, memberStats, memberLv });
}

/**
 * Follow each possible submitted verdict through the whole incoming volley.
 * Use the same repeat, guard, evasion roll, mitigation and status rules as replay.
 */
export function previewDefenseBreakdown(state, playerMessage = state?.combat?.lastDefenseInput) {
    const c = state?.combat;
    if (!c || c.phase !== 'defense' || state.gameOver || !c.attacks?.length) return null;
    const inputs = defenseInputs(c, playerMessage, state.party);
    // A frontliner downed by an earlier hit can no longer screen a backliner.
    // Give each possible submission its own copy of the whole formation.
    const trajectory = () => ({
        ...state,
        party: state.party.map((m) => ({ ...m, statuses: { ...m.statuses } })),
    });
    const tracks = { full: trajectory(), glancing: trajectory(), clean: trajectory(), counter: trajectory() };
    const priorHits = new Map();
    const rows = [];
    for (const attack of c.attacks) {
        const isSweep = attack.hits.length > 1;
        const isRangedAtk = Boolean(attack.ranged || R.isRangedEnemyAttack(attack.attacker, attack.name));
        for (const hit of attack.hits) {
            const member = findMember(state, hit.name);
            if (!member || member.downed) continue;
            const index = state.party.indexOf(member);
            const habit = assessDefense(c, member, attack, inputs);
            const downgrade = shouldDowngrade(state, habit);
            const evasion = defenseEvasionForHit(state, member, attack, habit);
            const stepTrajectory = (base) => {
                const simState = tracks[base];
                const sim = simState.party[index];
                const counterBlocked = hasStatus(sim, 'HYPNOTIZED') || hasStatus(sim, 'CONCUSSED');
                let verdict = resolveDefenseVerdict(base, downgrade, counterBlocked);
                if (!attack.nonDamaging) {
                    const ev = applyEvasionCap(verdict, evasion, { varied: false, repeated: habit.repeated });
                    verdict = ev.verdict;
                }
                if (!sim.hp) return { verdict, damage: 0, hpLeft: 0, downed: true };
                if (attack.nonDamaging) {
                    const status = hit.explicitStatus || attack.status || (verdict === 'glancing' ? attack.inferredStatus : null);
                    if (status && attack.moveKind !== 'buff' && (verdict === 'full' || (attack.moveKind === 'status' && verdict === 'glancing'))) {
                        applyStatusEffect(simState, sim, status,
                            attack.moveKind === 'status' && verdict === 'full' ? 2 : 1, { markFresh: false });
                    }
                    return;
                }
                const memberPos = sim.pos ?? 'near';
                const wasGuarded = Boolean(sim.guard);
                const { damage: finalDmg, autoStatuses, synWard, enemySyn, explicitStatus } =
                    defenseDamage(simState, sim, attack, hit, verdict, isRangedAtk, isSweep);
                const hpLeft = Math.max(0, sim.hp - finalDmg);
                sim.hp = hpLeft;
                sim.downed = !hpLeft;
                if (finalDmg > 0 && sim.hp > 0 && verdict === 'full' && !isRangedAtk && !isSweep && memberPos === 'cover') {
                    sim.pos = 'near';
                }
                if (enemySyn && finalDmg > 0 && enemySyn.consumeStatus && hasStatus(sim, enemySyn.consumeStatus)) {
                    useUp(sim, enemySyn.consumeStatus);
                }
                if (finalDmg > 0 && sim.hp > 0 && !(verdict === 'glancing' && wasGuarded)) {
                    if (explicitStatus) {
                        if (!memberResistingGear(sim, explicitStatus)) {
                            applyStatusEffect(simState, sim, explicitStatus, verdict === 'full' ? 2 : 1, {
                                markFresh: false,
                            });
                        }
                    } else if (autoStatuses || verdict === 'glancing' || synWard || enemySyn?.status) {
                        if (!synWard && enemySyn?.status) {
                            const synTurns = verdict === 'full' ? enemySyn.fullTurns : enemySyn.glancingTurns;
                            applyStatusEffect(simState, sim, enemySyn.status, synTurns, { markFresh: false });
                        } else if (!synWard) {
                            const hitStatus = inferEnemyHitStatus(state, attack);
                            applyStatusEffect(simState, sim, hitStatus, verdict === 'full' ? 2 : 1, { markFresh: false });
                        }
                    }
                }
                return {
                    verdict,
                    damage: finalDmg,
                    hpLeft,
                    downed: hpLeft === 0,
                };
            };
            const full = stepTrajectory('full');
            const glancing = stepTrajectory('glancing');
            const clean = stepTrajectory('clean');
            const counter = stepTrajectory('counter');
            if (attack.nonDamaging) continue;
            rows.push({
                attacker: attack.attacker,
                attackName: attack.name,
                target: member.name,
                hp: member.hp,
                maxHp: member.maxHp,
                priorHits: priorHits.get(member) ?? 0,
                downgrade,
                full,
                glancing,
                clean,
                counter,
            });
            priorHits.set(member, (priorHits.get(member) ?? 0) + 1);
        }
    }
    return rows.length ? rows : null;
}

function checkBloodiedFury(state, enemy, events) {
    if (state?.nsfw || state?.suppressBloodied || (state?.contextualCombat && state.codeAutoStatuses === false)) return;
    if (!enemy || enemy.state !== 'active' || enemy.hp <= 0 || enemy.bloodied || enemy.hp * 2 > enemy.maxHp) return;
    enemy.bloodied = true;
    applyStatusEffect(state, enemy, 'ENRAGED', 2, { markFresh: state.combat?.phase === 'defense' });
    say(events, 'bad', `${enemy.name} is bloodied and becomes ENRAGED (×1.25 attack)!`);
}

function doFight(state, data, rng, events, { ranged: forceRanged = false, consumeTurn = true } = {}) {
    if (!canTakeTurn(state, forceRanged ? 'SHOOT' : 'FIGHT', events)) return;
    const actor = resolveActor(state, data, events);
    if (!actor) return;
    const c = state.combat;
    const equippedRanged = ensureEquipment(actor).ranged;
    const hasRangedGear = Boolean(equippedRanged?.name);
    const explicitMeleeCmd = c.pending?.action === 'FIGHT' && !c.pending.freeform;
    const ranged = Boolean(
        c.pending?.action === 'SHOOT' || (!explicitMeleeCmd && hasRangedGear && (forceRanged || isBoolTrue(data.ranged))),
    );
    const rangedWeapon = ranged ? equippedRanged : null;
    const target = pickTarget(state, data.target, events, ranged ? 'SHOOT' : 'FIGHT');
    if (target) {
        c.lastTargets ??= {};
        c.lastTargets[actor.name] = target.name;
        c.fightStreaks ??= {};
        const priorFights = c.fightStreaks[actor.name] ?? 0;
        if (consumeTurn) c.fightStreaks[actor.name] = priorFights + 1;

        let adapt = null;
        if (state.codeEnemyAdapt !== false) {
            if ((c.pending?.action === 'FIGHT' || c.pending?.action === 'SHOOT') && c.pending.actor === actor.name) {
                adapt = c.pending.adaptRoll ? resolveFightAdaptation(state, target, c.pending.adaptRoll) : null;
            } else {
                const chance = R.fightStreakAdaptChance(priorFights);
                if (chance > 0 && rng() < chance) {
                    adapt = resolveFightAdaptation(state, target, {
                        hit: true,
                        preferGuard: rng() < 0.5,
                        streak: priorFights + 1,
                        chance: Math.round(chance * 100),
                    });
                }
            }
        }

        const posPinned = hasStatus(actor, 'BOUND') || hasStatus(actor, 'SUPPRESSED') || hasStatus(actor, 'MOUNTED');
        const atkWord = ranged ? 'SHOOTs' : 'FIGHTs';
        if (adapt?.kind === 'dodge') {
            if (!ranged && !posPinned) {
                if ((actor.pos ?? 'near') !== 'near') {
                    const prevPos = actor.pos;
                    actor.pos = 'near';
                    say(events, 'info', `${actor.name} rushes from ${R.POS_LABELS[prevPos]} into close range (NEAR).`);
                }
                setEngagementSpot(actor, target.name, 'clashing with');
            }
            M.change(actor, M.gain.miss, events);
            say(
                events,
                'warn',
                `${target.name} read ${actor.name}'s repeated ${atkWord} (×${adapt.streak}) and dodged!`,
                `${adapt.chance}% read chance after ${adapt.streak} consecutive ${atkWord} without a SKILL — use a SKILL to break their read.`,
            );
            useTurn(state, actor, events);
            return;
        }

        if (adapt?.kind === 'guard' && !hasStatus(target, 'GUARDED') && !(ranged && hasStatus(actor, 'OVERWATCH'))) {
            const othersWaiting = waitingMembers(state).some((m) => m !== actor);
            applyStatusEffect(state, target, 'GUARDED', 1, { actor, markFresh: !othersWaiting });
            say(
                events,
                'warn',
                `${target.name} read ${actor.name}'s repeated ${atkWord} (×${adapt.streak}) and raised GUARDED!`,
                `${adapt.chance}% read chance after ${adapt.streak} consecutive ${atkWord} without a SKILL — shatter GUARDED with a SKILL strike or counter.`,
            );
        }

        const immune = isBoolTrue(data.immune) || norm(data.verdict) === 'immune';
        if (immune) {
            M.change(actor, M.gain.miss, events);
            say(events, 'warn', `${target.name} is immune to ${actor.name}'s ${ranged ? 'shot' : 'attack'}!`);
            if (consumeTurn) useTurn(state, actor, events);
            return;
        }
        const verdict = R.normalizeVerdict(data.verdict, R.FIGHT_VERDICTS, 'hit');
        M.change(actor, M.gain[verdict], events);
        const roll =
            (c.pending?.action === 'FIGHT' || c.pending?.action === 'SHOOT') && c.pending.roll
                ? c.pending.roll
                : rollInt(rng, 1, 6);
        const { damage, detail } = calcFightDamage(state, actor, target, roll, verdict, { ranged });
        if (!ranged && !posPinned) {
            if ((actor.pos ?? 'near') !== 'near') {
                const prevPos = actor.pos;
                actor.pos = 'near';
                say(events, 'info', `${actor.name} rushes from ${R.POS_LABELS[prevPos]} into close range (NEAR).`);
            }
            delete actor.coverProp;
            if (actor.spot && /^(?:behind|under|inside|beneath)\b/i.test(actor.spot)) clearCombatSpot(actor);
        }
        if (damage > 0 && hasStatus(actor, 'INSPIRED')) useUp(actor, 'INSPIRED');
        if (damage > 0 && hasStatus(actor, 'CONCEALED')) useUp(actor, 'CONCEALED');
        if (ranged && damage > 0 && hasStatus(actor, 'OVERWATCH')) useUp(actor, 'OVERWATCH');

        if (!damage) {
            if (!ranged && !posPinned && target.hp > 0) setEngagementSpot(actor, target.name, 'clashing with');
            say(
                events,
                'info',
                ranged && rangedWeapon
                    ? `${actor.name} missed ${target.name} with ${rangedWeapon.name}.`
                    : `${actor.name} missed ${target.name}.`,
                detail,
            );
        } else {
            tally(state, 'dealt', damage);
            target.hp = Math.max(0, target.hp - damage);
            if (hasStatus(target, 'MARKED')) M.change(actor, 10, events);
            say(
                events,
                'info',
                ranged && rangedWeapon
                    ? `${actor.name} shot ${target.name} with ${rangedWeapon.name} for ${damage} damage${verdict === 'critical' ? ' (critical)' : ''}. HP ${target.hp}/${target.maxHp}.`
                    : `${actor.name} dealt ${damage} damage to ${target.name}${verdict === 'critical' ? ' (critical)' : ''}. HP ${target.hp}/${target.maxHp}.`,
                detail,
            );
            if (target.hp === 0) {
                if (isBoolTrue(data.lethal)) {
                    target.state = 'killed';
                    say(events, 'bad', `${target.name} was killed.`);
                } else {
                    target.state = 'defeated';
                    say(events, 'good', `${target.name} was defeated.`);
                }
                clearCombatSpot(target);
                clearEngagementWith(state, target.name);
                useUp(target, 'HESITANT');
            } else {
                breakHesitantOnHit(target, actor.name, events);
                if (!ranged) {
                    if (!posPinned) setEngagementSpot(actor, target.name, 'clashing with');
                    const prevTargetPos = target.pos ?? 'near';
                    if (prevTargetPos === 'far') {
                        target.pos = 'near';
                        setEngagementSpot(target, actor.name, 'clashing with');
                        say(events, 'good', `${actor.name} forced ${target.name} into close range (NEAR)!`);
                    } else if (prevTargetPos === 'cover') {
                        target.pos = 'near';
                        setEngagementSpot(target, actor.name, 'clashing with');
                        say(events, 'good', `${actor.name} flanked ${target.name} out of COVER!`);
                    }
                }
                checkBloodiedFury(state, target, events);
                const procMult = verdict === 'critical' ? 1.5 : verdict === 'glancing' ? 0.5 : 1;
                tryWeaponInflict(state, actor, target, rng, events, procMult, { mode: ranged ? 'ranged' : 'melee' });
            }
        }
    }
    if (consumeTurn) useTurn(state, actor, events);
}

const DIRECT_STRIKE_VERB_RE =
    /\b(attack|attacks|attacking|strike|strikes|striking|slash|slashes|slashing|stab|stabs|stabbing|swing|swings|swinging|sweep|sweeps|sweeping|hit|hits|hitting|punch|punches|punching|kick|kicks|kicking|shoot|shoots|shooting|fire\s+at|cast|casts|casting|smash|smashes|smashing|cleave|cleaves|lunge|lunges|lunging|charge\s+at|bash|bashes|cut|cuts|cutting|slice|slices|slam|slams|impale|crush|bite|claw|tackle|blast|blasts|throw\s+\S+\s+at|hurl)\b/i;

const STORY_OPENING_STRIKE_RE =
    /\b(shoot|shoots|shot|shooting|fire\s+(?:at|on|upon|into|a\s+(?:shot|round|burst)|(?:my|the|a)\s+[\w -]{1,32}\s+at)|open\s+fire|pull\s+the\s+trigger|squeeze\s+the\s+trigger|loose(?:s|d)?\s+(?:an?\s+)?(?:arrow|bolt|shot)|snipe|stab|stabs|stabbed|slash|slashes|slashed|strike|strikes|struck|punch|punches|punched|kick|kicks|kicked|swing(?:s)?\s+at|attack|attacks|attacked|tackle|tackles|tackled|ambush|ambushes|ambushed|backstab|blindside|sucker[- ]punch|knock\s+(?:him|her|them|it|the\s+\w+)\s+out|bash|smash|cleave|impale|blast|cast(?:s|ing)?\s+[^,.!?]{1,32}\s+(?:at|on|into|against)|(?:throw|throws|threw|hurl|hurls|hurled|lob|lobs|lobbed|toss|tosses|tossed)\s+(?:[^,.!?]{1,32}\s+)?(?:at|into|onto|toward|towards))\b/i;
const STORY_RANGED_STRIKE_RE =
    /\b(shoot|shoots|shot|shooting|fire\s+(?:at|on|upon|into|a\s+(?:shot|round|burst)|(?:my|the|a)\s+[\w -]{1,32}\s+at)|open\s+fire|pull\s+the\s+trigger|squeeze\s+the\s+trigger|loose(?:s|d)?\s+(?:an?\s+)?(?:arrow|bolt|shot)|snipe|gun|pistol|rifle|shotgun|revolver|carbine|smg|glock|makarov|bow|arrow|crossbow|bolt|(?:throw|throws|threw|hurl|hurls|hurled|lob|lobs|lobbed|toss|tosses|tossed)\s+(?:[^,.!?]{1,32}\s+)?(?:at|into|onto|toward|towards))\b/i;
const STORY_PLAYER_AMBUSH_RE =
    /\b(ambush|sneak(?:ing)?\s+up|from\s+behind|from\s+(?:cover|the\s+shadows?|concealment|hiding|stealth)|catch(?:ing)?\s+(?:him|her|them|it|the\s+\w+)\s+off[- ]?guard|off[- ]?guard|before\s+(?:he|she|they|it)\s+(?:notices?|sees?|turns?|can\s+react|spots?)|backstab|blindside|sucker[- ]punch|surprise\s+(?:attack|strike|shot)|unaware|silenced\s+shot|get\s+the\s+drop\s+on)\b/i;
const STORY_NEGATED_STRIKE_RE =
    /\b(?:don'?t|do\s+not|won'?t|will\s+not|never|(?:refuse|decline|hesitate)\s+to|stop\s+(?:myself\s+)?from|hold\s+(?:my|our|your)\s+fire|avoid|not\s+(?:going\s+to\s+)?(?:shoot|attack|strike|fire|ambush)|what\s+if|in\s+case(?:\s+of)?|watch(?:ing)?\s+(?:out\s+)?for|guard(?:ing)?\s+against|look(?:ing)?\s+out\s+for|afraid\s+of|worried\s+about|warn(?:ing)?\s+(?:about|of)|(?:was|were|got|get|getting|been)\s+(?:ambushed|attacked|shot|stabbed))\b/i;
const STORY_NONCOMBAT_IDIOM_RE = new RegExp(
    [
        /\b(?:shoot|shoots|shooting|shot|take|snap)\s+(?:(?:a|an|the|another|some|quick|few|group|short|new)\s+)*(?:roll\s+of\s+film|photo(?:graph)?s?|selfies?|video|footage|film|portrait|picture|scene|movie|documentary|interview|hoops?)\b/.source,
        /\b(?:flu|vaccine|booster|tetanus|insulin|allergy|rabies)\s+shots?\b/.source,
        /\b(?:kick|kicks|kicked|shoot|shoots|hit|punch|throw|toss|strike)\s+(?:(?:a|the|my|our|his|her|their)\s+)?(?:ball|football|soccer ball|puck|shuttlecock|goal|penalty|home run)\b/.source,
        /\b(?:attacks?|tackles?|challenges?)\s+(?:(?:the|an?|their|his|her|your|our|this|that)\s+)?(?:premise|argument|position paper|idea|plan|problem|issue|proposal|claim|thesis|theory|policy|logic|assumption|credibility|reputation|evidence|question|task|project|puzzle|work|meal)\b/.source,
        /\bcast(?:s|ing)?\s+(?:(?:a|an|the|my|our|his|her|their|another|protective|greater|minor|mass)\s+)*(?:heal\w*|ward|shield|barrier|blessing|haste|regen\w*|cure|light|detect|restor\w*|protection|invisibility|disguise|translation|levitation|line|fishing\s+line|net|vote|ballot|shadow|glance|doubt)\b/.source,
        /\b(?:throw|hurl|toss|lob)(?:s|ed|ing)?\s+[^,.!?]{1,36}\s+(?:into|onto|towards?)\s+(?:the\s+|a\s+)?(?:fire|campfire|sea|water|fountain|well|bin|basket|trash|river|lake|air|sky|ground)\b/.source,
        /\b(?:shoot|shoots|shot|shooting)\s+(?:(?:him|her|them|you|me|us|[a-z]+)\s+)?a\s+(?:quick\s+|sharp\s+|dirty\s+|brief\s+|warm\s+|wry\s+)?(?:look|glance|glare|smile|grin|wink|nod|smirk|scowl|text|message|signal)\b/.source,
        /\b(?:give|gave|worth|take|took|have|had|pour|pours|poured|order|orders|ordered|drink|drinks|drank|down|downs|downed|gulp|sip|grab|buy|bought|offer)\s+(?:(?:it|him|her|them|me|us|another)\s+)?(?:a|one|two|another)?\s*shots?(?:\s+of\b|\b)/.source,
        /\bshots?\s+of\s+(?:whiskey|whisky|bourbon|rum|vodka|tequila|gin|brandy|liquor|booze|sake|ale|espresso|caffeine|adrenaline|courage)\b/.source,
        /\b(?:shot\s+in\s+the\s+dark|long\s+shot|nice\s+shot|good\s+shot|cheap\s+shot|mug\s+shot|earshot|bloodshot|slingshot|gunshot\s+wound|shoot\s+the\s+(?:breeze|shit|crap|messenger))\b/.source,
        /\b(?:strike|strikes|struck|striking)\s+(?:up\b|a\s+(?:deal|bargain|match|pose|balance|chord|note|camp|conversation|nerve)|out\b|gold\b|it\s+rich\b)/.source,
        /\bstruck\s+(?:me|him|her|them|us|you)?\s*(?:as\b|dumb\b|speechless\b|by\s+(?:how|the)\b)/.source,
        /\b(?:kick|kicks|kicked|kicking)\s+(?:back\b|off\b|in\b|up\s+(?:dust|dirt|leaves)\b|rocks\b|the\s+(?:habit|bucket|tires|can)\b|open\s+(?:the|a)\s+door\b)/.source,
        /\bfor\s+kicks\b/.source,
        /\b(?:punch|punches|punched|punching)\s+(?:in\b|out\b|(?:in\s+)?(?:the\s+)?(?:code|pin|numbers?|coordinates|keypad|button|elevator|clock|ticket))\b/.source,
        /\b(?:have|had|having|what)\s+a\s+blast\b|\b(?:a|the|full)\s+blast(?:\s+of\b|\b)/.source,
        /\b(?:the|an|their|his|her|enemy|bandit|recent|last|yesterday'?s|under)\s+(?:ambush|attack)s?\b/.source,
    ].join('|'),
    'gi',
);

function scrubStoryActionText(text) {
    const raw = String(text ?? '').trim();
    if (!raw || isOutOfCharacter({ is_user: true, mes: raw })) return '';
    return raw
        .replace(/’/g, "'")
        .replace(/"[^"\r\n]*"|“[^”\r\n]*”/g, ' ')
        .replace(/\b(?:(?:can|could|should|would|may|do)\s+(?:i|we)\b|(?:i|we)\s+(?:watch|hear|see|notice|describe|discuss|ask|think\s+about|talk\s+about|(?:am\s+)?(?:plan|prepare|ready|preparing|planning)\s+to)\b|remember\w*|recall\w*|imagin\w*|dream\w*|flashback|yesterday|last\s+(?:night|week)|used\s+to|wonder\s+(?:if|whether)|consider\w*|pretend\w*|rehears\w*)\b[^.!?;]*/gi, ' ')
        // A threat described by the player is not an attack by their character.
        .replace(/(?:^|[.!?;]\s*)(?:he|she|they|it|(?:my|our|the)\s+(?:foe|opponent|enemy|enemies|guards?|monster))\s+(?:lands?|attacks?|shoots?|hits?|strikes?|stabs?|kicks?|punches?|casts?|fires?)\b[^,.!?;]*/gi, ' ')
        .replace(/\bthe\s+\w+\s+(?:attacks?|shoots?|hits?|strikes?|stabs?|kicks?|punches?)\s+(?:me|us)\b/gi, ' ')
        .replace(/\b(?:shoot|fire)\s+(?:a\s+)?(?:warning\s+shot|into\s+the\s+air)\b/gi, ' ')
        .replace(STORY_NONCOMBAT_IDIOM_RE, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Detects when a story-mode player message initiates combat with a direct shot, strike, or ambush.
 * Returns `{ actor: string, ranged: boolean, ambush: boolean }` or `null`.
 */
export function detectStoryOpeningStrike(state, text) {
    if (withheldAction(text)) return null;
    const cleaned = scrubStoryActionText(actionClause(text));
    if (!cleaned) return null;
    if (STORY_NEGATED_STRIKE_RE.test(cleaned)) return null;
    const attack = cleaned.match(STORY_OPENING_STRIKE_RE)?.[0];
    if (!attack) return null;
    // A spell or a thrown object needs a directed target or an offensive payload.
    if (/^(?:cast|throw|threw|hurl|lob|toss)/i.test(attack) &&
        !/\b(?:at|against|grenade|bomb|knife|dagger|spear|axe|missile|bolt|blast|fireball|lightning|acid|flame|curse)\b/i.test(attack)) return null;
    if (/^shot$/i.test(attack) && !/\b(?:shot\s+at|fire\w*|take\s+aim|headshot|silenced|surprise)\b/i.test(cleaned)) return null;
    const standing = (state?.party ?? []).filter((m) => !m.downed);
    const pc = standing.find((m) => m.pc) ?? state?.party?.[0];
    let opener = pc;
    const firstPersonLead =
        /\b(?:i|we)\s+(?:draw|pull|aim|shoot|fire|stab|slash|strike|punch|kick|swing|attack|tackle|ambush|throw|hurl|lob|toss|cast|loose|snipe|bash|smash|cleave|blast)\b/i.test(
            cleaned,
        );
    if (!firstPersonLead && standing.length > 1) {
        const namedComp = standing.find((m) => {
            if (m.pc) return false;
            const full = escapeRegExp(m.name);
            const first = escapeRegExp(m.name.split(/\s+/)[0] ?? '');
            return new RegExp(`\\b(?:${full}${first.length >= 3 ? `|${first}` : ''})\\b`, 'i').test(cleaned);
        });
        if (namedComp) opener = namedComp;
    }
    const rangedGearName = ensureEquipment(opener ?? {}).ranged?.name ?? '';
    const hasRangedGear = Boolean(rangedGearName);
    const mentionsRangedGear = Boolean(rangedGearName && cleaned.toLowerCase().includes(rangedGearName.toLowerCase()));
    const ranged = Boolean(hasRangedGear && (STORY_RANGED_STRIKE_RE.test(cleaned) || mentionsRangedGear));
    const ambush = STORY_PLAYER_AMBUSH_RE.test(cleaned);
    return { actor: opener?.name ?? 'You', ranged, ambush };
}

const RECRUIT_INTENT_RE =
    /\b(join\s+(me|us|my\s+party|our\s+party|the\s+party|my\s+side|our\s+side|my\s+team|our\s+team|in)|team\s+up|fight\s+(with|alongside|beside|for)\s+(me|us)|help\s+(me|us)(\s+fight)?|come\s+with\s+(me|us)|ally\s+with|recruit|switch\s+sides|be\s+my\s+companion|on\s+(my|our)\s+side)\b/i;

const SPEECH_OR_WAIT_RE =
    /\b((?:i|we)\s+(ask|tell|say|shout|yell|call\s+out|talk|speak|plead|beg|convince|persuade|negotiate|offer|invite|motion|gesture|wave|wait|hesitate|step\s+back|lower\s+(?:my|our)\s+weapons?|sheathe\s+(?:my|our)\s+\w+|hold\s+(?:my|our)\s+fire)|^(ask|tell|say|talk|speak|call\s+out|shout|convince|persuade|invite|wait|hold\s+on|do\s+nothing|pass\s+turn)\b)/i;

const FREEFORM_ACT_APPEAL_RE =
    /^check[!.\s]*$|\b(?:(?:check|inspect|examine|observe|study|appraise|size\s+up|assess)\s+(?:the|that|this|him|her|it|them|my|our|[A-Z][\w'-]*)|(?:try\s+to\s+)?(?:calm|soothe|comfort|console|reassure|pacify|placate|appease|befriend|tame|pet|forgive|apologize(?:\s+to)?|reason\s+with|appeal\s+to|plead\s+with|negotiate\s+with|bargain\s+with|sympathize\s+with|empathize\s+with|flatter|compliment|flirt\s+with|joke\s+with|tell\s+a\s+joke|bow\s+(?:respectfully\s+|deeply\s+)?to|salute|kneel\s+before|hug|embrace|offer\s+(?:peace|a\s+truce|food|rations?|gold|money|coins?|help|aid)|bribe|talk\s+(?:him|her|them|it|the\s+[\w-]+|[A-Z][\w'-]*)\s+down|de-?escalate))\b/i;

/**
 * True when an unmarked player message during combat is pure dialogue, non-violent ACT / check,
 * recruitment, or waiting rather than an unmarked FIGHT attack.
 */
export function isNonAttackFreeform(text) {
    const raw = String(text ?? '').trim();
    if (!raw || DIRECT_STRIKE_VERB_RE.test(raw)) return false;
    if (RECRUIT_INTENT_RE.test(raw) || SPEECH_OR_WAIT_RE.test(raw) || FREEFORM_ACT_APPEAL_RE.test(raw)) return true;
    // Pure quoted speech with no outside strike narration: e.g. "Come join us, Mira!"
    if (/^["“”'‘’][\s\S]+["“”'‘’][.!?]*$/.test(raw) && !/\b(fight|kill|die)\b/i.test(raw)) return true;
    return false;
}

function refundPendingSkill(state, pending, events, { fraction = 1 } = {}) {
    if (Array.isArray(pending?.payments) && pending.payments.length) {
        for (const payment of pending.payments) {
            const member = findMember(state, payment.name);
            if (member && payment.cost > 0) M.change(member, payment.cost * fraction, events, { raw: true });
        }
        return;
    }
    if (pending?.cost) {
        const payer = (pending.actor && findMember(state, pending.actor)) ?? currentActor(state);
        if (payer) M.change(payer, pending.cost * fraction, events, { raw: true });
    }
}

const STRICT_CONSUME_VERB_RE =
    /\b(drink|drinks|drinking|quaff|quaffs|quaffing|sip|sips|sipping|swallow|swallows|swallowing|gulp|gulps|gulping|chug|chugs|chugging|eat|eats|eating|chew|chews|chewing|consume|consumes|consuming|pop|pops|popping|uncork|uncorks|uncorking|inject|injects|injecting|bandage|bandages|bandaging|patch\s+up|administer|administers|administering|apply|applies|applying|feed|feeds|feeding)\b/i;
const SOFT_ITEM_USE_VERB_RE =
    /\b(use|uses|using|take|takes|taking|down|downs|downing|(?:toss|tossing|throw|throwing|give|giving|hand|handing|pass|passing)\b[\s\S]{1,45}?\b(?:to|for)\b)\b/i;

// Only infer item use from an affirmative action. Keep the item and recipient
// in that clause, so "don't drink the tonic, use the antidote" selects the latter.
const ITEM_NEGATION = /\b(?:not|never|no|without|instead of|rather than|avoid\w*|refus\w*|declin\w*|resist\w*|stop\w*|refrain\w*|pretend\w*|cannot|dont|wont|cant)\b|n['’]t\b/i;
const ITEM_SPECULATION = /\b(?:almost|nearly|can|could|should|would|might|maybe|perhaps|if|unless|whether|consider\w*|wonder\w*|imagin\w*|(?:think\w*|thought) (?:of|about)|plan(?:ning)? to|want to|about to|tempted to)\b/i;
const ITEM_DISCUSSION = /\b(?:ask\w*|tell\w*|told|suggest\w*|say|says|said|discuss\w*|mention\w*|remember\w*|save|keep)\b/i;

function itemActionClauses(text) {
    return text
        .replace(/"[^"\n]*"|“[^”\n]*”|(?:^|\s)['‘][^'\n’]*['’](?=\s|$|[.,!?])/g, ' ')
        .split(/(?<=[.!?;])\s+|\n+|\b(?:but|then|instead(?! of))\b|,\s*(?=(?:use|drink|take|apply|eat)\s)/i)
        .filter((clause) => {
            if (clause.includes('?') || ITEM_NEGATION.test(clause) || ITEM_SPECULATION.test(clause) || ITEM_DISCUSSION.test(clause)) return false;
            if (/\btake\b[^.!?]*\b(?:from|out of|off the|into my|with me)\b/i.test(clause)) return false;
            if (/\b(?:put|set|lay|throw|drop|place|look|stare|glance)\b.*\bdown\b|\btake\s+(?:cover|out|stock|a look)\b/i.test(clause)) {
                return STRICT_CONSUME_VERB_RE.test(clause);
            }
            return true;
        });
}

function itemUsePrevented(prose, offensive = false) {
    // A missed throw can leave a target untouched. A prevented release
    // leaves the consumable with its owner, regardless of the input UI.
    if (/\buntouched\b/i.test(prose) && (!offensive ||
        /\b(?:bomb|grenade|item|dart|vial|flask|it)\s+(?:(?:is|was|remains?|stays?)\s+)?untouched\b/i.test(prose))) return true;
    return /\b(?:unopened|undrunk|unconsumed|unspent|unused)\b|\b(?:before (?:you|they) can|can(?:not|['’]t)|couldn['’]t|don['’]t|didn['’]t|fail(?:s|ed)? to|unable to|never manage(?:s|d)? to)\s+(?:drink|use|consume|eat|swallow|apply|administer|inject|throw|toss|hurl|lob|deploy)\b/i.test(prose);
}
const ITEM_STOP_WORDS = new Set([
    'the',
    'and',
    'for',
    'with',
    'from',
    'into',
    'onto',
    'your',
    'our',
    'his',
    'her',
    'their',
]);

const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const SHORT_STOP_WORDS = new Set([
    'in',
    'on',
    'at',
    'to',
    'of',
    'by',
    'up',
    'or',
    'as',
    'is',
    'it',
    'he',
    'we',
    'me',
    'my',
    'no',
    'so',
    'do',
    'go',
    'an',
    'am',
    'be',
    'if',
    'us',
]);

const GENERIC_FOE_NOUNS = new Set([
    'one',
    'ones',
    'enemy',
    'enemies',
    'enemie',
    'foe',
    'foes',
    'target',
    'targets',
    'hostile',
    'hostiles',
    'opponent',
    'opponents',
    'monster',
    'monsters',
    'creature',
    'creatures',
    'guy',
    'guys',
    'man',
    'men',
    'woman',
    'women',
    'person',
    'people',
    'them',
]);

const NON_TARGET_ORDINAL_NOUNS = new Set([
    'aid',
    'wind',
    'thought',
    'thoughts',
    'chance',
    'time',
    'moment',
    'second',
    'round',
    'turn',
    'step',
    'floor',
    'breath',
    'stand',
    'resort',
    'words',
    'potion',
    'elixir',
    'vial',
    'arrow',
    'bolt',
    'bullet',
    'shot',
    'strike',
    'blow',
    'hit',
]);

const NON_TARGET_STATUS_NOUNS = new Set([
    'fireball',
    'pyroblast',
    'flame',
    'flames',
    'fire',
    'lance',
    'bolt',
    'arrow',
    'arrows',
    'shot',
    'shots',
    'blade',
    'sword',
    'axe',
    'spear',
    'mace',
    'hammer',
    'dagger',
    'knife',
    'strike',
    'slash',
    'blast',
    'spell',
    'magic',
    'wave',
    'beam',
    'breath',
    'cloud',
    'mist',
    'touch',
    'fist',
    'aura',
]);

const ENEMY_STATUS_CUE_MAP = [
    ['burning', 'BURNING'],
    ['blazing', 'BURNING'],
    ['on fire', 'BURNING'],
    ['poisoned', 'POISONED'],
    ['bleeding', 'BLEEDING'],
    ['stunned', 'STUNNED'],
    ['dazed', 'STUNNED'],
    ['frozen', 'CHILLED'],
    ['chilled', 'CHILLED'],
    ['bound', 'BOUND'],
    ['pinned', 'BOUND'],
    ['entangled', 'BOUND'],
    ['trapped', 'BOUND'],
    ['blinded', 'BLINDED'],
    ['exposed', 'EXPOSED'],
    ['staggered', 'OFF-BALANCE'],
    ['off-balance', 'OFF-BALANCE'],
    ['off balance', 'OFF-BALANCE'],
    ['marked', 'MARKED'],
    ['corroded', 'CORRODED'],
    ['weakened', 'WEAKENED'],
    ['enraged', 'ENRAGED'],
    ['berserk', 'ENRAGED'],
    ['confused', 'CONFUSED'],
    ['terrified', 'FEAR'],
    ['frightened', 'FEAR'],
    ['charmed', 'CHARMED'],
    ['undressed', 'UNDRESSED'],
    ['restrained', 'RESTRAINED'],
    ['enthralled', 'ENTHRALLED'],
    ['hesitant', 'HESITANT'],
];

const ALLY_STATUS_CUE_MAP = [
    [/\bpoisoned\b/i, 'POISONED'],
    [/\bbleeding\b/i, 'BLEEDING'],
    [/\b(?:burning|on\s+fire)\b/i, 'BURNING'],
    [/\bblinded\b/i, 'BLINDED'],
    [/\b(?:stunned|dazed)\b/i, 'STUNNED'],
    [/\b(?:chilled|frozen)\b/i, 'CHILLED'],
    [/\b(?:bound|pinned|entangled)\b/i, 'BOUND'],
    [/\bexhausted\b/i, 'EXHAUSTED'],
    [/\bsilenced\b/i, 'SILENCED'],
    [/\brattled\b/i, 'RATTLED'],
    [/\bconfused\b/i, 'CONFUSED'],
    [/\bcharmed\b/i, 'CHARMED'],
    [/\bhypnotized\b/i, 'HYPNOTIZED'],
];

function allyMatchesText(state, ally, msgWords) {
    const aWords = wordKeys(ally?.name);
    if (!aWords.length) return false;
    if (aWords.every((w) => msgWords.has(w))) return true;
    const pool = [...(state?.party ?? []), ...activeEnemies(state)];
    return aWords.some(
        (w) =>
            w.length >= 3 &&
            !ITEM_STOP_WORDS.has(w) &&
            msgWords.has(w) &&
            pool.filter((entry) => wordKeys(entry.name).includes(w)).length === 1,
    );
}

function matchFreeformAlly(state, actor, text) {
    const party = (state?.party ?? []).filter(Boolean);
    if (!party.length) return { ally: actor ?? null, explicit: true };
    const others = party.filter((m) => m !== actor);
    const stripped = String(text ?? '').trim();
    const msgWords = new Set(wordKeys(stripped));

    const prepMatch = stripped.match(/\b(?:on|to|for|into)\s+([^,.;!?]+)/i);
    if (prepMatch) {
        const rawPhrase = prepMatch[1].trim();
        if (/^(?:myself|me|my\s+wounds|my\s+own\b)/i.test(rawPhrase)) {
            return { ally: actor, explicit: true };
        }
        if (!/^(?:fire|cover|melee|range|impact|the\s+hit|it)\b/i.test(rawPhrase)) {
            const candidate = cleanQueryName(rawPhrase, 40);
            const allyHit = candidate ? findMember(state, candidate) : null;
            const foeExact =
                candidate && state?.combat
                    ? activeEnemies(state).some((e) => norm(e.name) === norm(candidate))
                    : false;
            if (allyHit && !foeExact) return { ally: allyHit, explicit: true };
        }
    }

    if (others.length > 0) {
        const matchedOthers = others.filter((ally) => allyMatchesText(state, ally, msgWords));
        if (matchedOthers.length === 1) return { ally: matchedOthers[0], explicit: true };
    }

    if (
        /\b(?:myself|my\s+own|my\s+wounds|patch\s+myself|heal\s+me|mend\s+me|empower\s+myself|conceal\s+myself)\b/i.test(
            stripped,
        ) ||
        (actor && allyMatchesText(state, actor, msgWords))
    ) {
        return { ally: actor, explicit: true };
    }

    if (others.length > 0) {
        if (/\b(?:downed|fallen|unconscious|knocked[- ]out|collapsed|dying|bleeding\s+out|revive)\b/i.test(stripped)) {
            const downedOthers = others.filter((m) => m.downed);
            if (downedOthers.length === 1) return { ally: downedOthers[0], explicit: true };
            const anyDowned = party.filter((m) => m.downed);
            if (anyDowned.length === 1) return { ally: anyDowned[0], explicit: true };
        }
        for (const [re, st] of ALLY_STATUS_CUE_MAP) {
            if (!re.test(stripped)) continue;
            const afflictedOthers = others.filter((m) => hasStatus(m, st) || (st === 'EXHAUSTED' && m.wounded));
            if (
                afflictedOthers.length === 1 &&
                (/\b(?:companion|ally|friend|teammate|partner|whoever|anyone|him|her)\b/i.test(stripped) ||
                    !(actor && (hasStatus(actor, st) || (st === 'EXHAUSTED' && actor.wounded))))
            ) {
                return { ally: afflictedOthers[0], explicit: true };
            }
            const afflictedAll = party.filter((m) => hasStatus(m, st) || (st === 'EXHAUSTED' && m.wounded));
            if (afflictedAll.length === 1) return { ally: afflictedAll[0], explicit: true };
        }
        if (
            /\b(?:(?:most\s+)?(?:wounded|injured|hurt|bloodied|damaged|weakest)\s+(?:ally|companion|friend|teammate|partner|member|one)|(?:ally|companion|friend|teammate|partner)(?:'s)?\s+wounds|whoever\s+(?:is|needs)\s+(?:most\s+)?(?:hurt|wounded|injured|healing))\b/i.test(
                stripped,
            )
        ) {
            const injuredOthers = others.filter((m) => m.hp < m.maxHp);
            if (injuredOthers.length >= 1) {
                const pick = [...injuredOthers].sort((x, y) => x.hp / Math.max(1, x.maxHp) - y.hp / Math.max(1, y.maxHp))[0];
                return { ally: pick, explicit: true };
            }
            return { ally: mostInjuredPartyMember(state, actor), explicit: true };
        }
    }

    return { ally: null, explicit: false };
}

/**
 * Matches freeform chat-box item consumption ("I drink the potion", "use medkit on Mira", "take an antidote")
 * against usable non-equipment consumables in `state.inventory`.
 */
export function matchFreeformItem(state, actor, text) {
    const raw = actionClause(text);
    if (!raw || M.command(raw) || itemPostponed(raw) || (!STRICT_CONSUME_VERB_RE.test(raw) && !SOFT_ITEM_USE_VERB_RE.test(raw))) return null;
    const { rest } = M.extractPosPrefix(raw);
    for (const clause of itemActionClauses(rest)) {
        // A handoff during exploration can be a transfer. Keep combat
        // shorthand for administering a consumable to an ally.
        if (!state.combat && /\b(?:hand|give|pass|toss|throw)\w*\b/i.test(clause) && !STRICT_CONSUME_VERB_RE.test(clause)) continue;
        const match = matchItemClause(state, actor, clause);
        if (match) return match;
    }
    return null;
}

// Parse the object and destination separately so an enemy name inside an
// item name cannot pick a target. Never turn an unavailable bomb into FIGHT.
function thrownItemCommand(state, raw) {
    const clause = raw.match(/\b(?:throw|hurl|toss|lob|use|deploy|detonate|launch|fling)\s+([^,.;!?]+)/i);
    if (!clause) return null;
    const prefix = raw.slice(0, clause.index);
    if (DIRECT_STRIKE_VERB_RE.test(prefix) || STRICT_CONSUME_VERB_RE.test(prefix)) return null;
    const [object, destination] = clause[1].split(/\s+(?:at|on|against|toward[s]?|into|to|under)\s+/i, 2);
    const name = object.replace(/^(?:(?:my|our|the|a|an|one|of|last|remaining|another)\s+)+/i, '').trim();
    const words = wordKeys(name);
    const exact = exactMatches(state.inventory, name);
    if (exact.length && !exact.some(it => it.offense)) return null;
    // A generic noun like "bomb" can match Small Bomb. A shared adjective
    // like "healing" or a carried tool named "Torch" must not spend it.
    const items = exact.length ? exact : state.inventory.filter(it => {
        if (!it.offense || it.slot || !it.qty || !words.length) return false;
        const parts = wordKeys(it.name);
        return parts.at(-1) === words.at(-1) && words.every(w => parts.includes(w));
    });
    if (!items.length && !familiarOffense(name)) return null;
    const invalid = invalidReason => ({ action: 'ITEM', invalid: true, invalidReason });
    const firstMove = clause[0].split(/\s+(?:and\s+)?then\b/i, 1)[0];
    if (!itemActionClauses(raw).some(part => part.includes(firstMove)) || itemPostponed(raw) ||
        /\b(?:except|excluding|without|instead of|not|but not|for later|to keep)\b/i.test(raw) ||
        /\b(?:to|might|would|almost|will|could|should|pretend|never)\s*$/i.test(prefix) ||
        /\bbut\s+(?:I\s+)?(?:stop|hesitate|wait|hold|reconsider)\b/i.test(raw) ||
        /\s+to\s+/i.test(clause[1])) return invalid('No item attack committed.');
    if (!items.length) return invalid('No offensive item named "' + name + '" in inventory.');
    const foes = activeEnemies(state);
    const aim = (destination ?? '').split(/\s+(?:and\s+)?then\b/i, 1)[0].replace(/^the\s+/i, '').trim();
    const all = /^(?:all (?:the )?(?:enemies|foes|opponents)|everyone|all of them|both (?:enemies|foes))$/i.test(aim);
    // An opener has no enemy roster until RPG_ENCOUNTER is processed.
    // Resolve the same input again against the actual spawned targets.
    if (!state.combat) return { action: 'ITEM', offensive: true, raw, target: all ? 'All enemies' : aim,
        description: items.length === 1 ? items[0].name : undefined, candidates: items.map(it => it.name) };
    const hits = exactMatches(foes, aim);
    const targets = hits.length ? hits : aim ? matchFreeformEnemies(state, aim) : foes;
    const target = all ? 'All enemies' : targets.length === 1 ? targets[0].name : undefined;
    if (all && (items.every(it => it.offense !== 'area') || (/^both/i.test(aim) && foes.length !== 2))) {
        return invalid('Choose one enemy or an area item.');
    }
    if (!target && (state.chatTarget === 'code' || (aim && !PRONOUN_TARGET_RE.test(aim)))) {
        return invalid('Choose an active enemy or All enemies for an area item.');
    }
    return { action: 'ITEM', offensive: true, description: items.length === 1 ? items[0].name : undefined,
        target, candidates: items.length > 1 ? items.map(it => it.name) : undefined, needsIntent: items.length > 1 || !target };
}

export function openingItemAttempt(state, text) {
    if (state.combat || !text) return null;
    const parsed = M.command(text);
    if (parsed) {
        if (parsed.action !== 'ITEM') return null;
        const carried = carriedConsumable(state, parsed.description);
        if (carried?.offense) return { ...parsed, offensive: true };
        return !carried && familiarOffense(parsed.description) ? { invalid: true } : null;
    }
    // Keep ordinary story projectiles on the strike path when there is
    // no offensive stack. A story item event alone can never create ammo.
    if (!state.inventory.some(it => it.offense)) return null;
    const raw = scrubStoryActionText(actionClause(text));
    if (!raw) return null;
    // Accept "ambush the Scout with my Small Bomb" as the same named
    // item and target as "throw my Small Bomb at the Scout".
    const use = raw.replace(/\bambush\s+([^,.!?]+?)\s+with\s+([^,.!?]+)/i, 'throw $2 at $1')
        .replace(/\buse\s+([^,.!?]+?)\s+to\s+ambush\s+/i, 'throw $1 at ');
    const attempt = thrownItemCommand(state, use);
    if (!attempt) return null;
    if (withheldAction(text) || STORY_NEGATED_STRIKE_RE.test(raw) || /[?？]/u.test(raw) ||
        detectOtherActorSubject(state, state.party[0], raw)) return { invalid: true };
    return attempt;
}

// Use the registered stack and actual encounter roster. A malformed opener
// cannot become a basic strike, an extra inventory debit or a free debuff.
function resolveOpeningItem(state, attempt, tags, events, visible) {
    const actor = currentActor(state);
    if (!actor || !actor.pc || attempt.invalid || state.combat?.phase !== 'player' ||
        itemUsePrevented(visible(), true)) return false;
    const cmd = attempt.raw ? thrownItemCommand(state, attempt.raw) : attempt;
    if (!cmd || cmd.invalid || (cmd.commandActor && !sameName(cmd.commandActor, actor.name))) return false;
    const choices = tags.filter(t => t.name === 'ITEM');
    if (choices.length > 1 || (!choices.length && (state.contextualCombat || state.chatRecovery === 'strict' ||
        state.chatItem === 'ai' || !state.forgiving))) return false;
    const data = choices.length ? choices[0].data : { item: cmd.description, target: cmd.target };
    const itemName = data?.item ?? data?.name;
    const verdict = state.contextualCombat ? normalizeItemVerdict(data?.verdict) : 'hit';
    if (!verdict || typeof itemName !== 'string' || typeof data.target !== 'string' ||
        data.targets != null || data.team != null || (data.actor != null && !sameName(data.actor, actor.name)) ||
        (cmd.description && !sameName(cmd.description, itemName)) ||
        (cmd.candidates && (!cmd.candidates.includes(itemName) || state.chatItem === 'code')) ||
        (cmd.target ? !sameName(cmd.target, data.target) : sameName(data.target, 'All enemies'))) return false;
    const item = carriedConsumable(state, itemName);
    if (!item?.offense || !offensiveTargets(state, item, data.target).length) return false;
    if (state.aiOutcomes) return aiAction(state, { action: 'ITEM', description: itemName, target: data.target },
        choices[0], null, events, state.combat.playerAmbush);
    useOffensiveItem(state, actor, item, data.target, events, verdict, !state.combat.playerAmbush);
    return true;
}

function matchItemClause(state, actor, stripped) {
    const hasStrict = STRICT_CONSUME_VERB_RE.test(stripped);
    const hasStrike = DIRECT_STRIKE_VERB_RE.test(stripped);
    const hasSoft = !hasStrike && SOFT_ITEM_USE_VERB_RE.test(stripped);
    if (!hasStrict && !hasSoft) return null;

    const effActor = actor ?? state?.party?.find((m) => !m.downed) ?? state?.party?.[0] ?? null;
    if (!effActor) return null;

    const recipientClause = stripped.split(/\b(?:before|after|while|and then)\b/i)[0];
    const { ally: matchedAlly } = matchFreeformAlly(state, effActor, recipientClause);
    const recipient = matchedAlly ?? effActor;
    const invalidTarget = !matchedAlly && /\b(?:on|to|for|into)\s+(?!myself\b|me\b|my wounds\b|cover\b|the hit\b|heal\b|recover\b|restore\b)[\p{L}]/iu.test(recipientClause);
    const missing = (name, candidates) => ({
        actor: effActor, item: null, missing: name, target: recipient, invalidTarget, candidates,
    });

    const consumables = (state?.inventory ?? []).filter(
        (it) => it && it.qty > 0 && !it.slot && !it.offense && (it.heal > 0 || it.cure || it.status || it.consumable),
    );
    // Prefer an entire carried name. Never heal with a different potion
    // simply because it shares one noun or has a similar effect.
    const literal = identityKey(stripped);
    const exact = consumables.filter(it => {
        if (!literal.includes(identityKey(it.name))) return false;
        const phrase = escapeRe(identityKey(it.name));
        return new RegExp('(?<![\\p{L}\\p{N}])' + phrase + '(?![\\p{L}\\p{N}])', 'u').test(literal);
    });
    const object = stripped.match(/\b(?:drink\w*|quaff|chug|gulp|sip|swallow|eat|inject|administer|pop|apply|use|take|give|toss|hand|pass|throw|consume)\s+([^,.;!?]+)/i)?.[1]
        ?.split(/\s+(?:and|on|to|for|into|while|before|after|from|as|at|under|with)\s+/i)[0]
        .replace(/^(?:(?:a|an|the|my|our|some|last|remaining|another|one|of|spare|final|single)\s+)+/i, '').trim();
    const noun = object?.match(/\b(potion|elixir|draught|vial|flask|tonic|antidote|medkit|salve|poultice|herb|bandage|pill|medicine|ration|serum|stim|remedy|panacea|brew|meds)s?$/i)?.[1];
    const words = wordKeys(object);
    const matches = exact.length && !noun ? exact
        : consumables.filter(it => words.length && words.every(w => wordKeys(it.name).includes(w)));
    if (matches.length > 1 && exact.length === 1 && sameName(exact[0].name, object)) {
        return invalidTarget ? missing(object) : { actor: effActor, item: exact[0], target: recipient };
    }
    if (!matches.length) return noun ? missing(noun.toLowerCase()) : null;
    if (invalidTarget) return missing(object);
    if (matches.length !== 1) return missing(object, matches.map(it => it.name));
    return { actor: effActor, item: matches[0], target: recipient };
}

const FREEFORM_COVER_MOVE_RE =
    /\b(?:take\s+cover|duck\s+(?:into\s+cover|behind)|dive\s+(?:into\s+cover|behind)|slip\s+behind|hide\s+behind|crouch\s+behind|get\s+(?:into\s+cover|behind\s+cover)|vault\s+behind|scramble\s+behind)\b/i;
const FREEFORM_FAR_MOVE_RE =
    /\b(?:fall\s+back|step\s+back|back\s+(?:up|off|away)|move\s+back|retreat\s+to\s+(?:far|range|the\s+back(?:line)?)|move\s+to\s+(?:far|range|the\s+back(?:line)?)|keep\s+(?:my\s+|some\s+)?distance|create\s+distance|drop\s+back(?:\s+behind\s+\w+)?)\b/i;
const FREEFORM_NEAR_MOVE_RE =
    /\b(?:close\s+(?:in|the\s+distance|the\s+gap)|step\s+(?:up|forward)\s+to\s+(?:the\s+front|melee|close\s+range)|move\s+(?:up\s+front|into\s+(?:melee|close\s+range))|advance\s+to\s+(?:the\s+front|melee))\b/i;
const SELF_MOVE_CLAUSE_RE =
    /^(?:i|we)\s+(?:duck|dive|slip|hide|crouch|vault|scramble|take\s+cover|get\s+(?:into|behind)\s+cover|fall\s+back|step\s+(?:back|up|forward)|back\s+(?:up|off|away)|move\s+(?:back|to|up|into)|retreat|drop\s+back|close\s+(?:in|the\s+(?:distance|gap))|advance)\b[^,.;!?]*?\b(?:and|then|before|while|to)\b\s*/i;

function detectFreeformMovePos(text) {
    if (FREEFORM_COVER_MOVE_RE.test(text)) return 'cover';
    if (FREEFORM_FAR_MOVE_RE.test(text)) return 'far';
    if (FREEFORM_NEAR_MOVE_RE.test(text)) return 'near';
    return null;
}

const CASTER_ROLE_RE =
    /\b(?:mage|wizard|sorcer\w*|warlock|witch|shaman|priest\w*|cleric|necromancer|cultist|caster|spellcaster|arcanist|pyromancer|cryomancer|healer)\b/i;
const RANGED_ROLE_RE =
    /\b(?:archer|bowman|crossbow\w*|sniper|marksman|sharpshooter|shooter|gunner|rifleman|musketeer|slinger|ranged\s+(?:enemy|foe|one|attacker|fighter|thug|bandit|goblin|guard))\b/i;
const BACKLINE_POS_RE =
    /\b(?:in\s+the\s+back(?:line)?|on\s+the\s+backline|backline|back[- ]row|rear\s+(?:enemy|foe|guard|rank)|far(?:thest|ther)?\s+(?:enemy|foe|one|target)|(?:one|enemy|foe|guy|man|woman)\s+(?:at\s+a\s+distance|far\s+away|in\s+the\s+rear|on\s+the\s+(?:ridge|roof|ledge|balcony)|perched))\b/i;
const ENEMY_IN_COVER_RE =
    /\b(?:(?:the|that)\s+(?:[\w-]+\s+){0,2}(?:in\s+cover|behind\s+cover|(?:hiding|crouching|ducking|ducked|tucked)\s+behind\b)|(?:at|toward|towards|flank|flush|rush|charge|shoot|blast|hit|strike|slash|burn|freeze)\s+(?:the\s+)?(?:[\w-]+\s+){0,2}(?:in\s+cover|behind\s+cover|(?:hiding|crouching|ducking|ducked|tucked)\s+behind\b))\b/i;
const FRONTLINE_POS_RE =
    /\b(?:(?:the|that)\s+(?:closest|nearest|frontline|front[- ]row)\b|(?:one|enemy|foe|guy)\s+(?:closest|nearest|right\s+in\s+front(?:\s+of\s+me)?))\b/i;

/**
 * Resolves one or more active enemies referenced in chat-box prose (exact/partial/short-suffix names like
 * "Goblin B" or "Goblin A and Goblin B", group nouns like "both of the goblins", ordinals like "the second bandit"
 * or "#2", positional/archetype cues like "the archer in the back" or "the one hiding behind cover", and
 * status/condition/rank cues like "the wounded one", "the frozen bandit", "the armored one", "their leader").
 */
export function matchFreeformEnemies(combatOrState, text) {
    const combat = combatOrState?.combat !== undefined ? combatOrState.combat : combatOrState;
    if (!combat) return [];
    const active = combat.enemies.filter((e) => e.state === 'active');
    if (!active.length) return [];
    const raw = String(text ?? '').trim();
    if (!raw) return [];

    // Layer A: Exact, partial, multi-name, and short-suffix ("Goblin B", "Goblin A and B", "Bandit 2") matching
    const rawTokens = wordKeys(raw);
    const tWords = new Set(rawTokens);
    const tokenCounts = new Map();
    for (const tok of rawTokens) tokenCounts.set(tok, (tokenCounts.get(tok) ?? 0) + 1);
    const tNorm = norm(raw);

    const enemyTokenMatched = (w, nounWords) => {
        const nounPat = nounWords.length ? nounWords.map(escapeRegExp).join('|') : '';
        if (w === 'a' || w === 'i') {
            return nounPat
                ? new RegExp(
                      `\\b(?:${nounPat}|enemy|foe|target)\\s+${w}\\b|\\b(?:${nounPat})\\s+[a-z0-9]{1,3}\\s*(?:,|&|\\band\\b)\\s*${w}\\b`,
                      'i',
                  ).test(raw)
                : new RegExp(`\\b(?:enemy|foe|target)\\s+${w}\\b`, 'i').test(raw);
        }
        if (w.length === 1) {
            if (/^\d$/.test(w)) {
                return nounPat
                    ? new RegExp(
                          `\\b(?:${nounPat}|enemy|foe|target)\\s*#?\\s*${w}\\b|\\b(?:${nounPat})\\s*#?\\s*[a-z0-9]{1,3}\\s*(?:,|&|\\band\\b)\\s*#?\\s*${w}\\b`,
                          'i',
                      ).test(raw)
                    : tWords.has(w);
            }
            return (
                (Boolean(nounPat) &&
                    new RegExp(
                        `\\b(?:${nounPat})\\s+${w}\\b|\\b(?:${nounPat})\\s+[a-z0-9]{1,3}\\s*(?:,|&|\\band\\b)\\s*${w}\\b`,
                        'i',
                    ).test(raw)) ||
                new RegExp(`\\b(?:enemy|foe|target)\\s+${w}\\b`, 'i').test(raw)
            );
        }
        if (w.length === 2) {
            if (ITEM_STOP_WORDS.has(w) || SHORT_STOP_WORDS.has(w)) return false;
            return tWords.has(w);
        }
        if (ITEM_STOP_WORDS.has(w)) return false;
        return tWords.has(w);
    };

    const entries = active.map((foe) => {
        const fWords = wordKeys(foe.name);
        const sigWords = fWords.filter(
            (w) => !ITEM_STOP_WORDS.has(w) && !(w.length === 2 && SHORT_STOP_WORDS.has(w)),
        );
        const nounWords = sigWords.filter((w) => w.length >= 3);
        const fNorm = norm(foe.name);
        const cjkExact = Boolean(fNorm && NO_SPACES.test(foe.name) && tNorm.includes(fNorm));
        const matched = sigWords.filter((w) => enemyTokenMatched(w, nounWords));
        const isComplete = cjkExact || (sigWords.length > 0 && matched.length === sigWords.length);
        const hasUniqueToken = matched.some(
            (tok) => active.filter((other) => wordKeys(other.name).includes(tok)).length === 1,
        );
        return { foe, matched, isComplete, hasUniqueToken };
    });

    // Word matching strips punctuation and accents. Keep only the named
    // spelling when two enemies have the same search alias.
    const literal = identityKey(raw);
    const strong = entries.filter(({ foe, isComplete, hasUniqueToken }) => {
        if (!isComplete && !hasUniqueToken) return false;
        if (literal.includes(identityKey(foe.name))) return true;
        return !active.some((other) => other !== foe && norm(other.name) === norm(foe.name) && literal.includes(identityKey(other.name)));
    });
    if (strong.length > 0) {
        const unshadowed = strong.filter((entry) => {
            if (!entry.matched.length) return true;
            return !strong.some(
                (other) =>
                    other !== entry &&
                    other.matched.length > entry.matched.length &&
                    entry.matched.every(
                        (tok) => other.matched.includes(tok) && (tokenCounts.get(tok) ?? 0) < 2,
                    ),
            );
        });
        if (unshadowed.length >= 1) return unshadowed.map((x) => x.foe);
    }

    const groupMatch = raw.match(/\b(?:both|all)\s+(?:of\s+)?(?:the\s+)?([a-z]{3,20})s\b/i);
    if (groupMatch && active.length >= 2) {
        const stem = groupMatch[1].toLowerCase();
        if (!GENERIC_FOE_NOUNS.has(stem) && !GENERIC_FOE_NOUNS.has(`${stem}s`)) {
            const stems = new Set([stem]);
            if (stem.endsWith('ve')) {
                stems.add(`${stem.slice(0, -2)}f`);
                stems.add(`${stem.slice(0, -2)}fe`);
            }
            if (stem.endsWith('ie')) stems.add(`${stem.slice(0, -2)}y`);
            if (stem.endsWith('e')) stems.add(stem.slice(0, -1));
            const subset = active.filter((e) => wordKeys(e.name).some((w) => stems.has(w)));
            if (subset.length >= 2) return subset;
        }
    }

    const partials = entries.filter((x) => x.matched.length > 0);
    if (partials.length === 1) return [partials[0].foe];

    // Layer B: Ordinal & numbered targeting ("the second bandit", "the last one", "enemy #2")
    const numMatch = raw.match(/\b(?:enemy|foe|target|hostile|opponent)\s*#?\s*([1-6])\b|(?:^|[\s(])#([1-6])\b/i);
    if (numMatch) {
        const idx = Number(numMatch[1] ?? numMatch[2]) - 1;
        if (idx >= 0 && idx < active.length) return [active[idx]];
    }
    const ordMatch = raw.match(
        /\b(?:the|that|this)\s+(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|middle|last)(?:\s+([a-z]{2,20}))?\b/i,
    );
    if (ordMatch) {
        const ordWord = ordMatch[1].toLowerCase();
        const nounAfter = (ordMatch[2] ?? '').toLowerCase();
        if (!NON_TARGET_ORDINAL_NOUNS.has(nounAfter)) {
            let pool = active;
            if (nounAfter.length >= 3 && !GENERIC_FOE_NOUNS.has(nounAfter)) {
                const singular = nounAfter.endsWith('s') ? nounAfter.slice(0, -1) : nounAfter;
                const filtered = active.filter((e) => {
                    const fw = wordKeys(e.name);
                    return fw.includes(nounAfter) || fw.includes(singular);
                });
                if (filtered.length > 0) pool = filtered;
            }
            const ordMap = {
                first: 0,
                '1st': 0,
                second: 1,
                '2nd': 1,
                third: 2,
                '3rd': 2,
                fourth: 3,
                '4th': 3,
                fifth: 4,
                '5th': 4,
                sixth: 5,
                '6th': 5,
            };
            const idx =
                ordWord === 'last'
                    ? pool.length - 1
                    : ordWord === 'middle'
                      ? pool.length === 3
                          ? 1
                          : -1
                      : (ordMap[ordWord] ?? -1);
            if (idx >= 0 && idx < pool.length) return [pool[idx]];
        }
    }

    // Strip leading self-reposition clause ("I duck behind the pillar and...") before checking enemy position/status cues
    const targetText = raw.replace(SELF_MOVE_CLAUSE_RE, '');

    // Layer C: Positional & role/archetype cues ("the one hiding behind cover", "the archer in the back", "the mage", "closest")
    if (ENEMY_IN_COVER_RE.test(targetText)) {
        const inCover = active.filter((e) => e.pos === 'cover');
        if (inCover.length === 1) return inCover;
    }
    if (CASTER_ROLE_RE.test(targetText)) {
        const casters = active.filter((e) => CASTER_ROLE_RE.test(e.name));
        if (casters.length === 1) return casters;
    }
    if (RANGED_ROLE_RE.test(targetText)) {
        const backlineNamed = active.filter((e) => R.isBacklineEnemyName(e.name));
        if (backlineNamed.length === 1) return backlineNamed;
        const farFoes = active.filter((e) => e.pos === 'far');
        if (farFoes.length === 1) return farFoes;
    }
    if (BACKLINE_POS_RE.test(targetText)) {
        const farFoes = active.filter((e) => e.pos === 'far');
        if (farFoes.length === 1) return farFoes;
        const backlineOrFar = active.filter((e) => e.pos === 'far' || R.isBacklineEnemyName(e.name));
        if (backlineOrFar.length === 1) return backlineOrFar;
    }
    if (FRONTLINE_POS_RE.test(targetText)) {
        const nearFoes = active.filter((e) => (e.pos ?? 'near') === 'near');
        if (nearFoes.length === 1) return nearFoes;
    }

    // Layer D: Active status, armor/guard, wound/health, and leader/rank cues across multiple enemies
    if (active.length > 1) {
        for (const [cueWord, statusKey] of ENEMY_STATUS_CUE_MAP) {
            const esc = escapeRegExp(cueWord).replace(/\\\s+/g, '\\s+');
            if (cueWord === 'on fire') {
                if (!/\b(?:one|enemy|foe|guy|man|woman|target|bandit|goblin|\w+)\s+(?:who(?:'s|\s+is)\s+|that(?:'s|\s+is)\s+)?on\s+fire\b/i.test(targetText)) {
                    continue;
                }
            } else {
                const preMatch = targetText.match(new RegExp(`\\b(?:the|that)\\s+(?:already[- ]+)?${esc}\\s+([a-z][\\w-]*)`, 'i'));
                const postMatch = new RegExp(
                    `\\b(?:one|enemy|foe|guy|man|woman|target)\\s+(?:who(?:'s|\\s+is)|that(?:'s|\\s+is))?\\s*${esc}\\b`,
                    'i',
                ).test(targetText);
                if (!postMatch && (!preMatch || NON_TARGET_STATUS_NOUNS.has(preMatch[1].toLowerCase()))) {
                    continue;
                }
            }
            const afflicted = active.filter((e) => hasStatus(e, statusKey));
            if (afflicted.length === 1) return afflicted;
        }

        if (
            /\b(?:the|that)\s+(?:heavily\s+)?(?:armored|armoured|shielded|plated|guarded|braced)\s+(?!fist|gauntlet|boot|blow|strike|hand)[a-z][\w-]*\b|\b(?:one|enemy|foe|guy|man|woman)\s+(?:with\s+the\s+(?:shield|armor|armour)|raising\s+(?:his|her|their|a)\s+shield|behind\s+(?:his|her|their|a)\s+shield|in\s+(?:heavy\s+)?armor)\b/i.test(
                targetText,
            )
        ) {
            const guardedOrArmored = active.filter((e) => e.armored || hasStatus(e, 'GUARDED'));
            if (guardedOrArmored.length === 1) return guardedOrArmored;
            const armoredOnly = active.filter((e) => e.armored);
            if (armoredOnly.length === 1) return armoredOnly;
        }

        const woundMatch = targetText.match(
            /\b(?:the|that)\s+(?:most\s+)?(weakest|lowest(?:[- ]hp|[- ]health)?|wounded|injured|hurt|bloodied|damaged|beaten|battered|dying|limping|bleeding\s+out|near[- ]death|half[- ]dead)\s+(?:one|enemy|foe|target|guy|man|woman|[a-z][\w-]*)\b/i,
        );
        if (woundMatch) {
            const cue = woundMatch[1].toLowerCase();
            const isWeakest = cue === 'weakest' || cue.startsWith('lowest');
            const pool = isWeakest ? active : active.filter((e) => e.hp < e.maxHp);
            if (pool.length === 1) return pool;
            if (pool.length > 1) {
                const sortedByHp = [...pool].sort((a, b) =>
                    isWeakest
                        ? a.hp - b.hp || a.hp / Math.max(1, a.maxHp) - b.hp / Math.max(1, b.maxHp)
                        : a.hp / Math.max(1, a.maxHp) - b.hp / Math.max(1, b.maxHp) || a.hp - b.hp,
                );
                const first = sortedByHp[0];
                const second = sortedByHp[1];
                const m1 = isWeakest ? first.hp : first.hp / Math.max(1, first.maxHp);
                const m2 = isWeakest ? second.hp : second.hp / Math.max(1, second.maxHp);
                if (m1 < m2) return [first];
            }
        }

        if (
            /\b(?:the|that)\s+(?:unharmed|uninjured|unwounded|untouched|fresh|healthy|full[- ]health)\s+(?:one|enemy|foe|target|guy|man|woman|[a-z][\w-]*)\b/i.test(
                targetText,
            )
        ) {
            const fresh = active.filter((e) => e.hp >= e.maxHp);
            if (fresh.length === 1) return fresh;
        }

        if (
            /\b(?:their|the|that)\s+(?:leader|captain|boss|chief|chieftain|commander|alpha|master|ringleader|biggest|largest|strongest|toughest|heaviest|highest[- ]level)\b/i.test(
                targetText,
            )
        ) {
            const ranked = [...active].sort(
                (a, b) => (b.level ?? 1) * 1000 + b.maxHp - ((a.level ?? 1) * 1000 + a.maxHp),
            );
            if ((ranked[0].level ?? 1) * 1000 + ranked[0].maxHp > (ranked[1].level ?? 1) * 1000 + ranked[1].maxHp) {
                return [ranked[0]];
            }
        }
    }

    return [];
}

function matchFreeformEnemy(combatOrState, text) {
    const hits = matchFreeformEnemies(combatOrState, text);
    return hits.length === 1 ? hits[0] : null;
}

function maxAffordableSkillTier(state, members) {
    if (!Array.isArray(members) || !members.length) return -1;
    if (members.some((m) => !m || m.downed || hasStatus(m, 'SILENCED'))) return -1;
    for (let idx = M.tiers.length - 1; idx >= 0; idx--) {
        if (members.every((m) => M.affordable(m, getMemberLv(m, state), M.tiers[idx]))) return idx;
    }
    return -1;
}

function mostInjuredPartyMember(state, fallback = null) {
    const party = (state?.party ?? []).filter((m) => m);
    if (!party.length) return fallback;
    return [...party].sort((x, y) => x.hp / Math.max(1, x.maxHp) - y.hp / Math.max(1, y.maxHp))[0];
}

const FREEFORM_FLEE_RE =
    /^(?:(?:i|we)\s+(?:flee|run\s+away|escape|bolt|make\s+a\s+run\s+for\s+it|book\s+it|get\s+out\s+of\s+here|sprint\s+for\s+the\s+exit)|let['’]?s\s+(?:flee|run\s+away|get\s+out\s+of\s+here|bolt|book\s+it)|(?:flee|run\s+away|escape|bolt|make\s+a\s+run\s+for\s+it|book\s+it|sprint\s+for\s+the\s+exit))\b|\b(?:(?:i|we)\s+(?:try\s+to\s+(?:flee|run\s+away|escape)|turn\s+and\s+(?:flee|run|bolt))|^try\s+to\s+(?:flee|run\s+away|escape)|^turn\s+and\s+(?:flee|run|bolt)|^flee\s+(?:from\s+)?(?:the\s+)?(?:fight|battle|combat))\b/i;
const PLAYER_LET_ENEMY_FLEE_RE =
    /\b(?:(?:let|lets|letting|allow|allows|allowing|permit|permits|permitting|watch|watches|watching)\s+(?:him|her|them|it|the\s+[\w\s'-]{1,32}?|all\s+of\s+them|everyone|[\p{Lu}][\p{L}\p{N}'-]*(?:\s+(?:the\s+|of\s+)?[\p{L}\p{N}'-]+){0,3}?)\s+(?:to\s+)?(?:flee|run(?:\s+away|\s+off)?|escape|bolt|retreat|go(?:\s+free)?|leave|live|walk(?:\s+away)?)|(?:tell|tells|telling|order|orders|ordering|warn|warns|warning|urge|urges|urging|scare|scares|scaring|chase|chases|chasing|drive|drives|driving)\s+(?:him|her|them|it|the\s+[\w\s'-]{1,32}?|all\s+of\s+them|[\p{Lu}][\p{L}\p{N}'-]*(?:\s+(?:the\s+|of\s+)?[\p{L}\p{N}'-]+){0,3}?)\s+(?:to\s+|into\s+|away\b|off\b)(?:flee\w*|run\w*|escape\w*|bolt\w*|retreat\w*|get\s+out|leave\w*)?|get\s+out\s+of\s+here\s*(?:before|while|,|!|$)|(?:run|flee)\s+(?:away\s+)?(?:while|before)\s+you\b|flee\s+for\s+your\s+lives?)\b/iu;
const PROSE_ENEMY_FLED_RE =
    /\b(?:flee(?:s|ing)?|fled|run(?:s|ning)?\s+(?:away|off|for\s+(?:it|the\s+\w+|their\s+lives?))|ran\s+(?:away|off)|bolt(?:s|ed|ing)?\s+(?:away|off|into|out|down|through|for)|scrambl(?:es?|ed|ing)\s+(?:away|off|into|out|back)|retreat(?:s|ed|ing)?\s+(?:into|down|out|away|from)|turn(?:s|ed)?\s+(?:tail|and\s+(?:run|ran|flee|fled|bolt\w*))|disappear(?:s|ed)?\s+into|vanish(?:es|ed)?\s+into|limp(?:s|ed)?\s+(?:away|off|into)|stagger(?:s|ed)?\s+(?:away|off|into)|sprint(?:s|ed)?\s+(?:away|off|into)|make(?:s)?\s+a\s+run\s+for\s+it|made\s+a\s+run\s+for\s+it)\b/i;
const PROSE_REFUSED_FLEE_RE =
    /\b(?:refus(?:es?|ed)\s+to\s+(?:flee|run|leave|retreat|back\s+down)|stand(?:s)?\s+(?:his|her|its|their)\s+ground|stood\s+(?:his|her|its|their)\s+ground|won['’]?t\s+(?:flee|run|retreat|back\s+down)|doesn['’]?t\s+(?:flee|run|budge|move)|do\s+not\s+(?:flee|run)|spit(?:s)?\s+at\s+your\s+mercy|laugh(?:s|ed)?\s+off)\b/i;
const FREEFORM_YIELD_RE =
    /\b(?:i\s+(?:surrender|yield|give\s+up|lay\s+down\s+my\s+(?:arms|weapons?)|drop\s+my\s+(?:weapons?|sword|blade|gun|pistol|rifle|knife|staff|bow)\s+and\s+(?:surrender|yield|give\s+up))|we\s+(?:surrender|yield|give\s+up|lay\s+down\s+our\s+(?:arms|weapons?))|raise\s+(?:my|our)\s+hands\s+(?:and\s+)?(?:surrender|yield|in\s+surrender))\b/i;
const FREEFORM_SURRENDER_RE =
    /\b(?:demand\s+surrender|(?:tell|order|command|ask)\s+(?:him|her|them|it|[\w\s]{1,25}?)\s+to\s+(?:surrender|yield)|drop\s+(?:your|that|the)\s+(?:weapons?|sword|blade|bow|gun|torch|axe|spear)(?:\s+and\s+(?:surrender|yield))?|surrender\s+(?:now|while\s+you\s+can)|yield\s+now|give\s+up\s+now|lay\s+down\s+your\s+(?:arms|weapons?))\b|^["“']?(?:surrender|yield)[.!?\s"”']*$/i;
const FREEFORM_DEFEND_RE =
    /\b(?:defend(?:\s+myself)?|guard(?:\s+myself)?|brace(?:\s+myself|\s+for\s+(?:impact|the\s+hit))?|raise\s+(?:my\s+)?(?:shield|guard|buckler|arms)|hold\s+(?:my\s+)?(?:shield|guard)|take\s+a\s+defensive\s+stance|hunker\s+down|turtle\s+up)\b/i;

const FREEFORM_AOE_SKILL_RE =
    /\b(?:all\s+(?:of\s+)?(?:the\s+)?(?:enemies|foes|them|targets|hostiles|monsters|bandits|goblins|guards|orcs|wolves|cultists|soldiers|thugs)|every\s+(?:enemy|foe|single\s+one|one\s+of\s+them)|(?:hit|strike|slash|attack|blast|burn|freeze|stun|knock|sweep|cleave)\s+(?:them\s+all|everyone|all\s+of\s+them)|both\s+(?:of\s+)?(?:them|the\s+\w+|enemies|foes)|cleave\s+(?:through\s+)?(?:all|both|them|the\s+group|the\s+room)|sweep\s+(?:across\s+)?(?:all|both|them|the\s+group|the\s+room)|whirlwind|shockwave|twirl[\s\S]{0,45}\b(?:all|every|both|them|around|enemies|foes)|spin(?:ning)?\s+(?:slash|strike|attack|kick|cleave|sweep)\b[\s\S]{0,30}\b(?:all|every|both|them|group|enemies|foes))\b/i;
const FREEFORM_GENERIC_ALL_ENEMIES_RE =
    /\b(?:all\s+(?:of\s+)?(?:the\s+)?(?:enemies|foes|them|targets|hostiles|opponents|monsters)|every\s+(?:enemy|foe|single\s+one|one\s+of\s+them)|(?:hit|strike|slash|attack|blast|burn|freeze|stun|knock|sweep|cleave)\s+(?:them\s+all|everyone|all\s+of\s+them))\b/i;
const FREEFORM_SUPPORT_SKILL_RE =
    /\b(?:cast\s+(?:a\s+)?(?:heal|healing|ward|barrier|shield|blessing|haste|regen)|heal\s+(?:myself|me|us|him|her|them|everyone|the\s+\w+|my\s+\w+|our\s+\w+|all\s+allies|whoever\b|[A-Z][\w'-]*)|healing\s+(?:prayer|spell|light|wave|touch|magic|aura|song)|mend\s+(?:my|our|his|her|the|[A-Z][\w'-]*)|empower\s+(?:myself|us|the\s+party|my\s+\w+|our\s+\w+|[A-Z][\w'-]*)|inspire\s+(?:the\s+party|everyone|us|[A-Z][\w'-]*)|rally\s+(?:the\s+party|everyone|us)|cloak\s+myself\s+in\s+shadow|turn\s+invisible|conceal\s+myself)\b/i;
const FREEFORM_PARTY_SUPPORT_RE =
    /\b(?:everyone|whole\s+party|the\s+party|all\s+allies|us\s+all|all\s+of\s+us|our\s+wounds)\b/i;
const FREEFORM_MAGIC_SKILL_RE =
    /\b(?:cast|casts|casting|spell|magic\s+(?:missiles?|bolts?|blasts?)|magic|incantation|conjure|summon|channel|fireball|firebolt|pyroblast|flamethrower|flame\s+(?:wave|burst|jet|lance)|lightning\s+(?:bolt|strike|arc|storm)|thunderbolt|chain\s+lightning|electrocut\w*|shockbolt|frost\s+(?:nova|bolt|lance|breath)|icebolt|ice\s+(?:lance|shard|spike|blast|wall)|freeze\s+(?:the|him|her|them|it|his|their)|ignite\s+(?:the|him|her|them|it|his|their)|detonate|telekinesis|magnetize|gravity\s+(?:well|crush)|psionic|mind\s+blast|ki\s+blast|eldritch\s+blast|energy\s+(?:beam|blast|wave)|holy\s+(?:smite|light|nova)|hex|shadow\s+(?:bind|step|bolt)|arcane\s+(?:blast|bolts?|lance|beam|missiles?|nova|surge)|limit\s+break|ultimate\s+(?:skill|attack|move|technique))\b/i;
const FREEFORM_ENV_ACTION_RE =
    /\b(?:collapse\s+the\s+(?:ceiling|roof|pillars?|scaffolding|wall)|drop\s+the\s+(?:chandelier|beam|cage)|kick\s+(?:the|a)\s+(?:table|chair|crate|barrel|brazier|cart|rack|sand|dirt|ashes|coals|embers)|topple\s+the|overturn\s+the|shatter\s+the\s+(?:glass|window|lantern|pipe|valve|canister)|rupture\s+the|electrify\s+the|flood\s+the)\b/i;
const FREEFORM_TRICK_SKILL_RE =
    /\b(?:disarm\s+(?:him|her|them|the)|throw\s+(?:sand|dirt|ash|dust|mud)\s+(?:in|into|at)|blind\s+(?:him|her|them|the)|entangle|ensnare|pin\s+(?:him|her|them)\s+(?:to|down|against)|shatter\s+(?:his|her|their|its)\s+(?:armor|shield|guard)|corrode|seduce|charm\s+(?:him|her|them|the)|bewitch|taunt\s+(?:all|the|him|her|them))\b/i;
const FREEFORM_TEAM_COMBO_RE =
    /\b(?:together|combine|combining|combo|team\s+up\s+to|sync|coordinate|in\s+unison|joint\s+(?:attack|skill|strike)|double[- ]team|crossfire|simultaneously|with\s+me)\b/i;
const FREEFORM_ULTIMATE_TIER_RE =
    /\b(?:ultimate|limit\s+break|finisher|final\s+(?:attack|strike|move|flash)|all[- ]?out|everything\s+i(?:'ve|\s+have)(?:\s+got)?|maximum\s+power|overdrive|cataclysm|apocalypse|obliterate)\b/i;
const FREEFORM_STRONG_TIER_RE =
    /\b(?:strong|heavy|massive|powerful|devastating|full[- ]?(?:force|power|strength|weight)|charged|overpower(?:ing)?|great|giant|huge|colossal|collapse\s+the\s+(?:ceiling|roof|wall)|meteor|inferno|thunderstorm|blizzard)\b/i;
const FREEFORM_SHOOT_RE =
    /\b(?:shoot|shoots|shooting|fire|fires|firing|snipe|snipes|sniping|aim|aims|aiming|loose|looses|loosing|nock|draw\s+(?:my\s+)?bow|pull\s+the\s+trigger|arrows?|bolts?|bullets?|shots?|longbow|shortbow|crossbow|bow|gun|pistol|revolver|rifle|shotgun|carbine|musket|blaster|sling|slingshot|shuriken|kunai|chakram|javelin|boomerang|blowgun)\b/i;
const BASIC_ATTACK_RE =
    /\b(?:fight|melee|headbutt|grapple|uppercut|haymaker|roundhouse|finish\s+(?:him|her|it|them)|fire\s+(?:my|the)\s+(?:gun|rifle|pistol|bow|weapon)|(?:put|send|drive)\s+(?:a|an|the|my)\s+(?:arrow|bolt|bullet|blade|knife)\s+(?:into|through)|maul|whack|bonk|clobber|pummel|lunge|thrust|skewer|pierce|stomp)\b/i;
const MELEE_ONLY_VERB_RE =
    /\b(?:slash|slashes|slashing|stab|stabs|stabbing|punch|punches|punching|kick|kicks|kicking|swing|swings|swinging|cleave|cleaves|tackle|bite|claw|bash|headbutt|grapple)\b/i;

const CLAUSE_END_LOOKAHEAD = String.raw`(?=[,.;!?]|\s+(?:and|then|but|instead|so|while|before)\b|$)`;
/** "I don't hit the archer", "careful not to hurt the hostage", "without hitting the mage", "avoid the archer" */
const FREEFORM_NEGATED_CLAUSE_RE = new RegExp(
    String.raw`\b(?:(?:don['’]?t|do\s+not|never|won['’]?t|will\s+not|careful\s+not\s+to|making\s+sure\s+not\s+to|try(?:ing)?\s+not\s+to)\s+(?:even\s+)?(?:hit|attack|strike|hurt|harm|touch|target|slash|shoot|kill|stab|aim\s+at|go\s+after|fire\s+at|injure|engage|cut|blast)|without\s+(?:hitting|hurting|harming|touching|targeting|attacking)|avoid(?:ing)?)\b[^,.;!?]*?` +
        CLAUSE_END_LOOKAHEAD,
    'gi',
);
/** "..., not the archer", "rather than the mage", "instead of the warlord", "spare the archer", "ignore the mage", "leave the boss alone" */
const FREEFORM_EXCLUDED_CLAUSE_RE = new RegExp(
    String.raw`(?:^|[\s,])(?:(?:but\s+)?not(?!\s+(?:only|just|sure|even|yet|resist|hesitate|stop|holding|before)\b)|rather\s+than|instead\s+of|ignor(?:e|es|ing)|spar(?:e|es|ing)|leav(?:e|es|ing)(?=\s+(?:the|that|this|him|her|it)\b[^,.;!?]*?\b(?:alone|be|out)\b))\s+(?:attacking\s+|hitting\s+|targeting\s+|shooting\s+)?(?:the|that|this|him|her|it|[\w'-]+)\b[^,.;!?]*?` +
        CLAUSE_END_LOOKAHEAD,
    'gi',
);
/** "everyone except the warlord", "all enemies but the archer", "all of the bandits besides their leader", "the rest except ..." */
const FREEFORM_ALL_EXCEPT_RE = new RegExp(
    String.raw`\b(everyone|everybody|every\s+(?:enemy|foe|one(?:\s+of\s+them)?|single\s+one)|all\s+(?:of\s+)?(?:the\s+)?(?:[a-z]{3,20}s|them)|all|them\s+all|the\s+rest(?:\s+of\s+them)?|the\s+others?)\s*,?\s+(?:except(?:\s+for)?|but(?:\s+not)?|besides|other\s+than|apart\s+from|save(?:\s+for)?|excluding|aside\s+from|minus)\s+([^,.;!?]+?)` +
        String.raw`(?=[,.;!?]|\s+(?:then|with|using|while|before)\b|$)`,
    'i',
);
const PRONOUN_TARGET_RE =
    /\b(?:him|her|it|them|that\s+one|this\s+one|the\s+same\s+(?:one|enemy|foe|guy|target)|(?:him|her|it)\s+again)\b/i;
const DEFEATED_FOE_CUE_RE =
    /\b(?:the|that)\s+(?:dead|defeated|fallen|slain|downed|unconscious|fled|captured|surrendered|knocked[- ]out)\s+([a-z][\w-]*)/i;
const ORDINAL_REF_RE =
    /\b(?:the|that|this)\s+(?:first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th|seventh|7th|middle)\s+([a-z]{2,20})\b|\b(?:enemy|foe|target)\s*#?\s*[1-9]\b/i;

function singularStems(word) {
    const w = String(word ?? '').toLowerCase();
    const stems = new Set([w]);
    if (w.endsWith('ves')) {
        stems.add(`${w.slice(0, -3)}f`);
        stems.add(`${w.slice(0, -3)}fe`);
    }
    if (w.endsWith('ies')) stems.add(`${w.slice(0, -3)}y`);
    if (w.endsWith('es')) stems.add(w.slice(0, -2));
    if (w.endsWith('s')) stems.add(w.slice(0, -1));
    return stems;
}

/**
 * Splits chat-box prose into the text used for targeting/intent (negated and excluded clauses removed) plus an
 * optional "all except" exclusion. Returns `{ text, exclusion }` where `exclusion` is
 * `{ remaining, excluded, phrase }` when the player said e.g. "attack everyone except the warlord".
 */
function parseFreeformTargetClauses(state, raw) {
    const foes = activeEnemies(state);
    let text = raw.replace(/\s+while (?:keeping an eye on|watching|observing|looking (?:at|toward)|monitoring)\b.*$/i, '');
    let exclusion = null;
    const allExcept = text.match(FREEFORM_ALL_EXCEPT_RE);
    if (allExcept && foes.length) {
        const quant = allExcept[1].toLowerCase();
        const phrase = allExcept[2].trim();
        const excluded = matchFreeformEnemies(state, phrase);
        let pool = foes;
        const nounMatch = quant.match(/^all\s+(?:of\s+)?(?:the\s+)?([a-z]{3,20}s)$/);
        if (nounMatch && !GENERIC_FOE_NOUNS.has(nounMatch[1]) && nounMatch[1] !== 'them') {
            const stems = singularStems(nounMatch[1]);
            const filtered = foes.filter((e) => wordKeys(e.name).some((w) => stems.has(w)));
            if (filtered.length) pool = filtered;
        }
        exclusion = {
            phrase,
            excluded,
            remaining: excluded.length ? pool.filter((e) => !excluded.includes(e)) : pool,
        };
        // Keep the quantifier ("I attack everyone") for intent; drop the excluded names from targeting text.
        text = text.replace(allExcept[0], allExcept[1]);
    }
    text = text.replace(FREEFORM_NEGATED_CLAUSE_RE, ' ').replace(FREEFORM_EXCLUDED_CLAUSE_RE, ' ');
    text = text.replace(/\s{2,}/g, ' ').replace(/^[\s,;]+/, '').trim();
    return { text: text || raw, exclusion };
}

/** Another party member named as the subject at the start of the message ("Mira shoots the archer") on someone else's turn. */
function detectOtherActorSubject(state, actor, raw) {
    const head = String(raw ?? '').replace(/^[\s*_~"“'‘(]+/, '');
    for (const m of state?.party ?? []) {
        if (!m || m === actor) continue;
        const words = String(m.name ?? '').split(/\s+/).filter(Boolean);
        const candidates = new Set([m.name, words[0]].filter((x) => x && x.length >= 2));
        for (const cand of candidates) {
            const re = new RegExp(
                `^(?:then\\s+)?${escapeRegExp(cand)}(?!['’]s)\\s+(?!and\\b|&|or\\b|with\\b)([a-z]+)\\b`,
                '',
            );
            const mm = head.match(re);
            if (mm && !['is', 'was', 'looks', 'seems', 'nods', 'smiles', 'says'].includes(mm[1])) return m;
        }
    }
    return null;
}

/** A party member used as the direct object of a strike verb ("I punch Mira", "I attack my ally Mira"). */
function detectFriendlyFireTarget(state, actor, raw) {
    for (const m of state?.party ?? []) {
        if (!m || m === actor) continue;
        const words = String(m.name ?? '').split(/\s+/).filter((w) => w.length >= 2);
        const alts = [...new Set([m.name, ...words])].map(escapeRegExp).join('|');
        if (!alts) continue;
        const re = new RegExp(
            `${DIRECT_STRIKE_VERB_RE.source}\\s+(?:at\\s+|on\\s+)?(?:my\\s+|our\\s+|poor\\s+)?(?:friend\\s+|ally\\s+|companion\\s+|teammate\\s+)?(?:${alts})\\b(?!['’]s)`,
            'i',
        );
        if (re.test(raw)) return m;
    }
    return null;
}

/**
 * Explains (via an info event) why a chat-box target reference could not be resolved: a foe that is already
 * defeated/fled, or an ordinal/number that doesn't exist ("the third goblin" with only two goblins).
 */
function noteUnresolvedTarget(state, raw, events) {
    const c = state.combat;
    const out = (c?.enemies ?? []).filter((e) => e.state !== 'active');
    if (out.length) {
        const ghost = { enemies: out.map((e) => ({ ...e, state: 'active' })) };
        const hits = matchFreeformEnemies(ghost, raw);
        if (hits.length === 1) {
            if (events) say(events, 'info', `${hits[0].name} is already out of the fight — choose an active foe.`);
            return true;
        }
    }
    if (DEFEATED_FOE_CUE_RE.test(raw)) {
        if (events) say(events, 'info', 'That foe is already out of the fight — choose an active foe.');
        return true;
    }
    const ord = raw.match(ORDINAL_REF_RE);
    if (ord && !NON_TARGET_ORDINAL_NOUNS.has(String(ord[1] ?? '').toLowerCase())) {
        if (events) say(events, 'info', `No active foe matches "${cleanText(ord[0], 40)}" — choose an active foe.`);
        return true;
    }
}

/**
 * Classifies an unmarked chat-box message during `player` phase into an engine command
 * (`ITEM`, `FLEE`, `SURRENDER`, `DEFEND`, `SKILL` / `TEAM SKILL`, `TALK`, `SHOOT`, or `FIGHT`).
 * Ambiguous freeform skills default to `Quick` (25 Momentum), upgrading to `Strong` (50) for
 * heavy/decisive/party-wide moves or `Ultimate` (100, LV 3+) for explicit ultimates, clamped
 * to the highest tier the acting member(s) can currently afford.
 */
export function inferFreeformCommand(state, actor, strippedText, { movedPos = null, events = null } = {}) {
    const c = state?.combat;
    const fullRaw = actionClause(strippedText);
    if (!c || !actor) return { action: 'FIGHT' };
    if (!fullRaw) {
        if (movedPos === 'cover') return { action: 'DEFEND' };
        if (movedPos) return { action: 'TALK', description: '' };
        return { action: 'FIGHT', needsIntent: true };
    }

    // 0. Another party member named as the acting subject on someone else's turn ("Mira shoots the archer" on Kai's turn)
    const otherSubject = detectOtherActorSubject(state, actor, fullRaw);
    if (otherSubject) {
        const waitsLater = waitingMembers(state).includes(otherSubject);
        return {
            action: 'TALK',
            invalid: true,
            invalidReason:
                `It's ${actor.name}'s turn — ${otherSubject.name} ${otherSubject.downed ? 'is DOWNED and cannot act' : waitsLater ? 'acts after' : 'already acted this round'}. ` +
                `Describe what ${actor.name} does${waitsLater ? `, or combine both ("${actor.name} and ${otherSubject.name} ... together") for a Team SKILL` : ''}.`,
            description: cleanText(fullRaw, 240),
        };
    }

    // Strip negated / excluded clauses ("I don't hit the archer", "..., not the mage", "everyone except the warlord")
    let { text: raw, exclusion } = parseFreeformTargetClauses(state, fullRaw);
    if (withheldAction(fullRaw) || (fullRaw.includes('?') &&
        (FREEFORM_YIELD_RE.test(fullRaw) || STRICT_CONSUME_VERB_RE.test(fullRaw) || SOFT_ITEM_USE_VERB_RE.test(fullRaw)))) {
        return { action: 'TALK', withheld: true, description: cleanText(fullRaw, 240) };
    }
    if (state.contextualCombat && state.chatItem !== 'code' && !itemPostponed(fullRaw) &&
        !ITEM_NEGATION.test(fullRaw) && !ITEM_SPECULATION.test(fullRaw) && !ITEM_DISCUSSION.test(fullRaw) &&
        !/[?？]/u.test(fullRaw)) {
        // An object in a later plan or incidental clause is not this turn's item.
        const [attempt] = raw.split(/\b(?:then|while (?:holding|carrying|wearing))\b/i, 1);
        const props = state.inventory.filter(it => isImprovisedProp(it) && intendsPropUse(state, attempt, it.name));
        if (props.length === 1) {
            const targets = matchFreeformEnemies(state, attempt);
            return { action: 'ITEM', description: props[0].name, target: targets.length === 1 ? targets[0].name : undefined };
        }
    }
    const thrown = thrownItemCommand(state, fullRaw);
    if (thrown) return thrown;
    if (protectiveStance(raw) && !DIRECT_STRIKE_VERB_RE.test(raw)) return { action: 'DEFEND' };
    const first = raw.split(/,?\s+(?:and\s+)?then\s+(?:i\s+)?(?=drink|use|apply|swallow|eat|chug|take|throw|lob|toss|hurl)/i)[0];
    if (/\bthen\b/i.test(raw) && matchFreeformEnemies(state, raw).length > 1 &&
        raw.split(/\bthen\b/i).filter(part => matchFreeformEnemies(state, part).length).length > 1) {
        return { action: 'TALK', invalid: true, invalidReason: 'One action per turn. Choose the first move and its target.' };
    }
    if (first !== raw && DIRECT_STRIKE_VERB_RE.test(first)) {
        if (events) say(events, 'info', 'One action per turn. Only the first attack is resolved.');
        raw = first;
    }

    // 1. Consumable item in inventory ("I drink the potion", "use medkit on Mira", "toss potion to downed ally")
    const itemHit = matchFreeformItem(state, actor, raw);
    if (itemHit) {
        if (itemHit.invalidTarget) return {
            action: 'ITEM', invalid: true, invalidReason: 'Choose one current party member as the item recipient.',
        };
        if (itemHit.candidates) return {
            action: 'ITEM', candidates: itemHit.candidates, needsIntent: true, target: itemHit.target.name,
        };
        if (!itemHit.item) return {
            action: 'ITEM', invalid: true, invalidReason: 'There is no "' + itemHit.missing + '" in the inventory.',
        };
        const strikeHit = raw.match(DIRECT_STRIKE_VERB_RE);
        if (events && itemHit.item && strikeHit && !/^(?:throw|hurl)/i.test(strikeHit[0])) {
            say(
                events,
                'info',
                `One action per turn — ${actor.name} uses ${itemHit.item.name}; the attack in the same message is not resolved this turn.`,
            );
        }
        return {
            action: 'ITEM',
            description: itemHit.item ? itemHit.item.name : itemHit.missing,
            target: itemHit.target.name,
        };
    }

    const intent = scrubStoryActionText(raw);
    const isSupport = FREEFORM_SUPPORT_SKILL_RE.test(raw);
    const hasStrike = DIRECT_STRIKE_VERB_RE.test(intent) && !STORY_NEGATED_STRIKE_RE.test(intent);
    // A clear peaceful action can spend a TALK turn. Unknown language or a custom
    // ability is left for a tagged GM decision, never a guessed hit or surrender.
    const peaceful = /\b(?:white flag|cease[- ]?fire|credentials|(?:lay|put|set|drop)\s+(?:down\s+)?(?:my|our|the)\s+(?:sword|gun|weapon|arms)\b|^(?:i\s+)?bow(?:\s+down)?[.!]?$)/i;
    const refusal = /\b(?:refuse to|do not|don't|won't|will not|avoid|never|decline to)\s+(?:(?:want|intend|plan|wish|try|have)\s+to\s+)?(?:fight|attack|strike|shoot|fire|kill|cast|surrender|yield|hurt|harm|hit|punch|kick|stab|slash|throw|use)\b/i;
    const declined = refusal.test(fullRaw.replace(/’/g, "'"));
    const nonCombatUse = DIRECT_STRIKE_VERB_RE.test(raw) && !DIRECT_STRIKE_VERB_RE.test(intent);
    const gesture = !isSupport && !FREEFORM_YIELD_RE.test(raw) &&
        (peaceful.test(raw) || nonCombatUse || (!intent && !RECRUIT_INTENT_RE.test(raw)));
    if (!hasStrike && (declined || gesture)) {
        return { action: 'TALK', description: cleanText(fullRaw, 240) };
    }
    const foes = activeEnemies(state);
    let matchedFoes = exclusion ? exclusion.remaining : matchFreeformEnemies(state, raw);
    // Do not turn an ambiguous nickname into a hit on the first foe or an area attack.
    if (hasStrike && !exclusion) {
        for (const foe of matchedFoes) {
            const alias = norm(foe.name);
            const candidates = foes.filter((other) => norm(other.name) === alias);
            if (candidates.length > 1 && norm(raw).includes(alias) &&
                !candidates.some((other) => identityKey(raw).includes(identityKey(other.name)))) {
                return {
                    action: 'FIGHT', invalid: true,
                    invalidReason: 'Use the exact target name. Possible matches include ' + candidates.map((other) => other.name).join(', ') + '.',
                };
            }
        }
    }

    if (exclusion && !exclusion.excluded.length && events) {
        say(events, 'info', `Could not tell who "${cleanText(exclusion.phrase, 40)}" is — choose exact targets.`);
    }
    if (exclusion && !exclusion.excluded.length) {
        return { action: 'FIGHT', invalid: true, invalidReason: 'Specify which active foe to exclude.' };
    }
    if (exclusion && !matchedFoes.length) {
        return {
            action: 'TALK',
            invalid: true,
            invalidReason: `No foes are left to target after excluding ${exclusion.excluded.map((e) => e.name).join(', ')}.`,
            description: cleanText(fullRaw, 240),
        };
    }

    if (!matchedFoes.length) {
        // Friendly fire: an ally used as the direct object of a strike ("I punch Mira")
        const ffTarget = hasStrike ? detectFriendlyFireTarget(state, actor, raw) : null;
        if (ffTarget && !FREEFORM_SUPPORT_SKILL_RE.test(raw)) {
            return {
                action: 'TALK',
                invalid: true,
                invalidReason: `${ffTarget.name} is ${actor.name}'s ally — attacks can only target enemies. Name a foe instead.`,
                description: cleanText(fullRaw, 240),
            };
        }
        // Pronouns ("hit him again", "finish her", "shoot it") resolve to this actor's last target if still standing
        const lastName = c.lastTargets?.[actor.name];
        const lastFoe = lastName ? foes.find((e) => e.name === lastName) : null;
        if (lastFoe && foes.length > 1 && PRONOUN_TARGET_RE.test(raw) && !FREEFORM_SUPPORT_SKILL_RE.test(raw)) {
            matchedFoes = [lastFoe];
        } else if (hasStrike && (noteUnresolvedTarget(state, raw, events) ||
            /\b(?:attack|shoot|punch|kick|strike|hit|stab|slash)\s+(?:at\s+)?the\s+(?!enemy\b|foe\b|target\b|opponent\b|nearest\b|closest\b|weakest\b)[\p{L}'-]+[.!?]*$/iu.test(raw) ||
            /\b(?:attack|shoot|punch|kick|strike|hit|stab|slash)\s+(?:at\s+)?(?:the\s+)?[\p{Lu}][\p{L}'-]+[.!?]*$/u.test(raw))) {
            return { action: 'FIGHT', invalid: true, invalidReason: 'No active foe matches. Choose an active target.' };
        }
    }
    const namedFoe = matchedFoes.length === 1 ? matchedFoes[0] : null;

    const isPureQuotedSpeech = /^["“”'‘’][\s\S]+["“”'‘’][.!?]*$/.test(raw) && !/\b(fight|kill|die)\b/i;
    const enemyDirectedFlee =
        PLAYER_LET_ENEMY_FLEE_RE.test(raw) ||
        isPureQuotedSpeech ||
        /\b(?:while|before)\s+you\b|\byour\s+lives?\b/i.test(raw);

    // 2. Escape / Flee ("I turn and run away!", "flee the battle")
    if (!hasStrike && !enemyDirectedFlee && FREEFORM_FLEE_RE.test(raw)) {
        if (M.canFlee(c, actor)) return { action: 'FLEE' };
        const escapeTierNeeded = M.ordinary(c.cls) ? 1 : 2;
        if (!c.locked && maxAffordableSkillTier(state, [actor]) >= escapeTierNeeded) {
            return {
                action: 'SKILL',
                tier: escapeTierNeeded,
                target: actor.name,
                description: cleanText(fullRaw, 600),
            };
        }
        return { action: 'FLEE' };
    }

    // 2b. Party surrender / yield ("I surrender", "I drop my weapon and surrender", "We give up")
    if (!hasStrike && FREEFORM_YIELD_RE.test(raw)) {
        return { action: 'YIELD', description: cleanText(fullRaw, 240) };
    }

    // 3. Demand surrender ("Drop your weapon and surrender!", "Yield!")
    if (!hasStrike && FREEFORM_SURRENDER_RE.test(raw)) {
        const eligibleFoes = foes.filter((e) => M.canDemand(e));
        const targetFoe = namedFoe ?? (foes.length === 1 ? foes[0] : eligibleFoes[0] ?? null);
        if (!c.locked && !hasStatus(actor, 'SHAMED') && targetFoe && M.canDemand(targetFoe)) {
            return {
                action: 'SURRENDER',
                target: targetFoe.name,
                ...(!namedFoe && eligibleFoes.length > 1 ? { targetFlexible: true } : {}),
            };
        }
        return {
            action: 'TALK',
            ...(targetFoe ? { target: targetFoe.name } : {}),
            description: cleanText(fullRaw, 240),
        };
    }

    // 3b. Letting or ordering enemies to flee ("I let them flee", "Get out of here while you can!")
    if (!hasStrike && PLAYER_LET_ENEMY_FLEE_RE.test(raw)) {
        return {
            action: 'TALK',
            ...(namedFoe ? { target: namedFoe.name } : {}),
            description: cleanText(fullRaw, 240),
        };
    }

    // 4. Pure defensive guard ("I raise my shield and brace for impact")
    if (!hasStrike && FREEFORM_DEFEND_RE.test(raw) && !FREEFORM_SUPPORT_SKILL_RE.test(raw) && !FREEFORM_MAGIC_SKILL_RE.test(raw)) {
        return { action: 'DEFEND' };
    }

    // 5. Explicit recruitment or pure quoted dialogue without combat/magic keywords
    if (!hasStrike && (RECRUIT_INTENT_RE.test(raw) || isPureQuotedSpeech)) {
        return { action: 'TALK', description: cleanText(fullRaw, 240) };
    }

    // 6. Skill / Team SKILL intent (AoE sweeps, multi-enemy subsets like "slash Goblin A and Goblin B", spells, env props, heals/buffs, disables, team combos)
    const partners = eligibleTeamPartners(state, actor);
    const msgWords = new Set(wordKeys(raw));
    const namedPartners = partners.filter((ally) => allyMatchesText(state, ally, msgWords));
    const hasTeamPhrasing =
        !RECRUIT_INTENT_RE.test(raw) &&
        ((namedPartners.length > 0 &&
            (FREEFORM_TEAM_COMBO_RE.test(raw) ||
                /\b(?:with|and)\b/i.test(raw))) ||
            (partners.length > 0 && /\b(?:all\s+of\s+us|everyone\s+attacks?\s+together|whole\s+party\s+combines?|team\s+skill|party\s+combo)\b/i.test(raw)));
    let teamMembers = hasTeamPhrasing
        ? [actor, ...(namedPartners.length ? namedPartners : partners)]
        : [];
    // Do not mistake "heal Mira" / "mend Mira" for a 2-person offensive combo unless combo words are present.
    if (teamMembers.length >= 2 && FREEFORM_SUPPORT_SKILL_RE.test(raw) && !FREEFORM_TEAM_COMBO_RE.test(raw)) {
        teamMembers = [];
    }

    const exclusionNarrows = Boolean(exclusion && exclusion.remaining.length < foes.length);
    const isAoE = !exclusionNarrows && FREEFORM_AOE_SKILL_RE.test(raw);
    const isGenericAll = !exclusionNarrows && FREEFORM_GENERIC_ALL_ENEMIES_RE.test(raw);
    const multiSubset =
        !isGenericAll && matchedFoes.length >= 2 && matchedFoes.length < foes.length ? matchedFoes : null;
    const multiAll = matchedFoes.length >= 2 && matchedFoes.length === foes.length;
    const isNonAttack = isNonAttackFreeform(raw);
    const isMultiTarget = matchedFoes.length >= 2 && !isNonAttack;
    const isPartySupport = isSupport && FREEFORM_PARTY_SUPPORT_RE.test(raw);
    const isMagic = FREEFORM_MAGIC_SKILL_RE.test(raw);
    const arenaHook = !FREEFORM_COVER_MOVE_RE.test(raw) ? R.findArenaHook(raw, c.env) : null;
    // A shared word in the scenery is weak evidence. Running across concrete
    // to throw a punch does not use a nearby "Concrete barrier" as a weapon.
    const usesProp = arenaHook && (!(hasStrike || BASIC_ATTACK_RE.test(intent)) ||
        identityKey(raw).includes(identityKey(arenaHook)) ||
        raw.split(/\b(?:using|use|into|against|with)\s+/i).slice(1).some(part => R.findArenaHook(part, c.env)));
    const isEnvSkill = Boolean(usesProp || FREEFORM_ENV_ACTION_RE.test(raw));
    const isTrick = FREEFORM_TRICK_SKILL_RE.test(raw);

    // Healing / buffing a named enemy ("I heal the warlord") is not a valid support target.
    if (isSupport && !isPartySupport && !hasStrike && namedFoe && !exclusion) {
        const { ally: supAlly, explicit: supExplicit } = matchFreeformAlly(state, actor, raw);
        if (!supAlly && !supExplicit) {
            return {
                action: 'TALK',
                invalid: true,
                invalidReason: `${namedFoe.name} is an enemy — healing and buff skills can only target the party.`,
                description: cleanText(fullRaw, 240),
            };
        }
    }

    // Non-violent TALK/ACT (checks, appeals, calming/reasoning, and 0-Momentum combined Team TALK/ACTs)
    // routes to TALK rather than spending Momentum on a SKILL when no spell, support heal/buff, AoE, trick, or arena smash was invoked.
    if (isNonAttack && !isAoE && !isSupport && !isMagic && !isEnvSkill && !isTrick) {
        const talkPartners = eligibleTalkPartners(state, actor);
        const namedTalkPartners = talkPartners.filter((ally) => allyMatchesText(state, ally, msgWords));
        const speakingToAlly =
            namedTalkPartners.length > 0 &&
            !FREEFORM_TEAM_COMBO_RE.test(raw) &&
            namedTalkPartners.some((ally) => {
                const firstWord = wordKeys(ally.name)[0] ?? '';
                const pat = [escapeRegExp(ally.name), firstWord.length >= 3 ? escapeRegExp(firstWord) : '']
                    .filter(Boolean)
                    .join('|');
                return pat ? new RegExp(`\\b(?:to|at|toward|towards|ask|tell)\\s+(?:${pat})\\b`, 'i').test(raw) : false;
            });
        const hasTalkTeam =
            !RECRUIT_INTENT_RE.test(raw) &&
            !speakingToAlly &&
            ((namedTalkPartners.length > 0 &&
                (FREEFORM_TEAM_COMBO_RE.test(raw) || /\b(?:with|and)\b/i.test(raw))) ||
                (talkPartners.length > 0 &&
                    /\b(?:all\s+of\s+us|everyone\s+(?:talks?|speaks?|pleads?|bows?|acts?)\s+together|team\s+(?:talk|act))\b/i.test(
                        raw,
                    )));
        const talkTeam = hasTalkTeam ? [actor, ...(namedTalkPartners.length ? namedTalkPartners : talkPartners)] : [];
        const isActAppeal = FREEFORM_ACT_APPEAL_RE.test(raw);
        const actTarget = namedFoe ?? (isActAppeal && foes.length === 1 ? foes[0] : null);
        return {
            action: 'TALK',
            ...(actTarget ? { target: actTarget.name } : {}),
            ...(isActAppeal && !actTarget && foes.length > 1 ? { targetFlexible: true } : {}),
            ...(talkTeam.length >= 2 ? { team: talkTeam.map((m) => m.name) } : {}),
            ...(isActAppeal ? { isActCommand: true } : {}),
            description: cleanText(fullRaw, 240),
        };
    }

    if (teamMembers.length >= 2 || isAoE || isMultiTarget || isSupport || isMagic || isEnvSkill || isTrick) {
        let participants = teamMembers.length >= 2 ? teamMembers : [actor];
        let maxTier = maxAffordableSkillTier(state, participants);
        if (participants.length >= 2 && maxTier < 0) {
            const soloMax = maxAffordableSkillTier(state, [actor]);
            if (soloMax >= 0) {
                if (events) {
                    const shortAlly = participants.slice(1).find((m) => m.momentum < 25 || hasStatus(m, 'SILENCED'));
                    if (shortAlly) {
                        say(
                            events,
                            'info',
                            `${shortAlly.name} cannot join a Team SKILL right now — ${actor.name} performs the skill solo.`,
                        );
                    }
                }
                participants = [actor];
                maxTier = soloMax;
            }
        }

        const wantedTier = FREEFORM_ULTIMATE_TIER_RE.test(raw)
            ? 2
            : FREEFORM_STRONG_TIER_RE.test(raw) || (isPartySupport && participants.length < 2)
              ? 1
              : 0;

        if (maxTier >= 0) {
            const tier = Math.min(wantedTier, maxTier);
            let target;
            let multiTargets = null;
            let targetFlexible = false;
            let supportFlexible = false;
            if (isSupport) {
                if (isPartySupport) {
                    target =
                        tier >= 1 || participants.length >= 2
                            ? 'Party'
                            : mostInjuredPartyMember(state, actor).name;
                } else {
                    const { ally: matchedAlly, explicit: explicitAlly } = matchFreeformAlly(state, actor, raw);
                    if (matchedAlly || explicitAlly) {
                        target = (matchedAlly ?? actor).name;
                    } else if (state.party.length > 1) {
                        target = mostInjuredPartyMember(state, actor).name;
                        targetFlexible = true;
                        supportFlexible = true;
                    } else {
                        target = actor.name;
                    }
                }
            } else if (multiSubset) {
                target = multiSubset[0].name;
                multiTargets = multiSubset.map((e) => e.name);
            } else if (isAoE || multiAll) {
                target = 'All enemies';
            } else if (namedFoe) {
                target = namedFoe.name;
            } else {
                target = foes[0]?.name ?? 'All enemies';
                if (foes.length > 1) targetFlexible = true;
            }
            return {
                action: 'SKILL',
                tier,
                target,
                ...(multiTargets ? { multiTargets } : {}),
                ...(targetFlexible ? { targetFlexible: true } : {}),
                ...(supportFlexible ? { supportFlexible: true } : {}),
                description: cleanText(fullRaw, 600),
                ...(participants.length >= 2 ? { team: participants.map((m) => m.name) } : {}),
                ...(wantedTier > tier ? { clampedFromTier: wantedTier } : {}),
            };
        }

        // Cannot afford even a Quick (25 M) skill (or actor is SILENCED):
        if (isSupport && !hasStrike) {
            return {
                action: 'SKILL',
                tier: 0,
                target: actor.name,
                description: cleanText(fullRaw, 600),
            };
        }
        // Offensive skill attempt at <25 Momentum falls back to a basic single-target attack so the player still builds Momentum!
        const rangedEq = ensureEquipment(actor).ranged;
        const isDisarmed = hasStatus(actor, 'DISARMED');
        const fallbackShoot =
            !isDisarmed &&
            Boolean(rangedEq?.name) &&
            (FREEFORM_SHOOT_RE.test(raw) ||
                raw.toLowerCase().includes(rangedEq.name.toLowerCase()) ||
                (hasStatus(actor, 'BOUND') && (actor.pos ?? 'near') === 'far'));
        if (events) {
            say(
                events,
                'info',
                hasStatus(actor, 'SILENCED')
                    ? `${actor.name} is SILENCED — resolved as basic ${fallbackShoot ? 'SHOOT' : 'FIGHT'}.`
                    : `${actor.name} needs 25 Momentum for a SKILL (${actor.momentum}/100) — resolved as basic ${fallbackShoot ? 'SHOOT' : 'FIGHT'} to build Momentum.`,
            );
        }
        const primaryFallbackFoe = namedFoe ?? matchedFoes[0] ?? (foes.length === 1 ? foes[0] : null);
        return {
            action: fallbackShoot ? 'SHOOT' : 'FIGHT',
            ...(primaryFallbackFoe ? { target: primaryFallbackFoe.name } : {}),
            description: cleanText(fullRaw, 240),
            unaffordableSkill: true,
        };
    }

    // 7. Non-attack dialogue / waiting ("I ask why they're attacking us", "Wait and hold my fire")
    if (isNonAttack) {
        return {
            action: 'TALK',
            ...(namedFoe ? { target: namedFoe.name } : {}),
            description: cleanText(fullRaw, 240),
        };
    }

    // 8. Pure movement message with no attack ("I duck behind the stone pillar", "I fall back behind Garrick")
    if (movedPos && !hasStrike && !FREEFORM_SHOOT_RE.test(raw)) {
        if (movedPos === 'cover') return { action: 'DEFEND' };
        return { action: 'TALK', description: cleanText(fullRaw, 240) };
    }

    // 9. Basic single-target SHOOT vs melee FIGHT
    const rangedWeapon = ensureEquipment(actor).ranged;
    const hasMeleeWeapon = Boolean(ensureEquipment(actor).weapon?.name);
    const isDisarmed = hasStatus(actor, 'DISARMED');
    const typedShootWhileDisarmed =
        isDisarmed &&
        Boolean(rangedWeapon?.name) &&
        (FREEFORM_SHOOT_RE.test(raw) || raw.toLowerCase().includes(rangedWeapon.name.toLowerCase()));
    if (typedShootWhileDisarmed && events && !(hasStatus(actor, 'BOUND') && (actor.pos ?? 'near') === 'far')) {
        say(events, 'info', `${actor.name} is DISARMED — resolved as unarmed close-quarters FIGHT instead of SHOOT.`);
    }
    const wantsShoot =
        !isDisarmed &&
        Boolean(rangedWeapon?.name) &&
        (FREEFORM_SHOOT_RE.test(raw) ||
            raw.toLowerCase().includes(rangedWeapon.name.toLowerCase()) ||
            (!hasMeleeWeapon && !MELEE_ONLY_VERB_RE.test(raw)) ||
            (hasStatus(actor, 'BOUND') && (actor.pos ?? 'near') === 'far'));
    return {
        action: wantsShoot ? 'SHOOT' : 'FIGHT',
        ...(!hasStrike && !detectStoryOpeningStrike(state, raw) && !BASIC_ATTACK_RE.test(intent)
            ? { needsIntent: true } : {}),
        ...(namedFoe ? { target: namedFoe.name } : {}),
        description: cleanText(fullRaw, 240),
    };
}

const MALFORMED_BRACKET_CMD_RE =
    /(?:^|[\s\]])\[(?:TEAM\s+(?:SKILL|TALK\s*\/\s*ACT|TALK|ACT)|SKILL|FIGHT|SHOOT|ITEM|DEFEND|TALK\s*\/\s*ACT|TALK|ACT|FLEE|DEMAND\s+SURRENDER|YIELD|GIVE\s+UP|SURRENDER|SKIP)\b/i;

function escapeRe(str) {
    return String(str ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips a HUD/player speaker prefix (`"Sol: Fireball"`, `"Sol + Rin: Stand down"`, or `"Sol Check"`)
 * from a bracketed command's trailing prose so skill names, `Recent` entries, item lookups, and `Check`
 * triggers stay clean without repeating the character's name.
 */
function stripCommandSpeakerPrefix(description, actor, teamNames = null) {
    const raw = String(description ?? '').trim();
    if (!raw || !actor?.name) return raw;
    if (Array.isArray(teamNames) && teamNames.length >= 2) {
        const teamPat = teamNames.map((n) => escapeRe(String(n).trim())).filter(Boolean).join('\\s*(?:\\+|&|,|and)\\s*');
        if (teamPat) {
            const teamRe = new RegExp(`^${teamPat}\\s*:(?:\\s*([\\s\\S]*))?$`, 'i');
            const tm = raw.match(teamRe);
            if (tm) return (tm[1] ?? '').trim();
        }
    }
    const actorPat = escapeRe(actor.name.trim());
    if (!actorPat) return raw;
    const colonRe = new RegExp(`^${actorPat}\\s*:(?:\\s*([\\s\\S]*))?$`, 'i');
    const cm = raw.match(colonRe);
    if (cm) return (cm[1] ?? '').trim();
    const spaceRe = new RegExp(`^${actorPat}\\s+(?=(?:check\\b|["'“‘]|i\\b))([\\s\\S]+)$`, 'i');
    const sm = raw.match(spaceRe);
    if (sm) return sm[1].trim();
    return raw;
}

// Keep the actor, explicit targets and action limits from the user's words.
// Only a structured reply may turn an unresolved request into a reservation.
function deferChatAction(state, actor, p, text, seed) {
    const technique = p.action === 'SKILL' || p.unaffordableSkill;
    const prop = p.action === 'SKILL' && !p.team && R.findArenaHook(text, state.combat.env);
    const environment = technique && !p.team && (prop || FREEFORM_ENV_ACTION_RE.test(text));
    const indirect = PRONOUN_TARGET_RE.test(text) && !activeEnemies(state).some(e => identityKey(text).includes(identityKey(e.name)));
    const targetChoice = ['FIGHT', 'SHOOT', 'SKILL', 'SURRENDER'].includes(p.action) &&
        (p.targetFlexible || !p.target || indirect);
    const contextualSkill = technique && !p.team && !p.multiTargets &&
        FREEFORM_TRICK_SKILL_RE.test(text) && !FREEFORM_MAGIC_SKILL_RE.test(text);
    const ordinary = !environment && !['SKILL', 'ITEM'].includes(p.action);
    const ask = p.needsIntent || (ordinary && state.chatAction === 'ai') ||
        (p.action === 'ITEM' && state.chatItem === 'ai') ||
        (!environment && technique && (state.chatSkill === 'ai' ||
            (state.chatSkill === 'hybrid' && contextualSkill))) ||
        (targetChoice && state.chatTarget === 'ai') ||
        (environment && (state.chatEnvironment === 'ai' ||
            (state.chatEnvironment === 'hybrid' && !prop)));
    if (!ask) return null;
    const hint = {
        action: (p.needsIntent && !p.candidates && !p.offensive) || environment || contextualSkill ? undefined : p.action,
        offensive: p.offensive,
        target: p.targetFlexible || (!p.offensive && indirect && state.chatTarget === 'ai') ? undefined : p.target,
        team: p.team, multiTargets: p.multiTargets,
        tier: p.tier, candidates: p.candidates,
        description: p.action === 'ITEM' ? p.description : undefined,
        environment: Boolean(environment), contextualSkill,
    };
    // A physical attempt may be a trick, a guard or a strike. Preserve the
    // declared target and never turn a gesture into a paid move or surrender.
    if (state.contextualCombat && state.chatAction === 'ai' && !hint.team && !p.needsIntent &&
        ['FIGHT', 'SHOOT', 'DEFEND', 'TALK'].includes(hint.action)) {
        hint.alternatives = [...new Set([hint.action, 'TALK', 'DEFEND'])];
        delete hint.action;
    }
    return pendingDecision(actor, cleanText(text, 600), seed, hint,
        environment ? 'Judge the environmental interaction in this scene. Use TALK for a harmless interaction.'
            : contextualSkill ? 'Distinguish a social gesture from a paid technique using the scene.' : '');
}

const sameName = (a, b) => typeof a === 'string' && typeof b === 'string' && identityKey(a) === identityKey(b);
const eventAction = name => name === 'GUARD' ? 'DEFEND' : name === 'ACT' ? 'TALK' : name;
function decideChatAction(state, pending, tag) {
    const actor = currentActor(state);
    const { hint } = pending;
    const data = tag?.data;
    if (!actor || !data || typeof data !== 'object' || Array.isArray(data) ||
        (data.actor != null && !sameName(data.actor, actor.name))) return null;
    const action = eventAction(tag.name);
    if (hint.action && hint.action !== action) return null;
    if (hint.alternatives && !hint.alternatives.includes(action)) return null;
    if (state.contextualCombat && !hint.action && ['YIELD', 'FLEE', 'SURRENDER'].includes(action)) return null;
    if ((hint.environment || hint.contextualSkill) && !['FIGHT', 'SHOOT', 'SKILL', 'TALK', 'DEFEND'].includes(action)) return null;
    if (data.team != null && (!Array.isArray(data.team) || !hint.team ||
        data.team.length !== hint.team.length || !hint.team.every(n => data.team.some(m => sameName(n, m))))) return null;
    const cmd = { action, description: pending.description };
    if (hint.team) cmd.team = hint.team;
    const foes = activeEnemies(state);
    const rawTarget = data.target ?? data.enemy;
    const target = rawTarget ?? hint.target;
    if (action === 'ITEM') {
        const it = carriedConsumable(state, data.item ?? data.name);
        if (state.contextualCombat && it?.offense && !normalizeItemVerdict(data.verdict)) return null;
        if (!it || (hint.description && !sameName(hint.description, it.name)) ||
            (hint.candidates && !hint.candidates.includes(it.name)) || (hint.target && !sameName(target, hint.target)) ||
            (hint.offensive && !it.offense) || data.targets != null ||
            (it.offense ? !offensiveTargets(state, it, target).length ||
                (hint.offensive && !hint.target && sameName(target, 'All enemies'))
                : exactMatches(state.party, target).length !== 1) || itemPostponed(pending.description) ||
            (!hint.action && (ITEM_NEGATION.test(pending.description) || pending.description.includes('?')))) return null;
        return { ...cmd, description: it.name, target };
    }
    if (action === 'SKILL') {
        if (!['clean', 'partial', 'fizzle', 'immune'].includes(norm(data.verdict))) return null;
        const tier = ['quick', 'strong', 'ultimate'].indexOf(identityKey(data.tier ?? 'quick'));
        const members = hint.team?.map(n => exactMatches(state.party, n)[0]) ?? [actor];
        const max = maxAffordableSkillTier(state, members);
        if (tier < 0 || max < 0) return null;
        cmd.tier = Math.min(tier, max, hint.tier ?? 2);
        const targets = data.targets ?? [target];
        if (!Array.isArray(targets) || !targets.length || targets.length > Math.max(foes.length, 1) ||
            targets.some(n => typeof n !== 'string') || new Set(targets.map(identityKey)).size !== targets.length) return null;
        const expected = hint.multiTargets ?? (hint.target ? [hint.target] : null);
        if (expected && (targets.length !== expected.length || !expected.every(n => targets.some(m => sameName(n, m))))) return null;
        if (targets.length > 1) {
            if (!targets.every(n => exactMatches(foes, n).length === 1)) return null;
            cmd.multiTargets = targets;
        } else if (!sameName(targets[0], 'All enemies') && !sameName(targets[0], 'Party') &&
            exactMatches([...foes, ...state.party], targets[0]).length !== 1) return null;
        if (sameName(targets[0], 'Party') && !cmd.tier && !cmd.team) return null;
        cmd.target = targets[0];
        const scope = M.skillScope(state, cmd);
        const effect = norm(data.effect);
        if (effect && !['damage', 'damageall', 'heal', 'healparty', 'buff', 'status', 'escape', 'persuade'].includes(effect)) return null;
        if (['damage', 'damageall', 'status'].includes(effect) && !(scope.enemy || scope.all || scope.multi)) return null;
        if (['heal', 'healparty', 'buff'].includes(effect) && !(scope.ally || scope.party)) return null;
        if ((effect === 'escape' && !scope.escape) || (effect === 'persuade' && !scope.persuade)) return null;
        return cmd;
    }
    if (action === 'SURRENDER' && !['yields', 'refuses'].includes(norm(data.verdict)) && !isEnemyFleeVerdict(data.verdict)) return null;
    if (action === 'YIELD' && !['accepted', 'refused', 'accept', 'refuse', 'rejected'].includes(norm(data.verdict))) return null;
    if (action === 'FIGHT' || action === 'SHOOT') {
        if (!Object.hasOwn(R.FIGHT_VERDICTS, norm(data.verdict))) return null;
    }
    const talkAllFled =
        action === 'TALK' &&
        target &&
        /^(?:all(?:\s+(?:enemies|foes))?)$/i.test(String(target).trim()) &&
        (isEnemyFleeVerdict(data.verdict) || isBoolTrue(data.fled) || isBoolTrue(data.escaped));
    if (['FIGHT', 'SHOOT', 'SURRENDER'].includes(action) || (action === 'TALK' && target && !talkAllFled)) {
        if (exactMatches(foes, target).length !== 1 || (hint.target && !sameName(target, hint.target))) return null;
        cmd.target = target;
    } else if (talkAllFled) {
        if (hint.target) return null;
        cmd.target = target;
    }
    return cmd;
}

function reserve(state, text, index, events, decision = null) {
    const c = state.combat,
        a = currentActor(state);
    if (c.pending?.cost || c.pending?.payments?.length) {
        refundPendingSkill(state, c.pending, events);
    }
    const { pos: prefixPos, spot: prefixSpot, invalidPos, rest } = M.extractPosPrefix(text);
    const parsedCmd = decision ?? M.command(text);
    const strippedText = parsedCmd ? rest : actionClause(rest);
    if (!parsedCmd && retractedAction(strippedText)) {
        const invalidReason = 'Action canceled. Your turn is still open.';
        c.pending = { actor: a.name, freeform: true, invalid: true, invalidReason };
        say(events, 'info', invalidReason);
        return;
    }
    if (parsedCmd?.commandActor && a) {
        const namedMember = findMember(state, parsedCmd.commandActor);
        if (namedMember && namedMember !== a) {
            const waitsLater = waitingMembers(state).includes(namedMember);
            c.pending = {
                action: parsedCmd.action,
                actor: a.name,
                invalid: true,
                invalidReason:
                    `It's ${a.name}'s turn — ${namedMember.name} ${namedMember.downed ? 'is DOWNED and cannot act' : waitsLater ? 'acts after' : 'already acted this round'}. ` +
                    `Choose ${a.name}'s move instead.`,
            };
            say(events, 'warn', c.pending.invalidReason);
            return;
        }
    }
    if (parsedCmd && parsedCmd.description) {
        parsedCmd.description = stripCommandSpeakerPrefix(parsedCmd.description, a, parsedCmd.team);
    }
    let movedPos = null;
    if (prefixPos) {
        if (
            doPosition(
                state,
                {
                    target: a.name,
                    pos: prefixPos,
                    ...(prefixSpot ? { spot: prefixSpot } : {}),
                    contextText: strippedText,
                },
                events,
            )
        ) {
            movedPos = prefixPos;
        }
    } else if (invalidPos) {
        doPosition(state, { target: a.name, pos: invalidPos }, events);
    } else if (!parsedCmd && !withheldAction(strippedText) && !MALFORMED_BRACKET_CMD_RE.test(strippedText)) {
        const freeMove = detectFreeformMovePos(strippedText);
        const freeCoverProp = freeMove === 'cover' ? R.matchCoverProp(strippedText, c.env) : null;
        if (
            freeMove &&
            ((a.pos ?? 'near') !== freeMove || (freeCoverProp && freeCoverProp !== a.coverProp))
        ) {
            if ((a.pos ?? 'near') === freeMove || canMoveToPosition(state, a, freeMove).ok) {
                if (doPosition(state, { target: a.name, pos: freeMove, contextText: strippedText }, events)) {
                    movedPos = freeMove;
                }
            } else if (!DIRECT_STRIKE_VERB_RE.test(strippedText) && !FREEFORM_SHOOT_RE.test(strippedText)) {
                doPosition(state, { target: a.name, pos: freeMove, contextText: strippedText }, events);
            }
        }
    }
    if (!parsedCmd && MALFORMED_BRACKET_CMD_RE.test(strippedText)) {
        c.pending = { action: 'SKILL', actor: a.name, invalid: true };
        say(events, 'warn', 'Check the command syntax, skill tier, and target.');
        return;
    }
    const p = (c.pending =
        parsedCmd ?? inferFreeformCommand(state, a, strippedText, { movedPos, events }));
    p.freeform = !parsedCmd;
    p.actor = a.name;
    if (p.invalid && p.invalidReason) {
        say(events, 'warn', p.invalidReason);
        return;
    }
    if (!parsedCmd && p.needsIntent && (p.candidates ? state.chatItem : p.offensive ? state.chatTarget : state.chatAction) === 'code') {
        p.invalid = true;
        p.invalidReason = p.candidates ? 'Name one carried item.' : 'Choose a command or clarify the action.';
        say(events, 'warn', p.invalidReason);
        return;
    }
    if (state.contextualCombat && p.action === 'ITEM' && !decision && p.description) {
        // The optional HUD suffix describes the attempt, separate from the stack key.
        const [name, ...how] = p.description.split(' | ');
        const matches = exactMatches(state.inventory, name);
        if (matches.length === 1 && isImprovisedProp(matches[0])) {
            const hint = { action: 'ITEM', description: matches[0].name, target: p.target,
                improvise: true, explicit: Boolean(parsedCmd) };
            c.pending = pendingDecision(a, cleanText(how.join(' | ') || strippedText, 600), index, hint);
            return;
        }
    }
    if (!parsedCmd && !p.withheld) {
        const deferred = deferChatAction(state, a, p, strippedText, index);
        if (deferred) {
            c.pending = deferred;
            return;
        }
    }
    const hadExplicitTarget = Boolean(p.target && String(p.target).trim());
    if (p.target !== undefined) p.target = cleanQueryName(p.target, 40);
    const tier = M.tiers[p.tier];
    const foes = activeEnemies(state);
    if (p.action === 'FIGHT' && hasStatus(a, 'BOUND') && (a.pos ?? 'near') === 'far') {
        p.invalid = true;
        const boundHint = hasStatus(a, 'DISARMED') ? 'SKILL, ITEM, or DEFEND' : 'SHOOT, SKILL, ITEM, or DEFEND';
        say(
            events,
            'warn',
            `${a.name} is BOUND in the backline (FAR) and cannot rush into melee — use ${boundHint}.`,
        );
        return;
    }
    if (p.action === 'SHOOT') {
        const rangedWeapon = ensureEquipment(a).ranged;
        if (!rangedWeapon?.name) {
            p.invalid = true;
            say(events, 'warn', `${a.name} has no ranged weapon equipped (use Party & Inventory or /momentum equip).`);
            return;
        }
        if (hasStatus(a, 'DISARMED')) {
            p.invalid = true;
            say(
                events,
                'warn',
                `${a.name} is DISARMED and cannot use SHOOT until they recover their weapon — use FIGHT, SKILL, ITEM, or DEFEND.`,
            );
            return;
        }
        p.weapon = rangedWeapon.name;
    }
    if (p.action === 'FIGHT' || p.action === 'SHOOT') {
        if (hadExplicitTarget) {
            const matchedFoe = p.target ? findEnemy(c, p.target, { activeOnly: true }) : null;
            if (!matchedFoe) p.invalid = true;
            else p.target = matchedFoe.name;
        }
    }
    if (p.action === 'SURRENDER') {
        if (hasStatus(a, 'SHAMED')) {
            p.invalid = true;
            say(events, 'warn', `${a.name} is SHAMED and cannot demand surrender.`);
            return;
        }
        if (!p.target && foes.length === 1) p.target = foes[0].name;
        const matchedFoe = p.target ? findEnemy(c, p.target, { activeOnly: true }) : null;
        if (c.locked || !matchedFoe || !M.canDemand(matchedFoe)) p.invalid = true;
        else p.target = matchedFoe.name;
    }
    if (p.action === 'TALK') {
        if (p.target) {
            const matchedFoe = findEnemy(c, p.target, { activeOnly: true });
            if (matchedFoe) p.target = matchedFoe.name;
        }
        if (Array.isArray(p.team) && p.team.length) {
            const teamMembers = [a];
            if (p.team.length === 1 && p.team[0] === '*') {
                teamMembers.push(...eligibleTalkPartners(state, a));
                if (teamMembers.length < 2) {
                    p.invalid = true;
                    say(events, 'warn', 'No ready teammates can join a Team TALK/ACT right now.');
                    return;
                }
            } else {
                for (const rawName of p.team) {
                    const member = findMember(state, rawName);
                    if (!member) {
                        p.invalid = true;
                        say(events, 'warn', `Unknown party member "${cleanQueryName(rawName, 40) || '?'}" in Team TALK/ACT.`);
                        return;
                    }
                    if (member === a || teamMembers.includes(member)) continue;
                    if (member.downed) {
                        p.invalid = true;
                        say(events, 'warn', `${member.name} is DOWNED and cannot join a Team TALK/ACT.`);
                        return;
                    }
                    if (c.acted.includes(member.name)) {
                        p.invalid = true;
                        say(events, 'warn', `${member.name} already acted this round and cannot join a Team TALK/ACT.`);
                        return;
                    }
                    teamMembers.push(member);
                }
                if (teamMembers.length < 2) {
                    p.invalid = true;
                    say(events, 'warn', 'Select at least one ready teammate to combine a Team TALK/ACT.');
                    return;
                }
            }
            p.team = teamMembers.map((m) => m.name);
        }
    }
    if (p.action === 'ITEM') {
        const foundItem = p.description ? findItem(state, p.description) : null;
        if (foundItem?.offense) {
            const targets = offensiveTargets(state, foundItem, p.target);
            if (!targets.length) {
                p.invalid = true;
                p.invalidReason = 'Choose an active enemy' + (foundItem.offense === 'area' ? ' or All enemies.' : '.');
                say(events, 'warn', p.invalidReason);
                return;
            }
            p.description = foundItem.name;
            p.target = sameName(p.target, 'All enemies') ? 'All enemies' : targets[0].name;
            p.offensive = true;
        } else if (!foundItem || foundItem.slot || (p.target && !findMember(state, p.target))) {
            p.invalid = true;
            say(
                events,
                'warn',
                foundItem?.slot
                    ? `${foundItem.name} is equipment (use Party & Inventory or /momentum equip).`
                    : !foundItem && p.description
                      ? `There is no "${cleanQueryName(p.description, 40) || '?'}" in the inventory.`
                      : 'Check the item name and recipient.',
            );
            return;
        }
    }
    if (p.action === 'SKILL') {
        if (hasStatus(a, 'SILENCED')) {
            p.invalid = true;
            say(events, 'warn', `${a.name} is SILENCED and cannot use skills.`);
            return;
        }
        if (Array.isArray(p.team) && p.team.length) {
            const teamMembers = [a];
            if (p.team.length === 1 && p.team[0] === '*') {
                teamMembers.push(...eligibleTeamPartners(state, a));
                if (teamMembers.length < 2) {
                    p.invalid = true;
                    say(events, 'warn', 'No ready teammates can join a Team SKILL right now.');
                    return;
                }
            } else {
                for (const rawName of p.team) {
                    const member = findMember(state, rawName);
                    if (!member) {
                        p.invalid = true;
                        say(events, 'warn', `Unknown party member "${cleanQueryName(rawName, 40) || '?'}" in Team SKILL.`);
                        return;
                    }
                    if (member === a || teamMembers.includes(member)) continue;
                    if (member.downed) {
                        p.invalid = true;
                        say(events, 'warn', `${member.name} is DOWNED and cannot join a Team SKILL.`);
                        return;
                    }
                    if (c.acted.includes(member.name)) {
                        p.invalid = true;
                        say(events, 'warn', `${member.name} already acted this round and cannot join a Team SKILL.`);
                        return;
                    }
                    if (hasStatus(member, 'SILENCED')) {
                        p.invalid = true;
                        say(events, 'warn', `${member.name} is SILENCED and cannot join a Team SKILL.`);
                        return;
                    }
                    teamMembers.push(member);
                }
                if (teamMembers.length < 2) {
                    p.invalid = true;
                    say(events, 'warn', 'Select at least one ready teammate to combine a Team SKILL.');
                    return;
                }
            }
            p.team = teamMembers.map((m) => m.name);
            const scope = p.target ? M.skillScope(state, p) : null;
            const hasTarget = Boolean(scope && (scope.enemy || scope.ally || scope.all || scope.party));
            if (!tier || !p.description || !hasTarget) {
                p.invalid = true;
                say(events, 'warn', 'Check the skill tier, target, description and available Momentum.');
                return;
            }
            const shortMember = teamMembers.find((m) => !M.affordable(m, getMemberLv(m, state), tier));
            if (shortMember) {
                p.invalid = true;
                const shortLv = getMemberLv(shortMember, state);
                say(
                    events,
                    'warn',
                    tier.cost >= 100 && shortLv < 3
                        ? `${shortMember.name} must be LV 3+ to use an Ultimate Team SKILL.`
                        : `${shortMember.name} needs ${tier.cost} Momentum for ${tier.name} Team SKILL (${shortMember.momentum}/100).`,
                );
                return;
            }
            p.cost = tier.cost;
            p.payments = teamMembers.map((m) => ({ name: m.name, cost: tier.cost }));
            for (const m of teamMembers) M.change(m, -tier.cost, events, { raw: true });
        } else {
            const scope = p.target ? M.skillScope(state, p) : null;
            const hasTarget = Boolean(scope && (scope.enemy || scope.ally || scope.all || scope.party));
            if (!tier || !p.description || !hasTarget || !M.affordable(a, getMemberLv(a, state), tier)) {
                p.invalid = true;
                say(events, 'warn', 'Check the skill tier, target, description and available Momentum.');
                return;
            }
            p.cost = tier.cost;
            p.payments = [{ name: a.name, cost: tier.cost }];
            M.change(a, -p.cost, events, { raw: true });
        }
    }
    if (state.aiOutcomes) return;
    if (!p.invalid && (p.action === 'FIGHT' || p.action === 'SHOOT' || p.action === 'SKILL')) {
        p.roll = rollInt(makeRng(hashString(index + '|roll|' + c.seed)), 1, 6);
        if (p.action === 'SKILL' && Array.isArray(p.team) && p.team.length >= 2) {
            p.teamRolls = p.team.map((_, idx) =>
                idx === 0 ? p.roll : rollInt(makeRng(hashString(`${index}|troll|${idx}|${c.seed}`)), 1, 6),
            );
        }
    }
    if (state.codeEnemyAdapt !== false && !p.invalid && (p.action === 'FIGHT' || p.action === 'SHOOT')) {
        const priorFights = c.fightStreaks?.[a.name] ?? 0;
        const chance = R.fightStreakAdaptChance(priorFights);
        if (chance > 0) {
            const adaptRng = makeRng(hashString(index + '|adapt|' + c.seed));
            if (adaptRng() < chance) {
                p.adaptRoll = {
                    hit: true,
                    preferGuard: adaptRng() < 0.5,
                    streak: priorFights + 1,
                    chance: Math.round(chance * 100),
                };
                const intended =
                    (p.target ? findEnemy(c, p.target, { activeOnly: true }) : null) ??
                    (foes.length === 1 ? foes[0] : null);
                if (intended) p.adaptation = resolveFightAdaptation(state, intended, p.adaptRoll);
            }
        }
    }
    if (p.action === 'FLEE') {
        const rawRoll = rollInt(makeRng(hashString(index + '|flee|' + c.seed)), 1, 6);
        const fleeBonus = characterStatsActive(state)
            ? R.spdFleeBonus(memberEffectiveStats(state, a).spd, getMemberLv(a, state))
            : 0;
        p.rawRoll = rawRoll;
        p.fleeBonus = fleeBonus;
        p.roll = rawRoll + fleeBonus;
        const minRoll = c.cls === 'MINI-BOSS' ? (R.FLEE_MIN_ROLL.miniBoss ?? 5) : (R.FLEE_MIN_ROLL.normal ?? 4);
        p.success = M.canFlee(c, a) && p.roll >= minRoll;
    }
}

function strike(
    state,
    a,
    e,
    base,
    mult,
    events,
    {
        rng = null,
        procMult = 1,
        fromItem = false,
        fromDefense = false,
        skillText = '',
        tierIndex = 0,
        mode = 'melee',
        isAoE = false,
        teamMembers = null,
    } = {},
) {
    if (!e || e.state !== 'active') return null;
    const team = Array.isArray(teamMembers) && teamMembers.length >= 2 ? teamMembers : null;
    const participants = team ?? [a];
    const actorLabel = team ? team.map((m) => m.name).join(' + ') : a.name;
    const wasGuarded = hasStatus(e, 'GUARDED');
    const { amount, scale, teamMult, adapted, synergy, approach, coverMitigated, breaksCover } = calcSkillStrike(a, e, base, mult, {
        state,
        skillText,
        tierIndex,
        fromDefense,
        mode,
        isAoE,
        teamMembers: team,
    });
    tally(state, 'dealt', amount);
    e.hp = Math.max(0, e.hp - amount);
    if (!e.hp) {
        e.state = 'defeated';
        clearCombatSpot(e);
        clearEngagementWith(state, e.name);
    }
    if (!fromItem && hasStatus(e, 'MARKED')) {
        for (const m of participants) M.change(m, R.MARKED_HIT_MOMENTUM_BONUS, events);
    }
    const detailNotes = [`${base} ${times(scale)}`];
    if (team) detailNotes.push(`TEAM(${team.length}) ${times(teamMult)}`);
    if (coverMitigated) detailNotes.push(`${e.name} COVER ${times(R.SKILL_RANGED_VS_COVER_MULT)}`);
    if (breaksCover) detailNotes.push(`${a.name} breaking COVER ${times(R.SKILL_MELEE_FROM_COVER_MULT)}`);
    if (synergy) detailNotes.push(`${synergy.label} ${times(synergy.mult)}`);
    if (adapted) detailNotes.push(`ADAPTED:${e.adapt.label} ${times(R.ADAPTED_SKILL_MULT)}`);
    say(
        events,
        'good',
        actorLabel + ' dealt ' + amount + ' to ' + e.name + (e.hp ? '' : ' · defeated'),
        detailNotes.join(' · '),
    );
    if (amount > 0) breakHesitantOnHit(e, actorLabel, events);
    if (synergy) {
        if (synergy.consumeStatus && hasStatus(e, synergy.consumeStatus)) {
            useUp(e, synergy.consumeStatus);
        }
        if (e.hp > 0 && synergy.refreshStatus && synergy.refreshTurns > 0) {
            giveStatus(state, e, synergy.refreshStatus, synergy.refreshTurns);
        }
        if (e.hp > 0 && synergy.status) {
            const markFresh =
                waitingMembers(state).length === 0 &&
                ['EXPOSED', 'OFF-BALANCE', 'BOUND', 'MARKED', 'CORRODED', 'DISARMED', 'SHOCKED', 'UNDRESSED', 'OVERSTIMULATED'].includes(
                    synergy.status,
                );
            const { status: synStatus } = applyStatusEffect(state, e, synergy.status, synergy.turns, {
                actor: a,
                markFresh,
            });
            say(
                events,
                'good',
                `SYNERGY · ${synergy.label}! ${e.name} took ${times(synergy.mult)} damage and is ${synStatus} (${synergy.turns} round${synergy.turns > 1 ? 's' : ''})!`,
            );
        } else if (synergy.consumeStatus) {
            say(
                events,
                'good',
                `SYNERGY · ${synergy.label}! ${e.name}'s ${synergy.consumeStatus} shattered for ${times(synergy.mult)} damage!`,
            );
        } else {
            say(
                events,
                'good',
                `SYNERGY · ${synergy.label}! ${actorLabel} exploited the opening on ${e.name} (${times(synergy.mult)} damage)!`,
            );
        }
    }
    if (e.hp > 0) {
        if (wasGuarded) {
            useUp(e, 'GUARDED');
            say(events, 'good', `${e.name}'s GUARDED stance was shattered!`);
        }
        checkBloodiedFury(state, e, events);
        if (rng) {
            for (const m of participants) {
                if (e.hp <= 0) break;
                tryWeaponInflict(state, m, e, rng, events, procMult, {
                    fromDefense,
                    mode: team ? skillAttackMode(m, skillText) : mode,
                });
            }
        }
    }
    return { hit: true, adapted, synergy, approach };
}

function normalizeSkillVerdict(raw) {
    const s = String(raw ?? '').trim();
    if (/^(verdict|clean[|/]partial[|/]fizzle)$/i.test(s)) return 'partial';
    const v = norm(s);
    if (v === 'immune') return 'fizzle';
    return ['clean', 'partial', 'fizzle'].includes(v) ? v : '';
}

function skill(state, data, rng, events) {
    const c = state.combat,
        a = currentActor(state),
        p = c.pending,
        t = M.tiers[p.tier];
    const teamMembers = resolvePendingSkillTeam(state, p, a);
    const isTeam = teamMembers.length >= 2;
    const teamMult = R.teamSkillMultiplier(teamMembers.length);
    const actorLabel = isTeam ? teamMembers.map((m) => m.name).join(' + ') : a.name;
    if (c.fightStreaks) {
        for (const m of teamMembers) delete c.fightStreaks[m.name];
    }
    const rawName = cleanText(data.name, 45);
    const name = (rawName && !/^skill name$/i.test(rawName) ? rawName : '') || cleanText(p.description, 32) || 'Skill';
    const foes = activeEnemies(state);
    if (p.freeform && p.targetFlexible) {
        const rawList = Array.isArray(data.targets) ? data.targets : data.target ? [data.target] : [];
        const cleanedTargets = rawList
            .map((x) => cleanQueryName(x, 40))
            .filter((x) => x && !PLACEHOLDER_TARGET_RE.test(x));
        if (cleanedTargets.length) {
            const effHint = norm(data.effect);
            const wantsAlly = Boolean(p.supportFlexible || ['heal', 'healparty', 'buff'].includes(effHint));
            if (!wantsAlly && cleanedTargets.some((x) => /^all( enemies| foes)?$/i.test(x))) {
                p.target = 'All enemies';
                delete p.multiTargets;
            } else if (wantsAlly && cleanedTargets.some((x) => /^(party|all allies|whole party)$/i.test(x))) {
                p.target = t.party || isTeam ? 'Party' : mostInjuredPartyMember(state, a).name;
                delete p.multiTargets;
            } else if (!wantsAlly) {
                const resolvedFoes = [];
                for (const qt of cleanedTargets) {
                    const hit = findEnemy(c, qt, { activeOnly: true });
                    if (hit && !resolvedFoes.includes(hit)) resolvedFoes.push(hit);
                }
                if (resolvedFoes.length >= 2) {
                    if (resolvedFoes.length === foes.length) {
                        p.target = 'All enemies';
                        delete p.multiTargets;
                    } else {
                        p.target = resolvedFoes[0].name;
                        p.multiTargets = resolvedFoes.map((e) => e.name);
                    }
                } else if (resolvedFoes.length === 1) {
                    p.target = resolvedFoes[0].name;
                    delete p.multiTargets;
                }
            } else {
                const allyHit = cleanedTargets.map((qt) => findMember(state, qt)).find(Boolean);
                if (allyHit) {
                    p.target = allyHit.name;
                    delete p.multiTargets;
                }
            }
        }
    }
    const { enemy, enemies, multi, ally, all, party, persuade, escape } = M.skillScope(state, p);
    if (enemy && !multi && !all) {
        c.lastTargets ??= {};
        for (const m of teamMembers) c.lastTargets[m.name] = enemy.name;
    }
    const isSplit = Boolean(all || multi);
    const allowedBuffs = state.nsfw ? [...R.PARTY_BUFFS, ...R.NSFW_PARTY_BUFFS] : R.PARTY_BUFFS;
    const rawStatusField = cleanText(data.buff ?? data.debuff ?? data.status, 24);
    let effect = norm(data.effect);
    if (!effect || effect === 'effect') {
        const buffProbe = R.normalizeStatusName(rawStatusField, { isEnemy: false, isBuff: true, nsfw: state.nsfw });
        if (data.buff && (ally || (party && isTeam))) effect = 'buff';
        else if ((data.debuff || data.status) && enemy && !multi) effect = 'status';
        else if (buffProbe && (ally || (party && isTeam)) && allowedBuffs.includes(buffProbe))
            effect = 'buff';
        else if (all || multi) effect = 'damageall';
        else if (enemy) effect = 'damage';
        else if (party && (t.party || isTeam)) effect = 'healparty';
        else if (ally) effect = 'heal';
        else if (persuade) effect = 'persuade';
        else if (escape) effect = 'escape';
    }
    const immune = isBoolTrue(data.immune) || norm(data.verdict) === 'immune' || norm(data.reason) === 'immune';
    const v = immune ? 'fizzle' : normalizeSkillVerdict(data.verdict);
    const strength = v === 'clean' ? 1 : v === 'partial' ? 0.5 : 0;
    const turns = Math.ceil((p.tier + 1) * strength);
    const priorRecent = a.recent.slice(0, 2);
    const descNorm = norm(p.description);
    const nameNorm = norm(name);
    const isRepeated = priorRecent.some(
        (prev) => (descNorm && norm(prev.description) === descNorm) || (nameNorm && norm(prev.name) === nameNorm),
    );
    const arenaHook = R.findArenaHook(p.description, c.env);
    const tacticalIntent = R.hasTacticalSkillIntent(p.description);
    const aiCreative = isBoolTrue(data.creative) && tacticalIntent;
    const allowedEnemy = state.nsfw ? [...R.ENEMY_STATUSES, ...R.NSFW_ENEMY_STATUSES] : R.ENEMY_STATUSES;
    const awardCreativeRefund = () => {
        const refund = R.CREATIVE_SKILL_REFUNDS[p.tier] ?? 0;
        if (refund > 0) {
            for (const m of teamMembers) M.change(m, refund, events, { raw: true });
            say(
                events,
                'good',
                `Creative Momentum refund: +${refund} Momentum${isTeam ? ' each' : ''}${arenaHook ? ` (${arenaHook})` : ''}.`,
            );
        }
    };

    const recentTarget = multi ? 'All enemies' : p.target;
    for (const m of teamMembers) {
        m.recent = [
            { name, tier: p.tier, description: p.description, target: recentTarget },
            ...m.recent.filter((x) => x.name !== name),
        ].slice(0, 4);
    }
    say(
        events,
        'info',
        (isTeam ? `[TEAM · ${actorLabel}] ` : '') +
            name +
            ' · ' +
            t.name +
            ' (−' +
            t.cost +
            (isTeam ? ' Momentum each) · ' : ' Momentum) · ') +
            (strength ? v : 'fizzle'),
    );
    for (const m of teamMembers) useTurn(state, m, events);
    if (strength) {
        if (['damage', 'damageall', 'aoe'].includes(effect) && (enemy || all || multi)) {
            const atkMode = skillAttackMode(a, p.description);
            const rolls = isTeam
                ? teamMembers.map((_, idx) => p.teamRolls?.[idx] ?? rollInt(rng, 1, 6))
                : [p?.roll ?? rollInt(rng, 1, 6)];
            const base = calcTeamSkillBase(state, teamMembers, rolls, p.description);
            const explicitRiderRaw = cleanText(data.debuff ?? data.status, 24);
            const explicitRider = explicitRiderRaw
                ? R.normalizeStatusName(explicitRiderRaw, { isEnemy: true, isBuff: false, nsfw: state.nsfw })
                : '';
            const validExplicitRider =
                explicitRider &&
                explicitRider !== 'GUARDED' &&
                allowedEnemy.includes(explicitRider) &&
                (explicitRider !== 'FEAR' || c.cls === 'NORMAL BATTLE') &&
                (aiCreative || Boolean(arenaHook) || tacticalIntent)
                    ? explicitRider
                    : '';
            const inferredRider =
                state.codeAutoStatuses !== false && !validExplicitRider && (aiCreative || Boolean(arenaHook))
                    ? R.inferSkillStatus(`${p.description ?? ''} ${name}`, {
                          isBuff: false,
                          nsfw: state.nsfw,
                          ordinary: c.cls === 'NORMAL BATTLE',
                      })
                    : '';
            const riderStatus = validExplicitRider || inferredRider;

            let anySynergy = false;
            let crossfireBonus = 0;
            let anyUnadapted = false;
            const hitTargets = [];
            const damageTargets = all ? foes : multi ? enemies : [enemy];
            for (const e of damageTargets) {
                const hadAdapt = state.codeEnemyAdapt !== false && isTeam && e.adapt?.active ? e.adapt.label : null;
                const hitInfo = strike(state, a, e, base, (t.damage * strength) / (isSplit ? 2 : 1), events, {
                    rng,
                    procMult: strength * (isSplit ? 0.75 : 1),
                    skillText: p.description,
                    tierIndex: p.tier,
                    mode: atkMode,
                    isAoE: isSplit,
                    teamMembers: isTeam ? teamMembers : null,
                });
                if (!hitInfo?.hit) continue;
                hitTargets.push(e);
                if (!hitInfo.adapted) anyUnadapted = true;
                if (hadAdapt && e.hp > 0 && e.adapt) {
                    e.adapt.active = false;
                    e.adapt.hits = 0;
                    say(events, 'good', `${actorLabel}'s Team SKILL overwhelmed ${e.name}'s ${hadAdapt} adaptation!`);
                }
                if (hitInfo.synergy) {
                    anySynergy = true;
                    if (hitInfo.synergy.bonusMomentum > crossfireBonus) crossfireBonus = hitInfo.synergy.bonusMomentum;
                }
                if (
                    e.hp > 0 &&
                    !hitInfo.adapted &&
                    !hitInfo.synergy?.status &&
                    !isRepeated &&
                    riderStatus &&
                    allowedEnemy.includes(riderStatus) &&
                    riderStatus !== 'GUARDED' &&
                    (riderStatus !== 'FEAR' || c.cls === 'NORMAL BATTLE')
                ) {
                    const riderTurns = ['STUNNED', 'FEAR'].includes(riderStatus)
                        ? 1
                        : Math.min(R.MAX_STATUS_TURNS, (v === 'clean' && p.tier >= 1 ? 2 : 1) + (isTeam ? 1 : 0));
                    const markFresh =
                        [
                            'EXPOSED',
                            'OFF-BALANCE',
                            'BOUND',
                            'MARKED',
                            'CORRODED',
                            'DISARMED',
                            'SHOCKED',
                            'UNDRESSED',
                            'OVERSTIMULATED',
                        ].includes(riderStatus) && waitingMembers(state).length === 0;
                    const { status: appliedRider, escalatedFrom } = applyStatusEffect(state, e, riderStatus, riderTurns, {
                        actor: a,
                        markFresh,
                    });
                    say(
                        events,
                        'good',
                        escalatedFrom
                            ? `Creative tactic! ${e.name}: ${escalatedFrom} escalated to ${appliedRider} (${riderTurns} round${riderTurns > 1 ? 's' : ''}).`
                            : `Creative tactic! ${e.name} is ${appliedRider} (${riderTurns} round${riderTurns > 1 ? 's' : ''}).`,
                    );
                }
                if (e.hp > 0 && !isTeam && hitInfo.approach) {
                    advanceEnemySkillAdaptation(state, a, e, hitInfo.approach, events);
                }
            }
            for (const m of teamMembers) {
                const mMode = skillAttackMode(m, p.description);
                const mPinned = hasStatus(m, 'BOUND') || hasStatus(m, 'SUPPRESSED') || hasStatus(m, 'MOUNTED');
                if (mMode === 'melee' && !isSplit && !mPinned) {
                    if ((m.pos ?? 'near') !== 'near') m.pos = 'near';
                    delete m.coverProp;
                    if (enemy && enemy.hp > 0 && enemy.state === 'active') {
                        setEngagementSpot(m, enemy.name, 'clashing with');
                    } else if (m.spot && /^(?:behind|under|inside|beneath)\b/i.test(m.spot)) {
                        clearCombatSpot(m);
                    }
                }
            }
            const anyMeleeParticipant = teamMembers.some((m) => skillAttackMode(m, p.description) === 'melee');
            for (const e of hitTargets) {
                if (e.hp <= 0) continue;
                const ePos = e.pos ?? 'near';
                if (ePos === 'cover' && (anyMeleeParticipant || isTeam || isSplit || arenaHook)) {
                    e.pos = 'near';
                    if (!isSplit && anyMeleeParticipant) setEngagementSpot(e, a.name, 'clashing with');
                    else clearCombatSpot(e);
                    say(events, 'good', `${e.name} was flushed out of COVER!`);
                } else if (ePos === 'far' && anyMeleeParticipant && !isSplit) {
                    e.pos = 'near';
                    setEngagementSpot(e, a.name, 'clashing with');
                    say(events, 'good', `${e.name} was pulled into close range (NEAR)!`);
                }
            }
            for (const m of teamMembers) {
                if (hasStatus(m, 'CONCEALED')) useUp(m, 'CONCEALED');
                const mMode = isTeam ? skillAttackMode(m, p.description) : atkMode;
                if (mMode === 'ranged' && hasStatus(m, 'OVERWATCH')) useUp(m, 'OVERWATCH');
            }
            if (crossfireBonus > 0) {
                for (const m of teamMembers) M.change(m, crossfireBonus, events, { raw: true });
            }
            if (v === 'clean' && !isRepeated && anyUnadapted && (aiCreative || Boolean(arenaHook) || anySynergy)) {
                awardCreativeRefund();
            }
            return;
        }
        if (['heal', 'healparty'].includes(effect) && (ally || (party && (t.party || isTeam)))) {
            const partyShare = t.party || (isTeam ? R.TEAM_QUICK_PARTY_HEAL : 0);
            for (const m of party ? state.party : [ally]) {
                const share = (party ? partyShare : t.heal) * teamMult;
                const amount = Math.min(m.maxHp - m.hp, Math.round(m.maxHp * share * strength));
                m.hp += amount;
                m.downed = m.hp === 0;
                tally(state, 'healed', amount);
                say(events, 'good', m.name + ' recovered ' + amount + ' HP.');
            }
            if (v === 'clean' && !isRepeated && (aiCreative || Boolean(arenaHook))) awardCreativeRefund();
            return;
        }
        const isBuff = effect === 'buff';
        const partyBuff = Boolean(isBuff && party && isTeam);
        const target = isBuff ? ally : enemy;
        let rawStatus = rawStatusField
            ? R.normalizeStatusName(rawStatusField, { isEnemy: !isBuff, isBuff, nsfw: state.nsfw })
            : '';
        if (state.codeAutoStatuses !== false && !rawStatus && !rawStatusField && (isBuff || effect === 'debuff' || effect === 'status')) {
            rawStatus = R.inferSkillStatus(`${name} ${p.description ?? ''}`, {
                isBuff,
                nsfw: state.nsfw,
                ordinary: c.cls === 'NORMAL BATTLE',
            });
        }
        const valid =
            isBuff
                ? allowedBuffs.includes(rawStatus)
                : (effect === 'debuff' || effect === 'status') &&
                  allowedEnemy.includes(rawStatus) &&
                  (rawStatus !== 'FEAR' || c.cls === 'NORMAL BATTLE');
        if (partyBuff && valid) {
            const effTurns = Math.min(R.MAX_STATUS_TURNS, turns);
            for (const m of state.party.filter((member) => !member.downed)) {
                const markFresh =
                    ['EMPOWERED', 'INSPIRED', 'SURGING', 'CONCEALED', 'OVERWATCH', 'WARDED', 'ALLURING'].includes(
                        rawStatus,
                    ) && c.acted.includes(m.name);
                const { status, escalatedFrom } = applyStatusEffect(state, m, rawStatus, effTurns, {
                    actor: a,
                    markFresh,
                });
                say(
                    events,
                    'good',
                    escalatedFrom
                        ? `${m.name} · ${escalatedFrom} escalated to ${status} for ${effTurns} round(s)`
                        : `${m.name} · ${status} for ${effTurns} round(s)`,
                );
            }
            if (v === 'clean' && !isRepeated && (aiCreative || Boolean(arenaHook))) awardCreativeRefund();
            return;
        }
        if (target && valid) {
            const approach = !isBuff ? R.classifySkillApproach(p.description) : null;
            const adapted = state.codeEnemyAdapt !== false && !isTeam && Boolean(approach && target.adapt?.active && target.adapt.key === approach.key);
            const bonusTurn = isTeam && !['STUNNED', 'FEAR'].includes(rawStatus) ? 1 : 0;
            const effTurns = adapted ? 1 : Math.min(R.MAX_STATUS_TURNS, turns + bonusTurn);
            // Offensive effects tick after the beneficiary's next opportunity to use them.
            const markFresh =
                (['EMPOWERED', 'INSPIRED', 'SURGING', 'CONCEALED', 'OVERWATCH', 'WARDED', 'ALLURING'].includes(
                    rawStatus,
                ) &&
                    (target === a || c.acted.includes(target.name))) ||
                ([
                    'EXPOSED',
                    'OFF-BALANCE',
                    'BOUND',
                    'MARKED',
                    'CORRODED',
                    'DISARMED',
                    'SHOCKED',
                    'UNDRESSED',
                    'OVERSTIMULATED',
                ].includes(rawStatus) &&
                    waitingMembers(state).length === 0);
            const { status, escalatedFrom } = applyStatusEffect(state, target, rawStatus, effTurns, {
                actor: a,
                markFresh,
            });
            say(
                events,
                'good',
                escalatedFrom
                    ? `${target.name} · ${escalatedFrom} escalated to ${status} for ${effTurns} round(s)`
                    : `${target.name} · ${status} for ${effTurns} round(s)`,
            );
            if (state.codeEnemyAdapt !== false && !isBuff && isTeam && target.adapt?.active) {
                const brokenLabel = target.adapt.label;
                target.adapt.active = false;
                target.adapt.hits = 0;
                say(events, 'good', `${actorLabel}'s Team SKILL overwhelmed ${target.name}'s ${brokenLabel} adaptation!`);
            } else if (!isBuff && approach) {
                advanceEnemySkillAdaptation(state, a, target, approach, events);
            }
            if (v === 'clean' && !isRepeated && !adapted && (aiCreative || Boolean(arenaHook))) awardCreativeRefund();
            return;
        }
        if (['persuade', 'intimidate', 'persuadeorintimidate'].includes(effect) && persuade) {
            const beforeRes = enemy.resolve ?? 0;
            const alluringBoost = teamMembers.some((m) => hasStatus(m, 'ALLURING'));
            if (p.tier === 2 && strength === 1) {
                enemy.state = 'yielded';
                clearCombatSpot(enemy);
                clearEngagementWith(state, enemy.name);
            } else {
                if (enemy.line > 0 || M.ordinary(c.cls)) {
                    const lineMult =
                        alluringBoost ||
                        hasStatus(enemy, 'TEASED') ||
                        hasStatus(enemy, 'OVERSTIMULATED') ||
                        hasStatus(enemy, 'DISARMED') ||
                        hasStatus(enemy, 'SMITTEN')
                            ? 1.5
                            : 1;
                    const gain = Math.round(t.line * teamMult * strength * lineMult);
                    enemy.line = Math.min(100, enemy.line + gain);
                }
                if (R.canBuildResolve(c, enemy)) {
                    const socialBoost =
                        alluringBoost ||
                        hasStatus(enemy, 'TEASED') ||
                        hasStatus(enemy, 'OVERSTIMULATED') ||
                        hasStatus(enemy, 'SMITTEN') ||
                        hasStatus(enemy, 'DISARMED') ||
                        hasStatus(enemy, 'CHARMED') ||
                        hasStatus(enemy, 'FLUSTERED') ||
                        hasStatus(enemy, 'LUST-DRUNK') ||
                        hasStatus(enemy, 'ENTHRALLED')
                            ? 1.5
                            : 1;
                    const resGain = Math.round((t.resolve ?? t.line) * teamMult * strength * socialBoost);
                    enemy.resolve = clamp(beforeRes + resGain, 0, 100);
                }
            }
            const lineBit = enemy.line > 0 ? ` · surrender line ${enemy.line}%` : '';
            const resBit = R.canBuildResolve(c, enemy) ? ` · Resolve ${enemy.resolve ?? 0}%` : '';
            say(
                events,
                'good',
                enemy.name + (enemy.state === 'yielded' ? ' yielded.' : `${lineBit}${resBit}`),
            );
            if (enemy.state === 'active' && (enemy.resolve ?? 0) >= 100 && beforeRes < 100) {
                say(events, 'good', `${enemy.name}'s resolve broke (100%) — DEMAND SURRENDER unlocked!`);
            }
            if (v === 'clean' && !isRepeated && (aiCreative || Boolean(arenaHook))) awardCreativeRefund();
            return;
        }
        if (effect === 'escape' && escape && strength === 1) {
            endCombat(state, 'escape', rng, events);
            return;
        }
    }
    if (immune) {
        say(
            events,
            'warn',
            isTeam
                ? 'Team skill negated — target is immune (no Momentum refunded).'
                : 'Skill negated — target is immune (no Momentum refunded).',
        );
        return;
    }
    say(
        events,
        'warn',
        isTeam ? 'Team skill fizzled. Half the cost returned to each participant.' : 'Skill fizzled. Half the cost returned.',
    );
    refundPendingSkill(state, p, events, { fraction: 0.5 });
}
function guard(state, data, rng, events) {
    const actor = currentActor(state);
    actor.guard = true;
    M.change(actor, R.GUARD_MOMENTUM_GAIN, events);
    useTurn(state, actor, events);
}
function flee(state, data, rng, events) {
    const p = state.combat.pending;
    const bonusNote = p.fleeBonus ? ` (${p.rawRoll}${p.fleeBonus > 0 ? '+' : ''}${p.fleeBonus} SPD)` : '';
    say(events, 'info', 'FLEE · rolled ' + p.roll + bonusNote + (p.success ? ' · success' : ' · failed'));
    if (p.success) endCombat(state, 'escape', rng, events);
    else useTurn(state, currentActor(state), events);
}
function doYield(state, data, rng, events) {
    const actor = currentActor(state) ?? state.party[0];
    const v = norm(data?.verdict);
    const refused = ['refused', 'refuse', 'refuses', 'rejected', 'reject', 'denied', 'deny', 'ignored', 'ignore', 'attacks', 'attack'].includes(v);
    if (refused) {
        say(events, 'bad', `${actor.name}'s surrender was refused!`);
        useTurn(state, actor, events);
        return;
    }
    say(events, 'warn', `${actor.name} surrendered.`);
    endCombat(state, 'surrender', rng, events);
}
const ENEMY_FLEE_VERDICTS = new Set([
    'fled',
    'flees',
    'flee',
    'escaped',
    'escapes',
    'escape',
    'retreated',
    'retreats',
    'retreat',
    'routed',
]);
const isEnemyFleeVerdict = (v) => ENEMY_FLEE_VERDICTS.has(norm(v));

function fleeEnemy(state, enemy, events) {
    if (!state.combat || !enemy || enemy.state !== 'active' || state.combat.locked) return false;
    enemy.state = 'fled';
    clearCombatSpot(enemy);
    clearEngagementWith(state, enemy.name);
    state.combat.attacks = state.combat.attacks.filter((a) => identityKey(a.attacker) !== identityKey(enemy.name));
    useUp(enemy, 'HESITANT');
    say(events, 'info', `${enemy.name} fled!`);
    return true;
}

function demand(state, data, rng, events) {
    const foes = activeEnemies(state);
    const p = state.combat.pending;
    let enemy = null;
    if (p?.freeform && p?.targetFlexible && (data.enemy || data.target)) {
        const aiPick = findEnemy(state.combat, data.enemy ?? data.target, { activeOnly: true });
        if (aiPick && M.canDemand(aiPick)) enemy = aiPick;
    }
    if (!enemy) {
        const targetName = p?.target;
        enemy =
            (targetName ? findEnemy(state.combat, targetName, { activeOnly: true }) : null) ??
            (foes.length === 1 ? foes[0] : null);
    }
    if (!enemy || !M.canDemand(enemy) || state.combat.locked) return;
    if (isEnemyFleeVerdict(data.verdict) || (norm(data.verdict) === 'yields' && (isBoolTrue(data.fled) || isBoolTrue(data.escaped)))) {
        fleeEnemy(state, enemy, events);
        useTurn(state, currentActor(state), events);
        return;
    }
    if (norm(data.verdict) === 'yields') {
        enemy.state = 'yielded';
        clearCombatSpot(enemy);
        clearEngagementWith(state, enemy.name);
    }
    say(events, 'info', enemy.name + (enemy.state === 'yielded' ? ' yielded.' : ' refused.'));
    useTurn(state, currentActor(state), events);
}

function findMatchingItem(list, name, { allowShorthand = true } = {}) {
    const key = norm(name);
    const exact = exactMatches(list, name);
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    if (!key || !allowShorthand) return null;
    // Never recover a different serial number or dosage by dropping separators.
    if (/\p{N}/u.test(textOf(name))) return null;
    const aliases = list.filter((item) => norm(item.name) === key);
    if (aliases.length) return aliases.length === 1 ? aliases[0] : null;
    const qWords = wordKeys(name);
    if (qWords.length) {
        const wordHits = list.filter((item) => {
            const iWords = wordKeys(item.name);
            return iWords.length > 0 && qWords.every((w) => iWords.includes(w));
        });
        if (wordHits.length === 1) return wordHits[0];
    }
    if (NO_SPACES.test(textOf(name))) {
        const cjkHits = list.filter((item) => {
            const n = norm(item.name);
            return Boolean(n && n.includes(key));
        });
        if (cjkHits.length === 1) return cjkHits[0];
    }
    return null;
}

function findItem(state, name, options) {
    return findMatchingItem(
        state.inventory.filter((item) => item.qty > 0),
        name,
        options,
    );
}

export function isImprovisedProp(item) {
    return Boolean(item?.qty > 0 && !item.slot && !item.offense && !item.heal && !item.cure && !item.status);
}

function mentionsProp(text, name) {
    if (NO_SPACES.test(name)) return identityKey(text).includes(identityKey(name));
    const literal = escapeRe(identityKey(name));
    return literal && new RegExp('(?:^|[^\\p{L}\\p{N}])' + literal + '(?=$|[^\\p{L}\\p{N}])', 'u').test(identityKey(text));
}

function normalizeItemVerdict(raw) {
    const verdict = norm(raw);
    if (verdict === 'immune') return 'miss';
    return ['hit', 'glancing', 'miss'].includes(verdict) ? verdict : '';
}

// A name inside a combatant or an arena detail is not the object of a
// player's action. Preserve explicit use even with a namesake in the scene.
function intendsPropUse(state, attempt, name) {
    if (!mentionsProp(attempt, name)) return false;
    let text = identityKey(attempt);
    const key = identityKey(name);
    for (const entry of [...activeEnemies(state), ...state.party]) {
        const label = identityKey(entry.name);
        if (label !== key && label.includes(key)) text = text.replaceAll(label, ' ');
    }
    if (!mentionsProp(text, name)) return false;
    const literal = escapeRe(key);
    if (activeEnemies(state).some(e => sameName(e.name, name)) && DIRECT_STRIKE_VERB_RE.test(text) &&
        !new RegExp('\\b(?:with|using|my|our)\\s+' + literal, 'iu').test(text)) return false;
    if (new RegExp('(?:^|\\b)(?:use|using|with|throw|toss|swing|hurl|hold up|angle|aim|raise|flash|smash|drop|break|scatter|deploy|reflect|shine|brandish|activate|show|open|pour|light|wave|push|pull|fire|launch|smear|spray)\\s+(?:(?:my|our|the|a|an)\\s+)?' +
        literal + '(?![\\p{L}\\p{N}])', 'iu').test(text)) return true;
    if (new RegExp(literal + '(?:で|を使|を投|を振|をかざ|로|으로)', 'u').test(text)) return true;
    if (activeEnemies(state).some(e => sameName(e.name, name)) || DIRECT_STRIKE_VERB_RE.test(text)) return false;
    return new RegExp('\\b(?:my|our)\\s+' + literal + '(?![\\p{L}\\p{N}])', 'iu').test(text);
}

// Validate one bounded effect before accepting any other events. Improvising
// never permanently changes the item's registered properties.
function improvisedUse(state, hint, data) {
    const items = exactMatches(state.inventory, hint.description);
    const verdict = normalizeItemVerdict(data?.verdict);
    if (items.length !== 1 || !isImprovisedProp(items[0]) || !sameName(data?.item ?? data?.name, hint.description) ||
        (data.actor != null && !sameName(data.actor, currentActor(state)?.name)) ||
        typeof data.target !== 'string' || data.targets != null || data.team != null ||
        (hint.target && !sameName(data.target, hint.target)) ||
        (data.consume != null && typeof data.consume !== 'boolean') || !verdict) return null;
    const effect = norm(data.effect);
    if (!['damage', 'status', 'buff', 'utility'].includes(effect)) return null;
    const ally = effect === 'buff';
    const pool = ally ? R.PARTY_BUFFS : R.ENEMY_STATUSES;
    const extra = ally ? R.NSFW_PARTY_BUFFS : R.NSFW_ENEMY_STATUSES;
    let status = data.status;
    if (ally || effect === 'status') {
        status = typeof status === 'string' ? status.trim().toUpperCase().replace(/\s+/g, '-') : '';
        if (!status || (!pool.includes(status) && !(state.nsfw && extra.includes(status)))) return null;
        if (status === 'FEAR' && state.combat.cls !== 'NORMAL BATTLE') return null;
    } else if (status != null) return null;
    const targets = exactMatches(ally ? state.party.filter(m => !m.downed) :
        effect === 'utility' ? [...activeEnemies(state), ...state.party] : activeEnemies(state), data.target);
    if (targets.length !== 1) return null;
    return { effect, status, verdict, target: targets[0].name,
        consume: Boolean(items[0].consumable || data.consume === true) };
}

function resolveProp(state, actor, item, use, events) {
    const { target, effect, status, verdict, consume } = use;
    say(events, 'info', actor.name + ' used ' + item.name + ' → ' + target + ' (' + verdict + ').');
    if (verdict !== 'miss') {
        if (effect === 'damage') {
            const foe = exactMatches(activeEnemies(state), target)[0];
            const power = R.ITEM_BASE_POWER + memberFightPower(state, actor);
            strike(state, actor, foe, power, verdict === 'glancing' ? 0.5 : 1, events, { fromItem: true });
            useUp(actor, 'CONCEALED');
        } else if (status) {
            doStatus(state, { actor: actor.name, target, targetSide: effect === 'buff' ? 'party' : 'enemy',
                status, turns: verdict === 'glancing' ? 1 : 2 }, events);
        }
    }
    if (consume && --item.qty === 0) state.inventory = state.inventory.filter(it => it !== item);
    tally(state, 'items');
    useTurn(state, actor, events);
}

function offensiveTargets(state, item, target) {
    if (state.combat?.phase !== 'player' || !item?.offense || !item.qty || item.slot || !target) return [];
    const foes = activeEnemies(state);
    if (sameName(target, 'All enemies')) return item.offense === 'area' ? foes : [];
    const hits = exactMatches(foes, target);
    return hits.length === 1 ? hits : [];
}

// Resolve only the stored effect. Share cover, resistances, combos, kill
// credit and escalation with strikes, without weapon procs or skill costs.
function useOffensiveItem(state, actor, item, target, events, verdict = 'hit', consumeTurn = true, immune = false) {
    const targets = offensiveTargets(state, item, target);
    if (!targets.length || !actor || actor !== currentActor(state)) return;
    const status = itemStatus(item, state.codeAutoStatuses !== false);
    const area = targets.length > 1;
    const scale = (area ? R.ITEM_AREA_MULT : 1) * (verdict === 'glancing' ? 0.5 : 1);
    const base = R.ITEM_BASE_POWER + memberFightPower(state, actor);
    const cue = [({ BURNING: 'fire', CHILLED: 'ice', SHOCKED: 'shock' })[status], item.name].join(' ');
    say(events, 'good', actor.name + ' used ' + item.name + ' → ' + target + '.');
    if (immune) say(events, 'warn', target + ' is immune to ' + item.name + '!');
    else if (verdict === 'miss') say(events, 'info', item.name + ' missed.');
    for (const foe of immune || verdict === 'miss' ? [] : targets) {
        const hit = item.damage === false ? null : strike(state, actor, foe, base, scale, events, {
            fromItem: true, mode: 'ranged', isAoE: area, skillText: cue,
        });
        if (status && foe.hp > 0 && hit?.synergy?.status !== status) {
            // Debuffs used during this enemy phase expire at the round boundary.
            // Keep an opening for the next attacker if this is the last party turn.
            const markFresh = waitingMembers(state).length === 1 &&
                ['EXPOSED', 'OFF-BALANCE', 'MARKED', 'CORRODED', 'SHOCKED'].includes(status);
            doStatus(state, { actor: actor.name, target: foe.name, targetSide: 'enemy', status, turns: 1 }, events, { markFresh });
        }
    }
    if (item.damage !== false) {
        useUp(actor, 'OVERWATCH');
        useUp(actor, 'CONCEALED');
    }
    item.qty -= 1;
    if (!item.qty) state.inventory = state.inventory.filter(entry => entry !== item);
    tally(state, 'items');
    if (consumeTurn) useTurn(state, actor, events);
}

// Forecast from the same resolver, including stuns and lethal area hits.
// No inventory, status or turn changes reach the live state.
export function previewOffensiveItem(state) {
    const p = state.combat?.pending;
    if (state.contextualCombat || !p?.offensive || p.invalid || p.needsIntent) return null;
    const item = findItem(state, p.description);
    if (!item || !currentActor(state)) return null;
    const copy = { ...state, ...structuredClone({ party: state.party, combat: state.combat, inventory: [item] }) };
    const events = [];
    useOffensiveItem(copy, currentActor(copy), copy.inventory[0], p.target, events);
    return { state: copy, foes: activeEnemies(copy), summary: events.map(e => e.text).join(' ') };
}

function doItem(state, data, events) {
    const inCombat = Boolean(state.combat);
    if (inCombat && !['player', 'defense'].includes(state.combat.phase)) {
        say(events, 'warn', "ITEM came during the enemies' turn and was ignored.");
        return;
    }
    const actor = inCombat ? resolveActor(state, data, events) : state.party[0];
    if (!actor) return;
    const item = findItem(state, data.item ?? data.name);
    const prop = state.combat?.pending?.propUse;
    if (prop && isImprovisedProp(item)) return resolveProp(state, actor, item, prop, events);
    const itemImmune = isBoolTrue(data.immune) || norm(data.verdict) === 'immune';
    if (item?.offense) return useOffensiveItem(state, actor, item, data.target, events, state.contextualCombat ? data.verdict : 'hit', true, itemImmune);
    if (!item) {
        say(events, 'warn', `There is no "${cleanQueryName(data.item ?? data.name, 40) || '?'}" in the inventory.`);
    } else {
        const targetQuery = cleanQueryName(data.target, 40);
        const target = targetQuery ? findMember(state, targetQuery) : actor;
        if (!target) {
            say(events, 'warn', `ITEM: unknown target "${targetQuery || '?'}".`);
        } else {
            const parts = [];
            if (item.heal > 0) {
                const before = target.hp;
                target.hp = Math.min(target.maxHp, target.hp + item.heal);
                if (target.downed && target.hp > 0) {
                    target.downed = false;
                    parts.push(`${target.name} is back up`);
                }
                if (hasStatus(target, 'BLEEDING')) {
                    useUp(target, 'BLEEDING');
                    parts.push('bleeding stopped');
                }
                tally(state, 'healed', target.hp - before);
                parts.push(`${target.name} recovered ${target.hp - before} HP (${target.hp}/${target.maxHp})`);
            }
            if (item.cure) {
                [...R.PARTY_DEBUFFS, ...R.NSFW_PARTY_DEBUFFS].forEach((status) => useUp(target, status));
                delete target.wounded;
                delete target.wasDowned;
                parts.push('statuses cured');
            }
            const allowedItemBuffs = state.nsfw ? [...R.PARTY_BUFFS, ...R.NSFW_PARTY_BUFFS] : R.PARTY_BUFFS;
            if (item.status && allowedItemBuffs.includes(item.status)) {
                giveStatus(state, target, item.status, 1);
                parts.push(`${target.name} is ${item.status}`);
            }
            if (item.consumable) item.qty -= 1;
            tally(state, 'items');
            say(events, 'good', `${actor.name} used ${item.name}${parts.length ? `: ${parts.join(', ')}` : ''}.`);
            state.inventory = state.inventory.filter((entry) => entry.qty > 0);
        }
    }
    if (inCombat && state.combat.phase === 'player') useTurn(state, actor, events);
}

function doSkip(state, data, events) {
    if (!canTakeTurn(state, 'SKIP', events)) return;
    const actor = resolveActor(state, data, events);
    if (!actor) return;
    say(events, 'info', data?.talk ? `${actor.name} spoke.` : `${actor.name} waited.`);
    useTurn(state, actor, events);
}

function resolveCap(cls, verdict, teamSize) {
    const cap = R.RESOLVE_CAPS[cls]?.[verdict];
    if (cap === null || cap === undefined) return null;
    return teamSize >= 2 ? Math.min(100, Math.round(cap * R.teamResolveCapMultiplier(teamSize))) : cap;
}

function resolveStatusBonus(actor, target, team, isTeam) {
    let other = 1;
    if (hasStatus(actor, 'RATTLED') || hasStatus(actor, 'SHAMED') || hasStatus(actor, 'SUBMISSIVE')) other *= 0.75;
    if (team.some((m) => hasStatus(m, 'ALLURING'))) other *= 1.5;
    if (hasStatus(target, 'SMITTEN')) {
        other *= target.smittenBy && team.some((m) => m.name === target.smittenBy) ? 1.75 : 1.5;
    } else if (
        hasStatus(target, 'FLUSTERED') ||
        hasStatus(target, 'CHARMED') ||
        hasStatus(target, 'DISARMED') ||
        hasStatus(target, 'TEASED') ||
        hasStatus(target, 'OVERSTIMULATED') ||
        hasStatus(target, 'LUST-DRUNK') ||
        hasStatus(target, 'ENTHRALLED')
    ) {
        other *= 1.5;
    }
    if (
        hasStatus(target, 'TIRED') ||
        hasStatus(target, 'WEAKENED') ||
        hasStatus(target, 'OFF-BALANCE') ||
        hasStatus(target, 'DISTRACTED') ||
        hasStatus(target, 'CONFUSED') ||
        hasStatus(target, 'HESITANT')
    ) {
        other *= 1.25;
    }
    if (hasStatus(target, 'GUARDED')) other *= isTeam ? R.TEAM_SKILL_GUARDED_MULT : 0.5;
    const limit = (value) => Math.min(value, R.MAX_RESOLVE_STATUS_BONUS);
    const inspired = team.some((m) => hasStatus(m, 'INSPIRED'));
    return { without: limit(other), with: limit(other * (inspired ? 1.5 : 1)), inspired };
}

function resolveStatusNames(actor, target, isTeam, usedInspired, team = [actor]) {
    const smittenDirect =
        hasStatus(target, 'SMITTEN') && target.smittenBy && team.some((m) => m.name === target.smittenBy);
    const socialHit = hasStatus(target, 'SMITTEN')
        ? null
        : ['FLUSTERED', 'CHARMED', 'DISARMED', 'TEASED', 'OVERSTIMULATED', 'LUST-DRUNK', 'ENTHRALLED'].find((s) =>
              hasStatus(target, s),
          );
    const softHit = ['TIRED', 'WEAKENED', 'OFF-BALANCE', 'DISTRACTED', 'CONFUSED', 'HESITANT'].find((s) =>
        hasStatus(target, s),
    );
    const speakerDebuff = ['RATTLED', 'SHAMED', 'SUBMISSIVE'].find((s) => hasStatus(actor, s));
    const hasAlluring = team.some((m) => hasStatus(m, 'ALLURING'));
    const names = [
        speakerDebuff && `${speakerDebuff} ×0.75`,
        hasAlluring && 'ALLURING ×1.5',
        hasStatus(target, 'SMITTEN') && `SMITTEN ×${smittenDirect ? '1.75' : '1.5'}`,
        socialHit && `${socialHit} ×1.5`,
        softHit && `${softHit} ×1.25`,
        hasStatus(target, 'GUARDED') && `GUARDED ${times(isTeam ? R.TEAM_SKILL_GUARDED_MULT : 0.5)}`,
        usedInspired && 'INSPIRED ×1.5',
    ].filter(Boolean);
    return names.length ? ` (${names.join(', ')}; at most ×${R.MAX_RESOLVE_STATUS_BONUS})` : '';
}

function resolvePendingTalkTeam(state, p, actor, data, events) {
    const combat = state.combat;
    if (p?.action === 'TALK' && Array.isArray(p.team) && p.team.length >= 2) {
        const resolved = [];
        for (const name of p.team) {
            const m = findMember(state, name);
            if (m && !m.downed && !combat.acted.includes(m.name) && !resolved.includes(m)) resolved.push(m);
        }
        if (resolved.length >= 2) return resolved.includes(actor) ? resolved : [actor, ...resolved];
    }
    if ((!p || p.freeform) && Array.isArray(data?.team) && data.team.length >= 2) {
        const members = data.team.map((n) => findMember(state, n));
        const unique = [...new Set(members.filter(Boolean))];
        const problem = members.some((m) => !m)
            ? 'an unknown member'
            : unique.some((m) => m.downed)
              ? 'a DOWNED member'
              : unique.some((m) => combat.acted.includes(m.name))
                ? 'someone who already acted'
                : null;
        if (problem || unique.length < 2) {
            say(
                events,
                'warn',
                `Team TALK/ACT needs every member ready (it included ${problem ?? 'only one member'}); counted as ${actor.name}'s solo TALK/ACT.`,
            );
        } else {
            return unique.includes(actor) ? unique : [actor, ...unique];
        }
    }
    return [actor];
}

export const CHECK_ACT_RE = /^(?:(?:i|we)\s+)?(?:check|inspect|examine|appraise|observe|study|size\s+up|assess|scan)\b/i;

function doTalk(state, data, rng, events) {
    if (!canTakeTurn(state, 'TALK', events)) return;
    const actor = resolveActor(state, data, events);
    if (!actor) return;
    const combat = state.combat;
    const p = combat?.pending;
    const team = resolvePendingTalkTeam(state, p, actor, data, events);
    const isTeam = team.length >= 2;
    const whoLabel = isTeam ? team.map((m) => m.name).join(' + ') : actor.name;

    const lockedTarget = p?.action === 'TALK' && !p.freeform && p.target ? p.target : '';
    const rawWho = cleanQueryName(lockedTarget || data?.target || p?.target, 40);
    const who = PLACEHOLDER_TARGET_RE.test(rawWho) ? '' : rawWho;
    const rawActText = cleanText(data?.act ?? data?.action ?? p?.description, 80);
    const explicitVerdict = data?.verdict !== undefined ? R.normalizeResolveVerdict(data.verdict, null) : null;
    const hasActTagPayload = explicitVerdict !== null || Boolean(data?.act ?? data?.action);
    const wantsResolveEval = hasActTagPayload || Boolean(data?.forgivingFallback);

    const active = activeEnemies(state);
    const targetEnemy = who
        ? findEnemy(combat, who, { activeOnly: true })
        : wantsResolveEval && active.length === 1
          ? active[0]
          : null;

    if (!combat.locked && (isEnemyFleeVerdict(data?.verdict) || isBoolTrue(data?.fled) || isBoolTrue(data?.escaped))) {
        const fledTargets = [];
        const addFoe = (f) => {
            if (f && !fledTargets.includes(f)) fledTargets.push(f);
        };
        if (Array.isArray(data?.targets) && data.targets.length) {
            for (const rawT of data.targets) {
                const q = cleanQueryName(rawT, 40);
                if (/^(?:all(?:\s+(?:enemies|foes))?)$/i.test(q)) {
                    for (const f of active) addFoe(f);
                } else {
                    addFoe(findEnemy(combat, q, { activeOnly: true }));
                }
            }
        } else if (/^(?:all(?:\s+(?:enemies|foes))?)$/i.test(who)) {
            for (const f of active) addFoe(f);
        } else if (targetEnemy) {
            addFoe(targetEnemy);
        } else if (!who && active.length >= 1) {
            for (const f of active) addFoe(f);
        }
        if (fledTargets.length) {
            for (const f of fledTargets) fleeEnemy(state, f, events);
            const momGain = R.RESOLVE_MOMENTUM_GAIN.meaningful;
            if (momGain > 0) team.forEach((m) => M.change(m, momGain, events));
            team.forEach((m) => useTurn(state, m, events));
            return;
        }
    }

    if (!targetEnemy || !wantsResolveEval) {
        say(events, 'info', who ? `${whoLabel} spoke to ${who}.` : `${whoLabel} spoke.`);
        team.forEach((m) => useTurn(state, m, events));
        return;
    }

    const actName = rawActText || 'Talk/Act';
    const isCheckAct = explicitVerdict === 'check' || (!explicitVerdict && CHECK_ACT_RE.test(actName));
    let verdict = isCheckAct ? 'check' : explicitVerdict;
    if (!verdict) {
        if (hasActTagPayload && data?.verdict !== undefined) {
            say(events, 'warn', `TALK/ACT "${actName}" had an unknown verdict; counted as minor.`);
        }
        verdict = 'minor';
    }

    combat.lastTargets ??= {};
    for (const m of team) combat.lastTargets[m.name] = targetEnemy.name;

    const dice = typeof rng === 'function' ? rng : makeRng(0);
    const pcLv = getLv(state);
    const foeLv = targetEnemy.level ?? pcLv;

    if (verdict === 'check') {
        const resSummary = R.canBuildResolve(combat, targetEnemy)
            ? `Resolve ${targetEnemy.resolve ?? 0}%`
            : 'Resolve locked';
        const lineSummary = targetEnemy.line > 0 ? ` · Surrender ≤${targetEnemy.line}% HP` : '';
        say(
            events,
            'info',
            `${whoLabel} checked ${targetEnemy.name} (LV ${foeLv} · HP ${targetEnemy.hp}/${targetEnemy.maxHp} · ${resSummary}${lineSummary}).`,
        );
        const momGain = R.RESOLVE_MOMENTUM_GAIN.check;
        if (momGain > 0) team.forEach((m) => M.change(m, momGain, events));
        team.forEach((m) => useTurn(state, m, events));
        return;
    }

    if (!R.canBuildResolve(combat, targetEnemy) && verdict !== 'hostile') {
        const reason =
            combat.cls === 'CLIMAX BATTLE'
                ? 'Resolve is locked in a CLIMAX BATTLE.'
                : `${targetEnemy.name} cannot be swayed non-violently in this fight.`;
        say(events, 'info', `${whoLabel}: ${actName} → ${reason}`);
        team.forEach((m) => useTurn(state, m, events));
        return;
    }

    const [lo, hi] = R.RESOLVE_VERDICTS[verdict];
    let gain = rollInt(dice, lo, hi);
    const why = [`${verdict} rolls ${lo}–${hi}%: ${gain}`];
    combat.actHistory ??= {};
    const actKeyWords = wordKeys(actName).slice(0, 6).join(' ') || norm(actName);
    const histKey = `${identityKey(targetEnemy.name)}|${actKeyWords}`;
    const prior = combat.actHistory[histKey] ?? 0;
    const repeats = state.contextualCombat && state.codeEnemyAdapt === false ? 0 : prior;
    combat.actHistory[histKey] = prior + 1;

    let capped = false;
    if (gain > 0) {
        const cap = resolveCap(combat.cls, verdict, team.length);
        if (cap === null && isTeam) {
            const tMult = R.teamSkillMultiplier(team.length);
            gain = Math.round(gain * tMult);
            why.push(`Team (${team.length}) ${times(tMult)}`);
        } else if (cap !== null && gain > cap) {
            gain = cap;
            capped = true;
            why.push(`${combat.cls}${isTeam ? ' Team' : ''} cap ${cap}%`);
        }
        if (repeats) {
            const decay = 0.5 ** repeats;
            why.push(`repeated ${repeats}× ${times(decay)}`);
            gain *= decay;
        }
        if (hasStatus(targetEnemy, 'ENRAGED') && verdict === 'minor') {
            gain = 0;
            why.push('ENRAGED ignores minor appeals');
        }
        const bonus = resolveStatusBonus(actor, targetEnemy, team, isTeam);
        const plain = Math.round(gain * bonus.without);
        const boosted = Math.round(gain * bonus.with);
        if (bonus.inspired && boosted > plain) team.forEach((m) => useUp(m, 'INSPIRED'));
        const usedMult = boosted > plain ? bonus.with : bonus.without;
        if (gain && usedMult !== 1) {
            why.push(`statuses ${times(usedMult)}${resolveStatusNames(actor, targetEnemy, isTeam, boosted > plain, team)}`);
        }
        gain = boosted;
    }

    const before = targetEnemy.resolve ?? 0;
    targetEnemy.resolve = clamp(before + gain, 0, 100);
    const sign = gain >= 0 ? '+' : '';
    const note = [capped ? `${combat.cls}${isTeam ? ' Team' : ''} cap` : '', repeats ? 'repeated appeal, weaker' : '']
        .filter(Boolean)
        .join('; ');
    say(
        events,
        gain < 0 ? 'bad' : gain > 0 ? 'good' : 'info',
        `${isTeam ? `[TEAM · ${whoLabel}] ` : `${whoLabel}: `}${actName} → ${targetEnemy.name} Resolve ${sign}${gain}%${note ? ` (${note})` : ''} (${before}% → ${targetEnemy.resolve}%).`,
        `${why.join(' · ')} → ${sign}${gain}%`,
    );
    const momGain = R.RESOLVE_MOMENTUM_GAIN[verdict] ?? 0;
    if (momGain > 0) team.forEach((m) => M.change(m, momGain, events));
    if (targetEnemy.resolve >= 100 && before < 100 && !combat.locked) {
        say(events, 'good', `${targetEnemy.name}'s resolve broke (100%) — DEMAND SURRENDER unlocked!`);
    }
    if (verdict === 'hostile' && hasStatus(targetEnemy, 'HESITANT')) {
        useUp(targetEnemy, 'HESITANT');
        say(events, 'warn', `${targetEnemy.name} shook off HESITANT!`);
    } else if (
        gain > 0 &&
        (verdict === 'meaningful' || verdict === 'breakthrough' || targetEnemy.resolve >= 100) &&
        R.canBuildResolve(combat, targetEnemy)
    ) {
        const prevLine = targetEnemy.line;
        const { blockedBy } = applyStatusEffect(state, targetEnemy, 'HESITANT', 1, {
            actor,
            markFresh: false,
        });
        if (blockedBy === 'recent hesitation') {
            say(
                events,
                'info',
                `${targetEnemy.name} already hesitated last round and steels through (cannot become HESITANT twice in a row).`,
            );
        } else if (!blockedBy) {
            const lineNote = targetEnemy.line > prevLine ? ` (surrender ≤${targetEnemy.line}% HP)` : '';
            if (hesitantSkipsAttack(state, targetEnemy)) {
                say(events, 'good', `${targetEnemy.name} is HESITANT — wavers and skips attacking this round${lineNote}!`);
            } else {
                say(events, 'good', `${targetEnemy.name} is HESITANT (attack weakened ×0.75)${lineNote}!`);
            }
        }
    }
    team.forEach((m) => useTurn(state, m, events));
}

const PLACEHOLDER_ATTACKER_RE = /^(foe|foe name|enemy|enemy name|attacker)$/i;
const PLACEHOLDER_MOVE_RE = /^(brief tactic|tactic|move|attack name)$/i;
const PLACEHOLDER_DEF_VERDICT_RE = /^(verdict|full[|/]glancing[|/]clean[|/]counter)$/i;

function partyDebuff(state, raw) {
    const status = R.normalizeStatusName(cleanText(raw, 24), { isEnemy: false, nsfw: state.nsfw });
    return R.PARTY_DEBUFFS.includes(status) || (state.nsfw && R.NSFW_PARTY_DEBUFFS.includes(status)) ? status : '';
}

// Some models split a hit effect out of RPG_ATTACK. Only bind a trailing
// party debuff to an actual attack in this reply, never a heal, cleanse,
// environmental effect or unrelated party member. Sweeps have per-target hits.
function bindAttackDebuff(state, attacks, data) {
    if (!attacks.length || isBoolTrue(data.independent) || isBoolTrue(data.remove)) return false;
    const turns = toInt(data.turns);
    if (turns !== null && turns <= 0) return false;
    const status = partyDebuff(state, data.status ?? data.name);
    const target = status && findCombatant(state, data.target, { activeEnemiesOnly: true, side: data.targetSide });
    if (!target || !state.party.includes(target)) return false;
    const source = data.attacker ?? data.actor;
    for (let i = attacks.length - 1; i >= 0; i--) {
        const attack = attacks[i];
        if (attack.moveKind === 'buff' || (source && norm(source) !== norm(attack.attacker))) continue;
        const hit = attack.hits.find((h) => h.name === target.name);
        if (!hit) continue;
        if (!attack.explicitStatus) hit.explicitStatus ??= status;
        return true;
    }
    return false;
}

// Inventory, turn ownership and life-cycle transitions remain shared across modes.
// The GM supplies the net effects. Never run the dice handlers on the same turn.
function applyAiChanges(state, changes, events) {
    for (const [unit, delta] of changes) {
        const enemy = unit.line !== undefined;
        const before = unit.hp;
        unit.hp = clamp(before + delta.hp, 0, unit.maxHp);
        const diff = unit.hp - before;
        if (diff) {
            if (diff < 0) tally(state, enemy ? 'dealt' : 'taken', -diff);
            else if (!enemy) tally(state, 'healed', diff);
            say(events, (diff < 0) === enemy ? 'good' : 'bad',
                `${unit.name} · ${diff > 0 ? '+' : ''}${diff} HP (${unit.hp}/${unit.maxHp})`);
        }
        if (delta.momentum) M.change(unit, delta.momentum, events, { raw: true });
        if (delta.resolve) {
            unit.resolve = clamp(unit.resolve + delta.resolve, 0, 100);
            say(events, 'info', `${unit.name} · Resolve ${unit.resolve}%`);
        }
        if (unit.hp === 0 && before) {
            if (enemy) unit.state = 'defeated';
            else {
                unit.downed = unit.wasDowned = true;
                tally(state, 'downs');
            }
            clearCombatSpot(unit);
            clearEngagementWith(state, unit.name);
            say(events, enemy ? 'good' : 'bad', unit.name + (enemy ? ' defeated.' : ' is DOWNED.'));
        } else if (!enemy && unit.hp > 0) unit.downed = false;
    }
}

function spendAiItem(state, item, consume, events) {
    if (item.consumable || consume) {
        item.qty--;
        state.inventory = state.inventory.filter(entry => entry.qty > 0);
    }
    tally(state, 'items');
    say(events, 'info', 'Used ' + item.name + '.');
}

function aiAction(state, pending, tag, rng, events, free = false) {
    const actor = currentActor(state);
    const data = tag?.data;
    if (!actor || !pending || pending.invalid || !Array.isArray(data?.changes) || eventAction(tag.name) !== pending.action ||
        (data.actor != null && !sameName(data.actor, actor.name))) return false;
    const action = pending.action;
    const team = pending.team?.length ? pending.team.map(n => findMember(state, n)) : [actor];
    if (!team.includes(actor) || team.some(m => !waitingMembers(state).includes(m))) return false;
    const chosen = data.target ?? data.targets?.[0];
    const target = pending.targetFlexible ? chosen : pending.target || chosen;
    if (chosen && target && !sameName(chosen, target)) return false;
    if (['FIGHT', 'SHOOT'].includes(action) && exactMatches(activeEnemies(state), target ?? '').length !== 1) return false;
    if (action === 'SKILL' && !normalizeSkillVerdict(data.verdict)) return false;
    if (action === 'SKILL' && data.effect === 'escape' && data.verdict === 'clean') {
        if (!M.skillScope(state, pending).escape || data.changes?.length !== 0) return false;
        endCombat(state, 'escape', rng, events);
        return true;
    }
    const item = action === 'ITEM' && findItem(state, pending.description);
    if (action === 'ITEM' && (!item || item.slot || !sameName(item.name, data.item) || !item.qty)) return false;
    const targets = pending.multiTargets ?? (target ? [target] : []);
    if (action === 'TALK' && /^check$/i.test(pending.description?.trim()) && data.changes.some(r => r?.resolve)) return false;
    if (item?.damage === false && data.changes.some(r => r?.hp < 0)) return false;
    const changes = readChanges(state, data, { action: tag.name, targets, team });
    if (!changes) return false;
    if (action === 'SURRENDER') {
        if (!['yields', 'refuses'].includes(norm(data.verdict)) && !isEnemyFleeVerdict(data.verdict)) return false;
        demand(state, data, rng, events);
        return state.combat.acted.includes(actor.name);
    }
    if (action === 'YIELD') {
        if (!['accepted', 'refused'].includes(data.verdict)) return false;
        doYield(state, data, rng, events);
        return true;
    }
    if (action === 'FLEE') {
        if (!['success', 'failed'].includes(data.verdict)) return false;
        if (data.verdict === 'success' && M.canFlee(state.combat, actor)) {
            endCombat(state, 'escape', rng, events);
            return true;
        }
    }
    if (action === 'DEFEND') actor.guard = true;
    if (action === 'SKILL' && data.effect === 'persuade' && data.verdict === 'clean') {
        const scope = M.skillScope(state, pending);
        if (scope.persuade && M.canDemand(scope.enemy)) {
            scope.enemy.state = 'yielded';
            clearCombatSpot(scope.enemy);
            clearEngagementWith(state, scope.enemy.name);
            say(events, 'info', scope.enemy.name + ' yielded.');
        }
    }
    if (action === 'TALK' && !state.combat.locked && (isEnemyFleeVerdict(data.verdict) || isBoolTrue(data.fled) || isBoolTrue(data.escaped))) {
        const active = activeEnemies(state);
        const rawT = cleanQueryName(target ?? '', 40);
        const toFlee = !rawT || /^(?:all(?:\s+(?:enemies|foes))?)$/i.test(rawT)
            ? active
            : [findEnemy(state.combat, rawT, { activeOnly: true })].filter(Boolean);
        for (const f of toFlee) fleeEnemy(state, f, events);
    }
    if (item) spendAiItem(state, item, pending.propUse?.consume, events);
    if (!free) for (const m of team) useTurn(state, m, events);
    applyAiChanges(state, changes, events);
    return true;
}

function aiDefense(state, defenses, results, found, input, events) {
    if (!input || defenses.length !== 1) return false;
    const impacts = readImpacts(state, results);
    if (!impacts) return false;
    const data = defenses[0].data;
    const use = found.find(t => t.name === 'ITEM')?.data;
    const changes = readChanges(state, data, { action: 'DEFEND', impacts });
    if (!changes) return false;
    for (const row of data.changes) {
        if (row.hp > 0 && !sameName(use?.target, row.target) && !hasStatus(findMember(state, row.target), 'REGENERATING')) return false;
    }
    if (use) {
        const item = carriedConsumable(state, use.item);
        if (!item || item.offense) return false;
        spendAiItem(state, item, false, events);
    }
    logDefenses(state.combat, impacts.map(i => ({
        name: i.member.name, attacker: i.attacker, verdict: i.verdict, baseVerdict: i.verdict,
        round: state.combat.round, move: cleanText(i.move, 100), playerInput: cleanText(input, 300),
    })));
    applyAiChanges(state, changes, events);
    const taggedPartyDebuffs = new Set(
        found
            .filter((t) => t.name === 'STATUS' && t.data && !isBoolTrue(t.data.remove) && (toInt(t.data.turns) ?? 1) > 0)
            .filter((t) => partyDebuff(state, t.data.status ?? t.data.name))
            .map((t) => identityKey(t.data.target)),
    );
    for (const imp of impacts) {
        if (imp.verdict !== 'glancing' || imp.damage <= 0 || imp.member.downed || imp.member.hp <= 0) continue;
        if (taggedPartyDebuffs.has(identityKey(imp.member.name))) continue;
        const explicitStatus = imp.attack?.explicitStatus || imp.attack?.status || null;
        const hitStatus = explicitStatus || inferEnemyHitStatus(state, imp.attack ?? { attacker: imp.attacker, name: imp.move ?? '' });
        const { status: applied, escalatedFrom, blockedBy } = applyStatusEffect(state, imp.member, hitStatus, 1, {
            actor: findEnemy(state.combat, imp.attacker),
            markFresh: true,
        });
        if (blockedBy) {
            say(events, 'good', `${imp.member.name}'s ${blockedBy} protected against ${applied}!`);
        } else {
            say(
                events,
                'bad',
                escalatedFrom
                    ? `${imp.attack?.name ?? imp.attacker} afflicted ${imp.member.name}: ${escalatedFrom} escalated to ${applied} (1 turn)!`
                    : `${imp.attack?.name ?? imp.attacker} afflicted ${imp.member.name} with ${applied} (1 turn)!`,
            );
        }
    }
    delete state.combat.defenseMode;
    return true;
}

function doAttack(state, data, rng, events) {
    const combat = state.combat;
    if (!combat) {
        say(events, 'warn', 'An enemy attack outside combat was ignored.');
        return;
    }
    if (!activeEnemies(state).length) return;
    const rawAttacker = cleanQueryName(data.attacker ?? data.enemy, 40);
    const rawAttackName = cleanQueryName(data.name ?? data.attack, 50);
    const name = rawAttackName && !PLACEHOLDER_MOVE_RE.test(rawAttackName) ? rawAttackName : 'Attack';
    const moveInfo = R.classifyEnemyMove(name, data, { nsfw: Boolean(state.nsfw) });
    if (moveInfo.fleeCombat && !combat.locked) {
        const fleeingAttacker =
            rawAttacker && !PLACEHOLDER_ATTACKER_RE.test(rawAttacker)
                ? findEnemy(combat, rawAttacker, { activeOnly: true })
                : !waitingMembers(state).length
                  ? activeEnemies(state).find((e) => !combat.attacks.some((a) => a.attacker === e.name))
                  : null;
        if (fleeingAttacker && (!state.aiOutcomes || (rawAttacker && sameName(fleeingAttacker.name, rawAttacker)))) {
            fleeEnemy(state, fleeingAttacker, events);
        }
        return;
    }
    if (waitingMembers(state).length) return;
    const activeCount = activeEnemies(state).length;
    const attacksFor = (enemy) => combat.attacks.filter((a) => a.attacker === enemy.name);
    let attacker = rawAttacker && !PLACEHOLDER_ATTACKER_RE.test(rawAttacker) ? findEnemy(combat, rawAttacker) : null;
    if (!attacker && (!rawAttacker || PLACEHOLDER_ATTACKER_RE.test(rawAttacker))) {
        attacker = activeEnemies(state).find(
            (e) =>
                canAttack(state, e) &&
                attacksFor(e).length < R.enemyMaxActionsPerRound(R.enemyBattleClass(e, combat.cls), e, activeCount),
        );
    }
    if (!canAttack(state, attacker)) return;
    const attackerCls = R.enemyBattleClass(attacker, combat.cls);
    const priorAttacks = attacksFor(attacker);
    const maxActions = R.enemyMaxActionsPerRound(attackerCls, attacker, activeCount);
    if (priorAttacks.length >= maxActions) return;

    const standing = state.party.filter((m) => !m.downed);
    const autoStatuses = state.codeAutoStatuses !== false;
    const explicitHitStatus = partyDebuff(state, data.status ?? data.debuff ?? data.inflict);
    if (state.aiOutcomes && (!rawAttacker || !sameName(attacker.name, rawAttacker) ||
        (!moveInfo.skipTurn && (!rawAttackName || !data.target && !data.targets?.length)))) return;
    if (moveInfo.skipTurn) {
        combat.skippedAttackers ??= [];
        combat.skippedAttackers.push(attacker.name);
        say(events, 'info', `${attacker.name}: ${name} (turn spent — no incoming attack).`);
        return;
    }
    if (state.aiOutcomes) {
        // The GM has already accounted for cover, taunts and concealment.
        // Never redirect a declared hit or supply a missing target from formation.
        const raw = data.target ?? data.targets;
        const names = Array.isArray(raw) ? raw : [raw];
        const targets = names.length === 1 && sameName(names[0], 'ALL') ? standing
            : names.map(n => standing.find(m => sameName(m.name, n)));
        const damage = data.damage;
        if (!targets.length || targets.includes(undefined) || new Set(targets).size !== targets.length ||
            !Number.isSafeInteger(damage) || damage < 0 || damage > 9999) {
            say(events, 'warn', 'Invalid incoming target or damage. Retry ENEMY TURN.');
            return;
        }
        if (
            priorAttacks.some(
                (prev) =>
                    sameName(prev.name, name) &&
                    prev.hits.length === targets.length &&
                    prev.hits.every((h, idx) => sameName(h.name, targets[idx].name)),
            )
        ) {
            return;
        }
        const hits = targets.map(m => ({ name: m.name, damage }));
        combat.attacks.push({
            attacker: attacker.name, name, hits, explicitStatus: explicitHitStatus,
            ...(damage === 0 ? { nonDamaging: true, moveKind: moveInfo.kind } : {}),
        });
        combat.phase = 'defense';
        say(events, damage ? 'bad' : 'warn', `${attacker.name}: ${name} → ${hits.map(h => h.name).join(', ')} (up to ${damage}).`);
        return;
    }
    // An empty or truncated event must not invent both a move and a target.
    if (state.contextualCombat && !rawAttackName && !data.target && !data.targets?.length && !moveInfo.nonDamaging) return;
    const rangedAttack = !moveInfo.nonDamaging && R.isRangedEnemyAttack(attacker.name, name);
    const skipRedirect = moveInfo.nonDamaging && (moveInfo.kind === 'alarm' || moveInfo.kind === 'buff');
    const noSweep =
        hasStatus(attacker, 'SLOWED') ||
        hasStatus(attacker, 'SUPPRESSED') ||
        hasStatus(attacker, 'SATISFIED') ||
        hasStatus(attacker, 'SMITTEN');
    const forcedSingle =
        moveInfo.nonDamaging ||
        noSweep ||
        (hasStatus(attacker, 'PROVOKED') &&
            attacker.provokedBy &&
            standing.some((m) => m.name === attacker.provokedBy)) ||
        standing.some((m) => hasStatus(m, 'TAUNTING'));
    const defaultFrontliner = !rangedAttack && !skipRedirect ? standing.find((m) => (m.pos ?? 'near') !== 'far') : null;
    const defaultTarget =
        attacker.cleave && standing.length > 1 && !forcedSingle ? 'ALL' : (defaultFrontliner?.name ?? 'PC');
    const rawTarget = data.target ?? data.targets ?? defaultTarget;
    const names = Array.isArray(rawTarget) ? rawTarget : [rawTarget];
    const requestedAll = names.some((n) => String(n).trim().toUpperCase() === 'ALL');
    const all = requestedAll && !noSweep;
    let targets = all ? standing : names.map((n) => findMember(state, n)).filter(Boolean);
    targets = [...new Set(targets)].filter((m) => !m.downed);
    if (!targets.length) targets = [defaultFrontliner ?? standing[0]].filter(Boolean);
    if (!targets.length) return;
    if (!all && targets.length > 1 && noSweep) {
        targets = targets.slice(0, 1);
    }
    // Single-target redirection: PROVOKED > TAUNTING > SMITTEN > CONCEALED avoidance (skipped on enemy alarms/self-buffs).
    if (!all && targets.length === 1 && !skipRedirect) {
        const hasVisibleAlly = standing.some((m) => !hasStatus(m, 'CONCEALED'));
        const isTargetable = (m) => m && (!hasVisibleAlly || !hasStatus(m, 'CONCEALED'));
        const provoker =
            hasStatus(attacker, 'PROVOKED') && attacker.provokedBy
                ? standing.find((m) => m.name === attacker.provokedBy && isTargetable(m))
                : null;
        const taunter = standing.find((m) => hasStatus(m, 'TAUNTING'));
        const beloved =
            hasStatus(attacker, 'SMITTEN') && attacker.smittenBy
                ? standing.find((m) => m.name === attacker.smittenBy && isTargetable(m))
                : null;
        if (provoker) targets = [provoker];
        else if (taunter) targets = [taunter];
        else if (beloved) targets = [beloved];
        else if (hasStatus(targets[0], 'CONCEALED')) {
            const visible =
                (!rangedAttack ? standing.find((m) => !hasStatus(m, 'CONCEALED') && (m.pos ?? 'near') !== 'far') : null) ??
                standing.find((m) => !hasStatus(m, 'CONCEALED'));
            if (visible) targets = [visible];
        }
    }

    if (
        priorAttacks.some(
            (prev) =>
                sameName(prev.name, name) &&
                prev.hits.length === targets.length &&
                prev.hits.every((h, idx) => sameName(h.name, targets[idx].name)),
        )
    ) {
        return;
    }

    if (moveInfo.nonDamaging) {
        const hits = targets.map((member) => ({ name: member.name, damage: 0 }));
        combat.attacks.push({
            attacker: attacker.name,
            name,
            nonDamaging: true,
            moveKind: moveInfo.kind,
            ...(autoStatuses && moveInfo.status ? { status: moveInfo.status } : {}),
            ...(moveInfo.status ? { inferredStatus: moveInfo.status } : {}),
            ...(explicitHitStatus ? { explicitStatus: explicitHitStatus, status: explicitHitStatus } : {}),
            ...(autoStatuses && moveInfo.selfStatus ? { selfStatus: moveInfo.selfStatus } : {}),
            ...(moveInfo.selfHeal ? { selfHeal: true } : {}),
            ...(moveInfo.selfCover ? { selfCover: true } : {}),
            hits,
        });
        combat.phase = 'defense';
        say(
            events,
            'warn',
            `${attacker.name}: ${name} → ${hits.map((h) => h.name).join(', ')} (tactical action — interrupt or counter!).`,
            'Non-damaging enemy action (0 direct HP damage). Interrupting cleanly or countering foils it; failing lets it succeed.',
        );
        return;
    }

    const enemyLv = attacker.level ?? getLv(state);
    const base = R.ATTACK_POWER[attackerCls];
    let power = base * (all && targets.length > 1 ? R.SWEEP_DAMAGE_MULT : 1);
    const growth = 1 + R.ENEMY_GROWTH_PER_LV[attackerCls].attack * (enemyLv - 1);
    power *= growth;
    const priorDamaging = priorAttacks.filter((a) => !a.nonDamaging);
    const isMultiActionDamaging = priorDamaging.length >= 1;
    if (isMultiActionDamaging) {
        power *= R.BOSS_MULTI_ACTION_MULT;
        for (const prevAtk of priorDamaging) {
            if (!prevAtk.multiActionScaled) {
                prevAtk.multiActionScaled = true;
                for (const prevHit of prevAtk.hits) {
                    prevHit.damage = Math.max(1, Math.round(prevHit.damage * R.BOSS_MULTI_ACTION_MULT));
                }
            }
        }
    }
    const why = [`${attackerCls} hits for ${Math.round(base * 100)}% of base max HP`];
    if (all && targets.length > 1) why.push(`everyone at once ${times(R.SWEEP_DAMAGE_MULT)}`);
    if (isMultiActionDamaging) why.push(`multi-action ${times(R.BOSS_MULTI_ACTION_MULT)}`);
    if (growth !== 1) why.push(`LV ${enemyLv} ${times(growth)}`);
    const mod = (status, factor) => {
        if (hasStatus(attacker, status)) {
            power *= factor;
            why.push(`${status} ${times(factor)}`);
        }
    };
    mod('DISARMED', 0.5);
    mod('WEAKENED', 0.6);
    mod('BLINDED', 0.7);
    mod('SUPPRESSED', 0.7);
    mod('CHILLED', 0.85);
    mod('CHARMED', 0.85);
    mod('FLUSTERED', 0.85);
    mod('TIRED', 0.75);
    mod('ENRAGED', 1.25);
    if (!attacker.armored) mod('GUARDED', 0.5);
    mod('DISTRACTED', 0.85);
    mod('LUST-DRUNK', 1.2);
    mod('OVERSTIMULATED', 0.75);
    mod('SMITTEN', 0.75);
    mod('SATISFIED', 0.5);
    mod('UNDRESSED', 0.8);
    if (!M.ordinary(attackerCls)) mod('ENTHRALLED', 0.75);
    if (!hesitantSkipsAttack(state, attacker)) mod('HESITANT', 0.75);

    const hits = targets.map((member) => {
        // Based on max HP before LV bonuses, so the HP that LV adds is real protection.
        const memberLv = getMemberLv(member, state);
        const lvGapMult = R.enemyLevelDamageMult(enemyLv, memberLv);
        const baseHp = memberBaseHp(member);
        const damage = Math.max(1, Math.round(baseHp * power * lvGapMult));
        const gapNote = lvGapMult !== 1 ? ` · LV ${enemyLv} vs LV ${memberLv} ${times(lvGapMult)}` : '';
        return { name: member.name, damage, why: `${member.name}: base max HP ${baseHp}${gapNote} → up to ${damage}` };
    });
    combat.attacks.push({
        attacker: attacker.name,
        name,
        autoStatuses,
        ...(isMultiActionDamaging ? { multiActionScaled: true } : {}),
        ...(!autoStatuses && state.codeStatusCombos ? { autoCombos: true } : {}),
        ...(rangedAttack ? { ranged: true } : {}),
        ...(explicitHitStatus ? { explicitStatus: explicitHitStatus } : {}),
        hits: hits.map(({ why: _why, ...hit }) => hit),
    });
    combat.phase = 'defense';
    say(
        events,
        'bad',
        `${attacker.name}: ${name} → ${hits.map((h) => `${h.name} (up to ${h.damage})`).join(', ')}.`,
        `${why.join(' · ')}. ${hits.map((h) => h.why).join('; ')}. Your defense decides how much lands.`,
    );
}

/** Picks a thematic party debuff for any damaging enemy hit (1t on glancing, 2t on full). */
function inferEnemyHitStatus(state, attack) {
    const cue = `${attack.attacker ?? ''} ${attack.name ?? ''}`;
    if (state.nsfw) {
        if (/\b(tear|tore|torn|rip|shred|strip|unbutton|undress|snatch|tug|skirt|cloth|bodice)/i.test(cue))
            return 'STRIPPED';
        if (/\b(spank|lash|crop|whip|pinch|slap|nipple|clit|groin|tickl)/i.test(cue)) return 'SENSITIVE';
        if (/\b(spore|pollen|scent|perfume|musk|nectar|pheromon|aphrodis|potion|mist|vapor|kiss)/i.test(cue))
            return 'APHRODISIAC';
        if (/\b(hypno|trance|gaze|stare|spiral|pendulum|whisper|siren|mesmer)/i.test(cue)) return 'HYPNOTIZED';
        if (/\b(edge|edging|deny|denial|teas|withhold)/i.test(cue)) return 'EDGED';
        if (/\b(mock|taunt|jeer|humiliat|sham|expos|collar|leash|kneel|beg\b|crowd)/i.test(cue)) return 'SHAMED';
        if (
            /\b(caress|fondl|strok|lick|tongue|grop|hump|tentacl|succub|incub|seduc|pleasur|lust|embrac|rub\b|rubb)/i.test(
                cue,
            ) ||
            (/\bgrind/i.test(cue) &&
                !/\b(gravel|stone|rock|boulder|gear|metal|iron|steel|blade|sword|axe|rail|teeth|jaw|bone|dust|sand|earth)\b/i.test(
                    cue,
                )) ||
            (/\bthrust/i.test(cue) &&
                !/\b(spear|sword|blade|rapier|dagger|knife|lance|pike|halberd|bayonet|horn|tusk|fang|claw|stinger|shield)\b/i.test(
                    cue,
                ))
        )
            return 'AROUSED';
        if (/\b(mount|straddl|pin(?:ned)?\s+down|hold\s+down|wrestl)/i.test(cue)) return 'MOUNTED';
        if (/\b(heel\b|obey|submit|dominat|master|mistress)/i.test(cue)) return 'SUBMISSIVE';
    }
    if (/\b(disarm|knock\s+(?:gun|pistol|rifle|weapon|blade)|strip\s+weapon)/i.test(cue)) return 'DISARMED';
    if (/\b(fire|flam|burn|scorch|ember|blaz|infern|magma|pyro|torch|breath)/i.test(cue)) return 'BURNING';
    if (/\b(poison|venom|toxic|acid|sting|stung|fang|spider|viper|serpent|plague|blight|dart|spit)/i.test(cue))
        return 'POISONED';
    if (/\b(frost|ice\b|icy|chill|freez|frozen|blizzard|rime|glaci|cryo|snow|cold|wraith)/i.test(cue)) return 'CHILLED';
    if (/\b(shock|lightning|volt|taser|stun\s+baton|electro|thunder|concuss|grenade|explos|sonic)/i.test(cue))
        return 'CONCUSSED';
    if (/\b(claw|slash|cut\b|cutt|slic|bleed|bite|biting|rend|gore|cleav|blade|sword|dagger|knife|knives|spear|rapier|lance|pike|halberd|bayonet|arrow|bolt|thorn|spik|talon)/i.test(cue))
        return 'BLEEDING';
    if (/\b(blind|flash|sand|gravel|dust|smok|ink\b|mud\b|dazzl|flar|shadow|dark)/i.test(cue)) return 'BLINDED';
    if (/\b(silenc|mute|chok|throat|strangl|hex|curs|cultist|banshee|scream|shriek|gag\b|gagg)/i.test(cue))
        return 'SILENCED';
    if (/\b(bind|bound|web\b|webb|net\b|nett|vine|chain|rope|grappl|pin\b|pinn|snar|root|grab|coil|constrict|shackl)/i.test(cue))
        return 'BOUND';
    if (/\b(shot\b|shoot|gun|pistol|rifle|carbine|smg|shotgun|buckshot|barrage|volley|suppress|pinning|crossfire|burst|turret)/i.test(cue))
        return 'SUPPRESSED';
    if (/\b(smash|slam|crush|hammer|maul|mace|club|stomp|charg|ram\b|ramm|shatter|sunder|crack|heavy|boulder)/i.test(cue))
        return 'SUNDERED';
    if (/\b(drain|sap\b|sapp|exhaust|leech|wither|fatigu|weary|siphon)/i.test(cue)) return 'EXHAUSTED';

    const fallback = state.nsfw
        ? ['AROUSED', 'SENSITIVE', 'RATTLED', 'SHAMED', 'STRIPPED']
        : ['RATTLED', 'SUNDERED', 'EXHAUSTED', 'BLINDED'];
    const h = hashString(`${state.combat?.seed ?? ''}|${state.combat?.round ?? 1}|${cue}|onhit`);
    return fallback[h % fallback.length];
}

function doDefend(state, data, rng, events) {
    const combat = state.combat;
    if (!combat || combat.phase !== 'defense' || !combat.attacks.length) {
        say(events, 'warn', 'A defense result came with no incoming attack and was ignored.');
        return;
    }
    const results = Array.isArray(data.results) ? data.results : [data];
    const inputs = defenseInputs(combat, data.playerInput, state.party);
    const resolved = [];
    const usedResults = new Set();
    const lookup = (attack, member) => {
        const forMember = results.filter((r) => r?.target && findMember(state, r.target) === member);
        const unusedForMember = forMember.filter((r) => !usedResults.has(r));
        const matchesAttacker = (r) => r.attacker && findEnemy(combat, r.attacker)?.name === attack.attacker;
        const matchesAttackName = (r) => {
            const rawAtk = cleanText(r.attack ?? r.attackName, 50);
            return rawAtk && sameName(rawAtk, attack.name);
        };
        const pick =
            unusedForMember.find((r) => matchesAttacker(r) && matchesAttackName(r)) ??
            unusedForMember.find((r) => matchesAttacker(r)) ??
            unusedForMember.find((r) => !r.attacker && matchesAttackName(r)) ??
            unusedForMember.find((r) => !r.attacker) ??
            forMember.find((r) => matchesAttacker(r) && matchesAttackName(r)) ??
            forMember.find((r) => matchesAttacker(r)) ??
            forMember.find((r) => !r.attacker) ??
            results.find((r) => r && !r.target && r.verdict && !usedResults.has(r)) ??
            results.find((r) => r && !r.target && r.verdict);
        if (pick) usedResults.add(pick);
        return pick;
    };

    for (const attack of combat.attacks) {
        const isSweep = attack.hits.length > 1;
        const isRangedAtk = Boolean(attack.ranged || R.isRangedEnemyAttack(attack.attacker, attack.name));
        let enemyBuffApplied = false;
        for (const hit of attack.hits) {
            const member = findMember(state, hit.name);
            if (!member || member.downed) continue;
            const result = lookup(attack, member);
            if (isBoolTrue(result?.immune) || norm(result?.verdict) === 'immune') {
                say(events, 'good', `${member.name} is immune to ${attack.attacker}'s ${attack.name} (0 damage)!`);
                continue;
            }
            const rawVerdict = String(result?.verdict ?? '').trim();
            let verdict = PLACEHOLDER_DEF_VERDICT_RE.test(rawVerdict)
                ? 'glancing'
                : R.normalizeVerdict(result?.verdict, R.DEFENSE_VERDICTS, null);
            if (!verdict) {
                say(events, 'warn', `No defense verdict for ${member.name} against ${attack.name}; counted as a full hit.`);
                verdict = 'full';
            }
            const rawMove = cleanText(result?.move ?? result?.defense ?? result?.action, 80);
            const move = PLACEHOLDER_MOVE_RE.test(rawMove) ? '' : rawMove;
            const habit = assessDefense(combat, member, attack, inputs, { move, predictable: result?.predictable });
            const downgrade = shouldDowngrade(state, habit);
            const counterBlocked = hasStatus(member, 'HYPNOTIZED') || hasStatus(member, 'CONCUSSED');
            const wasGuarded = Boolean(member.guard);
            const evasion = attack.nonDamaging ? { active: false, tier: 'pass' } : defenseEvasionForHit(state, member, attack, habit);
            const baseVerdict = verdict;
            verdict = resolveDefenseVerdict(baseVerdict, downgrade, counterBlocked);
            const changeReasons = [];
            if (baseVerdict !== verdict) {
                changeReasons.push(`${downgrade ? 'repeat' : 'counter blocked'}: ${baseVerdict} → ${verdict}`);
            }
            if (!attack.nonDamaging) {
                const beforeEv = verdict;
                const evCap = applyEvasionCap(verdict, evasion, {
                    varied: result?.varied === true,
                    repeated: habit.repeated,
                });
                verdict = evCap.verdict;
                if (evCap.guardSaved) {
                    changeReasons.push('GUARD: full → glancing');
                } else if (evCap.salvaged) {
                    changeReasons.push(beforeEv !== verdict ? `evasion narrow slip salvaged: ${beforeEv} → ${verdict}` : 'narrow slip salvaged by creative defense');
                } else if (evCap.capped && beforeEv !== verdict) {
                    changeReasons.push(`evasion roll: ${beforeEv} → ${verdict}`);
                }
            }
            const change = changeReasons.length ? ` (${changeReasons.join('; ')})` : '';
            const evasionLog = !attack.nonDamaging && evasion.active ? formatEvasionLog(evasion) : '';
            if (move) {
                resolved.push({
                    round: combat.round, name: member.name, attacker: attack.attacker, move,
                    playerInput: habit.playerInput, tactic: habit.tactic, baseVerdict, verdict, downgrade,
                });
            }
            const creative = verdict !== 'full' && move && !habit.repeated && result?.varied === true;
            const spdMomBonus = characterStatsActive(state)
                ? R.spdDefenseMomentumBonus(memberEffectiveStats(state, member).spd, getMemberLv(member, state), verdict)
                : 0;
            M.change(member, M.gain[verdict] + (creative ? R.VARIED_DEFENSE_BONUS : 0) + spdMomBonus, events);
            const triggerAlluringTease = () => {
                if (!state.nsfw || isSweep || !hasStatus(member, 'ALLURING') || (verdict !== 'clean' && verdict !== 'counter')) {
                    return;
                }
                const foe = findEnemy(combat, attack.attacker);
                if (!foe || foe.state !== 'active' || foe.hp <= 0) return;
                const { status: teasedSt, escalatedFrom } = applyStatusEffect(state, foe, 'TEASED', 2, {
                    actor: member,
                    markFresh: true,
                });
                say(
                    events,
                    'good',
                    escalatedFrom
                        ? `${member.name}'s ALLURING poise left ${foe.name} ${escalatedFrom} → ${teasedSt} (2 turns)!`
                        : `${member.name}'s ALLURING poise left ${foe.name} ${teasedSt} (2 turns)!`,
                );
            };
            if (attack.nonDamaging) {
                const tacLabel = {
                    full: 'uninterrupted (action succeeded, no direct damage)',
                    glancing: 'partially disrupted, no damage',
                    clean: 'interrupted cleanly (foiled, no damage)',
                    counter: 'interrupted & countered (foiled, no damage)',
                }[verdict];
                say(
                    events,
                    verdict === 'full' ? 'bad' : verdict === 'glancing' ? 'warn' : 'good',
                    `${attack.name} vs ${member.name}: ${tacLabel}${change}.`,
                );
                if (verdict === 'full' || (verdict === 'glancing' && attack.moveKind === 'status')) {
                    if (attack.moveKind === 'buff') {
                        const foe = findEnemy(combat, attack.attacker);
                        if (!enemyBuffApplied && foe && foe.state === 'active') {
                            enemyBuffApplied = true;
                            if (attack.selfCover && R.hasCoverProps(combat.env)) {
                                foe.pos = 'cover';
                                const foeProp =
                                    R.matchCoverProp(attack.name, combat.env) ?? R.usableCoverProps(combat.env)[0] ?? null;
                                delete foe.engagedWith;
                                if (foeProp) {
                                    foe.coverProp = foeProp;
                                    foe.spot = formatCoverSpot('', foeProp);
                                }
                            }
                            if (attack.selfHeal) {
                                const healAmt = Math.max(1, Math.round(foe.maxHp * 0.25));
                                const prev = foe.hp;
                                foe.hp = Math.min(foe.maxHp, foe.hp + healAmt);
                                if (foe.hp > prev) {
                                    say(events, 'bad', `${foe.name} recovered ${foe.hp - prev} HP (${foe.hp}/${foe.maxHp})!`);
                                }
                            } else if (attack.selfStatus === 'GUARDED' || attack.selfStatus === 'ENRAGED') {
                                applyStatusEffect(state, foe, attack.selfStatus, 2, { markFresh: true });
                                say(events, 'bad', `${foe.name} gained ${attack.selfStatus} (2 turns)!`);
                            }
                        }
                    } else if (hit.explicitStatus || attack.status || (verdict === 'glancing' && attack.inferredStatus)) {
                        const tacStatus = hit.explicitStatus || attack.status || attack.inferredStatus;
                        const tacTurns = attack.moveKind === 'status' && verdict === 'full' ? 2 : 1;
                        const { status: applied, escalatedFrom, blockedBy } = applyStatusEffect(
                            state,
                            member,
                            tacStatus,
                            tacTurns,
                            { actor: findEnemy(combat, attack.attacker), markFresh: true },
                        );
                        if (blockedBy) {
                            say(events, 'good', `${member.name}'s ${blockedBy} protected against ${applied}!`);
                        } else if (attack.moveKind === 'alarm') {
                            say(
                                events,
                                'bad',
                                `${attack.name} raised the alarm — ${member.name} is ${applied} (${tacTurns} turn${tacTurns > 1 ? 's' : ''})!`,
                            );
                        } else {
                            say(
                                events,
                                'bad',
                                escalatedFrom
                                    ? `${attack.name} afflicted ${member.name}: ${escalatedFrom} escalated to ${applied} (${tacTurns} turn${tacTurns > 1 ? 's' : ''})!`
                                    : `${attack.name} afflicted ${member.name} with ${applied} (${tacTurns} turn${tacTurns > 1 ? 's' : ''})!`,
                            );
                        }
                    }
                }
                if (verdict === 'counter' && hasStatus(member, 'MOUNTED')) {
                    useUp(member, 'MOUNTED');
                    say(events, 'good', `${member.name} broke free of MOUNTED!`);
                }
                triggerAlluringTease();
                const riposteClean = verdict === 'clean' && hasStatus(member, 'RIPOSTE') && !counterBlocked;
                if (verdict === 'counter' || riposteClean) {
                    const counterMult = verdict === 'counter' && hasStatus(member, 'RIPOSTE') ? R.RIPOSTE_COUNTER_MULT : R.COUNTER_DAMAGE_MULT;
                    if (riposteClean) useUp(member, 'RIPOSTE');
                    strike(
                        state,
                        member,
                        findEnemy(combat, attack.attacker),
                        rollInt(rng, 1, 6) +
                            memberFightPower(state, member) +
                            memberAtkBonus(member, { mode: 'best' }),
                        counterMult,
                        events,
                        { rng, procMult: 1, fromDefense: true, mode: 'best' },
                    );
                }
                continue;
            }
            const memberPos = member.pos ?? 'near';
            if (
                memberPos === 'cover' &&
                habit.tactic.protection === 'cover' &&
                (verdict === 'clean' || verdict === 'counter') &&
                R.hasCoverProps(combat.env)
            ) {
                const switchedProp = R.matchCoverProp(habit.playerInput || move, combat.env);
                if (switchedProp && switchedProp !== member.coverProp) {
                    delete member.engagedWith;
                    member.coverProp = switchedProp;
                    member.spot = formatCoverSpot('', switchedProp);
                } else if (!member.coverProp) {
                    const fallbackProp = R.usableCoverProps(combat.env)[0] ?? null;
                    if (fallbackProp) {
                        member.coverProp = fallbackProp;
                        member.spot ||= formatCoverSpot('', fallbackProp);
                    }
                }
            }
            const { damage, why, autoStatuses, rawEnemySyn, synWard, enemySyn, explicitStatus } =
                defenseDamage(state, member, attack, hit, verdict, isRangedAtk, isSweep);
            tally(state, 'taken', damage);
            member.hp = Math.max(0, member.hp - damage);
            const label = { full: 'full hit', glancing: 'glancing', clean: 'clean avoid', counter: 'creative counter' }[
                verdict
            ];
            const evSuffix = evasionLog ? ` · ${evasionLog}` : '';
            say(
                events,
                damage ? 'bad' : 'good',
                `${attack.name} vs ${member.name}: ${label}${change}${damage ? `, took ${damage}. HP ${member.hp}/${member.maxHp}` : ', no damage'}.${evSuffix}`,
                `${evasionLog ? `${evasionLog} · ` : ''}${why.join(' · ')} → ${damage}`,
            );
            const attackerObj = findEnemy(combat, attack.attacker);
            if (damage > 0 && member.hp > 0 && verdict === 'full' && !isRangedAtk && !isSweep && memberPos === 'cover') {
                member.pos = 'near';
                setEngagementSpot(member, attackerObj?.name ?? attack.attacker, 'engaged with');
                say(events, 'warn', `${attack.name} flushed ${member.name} out of COVER!`);
            }
            if (enemySyn && damage > 0 && enemySyn.consumeStatus && hasStatus(member, enemySyn.consumeStatus)) {
                useUp(member, enemySyn.consumeStatus);
                say(
                    events,
                    'bad',
                    `SYNERGY · ${enemySyn.label}! ${attack.name} shattered ${member.name}'s ${enemySyn.consumeStatus} (${times(enemySyn.mult)} damage)!`,
                );
            }
            if (damage > 0 && member.hp > 0) {
                if (verdict === 'glancing' && wasGuarded) {
                    say(events, 'good', `${member.name}'s GUARD blocked the glancing status effect!`);
                } else if (explicitStatus) {
                    const statusTurns = verdict === 'full' ? 2 : 1;
                    const { status: applied, escalatedFrom, blockedBy } = applyStatusEffect(
                        state,
                        member,
                        explicitStatus,
                        statusTurns,
                        { actor: attackerObj, markFresh: true },
                    );
                    if (blockedBy) {
                        say(events, 'good', `${member.name}'s ${blockedBy} protected against ${applied}!`);
                    } else {
                        say(
                            events,
                            'bad',
                            escalatedFrom
                                ? `${attack.name} afflicted ${member.name}: ${escalatedFrom} escalated to ${applied} (${statusTurns} turn${statusTurns > 1 ? 's' : ''})!`
                                : `${attack.name} afflicted ${member.name} with ${applied} (${statusTurns} turn${statusTurns > 1 ? 's' : ''})!`,
                        );
                    }
                } else if (autoStatuses || verdict === 'glancing' || synWard || enemySyn?.status) {
                    if (synWard) {
                        say(
                            events,
                            'good',
                            `${member.name}'s ${synWard.name} warded off ${rawEnemySyn.label} (${rawEnemySyn.status})!`,
                        );
                    } else if (enemySyn?.status) {
                        const synTurns = verdict === 'full' ? enemySyn.fullTurns : enemySyn.glancingTurns;
                        const { status: appliedSyn, escalatedFrom, blockedBy } = applyStatusEffect(
                            state,
                            member,
                            enemySyn.status,
                            synTurns,
                            { actor: attackerObj, markFresh: true },
                        );
                        if (blockedBy) {
                            say(events, 'good', `${member.name}'s ${blockedBy} protected against ${appliedSyn}!`);
                        } else {
                            say(
                                events,
                                'bad',
                                escalatedFrom
                                    ? `SYNERGY · ${enemySyn.label}! ${attack.name} detonated on ${member.name}: ${escalatedFrom} escalated to ${appliedSyn} (${synTurns} turn${synTurns > 1 ? 's' : ''})!`
                                    : `SYNERGY · ${enemySyn.label}! ${attack.name} detonated on ${member.name} (${times(enemySyn.mult)} damage + ${appliedSyn} for ${synTurns} turn${synTurns > 1 ? 's' : ''})!`,
                            );
                        }
                    } else {
                        const hitStatus = inferEnemyHitStatus(state, attack);
                        const statusTurns = verdict === 'full' ? 2 : 1;
                        const { status: applied, escalatedFrom, blockedBy } = applyStatusEffect(
                            state,
                            member,
                            hitStatus,
                            statusTurns,
                            { actor: attackerObj, markFresh: true },
                        );
                        if (blockedBy) {
                            say(events, 'good', `${member.name}'s ${blockedBy} protected against ${applied}!`);
                        } else {
                            say(
                                events,
                                'bad',
                                escalatedFrom
                                    ? `${attack.name} afflicted ${member.name}: ${escalatedFrom} escalated to ${applied} (${statusTurns} turn${statusTurns > 1 ? 's' : ''})!`
                                    : `${attack.name} afflicted ${member.name} with ${applied} (${statusTurns} turn${statusTurns > 1 ? 's' : ''})!`,
                            );
                        }
                    }
                }
            }
            if (verdict === 'counter' && hasStatus(member, 'MOUNTED')) {
                useUp(member, 'MOUNTED');
                say(events, 'good', `${member.name} broke free of MOUNTED!`);
            }
            triggerAlluringTease();
            const riposteClean = verdict === 'clean' && hasStatus(member, 'RIPOSTE') && !counterBlocked;
            if (verdict === 'counter' || riposteClean) {
                const counterMult = verdict === 'counter' && hasStatus(member, 'RIPOSTE') ? R.RIPOSTE_COUNTER_MULT : R.COUNTER_DAMAGE_MULT;
                if (riposteClean) useUp(member, 'RIPOSTE');
                strike(
                    state,
                    member,
                    attackerObj,
                    rollInt(rng, 1, 6) +
                        memberFightPower(state, member) +
                        memberAtkBonus(member, { mode: 'best' }),
                    counterMult,
                    events,
                    { rng, procMult: 1, fromDefense: true, mode: 'best' },
                );
            }
            if (member.hp === 0) {
                member.downed = true;
                member.wasDowned = true;
                clearCombatSpot(member);
                clearEngagementWith(state, member.name);
                tally(state, 'downs');
                say(events, 'bad', `${member.name} is DOWNED.`);
            }
        }
    }
    logDefenses(combat, resolved);
    delete combat.defenseMode;
    combat.attacks = [];
    if (!activeEnemies(state).length || !state.party.some((m) => !m.downed)) return;
    startNextRound(state, rng, events);
}

/** A CONFUSED enemy's wild swing: a miss, or a hit on itself or another enemy (never below 1 HP). */
function applyWildAttacks(state, events) {
    const combat = state.combat;
    if (!combat || combat.wildRound === combat.round) return;
    combat.wildRound = combat.round;
    for (const enemy of activeEnemies(state)) {
        const wild = wildAttack(state, enemy);
        if (!wild || wild.kind === 'normal') continue;
        if (wild.kind === 'miss') {
            say(events, 'good', `${enemy.name} is CONFUSED and attacks wildly, hitting nobody.`);
            continue;
        }
        const target = findEnemy(combat, wild.target, { activeOnly: true });
        if (!target) {
            say(events, 'good', `${enemy.name} is CONFUSED and attacks wildly, hitting nobody.`);
            continue;
        }
        const rng = makeRng(hashString(`${combat.seed ?? ''}|${combat.round}|${enemy.name}|wild-damage`));
        const damage = Math.max(
            1,
            Math.round(target.maxHp * (R.CONFUSED_DAMAGE[0] + rng() * (R.CONFUSED_DAMAGE[1] - R.CONFUSED_DAMAGE[0]))),
        );
        const dealt = Math.min(damage, Math.max(0, target.hp - 1));
        target.hp -= dealt;
        tally(state, 'dealt', dealt);
        const whom = target === enemy ? 'itself' : target.name;
        say(
            events,
            'good',
            dealt
                ? `${enemy.name} is CONFUSED and hits ${whom} for ${dealt}. ${target.name} HP ${target.hp}/${target.maxHp}.`
                : `${enemy.name} is CONFUSED and hits ${whom}, but ${target === enemy ? 'it' : target.name} hangs on at 1 HP.`,
            `A wild hit takes ${Math.round(R.CONFUSED_DAMAGE[0] * 100)}–${Math.round(R.CONFUSED_DAMAGE[1] * 100)}% of ${target.name}'s max HP (${target.maxHp}): ${damage}${dealt < damage ? `, stopped at 1 HP → ${dealt}` : ''}`,
        );
        if (dealt > 0) checkBloodiedFury(state, target, events);
    }
}

function tickStatuses(entity, rng, events, isEnemy, fresh, state = null) {
    if (state?.aiOutcomes) return expireStatuses(entity, isEnemy, fresh);
    const alive = isEnemy ? entity.state === 'active' : !entity.downed;
    if (alive && !isEnemy && hasStatus(entity, 'REGENERATING') && entity.hp < entity.maxHp) {
        const heal = Math.min(entity.maxHp - entity.hp, Math.max(1, Math.round(entity.maxHp * R.REGEN_SHARE)));
        entity.hp += heal;
        if (state) tally(state, 'healed', heal);
        say(events, 'good', `${entity.name} regenerated ${heal} HP (${entity.hp}/${entity.maxHp}).`);
    }
    if (alive && hasStatus(entity, 'BLEEDING')) {
        const damage = Math.max(1, Math.round(entity.maxHp * R.BLEED_SHARE));
        const before = entity.hp;
        entity.hp = Math.max(isEnemy ? 1 : 0, entity.hp - damage);
        const dealt = before - entity.hp;
        if (state && dealt) tally(state, isEnemy ? 'dealt' : 'taken', dealt);
        say(
            events,
            'bad',
            `${entity.name} bled for ${dealt} damage. HP ${entity.hp}/${entity.maxHp}.`,
            `BLEEDING deals ${Math.round(R.BLEED_SHARE * 100)}% of max HP each round${isEnemy ? ' (never below 1 HP for enemies)' : ''}`,
        );
        if (!isEnemy && entity.hp === 0) {
            entity.downed = true;
            entity.wasDowned = true;
            clearCombatSpot(entity);
            clearEngagementWith(state, entity.name);
            if (state) tally(state, 'downs');
            say(events, 'bad', `${entity.name} is DOWNED.`);
        }
    }
    for (const status of R.TICK_STATUSES) {
        if (!hasStatus(entity, status)) continue;
        if (isEnemy ? entity.state !== 'active' : entity.downed) continue;
        const dotReduction =
            !isEnemy && state && characterStatsActive(state) && (status === 'BURNING' || status === 'POISONED')
                ? R.vitDotReduction(memberEffectiveStats(state, entity).vit, getMemberLv(entity, state))
                : 0;
        const damage = Math.max(1, rollInt(rng, ...R.TICK_DAMAGE) - dotReduction);
        const before = entity.hp;
        entity.hp = Math.max(isEnemy ? 1 : 0, entity.hp - damage);
        const dealt = before - entity.hp;
        if (state && dealt) tally(state, isEnemy ? 'dealt' : 'taken', dealt);
        say(
            events,
            'bad',
            `${entity.name} took ${dealt} from ${status}. HP ${entity.hp}/${entity.maxHp}.`,
            `${status} deals ${R.TICK_DAMAGE[0]}–${R.TICK_DAMAGE[1]} at the start of each round${dotReduction ? ' (−1 VIT resistance, min 1)' : ''}${isEnemy ? ' (never below 1 HP for enemies)' : ''}`,
        );
        if (!isEnemy && status === 'APHRODISIAC' && entity.momentum > 0) {
            M.change(entity, -R.APHRODISIAC_MOMENTUM_DRAIN, events, { raw: true });
        }
        if (!isEnemy && entity.hp === 0) {
            entity.downed = true;
            entity.wasDowned = true;
            clearCombatSpot(entity);
            clearEngagementWith(state, entity.name);
            if (state) tally(state, 'downs');
            say(events, 'bad', `${entity.name} is DOWNED.`);
        }
    }
    expireStatuses(entity, isEnemy, fresh);
    if (isEnemy && state) checkBloodiedFury(state, entity, events);
}

function expireStatuses(entity, isEnemy, fresh) {
    for (const status of Object.keys(entity.statuses)) {
        if (!isEnemy && status === 'EXHAUSTED' && entity.wounded) {
            entity.statuses.EXHAUSTED = 1;
            continue;
        }
        if (fresh.has(`${entity.name}|${status}`)) continue;
        entity.statuses[status] -= 1;
        if (entity.statuses[status] <= 0) useUp(entity, status);
    }
}

function startNextRound(state, rng, events) {
    const combat = state.combat;
    const endedRound = combat.round;
    for (const enemy of combat.enemies) {
        if (hasStatus(enemy, 'HESITANT')) {
            enemy.hesitantRound = endedRound;
            if (hesitantSkipsAttack(state, enemy)) enemy.hesitantSkipRound = endedRound;
        }
    }
    if (state.aiOutcomes) for (const m of state.party) m.guard = false;
    combat.round += 1;
    combat.options = null;
    combat.acted = [];
    combat.attacks = [];
    delete combat.skippedAttackers;
    delete combat.ambush;
    delete combat.playerAmbush;
    delete combat.moved;
    delete combat.movedSpot;
    combat.phase = 'player';
    const fresh = new Set(combat.fresh ?? []);
    combat.fresh = [];
    for (const member of state.party) tickStatuses(member, rng, events, false, fresh, state);
    for (const enemy of combat.enemies) tickStatuses(enemy, rng, events, true, fresh, state);
}

/** What a fight came to, for the recap under the last reply and in the HUD. */
function buildRecap(combat, outcome, { instantAmbush = false } = {}) {
    const names = (wanted) => combat.enemies.filter((e) => e.state === wanted).map((e) => e.name);
    return {
        outcome,
        ...(instantAmbush ? { instantAmbush: true } : {}),
        cls: combat.cls,
        theme: combat.theme ?? null,
        rounds: combat.round,
        ...newStats(),
        ...(combat.stats ?? {}),
        yielded: names('yielded'),
        fled: names('fled'),
        defeated: names('defeated'),
        killed: names('killed'),
    };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "3 rounds · 42 damage dealt · …" (exported for the HUD). */
export function recapLine(recap) {
    const parts = [
        recap.instantAmbush ? 'instant ambush win' : plural(recap.rounds, 'round'),
        `${recap.dealt} damage dealt`,
        `${recap.taken} taken`,
    ];
    if (recap.healed) parts.push(`${recap.healed} HP healed`);
    if (recap.items) parts.push(plural(recap.items, 'item') + ' used');
    if (recap.downs) parts.push(`downed ${recap.downs}×`);
    if (recap.yielded?.length) parts.push(`yielded ${recap.yielded.join(', ')}`);
    if (recap.fled?.length) parts.push(`fled ${recap.fled.join(', ')}`);
    if (recap.defeated?.length) parts.push(`defeated ${recap.defeated.join(', ')}`);
    if (recap.killed?.length) parts.push(`killed ${recap.killed.join(', ')}`);
    return parts.join(' · ');
}

const MAX_NEMESES = 16;

function recordNemeses(state, combat) {
    if (!combat?.enemies?.length) return;
    let list = Array.isArray(state.nemeses) ? [...state.nemeses] : [];
    for (const enemy of combat.enemies) {
        const rawName = String(enemy?.name ?? '').trim();
        const key = identityKey(rawName);
        if (!key || RESERVED_COMBAT_NAMES.has(rawName.toLowerCase()) || numberedRole(rawName)) continue;
        const idx = list.findIndex((entry) => identityKey(entry.name) === key);
        const inParty = state.party.some((m) => identityKey(m.name) === key);
        if (enemy.state === 'killed' || enemy.defected || inParty) {
            if (idx >= 0) list.splice(idx, 1);
            continue;
        }
        if (enemy.state === 'yielded' || enemy.state === 'defeated' || enemy.state === 'fled') {
            const prevCount = idx >= 0 ? (list[idx].count ?? 1) : 0;
            if (idx >= 0) list.splice(idx, 1);
            list.push({
                name: enemy.name,
                outcome: enemy.state,
                cls: combat.cls,
                count: prevCount + 1,
                ...(enemy.level ? { level: enemy.level } : {}),
            });
            if (!combat.random && enemy.level) {
                rememberNpcLevel(state, enemy.name, enemy.level);
            }
        }
    }
    if (list.length > MAX_NEMESES) list = list.slice(-MAX_NEMESES);
    if (list.length) state.nemeses = list;
    else delete state.nemeses;
}

function endCombat(state, outcome, rng, events) {
    const combat = state.combat;
    if (!combat) return;
    const instantAmbush = Boolean(
        outcome === 'victory' &&
            combat.playerAmbush &&
            combat.round === 1 &&
            !combat.acted?.length &&
            !combat.defenses?.length,
    );
    const aftermath = { outcome, ...(instantAmbush ? { instantAmbush: true } : {}), cls: combat.cls, gold: 0, drop: false };
    if (outcome === 'victory') {
        const pcLv = getLv(state);
        const baseXp = M.awards[combat.cls] * combat.enemies.length;
        const xpMult = R.underdogXpMultiplier(
            pcLv,
            combat.enemies.map((e) => e.level ?? pcLv),
        );
        aftermath.xp = Math.max(1, Math.round(baseXp * xpMult));
        earnXp(state, aftermath.xp, events, xpMult);
        const payout = R.victoryReward(rollInt(rng, 1, 10) + rollInt(rng, 1, 10) + 5, combat.cls, state.rewardBase);
        aftermath.gold = Math.max(0, Math.min(payout, Number.MAX_SAFE_INTEGER - state.gold));
        aftermath.drop = rollInt(rng, 1, 100) <= R.ITEM_DROP_CHANCE[combat.cls];
        state.gold += aftermath.gold;
        say(
            events,
            'good',
            instantAmbush
                ? `INSTANT AMBUSH VICTORY! Eliminated all foes before they could react! Got ${R.money(aftermath.gold, state.currency)}.${aftermath.drop ? ' Something dropped!' : ''}`
                : `YOU WON! Got ${R.money(aftermath.gold, state.currency)}.${aftermath.drop ? ' Something dropped!' : ''}`,
        );
    } else if (outcome === 'reset') {
        say(events, 'info', 'Battle reset.');
    } else if (outcome === 'defeat') {
        say(events, 'bad', 'The party was overwhelmed. DEFEAT.');
    } else if (outcome === 'surrender') {
        say(events, 'warn', 'The party surrendered. Combat ended.');
    } else {
        say(events, 'info', outcome === 'escape' ? 'You escaped.' : 'The fight ended in a truce.');
    }
    if (outcome !== 'reset') {
        aftermath.recap = buildRecap(combat, outcome, { instantAmbush });
        recordNemeses(state, combat);
        events.push({ kind: 'recap', text: `Recap: ${recapLine(aftermath.recap)}.`, playerOnly: true });
    }
    for (const member of state.party) {
        const gotKnockedOut = Boolean(member.downed || member.wasDowned);
        const keepWound = outcome !== 'reset' && (gotKnockedOut || Boolean(member.wounded));
        delete member.wasDowned;
        clearCombatSpot(member);
        member.momentum = 0;
        member.guard = false;
        member.statuses = {};
        if (member.downed) {
            member.downed = false;
            member.hp = 1;
            say(events, 'info', `${member.name} gets back up (1 HP).`);
        }
        if (keepWound && !memberResistingGear(member, 'EXHAUSTED')) {
            const newlyWounded = !member.wounded;
            member.wounded = true;
            member.statuses.EXHAUSTED = 1;
            if (newlyWounded) {
                say(events, 'bad', `${member.name} suffers a lingering wound: EXHAUSTED until cured or rested.`);
            }
        } else {
            delete member.wounded;
        }
    }
    state.combat = null;
    state.aftermath = outcome === 'reset' ? null : aftermath;
    syncPartyFormation(state);
}

function doStatus(state, data, events, { markFresh } = {}) {
    const rawInput = cleanText(data.status ?? data.name, 24);
    if (!rawInput) return;
    const rawTurns = toInt(data.turns);
    const turns = clamp(rawTurns ?? 1, 1, state.aiOutcomes ? 2 : R.MAX_STATUS_TURNS);
    const target = findCombatant(state, data.target, { activeEnemiesOnly: true, side: data.targetSide });
    if (!target) {
        say(events, 'warn', `STATUS: unknown or ambiguous target "${cleanQueryName(data.target, 40) || '?'}".`);
        return;
    }
    if (state.aiOutcomes && !sameName(data.target, target.name)) return;
    const isEnemy = target.line !== undefined;
    const literalStatus = rawInput.toUpperCase().replace(/\s+/g, '-');
    const normalized = R.normalizeStatusName(rawInput, { isEnemy, isBuff: false, nsfw: state.nsfw });
    if (isBoolTrue(data.remove) || (rawTurns !== null && rawTurns <= 0)) {
        const toClear = hasStatus(target, normalized) ? normalized : literalStatus;
        useUp(target, toClear);
        if (toClear === 'EXHAUSTED' && !isEnemy) delete target.wounded;
        say(events, 'info', `${target.name} is no longer ${toClear}.`);
        return;
    }
    if (!normalized) return;
    const rawStatus = normalized;
    // TALK/ACT already handled HESITANT (applied or on consecutive-round cooldown).
    // A trailing status echo must not refresh it or emit a duplicate notice.
    if (
        state.contextualCombat &&
        isEnemy &&
        rawStatus === 'HESITANT' &&
        state.combat?.pending?.action === 'TALK' &&
        (hasStatus(target, rawStatus) ||
            target.hesitantRound === state.combat.round - 1 ||
            target.hesitantSkipRound === state.combat.round - 1)
    ) return;
    if (rawStatus === 'FEAR' && state.combat && R.enemyBattleClass(target, state.combat.cls) !== 'NORMAL BATTLE' && isEnemy) {
        say(events, 'warn', 'FEAR does not work on MINI-BOSS or stronger enemies.');
        return;
    }
    const lastActedName = state.combat?.acted?.length ? state.combat.acted[state.combat.acted.length - 1] : null;
    const actor = data.actor
        ? findMember(state, data.actor)
        : (state.combat?.pending?.actor ? findMember(state, state.combat.pending.actor) : null) ??
          (lastActedName ? findMember(state, lastActedName) : null) ??
          currentActor(state);
    const { status, escalatedFrom, blockedBy } = applyStatusEffect(state, target, rawStatus, turns, {
        actor,
        markFresh: markFresh ?? !(isEnemy && rawStatus === 'HESITANT' && state.combat?.phase === 'player'),
    });
    if (blockedBy) {
        say(events, 'good', `${target.name}'s ${blockedBy} protected against ${status}!`);
        return;
    }
    say(
        events,
        'info',
        escalatedFrom
            ? `${target.name}: ${escalatedFrom} escalated to ${status} (${turns} turn${turns > 1 ? 's' : ''}).`
            : `${target.name} is ${status} (${turns} turn${turns > 1 ? 's' : ''}).`,
    );
}

/** Most HP a healing item from the story may restore: half the PC's max HP. */
export function itemHealCap(state) {
    return Math.max(R.MIN_ITEM_HEAL_CAP, Math.round(state.party[0].maxHp * R.ITEM_HEAL_CAP));
}

// ---------- weapons, armor & accessories ----------

const SLOT_ALIASES = {
    weapon: 'weapon',
    melee: 'weapon',
    mainhand: 'weapon',
    blade: 'weapon',
    sword: 'weapon',
    dagger: 'weapon',
    knife: 'weapon',
    axe: 'weapon',
    spear: 'weapon',
    lance: 'weapon',
    halberd: 'weapon',
    staff: 'weapon',
    wand: 'weapon',
    mace: 'weapon',
    hammer: 'weapon',
    club: 'weapon',
    katana: 'weapon',
    scythe: 'weapon',
    whip: 'weapon',
    gauntlet: 'weapon',
    claws: 'weapon',
    ranged: 'ranged',
    range: 'ranged',
    rangedweapon: 'ranged',
    sidearm: 'ranged',
    firearm: 'ranged',
    bow: 'ranged',
    longbow: 'ranged',
    shortbow: 'ranged',
    crossbow: 'ranged',
    gun: 'ranged',
    handgun: 'ranged',
    pistol: 'ranged',
    revolver: 'ranged',
    rifle: 'ranged',
    shotgun: 'ranged',
    carbine: 'ranged',
    musket: 'ranged',
    arquebus: 'ranged',
    smg: 'ranged',
    sniper: 'ranged',
    blaster: 'ranged',
    cannon: 'ranged',
    sling: 'ranged',
    slingshot: 'ranged',
    blowgun: 'ranged',
    shuriken: 'ranged',
    kunai: 'ranged',
    chakram: 'ranged',
    javelin: 'ranged',
    boomerang: 'ranged',
    throwing: 'ranged',
    armor: 'armor',
    armour: 'armor',
    chest: 'armor',
    body: 'armor',
    plate: 'armor',
    mail: 'armor',
    chainmail: 'armor',
    leather: 'armor',
    robe: 'armor',
    coat: 'armor',
    jacket: 'armor',
    vest: 'armor',
    shield: 'armor',
    buckler: 'armor',
    helm: 'armor',
    helmet: 'armor',
    cuirass: 'armor',
    brigandine: 'armor',
    suit: 'armor',
    accessory: 'accessory',
    acc: 'accessory',
    charm: 'accessory',
    ring: 'accessory',
    amulet: 'accessory',
    necklace: 'accessory',
    pendant: 'accessory',
    talisman: 'accessory',
    trinket: 'accessory',
    relic: 'accessory',
    bracelet: 'accessory',
    cloak: 'accessory',
    cape: 'accessory',
    belt: 'accessory',
    boots: 'accessory',
    gloves: 'accessory',
    ribbon: 'accessory',
    earring: 'accessory',
    badge: 'accessory',
    brooch: 'accessory',
    orb: 'accessory',
    ward: 'accessory',
};

const TIER_ALIASES = {
    common: 'common',
    basic: 'common',
    starter: 'common',
    rusty: 'common',
    worn: 'common',
    poor: 'common',
    crude: 'common',
    simple: 'common',
    '1': 'common',
    uncommon: 'uncommon',
    fine: 'uncommon',
    good: 'uncommon',
    sturdy: 'uncommon',
    steel: 'uncommon',
    reinforced: 'uncommon',
    quality: 'uncommon',
    '2': 'uncommon',
    rare: 'rare',
    masterwork: 'rare',
    superior: 'rare',
    enchanted: 'rare',
    blessed: 'rare',
    cursed: 'rare',
    elite: 'rare',
    '3': 'rare',
    epic: 'epic',
    legendary: 'epic',
    mythic: 'epic',
    artifact: 'epic',
    relic: 'epic',
    divine: 'epic',
    supreme: 'epic',
    '4': 'epic',
};

const RANGED_NAME_RE =
    /\b(longbow|shortbow|greatbow|warbow|crossbow|arbalest|bow|gun|handgun|pistol|revolver|magnum|derringer|rifle|shotgun|scattergun|blunderbuss|carbine|musket|arquebus|smg|submachine|sniper|anti-materiel|antimateriel|railgun|gauss|minigun|gatling|lmg|machine\s+gun|flamethrower|grenade\s+launcher|rocket\s+launcher|rpg-?7|bazooka|blaster|cannon|sidearm|firearm|glock|makarov|beretta|luger|walther|tokarev|colt|remington|mossberg|spas(?:-?12)?|benelli|saiga|winchester|mosin|garand|dragunov|barrett|deagle|desert\s+eagle|ak-?47|ak-?74|akm|ar-?15|m4a1|m16|mp5|mp7|p90|uzi|mac-?10|slingshot|sling|blowgun|shuriken|kunai|chakram|javelin|boomerang|throwing\s+(?:knives|knife|daggers|dagger|axes|axe|stars|star|darts|dart))\b/i;
const WEAPON_NAME_RE =
    /\b(greatsword|claymore|zweihander|odachi|nodachi|katana|sword|blade|brand|machete|dagger|stiletto|dirk|shiv|switchblade|pocketknife|knife|greataxe|battleaxe|hatchet|tomahawk|axe|pike|spear|lance|halberd|glaive|poleaxe|bardiche|staff|quarterstaff|wand|warhammer|sledgehammer|maul|mace|hammer|crowbar|club|scythe|chainsaw|whip|crop|rapier|saber|sabre|scimitar|cutlass|flail|trident|claws|knuckles|baton|tonfa|taser|stun\s+baton|fang)\b/i;
const ARMOR_NAME_RE =
    /\b(armor|armour|plate|mail|cuirass|brigandine|kevlar|flak|ballistic\s+vest|vest|coat|jacket|robe|tunic|shield|buckler|aegis|helm|helmet|greaves|hauberk)\b/i;
const ACCESSORY_NAME_RE =
    /\b(ring|charm|amulet|talisman|pendant|necklace|trinket|relic|bracelet|cloak|cape|mantle|belt|sash|ribbon|brooch|badge|earring|orb|totem|idol|ward)\b/i;

/** Non-weapon ammo, magazines, attachments, holsters, cases, parts, or non-weapon tools that mention a firearm/weapon noun. */
const NON_GEAR_ITEM_RE =
    /\b((?:hair|silk|ribbon|satin|decorative|gift|velvet|lace)[ -]bows?|bow[ -]ties?|ammo|ammunition|magazines?|mags?|clips?|shells?|rounds?|bullets?|cartridges?|arrows?|bolts?|quivers?|pellets?|slugs?|canisters?|fuel|cells?|batter(?:y|ies)|holsters?|scabbards?|sheaths?|scopes?|sights?|optics?|suppressors?|silencers?|muzzles?|barrels?|stocks?|grips?|triggers?|receivers?|frames?|springs?|pins?|cases?|crates?|boxes?|chests?|lockers?|safes?|racks?|stands?|mounts?|straps?|(?:rifle|gun|shotgun|carbine|weapon)\s+slings?|parts?|pieces?|scraps?|shards?|fragments?|hilt|pommel|casing|powder|manual|schematic|blueprint|license|permit|cleaning|oil|kit|toy|replicas?|props?|models?|ornaments?|statues?|paintball|airsoft|(?:water|squirt|glue|caulk|radar|massage)\s+guns?|(?:butter|plastic|putty|palette)\s+knives?|(?:butter|plastic|putty|palette)\s+knife|broken|ruined)\b/i;

/**
 * Physical weapon caliber / weight class modifier applied when rolling omitted weapon ATK:
 *   +4 = heavy ordnance / sniper / anti-materiel / railgun / cannon / LMG / launcher (common +6..7)
 *   +2 = heavy 2H / shotgun / rifle / carbine / magnum / revolver / crossbow / longbow (common +4..5)
 *    0 = standard sidearm / pistol / SMG / 1H sword / axe / spear / shortbow (common +2..3)
 *   -1 = light / holdout knife / dagger / baton / wand / whip / thrown / slingshot (common +1..2)
 */
function inferWeaponWeightBonus(name) {
    if (
        /\b(sniper|anti-materiel|antimateriel|barrett|50-?cal|\.50\s*cal|awp|dragunov|svd|railgun|gauss|cannon|minigun|gatling|lmg|machine\s+gun|m249|m60|rpk|pkm|grenade\s+launcher|rocket\s+launcher|rpg-?7|bazooka|missile|flamethrower|heavy\s+flamer|anti-tank|antitank)\b/i.test(
            name,
        ) &&
        !/\bhand\s+cannon\b/i.test(name)
    ) {
        return 4;
    }
    if (
        /\b(shotgun|scattergun|buckshot|blunderbuss|remington|mossberg|spas(?:-?12)?|benelli|saiga|double-barrel|sawed-off|sawn-off|coach\s+gun|revolver|magnum|\.357|\.44|deagle|desert\s+eagle|hand\s+cannon|rifle|carbine|marksman|dmr|ak-?47|ak-?74|akm|ar-?15|m4a1|\bm4\b|m16|scar|fal|galil|famas|aug|sks|mosin|garand|kar98|winchester|lever-action|bolt-action|musket|arquebus|crossbow|arbalest|longbow|greatbow|warbow|compound\s+bow|plasma|laser|pulse|greatsword|claymore|zweihander|bastard\s+sword|katana|odachi|nodachi|greataxe|battleaxe|executioner|warhammer|maul|sledgehammer|halberd|glaive|poleaxe|bardiche|pike|lance|scythe|chainsaw)\b/i.test(
            name,
        )
    ) {
        return 2;
    }
    if (
        /\b(dagger|stiletto|dirk|shiv|switchblade|pocketknife|knife|scalpel|knuckles|claws|wand|baton|tonfa|taser|whip|crop|cane|derringer|holdout|slingshot|sling|blowgun|shuriken|kunai|dart|throwing)\b/i.test(
            name,
        )
    ) {
        return -1;
    }
    return 0;
}

const GEAR_NOUN_RE = new RegExp(
    `(${RANGED_NAME_RE.source}|${WEAPON_NAME_RE.source}|${ARMOR_NAME_RE.source}|${ACCESSORY_NAME_RE.source})`,
    'i',
);
const ITEM_ADJ_RE =
    /^(leather|plate|chain|scale|iron|steel|bronze|copper|silver|gold|golden|mithril|mythril|adamant|adamantine|dragon|dragonscale|bone|wood|wooden|cloth|silk|linen|padded|studded|quilted|heavy|light|medium|power|combat|tactical|military|kevlar|ballistic|custom|body|battle|mage|arcane|holy|dark|shadow|royal|knight|scrap|chitin|fur|hide|secret|ancient|improvised|magic|cursed|blessed|enchanted|masterwork|fine|sturdy|reinforced|common|uncommon|rare|epic|legendary|mythic)$/i;

function isTruthyEquipFlag(val) {
    if (val === true) return true;
    if (typeof val === 'string') {
        const s = val.trim();
        return Boolean(s && !/^(false|no|0|none|null)$/i.test(s));
    }
    return false;
}

function pickSlotString(val) {
    return typeof val === 'string' && val.trim() && !isBoolTrue(val) && !isBoolFalse(val) ? val : '';
}

function extractGearTagName(data) {
    if (!data || typeof data !== 'object') return { name: '', inferredSlot: undefined };
    const primary = cleanItemName(data.item, 40) || cleanItemName(data.name, 40);
    if (primary) return { name: primary, inferredSlot: data.slot };
    const w = cleanItemName(pickSlotString(data.weapon), 40);
    if (w) return { name: w, inferredSlot: data.slot ?? 'weapon' };
    const rg = cleanItemName(pickSlotString(data.ranged), 40);
    if (rg) return { name: rg, inferredSlot: data.slot ?? 'ranged' };
    const a = cleanItemName(pickSlotString(data.armor), 40);
    if (a) return { name: a, inferredSlot: data.slot ?? 'armor' };
    const acc = cleanItemName(pickSlotString(data.accessory), 40);
    if (acc) return { name: acc, inferredSlot: data.slot ?? 'accessory' };
    return { name: '', inferredSlot: data.slot };
}

function parseInflictStatus(raw, { nsfw = true } = {}) {
    const cleaned = cleanText(raw, 24).toUpperCase().replace(/\s+/g, '-');
    if (!cleaned) return null;
    const pool = nsfw ? [...R.ENEMY_STATUSES, ...R.NSFW_ENEMY_STATUSES] : R.ENEMY_STATUSES;
    const allEnemyStatuses = pool.filter((s) => s !== 'GUARDED');
    return allEnemyStatuses.includes(cleaned) ? cleaned : null;
}

function parseResistList(raw, { nsfw = true } = {}) {
    if (!raw) return [];
    const list = Array.isArray(raw) ? raw : String(raw).split(/[,/|;]+/);
    const allDebuffs = nsfw ? [...R.PARTY_DEBUFFS, ...R.NSFW_PARTY_DEBUFFS] : R.PARTY_DEBUFFS;
    return [
        ...new Set(
            list
                .map((s) => cleanText(s, 24).toUpperCase().replace(/\s+/g, '-'))
                .filter((s) => allDebuffs.includes(s)),
        ),
    ].slice(0, 3);
}

function hasExplicitGearStats(data) {
    const rawTier = cleanText(data.tier ?? data.rarity ?? data.quality, 20)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
    return (
        (toInt(data.atk ?? data.attack) ?? 0) > 0 ||
        (toInt(data.def ?? data.defense) ?? 0) > 0 ||
        parseInflictStatus(data.inflict ?? data.onHit ?? data.on_hit) !== null ||
        parseResistList(data.resist ?? data.resists ?? data.ward ?? data.immune ?? data.protects).length > 0 ||
        Boolean(rawTier && Object.hasOwn(TIER_ALIASES, rawTier))
    );
}

function resolveGearSlot(data, name, { forceGear = false } = {}) {
    if (!forceGear && (data.slot === null || isBoolTrue(data.consumable))) return null;
    const rawSlot = cleanText(data.slot ?? data.type ?? data.kind, 24)
        .toLowerCase()
        .replace(/[^a-z]/g, '');
    if (!forceGear && (['none', 'item', 'prop', 'quest', 'consumable'].includes(rawSlot))) return null;
    if (rawSlot && Object.hasOwn(SLOT_ALIASES, rawSlot)) return SLOT_ALIASES[rawSlot];
    if (isBoolTrue(data.ranged)) return 'ranged';
    if (isBoolTrue(data.weapon)) return 'weapon';
    if (isBoolTrue(data.armor)) return 'armor';
    if (isBoolTrue(data.accessory)) return 'accessory';

    const isUnambiguousWeapon =
        !NON_GEAR_ITEM_RE.test(name) && (RANGED_NAME_RE.test(name) || WEAPON_NAME_RE.test(name));
    const hasGearHints = forceGear || isTruthyEquipFlag(data.equip) || hasExplicitGearStats(data) || isUnambiguousWeapon;
    if (!hasGearHints) return null;

    if (!NON_GEAR_ITEM_RE.test(name)) {
        if (RANGED_NAME_RE.test(name)) return 'ranged';
        if (WEAPON_NAME_RE.test(name)) return 'weapon';
    } else if (!forceGear && !isTruthyEquipFlag(data.equip) && !hasExplicitGearStats(data)) {
        return null;
    }
    if (ARMOR_NAME_RE.test(name)) return 'armor';
    if (ACCESSORY_NAME_RE.test(name)) return 'accessory';
    if (RANGED_NAME_RE.test(name)) return 'ranged';
    if (WEAPON_NAME_RE.test(name)) return 'weapon';
    if ((toInt(data.atk ?? data.attack) ?? 0) > 0 || parseInflictStatus(data.inflict ?? data.onHit ?? data.on_hit))
        return 'weapon';
    if ((toInt(data.def ?? data.defense) ?? 0) > 0) return 'armor';
    return 'accessory';
}

function resolveGearTier(data, name, dropTier = null) {
    const raw = cleanText(data.tier ?? data.rarity ?? data.quality, 20)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
    if (raw && Object.hasOwn(TIER_ALIASES, raw)) return TIER_ALIASES[raw];
    if (dropTier && R.EQUIP_TIERS.includes(dropTier)) return dropTier;
    if (/\b(legendary|mythic|divine|supreme|artifact|dragon|omega|quantum)\b/i.test(name)) return 'epic';
    if (
        /\b(rare|masterwork|master-crafted|enchanted|blessed|cursed|arcane|runed|spec-ops|prototype|experimental|armor-piercing|high-caliber|titanium)\b/i.test(
            name,
        )
    ) {
        return 'rare';
    }
    if (
        /\b(fine|steel|sturdy|reinforced|silver|tempered|tactical|military|custom|precision|hardened|composite|kevlar|ballistic)\b/i.test(
            name,
        )
    ) {
        return 'uncommon';
    }
    return 'common';
}

function inferInflictFromName(name, tier, nsfw) {
    if (/\b(flame|fire|fiery|ember|blaz|scorch|infern|magma|pyro|sun|incendiar)/i.test(name)) return 'BURNING';
    if (/\b(poison|venom|toxic|viper|blight|plague)/i.test(name)) return 'POISONED';
    if (/\b(frost|ice|icy|chill|rime|glaci|cryo|winter|snow)/i.test(name)) return 'CHILLED';
    if (/\b(bleed|blood|serrat|barb|razor|thorn|jagged|crimson|hollow-?point)/i.test(name)) return 'BLEEDING';
    if (/\b(corrod|acid|rust|caustic)/i.test(name)) return 'CORRODED';
    if (/\b(flash|blind|shadow|smoke|dusk)/i.test(name)) return 'BLINDED';
    if (/\b(stun|thunder|shock|taser|volt|voltaic|electr|lightning|storm)/i.test(name))
        return tier === 'rare' || tier === 'epic' ? 'STUNNED' : 'SHOCKED';
    if (nsfw && /\b(lust|succub|aphrodis|pheromon|vibrat|tentacle|pleasur|siren)/i.test(name))
        return tier === 'rare' || tier === 'epic' ? 'LUST-DRUNK' : 'TEASED';
    return null;
}

function inferResistFromName(name, nsfw) {
    const out = [];
    if (/\b(fire|flame|dragon|salamander|ash|ember|magma)/i.test(name)) out.push('BURNING');
    if (/\b(antivenom|antidote|poison|venom|serpent|plague|purity)/i.test(name)) out.push('POISONED');
    if (/\b(frost|fur|warm|thermal|winter|ice|hearth)/i.test(name)) out.push('CHILLED');
    if (/\b(coagul|staunch|iron|steel|plate|mail|kevlar|ballistic)/i.test(name)) out.push('BLEEDING');
    if (/\b(clarity|mind|silver|focus|will|steadfast|courage)/i.test(name)) out.push('RATTLED');
    if (/\b(goggles|visor|clear|sight|lens)/i.test(name)) out.push('BLINDED');
    if (/\b(vocal|song|bard|voice|bell)/i.test(name)) out.push('SILENCED');
    if (/\b(rubber|insulat|ground|faraday|storm)/i.test(name)) out.push('CONCUSSED');
    if (nsfw && /\b(chast|modest|pure|ward|sanct)/i.test(name)) out.push('STRIPPED', 'AROUSED');
    return [...new Set(out)].slice(0, 2);
}

/**
 * Builds and clamps initial weapon/armor/accessory stats. Uses AI-supplied values when given
 * (clamped to level/slot balance limits) and deterministically rolls missing values via rng,
 * scaling weapon rolls by both rarity tier and physical weapon caliber/weight class.
 */
function buildGearItem(
    state,
    data,
    rng,
    { uncapped = state?.codeGearScaling === false, forceGear = false, dropTier = null, ownerLv = null } = {},
) {
    const name = cleanItemName(data.item ?? data.name, 40);
    if (!name) return null;
    const slot = resolveGearSlot(data, name, { forceGear });
    if (!slot) return null;
    const tier = resolveGearTier(data, name, dropTier);
    const ranges = R.GEAR_TIER_RANGES[tier];
    const targetOwner = resolveEquipTarget(state, data);
    const refLv = ownerLv ?? (targetOwner ? getMemberLv(targetOwner, state) : getLv(state));
    const lvScale = Math.min(10, Math.floor((Math.max(1, refLv) - 1) / 2));

    const maxAtk = uncapped
        ? 50
        : slot === 'weapon' || slot === 'ranged'
          ? 10 + lvScale * 2
          : slot === 'accessory'
            ? 4 + lvScale
            : 3 + Math.floor(lvScale / 2);
    const maxDef = uncapped ? R.MAX_TOTAL_DEF : slot === 'armor' ? 5 : slot === 'accessory' ? 3 : 2;

    const allowNsfw = Boolean(state?.nsfw);
    let inflict = parseInflictStatus(data.inflict ?? data.onHit ?? data.on_hit, { nsfw: allowNsfw });
    let resist = parseResistList(data.resist ?? data.resists ?? data.ward ?? data.immune ?? data.protects, {
        nsfw: allowNsfw,
    });

    const rawAtk = toInt(data.atk ?? data.attack);
    const rawDef = toInt(data.def ?? data.defense);

    const statusRolls = ['BLEEDING', 'EXPOSED', 'OFF-BALANCE', 'BURNING', 'CHILLED', 'POISONED', 'CORRODED', 'SHOCKED'];
    const resistRolls = ['BLEEDING', 'BURNING', 'POISONED', 'CHILLED', 'RATTLED', 'BLINDED', 'SUNDERED', 'SILENCED', 'CONCUSSED'];

    if (!inflict && (slot === 'weapon' || slot === 'ranged')) {
        inflict = inferInflictFromName(name, tier, state.nsfw);
        if (!inflict && (tier === 'rare' || tier === 'epic') && rng() < (tier === 'epic' ? 0.65 : 0.35)) {
            inflict = statusRolls[Math.floor(rng() * statusRolls.length)];
        }
    }
    if (!resist.length && (slot === 'armor' || slot === 'accessory')) {
        resist = inferResistFromName(name, state.nsfw);
        if (!resist.length) {
            const rollWard =
                slot === 'accessory'
                    ? tier !== 'common' || (rawAtk === null && rawDef === null && rng() < 0.5)
                    : (tier === 'rare' || tier === 'epic') && rng() < (tier === 'epic' ? 0.75 : 0.45);
            if (rollWard) resist = [resistRolls[Math.floor(rng() * resistRolls.length)]];
        }
    }

    let atk = rawAtk;
    let def = rawDef;
    if (slot === 'weapon' || slot === 'ranged') {
        if (atk === null) {
            const weightBonus = inferWeaponWeightBonus(name);
            const lo = Math.max(1, ranges.weaponAtk[0] + weightBonus);
            const hi = Math.max(lo, ranges.weaponAtk[1] + weightBonus);
            atk = rollInt(rng, lo, hi) + lvScale;
        }
        if (def === null) def = 0;
        if (atk <= 0 && def <= 0 && !inflict) atk = 1;
    } else if (slot === 'armor') {
        if (def === null) def = rollInt(rng, ranges.armorDef[0], ranges.armorDef[1]);
        if (atk === null) atk = 0;
        if (def <= 0 && atk <= 0 && !resist.length) def = 1;
    } else {
        // accessory
        if (atk === null && def === null) {
            if (/\b(power|strength|fury|fang|berserk|war|strike|blade|blood|slayer)\b/i.test(name)) {
                atk = rollInt(rng, ranges.accStat[0], ranges.accStat[1]);
                def = 0;
            } else {
                def = rollInt(rng, ranges.accStat[0], ranges.accStat[1]);
                atk = 0;
            }
        } else {
            atk = atk ?? 0;
            def = def ?? 0;
        }
        if (!inflict && atk > 0) inflict = inferInflictFromName(name, tier, state.nsfw);
    }

    atk = clamp(atk, 0, maxAtk);
    def = clamp(def, 0, maxDef);
    const chance = inflict ? clamp(toInt(data.chance ?? data.proc) ?? ranges.chance, 15, uncapped ? 100 : 75) : 0;

    return {
        name,
        qty: 0,
        slot,
        tier,
        atk,
        def,
        inflict,
        chance,
        resist,
        heal: 0,
        cure: false,
        status: null,
        consumable: false,
    };
}

function findKnownGearTemplate(state, name) {
    const key = identityKey(name);
    if (!key) return null;
    const inInv = state.inventory.find((entry) => entry.slot && identityKey(entry.name) === key);
    if (inInv) return inInv;
    for (const member of state.party) {
        for (const eq of equippedItems(member)) {
            if (identityKey(eq.name) === key) return eq;
        }
    }
    return null;
}

function returnGearToInventory(state, gearItem) {
    if (!gearItem || !gearItem.name) return;
    const existing = state.inventory.find((entry) => identityKey(entry.name) === identityKey(gearItem.name));
    if (existing) {
        if (!existing.slot && !existing.consumable && !existing.heal && !existing.cure && !existing.status) {
            Object.assign(existing, { ...cloneGearItem(gearItem), name: existing.name, qty: existing.qty });
        }
        existing.qty = Math.min(MAX_ITEM_QTY, existing.qty + 1);
    } else {
        state.inventory.push({ ...cloneGearItem(gearItem), qty: 1 });
    }
}

function resolveEquipTarget(state, data) {
    if (typeof data.equip === 'string') {
        const trimmed = cleanQueryName(data.equip, 40);
        if (trimmed && !/^(true|yes|1)$/i.test(trimmed)) return findMember(state, trimmed);
    }
    const targetQuery = cleanQueryName(data.target, 40);
    if (targetQuery) return findMember(state, targetQuery);
    return state.party[0];
}

function doGive(
    state,
    data,
    events,
    { uncapped = state?.codeGearScaling === false, rng = null, dropTier = null } = {},
) {
    const name = cleanItemName(data.item ?? data.name, 40);
    if (!name) return;
    const dice = rng ?? makeRng(hashString(`give|${name}|${state.level}`));
    const qty = clamp(toInt(data.qty ?? data.quantity) ?? 1, 1, uncapped ? MAX_ITEM_QTY : 99);
    const wantsHeal = isBoolTrue(data.heal) || (toInt(data.heal) ?? 0) > 0;
    const wantsCure = isBoolTrue(data.cure);
    const offense = !wantsHeal && !wantsCure && !isBoolFalse(data.consumable) &&
        !R.PARTY_BUFFS.includes(cleanText(data.status, 24).toUpperCase()) && offensiveFields(name, data);
    const key = identityKey(name);
    let item = state.inventory.find((entry) => identityKey(entry.name) === key);
    if (offense && !item && !findKnownGearTemplate(state, name)) {
        item = { name, qty: 0, heal: 0, cure: false, status: null, consumable: true, ...offense };
        state.inventory.push(item);
    }
    if (item && !item.slot && !item.consumable && !item.heal && !item.cure && !item.status && !wantsHeal && !wantsCure) {
        const upgraded = buildGearItem(state, { ...data, item: item.name }, dice, { uncapped, dropTier });
        if (upgraded) Object.assign(item, { ...upgraded, qty: item.qty });
    }
    if (!item) {
        const knownGear = findKnownGearTemplate(state, name);
        const gear =
            knownGear
                ? { ...cloneGearItem(knownGear), qty: 0 }
                : !wantsHeal && !wantsCure
                  ? buildGearItem(state, { ...data, item: name }, dice, { uncapped, dropTier })
                  : null;
        if (gear) {
            item = gear;
        } else {
            const explicitHeal =
                typeof data.heal === 'boolean' || /^(true|false|yes|no)$/i.test(String(data.heal ?? '').trim())
                    ? null
                    : toInt(data.heal);
            let heal = clamp(explicitHeal && explicitHeal > 0 ? explicitHeal : wantsHeal ? itemHealCap(state) : 0, 0, 999);
            const cap = itemHealCap(state);
            if (!uncapped && heal > cap) {
                say(events, 'warn', `${name} would heal ${heal}; items heal at most ${cap} (half the PC's max HP).`);
                heal = cap;
            }
            const status = cleanText(data.status, 20).toUpperCase();
            const allowedGiveBuffs = state.nsfw ? [...R.PARTY_BUFFS, ...R.NSFW_PARTY_BUFFS] : R.PARTY_BUFFS;
            const buffStatus = allowedGiveBuffs.includes(status) ? status : null;
            item = {
                name,
                qty: 0,
                heal,
                cure: wantsCure,
                status: buffStatus,
                consumable:
                    data.consumable === undefined || data.consumable === null
                        ? Boolean(heal || wantsCure || buffStatus)
                        : !isBoolFalse(data.consumable),
            };
        }
        state.inventory.push(item);
    }
    item.qty = Math.min(MAX_ITEM_QTY, item.qty + qty);
    const statLabel = item.offense ? ' (' + offensiveLabel(item, state.codeAutoStatuses) + ')'
        : item.slot ? ` (${item.slot}: ${R.formatGearStats(item, { showMitigation: true })})` : '';
    say(events, 'good', `Got ${item.name}${qty > 1 ? ` ×${qty}` : ''}${statLabel}.`);

    if (item.slot && isTruthyEquipFlag(data.equip)) {
        const target = resolveEquipTarget(state, data);
        if (target) doEquip(state, { item: item.name, target: target.name }, dice, events, { uncapped });
    }
}

function doEquip(
    state,
    data,
    rng,
    events,
    { uncapped = state?.codeGearScaling === false, dropTier = null } = {},
) {
    const targetName = cleanQueryName(data.target ?? data.member ?? data.actor, 40);
    const target = targetName ? findMember(state, targetName) : state.party[0];
    if (!target) {
        say(events, 'warn', `EQUIP: unknown party member "${targetName || '?'}".`);
        return;
    }
    const { name, inferredSlot: inferredSlotFromKey } = extractGearTagName(data);
    if (!name) return;
    const targetLv = getMemberLv(target, state);
    const dice = rng ?? makeRng(hashString(`equip|${target.name}|${name}|${targetLv}`));
    const eq = ensureEquipment(target);

    let gearToEquip = null;
    let transferredFrom = null;
    const invItem = findItem(state, name, { allowShorthand: !hasExplicitGearStats(data) });
    if (invItem) {
        if (!invItem.slot) {
            if (invItem.consumable || invItem.heal > 0 || invItem.cure || invItem.status) {
                say(events, 'warn', `${invItem.name} is a consumable item and cannot be equipped.`);
                return;
            }
            gearToEquip = buildGearItem(
                state,
                { ...data, item: invItem.name, slot: inferredSlotFromKey },
                dice,
                { uncapped, forceGear: true, dropTier, ownerLv: targetLv },
            );
            if (gearToEquip && invItem.qty > 1) {
                Object.assign(invItem, { ...cloneGearItem(gearToEquip), qty: invItem.qty });
            }
        } else {
            gearToEquip = { ...cloneGearItem(invItem), qty: 1 };
        }
        invItem.qty -= 1;
        state.inventory = state.inventory.filter((entry) => entry.qty > 0);
    } else {
        const alreadyOnTarget = equippedItems(target).find((item) => identityKey(item.name) === identityKey(name));
        if (alreadyOnTarget) {
            say(events, 'info', `${target.name} already has ${alreadyOnTarget.name} equipped.`);
            return;
        }
        for (const other of state.party) {
            if (other === target) continue;
            const otherEq = ensureEquipment(other);
            const heldSlot = R.EQUIP_SLOTS.find((s) => otherEq[s] && identityKey(otherEq[s].name) === identityKey(name));
            if (heldSlot) {
                gearToEquip = { ...cloneGearItem(otherEq[heldSlot]), qty: 1 };
                otherEq[heldSlot] = null;
                transferredFrom = other.name;
                break;
            }
        }
        if (!gearToEquip) {
            const known = findKnownGearTemplate(state, name);
            gearToEquip = known
                ? { ...cloneGearItem(known), qty: 1 }
                : buildGearItem(
                      state,
                      { ...data, item: name, slot: inferredSlotFromKey },
                      dice,
                      { uncapped, forceGear: true, dropTier, ownerLv: targetLv },
                  );
        }
    }
    if (!gearToEquip || !gearToEquip.slot) return;

    const slot = gearToEquip.slot;
    const prev = eq[slot];
    if (prev) returnGearToInventory(state, prev);
    eq[slot] = { ...gearToEquip, qty: 1 };

    const purged = [];
    for (const st of eq[slot].resist ?? []) {
        if (st === 'EXHAUSTED') delete target.wounded;
        if (hasStatus(target, st)) {
            useUp(target, st);
            purged.push(st);
        }
    }
    const summary = R.formatGearStats(eq[slot], { showMitigation: true });
    say(
        events,
        'good',
        `${target.name} equipped ${eq[slot].name} (${slot}${summary ? `: ${summary}` : ''})${transferredFrom ? ` — transferred from ${transferredFrom}` : ''}${prev ? ` — unequipped ${prev.name}` : ''}${purged.length ? ` — cleared ${purged.join(', ')}` : ''}.`,
    );
}

function doUnequip(state, data, events) {
    const targetName = cleanQueryName(data.target ?? data.member ?? data.actor, 40);
    const target = targetName ? findMember(state, targetName) : state.party[0];
    if (!target) {
        say(events, 'warn', `UNEQUIP: unknown party member "${targetName || '?'}".`);
        return;
    }
    const eq = ensureEquipment(target);
    const rawSlot = cleanQueryName(data.slot ?? data.item ?? data.name, 40);
    if (!rawSlot) return;
    if (/^all$/i.test(rawSlot.trim())) {
        const removed = [];
        for (const s of R.EQUIP_SLOTS) {
            if (eq[s]) {
                returnGearToInventory(state, eq[s]);
                removed.push(eq[s].name);
                eq[s] = null;
            }
        }
        if (removed.length) say(events, 'info', `${target.name} unequipped ${removed.join(', ')}.`);
        else say(events, 'warn', `${target.name} has nothing equipped.`);
        return;
    }
    const slotAlias = SLOT_ALIASES[rawSlot.toLowerCase().replace(/[^a-z]/g, '')];
    let slot = slotAlias && R.EQUIP_SLOTS.includes(slotAlias) ? slotAlias : null;
    if (!slot) {
        const matched = findMatchingItem(equippedItems(target), rawSlot);
        if (matched) slot = matched.slot;
    }
    if (!slot || !eq[slot]) {
        say(events, 'warn', `${target.name} does not have "${rawSlot}" equipped.`);
        return;
    }
    const prev = eq[slot];
    eq[slot] = null;
    returnGearToInventory(state, prev);
    say(events, 'info', `${target.name} unequipped ${prev.name}.`);
}

function doTake(state, data, events) {
    const query = data.item ?? data.name;
    const item = findItem(state, query);
    if (item) {
        const qty = clamp(toInt(data.qty ?? data.quantity) ?? 1, 1, MAX_ITEM_QTY);
        const removed = Math.min(qty, item.qty);
        item.qty -= removed;
        state.inventory = state.inventory.filter((entry) => entry.qty > 0);
        say(events, 'info', `Lost ${item.name}${removed > 1 ? ` ×${removed}` : ''}.`);
        return;
    }
    // Fallback: check if the item being removed is currently equipped on a party member.
    for (const member of state.party) {
        const eq = ensureEquipment(member);
        const matched = findMatchingItem(equippedItems(member), query);
        if (matched && eq[matched.slot] === matched) {
            eq[matched.slot] = null;
            say(events, 'info', `Lost ${matched.name} (unequipped from ${member.name}).`);
            return;
        }
    }
    say(events, 'warn', `Could not remove "${cleanQueryName(query, 40) || '?'}": not in the inventory.`);
}

// One completed shop exchange. Validate both sides before touching either
// ledger. Use exact bag names for sales, never a similarly named equipped item.
function doTrade(state, data, rng, events, { scene = null } = {}) {
    const label = data.item ?? data.name;
    const item = typeof label === 'string' && label.trim().length <= 40 ? cleanItemName(label) : '';
    const total = wholeAmount(data.total);
    const qty = wholeAmount(data.qty ?? data.quantity ?? 1);
    const buying = data.side === 'buy';
    const held = findItem(state, item, { allowShorthand: false });
    const reject = reason => say(events, 'warn', 'Trade canceled. ' + reason);
    if (!item || !total || !qty || (!buying && data.side !== 'sell')) {
        return reject('Use buy or sell, an exact item name, a positive quantity and a whole total price.');
    }
    const activeScene = scene ?? state.scene;
    const activeShop = findShopForScene(state.shops, activeScene);
    const day = parseDayNumber(activeScene?.date);
    if (activeShop && day !== null) applyShopRestock(activeShop, day);

    if (buying) {
        if (state.gold < total) return reject('Not enough money for ' + item + '.');
        if (qty > (state.codeGearScaling === false ? MAX_ITEM_QTY : 99) || (held?.qty ?? 0) + qty > MAX_ITEM_QTY) {
            return reject('The full quantity of ' + item + ' would exceed the item limit.');
        }
        const shopEntry = activeShop?.stock?.find((s) => identityKey(s.name) === identityKey(item)) ?? null;
        if (shopEntry && shopEntry.qty != null && shopEntry.qty < qty) {
            return reject(`${activeShop.name} only has ${shopEntry.qty}× ${shopEntry.name} left in stock.`);
        }
        const giveData = shopEntry ? { ...shopEntry, ...data, item: shopEntry.name, qty } : { ...data, item, qty };
        doGive(state, giveData, events, { rng });
        if (shopEntry && shopEntry.qty != null) shopEntry.qty = Math.max(0, shopEntry.qty - qty);
    } else {
        if (!held || held.qty < qty) return reject('Not enough ' + item + ' in the bag.');
        if (!Number.isSafeInteger(state.gold + total)) return reject('The balance would exceed the money limit.');
        const heldCopy = { ...held };
        doTake(state, { item, qty }, events);
        if (activeShop) recordShopBuyback(activeShop, heldCopy, qty, Math.max(1, Math.round(total / qty)));
    }
    doGold(state, { amount: buying ? -total : total }, events);
}

function doGold(state, data, events) {
    const amount = toInt(data.amount ?? data.value);
    if (!amount) return;
    if (amount < 0 && -amount > state.gold) {
        say(events, 'warn', `Can't spend ${R.money(-amount, state.currency)}: only ${state.gold} on hand.`);
        return;
    }
    state.gold += amount;
    say(
        events,
        amount > 0 ? 'good' : 'info',
        `${amount > 0 ? 'Got' : 'Spent'} ${R.money(Math.abs(amount), state.currency)} (now ${state.gold}).`,
    );
}

function doJoin(state, data, events, { deferTurnThisRound = false, uncapped = false, at = -1 } = {}) {
    syncPcLevel(state);
    const fromArg = cleanEntityName(data.from, 40);
    const fromFoe = fromArg
        ? exactMatches(activeEnemies(state), fromArg)[0] ??
          (state.combat ? exactMatches(state.combat.enemies.filter(e => e.state === 'yielded'), fromArg)[0] : null)
        : null;
    const raw = fromFoe ? fromFoe.name : cleanEntityName(data.name, 40);
    const revealedAs = cleanEntityName(
        fromFoe ? data.name : (data.as ?? data.realName ?? data.rename),
        40,
    );
    const exactFoe = fromFoe ?? (exactMatches(activeEnemies(state), raw)[0] ??
        (state.combat ? exactMatches(state.combat.enemies.filter(e => e.state === 'yielded'), raw)[0] : null));
    const name = exactFoe?.name ?? canonicalName(state, raw);
    // Reject duplicate roster names while preserving distinct spellings.
    if (!name || deceased(state, name) || state.party.some((member) => identityKey(member.name) === identityKey(name))) return false;
    const maxComp = getMaxCompanions(state);
    if (state.party.length > maxComp) {
        say(
            events,
            'warn',
            maxComp === 0
                ? `Solo party limit (0 companions); ${name} could not join.`
                : `The party is full (${maxComp} companion${maxComp === 1 ? '' : 's'}); ${name} could not join.`,
        );
        return false;
    }
    const pc = state.party[0];
    const pcLv = getLv(state);
    const formerFoe = state.combat
        ? findEnemy(state.combat, name, { activeOnly: true }) ??
          exactMatches(state.combat.enemies.filter(e => e.state === 'yielded'), name)[0] ??
          null
        : null;
    const actor = bindActor(state, name, at);
    const remembered = findNpcLevel(state, name);
    const explicitLv = R.parseEntityLevel(data.level ?? data.lv ?? data.tier ?? data.rank, pcLv, { uncapped });
    const joinLv = uncapped
        ? (explicitLv ?? formerFoe?.level ?? remembered?.level ?? pcLv)
        : remembered
          ? Math.max(remembered.level, formerFoe?.level ?? 0, explicitLv ?? 0)
          : (explicitLv ?? formerFoe?.level ?? pcLv);
    const joinXp = remembered && remembered.level === joinLv ? clamp(remembered.xp ?? 0, 0, R.XP_PER_LV_STEP * joinLv - 1) : 0;

    const explicitBuild = R.normalizeStatBuild(data.build ?? data.archetype);
    const joinStats =
        data.stats && typeof data.stats === 'object' && !Array.isArray(data.stats)
            ? R.sanitizeStatsForLv(data.stats, joinLv)
            : explicitBuild
              ? R.defaultStatsForLv(joinLv, explicitBuild)
              : remembered?.stats
                ? R.scaleStatsOnLevelChange(remembered.stats, remembered.level ?? joinLv, joinLv)
                : R.defaultStatsForLv(joinLv, 'balanced');
    const pcBaseHp = memberBaseHp(pc);
    const lvBonus = R.HP_PER_LV * (joinLv - 1);
    const vitBonus = characterStatsActive(state) ? R.vitHpBonus(joinStats.vit) : lvBonus;
    const defaultMaxHp = Math.max(4, Math.max(1, Math.round(pcBaseHp * R.COMPANION_HP_SHARE)) + vitBonus);
    const hpCap = uncapped ? 9999 : Math.max(Math.round(pc.maxHp * 1.5), Math.round((pcBaseHp + Math.max(lvBonus, vitBonus)) * 1.5));
    const maxHp = clamp(toInt(data.maxHp) ?? defaultMaxHp, 1, hpCap);
    const requestedJoinPos = R.normalizePosition(data.pos ?? data.position ?? data.formation);
    const joinFormation = requestedJoinPos === 'far' ? 'far' : 'near';
    const joinBattlePos =
        state.combat &&
        requestedJoinPos === 'cover' &&
        (state.combat.env === null || R.hasCoverProps(state.combat.env))
            ? 'cover'
            : joinFormation;
    const joinSkills = Array.isArray(remembered?.skills)
        ? remembered.skills.map(normalizePresetSkill).filter(Boolean).slice(0, MAX_PRESET_SKILLS)
        : [];
    const member = {
        ...makeMember(name, maxHp, false, joinLv),
        stats: joinStats,
        skills: joinSkills,
        actorId: formerFoe?.actorId ?? actor.id,
        xp: joinXp,
        lvBonus: clamp(Math.max(0, vitBonus), 0, Math.max(0, maxHp - 1)),
        momentum: 0,
        formation: joinFormation,
        pos: joinBattlePos,
    };
    state.party.push(member);
    if (!state.combat) syncPartyFormation(state);
    else collapsePositions(state, null, { quiet: true, allowNullEnv: true });
    const rival = state.nemeses?.find(n => identityKey(n.name) === identityKey(name));
    if (Array.isArray(state.nemeses)) {
        const key = identityKey(name);
        const filtered = state.nemeses.filter((n) => identityKey(n.name) !== key);
        if (filtered.length) state.nemeses = filtered;
        else delete state.nemeses;
    }
    if (state.combat) {
        if (formerFoe) {
            formerFoe.state = 'yielded';
            formerFoe.defected = true;
            clearCombatSpot(formerFoe);
            clearEngagementWith(state, formerFoe.name);
            state.combat.attacks = state.combat.attacks.filter((a) => identityKey(a.attacker) !== identityKey(formerFoe.name));
        }
        if (deferTurnThisRound && !state.combat.acted.includes(member.name)) {
            state.combat.acted.push(member.name);
        }
    }
    logNpc(state, 'party', name);
    rememberNpcLevel(state, name, joinLv, joinXp, {
        ...(rival ? { rivalOutcome: rival.outcome, rivalCount: rival.count } : {}),
        stats: joinStats,
        skills: joinSkills,
    });
    const lvNote = joinLv !== pcLv ? `LV ${joinLv} · ` : '';
    const posNote = member.pos !== 'near' ? ` · ${R.POS_LABELS[member.pos]}` : '';
    say(events, 'good', `${name} joined the party (${lvNote}HP ${maxHp}${posNote}).`);
    if (revealedAs && identityKey(revealedAs) !== identityKey(name)) {
        renameNpc(state, { from: name, to: revealedAs, public: true }, at, events);
    }
    return true;
}

function doLeave(state, data, events) {
    const enemyOnly =
        data?.targetSide === 'enemy' || data?.side === 'enemy' || (data?.enemy != null && data?.name == null);
    const query = data?.name ?? data?.enemy ?? data?.target;
    const member = !enemyOnly ? findMember(state, query) : null;
    if (member) {
        if (member.pc) return { kind: null };
        if (
            state.combat?.pending &&
            (identityKey(state.combat.pending.actor) === identityKey(member.name) ||
                state.combat.pending.payments?.some((pay) => identityKey(pay.name) === identityKey(member.name)) ||
                state.combat.pending.team?.some((n) => identityKey(n) === identityKey(member.name)))
        ) {
            refundPendingSkill(state, state.combat.pending, events);
            delete state.combat.pending;
        }
        rememberNpcLevel(state, member.name, getMemberLv(member, state), member.xp ?? 0, {
            stats: ensureMemberStats(member, state),
            skills: ensurePresetSkills(member),
        });
        for (const item of equippedItems(member)) returnGearToInventory(state, item);
        state.party = state.party.filter((m) => m !== member);
        if (state.combat) {
            state.combat.acted = state.combat.acted.filter((n) => n !== member.name);
            if (state.combat.moved) delete state.combat.moved[member.name];
        }
        say(events, 'info', `${member.name} left the party.`);
        clearEngagementWith(state, member.name);
        collapsePositions(state, events);
        return { kind: 'party', member };
    }
    if (state.combat) {
        if (state.combat.locked) {
            say(events, 'warn', 'Story-locked fight — enemies cannot flee.');
            return { kind: null };
        }
        const rawFoe = cleanQueryName(query, 40);
        if (!rawFoe) return { kind: null };
        if (/^(?:all(?:\s+(?:enemies|foes))?)$/i.test(rawFoe)) {
            const active = activeEnemies(state);
            if (!active.length) return { kind: null };
            for (const foe of active) fleeEnemy(state, foe, events);
            return { kind: 'enemy', enemies: active };
        }
        const foe = findEnemy(state.combat, rawFoe, { activeOnly: true });
        if (foe && fleeEnemy(state, foe, events)) {
            return { kind: 'enemy', enemies: [foe] };
        }
    }
    return { kind: null };
}

const INVALID_SPOT_WORDS = new Set([
    'undefined',
    'null',
    'nan',
    'true',
    'false',
    'none',
    'near',
    'far',
    'cover',
    'front',
    'back',
    'short landmark',
    'landmark',
    'spot',
    '...',
]);

function cleanSpotText(raw) {
    const s = cleanText(raw, 48).replace(/^[@:·\-—\s]+/, '').trim();
    if (!s || INVALID_SPOT_WORDS.has(s.toLowerCase())) return '';
    return s;
}

function clearCombatSpot(entity) {
    if (!entity) return;
    delete entity.spot;
    delete entity.coverProp;
    delete entity.engagedWith;
}

function clearEngagementWith(state, targetName) {
    const key = identityKey(targetName);
    if (!key) return;
    const pool = [...(state?.party ?? []), ...(state?.combat?.enemies ?? [])];
    for (const entity of pool) {
        if (!entity) continue;
        if (entity.engagedWith && identityKey(entity.engagedWith) === key) {
            delete entity.engagedWith;
            delete entity.spot;
        }
    }
}

function setEngagementSpot(entity, opponentName, verb = 'clashing with') {
    if (!entity || !opponentName) return;
    delete entity.coverProp;
    entity.spot = `${verb} ${opponentName}`.slice(0, 48);
    entity.engagedWith = opponentName;
}

function formatCoverSpot(rawSpot, matchedProp) {
    if (matchedProp) {
        if (rawSpot && /^(?:under|inside|in|beneath|within)\b/i.test(rawSpot)) return rawSpot;
        return `behind ${matchedProp}`;
    }
    if (!rawSpot) return '';
    return /^(?:behind|under|inside|in|beneath|within|at|by)\b/i.test(rawSpot) ? rawSpot : `behind ${rawSpot}`;
}

function extractFreeformLandmark(text, pos) {
    const s = String(text ?? '');
    if (pos === 'cover') {
        const m = s.match(/\b(behind|under|inside|beneath)\s+(?:the\s+|a\s+|an\s+)?([a-z0-9][a-z0-9\s'-]{1,28}?)(?=\s+(?:and|then|before|while|to|as|so)\b|[,.!?;]|$)/i);
        if (m) return `${m[1].toLowerCase()} ${m[2].trim()}`.slice(0, 44);
    } else if (pos === 'far') {
        const m = s.match(/\b(?:onto|up\s+to|up\s+on|toward|to)\s+(?:the\s+)?([a-z0-9][a-z0-9\s'-]{1,26}?(?:catwalk|balcony|ledge|ridge|rafters?|landing|stairs?|stairwell|doorway|corner|alcove|roof))(?:[,.!?;]|\s|$)/i);
        if (m) return m[1].trim().slice(0, 44);
    }
    return '';
}

function doPosition(state, data, events) {
    const rawPosVal = data?.pos ?? data?.position ?? data?.value;
    const rawSpot = cleanSpotText(data?.spot ?? data?.where ?? data?.at ?? data?.prop ?? data?.location);
    let pos = R.normalizePosition(rawPosVal);
    if (!pos && state.combat && rawSpot && (rawPosVal === undefined || rawPosVal === null || String(rawPosVal).trim() === '')) {
        const inferredCover =
            /^(?:behind|under|inside)\b/i.test(rawSpot) && R.matchCoverProp(rawSpot, state.combat.env) ? 'cover' : null;
        const fallbackWho = currentActor(state)?.name ?? state.party[0]?.name ?? 'PC';
        const target = findCombatant(state, cleanQueryName(data?.target, 40) || fallbackWho, { activeEnemiesOnly: true, side: data.targetSide });
        pos = inferredCover ?? (target?.pos ?? 'near');
    }
    if (!pos) {
        say(
            events,
            'warn',
            `POS: unknown position "${cleanQueryName(rawPosVal, 24) || '?'}" (use near, far, or cover).`,
        );
        return false;
    }
    if (!state.combat) {
        if (data.targetSide === 'enemy') return false;
        const targetQuery = cleanQueryName(data?.target, 40);
        const target = targetQuery ? findMember(state, targetQuery) : state.party[0];
        if (!target) {
            say(events, 'warn', `POS: unknown party member "${targetQuery || '?'}".`);
            return false;
        }
        if (pos === 'cover') {
            say(events, 'warn', 'COVER is only available around arena objects during combat.');
            return false;
        }
        if (pos === 'far') {
            if (state.party.length <= 1) {
                say(events, 'warn', 'Need at least 1 companion to set a Backline (FAR) formation.');
                return false;
            }
            target.formation = 'far';
            target.pos = 'far';
            const hasOtherFront = state.party.some((m) => m !== target && (m.formation ?? 'near') === 'near');
            if (!hasOtherFront) {
                const ally = state.party.find((m) => m !== target);
                if (ally) {
                    ally.formation = 'near';
                    ally.pos = 'near';
                    say(events, 'info', `${target.name} set to Backline (FAR); ${ally.name} steps up to Frontline (NEAR).`);
                    return true;
                }
            }
            say(events, 'info', `${target.name} formation set to Backline (FAR).`);
            return true;
        }
        target.formation = 'near';
        target.pos = 'near';
        say(events, 'info', `${target.name} formation set to Frontline (NEAR).`);
        return true;
    }

    const fallbackWho = currentActor(state)?.name ?? state.party[0]?.name ?? 'PC';
    const targetQuery = cleanQueryName(data?.target, 40);
    const target = findCombatant(state, targetQuery || fallbackWho, { activeEnemiesOnly: true, side: data.targetSide });
    if (!target) {
        say(events, 'warn', `POS: unknown combatant "${targetQuery || '?'}".`);
        return false;
    }
    const isEnemy = target.line !== undefined;
    if (!isEnemy && target.downed) {
        say(events, 'warn', `${target.name} is DOWNED and cannot move.`);
        return false;
    }
    const cur = target.pos ?? 'near';
    const usableProps = R.usableCoverProps(state.combat.env);
    const matchedProp =
        pos === 'cover'
            ? R.matchCoverProp(rawSpot, state.combat.env) ??
              (data?.contextText ? R.matchCoverProp(data.contextText, state.combat.env) : null) ??
              (!rawSpot ? usableProps[0] ?? null : null)
            : null;
    const nextSpot =
        pos === 'cover'
            ? formatCoverSpot(rawSpot, matchedProp)
            : rawSpot || (data?.contextText ? extractFreeformLandmark(data.contextText, pos) : '');

    if (cur === pos) {
        const spotChanged =
            (pos === 'cover' && matchedProp && matchedProp !== target.coverProp) ||
            Boolean(rawSpot && rawSpot !== (target.spot ?? ''));
        if (!spotChanged) return true;
        const pinForShift = ['BOUND', 'SUPPRESSED', 'MOUNTED'].find((st) => hasStatus(target, st));
        if (pinForShift) {
            say(events, 'warn', `${target.name} is ${pinForShift} and cannot reposition.`);
            return false;
        }
        delete target.engagedWith;
        if (pos === 'cover') {
            if (matchedProp) target.coverProp = matchedProp;
            target.spot = nextSpot;
        } else {
            delete target.coverProp;
            if (nextSpot) target.spot = nextSpot;
            else delete target.spot;
        }
        if (!isEnemy) {
            state.combat.moved ??= {};
            state.combat.moved[target.name] = pos;
            if (target.spot) {
                state.combat.movedSpot ??= {};
                state.combat.movedSpot[target.name] = target.spot;
            }
        }
        const spotBit = target.spot ? ` (${target.spot})` : '';
        say(events, 'info', `${target.name} shifted ${R.POS_LABELS[pos]}${spotBit}.`);
        return true;
    }
    const pinStatus = ['BOUND', 'SUPPRESSED', 'MOUNTED'].find((st) => hasStatus(target, st));
    if (pinStatus) {
        say(events, 'warn', `${target.name} is ${pinStatus} and cannot reposition.`);
        return false;
    }
    if (pos === 'cover' && !R.hasCoverProps(state.combat.env)) {
        say(events, 'warn', `No arena objects available for ${target.name} to take COVER.`);
        return false;
    }
    if (pos === 'far') {
        const group = isEnemy ? activeEnemies(state) : state.party.filter((m) => !m.downed);
        const hasFront = group.some((other) => other !== target && (other.pos ?? 'near') !== 'far');
        if (!hasFront) {
            say(events, 'warn', `${target.name} cannot fall back to FAR while nobody holds the frontline.`);
            return false;
        }
    }
    target.pos = pos;
    delete target.engagedWith;
    if (pos === 'cover') {
        if (matchedProp) target.coverProp = matchedProp;
        else delete target.coverProp;
        if (nextSpot) target.spot = nextSpot;
        else delete target.spot;
    } else {
        delete target.coverProp;
        if (nextSpot) target.spot = nextSpot;
        else delete target.spot;
    }
    if (!isEnemy) {
        state.combat.moved ??= {};
        state.combat.moved[target.name] = pos;
        if (target.spot) {
            state.combat.movedSpot ??= {};
            state.combat.movedSpot[target.name] = target.spot;
        } else if (state.combat.movedSpot) {
            delete state.combat.movedSpot[target.name];
        }
    }
    const spotNote = target.spot ? ` (${target.spot})` : '';
    say(events, 'info', `${target.name} moved to ${R.POS_LABELS[pos]}${spotNote}.`);
    return true;
}

function doSetup(state, data, events) {
    const rawCur = cleanQueryName(data.currency, 20);
    const currency = rawCur && (norm(rawCur) || /^\p{Sc}+$/u.test(rawCur)) ? rawCur : '';
    if (currency) setCurrency(state, currency, data.currencyAliases);
    // Only the first estimate for a currency sets the rate. A player override
    // is a timeline correction and cannot be replaced by repeated setup tags.
    const price = R.rewardBase(data.mealPrice);
    if (price && state.currency && !state.rewardBase && !state.combat) {
        state.rewardBase = price;
        state.rewardManual = false;
        say(events, 'info', 'Typical victory reward set to ' + R.money(price, state.currency) + '.');
    }
    const rawPcLv = data.pcLevel ?? data.pcLv ?? data.level ?? data.lv ?? data.tier ?? data.rank;
    const startLv = R.parseEntityLevel(rawPcLv, 1, { uncapped: true });
    let calibratedLv = null;
    if (
        startLv !== null &&
        !state.combat &&
        !state.pcLevelCalibrated &&
        state.level === 1 &&
        state.xp === 0 &&
        !state.stats?.battles
    ) {
        state.pcLevelCalibrated = true;
        if (startLv > 1) {
            const pc = state.party[0];
            const preset = R.normalizeStatBuild(data.build);
            const nextStats = preset
                ? R.defaultStatsForLv(startLv, preset)
                : R.scaleStatsOnLevelChange(ensureMemberStats(pc, state), 1, startLv);
            const baseHp = memberBaseHp(pc);
            const vitBonus = characterStatsActive(state) ? R.vitHpBonus(nextStats.vit) : R.HP_PER_LV * (startLv - 1);
            state.level = startLv;
            state.xp = 0;
            pc.level = startLv;
            pc.xp = 0;
            pc.stats = nextStats;
            delete pc.clampedBaseHp;
            pc.maxHp = Math.max(4, baseHp + vitBonus);
            pc.lvBonus = clamp(Math.max(0, vitBonus), 0, Math.max(0, pc.maxHp - 1));
            pc.hp = pc.maxHp;
            calibratedLv = startLv;
            say(events, 'info', `Starting PC level calibrated to LV ${startLv} (HP ${pc.hp}/${pc.maxHp}).`);
        }
    }
    const maxHp = toInt(data.maxHp);
    if (maxHp && !state.combat) {
        const pc = state.party[0];
        const pcLv = getLv(state);
        const pcStats = ensureMemberStats(pc, state);
        const vitBonus = characterStatsActive(state) ? R.vitHpBonus(pcStats.vit) : R.HP_PER_LV * (pcLv - 1);
        delete pc.clampedBaseHp;
        pc.maxHp = Math.max(4, clamp(maxHp, 10, 99) + vitBonus);
        pc.lvBonus = clamp(Math.max(0, vitBonus), 0, Math.max(0, pc.maxHp - 1));
        pc.hp = pc.maxHp;
    }
    if (currency || maxHp)
        say(
            events,
            'info',
            `Setup: ${[currency && `currency ${currency}`, calibratedLv && `starting LV ${calibratedLv}`, maxHp && `max HP ${state.party[0].maxHp}`].filter(Boolean).join(', ')}.`,
        );
}

function doClothing(state, data, events) {
    const targetQuery = cleanQueryName(data.target, 40);
    const target = targetQuery ? findMember(state, targetQuery) : state.party[0];
    if (!target) {
        say(events, 'warn', `CLOTHING: unknown party member "${targetQuery || '?'}".`);
        return;
    }
    const rawOutfit = cleanText(
        data.outfit ?? data.clothing ?? data.wearing ?? data.wear ?? data.text ?? data.description ?? '',
        180,
    );
    const invalidOutfit = ['undefined', 'null', 'nan', 'true', 'false', '__proto__', 'constructor', 'prototype'].includes(
        rawOutfit.toLowerCase(),
    );
    const outfit = data.clear || invalidOutfit ? '' : rawOutfit;
    target.clothing = outfit;
    say(events, 'info', outfit ? `${target.name} clothing: ${outfit}.` : `${target.name} clothing cleared.`);
}

// Keep only the place labels needed to identify a move. A rename should
// preserve a zone correction even if the next report uses the older label.
function linkPlace(state, { from, to, public: visible = true, manual = false, region = state.scene?.region }) {
    if (!nameChange(from, to)) return;
    const list = state.placeAliases ??= [];
    const old = placeProfile(list, from, region);
    const target = placeProfile(list, to, region);
    if (old === null || target === null || (target && target !== old && !manual)) return;
    if (old && !manual && !old.publicName && identityKey(old.name) !== identityKey(from)) return;
    const labels = [...new Set([from, ...(old?.aliases ?? []), ...(target?.aliases ?? [])])];
    for (const entry of new Set([old, target])) if (entry) list.splice(list.indexOf(entry), 1);
    const place = { name: to, region, aliases: labels.filter(n => n !== to) };
    if (!visible) place.publicName = old?.publicName || from;
    list.push(place);
    if (list.length > 200) list.shift();
    const resolvedLabel = place.publicName || place.name;
    if (state.scene && placeProfile(list, state.scene.location, state.scene.region) === place) {
        state.scene.location = resolvedLabel;
    }
    if (Array.isArray(state.shops)) {
        for (const shop of state.shops) {
            if (placeProfile(list, shop.location, shop.region) === place) {
                if (identityKey(shop.name) === identityKey(shop.location)) shop.name = resolvedLabel;
                shop.location = resolvedLabel;
                shop.id = shopKey(shop.location, shop.region ?? '') || shop.id;
            }
        }
    }
}

function doScene(state, data, events, { fromFix = false, fromAuxiliary = false } = {}) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    if (isBoolTrue(data.clear)) {
        delete state.scene;
        delete state.pinnedSceneZone;
        if (events) {
            const idx = events.findIndex((e) => /^Scene(?: cleared\b|:)/.test(e?.text ?? ''));
            if (idx >= 0) events.splice(idx, 1);
            say(events, 'info', 'Scene cleared.');
        }
        return;
    }
    const prev = state.scene ?? {};
    const next = { ...prev };
    let changed = false;
    for (const [key, maxLen] of [
        ['location', 80],
        ['region', 60],
        ['time', 40],
        ['date', 40],
        ['weather', 50],
    ]) {
        if (!(key in data)) continue;
        const val = cleanText(data[key], maxLen);
        if (val && !PLACEHOLDER_NAMES.has(val.toLowerCase())) {
            if (next[key] !== val) {
                next[key] = val;
                changed = true;
            }
        }
    }
    if (state.placeAliases && next.location) {
        const place = placeProfile(state.placeAliases, next.location, next.region);
        if (place) next.location = place.publicName || place.name;
    }
    if (state.pinnedSceneZone && changedPlace(prev, next, state.placeAliases ?? [])) delete state.pinnedSceneZone;
    if ('zone' in data) {
        const zone = R.normalizeSceneZone(data.zone);
        if (!zone && data.zone && events) say(events, 'warn', 'Unclear zone. Confirm Safe or Dangerous in RPG_SCENE.');
        const keepPinned = fromAuxiliary && state.pinnedSceneZone;
        if (zone && !keepPinned) {
            if (next.zone !== zone) {
                next.zone = zone;
                changed = true;
            }
            if (fromFix) state.pinnedSceneZone = { zone };
            else if (!fromAuxiliary) delete state.pinnedSceneZone;
        }
    }
    const rawActivity = data.activity ?? data.focus;
    if (rawActivity !== undefined) {
        const activity = R.normalizeSceneActivity(rawActivity);
        if (activity) state.sceneActivityFresh = true;
        if (activity && next.activity !== activity) {
            next.activity = activity;
            changed = true;
        }
    }
    const rawCaptive = data.captive ?? data.freedom ?? data.prisoner;
    if (rawCaptive !== undefined) {
        const captive = R.normalizeSceneCaptive(rawCaptive);
        if (captive === null && events) say(events, 'warn', 'Unclear captivity. Confirm captive as true or false in RPG_SCENE.');
        if (captive !== null && Boolean(next.captive) !== captive) {
            next.captive = captive;
            changed = true;
        }
    }
    if (!Object.keys(next).length) return;
    state.scene = next;
    if (events && changed) {
        const summary = [
            next.location,
            next.region,
            next.date,
            next.time,
            next.weather,
            next.zone && `${next.zone} zone`,
            next.activity,
            next.captive ? 'Captive' : rawCaptive !== undefined ? 'Free' : '',
        ]
            .filter(Boolean)
            .join(' · ');
        const existingIdx = events.findIndex((e) => /^Scene(?: cleared\b|:)/.test(e?.text ?? ''));
        if (existingIdx >= 0) events.splice(existingIdx, 1);
        say(events, fromFix ? 'fix' : 'info', `Scene: ${summary}.`);
    }
}

/** Folds inline `<!-- **scene**: ... -->` sheets and saved World Tracker scene updates into `state.scene` when `RPG_SCENE` did not already supply them on this message. */
function syncAuxiliaryScene(state, message, tags, sheet) {
    if (!message || message.is_user) return;
    const explicitSceneData = {};
    for (const tag of tags) {
        if (tag.name === 'SCENE' && tag.data && typeof tag.data === 'object') {
            // A cleared scene must not spring back from the same reply's
            // tracker or inline sheet. Subsequent explicit tags already ran.
            if (isBoolTrue(tag.data.clear)) return;
            Object.assign(explicitSceneData, tag.data);
        }
    }
    const merged = {};
    const savedWorld = message.extra?.momentum_world;
    const saved = savedWorld && savedWorld.hash === hashString(message.mes ?? '') ? savedWorld.update?.scene : null;
    for (const scene of [sheet, saved]) {
        if (!scene) continue;
        for (const k of ['location', 'region', 'date', 'time', 'weather', 'zone', 'activity', 'captive']) {
            if (scene[k] !== undefined && scene[k] !== null && scene[k] !== '') merged[k] = scene[k];
        }
    }
    for (const k of Object.keys(explicitSceneData)) {
        delete merged[k];
        if (k === 'freedom' || k === 'prisoner') delete merged.captive;
        if (k === 'focus') delete merged.activity;
    }
    if (Object.keys(merged).length) doScene(state, merged, null, { fromAuxiliary: true });
}

/** Previews the reply's effective scene (location, region, date) so RPG_SHOP / RPG_TRADE see it even when emitted before RPG_SCENE or via inline/tracker sheets. */
function previewReplyScene(state, message, tags, sheet) {
    let next = state.scene ? { ...state.scene } : {};
    const savedWorld = message?.extra?.momentum_world;
    const saved = savedWorld && savedWorld.hash === hashString(message?.mes ?? '') ? savedWorld.update?.scene : null;
    for (const aux of [sheet, saved]) {
        if (!aux) continue;
        for (const [key, maxLen] of [['location', 80], ['region', 60], ['date', 40]]) {
            const val = cleanText(aux[key], maxLen);
            if (val && !PLACEHOLDER_NAMES.has(val.toLowerCase())) next[key] = val;
        }
    }
    for (const tag of tags ?? []) {
        if (tag.name !== 'SCENE' || !tag.data || typeof tag.data !== 'object') continue;
        if (isBoolTrue(tag.data.clear)) {
            next = {};
            continue;
        }
        for (const [key, maxLen] of [['location', 80], ['region', 60], ['date', 40]]) {
            if (!(key in tag.data)) continue;
            const val = cleanText(tag.data[key], maxLen);
            if (val && !PLACEHOLDER_NAMES.has(val.toLowerCase())) next[key] = val;
        }
    }
    if (state.placeAliases && next.location) {
        const place = placeProfile(state.placeAliases, next.location, next.region);
        if (place) next.location = place.publicName || place.name;
    }
    return Object.keys(next).length ? next : null;
}

/** Story replies after which a Conversation/Resting activity that nobody re-stated gets a check-in. */
export const STALE_ACTIVITY_REPLIES = 6;

/**
 * Counts story replies since the AI (or a fix) last stated a Conversation/Resting activity.
 * Those activities slow or pause random encounters, so if the AI forgets to switch back to
 * Exploring the prompt asks it to confirm or update (see storyLines).
 */
function trackSceneActivityAge(state, isAi) {
    const fresh = Boolean(state.sceneActivityFresh);
    delete state.sceneActivityFresh;
    const activity = state.scene?.activity;
    if (activity !== 'Conversation' && activity !== 'Resting') {
        delete state.sceneActivityAge;
        return;
    }
    if (fresh) state.sceneActivityAge = 0;
    else if (isAi && !state.combat) state.sceneActivityAge = (state.sceneActivityAge ?? 0) + 1;
}

// ---------- manual fixes (from /momentum and HUD buttons) ----------

function splitNameNumber(words) {
    const value = Number(words[words.length - 1]);
    return Number.isFinite(value)
        ? { name: words.slice(0, -1).join(' '), value }
        : { name: words.join(' '), value: null };
}

function readModifierTail(words, start, op) {
    const units = [];
    for (let i = start; i < words.length; i++) {
        const word = words[i];
        const low = word.toLowerCase();
        const qty = word.match(/^[x×](\d+)$/i);
        if (qty && op !== 'equip') units.push({ kind: 'qty', value: Number(qty[1]), word });
        else if (low === 'heal' && Number.isFinite(Number(words[i + 1])))
            units.push({ kind: 'heal', value: Number(words[++i]), word });
        else if (low === 'cure') units.push({ kind: 'cure', word });
        else if (low === 'equip' && op !== 'equip') units.push({ kind: 'equip', word });
        else if (low === 'slot' && words[i + 1] && Object.hasOwn(SLOT_ALIASES, words[i + 1].toLowerCase()))
            units.push({ kind: 'slot', value: SLOT_ALIASES[words[++i].toLowerCase()], word });
        else if (low === 'tier' && words[i + 1] && Object.hasOwn(TIER_ALIASES, words[i + 1].toLowerCase()))
            units.push({ kind: 'tier', value: TIER_ALIASES[words[++i].toLowerCase()], word });
        else if (R.EQUIP_SLOTS.includes(low)) units.push({ kind: 'bareSlot', value: low, word });
        else if (R.EQUIP_TIERS.includes(low)) units.push({ kind: 'bareTier', value: low, word });
        else if ((low === 'atk' || low === 'attack') && Number.isFinite(Number(words[i + 1])))
            units.push({ kind: 'atk', value: Number(words[++i]), word });
        else if ((low === 'def' || low === 'defense') && Number.isFinite(Number(words[i + 1])))
            units.push({ kind: 'def', value: Number(words[++i]), word });
        else if ((low === 'chance' || low === 'proc') && Number.isFinite(Number(words[i + 1])))
            units.push({ kind: 'chance', value: Number(words[++i]), word });
        else if (op === 'give' && low === 'offense' && /^(single|area)$/i.test(words[i + 1]))
            units.push({ kind: 'offense', value: words[++i].toLowerCase(), word });
        else if (op === 'give' && low === 'status-only') units.push({ kind: 'status-only', word });
        else if (low === 'inflict' && words[i + 1])
            units.push({ kind: 'inflict', value: words[++i].toUpperCase(), word });
        else if ((low === 'resist' || low === 'ward') && words[i + 1])
            units.push({ kind: 'resist', value: words[++i].toUpperCase().split(/[,/]+/), word });
        else return null;
    }
    return units;
}

function parseGearTokens(words, fix) {
    if (!words.length) return '';
    let tailStart = words.length;
    let units = [];
    for (let s = 1; s < words.length; s++) {
        const parsed = readModifierTail(words, s, fix.op);
        if (parsed) {
            tailStart = s;
            units = parsed;
            break;
        }
    }
    // Keep noun words like "Armor" or "Weapon" in item names such as "Leather Armor", "Epic Weapon", or "/momentum equip Leather Armor".
    while (units.length && units[0].kind === 'bareSlot') {
        const prefix = words.slice(0, tailStart).join(' ');
        const prevWord = words[tailStart - 1] ?? '';
        const capitalized =
            units[0].word[0] === units[0].word[0].toUpperCase() &&
            units[0].word[0] !== units[0].word[0].toLowerCase();
        const isNounOfName =
            (fix.op === 'equip' && units.length === 1) ||
            (!GEAR_NOUN_RE.test(prefix) && (capitalized || ITEM_ADJ_RE.test(prevWord)));
        if (!isNounOfName) break;
        tailStart += 1;
        units.shift();
    }
    for (const u of units) {
        if (u.kind === 'qty') fix.qty = u.value;
        else if (u.kind === 'heal') fix.heal = u.value;
        else if (u.kind === 'cure') fix.cure = true;
        else if (u.kind === 'equip') fix.equip = true;
        else if (u.kind === 'slot' || u.kind === 'bareSlot') fix.slot = u.value;
        else if (u.kind === 'tier' || u.kind === 'bareTier') fix.tier = u.value;
        else if (u.kind === 'atk') fix.atk = u.value;
        else if (u.kind === 'def') fix.def = u.value;
        else if (u.kind === 'chance') fix.chance = u.value;
        else if (u.kind === 'offense') fix.offense = u.value;
        else if (u.kind === 'status-only') fix.damage = false;
        else if (u.kind === 'inflict') fix.inflict = u.value;
        else if (u.kind === 'resist') {
            fix.resist ??= [];
            fix.resist.push(...u.value);
        }
    }
    return words.slice(0, tailStart).join(' ').trim();
}

/** Parses "/momentum ..." into a fix object. Pure and exported for tests and combatEngine.js. */
export function parseFixCommand(input) {
    const words = String(input ?? '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
    const op = (words.shift() ?? '').toLowerCase();
    switch (op) {
        case 'rename': {
            const names = words.join(' ').split(/\s*(?:->|→)\s*/);
            const link = names.length === 2 && nameChange(...names);
            return link ? { op, ...link } : null;
        }
        case 'hp':
        case 'maxhp':
        case 'momentum':
        case 'resolve': {
            const { name, value } = splitNameNumber(words);
            if (value === null) return null;
            return { op, target: name || (op === 'resolve' ? '' : 'PC'), value };
        }
        case 'lv':
        case 'level': {
            const { name, value } = splitNameNumber(words);
            if (value === null) return null;
            return { op: 'lv', target: name || 'PC', value };
        }
        case 'reward': {
            if (words.length !== 1) return null;
            if (words[0].toLowerCase() === 'auto') return { op, value: 'auto' };
            const value = R.rewardBase(words[0]);
            return value ? { op, value } : null;
        }
        case 'gold': {
            const value = Number(words[0]);
            return Number.isFinite(value) ? { op, value } : null;
        }
        case 'give':
        case 'take': {
            const fix = { op, qty: 1 };
            fix.item = op === 'give' ? parseGearTokens(words, fix) : null;
            if (op === 'take') {
                const nameWords = [];
                for (const word of words) {
                    const qty = word.match(/^[x×](\d+)$/i);
                    if (qty) fix.qty = Number(qty[1]);
                    else nameWords.push(word);
                }
                fix.item = nameWords.join(' ');
            }
            return fix.item ? fix : null;
        }
        case 'equip': {
            const rest = words.join(' ').trim();
            if (!rest) return null;
            const sep = rest.match(/^([^:|]{1,40})\s*[:|]\s*(.*)$/);
            const target = sep ? sep[1].trim() : 'PC';
            const tokenWords = (sep ? sep[2] : rest).trim().split(/\s+/).filter(Boolean);
            const fix = { op: 'equip', target };
            fix.item = parseGearTokens(tokenWords, fix);
            return fix.item ? fix : null;
        }
        case 'unequip': {
            const rest = words.join(' ').trim();
            if (!rest) return null;
            const sep = rest.match(/^([^:|]{1,40})\s*[:|]\s*(.*)$/);
            const target = sep ? sep[1].trim() : 'PC';
            const what = (sep ? sep[2] : rest).trim();
            return what ? { op: 'unequip', target, slot: what } : null;
        }
        case 'join': {
            let level;
            const rest = [];
            for (let i = 0; i < words.length; i++) {
                const w = words[i];
                const inline = w.match(/^(?:lv|level)(\d+)$/i);
                if (inline) {
                    level = Number(inline[1]);
                } else if (/^(?:lv|level)$/i.test(w) && Number.isFinite(Number(words[i + 1]))) {
                    level = Number(words[++i]);
                } else {
                    rest.push(w);
                }
            }
            const { name, value } = splitNameNumber(rest);
            return name ? { op, name, ...(level !== undefined ? { level } : {}), maxHp: value ?? undefined } : null;
        }
        case 'leave':
            return words.length ? { op, name: words.join(' ') } : null;
        case 'clothing':
        case 'outfit': {
            const rest = words.join(' ').trim();
            if (!rest) return null;
            const sep = rest.match(/^([^:|]{1,40})\s*[:|]\s*(.*)$/);
            const target = sep ? sep[1].trim() : 'PC';
            const raw = (sep ? sep[2] : rest).trim();
            const clear = /^clear$/i.test(raw);
            return { op: 'clothing', target, outfit: clear ? '' : raw, clear };
        }
        case 'pos':
        case 'position':
        case 'move':
        case 'formation': {
            const full = words.join(' ').trim();
            if (!full) return null;
            const atIdx = full.indexOf('@');
            const rest = (atIdx >= 0 ? full.slice(0, atIdx) : full).trim();
            const spot = atIdx >= 0 ? full.slice(atIdx + 1).trim() : '';
            if (!rest) return null;
            const sep = rest.match(/^([^:|]{1,40})\s*[:|]\s*(.*)$/);
            if (sep) {
                const pos = R.normalizePosition(sep[2].trim());
                return pos ? { op: 'pos', target: sep[1].trim() || 'PC', pos, ...(spot ? { spot } : {}) } : null;
            }
            const restWords = rest.split(/\s+/);
            const last = restWords[restWords.length - 1];
            const pos = R.normalizePosition(last);
            if (!pos) return null;
            const target = restWords.slice(0, -1).join(' ').trim() || 'PC';
            return { op: 'pos', target, pos, ...(spot ? { spot } : {}) };
        }
        case 'scene':
        case 'time':
        case 'zone':
        case 'activity':
        case 'captive':
        case 'freedom': {
            const rest = words.join(' ').trim();
            if (op === 'captive' && !rest) return { op: 'scene', captive: true };
            if (op === 'freedom' && !rest) return { op: 'scene', captive: false };
            if (!rest) return null;
            if (op === 'scene' && /^clear$/i.test(rest)) return { op: 'scene', clear: true };
            if (op === 'time') {
                const t = cleanText(rest, 40);
                return t ? { op: 'scene', time: t } : null;
            }
            if (op === 'zone') {
                const z = R.normalizeSceneZone(rest);
                return z ? { op: 'scene', zone: z } : null;
            }
            if (op === 'activity') {
                const act = R.normalizeSceneActivity(rest);
                return act ? { op: 'scene', activity: act } : null;
            }
            if (op === 'captive' || op === 'freedom') {
                const cap = R.normalizeSceneCaptive(rest);
                return cap !== null ? { op: 'scene', captive: op === 'freedom' && /^(true|1|yes|y)$/i.test(rest) ? false : cap } : null;
            }
            const fix = { op: 'scene' };
            let matched = false;
            const timeMatch = rest.match(/\b(\d{1,2}:\d{2}\s*(?:[AaPp]\.?[Mm]\.?)?)\b/);
            const strippedTokens = (timeMatch ? rest.replace(timeMatch[0], ' ') : rest)
                .trim()
                .split(/\s+/)
                .filter(Boolean);
            if (timeMatch) {
                fix.time = cleanText(timeMatch[1].replace(/\s+/g, ' ').toUpperCase(), 40);
                matched = true;
            }
            for (const token of strippedTokens) {
                const eq = token.indexOf('=');
                if (eq > 0) {
                    const k = token.slice(0, eq).toLowerCase();
                    const v = token.slice(eq + 1);
                    if (k === 'zone') {
                        const z = R.normalizeSceneZone(v);
                        if (z) { fix.zone = z; matched = true; continue; }
                    } else if (k === 'activity') {
                        const act = R.normalizeSceneActivity(v);
                        if (act) { fix.activity = act; matched = true; continue; }
                    } else if (k === 'captive' || k === 'freedom') {
                        const cap = R.normalizeSceneCaptive(v);
                        if (cap !== null) { fix.captive = cap; matched = true; continue; }
                    } else if (k === 'time') {
                        const t = cleanText(v, 40);
                        if (t) { fix.time = t; matched = true; continue; }
                    }
                    return null;
                }
                const z = R.normalizeSceneZone(token);
                if (z) { fix.zone = z; matched = true; continue; }
                const act = R.normalizeSceneActivity(token);
                if (act) { fix.activity = act; matched = true; continue; }
                const cap = R.normalizeSceneCaptive(token);
                if (cap !== null) { fix.captive = cap; matched = true; continue; }
                return null;
            }
            return matched ? fix : null;
        }
        case 'stats':
        case 'stat':
        case 'build': {
            const full = words.join(' ').trim();
            if (!full) return null;
            const sep = full.match(/^([^:|=]{1,40})\s*[:|]\s*(.*)$/);
            let target = sep ? sep[1].trim() || 'PC' : 'PC';
            let body = (sep ? sep[2] : full).trim();
            if (!body) return null;
            if (!sep) {
                const spaceBuild = body.match(/^(.{1,40}?)\s+([a-z_-]+)$/i);
                if (spaceBuild && (R.normalizeStatBuild(spaceBuild[2]) || /^reset$/i.test(spaceBuild[2])) && !R.normalizeStatBuild(body)) {
                    target = spaceBuild[1].trim() || 'PC';
                    body = spaceBuild[2].trim();
                } else {
                    const spaceDelta = body.match(/^(?:(.{1,40}?)\s+)?([+-])\s*(str|vit|def|spd)$/i)
                        ?? body.match(/^(.{1,40}?)\s+(str|vit|def|spd)\s*([+-]\s*\d+)$/i);
                    if (spaceDelta) {
                        if (spaceDelta[2] === '+' || spaceDelta[2] === '-') {
                            return { op: 'stats', target: spaceDelta[1]?.trim() || 'PC', stat: spaceDelta[3].toLowerCase(), delta: spaceDelta[2] === '+' ? 1 : -1 };
                        }
                        const d = Number(spaceDelta[3].replace(/\s+/g, ''));
                        return Number.isFinite(d) && d !== 0
                            ? { op: 'stats', target: spaceDelta[1].trim() || 'PC', stat: spaceDelta[2].toLowerCase(), delta: Math.trunc(d) }
                            : null;
                    }
                }
            }
            if (/^reset$/i.test(body)) return { op: 'stats', target, build: 'balanced' };
            const preset = R.normalizeStatBuild(body);
            if (preset) return { op: 'stats', target, build: preset };
            const signFirst = body.match(/^([+-])\s*(str|vit|def|spd)$/i);
            if (signFirst) {
                return { op: 'stats', target, stat: signFirst[2].toLowerCase(), delta: signFirst[1] === '+' ? 1 : -1 };
            }
            const deltaMatch = body.match(/^(str|vit|def|spd)\s*([+-]\s*\d+)$/i);
            if (deltaMatch) {
                const d = Number(deltaMatch[2].replace(/\s+/g, ''));
                return Number.isFinite(d) && d !== 0
                    ? { op: 'stats', target, stat: deltaMatch[1].toLowerCase(), delta: Math.trunc(d) }
                    : null;
            }
            const numsOnly = body.match(/^(\d+)\s*[,\s/]\s*(\d+)\s*[,\s/]\s*(\d+)\s*[,\s/]\s*(\d+)$/);
            if (numsOnly) {
                return {
                    op: 'stats',
                    target,
                    stats: {
                        str: Number(numsOnly[1]),
                        vit: Number(numsOnly[2]),
                        def: Number(numsOnly[3]),
                        spd: Number(numsOnly[4]),
                    },
                };
            }
            const tokens = body.replace(/[,/]+/g, ' ').split(/\s+/).filter(Boolean);
            const parsed = {};
            let anyStat = false;
            for (let i = 0; i < tokens.length; i++) {
                const tok = tokens[i];
                const eq = tok.match(/^(str|vit|def|spd)=(-?\d+)$/i);
                if (eq) {
                    parsed[eq[1].toLowerCase()] = Number(eq[2]);
                    anyStat = true;
                    continue;
                }
                if (/^(str|vit|def|spd)$/i.test(tok) && i + 1 < tokens.length && /^-?\d+$/.test(tokens[i + 1])) {
                    const key = tok.toLowerCase();
                    const rawNum = tokens[++i];
                    if (/^[+-]/.test(rawNum) && tokens.length === 2) {
                        const d = Number(rawNum);
                        return d !== 0 ? { op: 'stats', target, stat: key, delta: Math.trunc(d) } : null;
                    }
                    parsed[key] = Number(rawNum);
                    anyStat = true;
                    continue;
                }
                return null;
            }
            return anyStat ? { op: 'stats', target, stats: parsed } : null;
        }
        case 'skill':
        case 'skills':
        case 'preset': {
            const full = words.join(' ').trim();
            if (!full) return null;
            const sep = full.match(/^([^:|]{1,40})\s*:\s*(.*)$/);
            const target = sep ? sep[1].trim() || 'PC' : 'PC';
            const body = (sep ? sep[2] : full).trim();
            if (!body) return null;
            if (/^clear$/i.test(body)) return { op: 'skill', action: 'clear', target };
            const rm = body.match(/^(?:remove|delete|rm)\s+(.+)$/i);
            if (rm) return { op: 'skill', action: 'remove', target, name: cleanText(rm[1], 48) };
            const pipeIdx = body.indexOf('|');
            const headStr = (pipeIdx >= 0 ? body.slice(0, pipeIdx) : body).trim();
            const descStr = pipeIdx >= 0 ? cleanText(body.slice(pipeIdx + 1), 240) : '';
            const headWords = headStr.split(/\s+/).filter(Boolean);
            if (headWords[0] && /^add$/i.test(headWords[0])) headWords.shift();
            let tier = 0;
            if (headWords[0] && /^(?:quick|strong|ultimate|ult)$/i.test(headWords[0])) {
                tier = normalizeSkillTierIndex(headWords.shift());
            }
            let scope = 'enemy';
            if (headWords[0] && /^(?:enemy|all|aoe|self|ally|party)$/i.test(headWords[0])) {
                scope = normalizeSkillScope(headWords.shift());
            }
            const name = cleanText(headWords.join(' '), 48);
            if (!name) return null;
            return { op: 'skill', action: 'add', target, name, tier, scope, description: descStr };
        }
        case 'end':
        case 'revive':
        case 'evade':
            return { op };
        default:
            return null;
    }
}

function applyFix(state, fix, rng, events, index = -1) {
    syncPcLevel(state);
    const before = events.length;
    switch (fix?.op) {
        case 'codex': {
            if (fix.kind === 'locations' && fix.action === 'rename') linkPlace(state, { ...fix, manual: true });
            if (fix.kind !== 'npcs') break;
            const name = canonicalName(state, fix.from);
            if (fix.action === 'roster') {
                const member = state.party.slice(1).find(m => m.name === fix.from);
                if (member && actorFor(state, fix.from)?.id === fix.actorId) {
                    (state.npcRepairs ??= []).push({ at: index, from: fix.from, actorId: fix.actorId });
                }
            } else if (fix.action === 'separate') {
                const pair = nameChange(name, canonicalName(state, fix.to));
                if (pair && !separated(state.npcApart, pair.from, pair.to)) (state.npcApart ??= []).push(pair);
            } else if (fix.action === 'edit' && Object.hasOwn(fix.fields ?? {}, 'lifeState')) {
                setLife(state, { name, lifeState: fix.fields.lifeState, locked: fix.locks?.includes('lifeState') });
            }
            break;
        }
        case 'rename':
            renameNpc(state, fix, index, events);
            break;
        case 'hp':
        case 'maxhp': {
            const value = toInt(fix.value);
            const target = findCombatant(state, fix.target ?? 'PC', { side: fix.targetSide });
            if (!target || value === null) break;
            if (fix.op === 'maxhp') {
                target.maxHp = clamp(value, 1, 9999);
                delete target.clampedBaseHp;
                if (target.lvBonus !== undefined) target.lvBonus = clamp(target.lvBonus, 0, target.maxHp - 1);
            }
            target.hp = clamp(fix.op === 'hp' ? value : target.hp, 0, target.maxHp);
            if (target.state === 'active' && !target.hp) {
                target.state = 'defeated';
                clearCombatSpot(target);
                clearEngagementWith(state, target.name);
            }
            if (target.downed !== undefined) {
                target.downed = target.hp === 0;
                if (target.downed) {
                    clearCombatSpot(target);
                    clearEngagementWith(state, target.name);
                }
                if (target.downed && state.combat) target.wasDowned = true;
            }
            say(events, 'fix', `${target.name} HP set to ${target.hp}/${target.maxHp}.`);
            break;
        }
        case 'momentum': {
            const value = toInt(fix.value);
            const target = findMember(state, fix.target ?? 'PC');
            if (!target || value === null) break;
            target.momentum = clamp(value, 0, 100);
            say(events, 'fix', `${target.name} Momentum set to ${target.momentum}/100.`);
            break;
        }
        case 'resolve': {
            const value = toInt(fix.value);
            if (!state.combat || value === null) break;
            const foes = activeEnemies(state);
            const target = fix.target ? findEnemy(state.combat, fix.target, { activeOnly: true }) : foes[0] ?? null;
            if (!target) break;
            target.resolve = clamp(value, 0, 100);
            say(events, 'fix', `${target.name} Resolve set to ${target.resolve}%.`);
            break;
        }
        case 'lv': {
            const rawVal = toInt(fix.value);
            const target = findCombatant(state, fix.target ?? 'PC', { side: fix.targetSide });
            if (!target || rawVal === null) break;
            const newLv = clamp(rawVal, 1, 2000);
            if (target.line !== undefined) {
                const cls = state.combat?.cls ?? 'NORMAL BATTLE';
                const oldLv = Math.max(1, target.level ?? getLv(state));
                const oldScale = 1 + R.ENEMY_GROWTH_PER_LV[cls].hp * (oldLv - 1);
                const newScale = 1 + R.ENEMY_GROWTH_PER_LV[cls].hp * (newLv - 1);
                const ratio = target.maxHp > 0 ? target.hp / target.maxHp : 1;
                target.level = newLv;
                target.maxHp = Math.max(1, Math.round((target.maxHp / oldScale) * newScale));
                target.hp = target.state === 'active' ? clamp(Math.round(target.maxHp * ratio), 1, target.maxHp) : target.hp;
                rememberNpcLevel(state, target.name, newLv);
                say(events, 'fix', `${target.name} LV set to ${newLv} (HP ${target.hp}/${target.maxHp}).`);
            } else {
                const prevLv = getMemberLv(target, state);
                const nextStats = R.scaleStatsOnLevelChange(ensureMemberStats(target, state), prevLv, newLv);
                const baseHp = memberBaseHp(target);
                const vitBonus = characterStatsActive(state) ? R.vitHpBonus(nextStats.vit) : R.HP_PER_LV * (newLv - 1);
                const prevMax = target.maxHp;
                target.level = newLv;
                target.stats = nextStats;
                target.xp = clamp(target.xp ?? 0, 0, R.XP_PER_LV_STEP * newLv - 1);
                target.maxHp = Math.max(4, baseHp + vitBonus);
                target.lvBonus = clamp(Math.max(0, vitBonus), 0, Math.max(0, target.maxHp - 1));
                const deltaHp = target.maxHp - prevMax;
                target.hp = target.downed ? 0 : clamp(target.hp + Math.max(0, deltaHp), 1, target.maxHp);
                if (target.pc) {
                    state.level = newLv;
                    state.xp = target.xp;
                } else {
                    rememberNpcLevel(state, target.name, newLv, target.xp, { stats: nextStats });
                }
                say(events, 'fix', `${target.name} LV set to ${newLv} (HP ${target.hp}/${target.maxHp}).`);
            }
            break;
        }
        case 'stats': {
            if (state.combat && !fix.force) {
                say(events, 'warn', 'Adjust character stats between battles.');
                break;
            }
            const target = findMember(state, fix.target ?? 'PC');
            if (!target) break;
            const lv = getMemberLv(target, state);
            const current = ensureMemberStats(target, state);
            let nextStats = null;
            const preset = R.normalizeStatBuild(fix.build);
            if (preset) {
                nextStats = R.defaultStatsForLv(lv, preset);
            } else if (fix.stat && R.STAT_KEYS.includes(String(fix.stat).toLowerCase())) {
                const key = String(fix.stat).toLowerCase();
                const delta = toInt(fix.delta) ?? 0;
                if (!delta) break;
                const cap = R.maxStatForLv(lv);
                const avail = R.unspentStatPoints(current, lv);
                const desired =
                    delta > 0
                        ? Math.min(cap, current[key] + Math.min(delta, avail))
                        : Math.max(R.MIN_STAT_VALUE, current[key] + delta);
                if (desired === current[key]) break;
                nextStats = R.sanitizeStatsForLv({ ...current, [key]: desired }, lv);
            } else if (fix.stats && typeof fix.stats === 'object') {
                nextStats = R.sanitizeStatsForLv({ ...current, ...fix.stats }, lv);
            }
            if (!nextStats) break;
            applyMemberStats(state, target, nextStats);
            if (!target.pc) {
                rememberNpcLevel(state, target.name, lv, target.xp ?? 0, { stats: nextStats });
            }
            say(
                events,
                'fix',
                `${target.name} stats set to STR ${nextStats.str} · VIT ${nextStats.vit} · DEF ${nextStats.def} · SPD ${nextStats.spd} (HP ${target.hp}/${target.maxHp}).`,
            );
            break;
        }
        case 'skill': {
            const target = findMember(state, fix.target ?? 'PC');
            if (!target) break;
            const list = ensurePresetSkills(target);
            const act = String(fix.action ?? 'add').toLowerCase();
            if (act === 'clear') {
                target.skills = [];
                if (!target.pc) rememberNpcLevel(state, target.name, getMemberLv(target, state), target.xp ?? 0, { skills: [] });
                say(events, 'fix', `Cleared preset skills for ${target.name}.`);
                break;
            }
            if (act === 'remove') {
                const key = identityKey(fix.name);
                if (!key) break;
                const beforeLen = list.length;
                target.skills = list.filter((sk) => identityKey(sk.name) !== key);
                if (target.skills.length !== beforeLen) {
                    if (!target.pc) rememberNpcLevel(state, target.name, getMemberLv(target, state), target.xp ?? 0, { skills: target.skills });
                    say(events, 'fix', `Removed preset skill "${cleanText(fix.name, 48)}" from ${target.name}.`);
                }
                break;
            }
            const entry = normalizePresetSkill(fix);
            if (!entry) break;
            const key = identityKey(entry.name);
            const idx = list.findIndex((sk) => identityKey(sk.name) === key);
            if (idx >= 0) {
                list[idx] = entry;
            } else {
                if (list.length >= MAX_PRESET_SKILLS) {
                    say(events, 'warn', `${target.name} already has ${MAX_PRESET_SKILLS} preset skills (remove one first).`);
                    break;
                }
                list.push(entry);
            }
            if (!target.pc) rememberNpcLevel(state, target.name, getMemberLv(target, state), target.xp ?? 0, { skills: list });
            const tierName = M.tiers[entry.tier]?.name ?? 'Quick';
            say(events, 'fix', `Saved preset skill "${entry.name}" (${tierName}) for ${target.name}.`);
            break;
        }
        case 'reward': {
            if (fix.value === 'auto') {
                delete state.rewardBase;
                delete state.rewardManual;
                say(events, 'fix', 'Victory rewards will use the next local meal price estimate.');
            } else if (R.rewardBase(fix.value)) {
                state.rewardBase = R.rewardBase(fix.value);
                state.rewardManual = true;
                say(events, 'fix', 'Typical victory reward set to ' + R.money(state.rewardBase, state.currency) + '.');
            }
            break;
        }
        case 'gold': {
            const value = toInt(fix.value);
            if (value === null) break;
            state.gold = Math.max(0, value);
            say(events, 'fix', `${state.currency || 'Money'} set to ${state.gold}.`);
            break;
        }
        case 'give':
            doGive(state, fix, events, { uncapped: true, rng });
            break;
        case 'take':
            doTake(state, fix, events);
            break;
        case 'shop':
            applyShopFix(state, fix, rng, events, {
                day: parseDayNumber(state.scene?.date),
                doGive,
                doTake,
                doGold,
                findItem,
                say,
            });
            break;
        case 'equip':
            doEquip(state, fix, rng, events, { uncapped: true });
            break;
        case 'unequip':
            doUnequip(state, fix, events);
            break;
        case 'join':
            doJoin(state, fix, events, { uncapped: true, at: index });
            break;
        case 'leave':
            doLeave(state, fix, events);
            break;
        case 'clothing':
            doClothing(state, fix, events);
            break;
        case 'pos':
            doPosition(state, fix, events);
            collapsePositions(state, events);
            break;
        case 'scene':
            doScene(state, fix, events, { fromFix: true });
            break;
        case 'end':
            endCombat(state, 'reset', rng, events);
            break;
        case 'evade':
            if (state.encounter?.pending) {
                const label = state.encounter.pending.label;
                state.encounter.pending = null;
                say(events, 'fix', label ? `Dismissed spotted encounter (${label}).` : 'Dismissed spotted encounter.');
            }
            break;
        case 'revive':
            state.gameOver = false;
            for (const member of state.party) {
                member.downed = false;
                delete member.wounded;
                delete member.wasDowned;
                clearCombatSpot(member);
                useUp(member, 'EXHAUSTED');
                member.hp = Math.max(member.hp, 1);
            }
            syncPartyFormation(state);
            say(events, 'fix', 'Game over cleared; the party is back on its feet.');
            break;
        default:
            break;
    }
    for (let i = before; i < events.length; i++) {
        if (events[i].kind !== 'fix') events[i] = { kind: 'fix', text: events[i].text };
    }
}

function doEvade(state, _data, events, index = 0) {
    if (state.combat) return;
    const pending = state.encounter?.pending;
    if (!pending) return;
    const label = pending.label;
    state.encounter.evadedAt = index;
    state.encounter.pending = null;
    say(events, 'good', label ? `Evaded ${label}!` : 'Evaded the spotted encounter!');
}

function doSpot(state, data, events, index = 0) {
    if (state.combat) return;
    const rawFoes = data?.foes ?? data?.name ?? data?.enemy ?? data?.enemies ?? data?.label ?? data?.threat;
    const rawText = Array.isArray(rawFoes)
        ? rawFoes
              .map((x) => (typeof x === 'string' ? x : x?.name ?? ''))
              .filter(Boolean)
              .join(', ')
        : rawFoes;
    const explicitTurns =
        data && (data.turns !== undefined || data.lurkTurns !== undefined || data.turnsLeft !== undefined)
            ? toInt(data.turns ?? data.lurkTurns ?? data.turnsLeft)
            : null;
    const placeholderClear =
        Boolean(state.encounter?.pending) &&
        rawText !== undefined &&
        PLACEHOLDER_NAMES.has(String(rawText ?? '').trim().toLowerCase());
    if (
        isBoolTrue(data?.clear) ||
        isBoolTrue(data?.evaded) ||
        isBoolTrue(data?.escaped) ||
        isBoolTrue(data?.gone) ||
        isBoolTrue(data?.left) ||
        isBoolTrue(data?.departed) ||
        explicitTurns === 0 ||
        placeholderClear
    ) {
        doEvade(state, data, events, index);
        return;
    }
    const label = cleanText(rawText, 60);
    if (state.encounter?.pending?.onField) {
        if (label) state.encounter.pending.label = label;
        state.encounter.pending.spottedByTag = true;
        if (explicitTurns !== null && !state.encounter.pending.spotted) {
            const clamped = clamp(explicitTurns, 1, 8);
            state.encounter.pending.lurkTurns = clamped;
            state.encounter.pending.turnsLeft = clamped;
        }
        return;
    }
    if (!state.encounter?.pending && label) {
        const turns = clamp(toInt(data?.turns ?? data?.lurkTurns) ?? 3, 1, 8);
        state.encounter.pending = {
            at: index,
            roll: null,
            foes: label,
            label,
            gender: null,
            theme: null,
            ambush: false,
            onField: true,
            storySpot: true,
            lurkTurns: turns,
            turnsLeft: turns,
            spotted: false,
            spottedByTag: true,
            tracked: false,
            anywhere: false,
            interrupt: false,
            waited: 0,
        };
    }
}

// ---------- one message ----------

const HANDLERS = {
    ENCOUNTER: (s, d, rng, ev, idx, ans) => startOrJoinEncounter(s, d, rng, ev, idx, ans),
    OPTIONS: (s, d) => setOptions(s, d),
    ENV: (s, d, rng, ev) => setEnv(s, d, ev),
    FIGHT: (s, d, rng, ev) => doFight(s, d, rng, ev),
    SHOOT: (s, d, rng, ev) => doFight(s, d, rng, ev, { ranged: true }),
    SKILL: skill,
    GUARD: guard,
    FLEE: flee,
    YIELD: doYield,
    SURRENDER: demand,
    ITEM: (s, d, rng, ev) => doItem(s, d, ev),
    SKIP: (s, d, rng, ev) => doSkip(s, d, ev),
    TALK: (s, d, rng, ev) => doTalk(s, d, rng, ev),
    ACT: (s, d, rng, ev) => doTalk(s, d, rng, ev),
    ATTACK: (s, d, rng, ev) => doAttack(s, d, rng, ev),
    DEFEND: (s, d, rng, ev) => doDefend(s, d, rng, ev),

    // Independent effects last one turn in Hybrid. Only engine-owned
    // skills, items, combos and defended hits set their own durations.
    STATUS: (s, d, rng, ev) => doStatus(s, s.contextualCombat && !s.aiOutcomes && s.combat && toInt(d.turns) > 0
        ? { ...d, turns: 1 } : d, ev),
    POS: (s, d, rng, ev) => doPosition(s, d, ev),
    CLOTHING: (s, d, rng, ev) => doClothing(s, d, ev),
    SCENE: (s, d, rng, ev) => doScene(s, d, ev),
    SPOT: (s, d, rng, ev, idx) => doSpot(s, d, ev, idx),
    EVADE: (s, d, rng, ev, idx) => doEvade(s, d, ev, idx),
    EQUIP: (s, d, rng, ev) => doEquip(s, d, rng, ev),
    UNEQUIP: (s, d, rng, ev) => doUnequip(s, d, ev),
    GIVE: (s, d, rng, ev) => doGive(s, d, ev, { rng }),
    TAKE: (s, d, rng, ev) => doTake(s, d, ev),
    GOLD: (s, d, rng, ev) => doGold(s, d, ev),
    TRADE: doTrade,
    SHOP: (s, d, rng, ev) => applyShopTag(s, d, ev, { day: parseDayNumber(s.scene?.date) }),
    JOIN: (s, d, rng, ev, idx) => doJoin(s, d, ev, { at: idx }),
    LEAVE: (s, d, rng, ev) => doLeave(s, d, ev),
    REST: (s, d, rng, ev) => {
        for (const m of s.party) {
            m.hp = m.maxHp;
            m.downed = false;
            delete m.wounded;
            delete m.wasDowned;
            clearCombatSpot(m);
            m.statuses = {};
        }
        say(ev, 'good', 'Rested. Party HP restored.');
    },
    SETUP: (s, d, rng, ev) =>
        doSetup(
            s,
            {
                currency: d.currency,
                currencyAliases: d.currencyAliases,
                mealPrice: d.mealPrice,
                pcLevel: d.pcLevel,
                pcLv: d.pcLv,
                level: d.level,
                lv: d.lv,
                tier: d.tier,
                rank: d.rank,
                build: d.build,
                maxHp: d.maxHp,
            },
            ev,
        ),
};

/** Things that hold no matter which tags came in. */
function settle(state, rng, events) {
    const checkPartyWipe = () => {
        if (!state.combat || state.party.some((m) => !m.downed)) return;
        if (state.noGameOver) {
            endCombat(state, 'defeat', rng, events);
        } else {
            say(events, 'bad', 'The whole party is DOWNED. GAME OVER.');
            for (const m of state.party) {
                m.momentum = 0;
                m.guard = false;
                delete m.wounded;
                delete m.wasDowned;
                clearCombatSpot(m);
                m.statuses = {};
            }
            state.gameOver = true;
            state.combat = null;
            syncPartyFormation(state);
        }
    };
    if (state.combat && !activeEnemies(state).length) endCombat(state, 'victory', rng, events);
    checkPartyWipe();
    collapsePositions(state, events);
    const pc = state.party[0];
    if (!state.combat && pc.hp === 0 && !state.gameOver) {
        if (state.noGameOver) {
            pc.hp = 1;
            pc.downed = false;
            say(events, 'bad', `${pc.name} collapses, but gets back up (1 HP).`);
        } else {
            say(events, 'bad', `${pc.name} fell. GAME OVER.`);
            state.gameOver = true;
        }
    }
    if (state.combat && state.combat.phase === 'player' && !waitingMembers(state).length) {
        state.combat.phase = 'enemy';
    }
    if (state.combat?.pending) {
        const pend = state.combat.pending;
        const waiting = waitingMembers(state);
        const actorNow = currentActor(state);
        const teamBroken =
            (pend.action === 'SKILL' &&
                ((actorNow && hasStatus(actorNow, 'SILENCED')) ||
                    (Array.isArray(pend.team) &&
                        pend.team.length >= 2 &&
                        pend.team.some((name) => {
                            const m = findMember(state, name);
                            return !m || !waiting.includes(m) || hasStatus(m, 'SILENCED');
                        })))) ||
            (pend.action === 'TALK' &&
                Array.isArray(pend.team) &&
                pend.team.length >= 2 &&
                pend.team.some((name) => {
                    const m = findMember(state, name);
                    return !m || !waiting.includes(m);
                }));
        if (state.combat.phase !== 'player' || actorNow?.name !== pend.actor || teamBroken) {
            refundPendingSkill(state, pend, events);
            delete state.combat.pending;
        }
    }
    // The enemies' turn has come (or its attacks are in): CONFUSED enemies swing wildly.
    if (!state.aiOutcomes && state.combat && (state.combat.phase === 'enemy' || state.combat.phase === 'defense'))
        applyWildAttacks(state, events);
    // Afraid, wildly confused, or explicitly skipped (`"kind":"skip"`) enemies don't launch an incoming attack.
    // If none remain to attack, advance directly to the next round instead of forcing a fake defense phase.
    if (
        state.combat?.phase === 'enemy' &&
        !state.combat.attacks.length &&
        !activeEnemies(state).some((enemy) => canAttack(state, enemy))
    ) {
        const hadExplicitSkip = Boolean(state.combat.skippedAttackers?.length);
        const active = activeEnemies(state);
        const allAfraid = !hadExplicitSkip && active.every((enemy) => hasStatus(enemy, 'FEAR'));
        const allHesitant = !hadExplicitSkip && !allAfraid && active.every((enemy) => hesitantSkipsAttack(state, enemy));
        say(
            events,
            'info',
            hadExplicitSkip
                ? 'No incoming attack to defend this round — next round.'
                : allAfraid
                  ? 'Every enemy is too afraid to attack. Next round.'
                  : allHesitant
                    ? active.length === 1
                        ? `${active[0].name} hesitates and holds back from attacking. Next round.`
                        : 'Every enemy hesitates and holds back from attacking. Next round.'
                    : 'No enemy can attack this round. Next round.',
        );
        startNextRound(state, rng, events);
        checkPartyWipe();
        collapsePositions(state, events);
    }
}

const PLAN_STOP_CLEAN_RE = /\b(?:clean(?:ly)?\s+(?:stop|break|cut|end|handoff|transition)|stop\s+clean(?:ly)?)\b/gi;
const PROSE_DEFENSE_HIT_RE =
    /\b(graz(?:es?|ed|ing)|scrap(?:es?|ed|ing)|clip(?:s|ped|ping)|nick(?:s|ed|ing)|sting(?:s|ing)?|stung|bruis(?:es?|ed|ing)|cut(?:s|ting)?|slash(?:es|ed|ing)?|burn(?:s|ed|ing)|scorch(?:es|ed|ing)?|slam(?:s|med|ming)?\s+into|smash(?:es|ed|ing)?\s+into|crash(?:es|ed|ing)?\s+into|catch(?:es)?\s+(?:you|your|her|his|their|the\s+hem)|caught\s+(?:you|your|her|his|their)|knock(?:s|ed)\s+(?:you|her|him|them)\s+(?:back|down|flat|off)|blood|bleed(?:s|ing)?|wound(?:s|ed)?|pain|jar(?:s|red)|rattl(?:es|ed)\s+(?:straight\s+)?through\s+(?:your|her|his)\s+ribs|tingling\s+all\s+over)\b/i;
const PROSE_DEFENSE_CLEAN_RE =
    /\b(without\s+a\s+(?:single\s+)?scratch|not\s+a\s+(?:single\s+)?scratch|unscathed|untouched|unharmed|completely\s+clear|cleanly\s+(?:clear|past|out\s+of\s+reach|away|beside|over|under|around)|(?:roll|rolls|rolled|dive|dives|dived|dove|leap|leaps|leapt|step|steps|stepped|slip|slips|slipped|duck|ducks|ducked|twist|twists|twisted|vault|vaults|vaulted)\s+clear\b|barrels?\s+(?:right\s+|straight\s+)?through\s+the\s+empty\s+space|misses?\s+(?:you|her|him|them|both|you\s+both|both\s+of\s+you|completely|entirely|wide)|(?:whips?|sails?|passes?|flies|sweeps?)\s+harmlessly)\b/i;

function extractCombatPlanText(mes) {
    const noThink = String(mes ?? '').replace(THINK_BLOCK, '\n');
    const chunks = [];
    for (const m of noThink.matchAll(/\[PLAN\]([\s\S]*?)\[\/PLAN\]/gi)) {
        chunks.push(m[1]);
    }
    for (const m of noThink.matchAll(/<details\b[^>]*>\s*<summary\b[^>]*>[\s\S]*?\bplan\b[\s\S]*?<\/summary>([\s\S]*?)<\/details>/gi)) {
        chunks.push(m[1].replace(/<[^>]+>/g, ' '));
    }
    if (!chunks.length) {
        const header = noThink.match(/^\s*(?:verdicts?\s*[:=][^\r\n]+(?:\r?\n\s*next\s*[:=][^\r\n]+)?)/i);
        if (header) chunks.push(header[0]);
    }
    if (!chunks.length) return '';
    return chunks.join('\n').replace(PLAN_STOP_CLEAN_RE, ' ');
}

function mapForgivingDefVerdictWord(word) {
    const w = String(word ?? '').toLowerCase();
    if (w.startsWith('counter')) return 'counter';
    if (w === 'clean' || w === 'unscathed') return 'clean';
    if (w === 'glancing' || w === 'partial' || w.startsWith('graz')) return 'glancing';
    if (w === 'full') return 'full';
    return null;
}

function inferForgivingDefenseVerdict(state, mes, attack, hit) {
    const member = findMember(state, hit?.name);
    const plan = extractCombatPlanText(mes);
    if (plan) {
        const nameCandidates = [];
        if (member?.name) {
            nameCandidates.push(escapeRegExp(member.name));
            const firstToken = member.name.trim().split(/\s+/)[0];
            if (
                firstToken &&
                firstToken.length >= 2 &&
                firstToken.toLowerCase() !== member.name.trim().toLowerCase() &&
                state.party.filter((m) => m.name.trim().split(/\s+/)[0].toLowerCase() === firstToken.toLowerCase()).length === 1
            ) {
                nameCandidates.push(escapeRegExp(firstToken));
            }
        }
        for (const namePat of nameCandidates) {
            const beforeMatch = plan.match(
                new RegExp(
                    `\\b(counter(?:ed|attack)?|clean|unscathed|glancing|grazed?|partial|full)\\b(?:\\s+[\\w-]+){0,3}?\\s+(?:for|on|by|to|vs\\.?|against)\\s+${namePat}\\b`,
                    'i',
                ),
            );
            if (beforeMatch) {
                const v = mapForgivingDefVerdictWord(beforeMatch[1]);
                if (v) return v;
            }
            const afterMatch = plan.match(
                new RegExp(
                    `\\b${namePat}\\b(?:\\s*\\([^)\\n]{0,60}\\))?\\s*(?:[:=—–-]|\\s+(?:verdict|is|gets|takes|earns|lands|dodges|avoids|blocks|parries|counters)\\b)(?:(?!\\band\\s+[A-Z])[^,;\\n|]){0,40}?\\b(counter(?:ed|attack)?|clean|unscathed|glancing|grazed?|partial|full)\\b`,
                    'i',
                ),
            );
            if (afterMatch) {
                const v = mapForgivingDefVerdictWord(afterMatch[1]);
                if (v) return v;
            }
            const parenMatch = plan.match(
                new RegExp(
                    `\\b${namePat}\\b\\s*\\([^)\\n]{0,50}?\\b(counter(?:ed|attack)?|clean|unscathed|glancing|grazed?|partial|full)\\b[^)\\n]*\\)`,
                    'i',
                ),
            );
            if (parenMatch) {
                const v = mapForgivingDefVerdictWord(parenMatch[1]);
                if (v) return v;
            }
            if (member && !attack?.nonDamaging && (hit?.damage ?? 0) > 0) {
                const hpMatch = plan.match(
                    new RegExp(
                        `\\b${namePat}\\b(?:(?!\\band\\s+[A-Z])[^,;\\n|]){0,45}?(\\d+)\\s*\\/\\s*(\\d+)\\s*HP\\s*(?:left|remaining)?`,
                        'i',
                    ),
                );
                if (hpMatch && Number(hpMatch[2]) === member.maxHp) {
                    const hpLeft = Number(hpMatch[1]);
                    if (hpLeft >= member.hp) return 'clean';
                    const taken = member.hp - hpLeft;
                    const glanceDmg = Math.max(1, Math.round(hit.damage * R.DEFENSE_VERDICTS.glancing));
                    return Math.abs(taken - hit.damage) < Math.abs(taken - glanceDmg) ? 'full' : 'glancing';
                }
            }
        }
        const allPlanTokens = [...plan.matchAll(/\b(counter(?:ed|attack)?|clean|unscathed|glancing|grazed?|partial|full)\b/gi)]
            .map((m) => mapForgivingDefVerdictWord(m[1]))
            .filter(Boolean);
        if (allPlanTokens.length && new Set(allPlanTokens).size === 1) {
            return allPlanTokens[0];
        }
    }

    const visibleProse = liveProse(mes)
        .replace(/^\s*verdicts?\s*[:=][^\r\n]+(?:\r?\n\s*next\s*[:=][^\r\n]+)?/i, '\n');
    if (PROSE_DEFENSE_CLEAN_RE.test(visibleProse) && !PROSE_DEFENSE_HIT_RE.test(visibleProse)) {
        return 'clean';
    }
    return 'glancing';
}

function inferForgivingActionVerdict(mes, kind) {
    const plan = extractCombatPlanText(mes);
    if (!plan) return kind === 'SKILL' ? 'partial' : 'hit';
    if (kind === 'SKILL') {
        const exp = plan.match(/\bverdicts?\s*[:=]?\s*(clean|partial|fizzle)\b/i);
        if (exp) return exp[1].toLowerCase();
        const tokens = [...plan.matchAll(/\b(clean|partial|fizzle)\b/gi)].map((m) => m[1].toLowerCase());
        if (tokens.length && new Set(tokens).size === 1) return tokens[0];
        return 'partial';
    }
    const exp = plan.match(/\bverdicts?\s*[:=]?\s*(critical|hit|glancing|miss)\b/i);
    if (exp) return exp[1].toLowerCase();
    const tokens = [...plan.matchAll(/\b(critical|hit|glancing|miss)\b/gi)].map((m) => m[1].toLowerCase());
    if (tokens.length && new Set(tokens).size === 1) return tokens[0];
    return 'hit';
}

function carriedConsumable(state, name) {
    if (typeof name !== 'string') return null;
    const hits = exactMatches(state.inventory, name);
    const it = hits.length === 1 && hits[0];
    return it && it.qty > 0 && !it.slot && (it.heal > 0 || it.cure || it.status || it.consumable) ? it : null;
}

// One inventory decision per user action. Build fresh events so cached tags
// remain immutable across swipes, edits and replay with different settings.
function itemEvents(state, found, input, pending, defenseItem, visible) {
    const phase = state.combat?.phase;
    if (phase === 'player') {
        return found.filter(t => {
            if (!state.aiOutcomes && pending?.offensive && t.name === 'STATUS' && !isBoolTrue(t.data?.independent) && !t.data?.attacker &&
                !isBoolTrue(t.data?.remove) && t.data?.targetSide !== 'party' &&
                offensiveTargets(state, findItem(state, pending.description), pending.target)
                    .some(e => sameName(e.name, t.data?.target))) return false;
            if (t.name !== 'TAKE') return true;
            const it = findItem(state, t.data?.item ?? t.data?.name);
            if (!it || !carriedConsumable(state, it.name)) return true;
            return pending?.action !== 'ITEM' && !pending?.withheld &&
                !found.some(event => event.name === 'ITEM' && sameName(event.data?.item, it.name));
        });
    }
    if (phase && phase !== 'defense') return found;
    if (!defenseItem && !state.inventory.length && !found.some(t => t.name === 'ITEM')) return found;
    const match = defenseItem ?? matchFreeformItem(state, state.party[0], input);
    const declared = defenseItem?.item ?? match?.item?.name;
    const target = defenseItem?.target ?? match?.target?.name;
    const actor = defenseItem?.actor ?? match?.actor?.name;
    const tags = found.filter(t => t.name === 'ITEM' && t.data);
    const blocked = itemPostponed(input) || (match && !declared && !match.candidates) ||
        (!match && (ITEM_NEGATION.test(input) || ITEM_SPECULATION.test(input) || ITEM_DISCUSSION.test(input) ||
            /[?]|(?:hand|give|pass|toss)\s/i.test(input))) || ((match || tags.length) && itemUsePrevented(visible()));
    const recover = state.chatItem !== 'ai' && state.chatRecovery !== 'strict';
    const allowedMember = (name, expected) => name == null ||
        (typeof name === 'string' && exactMatches(state.party, name).length === 1 && (!expected || sameName(name, expected)));
    const valid = tags.find(({ data }) => {
        const it = carriedConsumable(state, data.item ?? data.name);
        if (!it || it.offense || (declared && it.name !== declared)) return false;
        if (match?.candidates && (state.chatItem === 'code' || !match.candidates.includes(it.name))) return false;
        return allowedMember(data.target, target) && allowedMember(data.actor, actor);
    });
    const chosen = declared ?? (valid && carriedConsumable(state, valid.data.item ?? valid.data.name)?.name);
    const transfer = !phase && !match && !tags.length && !ITEM_NEGATION.test(input) &&
        !ITEM_SPECULATION.test(input) && /\b(?:hand|give|pass|toss)\b/i.test(input);
    const rest = found.filter(t => {
        if (t.name === 'ITEM' && t.data) return false;
        if (t.name !== 'TAKE' || !t.data) return true;
        const it = findItem(state, t.data.item ?? t.data.name);
        if (!it) return true;
        if (it.offense && tags.some(tag => sameName(tag.data.item, it.name))) return false;
        if (transfer) return true;
        if (it.name === chosen || match?.candidates?.includes(it.name)) return false;
        return !(blocked && carriedConsumable(state, it.name) && (match || identityKey(input).includes(identityKey(it.name))));
    });
    const take = declared && found.some(t => t.name === 'TAKE' && findItem(state, t.data?.item ?? t.data?.name)?.name === declared);
    if (blocked || !chosen) return rest;
    const canRecover = phase === 'defense'
        ? found.some(t => t.name === 'DEFEND' && t.data) || (state.forgiving && visible().trim())
        : take || (state.forgiving && visible().trim() && !found.some(t => t.name === 'REST' || t.name === 'ENCOUNTER'));
    if (!valid && (!recover || !canRecover || tags.length)) return rest;
    const use = {
        name: 'ITEM', raw: valid?.raw ?? '',
        data: { item: chosen, actor: actor ?? valid?.data.actor, target: target ?? valid?.data.target },
    };
    // A defensive heal must precede the impact even if the model wrote it last.
    if (phase === 'defense') return [use, ...rest];
    const anchor = valid ?? (take && found.find(t => t.name === 'TAKE'));
    const position = anchor ? found.indexOf(anchor) : found.length;
    const before = new Set(found.slice(0, position));
    rest.splice(rest.filter(t => before.has(t)).length, 0, use);
    return rest;
}

function joinEnemyTarget(state, found, visible) {
    if (!state.combat) return null;
    const foes = activeEnemies(state);
    if (!foes.length) return null;
    for (const tag of found) {
        if (tag.name !== 'JOIN' || !tag.data?.name) continue;
        const foe = findEnemy(state.combat, tag.data.name, { activeOnly: true });
        if (foe) return foe;
    }
    if (state.forgiving && typeof visible === 'function') {
        for (const m of visible().matchAll(/^[ \t]*#{1,3}[ \t]+\*{0,2}([^\r\n*#<>]+?)\*{0,2}[ \t]+joined the party[.!]?[ \t]*$/gim)) {
            const foe = findEnemy(state.combat, m[1], { activeOnly: true });
            if (foe) return foe;
        }
    }
    return null;
}

function fleeingEnemyTargets(state, found) {
    if (!state.combat || state.combat.locked) return [];
    const foes = activeEnemies(state);
    if (!foes.length) return [];
    const out = [];
    const pushFoe = (foe) => {
        if (foe && !out.includes(foe)) out.push(foe);
    };
    for (const tag of found) {
        if (!tag?.data) continue;
        if (tag.name === 'LEAVE') {
            const d = tag.data;
            const enemyOnly = d.targetSide === 'enemy' || d.side === 'enemy' || (d.enemy != null && d.name == null);
            const q = cleanQueryName(d.name ?? d.enemy ?? d.target, 40);
            if (!q || (!enemyOnly && findMember(state, q))) continue;
            if (/^(?:all(?:\s+(?:enemies|foes))?)$/i.test(q)) {
                for (const f of foes) pushFoe(f);
            } else {
                pushFoe(findEnemy(state.combat, q, { activeOnly: true }));
            }
        } else if (tag.name === 'ATTACK') {
            const d = tag.data;
            const rawAttacker = cleanQueryName(d.attacker ?? d.enemy, 40);
            const attacker = rawAttacker ? findEnemy(state.combat, rawAttacker, { activeOnly: true }) : null;
            if (!attacker) continue;
            const moveInfo = R.classifyEnemyMove(cleanQueryName(d.name ?? d.attack, 50) || 'Attack', d, {
                nsfw: Boolean(state.nsfw),
            });
            if (moveInfo.fleeCombat) pushFoe(attacker);
        }
    }
    return out;
}

function forgivingLetEnemyFleeTargets(state, answeredText, found, visible) {
    if (!state.forgiving || state.aiOutcomes || !state.combat || state.combat.locked || !M.ordinary(state.combat.cls)) {
        return [];
    }
    const foes = activeEnemies(state);
    if (!foes.length) return [];
    const input = String(answeredText ?? '').trim();
    if (!input || withheldAction(input) || DIRECT_STRIKE_VERB_RE.test(input) || !PLAYER_LET_ENEMY_FLEE_RE.test(input)) {
        return [];
    }
    if (found.some((t) => t.name === 'ATTACK' && t.data)) return [];
    if (typeof visible !== 'function') return [];
    const replyProse = visible();
    if (!replyProse.trim() || !PROSE_ENEMY_FLED_RE.test(replyProse) || PROSE_REFUSED_FLEE_RE.test(replyProse)) {
        return [];
    }
    const pluralAll = /\b(?:them|all\s+of\s+them|everyone|the\s+(?:enemies|foes|bandits|raiders|guards|wolves|goblins|thugs|survivors|rest))\b/i.test(
        input,
    );
    const namedInInput = !pluralAll ? matchFreeformEnemies(state, input) : [];
    return namedInInput.length ? namedInInput : foes;
}

// Reject the entire mechanical reply before applying any ancillary events.
// An invalid decision must not allow a second action, a hit or a resource debit.
function acceptChatReply(state, found, events, visible) {
    const pending = state.combat?.pending;
    if (pending?.action === 'ITEM' && pending.invalid) return false;
    if ((pending?.offensive || pending?.hint?.offensive) && itemUsePrevented(visible(), true)) return false;
    if (state.contextualCombat && (pending?.offensive || pending?.hint?.offensive)) {
        const decisions = found.filter(t => playerEvents.has(t.name));
        const tag = decisions[0];
        const hint = pending.hint ?? pending;
        const d = tag?.data;
        if (decisions.length !== 1 || tag.name !== 'ITEM' || !d ||
            (hint.description && !sameName(hint.description, d.item ?? d.name)) ||
            typeof d.target !== 'string' || (hint.target && !sameName(hint.target, d.target)) || d.targets != null || d.team != null ||
            (d.actor != null && !sameName(d.actor, pending.actor)) ||
            !normalizeItemVerdict(d.verdict)) return false;
    }
    if (pending?.hint?.improvise) {
        const decisions = found.filter(tag => playerEvents.has(tag.name));
        if (decisions.length !== 1 || itemUsePrevented(visible())) return false;
        const [tag] = decisions;
        if (tag.name === 'ITEM') {
            const propUse = improvisedUse(state, pending.hint, tag.data);
            if (!propUse) return false;
            state.combat.pending = { action: 'ITEM', actor: pending.actor, description: pending.hint.description,
                target: propUse.target, propUse };
            return true;
        }
        if (pending.hint.explicit || !['ACT', 'TALK'].includes(tag.name)) return false;
        pending.hint = { action: 'TALK', target: pending.hint.target };
    }
    if (!pending?.freeform) return true;
    if (pending.invalid) return false;
    const decisions = found.filter(tag => playerEvents.has(tag.name));
    // A repeated echo of the same item is one use, including in strict mode.
    if (decisions.length > 1 && decisions.every(t => t.name === 'ITEM' && t.data &&
        sameName(t.data.item, decisions[0].data.item) &&
        sameName(t.data.target ?? pending.actor, decisions[0].data.target ?? pending.actor) &&
        sameName(t.data.actor ?? pending.actor, decisions[0].data.actor ?? pending.actor))) decisions.length = 1;
    if (pending.needsIntent) {
        if (decisions.length === 0) {
            const recruited = joinEnemyTarget(state, found, visible);
            const allowTalk = !pending.hint?.action || pending.hint.action === 'TALK';
            if (recruited && allowTalk && (!pending.hint?.target || sameName(pending.hint.target, recruited.name))) {
                reserve(state, '', pending.seed, events, {
                    action: 'TALK',
                    target: recruited.name,
                    description: pending.description,
                    ...(pending.hint?.team ? { team: pending.hint.team } : {}),
                });
                return !state.combat.pending.invalid;
            }
            const fledFoes = fleeingEnemyTargets(state, found);
            const forgivingFled = !fledFoes.length
                ? forgivingLetEnemyFleeTargets(state, pending.description, found, visible)
                : [];
            const leavingFoes = fledFoes.length ? fledFoes : forgivingFled;
            if (
                leavingFoes.length &&
                allowTalk &&
                (!pending.hint?.target || leavingFoes.some((f) => sameName(pending.hint.target, f.name)))
            ) {
                reserve(state, '', pending.seed, events, {
                    action: 'TALK',
                    ...(leavingFoes.length === 1 ? { target: leavingFoes[0].name } : {}),
                    description: pending.description,
                    ...(pending.hint?.team ? { team: pending.hint.team } : {}),
                });
                return !state.combat.pending.invalid;
            }
            return false;
        }
        if (decisions.length !== 1) return false;
        const cmd = decideChatAction(state, pending, decisions[0]);
        if (!cmd || (cmd.action === 'ITEM' && !pending.hint?.offensive &&
            itemUsePrevented(visible(), !!carriedConsumable(state, cmd.description)?.offense))) return false;
        reserve(state, '', pending.seed, events, cmd);
        return !state.combat.pending.invalid;
    }
    if (pending.action === 'ITEM' && !pending.offensive && itemUsePrevented(visible())) return false;
    if (pending.offensive && decisions.length && (decisions.length !== 1 || decisions[0].name !== 'ITEM' ||
        !sameName(decisions[0].data?.item ?? decisions[0].data?.name, pending.description) ||
        !sameName(decisions[0].data?.target, pending.target) || decisions[0].data?.targets != null ||
        (decisions[0].data?.actor && !sameName(decisions[0].data.actor, pending.actor)))) return false;
    if (pending.withheld && decisions.some(t => eventAction(t.name) !== 'TALK')) return false;
    const tag = decisions.find(t => t.data && eventAction(t.name) === pending.action);
    if (state.chatRecovery === 'strict') {
        if (!tag || decisions.length !== 1 || (tag.data.actor && !sameName(tag.data.actor, pending.actor))) return false;
        const chosen = tag.data.target ?? tag.data.enemy ?? tag.data.targets?.[0];
        if (chosen && pending.target && !pending.targetFlexible && !sameName(chosen, pending.target)) return false;
        if (pending.action === 'ITEM' && (!sameName(tag.data.item ?? tag.data.name, pending.description) ||
            (tag.data.target && !sameName(tag.data.target, pending.target)))) return false;
        if (['FIGHT', 'SHOOT'].includes(pending.action) && !Object.hasOwn(R.FIGHT_VERDICTS, norm(tag.data.verdict))) return false;
        if (pending.action === 'SKILL' && !normalizeSkillVerdict(tag.data.verdict)) return false;
    }
    if (state.chatTarget !== 'code' && (pending.targetFlexible ||
        (!pending.target && activeEnemies(state).length > 1 && ['FIGHT', 'SHOOT'].includes(pending.action)))) {
        const roster = pending.supportFlexible ? state.party : activeEnemies(state);
        if (tag) {
            const targets = tag.data.targets ?? [tag.data.target ?? tag.data.enemy];
            if (!Array.isArray(targets) || !targets.length ||
                !targets.every(n => exactMatches(roster, n).length === 1 ||
                    (pending.action === 'SKILL' && sameName(n, pending.supportFlexible ? 'Party' : 'All enemies')))) return false;
        } else if (!state.forgiving || pending.supportFlexible || matchFreeformEnemies(state, visible()).length !== 1) {
            return false;
        }
    }
    return true;
}

/** Apply one chat message and return its events. Keep log positions separate from saved dice inputs. */
export function applyMessage(state, message, index, tags = null, answered = null, validate = null, legacyDefense = false) {
    const events = [];
    if (!message) return events;
    syncPcLevel(state);
    if (message.is_user) {
        if (isOutOfCharacter(message)) state.paused = true;
        else delete state.paused;
    }
    const isReply = !message.is_user && !isSystemMessage(message);
    const isAi = isReply && !state.paused;
    if (isReply) delete state.paused;

    const rollSeed = (!message.is_user && answered?.is_user ? turnSeed(answered, true) : turnSeed(message)) ?? index;
    if (message.is_user && !state.paused && currentActor(state)) reserve(state, message.mes, rollSeed, events);
    if (message.is_user && !state.paused && state.combat?.phase === 'defense') {
        state.combat.lastDefenseInput = defenseText(message.mes);
        const savedMode = message.extra?.momentum_defense_code;
        state.combat.defenseMode = typeof savedMode === 'boolean' ? savedMode : state.codeDefenseHabits !== false;
        const defTargets = new Set(state.combat.attacks.flatMap((att) => att.hits.map((h) => h.name)));
        const defaultDefActor =
            state.party.find((m) => !m.downed && defTargets.has(m.name)) ??
            state.party.find((m) => !m.downed) ??
            state.party[0];
        const matchedDefItem = matchFreeformItem(state, defaultDefActor, message.mes);
        if (matchedDefItem?.item) {
            state.combat.defenseItem = {
                actor: matchedDefItem.actor.name,
                item: matchedDefItem.item.name,
                target: matchedDefItem.target.name,
            };
        } else {
            delete state.combat.defenseItem;
        }
    }
    let prose;
    const visible = () => (prose ??= liveProse(message.mes));
    let found = isAi ? tags ?? parseTags(message.mes) : [];
    if (isAi && state.combat?.phase === 'player' && !acceptChatReply(state, found, events, visible)) {
        const p = state.combat.pending;
        if (p.cost || p.payments?.length) refundPendingSkill(state, p, events);
        delete state.combat.pending;
        const hint = p.hint ?? p;
        const held = hint.action === 'ITEM' && hint.description ? findItem(state, hint.description) : null;
        say(events, 'warn', held?.qty > 0
            ? `${held.name} is still in your bag. Your turn is still open. Choose ITEM or name the item and target in chat.`
            : 'Unclear or invalid action. Your turn is still open. Choose a command or clarify your intent.');
    } else if (isAi) {
        const saved = message.extra?.momentum_world;
        const update = saved && saved.hash === hashString(message.mes ?? '') ? saved.update : null;
        let evidenceText;
        const evidence = () => (evidenceText ??= identityProse(message.mes));
        const identities = identityReports(found, update, evidence, {
            strictTags: message.extra?.momentum_identity === 1, strictTracker: saved?.identityVersion === 1,
        });
        for (const r of identities) {
            if (r.kind === 'locations' && r.status === 'confirmed') linkPlace(state, r);
        }
        const reports = identities.filter(r => r.kind === 'npcs');
        let changes = reports.filter(r => r.status === 'confirmed');
        if (!reports.length && state.forgiving && !state.combat && state.party.some(m => !m.pc && numberedRole(m.name)) &&
            !found.some(tag => tag.name === 'RENAME') && /name/i.test(message.mes)) {
            changes = attributedReveals(state.party, evidence());
        }
        changes = changes.map(link => ({ ...link, from: revealSource(state, link.from) }))
            .filter(link => !separated(state.npcApart, link.from, link.to) && !renameProblem(state, link, { joining: true }));
        const sheets = state.ignoreSheets ? null : parseSheets(message.mes);
        const inline = sheets?.npcs;
        const pendingDepartures = [];
        if (inline || Array.isArray(update?.npcs)) {
            for (const npc of [...(inline ?? []), ...(Array.isArray(update?.npcs) ? update.npcs : [])]) {
                if (!npc?.lifeState) continue;
                const link = changes.find(r => identityKey(r.to) === identityKey(npc.name));
                const row = link ? { ...npc, name: link.from, evidenceName: npc.name } : npc;
                // The LEAVE tag may still be ahead of us in this same reply.
                if (row.lifeState === 'deceased' && exactMatches(state.party, canonicalName(state, row.name)).length) {
                    pendingDepartures.push(row);
                } else setLife(state, row, evidence);
            }
        }
        // Resolve a same-reply JOIN against the original enemy or companion.
        // A redundant JOIN under the new name cannot spend a second slot.
        const joinName = name => {
            const link = changes.find(r => identityKey(r.to) === identityKey(name));
            if (!link) return name;
            return exactMatches(state.party, link.from)[0]?.name ??
                exactMatches(activeEnemies(state), link.from)[0]?.name ?? link.from;
        };
        if (changes.length) {
            const joining = new Set(found.filter(t => t.name === 'JOIN').map(t => identityKey(t.data?.name)));
            const keep = new Set(changes.filter(r => joining.has(identityKey(r.to))).map(r => identityKey(r.from)));
            found = found.filter(tag => tag.name !== 'LEAVE' || !keep.has(identityKey(tag.data?.name)))
                .map(tag => tag.name === 'JOIN' && tag.data
                    ? { ...tag, data: { ...tag.data, name: joinName(tag.data.name) } } : tag);
        }
        const phase = state.combat?.phase;
        const pending = state.combat?.pending;
        const pendingDefItem = state.combat?.defenseItem ?? null;
        const pendingDefInput = state.combat?.lastDefenseInput ?? '';
        if (state.combat) {
            delete state.combat.defenseItem;
            delete state.combat.lastDefenseInput;
        }
        let acted = false;
        const openingItem = !phase && answered?.is_user && found.some(t => t.name === 'ENCOUNTER' && t.data)
            ? openingItemAttempt(state, answered.mes) : null;
        const openingTags = found;
        if (openingItem) {
            // Exactly one action can open a fight. Never execute a second
            // FIGHT/SHOOT or let a redundant TAKE spend the same item.
            found = found.filter(t => !playerEvents.has(t.name) &&
                !(t.name === 'TAKE' && findItem(state, t.data?.item ?? t.data?.name)?.offense));
        } else if (answered?.is_user || pendingDefInput) {
            found = itemEvents(state, found, actionClause(answered?.mes ?? pendingDefInput), pending, pendingDefItem, visible);
        }
        const defenseByMember = phase === 'defense' && pendingDefInput && found.some((t) => t.name === 'POS')
            ? defenseInputs(state.combat, pendingDefInput, state.party)
            : null;
        // Some models return a separate comment for each targeted defender.
        const defenses = found.filter((t) => t.name === 'DEFEND' && t.data);
        const results = defenses.flatMap((t) => (Array.isArray(t.data.results) ? t.data.results : [t.data]));
        if (found.length) state.usesEngine = true;
        const owedDrop = state.aftermath?.drop === true;
        const dropTier = owedDrop
            ? state.aftermath?.cls === 'BOSS' || state.aftermath?.cls === 'CLIMAX BATTLE'
                ? 'rare'
                : state.aftermath?.cls === 'MINI-BOSS'
                  ? 'uncommon'
                  : 'common'
            : null;
        state.aftermath = null;
        const hasValidGive = found.some((tag) => {
            const itemName =
                (tag.name === 'GIVE' || tag.name === 'EQUIP') && tag.data ? extractGearTagName(tag.data).name : '';
            return Boolean(itemName && !PLACEHOLDER_NAMES.has(itemName.toLowerCase()));
        });
        if (owedDrop && !hasValidGive) {
            say(
                events,
                'warn',
                'The item that dropped in the last battle was never given. Add one with /momentum give <item> [heal <n>].',
            );
        }
        let defended = false;
        let joinedThisReply = false;
        const hasAttackTag = found.some((t) => t.name === 'ATTACK' && t.data);
        const deferJoinTurn = () => Boolean(state.combat && (state.combat.phase !== 'player' || hasAttackTag));
        const pendingJoinKeys = new Set(
            found
                .filter((t) => t.name === 'JOIN' && t.data?.name !== undefined)
                .map((t) => identityKey(cleanEntityName(t.data.name, 40)))
                .filter(Boolean),
        );
        if (state.forgiving && !found.some((t) => t.name === 'JOIN')) {
            const visibleForJoin = visible();
            for (const m of visibleForJoin.matchAll(/^[ \t]*#{1,3}[ \t]+\*{0,2}([^\r\n*#<>]+?)\*{0,2}[ \t]+joined the party[.!]?[ \t]*$/gim)) {
                const k = identityKey(cleanEntityName(m[1], 40));
                if (k) pendingJoinKeys.add(k);
            }
        }
        // These commands require no judgment (or resolve TALK/ACT upfront using any RPG_TALK/RPG_ACT verdict tag before attacks).
        const actorNow = currentActor(state);
        const explicitFledTargets = fleeingEnemyTargets(state, found);
        if (state.aiOutcomes && phase === 'player') {
            const decisions = found.filter(t => playerEvents.has(t.name));
            acted = decisions.length === 1 && aiAction(state, pending, decisions[0], makeRng(rollSeed), events);
            if (!acted && actorNow && pending && !pending.invalid &&
                ['TALK', 'SURRENDER', 'SKIP', 'INTENT'].includes(pending.action) &&
                decisions.every(t => ['TALK', 'ACT', 'SURRENDER'].includes(t.name)) &&
                (joinEnemyTarget(state, found) || explicitFledTargets.length > 0)) {
                const team = pending.team?.length ? pending.team.map(n => findMember(state, n)).filter(Boolean) : [actorNow];
                for (const m of team) useTurn(state, m, events);
                acted = true;
            }
            if (!acted) found = [];
        } else if (state.aiOutcomes && phase === 'defense') {
            defended = aiDefense(state, defenses, results, found, pendingDefInput, events);
            if (!defended) found = [];
        } else if (
            phase === 'player' &&
            actorNow &&
            !pending?.invalid &&
            ['DEFEND', 'FLEE', 'ITEM', 'SKIP', 'TALK'].includes(pending?.action)
        ) {
            if (pending.action === 'TALK') {
                const talkTagIdx = found.findIndex((t) => (t.name === 'TALK' || t.name === 'ACT') && t.data);
                if (talkTagIdx >= 0) {
                    const talkTag = found[talkTagIdx];
                    const tRng = makeRng(hashString(`${rollSeed}|${talkTagIdx}|${talkTag.raw}`));
                    HANDLERS.TALK(
                        state,
                        {
                            ...talkTag.data,
                            team: pending.team,
                            actor: actorNow.name,
                            target:
                                pending.target && !pending.targetFlexible
                                    ? pending.target
                                    : talkTag.data.target || pending.target,
                        },
                        tRng,
                        events,
                    );
                } else {
                    const forgivingFallback = Boolean(
                        state.forgiving &&
                            !pendingJoinKeys.size &&
                            !explicitFledTargets.length &&
                            visible().trim() &&
                            (pending.isActCommand ||
                                (pending.target && findEnemy(state.combat, pending.target, { activeOnly: true }))),
                    );
                    HANDLERS.TALK(
                        state,
                        {
                            actor: actorNow.name,
                            target: pending.target,
                            act: pending.description,
                            team: pending.team,
                            forgivingFallback,
                        },
                        makeRng(rollSeed),
                        events,
                    );
                }
            } else {
                const name = pending.action === 'DEFEND' ? 'GUARD' : pending.action;
                const itemTagData = name === 'ITEM' ? found.find(t => t.name === 'ITEM')?.data : null;
                HANDLERS[name](
                    state,
                    { actor: actorNow.name, item: pending.description, target: pending.target, talk: Boolean(pending.talk),
                        verdict: pending.offensive && state.contextualCombat
                            ? normalizeItemVerdict(itemTagData?.verdict)
                            : undefined,
                        ...(itemTagData && (isBoolTrue(itemTagData.immune) || norm(itemTagData.verdict) === 'immune')
                            ? { immune: true }
                            : {}) },
                    makeRng(rollSeed),
                    events,
                );
            }
            acted = true;
        }
        const awaitsJoin = (targetName) => {
            const cleaned = cleanEntityName(targetName, 40);
            if (!cleaned || exactMatches(state.party, cleaned).length) return false;
            return pendingJoinKeys.has(identityKey(cleaned));
        };
        const postJoinActions = [];
        const flushPostJoin = () => {
            for (let i = postJoinActions.length - 1; i >= 0; i--) {
                if (findMember(state, postJoinActions[i].who)) {
                    const [{ run }] = postJoinActions.splice(i, 1);
                    if (!state.gameOver) run();
                }
            }
        };
        const deferredPos = [];
        const deferredGear = [];
        let deferredOpeningStrike = null;
        const blockedCombatLoot = [];
        const flushDeferredGear = () => {
            while (deferredGear.length) {
                const g = deferredGear.shift();
                if (!state.gameOver) HANDLERS[g.name](state, g.data, g.rng, events);
            }
        };
        const runOpeningStrike = (strikeName, strikeData, strikeRng) => {
            if (!state.combat || state.gameOver) return;
            const a = currentActor(state);
            if (!a) return;
            acted = true;
            const shouldConsumeTurn = Boolean(
                !state.combat.playerAmbush && (hasAttackTag || waitingMembers(state).length > 1),
            );
            if (state.aiOutcomes) {
                acted = aiAction(state, { action: strikeName, target: strikeData.target },
                    { name: strikeName, data: strikeData }, strikeRng, events, state.combat.playerAmbush);
                return;
            }
            doFight(state, { ...strikeData, actor: strikeData.actor || a.name }, strikeRng, events, {
                ranged: strikeName === 'SHOOT',
                consumeTurn: shouldConsumeTurn,
            });
            flushDeferredGear();
        };
        let itemResolved = false;
        const flushDeferredOpeningStrike = () => {
            if (openingItem && !itemResolved && state.combat && !state.gameOver) {
                itemResolved = true;
                acted = resolveOpeningItem(state, openingItem, openingTags, events, visible);
                if (!acted) say(events, 'warn', 'Opening item use could not be confirmed. No item was spent.');
            }
            if (!deferredOpeningStrike) return;
            const pendingStrike = deferredOpeningStrike;
            deferredOpeningStrike = null;
            runOpeningStrike(pendingStrike.name, pendingStrike.data, pendingStrike.rng);
        };
        const incomingAttacks = [];
        const trades = !phase && found.some(t => t.name === 'TRADE' || t.name === 'GOLD')
            ? tradeEvents(found, answered?.is_user ? String(answered.mes ?? '') : '') : null;
        found.forEach((tag, n) => {
            if (trades?.has(tag)) {
                tag = trades.get(tag);
                if (!tag) return;
            }
            if (!tag.data) {
                say(events, 'warn', `RPG_${tag.name} had unreadable JSON and was ignored.`);
                return;
            }
            const rng = makeRng(hashString(`${rollSeed}|${n}|${tag.raw}`));
            if (state.gameOver) return;
            const { name, data } = tag;
            if (name === 'END') return; // Only settle() can confirm a victory, escape or defeat.
            if (state.aiOutcomes && phase && (playerEvents.has(name) || name === 'DEFEND' || name === 'GAME_OVER')) return;
            if (playerEvents.has(name)) {
                if (!phase && name === 'ITEM') {
                    const savedCombat = state.combat;
                    state.combat = null;
                    doItem(state, data, events);
                    state.combat = savedCombat;
                    return;
                }
                if (phase === 'defense' && name === 'ITEM') {
                    doItem(state, data, events);
                    return;
                }
                if (phase === 'player' && name === 'YIELD' && acted && state.combat &&
                    pending?.action === 'TALK' && !pending.withheld && FREEFORM_YIELD_RE.test(pending.description) &&
                    !withheldAction(pending.description) && norm(data.verdict) === 'accepted') {
                    doYield(state, data, rng, events);
                    flushDeferredGear();
                    return;
                }
                if (!phase && state.combat && !withheldAction(answered?.mes) && (name === 'FIGHT' || name === 'SHOOT') && !acted && !deferredOpeningStrike) {
                    const hasLaterLoadout = found
                        .slice(n + 1)
                        .some((t) => ['GIVE', 'EQUIP', 'JOIN'].includes(t.name) && t.data);
                    if (hasLaterLoadout) {
                        deferredOpeningStrike = { name, data, rng };
                    } else {
                        runOpeningStrike(name, data, rng);
                    }
                    return;
                }
                const a = currentActor(state);
                const expectedName = pending?.action === 'DEFEND' ? 'GUARD' : pending?.action;
                const shootMatch = expectedName === 'SHOOT' && (name === 'FIGHT' || name === 'SHOOT');
                const freeformSkip = Boolean(
                    pending?.freeform &&
                        (expectedName === 'FIGHT' || expectedName === 'SHOOT') &&
                        (name === 'SKIP' || name === 'TALK' || name === 'ACT'),
                );
                if (!acted && a && pending && !pending.invalid && pending.freeform) {
                    // Stubborn cheap-model safeguard: pre-reserved freeform SKILL answered with RPG_FIGHT / RPG_SHOOT.
                    if (expectedName === 'SKILL' && (name === 'FIGHT' || name === 'SHOOT')) {
                        const fv = R.normalizeVerdict(data.verdict, R.FIGHT_VERDICTS, 'hit');
                        const mappedVerdict = fv === 'miss' ? 'fizzle' : fv === 'glancing' ? 'partial' : 'clean';
                        acted = true;
                        skill(
                            state,
                            {
                                actor: a.name,
                                name: pending.description || 'Skill',
                                verdict: mappedVerdict,
                                ...(data.target ? { targets: [data.target] } : {}),
                            },
                            rng,
                            events,
                        );
                        flushDeferredGear();
                        return;
                    }
                }
                if (
                    acted ||
                    !a ||
                    !pending ||
                    pending.invalid ||
                    (name === 'SKILL' && !normalizeSkillVerdict(data.verdict)) ||
                    (name !== expectedName && !shootMatch && !freeformSkip)
                )
                    return;
                acted = true;
                HANDLERS[shootMatch ? 'SHOOT' : name](
                    state,
                    {
                        ...data,
                        actor: a.name,
                        target: pending.targetFlexible
                            ? data.target || pending.target
                            : pending.target || data.target,
                        item: pending.description || data.item,
                        ...(freeformSkip ? { talk: true } : {}),
                    },
                    rng,
                    events,
                );
                flushDeferredGear();
            } else if (name === 'ATTACK') {
                flushDeferredOpeningStrike();
                if (!phase && state.combat?.playerAmbush) return;
                if (
                    phase === 'enemy' ||
                    (!phase && (state.combat?.phase === 'enemy' || state.combat?.ambush)) ||
                    ((phase === 'player' || (!phase && state.combat)) && acted)
                ) {
                    const count = state.combat?.attacks.length;
                    doAttack(state, data, rng, events);
                    if (state.combat?.attacks.length > count) incomingAttacks.push(state.combat.attacks.at(-1));
                }
            } else if (name === 'DEFEND') {
                if (phase === 'defense' && tag === defenses[0]) {
                    doDefend(state, { results, playerInput: pendingDefInput }, rng, events);
                    defended = true;
                    flushDeferredGear();
                }
            } else if (name === 'EQUIP' || name === 'UNEQUIP') {
                const who = data.target ?? data.member ?? data.actor;
                if (name === 'EQUIP' && awaitsJoin(who)) {
                    postJoinActions.unshift({
                        who,
                        run: () => doEquip(state, data, rng, events, { dropTier: !phase ? dropTier : null }),
                    });
                } else if ((phase === 'player' && !acted) || (phase === 'defense' && !defended)) {
                    deferredGear.push({ name, data, rng });
                } else if (name === 'EQUIP') {
                    doEquip(state, data, rng, events, { dropTier: !phase ? dropTier : null });
                } else {
                    doUnequip(state, data, events);
                }
            } else if (name === 'JOIN') {
                const wasOutOfCombat = !state.combat;
                const defectedFoe = Boolean(state.combat && findEnemy(state.combat, data.from ?? data.name, { activeOnly: true }));
                if (
                    doJoin(
                        state,
                        {
                            name: data.name,
                            from: data.from,
                            as: data.as,
                            realName: data.realName,
                            rename: data.rename,
                            level: data.level,
                            lv: data.lv,
                            tier: data.tier,
                            rank: data.rank,
                            build: data.build,
                            archetype: data.archetype,
                            stats: data.stats,
                            pos: data.pos,
                            position: data.position,
                            formation: data.formation,
                        },
                        events,
                        { deferTurnThisRound: deferJoinTurn(), at: index },
                    )
                ) {
                    joinedThisReply = true;
                    if (defectedFoe && phase === 'player' && !acted && pending && !pending.invalid &&
                        ['TALK', 'SURRENDER'].includes(pending.action) && currentActor(state)) {
                        useTurn(state, currentActor(state), events);
                        acted = true;
                    }
                    flushPostJoin();
                    if (
                        wasOutOfCombat &&
                        R.normalizePosition(data.pos ?? data.position ?? data.formation) === 'cover' &&
                        found.slice(n + 1).some((t) => t.name === 'ENCOUNTER' && t.data)
                    ) {
                        deferredPos.push({ target: data.name, pos: 'cover' });
                    }
                }
            } else if (name === 'LEAVE') {
                const left = doLeave(state, data, events);
                if (
                    left?.kind === 'enemy' &&
                    phase === 'player' &&
                    !acted &&
                    pending &&
                    !pending.invalid &&
                    ['TALK', 'SURRENDER', 'SKIP', 'INTENT'].includes(pending.action) &&
                    currentActor(state)
                ) {
                    useTurn(state, currentActor(state), events);
                    acted = true;
                }
            } else if ((name === 'CLOTHING' || name === 'POS') && awaitsJoin(data.target)) {
                postJoinActions.unshift({
                    who: data.target,
                    run: () => (name === 'POS' ? doPosition(state, data, events) : doClothing(state, data, events)),
                });
            } else if (
                name === 'POS' &&
                ((!state.combat &&
                    data?.target &&
                    (data.targetSide === 'enemy' || !findMember(state, data.target)) &&
                    found.slice(n + 1).some((t) => t.name === 'ENCOUNTER' && t.data)) ||
                    (R.normalizePosition(data?.pos ?? data?.position ?? data?.value) === 'cover' &&
                        !R.hasCoverProps(state.combat?.env) &&
                        found.slice(n + 1).some((t) => t.name === 'ENV' && t.data)))
            ) {
                deferredPos.push(data);
            } else if (['OPTIONS', 'ENV', 'SCENE', 'STATUS', 'CLOTHING', 'ENCOUNTER', 'POS', 'SPOT', 'EVADE'].includes(name)) {
                if (name === 'STATUS') {
                    if (state.aiOutcomes && phase === 'defense' && !isBoolTrue(data.remove) && data.turns !== 0 &&
                        partyDebuff(state, data.status) && results.some(r => sameName(r.target, data.target)) &&
                        !results.some(r => sameName(r.target, data.target) && ['full', 'glancing'].includes(r.verdict))) return;
                    if (bindAttackDebuff(state, incomingAttacks, data)) return;
                    // An item already resolved its own effect. A follow-up
                    // debuff only applies through its actual attack/defense.
                    if (!state.aiOutcomes && (openingItem || (state.contextualCombat && (pending?.offensive || pending?.propUse))) &&
                        !isBoolTrue(data.independent) && !isBoolTrue(data.remove)) return;
                }
                let effectiveData = data;
                if (name === 'POS' && state.combat && !(data?.spot ?? data?.where ?? data?.at ?? data?.prop ?? data?.location)) {
                    const whoQuery = cleanQueryName(data?.target, 40);
                    const defRow =
                        phase === 'defense'
                            ? results.find(
                                  (r) =>
                                      !whoQuery ||
                                      (r?.target && norm(cleanQueryName(r.target, 40)) === norm(whoQuery)),
                              )
                            : null;
                    const ctx = [defRow?.move, defenseByMember?.get(findMember(state, whoQuery)?.name), pending?.description].filter(Boolean).join(' ');
                    if (ctx) effectiveData = { ...data, contextText: ctx };
                }
                HANDLERS[name](state, effectiveData, rng, events, index, answered);
                if ((name === 'ENV' || name === 'ENCOUNTER') && deferredPos.length) {
                    const hasLaterEnv = found.slice(n + 1).some((t) => t.name === 'ENV' && t.data);
                    if (name === 'ENV' || !hasLaterEnv) {
                        while (deferredPos.length) {
                            const posData = deferredPos.shift();
                            if (!state.gameOver) doPosition(state, posData, events);
                        }
                    }
                }
            } else if (name === 'GAME_OVER') {
                if (!state.noGameOver) {
                    for (const m of state.party) {
                        m.hp = 0;
                        m.downed = true;
                        m.momentum = 0;
                        m.guard = false;
                        delete m.wounded;
                        delete m.wasDowned;
                        clearCombatSpot(m);
                        m.statuses = {};
                    }
                    state.combat = null;
                    state.gameOver = true;
                    syncPartyFormation(state);
                    say(events, 'bad', 'GAME OVER.');
                } else if (state.combat) {
                    endCombat(state, 'defeat', rng, events);
                } else {
                    const pc = state.party[0];
                    pc.hp = 1;
                    pc.downed = false;
                    pc.momentum = 0;
                    pc.guard = false;
                    if (!memberResistingGear(pc, 'EXHAUSTED')) {
                        pc.wounded = true;
                        pc.statuses.EXHAUSTED = 1;
                    }
                    say(events, 'warn', `${pc.name} survived lethal trauma at 1 HP (No game over mode active).`);
                }
            } else if (phase && name === 'GIVE') {
                const lootName = cleanText(data.item ?? data.name, 40);
                if (lootName && norm(lootName) && !PLACEHOLDER_NAMES.has(lootName.toLowerCase())) {
                    blockedCombatLoot.push(lootName);
                }
            } else if (!phase && name !== 'END') {
                if (name === 'GIVE') {
                    const wantsHeal = isBoolTrue(data.heal) || (toInt(data.heal) ?? 0) > 0;
                    const explicitHealInt =
                        typeof data.heal === 'boolean' || /^(true|false|yes|no)$/i.test(String(data.heal ?? '').trim())
                            ? null
                            : toInt(data.heal);
                    const resolvedHeal = wantsHeal
                        ? state.codeGearScaling === false && explicitHealInt && explicitHealInt > 0
                            ? explicitHealInt
                            : itemHealCap(state)
                        : 0;
                    const namedEquipTarget =
                        typeof data.equip === 'string' && !/^(true|yes|1|false|no|0|none|null)$/i.test(data.equip.trim())
                            ? data.equip.trim()
                            : isTruthyEquipFlag(data.equip) && data.target
                              ? String(data.target).trim()
                              : '';
                    if (namedEquipTarget && awaitsJoin(namedEquipTarget)) {
                        doGive(state, { ...data, equip: false, heal: resolvedHeal }, events, {
                            rng,
                            dropTier,
                        });
                        const itemName = cleanText(data.item ?? data.name, 40);
                        postJoinActions.unshift({
                            who: namedEquipTarget,
                            run: () => doEquip(state, { item: itemName, target: namedEquipTarget }, rng, events),
                        });
                    } else {
                        doGive(state, { ...data, heal: resolvedHeal }, events, { rng, dropTier });
                    }
                } else if (name === 'SHOP') {
                    const effScene = previewReplyScene(state, message, found, sheets?.scene);
                    applyShopTag(state, data, events, { scene: effScene, day: parseDayNumber(effScene?.date) });
                } else if (name === 'TRADE') {
                    const effScene = previewReplyScene(state, message, found, sheets?.scene);
                    doTrade(state, data, rng, events, { scene: effScene });
                } else HANDLERS[name]?.(state, data, rng, events);
            }
        });
        if (!phase && state.combat?.env) {
            state.combat.initialCorpseProps = [
                ...(state.combat.env.objects ?? []),
                ...(state.combat.env.bystanders ?? []),
                ...(state.combat.env.factors ?? []),
            ].filter((x) => CORPSE_PROP_RE.test(x));
        }
        while (deferredPos.length) {
            const posData = deferredPos.shift();
            if (!state.gameOver) doPosition(state, posData, events);
        }
        // Forgiving party-banner recovery: if the AI announced `## <Name> joined the party.` (per preset rule)
        // without emitting an RPG_JOIN comment tag, register the join so the companion appears in the HUD.
        if (state.forgiving && !state.gameOver && !found.some((t) => t.name === 'JOIN')) {
            const visibleProse = visible();
            for (const m of visibleProse.matchAll(/^[ \t]*#{1,3}[ \t]+\*{0,2}([^\r\n*#<>]+?)\*{0,2}[ \t]+joined the party[.!]?[ \t]*$/gim)) {
                if (doJoin(state, { name: joinName(m[1]) }, events, { deferTurnThisRound: deferJoinTurn(), at: index })) {
                    state.usesEngine = true;
                    joinedThisReply = true;
                    flushPostJoin();
                }
            }
        }
        flushDeferredOpeningStrike();
        // Opening Ambush Round: if combat just began as an ambush and the reply didn't supply RPG_ATTACK,
        // automatically trigger opening enemy attacks so Round 1 lands directly in defense phase.
        if (
            !phase && !state.aiOutcomes &&
            !state.gameOver &&
            state.combat?.ambush &&
            state.combat.phase === 'enemy' &&
            !state.combat.attacks.length
        ) {
            const dueFoes = activeEnemies(state).filter((e) => canAttack(state, e));
            const standing = state.party.filter((m) => !m.downed);
            if (dueFoes.length && standing.length) {
                for (const foe of dueFoes) {
                    const autoRng = makeRng(hashString(`${rollSeed}|ambush-attack|${foe.name}`));
                    const target =
                        foe.cleave && standing.length > 1 ? 'ALL' : standing[Math.floor(autoRng() * standing.length)].name;
                    doAttack(state, { attacker: foe.name, target, name: 'Ambush Strike' }, autoRng, events);
                }
            }
        }
        // Forgiving small-model fallback: when enabled and the model wrote visible combat prose without emitting
        // the required combat tag(s), synthesize deterministic resolution so combat never deadlocks.
        if (!state.aiOutcomes && state.forgiving && !state.gameOver && state.combat && visible().trim()) {
            if (!phase && !openingItem && !acted && !state.combat.ambush && state.combat.phase === 'player' && answered?.is_user) {
                const opening = state.chatAction !== 'ai' && state.chatRecovery !== 'strict' && detectStoryOpeningStrike(state, answered.mes);
                if (opening) {
                    const visibleOpenProse = visible();
                    const pausedOrMissed =
                        /\b(miss(?:es|ed)?\s+wide|whiff(?:s|ed)|jam(?:s|med)|click(?:s|ed)\s+empty|paus(?:es?|ed)\s+before\s+(?:the\s+)?(?:shot|blow|strike))\b/i.test(
                            visibleOpenProse,
                        );
                    const opener = (opening.actor && findMember(state, opening.actor)) || currentActor(state);
                    const foesNow = activeEnemies(state);
                    if (opener && !opener.downed && foesNow.length && !pausedOrMissed) {
                        if (opening.ambush && !state.combat.playerAmbush) {
                            state.combat.playerAmbush = true;
                            for (const m of state.party.filter((x) => !x.downed)) M.change(m, 25, events);
                            for (const f of foesNow) f.statuses['OFF-BALANCE'] = 1;
                            say(events, 'good', 'PLAYER AMBUSH! Caught the enemy off-guard (+25 Momentum; foes start OFF-BALANCE)!');
                        }
                        const proseTarget =
                            matchFreeformEnemies(state, `${answered.mes} ${visibleOpenProse}`)[0] ?? foesNow[0];
                        const shouldConsumeTurn = Boolean(
                            !state.combat.playerAmbush && (hasAttackTag || waitingMembers(state).length > 1),
                        );
                        acted = true;
                        state.usesEngine = true;
                        doFight(
                            state,
                            {
                                actor: opener.name,
                                target: proseTarget.name,
                                verdict: inferForgivingActionVerdict(message.mes, 'FIGHT'),
                            },
                            makeRng(hashString(`${rollSeed}|auto-opening-strike`)),
                            events,
                            {
                                ranged: opening.ranged,
                                consumeTurn: shouldConsumeTurn,
                            },
                        );
                        flushDeferredGear();
                    }
                }
            }
            if (phase === 'player' && state.combat.phase === 'player' && !acted && pending && !pending.invalid) {
                const a = currentActor(state);
                let proseTargets = null;
                if ((!pending.target || pending.targetFlexible) && activeEnemies(state).length > 1) {
                    const visibleProse = visible();
                    const proseHits = matchFreeformEnemies(state, visibleProse);
                    if (proseHits.length >= 1) proseTargets = proseHits.map((e) => e.name);
                }
                if (a && !pending.needsIntent && (pending.action === 'FIGHT' || pending.action === 'SHOOT')) {
                    acted = true;
                    state.usesEngine = true;
                    if (pending.freeform && joinedThisReply) {
                        doTalk(state, { actor: a.name }, events);
                    } else {
                        doFight(
                            state,
                            {
                                actor: a.name,
                                target:
                                    (pending.target && !pending.targetFlexible ? pending.target : null) ||
                                    proseTargets?.[0] ||
                                    pending.target ||
                                    activeEnemies(state)[0]?.name,
                                verdict: inferForgivingActionVerdict(message.mes, 'FIGHT'),
                            },
                            makeRng(hashString(`${rollSeed}|auto-fight`)),
                            events,
                            { ranged: pending.action === 'SHOOT' },
                        );
                    }
                    flushDeferredGear();
                } else if (a && pending.action === 'SKILL') {
                    acted = true;
                    state.usesEngine = true;
                    skill(
                        state,
                        {
                            actor: a.name,
                            name: pending.description,
                            verdict: inferForgivingActionVerdict(message.mes, 'SKILL'),
                            ...(proseTargets ? { targets: proseTargets } : {}),
                        },
                        makeRng(hashString(`${rollSeed}|auto-skill`)),
                        events,
                    );
                    flushDeferredGear();
                } else if (a && pending.action === 'SURRENDER') {
                    acted = true;
                    state.usesEngine = true;
                    demand(
                        state,
                        { enemy: proseTargets?.[0] || pending.target, verdict: 'refuses' },
                        makeRng(hashString(`${rollSeed}|auto-surrender`)),
                        events,
                    );
                    flushDeferredGear();
                } else if (a && pending.action === 'YIELD') {
                    acted = true;
                    state.usesEngine = true;
                    doYield(
                        state,
                        { verdict: hasAttackTag ? 'refused' : 'accepted' },
                        makeRng(hashString(`${rollSeed}|auto-yield`)),
                        events,
                    );
                    flushDeferredGear();
                }
            } else if (phase === 'defense' && state.combat.phase === 'defense' && !defended && !defenses.length) {
                const autoResults = state.combat.attacks.flatMap((att) =>
                    att.hits.map((h) => ({
                        attacker: att.attacker,
                        target: h.name,
                        verdict: inferForgivingDefenseVerdict(state, message.mes, att, h),
                    })),
                );
                state.usesEngine = true;
                doDefend(
                    state,
                    { results: autoResults, playerInput: pendingDefInput },
                    makeRng(hashString(`${rollSeed}|auto-defend`)),
                    events,
                );
                defended = true;
                flushDeferredGear();
            }
            if (
                phase === 'player' &&
                acted &&
                state.combat &&
                !state.combat.attacks.length &&
                !explicitFledTargets.length &&
                ['TALK', 'SURRENDER', 'SKIP', 'INTENT'].includes(pending?.action) &&
                answered?.is_user
            ) {
                const autoFled = forgivingLetEnemyFleeTargets(state, answered.mes, found, visible);
                if (autoFled.length) {
                    state.usesEngine = true;
                    for (const foe of autoFled) fleeEnemy(state, foe, events);
                }
            }
            if (
                state.combat &&
                !state.combat.attacks.length &&
                (phase === 'enemy' || (phase === 'player' && acted)) &&
                activeEnemies(state).length > 0 &&
                !waitingMembers(state).length
            ) {
                const dueFoes = activeEnemies(state).filter((e) => canAttack(state, e));
                const standing = state.party.filter((m) => !m.downed);
                const envCorpse = (state.combat.env?.objects ?? []).some((obj) =>
                    /\b(corpse|cadaver|dead\s+body|remains)\b/i.test(String(obj ?? '')),
                );
                const visibleReply = visible();
                const proseCorpse =
                    /\b(dead\s+man|dead\s+woman|dead\s+guard|dead\s+soldier|dead\s+bandit|dead\s+body|lifeless\s+body|corpse|drops?\s+dead|dropped\s+dead|collapses?\s+dead|falls?\s+dead|lies\s+dead|slumps?\s+dead|stops?\s+breathing|blood\s+pools?\s+(?:dark\s+and\s+fast\s+)?beneath\s+(?:his|her|its|their)\s+(?:skull|head))\b/i.test(
                        visibleReply,
                    );
                if (
                    !state.nsfw &&
                    !state.suppressBloodied &&
                    phase === 'player' &&
                    acted &&
                    state.combat.cls === 'NORMAL BATTLE' &&
                    ['FIGHT', 'SHOOT', 'SKILL'].includes(pending?.action) &&
                    !state.combat.skippedAttackers?.length &&
                    dueFoes.length === 1 &&
                    dueFoes[0].hp > 0 &&
                    dueFoes[0].hp * 2 <= dueFoes[0].maxHp &&
                    (envCorpse || proseCorpse)
                ) {
                    const slain = dueFoes[0];
                    state.usesEngine = true;
                    tally(state, 'dealt', slain.hp);
                    slain.hp = 0;
                    slain.state = 'killed';
                    clearCombatSpot(slain);
                    clearEngagementWith(state, slain.name);
                    say(events, 'bad', `${slain.name} was killed (execution finish).`);
                } else if ((!state.contextualCombat || legacyDefense) && dueFoes.length && standing.length) {
                    // Hybrid needs an enemy decision. Eligibility (including
                    // weakened HESITANT) does not establish an attack or target.
                    state.usesEngine = true;
                    for (const foe of dueFoes) {
                        const autoRng = makeRng(hashString(`${rollSeed}|auto-attack|${foe.name}`));
                        const target =
                            foe.cleave && standing.length > 1
                                ? 'ALL'
                                : standing[Math.floor(autoRng() * standing.length)].name;
                        doAttack(state, { attacker: foe.name, target, name: 'Attack' }, autoRng, events);
                    }
                }
            }
        }
        if (phase && state.combat && activeEnemies(state).length > 0) {
            sanitizeLivingEnemyCorpses(state, events);
            if (blockedCombatLoot.length) {
                const livingNames = activeEnemies(state)
                    .map((e) => `${e.name} (${e.hp}/${e.maxHp} HP)`)
                    .join(', ');
                say(
                    events,
                    'warn',
                    `Blocked premature loot (${[...new Set(blockedCombatLoot)].slice(0, 3).join(', ')}) — ${livingNames} is still active and fighting.`,
                );
            }
        }
        flushDeferredGear();
        if (phase === 'defense' && !defended) say(events, 'warn', 'Missing defense verdict. Retry your defense.');
        if (state.combat && pending) {
            if (!acted && !pending.invalid && !pending.cost)
                say(events, 'warn', pending.needsIntent
                    ? 'Unclear action. Your turn is still open. Choose a command or clarify your intent.'
                    : 'Missing ' + pending.action + ' result. Retry this turn.');
            if (!acted && (pending.cost || pending.payments?.length)) {
                refundPendingSkill(state, pending, events);
                say(events, 'warn', 'Missing skill verdict. Refunded the cost. Retry this turn.');
            }
            delete state.combat.pending;
        }
        const rng = makeRng(hashString(`${rollSeed}|settle|${state.combat?.seed ?? ''}`));
        if (state.aiOutcomes && defended && state.combat && activeEnemies(state).length && state.party.some(m => !m.downed)) {
            startNextRound(state, rng, events);
        }
        settle(state, rng, events);
        if (state.combat?.phase === 'enemy' && (phase === 'enemy' || (phase === 'player' && acted))) {
            say(events, 'warn', 'No incoming move recorded. Press ENEMY TURN to let the remaining enemies act or pass.');
        }
        syncAuxiliaryScene(state, message, found, sheets?.scene);
        for (const row of pendingDepartures) setLife(state, row, evidence);
        for (const link of changes) renameNpc(state, link, index, events);
    }

    const fixes = message.extra?.momentum_fixes;
    if (Array.isArray(fixes) && fixes.length) {
        state.usesEngine = true;
        const allowed = validate?.(state, fixes, index) ?? fixes;
        allowed.forEach((fix, n) => {
            if (fix) applyFix(state, fix, makeRng(hashString(`${rollSeed}|fix|${n}`)), events, index);
        });
        settle(state, makeRng(hashString(`${rollSeed}|fixsettle`)), events);
    }
    if (state.aftermath && state.aftermath.at == null) state.aftermath.at = index;
    trackSceneActivityAge(state, isAi);
    if (isAi) state.lastEvents = events;
    return events;
}

// ---------- random encounters ----------

const STORED_RANDOM_TIERS = new Set(['rookie', 'seasoned', 'veteran']);

/** A roll saved on a message, checked (a hand-edited chat file can hold anything); null if unusable. */
function storedRoll(saved) {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) || typeof saved.hit !== 'boolean') return null;
    const roll = toInt(saved.roll);
    if (!saved.hit) return { hit: false, roll: roll === null ? null : clamp(roll, 1, 100) };
    const nemName = cleanText(saved.nemesis?.name, 40);
    const nemOutcome =
        saved.nemesis?.outcome === 'yielded' || saved.nemesis?.outcome === 'fled'
            ? saved.nemesis.outcome
            : 'defeated';
    const lurk = toInt(saved.lurkTurns);
    return {
        hit: saved.hit,
        roll: roll === null ? null : clamp(roll, 1, 100),
        foes: cleanText(saved.foes, 120) || '1 enemy',
        gender: ['male', 'female'].includes(saved.gender) ? saved.gender : null,
        theme: cleanText(saved.theme, 200) || null,
        ...(saved.flavor ? { flavor: cleanText(saved.flavor, 80) } : {}),
        ...(STORED_RANDOM_TIERS.has(saved.tier) ? { tier: saved.tier } : {}),
        ...(saved.cls === 'MINI-BOSS' ? { cls: 'MINI-BOSS' } : {}),
        ...(nemName ? { nemesis: { name: nemName, outcome: nemOutcome } } : {}),
        ...(typeof saved.ambush === 'boolean' ? { ambush: saved.ambush } : {}),
        ...(saved.onField === true ? { onField: true, lurkTurns: clamp(lurk ?? 3, 1, 8) } : {}),
        ...(typeof saved.anywhere === 'boolean' ? { anywhere: saved.anywhere } : {}),
        ...(typeof saved.interrupt === 'boolean' ? { interrupt: saved.interrupt } : {}),
        ...(typeof saved.conversation === 'boolean' ? { conversation: saved.conversation } : {}),
        // Saved by 1.13.1+, which also records on each answered message whether the AI was told.
        ...(saved.tracked === true ? { tracked: true } : {}),
    };
}

/** Your message outside a fight: roll, unless one is already waiting or the party is resting. */
function encounterOnUser(state, message, index, rules, { ambushes = true } = {}) {
    const enc = state.encounter;
    if (enc.pending || state.aftermath || enc.calm < rules.cooldown) return;
    // A roll saved on the message when the AI was told about it wins, so changing the theme
    // list or the settings later can't change a fight already under way.
    const stored = storedRoll(message.extra?.momentum_encounter);
    if (!stored && (detectStoryOpeningStrike(state, message?.mes) || openingItemAttempt(state, message?.mes)?.offensive)) return;
    const rollSeed = turnSeed(message) ?? index;
    // Otherwise tied to the message (not the reply), so swipes don't reroll; resending does.
    const withCap =
        rules?.maxCompanions !== undefined && rules?.maxCompanions !== null
            ? rules
            : { ...rules, maxCompanions: getMaxCompanions(state) };
    const spdProf = partySpdProfile(state);
    const liveRules = {
        ...(withCap?.ambushes !== undefined && withCap?.ambushes !== null
            ? withCap
            : { ...withCap, ambushes: Boolean(ambushes) }),
        ambushChanceMult: spdProf.ambushMult,
        lurkBonus: spdProf.lurkBonus,
    };
    const result =
        stored && typeof stored === 'object'
            ? stored
            : rollEncounter(
                  liveRules,
                  makeRng(hashString(`encounter|${rollSeed}|${message.send_date ?? message.mes ?? ''}`)),
                  state.scene,
              );
    if (!stored && result.hit && Array.isArray(state.nemeses) && state.nemeses.length) {
        const eligibleNemeses = state.nemeses.filter(
            (n) => !deceased(state, n.name) && !state.party.some((m) => identityKey(m.name) === identityKey(n.name)),
        );
        if (eligibleNemeses.length) {
            const nemRng = makeRng(hashString(`nemesis|${rollSeed}|${result.roll}|${message.send_date ?? message.mes ?? ''}`));
            if (nemRng() < R.NEMESIS_RETURN_CHANCE) {
                const picked = eligibleNemeses[Math.floor(nemRng() * eligibleNemeses.length)];
                result.nemesis = { name: picked.name, outcome: picked.outcome };
            }
        }
    }
    const allowConversation =
        stored?.conversation ??
        Boolean(rules.anywhere || rules.interrupt || (rules.conversationChance ?? 10) > 0);
    // What was rolled for this message, hit or miss, so it can be saved on it (see combatEngine.js).
    enc.lastRoll = {
        at: index,
        stored: Boolean(stored),
        result: {
            ...result,
            anywhere: stored?.anywhere ?? rules.anywhere,
            interrupt: stored?.interrupt ?? rules.interrupt,
            conversation: allowConversation,
        },
    };
    if (!result.hit) return;
    const { roll, foes, gender, theme, flavor, nemesis, ambush, tier, cls, onField, lurkTurns } = result;
    const clampedTurns = clamp(toInt(lurkTurns) ?? 3, 1, 8);
    enc.pending = {
        at: index,
        ...(rollSeed !== index ? { seed: rollSeed } : {}),
        roll,
        foes,
        gender: gender ?? null,
        theme: theme ?? null,
        ...(flavor ? { flavor } : {}),
        ...(tier ? { tier } : {}),
        ...(cls === 'MINI-BOSS' ? { cls: 'MINI-BOSS' } : {}),
        ...(nemesis ? { nemesis } : {}),
        ambush: Boolean(ambush),
        ...(onField && !ambush
            ? {
                  onField: true,
                  lurkTurns: clampedTurns,
                  turnsLeft: clampedTurns,
                  spotted: false,
                  label: null,
              }
            : {}),
        tracked: stored?.tracked === true,
        anywhere: stored?.anywhere ?? rules.anywhere,
        interrupt: stored?.interrupt ?? rules.interrupt,
        conversation: allowConversation,
        waited: 0,
    };
}

/**
 * Was the AI told about the rolled encounter when it wrote the reply that started this fight?
 * The interceptor marks the message it answered (`momentum_enc_told` = the roll's message index).
 * Once an on-field encounter is already `spotted` in story prose, subsequent turns always remember it.
 */
function encounterWasTold(pending, answered) {
    if (!pending.tracked || pending.spotted) return true;
    return answered?.extra?.momentum_enc_told === (pending.seed ?? pending.at);
}

/** After any message: a fight that starts takes the rolled encounter's theme; on-field timers & rests tick. */
function encounterAfter(state, message, wasFighting, answered = null, events = null, rules = null, index = 0) {
    const enc = state.encounter;
    const applyFieldBreather = () => {
        if ((rules?.cooldown ?? 0) > 0) {
            enc.calm = Math.min(enc.calm, Math.max(0, rules.cooldown - 2));
        }
    };
    if (enc.evadedAt === index) {
        delete enc.evadedAt;
        applyFieldBreather();
        return;
    }
    const oneShotOpeningFight = Boolean(!wasFighting && !state.combat && state.aftermath?.at === index);
    if (oneShotOpeningFight) {
        enc.pending = null;
        enc.calm = 0;
        return;
    }
    if (!wasFighting && state.combat) {
        // Random encounters are NORMAL (or MINI-BOSS when the story calls for it). A BOSS-class fight
        // starting now is the story's own fight: it doesn't take the encounter's theme. Nor does a
        // fight the AI wasn't told to start, or one it marked "random": false (the player's own).
        const isRolled =
            enc.pending &&
            !enc.pending.storySpot &&
            R.RANDOM_ENCOUNTER_CLASSES.includes(state.combat.cls) &&
            !state.combat.notRandom &&
            encounterWasTold(enc.pending, answered);
        delete state.combat.notRandom;
        if (isRolled) {
            if (enc.pending.theme) state.combat.theme = enc.pending.theme;
            if (enc.pending.gender) state.combat.foeGender = enc.pending.gender;
            state.combat.random = true;
            for (const enemy of state.combat.enemies) logNpc(state, 'foes', enemy.name);
        }
        enc.pending = null;
        return;
    }
    if (wasFighting && !state.combat) {
        enc.calm = 0;
        return;
    }
    if (state.combat || message.is_user || isSystemMessage(message)) return;
    enc.calm++;
    if (!enc.pending) return;

    if (enc.pending.onField && !enc.pending.ambush) {
        if (enc.pending.spotted) {
            delete enc.pending.spottedByTag;
            const safeNow = !enc.pending.anywhere && /safe/i.test(state.scene?.zone ?? '');
            const captiveNow = !enc.pending.anywhere && Boolean(state.scene?.captive);
            if (safeNow || captiveNow) {
                const label = enc.pending.label;
                enc.pending = null;
                applyFieldBreather();
                if (events && state.usesEngine && safeNow) {
                    say(
                        events,
                        'info',
                        label ? `Reached safety — ${label} left behind.` : 'Reached safety — spotted encounter left behind.',
                    );
                }
                return;
            }
            enc.pending.turnsLeft = Math.max(0, (enc.pending.turnsLeft ?? 1) - 1);
            if (enc.pending.turnsLeft <= 0) {
                const label = enc.pending.label;
                enc.pending = null;
                applyFieldBreather();
                if (events && state.usesEngine) {
                    say(events, 'info', label ? `${label} moved on.` : 'The spotted encounter moved on.');
                }
            }
            return;
        }

        const toldNow = enc.pending.tracked
            ? answered?.extra?.momentum_enc_told === (enc.pending.seed ?? enc.pending.at)
            : Boolean(encounterLine(enc.pending, state.scene));
        const sceneStillAllows = Boolean(encounterLine(enc.pending, state.scene));
        const nowSpotted = Boolean(enc.pending.spottedByTag || (toldNow && state.usesEngine && sceneStillAllows));
        delete enc.pending.spottedByTag;
        if (nowSpotted) {
            enc.pending.spotted = true;
            enc.pending.spottedAt = index;
            enc.pending.turnsLeft = clamp(toInt(enc.pending.lurkTurns) ?? 3, 1, 8);
            if (events && state.usesEngine) {
                const t = enc.pending.turnsLeft;
                const who = enc.pending.label ? `: ${enc.pending.label}` : ' nearby';
                say(events, 'info', `Encounter spotted${who} (${t} ${t === 1 ? 'turn' : 'turns'} until leaving).`);
            }
            return;
        }
        if (++enc.pending.waited >= HOLD_REPLIES) enc.pending = null;
        return;
    }

    if (++enc.pending.waited >= HOLD_REPLIES) enc.pending = null;
}

/**
 * Rebuilds the state from the whole chat.
 * `battle` maps each message that belongs to a fight to 'reply' (the AI reply that starts,
 * continues or ends it) or 'command' (a player message sent during it), for the battle look.
 * @param {object[]} chat
 * @param {{pcName?: string, baseMaxHp?: number, currency?: string, maxCompanions?: number, upTo?: number, tagCache?: WeakMap, cache?: object, encounters?: object|null}} options
 *   `encounters`: rules from resolveEncounterRules(), or null for no random encounters
 */
export function replayChat(chat, options = {}) {
    const last = Math.min(options.upTo ?? Infinity, (chat?.length ?? 0) - 1);
    const liveRules = turnRules(options);
    const {
        pcName,
        baseMaxHp,
        currency,
        noGameOver,
        nsfw,
        suppressBloodied,
        forgiving,
        ambushes,
        enemyTraits,
        codeDefenseHabits = true,
        codeEnemyAdapt = true,
        codeAutoStatuses = true,
        codeGearScaling = true,
        maxCompanions,
        encounters,
        carry,
        initialFixes,
    } = options;
    // Validate identity-bearing corrections against the Codex as it was
    // at that exact turn, never against profiles introduced later.
    // Validation advances in turn order. Share a checkpoint only within
    // this pass. Roster changes still invalidate it through replay settings.
    const validationCache = {};
    const validate = (state, fixes, at) => validateReplayFixes(chat, state, fixes, at, options, validationCache);
    // Keep already-played defenses in older Hybrid campaigns. An unanswered
    // reply, including the current swipe, has no following defense marker.
    const legacyAttacks = new Set();
    for (let i = 1; i <= last; i++) {
        const input = chat[i];
        const extra = input?.extra;
        if (!input?.is_user || typeof extra?.momentum_defense_code !== 'boolean' ||
            !extra.momentum_rules?.contextualCombat || extra.momentum_rules.taggedEnemyMoves || isSystemMessage(input)) continue;
        const reply = storyIndex(chat, i - 1);
        if (reply >= 0 && !chat[reply].is_user) legacyAttacks.add(reply);
    }
    return replayMessages(chat, last, {
        cache: options.cache,
        settings: {
            pcName,
            baseMaxHp,
            currency,
            noGameOver,
            nsfw,
            suppressBloodied: Boolean(suppressBloodied || nsfw),
            forgiving: Boolean(forgiving),
            ambushes: Boolean(ambushes),
            enemyTraits: Boolean(enemyTraits),
            ...chatRules(liveRules),
            aiOutcomes: liveRules.aiOutcomes,
            contextualCombat: liveRules.contextualCombat,
            characterStats: liveRules.characterStats,
            codeStatusCombos: liveRules.codeStatusCombos,
            codeDefenseHabits: codeDefenseHabits !== false,
            defenseEvasionRoll: liveRules.defenseEvasionRoll,
            codeEnemyAdapt: codeEnemyAdapt !== false,
            codeAutoStatuses: codeAutoStatuses !== false,
            codeGearScaling: codeGearScaling !== false,
            storyChoices: liveRules.storyChoices,
            maxCompanions: R.clampMaxCompanions(maxCompanions),
            encounters,
            carry,
            worldStart: options.worldStart,
            readSheets: options.readSheets !== false,
            initialFixes: Array.isArray(initialFixes) && initialFixes.length ? initialFixes : null,
        },
        metadata(message, index) {
            const extra = message?.extra;
            const worldScene = extra?.momentum_world?.update?.scene;
            const worldNpcs = extra?.momentum_world?.update?.npcs;
            const world = extra?.momentum_world;
            const identities = world?.update?.identities || worldNpcs?.length
                ? [world.identityVersion, world.update.identities, Array.isArray(worldNpcs) && worldNpcs.map(n =>
                    [n?.name, n?.previousName, n?.nickname, n?.aliases, n?.lifeState, n?.lifeEvidence])] : null;
            const hasExtra = Boolean(
                extra && (extra.momentum_identity || extra.momentum_fixes || extra.momentum_encounter || extra.momentum_enc_told != null || extra.momentum_defense_code != null || extra.momentum_rules || extra.momentum_seed != null || worldScene || identities?.length),
            );
            if (!hasExtra) return JSON.stringify([message?.send_date, message?.swipe_id, legacyAttacks.has(index)]);
            return JSON.stringify([
                message?.send_date, message?.swipe_id, legacyAttacks.has(index),
                extra?.momentum_fixes,
                extra?.momentum_encounter,
                extra?.momentum_enc_told,
                extra?.momentum_defense_code,
                extra?.momentum_rules,
                extra?.momentum_seed,
                extra?.momentum_reply_seed, extra?.momentum_identity,
                worldScene || identities?.length ? [extra.momentum_world.hash, worldScene, identities] : null,
            ]);
        },
        create() {
            const state = createState(options);
            if (carry) applyCarry(state, carry);
            if (Array.isArray(options.worldStart?.locations)) {
                for (const p of options.worldStart.locations.slice(-200)) {
                    if (!p?.name || !Array.isArray(p.aliases) || !p.aliases.length) continue;
                    (state.placeAliases ??= []).push({ name: p.name, region: p.region, publicName: p.publicName, aliases: p.aliases });
                }
            }
            if (Array.isArray(initialFixes) && initialFixes.length) {
                const initEv = [];
                state.usesEngine = true;
                const allowed = validate(state, initialFixes, -1) ?? initialFixes;
                allowed.forEach((fix, n) => {
                    if (fix) applyFix(state, fix, makeRng(hashString(`init|fix|${n}`)), initEv);
                });
                settle(state, makeRng(hashString('init|fixsettle')), initEv);
            }
            return { state, events: new Map(), battle: new Map() };
        },
        // Old event lists are immutable. Only the state and the two maps change as we play.
        finish: ({ state, events, battle }) => ({ state, events, battle }),
        copy: ({ state, events, battle, selectedAction }) => ({
            state: structuredClone(state),
            events: new Map(events),
            battle: new Map(battle),
            selectedAction,
        }),
        apply(value, message, index) {
            const { state, events, battle } = value;
            if (!message || isSystemMessage(message)) {
                // A correction can be attached to a system note. Keep the pending
                // action, story choice, and turn rules intact across the note.
                if (message?.extra?.momentum_fixes?.length) {
                    const fixes = applyMessage(state, { ...message, is_user: false }, index, null, null, validate);
                    if (fixes.length) events.set(index, fixes);
                }
                return;
            }
            let answered = chat[storyIndex(chat, index - 1)] ?? null;
            const owner = !message?.is_user && answered?.is_user ? answered : message;
            const saved = owner?.extra?.momentum_rules;
            const rules = saved ? turnRules(saved, { ...liveRules, ...chatDefaults, contextualCombat: false, aiOutcomes: false, codeStatusCombos: false }) : liveRules;
            if (saved || state.turnChoices != null) setTurnRules(state, rules);
            if (message?.is_user && saved) state.turnChoices = rules.storyChoices;
            else delete state.turnChoices;
            if (message?.is_user) {
                // Keep the original chat text and RNG metadata. Only mechanics see
                // the expanded action, including when resuming a cached checkpoint.
                value.selectedAction = !state.combat && !state.gameOver && rules.storyChoices
                    ? resolveSelectedChoice(message.mes, lastAiReplyBefore(chat, index - 1))?.text
                    : undefined;
            } else if (answered?.is_user && value.selectedAction) {
                answered = { ...answered, mes: value.selectedAction };
            }
            let tags = null;
            if (options.tagCache && message && !message.is_user) {
                const cached = options.tagCache.get(message);
                if (cached && cached.mes === message.mes) tags = cached.tags;
                else {
                    tags = parseTags(message.mes);
                    options.tagCache.set(message, { mes: message.mes, tags });
                }
            }
            const fighting = Boolean(state.combat);
            const paused = message?.is_user ? isOutOfCharacter(message) : state.paused;
            if (options.encounters && message?.is_user && !paused && !fighting && !state.gameOver) {
                const input = value.selectedAction ? { ...message, mes: value.selectedAction } : message;
                encounterOnUser(state, input, index, options.encounters, { ambushes: rules.ambushes });
            }
            const happened = applyMessage(state, message, index, tags, answered, validate, legacyAttacks.has(index));
            if (message && !paused)
                encounterAfter(state, message, fighting, answered, happened, options.encounters, index);
            if (saved && !message?.is_user) setTurnRules(state, liveRules);
            if (happened.length) events.set(index, happened);
            if (message && !paused && !isSystemMessage(message)) {
                if (message.is_user) {
                    if (fighting) battle.set(index, 'command');
                } else if (fighting || state.combat || state.aftermath?.at === index) {
                    battle.set(index, 'reply');
                }
            }
        },
    });
}
