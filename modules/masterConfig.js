// Central Master Configuration for Momentum Companion.
// Pure ES module (zero external or SillyTavern imports) so both the extension, Node tests,
// and the standalone Master Editor webpage (editor.html) share the exact same live schema.
//
// When you export updated files from editor.html, your customizations are stored inside the
// MASTER_OVERRIDES block below and automatically applied across every module on startup.

export const FACTORY_MASTER_CONFIG = Object.freeze({
    manifest: {
        display_name: 'Momentum Companion',
        version: '1.1.1',
        author: 'deiomo',
        loading_order: 10,
    },
    defaults: {
        enabled: true,
        modelSwitcher: {
            enabled: false,
            storyProfile: 'Story',
            combatProfile: 'Combat',
            keepStoryClasses: ['BOSS', 'CLIMAX BATTLE'],
            showToast: false,
        },
        audio: {
            enabled: true,
            volume: 0.5,
            muted: false,
        },
        visualFx: {
            enabled: true,
            theme: 'classic',
            encounterFlash: true,
            defenseShake: true,
            ambientOverlays: true,
            resultEffects: true,
            blackSides: true,
        },
        engine: {
            enabled: true,
            contextualCombat: true,
            aiOutcomes: false,
            characterStats: true,
            trimRules: true,
            deltaScene: true,
            forgiving: true,
            showChatPreview: true,
            ambushes: true,
            enemyTraits: false,
            codeAutoStatuses: false,
            codeStatusCombos: true,
            codeGearScaling: false,
            chatAction: 'ai',
            chatTarget: 'ai',
            chatItem: 'ai',
            chatSkill: 'ai',
            chatEnvironment: 'ai',
            chatRecovery: 'conservative',
            codeDefenseHabits: false,
            codeEnemyAdapt: false,
            baseMaxHp: 20,
            maxCompanions: 3,
            tagPrefix: 'RPG_',
            currency: '',
            sendOnClick: true,
            showResults: true,
            battleBox: true,
            hudCollapsed: false,
            depth: 0,
            noGameOver: false,
            keyboard: true,
            storyChoices: true,
            shrinkWhileWriting: 'phone',
            battleLength: 'match',
            battleDensity: 'match',
            hudLayout: 'docked',
            hudSkin: 'classic',
        },
        encounters: {
            method: 'mixed',
            mode: 'normal',
            chance: 30,
            conversationChance: 10,
            anywhere: false,
            cooldown: 5,
            themes: '',
            pickGender: false,
        },
        nsfw: {
            enabled: false,
            female: 50,
            off: [],
            mine: '',
        },
        world: {
            enabled: false,
            autoMerge: true,
            frequency: 1,
            profile: '',
            contextMessages: 6,
            maxTokens: 4000,
            injectPrompt: true,
            depth: 1,
            readSheets: true,
            trackProfiles: true,
            trackNews: true,
            trackAlife: true,
            waitForUpdate: true,
            showBar: true,
            pixelStyle: false,
            barOpen: false,
        },
    },
    balance: {
        party: {
            defaultPcMaxHp: 20,
            hpPerLv: 4,
            pcAtkPerLv: 2,
            companionAtkPerLv: 1,
            companionHpShare: 0.9,
            xpPerLvStep: 40,
            maxCompanions: 3,
            maxCompanionLimit: 12,
            xpAwards: {
                'NORMAL BATTLE': 10,
                'MINI-BOSS': 25,
                BOSS: 60,
                'CLIMAX BATTLE': 100,
            },
            underdogXpPerLv: 0.2,
            maxUnderdogXpMult: 2.5,
            maxRelativeLvOffset: 10,
        },
        stats: {
            specialLead: 2,
            pointsPerLv: 4,
            capBase: 3,
            capPerLv: 2,
            vitDotReduction: 1,
            defDumpPenalty: -0.05,
            defCurveHalfPoint: 20,
            specializedGuardMult: 0.4,
            spdCleanMomLead2: 3,
            spdCleanMomLead3: 5,
            spdDumpCleanMomPenalty: -3,
            spdFleeBonus1: 1,
            spdFleeBonus2: 2,
            spdDumpFleePenalty: -1,
            spdScoutAmbushMult: 0.5,
            spdSlowPartyAmbushMult: 1.35,
            spdScoutLurkBonus: 1,
        },
        enemies: {
            enemyHp: {
                'NORMAL BATTLE': [10, 20],
                'MINI-BOSS': [30, 45],
                BOSS: [90, 135],
                'CLIMAX BATTLE': [120, 165],
            },
            attackPower: {
                'NORMAL BATTLE': 0.3,
                'MINI-BOSS': 0.42,
                BOSS: 0.6,
                'CLIMAX BATTLE': 0.65,
            },
            sweepDamageMult: 0.75,
            enemyGrowthPerLv: {
                'NORMAL BATTLE': { hp: 0.22, attack: 0 },
                'MINI-BOSS': { hp: 0.25, attack: 0.03 },
                BOSS: { hp: 0.28, attack: 0.05 },
                'CLIMAX BATTLE': { hp: 0.28, attack: 0.05 },
            },
            enemySize: {
                weak: 0.6,
                normal: 1,
                strong: 1.4,
                horde: 2,
            },
            outnumberedHpPerAlly: {
                'NORMAL BATTLE': 0.25,
                'MINI-BOSS': 0.2,
                BOSS: 0,
                'CLIMAX BATTLE': 0,
            },
            maxOutnumberedHpMult: 2,
            enemyLvAdvantagePerLv: 0.08,
            enemyLvDisadvantagePerLv: 0.05,
            minEnemyLvMult: 0.6,
            ambushChance: 0.3,
            enemyTraitChance: 0.3,
            nemesisReturnChance: 0.2,
        },
        momentum: {
            maxMomentum: 100,
            edgedMomentumCap: 75,
            ultimateMinLevel: 3,
            tiers: [
                { name: 'Quick', cost: 25, damage: 1.5, heal: 0.25, party: 0, line: 15, resolve: 20 },
                { name: 'Strong', cost: 50, damage: 2.5, heal: 0.5, party: 0.25, line: 30, resolve: 40 },
                { name: 'Ultimate', cost: 100, damage: 4, heal: 1, party: 0.5, line: 100, resolve: 100 },
            ],
            gain: {
                miss: 5,
                glancing: 10,
                hit: 15,
                critical: 20,
                full: -10,
                clean: 15,
                counter: 20,
            },
            guardMomentumGain: 20,
            ambushMomentumGain: 25,
            variedDefenseBonus: 5,
            markedHitMomentumBonus: 10,
            creativeSkillRefunds: [5, 10, 20],
            teamSkillMults: {
                two: 1.2,
                three: 1.35,
                fourPlus: 1.5,
            },
            teamSkillGuardedMult: 0.75,
            teamQuickPartyHeal: 0.15,
            adaptedSkillMult: 0.7,
            maxPresetSkills: 12,
            synergyMults: {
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
            },
        },
        combat: {
            fightVerdicts: { miss: 0, glancing: 0.5, hit: 1, critical: 1.5 },
            defenseVerdicts: { full: 1, glancing: 0.65, clean: 0, counter: 0 },
            sensitiveGlancingMult: 0.85,
            submissiveGlancingMult: 0.8,
            counterDamageMult: 0.5,
            riposteCounterMult: 0.75,
            guardDamageMult: 0.5,
            defenseLogSize: 3,
            fightStreakBaseChance: 0.1,
            fightStreakStepChance: 0.1,
            fightStreakMaxChance: 0.5,
            rangedGuardedMult: 0.75,
            positioning: {
                fightVsFarMult: 0.75,
                fightFromCoverMult: 0.8,
                skillMeleeFromCoverMult: 0.9,
                shootCrowdedMult: 0.85,
                shootFarMult: 1.1,
                shootVsCoverMult: 0.65,
                skillRangedVsCoverMult: 0.75,
                coverRangedTakeMult: 0.65,
                coverMeleeTakeMult: 0.85,
                backlineScreenedMeleeMult: 0.75,
            },
            statuses: {
                maxStatusTurns: 3,
                tickDamage: [2, 4],
                bleedShare: 0.1,
                regenShare: 0.1,
                aphrodisiacMomentumDrain: 10,
                confusedOdds: { miss: 0.3, self: 0.2, ally: 0.2 },
                confusedDamage: [0.1, 0.2],
            },
        },
        diplomacy: {
            surrenderLines: {
                normal: 25,
                miniBoss: 20,
            },
            fleeMinRoll: {
                normal: 4,
                miniBoss: 5,
            },
            resolveVerdicts: {
                check: [0, 0],
                ineffective: [0, 0],
                minor: [5, 15],
                meaningful: [20, 40],
                breakthrough: [50, 100],
                hostile: [-20, -5],
            },
            resolveMomentumGain: {
                check: 5,
                ineffective: 0,
                minor: 10,
                meaningful: 15,
                breakthrough: 20,
                hostile: 0,
            },
            resolveCaps: {
                'NORMAL BATTLE': { minor: null, meaningful: null, breakthrough: null },
                'MINI-BOSS': { minor: 10, meaningful: 25, breakthrough: 50 },
                BOSS: { minor: 5, meaningful: 10, breakthrough: 15 },
                'CLIMAX BATTLE': { minor: 0, meaningful: 0, breakthrough: 0 },
            },
            maxResolveStatusBonus: 2,
        },
        economy: {
            defaultCurrency: '',
            defaultRewardBase: 16,
            rewardMultiplier: {
                'NORMAL BATTLE': 1,
                'MINI-BOSS': 2,
                BOSS: 3,
                'CLIMAX BATTLE': 3,
            },
            itemDropChance: {
                'NORMAL BATTLE': 30,
                'MINI-BOSS': 60,
                BOSS: 100,
                'CLIMAX BATTLE': 100,
            },
            itemHealCap: 0.5,
            minItemHealCap: 4,
            offensiveItemBasePower: 5,
            offensiveItemAreaMult: 0.65,
            defMitigationPerPoint: 0.06,
            maxTotalDef: 7,
            gearTierRanges: {
                common: { weaponAtk: [2, 3], armorDef: [1, 2], accStat: [1, 1], chance: 30 },
                uncommon: { weaponAtk: [3, 4], armorDef: [2, 3], accStat: [1, 2], chance: 35 },
                rare: { weaponAtk: [4, 6], armorDef: [3, 4], accStat: [2, 2], chance: 45 },
                epic: { weaponAtk: [6, 8], armorDef: [4, 5], accStat: [2, 3], chance: 55 },
            },
            shops: {
                defaultRestockDays: 3,
                defaultBuybackRate: 0.5,
                maxShops: 60,
                maxShopStock: 40,
                maxShopBuyback: 20,
            },
        },
        encounters: {
            modes: {
                normal: { chance: 30, anywhere: false, cooldown: 5, interrupt: false },
                anywhere: { chance: 30, anywhere: true, cooldown: 1, interrupt: true },
                chaos: { chance: 50, anywhere: false, cooldown: 0, interrupt: false },
            },
            soloMinibossChance: 0.12,
            onFieldAmbushChance: 0.1,
            onFieldMinTurns: 2,
            onFieldMaxTurns: 4,
            holdReplies: 2,
            foeCountWeights: [8, 4, 3, 2, 1],
            tierWeights: {
                peer: 55,
                rookie: 15,
                seasoned: 20,
                veteran: 10,
            },
        },
    },
    prompts: {
        engineSections: {
            header: '',
            storyRules: '',
            combatOpen: '',
            aftermath: '',
            combatArena: '',
            defenseJudge: '',
            enemyTactics: '',
            storyExtra: '',
            combatExtra: '',
        },
        responseLength: {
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
        },
        paragraphDensity: {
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
        },
        tracker: {
            systemPromptOverride: '',
            extraInstructions: '',
            maxMentionedNpcs: 4,
            maxMentionedPlaces: 2,
            maxKnownMajors: 50,
            maxRecentMinors: 10,
            fieldLength: 600,
            listLength: 8,
        },
        ruleGates: {
            ecchiChance: 1 / 6,
            alwaysKeepPhases: [],
            forceDisablePhases: [],
        },
        flavor: {
            encounterFlavors: [
                { text: 'hostile threat or ambush', weight: 5 },
                { text: 'rival or duel challenge', weight: 3 },
                { text: 'competitive or rowdy brawl', weight: 2 },
                { text: 'petty or absurd provocation', weight: 2 },
            ],
            vanillaThemeText: 'Pervert that fits within context',
            nsfwThemes: [
                { text: 'public masturbation', weight: 1 },
                { text: 'pissplay / watersports', weight: 1 },
                { text: 'scat / coprophilia', weight: 1 },
                { text: 'voyeurism / exhibitionism', weight: 1 },
                { text: 'upskirting / panty thief', weight: 1 },
                { text: 'fart fetish / eproctophilia', weight: 1 },
                { text: 'smell / musk fetish', weight: 1 },
                { text: 'foot fetish / foot worship', weight: 1 },
                { text: 'armpit fetish', weight: 1 },
                { text: 'bondage / restraint', weight: 1 },
                { text: 'public humiliation', weight: 1 },
                { text: 'forced stripping / clothes ripping', weight: 1 },
                { text: 'hypnosis / mind control', weight: 1 },
                { text: 'aphrodisiac / drugging', weight: 1 },
                { text: 'tentacles / slime', weight: 1 },
                { text: 'groping / chikan', weight: 1 },
                { text: 'lactation / breast milk', weight: 1 },
                { text: 'breeding / impregnation', weight: 1 },
                { text: 'creampie / bukkake', weight: 1 },
                { text: 'facesitting / smothering', weight: 1 },
                { text: 'spitting / saliva play', weight: 1 },
                { text: 'rimming / anal play', weight: 1 },
                { text: 'oral fixation / facefucking', weight: 1 },
                { text: 'size difference / giantess', weight: 1 },
                { text: 'pet play / collar and leash', weight: 1 },
                { text: 'tickle torture', weight: 1 },
                { text: 'overstimulation / forced orgasm', weight: 1 },
                { text: 'body worship', weight: 1 },
                { text: 'sweat / licking', weight: 1 },
                { text: 'inflation / belly play', weight: 1 },
                { text: 'transformation / TF', weight: 1 },
                { text: 'genderbend / feminization', weight: 1 },
                { text: 'parasite / oviposition', weight: 1 },
                { text: 'monster / beast lust', weight: 1 },
                { text: 'gangbang / outnumbered (5+ enemies but treat it as a singular entity for the battle)', weight: 1 },
                { text: 'spanking / impact play', weight: 1 },
                { text: 'choking / breath play', weight: 1 },
                { text: 'dirty talk / verbal degradation', weight: 1 },
                { text: 'chastity / denial', weight: 1 },
                { text: 'edging', weight: 1 },
                { text: 'frottage / grinding', weight: 1 },
                { text: 'thighjob / paizuri', weight: 1 },
                { text: 'invisible hands', weight: 1 },
                { text: 'Pervert that fits within context', weight: 28 },
            ],
            statusInfoOverrides: {},
        },
    },
    visuals: {
        hudLayout: {
            floatingDefaultWidth: 440,
            hudFontScale: 100,
            barHeightPx: 7,
            statusBarHeightPx: 10,
            cardGapPx: 6,
            hudPaddingPx: 10,
        },
        skins: {
            classic: {
                bg: '#08080e',
                text: '#ffffff',
                accent: '#ffe14d',
                gold: '#ffde83',
                xp: '#c084fc',
                cardBg: '#11101b',
                cardBorder: '#4a425d',
                outerBorder: '#faf9ff',
                outerRadiusPx: 0,
                cardRadiusPx: 0,
                partyHpBar: '#ffd64a',
                enemyHpBar: '#ff4757',
                momentumBar: '#5eead4',
                resolveBar: '#ffe14d',
                fontFamily: "'Cascadia Mono', 'Lucida Console', Consolas, 'Courier New', ui-monospace, monospace",
            },
            slate: {
                bg: '#19202d',
                text: '#f3f4fa',
                accent: '#7dd3fc',
                gold: '#fcd34d',
                xp: '#a78bfa',
                cardBg: '#1e293b',
                cardBorder: '#475569',
                outerBorder: '#475569',
                outerRadiusPx: 12,
                cardRadiusPx: 8,
                partyHpBar: '#54be9c',
                enemyHpBar: '#e38377',
                momentumBar: '#60aaec',
                resolveBar: '#eab308',
                fontFamily: 'system-ui, -apple-system, sans-serif',
            },
            duskfall: {
                bg: '#0c0720',
                text: '#f3efff',
                accent: '#46e2d0',
                gold: '#f2c96b',
                xp: '#8b5cf6',
                cardBg: '#1b103e',
                cardBorder: '#7040dc',
                outerBorder: '#46e2d0',
                outerRadiusPx: 6,
                cardRadiusPx: 6,
                partyHpBar: '#46e2d0',
                enemyHpBar: '#ec4899',
                momentumBar: '#f2c96b',
                resolveBar: '#a78bfa',
                fontFamily: 'system-ui, -apple-system, sans-serif',
            },
        },
        fx: {
            encounterMs: 1300,
            defenseMs: 650,
            resultMs: 2300,
            encounterBurstCount: 14,
            victoryBurstCount: 28,
            otherResultBurstCount: 12,
            shakeScale: 1,
            ambientParticles: {
                'NORMAL BATTLE': 10,
                'MINI-BOSS': 14,
                BOSS: 20,
                'CLIMAX BATTLE': 26,
            },
            rimThemes: {
                classic: {
                    'NORMAL BATTLE': { rim: '#ffffff', spark: '#ffffff', alpha: 0.22, beatSec: 4 },
                    'MINI-BOSS': { rim: '#ffa028', spark: '#ffc45a', alpha: 0.4, beatSec: 2.8 },
                    BOSS: { rim: '#e1143c', spark: '#ff5a3c', alpha: 0.55, beatSec: 1.6 },
                    'CLIMAX BATTLE': { rim: '#ff281e', spark: '#ffc850', alpha: 0.65, beatSec: 1.1 },
                },
                duskfall: {
                    'NORMAL BATTLE': { rim: '#7040dc', spark: '#8cece0', alpha: 0.4, beatSec: 4 },
                    'MINI-BOSS': { rim: '#9646eb', spark: '#c4a0ff', alpha: 0.45, beatSec: 2.8 },
                    BOSS: { rim: '#c42896', spark: '#ff78c8', alpha: 0.55, beatSec: 1.6 },
                    'CLIMAX BATTLE': { rim: '#dc2846', spark: '#ffbe78', alpha: 0.65, beatSec: 1.1 },
                },
            },
            outcomeColors: {
                victory: '#ffde3b',
                escape: '#80dfff',
                truce: '#93ffbd',
                surrender: '#ffb870',
            },
        },
        customCss: '',
    },
    uiText: {
        topBar: {
            partyOpen: 'Party & Inventory ▾',
            partyClosed: 'Party & Inventory ▸',
            partyShort: 'Party & Bag',
            codex: 'Codex',
            openCodex: 'Open Codex',
            openShop: '🛒 Open Shop',
            undo: '↶ Undo',
            undoShort: '↶',
            float: 'Float',
            dock: 'Dock',
            hide: 'Hide',
            show: 'Show',
        },
        commands: {
            fight: 'FIGHT',
            shoot: 'SHOOT',
            skill: 'SKILL',
            item: 'ITEM',
            defend: 'DEFEND',
            talk: 'TALK/ACT',
            fleeMenu: 'FLEE/SURRENDER',
            flee: 'Flee',
            surrender: 'Surrender',
            demandSurrender: 'DEMAND SURRENDER',
            enemyTurnBtn: 'ENEMY TURN',
            awaitingEnemy: 'AWAITING ENEMY ACTION',
            defendYourself: 'DEFEND YOURSELF',
        },
        defense: {
            dodge: 'DODGE',
            block: 'BLOCK',
            counter: 'COUNTER',
            interrupt: 'INTERRUPT',
        },
        headers: {
            playerPhase: 'PLAYER PHASE',
            enemyPhase: 'ENEMY TURN',
            defensePhase: 'DEFENSE',
            enemies: '⚔ ENEMIES',
            allies: '🛡 ALLIES',
            choicesTitle: 'WHAT WILL YOU DO?',
            gameOver: 'GAME OVER',
            gameOverHint: 'Press ↶ Undo to take back the last turn, or use /momentum revive.',
        },
        sceneBadges: {
            safe: '🟢 Safe',
            dangerous: '🟠 Dangerous',
            unknownZone: '⚪ Zone?',
            spottedPrefix: '👁 Random Enemy Spotted:',
            exploring: 'Exploring',
            conversation: 'Conversation',
            resting: 'Resting',
            free: '🔓 Free',
            captive: '🔒 Captive',
        },
        banners: {
            fxVictory: 'Victory',
            fxEscape: 'Escaped',
            fxTruce: 'Truce',
            fxSurrender: 'Surrendered',
            recapVictory: 'VICTORY',
            recapTruce: 'TRUCE',
            recapEscape: 'ESCAPED',
            recapDefeat: 'DEFEATED',
            recapSurrender: 'SURRENDERED',
            itemDropNote: 'Something dropped!',
        },
        tips: {
            choices: 'Choose an option, type its number, or write your own action in chat.',
            attack: 'Pick an enemy and use FIGHT to build Momentum. Quick skills cost 25. DEFEND spends this turn to reduce incoming damage.',
        },
        stats: {
            labels: {
                str: 'STR',
                vit: 'VIT',
                def: 'DEF',
                spd: 'SPD',
            },
            builds: {
                balanced: 'Balanced',
                striker: 'Striker',
                tank: 'Tank',
                agile: 'Agile',
            },
        },
    },
});

