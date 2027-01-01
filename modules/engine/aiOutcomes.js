// Pure AI submits small signed changes, never a replacement character sheet.
// Validate the entire decision before spending inventory or advancing a turn.
import { exactMatches, identityKey } from './text.js';
import { canBuildResolve } from './rules.js';

const same = (a, b) => typeof a === 'string' && identityKey(a) === identityKey(b);
const validDelta = (n, limit) => Number.isSafeInteger(n) && Math.abs(n) <= limit;

export function readChanges(state, data, { action, targets, team = [], impacts } = {}) {
    if (!Array.isArray(data?.changes)) return null;
    const c = state.combat;
    const foes = c.enemies.filter(e => e.state === 'active');
    const changes = new Map();
    const miss = ['miss', 'fizzle', 'check', 'ineffective'].includes(data.verdict);
    for (const row of data.changes) {
        if (!row || typeof row.target !== 'string' || !['hp', 'momentum', 'resolve'].some(k => Object.hasOwn(row, k))) return null;
        const roster = row.targetSide === 'enemy' ? foes : row.targetSide === 'party' ? state.party : [...state.party, ...foes];
        const matches = exactMatches(roster, row.target);
        const unit = matches[0];
        if (matches.length !== 1 || changes.has(unit)) return null;
        const { hp = 0, momentum = 0, resolve = 0 } = row;
        if (['SKIP', 'GUARD'].includes(action) && (hp || resolve)) return null;
        if (['ITEM', 'SKILL'].includes(action) && momentum) return null;
        const maxHpDelta = foes.includes(unit) && hp < 0 ? Math.max(unit.maxHp * 20, 99999) : unit.maxHp;
        if (!validDelta(hp, maxHpDelta) || !validDelta(momentum, 100) || !validDelta(resolve, 100)) return null;
        if (foes.includes(unit)) {
            if (momentum || (resolve && !canBuildResolve(c, unit)) || (miss && (hp < 0 || resolve > 0))) return null;
            if (targets && !targets.some(t => same(t, unit.name) || same(t, 'All enemies'))) return null;
            if (impacts && hp < 0 && !impacts.some(i => i.verdict === 'counter' && i.attacker === unit.name)
                && !ongoing(unit)) return null;
            const cap = c.cls === 'BOSS' ? (team.length > 1 ? 25 : 10)
                : c.cls === 'MINI-BOSS' ? (team.length > 1 || data.verdict === 'breakthrough' ? 50 : 25) : 100;
            changes.set(unit, { hp, resolve: Math.min(cap, resolve) });
        } else {
            if (resolve || (momentum && team.length && !team.includes(unit)) ||
                (hp > 0 && (miss || !['ITEM', 'SKILL', 'DEFEND'].includes(action))) ||
                (hp < 0 && !ongoing(unit)) || (hp > 0 && targets && !targets.some(t => same(t, unit.name) || same(t, 'Party')))) return null;
            changes.set(unit, { hp, momentum });
        }
    }
    for (const impact of impacts ?? []) {
        const row = changes.get(impact.member) ?? { hp: 0, momentum: 0 };
        row.hp = Math.min(row.hp, impact.member.maxHp - impact.member.hp) - impact.damage;
        changes.set(impact.member, row);
    }
    return changes;
}

const ongoing = unit => ['BURNING', 'BLEEDING', 'POISONED'].some(key => unit.statuses[key] > 0);

export function readImpacts(state, results) {
    const remaining = [...results];
    const impacts = [];
    for (const attack of state.combat.attacks) {
        for (const hit of attack.hits) {
            let index = remaining.findIndex(
                r => same(r?.attacker, attack.attacker) && same(r?.target, hit.name) && same(r?.attack ?? r?.attackName, attack.name),
            );
            if (index < 0) index = remaining.findIndex(r => same(r?.attacker, attack.attacker) && same(r?.target, hit.name));
            if (index < 0) return null;
            const [{ damage, verdict: rawVerdict, move, immune }] = remaining.splice(index, 1);
            const verdict = immune === true || String(rawVerdict ?? '').trim().toLowerCase() === 'immune' ? 'clean' : rawVerdict;
            const member = state.party.find(m => m.name === hit.name);
            if (!member || !['full', 'glancing', 'clean', 'counter'].includes(verdict) ||
                !Number.isSafeInteger(damage) || damage < 0 || damage > hit.damage ||
                (damage && ['clean', 'counter'].includes(verdict))) return null;
            impacts.push({ member, attacker: attack.attacker, attack, damage, move, verdict });
        }
    }
    return remaining.length || !impacts.length ? null : impacts;
}
