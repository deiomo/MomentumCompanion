// The player's command is the only source of tier, cost and intended target.
import { nameKey } from './text.js';

// Share target resolution between the model's instructions and replay.
export function skillScope(state, pending) {
    const { target, tier } = pending;
    const isTeam = Array.isArray(pending.team) && pending.team.length > 0;
    const combat = state.combat;
    const matches = (m) => nameKey(m.name) === nameKey(target);
    const enemy = combat.enemies.find((e) => e.state === 'active' && matches(e));
    return {
        enemy,
        ally: state.party.find(matches),
        all: /^all( enemies| foes)?$/i.test(target),
        party: /^(party|all allies|whole party)$/i.test(target),
        isTeam,
        persuade: Boolean(enemy?.line && !combat.locked && (tier < 2 || ordinary(combat.cls))),
        escape: !combat.locked && (tier === 2 || (tier === 1 && ordinary(combat.cls))),
    };
}
export const tiers = [
    { name: 'Quick', cost: 25, damage: 1.5, heal: 0.25, party: 0, line: 15 },
    { name: 'Strong', cost: 50, damage: 2.5, heal: 0.5, party: 0.25, line: 30 },
    { name: 'Ultimate', cost: 100, damage: 4, heal: 1, party: 0.5, line: 100 },
];
export const awards = { 'NORMAL BATTLE': 10, 'MINI-BOSS': 25, BOSS: 60, 'CLIMAX BATTLE': 100 };
export const gain = { miss: 5, glancing: 10, hit: 15, critical: 20, full: -10, clean: 15, counter: 20 };
export const affordable = (actor, level, tier) => actor.momentum >= tier.cost && (tier.cost < 100 || level >= 3);
export const ordinary = (cls) => ['NORMAL BATTLE', 'MINI-BOSS'].includes(cls);
export const surrenderLine = (cls, flag) =>
    flag === false ? 0 : cls === 'NORMAL BATTLE' ? 25 : cls === 'MINI-BOSS' || flag === true ? 20 : 0;
export const canDemand = (e) => e.state === 'active' && e.hp * 100 <= e.line * e.maxHp;
export const canFlee = (c) => !c.locked && ordinary(c.cls);
export function change(member, delta, events, { raw = false } = {}) {
    if (!member) return;
    let amount = delta;
    if (!raw && amount > 0) {
        if (member.statuses?.SURGING > 0) amount *= 2;
        if (member.statuses?.CHILLED > 0) amount = Math.round(amount * 0.5);
        if (member.statuses?.AROUSED > 0) amount += 5;
    }
    const cap = !raw && member.statuses?.EDGED > 0 ? 75 : 100;
    const before = member.momentum;
    member.momentum = Math.min(cap, Math.max(0, before + amount));
    const actual = member.momentum - before;
    events.push({
        kind: actual > 0 ? 'good' : actual < 0 ? 'bad' : 'info',
        text: `${member.name} · ${actual >= 0 ? '+' : ''}${actual} Momentum (${member.momentum}/100)`,
    });
}
export function extractPosPrefix(text) {
    const trimmed = String(text ?? '').trim();
    const m = trimmed.match(/^\[(?:POS|MOVE|POSITION)\s+(near|far|cover|front|back)\]\s*/i);
    if (!m) return { pos: null, rest: trimmed };
    const raw = m[1].toLowerCase();
    const pos = raw === 'front' ? 'near' : raw === 'back' ? 'far' : raw;
    return { pos, rest: trimmed.slice(m[0].length).trim() };
}
function parseTeamList(rawTeam) {
    let body = String(rawTeam ?? '').trim();
    if (body.startsWith('(') && body.endsWith(')')) body = body.slice(1, -1).trim();
    body = body.replace(/^\+\s*/, '');
    return body
        .split(/\s*(?:\+|&|,|\band\b)\s*/i)
        .map((s) => s.trim())
        .filter(Boolean);
}
export function command(text) {
    const { pos, rest: trimmed } = extractPosPrefix(text);
    const head = trimmed.match(
        /^\[(TEAM\s+SKILL|FIGHT|SHOOT|SKILL|ITEM|DEFEND|TALK|FLEE|DEMAND SURRENDER|SKIP)(?:\s+(Quick|Strong|Ultimate))?(?=\s*(?:\(|\+|→|->|\])|$)/i,
    );
    if (!head) return null;
    const [, rawAction, tier] = head;
    const isTeamKeyword = /^team\s+skill$/i.test(rawAction);
    const normAction = isTeamKeyword ? 'SKILL' : rawAction.toUpperCase().replace('DEMAND ', '');
    const rest = trimmed.slice(head[0].length);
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
        } else if (normAction === 'SKILL') {
            const teamArrow = inside.match(/^(\([^()]+\)|\+[\s\S]+?)\s*(?:→|->)\s*([\s\S]+)$/);
            if (!teamArrow) return null;
            const parsedTeam = parseTeamList(teamArrow[1]);
            if (!parsedTeam.length) return null;
            team = parsedTeam;
            target = teamArrow[2].trim();
        } else {
            return null;
        }
    }
    const description = rest.slice(closeAt + 1).trim().slice(0, 600);
    return {
        action: normAction,
        tier: tiers.findIndex((t) => t.name.toLowerCase() === tier?.toLowerCase()),
        target,
        description,
        ...(team ? { team } : {}),
        ...(pos ? { pos } : {}),
    };
}

