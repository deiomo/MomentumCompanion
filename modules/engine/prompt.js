import { activeEnemies, currentActor, waitingMembers, canAttack, wildAttack, previewOutcome, equippedItems } from './core.js';
import { tiers, canDemand, ordinary, skillScope } from './momentum.js';
import { encounterLines } from './encounters.js';
import { ENEMY_STATUSES, NSFW_ENEMY_STATUSES, PARTY_BUFFS, EQUIP_SLOTS, formatGearStats } from './rules.js';

function skippedAttackNotes(s, foes) {
    const notes = [];
    const stunned = foes.filter((e) => e.statuses?.STUNNED > 0).map((e) => e.name);
    if (stunned.length) notes.push(`${stunned.join(' and ')} ${stunned.length > 1 ? 'are' : 'is'} STUNNED and skips attacking this round.`);
    const afraid = foes.filter((e) => e.statuses?.FEAR > 0 && !(e.statuses?.STUNNED > 0)).map((e) => e.name);
    if (afraid.length) notes.push(`${afraid.join(' and ')} ${afraid.length > 1 ? 'have' : 'has'} FEAR and skips attacking this round.`);
    if (ordinary(s.combat?.cls)) {
        const enthralled = foes
            .filter((e) => e.statuses?.ENTHRALLED > 0 && !(e.statuses?.STUNNED > 0) && !(e.statuses?.FEAR > 0))
            .map((e) => e.name);
        if (enthralled.length)
            notes.push(`${enthralled.join(' and ')} ${enthralled.length > 1 ? 'are' : 'is'} ENTHRALLED and skips attacking this round.`);
    }
    for (const e of foes) {
        if (e.statuses?.STUNNED > 0 || e.statuses?.FEAR > 0 || (e.statuses?.ENTHRALLED > 0 && ordinary(s.combat?.cls))) continue;
        const wild = wildAttack(s, e);
        if (!wild || wild.kind === 'normal') continue;
        const what = { miss: 'misses everyone', self: 'hits itself', ally: `hits ${wild.target} instead` }[wild.kind];
        notes.push(`${e.name} is CONFUSED: its attack goes wild and ${what}. narrate that wild swing directly (leave RPG_ATTACK for normal attackers).`);
    }
    return notes;
}

function outcomePreviewLine(outcome, actor) {
    if (!outcome) return null;
    if (outcome.action === 'FIGHT') {
        const kills = outcome.killsOn.join(' / ');
        if (outcome.endsFight) {
            return (
                `OUTCOME PREVIEW: if verdict is ${kills}, ${outcome.target} is DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actor.name}'s finishing blow and ${outcome.target}'s defeat, emit RPG_FIGHT, and STOP (OMIT RPG_ATTACK and enemy counter-attacks). ` +
                `Only if verdict is ${outcome.survivesOn.join(' or ')} does ${outcome.target} survive to attack.`
            );
        }
        return (
            `OUTCOME PREVIEW: if verdict is ${kills}, ${outcome.target} is DEFEATED immediately — ` +
            `narrate ${outcome.target} going down and omit RPG_ATTACK for ${outcome.target} (still fighting: ${outcome.remaining.join(', ')}).`
        );
    }
    if (outcome.action === 'SKILL') {
        if (outcome.endsOnPartial) {
            const who = outcome.partialKills.join(', ');
            const verb = outcome.partialKills.length > 1 ? 'are' : 'is';
            return (
                `OUTCOME PREVIEW: if effect is damage with verdict partial or clean, ${who} ${verb} DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actor.name}'s finishing skill and their defeat, emit RPG_SKILL, and STOP (OMIT RPG_ATTACK and enemy counter-attacks).`
            );
        }
        if (outcome.endsOnClean) {
            const who = outcome.cleanKills.join(', ');
            const verb = outcome.cleanKills.length > 1 ? 'are' : 'is';
            const partialBit = outcome.partialKills.length
                ? ` On partial damage, ${outcome.partialKills.join(', ')} ${outcome.partialKills.length > 1 ? 'drop' : 'drops'} (still fighting: ${outcome.remainingOnPartial.join(', ')}) and cannot attack.`
                : '';
            return (
                `OUTCOME PREVIEW: if effect is damage with verdict clean, ${who} ${verb} DEFEATED and the BATTLE ENDS IMMEDIATELY — ` +
                `narrate ${actor.name}'s finishing skill and their defeat, emit RPG_SKILL, and STOP (OMIT RPG_ATTACK and enemy counter-attacks).${partialBit}`
            );
        }
        const parts = [];
        if (outcome.cleanKills.length)
            parts.push(`clean damage defeats ${outcome.cleanKills.join(', ')} (still fighting: ${outcome.remainingOnClean.join(', ')})`);
        if (outcome.partialKills.length)
            parts.push(`partial damage defeats ${outcome.partialKills.join(', ')} (still fighting: ${outcome.remainingOnPartial.join(', ')})`);
        return `OUTCOME PREVIEW: if effect is damage, ${parts.join('; ')} — narrate defeated foes going down and omit RPG_ATTACK for them.`;
    }
    return null;
}

