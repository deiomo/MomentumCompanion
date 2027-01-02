// Shared by the live prompt, damage preview and replay. A defense belongs to one
// target of one attack. The model's short move label can supplement a declaration.
import { identityKey, nameKey, textOf } from './text.js';
import {
    COVER_COUNTER_ATTACK_RE, DEFENSE_EVASION_DC, DEFENSE_EVASION_DIE, DEFENSE_LOG_SIZE,
    findIntactCoverProp, isRangedEnemyAttack, isUsableCoverProp, matchCoverProp,
} from './rules.js';

export const codeOwnsDefense = (state) => state.combat?.defenseMode ?? (state.codeDefenseHabits !== false);
export const shouldDowngrade = (state, habit) => codeOwnsDefense(state) && habit.repeated && !habit.protectedBy;

export function resolveDefenseVerdict(base, downgrade, counterBlocked) {
    const verdict = downgrade ? { counter: 'clean', clean: 'glancing', glancing: 'full', full: 'full' }[base] : base;
    return verdict === 'counter' && counterBlocked ? 'clean' : verdict;
}

export function recentDefenses(combat, name) {
    return (combat.defenses ?? []).filter((entry) => entry.name === name).slice(-DEFENSE_LOG_SIZE);
}

// Keep the same bounded, sanitized text for both live prediction and replay.
// Retain line breaks until named party instructions have been separated.
export function defenseText(value) {
    return textOf(value).slice(0, 4096).replace(/[<>]/g, ' ').replace(/[^\S\n]+/g, ' ').trim();
}

const CLAUSE_BREAK = /[.!?;,\n]+|\s+(?:and|while|as|then|but)\s+/i;
const escapePattern = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');

