import { eventSource, event_types, saveSettingsDebounced } from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import { getConnectionProfiles, resolveConnectionProfile, updateProfileForState, switchProfile, resetProfileState } from './modules/profileSwitcher.js';
import { updateAudioForState, applyVolumeFromSettings, stopAllAudio } from './modules/audioManager.js';
import { bindAudioSource } from './modules/audioUpload.js';
import { DEFAULT_VISUAL_THEME, VISUAL_THEMES, resolveVisualTheme, updateVisualFxForState, clearVisualFx } from './modules/visualFx.js';
import { BATTLE_DENSITY_MODES, BATTLE_LENGTH_MODES, ENGINE_DEFAULTS, HUD_SKINS, SHRINK_MODES, applyEngineFix, engineInterceptor, engineNpcInfo, engineSpottedEncounter, gateRulePrompts, initEngine, openChatBattles, protectHistory, recordReplyRules, refreshEngine, redrawEngine, resetEngineBattle, resetHudWindow } from './modules/combatEngine.js';
import { clampMaxCompanions, hordeThresholdForCompanions, maxEnemiesForCompanions } from './modules/engine/rules.js';
import { encounterMethod } from './modules/engine/encounters.js';
import { NSFW_THEMES, VANILLA_THEME, migrateNsfwOff } from './modules/engine/nsfwThemes.js';
import { setPrompts, showControlPanel, showPlayerGuide, showPromptEditor, showSetupCheck, showTrackerOptions } from './modules/setupCheck.js';
import { continueInNewChat } from './modules/carryOver.js';
import { showDebugInfo } from './modules/debugInfo.js';
import { IDLE_STATE, parseCombatState } from './modules/combatState.js';
import { WORLD_DEFAULTS, getCodexSummary, getWorldScene, getWorldZone, initWorld, onWorldMessageReceived, refreshWorld, setTrackingOptionsHandler, showCodex, worldInterceptor } from './modules/worldTrackers.js';
import { MASTER_CONFIG, applyMasterVisualStyles, deepClone, onMasterConfigChange } from './modules/masterConfig.js';

const EXTENSION_NAME = 'momentum-companion';

const DEFAULT_SETTINGS = {
    enabled: MASTER_CONFIG.defaults?.enabled ?? true,
    modelSwitcher: {
        enabled: false,
        storyProfile: 'Story',
        combatProfile: 'Combat',
        keepStoryClasses: ['BOSS', 'CLIMAX BATTLE'],
        showToast: false,
        ...deepClone(MASTER_CONFIG.defaults?.modelSwitcher ?? {}),
    },
    audio: {
        enabled: true,
        volume: 0.5,
        muted: false,
        tracks: {},
        cues: {
            encounter: '',
            victory: '',
            escape: '',
            truce: '',
            gameOver: '',
        },
        ...deepClone(MASTER_CONFIG.defaults?.audio ?? {}),
    },
    visualFx: {
        enabled: true,
        theme: DEFAULT_VISUAL_THEME,
        encounterFlash: true,
        defenseShake: true,
        ambientOverlays: true,
        resultEffects: true,
        blackSides: true,
        ...deepClone(MASTER_CONFIG.defaults?.visualFx ?? {}),
    },
    engine: { ...ENGINE_DEFAULTS },
    world: { ...WORLD_DEFAULTS },
};

onMasterConfigChange((cfg) => {
    if (cfg?.defaults?.modelSwitcher) Object.assign(DEFAULT_SETTINGS.modelSwitcher, deepClone(cfg.defaults.modelSwitcher));
    if (cfg?.defaults?.audio) Object.assign(DEFAULT_SETTINGS.audio, deepClone(cfg.defaults.audio));
    if (cfg?.defaults?.visualFx) Object.assign(DEFAULT_SETTINGS.visualFx, deepClone(cfg.defaults.visualFx));
    DEFAULT_SETTINGS.engine = { ...ENGINE_DEFAULTS };
    DEFAULT_SETTINGS.world = { ...WORLD_DEFAULTS };
});

let currentState = IDLE_STATE;
const stoppedMessages = new WeakSet();

function mergeDefaults(target, defaults) {
    const result = { ...defaults, ...target };
    for (const key of Object.keys(defaults)) {
        if (
            defaults[key] &&
            typeof defaults[key] === 'object' &&
            !Array.isArray(defaults[key])
        ) {
            result[key] = mergeDefaults(target?.[key] || {}, defaults[key]);
        }
    }
    return result;
}

function getSettings() {
    const settings = extension_settings[EXTENSION_NAME] ||= structuredClone(DEFAULT_SETTINGS);
    // Existing installations keep their configured engine until Hybrid
    // is selected. New installs already have the current default above.
    if (settings.engine && settings.engine.contextualCombat == null) settings.engine.contextualCombat = false;
    if (settings.engine && settings.engine.codeStatusCombos == null) settings.engine.codeStatusCombos = false;
    // The drawer's event handlers keep a reference to this object.
    return Object.assign(settings, mergeDefaults(settings, DEFAULT_SETTINGS));
}

