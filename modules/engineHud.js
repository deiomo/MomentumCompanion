import { ENCOUNTER_METHODS } from './engine/encounters.js';
import { offensiveLabel } from './engine/offensiveItems.js';
import * as M from './engine/momentum.js';
// Draws the engine's battle HUD above the chat box and the result lines under messages.
// Everything is built with DOM calls and textContent: names come from the AI.

import { activeEnemies, characterStatsActive, isImprovisedProp, canMoveToPosition, currentActor, eligibleTalkPartners, eligibleTeamPartners, ensureEquipment, ensurePresetSkills, findMember, getLv, getMaxCompanions, getMemberLv, memberAtkBonus, memberDefBonus, memberEffectiveStats, memberFightPower, memberRangedBonus, openingItemAttempt, parseFixCommand, recapLine } from './engine/core.js';
import { canBuildResolve, statusCombosEnabled, DEF_MITIGATION_PER_POINT, defGuardMultiplier, detectEnemyAttackSynergy, detectStatBuild, EQUIP_SLOTS, EQUIP_TIERS, formatGearStats, innateDefMitigation, maxStatForLv, MIN_STAT_VALUE, money, POS_LABELS, SLOT_ICONS, SLOT_LABELS, spdDefenseMomentumBonus, spdFleeBonus, STAT_BUILD_LABELS, STAT_BUILDS, STAT_KEYS, STAT_LABELS, statBudgetForLv, statusInfo, teamResolveCapMultiplier, teamSkillMultiplier, unspentStatPoints, usableCoverProps, XP_PER_LV_STEP } from './engine/rules.js';
import { describeDefense, recentDefenses as defenseHistory } from './engine/defense.js';
import { findShopForScene } from './engine/shops.js';
import { placeHud } from './hudWindow.js';
import { activeSpottedEncounter, hasSceneState, renderSceneBadges, sceneState, spottedCountdown } from './sceneBadges.js';
import { notifyHudCutout } from './visualFx.js';
import { MASTER_CONFIG } from './masterConfig.js';

const HUD_ID = 'momentum-hud';
// Result breakdowns the player opened, by message, line and text.
const openDetails = new Set();
const renderedResults = new WeakMap();
const ui = {
    choicesClosed: null,
    statusOpen: null,
    menu: null,
    turnKey: null,
    detailsOpen: false,
    chatOpen: false,
    recapClosed: null,
    focusKey: null,
    viaKeyboard: false,
    equipMember: null,
    targetEnemy: null,
    skillTarget: null,
    skillTier: null,
    teamPartners: [],
    talkPartners: [],
    talkTarget: null,
    itemPick: null,
    itemRecipient: null,
    extrasOpen: false,
    stagedPos: null,
    stagedSpot: null,
    draftText: '',
    addGearOpen: false,
    addGearSlot: 'weapon',
    addGearTier: 'auto',
    addGearName: '',
    addItemOpen: false,
    addItemKind: 'auto',
    addItemQty: 1,
    addItemName: '',
    addSkillOpen: false,
    addSkillTier: 0,
    addSkillScope: 'enemy',
    addSkillName: '',
    addSkillDesc: '',
    editClothingOpen: false,
    clothingDraft: null,
};

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function button(label, className, onClick, { disabled = false, title = '' } = {}) {
    const node = el('button', className, label);
    node.type = 'button';
    node.disabled = disabled;
    if (title) node.title = title;
    node.addEventListener('click', onClick);
    return node;
}

function actionLabel(node, autoSend) {
    const label = autoSend && lastArgs?.sendOnClick ? 'Send' : 'Draft';
    node.append(el('span', 'momentum-action-kind', label));
    if (node.getAttribute('aria-label')) node.setAttribute('aria-label', label + ' ' + node.getAttribute('aria-label'));
}

function offerHint(parent, key, message) {
    if (!lastArgs?.onDismissHint || lastArgs.hints[key]) return;
    const line = el('div', 'momentum-play-tip');
    line.append(el('span', '', message), button('Got it', 'momentum-hud-toggle', () => lastArgs.onDismissHint(key)));
    parent.append(line);
}

async function submitTurn(send, command) {
    const turn = ui.turnKey;
    const draft = ui.draftText;
    if (await send(command, true) === false || ui.turnKey !== turn || ui.draftText !== draft) return;
    ui.draftText = '';
    ui.skillTier = null;
    ui.teamPartners = [];
    ui.talkPartners = [];
    ui.stagedPos = null;
    ui.stagedSpot = null;
}

function commandButton(label, className, onClick, options = {}, cmdKey = label) {
    const node = button('', `momentum-menu-btn ${className}`.trim(), onClick, options);
    node.append(el('span', 'momentum-menu-label', label));
    node.setAttribute('aria-label', label);
    node.dataset.momentumKey = `cmd:${cmdKey}`;
    return node;
}

function optionButton(label, onClick, { className = '', ...options } = {}) {
    const node = button('', `momentum-option ${className}`.trim(), onClick, options);
    node.append(el('span', 'momentum-opt-label', label));
    if (node.classList.contains('momentum-submit-btn') || node.classList.contains('momentum-choice') ||
        node.classList.contains('momentum-send')) actionLabel(node, true);
    if (node.classList.contains('momentum-draft')) actionLabel(node, false);
    return node;
}

/** A top-row label with a shorter form for phones (style.css shows one or the other). */
function setLabel(node, long, short) {
    node.textContent = '';
    node.append(el('span', 'momentum-long', long), el('span', 'momentum-short', short));
    node.setAttribute('aria-label', long);
    return node;
}

const ENCOUNTER_LABELS = { off: 'Off', normal: 'Normal', anywhere: 'Anywhere', chaos: 'Chaos', custom: 'Custom' };
const HUD_BATTLE_LENGTH_LABELS = {
    match: 'Match story',
    short: 'Short (<4 ¶)',
    adaptive_short: 'Adaptive Short',
    medium: 'Medium (<8 ¶)',
    adaptive_medium: 'Adaptive Medium',
    long: 'Long (4–12+ ¶)',
    adaptive_long: 'Adaptive Long',
    open: 'No set limit',
};

const HUD_BATTLE_DENSITY_LABELS = {
    match: 'Match story',
    minimal: 'Minimal (1–2)',
    light: 'Light (2–3)',
    standard: 'Standard (2–5)',
    full: 'Full (3–8)',
    dense: 'Dense (8+)',
    adaptive: 'Adaptive',
    none: 'Off',
};
const SIMPLE_COMBINED_HINTS = {
    match: 'Follow your active Simple Response Length toggle (length & paragraph density)',
    short: 'WBU Short + Minimal density (<4 paragraphs, 1–2 sentences each)',
    adaptive_short: 'WBU Adaptive Short + Light density (2–3 sentences per paragraph)',
    medium: 'WBU Medium + Standard density (<8 paragraphs, 2–5 sentences each)',
    adaptive_medium: 'WBU Adaptive Medium + Standard density (2–5 sentences per paragraph)',
    long: 'WBU Long + Dense paragraphs (4–12+ paragraphs, 8+ sentences each)',
    adaptive_long: 'WBU Adaptive Long + Full density (3–8 sentences per paragraph)',
    open: 'WBU Open + Adaptive density (scales paragraphs & sentences with the combat beat)',
};

function renderChatPanel(chat, { inCombat = false } = {}) {
    const simplePreset = Boolean(chat.simplePreset);
    const box = el('div', 'momentum-chat-panel');
    box.append(el('div', 'momentum-hud-label', inCombat ? 'BATTLE PROSE LENGTH · THIS CHAT' : "THIS CHAT'S BATTLES & QUICK TOOLS"));
    const nav = el('div', 'momentum-chat-choices');
    if (chat.onFullSettings) nav.append(button('All chat battle settings & rewards', 'momentum-hud-toggle', chat.onFullSettings));
    if (!inCombat && chat.onSetupCheck) nav.append(button('Setup Check', 'momentum-hud-toggle', chat.onSetupCheck));
    if (!inCombat && chat.onMasterControl) nav.append(button('Master Control', 'momentum-hud-toggle', chat.onMasterControl));
    if (chat.onPlayerGuide) nav.append(button('How to Play', 'momentum-hud-toggle', chat.onPlayerGuide));
    if (nav.children.length) box.append(nav);
    if (chat.overridden) box.append(el('div', 'momentum-hint', 'This chat has overrides. Choose Settings on a row to use your global default again.'));
    const row = (label, key, options, titles = null) => {
        const line = el('div', 'momentum-chat-row');
        line.append(el('span', 'momentum-chat-label', label));
        const group = el('div', 'momentum-chat-choices');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', label);
        const curChoice = chat.choices?.[key] ?? 'default';
        for (const [value, text] of options) {
            const selected = curChoice === value;
            const hint = titles?.[value];
            const choice = button(
                text,
                `momentum-chip${selected ? ' is-selected' : ''}`,
                () => chat.onChoice(key, value),
                hint ? { title: hint } : undefined,
            );
            choice.setAttribute('aria-pressed', String(selected));
            choice.dataset.momentumKey = `chat:${key}:${value}`;
            group.append(choice);
        }
        line.append(group);
        box.append(line);
    };
    const defaultLenLabel = HUD_BATTLE_LENGTH_LABELS[chat.defaults?.battleLength] ?? 'Match story';
    row(
        'Battle response length',
        'battleLength',
        [
            ['default', `Settings (${defaultLenLabel})`],
            ['match', 'Match story'],
            ['short', 'Short (<4 ¶)'],
            ['adaptive_short', 'Adaptive Short'],
            ['medium', 'Medium (<8 ¶)'],
            ['adaptive_medium', 'Adaptive Medium'],
            ['long', 'Long (4–12+ ¶)'],
            ['adaptive_long', 'Adaptive Long'],
            ['open', 'No set limit'],
        ],
        simplePreset ? SIMPLE_COMBINED_HINTS : null,
    );
    if (!simplePreset) {
        const defaultDenLabel = HUD_BATTLE_DENSITY_LABELS[chat.defaults?.battleDensity] ?? 'Match story';
        row('Battle paragraph density', 'battleDensity', [
            ['default', `Settings (${defaultDenLabel})`],
            ['match', 'Match story'],
            ['minimal', 'Minimal (1–2)'],
            ['light', 'Light (2–3)'],
            ['standard', 'Standard (2–5)'],
            ['full', 'Full (3–8)'],
            ['dense', 'Dense (8+)'],
            ['adaptive', 'Adaptive'],
            ['none', 'Off'],
        ]);
    }
    if (!inCombat) {
        row('Random encounters', 'encounters', [
            ['default', `Settings (${ENCOUNTER_LABELS[chat.defaults?.encounters] ?? chat.defaults?.encounters ?? 'Normal'})`],
            ['off', 'Off'],
            ['normal', 'Normal'],
            ['anywhere', 'Anywhere'],
            ['chaos', 'Chaos'],
        ]);
        row('Encounter Method', 'encounterMethod', [
            ['default', `Settings (${ENCOUNTER_METHODS[chat.defaults?.encounterMethod] ?? 'Mixed'})`],
            ...Object.entries(ENCOUNTER_METHODS),
        ]);
        row('NSFW battles', 'nsfw', [
            ['default', `Settings (${chat.defaults?.nsfw ? 'On' : 'Off'})`],
            ['on', 'On'],
            ['off', 'Off'],
        ]);
    }
    return box;
}

function recapOutcomeLabel(outcome) {
    const b = MASTER_CONFIG.uiText?.banners ?? {};
    const map = {
        victory: b.recapVictory ?? 'VICTORY',
        truce: b.recapTruce ?? 'TRUCE',
        escape: b.recapEscape ?? 'ESCAPED',
        defeat: b.recapDefeat ?? 'DEFEATED',
        surrender: b.recapSurrender ?? 'SURRENDERED',
    };
    return map[outcome] ?? outcome.toUpperCase();
}

/** The after-battle recap: shown until the next reply, or until you close it. */
function renderRecap(state, keyboard) {
    const after = state.aftermath;
    const recap = after.recap;
    const box = el('div', `momentum-recap is-${recap.outcome}`);
    box.setAttribute('role', 'status');
    box.setAttribute('aria-label', `Battle recap: ${recapLine(recap)}`);
    const head = el('div', 'momentum-battle-head');
    const isInstantAmbush = Boolean(after.instantAmbush || recap.instantAmbush);
    head.append(
        el(
            'span',
            'momentum-recap-outcome',
            isInstantAmbush ? '⚡ INSTANT AMBUSH VICTORY' : recapOutcomeLabel(recap.outcome),
        ),
    );
    head.append(
        el(
            'span',
            'momentum-round',
            isInstantAmbush
                ? `${recap.cls} · INSTANT WIN`
                : `${recap.cls} · ${recap.rounds} ${recap.rounds === 1 ? 'ROUND' : 'ROUNDS'}`,
        ),
    );
    box.append(head);
    const loot = after.xp ? ['+' + after.xp + ' XP'] : [];
    if (after.gold) loot.push(`+${money(after.gold, state.currency)}`);
    if (after.drop) loot.push(MASTER_CONFIG.uiText?.banners?.itemDropNote ?? 'Something dropped!');
    if (loot.length) box.append(el('div', 'momentum-recap-loot', loot.join(' · ')));
    const grid = el('div', 'momentum-recap-grid');
    for (const [label, value] of [
        ['DEALT', recap.dealt],
        ['TAKEN', recap.taken],
        ['HEALED', recap.healed],
        ['ITEMS', recap.items],
        ['DOWNED', recap.downs],
    ]) {
        const cell = el('div', 'momentum-recap-cell');
        cell.append(el('span', 'momentum-recap-num', String(value)), el('span', 'momentum-recap-label', label));
        grid.append(cell);
    }
    box.append(grid);
    for (const [label, names] of [
        ['YIELDED', recap.yielded ?? []],
        ['FLED', recap.fled ?? []],
        ['DEFEATED', recap.defeated ?? []],
        ['KILLED', recap.killed ?? []],
    ]) {
        if (!names.length) continue;
        const line = el('div', 'momentum-recap-foes');
        line.append(el('span', 'momentum-recap-label', label), el('span', '', ` ${names.join(', ')}`));
        box.append(line);
    }
    const close = button(
        'OK',
        'momentum-hud-toggle momentum-recap-close',
        () => {
            ui.recapClosed = recapKey(after);
            refreshHud();
        },
        { title: 'Close the recap (it is also under the reply)' },
    );
    close.dataset.momentumKey = 'recap-ok';
    if (keyboard) close.title += ' · Esc';
    box.append(close);
    return box;
}

function recapKey(after) {
    return `${after.at ?? ''}|${recapLine(after.recap)}`;
}

/** The numbered choices the last story reply ended with, as buttons. */
function renderChoices(choices, send) {
    const box = el('div', 'momentum-choices');
    const head = el('div', 'momentum-choices-head');
    head.append(el('span', 'momentum-hud-label', MASTER_CONFIG.uiText?.headers?.choicesTitle ?? 'WHAT WILL YOU DO?'));
    const close = button(
        '×',
        'momentum-hud-toggle momentum-choices-close',
        () => {
            ui.choicesClosed = choices.key;
            refreshHud();
        },
        { title: 'Hide these choices' },
    );
    close.setAttribute('aria-label', 'Hide these choices');
    head.append(close);
    box.append(head);
    offerHint(box, 'choices', MASTER_CONFIG.uiText?.tips?.choices ?? 'Choose an option, type its number, or write your own action in chat.');
    const list = el('div', 'momentum-option-list');
    choices.list.forEach((choice, n) => {
        const label = choice.length > 140 ? choice.slice(0, 139) + '…' : choice;
        const option = optionButton(`${n + 1}. ${label}`, () => send(choice, true), {
            className: 'momentum-choice',
            title: choice,
        });
        list.append(option);
    });
    box.append(list);
    return box;
}

function bar(value, max, className) {
    const outer = el('div', `momentum-bar ${className}`);
    const inner = el('div', 'momentum-bar-fill');
    inner.style.width = `${max > 0 ? Math.round((Math.max(0, value) / max) * 100) : 0}%`;
    outer.append(inner);
    outer.setAttribute('role', 'img');
    outer.setAttribute('aria-label', `${value} of ${max}`);
    return outer;
}

/**
 * Status chips; tapping one explains it underneath (ui.statusOpen remembers which).
 * @returns {HTMLElement|null}
 */
function statusChips(entity, isEnemy, allowAdapt = true) {
    const entries = Object.entries(entity.statuses ?? {});
    const adapt = allowAdapt && isEnemy && entity.state === 'active' && entity.adapt?.active ? entity.adapt : null;
    if (!entries.length && !adapt) return null;
    const box = el('div', 'momentum-status');
    if (adapt) {
        const key = `e|${entity.name}|ADAPTED`;
        const open = ui.statusOpen === key;
        const explain = `Takes ×0.7 damage and max 1t status from ${adapt.label} skills. Hit with any different SKILL approach to break this stance.`;
        const chip = button(
            `ADAPTED: ${adapt.label}`,
            `momentum-status-chip momentum-adapt-chip${open ? ' is-open' : ''}`,
            () => {
                ui.statusOpen = open ? null : key;
                ui.focusKey = `status:${key}`;
                refreshHud();
            },
            { title: `ADAPTED (${adapt.label}): ${explain}` },
        );
        chip.dataset.momentumKey = `status:${key}`;
        chip.setAttribute('aria-expanded', String(open));
        chip.setAttribute('aria-label', `Adapted against ${adapt.label} skills. Explain`);
        box.append(chip);
        if (open) {
            box.append(el('div', 'momentum-status-info', `ADAPTED: ${adapt.label} (${entity.name}): ${explain}`));
        }
    }
    for (const [name, turns] of entries) {
        const key = `${isEnemy ? 'e' : 'p'}|${entity.name}|${name}`;
        const open = ui.statusOpen === key;
        const chip = button(
            `${name} ${turns}t`,
            `momentum-status-chip${open ? ' is-open' : ''}`,
            () => {
                ui.statusOpen = open ? null : key;
                ui.focusKey = `status:${key}`;
                refreshHud();
            },
            { title: `${name}: ${statusInfo(name, isEnemy)}` },
        );
        chip.dataset.momentumKey = `status:${key}`;
        chip.setAttribute('aria-expanded', String(open));
        chip.setAttribute('aria-label', `${name}, ${turns} turn${turns > 1 ? 's' : ''} left. Explain`);
        box.append(chip);
        if (open) {
            const left = `${turns} turn${turns > 1 ? 's' : ''} left`;
            box.append(el('div', 'momentum-status-info', `${name} (${entity.name}, ${left}): ${statusInfo(name, isEnemy)}`));
        }
    }
    return box;
}

