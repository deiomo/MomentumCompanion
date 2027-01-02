// Pure data + HTML/text builders for the Master Control Panel (Code ↔ AI ownership switches)
// and Extension Prompt Editor (section overrides + live [MOMENTUM ENGINE] preview).
// No SillyTavern or DOM imports so it can be unit-tested directly in Node.

import { trackingPlan } from '../trackers/coverage.js';
import { combatSummary, scopeLabel } from './quickStart.js';
import { ENCOUNTER_METHODS, encounterMethod } from '../engine/encounters.js';
import { activeChatProfile, CHAT_PROFILES, chatRules, chatProfile, HYBRID_COMBAT_DEFAULTS, PURE_AI_DEFAULTS } from '../engine/interpretation.js';
import { PROMPT_SECTION_DEFS, normalizePromptOverrides } from '../engine/prompt.js';

function escapeHtml(text) {
    return String(text ?? '').replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
    );
}

export const PROMPT_PREVIEW_MODES = [
    { value: 'live', label: 'Live (Current Chat State)' },
    { value: 'story', label: 'Sample · Story Mode' },
    { value: 'combat_action', label: 'Sample · Combat (Player Action & Enemy Turn)' },
    { value: 'combat_defense', label: 'Sample · Combat (Defense Phase)' },
    { value: 'aftermath', label: 'Sample · Post-Battle Aftermath' },
];

const engineFixes = rules => Object.entries(rules).map(([key, value]) => ({ setting: 'engine.' + key, value }));

export const CONTROL_PRESETS = [
    {
        id: 'hybrid_light',
        label: '🤝 Hybrid (AI judgement for combat rules) · Recommended',
        description: 'AI-led chat with preview. The GM interprets actions and items, chooses traits and status combinations, and judges repeated tactics. Companion handles turn order, inventory, Momentum, rolls, HP, status and combo calculations, and progression.',
        fixes: [
            { setting: 'enabled', value: true },
            ...engineFixes(HYBRID_COMBAT_DEFAULTS),
            { setting: 'engine.encounters.mode', value: 'normal' },
        ],
    },
    {
        id: 'full_code',
        label: '⚡ Full Code Engine',
        description: 'Restores the Code-led chatbar profile and Conservative recovery. Code enforces HP, rolls, gear caps, tactical habits, enemy adaptation, status combos, and random encounter rolls.',
        fixes: [
            { setting: 'enabled', value: true },
            { setting: 'engine.enabled', value: true },
            { setting: 'engine.contextualCombat', value: false },
            { setting: 'engine.aiOutcomes', value: false },
            { setting: 'engine.codeGearScaling', value: true },
            { setting: 'engine.forgiving', value: true },
            { setting: 'engine.encounters.mode', value: 'normal' },
            { setting: 'engine.ambushes', value: true },
            { setting: 'engine.enemyTraits', value: true },
            ...engineFixes(chatProfile('code')),
            { setting: 'engine.codeAutoStatuses', value: true },
            { setting: 'engine.codeStatusCombos', value: false },
            { setting: 'engine.deltaScene', value: true },
            { setting: 'engine.trimRules', value: true },
        ],
    },
    {
        id: 'pure_ai',
        label: '✍ Pure AI + HUD',
        description: 'The AI sees exact stats and sets damage, healing, Resolve, Momentum gains and status effects. Companion tracks gear, items, turns, skill costs, durations, random encounter rolls, and rewards. Missing results require a retry.',
        fixes: [{ setting: 'enabled', value: true }, ...engineFixes(PURE_AI_DEFAULTS),
            { setting: 'engine.encounters.mode', value: 'normal' }],
    },
    {
        id: 'freeform',
        label: 'Prose only · HUD off',
        description: 'Turns off the deterministic combat engine & HUD so the story AI runs combat, encounters, and stats entirely in prose.',
        fixes: [{ setting: 'engine.enabled', value: false }],
    },
];

const chatFields = [
    {
        key: 'chatAction', title: 'Freeform actions',
        detail: 'How should the engine interpret a move you type yourself?',
        example: 'I shove the guard backward to throw him off balance.',
        help: {
            code: 'Match familiar wording to a combat action. Use direct instructions for the most predictable results.',
            hybrid: 'Handle clear moves directly. Ask the AI to interpret an unclear action, such as a shove that could be an attack or a distraction.',
            ai: 'Ask the AI to interpret ordinary typed actions from the conversation. HUD commands still go directly to the engine.',
        },
    },
    {
        key: 'chatTarget', title: 'Target selection',
        detail: 'Explicit targets stay locked. Choose how to handle indirect references or a missing name.',
        example: 'I shoot the one reaching for his weapon.',
        help: {
            code: 'Use names and recognized descriptions. An untargeted strike can fall back to the first available enemy.',
            hybrid: 'Use a clear match. If several enemies could fit, ask the AI to identify the intended target.',
            ai: 'Let the AI use recent dialogue and events to resolve references such as “him” or “the one reaching for his weapon.”',
        },
    },
    {
        key: 'chatItem', title: 'Consumable use',
        detail: 'Every mode checks stock and target. Support items help allies. Offensive items hit one foe or, for area items, all enemies. Each attack uses one item, one action and zero Momentum. Hybrid also lets you describe how to use an ordinary carried object and lets the GM judge its effect.',
        example: 'I give the medic a healing potion.',
        help: {
            code: 'Use a unique inventory match. Name the exact item if several potions fit.',
            hybrid: 'Handle a clear match directly. Let the AI resolve ambiguity among eligible items.',
            ai: 'Require the AI to identify the carried item and recipient before the engine spends a charge.',
        },
    },
    {
        key: 'chatSkill', title: 'Skill interpretation',
        detail: 'Choose how typed abilities get their tier and effect. Momentum costs and level requirements always apply.',
        example: 'I channel lightning into a spear and hurl it at the dragon.',
        help: {
            code: 'Estimate the tier and effect from recognized wording.',
            hybrid: 'Handle direct spells and techniques immediately. Ask the AI to interpret unusual tricks in context.',
            ai: 'Let the AI choose a legal tier and effect. Quick costs 25 Momentum, Strong costs 50 and Ultimate costs 100 at level 3 or higher.',
        },
    },
    {
        key: 'chatEnvironment', title: 'Environmental actions',
        detail: 'Choose how scenery and improvised objects can affect a turn.',
        example: 'I shoot the chandelier chain to drop it on the guards.',
        help: {
            code: 'Look for a matching object in the recorded battlefield.',
            hybrid: 'Use recorded objects directly. Ask the AI about improvised interactions when no object matches.',
            ai: 'Let the AI judge the interaction in context, even when the battlefield already lists the object.',
        },
    },
    {
        key: 'chatRecovery', title: 'Missing player action',
        detail: 'Choose what happens if the AI narrates a typed move but omits the matching game event. An unresolved decision leaves your turn open.',
        example: 'I strike the nearest guard. The reply describes the hit but omits the attack event.',
        help: {
            conservative: 'Allow recovery of clear moves when enough information is available and recovery is enabled.',
            strict: 'Require a matching player event before resolving the typed action. A narrated hit alone cannot spend the turn.',
        },
    },
];

