// Pure data + HTML/text builders for the Master Control Panel (Code ↔ AI ownership switches)
// and Extension Prompt Editor (section overrides + live [MOMENTUM ENGINE] preview).
// No SillyTavern or DOM imports so it can be unit-tested directly in Node.

import { chatRules, chatProfile } from '../engine/interpretation.js';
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

export const CONTROL_PRESETS = [
    {
        id: 'full_code',
        label: '⚡ Full Code Engine (Recommended)',
        description: 'Code enforces HP, rolls, gear caps, tactical habits, enemy adaptation, status combos, and on-field encounters.',
        fixes: [
            { setting: 'enabled', value: true },
            { setting: 'engine.enabled', value: true },
            { setting: 'engine.codeGearScaling', value: true },
            { setting: 'engine.forgiving', value: true },
            { setting: 'engine.encounters.mode', value: 'normal' },
            { setting: 'engine.encounters.onField', value: true },
            { setting: 'engine.ambushes', value: true },
            { setting: 'engine.enemyTraits', value: true },
            { setting: 'engine.codeDefenseHabits', value: true },
            { setting: 'engine.codeEnemyAdapt', value: true },
            { setting: 'engine.codeAutoStatuses', value: true },
            { setting: 'engine.deltaScene', value: true },
            { setting: 'engine.trimRules', value: true },
        ],
    },
    {
        id: 'hybrid_light',
        label: '🤝 AI judgment for combat rules',
        description: 'Code tracks HP, 1d6 rolls, Momentum, levels, and scene state; AI judges defense repetition, adaptation, statuses, traits, and gear stats.',
        fixes: [
            { setting: 'enabled', value: true },
            { setting: 'engine.enabled', value: true },
            { setting: 'engine.codeGearScaling', value: false },
            { setting: 'engine.forgiving', value: true },
            { setting: 'engine.ambushes', value: false },
            { setting: 'engine.enemyTraits', value: false },
            { setting: 'engine.codeDefenseHabits', value: false },
            { setting: 'engine.codeEnemyAdapt', value: false },
            { setting: 'engine.codeAutoStatuses', value: false },
            { setting: 'engine.deltaScene', value: true },
            { setting: 'engine.trimRules', value: true },
        ],
    },
    {
        id: 'pure_ai',
        label: '✍ Pure AI / Narrative Combat',
        description: 'Turns off the deterministic combat engine & HUD so the story AI runs combat, encounters, and stats entirely in prose.',
        fixes: [{ setting: 'engine.enabled', value: false }],
    },
];

const chatChoices = { code: 'Code-led', hybrid: 'Hybrid', ai: 'AI-led' };
const chatFields = [
    ['chatAction', 'Freeform actions', 'Code uses recognized actions. Hybrid asks the GM about unclear moves. AI asks for a decision on freeform turns. HUD commands always use the engine.'],
    ['chatTarget', 'Target selection', 'Code can use the first available foe for an untargeted strike. Hybrid defers uncertain choices among foes. AI interprets indirect references. Explicit targets stay locked.'],
    ['chatItem', 'Consumable use', 'Code resolves unique inventory matches. Hybrid asks about ambiguous uses. AI requires an item event. All modes validate stock and recipient.'],
    ['chatSkill', 'Skill interpretation', 'Code infers skill tiers. Hybrid recognizes direct skills. AI chooses a legal tier and effect for freeform abilities.'],
    ['chatEnvironment', 'Environmental actions', 'Code uses known arena props. Hybrid defers improvised interactions. AI judges how the surroundings affect the action.'],
    ['chatRecovery', 'Missing player event', 'Conservative allows recovery of clear actions. Strict requires a matching event for chatbar actions. Unresolved decisions always leave the turn open.'],
];