function refreshAudio(settings, prevState = currentState) {
    try {
        updateAudioForState(currentState, prevState, settings, () => saveSettingsDebounced());
    } catch (error) {
        console.error('[Momentum Companion] Could not update battle audio.', error);
    }
}

async function applyState(nextState, prevState = currentState) {
    const settings = getSettings();
    currentState = nextState;
    refreshAudio(settings, prevState);
    updateVisualFxForState(nextState, prevState, settings);
    await updateProfileForState(nextState, settings);
}

/** The engine's state when it is running this chat, else the preset's combat markers. */
function readCombatState() {
    return refreshEngine() ?? parseCombatState(getContext().chat, stoppedMessages);
}

let evalTimer = null;

async function evaluateState() {
    clearTimeout(evalTimer);
    evalTimer = null;
    await applyState(readCombatState());
    refreshWorld();
}

function scheduleEvaluate() {
    clearTimeout(evalTimer);
    evalTimer = setTimeout(() => {
        evalTimer = null;
        evaluateState().catch((error) => console.error('[Momentum Companion]', error));
    }, 16);
}

async function restoreState() {
    clearTimeout(evalTimer);
    evalTimer = null;
    const state = readCombatState();
    // Revisiting chat history restores the ongoing effects without replaying cues.
    await applyState(state, state);
    refreshWorld();
}

/** The manifest's generate_interceptor: the engine block, then the world block. */
async function momentumInterceptor(...args) {
    for (const step of [engineInterceptor, worldInterceptor]) {
        try {
            await step(...args);
        } catch (error) {
            console.error('[Momentum Companion] Prompt step failed.', error);
        }
    }
}

async function handleChatChanged() {
    clearTimeout(evalTimer);
    evalTimer = null;
    stopAllAudio();
    clearVisualFx();
    await restoreState();
}

async function stopBattle() {
    clearTimeout(evalTimer);
    evalTimer = null;
    try {
        await resetEngineBattle();
    } catch (error) {
        console.error('[Momentum Companion] Could not reset the engine battle.', error);
    }
    const { chat } = getContext();
    for (const message of chat ?? []) {
        if (message) stoppedMessages.add(message);
    }

    currentState = IDLE_STATE;
    stopAllAudio();
    clearVisualFx();
    return switchProfile('story', getSettings());
}

function addStopBattleButton() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;

    const button = document.createElement('button');
    button.id = 'momentum-stop-battle';
    button.type = 'button';
    button.className = 'flex-container flexGap5';
    button.innerHTML = `
        <i class="fa-solid fa-circle-stop fa-fw" aria-hidden="true"></i>
        <span>Momentum: Stop / Reset Battle</span>
    `;
    button.addEventListener('click', stopBattle);
    menu.appendChild(button);

    const chat = document.createElement('button');
    chat.id = 'momentum-chat-battles';
    chat.type = 'button';
    chat.className = 'flex-container flexGap5';
    chat.innerHTML = `
        <i class="fa-solid fa-sliders fa-fw" aria-hidden="true"></i>
        <span>Momentum: This Chat's Battles</span>
    `;
    chat.addEventListener('click', () => openChatBattles().catch((error) => console.error('[Momentum Companion]', error)));
    menu.appendChild(chat);

    const setupBtn = document.createElement('button');
    setupBtn.id = 'momentum-setup-menu';
    setupBtn.type = 'button';
    setupBtn.className = 'flex-container flexGap5';
    setupBtn.innerHTML = `
        <i class="fa-solid fa-stethoscope fa-fw" aria-hidden="true"></i>
        <span>Momentum: Setup Check &amp; Guide</span>
    `;
    setupBtn.addEventListener('click', () => showSetupCheck(getSettings, { onOpenCodex: openPlayerCodex }).catch((error) => console.error('[Momentum Companion]', error)));
    menu.appendChild(setupBtn);

    const codexBtn = document.createElement('button');
    codexBtn.id = 'momentum-codex-menu';
    codexBtn.type = 'button';
    codexBtn.className = 'flex-container flexGap5';
    codexBtn.innerHTML = `
        <i class="fa-solid fa-book-atlas fa-fw" aria-hidden="true"></i>
        <span>Momentum: Open Codex</span>
    `;
    codexBtn.addEventListener('click', () => openPlayerCodex().catch((error) => console.error('[Momentum Companion]', error)));
    menu.appendChild(codexBtn);

    const control = document.createElement('button');
    control.id = 'momentum-master-control';
    control.type = 'button';
    control.className = 'flex-container flexGap5';
    control.innerHTML = `
        <i class="fa-solid fa-microchip fa-fw" aria-hidden="true"></i>
        <span>Momentum: Master Control &amp; Prompts</span>
    `;
    control.addEventListener('click', () => showControlPanel(getSettings).catch((error) => console.error('[Momentum Companion]', error)));
    menu.appendChild(control);

    const carry = document.createElement('button');
    carry.id = 'momentum-continue-chat';
    carry.type = 'button';
    carry.className = 'flex-container flexGap5';
    carry.innerHTML = `
        <i class="fa-solid fa-forward fa-fw" aria-hidden="true"></i>
        <span>Momentum: Continue in a New Chat</span>
    `;
    carry.addEventListener('click', () => continueInNewChat().catch((error) => console.error('[Momentum Companion]', error)));
    menu.appendChild(carry);
}

