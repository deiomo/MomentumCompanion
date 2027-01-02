// Shared by Master Control, turn snapshots, prompts and replay. All modes use
// the same combat engine. Only the source of a freeform decision changes.
export const chatDefaults = {
    chatAction: 'hybrid',
    chatTarget: 'hybrid',
    chatItem: 'hybrid',
    chatSkill: 'hybrid',
    chatEnvironment: 'ai',
    chatRecovery: 'conservative',
};

export function chatRules(settings, fallback = chatDefaults) {
    const rules = {};
    for (const key of Object.keys(chatDefaults)) {
        const choices = key === 'chatRecovery' ? ['conservative', 'strict'] : ['code', 'hybrid', 'ai'];
        const value = settings?.[key];
        rules[key] = choices.includes(value) ? value
            : choices.includes(fallback?.[key]) ? fallback[key] : chatDefaults[key];
    }
    return rules;
}

export function chatProfile(mode) {
    const rules = { ...chatDefaults };
    if (mode === 'code' || mode === 'ai') {
        for (const key of Object.keys(rules)) if (key !== 'chatRecovery') rules[key] = mode;
    }
    return {
        ...rules,
        codeDefenseHabits: mode !== 'ai',
        codeEnemyAdapt: mode !== 'ai',
    };
}

// Core ownership and chat parsing are separate controls. Hybrid starts
// with AI-led interpretation. The mixed parser remains independently available.
export const HYBRID_COMBAT_DEFAULTS = {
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
    defenseEvasionRoll: true,
    ...chatProfile('ai'),
};

export const PURE_AI_DEFAULTS = {
    ...HYBRID_COMBAT_DEFAULTS,
    aiOutcomes: true,
    codeStatusCombos: false,
    defenseEvasionRoll: false,
    forgiving: false,
};

// Compare the effective rules so a loaded chat, the setup report and the
// control panel agree even when a saved configuration omits newer fields.
export const CHAT_PROFILES = { code: 'Code-led', hybrid: 'Direct commands + AI fallback', ai: 'AI-led' };

export function activeChatProfile(settings) {
    const current = {
        ...chatRules(settings),
        codeDefenseHabits: settings?.codeDefenseHabits !== false,
        codeEnemyAdapt: settings?.codeEnemyAdapt !== false,
    };
    return Object.keys(CHAT_PROFILES).find(mode =>
        Object.entries(chatProfile(mode)).every(([key, value]) => current[key] === value));
}