/* __MASTER_OVERRIDES_START__ */
export const MASTER_OVERRIDES = {};
/* __MASTER_OVERRIDES_END__ */

export function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(deepClone);
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepClone(v);
    return out;
}

function isPlainObject(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function deepMerge(base, patch) {
    const out = deepClone(base);
    if (!isPlainObject(patch)) return out;
    for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (isPlainObject(v) && isPlainObject(out[k])) {
            out[k] = deepMerge(out[k], v);
        } else {
            out[k] = deepClone(v);
        }
    }
    return out;
}

function deepEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1e-9) return true;
    if (typeof a !== typeof b || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
        return true;
    }
    if (typeof a === 'object') {
        const keysA = Object.keys(a);
        const keysB = Object.keys(b);
        if (keysA.length !== keysB.length) return false;
        for (const k of keysA) {
            if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
        }
        return true;
    }
    return false;
}

/** Returns a sparse overrides object containing only fields that differ from factory defaults. */
export function computeMasterDiff(current, factory = FACTORY_MASTER_CONFIG) {
    if (deepEqual(current, factory)) return undefined;
    if (!isPlainObject(current) || !isPlainObject(factory)) return deepClone(current);
    const diff = {};
    let count = 0;
    for (const key of new Set([...Object.keys(factory), ...Object.keys(current)])) {
        if (current[key] === undefined) continue;
        if (!Object.hasOwn(factory, key)) {
            diff[key] = deepClone(current[key]);
            count++;
            continue;
        }
        const sub = computeMasterDiff(current[key], factory[key]);
        if (sub !== undefined) {
            diff[key] = sub;
            count++;
        }
    }
    return count > 0 ? diff : undefined;
}

