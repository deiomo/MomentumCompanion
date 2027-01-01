// The player's command is the only source of tier, cost and intended target.
import { rosterMatches } from './text.js';
import { canBuildResolve } from './rules.js';
import { MASTER_CONFIG, deepClone, onMasterConfigChange } from '../masterConfig.js';

const PC_TARGET_ALIASES = new Set(['you', 'pc', 'player', 'user', 'me', '{{user}}']);

// Share target resolution between the model's instructions and replay.
export function skillScope(state, pending) {
    const { target, tier } = pending;
    const isTeam = Array.isArray(pending.team) && pending.team.length > 0;
    const combat = state.combat;
    const rawKey = String(target ?? '').trim().toLowerCase();
    const active = combat.enemies.filter((e) => e.state === 'active');
    const enemies = [];
    if (Array.isArray(pending.multiTargets) && pending.multiTargets.length >= 2) {
        for (const tName of pending.multiTargets) {
            const candidates = rosterMatches(active, tName);
            const hit = candidates.length === 1 ? candidates[0] : undefined;
            if (hit && !enemies.includes(hit)) enemies.push(hit);
        }
    }
    const multi = enemies.length >= 2;
    const pool = pending.targetSide === 'party' ? state.party
        : pending.targetSide === 'enemy' || multi ? active : [...state.party, ...active];
    const candidates = rosterMatches(pool, target);
    const picked = candidates.length === 1 ? candidates[0] : undefined;
    const enemy = active.includes(picked) ? picked : multi ? enemies[0] : undefined;
    const ally = PC_TARGET_ALIASES.has(rawKey) ? state.party[0] : state.party.includes(picked) ? picked : undefined;
    return {
        enemy,
        enemies: multi ? enemies : enemy ? [enemy] : [],
        multi,
        ally,
        all: /^all( enemies| foes)?$/i.test(target),
        party: /^(party|all allies|whole party)$/i.test(target),
        isTeam,
        persuade: Boolean(
            !multi && enemy && (enemy.line || canBuildResolve(combat, enemy)) && !combat.locked && (tier < 2 || ordinary(combat.cls)),
        ),
        escape: !combat.locked && (tier === 2 || (tier === 1 && ordinary(combat.cls))),
    };
}
export const tiers = [
    { name: 'Quick', cost: 25, damage: 1.5, heal: 0.25, party: 0, line: 15, resolve: 20 },
    { name: 'Strong', cost: 50, damage: 2.5, heal: 0.5, party: 0.25, line: 30, resolve: 40 },
    { name: 'Ultimate', cost: 100, damage: 4, heal: 1, party: 0.5, line: 100, resolve: 100 },
];
export const awards = { 'NORMAL BATTLE': 10, 'MINI-BOSS': 25, BOSS: 60, 'CLIMAX BATTLE': 100 };
export const gain = { miss: 5, glancing: 10, hit: 15, critical: 20, full: -10, clean: 15, counter: 20 };
export let MAX_MOMENTUM = 100;
export let EDGED_MOMENTUM_CAP = 75;
export let ULTIMATE_MIN_LEVEL = 3;
let normalSurrenderLine = 25;
let miniBossSurrenderLine = 20;

function syncMomentumFromMasterConfig(cfg = MASTER_CONFIG) {
    const m = cfg?.balance?.momentum ?? {};
    const p = cfg?.balance?.party ?? {};
    const d = cfg?.balance?.diplomacy ?? {};
    if (Array.isArray(m.tiers) && m.tiers.length === 3) {
        tiers.splice(0, 3, ...deepClone(m.tiers));
    }
    if (p.xpAwards) Object.assign(awards, deepClone(p.xpAwards));
    if (m.gain) Object.assign(gain, deepClone(m.gain));
    if (Number.isFinite(m.maxMomentum)) MAX_MOMENTUM = Math.max(1, Math.trunc(m.maxMomentum));
    if (Number.isFinite(m.edgedMomentumCap)) EDGED_MOMENTUM_CAP = Math.max(1, Math.trunc(m.edgedMomentumCap));
    if (Number.isFinite(m.ultimateMinLevel)) ULTIMATE_MIN_LEVEL = Math.max(1, Math.trunc(m.ultimateMinLevel));
    if (Number.isFinite(d.surrenderLines?.normal)) normalSurrenderLine = d.surrenderLines.normal;
    if (Number.isFinite(d.surrenderLines?.miniBoss)) miniBossSurrenderLine = d.surrenderLines.miniBoss;
}
syncMomentumFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncMomentumFromMasterConfig);

export const affordable = (actor, level, tier) =>
    actor.momentum >= tier.cost && (tier !== tiers[2] || level >= ULTIMATE_MIN_LEVEL);
export const ordinary = (cls) => ['NORMAL BATTLE', 'MINI-BOSS'].includes(cls);
export const surrenderLine = (cls, flag) =>
    flag === false ? 0 : cls === 'NORMAL BATTLE' ? normalSurrenderLine : cls === 'MINI-BOSS' || flag === true ? miniBossSurrenderLine : 0;