function renderSummary(state, { captive = false, spotted = null } = {}) {
    const pc = state.party[0];
    const box = el('span', 'momentum-hud-summary');
    const spotPill = spotted
        ? (() => {
              const t = Math.max(1, spotted.turnsLeft ?? 1);
              const node = el('span', 'momentum-hud-spotted-pill', `👁 Spotted · ${spottedCountdown(spotted)}`);
              node.title = spotted.label
                  ? `Encounter Spotted (${spotted.label}): ${t} ${t === 1 ? 'turn' : 'turns'} until leaving`
                  : `Encounter Spotted: ${t} ${t === 1 ? 'turn' : 'turns'} until leaving`;
              return [el('span', 'momentum-hud-sep', '·'), node];
          })()
        : [];
    box.append(
        el('span', 'momentum-hud-crest', '✦'),
        el('span', 'momentum-hud-pc', pc.name),
        levelBadge(getLv(state), getLv(state)),
        el('span', 'momentum-hud-hp', `HP ${pc.hp}/${pc.maxHp}`),
        ...(state.gameOver ? [el('span', 'momentum-hud-sep', '·'), el('span', 'momentum-down', 'GAME OVER')] : []),
        ...(captive ? [el('span', 'momentum-hud-sep', '·'), el('span', 'momentum-hud-captive', '🔒 CAPTIVE')] : []),
        ...spotPill,
        el('span', 'momentum-hud-sep', '·'),
        el('span', 'momentum-hud-mom', `${pc.momentum}M`),
        el('span', 'momentum-hud-sep momentum-long', '·'),
        el(
            'span',
            'momentum-hud-meta momentum-long',
            `${state.xp}/${XP_PER_LV_STEP * state.level} XP${state.gold || state.currency ? ` · ${money(state.gold, state.currency)}` : ''}`,
        ),
    );
    return box;
}

function renderStoryPartyStrip(state) {
    const companions = state.party.slice(1);
    if (!companions.length) return null;
    const pcLv = getLv(state);
    const bar = el('div', 'momentum-story-party');
    for (const member of companions) {
        const mLv = getMemberLv(member, state);
        const pill = el('span', `momentum-story-ally${member.downed ? ' is-down' : ''}`);
        pill.append(
            el('span', 'momentum-name', member.name),
            levelBadge(mLv, pcLv),
            el('span', 'momentum-num', member.downed ? 'DOWNED' : `${member.hp}/${member.maxHp}`),
        );
        bar.append(pill);
    }
    return bar;
}

function renderSpottedEncounterBar(spotted, state, { send = null, writing = false, onFix = null } = {}) {
    const turns = Math.max(1, spotted.turnsLeft ?? 1);
    const bar = el('div', `momentum-hud-spotted${turns === 1 ? ' is-final' : ''}`);
    bar.setAttribute('role', 'status');
    bar.dataset.turnsLeft = String(turns);

    const main = el('div', 'momentum-hud-spotted-main');
    main.append(el('span', 'momentum-hud-spotted-icon', '👁'));
    // Remaining turns already appear in the scene badge above the actions.
    const labelText = spotted.label || 'Nearby enemies';
    main.append(el('span', 'momentum-hud-spotted-title', labelText));
    if (getLv(state) >= 2) {
        if (spotted.cls === 'MINI-BOSS') {
            main.append(el('span', 'momentum-hud-spotted-tier', 'MINI-BOSS'));
        }
        const tierBadge = {
            veteran: ['VETERAN +2 LV', 'is-veteran'],
            seasoned: ['SEASONED +1 LV', 'is-seasoned'],
            rookie: ['ROOKIE -1 LV', 'is-rookie'],
        }[spotted.tier];
        if (tierBadge) {
            main.append(el('span', `momentum-hud-spotted-tier ${tierBadge[1]}`, tierBadge[0]));
        }
    }
    bar.append(main);

    const actions = el('div', 'momentum-hud-spotted-actions');
    const targetWords = spotted.label || 'the spotted foes';
    const pc = state.party[0];
    const eq = ensureEquipment(pc ?? {});
    const preferRanged = Boolean(eq.ranged && (!eq.weapon || (eq.ranged.atk ?? 0) >= (eq.weapon.atk ?? 0)));
    const ambushDraft = preferRanged
        ? `From cover, I ambush ${targetWords} with ${eq.ranged.name} and open fire before they spot us!`
        : eq.weapon
          ? `From cover, I ambush ${targetWords} with ${eq.weapon.name} and strike first before they spot us!`
          : `From cover, I ambush ${targetWords} and strike first before they spot us!`;
    const quick = (label, draft, key, title) => {
        const btn = button('', 'momentum-hud-toggle momentum-spotted-btn', () => send?.(draft, false), {
            disabled: writing || !send,
            title,
        });
        btn.dataset.momentumKey = key;
        btn.append(el('span', '', label));
        actionLabel(btn, false);
        return btn;
    };
    actions.append(
        quick(
            '⚔ Ambush',
            ambushDraft,
            'spot:ambush',
            'Draft a pre-emptive ambush into the chat box (+25 Momentum, foes start OFF-BALANCE; edit or press Send)',
        ),
        quick(
            '👣 Sneak Away',
            `We stay out of sight and quietly sneak past ${targetWords}.`,
            'spot:sneak',
            'Draft sneaking past / slipping away unseen into the chat box (edit or press Send)',
        ),
        quick(
            '⏳ Wait Out',
            `We stay hidden behind cover and wait for ${targetWords} to move on.`,
            'spot:wait',
            'Draft waiting them out from hiding into the chat box (edit or press Send)',
        ),
    );
    const items = state.inventory.filter(it => it.offense && it.qty > 0 && !it.slot);
    if (items.length && !pc?.downed) {
        const picker = el('details', 'momentum-item-ambush');
        picker.append(el('summary', '', 'Draft item ambush'));
        picker.append(el('div', 'momentum-hint', 'Check the target before sending. Name one enemy or use “all enemies” for an area item.'));
        for (const item of items) {
            const aim = spotted.label || (item.offense === 'area' ? 'all enemies' : '');
            const draft = `From cover I throw my ${item.name} at ` + (aim ? aim + '.' : '');
            const attempt = openingItemAttempt(state, draft);
            if (!attempt?.offensive || attempt.description !== item.name) continue;
            picker.append(quick(`${item.name} ×${item.qty}`, draft, 'spot:item:' + item.name, 'Draft an opening throw. Check the target before sending.'));
        }
        if (picker.children.length > 2) actions.append(picker);
    }
    if (onFix) {
        const dismiss = button('Dismiss encounter', 'momentum-hud-toggle momentum-spotted-dismiss', () => onFix({ op: 'evade' }), {
            disabled: writing,
            title: 'Dismiss spotted encounter (/momentum evade)',
        });
        dismiss.setAttribute('aria-label', 'Dismiss spotted encounter');
        dismiss.dataset.momentumKey = 'spot:dismiss';
        actions.append(dismiss);
    }
    bar.append(actions);
    return bar;
}

function gaugeRow(label, readout, value, max, barClass) {
    const wrap = el('div', 'momentum-gauge');
    const head = el('div', 'momentum-gauge-head');
    head.append(el('span', 'momentum-gauge-label', label), el('span', 'momentum-num', readout));
    wrap.append(head, bar(value, max, barClass));
    return wrap;
}

/** Scene State strip on the HUD: location · date/time/weather · Zone · Activity · Freedom (when the World Bar is hidden). */
function renderSceneStateBar(scene, { onFix = null, showLocation = true, spotted = null } = {}) {
    const bar = el('div', 'momentum-hud-scene-bar');
    if (showLocation && scene?.location) bar.append(el('span', 'momentum-hud-scene-where', String(scene.location)));
    const meta = [scene?.date, scene?.time, scene?.weather].filter(Boolean).join(' · ');
    if (meta) bar.append(el('span', 'momentum-hud-scene-meta', meta));
    bar.append(renderSceneBadges(scene, { onFix, spotted }));
    return bar;
}