function bindProfileDropdowns(settings) {
    const dropdowns = document.querySelectorAll('.momentum-profile-select');

    const refresh = () => {
        const profiles = [...getConnectionProfiles()].sort((a, b) => a.name.localeCompare(b.name));
        for (const dropdown of dropdowns) {
            const key = dropdown.dataset.profileSetting;
            const savedChoice = settings.modelSwitcher[key];
            const selectedProfile = resolveConnectionProfile(savedChoice || DEFAULT_SETTINGS.modelSwitcher[key]);
            const placeholder = new Option(profiles.length ? 'Select a Connection Profile' : 'No Connection Profiles yet', '');
            placeholder.disabled = true;
            dropdown.replaceChildren(placeholder, ...profiles.map((profile) => new Option(profile.name, profile.id)));
            dropdown.value = selectedProfile?.id ?? '';
            dropdown.disabled = profiles.length === 0;

            if (selectedProfile && selectedProfile.id !== savedChoice) {
                settings.modelSwitcher[key] = selectedProfile.id;
                saveSettingsDebounced();
            }
        }
    };

    for (const dropdown of dropdowns) {
        dropdown.addEventListener('change', () => {
            settings.modelSwitcher[dropdown.dataset.profileSetting] = dropdown.value;
            saveSettingsDebounced();
        });
    }

    refresh();
    eventSource.on(event_types.APP_READY, refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_CREATED, refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_DELETED, refresh);
}

function bindWorldProfileDropdown(settings) {
    const dropdown = document.getElementById('momentum_world_profile');
    if (!dropdown) return;
    const refresh = () => {
        const profiles = [...getConnectionProfiles()].sort((a, b) => a.name.localeCompare(b.name));
        const same = new Option('Same as the chat (current connection)', '');
        dropdown.replaceChildren(same, ...profiles.map((profile) => new Option(profile.name, profile.id)));
        const exists = profiles.some((profile) => profile.id === settings.world.profile);
        if (settings.world.profile && !exists) {
            const missing = new Option('Missing profile (pick another)', settings.world.profile);
            missing.disabled = true;
            dropdown.append(missing);
        }
        dropdown.value = settings.world.profile ?? '';
    };
    dropdown.addEventListener('change', () => {
        settings.world.profile = dropdown.value;
        saveSettingsDebounced();
    });
    refresh();
    eventSource.on(event_types.APP_READY, refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_CREATED, refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, refresh);
    eventSource.on(event_types.CONNECTION_PROFILE_DELETED, refresh);
}

async function openPlayerCodex() {
    const settings = getSettings();
    if (!settings.enabled) return showSetupCheck(getSettings, { onOpenCodex: openPlayerCodex });
    if (!getContext().getCurrentChatId?.()) {
        toastr.info('Open a character chat to view its Codex.', 'Momentum');
        return;
    }
    const summary = getCodexSummary();
    if (!settings.world.enabled && !summary.hasEntries && !settings.world.seenCodexIntro) {
        settings.world.seenCodexIntro = true;
        saveSettingsDebounced();
        await showTrackerOptions(getSettings, 'manual');
    }
    showCodex({ onTrackingOptions: () => showTrackerOptions(getSettings) });
}