export const MASTER_CONFIG = deepMerge(FACTORY_MASTER_CONFIG, MASTER_OVERRIDES);

let activeOverrides = deepClone(MASTER_OVERRIDES);
const listeners = new Set();

export function getMasterOverrides() {
    return deepClone(activeOverrides);
}

export function onMasterConfigChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function replaceObjectInPlace(target, next) {
    for (const key of Object.keys(target)) {
        if (!Object.hasOwn(next, key)) delete target[key];
    }
    for (const [key, value] of Object.entries(next)) {
        if (isPlainObject(value) && isPlainObject(target[key])) {
            replaceObjectInPlace(target[key], value);
        } else {
            target[key] = deepClone(value);
        }
    }
}

export function applyMasterConfig(overrides = {}) {
    const merged = deepMerge(FACTORY_MASTER_CONFIG, overrides ?? {});
    activeOverrides = computeMasterDiff(merged, FACTORY_MASTER_CONFIG) ?? {};
    replaceObjectInPlace(MASTER_CONFIG, merged);
    for (const listener of listeners) {
        try {
            listener(MASTER_CONFIG);
        } catch (err) {
            console.error('[Momentum MasterConfig] Sync listener failed:', err);
        }
    }
    if (typeof document !== 'undefined') {
        applyMasterVisualStyles(document);
    }
    return MASTER_CONFIG;
}