function renderDetails(state, { onContinue = null, onFix = null, canChangeGear = true, scene = null, spotted = null } = {}) {
    const pc = state.party[0];
    const nextXp = XP_PER_LV_STEP * state.level;
    const equipTarget = state.party.find((m) => m.name === ui.equipMember) ?? pc;
    const box = el('div', 'momentum-hud-details momentum-status-card');
    const formationControl = (member) => {
        if (state.party.length <= 1) return null;
        if (!state.combat && onFix) {
            const isBack = (member.formation ?? 'near') === 'far';
            const nextPos = isBack ? 'near' : 'far';
            const btn = button(
                isBack ? '🏹 Back' : '⚔ Front',
                'momentum-gear-btn momentum-formation-btn',
                () => onFix({ op: 'pos', target: member.name, pos: nextPos }),
                {
                    disabled: !canChangeGear,
                    title: canChangeGear
                        ? `${member.name} starts battles in ${isBack ? 'Backline (FAR)' : 'Frontline (NEAR)'} — click to switch to ${isBack ? 'Frontline (NEAR)' : 'Backline (FAR)'}`
                        : 'Cannot change formation right now',
                },
            );
            btn.dataset.momentumKey = `formation:${member.name}`;
            return btn;
        }
        return posBadge(state.combat ? member.pos : member.formation);
    };

    // Protagonist header
    const head = el('div', 'momentum-status-head');
    const who = el('div', 'momentum-status-who');
    who.append(el('span', 'momentum-hud-crest', '✦'), el('span', 'momentum-status-name', pc.name + (pc.downed ? ' (DOWNED)' : '')));
    const stats = el('div', 'momentum-status-meta');
    stats.append(el('span', 'momentum-status-lv', `LV ${getLv(state)}`));
    const pcFormNode = formationControl(pc);
    if (pcFormNode) stats.append(pcFormNode);
    const pcAtk = memberAtkBonus(pc);
    const pcRng = memberRangedBonus(pc);
    const pcDef = memberDefBonus(pc);
    if (pcAtk || pcRng || pcDef) {
        const totals = [
            pcAtk ? `+${pcAtk} ATK` : '',
            pcRng ? `+${pcRng} RNG` : '',
            pcDef ? `-${Math.round(pcDef * DEF_MITIGATION_PER_POINT * 100)}% DMG` : '',
        ]
            .filter(Boolean)
            .join(' · ');
        stats.append(el('span', 'momentum-status-gear-sum', totals));
    }
    if (state.gold || state.currency) stats.append(el('span', 'momentum-status-gold', money(state.gold, state.currency)));
    head.append(who, stats);
    box.append(head);

    // Scene State (always reachable here, even before the first RPG_SCENE tag)
    if (!state.combat || hasSceneState(scene)) {
        const sceneRow = el('div', 'momentum-status-scene');
        sceneRow.append(el('span', 'momentum-status-caption', '▸ SCENE'));
        if (scene?.location) sceneRow.append(el('span', 'momentum-hud-scene-where', String(scene.location)));
        const meta = [scene?.date, scene?.time, scene?.weather].filter(Boolean).join(' · ');
        if (meta) sceneRow.append(el('span', 'momentum-hud-scene-meta', meta));
        sceneRow.append(renderSceneBadges(scene, { spotted, onFix: state.combat || !canChangeGear ? null : onFix }));
        box.append(sceneRow);
    }

    // Vitals: HP, Momentum, XP
    const gauges = el('div', 'momentum-status-gauges');
    gauges.append(
        gaugeRow('HP', `${pc.hp} / ${pc.maxHp}`, pc.hp, pc.maxHp, 'momentum-bar-hp'),
        gaugeRow('MOMENTUM', `${pc.momentum} / 100 M`, pc.momentum, 100, 'momentum-power'),
        gaugeRow(`XP TO LV ${getLv(state) + 1}`, `${state.xp} / ${nextXp}`, state.xp, nextXp, 'momentum-bar-xp'),
    );
    box.append(gauges);

    // Status, Equipment, Clothing & Active Party grid
    const grid = el('div', 'momentum-status-grid');

    const statusCard = el('div', 'momentum-status-box');
    statusCard.append(el('div', 'momentum-status-caption', '▸ STATUS'));
    const pcStatus = statusChips(pc, false);
    statusCard.append(
        pcStatus ??
            (state.gameOver
                ? el('div', 'momentum-down', 'FALLEN (GAME OVER)')
                : pc.downed || pc.hp <= 0
                  ? el('div', 'momentum-down', 'DOWNED')
                  : el('div', 'momentum-muted', 'Healthy')),
    );

    const makeOption = (value, label, selected = false) => {
        const opt = el('option', '', label);
        opt.value = value;
        if (selected) opt.selected = true;
        return opt;
    };

    const clothingCard = el('div', 'momentum-status-box momentum-status-clothing');
    const clothingHead = el('div', 'momentum-equip-head');
    clothingHead.append(el('div', 'momentum-status-caption', '▸ CLOTHING'));
    if (onFix) {
        const clothToggle = button(
            ui.editClothingOpen ? 'Cancel' : equipTarget.clothing ? 'Edit' : '+ Set',
            'momentum-gear-btn',
            () => {
                ui.editClothingOpen = !ui.editClothingOpen;
                ui.clothingDraft = ui.editClothingOpen ? (equipTarget.clothing ?? '') : null;
                ui.focusKey = ui.editClothingOpen ? 'edit-clothing-input' : 'toggle-edit-clothing';
                refreshHud();
            },
            {
                disabled: !canChangeGear,
                title: canChangeGear
                    ? `Set or edit ${equipTarget.name}'s current outfit`
                    : 'Cannot edit while a reply is generating',
            },
        );
        clothToggle.dataset.momentumKey = 'toggle-edit-clothing';
        clothingHead.append(clothToggle);
    }
    clothingCard.append(clothingHead);
    if (ui.editClothingOpen && onFix && canChangeGear) {
        const clothForm = el('div', 'momentum-quick-add');
        const clothInput = el('input', 'text_pole momentum-quick-input');
        clothInput.type = 'text';
        clothInput.maxLength = 180;
        clothInput.placeholder = `${equipTarget.name}'s outfit (leave blank to clear)`;
        clothInput.value = ui.clothingDraft ?? equipTarget.clothing ?? '';
        clothInput.dataset.momentumKey = 'edit-clothing-input';
        clothInput.addEventListener('input', () => {
            ui.clothingDraft = clothInput.value;
        });
        const submitClothing = () => {
            const outfit = String(clothInput.value ?? '').trim();
            ui.editClothingOpen = false;
            ui.clothingDraft = null;
            onFix({ op: 'clothing', target: equipTarget.name, outfit, clear: !outfit });
        };
        clothInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault?.();
                submitClothing();
            }
        });
        const saveClothBtn = button('Save', 'momentum-gear-btn', submitClothing);
        saveClothBtn.dataset.momentumKey = 'submit-edit-clothing';
        clothForm.append(clothInput, saveClothBtn);
        clothingCard.append(clothForm);
    }
    if (pc.clothing) {
        clothingCard.append(el('div', 'momentum-clothing-text', pc.clothing));
    } else {
        clothingCard.append(el('div', 'momentum-muted', 'Not set'));
    }
    for (const member of state.party.slice(1)) {
        if (!member.clothing) continue;
        const line = el('div', 'momentum-clothing-ally');
        line.append(el('span', 'momentum-name', `${member.name}: `), el('span', '', member.clothing));
        clothingCard.append(line);
    }

    const partyCard = el('div', 'momentum-status-box');
    const companions = state.party.slice(1);
    const maxComp = getMaxCompanions(state);
    partyCard.append(el('div', 'momentum-status-caption', `▸ ACTIVE PARTY (${companions.length}/${maxComp})`));
    const pcLv = getLv(state);
    if (!companions.length) {
        partyCard.append(el('div', 'momentum-muted', maxComp === 0 ? 'Solo (0 companions max)' : 'Solo'));
    } else {
        for (const member of companions) {
            const mLv = getMemberLv(member, state);
            const mXp = member.xp ?? 0;
            const formNode = formationControl(member);
            const row = el('div', 'momentum-member-row');
            const isRenaming = ui.renameMember === member.name;
            row.append(
                el('span', 'momentum-name', member.name + (member.downed ? ' (DOWNED)' : '')),
                levelBadge(mLv, pcLv),
                ...(onFix && canChangeGear
                    ? [
                          button(
                              isRenaming ? '×' : '✎',
                              'momentum-gear-btn momentum-rename-ally-btn',
                              () => {
                                  ui.renameMember = isRenaming ? null : member.name;
                                  ui.renameDraft = isRenaming ? '' : '';
                                  ui.focusKey = isRenaming ? `rename:${member.name}` : `rename-input:${member.name}`;
                                  refreshHud();
                              },
                              { title: isRenaming ? 'Cancel rename' : `Rename ${member.name} in the party & Codex` },
                          ),
                      ]
                    : []),
                ...(formNode ? [formNode] : []),
                bar(member.hp, member.maxHp, 'momentum-bar-hp'),
                el('span', 'momentum-num', `${member.hp}/${member.maxHp} · ${mXp}/${XP_PER_LV_STEP * mLv} XP`),
            );
            const status = statusChips(member, false);
            if (status) row.append(status);
            partyCard.append(row);
            if (isRenaming && onFix && canChangeGear) {
                const renameRow = el('div', 'momentum-quick-add momentum-rename-row');
                const renameInput = el('input', 'text_pole momentum-quick-input');
                renameInput.type = 'text';
                renameInput.maxLength = 40;
                renameInput.placeholder = `New name for ${member.name}…`;
                renameInput.value = ui.renameDraft ?? '';
                renameInput.dataset.momentumKey = `rename-input:${member.name}`;
                renameInput.addEventListener('input', () => {
                    ui.renameDraft = renameInput.value;
                });
                const submitRename = () => {
                    const nextName = renameInput.value.trim();
                    if (!nextName || nextName === member.name) return;
                    ui.renameMember = null;
                    ui.renameDraft = '';
                    onFix({ op: 'rename', from: member.name, to: nextName });
                };
                renameInput.addEventListener('keydown', (ev) => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        submitRename();
                    }
                });
                renameRow.append(
                    renameInput,
                    button('Rename', 'momentum-gear-btn', submitRename, { title: `Rename ${member.name}` }),
                );
                partyCard.append(renameRow);
            }
        }
    }

    // Equipment card (full width: Weapon, Ranged, Armor, Accessory)
    const equipCard = el('div', 'momentum-status-box momentum-status-equip');
    const equipHead = el('div', 'momentum-equip-head');
    const targetAtk = memberAtkBonus(equipTarget);
    const targetRng = memberRangedBonus(equipTarget);
    const targetDef = memberDefBonus(equipTarget);
    const targetSummary = [
        targetAtk ? `+${targetAtk} ATK` : '',
        targetRng ? `+${targetRng} RNG` : '',
        targetDef ? `+${targetDef} DEF (-${Math.round(targetDef * DEF_MITIGATION_PER_POINT * 100)}%)` : '',
    ]
        .filter(Boolean)
        .join(' · ');
    const equipRight = el('div', 'momentum-equip-head-right');
    if (targetSummary) equipRight.append(el('span', 'momentum-equip-totals', targetSummary));
    if (onFix) {
        const addGearToggle = button(
            ui.addGearOpen ? 'Cancel' : '+ Add Gear',
            'momentum-gear-btn',
            () => {
                ui.addGearOpen = !ui.addGearOpen;
                ui.focusKey = ui.addGearOpen ? 'add-gear-name' : 'toggle-add-gear';
                refreshHud();
            },
            {
                disabled: !canChangeGear,
                title: canChangeGear
                    ? `Add & equip starter or custom gear on ${equipTarget.name}`
                    : 'Cannot swap equipment during incoming defense or while a reply is generating',
            },
        );
        addGearToggle.dataset.momentumKey = 'toggle-add-gear';
        equipRight.append(addGearToggle);
    }
    equipHead.append(el('div', 'momentum-status-caption', '▸ EQUIPMENT'), equipRight);
    equipCard.append(equipHead);
    if (state.party.length > 1) {
        const tabs = el('div', 'momentum-equip-tabs');
        for (const member of state.party) {
            const selected = member === equipTarget;
            const tab = button(`${member.name} · LV ${getMemberLv(member, state)}`, `momentum-chip${selected ? ' is-selected' : ''}`, () => {
                ui.equipMember = member.name;
                ui.focusKey = `eqtab:${member.name}`;
                refreshHud();
            });
            tab.setAttribute('aria-pressed', String(selected));
            tab.dataset.momentumKey = `eqtab:${member.name}`;
            tabs.append(tab);
        }
        equipCard.append(tabs);
    }
    if (ui.addGearOpen && onFix && canChangeGear) {
        const activeSlot = EQUIP_SLOTS.includes(ui.addGearSlot) ? ui.addGearSlot : 'weapon';
        ui.addGearSlot = activeSlot;
        const activeTier = ui.addGearTier === 'auto' || EQUIP_TIERS.includes(ui.addGearTier) ? ui.addGearTier : 'auto';
        ui.addGearTier = activeTier;
        const gearForm = el('div', 'momentum-quick-add');
        const slotSel = el('select', 'text_pole momentum-quick-select');
        slotSel.setAttribute('aria-label', 'Equipment slot');
        slotSel.dataset.momentumKey = 'add-gear-slot';
        for (const slot of EQUIP_SLOTS) {
            slotSel.append(makeOption(slot, `${SLOT_ICONS[slot]} ${SLOT_LABELS[slot]}`, slot === activeSlot));
        }
        slotSel.value = activeSlot;
        const slotUsesDef = (slot) => slot === 'armor';
        const statInput = el('input', 'text_pole momentum-quick-qty');
        statInput.type = 'number';
        statInput.min = '0';
        statInput.max = '50';
        statInput.placeholder = slotUsesDef(activeSlot) ? 'Auto DEF' : 'Auto ATK';
        statInput.title = 'Optional custom +ATK (weapons/ranged/accessories) or +DEF (armor); leave blank to auto-scale by weapon class & tier';
        statInput.setAttribute('aria-label', 'Custom gear stat bonus');
        statInput.value = ui.addGearStat ?? '';
        statInput.dataset.momentumKey = 'add-gear-stat';
        statInput.addEventListener('input', () => {
            ui.addGearStat = statInput.value;
        });

        slotSel.addEventListener('change', () => {
            ui.addGearSlot = slotSel.value;
            statInput.placeholder = slotUsesDef(slotSel.value) ? 'Auto DEF' : 'Auto ATK';
        });

        const gearInput = el('input', 'text_pole momentum-quick-input');
        gearInput.type = 'text';
        gearInput.maxLength = 80;
        gearInput.placeholder = 'Gear name (e.g. Pump Shotgun, Iron Sword, Leather Coat)';
        gearInput.value = ui.addGearName ?? '';
        gearInput.dataset.momentumKey = 'add-gear-name';
        gearInput.addEventListener('input', () => {
            ui.addGearName = gearInput.value;
        });

        const tierSel = el('select', 'text_pole momentum-quick-select');
        tierSel.setAttribute('aria-label', 'Gear tier');
        tierSel.dataset.momentumKey = 'add-gear-tier';
        tierSel.append(makeOption('auto', 'Auto tier', activeTier === 'auto'));
        for (const tier of EQUIP_TIERS) {
            tierSel.append(
                makeOption(tier, tier[0].toUpperCase() + tier.slice(1), tier === activeTier),
            );
        }
        tierSel.value = activeTier;
        tierSel.addEventListener('change', () => {
            ui.addGearTier = tierSel.value;
        });

        const submitGear = () => {
            const raw = String(gearInput.value ?? '').trim();
            if (!raw) {
                gearInput.focus?.();
                return;
            }
            const chosenSlot = EQUIP_SLOTS.includes(slotSel.value) ? slotSel.value : ui.addGearSlot;
            const chosenTier = tierSel.value || ui.addGearTier;
            const rawStatStr = String(statInput.value ?? '').trim();
            const customStat =
                rawStatStr !== '' && Number.isFinite(Number(rawStatStr))
                    ? Math.max(0, Math.min(50, Math.round(Number(rawStatStr))))
                    : null;
            const statOverride =
                customStat !== null
                    ? slotUsesDef(chosenSlot)
                        ? { def: customStat }
                        : { atk: customStat }
                    : {};
            const parsed = parseFixCommand(`equip ${equipTarget.name}: ${raw}`);
            const fix = parsed
                ? {
                      ...parsed,
                      slot: parsed.slot || chosenSlot,
                      ...(chosenTier && chosenTier !== 'auto' && !parsed.tier ? { tier: chosenTier } : {}),
                      ...statOverride,
                  }
                : {
                      op: 'equip',
                      target: equipTarget.name,
                      item: raw,
                      slot: chosenSlot,
                      ...(chosenTier && chosenTier !== 'auto' ? { tier: chosenTier } : {}),
                      ...statOverride,
                  };
            ui.addGearName = '';
            ui.addGearStat = '';
            ui.addGearOpen = false;
            onFix(fix);
        };
        gearInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault?.();
                submitGear();
            }
        });
        statInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault?.();
                submitGear();
            }
        });
        const equipNowBtn = button(
            equipTarget === pc ? 'Equip' : `Equip → ${equipTarget.name}`,
            'momentum-gear-btn',
            submitGear,
        );
        equipNowBtn.dataset.momentumKey = 'submit-add-gear';
        gearForm.append(slotSel, gearInput, tierSel, statInput, equipNowBtn);
        equipCard.append(gearForm);
    }
    const eq = ensureEquipment(equipTarget);
    const slotList = el('div', 'momentum-equip-slots');
    for (const slot of EQUIP_SLOTS) {
        const row = el('div', 'momentum-equip-row');
        row.append(el('span', 'momentum-equip-slot', `${SLOT_ICONS[slot]} ${SLOT_LABELS[slot]}`));
        const gear = eq[slot];
        if (gear?.name) {
            const statText = formatGearStats(gear, { showMitigation: true });
            const info = el('span', 'momentum-equip-item');
            info.append(
                el('span', 'momentum-name', gear.name),
                ...(statText ? [el('span', 'momentum-equip-stats', ` (${statText})`)] : []),
            );
            row.append(info);
            if (onFix) {
                const unequipBtn = button(
                    'Unequip',
                    'momentum-gear-btn',
                    () => onFix({ op: 'unequip', target: equipTarget.name, slot }),
                    {
                        disabled: !canChangeGear,
                        title: canChangeGear
                            ? `Unequip ${gear.name} back to inventory`
                            : 'Cannot swap equipment during incoming defense or while a reply is generating',
                    },
                );
                unequipBtn.dataset.momentumKey = `unequip:${equipTarget.name}:${slot}`;
                row.append(unequipBtn);
            }
        } else {
            row.append(el('span', 'momentum-muted', 'Empty'));
            if (onFix) {
                const slotAddBtn = button(
                    '+ Add',
                    'momentum-gear-btn',
                    () => {
                        ui.addGearOpen = true;
                        ui.addGearSlot = slot;
                        ui.focusKey = 'add-gear-name';
                        refreshHud();
                    },
                    {
                        disabled: !canChangeGear,
                        title: canChangeGear
                            ? `Equip a ${SLOT_LABELS[slot].toLowerCase()} on ${equipTarget.name}`
                            : 'Cannot swap equipment during incoming defense or while a reply is generating',
                    },
                );
                slotAddBtn.dataset.momentumKey = `quick-slot:${slot}`;
                row.append(slotAddBtn);
            }
        }
        slotList.append(row);
    }
    equipCard.append(slotList);

    // Inventory card (full width)
    const invCard = el('div', 'momentum-status-box momentum-status-items');
    const invHead = el('div', 'momentum-equip-head');
    invHead.append(el('div', 'momentum-status-caption', '▸ INVENTORY'));
    if (onFix) {
        const addItemToggle = button(
            ui.addItemOpen ? 'Cancel' : '+ Add Item',
            'momentum-gear-btn',
            () => {
                ui.addItemOpen = !ui.addItemOpen;
                ui.focusKey = ui.addItemOpen ? 'add-item-name' : 'toggle-add-item';
                refreshHud();
            },
            {
                disabled: !canChangeGear,
                title: canChangeGear
                    ? 'Add starter consumables, key items, or spare gear to inventory'
                    : 'Cannot modify inventory while a reply is generating',
            },
        );
        addItemToggle.dataset.momentumKey = 'toggle-add-item';
        invHead.append(addItemToggle);
    }
    invCard.append(invHead);
    if (ui.addItemOpen && onFix && canChangeGear) {
        const itemForm = el('div', 'momentum-quick-add');
        const itemInput = el('input', 'text_pole momentum-quick-input');
        itemInput.type = 'text';
        itemInput.maxLength = 80;
        itemInput.placeholder = 'Item name (e.g. Healing Potion, Antidote, Rope)';
        itemInput.value = ui.addItemName ?? '';
        itemInput.dataset.momentumKey = 'add-item-name';
        itemInput.addEventListener('input', () => {
            ui.addItemName = itemInput.value;
        });

        const kindSel = el('select', 'text_pole momentum-quick-select');
        kindSel.setAttribute('aria-label', 'Item type');
        kindSel.dataset.momentumKey = 'add-item-kind';
        const activeKind = ['auto', 'heal', 'cure', 'heal_cure', 'single', 'area'].includes(ui.addItemKind) ? ui.addItemKind : 'auto';
        ui.addItemKind = activeKind;
        for (const [val, label] of [
            ['auto', 'Item / Gear'],
            ['heal', 'Healing item'],
            ['cure', 'Cure item'],
            ['heal_cure', 'Heal + Cure'],
            ['single', 'Attack · One enemy'],
            ['area', 'Attack · One or all enemies'],
        ]) {
            kindSel.append(makeOption(val, label, val === activeKind));
        }
        kindSel.value = activeKind;
        kindSel.addEventListener('change', () => {
            ui.addItemKind = kindSel.value;
        });

        const qtyInput = el('input', 'text_pole momentum-quick-qty');
        qtyInput.type = 'number';
        qtyInput.min = '1';
        qtyInput.max = '99';
        qtyInput.value = String(Math.max(1, Math.min(99, Number(ui.addItemQty) || 1)));
        qtyInput.setAttribute('aria-label', 'Quantity');
        qtyInput.dataset.momentumKey = 'add-item-qty';
        qtyInput.addEventListener('input', () => {
            ui.addItemQty = Math.max(1, Math.min(99, Math.round(Number(qtyInput.value) || 1)));
        });

        const submitItem = () => {
            const raw = String(itemInput.value ?? '').trim();
            if (!raw) {
                itemInput.focus?.();
                return;
            }
            const kind = kindSel.value || ui.addItemKind;
            const qty = Math.max(1, Math.min(99, Math.round(Number(qtyInput.value) || ui.addItemQty || 1)));
            const parsed = parseFixCommand(`give ${raw}`);
            const baseFix = parsed ?? { op: 'give', item: raw, qty: 1 };
            const fix = {
                ...baseFix,
                qty: parsed && parsed.qty > 1 ? parsed.qty : qty,
                ...(['single', 'area'].includes(kind) ? { offense: kind, slot: 'item' } : {}),
                ...(kind === 'heal' || kind === 'heal_cure' ? { heal: baseFix.heal || true } : {}),
                ...(kind === 'cure' || kind === 'heal_cure' ? { cure: true } : {}),
            };
            ui.addItemName = '';
            ui.addItemQty = 1;
            ui.addItemOpen = false;
            onFix(fix);
        };
        itemInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault?.();
                submitItem();
            }
        });
        const addNowBtn = button('Add', 'momentum-gear-btn', submitItem);
        addNowBtn.dataset.momentumKey = 'submit-add-item';
        itemForm.append(itemInput, kindSel, qtyInput, addNowBtn);
        invCard.append(itemForm);
    }
    if (!state.inventory.length) {
        invCard.append(el('div', 'momentum-muted', 'Empty'));
    } else {
        const list = el('div', 'momentum-inv-list');
        for (const item of state.inventory) {
            if (item.slot) {
                const gearStats = formatGearStats(item, { showMitigation: true });
                const chip = el('span', 'momentum-inv-chip is-gear');
                chip.append(
                    el(
                        'span',
                        '',
                        `${SLOT_ICONS[item.slot] ?? ''} ${item.name} ×${item.qty}${gearStats ? ` (${gearStats})` : ''}`.trim(),
                    ),
                );
                if (onFix) {
                    const label = equipTarget === pc ? 'Equip' : `Equip → ${equipTarget.name}`;
                    const equipBtn = button(
                        label,
                        'momentum-gear-btn',
                        () => onFix({ op: 'equip', target: equipTarget.name, item: item.name }),
                        {
                            disabled: !canChangeGear,
                            title: canChangeGear
                                ? `Equip ${item.name} (${item.slot}) on ${equipTarget.name}`
                                : 'Cannot swap equipment during incoming defense or while a reply is generating',
                        },
                    );
                    equipBtn.dataset.momentumKey = `equip:${item.name}`;
                    chip.append(equipBtn);
                }
                list.append(chip);
            } else {
                const effects = item.offense ? offensiveLabel(item, state.codeAutoStatuses) : [item.heal ? `heals ${item.heal}` : '', item.cure ? 'cures' : '', item.status ? item.status : '']
                    .filter(Boolean)
                    .join(', ');
                list.append(el('span', 'momentum-inv-chip', `${item.name} ×${item.qty}${effects ? ` (${effects})` : ''}`));
            }
        }
        invCard.append(list);
    }

    // Character Stats card (STR / VIT / DEF / SPD, shown when Character Stats are enabled)
    let statsCard = null;
    if (characterStatsActive(state)) {
        statsCard = el('div', 'momentum-status-box momentum-status-stats');
        const targetLv = getMemberLv(equipTarget, state);
        const targetStats = memberEffectiveStats(state, equipTarget);
        const budget = statBudgetForLv(targetLv);
        const cap = maxStatForLv(targetLv);
        const unspent = unspentStatPoints(targetStats, targetLv);
        const activeBuild = detectStatBuild(targetStats, targetLv);
        const canAdjustStats = Boolean(onFix && canChangeGear && !state.combat);

        const statsHead = el('div', 'momentum-equip-head');
        statsHead.append(
            el(
                'div',
                'momentum-status-caption',
                state.party.length > 1 ? `▸ STATS · ${equipTarget.name}` : '▸ STATS',
            ),
        );
        const statsRight = el('div', 'momentum-equip-head-right');
        statsRight.append(
            el(
                'span',
                unspent > 0 ? 'momentum-stat-unspent' : 'momentum-equip-totals',
                unspent > 0
                    ? `${unspent} pt${unspent === 1 ? '' : 's'} free (cap ${cap})`
                    : `${budget}/${budget} pts · cap ${cap}`,
            ),
        );
        if (onFix) {
            const presetBar = el('div', 'momentum-stat-presets');
            for (const build of STAT_BUILDS) {
                const isSelected = activeBuild === build;
                const presetBtn = button(
                    STAT_BUILD_LABELS[build],
                    `momentum-gear-btn${isSelected ? ' is-selected' : ''}`,
                    () => {
                        ui.focusKey = `stat-preset:${equipTarget.name}:${build}`;
                        onFix({ op: 'stats', target: equipTarget.name, build });
                    },
                    {
                        disabled: !canAdjustStats,
                        title: canAdjustStats
                            ? `Apply ${STAT_BUILD_LABELS[build]} stat spread to ${equipTarget.name}`
                            : state.combat
                              ? 'Adjust character stats between battles'
                              : 'Cannot edit stats while a reply is generating',
                    },
                );
                presetBtn.setAttribute('aria-pressed', String(isSelected));
                presetBtn.dataset.momentumKey = `stat-preset:${equipTarget.name}:${build}`;
                presetBar.append(presetBtn);
            }
            statsRight.append(presetBar);
        }
        statsHead.append(statsRight);
        statsCard.append(statsHead);

        if (state.party.length > 1) {
            const statTabs = el('div', 'momentum-equip-tabs');
            for (const member of state.party) {
                const selected = member === equipTarget;
                const tab = button(`${member.name} · LV ${getMemberLv(member, state)}`, `momentum-chip${selected ? ' is-selected' : ''}`, () => {
                    ui.equipMember = member.name;
                    ui.focusKey = `stattab:${member.name}`;
                    refreshHud();
                });
                tab.setAttribute('aria-pressed', String(selected));
                tab.dataset.momentumKey = `stattab:${member.name}`;
                statTabs.append(tab);
            }
            statsCard.append(statTabs);
        }

        const basePwr = memberFightPower(state, equipTarget);
        const innateMit = innateDefMitigation(targetStats.def, targetLv);
        const guardMult = defGuardMultiplier(targetStats.def, targetLv);
        const spdMom = spdDefenseMomentumBonus(targetStats.spd, targetLv, 'clean');
        const fleeMod = spdFleeBonus(targetStats.spd, targetLv);
        const statSubtitles = {
            str: `ATK ${basePwr}`,
            vit: `${equipTarget.maxHp} Max HP`,
            def:
                innateMit > 0
                    ? `-${Math.round(innateMit * 100)}% DMG${guardMult < 0.5 ? ' · Guard ×0.4' : ''}`
                    : innateMit < 0
                      ? `+${Math.round(-innateMit * 100)}% DMG`
                      : '0% innate',
            spd:
                [
                    spdMom ? `${spdMom > 0 ? '+' : ''}${spdMom}M dodge` : '',
                    fleeMod ? `Flee ${fleeMod > 0 ? '+' : ''}${fleeMod}` : '',
                ]
                    .filter(Boolean)
                    .join(' · ') || 'Balanced',
        };
        const statTooltips = {
            str: 'STR (Strength): scales base attack on FIGHT, SHOOT, SKILL, offensive items, and counter-strikes, and cues brute-force stunts.',
            vit: 'VIT (Vitality): +4 Max HP per point above 2 (without inflating enemy % attacks). High VIT also reduces BURNING/POISONED ticks by 1.',
            def: 'DEF (Defense): innate incoming damage mitigation (diminishing curve, stacks with armor) and strengthens [DEFEND] to ×0.4 at high DEF.',
            spd: 'SPD (Speed): bonus Momentum on clean/counter dodges, +1/+2 on FLEE rolls, lower enemy ambush risk, and generous dodge judgment cues.',
        };

        const statsRow = el('div', 'momentum-stats-row');
        for (const key of STAT_KEYS) {
            const val = targetStats[key];
            const cell = el('div', 'momentum-stat-cell');
            cell.title = statTooltips[key];
            const top = el('div', 'momentum-stat-top');
            top.append(
                el('span', 'momentum-stat-label', STAT_LABELS[key]),
                el('span', 'momentum-stat-sub', statSubtitles[key]),
            );
            const ctrls = el('div', 'momentum-stat-controls');
            if (onFix) {
                const canDec = canAdjustStats && val > MIN_STAT_VALUE;
                const decBtn = button(
                    '−',
                    'momentum-gear-btn momentum-stat-step',
                    () => {
                        ui.focusKey = `stat-dec:${equipTarget.name}:${key}`;
                        onFix({ op: 'stats', target: equipTarget.name, stat: key, delta: -1 });
                    },
                    {
                        disabled: !canDec,
                        title: !canAdjustStats
                            ? state.combat
                                ? 'Adjust character stats between battles'
                                : 'Cannot edit stats while a reply is generating'
                            : val <= MIN_STAT_VALUE
                              ? `Minimum ${STAT_LABELS[key]} is ${MIN_STAT_VALUE}`
                              : `Decrease ${STAT_LABELS[key]} by 1 (frees 1 stat point)`,
                    },
                );
                decBtn.setAttribute('aria-label', `Decrease ${STAT_LABELS[key]}`);
                decBtn.dataset.momentumKey = `stat-dec:${equipTarget.name}:${key}`;

                const canInc = canAdjustStats && unspent > 0 && val < cap;
                const incBtn = button(
                    '+',
                    'momentum-gear-btn momentum-stat-step',
                    () => {
                        ui.focusKey = `stat-inc:${equipTarget.name}:${key}`;
                        onFix({ op: 'stats', target: equipTarget.name, stat: key, delta: 1 });
                    },
                    {
                        disabled: !canInc,
                        title: !canAdjustStats
                            ? state.combat
                                ? 'Adjust character stats between battles'
                                : 'Cannot edit stats while a reply is generating'
                            : val >= cap
                              ? `Maximum ${STAT_LABELS[key]} at LV ${targetLv} is ${cap}`
                              : unspent <= 0
                                ? `No unspent points — lower another stat first`
                                : `Increase ${STAT_LABELS[key]} by 1`,
                    },
                );
                incBtn.setAttribute('aria-label', `Increase ${STAT_LABELS[key]}`);
                incBtn.dataset.momentumKey = `stat-inc:${equipTarget.name}:${key}`;
                ctrls.append(decBtn, el('span', 'momentum-stat-val', String(val)), incBtn);
            } else {
                ctrls.append(el('span', 'momentum-stat-val', String(val)));
            }
            cell.append(top, ctrls);
            statsRow.append(cell);
        }
        statsCard.append(statsRow);
    }

    // Preset Skills card (saved 1-click skills per party member)
    const skillsCard = el('div', 'momentum-status-box momentum-status-skills');
    const savedSkills = ensurePresetSkills(equipTarget);
    const skillScopeLabels = {
        enemy: 'Enemy',
        all: 'All enemies',
        self: 'Self',
        ally: 'Ally',
        party: 'Party',
    };
    const skillsHead = el('div', 'momentum-equip-head');
    skillsHead.append(
        el(
            'div',
            'momentum-status-caption',
            state.party.length > 1 ? `▸ PRESET SKILLS · ${equipTarget.name}` : '▸ PRESET SKILLS',
        ),
    );
    const skillsRight = el('div', 'momentum-equip-head-right');
    if (savedSkills.length) {
        skillsRight.append(el('span', 'momentum-equip-totals', `${savedSkills.length}/12 saved`));
    }
    if (onFix) {
        const addSkillToggle = button(
            ui.addSkillOpen ? 'Cancel' : '+ Add Skill',
            'momentum-gear-btn',
            () => {
                ui.addSkillOpen = !ui.addSkillOpen;
                ui.focusKey = ui.addSkillOpen ? 'add-skill-name' : 'toggle-add-skill';
                refreshHud();
            },
            {
                disabled: !canChangeGear,
                title: canChangeGear
                    ? `Save a reusable preset skill for ${equipTarget.name} (1-click cast in SKILL menu)`
                    : 'Cannot edit preset skills while a reply is generating',
            },
        );
        addSkillToggle.dataset.momentumKey = 'toggle-add-skill';
        skillsRight.append(addSkillToggle);
    }
    skillsHead.append(skillsRight);
    skillsCard.append(skillsHead);
    if (ui.addSkillOpen && onFix && canChangeGear) {
        const activeTierIdx = [0, 1, 2].includes(Number(ui.addSkillTier)) ? Number(ui.addSkillTier) : 0;
        const activeScope = Object.hasOwn(skillScopeLabels, ui.addSkillScope) ? ui.addSkillScope : 'enemy';
        const skillForm = el('div', 'momentum-quick-add momentum-skill-form');

        const nameInput = el('input', 'text_pole momentum-quick-input');
        nameInput.type = 'text';
        nameInput.maxLength = 48;
        nameInput.placeholder = 'Skill name (e.g. Flame Slash, Flash Step, Mend)';
        nameInput.value = ui.addSkillName ?? '';
        nameInput.dataset.momentumKey = 'add-skill-name';
        nameInput.addEventListener('input', () => {
            ui.addSkillName = nameInput.value;
        });

        const tierSel = el('select', 'text_pole momentum-quick-select');
        tierSel.setAttribute('aria-label', 'Skill power tier');
        tierSel.dataset.momentumKey = 'add-skill-tier';
        M.tiers.forEach((t, idx) => {
            tierSel.append(makeOption(String(idx), `${t.name} · ${t.cost}M`, idx === activeTierIdx));
        });
        tierSel.value = String(activeTierIdx);
        tierSel.addEventListener('change', () => {
            ui.addSkillTier = Number(tierSel.value) || 0;
        });

        const scopeSel = el('select', 'text_pole momentum-quick-select');
        scopeSel.setAttribute('aria-label', 'Default target');
        scopeSel.dataset.momentumKey = 'add-skill-scope';
        for (const [key, label] of Object.entries(skillScopeLabels)) {
            scopeSel.append(makeOption(key, label, key === activeScope));
        }
        scopeSel.value = activeScope;
        scopeSel.addEventListener('change', () => {
            ui.addSkillScope = scopeSel.value;
        });

        const descInput = el('input', 'text_pole momentum-quick-input momentum-skill-desc-input');
        descInput.type = 'text';
        descInput.maxLength = 240;
        descInput.placeholder = 'Optional description / effect (e.g. Cleave with a blazing arc of fire)';
        descInput.value = ui.addSkillDesc ?? '';
        descInput.dataset.momentumKey = 'add-skill-desc';
        descInput.addEventListener('input', () => {
            ui.addSkillDesc = descInput.value;
        });

        const submitSkill = () => {
            const name = String(nameInput.value ?? '').trim();
            if (!name) {
                nameInput.focus?.();
                return;
            }
            const tier = [0, 1, 2].includes(Number(tierSel.value)) ? Number(tierSel.value) : 0;
            const scope = Object.hasOwn(skillScopeLabels, scopeSel.value) ? scopeSel.value : 'enemy';
            const description = String(descInput.value ?? '').trim();
            ui.addSkillName = '';
            ui.addSkillDesc = '';
            ui.addSkillOpen = false;
            onFix({ op: 'skill', action: 'add', target: equipTarget.name, name, tier, scope, description });
        };
        nameInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault?.();
                submitSkill();
            }
        });
        descInput.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
                ev.preventDefault?.();
                submitSkill();
            }
        });
        const saveSkillBtn = button('Save', 'momentum-gear-btn', submitSkill);
        saveSkillBtn.dataset.momentumKey = 'submit-add-skill';
        skillForm.append(nameInput, tierSel, scopeSel, descInput, saveSkillBtn);
        skillsCard.append(skillForm);
    }
    if (!savedSkills.length) {
        skillsCard.append(
            el('div', 'momentum-muted', 'No preset skills yet. Add reusable signature moves for 1-click casting in battle.'),
        );
    } else {
        const list = el('div', 'momentum-inv-list');
        for (const sk of savedSkills) {
            const t = M.tiers[sk.tier] ?? M.tiers[0];
            const scopeLabel = skillScopeLabels[sk.scope] ?? 'Enemy';
            const chip = el('span', 'momentum-inv-chip momentum-preset-skill-chip');
            chip.title = sk.description ? `${sk.name}: ${sk.description}` : sk.name;
            chip.append(el('span', '', `★ ${sk.name} · ${t.name} (${t.cost}M) · ${scopeLabel}`));
            if (onFix) {
                const rmBtn = button(
                    '✕',
                    'momentum-gear-btn momentum-skill-rm',
                    () => onFix({ op: 'skill', action: 'remove', target: equipTarget.name, name: sk.name }),
                    {
                        disabled: !canChangeGear,
                        title: `Remove preset skill "${sk.name}"`,
                    },
                );
                rmBtn.setAttribute('aria-label', `Remove ${sk.name}`);
                rmBtn.dataset.momentumKey = `rm-skill:${equipTarget.name}:${sk.name}`;
                chip.append(rmBtn);
            }
            list.append(chip);
        }
        skillsCard.append(list);
    }

    grid.append(statusCard, clothingCard, partyCard, ...(statsCard ? [statsCard] : []), skillsCard, equipCard, invCard);
    box.append(grid);

    if (state.carried) box.append(el('div', 'momentum-muted momentum-carried', 'Carried over from an earlier chat.'));
    if (onContinue) {
        const row = el('div', 'momentum-carry-row');
        const go = button('Continue in a new chat', 'momentum-hud-toggle momentum-carry-btn', onContinue, {
            title: 'Start a new chat with this party, these items and the World Trackers carried over (the old chat stays)',
        });
        go.dataset.momentumKey = 'continue';
        row.append(go);
        box.append(row);
    }
    return box;
}