function bindSettingsUI() {
    const settings = getSettings();

    const bindCheckbox = (selector, getter, setter, onChange) => {
        const el = document.querySelector(selector);
        if (!el) return;
        el.checked = Boolean(getter());
        el.addEventListener('change', async () => {
            if (selector === '#momentum_engine_choices' || selector === '#momentum_engine_forgiving') {
                try {
                    await protectHistory();
                } catch (error) {
                    el.checked = Boolean(getter());
                    console.error('[Momentum Companion] Could not preserve turn rules.', error);
                    toastr.error('Could not save campaign history. Setting left unchanged.', 'Momentum');
                    return;
                }
            }
            setter(el.checked);
            saveSettingsDebounced();
            if (onChange) onChange();
        });
    };

    const bindInput = (selector, getter, setter, onChange) => {
        const el = document.querySelector(selector);
        if (!el) return;
        el.value = getter() ?? '';
        let timer = null;
        const flush = () => {
            if (!onChange) return;
            clearTimeout(timer);
            timer = null;
            onChange();
        };
        el.addEventListener('input', () => {
            setter(el.value);
            saveSettingsDebounced();
            if (onChange) {
                clearTimeout(timer);
                timer = setTimeout(flush, 150);
            }
        });
        if (onChange) el.addEventListener('change', flush);
    };

    // Master toggle
    bindCheckbox('#momentum_enabled', () => settings.enabled, (v) => { settings.enabled = v; }, evaluateState);
    document.getElementById('momentum_check')?.addEventListener('click', () => showSetupCheck(getSettings, { onOpenCodex: openPlayerCodex }));
    document.getElementById('momentum_codex')?.addEventListener('click', openPlayerCodex);
    document.getElementById('momentum_restore_hints')?.addEventListener('click', () => {
        delete getSettings().engine.dismissedHints;
        saveSettingsDebounced();
        redrawEngine();
        toastr.info('Play tips restored.', 'Momentum');
    });
    document.getElementById('momentum_control')?.addEventListener('click', () => showControlPanel(getSettings));
    document.getElementById('momentum_guide')?.addEventListener('click', () => showPlayerGuide(getSettings));
    document.getElementById('momentum_debug')?.addEventListener('click', () => showDebugInfo(getSettings).catch((error) => console.error('[Momentum Companion]', error)));

    // Model Switcher
    bindCheckbox('#momentum_ms_enabled', () => settings.modelSwitcher.enabled, (v) => { settings.modelSwitcher.enabled = v; }, evaluateState);
    bindProfileDropdowns(settings);
    bindCheckbox('#momentum_ms_toast', () => settings.modelSwitcher.showToast, (v) => { settings.modelSwitcher.showToast = v; });

    document.querySelectorAll('.momentum-keep-story-class').forEach((cb) => {
        const cls = cb.dataset.class;
        cb.checked = settings.modelSwitcher.keepStoryClasses.includes(cls);
        cb.addEventListener('change', () => {
            const set = new Set(settings.modelSwitcher.keepStoryClasses);
            if (cb.checked) set.add(cls);
            else set.delete(cls);
            settings.modelSwitcher.keepStoryClasses = Array.from(set);
            saveSettingsDebounced();
            evaluateState();
        });
    });

    // Audio
    bindCheckbox('#momentum_audio_enabled', () => settings.audio.enabled, (v) => { settings.audio.enabled = v; }, evaluateState);

    applyVolumeFromSettings(settings);
    const volume = document.getElementById('momentum_audio_volume');
    volume.addEventListener('input', () => {
        settings.audio.volume = Number(volume.value);
        if (settings.audio.volume > 0) settings.audio.muted = false;
        applyVolumeFromSettings(settings);
        saveSettingsDebounced();
    });

    document.querySelectorAll('.momentum-track-input, .momentum-cue-input').forEach((input) => {
        const battleClass = input.dataset.class;
        const group = battleClass ? 'tracks' : 'cues';
        const key = battleClass ?? input.dataset.cue;
        input.value = settings.audio[group][key] ?? '';
        input.addEventListener('input', () => {
            settings.audio[group][key] = input.value;
            saveSettingsDebounced();
        });
        if (battleClass) {
            // Only load a typed URL once the edit is committed.
            input.addEventListener('change', () => {
                if (currentState.battleClass === battleClass) refreshAudio(settings);
            });
        }
        bindAudioSource(input, settings, DEFAULT_SETTINGS.audio.tracks[battleClass]);
    });

    // Visual FX
    bindCheckbox('#momentum_fx_enabled', () => settings.visualFx.enabled, (v) => { settings.visualFx.enabled = v; }, evaluateState);
    const themeSelect = document.getElementById('momentum_fx_theme');
    if (themeSelect) {
        themeSelect.replaceChildren(...Object.entries(VISUAL_THEMES).map(([id, label]) => new Option(label, id)));
        themeSelect.value = resolveVisualTheme(settings.visualFx.theme);
        themeSelect.addEventListener('change', () => {
            settings.visualFx.theme = resolveVisualTheme(themeSelect.value);
            saveSettingsDebounced();
            evaluateState();
        });
    }
    bindCheckbox('#momentum_fx_flash', () => settings.visualFx.encounterFlash, (v) => { settings.visualFx.encounterFlash = v; });
    bindCheckbox('#momentum_fx_shake', () => settings.visualFx.defenseShake, (v) => { settings.visualFx.defenseShake = v; });
    bindCheckbox('#momentum_fx_ambient', () => settings.visualFx.ambientOverlays, (v) => { settings.visualFx.ambientOverlays = v; }, evaluateState);
    bindCheckbox('#momentum_fx_result', () => settings.visualFx.resultEffects, (v) => { settings.visualFx.resultEffects = v; });
    bindCheckbox('#momentum_fx_sides', () => settings.visualFx.blackSides, (v) => { settings.visualFx.blackSides = v; }, evaluateState);

    // Combat engine
    bindCheckbox('#momentum_engine_enabled', () => settings.engine.enabled, (v) => { settings.engine.enabled = v; }, handleChatChanged);
    bindCheckbox('#momentum_engine_send', () => settings.engine.sendOnClick, (v) => { settings.engine.sendOnClick = v; }, redrawEngine);
    bindCheckbox('#momentum_engine_nogameover', () => settings.engine.noGameOver, (v) => { settings.engine.noGameOver = v; }, evaluateState);
    bindCheckbox('#momentum_engine_results', () => settings.engine.showResults, (v) => { settings.engine.showResults = v; }, evaluateState);
    bindCheckbox('#momentum_engine_battlebox', () => settings.engine.battleBox, (v) => { settings.engine.battleBox = v; }, evaluateState);
    bindCheckbox('#momentum_engine_keyboard', () => settings.engine.keyboard, (v) => { settings.engine.keyboard = v; }, redrawEngine);
    bindCheckbox(
        '#momentum_engine_choices',
        () => settings.engine.storyChoices !== false,
        (v) => {
            settings.engine.storyChoices = v;
            setPrompts({ 'momentum-choices': v });
        },
        evaluateState,
    );
    bindCheckbox('#momentum_engine_trim_rules', () => settings.engine.trimRules !== false, (v) => { settings.engine.trimRules = v; }, () => {});
    bindCheckbox('#momentum_engine_deltascene', () => settings.engine.deltaScene !== false, (v) => { settings.engine.deltaScene = v; }, evaluateState);
    bindCheckbox('#momentum_engine_forgiving', () => settings.engine.forgiving !== false, (v) => { settings.engine.forgiving = v; }, evaluateState);
    document.getElementById('momentum_engine_layout_reset')?.addEventListener('click', () => resetHudWindow());
    const skinSelect = document.getElementById('momentum_engine_hudskin');
    if (skinSelect) {
        skinSelect.value = HUD_SKINS.includes(settings.engine.hudSkin) ? settings.engine.hudSkin : ENGINE_DEFAULTS.hudSkin;
        skinSelect.addEventListener('change', () => {
            settings.engine.hudSkin = HUD_SKINS.includes(skinSelect.value) ? skinSelect.value : ENGINE_DEFAULTS.hudSkin;
            saveSettingsDebounced();
            redrawEngine();
        });
    }
    const battleLengthSelect = document.getElementById('momentum_engine_battlelength');
    if (battleLengthSelect) {
        battleLengthSelect.value = BATTLE_LENGTH_MODES.includes(settings.engine.battleLength)
            ? settings.engine.battleLength
            : ENGINE_DEFAULTS.battleLength;
        battleLengthSelect.addEventListener('change', () => {
            settings.engine.battleLength = BATTLE_LENGTH_MODES.includes(battleLengthSelect.value)
                ? battleLengthSelect.value
                : ENGINE_DEFAULTS.battleLength;
            saveSettingsDebounced();
            refreshEngine();
        });
    }
    const battleDensitySelect = document.getElementById('momentum_engine_battledensity');
    if (battleDensitySelect) {
        battleDensitySelect.value = BATTLE_DENSITY_MODES.includes(settings.engine.battleDensity)
            ? settings.engine.battleDensity
            : ENGINE_DEFAULTS.battleDensity;
        battleDensitySelect.addEventListener('change', () => {
            settings.engine.battleDensity = BATTLE_DENSITY_MODES.includes(battleDensitySelect.value)
                ? battleDensitySelect.value
                : ENGINE_DEFAULTS.battleDensity;
            saveSettingsDebounced();
            refreshEngine();
        });
    }
    const shrinkSelect = document.getElementById('momentum_engine_shrink');
    if (shrinkSelect) {
        shrinkSelect.value = SHRINK_MODES.includes(settings.engine.shrinkWhileWriting) ? settings.engine.shrinkWhileWriting : ENGINE_DEFAULTS.shrinkWhileWriting;
        shrinkSelect.addEventListener('change', () => {
            settings.engine.shrinkWhileWriting = shrinkSelect.value;
            saveSettingsDebounced();
            redrawEngine();
        });
    }
    bindInput('#momentum_engine_maxhp', () => settings.engine.baseMaxHp, (v) => { settings.engine.baseMaxHp = Math.max(1, Math.min(999, parseInt(v, 10) || ENGINE_DEFAULTS.baseMaxHp)); }, evaluateState);
    const companionsNote = document.getElementById('momentum_engine_companions_note');
    const updateCompanionsNote = () => {
        if (!companionsNote) return;
        const cap = clampMaxCompanions(settings.engine.maxCompanions ?? ENGINE_DEFAULTS.maxCompanions);
        const maxFoes = maxEnemiesForCompanions(cap);
        const hordeMin = hordeThresholdForCompanions(cap);
        companionsNote.textContent = `${cap === 0 ? 'solo · ' : ''}up to ${maxFoes} ${maxFoes === 1 ? 'enemy' : 'enemies'}, ${hordeMin}+ = horde`;
    };
    bindInput(
        '#momentum_engine_companions',
        () => clampMaxCompanions(settings.engine.maxCompanions ?? ENGINE_DEFAULTS.maxCompanions),
        (v) => {
            settings.engine.maxCompanions = clampMaxCompanions(v === '' ? ENGINE_DEFAULTS.maxCompanions : Number(v));
            updateCompanionsNote();
        },
        evaluateState,
    );
    updateCompanionsNote();
    bindInput('#momentum_engine_currency', () => settings.engine.currency, (v) => { settings.engine.currency = v.trim(); }, evaluateState);
    const prefix=document.getElementById('momentum_tag_prefix');
    prefix.value=settings.engine.tagPrefix;
    prefix.addEventListener('change',()=>{
        settings.engine.tagPrefix=prefix.value;
        saveSettingsDebounced();
        refreshEngine();
    });
    bindInput('#momentum_engine_depth', () => settings.engine.depth, (v) => { settings.engine.depth = Math.max(0, Math.min(4, parseInt(v, 10) || 0)); }, evaluateState);

    // Random encounters (stored under the engine's settings)
    const enc = () => settings.engine.encounters;
    const modeSelect = document.getElementById('momentum_enc_mode');
    const methodSelect = document.getElementById('momentum_enc_method');
    const methodHint = document.getElementById('momentum_enc_method_hint');
    const methodHints = {
        mixed: 'By default, 90% of rolled encounters appear nearby for 2–4 turns and 10% start as enemy ambushes. With automatic ambushes off, all appear on the field.',
        field: 'Every rolled encounter appears nearby for 2–4 turns. Approach, ambush, avoid or wait it out.',
        classic: 'Rolled encounters go straight to battle. Enemy surprise rounds still follow Master Control → Enemy Surprise Ambushes.',
    };
    if (methodSelect) {
        const showMethod = () => {
            methodSelect.value = encounterMethod(enc().method);
            if (methodHint) methodHint.textContent = methodHints[methodSelect.value];
        };
        showMethod();
        methodSelect.addEventListener('change', () => {
            enc().method = encounterMethod(methodSelect.value);
            showMethod();
            saveSettingsDebounced();
            evaluateState();
        });
    }
    const customBox = document.querySelector('.momentum-enc-custom');
    const showCustom = () => customBox?.classList.toggle('displayNone', enc().mode !== 'custom');
    if (modeSelect) {
        modeSelect.value = enc().mode;
        if (!modeSelect.value) modeSelect.value = ENGINE_DEFAULTS.encounters.mode;
        modeSelect.addEventListener('change', () => {
            enc().mode = modeSelect.value;
            saveSettingsDebounced();
            showCustom();
            evaluateState();
        });
    }
    showCustom();
    const intIn = (value, min, max, fallback) => {
        const number = parseInt(value, 10);
        return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
    };
    bindInput('#momentum_enc_conv_chance', () => enc().conversationChance ?? ENGINE_DEFAULTS.encounters.conversationChance, (v) => { enc().conversationChance = intIn(v, 0, 100, ENGINE_DEFAULTS.encounters.conversationChance); }, evaluateState);
    bindInput('#momentum_enc_chance', () => enc().chance, (v) => { enc().chance = intIn(v, 0, 100, ENGINE_DEFAULTS.encounters.chance); }, evaluateState);
    bindCheckbox('#momentum_enc_anywhere', () => enc().anywhere, (v) => { enc().anywhere = v; }, evaluateState);
    bindInput('#momentum_enc_cooldown', () => enc().cooldown, (v) => { enc().cooldown = intIn(v, 0, 50, ENGINE_DEFAULTS.encounters.cooldown); }, evaluateState);
    bindCheckbox('#momentum_enc_gender', () => enc().pickGender, (v) => { enc().pickGender = v; }, evaluateState);
    bindInput('#momentum_enc_themes', () => enc().themes, (v) => { enc().themes = v; }, evaluateState);

    // NSFW battles (stored under the engine's settings)
    const nsfw = () => settings.engine.nsfw;
    const showNsfw = () => {
        const on = Boolean(nsfw().enabled);
        document.querySelector('.momentum-nsfw-body')?.classList.toggle('momentum-dim', !on);
        document.querySelector('.momentum-enc-general')?.classList.toggle('displayNone', on);
        document.querySelector('.momentum-enc-nsfw-note')?.classList.toggle('displayNone', !on);
        const noGoEl = document.getElementById('momentum_engine_nogameover');
        if (noGoEl) {
            noGoEl.checked = Boolean(on || settings.engine.noGameOver);
            noGoEl.disabled = on;
        }
    };
    bindCheckbox('#momentum_nsfw_enabled', () => nsfw().enabled, (v) => { nsfw().enabled = v; }, () => { showNsfw(); evaluateState(); });
    const femaleEl = document.getElementById('momentum_nsfw_female');
    const femaleLabel = document.getElementById('momentum_nsfw_female_val');
    const showFemale = () => {
        const female = Number(nsfw().female ?? 50);
        if (femaleLabel) femaleLabel.textContent = `${female}% female · ${100 - female}% male`;
    };
    if (femaleEl) {
        femaleEl.value = String(nsfw().female ?? 50);
        femaleEl.addEventListener('input', () => {
            nsfw().female = intIn(femaleEl.value, 0, 100, 50);
            showFemale();
            saveSettingsDebounced();
            scheduleEvaluate();
        });
    }
    showFemale();
    if (Array.isArray(nsfw().off)) {
        const migrated = migrateNsfwOff(nsfw().off);
        if (migrated.join('\n') !== nsfw().off.join('\n')) {
            nsfw().off = migrated;
            saveSettingsDebounced();
        }
    }
    const list = document.getElementById('momentum_nsfw_list');
    const count = document.getElementById('momentum_nsfw_count');
    const showCount = () => {
        const off = new Set(nsfw().off ?? []);
        if (count) count.textContent = `${NSFW_THEMES.filter((t) => !off.has(t.text)).length} of ${NSFW_THEMES.length} on`;
    };
    const setOff = (off) => {
        nsfw().off = [...off];
        saveSettingsDebounced();
        showCount();
        evaluateState();
    };
    if (list) {
        const off = new Set(nsfw().off ?? []);
        list.replaceChildren(...NSFW_THEMES.map((theme) => {
            const label = document.createElement('label');
            label.className = 'checkbox_label momentum-nsfw-theme';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.checked = !off.has(theme.text);
            box.dataset.theme = theme.text;
            box.addEventListener('change', () => {
                const current = new Set(nsfw().off ?? []);
                if (box.checked) current.delete(theme.text);
                else current.add(theme.text);
                setOff(current);
            });
            const text = document.createElement('span');
            text.textContent = theme.text === VANILLA_THEME ? `${theme.text} ×${theme.weight}` : theme.text;
            label.append(box, text);
            return label;
        }));
    }
    const tickAll = (on) => {
        list?.querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = on; });
        setOff(on ? [] : NSFW_THEMES.map((t) => t.text));
    };
    document.getElementById('momentum_nsfw_all')?.addEventListener('click', () => tickAll(true));
    document.getElementById('momentum_nsfw_none')?.addEventListener('click', () => tickAll(false));
    showCount();
    bindInput('#momentum_nsfw_mine', () => nsfw().mine, (v) => { nsfw().mine = v; }, evaluateState);
    showNsfw();

    // World trackers
    const clampInt = (value, min, max, fallback) => {
        const number = parseInt(value, 10);
        return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
    };
    bindCheckbox('#momentum_world_enabled', () => settings.world.enabled, (v) => { settings.world.enabled = v; }, evaluateState);
    // A click previews the schedule. Applying it dispatches change directly.
    document.getElementById('momentum_world_enabled')?.addEventListener('click', event => {
        event.preventDefault();
        showTrackerOptions(getSettings, event.currentTarget.checked);
    });
    bindCheckbox('#momentum_world_autoMerge', () => settings.world.autoMerge !== false, v => { settings.world.autoMerge = v; }, refreshWorld);
    for (const key of ['trackAlife', 'trackProfiles', 'trackNews']) {
        bindCheckbox('#momentum_world_' + key, () => settings.world[key] !== false, v => { settings.world[key] = v; }, evaluateState);
    }
    bindInput('#momentum_world_frequency', () => settings.world.frequency, (v) => { settings.world.frequency = clampInt(v, 0, 50, WORLD_DEFAULTS.frequency); }, refreshWorld);
    bindWorldProfileDropdown(settings);
    bindInput('#momentum_world_context', () => settings.world.contextMessages, (v) => { settings.world.contextMessages = clampInt(v, 1, 30, WORLD_DEFAULTS.contextMessages); });
    bindInput('#momentum_world_tokens', () => settings.world.maxTokens, (v) => { settings.world.maxTokens = clampInt(v, 200, 16000, WORLD_DEFAULTS.maxTokens); });
    bindCheckbox('#momentum_world_inject', () => settings.world.injectPrompt, (v) => { settings.world.injectPrompt = v; }, refreshWorld);
    bindInput('#momentum_world_depth', () => settings.world.depth, (v) => { settings.world.depth = clampInt(v, 0, 10, WORLD_DEFAULTS.depth); }, refreshWorld);
    bindCheckbox('#momentum_world_wait', () => settings.world.waitForUpdate, (v) => { settings.world.waitForUpdate = v; });
    bindCheckbox('#momentum_world_sheets', () => settings.world.readSheets, (v) => { settings.world.readSheets = v; }, evaluateState);
    bindCheckbox('#momentum_world_bar', () => settings.world.showBar, (v) => { settings.world.showBar = v; }, () => {
        refreshWorld();
        redrawEngine();
    });
}

