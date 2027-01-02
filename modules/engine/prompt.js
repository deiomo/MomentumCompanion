import { canonicalName, redactNames } from './npcIdentity.js';
import { formatShopPromptLine } from './shops.js';
import { offensiveLabel } from './offensiveItems.js';
import { intentPrompt } from './interpretation.js';
import { MASTER_CONFIG, deepClone, onMasterConfigChange } from '../masterConfig.js';
import {
    CHECK_ACT_RE,
    activeEnemies,
    currentActor,
    isImprovisedProp,
    waitingMembers,
    canAttack,
    hesitantSkipsAttack,
    wildAttack,
    previewOutcome,
    previewOffensiveItem,
    previewSurvival,
    previewDamageBreakdown,
    previewDefenseBreakdown,
    equippedItems,
    getMemberLv,
    getMaxCompanions,
    getMaxEnemies,
    getHordeThreshold,
    matchFreeformItem,
    detectStoryOpeningStrike,
    openingItemAttempt,
    STALE_ACTIVITY_REPLIES,
    characterStatsActive,
    memberEffectiveStats,
    createState,
    replayChat,
    defenseEvasionForHit,
} from './core.js';
import { assessDefense, codeOwnsDefense, defenseInputs, describeDefense, formatEvasionLog, recentDefenses } from './defense.js';
import { tiers, canDemand, ordinary, skillScope } from './momentum.js';
import { encounterLines } from './encounters.js';
import {
    ENEMY_STATUSES,
    NSFW_ENEMY_STATUSES,
    PARTY_BUFFS,
    NSFW_PARTY_BUFFS,
    PARTY_DEBUFFS,
    NSFW_PARTY_DEBUFFS,
    EQUIP_SLOTS,
    ADAPTED_SKILL_MULT,
    CREATIVE_SKILL_REFUNDS,
    POS_LABELS,
    TEAM_SKILL_GUARDED_MULT,
    formatGearStats,
    classifySkillApproach,
    detectSkillSynergy,
    statusCombosEnabled,
    detectEnemyAttackSynergy,
    describeMemberBuildTraits,
    findArenaHook,
    hasFlammableArena,
    hasTacticalSkillIntent,
    hasWetArena,
    isBacklineEnemyName,
    teamSkillMultiplier,
    canBuildResolve,
    enemyMaxActionsPerRound,
    enemyBattleClass,
} from './rules.js';
import { buildPlanPrefill, isScenePlanEnabled } from './planPrefill.js';
import { resolveSelectedChoice } from './choices.js';
import { hasParentheticalDirection, nameKey } from './text.js';

const HORNY_ENEMIES_NAME_RE = /horny enemies|degrees of lewdity/i;
const HORNY_ENEMIES_HEADING_RE = /(?:^|\r?\n)\s*##\s*rule:\s*dol mode\b/i;

const VITAL_AIM_RE =
    /\b(head|headshot|skull|forehead|temple|eye|eyes|eyeball|brain|throat|neck|jugular|carotid|windpipe|heart|spine|vitals?|execute|execution|decapitat\w*|behead\w*|kill\s+shot|fatal|lethal|slit\s+(?:his|her|its|their)\s+(?:throat|neck)|snap\s+(?:his|her|its|their)\s+neck|blow\s+(?:his|her|its|their)\s+(?:head|brains?))\b/i;

/** True when the preset's Horny Enemies / Degrees of Lewdity Mode prompt itself is enabled. */
export function hasHornyEnemiesPrompt(presetPrompts) {
    if (!Array.isArray(presetPrompts) || !presetPrompts.length) return false;
    return presetPrompts.some(
        (p) =>
            p?.enabled &&
            (String(p.identifier ?? '') === 'momentum-dol' ||
                HORNY_ENEMIES_NAME_RE.test(String(p.name ?? '')) ||
                HORNY_ENEMIES_HEADING_RE.test(String(p.content ?? ''))),
    );
}

const ROLEPLAY_MODE_ID = '0e04db61-8e92-4153-b817-e7746e572639';
const ROLEPLAY_MODE_HEADING_RE = /##\s*rule:\s*narrative mode\s*[—–-]\s*roleplay\b/i;

/** True when the preset's Roleplay narrative mode (does not write for PC) is enabled. */
export function isRoleplayModeEnabled(presetPrompts) {
    if (!Array.isArray(presetPrompts) || !presetPrompts.length) return false;
    return presetPrompts.some(
        (p) =>
            p?.enabled &&
            (String(p.identifier ?? '') === ROLEPLAY_MODE_ID ||
                ROLEPLAY_MODE_HEADING_RE.test(String(p.content ?? ''))),
    );
}

/** Physical condition bracket for an active enemy (`unharmed` / `wounded` / `bloodied` / `critical`), omitted when NSFW enemies are active. */
export function enemyConditionTag(enemy, { nsfwEnemies = false } = {}) {
    if (nsfwEnemies || !enemy || enemy.line === undefined || enemy.downed || enemy.hp <= 0 || !(enemy.maxHp > 0)) {
        return '';
    }
    if (enemy.hp >= enemy.maxHp) return '(unharmed)';
    if (enemy.hp * 2 > enemy.maxHp) return '(wounded)';
    if (enemy.hp * 5 > enemy.maxHp) return '(bloodied)';
    return '(critical)';
}

const PARTY_STATUS_CUES = {
    BOUND: "can't move — only block, item, or ally cover works",
    FOCUSED: 'widened defense timing — judge clean/counter generously',
    RIPOSTE: 'poised to counter — clean defense triggers a counter-strike',
    BRACED: 'braced behind cover/guard (absorbs half of next hit)',
    SHIELDED: 'warded (takes half damage)',
    TAUNTING: 'drawing single-target enemy focus',
    CONCEALED: 'hidden while allies stand; next strike ambushes',
    OVERWATCH: 'lined up — next ranged shot/skill hits harder and pierces cover/guard',
    WARDED: 'status ward active (blocks next incoming debuff)',
    RATTLED: 'shaken — tighter defense timing',
    EXHAUSTED: 'fatigued — strained strikes',
    BLINDED: 'vision impaired — narrow precision',
    SILENCED: 'cannot use SKILL commands',
    SUNDERED: 'guard cracked — vulnerable to heavy hits',
    CHILLED: 'numbed — re-applying CHILLED freezes into BOUND',
    DISARMED: 'weapon knocked loose — cannot SHOOT or use weapon ATK bonus',
    SUPPRESSED: 'pinned down by fire — cannot reposition/flee; rushing into melee is weakened',
    CONCUSSED: 'ears ringing — cannot counter-attack on defense',
    BURNING: 'on fire (round-start burn)',
    POISONED: 'poisoned (round-start venom)',
    BLEEDING: 'bleeding (round-start bleed; stopped by healing items)',
    ALLURING: 'alluring poise — boosts persuasion/Resolve; clean/counter defense teases attacker',
    AROUSED: 'flushed — re-applying escalates to ON-THE-EDGE',
    'ON-THE-EDGE': 'overwhelmed — judge defenses strictly',
    STRIPPED: 'clothing compromised and exposed',
    APHRODISIAC: 'drugged warmth draining focus each round',
    HYPNOTIZED: 'entranced — cannot counter-attack on defense',
    EDGED: 'denied release (Momentum capped at 75)',
    SHAMED: 'humiliated — cannot demand surrender',
    SENSITIVE: 'hypersensitive — glancing hits land harder',
    MOUNTED: 'pinned at close range — cannot dodge, reposition, or flee (counter breaks free)',
    SUBMISSIVE: 'pliable — softened strikes and heavier glancing pleasure hits',
};

const ENEMY_STATUS_CUES = {
    EXPOSED: 'wide open to heavy hits',
    WEAKENED: 'weakened swings',
    'OFF-BALANCE': 'off-balance — clumsier next attack',
    DISTRACTED: 'distracted — simpler attack (no follow-up, feint, or hazard)',
    BLINDED: 'blinded — wild, readable swings that are easier to answer',
    BOUND: "pinned — can't dodge, flee, or charge",
    SLOWED: 'slowed — single-target attacks only (no ALL sweeps)',
    GUARDED: 'braced behind armor/guard (shattered by SKILL strikes or counters)',
    CORRODED: 'armor corroded and vulnerable',
    MARKED: 'marked — grants bonus Momentum when struck',
    PROVOKED: 'provoked into focusing its provoker',
    CHILLED: 'chilled — re-applying freezes solid into STUNNED',
    DISARMED: 'disarmed — weakened attacks and easier persuasion/surrender',
    SUPPRESSED: 'suppressed — pinned to weaker single-target attacks (no ALL sweeps)',
    SHOCKED: 'jolted — armor guard dropped; re-applying overloads into STUNNED',
    FLUSTERED: 'flustered — easier to sway',
    CHARMED: 'charmed — hesitant attacks and easier persuasion',
    HESITANT: 'hesitant — wavering from your words, weakened swings and easier persuasion/surrender',
    TIRED: 'winded — slower, weaker swings',
    ENRAGED: 'enraged — swings harder and leaves clearer openings to bait or counter',
    'LUST-DRUNK': 'lust-drunk — reckless pleasure swings and easier surrender',
    TEASED: 'teased — re-applying escalates to OVERSTIMULATED; more susceptible to seductive persuasion',
    OVERSTIMULATED: 'overstimulated — trembling weaker swings, wide open to pleasure & surrender',
    SMITTEN: 'smitten — fixated on one target (no ALL sweeps) and easier to sway',
    SATISFIED: 'sated — sluggish single-target attacks only',
    ENTHRALLED: 'enthralled by desire',
    UNDRESSED: 'undressed and off-guard',
};

// Hybrid describes what the GM can observe. Timers, stat modifiers and
// escalation checks stay in the simulation and the player's HUD.
const HYBRID_PARTY_CUES = {
    ...PARTY_STATUS_CUES,
    EMPOWERED: 'striking with renewed strength',
    INSPIRED: 'encouraged and fighting with confidence',
    REGENERATING: 'wounds are closing',
    SURGING: 'gathering momentum rapidly',
    BRACED: 'braced to absorb the next impact',
    SHIELDED: 'protected by a shield',
    STRIPPED: 'clothing torn away or removed, leaving the character exposed. Follow the established outfit',
    EDGED: 'struggling to maintain composure',
    DISARMED: 'weapon knocked loose, cannot shoot',
    CHILLED: 'numb with cold',
    AROUSED: 'flushed and distracted',
    BURNING: 'on fire',
    POISONED: 'suffering ongoing effects of poison',
    BLEEDING: 'losing blood from an open wound',
    ALLURING: 'captivating and persuasive',
};
const HYBRID_ENEMY_CUES = {
    ...ENEMY_STATUS_CUES,
    STUNNED: 'unable to act',
    FEAR: 'too frightened to attack',
    CONFUSED: 'disoriented and liable to strike the wrong target',
    BURNING: 'on fire',
    POISONED: 'suffering ongoing effects of poison',
    BLEEDING: 'losing blood from an open wound',
    MARKED: 'singled out for focused attacks',
    CHILLED: 'numb with cold',
    SHOCKED: 'jolted and unable to maintain a guard',
    TEASED: 'flustered and easier to sway',
};

const CLASS_PATTERN_CUES = {
    'NORMAL BATTLE': 'Class pattern (NORMAL BATTLE): single-vector attacks answered by a clear dodge, block, or cover.',
    'MINI-BOSS':
        'Class pattern (MINI-BOSS): multi-part or pressured attacks (sweep + follow-up, tracking, feint, or hazard); a one-step defense gets at most glancing.',
    BOSS: 'Class pattern (BOSS): multi-part layered signature patterns, tight timing windows, area denial, and arena hazards; a simple one-step defense gets at most glancing (clean/counter requires answering both vectors or using cover, guard, or ally support).',
    'CLIMAX BATTLE':
        'Class pattern (CLIMAX BATTLE): relentless multi-part climax patterns, arena-wide pressure, and strict defense windows; a simple one-step defense gets at most glancing (clean/counter requires answering every vector or coordinating cover, guard, or ally support).',
};

export const BATTLE_LENGTH_MODES = [
    'match',
    'short',
    'adaptive_short',
    'medium',
    'adaptive_medium',
    'long',
    'adaptive_long',
    'open',
];

export const BATTLE_LENGTH_LABELS = {
    match: 'Match story',
    short: 'Short (<4 ¶)',
    adaptive_short: 'Adaptive Short',
    medium: 'Medium (<8 ¶)',
    adaptive_medium: 'Adaptive Medium',
    long: 'Long (4–12+ ¶)',
    adaptive_long: 'Adaptive Long',
    open: 'No set limit',
};

/** Exact Response Length prompts from Writer's Block Unlimited (WBU V5). */
export const WBU_RESPONSE_LENGTH_PROMPTS = {
    short:
        '## rule: response length — short\n' +
        'keep narration under 4 paragraphs (paragraphs containing dialogue are exempt from the count).',
    adaptive_short:
        '## rule: response length — adaptive short\n' +
        'scale narration paragraphs to the scene beat (dialogue paragraphs exempt):\n' +
        '* **reactive**: under 2.\n' +
        '* **transitional**: under 3.\n' +
        '* **developmental**: under 4.\n' +
        '* **climax**: under 6.',
    medium:
        '## rule: response length — medium\n' +
        'keep narration under 8 paragraphs (paragraphs containing dialogue are exempt from the count).',
    adaptive_medium:
        '## rule: response length — adaptive medium\n' +
        'scale narration paragraphs to the scene beat (dialogue paragraphs exempt):\n' +
        '* **reactive**: under 3.\n' +
        '* **transitional**: under 4.\n' +
        '* **developmental**: under 8.\n' +
        '* **climax**: under 10.',
    long:
        '## rule: response length — long\n' +
        'write at least 4 narration paragraphs, expanding up to 12+ paragraphs as needed (dialogue paragraphs are exempt).',
    adaptive_long:
        '## rule: response length — adaptive long\n' +
        'scale narration paragraphs to the scene beat (dialogue paragraphs exempt):\n' +
        '* **reactive**: under 4.\n' +
        '* **transitional**: under 5.\n' +
        '* **developmental**: under 9.\n' +
        '* **climax**: 12+, expanding as needed.',
    open:
        '## rule: response length — open\n' +
        'match narration length to what the scene demands, ranging freely from 2 paragraphs to 12+ paragraphs.',
};

export const BATTLE_DENSITY_MODES = [
    'match',
    'minimal',
    'light',
    'standard',
    'full',
    'dense',
    'adaptive',
    'none',
];

export const BATTLE_DENSITY_LABELS = {
    match: 'Match story',
    minimal: 'Minimal (1–2)',
    light: 'Light (2–3)',
    standard: 'Standard (2–5)',
    full: 'Full (3–8)',
    dense: 'Dense (8+)',
    adaptive: 'Adaptive',
    none: 'Off',
};

/** Exact Paragraph Density prompts from Writer's Block Unlimited (WBU V5). */
export const WBU_PARAGRAPH_DENSITY_PROMPTS = {
    minimal:
        '## rule: paragraph density — minimal\n' +
        'use 1–2 narration sentences per paragraph with frequent breaks (dialogue lines exempt).',
    light:
        '## rule: paragraph density — light\n' +
        'use 2–3 narration sentences per paragraph with frequent breaks (dialogue lines exempt).',
    standard:
        '## rule: paragraph density — standard\n' +
        'use 2–5 narration sentences per paragraph; hold one clear beat per paragraph (dialogue lines exempt).',
    full:
        '## rule: paragraph density — full\n' +
        'use 3–8 narration sentences per paragraph, letting detail accumulate across a full action or observation (dialogue lines exempt).',
    dense:
        '## rule: paragraph density — dense\n' +
        'use 8+ narration sentences per paragraph, combining description, action, and interiority until a hard subject or scene shift (dialogue lines exempt).',
    adaptive:
        '## rule: paragraph density — adaptive\n' +
        'match narration sentences per paragraph to the beat (dialogue lines exempt): **reactive** 1–2, **developmental/transitional** 1–5, **climax** 1–8.',
};

function syncPromptTablesFromMasterConfig(cfg = MASTER_CONFIG) {
    const p = cfg?.prompts;
    if (!p) return;
    if (p.responseLength) Object.assign(WBU_RESPONSE_LENGTH_PROMPTS, deepClone(p.responseLength));
    if (p.paragraphDensity) Object.assign(WBU_PARAGRAPH_DENSITY_PROMPTS, deepClone(p.paragraphDensity));
}
syncPromptTablesFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncPromptTablesFromMasterConfig);

const WBU_PARAGRAPH_DENSITY_ID_TO_MODE = {
    '92bf6795-e467-4ad3-a315-66d9160207df': 'minimal',
    '05f6e108-d160-4789-a1f0-f911da10e41b': 'light',
    'cdade6f2-aa2c-4414-9fdd-d29c735db048': 'standard',
    '518ab104-430b-48b6-9ad5-42a2e36578da': 'full',
    '218f5630-0109-47d8-8734-3b3f848d1fa3': 'dense',
    'f82824da-9abe-425b-83a7-cfc229ecedd0': 'adaptive',
};

/** Combined paragraph density auto-paired with Battle Response Length on Momentum RPG (Simple). */
export const SIMPLE_LENGTH_TO_DENSITY = {
    short: 'minimal',
    adaptive_short: 'light',
    medium: 'standard',
    adaptive_medium: 'standard',
    long: 'dense',
    adaptive_long: 'full',
    open: 'adaptive',
};

const SIMPLE_PACING_DENSITY_BY_ID = {
    'momentum-pacing-micro': 'minimal',
    'momentum-pacing-snappy': 'light',
    'momentum-pacing-balanced': 'standard',
    'momentum-pacing-novel': 'full',
    'momentum-pacing-epic': 'dense',
    'momentum-pacing-adaptive': 'adaptive',
};

const STORY_LENGTH_ID_MAP = {
    // Unlimited / WBU V5 Response Length prompt identifiers
    '3640a447-f687-4477-9954-9126cde01cbe': 'short',
    'c8ed6bc6-3c44-4371-bba2-9b2d3264315a': 'adaptive_short',
    '7be471b3-be43-4b36-92f3-6844e06cb552': 'medium',
    'ded0e680-caae-480a-9e1d-15ebebf3e2b4': 'adaptive_medium',
    '4c091fe9-ca1b-4a1d-9bab-1d4a7525e429': 'long',
    '8e4acefc-b319-436d-8e55-36c1ae015247': 'adaptive_long',
    '1b6a78e5-4518-47d2-8c54-9ee4060baefa': 'open',
    // Simple preset Prose Pacing identifiers -> matching WBU Response Length tier
    'momentum-pacing-micro': 'short',
    'momentum-pacing-snappy': 'adaptive_short',
    'momentum-pacing-balanced': 'adaptive_medium',
    'momentum-pacing-novel': 'long',
    'momentum-pacing-epic': 'adaptive_long',
    'momentum-pacing-adaptive': 'open',
    // Legacy Momentum 0.2.0
    'momentum-brief': 'short',
    'momentum-pace': 'medium',
    'momentum-long': 'long',
};

/** True when `presetPrompts` belongs to Momentum RPG (Simple), which combines length & paragraph density into one picker. */
export function isSimplePresetPrompts(presetPrompts) {
    if (!Array.isArray(presetPrompts) || !presetPrompts.length) return false;
    let hasWbuDensityToggle = false;
    let hasSimpleMarker = false;
    for (const p of presetPrompts) {
        const id = String(p?.identifier ?? '');
        if (Object.hasOwn(WBU_PARAGRAPH_DENSITY_ID_TO_MODE, id)) hasWbuDensityToggle = true;
        if (
            id === 'momentum-narrator-header' ||
            id === 'momentum-pacing-header' ||
            id.startsWith('momentum-simple-') ||
            Object.hasOwn(SIMPLE_PACING_DENSITY_BY_ID, id) ||
            id.startsWith('momentum-theme-') ||
            /\*\*theme\s*[—-]\s*[^*]+\*\*/i.test(String(p?.content ?? ''))
        ) {
            hasSimpleMarker = true;
        }
    }
    return hasSimpleMarker && !hasWbuDensityToggle;
}