export const canDemand = (e) =>
    Boolean(e && e.state === 'active' && (((e.resolve ?? 0) >= 100 && !e.noResolve) || e.hp * 100 <= e.line * e.maxHp));
export const canFlee = (c, actor = null) =>
    !c.locked &&
    ordinary(c.cls) &&
    !(actor?.statuses?.BOUND > 0 || actor?.statuses?.SUPPRESSED > 0 || actor?.statuses?.MOUNTED > 0);
export function change(member, delta, events, { raw = false } = {}) {
    if (!member) return;
    let amount = delta;
    if (!raw && amount > 0) {
        if (member.statuses?.SURGING > 0) amount *= 2;
        if (member.statuses?.CHILLED > 0) amount = Math.round(amount * 0.5);
        if (member.statuses?.AROUSED > 0) amount += 5;
    }
    const cap = !raw && member.statuses?.EDGED > 0 ? EDGED_MOMENTUM_CAP : MAX_MOMENTUM;
    const before = member.momentum;
    member.momentum = Math.min(cap, Math.max(0, before + amount));
    const actual = member.momentum - before;
    events.push({
        kind: actual > 0 ? 'good' : actual < 0 ? 'bad' : 'info',
        text: `${member.name} · ${actual >= 0 ? '+' : ''}${actual} Momentum (${member.momentum}/${MAX_MOMENTUM})`,
    });
}
export function extractPosPrefix(text) {
    const trimmed = String(text ?? '').trim();
    const head = trimmed.match(/^\[(?:POS|MOVE|POSITION)(?=\s|\]|$)/i);
    if (!head) return { pos: null, spot: null, invalidPos: null, rest: trimmed };
    let depth = 1;
    let closeAt = -1;
    for (let i = head[0].length; i < trimmed.length; i++) {
        if (trimmed[i] === '[') depth++;
        else if (trimmed[i] === ']' && --depth === 0) {
            closeAt = i;
            break;
        }
    }
    if (closeAt < 0) return { pos: null, spot: null, invalidPos: '?', rest: '' };
    const rawInside = trimmed.slice(head[0].length, closeAt).trim();
    const rest = trimmed.slice(closeAt + 1).trim();
    const sepMatch = rawInside.match(/^([a-z-]+)(?:\s*(?:@|:|—|\bbehind\b)\s*([\s\S]+))?$/i);
    if (sepMatch) {
        const rawPos = sepMatch[1].toLowerCase();
        const rawSpot = (sepMatch[2] ?? '').trim().slice(0, 48);
        if (['near', 'far', 'cover', 'front', 'back'].includes(rawPos)) {
            const pos = rawPos === 'front' ? 'near' : rawPos === 'back' ? 'far' : rawPos;
            const tail = rawInside.slice(sepMatch[1].length).trim();
            const spot = rawSpot
                ? pos === 'cover' && /^behind\b/i.test(tail) && !/^behind\b/i.test(rawSpot)
                    ? `behind ${rawSpot}`
                    : rawSpot
                : null;
            return { pos, spot, invalidPos: null, rest };
        }
    }
    return { pos: null, spot: null, invalidPos: rawInside.toLowerCase() || '?', rest };
}
function parseTeamList(rawTeam) {
    let body = String(rawTeam ?? '').trim();
    if (body.startsWith('(') && body.endsWith(')')) {
        let pDepth = 0;
        let wrapsAll = true;
        for (let i = 0; i < body.length; i++) {
            if (body[i] === '(') pDepth++;
            else if (body[i] === ')' && --pDepth === 0 && i < body.length - 1) {
                wrapsAll = false;
                break;
            }
        }
        if (wrapsAll) body = body.slice(1, -1).trim();
    }
    body = body.replace(/^\+\s*/, '');
    const items = [];
    let cur = '';
    let pDepth = 0;
    let bDepth = 0;
    for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === '(') pDepth++;
        else if (ch === ')' && pDepth > 0) pDepth--;
        else if (ch === '[') bDepth++;
        else if (ch === ']' && bDepth > 0) bDepth--;

        if (pDepth === 0 && bDepth === 0) {
            if (ch === '+' || ch === '&' || ch === ',') {
                if (cur.trim()) items.push(cur.trim());
                cur = '';
                continue;
            }
            const andMatch = body.slice(i).match(/^\s+and\s+/i);
            if (andMatch) {
                if (cur.trim()) items.push(cur.trim());
                cur = '';
                i += andMatch[0].length - 1;
                continue;
            }
        }
        cur += ch;
    }
    if (cur.trim()) items.push(cur.trim());
    return items;
}
function splitTeamAndTarget(inside, { allowOptionalTarget = false } = {}) {
    if (inside.startsWith('(')) {
        let pDepth = 0;
        let closeIdx = -1;
        for (let i = 0; i < inside.length; i++) {
            if (inside[i] === '(') pDepth++;
            else if (inside[i] === ')' && --pDepth === 0) {
                closeIdx = i;
                break;
            }
        }
        if (closeIdx < 0) return null;
        const afterParen = inside.slice(closeIdx + 1).trim();
        if (!afterParen && allowOptionalTarget) {
            return { rawTeam: inside.slice(0, closeIdx + 1), rawTarget: undefined };
        }
        const tail = inside.slice(closeIdx + 1).match(/^\s*(?:→|->)\s*([\s\S]+)$/);
        if (!tail) return null;
        return { rawTeam: inside.slice(0, closeIdx + 1), rawTarget: tail[1].trim() };
    }
    if (inside.startsWith('+')) {
        const m = inside.match(/^(\+[\s\S]+?)\s*(?:→|->)\s*([\s\S]+)$/);
        if (m) return { rawTeam: m[1], rawTarget: m[2].trim() };
        if (allowOptionalTarget) return { rawTeam: inside, rawTarget: undefined };
    }
    return null;
}
const ACTION_HEAD_SOURCE =
    '(TEAM\\s+(?:SKILL|TALK\\s*\\/\\s*ACT|TALK|ACT)|FIGHT|SHOOT|SKILL|ITEM|DEFEND|TALK\\s*\\/\\s*ACT|TALK|ACT|FLEE|DEMAND SURRENDER|YIELD|GIVE UP|SURRENDER|SKIP)(?:\\s+(Quick|Strong|Ultimate))?(?=\\s*(?:\\(|\\+|→|->|\\])|$)';