function resolveSelectedEnemy(state) {
    const active = activeEnemies(state);
    if (!active.length) return null;
    const match = ui.targetEnemy ? active.find((e) => e.name === ui.targetEnemy) : null;
    const chosen = match ?? active[0];
    ui.targetEnemy = chosen.name;
    return chosen;
}

function selectEnemyTarget(enemyName) {
    const openDraft = document.getElementById(HUD_ID)?.querySelector('.momentum-draft-input');
    if (openDraft) ui.draftText = openDraft.value;
    ui.targetEnemy = enemyName;
    if (ui.menu === 'ITEM') ui.itemRecipient = enemyName;
    if (ui.menu === 'SKILL') ui.skillTarget = null;
    if (ui.menu === 'TALK') ui.talkTarget = `enemy:${enemyName}`;
    ui.focusKey = `target:${enemyName}`;
    refreshHud();
}

function levelBadge(lv, pcLv, { isEnemy = false } = {}) {
    const delta = lv - pcLv;
    let mod = '';
    let text = `LV ${lv}`;
    let tip = `Level ${lv}`;
    if (isEnemy) {
        if (delta >= 2) {
            mod = ' is-danger';
            text = `LV ${lv} ⚠`;
            tip = `Hardened foe (+${delta} LV above PC — hits harder and grants bonus XP)`;
        } else if (delta === 1) {
            mod = ' is-high';
            tip = `Seasoned foe (+1 LV above PC)`;
        } else if (delta < 0) {
            mod = ' is-low';
            tip = `Lower-level foe (${delta} LV vs PC)`;
        }
    } else if (delta > 0) {
        mod = ' is-veteran';
        tip = `Veteran companion (+${delta} LV above PC)`;
    } else if (delta < 0) {
        mod = ' is-low';
        tip = `Rookie companion (${delta} LV vs PC)`;
    }
    const badge = el('span', `momentum-lv-badge${mod}`, text);
    badge.title = tip;
    return badge;
}

function posBadge(pos, { isEnemy = false, spot = '', coverProp = '' } = {}) {
    if (!pos || pos === 'near') return null;
    const label = POS_LABELS[pos];
    if (!label) return null;
    const badge = el('span', `momentum-pos-badge is-${pos}`, label);
    const spotHint = spot || (pos === 'cover' && coverProp ? `behind ${coverProp}` : '');
    const baseTip =
        pos === 'far'
            ? isEnemy
                ? 'Backline (FAR): melee FIGHT deals ×0.75 rush damage and pulls to NEAR; SHOOT hits at full power'
                : 'Backline (FAR): ×1.1 SHOOT vantage & screened from enemy melee while an ally holds Front or Cover'
            : isEnemy
              ? 'In COVER: ranged SHOOT deals ×0.65; melee FIGHT flanks at ×1.0 and flushes out of cover'
              : 'In COVER: −35% ranged/sweep & −15% melee damage taken; using melee FIGHT leaves cover';
    badge.title = spotHint ? `${baseTip} (${spotHint})` : baseTip;
    return badge;
}

function spotBadge(entity) {
    if (!entity) return null;
    const pos = entity.pos ?? 'near';
    const raw = String(entity.spot || (pos === 'cover' && entity.coverProp ? `behind ${entity.coverProp}` : '')).trim();
    if (!raw) return null;
    let shortText;
    if (pos === 'cover' && /^behind\s+(.+)$/i.test(raw)) {
        shortText = `@ ${raw.replace(/^behind\s+/i, '')}`;
    } else if (/^(?:clashing with|engaged with)\s+(.+)$/i.test(raw)) {
        shortText = `⚔ ${raw.replace(/^(?:clashing with|engaged with)\s+/i, '')}`;
    } else if (/^pinned by\s+(.+)$/i.test(raw)) {
        shortText = `📌 ${raw.replace(/^pinned by\s+/i, '')}`;
    } else {
        shortText = `@ ${raw.replace(/^(?:at|on|in|by)\s+/i, '')}`;
    }
    const badge = el('span', `momentum-spot-badge is-${pos}`, shortText);
    badge.title = `Arena spot: ${raw}`;
    return badge;
}

function formatStagedPosPrefix(actor, onFix) {
    if (onFix || !ui.stagedPos) return '';
    const actorPos = actor?.pos ?? 'near';
    if (ui.stagedPos === 'cover') {
        const sameCover = actorPos === 'cover' && (!ui.stagedSpot || ui.stagedSpot === actor?.coverProp);
        if (sameCover) return '';
        return ui.stagedSpot ? `[POS COVER @ ${ui.stagedSpot}] ` : `[POS COVER] `;
    }
    if (ui.stagedPos === actorPos) return '';
    return `[POS ${POS_LABELS[ui.stagedPos]}] `;
}

function enemyRow(enemy, state, send, { selectable = false, selected = false, multiEnemy = false } = {}) {
    const isActive = enemy.state === 'active';
    const canPick = selectable && isActive;
    const pcLv = getLv(state);
    const foeLv = enemy.level ?? pcLv;
    const classes = [
        'momentum-enemy',
        `momentum-enemy-${enemy.state}`,
        canPick ? 'is-selectable' : '',
        canPick && selected ? 'is-targeted' : '',
    ]
        .filter(Boolean)
        .join(' ');
    const row = el('div', classes);
    if (canPick) {
        row.addEventListener('click', (event) => {
            let cur = event?.target ?? null;
            while (cur && cur !== row) {
                if (cur.tagName === 'BUTTON') return;
                cur = cur.parentElement;
            }
            selectEnemyTarget(enemy.name);
        });
    }
    const head = el('div', 'momentum-enemy-head');
    const foePosNode = isActive ? posBadge(enemy.pos, { isEnemy: true, spot: enemy.spot, coverProp: enemy.coverProp }) : null;
    const foeSpotNode = isActive ? spotBadge(enemy) : null;
    if (canPick) {
        const targetBtn = button(
            '',
            `momentum-enemy-target${selected ? ' is-selected' : ''}`,
            () => selectEnemyTarget(enemy.name),
            {
                title: selected
                    ? `${enemy.name} (LV ${foeLv}, currently targeted)`
                    : `Click to target ${enemy.name} (LV ${foeLv})`,
            },
        );
        targetBtn.append(
            el('span', 'momentum-target-reticle', selected ? '▸' : '◎'),
            el('span', 'momentum-name', enemy.name),
            levelBadge(foeLv, pcLv, { isEnemy: true }),
            ...(foePosNode ? [foePosNode] : []),
            ...(foeSpotNode ? [foeSpotNode] : []),
        );
        if (multiEnemy) {
            targetBtn.append(el('span', 'momentum-target-badge', selected ? 'TARGET' : 'SELECT'));
        }
        targetBtn.setAttribute('aria-pressed', String(selected));
        targetBtn.dataset.momentumKey = `target:${enemy.name}`;
        head.append(targetBtn);
    } else {
        head.append(
            el('span', 'momentum-name', enemy.name),
            levelBadge(foeLv, pcLv, { isEnemy: true }),
            ...(foePosNode ? [foePosNode] : []),
            ...(foeSpotNode ? [foeSpotNode] : []),
        );
    }
    if (!isActive) head.append(el('span', '', enemy.state));
    else if (currentActor(state) && !currentActor(state).statuses?.SHAMED && M.canDemand(enemy))
        head.append(
            button(
                MASTER_CONFIG.uiText?.commands?.demandSurrender ?? 'DEMAND SURRENDER',
                'momentum-demand',
                () => {
                    const actorNow = currentActor(state);
                    const actorPrefix = actorNow?.name ? `${actorNow.name} ` : '';
                    const posPrefix = formatStagedPosPrefix(actorNow, lastArgs?.onFix);
                    const cmd = `${posPrefix}[${actorPrefix}DEMAND SURRENDER → ${enemy.name}]`;
                    submitTurn(send, cmd);
                },
                {
                    title:
                        (enemy.resolve ?? 0) >= 100
                            ? `${enemy.name}'s Resolve reached 100% — demand peaceful surrender!`
                            : `${enemy.name} is at or below ${enemy.line}% HP — demand surrender!`,
                },
            ),
        );
    row.append(head);
    const hp = el('div', 'momentum-stat-row');
    hp.append(
        el('span', 'momentum-stat-label', 'HP'),
        bar(enemy.hp, enemy.maxHp, 'momentum-bar-hp'),
        el('span', 'momentum-num', `${enemy.hp}/${enemy.maxHp}`),
    );
    row.append(hp);
    if (enemy.line) {
        const marker = el('span', 'momentum-marker');
        marker.style.left = enemy.line + '%';
        marker.title = 'Surrender at ' + enemy.line + '% HP';
        hp.querySelector('.momentum-bar').append(marker);
    }
    const resVal = enemy.resolve ?? 0;
    const showResolve = isActive && (resVal > 0 || (ui.menu === 'TALK' && canBuildResolve(state.combat, enemy)));
    if (showResolve) {
        const resRow = el('div', 'momentum-stat-row momentum-resolve-row');
        const resBar = bar(resVal, 100, `momentum-bar-resolve${resVal >= 100 ? ' is-full' : ''}`);
        resBar.title =
            resVal >= 100
                ? 'Resolve 100% — DEMAND SURRENDER unlocked!'
                : `Resolve ${resVal}% — fill to 100% via TALK/ACT or Persuade SKILL to unlock DEMAND SURRENDER at any HP`;
        resRow.append(
            el('span', 'momentum-stat-label', 'RES'),
            resBar,
            el('span', 'momentum-num', `${resVal}%`),
        );
        row.append(resRow);
    }
    const status = statusChips(enemy, true, state.codeEnemyAdapt !== false);
    if (status) row.append(status);
    return row;
}

