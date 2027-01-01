// Live God-Mode Sandbox, Real HUD Host, Audio/FX Previewer & 600-Fight Balance Benchmark.
// Runs 100% real Momentum Companion engine, HUD, Visual FX, and prompt modules in the browser.

import {
    MASTER_CONFIG,
    FACTORY_MASTER_CONFIG,
    applyMasterConfig,
    deepClone,
} from '../modules/masterConfig.js';
import {
    createState,
    applyMessage,
    currentActor,
    activeEnemies,
    characterStatsActive,
    memberEffectiveStats,
    memberFightPower,
    getMemberLv,
    ensurePresetSkills,
} from '../modules/engine/core.js';
import {
    BATTLE_CLASSES,
    PARTY_BUFFS,
    NSFW_PARTY_BUFFS,
    PARTY_DEBUFFS,
    NSFW_PARTY_DEBUFFS,
    ENEMY_STATUSES,
    NSFW_ENEMY_STATUSES,
    STAT_KEYS,
    STAT_LABELS,
    STAT_BUILDS,
    STAT_BUILD_LABELS,
    MIN_STAT_VALUE,
    statBudgetForLv,
    maxStatForLv,
    unspentStatPoints,
    detectStatBuild,
    describeMemberBuildTraits,
    innateDefMitigation,
    defGuardMultiplier,
    spdDefenseMomentumBonus,
    spdFleeBonus,
} from '../modules/engine/rules.js';
import {
    buildStatePrompt,
    getPromptSectionDefaults,
    PROMPT_SECTION_DEFS,
} from '../modules/engine/prompt.js';
import { RULE_PHASES, rulePhases, gateText } from '../modules/engine/ruleGate.js';
import { findChoices } from '../modules/engine/choices.js';
import { createWorld, cleanScene } from '../modules/trackers/schema.js';
import { buildWorldPrompt, buildDefaultTrackerInstructions } from '../modules/trackers/prompt.js';
import { renderHud } from '../modules/engineHud.js';
import { buildShopView } from '../modules/shopUi.js';
import {
    updateVisualFxForState,
    clearVisualFx,
    triggerEncounter,
    triggerDefense,
    triggerResult,
} from '../modules/visualFx.js';

export {
    BATTLE_CLASSES,
    PARTY_BUFFS,
    NSFW_PARTY_BUFFS,
    PARTY_DEBUFFS,
    NSFW_PARTY_DEBUFFS,
    ENEMY_STATUSES,
    NSFW_ENEMY_STATUSES,
    STAT_KEYS,
    STAT_LABELS,
    STAT_BUILDS,
    STAT_BUILD_LABELS,
    MIN_STAT_VALUE,
    statBudgetForLv,
    maxStatForLv,
    unspentStatPoints,
    detectStatBuild,
    describeMemberBuildTraits,
    innateDefMitigation,
    defGuardMultiplier,
    spdDefenseMomentumBonus,
    spdFleeBonus,
    characterStatsActive,
    memberEffectiveStats,
    memberFightPower,
    getMemberLv,
    ensurePresetSkills,
    buildShopView,
    PROMPT_SECTION_DEFS,
    RULE_PHASES,
    getPromptSectionDefaults,
    buildDefaultTrackerInstructions,
    rulePhases,
    gateText,
    triggerEncounter,
    triggerDefense,
    triggerResult,
    clearVisualFx,
};

const tag = (name, body = {}) => `<!-- RPG_${name} ${JSON.stringify(body)} -->`;

export const SCENARIO_PRESETS = [
    { id: 'normal', label: '⚔ Normal Battle (2 Enemies)' },
    { id: 'miniboss', label: '🔥 Mini-Boss (Skills + Ranged)' },
    { id: 'boss', label: '👑 Boss Fight (3-Member Party)' },
    { id: 'defense', label: '🛡 Defense Phase (Incoming Attack)' },
    { id: 'story', label: '📖 Story Mode + CYOA Choices' },
    { id: 'spotted', label: '👁 Roaming Enemy Spotted' },
    { id: 'recap', label: '🏆 Post-Battle Victory Recap' },
    { id: 'gameover', label: '💀 Game Over Screen' },
];