export function resetMasterConfig() {
    return applyMasterConfig({});
}

function hexToRgbTriplet(hex) {
    const clean = String(hex ?? '').trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(clean)) {
        const r = parseInt(clean[0] + clean[0], 16);
        const g = parseInt(clean[1] + clean[1], 16);
        const b = parseInt(clean[2] + clean[2], 16);
        return `${r}, ${g}, ${b}`;
    }
    if (/^[0-9a-f]{6}$/i.test(clean)) {
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        return `${r}, ${g}, ${b}`;
    }
    return null;
}

/**
 * Generates targeted CSS rules only for visual tokens changed from FACTORY_MASTER_CONFIG
 * (plus any customCss). Returns '' when visuals match factory defaults.
 */
export function buildMasterOverrideCss(cfg = MASTER_CONFIG) {
    const v = cfg?.visuals;
    const fv = FACTORY_MASTER_CONFIG.visuals;
    if (!v) return '';
    const rules = [];

    // 1. HUD Layout & Sizing
    const lay = v.hudLayout ?? {};
    const flay = fv.hudLayout;
    const hudDecls = [];
    if (Number.isFinite(lay.hudFontScale) && lay.hudFontScale !== flay.hudFontScale) {
        hudDecls.push(`font-size: ${(0.94 * (lay.hudFontScale / 100)).toFixed(3)}rem !important;`);
    }
    if (Number.isFinite(lay.hudPaddingPx) && lay.hudPaddingPx !== flay.hudPaddingPx) {
        hudDecls.push(`padding: ${lay.hudPaddingPx}px !important;`);
    }
    if (hudDecls.length) rules.push(`#momentum-hud { ${hudDecls.join(' ')} }`);

    if (Number.isFinite(lay.barHeightPx) && lay.barHeightPx !== flay.barHeightPx) {
        rules.push(`#momentum-hud .momentum-bar { height: ${lay.barHeightPx}px !important; }`);
    }
    if (Number.isFinite(lay.statusBarHeightPx) && lay.statusBarHeightPx !== flay.statusBarHeightPx) {
        rules.push(`#momentum-hud .momentum-gauge .momentum-bar { height: ${lay.statusBarHeightPx}px !important; }`);
    }
    if (Number.isFinite(lay.cardGapPx) && lay.cardGapPx !== flay.cardGapPx) {
        rules.push(`#momentum-hud .momentum-enemies, #momentum-hud .momentum-party-strip { gap: ${lay.cardGapPx}px !important; }`);
    }

    // 2. Per-Skin Palette & Surface Overrides
    for (const skinName of ['classic', 'slate', 'duskfall']) {
        const s = v.skins?.[skinName];
        const fs = fv.skins?.[skinName];
        if (!s || !fs) continue;
        if (deepEqual(s, fs)) continue;

        const sel = `#momentum-hud[data-skin="${skinName}"]`;
        const vars = [];
        if (s.bg !== fs.bg) vars.push(`background: ${s.bg} !important;`);
        if (s.text !== fs.text) vars.push(`color: ${s.text} !important;`);
        if (s.accent !== fs.accent) {
            vars.push(`--hud-accent: ${s.accent} !important;`);
            vars.push(`--accent: ${s.accent} !important;`);
            vars.push(`--hud-ally: ${s.accent} !important;`);
        }
        if (s.gold !== fs.gold) {
            vars.push(`--hud-gold: ${s.gold} !important;`);
            vars.push(`--hud-npc: ${s.gold} !important;`);
        }
        if (s.xp !== fs.xp) vars.push(`--hud-xp: ${s.xp} !important;`);
        if (s.cardBg !== fs.cardBg) vars.push(`--hud-card-bg: ${s.cardBg} !important;`);
        if (s.cardBorder !== fs.cardBorder) {
            vars.push(`--hud-card-border: ${s.cardBorder} !important;`);
            vars.push(`--hud-divider: ${s.cardBorder} !important;`);
        }
        if (s.outerBorder !== fs.outerBorder) {
            vars.push(`border-color: ${s.outerBorder} !important;`);
            vars.push(`--edge: ${s.outerBorder} !important;`);
        }
        if (Number.isFinite(s.outerRadiusPx) && s.outerRadiusPx !== fs.outerRadiusPx) {
            vars.push(`border-radius: ${s.outerRadiusPx}px !important;`);
        }
        if (Number.isFinite(s.cardRadiusPx) && s.cardRadiusPx !== fs.cardRadiusPx) {
            vars.push(`--hud-card-radius: ${s.cardRadiusPx}px !important;`);
        }
        if (s.enemyHpBar !== fs.enemyHpBar) {
            vars.push(`--hud-foe: ${s.enemyHpBar} !important;`);
        }
        if (s.fontFamily && s.fontFamily !== fs.fontFamily) {
            vars.push(`font-family: ${s.fontFamily} !important;`);
        }
        if (vars.length) rules.push(`${sel} { ${vars.join(' ')} }`);

        if (s.partyHpBar !== fs.partyHpBar) {
            rules.push(`${sel} .momentum-bar-hp .momentum-bar-fill { background: ${s.partyHpBar} !important; }`);
        }
        if (s.enemyHpBar !== fs.enemyHpBar) {
            rules.push(`${sel} .momentum-bar-foe .momentum-bar-fill { background: ${s.enemyHpBar} !important; }`);
        }
        if (s.momentumBar !== fs.momentumBar) {
            rules.push(`${sel} .momentum-bar-mom .momentum-bar-fill { background: ${s.momentumBar} !important; }`);
        }
        if (s.resolveBar !== fs.resolveBar) {
            rules.push(`${sel} .momentum-bar-resolve .momentum-bar-fill { background: ${s.resolveBar} !important; }`);
        }
        if (s.xp !== fs.xp) {
            rules.push(`${sel} .momentum-bar-xp .momentum-bar-fill { background: ${s.xp} !important; }`);
        }
    }

    // 3. Visual FX Rim Colors, Shake Scale & Outcome Banner Colors
    const fx = v.fx ?? {};
    const ffx = fv.fx;
    for (const themeName of ['classic', 'duskfall']) {
        const classes = fx.rimThemes?.[themeName];
        const fclasses = ffx.rimThemes?.[themeName];
        if (!classes || !fclasses) continue;
        for (const cls of ['NORMAL BATTLE', 'MINI-BOSS', 'BOSS', 'CLIMAX BATTLE']) {
            const c = classes[cls];
            const fc = fclasses[cls];
            if (!c || !fc || deepEqual(c, fc)) continue;
            const decls = [];
            const rimRgb = hexToRgbTriplet(c.rim);
            const sparkRgb = hexToRgbTriplet(c.spark);
            if (rimRgb && c.rim !== fc.rim) decls.push(`--momentum-rim: ${rimRgb} !important;`);
            if (sparkRgb && c.spark !== fc.spark) decls.push(`--momentum-spark: ${sparkRgb} !important;`);
            if (Number.isFinite(c.alpha) && c.alpha !== fc.alpha) decls.push(`--momentum-rim-alpha: ${c.alpha} !important;`);
            if (Number.isFinite(c.beatSec) && c.beatSec !== fc.beatSec) decls.push(`--momentum-beat: ${c.beatSec}s !important;`);
            if (decls.length) {
                rules.push(`body[data-momentum-theme="${themeName}"][data-momentum-class="${cls}"] { ${decls.join(' ')} }`);
            }
        }
    }

    const out = fx.outcomeColors ?? {};
    const fout = ffx.outcomeColors;
    if (out.victory && out.victory !== fout.victory) {
        rules.push(`#momentum-fx-overlay .momentum-fx-result[data-kind="victory"] .momentum-fx-banner { color: ${out.victory} !important; }`);
    }
    for (const kind of ['escape', 'truce', 'surrender']) {
        if (out[kind] && out[kind] !== fout[kind]) {
            rules.push(`#momentum-fx-overlay .momentum-fx-result[data-kind="${kind}"] { --momentum-outcome-color: ${out[kind]} !important; }`);
        }
    }

    if (Number.isFinite(fx.shakeScale) && Math.abs(fx.shakeScale - 1) > 0.01) {
        const s = Math.max(0, fx.shakeScale);
        if (s === 0) {
            rules.push(`.momentum-defense-shake { animation: none !important; }`);
        } else {
            const x1 = (-11 * s).toFixed(1);
            const x2 = (10 * s).toFixed(1);
            const x3 = (-8 * s).toFixed(1);
            const x4 = (6 * s).toFixed(1);
            rules.push(`@keyframes momentum-master-shake { 0%, 100% { transform: translate3d(0,0,0); } 20% { transform: translate3d(${x1}px, 2px, 0); } 40% { transform: translate3d(${x2}px, -2px, 0); } 60% { transform: translate3d(${x3}px, 1px, 0); } 80% { transform: translate3d(${x4}px, -1px, 0); } }`);
            rules.push(`.momentum-defense-shake { animation-name: momentum-master-shake !important; }`);
        }
    }

    if (typeof v.customCss === 'string' && v.customCss.trim()) {
        rules.push(`/* Custom CSS from Master Editor */\n${v.customCss.trim()}`);
    }

    return rules.join('\n');
}

