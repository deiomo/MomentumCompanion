// Store only the switches that affect replay of a turn. Never restore arbitrary
// settings (profiles, prompts, content preferences, etc.) from chat metadata.
import { isSystemMessage, storyIndex } from './text.js';
import { chatRules } from './interpretation.js';

const defaults = {
    contextualCombat: false,
    aiOutcomes: false,
    characterStats: true,
    codeDefenseHabits: true,
    defenseEvasionRoll: false,
    codeEnemyAdapt: true,
    codeAutoStatuses: true,
    codeStatusCombos: false,
    codeGearScaling: true,
    forgiving: false,
    ambushes: false,
    enemyTraits: false,
    storyChoices: true,
};

export function turnRules(settings, fallback = defaults) {
    const rules = {};
    for (const key of Object.keys(defaults)) {
        rules[key] = typeof settings?.[key] === 'boolean' ? settings[key] : fallback[key];
    }
    return { ...rules, ...chatRules(settings, fallback) };
}

// Preserve createState's sparse representation, including after a historical
// turn ends. The next prompt and the next player action use the live settings.
export function setTurnRules(state, rules) {
    Object.assign(state, chatRules(rules));
    for (const [key, defaultValue] of Object.entries(defaults)) {
        if (key === 'storyChoices') continue;
        if (rules[key] === defaultValue) delete state[key];
        else state[key] = rules[key];
    }
}

export function turnSeed(message, reply = false) {
    const seed = message?.extra?.momentum_seed;
    if (!Number.isSafeInteger(seed) || seed < 0) return null;
    if (!reply) return seed;
    const original = message.extra.momentum_reply_seed;
    return Number.isSafeInteger(original) && original > seed ? original : seed + 1;
}

// The player message owns its answer, including regenerated answers and swipes.
// A greeting or an unprompted GM message needs a snapshot of its own.
export function ruleChanges(chat, settings, { recalculate = false, start = 0, end = chat.length } = {}) {
    const rules = turnRules(settings);
    const changes = [];
    for (let i = start; i < end; i++) {
        const message = chat[i];
        if (!message || isSystemMessage(message)) continue;
        if (!message.is_user && chat[storyIndex(chat, i - 1)]?.is_user) continue;
        const previous = message.extra;
        const seed = turnSeed(message);
        if (!recalculate && previous?.momentum_rules && seed != null) continue;
        // Freeze the original RNG input so protecting existing turns preserves their rolls.
        const saved = !recalculate && previous?.momentum_rules;
        const next = { ...previous, momentum_rules: { ...(saved || rules) }, momentum_seed: seed ?? i };
        // Distinguish old defenses against synthesized attacks from turns
        // recorded after Hybrid began requiring an explicit enemy move.
        if (!saved && rules.contextualCombat) next.momentum_rules.taggedEnemyMoves = true;
        if (seed == null && message.is_user && isSystemMessage(chat[i + 1])) {
            let reply = i + 1;
            while (reply < end && isSystemMessage(chat[reply])) reply++;
            if (reply < end && chat[reply] && !chat[reply].is_user) next.momentum_reply_seed = reply;
        }
        if (typeof previous?.momentum_defense_code === 'boolean') {
            if (recalculate) next.momentum_defense_code = rules.codeDefenseHabits;
            else next.momentum_rules.codeDefenseHabits = previous.momentum_defense_code;
        }
        changes.push({ index: i, message, previous, next });
    }
    return changes;
}

/** Build the preview without mutating chat, message extras or swipe metadata. */
export function previewRuleChanges(chat, changes) {
    const preview = chat.slice();
    for (const { index, message, next } of changes) preview[index] = { ...message, extra: next };
    return preview;
}

export function applyRuleChanges(changes) {
    const restore = [];
    for (const { message, previous, next } of changes) {
        message.extra = next;
        const active = message.swipe_info?.[message.swipe_id];
        const swipe = active && typeof active === 'object' ? active : null;
        const saved = swipe?.extra;
        if (swipe) swipe.extra = { ...saved, ...next, momentum_rules: { ...next.momentum_rules } };
        restore.push(() => {
            if (message.extra === next) {
                if (previous === undefined) delete message.extra;
                else message.extra = previous;
            }
            if (swipe) swipe.extra = saved;
        });
    }
    return () => restore.forEach((undo) => undo());
}

// Plain text for the confirmation dialog. Include item values as well as counts,
// since two rule sets can leave the same bag with different gear or healing.
export function ruleSummary(state) {
    const item = (i) => [
        i.name + (i.qty > 1 ? ' ×' + i.qty : ''),
        i.atk && '+' + i.atk + ' ATK',
        i.def && '+' + i.def + ' DEF',
        i.heal && '+' + i.heal + ' HP',
        i.inflict && i.inflict + ' ' + i.chance + '%',
    ].filter(Boolean).join(' ');
    const member = (m) => [
        m.name, m.hp + '/' + m.maxHp + ' HP',
        m.momentum != null && m.momentum + ' M',
        ...Object.entries(m.statuses ?? {}).map(([k, v]) => k + ' (' + v + ')'),
        ...Object.values(m.equipment ?? {}).filter(Boolean).map(item),
    ].filter(Boolean).join(' ');
    return [
        state.gameOver ? 'Game over' : state.combat ? state.combat.cls + ' · ' + state.combat.phase : 'Story',
        ...state.party.map(member),
        ...(state.combat?.enemies ?? []).map(member),
        ...state.inventory.map(item),
    ].join(' · ');
}