export class GodModeSandbox {
    constructor() {
        this.scenario = 'normal';
        this.previewSkin = MASTER_CONFIG.defaults?.engine?.hudSkin || 'classic';
        this.previewFxTheme = MASTER_CONFIG.defaults?.visualFx?.theme || 'classic';
        this.ambientPreviewOn = false;
        this.autoResolveTurns = true;
        this.hudCollapsed = false;
        this.msgIndex = 1;
        this.eventsLog = [];
        this.storyChoices = null;
        this.draftInput = '';
        this.state = null;
        this.world = this.createSampleWorld();
        this.customAudioUrl = null;
        this.audioPlayer = null;
        this.onChange = null;
        this.baselineBench = null;
        this.loadScenario('normal');
    }

    createSampleWorld() {
        const w = createWorld();
        w.scene = cleanScene({
            region: 'Old Quarter',
            location: 'Lantern Alley Market',
            date: 'Day 3, Friday',
            time: '8:45 PM',
            weather: 'Light rain, neon reflections',
            zone: 'Dangerous',
            activity: 'Exploring',
            captive: false,
            npcs: ['Rin', 'Vespera'],
            tasks: ['Reach the clocktower before midnight'],
            ooc: 'Vespera is watching from the balcony.',
        });
        w.npcs = [
            {
                name: 'Rin',
                nickname: 'Sparks',
                tier: 'major',
                major: true,
                role: 'Rogue Mechanic & Scout',
                race: 'Human',
                appearance: 'Short tousled copper hair, oil-smudged cheek, patched flight jacket with brass goggles',
                lifeState: 'alive',
                statusWhere: 'Lantern Alley Market',
                statusFeel: 'Focused and restless',
                tone: 'Quick, dry banter',
                bonds: ['Kai — trusts him completely in a pinch'],
                knows: ['The clocktower key is hidden in the Warden’s vault'],
                secrets: [],
                memories: ['Escaped the Rust Ward ambush together'],
            },
            {
                name: 'Vespera',
                nickname: '',
                tier: 'major',
                major: true,
                role: 'Syndicate Broker',
                race: 'Vampire',
                appearance: 'Silver-white bob, sharp amber eyes, high-collared velvet coat over silver filigree',
                lifeState: 'alive',
                statusWhere: 'Balcony above Lantern Alley',
                statusFeel: 'Amused',
                tone: 'Velvet, unhurried',
                bonds: ['Kai — curious whether he survives tonight'],
                knows: ['Who hired the alley enforcers'],
                secrets: ['Carries the second vault seal'],
                memories: [],
            },
        ];
        w.locations = [
            {
                name: 'Lantern Alley Market',
                region: 'Old Quarter',
                type: 'Backstreet bazaar',
                atmosphere: 'Paper lanterns swaying in rain, sizzling street stalls',
                rules: 'Syndicate patrols after dusk',
            },
        ];
        w.news = [
            {
                name: 'Curfew Declared in Old Quarter',
                date: 'Day 3',
                type: 'Fact',
                event: 'Iron Wardens sealed the main bridge at sundown.',
                effect: 'Patrol encounters doubled along backstreets.',
            },
        ];
        return w;
    }

    sendEngineMessage(mes, is_user = false, label = '') {
        const res = applyMessage(this.state, { mes, is_user }, this.msgIndex++);
        if (Array.isArray(res) && res.length) {
            for (const ev of res) {
                this.eventsLog.unshift({
                    id: this.msgIndex + '-' + Math.random().toString(36).slice(2, 6),
                    kind: ev.kind || 'info',
                    text: ev.text,
                    detail: ev.detail || '',
                });
            }
            this.eventsLog = this.eventsLog.slice(0, 60);
        } else if (label) {
            this.eventsLog.unshift({ id: String(Date.now()), kind: 'info', text: label, detail: '' });
        }
        return res;
    }