function partyStrip(state) {
    const strip = el('div', 'momentum-party-strip');
    const actor = currentActor(state);
    const acted = state.combat?.acted ?? [];
    const pcLv = getLv(state);
    for (const member of state.party) {
        const mLv = getMemberLv(member, state);
        const chip = el('div', 'momentum-party-chip');
        if (member === actor) chip.classList.add('is-turn');
        if (member.downed) chip.classList.add('is-down');
        if (state.combat?.phase === 'player' && acted.includes(member.name)) chip.classList.add('is-done');
        const mPosNode = !member.downed ? posBadge(member.pos, { spot: member.spot, coverProp: member.coverProp }) : null;
        const mSpotNode = !member.downed ? spotBadge(member) : null;
        chip.append(
            el('span', 'momentum-name', member.name),
            levelBadge(mLv, pcLv),
            ...(mPosNode ? [mPosNode] : []),
            ...(mSpotNode ? [mSpotNode] : []),
        );
        chip.append(bar(member.hp, member.maxHp, 'momentum-bar-hp'));
        chip.append(el('span', 'momentum-num', member.downed ? 'DOWNED' : `${member.hp}/${member.maxHp}`));
        chip.append(bar(member.momentum, 100, 'momentum-power'), el('span', 'momentum-num', member.momentum + ' M'));
        const status = statusChips(member, false);
        if (status) chip.append(status);
        strip.append(chip);
    }
    return strip;
}

function optionRow(title, buttons) {
    const row = el('div', 'momentum-option-row');
    row.append(el('span', 'momentum-option-title', title));
    const list = el('div', 'momentum-option-list');
    list.append(...buttons);
    row.append(list);
    return row;
}

function menuToggle(name, displayLabel = name) {
    const node = commandButton(displayLabel, '', (event) => {
        const next = ui.menu === name ? null : name;
        if (next !== ui.menu) {
            ui.draftText = '';
            ui.skillTier = null;
        }
        ui.menu = next;
        // Opened from the keyboard (a click with no mouse): go straight to its first choice.
        ui.focusKey = ui.menu && (event?.detail === 0 || ui.viaKeyboard) ? 'opt:0' : `cmd:${name}`;
        refreshHud();
    });
    node.dataset.momentumKey = `cmd:${name}`;
    if (ui.menu === name) node.classList.add('is-selected');
    node.setAttribute('aria-pressed', String(ui.menu === name));
    return node;
}

/** The arena panel: each object, bystander or factor prefills a message that uses it. */
function envPanel(env, prefix, send, ideas = []) {
    const box = el('div', 'momentum-env');
    const text = (rest) => (prefix ? `${prefix} ${rest}` : rest);
    const rows = [
        ['Objects', env?.objects],
        ['Bystanders', env?.bystanders],
        ['Factors', env?.factors],
    ];
    let shown = 0;
    for (const [title, list] of rows) {
        if (!list?.length) continue;
        shown++;
        box.append(
            optionRow(
                title,
                list.map((entry) =>
                    optionButton(entry, () => send(text(`ENV (${entry}): `), false), {
                        className: 'momentum-env-option momentum-draft',
                        title: 'Describe how you use it, then send',
                    }),
                ),
            ),
        );
    }
    if (ideas.length) {
        shown++;
        box.append(
            optionRow(
                'Ideas',
                ideas.map((idea) => optionButton(idea, () => send(text(idea), true), { className: 'momentum-send' })),
            ),
        );
    }
    if (!shown)
        box.append(
            el(
                'div',
                'momentum-muted',
                "The arena hasn't been described yet. You can still type how you use your surroundings.",
            ),
        );
    box.append(
        optionRow('Custom', [
            optionButton('Other…', () => send(text('ENV: '), false), { className: 'momentum-draft', title: 'Type your own use of the surroundings' }),
        ]),
    );
    return box;
}

function formatConsumableHint(item, auto) {
    const bits = [];
    if (item.offense) bits.push(offensiveLabel(item, auto));
    if ((item.qty ?? 1) > 1) bits.push(`×${item.qty}`);
    if (item.heal) bits.push(`+${item.heal} HP`);
    if (item.momentum) bits.push(`+${item.momentum}M`);
    if (item.revive) bits.push('revive');
    else if (item.cleanse) bits.push('cleanse');
    return bits.length ? `${item.name} (${bits.join(' · ')})` : item.name;
}