/**
 * Migrates older saved defaults once when upgrading from earlier versions.
 * v2: clear preset currency ("G") and switch "anywhere" to "normal".
 * v3: rename the legacy 0.2.0 "Bandits" encounter theme line to "Thugs".
 * v4: raise default normal-mode post-fight encounter cooldown from 2 to 5 story replies.
 * v5: ensure noGameOver defaults to off unless NSFW battles are enabled.
 */
function migrateDefaults(settings) {
    const version = Number(settings.defaultsVersion ?? 0);
    if (version >= 5) return;
    const engine = settings.engine ?? {};
    if (version < 2) {
        if (engine.currency === 'G') engine.currency = '';
        if (engine.encounters?.mode === 'anywhere') {
            engine.encounters.mode = 'normal';
            engine.encounters.anywhere = false;
            engine.encounters.cooldown = 5;
        }
    }
    if (version < 3 && typeof engine.encounters?.themes === 'string') {
        engine.encounters.themes = engine.encounters.themes.replace(/^(\s*)Bandits(?=\s*(?:[x×]\s*\d+)?\s*$)/gim, '$1Thugs');
    }
    if (version < 4 && engine.encounters?.mode === 'normal' && Number(engine.encounters.cooldown) === 2) {
        engine.encounters.cooldown = 5;
    }
    if (version < 5 && !engine.nsfw?.enabled) {
        engine.noGameOver = false;
    }
    settings.defaultsVersion = 5;
    saveSettingsDebounced();
}