const brief = (m) =>
    [
        m.name,
        m.downed ? 'down' : m.hp + '/' + m.maxHp,
        m.momentum != null ? 'M ' + m.momentum : '',
        m.guard ? 'guarded' : '',
        m.armored && m.statuses?.GUARDED > 0 ? '[Armored]' : '',
        m.cleave ? '[Cleave]' : '',
        ...Object.keys(m.statuses).map((st) => (st === 'EXHAUSTED' && m.wounded ? 'EXHAUSTED(wound)' : st)),
    ].filter(Boolean).join(' ');

const event = (name, data) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';

function skillRules(s, actor, p) {
    const tier = tiers[p.tier];
    const { enemy, ally, all, party, persuade, escape } = skillScope(s, p);
    const options = [];
    if (enemy || all) options.push(all ? 'damage — reduced per foe' : 'damage — one foe');
    if (ally || (party && tier.party)) options.push(party ? 'heal — whole party' : 'heal — one member');
    if (ally) options.push('buff — add "buff" from ' + PARTY_BUFFS.map((x) => x.toLowerCase()).join(', '));
    if (enemy) {
        const pool = s.nsfw ? [...ENEMY_STATUSES, ...NSFW_ENEMY_STATUSES] : ENEMY_STATUSES;
        const allowed = pool.filter((x) => x !== 'FEAR' || s.combat.cls === 'NORMAL BATTLE');
        options.push('debuff — add "debuff":"exposed" or "weakened"', 'status — add "status" from ' + allowed.join(', '));
    }
    if (persuade) options.push('persuade or intimidate — ' +
        (p.tier === 2
            ? 'clean secures a yield (if no foes remain, battle ends immediately — omit RPG_ATTACK), partial raises the surrender line'
            : 'raise the surrender line'));
    if (escape) options.push('escape — clean only, the party leaves (battle ends immediately — omit RPG_ATTACK)');
    const defaultEffect =
        enemy || all
            ? 'damage'
            : ally || (party && tier.party)
              ? 'heal'
              : persuade
                ? 'persuade'
                : escape
                  ? 'escape'
                  : 'fizzle';
    const prefilledName = String(p.description ?? '').trim().slice(0, 32) || 'Skill';
    return [
        tier.name + ' already paid. Target fixed to ' + p.target + '. Scope: ' +
            ['a small, precise opening', 'a decisive maneuver', 'an extraordinary feat'][p.tier] + '.',
        'Set "verdict" to "clean", "partial", or "fizzle" and choose the matching "effect" in ' +
            event('SKILL', {
                actor: actor.name,
                name: prefilledName,
                effect: defaultEffect,
                targets: [p.target],
                verdict: options.length ? 'clean' : 'fizzle',
            }),
        ...(options.length ? ['Choose ONE matching effect:', ...options] : ['No compatible effect. Report the attempted effect as a fizzle.']),
        'Judge ability, tier, preparation and opposition. clean = full (exploit an open flank), partial = half (a braced target barely shifts), fizzle = none (a Quick move overwhelming an army). Overreach warrants partial or fizzle. Incompatible aims fizzle. Never substitute a different target or effect to force success.',
    ];
}