    applyEngineFix(fixOp, { silent = false } = {}) {
        if (!fixOp || !this.state) return [];
        const normalized = fixOp.op === 'dismiss_spotted' ? { op: 'evade' } : fixOp;
        const res = applyMessage(
            this.state,
            { mes: '', is_user: true, is_system: true, extra: { momentum_fixes: [normalized] } },
            this.msgIndex++,
        );
        if (normalized.op === 'scene' && this.world?.scene && this.state.scene) {
            Object.assign(this.world.scene, this.state.scene);
        }
        if (!silent && Array.isArray(res) && res.length) {
            for (const ev of res) {
                this.eventsLog.unshift({
                    id: this.msgIndex + '-' + Math.random().toString(36).slice(2, 6),
                    kind: ev.kind || 'fix',
                    text: ev.text,
                    detail: ev.detail || '',
                });
            }
            this.eventsLog = this.eventsLog.slice(0, 60);
        }
        return res;
    }

    loadScenario(id = this.scenario) {
        this.scenario = id;
        this.msgIndex = 1;
        this.eventsLog = [];
        this.storyChoices = null;
        this.draftInput = '';

        const baseHp = MASTER_CONFIG.balance?.party?.defaultPcMaxHp ?? 20;
        this.state = createState({
            pcName: 'Kai',
            baseMaxHp: baseHp,
            maxCompanions: MASTER_CONFIG.balance?.party?.maxCompanions ?? 3,
            currency: MASTER_CONFIG.balance?.economy?.defaultCurrency || 'Credits',
            contextualCombat: MASTER_CONFIG.defaults?.engine?.contextualCombat ?? true,
            aiOutcomes: MASTER_CONFIG.defaults?.engine?.aiOutcomes ?? false,
            characterStats: MASTER_CONFIG.defaults?.engine?.characterStats ?? true,
            codeDefenseHabits: MASTER_CONFIG.defaults?.engine?.codeDefenseHabits ?? false,
            codeEnemyAdapt: MASTER_CONFIG.defaults?.engine?.codeEnemyAdapt ?? false,
            codeGearScaling: MASTER_CONFIG.defaults?.engine?.codeGearScaling ?? false,
            forgiving: true,
        });
        this.state.usesEngine = true;
        this.state.gold = 120;
        this.state.scene = {
            location: this.world.scene?.location || 'Lantern Alley Market',
            region: this.world.scene?.region || 'Old Quarter',
            date: this.world.scene?.date || 'Day 3, Friday',
            time: this.world.scene?.time || '8:45 PM',
            weather: this.world.scene?.weather || 'Light rain',
            zone: 'Dangerous',
            activity: 'Exploring',
            captive: false,
        };

        // Give starter equipment, items, preset skills & a local persistent shop so every HUD feature is live-testable!
        this.sendEngineMessage(
            tag('GIVE', { item: 'Tempered Blade', slot: 'weapon', tier: 'uncommon', equip: true }) +
                tag('GIVE', { item: 'Service Revolver', slot: 'ranged', tier: 'uncommon', equip: true }) +
                tag('GIVE', { item: 'Reinforced Coat', slot: 'armor', tier: 'common', equip: true }) +
                tag('GIVE', { item: 'Medkit', heal: true, qty: 2 }) +
                tag('GIVE', { item: 'Flashbang Grenade', slot: 'item', offense: 'area', inflict: 'BLINDED', qty: 2 }) +
                tag('SHOP', {
                    name: 'Lantern Alley Armory',
                    location: 'Lantern Alley Market',
                    region: 'Old Quarter',
                    merchant: 'Old Toma',
                    stock: [
                        { name: 'Medkit', price: 25, qty: 5, staple: true, heal: true, note: 'Restores HP in or out of combat' },
                        { name: 'Shock Grenade', price: 35, qty: 3, staple: true, offense: 'area', inflict: 'SHOCKED' },
                        { name: 'Cobalt Saber', price: 95, qty: 1, slot: 'weapon', tier: 'rare', atk: 5, note: 'Keen backstreet alloy blade' },
                        { name: 'Warden Vest', price: 85, qty: 1, slot: 'armor', tier: 'uncommon', def: 3, resist: ['BLEEDING'] },
                    ],
                }),
        );
        this.applyEngineFix(
            { op: 'skill', action: 'add', target: 'Kai', name: 'Arc Slash', tier: 0, scope: 'enemy', desc: 'A crackling blade sweep aimed at a weak point' },
            { silent: true },
        );
        this.applyEngineFix(
            { op: 'skill', action: 'add', target: 'Kai', name: 'Aegis Pulse', tier: 1, scope: 'party', desc: 'Stabilizes the whole squad with a restorative surge' },
            { silent: true },
        );

        if (id === 'story') {
            const prose =
                'Rain beads on the cobblestones of Lantern Alley.\n\n1. Inspect the locked clocktower gate\n2. Signal Rin from the shadows\n3. Bribe the alley lookout (25 Credits)';
            const found = findChoices(prose);
            this.storyChoices = { key: 'sim-story-1', list: found };
        } else if (id === 'spotted') {
            this.state.encounter.pending = {
                onField: true,
                spotted: true,
                turnsLeft: 3,
                label: '2 Iron Warden Patrolmen',
                count: '2 enemies',
                tier: 'seasoned',
            };
        } else if (id === 'normal') {
            this.applyEngineFix({ op: 'lv', target: 'PC', value: 2 }, { silent: true });
            this.sendEngineMessage(tag('JOIN', { name: 'Rin', level: 2 }));
            this.sendEngineMessage(
                tag('ENCOUNTER', {
                    class: 'NORMAL BATTLE',
                    enemies: [
                        { name: 'Alley Bruiser', level: 2 },
                        { name: 'Syndicate Gunner', level: 2, pos: 'far' },
                    ],
                }) + tag('ENV', { objects: ['Stone Pillar', 'Oil Drum'], bystanders: ['Street Vendor'], factors: ['Slick Cobblestones'] }),
            );
            this.state.party[0].momentum = 30;
            this.state.party[1].momentum = 25;
        } else if (id === 'miniboss') {
            this.applyEngineFix({ op: 'lv', target: 'PC', value: 3 }, { silent: true });
            this.sendEngineMessage(
                tag('ENCOUNTER', {
                    class: 'MINI-BOSS',
                    enemies: [{ name: 'Warden Captain', level: 4, guarded: true }],
                }) + tag('ENV', { objects: ['Iron Barricade', ' Hanging Chain'], bystanders: [], factors: ['Narrow Bridge'] }),
            );
            this.state.party[0].momentum = 55;
            this.state.combat.enemies[0].resolve = 40;
        } else if (id === 'boss') {
            this.applyEngineFix({ op: 'lv', target: 'PC', value: 4 }, { silent: true });
            this.sendEngineMessage(tag('JOIN', { name: 'Rin', level: 4 }) + tag('JOIN', { name: 'Sal', level: 4, pos: 'far' }));
            this.sendEngineMessage(
                tag('ENCOUNTER', {
                    class: 'BOSS',
                    enemies: [{ name: 'Clockwork Chimera', level: 5, size: 'strong' }],
                }) + tag('ENV', { objects: ['Broken Gear Pillar', 'Steam Pipe'], bystanders: ['Vespera'], factors: ['Arcing Lightning'] }),
            );
            this.state.party[0].momentum = 100;
            this.state.party[1].momentum = 50;
            this.state.party[2].momentum = 50;
            this.state.combat.enemies[0].statuses.CHILLED = 2;
        } else if (id === 'defense') {
            this.sendEngineMessage(tag('JOIN', { name: 'Rin', level: 2 }));
            this.sendEngineMessage(
                tag('ENCOUNTER', {
                    class: 'MINI-BOSS',
                    ambush: true,
                    enemies: [{ name: 'volt Stalker', level: 2 }],
                }) +
                    tag('ENV', { objects: ['Overturned Cart', 'Neon Signpost'], bystanders: [], factors: ['Rain Puddles'] }) +
                    tag('ATTACK', { attacker: 'volt Stalker', name: 'Arcing Lunge', target: 'Kai', status: 'SHOCKED' }),
            );
            this.state.party[0].momentum = 25;
        } else if (id === 'recap') {
            this.sendEngineMessage(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Street Punk'] }));
            this.state.combat.enemies[0].hp = 1;
            this.sendEngineMessage('[FIGHT → Street Punk]', true);
            this.sendEngineMessage(tag('FIGHT', { verdict: 'critical' }));
        } else if (id === 'gameover') {
            this.state.gameOver = true;
            this.state.party[0].hp = 0;
            this.state.party[0].downed = true;
        }

        this.syncAmbientFx();
        this.notify();
    }

    /** Handles commands clicked or drafted from the live Momentum HUD! */
    handleHudSend(text, autoSend = true) {
        this.draftInput = text;
        if (autoSend && this.autoResolveTurns) {
            this.simulateTurnFromCommand(text);
        } else {
            this.notify();
        }
        return true;
    }

    handleHudFix(fixOp) {
        if (!fixOp) return;
        this.applyEngineFix(fixOp);
        this.notify();
        if (typeof this.onHudFix === 'function') this.onHudFix(fixOp);
    }

    /** Simulates both the player's submitted turn and a smart synthetic AI reply so non-coders can play-test live! */
    simulateTurnFromCommand(playerText) {
        const cmd = String(playerText ?? '').trim();
        if (!cmd) return;

        // If out of combat and clicking a CYOA choice or ambush:
        if (!this.state.combat) {
            this.sendEngineMessage(cmd, true);
            if (/ambush/i.test(cmd)) {
                this.state.encounter.pending = null;
                this.sendEngineMessage(
                    tag('ENCOUNTER', {
                        class: 'NORMAL BATTLE',
                        playerAmbush: true,
                        enemies: [{ name: 'Warden Patrolman 1' }, { name: 'Warden Patrolman 2' }],
                    }) + tag('FIGHT', { verdict: 'hit' }),
                );
            } else {
                this.eventsLog.unshift({ id: String(Date.now()), kind: 'good', text: `Player chose: "${cmd}"` });
            }
            this.draftInput = '';
            this.syncAmbientFx();
            this.notify();
            return;
        }

        const phaseBefore = this.state.combat.phase;
        this.sendEngineMessage(cmd, true);

        if (!this.state.combat) {
            this.draftInput = '';
            this.syncAmbientFx();
            this.notify();
            return;
        }

        // Build matching AI tags for the pending action!
        const c = this.state.combat;
        let aiTags = '';

        if (phaseBefore === 'defense' || c.phase === 'defense') {
            const verdict = /counter/i.test(cmd) ? 'counter' : /block|guard|cover/i.test(cmd) ? 'glancing' : 'clean';
            for (const atk of c.attacks || []) {
                for (const h of atk.hits || []) {
                    aiTags += tag('DEFEND', { target: h.name, verdict, move: cmd.slice(0, 60), varied: true });
                }
            }
        } else if (phaseBefore === 'enemy' || cmd.includes('Wait for the enemies')) {
            const foes = activeEnemies(this.state);
            const target = this.state.party.find((m) => !m.downed)?.name || this.state.party[0].name;
            if (foes[0]) aiTags += tag('ATTACK', { attacker: foes[0].name, name: 'Heavy Slash', target });
        } else if (c.pending) {
            const p = c.pending;
            if (p.action === 'FIGHT') aiTags += tag('FIGHT', { verdict: 'hit' });
            else if (p.action === 'SHOOT') aiTags += tag('SHOOT', { verdict: 'hit' });
            else if (p.action === 'SKILL') aiTags += tag('SKILL', { name: cmd.slice(0, 40) || 'Signature Technique', effect: 'damage', verdict: 'clean' });
            else if (p.action === 'TALK') aiTags += tag('TALK', { target: p.target || activeEnemies(this.state)[0]?.name, verdict: 'meaningful' });
            else if (p.action === 'ITEM') aiTags += tag('ITEM', { item: p.item, target: p.target, verdict: 'hit' });
            else if (p.action === 'DEMAND') aiTags += tag('SURRENDER', { enemy: p.target });
            else if (p.action === 'YIELD') aiTags += tag('END', { outcome: 'surrender' });

            // If that was the last standing party member's action and foes remain, queue an enemy attack!
            const readyLeft = this.state.party.filter((m) => !m.downed && !c.acted.includes(m.name));
            if (readyLeft.length <= 1 && p.action !== 'FLEE' && p.action !== 'DEMAND' && p.action !== 'YIELD') {
                const foe = activeEnemies(this.state)[0];
                const target = this.state.party.find((m) => !m.downed)?.name;
                if (foe && target) {
                    aiTags += tag('ATTACK', { attacker: foe.name, name: 'Counter-Strike', target });
                }
            }
        }

        if (aiTags) this.sendEngineMessage(`*Simulated battle narration.* ${aiTags}`, false);
        this.draftInput = '';
        this.syncAmbientFx();
        this.notify();
    }

    syncAmbientFx() {
        if (!this.ambientPreviewOn) {
            clearVisualFx();
            return;
        }
        const cls = this.state?.combat?.cls || 'NORMAL BATTLE';
        const phase = this.state?.combat?.phase || 'player';
        updateVisualFxForState(
            { inCombat: true, battleClass: cls, phase, outcome: null },
            { inCombat: true, battleClass: cls, phase: 'player', outcome: null },
            {
                enabled: true,
                visualFx: {
                    enabled: true,
                    theme: this.previewFxTheme,
                    encounterFlash: true,
                    defenseShake: true,
                    ambientOverlays: true,
                    resultEffects: true,
                    blackSides: false,
                },
            },
        );
    }

    renderLiveHud(hostElement) {
        if (!hostElement || !this.state) return;
        renderHud(this.state, {
            enabled: true,
            collapsed: this.hudCollapsed,
            skin: this.previewSkin,
            floating: false,
            canFloat: false,
            keyboard: MASTER_CONFIG.defaults?.engine?.keyboard ?? true,
            sendOnClick: MASTER_CONFIG.defaults?.engine?.sendOnClick ?? true,
            storyChoices: this.storyChoices,
            scene: this.state.scene,
            worldBarShown: false,
            codexReviewCount: this.world.npcs.length,
            hints: {},
            onDismissHint: () => {},
            onToggle: () => {
                this.hudCollapsed = !this.hudCollapsed;
                this.notify();
            },
            onCodex: () => {
                if (this.onOpenCodexTab) this.onOpenCodexTab();
            },
            onShop: () => {
                if (this.onOpenShopModal) this.onOpenShopModal();
            },
            onUndo: () => {
                this.loadScenario(this.scenario);
            },
            onFix: (op) => this.handleHudFix(op),
            send: (txt, auto) => this.handleHudSend(txt, auto),
        });
    }

    getLiveEnginePrompt() {
        if (!this.state) return '';
        return buildStatePrompt(this.state, {
            tagPrefix: MASTER_CONFIG.defaults?.engine?.tagPrefix || 'RPG_',
            battleLength: MASTER_CONFIG.defaults?.engine?.battleLength || 'match',
            battleDensity: MASTER_CONFIG.defaults?.engine?.battleDensity || 'match',
            storyChoices: MASTER_CONFIG.defaults?.engine?.storyChoices ?? true,
        });
    }

    getLiveWorldPrompt() {
        return buildWorldPrompt(this.world, {
            battle: Boolean(this.state?.combat),
            mentions: 'Rin and Vespera at Lantern Alley Market',
        });
    }

    /** Synthesizes crisp retro/studio audio cues via WebAudio API so audio testing works with zero external MP3s! */
    playSynthCue(kind = 'encounter') {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const vol = Math.max(0.05, Math.min(1, Number(MASTER_CONFIG.defaults?.audio?.volume ?? 0.5)));
        const now = ctx.currentTime;

        const notesByKind = {
            encounter: [
                [220, 0, 0.09, 'sawtooth'],
                [330, 0.09, 0.09, 'sawtooth'],
                [440, 0.18, 0.22, 'sawtooth'],
            ],
            victory: [
                [523.25, 0, 0.11, 'triangle'],
                [659.25, 0.11, 0.11, 'triangle'],
                [783.99, 0.22, 0.11, 'triangle'],
                [1046.5, 0.34, 0.32, 'triangle'],
            ],
            escape: [
                [587.33, 0, 0.08, 'sine'],
                [783.99, 0.08, 0.14, 'sine'],
            ],
            truce: [
                [440, 0, 0.16, 'sine'],
                [554.37, 0.14, 0.26, 'sine'],
            ],
            gameover: [
                [392, 0, 0.18, 'sawtooth'],
                [349.23, 0.18, 0.18, 'sawtooth'],
                [293.66, 0.36, 0.36, 'sawtooth'],
            ],
        };

        for (const [freq, start, dur, type] of notesByKind[kind] || notesByKind.encounter) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = type;
            osc.frequency.setValueAtTime(freq, now + start);
            gain.gain.setValueAtTime(vol * 0.24, now + start);
            gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now + start);
            osc.stop(now + start + dur + 0.02);
        }
    }

    /** Runs a 600-fight deterministic simulation comparing current tweaks against factory defaults. */
    runBalanceBenchmark(currentOverrides) {
        const runSuite = () => {
            const brackets = [
                { label: 'Normal (1v1, Basic FIGHT)', cls: 'NORMAL BATTLE', partySize: 1, useSkills: false },
                { label: 'Normal (1v1, With Skills)', cls: 'NORMAL BATTLE', partySize: 1, useSkills: true },
                { label: 'Mini-Boss (1v1, With Skills)', cls: 'MINI-BOSS', partySize: 1, useSkills: true },
                { label: 'Boss (3-Party, With Skills)', cls: 'BOSS', partySize: 3, useSkills: true },
            ];
            const out = {};
            const baseHp = MASTER_CONFIG.balance?.party?.defaultPcMaxHp ?? 20;
            const strongCost = MASTER_CONFIG.balance?.momentum?.tiers?.[1]?.cost ?? 50;

            for (const b of brackets) {
                let totalRounds = 0;
                let wins = 0;
                const trials = 150;
                for (let seed = 0; seed < trials; seed++) {
                    let idx = seed * 300;
                    const st = createState({ pcName: 'Kai', baseMaxHp: baseHp });
                    const send = (m, u = false) => applyMessage(st, { mes: m, is_user: u }, idx++);
                    if (b.partySize > 1) send(tag('JOIN', { name: 'Rin' }) + tag('JOIN', { name: 'Sal' }));
                    send(tag('ENCOUNTER', { class: b.cls, enemies: ['Test Foe'] }));
                    let guard = 0;
                    while (st.combat && guard++ < 80) {
                        const c = st.combat;
                        const a = currentActor(st);
                        if (a) {
                            const useStrong = b.useSkills && a.momentum >= strongCost;
                            send(useStrong ? '[SKILL Strong → Test Foe] Heavy Blow' : '[FIGHT → Test Foe]', true);
                            const resTag = useStrong
                                ? tag('SKILL', { name: 'Heavy Blow', effect: 'damage', verdict: 'clean' })
                                : tag('FIGHT', { verdict: 'hit' });
                            const standing = st.party.filter((m) => !m.downed);
                            const tgt = standing[(c.round - 1) % Math.max(1, standing.length)]?.name || 'Kai';
                            const readyLeft = standing.filter((m) => !c.acted.includes(m.name));
                            send(resTag + (readyLeft.length <= 1 ? tag('ATTACK', { attacker: 'Test Foe', target: tgt }) : ''));
                        } else if (c.phase === 'defense') {
                            const tgt = c.attacks[0]?.hits[0]?.name || 'Kai';
                            const mv = ['parry high', 'sidestep left', 'duck low', 'dodge right'][c.round % 4];
                            send(mv, true);
                            send(tag('DEFEND', { target: tgt, verdict: 'glancing', move: mv }));
                        } else {
                            break;
                        }
                    }
                    if (st.aftermath?.outcome === 'victory') {
                        wins++;
                        totalRounds += st.aftermath.recap?.rounds ?? guard;
                    } else {
                        totalRounds += st.combat?.round ?? guard;
                    }
                }
                out[b.label] = {
                    avgRounds: Number((totalRounds / trials).toFixed(2)),
                    winRate: Math.round((wins / trials) * 100),
                };
            }
            return out;
        };

        if (!this.baselineBench) {
            applyMasterConfig({});
            this.baselineBench = runSuite();
        }
        applyMasterConfig(currentOverrides);
        const current = runSuite();
        return { baseline: this.baselineBench, current };
    }

    notify() {
        if (typeof this.onChange === 'function') this.onChange();
    }
}