const profileHelp = {
    code: 'Use recognized patterns for typed actions, targets, items, skills and scenery. The engine penalizes repeated defenses and adapts enemies to repeated attacks.',
    hybrid: 'Handle straightforward moves in code. Ask the AI about uncertain moves and all environmental interactions. The engine still handles repetition and enemy adaptation.',
    ai: 'Let the AI interpret typed moves, judge repeated defenses and adapt enemies. Your core combat setting determines who calculates the outcome. Companion tracks inventory, costs and turns.',
};

function chatRows(eng, engineOn) {
    const current = chatRules(eng);
    const modeNow = engineOn ? activeChatProfile(eng) : undefined;
    const group = 'Chatbar interpretation';
    const profileChoices = Object.entries(CHAT_PROFILES).map(([mode, label]) => ({
        label, mode, help: eng.aiOutcomes && engineOn
            ? ({ code: 'Recognize direct commands in code.', hybrid: 'Use code for clear commands and ask the GM about uncertain intent.',
                ai: 'Ask the GM to interpret ordinary typed actions.' })[mode] + ' Pure AI still calculates outcomes and judges repetition.'
            : profileHelp[mode], active: modeNow === mode,
        fixes: [{ setting: 'enabled', value: true }, ...engineFixes({ enabled: true, ...chatProfile(mode) })],
    }));
    const profile = profileChoices.find(choice => choice.active);
    return [{
        id: 'chatProfile', group, title: 'Chatbar profile', choices: profileChoices,
        owner: engineOn ? (profile?.mode ?? 'hybrid') : 'off', badge: profile?.label ?? (engineOn ? 'Custom' : 'Engine off'),
        detail: (engineOn && !profile ? 'Custom means your chatbar, defense or adaptation settings differ from the three profiles. ' : '') +
            (eng.aiOutcomes && engineOn
                ? 'The chatbar profile interprets typed commands. Pure AI always requires explicit outcomes.'
                : 'A chatbar profile enables the engine, sets the six rules below and assigns defense penalties and enemy adaptation. Each starts with Conservative recovery. Your preview and gear settings stay as saved.'),
    }, ...chatFields.map(({ key, title, detail, example, help }) => {
        const choices = key === 'chatRecovery' ? { conservative: 'Conservative', strict: 'Strict' } : { ...CHAT_PROFILES, hybrid: 'Code + AI' };
        return {
            id: key, group, title, detail, example, dimmed: !engineOn, badge: engineOn ? choices[current[key]] : 'Engine off',
            owner: !engineOn ? 'off' : key === 'chatRecovery' ? 'code' : current[key],
            choices: Object.entries(choices).map(([value, label]) => ({
                label, help: help[value], active: current[key] === value, fixes: [{ setting: 'engine.' + key, value }],
            })),
        };
    }), {
        id: 'showChatPreview', group, title: 'Preview before sending', owner: engineOn ? 'code' : 'off',
        badge: !engineOn ? 'Engine off' : eng.showChatPreview ? 'On' : 'Off', dimmed: !engineOn,
        detail: 'Check how Momentum reads your message as you type. The preview runs locally without sending an AI request or spending your turn.',
        choices: [true, false].map(value => ({
            label: value ? 'On' : 'Off',
            help: value
                ? 'Check the predicted action, target, item count or Momentum cost. If the AI must decide, the preview flags it before you send.'
                : 'Hide the preview. Your typed actions still follow the same interpretation rules.',
            active: Boolean(eng.showChatPreview) === value,
            fixes: [{ setting: 'engine.showChatPreview', value }],
        })),
    }];
}

/**
 * Builds the modular ownership matrix showing what is currently handled by deterministic Code vs the AI,
 * along with 1-click switch actions for each subsystem.
 */