function playerMenu(state, actor, send, onFix = null) {
    const combat = state.combat;
    const enemies = activeEnemies(state).map((e) => e.name);
    const selectedFoe = resolveSelectedEnemy(state)?.name ?? enemies[0] ?? '';
    const allies = state.party.map((m) => m.name);
    const targets = [
        ...enemies,
        ...(enemies.length > 1 ? ['All enemies'] : []),
        ...allies,
        ...(allies.length > 1 ? ['Party'] : []),
    ];
    const box = el('div', 'momentum-menu-box'),
        turnBar = el('div', 'momentum-turn-bar'),
        posBar = el('div', 'momentum-pos-bar'),
        row = el('div', 'momentum-menu'),
        sub = el('div', 'momentum-submenu');
    const actorPos = actor.pos ?? 'near';
    const effectivePos = !onFix && ui.stagedPos ? ui.stagedPos : actorPos;
    const boundInFar = Boolean(actor.statuses?.BOUND > 0 && effectivePos === 'far');
    if (boundInFar && ui.menu === 'FIGHT') ui.menu = null;
    turnBar.append(el('div', 'momentum-turn is-ally', `${actor.name.toUpperCase()}'S TURN`));
    posBar.append(el('span', 'momentum-option-title', 'Stance'));
    for (const [posKey, posLabel, posTip] of [
        ['near', '⚔ Front', 'Close range (NEAR) — full melee FIGHT power (free move, 0 turns)'],
        ['far', '🏹 Back', 'Backline (FAR) — ×1.1 SHOOT vantage & screened from melee while an ally holds Front or Cover (free move, 0 turns)'],
        ['cover', '🛡 Cover', 'Take COVER behind an arena object — −35% ranged/sweep & −15% melee damage taken (free move, 0 turns)'],
    ]) {
        const check = canMoveToPosition(state, actor, posKey);
        const active = effectivePos === posKey;
        const chip = button(
            posLabel,
            `momentum-chip is-pos-chip${active ? ' is-selected' : ''}`,
            () => {
                const openDraft = document.getElementById(HUD_ID)?.querySelector('.momentum-draft-input');
                if (openDraft) ui.draftText = openDraft.value;
                ui.focusKey = `pos:${posKey}`;
                if (onFix) {
                    if (actorPos !== posKey) onFix({ op: 'pos', target: actor.name, pos: posKey });
                } else {
                    const nextStaged = posKey === actorPos ? null : posKey;
                    ui.stagedPos = nextStaged;
                    if (nextStaged !== 'cover') ui.stagedSpot = null;
                    refreshHud();
                }
            },
            {
                disabled: !check.ok,
                title: check.ok ? posTip : check.reason,
            },
        );
        chip.setAttribute('aria-pressed', String(active));
        chip.dataset.momentumKey = `pos:${posKey}`;
        posBar.append(chip);
    }
    turnBar.append(posBar);
    const coverProps = usableCoverProps(combat.env);
    const coverMoveCheck = canMoveToPosition(state, actor, 'cover');
    const pinnedForCoverShift = Boolean(
        actor.statuses?.BOUND > 0 || actor.statuses?.SUPPRESSED > 0 || actor.statuses?.MOUNTED > 0,
    );
    const canPickCoverProp = actorPos === 'cover' ? !pinnedForCoverShift : coverMoveCheck.ok;
    let coverBar = null;
    if (coverProps.length > 0 && (effectivePos === 'cover' || (coverProps.length > 1 && canPickCoverProp))) {
        coverBar = el('div', 'momentum-pos-bar momentum-cover-bar');
        coverBar.append(el('span', 'momentum-option-title', 'Cover'));
        const activeProp =
            !onFix && ui.stagedPos === 'cover'
                ? ui.stagedSpot || actor.coverProp || coverProps[0] || ''
                : effectivePos === 'cover'
                  ? actor.coverProp || coverProps[0] || ''
                  : '';
        for (const prop of coverProps) {
            const isSelectedProp = effectivePos === 'cover' && activeProp === prop;
            const propChip = button(
                `🛡 ${prop}`,
                `momentum-chip is-pos-chip is-cover-prop${isSelectedProp ? ' is-selected' : ''}`,
                () => {
                    const openDraft = document.getElementById(HUD_ID)?.querySelector('.momentum-draft-input');
                    if (openDraft) ui.draftText = openDraft.value;
                    ui.focusKey = `cover-prop:${prop}`;
                    if (onFix) {
                        if (actorPos !== 'cover' || actor.coverProp !== prop) {
                            onFix({ op: 'pos', target: actor.name, pos: 'cover', spot: `behind ${prop}`, prop });
                        }
                    } else {
                        if (actorPos === 'cover' && actor.coverProp === prop) {
                            ui.stagedPos = null;
                            ui.stagedSpot = null;
                        } else {
                            ui.stagedPos = 'cover';
                            ui.stagedSpot = prop;
                        }
                        refreshHud();
                    }
                },
                {
                    disabled: !canPickCoverProp,
                    title: canPickCoverProp
                        ? `Take COVER behind ${prop} (if this object is destroyed, you are flushed out of cover)`
                        : pinnedForCoverShift
                          ? 'Pinned / bound — cannot shift cover right now'
                          : coverMoveCheck.reason,
                },
            );
            propChip.setAttribute('aria-pressed', String(isSelectedProp));
            propChip.dataset.momentumKey = `cover-prop:${prop}`;
            coverBar.append(propChip);
        }
    }
    const sendAndClear = (cmdText, autoSend) => {
        const posPrefix = formatStagedPosPrefix(actor, onFix);
        const out = `${posPrefix}${cmdText}`;
        if (autoSend) submitTurn(send, out);
        else send(out, false);
    };
    const rangedWeapon = ensureEquipment(actor).ranged;
    const hasRanged = Boolean(rangedWeapon?.name);
    const disarmed = Boolean(actor.statuses?.DISARMED > 0);
    if ((!hasRanged || disarmed) && ui.menu === 'SHOOT') ui.menu = null;
    const cmdText = MASTER_CONFIG.uiText?.commands ?? {};
    const cmdLabels = {
        FIGHT: cmdText.fight ?? 'FIGHT',
        SHOOT: cmdText.shoot ?? 'SHOOT',
        SKILL: cmdText.skill ?? 'SKILL',
        ITEM: cmdText.item ?? 'ITEM',
        DEFEND: cmdText.defend ?? 'DEFEND',
        TALK: cmdText.talk ?? 'TALK/ACT',
    };
    const menuOrder = hasRanged ? ['FIGHT', 'SHOOT', 'SKILL', 'ITEM', 'DEFEND', 'TALK'] : ['FIGHT', 'SKILL', 'ITEM', 'DEFEND', 'TALK'];
    for (const name of menuOrder) {
        const toneCls = name === 'FIGHT' || name === 'SHOOT' ? 'is-foe-cmd' : name === 'ITEM' || name === 'DEFEND' ? 'is-ally-cmd' : '';
        const btn = menuToggle(name, cmdLabels[name] ?? name);
        if (toneCls) btn.classList.add(toneCls);
        if (name === 'FIGHT' && boundInFar) {
            btn.disabled = true;
            btn.title = 'BOUND in backline (FAR) — cannot rush into melee (use SHOOT, SKILL, ITEM, or DEFEND)';
        } else if (name === 'SHOOT') {
            if (disarmed) {
                btn.disabled = true;
                btn.title = 'DISARMED — weapon knocked loose (cannot SHOOT; use FIGHT, SKILL, ITEM, or DEFEND)';
            } else {
                const statBit = formatGearStats(rangedWeapon);
                btn.title = `Fire ${rangedWeapon.name}${statBit ? ` (${statBit})` : ''} — strikes at range and pierces GUARDED (×0.75)`;
            }
        } else if (name === 'SKILL' && actor.statuses?.SILENCED > 0) {
            btn.disabled = true;
            btn.title = 'Silenced — cannot use skills';
        } else if (name === 'TALK') {
            btn.title = 'Speak, inspect (Check), perform non-violent ACTs to build enemy Resolve (100% unlocks DEMAND SURRENDER), or recruit allies';
        }
        row.append(btn);
    }
    const pinnedFromFlee = Boolean(
        actor.statuses?.BOUND > 0 || actor.statuses?.SUPPRESSED > 0 || actor.statuses?.MOUNTED > 0,
    );
    const fleeMenuBtn = menuToggle('FLEE', cmdText.fleeMenu ?? 'FLEE/SURRENDER');
    fleeMenuBtn.title = 'Attempt to flee combat or surrender to the enemy';
    row.append(fleeMenuBtn);
    box.append(turnBar, ...(coverBar ? [coverBar] : []), row);
    const text = el('textarea', 'text_pole momentum-draft-input');
    text.rows = 2;
    text.maxLength = 600;
    text.placeholder = 'Optional flavour (how you strike, aim, or guard…)';
    text.value = ui.draftText ?? '';
    text.addEventListener('input', () => {
        ui.draftText = text.value;
    });
    const syncDraft = () => {
        ui.draftText = text.value;
    };
    const prefixSpeaker = (speaker, body) => {
        const trimmed = String(body ?? '').trim();
        if (!speaker) return trimmed;
        const escaped = speaker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (trimmed && new RegExp(`^${escaped}\\s*:`, 'i').test(trimmed)) return trimmed;
        return trimmed ? `${speaker}: ${trimmed}` : `${speaker}: `;
    };
    if (ui.menu === 'FIGHT') {
        const aimBar = el('div', 'momentum-aim-bar');
        aimBar.append(
            el('span', 'momentum-option-title', 'Target'),
            el('span', 'momentum-aim-pill is-foe', `⚔ ${selectedFoe}`),
            ...(enemies.length > 1
                ? [el('span', 'momentum-aim-note', 'Click an enemy card above to switch')]
                : []),
        );
        sub.append(
            aimBar,
            text,
            optionButton(
                `FIGHT → ${selectedFoe}`,
                () => sendAndClear((`[${actor.name} FIGHT → ${selectedFoe}] ` + text.value).trim(), true),
                { className: 'momentum-submit-btn is-foe' },
            ),
        );
    } else if (ui.menu === 'SHOOT' && hasRanged) {
        const aimBar = el('div', 'momentum-aim-bar');
        const statBit = formatGearStats(rangedWeapon);
        aimBar.append(
            el('span', 'momentum-option-title', 'Target'),
            el('span', 'momentum-aim-pill is-foe', `🏹 ${selectedFoe}`),
            el(
                'span',
                'momentum-aim-note',
                `${rangedWeapon.name}${statBit ? ` (${statBit})` : ''} · pierces GUARDED (×0.75)${enemies.length > 1 ? ' · Click an enemy above to switch' : ''}`,
            ),
        );
        sub.append(
            aimBar,
            text,
            optionButton(
                `SHOOT (${rangedWeapon.name}) → ${selectedFoe}`,
                () => sendAndClear((`[${actor.name} SHOOT → ${selectedFoe}] ` + text.value).trim(), true),
                { className: 'momentum-submit-btn is-foe' },
            ),
        );
    } else if (ui.menu === 'DEFEND') {
        sub.append(
            text,
            optionButton('DEFEND', () => sendAndClear((`[${actor.name} DEFEND] ` + text.value).trim(), true), {
                className: 'momentum-submit-btn is-ally',
            }),
        );
    } else if (ui.menu === 'TALK') {
        const bystanders = (combat.env?.bystanders ?? []).filter(
            (b) => typeof b === 'string' && b.trim() && !enemies.includes(b) && !allies.includes(b),
        );
        const companionNames = allies.filter((n) => n !== actor.name);
        const enemyKey = selectedFoe ? `enemy:${selectedFoe}` : '';
        const validTalkKeys = new Set([
            'Anyone',
            ...bystanders.map((b) => `npc:${b}`),
            ...(enemyKey ? [enemyKey] : []),
            ...companionNames.map((a) => `ally:${a}`),
        ]);
        const currentTalkKey = validTalkKeys.has(ui.talkTarget) ? ui.talkTarget : enemyKey || 'Anyone';
        ui.talkTarget = currentTalkKey;
        const resolvedWho =
            currentTalkKey === 'Anyone'
                ? ''
                : currentTalkKey === enemyKey
                  ? selectedFoe
                  : currentTalkKey.replace(/^(npc|ally):/, '');

        const readyTalkPartners = eligibleTalkPartners(state, actor);
        const readyTalkSet = new Set(readyTalkPartners.map((m) => m.name));
        ui.talkPartners = ui.talkPartners.filter((n) => readyTalkSet.has(n));
        const selectedTalkPartners = readyTalkPartners.filter((m) => ui.talkPartners.includes(m.name));
        const talkTeamMembers = [actor, ...selectedTalkPartners];
        const isTeamTalk = talkTeamMembers.length >= 2;
        const talkTeamNames = talkTeamMembers.map((m) => m.name);

        const otherPartyMembers = state.party.filter((m) => m !== actor);
        const talkPartnerChips = otherPartyMembers.map((m) => {
            const canJoin = readyTalkSet.has(m.name);
            const selected = canJoin && ui.talkPartners.includes(m.name);
            const unavailableNote = m.downed ? 'down' : combat.acted.includes(m.name) ? 'acted' : '';
            const label = canJoin ? `${selected ? '✓' : '+'} ${m.name}` : `${m.name} (${unavailableNote})`;
            const chip = button(
                label,
                `momentum-chip is-ally${selected ? ' is-selected' : ''}`,
                () => {
                    syncDraft();
                    if (ui.talkPartners.includes(m.name)) {
                        ui.talkPartners = ui.talkPartners.filter((n) => n !== m.name);
                    } else {
                        ui.talkPartners = [...ui.talkPartners, m.name];
                    }
                    ui.focusKey = `tkteam:${m.name}`;
                    refreshHud();
                },
                {
                    disabled: !canJoin,
                    title: canJoin
                        ? `Combine Team TALK/ACT with ${m.name} (0 Momentum · raises MINI-BOSS/BOSS Resolve caps ×${teamResolveCapMultiplier(2)} · uses ${m.name}'s turn)`
                        : m.downed
                          ? `${m.name} is DOWNED and cannot join a Team TALK/ACT`
                          : `${m.name} already used their turn this round`,
                },
            );
            chip.setAttribute('aria-pressed', String(selected));
            chip.dataset.momentumKey = `tkteam:${m.name}`;
            return chip;
        });

        const makeTalkChip = (key, label, roleClass = '', title = '') => {
            const active = currentTalkKey === key;
            const chip = button(
                label,
                `momentum-chip${roleClass ? ` ${roleClass}` : ''}${active ? ' is-selected' : ''}`,
                () => {
                    syncDraft();
                    ui.talkTarget = key;
                    ui.focusKey = `talk:${key}`;
                    refreshHud();
                },
                { title },
            );
            chip.setAttribute('aria-pressed', String(active));
            chip.dataset.momentumKey = `talk:${key}`;
            return chip;
        };
        const talkChips = [
            makeTalkChip('Anyone', 'Anyone', '', 'Speak or act openly toward the whole scene'),
            ...bystanders.map((b) => makeTalkChip(`npc:${b}`, `◆ ${b}`, 'is-npc', `Bystander: ${b} (persuade, protect, or recruit)`)),
            ...(selectedFoe
                ? [
                      makeTalkChip(
                          enemyKey,
                          `⚔ ${selectedFoe}`,
                          'is-foe',
                          enemies.length > 1
                              ? `Enemy: ${selectedFoe} — click any enemy card above to switch enemy`
                              : `Enemy: ${selectedFoe} — speak or ACT to build Resolve`,
                      ),
                  ]
                : []),
            ...companionNames.map((a) => makeTalkChip(`ally:${a}`, `🛡 ${a}`, 'is-ally', `Ally: ${a}`)),
        ];
        text.placeholder = isTeamTalk
            ? `Describe ${talkTeamNames.join(' + ')}'s combined appeal or non-violent action (uses each member's turn)`
            : 'What you say or do (build enemy Resolve, inspect, negotiate, recruit an ally…)';
        const prefix = () => {
            if (isTeamTalk) {
                const whoPart = resolvedWho ? ` → ${resolvedWho}` : '';
                return `[TEAM TALK/ACT (${talkTeamNames.join(' + ')})${whoPart}]`;
            }
            return resolvedWho ? `[TALK/ACT → ${resolvedWho}]` : '[TALK/ACT]';
        };
        const formatTalkCommand = (body) =>
            isTeamTalk ? `${prefix()} ${String(body ?? '').trim()}` : `${prefix()} ${prefixSpeaker(actor.name, body)}`;
        const submitLabel = isTeamTalk
            ? `Team Talk/Act (${talkTeamNames.join(' + ')})${resolvedWho ? ` → ${resolvedWho}` : ''}`
            : resolvedWho
              ? `Talk/Act → ${resolvedWho}`
              : 'Talk/Act';
        const talkTone =
            currentTalkKey === enemyKey
                ? ' is-foe'
                : currentTalkKey.startsWith('ally:')
                  ? ' is-ally'
                  : currentTalkKey.startsWith('npc:')
                    ? ' is-npc'
                    : '';
        const actionBar = el('div', 'momentum-action-bar');
        actionBar.append(
            optionButton(
                submitLabel,
                () => {
                    if (text.value.trim()) sendAndClear(formatTalkCommand(text.value), true);
                    else text.focus();
                },
                { className: `momentum-submit-btn${talkTone}` },
            ),
            optionButton('Chat box…', () => sendAndClear(formatTalkCommand(text.value), false), {
                className: 'momentum-secondary-btn momentum-draft',
                title: 'Prefill [TALK/ACT] in the main chat box to type a longer message',
            }),
            ...(selectedFoe
                ? [
                      optionButton(
                          `Check → ${selectedFoe}`,
                          () => sendAndClear(`[TALK/ACT → ${selectedFoe}] ${actor.name}: Check`, true),
                          {
                              className: 'momentum-secondary-btn is-foe momentum-send',
                              title: `Inspect ${selectedFoe} to read motives, traits, and openings (+5 Momentum)`,
                          },
                      ),
                  ]
                : []),
        );
        sub.append(
            optionRow('To', talkChips),
            ...(talkPartnerChips.length ? [optionRow('Team up', talkPartnerChips)] : []),
            text,
            actionBar,
        );
    } else if (ui.menu === 'FLEE') {
        const canActorFlee = M.canFlee(combat, actor);
        text.placeholder = 'Optional flavour (how you bolt for the exit, or lay down arms and surrender…)';
        const fleeBtn = optionButton(
            cmdText.flee ?? 'Flee',
            () => {
                const flavour = text.value.trim();
                sendAndClear(flavour ? `[${actor.name} FLEE] ${prefixSpeaker(actor.name, flavour)}` : `[${actor.name} FLEE]`, true);
            },
            {
                disabled: !canActorFlee,
                className: 'momentum-submit-btn',
                title: canActorFlee
                    ? 'Attempt escape (rolls to break away from combat)'
                    : pinnedFromFlee && M.canFlee(combat)
                      ? 'Pinned / bound — cannot flee right now (you can still Surrender)'
                      : 'Cannot flee this fight (you can still Surrender)',
            },
        );
        fleeBtn.dataset.momentumKey = 'flee:run';
        const surrenderBtn = optionButton(
            cmdText.surrender ?? 'Surrender',
            () => {
                const flavour = text.value.trim();
                sendAndClear(flavour ? `[${actor.name} YIELD] ${prefixSpeaker(actor.name, flavour)}` : `[${actor.name} YIELD]`, true);
            },
            {
                className: 'momentum-secondary-btn is-foe momentum-send',
                title: 'Lay down arms and surrender to the enemy (ends combat if accepted; may lead to capture, ransom, or terms)',
            },
        );
        surrenderBtn.dataset.momentumKey = 'flee:surrender';
        const actionBar = el('div', 'momentum-action-bar');
        actionBar.append(fleeBtn, surrenderBtn);
        sub.append(text, actionBar);
    } else if (ui.menu === 'ITEM') {
        const usableItems = state.inventory.filter((i) => !i.slot);
        if (!usableItems.length) {
            sub.append(
                el(
                    'span',
                    'momentum-muted',
                    state.inventory.some((i) => i.slot)
                        ? 'No usable items (equip gear in Party & Inventory)'
                        : 'Inventory empty',
                ),
            );
        } else {
            const validNames = usableItems.map((i) => i.name);
            const chosenItem = validNames.includes(ui.itemPick) ? ui.itemPick : validNames[0];
            ui.itemPick = chosenItem;
            const item = usableItems.find(entry => entry.name === chosenItem);
            const hostile = Boolean(item.offense);
            const prop = state.contextualCombat && isImprovisedProp(item);
            if (prop) text.placeholder = 'How do you use it? For example, loop the rope around their ankles.';
            const recipients = prop ? [...activeEnemies(state), ...state.party.filter(m => !m.downed)]
                : hostile ? [...activeEnemies(state)] : state.party;
            if (item.offense === 'area' && enemies.length > 1) recipients.push({ name: 'All enemies' });
            const chosenRecipient = recipients.some(r => r.name === ui.itemRecipient) ? ui.itemRecipient
                : hostile || prop ? selectedFoe : actor.name;
            ui.itemRecipient = chosenRecipient;

            const itemChips = usableItems.map((entry) => {
                const active = entry.name === chosenItem;
                const chip = button(
                    formatConsumableHint(entry, state.codeAutoStatuses),
                    `momentum-chip${active ? ' is-selected' : ''}`,
                    () => {
                        if (ui.itemPick !== entry.name) ui.itemRecipient = null;
                        ui.itemPick = entry.name;
                        ui.focusKey = `item:${entry.name}`;
                        refreshHud();
                    },
                    { title: `Select ${entry.name}` },
                );
                chip.setAttribute('aria-pressed', String(active));
                chip.dataset.momentumKey = `item:${entry.name}`;
                return chip;
            });

            const recipientChips = recipients.map((member) => {
                const active = member.name === chosenRecipient;
                const isFoe = hostile || (prop && enemies.includes(member.name));
                const hpNote = member.downed ? 'DOWNED' : `${member.hp}/${member.maxHp}`;
                const chip = button(
                    member.hp == null ? '⚔ All enemies' : `${isFoe ? '⚔' : '🛡'} ${member.name} (${hpNote})`,
                    `momentum-chip ${isFoe ? 'is-foe' : 'is-ally'}${active ? ' is-selected' : ''}`,
                    () => {
                        ui.itemRecipient = member.name;
                        if (isFoe && member.hp != null) ui.targetEnemy = member.name;
                        ui.focusKey = `itemto:${member.name}`;
                        refreshHud();
                    },
                    { title: `Use ${chosenItem} on ${member.name}` },
                );
                chip.setAttribute('aria-pressed', String(active));
                chip.dataset.momentumKey = `itemto:${member.name}`;
                return chip;
            });

            sub.append(
                optionRow('Item', itemChips),
                optionRow(prop ? 'Target' : hostile ? 'Enemy' : 'Ally', recipientChips),
                ...(prop ? [el('span', 'momentum-muted', 'Describe the use. The GM judges the effect and whether the object is spent. 1 action · 0 Momentum.'), text] : []),
                ...(hostile ? [el('span', 'momentum-muted', '1 action · 1 item · 0 Momentum' +
                    (item.damage !== false && chosenRecipient === 'All enemies' ? ' · reduced damage per enemy' : ''))] : []),
                optionButton(
                    `Use ${chosenItem} → ${chosenRecipient}`,
                    () => {
                        const how = prop && text.value.trim() ? ' | ' + text.value.trim() : '';
                        sendAndClear(`[${actor.name} ITEM → ${chosenRecipient}] ${chosenItem}${how}`, true);
                    },
                    { className: 'momentum-submit-btn ' + (hostile || (prop && enemies.includes(chosenRecipient)) ? 'is-foe' : 'is-ally') },
                ),
            );
        }
    } else if (ui.menu === 'SKILL') {
        const readyPartners = eligibleTeamPartners(state, actor);
        const readySet = new Set(readyPartners.map((m) => m.name));
        ui.teamPartners = ui.teamPartners.filter((n) => readySet.has(n));
        const selectedPartners = readyPartners.filter((m) => ui.teamPartners.includes(m.name));
        const teamMembers = [actor, ...selectedPartners];
        const isTeam = teamMembers.length >= 2;
        const teamNames = teamMembers.map((m) => m.name);
        const teamMult = teamSkillMultiplier(teamMembers.length);

        const otherPartyMembers = state.party.filter((m) => m !== actor);
        const partnerChips = otherPartyMembers.map((m) => {
            const canJoin = readySet.has(m.name);
            const selected = canJoin && ui.teamPartners.includes(m.name);
            const unavailableNote = m.downed
                ? 'down'
                : combat.acted.includes(m.name)
                  ? 'acted'
                  : m.statuses?.SILENCED > 0
                    ? 'silenced'
                    : '';
            const label = canJoin
                ? `${selected ? '✓' : '+'} ${m.name} (${m.momentum}M)`
                : `${m.name} (${unavailableNote})`;
            const chip = button(
                label,
                `momentum-chip is-ally${selected ? ' is-selected' : ''}`,
                () => {
                    syncDraft();
                    if (ui.teamPartners.includes(m.name)) {
                        ui.teamPartners = ui.teamPartners.filter((n) => n !== m.name);
                    } else {
                        ui.teamPartners = [...ui.teamPartners, m.name];
                    }
                    ui.focusKey = `skteam:${m.name}`;
                    refreshHud();
                },
                {
                    disabled: !canJoin,
                    title: canJoin
                        ? `Combine turns & Momentum with ${m.name} (${m.momentum}M · spends ${m.name}'s turn this round so they cannot act afterwards)`
                        : m.downed
                          ? `${m.name} is DOWNED and cannot join a Team SKILL`
                          : combat.acted.includes(m.name)
                            ? `${m.name} already used their turn this round`
                            : `${m.name} is SILENCED and cannot use skills`,
                },
            );
            chip.setAttribute('aria-pressed', String(selected));
            chip.dataset.momentumKey = `skteam:${m.name}`;
            return chip;
        });

        const nonSingleScopes = ['All enemies', ...allies, 'Party'];
        const activeSkillTarget = nonSingleScopes.includes(ui.skillTarget) ? ui.skillTarget : selectedFoe;
        const isAllySkillTarget = allies.includes(activeSkillTarget) || activeSkillTarget === 'Party';
        const makeSkillTargetChip = (value, label, { isEnemyTarget = false, sideClass = '' } = {}) => {
            const selected = isEnemyTarget ? !nonSingleScopes.includes(ui.skillTarget) : ui.skillTarget === value;
            const chip = button(
                label,
                `momentum-chip${sideClass ? ` ${sideClass}` : ''}${selected ? ' is-selected' : ''}`,
                () => {
                    syncDraft();
                    ui.skillTarget = isEnemyTarget ? null : value;
                    ui.focusKey = `sktarget:${isEnemyTarget ? 'enemy' : value}`;
                    refreshHud();
                },
                {
                    title:
                        isEnemyTarget && enemies.length > 1
                            ? 'Click any enemy card above to switch target'
                            : `Target ${value}`,
                },
            );
            chip.setAttribute('aria-pressed', String(selected));
            chip.dataset.momentumKey = `sktarget:${isEnemyTarget ? 'enemy' : value}`;
            return chip;
        };
        const enemyTargetChips = [
            ...(selectedFoe
                ? [makeSkillTargetChip(selectedFoe, `⚔ ${selectedFoe}`, { isEnemyTarget: true, sideClass: 'is-foe' })]
                : []),
            ...(enemies.length > 1
                ? [makeSkillTargetChip('All enemies', '⚔ All enemies', { sideClass: 'is-foe' })]
                : []),
        ];
        const allyTargetChips = [
            ...allies.map((a) => makeSkillTargetChip(a, `🛡 ${a}`, { sideClass: 'is-ally' })),
            ...(allies.length > 1 ? [makeSkillTargetChip('Party', '🛡 Party', { sideClass: 'is-ally' })] : []),
        ];

        const targetRow = el('div', 'momentum-option-row');
        targetRow.append(el('span', 'momentum-option-title', 'Target'));
        const targetGroups = el('div', 'momentum-target-groups');
        if (enemyTargetChips.length) {
            const foeGrp = el('div', 'momentum-target-group is-foe');
            foeGrp.append(el('span', 'momentum-group-tag is-foe', 'Enemies'), ...enemyTargetChips);
            targetGroups.append(foeGrp);
        }
        if (allyTargetChips.length) {
            const allyGrp = el('div', 'momentum-target-group is-ally');
            allyGrp.append(el('span', 'momentum-group-tag is-ally', 'Allies'), ...allyTargetChips);
            targetGroups.append(allyGrp);
        }
        targetRow.append(targetGroups);

        text.placeholder = isTeam
            ? `Describe ${teamNames.join(' + ')}'s combined Team SKILL (×${teamMult} power · uses each member's turn)`
            : isAllySkillTarget
              ? `Describe your support, heal, cleanse, or buff on ${activeSkillTarget}…`
              : `Describe your skill against ${activeSkillTarget}…`;
        const cast = (t, to, desc) =>
            sendAndClear(
                isTeam
                    ? `[TEAM SKILL ${t.name} (${teamNames.join(' + ')}) → ${to}] ${desc.trim()}`
                    : `[SKILL ${t.name} → ${to}] ${prefixSpeaker(actor.name, desc)}`,
                true,
            );
        let chosen;
        const updateSubmitLabel = () => {
            if (!chosen) return;
            submit.querySelector('.momentum-opt-label').textContent = isTeam
                ? `Use Team ${chosen.name} (−${chosen.cost} each · ${teamNames.join(' + ')}) → ${activeSkillTarget}`
                : `Use ${chosen.name} (−${chosen.cost}) → ${activeSkillTarget}`;
        };
        const submit = optionButton(
            'Use skill',
            () => {
                if (chosen && text.value.trim()) cast(chosen, activeSkillTarget, text.value);
                else text.focus();
            },
            { className: `momentum-submit-btn ${isAllySkillTarget ? 'is-ally' : 'is-foe'}` },
        );
        const actorLv = getMemberLv(actor, state);
        const canTeamAfford = (t) => teamMembers.every((m) => M.affordable(m, getMemberLv(m, state), t));
        const tierBlockReason = (t) => {
            if (!isTeam) {
                return t.cost === 100 && actor.statuses?.EDGED > 0
                    ? 'Blocked by EDGED (75 M cap)'
                    : t.cost === 100 && actorLv < 3
                      ? 'Unlocks at LV 3'
                      : !M.affordable(actor, actorLv, t) ? `Needs ${t.cost} Momentum. ${actor.name} has ${actor.momentum}.` : '';
            }
            const blocker = teamMembers.find((m) => !M.affordable(m, getMemberLv(m, state), t));
            if (!blocker) return `×${teamMult} Team SKILL combo (${teamNames.join(' + ')})`;
            const bLv = getMemberLv(blocker, state);
            if (t.cost === 100 && blocker.statuses?.EDGED > 0) return `${blocker.name} blocked by EDGED (75 M cap)`;
            if (t.cost === 100 && bLv < 3) return `${blocker.name} unlocks Ultimate at LV 3`;
            return `${blocker.name} needs ${t.cost} M (${blocker.momentum}/100)`;
        };
        const buttons = M.tiers.map((t) =>
            optionButton(
                t.name + ' · ' + t.cost + (isTeam ? ' each' : ''),
                () => {
                    chosen = t;
                    ui.skillTier = t.name;
                    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(t === M.tiers[i])));
                    updateSubmitLabel();
                },
                {
                    className: 'momentum-tier-btn',
                    disabled: !canTeamAfford(t),
                    title: tierBlockReason(t),
                },
            ),
        );
        const savedTierIdx = ui.skillTier ? M.tiers.findIndex((t) => t.name === ui.skillTier) : -1;
        const firstAffordableIdx = buttons.findIndex((b) => !b.disabled);
        const initialTierIdx =
            savedTierIdx >= 0 && !buttons[savedTierIdx].disabled
                ? savedTierIdx
                : firstAffordableIdx >= 0
                  ? firstAffordableIdx
                  : 0;
        if (!buttons[initialTierIdx].disabled) buttons[initialTierIdx].click();
        if (!chosen) {
            submit.disabled = true;
            if (isTeam) {
                submit.querySelector('.momentum-opt-label').textContent = `Need 25+ Momentum each (${teamNames.join(' + ')})`;
            }
        }
        if (!chosen) sub.append(el('div', 'momentum-hint', 'Quick skills need 25 Momentum per participant. Build it with FIGHT, SHOOT or DEFEND.'));
        const presetSkills = ensurePresetSkills(actor);
        if (presetSkills.length) {
            const resolvePresetTarget = (scope) => {
                if (scope === 'all') return enemies.length > 1 ? 'All enemies' : selectedFoe;
                if (scope === 'self') return actor.name;
                if (scope === 'party') return allies.length > 1 ? 'Party' : actor.name;
                if (scope === 'ally') return allies.includes(activeSkillTarget) ? activeSkillTarget : actor.name;
                return selectedFoe || activeSkillTarget;
            };
            sub.append(
                optionRow(
                    'Presets',
                    presetSkills.map((sk) => {
                        const t = M.tiers[sk.tier] ?? M.tiers[0];
                        const effTarget = resolvePresetTarget(sk.scope);
                        const needsTeamForQuickParty =
                            !isTeam && sk.tier === 0 && /^(party|all allies|whole party)$/i.test(effTarget);
                        const payload = sk.description ? `${sk.name} — ${sk.description}` : sk.name;
                        const btn = optionButton(
                            `★ ${sk.name} · ${t.cost}${isTeam ? ' each' : ''} → ${effTarget}`,
                            () => cast(t, effTarget, payload),
                            {
                                className: 'momentum-send momentum-preset-cast',
                                disabled: !canTeamAfford(t) || needsTeamForQuickParty,
                                title: needsTeamForQuickParty
                                    ? 'Quick Party skills require a Team SKILL (toggle a teammate in Team up)'
                                    : !canTeamAfford(t)
                                      ? tierBlockReason(t)
                                      : sk.description || sk.name,
                            },
                        );
                        btn.dataset.momentumKey = `cast-preset:${actor.name}:${sk.name}`;
                        return btn;
                    }),
                ),
            );
        }
        sub.append(optionRow('Power', buttons), targetRow);
        if (partnerChips.length) sub.append(optionRow('Team up', partnerChips));
        sub.append(text);
        if (onFix) {
            const actionBar = el('div', 'momentum-skill-actions');
            const savePresetBtn = button(
                '★ Save preset',
                'momentum-gear-btn momentum-save-preset-btn',
                () => {
                    const raw = text.value.trim();
                    if (!raw) {
                        text.focus();
                        return;
                    }
                    const split = raw.match(/^([^—:\n]{1,48}?)\s*(?:—|:|-)\s*(.+)$/);
                    const name = (split ? split[1] : raw.slice(0, 36)).trim();
                    const description = (split ? split[2] : raw.length > 36 ? raw : '').trim();
                    const tierIdx = chosen ? Math.max(0, M.tiers.indexOf(chosen)) : 0;
                    const scope =
                        activeSkillTarget === 'All enemies'
                            ? 'all'
                            : activeSkillTarget === 'Party'
                              ? 'party'
                              : activeSkillTarget === actor.name
                                ? 'self'
                                : allies.includes(activeSkillTarget)
                                  ? 'ally'
                                  : 'enemy';
                    onFix({ op: 'skill', action: 'add', target: actor.name, name, tier: tierIdx, scope, description });
                },
                { title: 'Save the current skill text, power tier, and target scope as a 1-click preset for this character' },
            );
            savePresetBtn.dataset.momentumKey = `save-preset:${actor.name}`;
            actionBar.append(submit, savePresetBtn);
            sub.append(actionBar);
        } else {
            sub.append(submit);
        }

        const extraRows = [];
        const hasIdeas = combat.options?.actor === actor.name && combat.options.ideas?.length > 0;
        if (hasIdeas) {
            extraRows.push(
                optionRow(
                    'Ideas',
                    combat.options.ideas.map((idea) =>
                        optionButton(idea, () => {
                            text.value = idea;
                            syncDraft();
                            text.focus();
                        }),
                    ),
                ),
            );
        }
        const envEntries = [
            ...(combat.env?.objects ?? []),
            ...(combat.env?.bystanders ?? []),
            ...(combat.env?.factors ?? []),
        ].filter((entry) => typeof entry === 'string' && entry.trim());
        if (envEntries.length) {
            extraRows.push(
                optionRow(
                    'Arena (ENV)',
                    envEntries.map((entry) =>
                        optionButton(
                            entry,
                            () => {
                                const cur = text.value.trim();
                                text.value = cur ? `${cur} (${entry}) ` : `Use ${entry} to `;
                                syncDraft();
                                text.focus();
                            },
                            {
                                className: 'momentum-env-option',
                                title: `Use "${entry}" in your SKILL (creative arena plays earn a Momentum refund + bonus status)`,
                            },
                        ),
                    ),
                ),
            );
        }
        if (actor.recent.length) {
            extraRows.push(
                optionRow(
                    'Recent',
                    actor.recent.map((r) => {
                        const t = M.tiers[r.tier];
                        const same = targets.includes(r.target);
                        const effTarget = same ? r.target : activeSkillTarget;
                        const needsTeamForQuickParty =
                            !isTeam && r.tier === 0 && /^(party|all allies|whole party)$/i.test(effTarget);
                        return optionButton(
                            r.name + ' · ' + t.cost + (isTeam ? ' each' : '') + ' → ' + effTarget,
                            () => {
                                if (same) cast(t, r.target, r.description);
                                else {
                                    buttons[r.tier].click();
                                    text.value = r.description;
                                    syncDraft();
                                    cast(t, activeSkillTarget, r.description);
                                }
                            },
                            {
                                className: 'momentum-send',
                                disabled: !canTeamAfford(t) || needsTeamForQuickParty,
                                title: needsTeamForQuickParty
                                    ? 'Quick Party skills require a Team SKILL (toggle a teammate in Team up)'
                                    : !canTeamAfford(t) ? tierBlockReason(t) : r.description,
                            },
                        );
                    }),
                ),
            );
        }
        if (extraRows.length) {
            const isOpen = Boolean(ui.extrasOpen || hasIdeas);
            const extrasWrap = el('div', 'momentum-extras');
            const summaryBits = [
                ...(hasIdeas ? [`${combat.options.ideas.length} ideas`] : []),
                ...(envEntries.length ? [`${envEntries.length} arena`] : []),
                ...(actor.recent.length ? [`${actor.recent.length} recent`] : []),
            ];
            const toggleBtn = button(
                `Shortcuts & Arena (${summaryBits.join(' · ')}) ${isOpen ? '▾' : '▸'}`,
                `momentum-extras-toggle${isOpen ? ' is-selected' : ''}`,
                () => {
                    syncDraft();
                    ui.extrasOpen = !isOpen;
                    ui.focusKey = 'skextras';
                    refreshHud();
                },
                { title: 'Show or hide Arena (ENV) prompts and recent skills' },
            );
            toggleBtn.setAttribute('aria-expanded', String(isOpen));
            toggleBtn.dataset.momentumKey = 'skextras';
            const extrasBody = el('div', `momentum-extras-body${isOpen ? ' is-open' : ''}`);
            extrasBody.append(...extraRows);
            extrasWrap.append(toggleBtn, extrasBody);
            sub.append(extrasWrap);
        }
    }
    if (ui.menu) box.append(sub);
    return box;
}