async function init() {
    applyMasterVisualStyles();
    migrateDefaults(getSettings());
    setTrackingOptionsHandler(() => showTrackerOptions(getSettings));
    initEngine(getSettings, {
        onCodex: openPlayerCodex,
        codexInfo: getCodexSummary,
        onCheck: () => showSetupCheck(getSettings, { onOpenCodex: openPlayerCodex }),
        onControl: () => showControlPanel(getSettings),
        onPrompts: () => showPromptEditor(getSettings),
        onGuide: () => showPlayerGuide(getSettings),
        zone: getWorldZone,
        scene: getWorldScene,
        onFixSaved: refreshWorld,
        continueChat: continueInNewChat,
        debug: () => showDebugInfo(getSettings),
    });
    initWorld(getSettings, {
        inCombat: () => Boolean(currentState.inCombat),
        npcInfo: engineNpcInfo,
        spottedEncounter: engineSpottedEncounter,
        onIdentity: refreshEngine,
        onFix: applyEngineFix,
    });
    globalThis.momentumInterceptor = momentumInterceptor;
    addStopBattleButton();

    try {
        const res = await fetch(new URL('./settings.html', import.meta.url));
        if (res.ok) {
            const html = await res.text();
            const container = document.getElementById('extensions_settings');
            if (container) {
                container.insertAdjacentHTML('beforeend', html);
                bindSettingsUI();
            }
        }
    } catch (err) {
        console.error('[Momentum Companion] Failed to load settings.html:', err);
    }

    eventSource.on(event_types.MESSAGE_RECEIVED, recordReplyRules);
    eventSource.on(event_types.MESSAGE_RECEIVED, scheduleEvaluate);
    eventSource.on(event_types.MESSAGE_RECEIVED, onWorldMessageReceived);
    eventSource.on(event_types.MESSAGE_SWIPED, scheduleEvaluate);
    eventSource.on(event_types.MESSAGE_DELETED, restoreState);
    eventSource.on(event_types.CHAT_CHANGED, handleChatChanged);
    if (event_types.CHAT_COMPLETION_PROMPT_READY) eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, gateRulePrompts);
    eventSource.on(event_types.MESSAGE_EDITED, restoreState);
    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, scheduleEvaluate);
    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, scheduleEvaluate);
    eventSource.on(event_types.USER_MESSAGE_RENDERED, redrawEngine);
    eventSource.on(event_types.MESSAGE_UPDATED, redrawEngine);
    eventSource.on(event_types.MORE_MESSAGES_LOADED, redrawEngine);

    resetProfileState();
    console.log('[Momentum Companion] Loaded.');
}

jQuery(async () => {
    await init();
});