export function buildOwnershipRows({ settings = {}, prompts = null } = {}) {
    const extOn = settings?.enabled !== false;
    const eng = { ...HYBRID_COMBAT_DEFAULTS, ...settings?.engine };
    const engineOn = Boolean(extOn && eng.enabled !== false);
    const pure = engineOn && eng.aiOutcomes;
    const enc = eng.encounters ?? {};
    const encMode = enc.mode ?? 'normal';
    const worldOn = Boolean(extOn && settings?.world?.enabled);
    const choicePrompt = prompts?.find(p => p?.identifier === 'momentum-choices');
    const choicesOn = engineOn ? eng.storyChoices !== false && choicePrompt?.enabled !== false : Boolean(choicePrompt?.enabled);
    const { inline } = trackingPlan({ ...settings, enabled: extOn, engine: eng }, prompts ?? []);

    const codeGear = eng.codeGearScaling !== false;
    const forgiving = eng.forgiving !== false;
    const ambushes = eng.ambushes !== false;
    const method = encounterMethod(enc.method);
    const openings = {
        mixed: ambushes
            ? 'About 90% appear on the field for 2–4 turns and 10% start as sudden ambushes.'
            : 'With automatic ambushes off, each rolled encounter appears on the field for 2–4 turns.',
        field: 'All rolled encounters appear on the field for 2–4 turns.',
        classic: ambushes
            ? 'All rolled encounters start immediately. Enemies get a surprise round about 10% of the time.'
            : 'All rolled encounters start immediately without a surprise round.',
    };
    const enemyTraits = eng.enemyTraits !== false;
    const codeDef = eng.codeDefenseHabits !== false;
    const codeAdapt = eng.codeEnemyAdapt !== false;
    const codeStatuses = eng.codeAutoStatuses !== false;
    // Explicit settings predating the combo switch retain their original mode.
    const hybridStatuses = !codeStatuses && (settings.engine?.codeStatusCombos ?? (settings.engine?.codeAutoStatuses == null));
    const deltaScene = eng.deltaScene !== false;
    const trimRules = eng.trimRules !== false;
    const sceneSources = [
        engineOn && 'RPG_SCENE tags',
        worldOn && (Number(settings.world.frequency) === 0 ? 'manual tracker updates' : 'background updates'),
        inline.scene && (settings.world?.readSheets === false ? 'an inline sheet for prose only' : 'an inline scene sheet'),
    ].filter(Boolean);

    const rows = [
        {
            id: 'core_engine',
            group: 'Core Combat & Math',
            title: 'Core Combat Engine (HP, Rolls, Momentum & Levels)',
            owner: engineOn && !pure ? 'hybrid' : 'ai',
            badge: !engineOn ? 'PROSE ONLY' : pure ? 'PURE AI + HUD' : eng.contextualCombat ? 'HYBRID' : 'CODE + AI VERDICTS',
            dimmed: false,
            detail: pure
                ? 'The AI sees exact HP, Resolve, Momentum, equipment and conditions. It calculates combat outcomes and reports changes in chat. Companion updates the HUD, enforces turns, spends items and skill costs, counts down statuses and awards progression.'
                : engineOn
                ? 'Companion keeps turn order, inventory counts, Momentum, dice, HP, status calculations, XP and levels. Choose who interprets tactics and item uses. You can customize the individual controls below.'
                : 'The AI narrates combat and keeps track of outcomes without the battle HUD.',
            choices: [
                {
                    label: 'Hybrid · AI GM + HUD',
                    help: 'Use AI-led chat. The GM interprets custom moves, props, enemy traits, adaptations, repeated defenses and status setups. The engine validates the result. Keeps your encounter and preview preferences.',
                    active: engineOn && !pure && eng.contextualCombat,
                    fixes: [
                        { setting: 'enabled', value: true },
                        ...engineFixes({ enabled: true, contextualCombat: true, aiOutcomes: false, ...chatProfile('ai'),
                            enemyTraits: false, codeAutoStatuses: false, codeStatusCombos: true, codeGearScaling: false }),
                    ],
                },
                {
                    label: 'Code Engine + HUD',
                    help: 'Use Code-led chat, registered item effects, gear limits, automatic traits, combos, adaptation and defense penalties. The AI supplies action verdicts.',
                    active: engineOn && !pure && !eng.contextualCombat,
                    fixes: [
                        { setting: 'enabled', value: true },
                        ...engineFixes({ enabled: true, contextualCombat: false, aiOutcomes: false, ...chatProfile('code'),
                            enemyTraits: true, codeAutoStatuses: true, codeStatusCombos: false, codeGearScaling: true }),
                    ],
                },
                {
                    label: 'Pure AI + HUD',
                    help: 'The GM sets exact combat results with class-based difficulty. Keep HUD commands, chatbar, party, gear and inventory. Incomplete results may require a retry. Keeps encounter and preview preferences.',
                    active: pure,
                    fixes: [{ setting: 'enabled', value: true }, ...engineFixes({
                        ...PURE_AI_DEFAULTS, showChatPreview: eng.showChatPreview, ambushes: eng.ambushes,
                    })],
                },
                {
                    label: 'Prose only · HUD off',
                    help: 'The AI manages fights and progression through narration. Consistency depends on what the model remembers. Separate world trackers can stay enabled.',
                    active: !engineOn,
                    fixes: [{ setting: 'engine.enabled', value: false }],
                },
            ],
        },
        ...chatRows(eng, engineOn),
        {
            id: 'character_stats',
            group: 'Core Combat & Math',
            title: 'Character Stats & AI Build Cues (STR / VIT / DEF / SPD)',
            owner: !engineOn ? 'off' : eng.characterStats !== false ? 'hybrid' : 'code',
            badge: !engineOn ? 'ENGINE OFF' : eng.characterStats !== false ? 'ON (STATS + CUES)' : 'OFF (LV ONLY)',
            dimmed: !engineOn,
            detail:
                eng.characterStats !== false
                    ? 'Party members start balanced at 2/2/2/2 (+1 each per level) and can specialize between battles in Party & Inventory or via /momentum stats. Specialized or dumped stats adjust attack, Max HP, innate mitigation, dodge Momentum, flee rolls, ambush risk, and send qualitative build cues to the AI.'
                    : 'Attack power and Max HP scale strictly from character LV and equipped gear without stat allocation or AI build cues.',
            choices: [
                {
                    label: 'On (Stats + AI Build Cues)',
                    help: 'Enable STR, VIT, DEF, and SPD allocation in Party and Inventory (balanced by default, +1 each on level-up) plus qualitative AI build cues for specialized or dumped attributes.',
                    active: eng.characterStats !== false,
                    fixes: [{ setting: 'engine.characterStats', value: true }],
                },
                {
                    label: 'Off (Classic Level-Only)',
                    help: 'Hide the STATS card and compute base attack and Max HP purely from character LV and equipped gear.',
                    active: eng.characterStats === false,
                    fixes: [{ setting: 'engine.characterStats', value: false }],
                },
            ],
        },
        {
            id: 'gear_scaling',
            group: 'Core Combat & Math',
            title: 'Weapon, Armor & Consumable Stat Locking',
            owner: !engineOn ? 'ai' : codeGear ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : codeGear ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: codeGear
                ? 'Equipment and consumables follow progression limits.'
                : 'The AI sets equipment and consumable values without level-based caps.',
            choices: [
                {
                    label: 'Code (Class & LV Locked)',
                    help: 'Limit attack, defense, effect chances and healing according to item class, tier and party level.',
                    active: codeGear,
                    fixes: [{ setting: 'engine.codeGearScaling', value: true }],
                },
                {
                    label: 'AI (Uncapped Tag Stats)',
                    help: 'Use the values the AI assigns. A legendary sword can deliver its full power even early in the campaign.',
                    active: !codeGear,
                    fixes: [{ setting: 'engine.codeGearScaling', value: false }],
                },
            ],
        },
        {
            id: 'tag_recovery',
            group: 'Core Combat & Math',
            title: 'Missing-Tag & Opening-Strike Recovery',
            owner: !engineOn ? 'ai' : forgiving ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : forgiving ? 'CODE' : 'AI STRICT',
            dimmed: !engineOn,
            detail: forgiving
                ? 'The engine can recover clear events from narration when the AI leaves out game instructions.'
                : 'The AI must register supported events for the engine to process them.',
            choices: [
                {
                    label: 'Code (Auto-Recover)',
                    help: 'Recover a fight, opening strike, new recruit or consumable use from clear evidence. In Hybrid, a missing enemy move leaves ENEMY TURN open. Full Code can generate a fallback attack.',
                    active: forgiving,
                    fixes: [{ setting: 'engine.forgiving', value: true }],
                },
                {
                    label: 'AI (Strict Tags Only)',
                    help: 'Require explicit game events. If the AI only describes a recruit joining, the party roster may stay unchanged.',
                    active: !forgiving,
                    fixes: [{ setting: 'engine.forgiving', value: false }],
                },
            ],
        },
        {
            id: 'random_encounters',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Random Encounters & Field Pacing',
            owner: !engineOn || encMode === 'off' ? 'ai' : 'code',
            badge: !engineOn ? 'AI (ENGINE OFF)' : encMode === 'off' ? 'AI ONLY' : 'CODE',
            dimmed: !engineOn,
            detail: encMode === 'off'
                ? 'Random rolls are off. The story AI can still start battles.'
                : `Code rolls encounter timing and cooldowns. ${openings[method]} Change this under Random Encounters → Encounter Method.`,
            choices: [
                {
                    label: `Code (${ENCOUNTER_METHODS[method]})`,
                    help: 'Roll for encounters using frequency, scene and cooldown settings. Mixed normally gives 90% sightings and 10% ambushes. On-Field Only gives 2–4 turns to engage or avoid enemies. Classic Sudden Only skips the sighting.',
                    active: encMode !== 'off',
                    fixes: encMode === 'off' ? [{ setting: 'engine.encounters.mode', value: 'normal' }] : [],
                },
                {
                    label: 'AI Only (No Rolls)',
                    help: 'Stop random rolls. The story AI can still start fights in any mode. A chat can override the global frequency and method.',
                    active: encMode === 'off',
                    fixes: [{ setting: 'engine.encounters.mode', value: 'off' }],
                },
            ],
        },
        {
            id: 'enemy_ambushes',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Enemy Surprise Ambushes',
            owner: !engineOn ? 'ai' : ambushes ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : ambushes ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: ambushes
                ? method === 'field'
                    ? 'On-Field Only skips random ambushes. Story enemies can still ambush the party.'
                    : 'Code rolls surprise ambush rounds on random encounters and auto-queues opening enemy attacks if omitted.'
                : 'Code never rolls random ambushes; ambushes occur only when the AI explicitly tags "ambush":true in story fights.',
            choices: [
                {
                    label: 'Code + AI',
                    help: 'Give enemies a 10% chance to attack first on Mixed and Classic rolls. You defend before taking a normal turn. On-Field Only skips this roll.',
                    active: ambushes,
                    fixes: [{ setting: 'engine.ambushes', value: true }],
                },
                {
                    label: 'AI Explicit Only',
                    help: 'Disable automatic surprise rounds. Mixed gives sightings, while Classic still starts battles immediately. Story ambushes remain possible.',
                    active: !ambushes,
                    fixes: [{ setting: 'engine.ambushes', value: false }],
                },
            ],
        },
        {
            id: 'enemy_traits',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Enemy Spawn Traits (Armored / Cleave)',
            owner: !engineOn ? 'ai' : enemyTraits ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : enemyTraits ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: enemyTraits
                ? 'Eligible enemies roll separately for Armored and Cleave.'
                : eng.contextualCombat ? 'The GM assigns Armored and Cleave explicitly. Names and size alone grant neither trait.'
                    : 'Enemy descriptions and explicit traits can still grant abilities without random rolls.',
            choices: [
                {
                    label: 'Code (Auto-Roll)',
                    help: 'Roll 30% for each eligible trait. Armored starts with Guarded, which halves incoming damage until broken or expired. Cleave can threaten the whole party. One enemy can have both.',
                    active: enemyTraits,
                    fixes: [{ setting: 'engine.enemyTraits', value: true }],
                },
                {
                    label: 'AI (No Rolls)',
                    help: 'Skip both random rolls. In Hybrid the AI must assign each trait explicitly. The structured engine also uses names and size.',
                    active: !enemyTraits,
                    fixes: [{ setting: 'engine.enemyTraits', value: false }],
                },
            ],
        },
        {
            id: 'defense_habits',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Repetitive Defense Penalty',
            owner: !engineOn ? 'ai' : codeDef ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : codeDef ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: codeDef
                ? 'A confirmed repeat among this character’s last three defenses drops one tier. Effective held protection is exempt.'
                : 'The AI decides whether a predictable defense deserves a worse outcome.',
            choices: [
                {
                    label: 'Code (Auto-Downgrade)',
                    help: 'Drop Counter to Clean, Clean to Glancing, or Glancing to Full Hit. Full Hit stays there. Holding effective cover can remain safe until enemies flank you.',
                    active: codeDef,
                    fixes: [{ setting: 'engine.codeDefenseHabits', value: true }],
                },
                {
                    label: 'AI (Verdict Only)',
                    help: 'Use the AI’s verdict without an extra downgrade. The AI can weigh enemy intelligence, timing and positioning. Both modes withhold the +5 variety bonus on confirmed repeats.',
                    active: !codeDef,
                    fixes: [{ setting: 'engine.codeDefenseHabits', value: false }],
                },
            ],
        },
        {
            id: 'defense_evasion_roll',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Defense Evasion Roll (1d10 vs DC 5)',
            owner: !engineOn || pure ? 'ai' : eng.defenseEvasionRoll !== false ? 'code' : 'ai',
            badge: !engineOn ? 'ENGINE OFF' : pure ? 'AI (PURE AI)' : eng.defenseEvasionRoll !== false ? 'ON (1d10)' : 'OFF (NARRATIVE)',
            dimmed: !engineOn || pure,
            detail:
                eng.defenseEvasionRoll !== false && !pure
                    ? 'Pre-rolls a transparent 1d10 evasion check (SPD, enemy LV, buffs, debuffs) before narration. Intact Cover auto-passes, GUARD blocks full hits & glancing statuses, and creative moves can salvage a narrow slip.'
                    : 'Pure narrative dodging: the AI’s defense verdict stands without an evasion dice roll.',
            choices: [
                {
                    label: 'On (1d10 Evasion Roll)',
                    help: 'Makes even normal enemies genuinely dangerous. Rolls 1d10 + SPD/LV/buff/debuff modifiers vs DC 5 before the AI writes, and prints the roll in the combat log. Intact Cover auto-passes and GUARD skips the gamble while blocking glancing statuses.',
                    active: eng.defenseEvasionRoll !== false && !pure,
                    fixes: [{ setting: 'engine.defenseEvasionRoll', value: true }],
                },
                {
                    label: 'Off (Narrative Verdict Only)',
                    help: 'Disables the 1d10 evasion check so defense verdicts depend solely on the AI’s physical judgement (and repetition rules).',
                    active: eng.defenseEvasionRoll === false || pure,
                    fixes: [{ setting: 'engine.defenseEvasionRoll', value: false }],
                },
            ],
        },
        {
            id: 'enemy_adapt',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Enemy Adaptation (SKILL Stances & Basic-Attack Reads)',
            owner: !engineOn ? 'ai' : codeAdapt ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : codeAdapt ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: codeAdapt
                ? 'Enemies can learn repeated skills and anticipate basic melee or ranged attacks.'
                : 'The AI decides when an enemy learns your tactics and how it responds.',
            choices: [
                {
                    label: 'Code (Auto-Adapt)',
                    help: 'After two matching solo skill hits, smart enemies can adapt. Matching skills then deal 30% less damage, apply at most one turn of status and lose the creative bonus. Change skill approach to break the stance. Repeated basic attacks can trigger dodges or guards.',
                    active: codeAdapt,
                    fixes: [{ setting: 'engine.codeEnemyAdapt', value: true }],
                },
                {
                    label: 'AI (Prose & Verdicts)',
                    help: 'Skip automatic stances and dodge or guard rolls. The AI can still counter predictable attacks through narration and hit verdicts.',
                    active: !codeAdapt,
                    fixes: [{ setting: 'engine.codeEnemyAdapt', value: false }],
                },
            ],
        },
        {
            id: 'auto_statuses',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Status Infliction & Tactical Combo Procs',
            owner: !engineOn ? 'ai' : codeStatuses ? 'code' : hybridStatuses ? 'hybrid' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : codeStatuses ? 'CODE' : hybridStatuses ? 'HYBRID' : 'AI',
            dimmed: !engineOn,
            detail: codeStatuses
                ? 'The engine recognizes supported effects and triggers combinations automatically.'
                : hybridStatuses
                  ? 'The GM sees what a condition means in the scene. Companion calculates damage, duration, stacking, wards and supported combos.'
                  : 'The AI must register effects explicitly. Equipment effects still apply.',
            choices: [
                {
                    label: 'Code (Auto-Infer & Combos)',
                    help: 'Infer effects from attack names, skills and battlefield objects. For example, shocking a Chilled target can trigger Conductive Shock.',
                    active: codeStatuses,
                    fixes: engineFixes({ codeAutoStatuses: true, codeStatusCombos: false }),
                },
                {
                    label: 'Hybrid (AI Effects & Code Combos)',
                    help: 'The GM chooses the intended effect. Companion checks defenses and resolves combinations such as shock on a Chilled target. An ordinary attack name alone adds no debuff.',
                    active: hybridStatuses,
                    fixes: engineFixes({ codeAutoStatuses: false, codeStatusCombos: true }),
                },
                {
                    label: 'AI (Explicit Tags Only)',
                    help: 'Skip automatic combinations and name-based effects. The AI must attach hit effects to an attack so a successful defense can prevent them. Independent effects can be applied separately.',
                    active: !codeStatuses && !hybridStatuses,
                    fixes: engineFixes({ codeAutoStatuses: false, codeStatusCombos: false }),
                },
            ],
        },
        {
            id: 'scene_tracking',
            group: 'World, Scene & Prompt Delivery',
            title: 'Scene State (Location, Clock Time, Zone, Activity, Captive)',
            owner: !engineOn ? 'off' : inline.scene ? 'hybrid' : 'code',
            badge: !engineOn ? 'Engine off' : inline.scene ? 'TAGS + SHEET' : 'CODE + TAGS',
            dimmed: !engineOn,
            detail: sceneSources.length ? 'Current scene sources include ' + sceneSources.join(' and ') + '.'
                : 'The story AI follows the scene from chat history.',
            choices: [
                {
                    label: 'Code (RPG_SCENE Deltas)',
                    help: 'Use changes in location, time, danger, activity and captivity to pace encounters. With rule trimming on, skip the full scene sheet. Conversations drop rolls to 10% by default (configurable in Random Encounters).',
                    active: deltaScene,
                    fixes: [{ setting: 'engine.deltaScene', value: true }],
                },
                {
                    label: 'Include Scene Sheet',
                    help: 'Keep the preset’s enabled scene sheet alongside RPG_SCENE tags. With rule trimming on, background tracking replaces inline sheets. The Read inline sheets switch controls whether Companion uses them.',
                    active: !deltaScene,
                    fixes: [{ setting: 'engine.deltaScene', value: false }],
                },
            ],
        },
        {
            id: 'world_trackers',
            group: 'World, Scene & Prompt Delivery',
            title: 'World Trackers & Codex (NPCs, Places, A-Life News)',
            owner: worldOn ? 'code' : 'ai',
            badge: worldOn ? 'CODE + TRACKER AI' : 'STORY AI',
            dimmed: false,
            detail: worldOn
                ? 'A background AI updates the Codex and supplies relevant memories to the story AI.'
                : 'Background tracking is off. The story AI relies on chat history and enabled tracking sheets.',
            choices: [
                {
                    label: 'Code + Tracker Profile',
                    help: 'Extract people, places, relationships and world news. When a recruit reveals a name, the Codex can link the new name to an existing identity and preserve its history.',
                    active: worldOn,
                    fixes: [
                        { setting: 'enabled', value: true },
                        { setting: 'world.enabled', value: true },
                    ],
                },
                {
                    label: 'Story AI Only (Off)',
                    help: 'Stop background extraction. The story model uses information still in context, so older details may be harder to recall.',
                    active: !worldOn,
                    fixes: [{ setting: 'world.enabled', value: false }],
                },
            ],
        },
        {
            id: 'story_choices',
            group: 'World, Scene & Prompt Delivery',
            title: 'CYOA Story Choice Menu (1–5)',
            owner: !choicesOn ? 'off' : engineOn ? 'hybrid' : 'ai',
            badge: !choicesOn ? 'OFF (OPEN PROSE)' : engineOn ? 'ON (AI + HUD)' : 'ON (PROSE ONLY)',
            dimmed: false,
            detail: choicesOn
                ? 'The AI offers five suggestions after story replies. You can always type your own action.'
                : 'Story replies end without a numbered menu.',
            choices: [
                {
                    label: engineOn ? 'On (5 Choices + HUD)' : 'On (5 Choices)',
                    help: engineOn
                        ? 'Choose a HUD button or type its number to use the full suggested action. You can also write your own.'
                        : 'The preset can offer five choices in prose. Type your choice or your own action.',
                    active: choicesOn,
                    fixes: [{ setting: 'engine.storyChoices', value: true, prompts: { 'momentum-choices': true } }],
                },
                {
                    label: 'Off (Open Prose)',
                    help: 'Let the AI finish with prose or dialogue and write your next move freely.',
                    active: !choicesOn,
                    fixes: [{ setting: 'engine.storyChoices', value: false, prompts: { 'momentum-choices': false } }],
                },
            ],
        },
        {
            id: 'phase_trimming',
            group: 'World, Scene & Prompt Delivery',
            title: 'Phase-Gated Preset Rule Trimming',
            owner: !engineOn ? 'off' : trimRules ? 'code' : 'off',
            badge: !engineOn ? 'OFF (ENGINE OFF)' : trimRules ? 'CODE' : 'OFF (FULL PRESET)',
            dimmed: !engineOn,
            detail: trimRules
                ? 'Send the preset instructions relevant to the current phase to save context space.'
                : 'Keep all enabled preset rules available on each generation.',
            choices: [
                {
                    label: 'Code (Phase-Trimmed)',
                    help: 'Leave out supported combat-only rules while exploring and unrelated story rules during battle. The preset itself stays intact.',
                    active: trimRules,
                    fixes: [{ setting: 'engine.trimRules', value: true }],
                },
                {
                    label: 'Off (Send All Rules)',
                    help: 'Send all enabled rule blocks in both phases. This uses more context and can help when a custom rule applies across phases.',
                    active: !trimRules,
                    fixes: [{ setting: 'engine.trimRules', value: false }],
                },
            ],
        },
    ];
    if (pure) {
        for (const row of rows) {
            if (!['auto_statuses', 'defense_habits', 'enemy_adapt', 'tag_recovery'].includes(row.id)) continue;
            row.badge = 'PURE AI';
            row.owner = 'ai';
            row.detail = 'Pure AI requires explicit GM results. Switch the core to Hybrid or Code to customize this rule.';
            row.choices = [];
        }
    }
    return rows;
}