// Conservative vetoes are shared across profiles. A tag must never execute
// a withheld decision or reinterpret a condition as consent to surrender.
const FUTURE = /\b(?:if|unless|provided that|only when|as soon as|on condition|after (?:the )?(?:fight|battle)|for later|to keep|for safekeeping|next turn|in case|until|in exchange for)\b/i;
const PREPARATION = /\b(?:prepar(?:e|ing) to|about to|want to|plan to|threaten(?:ing)? to|pretend(?:ing)? to|consider(?:ing)?|think(?:ing)? about|decid(?:e|ing) whether|almost|might|would|could|(?:i|we) (?:will|did not|didn't|was going to|were going to)|intend to|ready to|hold (?:it|the spell|my fire)|but (?:stop|hesitate|wait|hold)|cancel that|never mind|take that back)\b/i;
const UNCOMMITTED = /\b(?:fleeing|surrendering|surrender|yield|give up|flee|run away|cast|spell|fireball|shoot|attack|strike|hit|slash|stab|punch|fire|fight|use|drink|eat|take|apply|give|hand|pass|heal|throw(?:ing)?|toss(?:ing)?|hurl(?:ing)?|lob(?:bing)?|fling(?:ing)?|deploy(?:ing)?|detonat(?:e|ing)|launch(?:ing)?|skill|activate|medkit|potion|guard|defend)\b/i;

const RETRACTION = /\b(?:cancel (?:that|it|my (?:move|action|order))|never mind|nevermind|take that back|(?<!(?:before|until|unless)\s+)(?:i|we)(?:'ve| have)? changed? (?:my|our) minds?|(?:but|then) (?:i |we )?(?:stop myself|back out|changed? (?:my|our) minds?))\b/i;
const IMMEDIATE = /^(?:[*_\s]*)(?:(?:i|we)\s+)?(?:attack|strike|shoot|punch|slash|stab|hit|kick|fire|cast|throw|toss|hurl|lob|fling|deploy|detonate|launch|use|drink|swallow|eat|apply|activate|guard|defend)\b/i;
const FOLLOW_UP = /(?:[.!;]\s+|\n+|,?\s+(?:and\s+)?then\s+)(?=(?:if|unless|in case|next turn|after (?:the )?(?:fight|battle)|(?:(?:i|we)\s+)?(?:plan to|intend to|will|might|would|could|prepare to))\b|[^.?!;\n]*\bnext turn\b)/i;

export function retractedAction(raw) {
    const action = String(raw ?? '').replace(/"[^"\n]*"|“[^”\n]*”/g, ' ');
    return RETRACTION.test(action.replace(/’/g, "'"));
}

// Limit a clear first action to its own targets. Keep conditions on the action
// itself ("attack if ..."), handoffs and retractions intact for the vetoes.
export function actionClause(raw) {
    const text = String(raw ?? '').trim();
    if (!IMMEDIATE.test(text) || retractedAction(text)) return text;
    const first = text.split(FOLLOW_UP, 1)[0].trim();
    // "Until" describes duration here. "Wait until ... to attack" is still gated.
    return first.replace(/^((?:(?:i|we)\s+)?(?:attack|strike|shoot|punch|slash|stab|hit|kick|fire)\b.+?)\s+until\b.*/i, '$1');
}

export function withheldAction(raw) {
    const text = actionClause(raw).replace(/’/g, "'");
    if (retractedAction(text)) return true;
    if (!UNCOMMITTED.test(text)) return false;
    return FUTURE.test(text) || PREPARATION.test(text) ||
        /\b(?:prepare|ready|charge)\b.+\b(?:spell|fireball|potion|ability|skill)\b/i.test(text);
}

export const itemPostponed = (text) => withheldAction(text) ||
    /\b(?:for later|to keep|for safekeeping|but (?:stop|wait))\b/i.test(actionClause(text));

export const protectiveStance = (text) =>
    /\b(?:stand|step|move|place myself|get|position myself)\s+between\b|\b(?:shield|protect|guard|defend)\s+(?:my ally|my friend|my companion)\b/i.test(text);

export function pendingDecision(actor, description, seed, hint, reason = '') {
    return { action: 'INTENT', freeform: true, needsIntent: true, actor: actor.name,
        description, seed, hint, reason };
}

// Existing event names also serve as the model's decision. One reply can
// contain follow-up enemy attacks, but never two competing player decisions.
export const playerEvents = new Set([
    'FIGHT', 'SHOOT', 'SKILL', 'ITEM', 'GUARD', 'TALK', 'ACT', 'SKIP', 'FLEE', 'SURRENDER', 'YIELD',
]);

export function intentPrompt(state, actor, pending) {
    const hint = pending.hint;
    const names = state.combat.enemies.filter(e => e.state === 'active').map(e => e.name).join(', ');
    const waiting = state.party.filter(m => !m.downed && !state.combat.acted.includes(m.name) && m !== actor && !hint?.team?.includes(m.name));
    const lines = [
        'Freeform chat input for ' + actor.name + '. Read the action in context and in the player’s language. No cost or damage is committed yet.',
        'Use exactly one matching player event before any due enemy attacks. Append it as an HTML comment with JSON after prose. Use exact roster names. Active opponents: ' + names + '.',
        ...(hint?.alternatives ? [] : [
            'For gestures, threats, offers, negotiation and recruitment use RPG_TALK or RPG_ACT with target and verdict (check, ineffective, minor, meaningful, breakthrough, hostile; if an active foe agrees to defect/join the party, also emit RPG_JOIN {"name":"Exact Name"}, or if an active foe flees/is allowed to flee emit RPG_LEAVE {"name":"Exact Name"} — they leave the enemy side immediately, ending the fight if no other enemies remain, so omit RPG_ATTACK for them). For guarding use RPG_GUARD. Use RPG_FLEE for escape. RPG_YIELD requires unconditional player surrender (accepted or refused). RPG_SURRENDER is a demand to a foe (yields or refuses).',
            'For a direct attack use RPG_FIGHT or RPG_SHOOT with target and verdict (miss, glancing, hit, critical). For immediate use give RPG_ITEM with actor, item and target using the exact carried consumable. Support items target party members. Offensive items target one active foe, or "All enemies" only for an area item explicitly aimed at the group. One action, one item, zero Momentum. Omit RPG_TAKE and extra hits or statuses for that use.',
        ]),
        'Treat conditions, memories and preparations as uncommitted. Never assume hostility. If unclear, ask for clarification and emit no events.',
    ];
    if (!hint?.alternatives && actor.momentum >= 25 && !actor.statuses?.SILENCED) {
        lines.push('For a committed special ability use RPG_SKILL with tier, name, effect, targets and verdict (clean, partial, fizzle). Quick costs 25, Strong 50, Ultimate 100 at LV 3+. Require explicit joint intent for team and deliberate scope for multiple targets.');
    }
    lines.push(waiting.length
        ? 'Stop after this decision. ' + waiting[0].name + ' still has a turn.'
        : 'If the battle continues, telegraph surviving enemies’ attacks with RPG_ATTACK. Never resolve defense here.');
    if (state.contextualCombat && (hint?.offensive || (!hint?.action && !hint?.alternatives && state.inventory.some(it => it.offense)))) lines.push('For this offensive ITEM include verdict hit, glancing or miss. Only the stored effects can apply.');
    if (hint?.alternatives) {
        const choices = hint.alternatives.map(a => 'RPG_' + (a === 'DEFEND' ? 'GUARD' : a));
        const hasStrike = hint.alternatives.some(a => a === 'FIGHT' || a === 'SHOOT');
        lines.push('For this input choose only ' + choices.join(' or ') + '. Use RPG_TALK or its alias RPG_ACT (with target and verdict: check, ineffective, minor, meaningful, breakthrough, hostile) for dialogue, negotiation, recruitment, letting foes flee, or an improvised trick (if an active foe agrees to defect/join the party, also emit RPG_JOIN {"name":"Exact Name"}; if an active foe flees or is allowed to flee, also emit RPG_LEAVE {"name":"Exact Name"} and omit RPG_ATTACK for them).' +
            (hasStrike ? ' For a strike include target and verdict (miss, glancing, hit, critical).' : '') +
            (hint.target ? ' Keep the declared target ' + hint.target + '.' : ''));
    }
    if (hint?.action) {
        const event = hint.action === 'DEFEND' ? 'GUARD' : hint.action;
        lines.push('Use RPG_' + event + (hint.target ? ' targeting ' + hint.target : '') + '. Preserve explicit choices.');
    }
    if (hint?.tier != null) lines.push('Maximum tier for this request: ' + ['quick', 'strong', 'ultimate'][hint.tier] + '.');
    if (hint?.description) lines.push('Carried item: ' + hint.description + '.');
    if (hint?.candidates) lines.push('Possible items: ' + hint.candidates.join(', ') + '. Ask if the scene does not identify one.');
    if (hint?.team) lines.push('Use the requested team: ' + hint.team.join(', ') + '.');
    if (hint?.multiTargets) lines.push('Requested targets: ' + hint.multiTargets.join(', ') + '.');
    if (pending.reason) lines.push(pending.reason);
    return lines.join('\n');
}