function chatRows(eng, engineOn) {
    const current = { ...chatRules(eng), codeDefenseHabits: eng.codeDefenseHabits !== false, codeEnemyAdapt: eng.codeEnemyAdapt !== false };
    const group = 'Chatbar interpretation';
    const profileChoices = Object.entries(chatChoices).map(([mode, label]) => {
        const entries = Object.entries(chatProfile(mode));
        return {
            label, mode, active: engineOn && entries.every(([key, value]) => current[key] === value),
            fixes: [{ setting: 'enabled', value: true }, { setting: 'engine.enabled', value: true },
                ...entries.map(([key, value]) => ({ setting: 'engine.' + key, value }))],
        };
    });
    const profile = profileChoices.find(choice => choice.active);
    return [{
        id: 'chatProfile', group, title: 'Chatbar profile', choices: profileChoices,
        owner: profile?.mode ?? 'hybrid', badge: profile?.label ?? (engineOn ? 'Custom' : 'Engine off'),
        detail: 'Enables the engine and sets the controls below, defense habits and enemy adaptation. Hybrid is the default. AI-led keeps dice, HP, inventory and turn limits in code.',
    }, ...chatFields.map(([key, title, detail]) => {
        const choices = key === 'chatRecovery' ? { conservative: 'Conservative', strict: 'Strict' } : chatChoices;
        return {
            id: key, group, title, detail, dimmed: !engineOn, badge: choices[current[key]],
            owner: key === 'chatRecovery' ? 'code' : current[key],
            choices: Object.entries(choices).map(([value, label]) => ({
                label, active: current[key] === value, fixes: [{ setting: 'engine.' + key, value }],
            })),
        };
    }), {
        id: 'showChatPreview', group, title: 'Preview before sending', owner: 'code',
        badge: eng.showChatPreview ? 'On' : 'Off', dimmed: !engineOn,
        detail: 'Show the likely action, target, item count or cost above the chat box. Runs locally as you type.',
        choices: [true, false].map(value => ({
            label: value ? 'On' : 'Off', active: Boolean(eng.showChatPreview) === value,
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
    const eng = settings?.engine ?? {};
    const engineOn = Boolean(extOn && eng.enabled !== false);
    const enc = eng.encounters ?? {};
    const encMode = enc.mode ?? 'normal';
    const onField = enc.onField !== false;
    const worldOn = Boolean(extOn && settings?.world?.enabled);
    const promptChoiceOff =
        Array.isArray(prompts) && prompts.some((p) => p?.identifier === 'momentum-choices' && p.enabled === false);
    const choicesOn = eng.storyChoices !== false && !promptChoiceOff;

    const codeGear = eng.codeGearScaling !== false;
    const forgiving = eng.forgiving !== false;
    const ambushes = eng.ambushes !== false;
    const enemyTraits = eng.enemyTraits !== false;
    const codeDef = eng.codeDefenseHabits !== false;
    const codeAdapt = eng.codeEnemyAdapt !== false;
    const codeStatuses = eng.codeAutoStatuses !== false;
    const deltaScene = eng.deltaScene !== false;
    const trimRules = eng.trimRules !== false;

    return [
        {
            id: 'core_engine',
            group: 'Core Combat & Math',
            title: 'Core Combat Engine (HP, Rolls, Momentum & Levels)',
            owner: engineOn ? 'hybrid' : 'ai',
            badge: engineOn ? 'CODE + AI VERDICTS' : 'AI ONLY',
            dimmed: false,
            detail: engineOn
                ? 'Code deterministically owns HP, 1d6 dice rolls, damage math, healing, Momentum, XP, and levels; AI writes choreography and picks qualitative verdicts.'
                : 'Combat engine & HUD are off; the AI narrates fights freeform without deterministic HP, rolls, or engine tags.',
            choices: [
                {
                    label: 'Code Engine + HUD',
                    active: engineOn,
                    fixes: [
                        { setting: 'enabled', value: true },
                        { setting: 'engine.enabled', value: true },
                    ],
                },
                {
                    label: 'AI Freeform Only',
                    active: !engineOn,
                    fixes: [{ setting: 'engine.enabled', value: false }],
                },
            ],
        },
        ...chatRows(eng, engineOn),
        {
            id: 'gear_scaling',
            group: 'Core Combat & Math',
            title: 'Weapon, Armor & Consumable Stat Locking',
            owner: !engineOn ? 'ai' : codeGear ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : codeGear ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: codeGear
                ? 'Code scales and clamps weapon ATK, armor DEF, proc chances, and item heal caps by weapon class, tier, and party LV.'
                : 'AI-declared "atk", "def", "chance", and numeric "heal" values on RPG_GIVE / RPG_EQUIP apply uncapped.',
            choices: [
                {
                    label: 'Code (Class & LV Locked)',
                    active: codeGear,
                    fixes: [{ setting: 'engine.codeGearScaling', value: true }],
                },
                {
                    label: 'AI (Uncapped Tag Stats)',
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
                ? 'Code synthesizes missing combat, opening-strike, party-join, and consumable tags from prose if a model omits a comment tag.'
                : 'Engine updates strictly when the AI emits explicit <!-- RPG_... --> HTML comment tags.',
            choices: [
                {
                    label: 'Code (Auto-Recover)',
                    active: forgiving,
                    fixes: [{ setting: 'engine.forgiving', value: true }],
                },
                {
                    label: 'AI (Strict Tags Only)',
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
            badge: !engineOn
                ? 'AI (ENGINE OFF)'
                : encMode === 'off'
                  ? 'AI ONLY'
                  : onField
                    ? 'CODE (ON-FIELD)'
                    : 'CODE (CLASSIC)',
            dimmed: !engineOn,
            detail:
                encMode === 'off'
                    ? 'Code never rolls random encounters; battles happen only when the story AI initiates them.'
                    : onField
                      ? 'Code rolls encounter pacing, cooldowns, and 2–4 turn On-Field Spotted countdowns (10% sudden ambush); AI writes the roaming threat.'
                      : 'Code rolls classic sudden random encounters (~30% ambush) when exploring Dangerous zones.',
            choices: [
                {
                    label: 'Code (On-Field Spotted)',
                    active: encMode !== 'off' && onField,
                    fixes: [
                        ...(encMode === 'off' ? [{ setting: 'engine.encounters.mode', value: 'normal' }] : []),
                        { setting: 'engine.encounters.onField', value: true },
                    ],
                },
                {
                    label: 'Code (Classic Sudden)',
                    active: encMode !== 'off' && !onField,
                    fixes: [
                        ...(encMode === 'off' ? [{ setting: 'engine.encounters.mode', value: 'normal' }] : []),
                        { setting: 'engine.encounters.onField', value: false },
                    ],
                },
                {
                    label: 'AI Only (No Rolls)',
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
                ? 'Code rolls surprise ambush rounds on random encounters and auto-queues opening enemy attacks if omitted.'
                : 'Code never rolls random ambushes; ambushes occur only when the AI explicitly tags "ambush":true in story fights.',
            choices: [
                {
                    label: 'Code + AI',
                    active: ambushes,
                    fixes: [{ setting: 'engine.ambushes', value: true }],
                },
                {
                    label: 'AI Explicit Only',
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
                ? 'Code rolls Armored/Cleave traits (~30% on Normal/Mini-Boss) and infers Armored from heavy-armor/stone/construct names.'
                : 'Enemies gain Armored or Cleave only when the AI explicitly tags "guarded":true or "cleave":true.',
            choices: [
                {
                    label: 'Code + AI',
                    active: enemyTraits,
                    fixes: [{ setting: 'engine.enemyTraits', value: true }],
                },
                {
                    label: 'AI Explicit Only',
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
            detail: (codeDef
                ? 'Code applies one downgrade for a confirmed repeat among each defender’s last three responses. Effective held protection is exempt.'
                : 'The AI includes repetition in its verdict. Code still withholds the +5 variety bonus on repeats.') +
                ' Each defense remembers its original setting, including on swipes.',
            choices: [
                {
                    label: 'Code (Auto-Downgrade)',
                    active: codeDef,
                    fixes: [{ setting: 'engine.codeDefenseHabits', value: true }],
                },
                {
                    label: 'AI (Verdict Only)',
                    active: !codeDef,
                    fixes: [{ setting: 'engine.codeDefenseHabits', value: false }],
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
                ? 'Code applies ADAPTED (×0.7) after 2 same-approach SKILL hits on smart foes and rolls dodge/GUARDED reads on spammed FIGHT/SHOOT.'
                : 'Automatic ADAPTED stances and basic-attack read rolls are off; the AI handles enemy adaptation through prose and verdicts.',
            choices: [
                {
                    label: 'Code (Auto-Adapt)',
                    active: codeAdapt,
                    fixes: [{ setting: 'engine.codeEnemyAdapt', value: true }],
                },
                {
                    label: 'AI (Prose & Verdicts)',
                    active: !codeAdapt,
                    fixes: [{ setting: 'engine.codeEnemyAdapt', value: false }],
                },
            ],
        },
        {
            id: 'auto_statuses',
            group: 'Encounters, Tactics & Enforcement',
            title: 'Status Infliction & Tactical Combo Procs',
            owner: !engineOn ? 'ai' : codeStatuses ? 'code' : 'ai',
            badge: !engineOn ? 'AI (ENGINE OFF)' : codeStatuses ? 'CODE' : 'AI',
            dimmed: !engineOn,
            detail: codeStatuses
                ? 'Code automatically infers debuffs and detonates elemental/tactical combos from enemy attack names, skills, and arena props.'
                : 'Automatic combos and name-based effects are off. Put hit effects on RPG_ATTACK so defense can prevent them. Use RPG_STATUS for independent effects. Gear still applies.',
            choices: [
                {
                    label: 'Code (Auto-Infer & Combos)',
                    active: codeStatuses,
                    fixes: [{ setting: 'engine.codeAutoStatuses', value: true }],
                },
                {
                    label: 'AI (Explicit Tags Only)',
                    active: !codeStatuses,
                    fixes: [{ setting: 'engine.codeAutoStatuses', value: false }],
                },
            ],
        },
        {
            id: 'scene_tracking',
            group: 'World, Scene & Prompt Delivery',
            title: 'Scene State (Location, Clock Time, Zone, Activity, Captive)',
            owner: !engineOn ? 'ai' : deltaScene ? 'code' : 'ai',
            badge: !engineOn ? 'AI SHEETS' : deltaScene ? 'CODE + TAGS' : 'AI SHEETS',
            dimmed: !engineOn,
            detail: deltaScene
                ? 'Code maintains persistent scene state from compact RPG_SCENE delta tags and suppresses bulky inline prose sheets.'
                : 'Preset inline scene tracker sheets remain active in story prose.',
            choices: [
                {
                    label: 'Code (RPG_SCENE Deltas)',
                    active: deltaScene,
                    fixes: [{ setting: 'engine.deltaScene', value: true }],
                },
                {
                    label: 'AI (Inline Prose Sheets)',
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
                ? 'Extension runs background JSON extraction into the persistent Codex bar and injects relevant NPCs and locations.'
                : 'Background World Trackers are off; world memory relies on chat history and preset sheets.',
            choices: [
                {
                    label: 'Code + Tracker Profile',
                    active: worldOn,
                    fixes: [
                        { setting: 'enabled', value: true },
                        { setting: 'world.enabled', value: true },
                    ],
                },
                {
                    label: 'Story AI Only (Off)',
                    active: !worldOn,
                    fixes: [{ setting: 'world.enabled', value: false }],
                },
            ],
        },
        {
            id: 'story_choices',
            group: 'World, Scene & Prompt Delivery',
            title: 'CYOA Story Choice Menu (1–5)',
            owner: choicesOn ? 'hybrid' : 'off',
            badge: choicesOn ? 'ON (AI + HUD)' : 'OFF (OPEN PROSE)',
            dimmed: false,
            detail: choicesOn
                ? 'AI offers 5 numbered story choices at the end of story replies; Code turns them into clickable HUD buttons.'
                : 'Numbered 1–5 choice menus are disabled so story replies end naturally on open prose or dialogue.',
            choices: [
                {
                    label: 'On (5 Choices + HUD)',
                    active: choicesOn,
                    fixes: [{ setting: 'engine.storyChoices', value: true, prompts: { 'momentum-choices': true } }],
                },
                {
                    label: 'Off (Open Prose)',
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
                ? 'Code strips combat-only preset rules during story turns (and story-only rules during combat) to save tokens and sharpen focus.'
                : 'Every enabled preset prompt block is sent on every generation without phase trimming.',
            choices: [
                {
                    label: 'Code (Phase-Trimmed)',
                    active: trimRules,
                    fixes: [{ setting: 'engine.trimRules', value: true }],
                },
                {
                    label: 'Off (Send All Rules)',
                    active: !trimRules,
                    fixes: [{ setting: 'engine.trimRules', value: false }],
                },
            ],
        },
    ];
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
                        <div class="momentum-check-fixes">${buttonsHtml}</div>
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
            <p class="momentum-guide-intro">
                Choose what <b>Code</b> enforces and what the <b>AI</b> decides in prose and tags.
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
                <p>Changes to chatbar interpretation, defense, statuses, gear, adaptation, enemy traits, ambushes, story choices and forgiving mode apply to future turns. Older turns in this chat keep their saved rules. Turns without a record use the settings in effect before you switch.</p>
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