export function renderControlPanelHtml({ settings = {}, prompts = null } = {}) {
    const rows = buildOwnershipRows({ settings, prompts });
    const codeCount = rows.filter((r) => r.owner === 'code' || r.owner === 'hybrid').length;
    const aiCount = rows.filter((r) => r.owner === 'ai').length;
    const offCount = rows.filter((r) => r.owner === 'off').length;

    const groups = [];
    const byGroup = new Map();
    rows.forEach((row, idx) => {
        if (!byGroup.has(row.group)) {
            byGroup.set(row.group, []);
            groups.push(row.group);
        }
        byGroup.get(row.group).push({ row, idx });
    });

    const presetsHtml = CONTROL_PRESETS.map(
        (preset, pIdx) => `
        <button type="button" class="menu_button momentum-cp-preset" data-preset="${pIdx}" title="${escapeHtml(preset.description)}">
            ${escapeHtml(preset.label)}
        </button>`,
    ).join('');

    const groupsHtml = groups
        .map((groupName) => {
            const entries = byGroup.get(groupName) ?? [];
            const itemsHtml = entries
                .map(({ row, idx }) => {
                    const buttonsHtml = row.choices
                        .map(
                            (ch, cIdx) =>
                                `<button type="button" class="menu_button momentum-check-fix momentum-cp-choice${ch.active ? ' is-active' : ''}" data-cp-row="${idx}" data-cp-choice="${cIdx}" aria-pressed="${ch.active ? 'true' : 'false'}">${ch.active ? '✓ ' : ''}${escapeHtml(ch.label)}</button>`,
                        )
                        .join('');
                    return `
                    <li class="momentum-cp-row${row.dimmed ? ' is-dimmed' : ''}" data-owner="${escapeHtml(row.owner)}">
                        <div class="momentum-cp-row-top">
                            <span class="momentum-cp-title">${escapeHtml(row.title)}</span>
                            <span class="momentum-cp-badge is-${escapeHtml(row.owner)}">${escapeHtml(row.badge)}</span>
                        </div>
                        <div class="momentum-cp-detail">${escapeHtml(row.detail)}</div>
                        ${row.choices.some(ch => ch.fixes?.some(f => f.prompts)) ? '<small class="momentum-scope">' + scopeLabel(row.choices.flatMap(ch => ch.fixes)) + '</small>' : ''}
                        ${row.choices.length ? `<details class="momentum-cp-help" data-control="${escapeHtml(row.id)}">
                            <summary>Compare options${row.example ? ' with an example' : ''}</summary>
                            ${row.example ? `<p><em>“${escapeHtml(row.example)}”</em></p>` : ''}
                            <dl>${row.choices.map(ch =>
                                `<dt>${escapeHtml(ch.label)}</dt><dd>${escapeHtml(ch.help)}</dd>`
                            ).join('')}</dl>
                        </details>
                        <div class="momentum-check-fixes">${buttonsHtml}</div>` : ''}
                    </li>`;
                })
                .join('');
            return `
            <div class="momentum-check-section momentum-cp-group">
                <div class="momentum-check-section-head">${escapeHtml(groupName)}</div>
                <ul class="momentum-cp-list">${itemsHtml}</ul>
            </div>`;
        })
        .join('');

    return `
        <div class="momentum-cp">
            <strong class="momentum-mode-summary">${escapeHtml(combatSummary(settings))}</strong>
            <p class="momentum-guide-intro">
                <b>All chats.</b> Preview a quick preset before applying it. Individual controls apply immediately.
                <b>Code</b> applies fixed rules. <b>Hybrid</b> combines those rules with AI judgement.
                <b>AI</b> lets the model decide from the story. You can mix settings.
                Hybrid combat selects AI-led chat. Full Code selects Code-led chat.
                Pure AI keeps the HUD and lets the GM calculate results. Prose only turns the HUD off. AI-led chat controls how typed commands are understood.
            </p>
            <div class="momentum-cp-summary">
                <div class="momentum-cp-counts">
                    <span class="momentum-cp-pill is-code">${codeCount} Code / Hybrid</span>
                    <span class="momentum-cp-pill is-ai">${aiCount} AI-Owned</span>
                    ${offCount ? `<span class="momentum-cp-pill is-off">${offCount} Off</span>` : ''}
                </div>
                <div class="momentum-cp-presets">${presetsHtml}</div>
            </div>
            <div class="momentum-check-section">
                <div class="momentum-check-section-head">Campaign history</div>
                <p>New combat and chatbar rules apply to future turns. Earlier turns and swipes keep their saved rules. Older turns without a record keep the rules in effect before you switch.</p>
                <p>Preview how your current rules would change the party, enemies and inventory. Only confirming replaces earlier rules. Chat text and stored encounter rolls stay intact.</p>
                <button type="button" class="menu_button momentum-cp-recalculate">Preview recalculation for this chat</button>
            </div>
            ${groupsHtml}
        </div>`;
}