function ideas(actor) {
    return 'Offer two short, feasible skill ideas drawn from this character and the surroundings. Replace placeholders in ' +
        event('OPTIONS', { actor: actor.name, options: ['idea A', 'idea B'] });
}

function formatArena(env) {
    const entries = Object.entries(env ?? {}).filter(([, list]) => Array.isArray(list) && list.length);
    return entries.length ? JSON.stringify(Object.fromEntries(entries)) : 'open ground';
}

function recentDefenses(c, targetNames = null) {
    const all = c?.defenses ?? [];
    if (!all.length) return null;
    const list = targetNames?.length
        ? all.filter((d) => targetNames.some((n) => n.toLowerCase() === String(d.name ?? '').toLowerCase()))
        : all;
    const recent = list.slice(-9);
    return recent.length ? JSON.stringify(recent) : null;
}

function formatMemberGear(member) {
    const eq = member?.equipment;
    if (!eq || !equippedItems(member).length) return '';
    const slots = EQUIP_SLOTS.filter((slot) => eq[slot]?.name).map((slot) => {
        const item = eq[slot];
        const stats = formatGearStats(item, { showMitigation: true });
        return `${slot}: ${item.name}${stats ? ` (${stats})` : ''}`;
    });
    return slots.length ? `${member.name} [${slots.join(' | ')}]` : '';
}

function formatInvEntry(item) {
    const stats = item.slot ? formatGearStats(item) : '';
    return `${item.name} ×${item.qty}${item.slot ? ` [${item.slot}${stats ? `: ${stats}` : ''}]` : ''}`;
}

function storyLines(s, encounter) {
    const setupHint = s.currency ? '' : ' RPG_SETUP {"currency":"local unit"} once established.';
    const lines = [
        'story: report actual changes once each (earned items and established currency only) — RPG_REST {} (safe full rest), RPG_JOIN/RPG_LEAVE {"name":"..."}, RPG_GIVE/RPG_TAKE {"item":"..."} (+"heal":true for healing; for weapons/armor/accessories add "slot":"weapon"|"armor"|"accessory" and optional "tier":"common"|"uncommon"|"rare"|"epic", "atk":N, "def":N, "inflict":"STATUS", "resist":["STATUS"], "equip":true — or omit stats to let the engine assign & lock them), RPG_EQUIP {"item":"...","target":"..."} (equips starter/acquired gear), RPG_UNEQUIP {"slot":"weapon"|"armor"|"accessory","target":"..."}, RPG_ITEM {"item":"...","target":"..."}, RPG_GOLD {"amount":5}, RPG_CLOTHING {"target":"...","outfit":"current outfit and condition"} (when first described, changed, torn, or removed).' +
            setupHint,
    ];
    if (s.aftermath) {
        const { outcome, recap, drop } = s.aftermath;
        const { yielded, defeated, killed } = recap ?? {};
        const label =
            {
                victory: 'VICTORY',
                escape: 'ESCAPE',
                truce: 'TRUCE',
                defeat: 'DEFEAT (the party was overwhelmed; no game over)',
            }[outcome] ?? String(outcome).toUpperCase();
        lines.push(
            `BATTLE OVER — ${label}. combat has ended; leave battle turns behind and ignore any unfinished enemy attack cue from the final combat reply.`,
            'confirmed outcome: ' +
                JSON.stringify({ yielded, defeated, killed }) +
                '. keep defeated foes distinct from killed foes. respect any agreed terms. rewards are already recorded.',
            'narrate the immediate aftermath and return smoothly to full story mode (resume normal story prose, trackers, and story choices; omit combat turns, enemy attacks, RPG_ATTACK, RPG_DEFEND, and RPG_OPTIONS).',
        );
        if (drop) lines.push('one item is owed. name a plausible local consumable or piece of gear (weapon, armor, or accessory) and issue RPG_GIVE for it now.');
        if (encounter) lines.push(...encounterLines(s.encounter.pending, encounter.zone));
        return lines;
    }
    lines.push(
        'open combat when pc initiates hostility, an npc starts a fight (hostile, playful, competitive, petty, or for ridiculous reasons or no reason at all, even in Safe zones), or RANDOM ENCOUNTER is due: pause before blows and emit RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"distinct foe"}]} (or MINI-BOSS/BOSS/CLIMAX BATTLE; optional "size":"weak"|"strong"|"horde", "guarded":bool, "cleave":bool, "surrender":bool, or "ambush":true with opening RPG_ATTACK when enemies get the drop on the party) + RPG_ENV {"objects":[],"bystanders":[],"factors":[]}. ' +
            ideas(s.party[0]),
    );
    if (encounter) lines.push(...encounterLines(s.encounter.pending, encounter.zone));
    return lines;
}