function detectStoryLengthMode(presetPrompts) {
    if (!Array.isArray(presetPrompts) || !presetPrompts.length) return { mode: 'open', densityMode: '', densityRule: '' };
    let mode = '';
    let densityMode = '';
    let densityRule = '';
    for (const p of presetPrompts) {
        if (!p?.enabled) continue;
        const id = String(p.identifier ?? '');
        const body = String(p.content ?? '');
        if (!mode && Object.hasOwn(STORY_LENGTH_ID_MAP, id)) {
            mode = STORY_LENGTH_ID_MAP[id];
        } else if (!mode) {
            if (/##\s*rule:\s*(?:response length\s*[—-]\s*adaptive short|prose pacing\s*[—-]\s*snappy)\b/i.test(body)) mode = 'adaptive_short';
            else if (/##\s*rule:\s*(?:response length\s*[—-]\s*short|prose pacing\s*[—-]\s*micro)\b/i.test(body)) mode = 'short';
            else if (/##\s*rule:\s*(?:response length\s*[—-]\s*adaptive medium|prose pacing\s*[—-]\s*balanced)\b/i.test(body)) mode = 'adaptive_medium';
            else if (/##\s*rule:\s*response length\s*[—-]\s*medium\b/i.test(body)) mode = 'medium';
            else if (/##\s*rule:\s*(?:response length\s*[—-]\s*adaptive long|prose pacing\s*[—-]\s*epic)\b/i.test(body)) mode = 'adaptive_long';
            else if (/##\s*rule:\s*(?:response length\s*[—-]\s*long|prose pacing\s*[—-]\s*classic novel)\b/i.test(body)) mode = 'long';
            else if (/##\s*rule:\s*(?:response length\s*[—-]\s*open|prose pacing\s*[—-]\s*adaptive)\b/i.test(body)) mode = 'open';
        }
        if (!densityRule && Object.hasOwn(WBU_PARAGRAPH_DENSITY_ID_TO_MODE, id)) {
            densityMode = WBU_PARAGRAPH_DENSITY_ID_TO_MODE[id];
            densityRule = WBU_PARAGRAPH_DENSITY_PROMPTS[densityMode];
        } else if (!densityRule && Object.hasOwn(SIMPLE_PACING_DENSITY_BY_ID, id)) {
            densityMode = SIMPLE_PACING_DENSITY_BY_ID[id];
            densityRule = WBU_PARAGRAPH_DENSITY_PROMPTS[densityMode];
        } else if (!densityRule && /##\s*rule:\s*paragraph density\s*[—-]/i.test(body)) {
            densityRule = body.replace(/<!--[\s\S]*?-->/g, '').trim();
        } else if (!densityRule) {
            if (/##\s*rule:\s*prose pacing\s*[—-]\s*micro\b/i.test(body)) densityMode = 'minimal';
            else if (/##\s*rule:\s*prose pacing\s*[—-]\s*snappy\b/i.test(body)) densityMode = 'light';
            else if (/##\s*rule:\s*prose pacing\s*[—-]\s*balanced\b/i.test(body)) densityMode = 'standard';
            else if (/##\s*rule:\s*prose pacing\s*[—-]\s*classic novel\b/i.test(body)) densityMode = 'full';
            else if (/##\s*rule:\s*prose pacing\s*[—-]\s*epic\b/i.test(body)) densityMode = 'dense';
            else if (/##\s*rule:\s*prose pacing\s*[—-]\s*adaptive\b/i.test(body)) densityMode = 'adaptive';
            if (densityMode) densityRule = WBU_PARAGRAPH_DENSITY_PROMPTS[densityMode];
        }
    }
    return { mode: mode || 'open', densityMode, densityRule };
}

/**
 * Resolves the effective WBU Response Length tier and Paragraph Density rule from `battleLength`,
 * `battleDensity`, and active preset prompts. On Momentum RPG (Simple), Paragraph Density is combined
 * directly with the chosen Battle Response Length (e.g., `long` -> `dense`, `short` -> `minimal`).
 */
export function resolveBattleLength(
    battleLength = 'match',
    { battleDensity = 'match', presetPrompts = null, simplePreset = null } = {},
) {
    const cleanLen = BATTLE_LENGTH_MODES.includes(battleLength) ? battleLength : 'match';
    const cleanDen = BATTLE_DENSITY_MODES.includes(battleDensity) ? battleDensity : 'match';
    const isSimple = typeof simplePreset === 'boolean' ? simplePreset : isSimplePresetPrompts(presetPrompts);
    const story = detectStoryLengthMode(presetPrompts);
    const tier = cleanLen === 'match' ? story.mode : cleanLen;

    let densityMode = '';
    let densityRule = '';
    if (cleanDen === 'none') {
        densityMode = 'none';
        densityRule = '';
    } else if (cleanDen !== 'match') {
        densityMode = cleanDen;
        densityRule = WBU_PARAGRAPH_DENSITY_PROMPTS[cleanDen] ?? '';
    } else if (isSimple && cleanLen !== 'match') {
        densityMode = SIMPLE_LENGTH_TO_DENSITY[tier] ?? '';
        densityRule = densityMode ? WBU_PARAGRAPH_DENSITY_PROMPTS[densityMode] : '';
    } else {
        densityMode = story.densityMode;
        densityRule = story.densityRule;
    }

    return {
        tier,
        densityMode,
        densityRule,
        matchedStory: cleanLen === 'match',
        combinedSimple: isSimple,
    };
}

function classifyCombatBeat(battleClass, { isPeakTurn = false, isQuickBeat = false } = {}) {
    if (battleClass === 'BOSS' || battleClass === 'CLIMAX BATTLE' || isPeakTurn) return 'climax';
    if (battleClass === 'MINI-BOSS') return 'developmental';
    if (isQuickBeat) return 'reactive';
    return 'developmental';
}

function battleProseLengthBlock(
    battleLength,
    {
        battleDensity = 'match',
        presetPrompts = null,
        simplePreset = null,
        battleClass = 'NORMAL BATTLE',
        isPeakTurn = false,
        isQuickBeat = false,
    } = {},
) {
    const { tier, densityRule } = resolveBattleLength(battleLength, {
        battleDensity,
        presetPrompts,
        simplePreset,
    });
    const lengthPrompt = WBU_RESPONSE_LENGTH_PROMPTS[tier] ?? WBU_RESPONSE_LENGTH_PROMPTS.open;
    const isAdaptive = tier.startsWith('adaptive_') || /##\s*rule:\s*paragraph density\s*[—-]\s*adaptive/i.test(densityRule);
    const beatNote = isAdaptive
        ? `\n(current combat beat: **${classifyCombatBeat(battleClass, { isPeakTurn, isQuickBeat })}** — expand choreography, sensory detail, arena atmosphere, and character reactions within this single exchange while stopping cleanly at the next turn decision.)`
        : '';
    return densityRule ? `${lengthPrompt}\n${densityRule}${beatNote}` : `${lengthPrompt}${beatNote}`;
}


// The same per-hit evidence drives the habit hint, HP forecast and replay.
function habitHint(habit, code) {
    const { playerInput, tactic, recent, match, reason, protectedBy, sameFamily } = habit;
    if (!playerInput || !recent.length) return '';
    if (protectedBy) {
        const label = protectedBy === 'cover'
            ? (match ? 'maintained cover in firefight' : 'realistic cover in firefight')
            : `maintained ${protectedBy}`;
        const what = protectedBy === 'cover'
            ? (match ? 'holding logical hard cover' : 'logical hard cover')
            : 'sustained protection';
        return `${label} — DO NOT penalize ${what} for repetition. Judge actual coverage and timing.${match ? ' Set "varied":false.' : ''}`;
    }
    if (match) {
        const tell = reason === 'direction' ? ', same move/direction disguised in new wording' : '';
        const action = code ? 'engine applies one downgrade, return the physical verdict' : 'apply one downgrade yourself';
        return `REPEATED tactic matching "${describeDefense(match)}" (round ${match.round}${tell}) — ${action} and set "varied":false.`;
    }
    if (sameFamily >= 2) {
        const action = code ? 'flag "predictable":true' : 'downgrade once';
        return `recycled ${tactic.family} habit (${sameFamily} of last ${recent.length} defenses) — ${action} only for a genuinely repeated tell.`;
    }
    return 'fresh approach vs prior defenses — eligible for "varied":true if effective.';
}

export function analyzeDefenseHabits(
    combat,
    { targetNames = null, playerMessage = '', isDefense = false, attacks = null, party = [], code = true } = {},
) {
    if (!combat?.defenses?.length) return null;
    const names = targetNames?.length ? targetNames : [...new Set(combat.defenses.map((d) => d.name))];
    const summaries = [];
    const checks = [];
    const inputs = isDefense ? defenseInputs(combat, playerMessage, party, names) : null;
    for (const name of names) {
        const recent = recentDefenses(combat, name);
        if (!recent.length) continue;
        const family = recent.at(-1).tactic?.family;
        const tag = family && family !== 'tactic' ? `${family}: ` : '';
        const quoted = recent.map((e) => `"${describeDefense(e)}"${e.downgrade ? ' → ' + e.verdict : ''}`).join(', ');
        summaries.push(`${name} (${tag}${quoted})`);
        if (!inputs?.has(name)) continue;
        const member = party.find((m) => m.name === name) ?? { name };
        const incoming = (attacks ?? combat.attacks ?? []).filter((a) => !a.hits || a.hits.some((h) => h.name === name));
        for (const attack of incoming.length ? incoming : [{}]) {
            const hint = habitHint(assessDefense(combat, member, attack, inputs), code);
            if (!hint) continue;
            const scope = names.length > 1 || incoming.length > 1
                ? `${name}${attack.attacker ? ' vs ' + attack.attacker : ''} — ` : '';
            checks.push(`${scope}Habit check: ${hint}`);
        }
    }
    if (!summaries.length) return null;
    let line = `Recent defenses: ${summaries.join(' | ')}.`;
    if (!isDefense && (!ordinary(combat.cls) || combat.cls === 'MINI-BOSS')) {
        line += ' Foes may bait repeated habits or flank static cover. Telegraph any changed angle or counter before it lands.';
    }
    return [line, ...checks].join(' ');
}

// A shared vocabulary for every gameplay phase, even when the preset's
// status guide is trimmed or an unresolved chat action returns early.
function statusReference(s) {
    const pool = (base, extra) => s.nsfw ? [...base, ...extra] : base;
    const enemies = pool(ENEMY_STATUSES, NSFW_ENEMY_STATUSES)
        .filter(st => st !== 'FEAR' || !s.combat || s.combat.cls === 'NORMAL BATTLE');
    return [
        'Status reference by target. Read active effects from the roster. Respect action and item limits.',
        'Party buffs: ' + pool(PARTY_BUFFS, NSFW_PARTY_BUFFS).join(', '),
        'Party debuffs: ' + pool(PARTY_DEBUFFS, NSFW_PARTY_DEBUFFS).join(', '),
        'Enemy statuses: ' + enemies.join(', ') + (s.combat ? '' : ' (FEAR only in normal battles)'),
    ].join('\n');
}

/** Concise 1-line narrative/judgment cues ONLY for statuses currently active on the battlefield. */
export function activeStatusCues(s) {
    if (!s?.combat) return null;
    const cues = [];
    const party = s.contextualCombat ? HYBRID_PARTY_CUES : PARTY_STATUS_CUES;
    const enemies = s.contextualCombat ? HYBRID_ENEMY_CUES : ENEMY_STATUS_CUES;
    for (const m of s.party) {
        if (m.downed) continue;
        const notes = Object.keys(m.statuses ?? {})
            .filter((st) => m.statuses[st] > 0 && party[st])
            .map((st) => `${st} (${party[st]})`);
        if (notes.length) cues.push(`${m.name}: ${notes.join('; ')}`);
    }
    for (const e of activeEnemies(s)) {
        const notes = Object.keys(e.statuses ?? {})
            .filter((st) => e.statuses[st] > 0 && enemies[st])
            .map((st) => `${st} (${enemies[st]})`);
        if (notes.length) cues.push(`${e.name}: ${notes.join('; ')}`);
    }
    return cues.length ? `Active status cues: ${cues.join(' | ')}.` : null;
}

/** Automatic physical condition & consequence cue derived from HP %, lingering wounds, and torn outfits. */
export function conditionCue(s) {
    const notes = [];
    for (const m of s?.party ?? []) {
        if (m.downed) continue;
        const parts = [];
        const ratio = m.maxHp > 0 ? m.hp / m.maxHp : 1;
        if (m.hp > 0 && ratio <= 0.35) parts.push('badly hurt');
        else if (m.hp > 0 && ratio <= 0.65) parts.push('battered');
        if (m.wounded) parts.push('carrying a lingering EXHAUSTED wound');
        if (/\b(torn|ripped|shredded|disheveled|stripped|missing|exposed|undone|ruined)\b/i.test(m.clothing ?? '')) {
            parts.push(`compromised outfit (${m.clothing})`);
        }
        if (parts.length) notes.push(`${m.name} is ${parts.join(' and ')}`);
    }
    return notes.length ? `Condition: ${notes.join('; ')} — reflect physical strain, injuries, and wear in prose.` : null;
}

function formatSceneLine(scene) {
    if (!scene || typeof scene !== 'object') return '';
    const parts = [
        scene.location,
        scene.region,
        scene.date,
        scene.time,
        scene.weather,
        scene.zone ? `${scene.zone} zone` : '',
        scene.activity || '',
        scene.captive ? 'Captive' : '',
    ].filter(Boolean);
    return parts.length ? `Scene: ${parts.join(' · ')}` : '';
}

function skippedAttackNotes(s, foes) {
    const notes = [];
    const stunned = foes.filter((e) => e.statuses?.STUNNED > 0).map((e) => e.name);
    if (stunned.length) notes.push(`${stunned.join(' and ')} ${stunned.length > 1 ? 'are' : 'is'} STUNNED and skips attacking this round.`);
    const afraid = foes.filter((e) => e.statuses?.FEAR > 0 && !(e.statuses?.STUNNED > 0)).map((e) => e.name);
    if (afraid.length) notes.push(`${afraid.join(' and ')} ${afraid.length > 1 ? 'have' : 'has'} FEAR and skips attacking this round.`);
    if (ordinary(s.combat?.cls)) {
        const enthralled = foes
            .filter((e) => e.statuses?.ENTHRALLED > 0 && !(e.statuses?.STUNNED > 0) && !(e.statuses?.FEAR > 0))
            .map((e) => e.name);
        if (enthralled.length)
            notes.push(`${enthralled.join(' and ')} ${enthralled.length > 1 ? 'are' : 'is'} ENTHRALLED and skips attacking this round.`);
        const hesitant = foes
            .filter(
                (e) =>
                    hesitantSkipsAttack(s, e) &&
                    !(e.statuses?.STUNNED > 0) &&
                    !(e.statuses?.FEAR > 0) &&
                    !(e.statuses?.ENTHRALLED > 0),
            )
            .map((e) => e.name);
        if (hesitant.length)
            notes.push(`${hesitant.join(' and ')} ${hesitant.length > 1 ? 'are' : 'is'} HESITANT and skips attacking this round.`);
    }
    for (const e of foes) {
        if (
            e.statuses?.STUNNED > 0 ||
            e.statuses?.FEAR > 0 ||
            (e.statuses?.ENTHRALLED > 0 && ordinary(s.combat?.cls)) ||
            hesitantSkipsAttack(s, e)
        )
            continue;
        const wild = wildAttack(s, e);
        if (!wild || wild.kind === 'normal') continue;
        const what = { miss: 'misses everyone', self: 'hits itself', ally: `hits ${wild.target} instead` }[wild.kind];
        notes.push(`${e.name} is CONFUSED: its attack goes wild and ${what}. narrate that wild swing directly (leave RPG_ATTACK for normal attackers).`);
    }
    return notes;
}

function outcomePreviewLine(outcome, actor) {
    if (!outcome) return null;
    if (outcome.action === 'FIGHT' || outcome.action === 'SHOOT') {
        const kills = outcome.killsOn.join(' / ');
        const blowLabel = outcome.ranged ? 'finishing shot' : 'finishing blow';
        const strikeTag = outcome.needsIntent && outcome.ranged ? 'RPG_SHOOT' : 'RPG_FIGHT';
        const altBit = outcome.fromAlternatives ? ' (or resolved as non-attack RPG_TALK/RPG_ACT/RPG_GUARD)' : '';
        if (outcome.endsFight) {
            return (
                `OUTCOME PREVIEW: if verdict is ${kills}, ${outcome.target} is DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actor.name}'s ${blowLabel} and ${outcome.target}'s defeat, emit ${strikeTag}, and STOP (OMIT RPG_ATTACK and enemy counter-attacks). ` +
                `Only if verdict is ${outcome.survivesOn.join(' or ')}${altBit} does ${outcome.target} survive to attack.`
            );
        }
        return (
            `OUTCOME PREVIEW: if verdict is ${kills}, ${outcome.target} is DEFEATED immediately — ` +
            `narrate ${outcome.target} going down and omit RPG_ATTACK for ${outcome.target} (still fighting: ${outcome.remaining.join(', ')}).`
        );
    }
    if (outcome.action === 'ITEM') {
        if (outcome.endsOnGlancing) {
            const who = outcome.glancingKills.join(', ');
            const verb = outcome.glancingKills.length > 1 ? 'are' : 'is';
            return (
                `OUTCOME PREVIEW: if RPG_ITEM verdict is glancing or hit, ${who} ${verb} DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actor.name} using ${outcome.item} and their defeat, emit RPG_ITEM, and STOP (OMIT RPG_ATTACK and enemy counter-attacks). Only on miss do they survive to attack.`
            );
        }
        if (outcome.endsOnHit) {
            const who = outcome.hitKills.join(', ');
            const verb = outcome.hitKills.length > 1 ? 'are' : 'is';
            const glancingBit = outcome.glancingKills.length
                ? ` On glancing, ${outcome.glancingKills.join(', ')} ${outcome.glancingKills.length > 1 ? 'drop' : 'drops'} (still fighting: ${outcome.remainingOnGlancing.join(', ')}) and cannot attack.`
                : '';
            return (
                `OUTCOME PREVIEW: if RPG_ITEM verdict is hit, ${who} ${verb} DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actor.name} using ${outcome.item} and their defeat, emit RPG_ITEM, and STOP (OMIT RPG_ATTACK and enemy counter-attacks).${glancingBit}`
            );
        }
        const parts = [];
        if (outcome.hitKills.length)
            parts.push(`hit defeats ${outcome.hitKills.join(', ')} (still fighting: ${outcome.remainingOnHit.join(', ')})`);
        if (outcome.glancingKills.length)
            parts.push(`glancing defeats ${outcome.glancingKills.join(', ')} (still fighting: ${outcome.remainingOnGlancing.join(', ')})`);
        return `OUTCOME PREVIEW: for RPG_ITEM (${outcome.item}), ${parts.join('; ')} — narrate defeated foes going down and omit RPG_ATTACK for them.`;
    }
    if (outcome.action === 'SKILL') {
        const actorName = outcome.team?.length >= 2 ? outcome.team.join(' + ') : actor.name;
        const skillLabel = outcome.team?.length >= 2 ? 'finishing Team SKILL' : 'finishing skill';
        if (outcome.endsOnPartial) {
            const who = outcome.partialKills.join(', ');
            const verb = outcome.partialKills.length > 1 ? 'are' : 'is';
            return (
                `OUTCOME PREVIEW: if effect is damage with verdict partial or clean, ${who} ${verb} DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actorName}'s ${skillLabel} and their defeat, emit RPG_SKILL, and STOP (OMIT RPG_ATTACK and enemy counter-attacks).`
            );
        }
        if (outcome.endsOnClean) {
            const who = outcome.cleanKills.join(', ');
            const verb = outcome.cleanKills.length > 1 ? 'are' : 'is';
            const partialBit = outcome.partialKills.length
                ? ` On partial damage, ${outcome.partialKills.join(', ')} ${outcome.partialKills.length > 1 ? 'drop' : 'drops'} (still fighting: ${outcome.remainingOnPartial.join(', ')}) and cannot attack.`
                : '';
            return (
                `OUTCOME PREVIEW: if effect is damage with verdict clean, ${who} ${verb} DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actorName}'s ${skillLabel} and their defeat, emit RPG_SKILL, and STOP (OMIT RPG_ATTACK and enemy counter-attacks).${partialBit}`
            );
        }
        const parts = [];
        if (outcome.cleanKills.length)
            parts.push(`clean damage defeats ${outcome.cleanKills.join(', ')} (still fighting: ${outcome.remainingOnClean.join(', ')})`);
        if (outcome.partialKills.length)
            parts.push(`partial damage defeats ${outcome.partialKills.join(', ')} (still fighting: ${outcome.remainingOnPartial.join(', ')})`);
        return `OUTCOME PREVIEW: if effect is damage, ${parts.join('; ')} — narrate defeated foes going down and omit RPG_ATTACK for them.`;
    }
    return null;
}

const brief = (m, s = null, { nsfwEnemies = false } = {}) => {
    const baseLv = s?.level ?? 1;
    const lv = m.line !== undefined ? (m.level ?? baseLv) : getMemberLv(m, s);
    const pos = s?.combat && !m.downed && m.pos && m.pos !== 'near' ? POS_LABELS[m.pos] : '';
    const cond = enemyConditionTag(m, { nsfwEnemies });
    let health = m.hp + '/' + m.maxHp;
    if (s?.contextualCombat && !s.aiOutcomes && s.combat) {
        health = m.hp * 3 <= m.maxHp ? 'barely standing' : m.hp < m.maxHp ? 'strained' : 'unhurt';
        if (cond) health = ''; // The foe's condition already describes their health.
    }
    if (s?.aiOutcomes) health = 'HP ' + health;
    const res = s?.aiOutcomes && m.line !== undefined
        ? canBuildResolve(s.combat, m) ? `Resolve ${m.resolve ?? 0}% · surrender ≤${m.line}% HP` : 'Resolve locked'
        : m.line !== undefined && (m.resolve ?? 0) > 0 ? `RES ${m.resolve}%` : '';
    const foeCls = m.line !== undefined && s?.combat ? enemyBattleClass(m, s.combat.cls) : null;
    const foeClsBadge =
        foeCls && foeCls !== s.combat.cls
            ? `[${foeCls.replace(' BATTLE', '')}]`
            : '';
    return [
        m.name,
        foeClsBadge,
        lv && lv !== baseLv ? `[LV ${lv}]` : '',
        pos ? `[${pos}]` : '',
        m.downed ? (s?.aiOutcomes ? 'down ' + health : 'down') : health,
        cond,
        res,
        m.momentum != null ? 'M ' + m.momentum : '',
        m.guard ? 'guarded' : '',
        m.armored && m.statuses?.GUARDED > 0 ? '[Armored]' : '',
        m.cleave ? '[Cleave]' : '',
        s?.codeEnemyAdapt !== false && m.adapt?.active ? `[ADAPTED:${m.adapt.label}]` : '',
        ...Object.keys(m.statuses).filter(st => m.statuses[st] > 0)
            .map(st => st === 'EXHAUSTED' && m.wounded ? 'EXHAUSTED(wound)' : s?.aiOutcomes ? st + '(' + m.statuses[st] + 't)' : st),
    ].filter(Boolean).join(' ');
};

const event = (name, data) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';

function skillRules(s, actor, p) {
    const tier = tiers[p.tier];
    const isTeam = Array.isArray(p.team) && p.team.length >= 2;
    const teamLabel = isTeam ? p.team.join(' + ') : actor.name;
    const teamMult = isTeam ? teamSkillMultiplier(p.team.length) : 1;
    const foes = activeEnemies(s);
    const { enemy, enemies, multi, ally, all, party, persuade, escape } = skillScope(s, p);
    const options = [];
    if (enemy || all || multi) {
        options.push(
            all
                ? 'damage — reduced per foe'
                : multi
                  ? `damage — selected foes (${enemies.map((e) => e.name).join(' & ')}, reduced per foe)`
                  : p.targetFlexible && !p.supportFlexible && foes.length > 1
                    ? 'damage — one foe (or multiple/all foes if the move sweeps them, reduced per foe)'
                    : 'damage — one foe',
        );
    }
    if (ally || (party && (tier.party || isTeam))) options.push(party ? 'heal — whole party' : 'heal — one member');
    if (ally || (party && isTeam)) {
        options.push((party ? 'buff — whole standing party, add' : 'buff — add') + ' "buff" from Party buffs');
    }
    if (enemy && !multi) {
        options.push('debuff — add "debuff":"exposed" or "weakened"', 'status — add "status" from Enemy statuses');
    }
    if (persuade) options.push('persuade or intimidate — ' +
        (p.tier === 2
            ? 'clean secures a yield (if no foes remain, battle ends immediately — omit RPG_ATTACK), partial raises the surrender line and Resolve'
            : 'raise Resolve and the surrender line'));
    if (escape) options.push('escape — clean only, the party leaves (battle ends immediately — omit RPG_ATTACK)');
    const defaultEffect =
        enemy || all || multi
            ? 'damage'
            : ally || (party && (tier.party || isTeam))
              ? 'heal'
              : persuade
                ? 'persuade'
                : escape
                  ? 'escape'
                  : 'fizzle';
    const prefilledName = String(p.description ?? '').trim().slice(0, 32) || 'Skill';

    const foeTargets = all || (p.targetFlexible && !p.supportFlexible) ? foes : multi ? enemies : enemy ? [enemy] : [];
    const approach = foeTargets.length ? classifySkillApproach(p.description) : null;
    const adapting = s.codeEnemyAdapt !== false ? foeTargets.filter((e) => e.adapt?.active) : [];
    const adaptedTargets = !isTeam && approach ? adapting.filter((e) => e.adapt.key === approach.key) : [];
    const brokenTargets = isTeam ? adapting : approach ? adapting.filter((e) => e.adapt.key !== approach.key) : [];
    const teamMembers = isTeam ? p.team.map((n) => s.party.find((m) => m.name === n)).filter(Boolean) : null;
    const synergies = statusCombosEnabled(s) && approach
        ? foeTargets
              .filter((e) => !adaptedTargets.includes(e))
              .map((e) => ({
                  foe: e.name,
                  syn: detectSkillSynergy({
                      approach,
                      tierIndex: p.tier,
                      actor,
                      teamMembers,
                      target: e,
                      party: s.party,
                      env: s.combat?.env,
                      scene: s.scene,
                      skillText: p.description,
                  }),
              }))
              .filter((x) => x.syn)
        : [];
    const arenaHook = findArenaHook(p.description, s.combat?.env);
    const descKey = nameKey(p.description);
    const isRepeated = actor.recent.slice(0, 2).some((prev) => descKey && nameKey(prev.description) === descKey);
    const allAdapted = foeTargets.length > 0 && adaptedTargets.length === foeTargets.length;
    const autoCreative = !isRepeated && !allAdapted && Boolean(arenaHook || synergies.length);
    const showCreativeField = !isRepeated && !allAdapted && (autoCreative || hasTacticalSkillIntent(p.description));

    const extraCues = [];
    if (adaptedTargets.length && approach) {
        extraCues.push(
            s.contextualCombat ? 'ENEMY ADAPTED: ' + adaptedTargets.map(e => e.name).join(', ') + ' anticipate this approach and can partially counter it.' :
            `ENEMY ADAPTED: ${adaptedTargets.map((e) => e.name).join(', ')} is actively adapted against ${approach.label} skills (×${ADAPTED_SKILL_MULT} damage, 1t max status, no creative bonus) — show them anticipating and partially countering the repeated ${approach.label} approach.`,
        );
    }
    if (brokenTargets.length) {
        extraCues.push(
            isTeam
                ? `TEAM COMBO OVERWHELM: ${teamLabel}'s combined Team SKILL overwhelms ${brokenTargets.map((e) => `${e.name}'s ${e.adapt.label} adaptation`).join(', ')} and shatters their counter-stance at full combo power!`
                : `ADAPTATION BROKEN: ${brokenTargets.map((e) => `${e.name} (was adapted to ${e.adapt.label})`).join(', ')} is caught off-guard by ${approach.label} — switching approaches shatters their counter-stance at full power!`,
        );
    }
    if (synergies.length) {
        const synDesc = synergies
            .map(({ foe, syn }) =>
                s.contextualCombat ? syn.label + ' on ' + foe + (syn.status ? ' causing ' + syn.status : '') :
                syn.status
                    ? `${syn.label} on ${foe} (×${syn.mult} damage + ${syn.turns}t ${syn.status})`
                    : syn.consumeStatus
                      ? `${syn.label} on ${foe} (consumes ${syn.consumeStatus} for ×${syn.mult} damage)`
                      : `${syn.label} on ${foe} (×${syn.mult} damage + +${syn.bonusMomentum} Momentum)`,
            )
            .join('; ');
        extraCues.push(`SKILL SYNERGY: ${synDesc} — narrate the combo detonation!`);
    }
    if (showCreativeField) {
        const refund = CREATIVE_SKILL_REFUNDS[p.tier] ?? 5;
        extraCues.push(
            s.contextualCombat ? 'Set "creative":true only for a new tactical use of the scene, equipment, party setup or enemy weakness. Report changed surroundings via RPG_ENV.' :
            `Creative tactic check: set "creative":true (clean creative skills refund +${refund} Momentum${isTeam ? ' to each participating teammate' : ''}, and creative "damage" skills can also include an optional secondary "status" rider; emit updated RPG_ENV if an arena prop/hazard is consumed or altered) ONLY when the move exploits arena surroundings, enemy weaknesses/gear/stance, or party setups — reward tactical intent, NEVER verbosity or word count.`,
        );
    }

    const clampNote =
        p.clampedFromTier !== undefined && p.clampedFromTier > p.tier
            ? ` (clamped to highest affordable tier: ${tier.name})`
            : '';
    const targetClause = p.targetFlexible
        ? p.supportFlexible
            ? `Resolve target from player's prose ("${p.description}") — set "targets" to the matching ally from [${s.party.map((m) => m.name).join(', ')}]${tier.party || isTeam ? ' (or ["Party"] if whole-party)' : ''}`
            : `Resolve target from player's prose ("${p.description}") — set "targets" to the matching foe(s) from [${foes.map((e) => e.name).join(', ')}] (or ["All enemies"] if sweeping every foe)`
        : multi
          ? `Targets fixed to ${enemies.map((e) => e.name).join(' & ')}`
          : `Target fixed to ${p.target}`;
    const headerLine = isTeam
        ? s.contextualCombat ? 'TEAM SKILL by ' + teamLabel + '. All participants paid for ' + tier.name + ' and act together. ' + targetClause :
          `TEAM SKILL (${teamLabel} · ${p.team.length}-member combo, ×${teamMult} synergy power, pierces GUARDED at ×${TEAM_SKILL_GUARDED_MULT}; all ${p.team.length} members already paid ${tier.name} Momentum${clampNote} and spend their turn) — ${targetClause}. Scope: ${['a coordinated opening combo', 'a decisive combined maneuver', 'an extraordinary multi-hero ultimate feat'][p.tier]}. Choreograph EVERY listed teammate (${teamLabel}) combining their abilities together in this single technique.`
        : tier.name + ' already paid' + clampNote + '. ' + targetClause + '. Scope: ' +
            ['a small, precise opening', 'a decisive maneuver', 'an extraordinary feat'][p.tier] + '.';
    const templateTargets = multi ? enemies.map((e) => e.name) : [p.target];

    return [
        headerLine,
        'Set "verdict" to "clean", "partial", or "fizzle" and choose the matching "effect" in ' +
            event('SKILL', {
                actor: actor.name,
                ...(isTeam ? { team: p.team } : {}),
                name: prefilledName,
                effect: defaultEffect,
                targets: templateTargets,
                verdict: options.length ? 'clean' : 'fizzle',
                ...(showCreativeField ? { creative: autoCreative } : {}),
            }),
        ...(options.length ? ['Choose ONE matching effect:', ...options] : ['No compatible effect. Report the attempted effect as a fizzle.']),
        ...extraCues,
        s.contextualCombat
            ? 'Judge ability, tier, preparation, reach and opposition. Use partial for limited success and fizzle for overreach, missing gear/setup (e.g. weapon skill while disarmed, stealth in plain sight, melee vs distant/flying foe without closing in, water/oil tricks in a dry room), or incompatible aims. If the target is outright immune (e.g. fire vs fire wizard/elemental, poison/bleed vs robot/skeleton/golem, charm/fear vs mindless construct, mundane steel vs intangible ghost), set "verdict":"fizzle","immune":true (0 damage, no status, no Momentum refund). Respect the declared targets and effect.'
            : p.targetFlexible
              ? 'Judge ability, tier, preparation, reach and opposition. clean = full (exploit an open flank), partial = half (a braced target barely shifts), fizzle = none (overreach, missing gear/setup like weapon skills while disarmed or melee vs distant/flying foe, or incompatible aim). If the target is outright immune (e.g. fire vs fire wizard/elemental, poison/bleed vs robot/skeleton/golem, charm/fear vs mindless construct, mundane steel vs intangible ghost), set "verdict":"fizzle","immune":true (0 damage, no status, no Momentum refund). Match "targets" to the combatant(s) described in the player\'s prose using exact roster names; never substitute a different effect to force success.'
              : 'Judge ability, tier, preparation, reach and opposition. clean = full (exploit an open flank), partial = half (a braced target barely shifts), fizzle = none (overreach, missing gear/setup like weapon skills while disarmed or melee vs distant/flying foe, or incompatible aim). If the target is outright immune (e.g. fire vs fire wizard/elemental, poison/bleed vs robot/skeleton/golem, charm/fear vs mindless construct, mundane steel vs intangible ghost), set "verdict":"fizzle","immune":true (0 damage, no status, no Momentum refund). Never substitute a different target or effect to force success.',
    ];
}

function ideas(actor) {
    return 'Offer two short, feasible skill ideas drawn from this character and the surroundings. Replace placeholders in ' +
        event('OPTIONS', { actor: actor.name, options: ['idea A', 'idea B'] });
}

function formatArena(env) {
    const entries = Object.entries(env ?? {}).filter(([, list]) => Array.isArray(list) && list.length);
    return entries.length ? JSON.stringify(Object.fromEntries(entries)) : 'open ground';
}

function formatCombatSpotTag(entity) {
    const pos = entity?.pos ?? 'near';
    const label = POS_LABELS[pos] ?? 'NEAR';
    const raw = String(entity?.spot || (pos === 'cover' && entity?.coverProp ? `behind ${entity.coverProp}` : '')).trim();
    if (!raw) return label;
    if (pos === 'cover') {
        const behindMatch = raw.match(/^behind\s+(.+)$/i);
        return behindMatch ? `${label} @ ${behindMatch[1]}` : `${label} · ${raw}`;
    }
    if (pos === 'far') {
        return `${label} @ ${raw.replace(/^(?:at|on|in|by)\s+/i, '')}`;
    }
    const engageMatch = raw.match(/^(clashing with|engaged with|pinned by|pinned at)\b/i);
    return engageMatch ? `${label} · ${raw}` : `${label} @ ${raw.replace(/^(?:at|on|in|by)\s+/i, '')}`;
}

function formatPositionsLine(s) {
    const c = s?.combat;
    if (!c) return '';
    const partyBits = s.party
        .filter((m) => !m.downed)
        .map((m) => `${m.name} [${formatCombatSpotTag(m)}]`);
    const foeBits = activeEnemies(s).map((e) => `${e.name} [${formatCombatSpotTag(e)}]`);
    if (!partyBits.length && !foeBits.length) return '';
    return `Positions: ${partyBits.join(' | ')}${partyBits.length && foeBits.length ? ' || ' : ''}${foeBits.join(' | ')}`;
}

function formatMemberGear(member, contextual = false) {
    const eq = member?.equipment;
    if (!eq || !equippedItems(member).length) return '';
    const slots = EQUIP_SLOTS.filter((slot) => eq[slot]?.name).map((slot) => {
        const item = eq[slot];
        const stats = contextual
            ? [item.inflict && 'can inflict ' + item.inflict,
                Array.isArray(item.resist) && item.resist.length && 'resists ' + item.resist.join('/')].filter(Boolean).join(', ')
            : formatGearStats(item, { showMitigation: true });
        return `${slot}: ${item.name}${stats ? ` (${stats})` : ''}`;
    });
    return slots.length ? `${member.name} [${slots.join(' | ')}]` : '';
}

function formatInvEntry(item, auto, contextual) {
    if (contextual && isImprovisedProp(item)) return item.name + ' ×' + item.qty + (item.consumable ? ' [single-use prop]' : ' [prop]');
    if (item.offense) return item.name + ' ×' + item.qty + ' [' + offensiveLabel(item, auto) + ']';
    const stats = item.slot && !contextual ? formatGearStats(item) : '';
    return `${item.name} ×${item.qty}${item.slot ? ` [${item.slot}${stats ? `: ${stats}` : ''}]` : ''}`;
}

// This is only a view. Never trim the bag used by the HUD, item matching or saves.
const INVENTORY_BUDGET = 2400;
function inventoryLine(state, playerMessage, lastAiMessage) {
    const entries = state.inventory.map(it => {
        const label = formatInvEntry(it, state.codeAutoStatuses, state.contextualCombat && !state.aiOutcomes);
        if (!state.aiOutcomes || it.slot || it.offense) return label;
        const effects = [it.heal && 'heal ' + it.heal, it.cure && 'cure', it.status, it.consumable && 'single use'].filter(Boolean);
        return label + ' [' + (effects.join(', ') || 'prop') + ']';
    });
    if (!entries.length) return 'empty';
    const length = entries.reduce((sum, entry) => sum + entry.length + 2, -2);
    if (length <= INVENTORY_BUDGET) return entries.join(', ');

    const normalize = (s) => String(s ?? '').normalize('NFC').toLowerCase();
    const choice = !state.combat && state.turnChoices !== false
        ? resolveSelectedChoice(playerMessage, lastAiMessage)?.text : '';
    const request = normalize(choice || playerMessage);
    const recent = normalize(state.lastEvents.filter((e) => !e.playerOnly).map((e) => e.text).join(' '));
    const mention = normalize(lastAiMessage).slice(-3000);
    const ranked = state.inventory.map((item, index) => {
        const name = normalize(item.name);
        const priority = request.includes(name) ? 100 + name.length
            : recent.includes(name) ? 6
            : mention.includes(name) ? 5
            : /\b(?:quest|key|seal|clue|evidence|pass|permit|map|token|code|relic)\b/i.test(name) ? 4
            : item.heal || item.cure || item.consumable ? 3
            : item.slot ? 2 : 1;
        return { index, priority };
    });
    ranked.sort((a, b) => b.priority - a.priority || b.index - a.index);
    let remaining = INVENTORY_BUDGET - 80;
    const shown = [];
    for (const { index } of ranked) {
        const cost = entries[index].length + 2;
        if (cost > remaining) continue;
        shown.push(entries[index]);
        remaining -= cost;
    }
    return shown.join(', ') + ' … (' + (entries.length - shown.length) + ' more stacks in HUD, still owned)';
}

const OPEN_WORLD_LOCATION_RE =
    /\b(fields?|grass(?:lands?)?|meadows?|plains?|prairies?|steppes?|roads?|highways?|trails?|paths?|lanes?|streets?|alleys?|avenues?|markets?|plazas?|squares?|bridges?|crossroads?|forests?|woods?|jungles?|swamps?|marshes?|fens?|bogs?|deserts?|dunes?|wastes?|wastelands?|mountains?|hills?|ridges?|cliffs?|canyons?|valleys?|gorges?|passes?|caves?|caverns?|mines?|ruins?|dungeons?|sewers?|tunnels?|corridors?|stairwells?|coasts?|beaches?|shores?|docks?|harbors?|ports?|wilds?|wilderness|outskirts|frontier|sticks)\b/i;
const SANCTUARY_LOCATION_RE =
    /\b(homes?|houses?|bedrooms?|apartments?|cabins?|cottages?|inns?|hotels?|motels?|sanctuar(?:y|ies)|havens?|safe\s*houses?|safe\s*rooms?|shelters?|quarters|bunks?|hearth)\b/i;

export function isOpenWorldLocation(location) {
    const loc = String(location ?? '').trim();
    if (!loc) return false;
    return OPEN_WORLD_LOCATION_RE.test(loc) && !SANCTUARY_LOCATION_RE.test(loc);
}

export const PROMPT_SECTION_DEFS = [
    {
        key: 'header',
        label: 'Core Engine Header',
        phase: 'All phases',
        description: 'Top [MOMENTUM ENGINE] authority rule telling the AI what facts code owns vs prose.',
    },
    {
        key: 'storyRules',
        label: 'Story State & Tag Reporting',
        phase: 'Story mode',
        description: 'Instructions for reporting RPG_SCENE, RPG_JOIN/LEAVE, RPG_GIVE/TAKE, RPG_EQUIP, RPG_ITEM, RPG_TRADE, RPG_GOLD, and RPG_CLOTHING.',
    },
    {
        key: 'combatOpen',
        label: 'Opening Combat & Encounter Triggers',
        phase: 'Story mode',
        description: 'When and how to emit RPG_ENCOUNTER, RPG_ENV, on-field RPG_SPOT/RPG_EVADE, and opening strike tags.',
    },
    {
        key: 'aftermath',
        label: 'Post-Battle Aftermath Transition',
        phase: 'Post-battle aftermath',
        description: 'How the AI closes out a finished battle and returns smoothly to story mode.',
    },
    {
        key: 'combatArena',
        label: 'Combat Pacing & Mid-Fight Tags',
        phase: 'Combat — all phases',
        description: 'Mid-battle pacing, stop-at-decision rule, and mid-fight RPG_JOIN/LEAVE/POS/ENV/CLOTHING rules ({OUTCOME_RULE} inserts live lethal forecast rules).',
    },
    {
        key: 'defenseJudge',
        label: 'Defense Verdict Rubric',
        phase: 'Combat — defense phase',
        description: 'Judge physical effectiveness here. Defense Control always adds the current repetition mode. {TACTICAL_NOTE} inserts tactical interrupt rules.',
    },
    {
        key: 'enemyTactics',
        label: 'Enemy Tactics & Status Aggression',
        phase: 'Combat — enemy attack phase',
        description: 'How aggressively enemies choose named status-inflicting moves and coordinate combos.',
    },
    {
        key: 'storyExtra',
        label: 'Custom Story Addendum',
        phase: 'Story mode (extra)',
        description: 'Optional extra instructions appended to [MOMENTUM ENGINE] outside combat.',
        isExtra: true,
    },
    {
        key: 'combatExtra',
        label: 'Custom Combat Addendum',
        phase: 'Combat mode (extra)',
        description: 'Optional extra instructions appended to [MOMENTUM ENGINE] during combat.',
        isExtra: true,
    },
];

const PROMPT_SECTION_KEYS = new Set(PROMPT_SECTION_DEFS.map((d) => d.key));

export function normalizePromptOverrides(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const key of PROMPT_SECTION_KEYS) {
        if (typeof raw[key] === 'string' && raw[key].trim()) {
            out[key] = raw[key].replace(/\r\n/g, '\n').trim();
        }
    }
    return out;
}

function effectivePromptOverrides(promptOverrides) {
    return {
        ...normalizePromptOverrides(MASTER_CONFIG.prompts?.engineSections),
        ...normalizePromptOverrides(promptOverrides),
    };
}

function resolveOverride(overrides, key, fallback) {
    const custom = overrides && typeof overrides[key] === 'string' ? overrides[key].trim() : '';
    return custom || fallback;
}

function defaultHeaderLine(s) {
    if (s?.aiOutcomes) return '[MOMENTUM ENGINE] PURE AI + HUD. Current roster overrides history. You calculate combat results including status effects. This overrides preset instructions to leave combat math to code. Keep numbers out of prose. Append exact <!-- RPG_TAG {...} --> comments after prose.';
    const gearClause =
        s?.codeGearScaling === false
            ? 'engine owns HP, damage, rolls, healing, Momentum, and levels; AI defines gear and consumable stats via tags'
            : 'engine owns HP, damage, rolls, healing, Momentum, levels, and locked gear stats';
    return `[MOMENTUM ENGINE] current facts override older prose; keep HUD labels and raw numbers out of narration. append required tags after prose as <!-- TAG {...} --> once each with exact roster names (${gearClause}).`;
}

function ambientBuildsCue(s) {
    if (!characterStatsActive(s) || !Array.isArray(s?.party)) return '';
    const entries = [];
    for (const m of s.party) {
        const { traits } = describeMemberBuildTraits(memberEffectiveStats(s, m), getMemberLv(m, s));
        if (traits.length) entries.push(`${m.name} is ${traits.join(', ')}`);
    }
    return entries.length ? `Builds: ${entries.join(' | ')}` : '';
}

function actionBuildCue(s, actorNames) {
    if (!characterStatsActive(s) || !Array.isArray(actorNames) || !actorNames.length) return '';
    const notes = [];
    for (const name of actorNames) {
        const m = s.party.find((p) => p.name === name);
        if (!m) continue;
        const { high, dumped } = describeMemberBuildTraits(memberEffectiveStats(s, m), getMemberLv(m, s));
        const bits = [];
        if (high.str) bits.push('powerhouse — brute force, grappling, shoves, and heavy strikes carry extra leverage');
        else if (dumped.str) bits.push('light-hitting — pure brute-force stunts struggle without leverage or tools');
        if (high.spd) bits.push('agile — acrobatics, quick draws, flanking lunges, and dash maneuvers land more cleanly');
        else if (dumped.spd) bits.push('heavy-footed — sudden sprints or acrobatic lunges are harder to pull off');
        if (bits.length) notes.push(`${m.name} (${bits.join('; ')})`);
    }
    return notes.length ? `Build cue · ${notes.join(' | ')}.` : '';
}

function defenseBuildCue(s, targetNames) {
    if (!characterStatsActive(s) || !Array.isArray(targetNames) || !targetNames.length) return '';
    const notes = [];
    for (const name of targetNames) {
        const m = s.party.find((p) => p.name === name);
        if (!m) continue;
        const { high, dumped } = describeMemberBuildTraits(memberEffectiveStats(s, m), getMemberLv(m, s));
        const bits = [];
        if (high.spd) bits.push('agile — widened dodge and footwork timing; judge evasive dodges generously');
        else if (dumped.spd) bits.push('heavy-footed — tighter window on pure footwork dodges');
        if (high.def || high.vit)
            bits.push('heavily built — bracing, parrying, and holding guard or cover withstand heavy impacts better');
        if (dumped.def) bits.push('fragile guard — bare blocks without cover or a shield buckle more easily');
        else if (dumped.vit && !high.def) bits.push('glass-jawed — direct unanswered impacts rattle harder');
        if (bits.length) notes.push(`${m.name} (${bits.join('; ')})`);
    }
    return notes.length ? `Build cue · ${notes.join(' | ')}.` : '';
}

function defaultStoryRulesLine(s) {
    const maxComp = getMaxCompanions(s);
    const curComp = Math.max(0, (s?.party?.length ?? 1) - 1);
    const joinBuildNote = characterStatsActive(s) ? ', plus optional "build":"striker"|"tank"|"agile" when their fighting archetype is clear' : '';
    const joinNote =
        maxComp === 0
            ? 'solo limit: 0 companions allowed'
            : `companions ${curComp}/${maxComp} max; optional "level":N or "tier":"rookie"|"seasoned"|"veteran"|"elite"|"legendary" when a recruit is weaker or more hardened than pc${joinBuildNote}; engine clamps & tracks it`;
    const gearStatNote =
        s?.codeGearScaling === false
            ? 'your explicit "atk", "def", "chance", and numeric "heal" values apply uncapped; omit stats to let the engine roll defaults'
            : 'or omit stats to let the engine scale & lock them by weapon class';
    return `story: report actual changes once each (earned items and established currency only) — RPG_SCENE {"location":"...","time":"...","weather":"...","zone":"Safe"|"Dangerous","activity":"Exploring"|"Conversation"|"Resting"} (include only the fields that changed: location, time [specific clock time like "6:02 PM" or "8:15 AM", advancing minutes/hours naturally], weather, zone ["Safe" ONLY inside a private home, locked room/inn bedroom, or protected sanctuary; "Dangerous" everywhere else — including grass fields, roads, trails, forests, public streets, shops, and travel EVEN when sunny, calm, or chill, because "Dangerous" simply means open to random encounters], or primary activity — pick ONE "activity" by primary narrative focus: incidental banter during travel/searching stays "Exploring"; meaningful dialogue, negotiation, interrogation, emotional bonding, or planning = "Conversation"; camp, meals, sleep, or recovery = "Resting"; add "captive":true only at the moment foes imprison/detain/bind the party, and "captive":false only when the party actually escapes or is released — never otherwise), RPG_REST {} (safe full rest; never while held captive unless captors truly let the party recover), RPG_JOIN {"name":"...","level":N} (${joinNote}; if recruiting a generic/numbered foe who gives their name, add "as":"Real Name", e.g. RPG_JOIN {"name":"Demon 2","as":"Asmodeus"}, to rename them immediately), RPG_LEAVE {"name":"..."}, RPG_GIVE/RPG_TAKE {"item":"..."} (+"heal":true for healing; use "slot":"item" for props and ordinary objects. For weapons/ranged/armor/accessories add "slot":"weapon"|"ranged"|"armor"|"accessory" and optional "tier":"common"|"uncommon"|"rare"|"epic", "atk":N [light/knife 1–2, pistol/1H 2–4, shotgun/rifle/magnum/2H 4–7, sniper/ordnance/legendary 7–10], "def":N, "inflict":"STATUS", "resist":["STATUS"], "equip":true — ${gearStatNote}; use RPG_TAKE only when lost/given away), RPG_EQUIP {"item":"...","slot":"weapon"|"ranged"|"armor"|"accessory","target":"..."} (equips starter, carried, or newly drawn/acquired gear for PC or any companion directly without needing RPG_GIVE first — emit whenever a party member wields or wears gear in prose that is missing from Equipment), RPG_UNEQUIP {"slot":"weapon"|"ranged"|"armor"|"accessory","target":"..."}, RPG_ITEM {"item":"...","target":"..."} (support items heal/cure/buff party). For offensive consumables include "slot":"item","offense":"single" or "area" on RPG_GIVE or purchases. Optional "inflict":"POISONED" or another enemy debuff, "damage":false for status only. Use this for unusual setting-specific items too. Use offensive items to open combat or during a player turn. Never set damage amounts on inventory definitions, RPG_TRADE {"side":"buy","item":"...","qty":1,"total":50} (buy or sell, one per completed exchange outside combat, exact item, positive whole total for the stack, optional GIVE fields for purchases; sell from bag only; no matching GIVE/TAKE/GOLD), RPG_SHOP {"name":"...","merchant":"...","add":[{"name":"...","price":25,"qty":5,"staple":true}]} (when entering a shop or when stock expands/changes; patches existing shop stock without wiping it; optional "remove":["..."] or "restock":true), RPG_GOLD {"amount":5} (independent money changes), RPG_CLOTHING {"target":"...","outfit":"current outfit and condition"} (when first described, changed, torn, or removed).`;
}

function defaultAftermathLine(s, { choicesActive = true } = {}) {
    return `narrate the immediate aftermath and return smoothly to full story mode (${choicesActive ? 'resume normal story prose, trackers, and story choices; omit combat turns, enemy attacks, RPG_ATTACK, RPG_DEFEND, and RPG_OPTIONS' : 'resume normal story prose and trackers; omit numbered story choice menus, combat turns, enemy attacks, RPG_ATTACK, RPG_DEFEND, and RPG_OPTIONS'}).`;
}

function defaultCombatOpenLine(s) {
    const maxEnemies = getMaxEnemies(s);
    const hordeMin = getHordeThreshold(s);
    return `open combat when pc initiates hostility, an npc starts a fight (hostile, playful, competitive, petty, or for ridiculous reasons or no reason at all, even in Safe zones), a lethal trap or sudden hazard triggers, or a RANDOM ENCOUNTER engages in battle (note: ON-FIELD SPOTTED encounters roam nearby in prose first via RPG_SPOT {"foes":"..."} without starting combat until pc ambushes/confronts them or gets spotted; emit RPG_EVADE {} if pc slips completely past them unseen or talks/defuses them into leaving without a fight): emit RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"distinct foe","class":"NORMAL BATTLE","level":N}]} (encounter "class" sets story stakes, flee/Resolve rules, and rewards: NORMAL BATTLE [skirmishes, grunts, random encounters], MINI-BOSS [elites, lieutenants, recurring rivals], BOSS [chapter/dungeon guardians, faction leaders, apex threats, or early non-decisive clashes with a main antagonist], or CLIMAX BATTLE [ALWAYS use for an arc's main antagonist's decisive showdown, story/campaign finale, point-of-no-return clash, or a boss's true final-form phase shift — unyielding, Resolve/surrender locked; never downgrade these to BOSS]; every enemy MUST ALSO have its own "class":"NORMAL BATTLE"|"MINI-BOSS"|"BOSS"|"CLIMAX BATTLE" matching that individual character's actual fighting strength — e.g. in a CLIMAX BATTLE against a weak mastermind and their monstrous bodyguard, give the mastermind "class":"NORMAL BATTLE","size":"weak" and the bodyguard "class":"CLIMAX BATTLE"; up to ${maxEnemies} distinct ${maxEnemies === 1 ? 'enemy' : 'enemies'}, or ${hordeMin}+ foes fought as one enemy with "size":"horde"; IMPORTANT: enemies do NOT auto-scale above pc unless tagged — omitting "level"/"tier" defaults foes to PC LV, so whenever lore or the scene establishes any foe/creature stronger or weaker than pc you MUST set explicit "level":N [uncapped on story foes — e.g. a LV 1 party facing a 10x stronger threat, veteran, master, or apex monster needs a high "level" like 10–25+, matching per-enemy "class":"MINI-BOSS"|"BOSS"|"CLIMAX BATTLE", and "random":false if overriding a pending random encounter] or "tier":"rookie"|"seasoned"|"veteran"|"elite"|"legendary"|"overwhelming"|"calamity", plus "size":"weak"|"strong"|"horde", "pos":"far"|"cover", "spot":"short landmark", "guarded":bool [heavy armor, shields, stone/metal hides], "cleave":bool, "mindless":bool, "surrender":bool, "playerAmbush":true when pc catches foes off-guard/from stealth/cover [+25 Momentum, foes start OFF-BALANCE, free opening strike with no enemy counter-attack], or "ambush":true with opening RPG_ATTACK when enemies or triggered traps/hazards get the drop on the party — never kill a healthy pc instantly in one story message without a defense turn) + RPG_ENV {"objects":[],"bystanders":[],"factors":[]}. When pc opens combat with a direct strike or shot, append RPG_FIGHT or RPG_SHOOT right after RPG_ENCOUNTER so the opening hit deals real HP damage.`;
}

function defaultCombatArenaLine(s) {
    const maxComp = getMaxCompanions(s);
    const maxEnemies = getMaxEnemies(s);
    const hordeMin = getHordeThreshold(s);
    return `No story menus. Show contact or intent and stop at the next decision. {OUTCOME_RULE} Emit RPG_JOIN {"name":"...","level":N} if an ally joins mid-fight (max ${maxComp} ${maxComp === 1 ? 'companion' : 'companions'}, optional "level" for veteran recruits; or RPG_LEAVE {"name":"..."} if a companion leaves or an active enemy flees/retreats from battle — fleeing foes leave combat immediately without attacking, ending combat if no active foes remain; max ${maxEnemies} active ${maxEnemies === 1 ? 'enemy' : 'enemies'}, ${hordeMin}+ = "size":"horde"), RPG_POS {"target":"Combatant","pos":"near"|"far"|"cover","spot":"short landmark"} if a combatant repositions or shifts arena cover/landmarks (and update RPG_ENV when cover objects are destroyed or smashed), and update RPG_CLOTHING {"target":"member","outfit":"..."} if clothing is torn, shifted, or removed.`;
}

function defaultDefenseJudgeLine() {
    return 'Judge each response against the actual attack path, terrain, equipment and statuses. Use full for an unanswered hit, glancing for partial protection, clean for sound avoidance, counter for a credible reversal.{TACTICAL_NOTE} If a defending party member is outright immune to the attack\'s element, biology, mind effect, or damage type (e.g. fire vs fire-immune character, poison/bleed vs robot/undead, mundane steel vs intangible ghost), set "verdict":"clean","immune":true (0 damage, no status). A held defense can remain sound until the angle, range or threat changes.';
}

// Kept outside the editable rubric so the Master Control switch always wins.
function defenseOwnership(code) {
    const owner = code
        ? 'CODE owns repetition. Submit the physical verdict BEFORE any habit penalty. Never lower it for repetition. For a disguised repeat, set "predictable":true. Code applies at most one step (counter → clean → glancing → full). Narrate the final result. Forecast arrows already include known downgrades. For a new repeat identified only by your label or flag, use the next lower forecast once.'
        : 'AI owns repetition. Downgrade repeated moves directly in your verdict. Apply at most one step (counter → clean → glancing → full). Code adds no repeat penalty.';
    return `DEFENSE CONTROL · ${owner} Compare only this member’s moves. Preserve direction, method and prop in "move". No repeat penalty for still-effective cover, shield, ward, high guard, braced doorway or distance. Use "varied":false for repeats and held positions. Reserve true for effective creative changes.`;
}

function defenseOutcomeRow(r) {
    const outcomes = ['full', 'glancing', 'clean', 'counter'].map(base => {
        const result = r[base];
        const label = result.verdict === base ? base : base + ' → ' + result.verdict;
        return label + ' = ' + (result.downed ? 'DOWNED' : 'still fighting');
    });
    return r.attacker + ' / ' + r.attackName + ' → ' + r.target +
        (r.priorHits ? ' (same verdict on earlier hits)' : '') + ' · ' + outcomes.join(', ');
}

function defenseForecastRow(r) {
    const hp = r.priorHits
        ? `start ${r.hp}/${r.maxHp} HP, cumulative for the same submitted verdict`
        : `now ${r.hp}/${r.maxHp} HP`;
    const show = (base) => {
        const result = r[base];
        const label = result.verdict === base ? base : `${base} → ${result.verdict}`;
        return `${label} = ${result.damage} dmg → ${result.hpLeft}/${r.maxHp} HP left (${result.downed ? 'DOWNED' : 'ALIVE & fighting'})`;
    };
    const avoided = !r.downgrade && r.clean.hpLeft === r.hp && r.counter.verdict === 'counter'
        ? 'clean/counter = 0 dmg'
        : `${show('clean')} | ${show('counter')}`;
    return `${r.attacker} / ${r.attackName} → ${r.target} (${hp}): ${show('full')} | ${show('glancing')} | ${avoided}`;
}

// Keep the GM's turn contract independent of optional preset blocks,
// including the short return path for AI-led freeform decisions.
function hybridTurn(s) {
    const c = s.combat;
    if (!c) return [
        'Hybrid GM. Resolve only committed actions by intent and world logic. Preserve established abilities and limitations. Register changes once when caused. For a committed opening strike, include one FIGHT, SHOOT or offensive ITEM verdict immediately after RPG_ENCOUNTER and RPG_ENV. Set explicit enemy "level" (uncapped on story foes) or "tier" plus matching "class" ("MINI-BOSS", "BOSS", or "CLIMAX BATTLE" for an arc\'s main antagonist\'s decisive showdown/finale) whenever opponents outclass or underlevel the party — omitting "level" defaults them to PC LV. The engine owns rolls, resources and progression.',
        'Record ordinary props with slot "item" and consumable true only for single uses. Keep equipment and established effects consistent.',
        ...(!s.enemyTraits ? ['Assign armored or cleave on individual encounter entries only when justified by equipment, size or tactics.'] : []),
    ];
    const actor = currentActor(s);
    const ready = waitingMembers(s).map(m => m.name);
    const lines = [
        'Hybrid GM · ' + (c.phase === 'player' ? 'Acting: ' + (actor?.name ?? 'none') + ' · Ready in order: ' + ready.join(', ') :
            c.phase === 'defense' ? 'Resolve only the telegraphed attacks against the submitted defense.' : 'Enemy actions only.'),
        'Narrate active conditions as facts about the scene. The status list is a vocabulary, not the active roster. Do not calculate or report damage, modifiers, ticks or durations. Never apply a second penalty for an effect the engine resolves.',
        'Respect current HP, conditions, locations, gear and spent turns. Judge intent, timing, plausibility, resistance and consequences. Use one matching event per decision. Never assign damage numbers, pay rewards or choose the next player move.',
    ];
    if (c.phase === 'defense') return lines;
    if (c.phase === 'player') lines.push(
        'Accept unlisted actions. Use RPG_ACT for tricks, gestures or interactions with verdict ineffective/minor/meaningful/breakthrough/hostile. Use a paid SKILL for special powers. Update RPG_ENV when terrain or props change. Stop for each waiting ally.',
        'Stop on the last foe’s defeat, surrender or escape (emit RPG_LEAVE {"name":"Exact Foe"} for any enemy that flees or is allowed to flee; fleeing foes leave combat immediately). Otherwise telegraph attacks only after all ready actors act. Wait for a separate defense reply.');
    const able = activeEnemies(s).filter(e => canAttack(s, e));
    if (c.pending?.action === 'TALK' || c.pending?.needsIntent) {
        const swayable = able.filter(e => canBuildResolve(c, e));
        if (swayable.length) {
            lines.push('Companion applies HESITANT for meaningful or breakthrough TALK/ACT (never two rounds in a row on the same foe). Do not add a duplicate RPG_STATUS.');
            const cooled = swayable.filter(e => e.hesitantRound === c.round - 1 || e.hesitantSkipRound === c.round - 1);
            if (cooled.length) lines.push(cooled.map(e => e.name).join(', ') +
                ' hesitated last round and cannot become HESITANT again this round — they can still act normally.');
            if (ordinary(c.cls)) {
                const skip = swayable.filter(e => !cooled.includes(e));
                if (skip.length) lines.push('If the appeal makes ' + skip.map(e => e.name).join(' or ') + ' HESITANT, omit RPG_ATTACK for the affected foe this round.');
            } else if (swayable.some(e => !cooled.includes(e))) {
                lines.push('HESITANT weakens a boss but does not cancel its turn.');
            }
        }
    }
    const wavering = able.filter(e => e.statuses?.HESITANT > 0);
    if (wavering.length) lines.push('HESITANT but can still act with a weakened attack: ' + wavering.map(e => e.name).join(', ') + '.');
    if (c.skippedAttackers?.length) lines.push('Already passed this round, omit their moves: ' + c.skippedAttackers.join(', ') + '.');
    if (able.length && (c.phase === 'enemy' || ready.every(name => name === actor?.name || (c.pending?.team ?? c.pending?.hint?.team)?.includes(name)))) {
        lines.push('Match each RPG_ATTACK to a move and target actually shown in the scene. If an able foe freezes or holds back for the turn, show that and emit ' +
            event('ATTACK', { attacker: able.length === 1 ? able[0].name : 'foe name', kind: 'skip' }) + ' with no target (or RPG_LEAVE {"name":"foe name"} if they flee the battle). Never invent a hit.');
    }
    if (s.codeEnemyAdapt === false && actor?.recent?.length) {
        const recent = actor.recent.slice(0, 3).map(r => String(r.description || r.name || '').slice(0, 65)).filter(Boolean);
        if (recent.length) lines.push('Recent moves by ' + actor.name + ': ' + recent.join(' / '));
    }
    if (s.codeEnemyAdapt === false) lines.push('Enemies learn from observed tactics. Bait repeated attacks and lower the verdict on predictable moves or repeated appeals when a foe can read them. Reward genuinely changed approaches.');
    lines.push('On each enemy turn seek a plausible status setup or follow-up. Use available gear and terrain, exploit existing debuffs, coordinate allies and telegraph a counterplay. Never invent abilities to force a combo.');
    if (s.codeAutoStatuses === false) lines.push(
        'Choose one party debuff per fitting RPG_ATTACK via "status". Examples: dust → BLINDED, follow-up rush against BLINDED → RATTLED, shock against CHILLED → BOUND. An independent effect such as a furious foe becoming ENRAGED uses RPG_STATUS once without a duration.');
    return lines;
}

function defaultEnemyTacticsLine(s, { hasOpenings = false } = {}) {
    if (s?.codeAutoStatuses === false) {
        return 'ENEMY TACTICS & COMBOS: use specific moves that fit the situation. Include "status" on RPG_ATTACK for intended debuffs, including tactical moves such as a flashbang with "damage":false and "status":"BLINDED".';
    }
    const moveExamples = s?.nsfw
        ? 'named, status-inflicting moves (e.g. Suppressing Burst, Flashbang, Disarming Sweep, Grapple Pin, Pinning Mount, Skirt Rip, Crop Spank, Siren Gaze, Sweet Spores, Cruel Denial, Humiliating Taunt, Teasing Caress)'
        : 'named, setting-appropriate moves (e.g. Suppressing Burst, Flashbang/Dust Toss, Disarming Sweep, Concussive Slam, Grapple Pin, Bleeding Slash, Sunder Blow, Choking Hold, Frost/Shock/Venom/Flame Strike)';
    return hasOpenings
        ? `ENEMY TACTICS & COMBOS: fight smart and dirty — use ${moveExamples} in RPG_ATTACK "name" instead of generic "Strike"/"Shot" so hits inflict real debuffs, escalate 2-step statuses, counter party buffs, and detonate combos!`
        : `ENEMY TACTICS & COMBOS: fight smart and dirty — use ${moveExamples} in RPG_ATTACK "name" instead of generic "Strike"/"Shot" so unblocked hits inflict setting-appropriate debuffs and set up combos!`;
}

export function getPromptSectionDefaults(state, { storyChoices = true, presetPrompts = null } = {}) {
    const s = state ?? createState({ pcName: 'Hero' });
    const choicesActive =
        storyChoices !== null
            ? Boolean(storyChoices)
            : !Array.isArray(presetPrompts) ||
              !presetPrompts.some((p) => p?.identifier === 'momentum-choices' && p.enabled === false);
    const masterSec = normalizePromptOverrides(MASTER_CONFIG.prompts?.engineSections);
    return {
        header: masterSec.header || defaultHeaderLine(s),
        storyRules: masterSec.storyRules || defaultStoryRulesLine(s),
        combatOpen: masterSec.combatOpen || defaultCombatOpenLine(s),
        aftermath: masterSec.aftermath || defaultAftermathLine(s, { choicesActive }),
        combatArena: masterSec.combatArena || defaultCombatArenaLine(s),
        defenseJudge: masterSec.defenseJudge || defaultDefenseJudgeLine(),
        enemyTactics: masterSec.enemyTactics || defaultEnemyTacticsLine(s, { hasOpenings: false }),
        storyExtra: masterSec.storyExtra || '',
        combatExtra: masterSec.combatExtra || '',
    };
}

function storyLines(
    s,
    {
        encounter = null,
        playerMessage = '',
        lastAiMessage = '',
        presetPrompts = null,
        messageIndex = 0,
        storyChoices = null,
        promptOverrides = null,
    } = {},
) {
    const overrides = effectivePromptOverrides(promptOverrides);
    storyChoices = s.turnChoices ?? storyChoices;
    const choicesActive =
        storyChoices !== null
            ? Boolean(storyChoices)
            : !Array.isArray(presetPrompts) ||
              !presetPrompts.some((p) => p?.identifier === 'momentum-choices' && p.enabled === false);
    const needsPcLv = !s.pcLevelCalibrated && s.level === 1 && s.xp === 0 && !s.stats?.battles;
    const pcLvScale =
        '(1 = rookie/untrained, 2–3 = trained/experienced fighter, 4–6 = seasoned veteran/elite, 7–10+ = legendary master/apex, uncapped if lore demands it; optional "build":"balanced"|"striker"|"tank"|"swift"|"agile"|"glass")';
    const setupHint = s.rewardBase && s.currency
        ? needsPcLv
            ? ` On the opening reply, append RPG_SETUP {"pcLevel":L} once based on the PC’s established combat experience ${pcLvScale}.`
            : ''
        : (s.rewardManual
              ? ' RPG_SETUP {"currency":"local unit"} once established.'
              : ' Once the local economy is known, append RPG_SETUP {"currency":"local unit","mealPrice":N} once. ' +
                (s.currency ? 'Keep the current unit ' + JSON.stringify(s.currency) + '. ' : 'Use the local currency name. ') +
                'Replace N with the typical price of one basic meal in whole local units (1 to 1000000000). ' +
                'Use established prices or estimate for this setting. Include currencyAliases for established equivalent names or symbols, even for fictional units. ' +
                'This sets future victory payouts only. Do not give money or buy food for setup.') +
          (needsPcLv ? ` Also include "pcLevel":L once in RPG_SETUP based on the PC’s established combat experience ${pcLvScale}.` : '');
    const lines = [];
    const planLock = presetPrompts ? buildPlanPrefill(presetPrompts, { seed: messageIndex }) : null;
    if (planLock) lines.push(planLock);

    const selected = choicesActive ? resolveSelectedChoice(playerMessage, lastAiMessage) : null;
    if (selected) {
        playerMessage = selected.text;
        lines.push(
            `Chosen action (#${selected.number}): "${selected.text}" — enact ONLY this choice (options ${selected.unchosen.join(', ')} were NOT chosen).`,
        );
    }
    if (hasParentheticalDirection(playerMessage)) {
        lines.push(
            'Director override: execute the parenthetical (...) stage direction in player input directly in prose, then stop once the POV character\'s next reaction is required.',
        );
    }
    const openingItem = openingItemAttempt(s, playerMessage);
    const storyItemHit = !openingItem && matchFreeformItem(s, s.party[0], playerMessage);
    if (openingItem && !openingItem.invalid) {
        const use = event('ITEM', { actor: s.party[0].name, item: openingItem.description || 'exact carried item',
            target: openingItem.target || 'exact enemy', verdict: 'hit' });
        lines.push('Opening item attack. When the throw opens combat, emit RPG_ENCOUNTER and RPG_ENV then ' + use +
            ' with the exact spawned enemy or explicitly targeted All enemies for an area item. Judge hit, glancing or miss. ' +
            'For surprise set "playerAmbush":true on RPG_ENCOUNTER and omit RPG_ATTACK. If the ambush item eliminates every foe on the spot, you ARE allowed to narrate the instant kill/takedown and immediate victory right in this reply (omit RPG_ATTACK and battle menus). Never add FIGHT, SHOOT, TAKE or duplicate item statuses. A miss spends one item. If prevented before release, omit ITEM.');
    } else if (s.chatItem === 'ai' || storyItemHit?.candidates) {
        lines.push('Interpret item use in context. For one immediate use emit RPG_ITEM with the exact carried item and recipient. For an unclear recipient or item, ask before consuming. No RPG_TAKE for consumption.');
    } else if (storyItemHit?.item) {
        lines.push(
            `Item action detected ("${storyItemHit.item.name}" → ${storyItemHit.target.name}): emit ${event('ITEM', { item: storyItemHit.item.name, target: storyItemHit.target.name })} to consume it and apply its healing/cure/buff (do NOT use RPG_TAKE when consuming an item).`,
        );
    }

    lines.push(resolveOverride(overrides, 'storyRules', defaultStoryRulesLine(s)) + setupHint);
    if (!choicesActive) {
        lines.push(
            'CYOA story choices disabled: end story replies naturally on an open beat or dialogue — do NOT append "What will you do?" or a numbered 1–5 choice menu.',
        );
    }
    const hasAnyLoadout = s.inventory.length > 0 || s.party.some((m) => equippedItems(m).length > 0);
    const showStarterLoadout = !s.carried && !s.aftermath && !hasAnyLoadout && (!s.usesEngine || (messageIndex > 0 && messageIndex <= 3));
    if (showStarterLoadout) {
        lines.push(
            'STARTER LOADOUT: no starting gear or items are recorded yet — if Persona, Character Card, or the opening scene already establishes any weapon, ranged weapon, armor, accessory, carried items, money, outfit, or present party companion currently with the PC, register them once in this reply via RPG_GIVE (add "equip":true & "slot":"weapon"|"ranged"|"armor"|"accessory" for worn/wielded gear, or +"heal":true for healing items; for a companion\'s gear use RPG_EQUIP {"item":"...","slot":"...","target":"Companion"}), RPG_GOLD, RPG_CLOTHING, or RPG_JOIN (ignore past/lost backstory items not currently carried; skip if truly unarmed/empty-handed).',
        );
    } else if (!s.aftermath) {
        const ungeared = s.party.filter((m) => equippedItems(m).length === 0);
        if (ungeared.length) {
            const names = ungeared.map((m) => m.name).join(', ');
            lines.push(
                `Unrecorded gear: ${names} currently ${ungeared.length === 1 ? 'has' : 'have'} no equipped gear in the HUD — if the story shows them carrying, drawing, or wearing a weapon, firearm, armor, or accessory, register it once via RPG_EQUIP {"item":"...","slot":"weapon"|"ranged"|"armor"|"accessory","target":"Exact Name"} (skip if truly unarmed).`,
            );
        }
    }
    if (s.noGameOver) {
        lines.push(
            'No-game-over mode active: NEVER permanently kill the PC or emit <!-- game_over --> — resolve defeats, failed traps, or overwhelming odds through non-lethal injury, knockout, capture, humiliation, or harrowing survival.',
        );
    }
    const encScene = encounter
        ? {
              zone: encounter.zone ?? s.scene?.zone ?? null,
              activity: encounter.activity ?? s.scene?.activity ?? null,
              captive: encounter.captive ?? s.scene?.captive ?? false,
              pcLv: s.level ?? 1,
          }
        : null;
    if (encScene?.captive || s.scene?.captive) {
        lines.push(
            'CAPTIVE STATE ACTIVE: party is currently held captive (ordinary random encounters paused). Respect active restraints, cell/bounds, supervision, and any confiscated gear (emit RPG_UNEQUIP / RPG_TAKE only if captors actually strip items, and RPG_GIVE / RPG_EQUIP when recovered); allow negotiation, deception, compliance, resistance, escape attempts, or A-Life companion rescue; captors/guards may still start story-driven fights via RPG_ENCOUNTER {"random":false,...}; emit RPG_SCENE {"captive":false,"activity":"Exploring"} only once the party actually escapes, is rescued, or is released (omit "captive" from every other RPG_SCENE); no RPG_REST full heal while captive unless captors truly allow recovery.',
        );
    }
    const activeZone = encScene?.zone ?? s.scene?.zone ?? null;
    const activeLocation = encounter?.location ?? s.scene?.location ?? '';
    if (
        activeZone === 'Safe' &&
        isOpenWorldLocation(activeLocation) &&
        s.pinnedSceneZone?.zone !== 'Safe'
    ) {
        lines.push(
            `ZONE CHECK: "${activeLocation}" is currently marked Safe zone ("Safe" is strictly for private homes, locked rooms, or protected sanctuaries and blocks random encounters; open fields, roads, trails, public streets, and wilderness are "Dangerous" even when sunny, peaceful, or chill). unless this spot is truly an enclosed private sanctuary, emit RPG_SCENE {"zone":"Dangerous"} this reply.`,
        );
    }
    const staleActivity = s.scene?.activity;
    if (
        !s.scene?.captive &&
        (staleActivity === 'Conversation' || staleActivity === 'Resting') &&
        (s.sceneActivityAge ?? 0) >= STALE_ACTIVITY_REPLIES
    ) {
        lines.push(
            `SCENE CHECK: activity has been "${staleActivity}" for ${s.sceneActivityAge} replies without an update. if the party has moved on (travelling, searching, leaving, sneaking), emit RPG_SCENE {"activity":"Exploring"} this reply; if the ${staleActivity === 'Resting' ? 'rest' : 'conversation'} truly continues, re-send RPG_SCENE {"activity":"${staleActivity}"} to confirm.`,
        );
    }
    if (s.aftermath) {
        const { outcome, recap, drop, instantAmbush } = s.aftermath;
        const { yielded, fled, defeated, killed } = recap ?? {};
        const outcomeRecap = fled?.length ? { yielded, fled, defeated, killed } : { yielded, defeated, killed };
        const label =
            instantAmbush
                ? 'INSTANT AMBUSH VICTORY (all foes were eliminated in the opening ambush before combat could start)'
                : ({
                      victory: 'VICTORY',
                      escape: 'ESCAPE',
                      truce: 'TRUCE',
                      defeat: 'DEFEAT (the party was overwhelmed; no game over)',
                      surrender: 'SURRENDER (the party laid down their arms and yielded)',
                  }[outcome] ?? String(outcome).toUpperCase());
        const aftermathBase = resolveOverride(overrides, 'aftermath', defaultAftermathLine(s, { choicesActive }));
        const captiveAftermathNote =
            outcome === 'defeat' || outcome === 'surrender'
                ? ' if foes take the party prisoner, bind, cage, disarm, or detain them in this aftermath, emit RPG_SCENE {"captive":true,"activity":"Conversation"} (or fitting activity; emit RPG_UNEQUIP if captors strip weapons).'
                : '';
        lines.push(
            `BATTLE OVER — ${label}. combat has ended; leave battle turns behind and ignore any unfinished enemy attack cue from the final combat reply.`,
            'confirmed outcome: ' +
                JSON.stringify(outcomeRecap) +
                '. keep defeated foes distinct from killed foes. respect any agreed terms. rewards are already recorded.',
            aftermathBase + captiveAftermathNote,
        );
        if (drop)
            lines.push(
                'one item is owed. name a plausible local consumable or piece of gear (weapon, ranged weapon, armor, or accessory) and issue RPG_GIVE for it now.',
            );
        if (overrides.storyExtra) lines.push(overrides.storyExtra);
        return lines;
    }
    lines.push(resolveOverride(overrides, 'combatOpen', defaultCombatOpenLine(s)) + ' ' + ideas(s.party[0]));
    const openingStrike = !openingItem && s.chatAction !== 'ai' && detectStoryOpeningStrike(s, playerMessage);
    if (openingStrike) {
        const strikerName = openingStrike.actor || s.party[0].name;
        const tagKind = openingStrike.ranged ? 'SHOOT' : 'FIGHT';
        const ambushBit = openingStrike.ambush
            ? ' Add `"playerAmbush":true` on `RPG_ENCOUNTER` (gives the party +25 Momentum, starts surprised foes OFF-BALANCE, makes this opening strike free, and omit `RPG_ATTACK`).'
            : ' If catching foes off-guard/from stealth/cover, also add `"playerAmbush":true` on `RPG_ENCOUNTER` (+25 Momentum, foes start OFF-BALANCE, free opening strike, omit `RPG_ATTACK`).';
        const instantWinBit =
            ' If this ambush cleanly kills or eliminates every foe on the spot (e.g. a fatal blow on a fragile/outmatched target — use `"verdict":"critical"` and `"lethal":true` when fitting), you ARE allowed to narrate the instant kill and immediate victory right in this reply (still emit `RPG_ENCOUNTER` + `' +
            tagKind +
            '`, omit `RPG_ATTACK` and battle menus, and let the scene flow straight into the aftermath).';
        lines.push(
            `OPENING STRIKE DETECTED: if ${strikerName}'s direct ${openingStrike.ranged ? 'shot' : 'strike'} opens combat against a foe, right after \`RPG_ENCOUNTER\` and \`RPG_ENV\` immediately append ${event(tagKind, { actor: strikerName, target: 'Enemy', verdict: 'hit' })} (with exact foe name & verdict) so the hit deals real HP damage instead of leaving the target at full HP.${ambushBit}${instantWinBit}`,
        );
    }
    if (encounter && (!openingStrike || s.encounter?.pending?.spotted)) {
        lines.push(...encounterLines(s.encounter.pending, encScene));
    }
    if (overrides.storyExtra) lines.push(overrides.storyExtra);
    return lines;
}

function pureAiStatsLine(s) {
    if (!s?.aiOutcomes || !characterStatsActive(s) || !Array.isArray(s?.party) || !s.party.length) return '';
    return (
        'Stats: ' +
        s.party
            .map((m) => {
                const st = memberEffectiveStats(s, m);
                return `${m.name} STR ${st.str} VIT ${st.vit} DEF ${st.def} SPD ${st.spd}`;
            })
            .join(' | ')
    );
}

function aiOutcomeRules(s) {
    const c = s.combat;
    const changeRule = 'Every player action and defense event requires "changes": an array of signed integer deltas, one row per affected target, [] for no change. Use hp, momentum (party only), resolve (enemy only). Omit unchanged fields. Never send totals. Exact names only. Use targetSide for names shared across sides.';
    const attackRule = 'After the last ready ally, telegraph one RPG_ATTACK per surviving capable enemy with attacker, name, target (exact standing member or ALL), damage (integer maximum per target, 0 for tactics), optional status on impact. Account for taunts, concealment and range before choosing. Match the narrated target exactly. Stop before impact. For a deliberate pass use {"attacker":"exact foe","kind":"skip"} (or emit RPG_LEAVE {"name":"exact foe"} if an enemy flees the battle). No attack on victory.';
    if (!c) return [
        'When starting a fight, set each enemy’s own "class" ("NORMAL BATTLE"|"MINI-BOSS"|"BOSS"|"CLIMAX BATTLE" matching that individual foe’s actual fighting strength, independent of the encounter’s "class" for story stakes — e.g. weak mastermind "NORMAL BATTLE" + monstrous bodyguard "CLIMAX BATTLE"), "level" (uncapped on story foes; omitting defaults to PC LV), and starting "hp" inside RPG_ENCOUNTER. Scale to ability, party and stakes. LV 1 starting ranges: normal 10–20 HP, mini-boss 30–45, boss 90–135, climax 120–165. Normal foes deal light single attacks, mini-bosses pressure for about 30% max HP and bosses threaten about 50%.',
        'Only for an actual opening strike or thrown item, add changes to RPG_FIGHT, RPG_SHOOT or RPG_ITEM after RPG_ENCOUNTER. ' + changeRule,
        'For surprise respect the free player ambush; if the ambush opening strike or item eliminates every foe on the spot, narrate the instant kill and immediate victory right away and omit RPG_ATTACK. For enemy ambushes include the incoming move. ' + attackRule,
    ];
    const statsBit = characterStatsActive(s) ? 'stats (STR attack, VIT endurance, DEF mitigation, SPD dodge/flee), ' : '';
    const lines = [
        'Pure AI combat. Resolve only committed input. Keep the class fixed, preserve initiative, never choose a player action or invent dialogue. Narrate consequences and conditions naturally. Stop for each ally and defense. No story choice menu.',
        `Normal: light single threat, a specific basic defense works. MINI-BOSS: linked threats, feints and hazards, about 30% max HP (one-step defense gets at most glancing). BOSS or CLIMAX: multi-part layered patterns, tight windows, about 50% (solo/Phase-2 BOSS and CLIMAX may emit up to 2 distinct RPG_ATTACKs per round unless SLOWED/SUPPRESSED/OFF-BALANCE; one-step defense gets at most glancing). Telegraph fair openings. Account for ${statsBit}gear, level, range, terrain, conditions, guard and repeated tactics once. Reward concise specifics.`,
        'Use RPG_POS, RPG_ENV, RPG_CLOTHING, RPG_JOIN, RPG_LEAVE for actual changes. Offer RPG_OPTIONS {"actor":"next member","options":["specific tactic","another tactic"]} for the next actor. Companion handles zero HP, victory, rewards, leveling, inventory and turn order. Never pay rewards.',
        'Show effects in chat. Append a separate RPG_STATUS {"target":"exact name","status":"BURNING","turns":2} per actual effect (1–2 rounds, 0 cures). Choose sensible status setups and combos explicitly. Wait until defense to apply hit effects — glancing hits on PC or companions always inflict a 1-turn status effect across all encounters. Companion expires statuses.',
    ];
    if (c.locked) lines.push('Locked showdown. No surrender or escape.');
    if (c.theme) lines.push('Keep encounter theme: ' + c.theme);
    if (c.phase === 'defense') {
        const rows = c.attacks.flatMap(a => a.hits.map(h => ({
            attacker: a.attacker, target: h.name, move: a.name, maxDamage: h.damage,
            onHit: h.explicitStatus || a.explicitStatus || a.status,
        })));
        const pureDefCue = defenseBuildCue(s, [...new Set(rows.map(r => r.target))]);
        lines.push('Incoming: ' + JSON.stringify(rows), ...(pureDefCue ? [pureDefCue] : []), changeRule,
            'Format only: <!-- RPG_DEFEND {"results":[{"attacker":"foe","target":"member","verdict":"clean","move":"sidestep","damage":0}],"changes":[{"target":"member","momentum":15}]} -->',
            'Use one RPG_DEFEND with results for every incoming pair. Each row needs attacker, target, verdict, move (defensive tactic) and damage (integer actually taken, 0 to maxDamage). Full for an unanswered threat or implausible stunt, glancing for partial coverage or one-step defense against linked threats, clean for answering all parts, counter for a creative reversal. Clean and counter take 0 damage. If a party member is outright immune to the attack (e.g. fire vs fire-immune character, poison/bleed vs robot/undead), set "verdict":"clean","immune":true,"damage":0 (no status). Read repeats but preserve still-effective held defenses.',
            'Put changes on RPG_DEFEND itself. Exclude row damage. Include counter damage, defensive healing, Momentum and ongoing effects once (e.g. poison or fire −2 to −4 HP, regeneration heals). For a committed defensive item append RPG_ITEM with exact item and recipient before RPG_DEFEND. Never play the next turn.');
        if (c.defenses.length) lines.push('Recent defenses: ' + c.defenses.slice(-8).map(r => r.name + ' ' + r.move).join(' | '));
        return lines;
    }
    const ready = waitingMembers(s);
    if (c.phase === 'player') {
        const p = c.pending;
        if (!p || p.invalid) return lines.concat('Await a valid action. No events.');
        const hint = p.hint ?? p;
        const eventName = hint.action === 'DEFEND' ? 'GUARD' : hint.action;
        const pureActNames = Array.isArray(hint.team) && hint.team.length >= 2 ? hint.team : [p.actor];
        const pureActCue = actionBuildCue(s, pureActNames);
        lines.push('Acting: ' + p.actor + '. Ready in order: ' + ready.map(m => m.name).join(', '),
            ...(pureActCue ? [pureActCue] : []),
            'Emit one ' + (eventName ? 'RPG_' + eventName : 'matching player event') + ' with actor, target, verdict and changes. Respect ' +
            JSON.stringify({ target: hint.target, targets: hint.multiTargets, team: hint.team, alternatives: hint.alternatives,
                item: hint.action === 'ITEM' ? hint.description : undefined, tier: ['quick','strong','ultimate'][hint.tier] }) + '.',
            changeRule,
            'RPG_FIGHT or RPG_SHOOT: miss, glancing, hit or critical (add "immune":true for 0 damage when a target is outright immune, e.g. mundane blade vs intangible ghost). A solid basic hit usually deals 3–6 HP at LV 1. RPG_SKILL: tier quick/strong/ultimate, targets, name and verdict clean/partial/fizzle (fizzle for overreach, missing gear/setup/reach, or incompatible aim; add "immune":true with "verdict":"fizzle" if the target is outright immune, e.g. fire vs fire wizard, poison vs robot/skeleton, charm vs mindless construct — 0 damage, no refund). Companion charges 25/50/100 M once (ultimate LV 3+). Never subtract costs. Award 5–20 M for effective basic actions or defense, 0 for items and skills.',
            'RPG_ITEM needs exact item and target. Respect registered effects, offensive verdict hit/glancing/miss. For improvised use include effect damage/status/buff/utility and status if applicable. Never duplicate with RPG_TAKE.',
            'RPG_TALK or RPG_ACT covers gestures, environment, negotiation and recruitment. CHECK reveals tactical hints, +0 Resolve. Ineffective +0, minor +5–15, meaningful +20–40, breakthrough +50–100, hostile negative. Reduce repeats. MINI-BOSS cap 25 (team or breakthrough 50), BOSS cap 10 (team 25), CLIMAX locked. Allow a credible path to surrender, flight or recruitment where eligible; if an enemy agrees to defect/join the party mid-battle, emit RPG_JOIN {"name":"Exact Name"} (or RPG_LEAVE {"name":"Exact Name"} if an enemy flees or is allowed to flee; they leave the enemy side immediately — omit RPG_ATTACK if no foes remain).',
            'RPG_SURRENDER demands yields/refuses only at 100% Resolve or the HP threshold. RPG_YIELD offers accepted/refused. RPG_FLEE success/failed against normal or mini-boss if mobile. RPG_GUARD and RPG_SKIP take one turn. If uncertain ask and omit events.',
            'Format example only: <!-- RPG_FIGHT {"actor":"member","target":"foe","verdict":"hit","changes":[{"target":"foe","hp":-4},{"target":"member","momentum":15}]} -->');
        if (hint.improvise) lines.push('Improvised item: include effect, status if applicable, verdict hit/glancing/miss, and consume true only if spent.');
        if (ready.some(m => m.name !== p.actor && !hint.team?.includes(m.name))) return lines.concat('Stop for the next ally. No attacks yet.');
    } else lines.push('Enemy actions only.');
    return lines.concat(attackRule, 'Eligible now: ' + activeEnemies(s).filter(e => canAttack(s, e)).map(e => e.name).join(', '));
}

export function buildStatePrompt(s, options = {}) {
    let text = statePrompt(s, options);
    // A repeated name in a scene or last-event summary can otherwise undo
    // the privacy of the roster. Only expose the public label to mechanics.
    const hidden = (s.npcRenames ?? []).filter(link => link.private)
        .map(link => ({ from: link.to, to: canonicalName(s, link.to) }));
    text = redactNames(text, [...hidden, ...(options.placeLabels ?? options.encounter?.placeLabels ?? [])]);
    // Insert after the engine heading so final tag examples stay last.
    // Do this after redaction so a private name like "Fear" can't rename a status.
    if (!s.paused && !s.gameOver) text = text.replace('\n', () => '\n' + statusReference(s) + '\n');
    return options.tagPrefix === 'MOM_' ? text.replaceAll('RPG_', 'MOM_') : text;
}

function statePrompt(
    s,
    {
        encounter = null,
        playerMessage = '',
        lastAiMessage = '',
        presetPrompts = null,
        messageIndex = 0,
        battleLength = 'match',
        battleDensity = 'match',
        simplePreset = null,
        storyChoices = null,
        promptOverrides = null,
    } = {},
) {
    const overrides = effectivePromptOverrides(promptOverrides);
    if (s.paused) {
        const pausedNsfw = Boolean(s?.nsfw || s?.suppressBloodied || hasHornyEnemiesPrompt(presetPrompts));
        return [
            '[MOMENTUM ENGINE] Play paused. Answer the out-of-character question only. No scene, choices, actions or events.',
            'Party: ' + s.party.map((m) => brief(m, s, { nsfwEnemies: pausedNsfw })).join(' | '),
            s.combat ? s.combat.phase + ' · ' + activeEnemies(s).map((e) => brief(e, s, { nsfwEnemies: pausedNsfw })).join(' | ') : 'Story',
            ...(s.combat?.attacks ?? []).map((a) => a.attacker + ' → ' + a.hits.map((h) => h.name).join(', ')),
        ].join('\n');
    }
    if (s.gameOver) return '[MOMENTUM ENGINE] Game over. Close the scene. No further actions, menus or tags.';
    const c = s.combat;
    const nsfwEnemies = Boolean(s?.nsfw || s?.suppressBloodied || hasHornyEnemiesPrompt(presetPrompts));
    const scenePlanOn = isScenePlanEnabled(presetPrompts);
    const equipment = s.party.map(m => formatMemberGear(m, s.contextualCombat && !s.aiOutcomes)).filter(Boolean);
    const clothing = s.party.filter((m) => m.clothing).map((m) => `${m.name}: ${m.clothing}`);
    const sceneLine = formatSceneLine(s.scene);
    const shopLine = formatShopPromptLine(s);
    const condLine = conditionCue(s);
    const pureStatsLine = pureAiStatsLine(s);
    const buildsLine = ambientBuildsCue(s);
    const rawHeader = s.aiOutcomes ? defaultHeaderLine(s) : resolveOverride(overrides, 'header', defaultHeaderLine(s));
    const headerLine = rawHeader.startsWith('[MOMENTUM ENGINE]') ? rawHeader : `[MOMENTUM ENGINE] ${rawHeader}`;
    const lines = [
        headerLine,
        'LV ' + s.level + ' · Party: ' + s.party.map((m) => brief(m, s, { nsfwEnemies })).join(' | '),
        'Inventory: ' + inventoryLine(s, playerMessage, lastAiMessage) +
            ' · ' + s.gold + ' ' + (s.currency || 'money'),
        ...(s.rewardBase ? ['Typical normal victory pays about ' + s.rewardBase + ' ' + (s.currency || 'local units') +
            '. The engine pays victories automatically. Never repeat the reward in RPG_GOLD.'] : []),
        ...(sceneLine ? [sceneLine] : []),
        ...(shopLine ? [shopLine] : []),
        ...(equipment.length ? ['Equipment: ' + equipment.join(' || ')] : []),
        ...(clothing.length ? ['Clothing: ' + clothing.join(' | ')] : []),
        ...(s.contextualCombat && s.nsfw && clothing.length
            ? ['Keep recorded clothing until it changes in the story. A combat effect expiring does not restore clothing.'] : []),
        ...(condLine ? [condLine] : []),
        ...(pureStatsLine ? [pureStatsLine] : []),
        ...(buildsLine ? [buildsLine] : []),
    ];
    if (s.contextualCombat && !s.aiOutcomes) lines.push(...hybridTurn(s));
    if (s.party.length > 1 || c) {
        lines.push('When an NPC reveals a confirmed name, emit RPG_RENAME {"from":"exact old label","to":"revealed name","public":true,"evidence":"exact story quote containing both labels"} once. For a private reveal use public:false and knownBy with exact witness names. Keep the public roster label for private names. Use the old label for actions and recruitment this reply, then use the new name only if public. A reveal alone never triggers JOIN or LEAVE.');
    }
    const rivals = s.nemeses?.filter(n => c?.enemies.some(e => e.name === n.name) || s.encounter?.pending?.nemesis?.name === n.name);
    if (rivals?.length) {
        lines.push('Rivals remember previous encounters. Use this in TALK/ACT: ' +
            rivals.map(n => n.name + ' previously ' + n.outcome + ' (' + n.count + ' encounters)').join(' | '));
    }
    const former = s.npcLevels?.filter(n => n.rivalOutcome && s.party.some(m => m.name === n.name));
    if (former?.length) {
        lines.push('Former rivals in the party remember their history: ' +
            former.map(n => n.name + ' previously ' + n.rivalOutcome + ' (' + n.rivalCount + ' encounters)').join(' | '));
    }
    const publicNames = s.npcRenames?.filter(r => !r.private && !r.retired);
    if (publicNames?.length) {
        lines.push('Same people, use the current name on the right: ' + publicNames.slice(-8).map(r => r.from + ' → ' + r.to).join(' | '));
    }
    if (c && c.enemies.some((e) => s.party.some((m) => nameKey(m.name) === nameKey(e.name)))) {
        lines.push('Similar names present. Use exact spelling and include "targetSide":"party" or "targetSide":"enemy" for RPG_STATUS and RPG_POS.');
    }
    // Do not echo numerical combat log entries into Hybrid narration.
    // Current conditions and outcomes are supplied directly from the roster.
    const combatNumbers = /[×%]|[+-]\d|\b(?:HP|dealt|took|up to|healed|for)\s+\d|\d+\s*(?:turns?|rounds?|HP|damage|dmg|Momentum)\b/i;
    const last = s.lastEvents
        .filter(e => !e.playerOnly && !(s.contextualCombat && combatNumbers.test(e.text)))
        .map(e => e.text);
    if (last.length) lines.push('Confirmed: ' + last.join(' '));
    if (s.aiOutcomes && c) {
        lines.push(c.cls + ' · round ' + c.round + ' · ' + c.phase + ' · ' + activeEnemies(s).map(e => brief(e, s, { nsfwEnemies })).join(' | '),
            formatPositionsLine(s), 'Arena: ' + formatArena(c.env), activeStatusCues(s),
            battleProseLengthBlock(battleLength, { battleDensity, presetPrompts, simplePreset, battleClass: c.cls }),
            ...aiOutcomeRules(s), overrides.combatExtra);
        return lines.filter(Boolean).join('\n');
    }
    if (!s.aiOutcomes && (!c || c.phase !== 'defense')) {
        lines.push(
            (s.codeAutoStatuses === false
                ? statusCombosEnabled(s)
                  ? 'STATUS CONTROL: choose base effects explicitly. The engine resolves supported combos from the named move, target conditions and terrain. Do not duplicate the combo effect.'
                  : 'STATUS CONTROL: automatic status inference is off. No automatic combos. Specify intended effects in the action tag.'
                : 'STATUS CONTROL: the engine infers effects from named attacks and resolves combos.') +
            ' Put hit-dependent effects in the attack tag’s "status" field. Wait for defense. Reserve RPG_STATUS for separate effects that already happened.',
        );
    }
    if (!c) {
        return lines
            .concat(
                storyLines(s, {
                    encounter,
                    playerMessage,
                    lastAiMessage,
                    presetPrompts,
                    messageIndex,
                    storyChoices,
                    promptOverrides: overrides,
                }),
                ...(s.aiOutcomes ? aiOutcomeRules(s) : []),
            )
            .join('\n');
    }

    const foes = activeEnemies(s), p = c.pending;
    const maxEnemies = getMaxEnemies(s);
    const itemPreview = previewOffensiveItem(s);
    const outcome = previewOutcome(s);
    const endsBattle = itemPreview
        ? !itemPreview.foes.length
        : Boolean(
              outcome &&
                  (outcome.endsFight ||
                      outcome.endsOnClean ||
                      outcome.endsOnPartial ||
                      outcome.endsOnHit ||
                      outcome.endsOnGlancing),
          );
    const isPeakTurn = Boolean(
        endsBattle ||
            (p?.action === 'SKILL' && (p.tier === 2 || (Array.isArray(p.team) && p.team.length >= 2))) ||
            p?.action === 'SURRENDER',
    );
    const isQuickBeat = Boolean(
        c.phase === 'player' && (p?.action === 'SKIP' || p?.action === 'DEFEND' || p?.action === 'ITEM'),
    );
    const outcomeRule = itemPreview
        ? 'Follow the confirmed ITEM result below, including any defeats.'
        : endsBattle
          ? 'Narrate defeat and victory directly when your verdict matches the OUTCOME PREVIEW below; otherwise leave defeat and victory open until confirmed by the engine.'
          : outcome
            ? 'Narrate a target\'s defeat directly when your verdict matches the OUTCOME PREVIEW below; otherwise leave defeat and victory open until confirmed by the engine.'
            : 'Leave injuries, defeat and victory open until confirmed by the engine.';
    const arenaTemplate = resolveOverride(overrides, 'combatArena', defaultCombatArenaLine(s));
    const arenaSuffix = arenaTemplate.includes('{OUTCOME_RULE}')
        ? arenaTemplate.replace('{OUTCOME_RULE}', outcomeRule)
        : `${arenaTemplate} ${outcomeRule}`;
    const positionsLine = formatPositionsLine(s);
    lines.push(
        c.cls + ' · round ' + c.round + ' · ' + c.phase + ' · ' + foes.map((e) => brief(e, s, { nsfwEnemies })).join(' | '),
        ...(positionsLine ? [positionsLine] : []),
        'Arena: ' + formatArena(c.env) + ' · ' + arenaSuffix,
        battleProseLengthBlock(battleLength, {
            battleDensity,
            presetPrompts,
            simplePreset,
            battleClass: c.cls,
            isPeakTurn,
            isQuickBeat,
        }),
    );
    if (isRoleplayModeEnabled(presetPrompts)) {
        const pcName = s.party?.[0]?.name || 'the PC';
        lines.push(
            `Roleplay mode active: narrate only the observable physical execution and consequences of ${pcName}'s declared move or defense (only carry out speech/actions explicitly written by the player) — NEVER invent dialogue, quips, internal thoughts, feelings, or extra unprompted actions for ${pcName}.`,
        );
    }
    const statusCueLine = activeStatusCues(s);
    if (statusCueLine) lines.push(statusCueLine);
    if (c.theme) lines.push(`Encounter theme: ${c.theme}${c.foeGender ? ` (${c.foeGender} foe)` : ''} (keep it until the fight ends)`);
    if (c.locked) lines.push('Story locked. No surrender or flight.');
    const classCue = CLASS_PATTERN_CUES[c.cls] ?? CLASS_PATTERN_CUES['NORMAL BATTLE'];
    if (c.phase === 'defense') {
        const code = codeOwnsDefense(s);
        const declaration = playerMessage || c.lastDefenseInput || '';
        const attackerCounts = new Map();
        for (const a of c.attacks) attackerCounts.set(a.attacker, (attackerCounts.get(a.attacker) ?? 0) + 1);
        const incoming = c.attacks.flatMap((attack) => attack.hits.map((hit) => ({
            attacker: attack.attacker,
            ...((attackerCounts.get(attack.attacker) ?? 0) > 1 ? { attack: attack.name } : {}),
            target: hit.name, verdict: 'glancing', move: 'brief tactic', varied: false, ...(code ? { predictable: false } : {}),
        })));
        const defenseTargets = [...new Set(incoming.map((row) => row.target))];
        const defBuildLine = defenseBuildCue(s, defenseTargets);
        const habits = analyzeDefenseHabits(c, {
            targetNames: defenseTargets, playerMessage: declaration, isDefense: true, party: s.party, code,
        });
        const evasionRows = [];
        if (s.defenseEvasionRoll && !s.aiOutcomes) {
            const defInputs = defenseInputs(c, declaration, s.party, defenseTargets);
            for (const attack of c.attacks) {
                if (attack.nonDamaging) continue;
                for (const hit of attack.hits) {
                    const member = s.party.find((m) => m.name === hit.name);
                    if (!member || member.downed) continue;
                    const habit = assessDefense(c, member, attack, defInputs);
                    const ev = defenseEvasionForHit(s, member, attack, habit);
                    if (!ev.active) continue;
                    const summary = formatEvasionLog(ev);
                    const guidance =
                        ev.tier === 'guard'
                            ? 'cannot take a full hit; glancing status debuffs blocked'
                            : ev.tier === 'pass'
                              ? 'clean/counter unlocked if defense fits'
                              : ev.tier === 'narrow_slip'
                                ? 'cap plain defense at glancing and narrate the graze (only a genuinely creative environmental/prop defense with "varied":true salvages clean)'
                                : ev.tier === 'clear_slip'
                                  ? 'hard cap at glancing; narrate the attack clipping them'
                                  : 'caught mid-move; full hit lands';
                    evasionRows.push(`${member.name} vs ${attack.attacker} (${attack.name}): ${summary} — ${guidance}`);
                }
            }
        }
        const evasionCueLine = evasionRows.length
            ? `EVASION ROLLS (already rolled — match narration to these results; keep raw dice out of prose): ${evasionRows.join(' || ')}`
            : '';
        const synAlerts = [];
        const pendingEffects = c.attacks.flatMap((attack) => attack.hits.flatMap((hit) => {
            const effect = hit.explicitStatus || attack.explicitStatus || attack.status;
            return effect ? [`${attack.name} → ${hit.name} (${effect})`] : [];
        }));
        if (c.attacks.some((a) => statusCombosEnabled(s, a))) {
            for (const attack of c.attacks) {
                if (attack.nonDamaging || !statusCombosEnabled(s, attack)) continue;
                for (const hit of attack.hits) {
                    const member = s.party.find((m) => m.name === hit.name);
                    const syn = detectEnemyAttackSynergy({
                        attackName: attack.name ?? '',
                        attackerName: attack.attacker ?? '',
                        member,
                        env: c.env,
                        scene: s.scene,
                        nsfw: Boolean(s.nsfw),
                    });
                    if (syn) {
                        const effectBit = s.contextualCombat
                            ? (syn.status || 'breaks ' + syn.consumeStatus)
                            : syn.status
                            ? `×${syn.mult} damage + ${syn.status}`
                            : `shatters ${syn.consumeStatus} for ×${syn.mult} damage`;
                        synAlerts.push(`${attack.name} → ${hit.name}: ${syn.label} (${effectBit})`);
                    }
                }
            }
        }
        const defaultDefActor =
            s.party.find((m) => !m.downed && defenseTargets.includes(m.name)) ??
            s.party.find((m) => !m.downed) ??
            s.party[0];
        const liveDefItem = matchFreeformItem(s, defaultDefActor, playerMessage);
        const defItemSpec =
            c.defenseItem ??
            (liveDefItem?.item
                ? {
                      actor: liveDefItem.actor.name,
                      item: liveDefItem.item.name,
                      target: liveDefItem.target.name,
                  }
                : null);
        const hasTacticalIncoming = c.attacks.some((a) => a.nonDamaging);
        const tacticalDefNote = hasTacticalIncoming
            ? ` For [TACTICAL · 0 DMG] moves, judge whether the party interrupts or foils the enemy's action (no physical damage lands on any verdict: full = enemy completes the action uninterrupted; glancing = partially disrupted/delayed; clean = cleanly interrupted/foiled; counter = foiled + counter-strike; if an completed alarm/summon brings new foes into the room right now, also emit RPG_ENCOUNTER {"enemies":[{"name":"Distinct Foe"}]} up to ${maxEnemies} active enemies).`
            : '';
        const defForecast = previewDefenseBreakdown(s, declaration);
        const defForecastLine = defForecast
            ? s.contextualCombat
              ? 'Defense outcomes before ongoing conditions take effect. ' + defForecast.map(defenseOutcomeRow).join(' || ')
              : 'DEFENSE DAMAGE & HP FORECAST (submitted verdict → result, impact HP before next-round status ticks, keep numbers out of prose, DOWNED only at 0 HP): ' +
              defForecast.map(defenseForecastRow).join(' || ')
            : '';
        const judgeTemplate = resolveOverride(overrides, 'defenseJudge', defaultDefenseJudgeLine());
        const judgeLine = judgeTemplate.includes('{TACTICAL_NOTE}')
            ? judgeTemplate.replace('{TACTICAL_NOTE}', tacticalDefNote)
            : judgeTemplate + tacticalDefNote;
        lines.push(
            ...(scenePlanOn
                ? [
                      s.contextualCombat ? 'Open with a 2-line [PLAN]...[/PLAN] locking the defense verdicts and who remains standing. Stop before the next turn. End with RPG_DEFEND.' :
                      'COMBAT [PLAN] LOCK: before prose, open with a 2-line [PLAN]...[/PLAN] locking submitted verdict(s) and final outcome + post-hit party HP state from DEFENSE DAMAGE & HP FORECAST (ALIVE & fighting vs DOWNED) + clean stop before the next player turn (and still append required <!-- RPG_DEFEND ... --> at the very end after prose).',
                  ]
                : []),
            classCue,
            'Incoming: ' +
                c.attacks
                    .map(
                        (a) =>
                            `${a.attacker} / ${a.name}${a.nonDamaging ? ' [TACTICAL · 0 DMG]' : ''} → ${a.hits.map((h) => h.name).join(', ')}`,
                    )
                    .join(' | '),
            (pendingEffects.length ? 'Pending effects: ' + pendingEffects.join(', ') + '. ' : '') +
                'The engine resolves hit effects after defense (glancing hits on PC/companions always inflict a 1-turn status effect across all encounters, unless blocked by GUARD). Do not emit RPG_STATUS for them. Clean or counter avoids the effect.',
            ...(evasionCueLine ? [evasionCueLine] : []),
            ...(defForecastLine ? [defForecastLine] : []),
            ...(synAlerts.length
                ? [`INCOMING SYNERGY DANGER: ${synAlerts.join('; ')} if glancing or full lands (clean dodge/block or counter avoids it)!`]
                : []),
            ...(habits ? [habits] : []),
            ...(defBuildLine ? [defBuildLine] : []),
            judgeLine,
            defenseOwnership(code),
            ...(s.chatItem === 'ai' || liveDefItem?.candidates
                ? ['Judge defensive item use from context. Only for a committed use include one RPG_ITEM with the exact item and recipient before RPG_DEFEND.'] : []),
            ...(defItemSpec
                ? [
                      `Defensive item ("${defItemSpec.item}" → ${defItemSpec.target}): also append ${event('ITEM', defItemSpec)} alongside RPG_DEFEND.`,
                  ]
                : []),
            `Choreograph the defense exchange across the active response length and stop before the next action, then append ${defItemSpec || s.chatItem === 'ai' || liveDefItem?.candidates ? 'this required defense event' : 'only this required event'} at the very end after prose with every row's verdict ("full", "glancing", "clean", or "counter") and tactic filled in: ` +
                event('DEFEND', { results: incoming }),
            ...(overrides.combatExtra ? [overrides.combatExtra] : []),
        );
        return lines.join('\n');
    }
    const finishCombat = (arr) => (overrides.combatExtra ? arr.concat(overrides.combatExtra).join('\n') : arr.join('\n'));
    let surrenderNote = null;
    if (c.phase === 'player') {
        const actor = currentActor(s);
        if (!actor || !p || p.invalid) return finishCombat(lines.concat('Await a valid player command. No events.'));
        const buildMoveCuesFor = (names) =>
            names
                .map((who) => {
                    const movedTo = c.moved?.[who];
                    const movedSpot = c.movedSpot?.[who];
                    if (movedTo === 'cover') {
                        const coverDetail = movedSpot
                            ? /^(?:behind|under|inside|beneath|in|at|by)\b/i.test(movedSpot)
                                ? ` ${movedSpot}`
                                : ` behind ${movedSpot}`
                            : c.env?.objects?.[0]
                              ? ` behind ${c.env.objects[0]}`
                              : '';
                        return `${who} just ducked into COVER${coverDetail} before acting`;
                    }
                    if (movedTo === 'far') {
                        return `${who} just stepped back to range (FAR${movedSpot ? ` @ ${movedSpot}` : ''}) before acting`;
                    }
                    if (movedTo === 'near') {
                        return `${who} just stepped up to close range (NEAR${movedSpot ? ` @ ${movedSpot}` : ''}) before acting`;
                    }
                    return '';
                })
                .filter(Boolean);
        const pushOutcomeOrSurvival = (targetArr) => {
            const previewLine = outcomePreviewLine(outcome, actor);
            if (previewLine) {
                targetArr.push(previewLine);
                return;
            }
            const survival = previewSurvival(s);
            if (!survival?.targets?.length) return;
            const who = survival.targets.join(', ');
            const verb = survival.targets.length > 1 ? 'SURVIVE' : 'SURVIVES';
            if (nsfwEnemies) {
                targetArr.push(
                    `SURVIVAL LOCK: ${who} ${verb} this turn (remaining HP stays above 0 even on the highest verdict)! Keep ${who} active in the fight — NEVER narrate ${who} hitting 0 HP climax/defeat, leaving combat early, or dropping post-fight loot!`,
                );
            } else {
                targetArr.push(
                    `SURVIVAL LOCK: ${who} ${verb} this turn (remaining HP stays above 0 even on the highest verdict)! Even if the player aimed for a vital/lethal spot (head, eye, throat, heart), narrate a grazing, glancing, armor-deflected, or last-second flinch wound — NEVER narrate ${who} dying, becoming a corpse, or dropping post-fight loot!`,
                );
                const vitalMatch = `${p.description ?? ''} ${playerMessage ?? ''}`.match(VITAL_AIM_RE);
                const isVitalAttack =
                    ['FIGHT', 'SHOOT', 'SKILL'].includes(p.action) ||
                    p.offensive ||
                    p.hint?.offensive ||
                    ['FIGHT', 'SHOOT', 'SKILL'].includes(p.hint?.action) ||
                    p.hint?.alternatives?.some((a) => a === 'FIGHT' || a === 'SHOOT');
                if (vitalMatch && isVitalAttack) {
                    const vitalAim = vitalMatch[0].trim();
                    targetArr.push(
                        `VITAL-AIM REDIRECT (player aimed for "${vitalAim}", but ${who} still has HP left and survives): choreograph WHY the move fails to kill — e.g., ${who} jerks or twists at the last split-second so it tears a grazing wound across temple/ear/shoulder/cheek, deflects off raised weapon/armor/cover, or strikes non-vital muscle instead of landing a fatal "${vitalAim}" hit.`,
                    );
                }
            }
        };
        if (p.needsIntent) {
            if (!s.aiOutcomes && scenePlanOn) {
                lines.push(
                    'Open with a 2-line [PLAN]...[/PLAN] locking the verdict and who remains in the fight. Respect announced outcomes. End with the required events.',
                );
            }
            const intentActors = Array.isArray(p.hint?.team) && p.hint.team.length >= 2 ? p.hint.team : [actor.name];
            const intentBuildLine = actionBuildCue(s, intentActors);
            if (intentBuildLine) lines.push(intentBuildLine);
            const intentMoves = buildMoveCuesFor(intentActors);
            if (intentMoves.length) {
                lines.push(`${intentMoves.join('; ')} — weave that reposition into the prose.`);
            }
            if (s.contextualCombat && waitingMembers(s).every(m => m === actor || p.hint?.team?.includes(m.name))) {
                lines.push('If combat continues after this decision, append one <!-- RPG_ATTACK {"attacker":"foe name","name":"move","target":"party member","status":"party debuff"} --> per acting foe. Omit status when unwarranted. Stop before defense.');
            }
            if (p.hint?.improvise) {
                const h = p.hint;
                return finishCombat(lines.concat(
                    'Improvised ITEM by ' + actor.name + ' using ' + h.description + (h.target ? ' on ' + h.target : '') + '. Attempt: ' + p.description,
                    'Resolve one plausible use. Emit RPG_ITEM with actor, item, one exact target, verdict hit/glancing/miss, effect damage/status/buff/utility, consume true only when spent or destroyed. No extra TAKE or STATUS.',
                    'Damage or status targets one active foe. Buff targets one standing ally. For status or buff include one matching "status". Utility changes the scene only. Miss spends the attempt. Use RPG_ENV for changed surroundings.',
                    h.explicit ? 'If unclear, ask for clarification without events.' : 'For a mere gesture use RPG_ACT instead. If unclear, ask without events.'));
            }
            const intentOut = lines.concat(intentPrompt(s, actor, p));
            if (!s.aiOutcomes) pushOutcomeOrSurvival(intentOut);
            return finishCombat(intentOut);
        }
        if (p.withheld) lines.push('Preparation, conditions and threats are uncommitted. Use RPG_TALK only. No attack, item use, spell or surrender.');
        if (p.freeform && s.chatRecovery === 'strict') lines.push('A matching player event is required for this turn.');
        if (scenePlanOn) {
            lines.push(
                s.contextualCombat ? 'Open with a 2-line [PLAN]...[/PLAN] locking the verdict and who remains in the fight. Respect announced outcomes. End with the required events.' :
                'COMBAT [PLAN] LOCK: before prose, open with a 2-line [PLAN]...[/PLAN] locking verdict + post-hit foe HP state from DAMAGE & HP FORECAST (ALIVE & fighting vs DEFEATED) + surviving foes\' next move (or battle end if 0 foes remain), and still append required <!-- RPG_... --> tag(s) at the very end after prose.',
            );
        }
        const isTeamSkill = p.action === 'SKILL' && Array.isArray(p.team) && p.team.length >= 2;
        const isTeamTalk = p.action === 'TALK' && Array.isArray(p.team) && p.team.length >= 2;
        const isTeamAction = isTeamSkill || isTeamTalk;
        const actingNamesList = isTeamAction ? p.team : [actor.name];
        const actBuildLine = actionBuildCue(s, actingNamesList);
        const moveCues = buildMoveCuesFor(actingNamesList);
        const moveCue = moveCues.length ? ` ${moveCues.join('; ')} — weave that reposition into the prose.` : '';
        lines.push(
            isTeamAction
                ? `Resolve ${p.team.join(' + ')}'s combined TEAM ${isTeamSkill ? 'SKILL' : 'TALK/ACT'} now (consumes the turn of all ${p.team.length} participating members — none of them act again this round). Flavour has no mechanical bonus.${moveCue}`
                : 'Resolve only ' + actor.name + ' now. Flavour has no mechanical bonus.' + moveCue,
            ...(actBuildLine ? [actBuildLine] : []),
        );
        const hasLockedTarget = Boolean((p.target && !p.targetFlexible) || foes.length === 1);
        const target = (p.target && !p.targetFlexible ? p.target : '') || foes[0]?.name || 'Foe';
        const targetObj = hasLockedTarget
            ? foes.find((e) => e.name.toLowerCase() === String(target).toLowerCase()) ?? (foes.length === 1 ? foes[0] : null)
            : null;
        const targetPos = targetObj?.pos ?? 'near';
        const others = foes.filter((e) => e.name.toLowerCase() !== String(target).toLowerCase());
        const adapt = p.adaptation;
        const foeListText = foes.map((e) => e.name).join(', ');
        const makeStrikeRule = (isRanged) => {
            const rangedNote = s.contextualCombat
                ? isRanged ? ' Fire from range using ' + (p.weapon || actor.equipment?.ranged?.name || 'the equipped weapon') + '. Respect cover and guard.'
                    : ' Close to melee range for this strike. Respect the terrain.'
                : isRanged
                ? ` Ranged shot using ${p.weapon || actor.equipment?.ranged?.name || 'equipped ranged weapon'} — strikes from distance against FAR or GUARDED foes (pierces GUARDED at ×0.75 instead of ×0.5${targetPos === 'cover' ? `; ${target} is behind COVER for ×0.65 ranged mitigation` : ''}${(actor.pos ?? 'near') === 'far' ? '; firing from FAR vantage ×1.1' : ''}).`
                : (targetPos === 'far'
                      ? ` Interpret unmarked attempts as FIGHT flavour. ${actor.name} rushes past the frontline to close with ${target} (×0.75 break-through rush, pulling ${target} to NEAR).`
                      : targetPos === 'cover'
                        ? ` Interpret unmarked attempts as FIGHT flavour. ${actor.name} flanks ${target} out of COVER into close range.`
                        : ' Interpret unmarked attempts as FIGHT flavour.') +
                  ((actor.pos ?? 'near') === 'cover'
                      ? ` ${actor.name} strikes out from their own COVER — a rushed, lighter blow (×0.8)${actor.statuses?.BOUND ? '' : ' that leaves them at NEAR'}.`
                      : '');
            const freeformNote = p.unaffordableSkill
                ? ` Insufficient Momentum for SKILL (${actor.momentum}/25): resolve "${p.description}" strictly as a basic single-target ${isRanged ? 'ranged shot' : 'strike'} against ${hasLockedTarget ? target : `the matching foe from [${foeListText}]`} with no AoE, magic, or skill payoff (builds Momentum on hit).`
                : p.freeform ? ' Keep this basic attack and any explicit target. Do not upgrade it to a paid skill or a different action.' : '';
            if (adapt?.kind === 'dodge') {
                return (
                    event('FIGHT', { actor: actor.name, target, verdict: 'miss' }) +
                    ` — ENEMY READ & DODGE (${adapt.streak} consecutive basic attacks without SKILL): ${adapt.target} anticipates ${actor.name}'s repetitive basic attacks and dodges cleanly! Narrate ${adapt.target} reading and slipping the predictable ${isRanged ? 'shot' : 'strike'}, and keep "verdict":"miss" (using a SKILL breaks their read).`
                );
            }
            const targetHint = hasLockedTarget
                ? 'Use the intended foe.'
                : `Set "target" to the matching foe from [${foeListText}] based on the player's prose.`;
            return (
                event('FIGHT', { actor: actor.name, target, verdict: 'hit' }) +
                ` — choose miss, glancing, hit (ordinary default) or critical. ${targetHint} Add "lethal":true only for explicit deadly intent.` +
                rangedNote +
                freeformNote +
                (adapt?.kind === 'guard'
                    ? s.contextualCombat ? ' The foe reads the repeated attack and braces into GUARDED.' :
                      ` ENEMY READ & GUARD (${adapt.streak} consecutive basic attacks without SKILL): ${adapt.target} reads ${actor.name}'s repetitive basic attacks and snaps into GUARDED right as the ${isRanged ? 'shot' : 'blow'} lands (${isRanged ? 'ranged shots pierce GUARDED at ×0.75; shatter GUARDED with a SKILL strike or counter' : 'halving basic FIGHT damage until shattered by a SKILL strike or counter'}) — show ${adapt.target} bracing into guard.`
                    : p.adaptRoll?.hit
                      ? ` ENEMY READ (${p.adaptRoll.streak} consecutive basic attacks without SKILL): an able target reads ${actor.name}'s repetitive basic attacks (${p.adaptRoll.preferGuard ? 'bracing into GUARDED' : 'dodging cleanly — set "verdict":"miss"'}).`
                      : '')
            );
        };
        const talkWhoLabel = isTeamTalk ? p.team.join(' + ') : actor.name;
        const explicitTalkFoe =
            p.target && !p.targetFlexible
                ? foes.find((e) => e.name.toLowerCase() === String(p.target).toLowerCase()) ?? null
                : null;
        const isTalkToNonEnemy = Boolean(p.target && !p.targetFlexible && !explicitTalkFoe);
        const talkFoeExample = explicitTalkFoe?.name ?? foes[0]?.name ?? 'Foe';
        const talkActLabel = String(p.description ?? '').trim().slice(0, 48) || 'Appeal';
        const talkHesitantNote =
            explicitTalkFoe && !canBuildResolve(c, explicitTalkFoe)
                ? ` — note: ${explicitTalkFoe.name}'s Resolve is locked in this fight`
                : s.contextualCombat ? ''
                : explicitTalkFoe && (explicitTalkFoe.hesitantRound === c.round - 1 || explicitTalkFoe.hesitantSkipRound === c.round - 1)
                  ? ` — note: ${explicitTalkFoe.name} already hesitated last round and cannot become HESITANT twice in a row (Resolve still builds, and they can still attack normally)`
                  : ordinary(c.cls)
                    ? ` — note: "meaningful" or "breakthrough" inflicts HESITANT (+15% surrender line, and a swayable foe${explicitTalkFoe ? ` (${explicitTalkFoe.name})` : ' who did not hesitate last round'} wavers and SKIPS attacking this round — pause on their hesitation and omit RPG_ATTACK for them; on "ineffective", "minor", or "hostile" they still attack)`
                    : c.cls === 'BOSS'
                      ? ' — note: "meaningful" or "breakthrough" inflicts HESITANT (conflicted, weakened attack this round; never two rounds in a row)'
                      : '';
        const talkResolveClause = !isTalkToNonEnemy && foes.length
            ? ` When inspecting or appealing non-violently to an active foe${explicitTalkFoe ? ` (${explicitTalkFoe.name}, Resolve ${explicitTalkFoe.resolve ?? 0}%/100%)` : ` from [${foeListText}]`}, emit ${event('TALK', { actor: actor.name, ...(isTeamTalk ? { team: p.team } : {}), target: talkFoeExample, act: talkActLabel, verdict: CHECK_ACT_RE.test(talkActLabel) ? 'check' : 'meaningful' })} with "verdict" from "check" (sizing up/studying the foe — reveal motives, habits, or openings in prose), "ineffective" (flat or ignored), "minor" (small rapport or opening), "meaningful" (well-aimed appeal, gesture, or leverage), "breakthrough" (decisive turning point hitting why they fight; reaching 100% Resolve unlocks DEMAND SURRENDER at any HP), or "hostile" (insult/provocation that lowers Resolve)${talkHesitantNote}.`
            : '';
        const rules = {
            FIGHT: makeStrikeRule(false),
            SHOOT: makeStrikeRule(true),
            ITEM: 'Echo ' + event('ITEM', { actor: actor.name, item: p.description, target: p.target || actor.name }) + (p.offensive && s.contextualCombat
                ? ' Include "verdict":"hit", "glancing" or "miss". Keep stored effects. No extra TAKE or STATUS.'
                : ' No verdict.'),
            DEFEND: 'Guard the next hit. Emit RPG_GUARD {} and telegraph any due attacks.',
            TALK:
                `Non-attack / dialogue turn${p.target && !p.targetFlexible ? ` (addressed to ${p.target})` : ''}${p.description ? `: "${p.description}"` : ''} — ${talkWhoLabel} ${isTeamTalk ? 'are' : 'is'} speaking or acting non-violently rather than attacking (do NOT narrate ${talkWhoLabel} attacking and do NOT emit RPG_FIGHT).` +
                talkResolveClause +
                ` Play out the speech and reactions naturally: if an NPC or defecting foe agrees to join the party (including a swayed foe at 100% Resolve) emit RPG_JOIN {"name":"Exact Name"} — a defecting enemy leaves the enemy side immediately, ending the battle if no other enemies remain (omit RPG_ATTACK for them); if an active enemy flees/retreats or is allowed to flee, emit RPG_LEAVE {"name":"Exact Name"} for each fleeing foe (ending the battle immediately if no other enemies remain — omit RPG_ATTACK for them); emit RPG_LEAVE {"name":"..."} if a companion leaves; if words rattle, charm, fluster, distract, or provoke a foe you may emit RPG_STATUS {"target":"Foe","status":"STATUS"${s.contextualCombat ? '' : ',"turns":1'}}.`,
            SKIP: p.talk
                ? `Non-attack / dialogue turn (${actor.name} is speaking or recruiting rather than attacking — do NOT narrate ${actor.name} attacking and do NOT emit RPG_FIGHT). Play out the speech or interaction naturally, and if an NPC agrees to join the party emit RPG_JOIN {"name":"Exact Name"} (or RPG_LEAVE {"name":"Exact Name"} if a companion leaves or an active enemy flees/is allowed to flee).`
                : 'Wait. Emit RPG_SKIP {}.',
            FLEE: 'Emit RPG_FLEE {}. The escape ' + (p.success ? 'succeeded. Battle over — stop after RPG_FLEE. No attacks.' : 'failed.'),
            YIELD:
                event('YIELD', { verdict: 'accepted' }) +
                ' or "refused". The party is laying down arms and surrendering to the enemy. Default to "accepted" for sentient foes who can disarm, take prisoners, demand ransom/terms, or call a truce — when "accepted", COMBAT ENDS IMMEDIATELY: narrate the foe lowering/sheathing weapons or accepting the surrender, emit RPG_YIELD {"verdict":"accepted"} (plus RPG_SCENE {"captive":true,"activity":"Conversation"} and RPG_UNEQUIP if they detain/disarm the party right now), and OMIT RPG_ATTACK completely. Use "refused" ONLY for mindless beasts, traps, constructs, or merciless foes who refuse to accept surrender.',
            SURRENDER: event('SURRENDER', { enemy: target, verdict: 'yields' }) +
                ' or "refuses". Judge personality, leverage and stakes. Eligible: ' + foes.filter(canDemand).map((e) => e.name).join(', ') +
                (p.targetFlexible ? ' (set "enemy" to the addressed eligible foe)' : '') +
                ((targetObj?.resolve ?? 0) >= 100
                    ? ` (${target}'s Resolve reached 100% through non-violent appeal — default to "verdict":"yields" unless an extraordinary story reason forces refusal)`
                    : '') +
                (others.length === 0
                    ? `. if ${target} yields, they leave combat immediately and the battle is over — stop after RPG_SURRENDER (plus RPG_JOIN {"name":"${target}"} if they also agree to join the party; no attacks, defense, or next turn).`
                    : `. if the addressed foe yields, they leave combat immediately and cannot attack in this reply (add RPG_JOIN {"name":"Exact Name"} if they also join the party; still fighting: ${others.map((e) => e.name).join(', ')}).`),
        };
        lines.push(...(p.action === 'SKILL' ? skillRules(s, actor, p) : [rules[p.action]]));
        if (itemPreview) {
            lines.push('Confirmed ITEM result (1 action, 1 item, 0 Momentum): ' + itemPreview.summary +
                ' Narrate the effects without raw numbers. No additional RPG_TAKE, RPG_STATUS, skill or attack for this item.');
            if (endsBattle) return finishCombat(lines.concat('Victory. End the battle after RPG_ITEM. No enemy actions.'));
        }
        const dmgForecast = s.contextualCombat ? null : previewDamageBreakdown(s);
        if (dmgForecast?.targets?.length) {
            const targetParts = dmgForecast.targets.map((row) =>
                row.dodged
                    ? `${row.name} (now ${row.hp}/${row.maxHp} HP): ENEMY READ dodge → 0 dmg, ${row.hp}/${row.maxHp} HP left (ALIVE & fighting)`
                    : `${row.name} (now ${row.hp}/${row.maxHp} HP): ` +
                      row.outcomes
                          .map(
                              (o) =>
                                  `${o.verdict} = ${o.damage} dmg → ${o.hpLeft}/${o.maxHp} HP left (${o.defeated ? 'DEFEATED' : !nsfwEnemies && o.bloodied ? 'ALIVE & fighting, bloodied' : 'ALIVE & fighting'})`,
                          )
                          .join(' | ') +
                      ` | ${dmgForecast.zeroVerdict} = 0 dmg → ${row.hp}/${row.maxHp} HP left`,
            );
            const forecastGuidance = nsfwEnemies
                ? 'DAMAGE & HP FORECAST (keep raw numbers out of prose; you are ALLOWED and EXPECTED to keep any enemy with > 0 HP left active and fighting — scale reaction/endurance to remaining HP, defeat ONLY at 0 HP, and omit RPG_GIVE loot while foes remain active): '
                : 'DAMAGE & HP FORECAST (keep raw numbers out of prose; you are ALLOWED and EXPECTED to keep any enemy with > 0 HP left alive and fighting — scale wound severity to remaining HP, defeat/kill ONLY at 0 HP, and never emit corpse props or RPG_GIVE loot while foes have > 0 HP): ';
            lines.push(forecastGuidance + targetParts.join(' || '));
        }
        pushOutcomeOrSurvival(lines);
        if (p.success) return finishCombat(lines);
        const actingNames = new Set(isTeamAction ? p.team : [actor.name]);
        const next = waitingMembers(s).find((m) => !actingNames.has(m.name));
        if (next) return finishCombat(lines.concat(
            (p.action === 'YIELD'
                ? 'Only if the enemy refused surrender ("verdict":"refused") and the fight continues, '
                : endsBattle
                  ? 'Only if the fight continues (battle did not end on the OUTCOME PREVIEW above), '
                  : 'If the fight continues, ') + next.name + ' acts next. ' + ideas(next),
            'Stop here. No enemy actions.',
        ));
        if (p.action === 'SURRENDER') surrenderNote = { target, others };
    }
    const survivors = itemPreview?.foes ?? foes;
    const afterAction = itemPreview?.state ?? s;
    const attackerFoes = survivors.filter((e) => canAttack(afterAction, e));
    const attackers = attackerFoes.map((e) => e.name);
    const statusNotes = skippedAttackNotes(afterAction, survivors);
    if (statusNotes.length) lines.push(...(endsBattle ? statusNotes.map((n) => `Only if they survive: ${n}`) : statusNotes));
    if (attackers.length) {
        lines.push(classCue);
        const multiActionBosses = attackerFoes.filter(
            (e) => enemyMaxActionsPerRound(enemyBattleClass(e, c.cls), e, survivors.length) >= 2,
        );
        if (multiActionBosses.length) {
            lines.push(
                `Multi-action boss turn: ${multiActionBosses.map((e) => e.name).join(', ')} may emit up to 2 distinct RPG_ATTACK moves this round (e.g., a primary strike plus a sweep, backline threat, or tactical move; stripped to 1 action if SLOWED, SUPPRESSED, or OFF-BALANCE).`,
            );
        }
        const habits = analyzeDefenseHabits(c, { isDefense: false });
        if (habits) lines.push(habits);
        let attackLead = 'after any action event, if active foes remain able to fight, telegraph one incoming move per remaining active attacker from ';
        if (p?.action === 'YIELD') {
            attackLead =
                'ONLY if RPG_YIELD verdict is "refused" (mindless or merciless foe refuses surrender — if "accepted", combat ends immediately and you MUST OMIT RPG_ATTACK completely), telegraph one incoming move per remaining active attacker from ';
        } else if (surrenderNote) {
            attackLead = `only if foes remain active and fighting after RPG_SURRENDER (excluding ${surrenderNote.target} if they yield), telegraph one incoming move per remaining active attacker from `;
        } else if ((outcome?.action === 'FIGHT' || outcome?.action === 'SHOOT') && outcome.endsFight) {
            attackLead = `ONLY if verdict is ${outcome.survivesOn.join(' or ')} (if verdict is ${outcome.killsOn.join(' / ')}, the battle is over — OMIT RPG_ATTACK completely), telegraph one incoming move from `;
        } else if (outcome?.action === 'FIGHT' || outcome?.action === 'SHOOT') {
            attackLead = `after RPG_FIGHT (excluding ${outcome.target} if verdict is ${outcome.killsOn.join(' / ')}), telegraph one incoming move per remaining active attacker from `;
        } else if (outcome?.action === 'SKILL' && (outcome.endsOnClean || outcome.endsOnPartial)) {
            attackLead = 'ONLY if active foes survive after RPG_SKILL (if your verdict defeats all remaining foes, the battle is over — OMIT RPG_ATTACK completely), telegraph one incoming move per surviving active attacker from ';
        } else if (outcome?.action === 'SKILL') {
            attackLead = 'after RPG_SKILL (excluding any foe defeated by damage), telegraph one incoming move per remaining active attacker from ';
        } else if (p?.action === 'TALK' && ordinary(c.cls) && !s.contextualCombat) {
            attackLead =
                'after RPG_TALK (excluding any swayable foe made HESITANT to skip attacking by a "meaningful" or "breakthrough" verdict — if no active attacker remains able to strike, OMIT RPG_ATTACK and stop on their hesitation), telegraph one incoming move per remaining active attacker from ';
        }
        const standingMembers = s.party.filter((m) => !m.downed);
        const standing = standingMembers.map((m) => m.name);
        const visibleMembers = standingMembers.filter((m) => !(m.statuses?.CONCEALED > 0));
        const targetableMembers = visibleMembers.length ? visibleMembers : standingMembers;
        const targetableNames = targetableMembers.map((m) => m.name);
        const frontStanding = standingMembers.filter((m) => (m.pos ?? 'near') !== 'far').map((m) => m.name);
        const frontTargetable = targetableMembers.filter((m) => (m.pos ?? 'near') !== 'far').map((m) => m.name);
        const backStanding = standingMembers.filter((m) => m.pos === 'far').map((m) => m.name);
        const taunter = standingMembers.find((m) => m.statuses?.TAUNTING > 0)?.name ?? null;
        const attackExamples = attackerFoes
            .slice(0, 3)
            .flatMap((foeObj, idx) => {
                const provoker =
                    foeObj.statuses?.PROVOKED > 0 && foeObj.provokedBy && targetableNames.includes(foeObj.provokedBy)
                        ? foeObj.provokedBy
                        : null;
                const smittenTarget =
                    foeObj.statuses?.SMITTEN > 0 && foeObj.smittenBy && targetableNames.includes(foeObj.smittenBy)
                        ? foeObj.smittenBy
                        : null;
                const canSweep =
                    foeObj.cleave &&
                    standing.length > 1 &&
                    !(foeObj.statuses?.SLOWED > 0) &&
                    !(foeObj.statuses?.SUPPRESSED > 0) &&
                    !(foeObj.statuses?.SATISFIED > 0) &&
                    !(foeObj.statuses?.SMITTEN > 0) &&
                    !provoker &&
                    !taunter &&
                    !smittenTarget;
                const rangedFoe = isBacklineEnemyName(foeObj.name) || foeObj.pos === 'far';
                const pool = !rangedFoe && frontTargetable.length ? frontTargetable : targetableNames;
                const prefilledTarget =
                    canSweep
                        ? 'ALL'
                        : provoker ||
                          taunter ||
                          smittenTarget ||
                          pool[idx % Math.max(1, pool.length)] ||
                          s.party[0].name;
                const primary = event('ATTACK', {
                    attacker: foeObj.name,
                    name: canSweep ? 'Sweep' : rangedFoe ? 'Shot' : 'Strike',
                    target: prefilledTarget,
                });
                if (attackerFoes.length === 1 && enemyMaxActionsPerRound(enemyBattleClass(foeObj, c.cls), foeObj, survivors.length) >= 2) {
                    const secondTarget = standing.length > 1 ? 'ALL' : prefilledTarget;
                    const secondary = event('ATTACK', {
                        attacker: foeObj.name,
                        name: standing.length > 1 ? 'Follow-up Sweep' : 'Follow-up Strike',
                        target: secondTarget,
                    });
                    return [primary, secondary];
                }
                return [primary];
            })
            .join(' ');
        const screenBit =
            frontStanding.length && backStanding.length
                ? `; frontline ${frontStanding.join(', ')} screens FAR backline ${backStanding.join(', ')} from melee`
                : '';
        const targetHint = standing.length > 1 ? ` (target: ${standing.join(', ')}, or "ALL"${screenBit})` : '';
        const enemyTacticCues = [];
        if (hasWetArena(c.env, s.scene)) {
            enemyTacticCues.push('Wet arena/weather → shock/taser/lightning triggers Conductive Shock (×1.25 + BOUND)');
        }
        if (hasFlammableArena(c.env)) {
            enemyTacticCues.push('Flammable arena props → fire/sparks/incendiary triggers Volatile Ignition (×1.25 + BURNING)');
        }
        const foeNearSurrender =
            s.nsfw &&
            !c.locked &&
            attackerFoes.some((foeObj) => canDemand(foeObj) || (foeObj.resolve ?? 0) >= 75);
        for (const m of standingMembers) {
            const st = m.statuses ?? {};
            // 1. Grounded & elemental combo / escalation primes
            if (st.SUPPRESSED > 0) {
                enemyTacticCues.push(`${m.name} is SUPPRESSED → flanking/breach/CQC triggers Pin & Flank (×1.25 + SUNDERED)`);
            }
            if (st.BOUND > 0 || st.DISARMED > 0 || st.RATTLED > 0) {
                const src = st.BOUND > 0 ? 'BOUND' : st.DISARMED > 0 ? 'DISARMED' : 'RATTLED';
                enemyTacticCues.push(`${m.name} is ${src} → blunt/slam/tackle/grapple triggers Takedown (×1.3 + CONCUSSED)`);
            }
            if (st.BLEEDING > 0) {
                enemyTacticCues.push(`${m.name} is BLEEDING → slash/stab/buckshot/pierce triggers Deepen the Wound (×1.25 + EXHAUSTED)`);
            }
            if (st.BLINDED > 0) {
                enemyTacticCues.push(`${m.name} is BLINDED → follow-up burst/strike triggers Flash & Clear (×1.2 + RATTLED)`);
            }
            if (st.CHILLED > 0) {
                enemyTacticCues.push(
                    `${m.name} is CHILLED → blunt/heavy slam triggers Shatter (×1.35), shock triggers Conductive Shock (BOUND), or frost/cold freezes into BOUND`,
                );
            }
            if (st.POISONED > 0) {
                enemyTacticCues.push(`${m.name} is POISONED → fire/incendiary triggers Volatile Ignition (×1.25 + BURNING)`);
            }
            // 2. NSFW-only combos, 2-step escalations & pleasure finishers (strictly gated on s.nsfw)
            if (s.nsfw) {
                if (st.MOUNTED > 0 || st.BOUND > 0) {
                    enemyTacticCues.push(`${m.name} is pinned → grinding/caressing/stripping triggers Relentless Pin (×1.25 + AROUSED)`);
                }
                if (st.SUBMISSIVE > 0 || st.STRIPPED > 0) {
                    const subEsc = st.SUBMISSIVE > 0 ? ' or re-apply SUBMISSIVE → AROUSED/ON-THE-EDGE' : '';
                    enemyTacticCues.push(
                        `${m.name} is exposed/pliable → dominating/humiliating/spanking triggers Break Will (×1.2 + SHAMED)${subEsc}`,
                    );
                }
                if (st.AROUSED > 0) {
                    enemyTacticCues.push(`${m.name} is AROUSED → teasing/caressing/pleasure escalates to ON-THE-EDGE (×1.5 dmg taken)`);
                }
                if (st['ON-THE-EDGE'] > 0 || st.SENSITIVE > 0) {
                    const tag = st['ON-THE-EDGE'] > 0 ? 'ON-THE-EDGE (×1.5 dmg)' : 'SENSITIVE (heavy glancing)';
                    enemyTacticCues.push(`${m.name} is ${tag} → focus rapid/heavy pleasure finishers`);
                }
                if (st.HYPNOTIZED > 0) {
                    enemyTacticCues.push(`${m.name} is HYPNOTIZED (no counters) → press close-range pleasure safely`);
                }
                if (foeNearSurrender && !st.SHAMED) {
                    enemyTacticCues.push(`${m.name} can demand surrender soon → mock/humiliate/expose for SHAMED to block surrender`);
                }
            }
            // 3. Vulnerability punishes, high-Momentum Ultimate denial & party buff counterplay
            if (st.SUNDERED > 0) {
                enemyTacticCues.push(`${m.name} is SUNDERED (×1.35 dmg taken) → focus heavy blows`);
            }
            if (st.CONCUSSED > 0) {
                enemyTacticCues.push(`${m.name} is CONCUSSED (no counters) → press aggressive close-range attacks safely`);
            }
            if ((m.momentum ?? 0) >= 75 && !st.SILENCED && !(s.nsfw && st.EDGED > 0)) {
                enemyTacticCues.push(
                    s.nsfw
                        ? `${m.name} has ${m.momentum}M (Ultimate range!) → deny/edge for EDGED (75M cap), scent/kiss for APHRODISIAC (−10M/rnd), or choke/hex for SILENCED`
                        : `${m.name} has ${m.momentum}M (Ultimate range!) → choke/gag/sonic/hex for SILENCED or stun/concuss for CONCUSSED (−10M)`,
                );
            }
            if (st.RIPOSTE > 0) {
                enemyTacticCues.push(
                    `${m.name} has RIPOSTE (clean defense counters!) → use ranged fire, ALL sweeps, or concuss${s.nsfw ? '/hypnotize' : ''} instead of predictable melee`,
                );
            }
            if (st.CONCEALED > 0 && standingMembers.length > 1) {
                enemyTacticCues.push(`${m.name} is CONCEALED → use ALL sweeps, flash/smoke, or area hazards to flush them`);
            }
            if (st.OVERWATCH > 0) {
                enemyTacticCues.push(`${m.name} is in OVERWATCH → blind, suppress, or disarm their ranged line`);
            }
            if (st.WARDED > 0) {
                enemyTacticCues.push(`${m.name} has WARDED → burn their ward with a quick status poke before a heavy debuff`);
            }
            if ((st.BRACED > 0 || st.SHIELDED > 0) && !st.SUNDERED) {
                enemyTacticCues.push(`${m.name} is guarded (BRACED/SHIELDED) → crack with Sunder/heavy slams or bleed/burn/poison DoT`);
            }
            if (m.pos === 'cover' && !st.SUPPRESSED && !st.BLINDED) {
                enemyTacticCues.push(
                    `${m.name} is in COVER${m.coverProp ? ` (${m.coverProp})` : ''} → suppress, flank, flush, blind, or smash their cover`,
                );
            }
        }
        const multiCoordBit =
            statusCombosEnabled(s) && attackerFoes.length >= 2
                ? ` With 2+ attackers, coordinate a setup + follow-up (one pins, blinds, chills, ${s.nsfw ? 'strips' : 'disarms'}, or rattles while another detonates the combo).`
                : '';
        const openingsBit =
            !s.contextualCombat && s.codeAutoStatuses !== false && enemyTacticCues.length
                ? ` Active openings: ${enemyTacticCues.slice(0, 6).join('; ')}.`
                : '';
        const tacticBase = resolveOverride(
            overrides,
            'enemyTactics',
            defaultEnemyTacticsLine(s, { hasOpenings: enemyTacticCues.length > 0 }),
        );
        const tacticCueLine = `${tacticBase}${multiCoordBit}${openingsBit}`;
        lines.push(
            tacticCueLine,
            attackLead +
            attackers.join(', ') +
            ' (leaving out yielded, defeated, disabled, or escaped-from foes)' +
            targetHint +
            ': ' +
            attackExamples +
            ' (for non-damaging tactical actions like calling backup/radio/alarms, bracing/reloading/healing, or 0-damage status tricks, add "damage":false so the party can try to interrupt it without taking HP damage; if a foe spends its turn without threatening the party — e.g. weapon jam, cowering, barking orders, or staggering back — emit "kind":"skip" so no defense phase is forced). describe each attack or tactical attempt, timing, and target as it begins, pause before completion/impact while leaving the player to devise their own defense or interruption, and update RPG_ENV when surroundings change.',
        );
    } else {
        lines.push(statusNotes.length ? 'no other foe attacks the party this round. pause here.' : 'no foe attacks this round. pause here.');
    }
    return finishCombat(lines);
}

/**
 * Builds a deterministic sample `[MOMENTUM ENGINE]` preview for Story, Combat Action, Combat Defense, or Aftermath
 * so users can inspect and test prompt overrides in any phase even when no chat or battle is active.
 */
export function buildSamplePreviewPrompt(
    mode = 'story',
    {
        pcName = 'Hero',
        stateOptions = {},
        promptOptions = {},
    } = {},
) {
    const baseOpts = {
        pcName: pcName || 'Hero',
        currency: stateOptions.currency || 'Gold',
        ...stateOptions,
    };
    const chats = {
        story: [
            {
                is_user: false,
                mes: `The road stretches ahead.<!-- RPG_SCENE {"location":"Ashwood Trail","time":"4:15 PM","weather":"Crisp wind","zone":"Dangerous","activity":"Exploring"} --><!-- RPG_GOLD {"amount":50} -->`,
            },
        ],
        combat_action: [
            {
                is_user: false,
                mes: `A brigand blocks the path!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Ashwood Brigand"}]} --><!-- RPG_ENV {"objects":["Fallen log"],"bystanders":[],"factors":["Dusk shadows"]} -->`,
            },
            { is_user: true, mes: `[ACTION: FIGHT | Target: Ashwood Brigand]` },
        ],
        combat_defense: [
            {
                is_user: false,
                mes: `A brigand blocks the path!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Ashwood Brigand"}]} --><!-- RPG_ENV {"objects":["Fallen log"],"bystanders":[],"factors":["Dusk shadows"]} -->`,
            },
            { is_user: true, mes: `[ACTION: FIGHT | Target: Ashwood Brigand]` },
            {
                is_user: false,
                mes: `You clash blades, and he swings back!<!-- RPG_FIGHT {"actor":"${baseOpts.pcName}","target":"Ashwood Brigand","verdict":"hit","changes":[{"target":"Ashwood Brigand","hp":-3}]} --><!-- RPG_ATTACK {"attacker":"Ashwood Brigand","name":"Bleeding Slash","target":"${baseOpts.pcName}","damage":4} -->`,
            },
            { is_user: true, mes: 'I duck under the slash and vault behind the fallen log!' },
        ],
        aftermath: [
            {
                is_user: false,
                mes: `A brigand blocks the path!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Ashwood Brigand","size":"weak"}]} --><!-- RPG_ENV {"objects":["Fallen log"],"bystanders":[],"factors":["Dusk shadows"]} -->`,
                extra: { momentum_fixes: [{ op: 'hp', target: 'Ashwood Brigand', value: 2 }] },
            },
            { is_user: true, mes: `[ACTION: FIGHT | Target: Ashwood Brigand]` },
            {
                is_user: false,
                mes: `Your critical strike drops him!<!-- RPG_FIGHT {"actor":"${baseOpts.pcName}","target":"Ashwood Brigand","verdict":"critical","changes":[{"target":"Ashwood Brigand","hp":-2}]} -->`,
            },
        ],
    };
    const sampleChat = chats[mode] ?? chats.story;
    const { state } = replayChat(sampleChat, baseOpts);
    const lastMsg = sampleChat[sampleChat.length - 1];
    return buildStatePrompt(state, {
        ...promptOptions,
        playerMessage: lastMsg?.is_user ? lastMsg.mes : '',
    });
}

export function fxStateFromEngine(state) {
    const combat = state.combat;
    const outcome = combat || state.gameOver ? null : (state.aftermath?.outcome ?? null);
    return {
        inCombat: Boolean(combat),
        isDefense: combat?.phase === 'defense',
        isResult: ['victory', 'escape', 'truce', 'surrender'].includes(outcome),
        outcome,
        isGameOver: state.gameOver,
        battleClass: combat?.cls ?? state.aftermath?.cls ?? null,
    };
}