export function renderPromptEditorHtml({
    overrides = {},
    defaults = {},
    previewPrompt = '',
    previewMode = 'live',
    phaseLabel = 'Live Chat',
    engineActive = true,
} = {}) {
    const cleanOverrides = normalizePromptOverrides(overrides);
    const customCount = Object.keys(cleanOverrides).length;

    const modeOptionsHtml = PROMPT_PREVIEW_MODES.map(
        (m) =>
            `<option value="${escapeHtml(m.value)}"${m.value === previewMode ? ' selected' : ''}>${escapeHtml(m.label)}</option>`,
    ).join('');

    const sectionsHtml = PROMPT_SECTION_DEFS.map((def) => {
        const isCustom = Object.prototype.hasOwnProperty.call(cleanOverrides, def.key);
        const currentText = isCustom ? cleanOverrides[def.key] : (defaults[def.key] ?? '');
        const rows = def.isExtra ? 2 : Math.min(6, Math.max(3, Math.ceil((currentText.length || 120) / 110)));
        const placeholder = def.isExtra
            ? 'Optional extra instructions appended in this phase (leave blank for none)…'
            : (defaults[def.key] ?? '');
        return `
            <details class="momentum-pe-card${isCustom ? ' is-custom' : ''}" data-section-key="${escapeHtml(def.key)}"${isCustom ? ' open' : ''}>
                <summary class="momentum-pe-card-head">
                    <span class="momentum-pe-card-title">
                        <span>${escapeHtml(def.label)}</span>
                        <span class="momentum-pe-phase">${escapeHtml(def.phase)}</span>
                    </span>
                    <span class="momentum-cp-badge ${isCustom ? 'is-ai' : 'is-code'}" data-pe-status="${escapeHtml(def.key)}">${isCustom ? 'CUSTOMIZED' : def.isExtra ? 'NONE' : 'DEFAULT'}</span>
                </summary>
                <div class="momentum-pe-card-body">
                    <div class="momentum-pe-desc">${escapeHtml(def.description)}</div>
                    <textarea class="text_pole momentum-pe-input" data-pe-key="${escapeHtml(def.key)}" rows="${rows}" placeholder="${escapeHtml(placeholder)}">${escapeHtml(currentText)}</textarea>
                    <div class="momentum-pe-actions">
                        <button type="button" class="menu_button momentum-pe-save" data-pe-save="${escapeHtml(def.key)}">Save section</button>
                        <button type="button" class="menu_button momentum-pe-reset" data-pe-reset="${escapeHtml(def.key)}"${!isCustom ? ' disabled' : ''}>Reset to default</button>
                    </div>
                </div>
            </details>`;
    }).join('');

    return `
        <div class="momentum-pe">
            <p class="momentum-guide-intro">
                Inspect the exact <code>[MOMENTUM ENGINE]</code> system prompt sent to the AI and customize or add instructions per phase. Untouched sections stay automatically synced with future extension updates.
            </p>
            ${!engineActive ? '<p class="momentum-check-note">⚠ Combat engine is currently off — turn it on in <b>Master Control</b> so this prompt is injected during generation.</p>' : ''}
            <div class="momentum-check-section momentum-pe-preview-box">
                <div class="momentum-pe-preview-toolbar">
                    <div class="momentum-pe-preview-meta">
                        <span class="momentum-check-section-head">Live Prompt Preview</span>
                        <span class="momentum-pe-phase-label">${escapeHtml(phaseLabel)}</span>
                    </div>
                    <div class="momentum-pe-preview-controls">
                        <select class="text_pole momentum-pe-mode" aria-label="Preview phase">${modeOptionsHtml}</select>
                        <button type="button" class="menu_button momentum-pe-copy">Copy prompt</button>
                    </div>
                </div>
                <pre class="momentum-pe-preview-pre">${escapeHtml(previewPrompt)}</pre>
            </div>
            <div class="momentum-pe-toolbar">
                <span><b>${customCount}</b> customized section${customCount === 1 ? '' : 's'} (${PROMPT_SECTION_DEFS.length - customCount} using built-in defaults)</span>
                <div class="momentum-pe-toolbar-btns">
                    <button type="button" class="menu_button momentum-pe-save-all">Save all edits</button>
                    <button type="button" class="menu_button momentum-pe-reset-all"${customCount === 0 ? ' disabled' : ''}>Reset all to default</button>
                </div>
            </div>
            <div class="momentum-pe-list">${sectionsHtml}</div>
        </div>`;
}

export function formatControlPanelText({ settings = {}, prompts = null } = {}) {
    const rows = buildOwnershipRows({ settings, prompts });
    const overrides = normalizePromptOverrides(settings?.engine?.promptOverrides);
    const customKeys = Object.keys(overrides);
    const lines = ['Momentum Master Control — Code vs AI Ownership'];
    for (const r of rows) {
        lines.push(`- [${r.badge}] ${r.title}: ${r.detail}`);
    }
    lines.push(
        customKeys.length
            ? `Prompt overrides (${customKeys.length}): ${customKeys.join(', ')}`
            : 'Prompt overrides: none (all sections using defaults)',
    );
    return lines.join('\n');
}