export function defenseInputs(combat, message, party = [], targets = null) {
    const text = defenseText(message).replace(/^(?:dodge|block|counter|interrupt)\s*:\s*/i, '');
    const names = targets ?? [...new Set(combat.attacks.flatMap((a) => a.hits.map((h) => h.name)))];
    const inputs = new Map();
    if (!text || !names.length) return inputs;
    const roster = [...new Set([...names, ...party.map((m) => m.name)])].sort((a, b) => b.length - a.length);
    const pc = party.find((m) => m.pc)?.name ?? names[0];
    const speaker = '(?:' + roster.map(escapePattern).join('|') + '|I|PC)(?![\\p{L}\\p{N}_])';
    const prefix = '(?:[*"“(\\[]\\s*)?' + speaker;
    const subjectPattern = new RegExp('^' + speaker, 'iu');
    // Keep compound actions together ("I weave and parry"). Split at a new
    // actor, never at the first mention of somebody else's name as an object.
    const separator = new RegExp('[.!?;,\\n]+|\\s+(?:and|while|as|then|but)\\s+(?=' + prefix + ')', 'iu');
    let otherSpeaker = false;
    for (const part of text.split(separator)) {
        if (!part) continue;
        const clause = part.trim().replace(/^(?:and|while|as|then|but)\s+/i, '');
        const subject = subjectPattern.exec(clause.replace(/^[*"“(\[]\s*/, ''))?.[0];
        if (!subject) continue;
        const who = /^(i|pc)$/i.test(subject) ? pc : roster.find((n) => identityKey(n) === identityKey(subject));
        if (!names.includes(who)) otherSpeaker = true;
        else inputs.set(who, [inputs.get(who), clause].filter(Boolean).join('. '));
    }
    if (names.length === 1 && !otherSpeaker) inputs.set(names[0], text);
    return inputs;
}

// One common response can cover several hits. If the player describes different
// responses to named foes, keep their clauses separate too.
function inputForAttack(combat, member, attack, input) {
    if (!input) return '';
    const incoming = (combat.attacks ?? []).filter((a) => a.hits?.some((h) => h.name === member.name));
    if (!attack.attacker) return input;
    const foe = new RegExp('(?<![\\p{L}\\p{N}])' + escapePattern(attack.attacker) + '(?![\\p{L}\\p{N}])', 'iu');
    const clauses = input.split(CLAUSE_BREAK).filter((part) => part.trim());
    const scoped = incoming.length > 1 && clauses.length > 1
        ? clauses.filter((part) => foe.test(part)).join(' ')
        : input;
    // A foe called Guard or Shield must not become the defender's method.
    return scoped.replace(new RegExp('(?:against|from|versus|vs)\\s+(?:the\\s+)?' + foe.source, 'iu'), '');
}

const DIRECTIONS = [
    ['left', /\b(left(?:ward|wards)?|port)\b/i],
    ['right', /\b(right(?:ward|wards)?|starboard)\b/i],
    ['back', /\b(back(?:wards?|step)?|retreat\w*)\b/i],
    ['forward', /\b(forwards?|ahead)\b/i],
];
const DODGE = /\b(dodg\w*|roll\w*|sidestep\w*|duck\w*|crouch\w*|dart\w*|leap\w*|jump\w*|weav\w*|div(?:e|es|ed|ing)|dove|evad\w*|step(?:s|ped|ping)?|backstep\w*|dash\w*|slid\w*|slip\w*|throw\w*\s+\w*self)\b/i;
const METHODS = [
    ['item', /\b(potion|drink|salve|herb|tonic|item|elixir|bandage|medkit)\b/i],
    ['counter', /\b(counter\w*|trip|kick|throw(?!\s+\w*self\b)|sand|bash|shove|yank|sweep|slam|riposte|disarm|hook)\b/i],
    ['parry', /\b(parr(?:y|ies|ied|ying)|deflect\w*)\b/i],
    ['block', /\b(block\w*|guard\w*|brac\w*|catch|absorb\w*)\b/i],
    ['dodge', DODGE],
];

const HARD_PROP = /\b(pillars?|columns?|crates?|tables?|desks?|doors?|walls?|trees?|rocks?|boulders?|barricad\w*|corners?|ledges?|trench\w*|barriers?|bunkers?|sandbags?|vehicles?|cars?|trucks?|parapets?|alcoves?|doorframes?|banisters?|stairwells?)\b/i;
const COVER_ACTION = /\b(behind|beneath|under|against|inside|shelter\w*|hid(?:e|es|ing)|cover|hunker\w*)\b/i;
const ABANDONED = /\b(leav\w*|left|abandon\w*|exit\w*|away from|out of|out from behind|past|without|lower\w*|discard\w*|drop\w*)\s+(?:(?:my|the|his|her|their|our)\s+)?(?:cover|shield|guard|ward|barrier|wall|doorway)\b/i;
const HOLD = /\b(hold\w*|keep\w*|maintain\w*|sustain\w*|rais\w*|brac\w*|stay\w*|remain\w*|behind|up|block\w*|plant\w*|reinf\w*)\b/i;
const SHIELD = /\b(shield|buckler)\b/i;
const WARD = /\b(barrier|ward|force[- ]?field|(?:magic\w*|arcane|mana|energy|spell)\s+shield)\b/i;

function protection(text, member, env) {
    if (ABANDONED.test(text) || !isUsableCoverProp(text) || /\b(?:out from behind|away from|abandon\w*)\b/i.test(text)) return null;
    if (/\b(?:outside|beyond|out of)\b.{0,40}\b(?:reach|range)\b/i.test(text)) return { method: 'distance' };
    if (HOLD.test(text)) {
        if (/\bdoor(?:way|frame)?\b/i.test(text) && /\b(?:brac\w*|hold\w*|barricad\w*)\b/i.test(text)) return { method: 'doorway' };
        if (/\b(?:high[- ]guard|guard\s+high)\b/i.test(text)) return { method: 'high guard' };
        if (WARD.test(text) && !/\b(?:concrete|metal|stone|wooden|road)\s+barrier\b/i.test(text)) return { method: 'ward' };
        if (SHIELD.test(text) && !/\b(?:bash|throw|slam)\b/i.test(text)) return { method: 'shield' };
    }
    if (!COVER_ACTION.test(text) || /\bcover\w*\s+(?:my|his|her|their|our)\s+(?:ears?|eyes?|head|face|mouth)\b/i.test(text)) return null;
    const prop = matchCoverProp(text, env);
    const landmark = HARD_PROP.exec(text)?.[0];
    // Bare "take cover (again)" and mentions of unrelated objects are insufficient.
    // With a live arena, a removed or shattered object must not grant an exemption.
    if (landmark && env?.objects && !prop) return null;
    if (landmark || (prop && /\b(?:behind|beneath|under|inside)\b/i.test(text))) {
        return { method: 'cover', prop: prop || landmark };
    }
    if (member.pos === 'cover' && /\b(?:stay|remain|hold|keep)\w*\b.*\bcover\b/i.test(text)) {
        const current = findIntactCoverProp(member.coverProp, env);
        if (current) return { method: 'cover', prop: current };
    }
    return null;
}

// Exemption only removes the habit penalty. Ordinary physical shortcomings can
// still earn glancing or full, and a tactical interruption is never passive cover.
function answersAttack(method, attack) {
    if (attack.nonDamaging) return false;
    const name = attack.name ?? '';
    if (COVER_COUNTER_ATTACK_RE.test(name) || /\b(from behind|rear|crossfire|bypass\w*|gap[- ]clos\w*)\b/i.test(name)) return false;
    const ranged = attack.ranged || isRangedEnemyAttack(attack.attacker, name);
    switch (method) {
        case 'cover':
            return ranged && !/\b(?:penetrat\w*|wall[- ]pierc\w*)\b/i.test(name);
        case 'shield':
            return /\b(?:arrows?|bolts?|archery|darts?|volley|crossbow|sling stones?)\b/i.test(name) &&
                !/\b(?:pierc\w*|break\w*|shatter\w*|sunder\w*|penetrat\w*|magic\w*|fire|frost|lightning|rifle|bullet\w*)\b/i.test(name);
        case 'ward':
            return /\b(?:spells?|magic\w*|arcane|mana|hex|curse|fireball|frost|ice|lightning|sorcery|energy|eldritch)\b/i.test(name) &&
                !/\b(?:anti[- ]?magic|dispel\w*|nullif\w*|pierc\w*|break\w*|shatter\w*|drain\w*)\b/i.test(name);
        case 'high guard':
            return /\b(?:jab\w*|punch\w*|cross|hook\w*|straight|boxing)\b/i.test(name) &&
                !/\b(?:low|body|liver|gut|rib\w*|uppercut\w*|feint\w*|kick\w*|grab\w*)\b/i.test(name);
        case 'doorway':
            return !ranged && /\b(?:push\w*|press\w*|shov\w*|door\w*|forc\w*|pound\w*)\b/i.test(name) &&
                !/\b(?:ram|batter\w*|smash\w*|break\w*)\b/i.test(name);
        case 'distance':
            return !ranged && /\b(?:melee|punch\w*|kick\w*|jab\w*|swing\w*|slash\w*|stab\w*|blade\w*|sword\w*|claw\w*|bite\w*|strike\w*)\b/i.test(name) &&
                !/\b(?:leap\w*|dash\w*|teleport\w*|sprint\w*|clos\w*|long[- ]reach)\b/i.test(name);
        default:
            return false;
    }
}

const HELD_METHODS = new Set(['shield', 'high guard', 'ward', 'doorway', 'distance']);
const GENERIC_MOVE = /^(?:dodge|block|parry|sidestep|guard|roll|duck|evade|counter|cover|tactic|defend|defense)$/i;
const tacticKey = (s) => nameKey(s?.replace(/\b(?:i|again|once more|the|to|my)\b/gi, ''));

function profile(input, move, member, env) {
    const text = input || move;
    const held = protection(text, member, env);
    const method = held?.method ?? METHODS.find(([, re]) => re.test(text))?.[0] ??
        (/\bcover\b/i.test(text) ? 'cover' : METHODS.find(([, re]) => re.test(move))?.[0] ?? 'tactic');
    const family = method === 'parry' || HELD_METHODS.has(method) ? 'block' : method;
    // Omit ambiguous directions ("feint left and dodge right"). A broad family
    // or a direction alone is insufficient evidence to penalize a defense.
    const directions = DIRECTIONS.filter(([, re]) => re.test(text));
    const direction = directions.length === 1 ? directions[0][0] : '';
    const prop = held?.prop ?? matchCoverProp(text, env);
    const tool = /\b(?:shield|buckler|sword|blade|staff|dagger|spear|axe|forearm)\b/i.exec(text)?.[0].toLowerCase();
    const plane = /\b(?:duck\w*|crouch\w*|drop low|slide under)\b/i.test(text) ? 'low'
        : /\b(?:jump\w*|leap over|vault over|hop over|flip over)\b/i.test(text) ? 'high' : '';
    return { method, family, direction, plane, prop, tool, protection: held?.method };
}

function compare(current, prior) {
    const a = current.tactic;
    const b = prior.tactic;
    const key = tacticKey(current.playerInput);
    const previous = tacticKey(prior.playerInput);
    const label = tacticKey(current.move);
    const sameLabel = label && label === tacticKey(prior.move);
    if (key && key === previous) return 'input';
    if (a.method !== b.method && a.method !== 'tactic' && b.method !== 'tactic') return null;
    if (a.prop && b.prop && nameKey(a.prop) !== nameKey(b.prop)) return null;
    for (const feature of ['direction', 'plane', 'tool']) {
        if (a[feature] && b[feature] && a[feature] !== b[feature]) return null;
    }
    if (a.method === b.method) {
        if (a.method === 'dodge' && a.direction && a.direction === b.direction) return 'direction';
        if (a.method === 'dodge' && a.plane && a.plane === b.plane && !a.direction && !b.direction) return 'plane';
        if (a.method === 'cover' && a.prop && b.prop) return 'prop';
        if (HELD_METHODS.has(a.method)) return 'held';
    }
    // A generic summary such as "block" must not erase different player actions.
    if (sameLabel && !(key && previous && key !== previous && GENERIC_MOVE.test(label))) return 'label';
    if (key && key === tacticKey(prior.move)) return 'input';
    return null;
}

// Keep generic model labels informative in both the HUD and the next prompt.
export function describeDefense(entry) {
    const { direction, prop, tool } = entry.tactic ?? {};
    let label = entry.move;
    if (direction) {
        const namedDirection = DIRECTIONS.find(([, re]) => re.test(label));
        if (namedDirection) label = label.replace(namedDirection[1], direction);
        else label += ' ' + direction;
    }
    const detail = prop || tool;
    return detail && !nameKey(label).includes(nameKey(detail)) ? `${label} (${detail})` : label;
}

export function assessDefense(combat, member, attack, inputs, { move = '', predictable = false } = {}) {
    const playerInput = inputForAttack(combat, member, attack, inputs.get(member.name)).trim().slice(0, 512);
    const tactic = profile(playerInput, move, member, combat.env);
    const current = { move, playerInput, tactic };
    const recent = recentDefenses(combat, member.name);
    let match = null;
    let reason = null;
    let sameFamily = 0;
    for (const entry of recent) {
        const old = entry.tactic ?? profile(entry.playerInput, entry.move, member, combat.env);
        if (old.family === tactic.family && tactic.family !== 'tactic') sameFamily++;
        const evidence = compare(current, { ...entry, tactic: old });
        if (evidence) {
            match = entry;
            reason = evidence;
        }
    }
    // A model can identify a disguised tell that the deterministic checks missed.
    // It cannot add a second penalty, charge a first defense, or negate sound cover.
    const repeated = Boolean(match || (predictable === true && recent.length));
    const protectedBy = tactic.protection && answersAttack(tactic.protection, attack) ? tactic.protection : null;
    return { ...current, recent, match, reason, sameFamily, repeated, protectedBy };
}

export function logDefenses(combat, rows) {
    // Publish only after the exchange. Hits in the same volley never penalize
    // one another. A busy party member cannot evict another's history.
    const counts = new Map();
    const all = [...combat.defenses, ...rows];
    combat.defenses = all.reverse().filter(({ name }) => {
        const count = (counts.get(name) ?? 0) + 1;
        counts.set(name, count);
        return count <= DEFENSE_LOG_SIZE;
    }).reverse();
}

const ATTACKER_EVASION_DEBUFFS = [
    ['BLINDED', 3],
    ['SLOWED', 2],
    ['OFF-BALANCE', 2],
    ['CHILLED', 1],
    ['DISTRACTED', 1],
    ['WEAKENED', 1],
];

const DEFENDER_EVASION_BUFFS = [
    ['FOCUSED', 2],
    ['RIPOSTE', 2],
    ['SHIELDED', 1],
];

const DEFENDER_EVASION_DEBUFFS = ['BLINDED', 'CHILLED', 'RATTLED', 'EXHAUSTED', 'BOUND'];

/**
 * Evaluates a deterministic 1d10 Defense Evasion Roll for one incoming damaging attack.
 * Guarded members skip the gamble (capped against full hits and protected from glancing statuses);
 * intact Cover/Shield/Ward answering the attack auto-passes.
 */
export function evaluateDefenseEvasion({
    state,
    member,
    attacker = null,
    attack = null,
    habit = null,
    roll = null,
    memberStats = null,
    memberLv = 1,
}) {
    if (!state?.defenseEvasionRoll || state?.aiOutcomes || !attack || attack.nonDamaging || !member) {
        return { active: false, tier: 'pass', mods: [], mod: 0, roll: null, total: null, dc: DEFENSE_EVASION_DC };
    }
    const dc = DEFENSE_EVASION_DC;
    if (member.guard) {
        return {
            active: true,
            skipped: 'guard',
            tier: 'guard',
            roll: null,
            mod: 0,
            total: null,
            dc,
            mods: ['GUARD'],
        };
    }
    if (habit?.protectedBy) {
        return {
            active: true,
            skipped: habit.protectedBy,
            tier: 'pass',
            roll: null,
            mod: 0,
            total: null,
            dc,
            mods: [`${habit.protectedBy} auto-pass`],
        };
    }
    const die = Math.max(2, DEFENSE_EVASION_DIE);
    const rolled = Math.max(1, Math.min(die, Math.trunc(Number(roll) || 1)));
    let mod = 0;
    const mods = [];
    const foeSt = attacker?.statuses ?? {};
    for (const [st, bonus] of ATTACKER_EVASION_DEBUFFS) {
        if ((foeSt[st] ?? 0) > 0) {
            mod += bonus;
            mods.push(`foe ${st} +${bonus}`);
        }
    }
    const defSt = member.statuses ?? {};
    for (const [st, bonus] of DEFENDER_EVASION_BUFFS) {
        if ((defSt[st] ?? 0) > 0) {
            mod += bonus;
            mods.push(`${st} +${bonus}`);
        }
    }
    const baseSpd = memberLv + 1;
    const spdDelta = state.characterStats !== false && memberStats ? Math.trunc((memberStats.spd - baseSpd) / 2) : 0;
    const enemyLv = attacker?.level ?? (state.level ?? 1);
    const lvDelta = Math.trunc((memberLv - enemyLv) / 2);
    const statMod = Math.max(-3, Math.min(3, spdDelta + lvDelta));
    if (statMod !== 0) {
        mod += statMod;
        const parts = [];
        if (spdDelta) parts.push(`SPD ${spdDelta > 0 ? '+' : ''}${spdDelta}`);
        if (lvDelta) parts.push(`LV ${lvDelta > 0 ? '+' : ''}${lvDelta}`);
        mods.push(`${parts.join('/') || 'stat'} ${statMod > 0 ? '+' : ''}${statMod}`);
    }
    let debuffPen = 0;
    for (const st of DEFENDER_EVASION_DEBUFFS) {
        if ((defSt[st] ?? 0) > 0) {
            const step = Math.min(2, 4 - debuffPen);
            if (step > 0) {
                debuffPen += step;
                mod -= step;
                mods.push(`${st} -${step}`);
            }
        }
    }
    const total = rolled + mod;
    let tier = 'pass';
    if (rolled === 1 && !((defSt.SHIELDED ?? 0) > 0)) {
        tier = 'crit_fail';
    } else if (total >= dc) {
        tier = 'pass';
    } else if (dc - total <= 2) {
        tier = 'narrow_slip';
    } else {
        tier = 'clear_slip';
    }
    return { active: true, skipped: null, tier, roll: rolled, die, mod, total, dc, mods };
}

/**
 * Applies the evasion roll tier to a defense verdict.
 * Returns { verdict, capped, salvaged, guardSaved }.
 */
export function applyEvasionCap(verdict, evasion, { varied = false, repeated = false } = {}) {
    if (!evasion?.active) return { verdict, capped: false, salvaged: false, guardSaved: false };
    if (evasion.tier === 'guard') {
        if (verdict === 'full') return { verdict: 'glancing', capped: true, salvaged: false, guardSaved: true };
        return { verdict, capped: false, salvaged: false, guardSaved: false };
    }
    if (evasion.tier === 'pass') return { verdict, capped: false, salvaged: false, guardSaved: false };
    if (evasion.tier === 'crit_fail') {
        return { verdict: 'full', capped: verdict !== 'full', salvaged: false, guardSaved: false };
    }
    if (evasion.tier === 'narrow_slip') {
        if (verdict === 'clean' || verdict === 'counter') {
            if (varied && !repeated) {
                return { verdict: 'clean', capped: verdict === 'counter', salvaged: true, guardSaved: false };
            }
            return { verdict: 'glancing', capped: true, salvaged: false, guardSaved: false };
        }
        return { verdict, capped: false, salvaged: false, guardSaved: false };
    }
    if (evasion.tier === 'clear_slip') {
        if (verdict === 'clean' || verdict === 'counter') {
            return { verdict: 'glancing', capped: true, salvaged: false, guardSaved: false };
        }
    }
    return { verdict, capped: false, salvaged: false, guardSaved: false };
}

/** Formats a compact, transparent evasion roll summary for the combat log and prompt. */
export function formatEvasionLog(evasion) {
    if (!evasion?.active) return '';
    if (evasion.tier === 'guard') return 'GUARD active (safe defense, blocks glancing statuses)';
    if (evasion.skipped) return `Evasion auto-pass (${evasion.skipped})`;
    const modStr = evasion.mods?.length ? ` [${evasion.mods.join(', ')}]` : '';
    const totalStr = evasion.mod !== 0 ? ` → ${evasion.total}` : '';
    const tierLabel = {
        pass: 'PASS',
        narrow_slip: 'NARROW SLIP',
        clear_slip: 'SLIP',
        crit_fail: 'CRIT FAIL',
    }[evasion.tier] ?? evasion.tier;
    return `Evasion d${evasion.die ?? 10} rolled ${evasion.roll}${modStr}${totalStr} vs DC ${evasion.dc} (${tierLabel})`;
}