export function buildStatePrompt(s, options = {}) {
    const text = statePrompt(s, options);
    return options.tagPrefix === 'MOM_' ? text.replaceAll('RPG_', 'MOM_') : text;
}

function statePrompt(s, { encounter = null } = {}) {
    if (s.paused) return [
        '[MOMENTUM ENGINE] Play paused. Answer the out-of-character question only. No scene, choices, actions or events.',
        'Party: ' + s.party.map(brief).join(' | '),
        s.combat ? s.combat.phase + ' · ' + activeEnemies(s).map(brief).join(' | ') : 'Story',
        ...(s.combat?.attacks ?? []).map((a) => a.attacker + ' → ' + a.hits.map((h) => h.name).join(', ')),
    ].join('\n');
    if (s.gameOver) return '[MOMENTUM ENGINE] Game over. Close the scene. No further actions, menus or tags.';
    const c = s.combat;
    const equipment = s.party.map(formatMemberGear).filter(Boolean);
    const clothing = s.party.filter((m) => m.clothing).map((m) => `${m.name}: ${m.clothing}`);
    const lines = [
        '[MOMENTUM ENGINE] current facts override older prose; keep HUD labels and raw numbers out of narration. append required tags after prose as <!-- TAG {...} --> once each with exact roster names (engine owns HP, damage, rolls, healing, Momentum, and locked gear stats).',
        'LV ' + s.level + ' · Party: ' + s.party.map(brief).join(' | '),
        'Inventory: ' + (s.inventory.map(formatInvEntry).join(', ') || 'empty') +
            ' · ' + s.gold + ' ' + (s.currency || 'money'),
        ...(equipment.length ? ['Equipment: ' + equipment.join(' || ')] : []),
        ...(clothing.length ? ['Clothing: ' + clothing.join(' | ')] : []),
    ];
    const last = s.lastEvents.filter((e) => !e.playerOnly).map((e) => e.text);
    if (last.length) lines.push('Confirmed: ' + last.join(' '));
    if (!c) return lines.concat(storyLines(s, encounter)).join('\n');

    const foes = activeEnemies(s), p = c.pending;
    const outcome = previewOutcome(s);
    const endsBattle = Boolean(outcome && (outcome.endsFight || outcome.endsOnClean || outcome.endsOnPartial));
    const outcomeRule = endsBattle
        ? 'Narrate defeat and victory directly when your verdict matches the OUTCOME PREVIEW below; otherwise leave defeat and victory open until confirmed by the engine.'
        : outcome
          ? 'Narrate a target\'s defeat directly when your verdict matches the OUTCOME PREVIEW below; otherwise leave defeat and victory open until confirmed by the engine.'
          : 'Leave injuries, defeat and victory open until confirmed by the engine.';
    lines.push(
        c.cls + ' · round ' + c.round + ' · ' + c.phase + ' · ' + foes.map(brief).join(' | '),
        'Arena: ' + formatArena(c.env) +
            ' · Keep this exchange brief. No story menus. Show contact or intent and stop at the next decision. ' +
            outcomeRule +
            ' Update RPG_CLOTHING {"target":"member","outfit":"..."} if clothing is torn, shifted, or removed.',
    );
    if (c.theme) lines.push(`Encounter theme: ${c.theme}${c.foeGender ? ` (${c.foeGender} foe)` : ''} (keep it until the fight ends)`);
    if (c.locked) lines.push('Story locked. No surrender or flight.');
    if (c.phase === 'defense') {
        const incoming = c.attacks.flatMap((attack) => attack.hits.map((hit) => ({
            attacker: attack.attacker, target: hit.name, verdict: 'glancing', move: 'brief tactic', varied: false,
        })));
        const defenseTargets = [...new Set(incoming.map((row) => row.target))];
        const habits = recentDefenses(c, defenseTargets);
        lines.push(
            'Incoming: ' + c.attacks.map((a) => a.attacker + ' / ' + a.name + ' → ' + a.hits.map((h) => h.name).join(', ')).join(' | '),
            ...(habits ? ['Recent defenses: ' + habits] : []),
            'Show the immediate response. Append only this event with every row\'s verdict ("full", "glancing", "clean", or "counter") and tactic filled in: ' + event('DEFEND', { results: incoming }),
            'Judge the declared response against the attack path, terrain and statuses. Use full for an unanswered hit, glancing for incomplete cover, clean for sound avoidance, counter for a credible reversal. Penalize recycled tactics disguised by new wording. The engine tightens identical moves itself. Mark varied true only for creative variety. Stop before the next action.',
        );
        return lines.join('\n');
    }
    let surrenderNote = null;
    if (c.phase === 'player') {
        const actor = currentActor(s);
        if (!actor || !p || p.invalid) return lines.concat('Await a valid player command. No events.').join('\n');
        lines.push('Resolve only ' + actor.name + ' now. Flavour has no mechanical bonus.');
        const target = p.target || (foes.length === 1 ? foes[0].name : 'intended foe');
        const others = foes.filter((e) => e.name.toLowerCase() !== String(target).toLowerCase());
        const rules = {
            FIGHT: event('FIGHT', { actor: actor.name, target, verdict: 'hit' }) +
                ' — choose miss, glancing, hit (ordinary default) or critical. Use the intended foe. Add "lethal":true only for explicit deadly intent. Interpret unmarked attempts as FIGHT flavour.',
            ITEM: 'Echo ' + event('ITEM', { actor: actor.name, item: p.description, target: p.target || actor.name }) + ' No verdict.',
            DEFEND: 'Guard the next hit. Narrate the stance only, then telegraph any due attacks.',
            SKIP: 'Wait. Emit RPG_SKIP {}.',
            FLEE: 'Emit RPG_FLEE {}. The escape ' + (p.success ? 'succeeded. Battle over — stop after RPG_FLEE. No attacks.' : 'failed.'),
            SURRENDER: event('SURRENDER', { enemy: target, verdict: 'yields' }) +
                ' or "refuses". Judge personality, leverage and stakes. Eligible: ' + foes.filter(canDemand).map((e) => e.name).join(', ') +
                (others.length === 0
                    ? `. if ${target} yields, they leave combat immediately and the battle is over — stop after RPG_SURRENDER (no attacks, defense, or next turn).`
                    : `. if ${target} yields, they leave combat immediately and cannot attack in this reply (still fighting: ${others.map((e) => e.name).join(', ')}).`),
        };
        lines.push(...(p.action === 'SKILL' ? skillRules(s, actor, p) : [rules[p.action]]));
        const previewLine = outcomePreviewLine(outcome, actor);
        if (previewLine) lines.push(previewLine);
        if (p.success) return lines.join('\n');
        const next = waitingMembers(s)[1];
        if (next) return lines.concat(
            (endsBattle
                ? 'Only if the fight continues (battle did not end on the OUTCOME PREVIEW above), '
                : 'If the fight continues, ') + next.name + ' acts next. ' + ideas(next),
            'Stop here. No enemy actions.',
        ).join('\n');
        if (p.action === 'SURRENDER') surrenderNote = { target, others };
    }
    const attackerFoes = foes.filter((e) => canAttack(s, e));
    const attackers = attackerFoes.map((e) => e.name);
    const statusNotes = skippedAttackNotes(s, foes);
    if (statusNotes.length) lines.push(...(endsBattle ? statusNotes.map((n) => `Only if they survive: ${n}`) : statusNotes));
    if (attackers.length) {
        const habits = recentDefenses(c);
        if (habits) lines.push('Recent defenses: ' + habits);
        let attackLead = 'after any action event, if active foes remain able to fight, telegraph one incoming move per remaining active attacker from ';
        if (surrenderNote) {
            attackLead = `only if foes remain active and fighting after RPG_SURRENDER (excluding ${surrenderNote.target} if they yield), telegraph one incoming move per remaining active attacker from `;
        } else if (outcome?.action === 'FIGHT' && outcome.endsFight) {
            attackLead = `ONLY if verdict is ${outcome.survivesOn.join(' or ')} (if verdict is ${outcome.killsOn.join(' / ')}, the battle is over — OMIT RPG_ATTACK completely), telegraph one incoming move from `;
        } else if (outcome?.action === 'FIGHT') {
            attackLead = `after RPG_FIGHT (excluding ${outcome.target} if verdict is ${outcome.killsOn.join(' / ')}), telegraph one incoming move per remaining active attacker from `;
        } else if (outcome?.action === 'SKILL' && (outcome.endsOnClean || outcome.endsOnPartial)) {
            attackLead = 'ONLY if active foes survive after RPG_SKILL (if your verdict defeats all remaining foes, the battle is over — OMIT RPG_ATTACK completely), telegraph one incoming move per surviving active attacker from ';
        } else if (outcome?.action === 'SKILL') {
            attackLead = 'after RPG_SKILL (excluding any foe defeated by damage), telegraph one incoming move per remaining active attacker from ';
        }
        const standingMembers = s.party.filter((m) => !m.downed);
        const standing = standingMembers.map((m) => m.name);
        const taunter = standingMembers.find((m) => m.statuses?.TAUNTING > 0)?.name ?? null;
        const attackExamples = attackerFoes
            .slice(0, 3)
            .map((foeObj, idx) => {
                const provoker =
                    foeObj.statuses?.PROVOKED > 0 && foeObj.provokedBy && standing.includes(foeObj.provokedBy)
                        ? foeObj.provokedBy
                        : null;
                const canSweep =
                    foeObj.cleave &&
                    standing.length > 1 &&
                    !(foeObj.statuses?.SLOWED > 0) &&
                    !(foeObj.statuses?.SATISFIED > 0) &&
                    !provoker &&
                    !taunter;
                const prefilledTarget =
                    canSweep
                        ? 'ALL'
                        : provoker || taunter || standing[idx % Math.max(1, standing.length)] || s.party[0].name;
                return event('ATTACK', {
                    attacker: foeObj.name,
                    name: canSweep ? 'Sweep' : 'Strike',
                    target: prefilledTarget,
                });
            })
            .join(' ');
        const targetHint = standing.length > 1 ? ` (target: ${standing.join(', ')}, or "ALL")` : '';
        lines.push(
            attackLead +
            attackers.join(', ') +
            ' (leaving out yielded, defeated, disabled, or escaped-from foes)' +
            targetHint +
            ': ' +
            attackExamples +
            ' describe each attack path, timing, and target as it closes in, pause before impact while leaving the player to devise their own defense, and update RPG_ENV when surroundings change.',
        );
    } else {
        lines.push(statusNotes.length ? 'no other foe attacks the party this round. pause here.' : 'no foe attacks this round. pause here.');
    }
    return lines.join('\n');
}
export function fxStateFromEngine(state) {
    const combat = state.combat;
    const outcome = combat || state.gameOver ? null : (state.aftermath?.outcome ?? null);
    return {
        inCombat: Boolean(combat),
        isDefense: combat?.phase === 'defense',
        isResult: ['victory', 'escape', 'truce'].includes(outcome),
        outcome,
        isGameOver: state.gameOver,
        battleClass: combat?.cls ?? state.aftermath?.cls ?? null,
    };
}