function recentDefenses(state) {
    const combat = state.combat;
    const targets = new Set(combat.attacks.flatMap((attack) => attack.hits.map((hit) => hit.name)));
    const rows = [...targets]
        .map((name) => {
            const recent = defenseHistory(combat, name);
            return recent.length ? [name, recent] : null;
        })
        .filter(Boolean);
    if (!rows.length) return null;
    const box = el('div', 'momentum-habits');
    box.title = 'Each defender’s last three results. Arrows show how a submitted verdict changed. Holding effective protection keeps normal Momentum.';
    box.append(el('div', 'momentum-hud-label', 'YOUR LAST DEFENSES'));
    for (const [name, recent] of rows) {
        const line = el('div', 'momentum-habit-row');
        line.append(el('span', 'momentum-name', name));
        line.append(
            el(
                'span',
                'momentum-habit-moves',
                recent
                    .map((entry) => {
                        const adjusted = entry.baseVerdict && entry.baseVerdict !== entry.verdict;
                        const label = adjusted
                            ? `${entry.downgrade ? 'repeat' : 'counter blocked'} ${entry.baseVerdict} → ${entry.verdict}`
                            : entry.verdict;
                        const foe = entry.attacker ? ` vs ${entry.attacker}` : '';
                        return `${describeDefense(entry)} (R${entry.round}${foe}${label ? ', ' + label : ''})`;
                    })
                    .join(' · '),
            ),
        );
        box.append(line);
    }
    return box;
}

function defenseMenu(state, send) {
    const box = el('div', 'momentum-menu-box');
    const list = el('div', 'momentum-incoming');
    const attacks = state.combat.attacks;
    const anyTactical = attacks.some((a) => a.nonDamaging);
    const allTactical = attacks.length > 0 && attacks.every((a) => a.nonDamaging);
    for (const attack of attacks) {
        const synLabels = attack.nonDamaging || !statusCombosEnabled(state, attack)
            ? []
            : [
                  ...new Set(
                      attack.hits
                          .map((hit) =>
                              detectEnemyAttackSynergy({
                                  attackName: attack.name ?? '',
                                  attackerName: attack.attacker ?? '',
                                  member: findMember(state, hit.name),
                                  env: state.combat.env,
                                  scene: state.scene,
                                  nsfw: Boolean(state.nsfw),
                              })?.label,
                          )
                          .filter(Boolean),
                  ),
              ];
        const tacBadge = attack.nonDamaging ? ' [TACTICAL · 0 DMG]' : '';
        const synSuffix = synLabels.length ? ` · ⚠ ${synLabels.join(', ')}` : '';
        list.append(
            el(
                'div',
                'momentum-incoming-row',
                `${attack.attacker}: ${attack.name}${tacBadge} → ${attack.hits.map(hit => state.aiOutcomes && !attack.nonDamaging
                    ? hit.name + ' (up to ' + hit.damage + ' HP)' : hit.name).join(', ')}${synSuffix}`,
            ),
        );
    }
    box.append(list);
    const habits = recentDefenses(state);
    if (habits) box.append(habits);
    const defText = MASTER_CONFIG.uiText?.defense ?? {};
    const defLabels = {
        DODGE: defText.dodge ?? 'DODGE',
        BLOCK: defText.block ?? 'BLOCK',
        COUNTER: defText.counter ?? 'COUNTER',
        INTERRUPT: defText.interrupt ?? 'INTERRUPT',
    };
    const row = el('div', 'momentum-menu');
    const defCommands = allTactical
        ? ['INTERRUPT', 'COUNTER', 'DODGE', 'BLOCK']
        : anyTactical
          ? ['DODGE', 'BLOCK', 'INTERRUPT', 'COUNTER']
          : ['DODGE', 'BLOCK', 'COUNTER'];
    for (const name of defCommands) {
        const display = defLabels[name] ?? name;
        row.append(
            commandButton(display, 'momentum-draft', () => send(`${name}: `, false), {
                title:
                    name === 'INTERRUPT'
                        ? "Describe how you stop or foil the enemy's tactical action before it finishes"
                        : 'Describe how; the clearer the answer to the attack, the better',
            }, name),
        );
    }
    row.append(menuToggle('ENV'));
    box.append(row);
    if (ui.menu === 'ENV') box.append(envPanel(state.combat.env, '', send));
    box.append(
        el(
            'div',
            'momentum-hint',
            allTactical
                ? "Describe how you interrupt, foil, or counter the enemy's action, then send."
                : anyTactical
                  ? 'Describe how you defend against attacks and interrupt tactical actions, then send.'
                  : 'Describe how you defend against every part of the attack, then send.',
        ),
    );
    return box;
}

let lastArgs = null;

/** The HUD button that has focus, so a redraw can give it back. */
function focusedKey(hud) {
    const active = document.activeElement;
    return hud && active && hud.contains(active) ? (active.dataset.momentumKey ?? null) : null;
}

/**
 * Numbers the choices the digit keys pick from: the open menu's options, or else the commands.
 * The numbers show only with a keyboard and a mouse (see style.css).
 */
function markKeys(battle, keyboard) {
    const options = [...battle.querySelectorAll('.momentum-option')];
    options.forEach((node, index) => {
        node.dataset.momentumKey = `opt:${index}`;
    });
    if (!keyboard) return;
    const level = options.length ? options : [...battle.querySelectorAll('.momentum-menu .momentum-menu-btn')];
    level
        .filter((node) => !node.disabled)
        .slice(0, 9)
        .forEach((node, index) => {
            const hint = el('span', 'momentum-key', String(index + 1));
            hint.setAttribute('aria-hidden', 'true');
            node.append(hint);
            node.setAttribute('aria-keyshortcuts', String(index + 1));
        });
}