const DIRECT_CMD_HEAD_RE = new RegExp(`^\\[${ACTION_HEAD_SOURCE}`, 'i');
const ACTOR_CMD_HEAD_RE = new RegExp(`^\\[([^\\[\\]()→\\n:;]{1,48}?)\\s+${ACTION_HEAD_SOURCE}`, 'i');
const NON_ACTOR_BRACKET_PREFIX_RE = /^(?:ooc|note|meta|system|narrator|gm|dm|sfx|sound|music|scene|info|whisper|thought)\b/i;

export function command(text) {
    const { pos, rest: trimmed } = extractPosPrefix(text);
    let rawActor;
    let rawAction;
    let tier;
    let headLen = 0;
    const directHead = trimmed.match(DIRECT_CMD_HEAD_RE);
    if (directHead) {
        [, rawAction, tier] = directHead;
        headLen = directHead[0].length;
    } else {
        const actorHead = trimmed.match(ACTOR_CMD_HEAD_RE);
        if (!actorHead) return null;
        const candidateActor = actorHead[1].trim();
        if (!candidateActor || candidateActor.includes('->') || NON_ACTOR_BRACKET_PREFIX_RE.test(candidateActor)) {
            return null;
        }
        rawActor = candidateActor;
        rawAction = actorHead[2];
        tier = actorHead[3];
        headLen = actorHead[0].length;
    }
    const upperAction = rawAction.toUpperCase().replace(/\s+/g, ' ');
    const isTeamSkillKeyword = upperAction === 'TEAM SKILL';
    const isTeamTalkKeyword = /^TEAM (?:TALK ?\/ ?ACT|TALK|ACT)$/.test(upperAction);
    const isTeamKeyword = isTeamSkillKeyword || isTeamTalkKeyword;
    const isTalkLike = isTeamTalkKeyword || /^(?:TALK ?\/ ?ACT|TALK|ACT)$/.test(upperAction);
    const isActCommand = /ACT/.test(upperAction);
    const normAction = isTeamSkillKeyword
        ? 'SKILL'
        : isTalkLike
          ? 'TALK'
          : upperAction === 'DEMAND SURRENDER'
            ? 'SURRENDER'
            : upperAction === 'YIELD' || upperAction === 'GIVE UP' || upperAction === 'SURRENDER'
              ? 'YIELD'
              : upperAction;
    const rest = trimmed.slice(headLen);
    let depth = 1;
    let closeAt = -1;
    for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '[') depth++;
        else if (rest[i] === ']' && --depth === 0) {
            closeAt = i;
            break;
        }
    }
    if (closeAt < 0) closeAt = rest.indexOf(']');
    if (closeAt < 0) return null;
    const inside = rest.slice(0, closeAt).trim();
    let target;
    let team = null;
    if (inside) {
        const directArrow = inside.match(/^(?:→|->)\s*([\s\S]+)$/);
        if (directArrow) {
            target = directArrow[1].trim();
            if (isTeamKeyword) team = ['*'];
        } else if (normAction === 'SKILL' || normAction === 'TALK') {
            const split = splitTeamAndTarget(inside, { allowOptionalTarget: normAction === 'TALK' });
            if (!split) return null;
            const parsedTeam = parseTeamList(split.rawTeam);
            if (!parsedTeam.length) return null;
            team = parsedTeam;
            target = split.rawTarget;
        } else {
            return null;
        }
    } else if (isTeamTalkKeyword) {
        team = ['*'];
    }
    const description = rest.slice(closeAt + 1).trim().slice(0, 600);
    return {
        action: normAction,
        tier: tiers.findIndex((t) => t.name.toLowerCase() === tier?.toLowerCase()),
        target,
        description,
        ...(rawActor ? { commandActor: rawActor } : {}),
        ...(team ? { team } : {}),
        ...(isActCommand ? { isActCommand: true } : {}),
        ...(pos ? { pos } : {}),
    };
}