export function applyMasterVisualStyles(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc?.head) return;
    const id = 'momentum-master-overrides';
    const css = buildMasterOverrideCss(MASTER_CONFIG);
    let styleEl = doc.getElementById(id);
    if (!css) {
        styleEl?.remove();
        return;
    }
    if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = id;
        doc.head.appendChild(styleEl);
    }
    styleEl.textContent = css;
}

/** Replaces the MASTER_OVERRIDES block inside masterConfig.js source text for 1-click export. */
export function serializeMasterConfigSource(sourceTemplate, overrides = activeOverrides) {
    const clean = computeMasterDiff(deepMerge(FACTORY_MASTER_CONFIG, overrides ?? {}), FACTORY_MASTER_CONFIG) ?? {};
    const json = JSON.stringify(clean, null, 4);
    const block = `/* __MASTER_OVERRIDES_START__ */\nexport const MASTER_OVERRIDES = ${json};\n/* __MASTER_OVERRIDES_END__ */`;
    return String(sourceTemplate).replace(
        /\/\*\s*__MASTER_OVERRIDES_START__\s*\*\/[\s\S]*?\/\*\s*__MASTER_OVERRIDES_END__\s*\*\//,
        block,
    );
}

/** Extracts MASTER_OVERRIDES JSON from an existing masterConfig.js file text. */
export function parseMasterOverridesFromSource(sourceText) {
    const match = String(sourceText ?? '').match(
        /\/\*\s*__MASTER_OVERRIDES_START__\s*\*\/[\s\S]*?export\s+const\s+MASTER_OVERRIDES\s*=\s*([\s\S]*?);\s*\/\*\s*__MASTER_OVERRIDES_END__\s*\*\//,
    );
    if (!match) return null;
    return JSON.parse(match[1]);
}