/** Rebuilds the HUD from the latest state. */
export function renderHud(
    state,
    {
        enabled,
        send,
        sendOnClick = true,
        onCodex = null,
        onShop = null,
        hints = {},
        onDismissHint = null,
        collapsed,
        onToggle,
        onUndo,
        writing = false,
        keyboard = false,
        floating = false,
        canFloat = false,
        skin = 'classic',
        windowRect = null,
        onLayout = null,
        onWindowChange = null,
        chat = null,
        choices = null,
        onContinue = null,
        onFix = null,
        scene = null,
        worldBarShown = false,
        codexReviewCount = 0,
        setupWarning = null,
        onSetupCheck = null,
    },
) {
    lastArgs = {
        state,
        enabled,
        send,
        sendOnClick,
        onCodex,
        onShop,
        hints,
        onDismissHint,
        collapsed,
        onToggle,
        onUndo,
        writing,
        keyboard,
        floating,
        canFloat,
        skin,
        windowRect,
        onLayout,
        onWindowChange,
        chat,
        choices,
        onContinue,
        onFix,
        scene,
        worldBarShown,
        codexReviewCount,
        setupWarning,
        onSetupCheck,
    };
    let hud = document.getElementById(HUD_ID);
    const restoreKey = ui.focusKey ?? focusedKey(hud);
    ui.focusKey = null;
    const host = document.getElementById('form_sheld');
    const storyChoices = choices?.list?.length && !state?.combat && !state?.gameOver && !writing ? choices : null;
    if (!enabled || !state || !host) {
        hud?.remove();
        notifyHudCutout();
        return;
    }
    if (!hud) {
        hud = el('div');
        hud.id = HUD_ID;
        hud.setAttribute('aria-label', 'Momentum battle HUD');
        host.prepend(hud);
    }
    hud.dataset.skin = skin || 'classic';
    placeHud(hud, { floating, host, rect: windowRect, onChange: onWindowChange });
    hud.replaceChildren();

    const top = el('div', 'momentum-hud-top');
    const activeScene = scene ?? state.scene ?? null;
    const sceneFix = writing || state.gameOver ? null : onFix;
    const spotted = activeSpottedEncounter(state, activeScene);
    top.append(
        renderSummary(state, {
            captive: !worldBarShown && sceneState(activeScene).captive,
            spotted: collapsed && !worldBarShown ? spotted : null,
        }),
    );
    const tb = MASTER_CONFIG.uiText?.topBar ?? {};
    const hd = MASTER_CONFIG.uiText?.headers ?? {};
    const cmdT = MASTER_CONFIG.uiText?.commands ?? {};
    const tipT = MASTER_CONFIG.uiText?.tips ?? {};

    const toggle = button(collapsed ? (tb.show ?? 'Show') : (tb.hide ?? 'Hide'), 'momentum-hud-toggle', onToggle);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.dataset.momentumKey = 'hide';
    const details = button('', `momentum-hud-toggle${ui.detailsOpen ? ' is-selected' : ''}`, () => {
        ui.detailsOpen = !ui.detailsOpen;
        refreshHud();
    });
    setLabel(
        details,
        ui.detailsOpen ? (tb.partyOpen ?? 'Party & Inventory ▾') : (tb.partyClosed ?? 'Party & Inventory ▸'),
        tb.partyShort ?? 'Party & Bag',
    );
    details.setAttribute('aria-expanded', String(ui.detailsOpen));
    details.dataset.momentumKey = 'details';
    let codexTopBtn = null;
    if (onCodex && !worldBarShown && !state.combat && !state.gameOver) {
        const baseCodex = tb.codex ?? 'Codex';
        const codexLabel = codexReviewCount > 0 ? `${baseCodex} (${codexReviewCount})` : baseCodex;
        codexTopBtn = button(
            '',
            `momentum-hud-toggle momentum-hud-codex${codexReviewCount > 0 ? ' is-set' : ''}`,
            onCodex,
            {
                disabled: writing,
                title:
                    codexReviewCount > 0
                        ? `Open the NPC, location and news Codex (${codexReviewCount} item${codexReviewCount === 1 ? '' : 's'} awaiting review)`
                        : 'Open the NPC, location and news Codex',
            },
        );
        setLabel(codexTopBtn, codexLabel, codexLabel);
        codexTopBtn.dataset.momentumKey = 'codex-top';
    }
    let chatButton = null;
    const showChat = Boolean(chat) && !state.gameOver;
    if (showChat) {
        const chatOverrideActive = state.combat
            ? (chat.choices?.battleLength ?? 'default') !== 'default' ||
              (!chat.simplePreset && (chat.choices?.battleDensity ?? 'default') !== 'default')
            : Boolean(chat.overridden);
        chatButton = button(
            '',
            `momentum-hud-toggle momentum-hud-chat${chatOverrideActive ? ' is-set' : ''}${ui.chatOpen ? ' is-selected' : ''}`,
            () => {
                ui.chatOpen = !ui.chatOpen;
                refreshHud();
            },
            {
                title: state.combat
                    ? 'Battle response length (change prose length mid-battle for this chat)'
                    : chat.overridden
                      ? "This chat's battles & quick tools (this chat has its own battle choices)"
                      : "This chat's battles, Setup Check, Master Control & How to Play",
            },
        );
        chatButton.textContent = chatOverrideActive ? '⚙*' : '⚙';
        chatButton.setAttribute(
            'aria-label',
            state.combat
                ? 'Battle response length'
                : chatOverrideActive
                  ? "This chat's battles (changed for this chat)"
                  : "This chat's battles",
        );
        chatButton.setAttribute('aria-expanded', String(ui.chatOpen));
        chatButton.dataset.momentumKey = 'chat';
    }
    let layout = null;
    if (onLayout && canFloat) {
        layout = button(
            floating ? (tb.dock ?? 'Dock') : (tb.float ?? 'Float'),
            'momentum-hud-toggle momentum-hud-layout',
            () => onLayout(floating ? 'docked' : 'floating'),
            {
                title: floating
                    ? 'Put the HUD back above the chat box'
                    : 'Make the HUD a window you can drag (by this bar) and resize (from its corner)',
            },
        );
        layout.dataset.momentumKey = 'layout';
    }
    if (onUndo && (state.combat || state.gameOver || state.aftermath)) {
        const undo = button('', 'momentum-hud-toggle momentum-hud-undo', onUndo, {
            disabled: writing,
            title: writing ? 'Wait for the reply to finish' : 'Delete the last reply and your command, to redo the turn',
        });
        setLabel(undo, tb.undo ?? '↶ Undo', tb.undoShort ?? '↶');
        undo.dataset.momentumKey = 'undo';
        top.append(undo);
    }
    const activeShop = !state.combat ? findShopForScene(state.shops, activeScene) : null;
    let shopTopBtn = null;
    if (onShop && activeShop) {
        shopTopBtn = button('', 'momentum-hud-toggle momentum-hud-shop', onShop, {
            disabled: writing,
            title: `Open ${activeShop.name} shop screen`,
        });
        setLabel(shopTopBtn, `🛒 ${activeShop.name}`, '🛒');
        shopTopBtn.dataset.momentumKey = 'shop';
    }
    top.append(details, ...(shopTopBtn ? [shopTopBtn] : []), ...(codexTopBtn ? [codexTopBtn] : []), ...(chatButton ? [chatButton] : []), ...(layout ? [layout] : []), toggle);
    if (floating) top.title = 'Drag to move · double-click to reset';
    hud.append(top);
    hud.classList.toggle('is-keyboard', Boolean(keyboard));
    const finish = () => {
        const target = restoreKey && hud.querySelector(`[data-momentum-key="${CSS.escape(restoreKey)}"]`);
        if (target && !target.disabled) target.focus({ preventScroll: true });
        notifyHudCutout();
    };
    if (collapsed) return finish();
    if (ui.detailsOpen && (onCodex || onShop)) {
        const bar = el('div', 'momentum-hud-quickbar');
        if (onCodex) {
            const baseOpenCodex = tb.openCodex ?? 'Open Codex';
            const openCodexLabel = codexReviewCount > 0 ? `${baseOpenCodex} (${codexReviewCount})` : baseOpenCodex;
            bar.append(button(openCodexLabel, 'momentum-hud-toggle momentum-open-codex', onCodex, { disabled: writing }));
        }
        if (onShop) {
            const shopCount = Array.isArray(state.shops) ? state.shops.length : 0;
            const baseShop = tb.openShop ?? '🛒 Open Shop';
            const openShopLabel = activeShop
                ? `🛒 Shop: ${activeShop.name}`
                : shopCount > 0
                  ? `🛒 Shops (${shopCount})`
                  : baseShop;
            bar.append(button(openShopLabel, 'momentum-hud-toggle momentum-open-shop', onShop, { disabled: writing }));
        }
        hud.append(bar);
    }
    if (ui.detailsOpen)
        hud.append(
            renderDetails(state, {
                onContinue: state.combat || state.gameOver || writing ? null : onContinue,
                onFix,
                canChangeGear: !writing && !state.gameOver && state.combat?.phase !== 'defense',
                scene: activeScene,
                spotted: worldBarShown ? null : spotted,
            }),
        );
    if (showChat && ui.chatOpen) hud.append(renderChatPanel(chat, { inCombat: Boolean(state.combat) }));

    if (state.gameOver) {
        hud.append(el('div', 'momentum-gameover', hd.gameOver ?? 'GAME OVER'));
        hud.append(el('div', 'momentum-hint', hd.gameOverHint ?? 'Press ↶ Undo to take back the last turn, or use /momentum revive.'));
        return finish();
    }
    const combat = state.combat;
    if (!combat) {
        ui.menu = null;
        ui.turnKey = null;
        ui.targetEnemy = null;
        ui.skillTarget = null;
        ui.skillTier = null;
        ui.teamPartners = [];
        ui.talkPartners = [];
        ui.talkTarget = null;
        ui.itemPick = null;
        ui.itemRecipient = null;
        ui.extrasOpen = false;
        ui.stagedPos = null;
        ui.stagedSpot = null;
        ui.draftText = '';
        if (setupWarning && !hints['setup-nudge']) {
            const nudge = el('div', 'momentum-setup-nudge');
            nudge.setAttribute('role', 'status');
            nudge.append(el('span', '', `⚠ ${setupWarning}`));
            if (onSetupCheck) {
                nudge.append(button('Check my setup', 'momentum-hud-toggle momentum-setup-nudge-open', onSetupCheck));
            }
            if (onDismissHint) {
                nudge.append(
                    button('×', 'momentum-hud-toggle momentum-setup-nudge-dismiss', () => onDismissHint('setup-nudge'), {
                        title: 'Dismiss setup reminder',
                    }),
                );
            }
            hud.append(nudge);
        }
        if (!ui.detailsOpen) {
            const storyParty = renderStoryPartyStrip(state);
            if (storyParty) hud.append(storyParty);
        }
        if (!worldBarShown && !ui.detailsOpen && (spotted || hasSceneState(activeScene))) {
            hud.append(renderSceneStateBar(activeScene, { onFix: sceneFix, spotted }));
        }
        if (spotted) hud.append(renderSpottedEncounterBar(spotted, state, { send, writing, onFix: sceneFix }));
        if (state.aftermath?.recap && ui.recapClosed !== recapKey(state.aftermath)) hud.append(renderRecap(state, keyboard));
        if (storyChoices && ui.choicesClosed !== storyChoices.key) hud.append(renderChoices(storyChoices, send));
        return finish();
    }

    const actor = combat.phase === 'player' ? currentActor(state) : null;
    const turnKey = `${combat.seed}|${combat.round}|${combat.phase}|${actor?.name ?? ''}`;
    if (ui.turnKey !== turnKey) {
        ui.turnKey = turnKey;
        ui.menu = null;
        ui.skillTarget = null;
        ui.skillTier = null;
        ui.teamPartners = [];
        ui.talkPartners = [];
        ui.talkTarget = null;
        ui.itemPick = null;
        ui.itemRecipient = null;
        ui.extrasOpen = false;
        ui.stagedPos = null;
        ui.stagedSpot = null;
        ui.draftText = '';
    }

    const battle = el('div', 'momentum-battle');
    const header = el('div', 'momentum-battle-head');
    const phase = {
        player: hd.playerPhase ?? 'PLAYER PHASE',
        enemy: hd.enemyPhase ?? 'ENEMY TURN',
        defense: hd.defensePhase ?? 'DEFENSE',
    }[combat.phase];
    const cls = el('span', 'momentum-class', combat.cls);
    header.append(cls, el('span', 'momentum-round', `ROUND ${combat.round} · ${phase}`));
    if (combat.theme) {
        const theme = el('span', 'momentum-theme', `THEME: ${combat.theme}`);
        theme.title = 'Rolled with this random encounter; the AI keeps it for the whole fight';
        header.append(theme);
    }
    battle.inert = writing;
    battle.append(header);

    const activeFoes = activeEnemies(state);
    const canTargetEnemies = Boolean(actor && combat.phase === 'player' && activeFoes.length > 0);
    const selectedEnemy = canTargetEnemies ? resolveSelectedEnemy(state) : null;
    const multiEnemy = activeFoes.length > 1;
    const foeHead = el('div', 'momentum-side-head is-foe');
    foeHead.append(el('span', 'momentum-side-tag is-foe', `${hd.enemies ?? '⚔ ENEMIES'} (${activeFoes.length})`));
    if (canTargetEnemies && multiEnemy && selectedEnemy) {
        foeHead.append(
            el('span', 'momentum-target-hint', `SELECT TARGET · click an enemy card (${selectedEnemy.name} targeted)`),
        );
    }
    battle.append(foeHead);

    const enemies = el('div', 'momentum-enemies');
    combat.enemies.forEach((enemy) =>
        enemies.append(
            enemyRow(enemy, state, send, {
                selectable: canTargetEnemies,
                selected: enemy === selectedEnemy,
                multiEnemy,
            }),
        ),
    );
    battle.append(enemies);

    const allyHead = el('div', 'momentum-side-head is-ally');
    allyHead.append(el('span', 'momentum-side-tag is-ally', `${hd.allies ?? '🛡 ALLIES'} (${state.party.length})`));
    battle.append(allyHead);
    battle.append(partyStrip(state));

    if (combat.phase === 'player') {
        if (actor) {
            if (!ui.menu) {
                offerHint(
                    battle,
                    'attack',
                    tipT.attack ?? 'Pick an enemy and use FIGHT to build Momentum. Quick skills cost 25. DEFEND spends this turn to reduce incoming damage.',
                );
            }
            battle.append(playerMenu(state, actor, send, writing ? null : onFix));
        }
    } else if (combat.phase === 'enemy') {
        battle.append(el('div', 'momentum-turn is-foe', cmdT.awaitingEnemy ?? 'AWAITING ENEMY ACTION'));
        const row = el('div', 'momentum-menu');
        row.append(
            commandButton(
                cmdT.enemyTurnBtn ?? 'ENEMY TURN',
                'momentum-send',
                () => send('(Wait for the enemies to make their move.)', true),
                {},
                'ENEMY TURN',
            ),
        );
        battle.append(row);
    } else {
        battle.append(el('div', 'momentum-turn is-foe', cmdT.defendYourself ?? 'DEFEND YOURSELF'));
        const incoming = combat.attacks.find(a => a.hits.length);
        if (incoming) offerHint(battle, 'defense', `Respond now, even if you chose DEFEND. For example, “${incoming.hits[0].name} ${incoming.nonDamaging ? 'interrupts' : 'dodges'} ${incoming.attacker}’s ${incoming.name} by moving behind cover.” Describe each defender.`);
        battle.append(defenseMenu(state, send));
    }
    for (const node of battle.querySelectorAll('.momentum-menu-btn')) {
        if (node.classList.contains('momentum-draft') || node.classList.contains('momentum-send')) actionLabel(node, node.classList.contains('momentum-send'));
    }
    for (const node of battle.querySelectorAll('.momentum-demand')) actionLabel(node, true);
    const reasons = new Set([...battle.querySelectorAll('button')].filter(btn => btn.disabled && btn.title &&
        ['momentum-menu-btn', 'momentum-tier-btn', 'momentum-submit-btn'].some(cls => btn.classList.contains(cls))).map(btn => btn.title));
    if (reasons.size) {
        const why = el('details', 'momentum-why');
        why.append(el('summary', '', 'Why are some actions unavailable?'));
        for (const reason of reasons) why.append(el('div', '', reason));
        battle.append(why);
    }
    markKeys(battle, keyboard);
    hud.append(battle);
    finish();
}

function refreshHud() {
    if (lastArgs) renderHud(lastArgs.state, lastArgs);
}

export function removeHud() {
    document.getElementById(HUD_ID)?.remove();
    notifyHudCutout();
}

function isTextField(node) {
    return Boolean(node && (node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)));
}

/** The buttons arrow keys move between: the row or the open menu the focused button is in. */
function focusGroup(hud, active) {
    const options = [...hud.querySelectorAll('.momentum-battle .momentum-option')];
    if (options.includes(active)) return options;
    const row = active.closest('.momentum-menu, .momentum-hud-top');
    return row ? [...row.querySelectorAll('button')] : [];
}

/**
 * Battle keys (desktop): 1–9 pick a command, or a choice of the open menu; arrows move between
 * buttons; Escape closes the menu. Digits also work from the empty chat box, except while
 * defending, when you are expected to type. Returns true when the key was used.
 * @param {KeyboardEvent} event
 */
export function handleHudKey(event, { writing = false } = {}) {
    const hud = document.getElementById(HUD_ID);
    const battle = hud?.querySelector('.momentum-battle');
    if (event.key === 'Escape' && hud && hud.contains(document.activeElement) && !(battle && ui.menu)) {
        const close = hud.querySelector('.momentum-recap-close');
        if (ui.chatOpen || close) {
            event.preventDefault();
            if (ui.chatOpen) {
                ui.chatOpen = false;
                ui.focusKey = 'chat';
                refreshHud();
            } else {
                close.click();
            }
            return true;
        }
    }
    if (!battle || !lastArgs?.keyboard || lastArgs.collapsed) return false;
    if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return false;
    if (document.querySelector('dialog[open], .popup[open]')) return false;

    const active = document.activeElement;
    const inHud = hud.contains(active);
    const chatBox = active?.id === 'send_textarea';
    const emptyChatBox = chatBox && !active.value;
    const defending = lastArgs.state?.combat?.phase === 'defense';
    if (inHud && isTextField(active)) return false;
    const free = inHud || !isTextField(active) || (emptyChatBox && !defending);

    if (/^[1-9]$/.test(event.key) && free && !writing && !event.shiftKey) {
        const options = [...battle.querySelectorAll('.momentum-option')];
        const level = (options.length ? options : [...battle.querySelectorAll('.momentum-menu .momentum-menu-btn')]).filter(
            (n) => !n.disabled,
        );
        const target = level[Number(event.key) - 1];
        if (!target) return false;
        event.preventDefault();
        target.focus({ preventScroll: true });
        ui.viaKeyboard = true;
        try {
            target.click();
        } finally {
            ui.viaKeyboard = false;
        }
        return true;
    }
    if (event.key === 'Escape' && ui.menu && (inHud || !isTextField(active) || emptyChatBox)) {
        event.preventDefault();
        ui.focusKey = `cmd:${ui.menu}`;
        ui.menu = null;
        refreshHud();
        return true;
    }
    if (inHud && /^Arrow(Left|Right|Up|Down)$/.test(event.key)) {
        const group = focusGroup(hud, active).filter((n) => !n.disabled);
        const index = group.indexOf(active);
        if (index < 0) return false;
        const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
        event.preventDefault();
        group[(index + step + group.length) % group.length].focus();
        return true;
    }
    return false;
}

/**
 * Puts each message's engine results under its text, and gives the messages of a fight the
 * battle look: replies in a black box (results as its last section), commands as slim lines.
 * Only classes are added: the saved text, swipes and edits are untouched.
 * @param {Map<number, object[]>} eventsByIndex
 * @param {{enabled: boolean, battle?: Map<number, string>|null, inBattle?: boolean}} options
 */
export function renderMessageResults(eventsByIndex, { enabled, battle = null, inBattle = false }) {
    // Only loaded messages have DOM nodes. Walk those once, even for a long campaign.
    document.body.classList.toggle('momentum-battle-box', Boolean(battle && inBattle));
    for (const row of document.querySelectorAll('#chat .mes[mesid]')) {
        const id = row.getAttribute('mesid');
        const index = id === '' ? NaN : Number(id);
        const kind = battle?.get(index);
        row.classList.toggle('momentum-battle-command', kind === 'command');
        row.classList.toggle('momentum-battle-reply', kind === 'reply');

        const previous = row.querySelector('.momentum-results');
        const events = enabled && eventsByIndex.get(index);
        const text = events?.length && row.querySelector('.mes_block .mes_text');
        if (!text) {
            previous?.remove();
            continue;
        }
        // A fresh replay can give us new objects for the same results. Keep the original
        // nodes (including focus and open breakdowns) unless the content or row changed.
        const signature = `${index}|${JSON.stringify(events)}`;
        if (previous?.previousElementSibling === text && renderedResults.get(previous) === signature) continue;
        previous?.remove();
        const box = el('div', 'momentum-results');
        box.setAttribute('aria-label', 'Momentum engine results');
        events.forEach((event, n) => {
            const prefix = event.kind === 'warn' ? 'Engine note: ' : event.kind === 'fix' ? 'Fix: ' : '';
            if (!event.detail) {
                box.append(el('div', `momentum-result momentum-result-${event.kind}`, prefix + event.text));
                return;
            }
            // Tap or click a result to see how it was worked out (kept open across redraws).
            const key = `${index}|${n}|${event.text}`;
            const line = el('details', `momentum-result momentum-result-${event.kind} has-detail`);
            const summary = el('summary', '', prefix + event.text);
            summary.title = event.detail;
            line.append(summary, el('div', 'momentum-result-detail', event.detail));
            line.open = openDetails.has(key);
            line.addEventListener('toggle', () => (line.open ? openDetails.add(key) : openDetails.delete(key)));
            box.append(line);
        });
        renderedResults.set(box, signature);
        text.after(box);
    }
}
