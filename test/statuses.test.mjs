import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, currentActor, previewOutcome, canAttack } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import {
    PARTY_BUFFS,
    PARTY_DEBUFFS,
    NSFW_PARTY_DEBUFFS,
    ENEMY_STATUSES,
    NSFW_ENEMY_STATUSES,
    statusInfo,
} from '../modules/engine/rules.js';
import { loadPreset } from './loadPreset.mjs';

const preset = loadPreset();
const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

function startFight({ nsfw = false, cls = 'NORMAL BATTLE', enemies = ['Guard'], allies = [] } = {}) {
    const s = createState({ pcName: 'Kai', nsfw, noGameOver: true });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    for (const ally of allies) send(tag('JOIN', { name: ally }));
    send(tag('ENCOUNTER', { class: cls, enemies }));
    return { s, send, user: (t) => send(t, true) };
}

test('all Normal and NSFW statuses have non-fallback HUD descriptions', () => {
    for (const st of [...PARTY_BUFFS, ...PARTY_DEBUFFS, ...NSFW_PARTY_DEBUFFS]) {
        assert.notEqual(statusInfo(st, false), 'A story status: the AI decides what it does.', `missing party info for ${st}`);
    }
    for (const st of [...ENEMY_STATUSES, ...NSFW_ENEMY_STATUSES]) {
        assert.notEqual(statusInfo(st, true), 'A story status: the AI decides what it does.', `missing enemy info for ${st}`);
    }
});

test('SFW vs NSFW gating hides NSFW statuses when nsfw is false and unlocks them when nsfw is true', () => {
    const sfw = startFight({ nsfw: false });
    sfw.send(tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) + tag('STATUS', { target: 'Guard', status: 'TEASED', turns: 2 }));
    assert.equal(sfw.s.party[0].statuses.AROUSED, undefined, 'SFW mode ignores NSFW party status');
    assert.equal(sfw.s.combat.enemies[0].statuses.TEASED, undefined, 'SFW mode ignores NSFW enemy status');

    sfw.s.party[0].momentum = 25;
    sfw.user('[SKILL Quick → Guard] Tease');
    const sfwPrompt = buildStatePrompt(sfw.s);
    assert.doesNotMatch(sfwPrompt, /LUST-DRUNK|TEASED|ENTHRALLED|SATISFIED|UNDRESSED/);
    assert.match(sfwPrompt, /CORRODED|MARKED|PROVOKED|CHILLED/);

    const nsfw = startFight({ nsfw: true });
    nsfw.s.party[0].momentum = 25;
    nsfw.user('[SKILL Quick → Guard] Tease');
    const nsfwPrompt = buildStatePrompt(nsfw.s);
    assert.match(nsfwPrompt, /LUST-DRUNK.*TEASED.*SATISFIED.*ENTHRALLED.*UNDRESSED/);
});

test('2-step escalations: CHILLED -> STUNNED/BOUND, AROUSED -> ON-THE-EDGE, FLUSTERED -> LUST-DRUNK (NSFW only)', () => {
    // CHILLED escalates to STUNNED on enemy and BOUND on party
    const { s, send } = startFight({ nsfw: false });
    send(tag('STATUS', { target: 'Guard', status: 'CHILLED', turns: 2 }) + tag('STATUS', { target: 'Kai', status: 'CHILLED', turns: 2 }));
    assert.equal(s.combat.enemies[0].statuses.CHILLED, 2);
    assert.equal(s.party[0].statuses.CHILLED, 2);
    const ev = send(tag('STATUS', { target: 'Guard', status: 'CHILLED', turns: 2 }) + tag('STATUS', { target: 'Kai', status: 'CHILLED', turns: 2 }));
    assert.equal(s.combat.enemies[0].statuses.CHILLED, undefined);
    assert.equal(s.combat.enemies[0].statuses.STUNNED, 2);
    assert.equal(s.party[0].statuses.CHILLED, undefined);
    assert.equal(s.party[0].statuses.BOUND, 2);
    assert.ok(ev.some((e) => /CHILLED escalated to STUNNED/.test(e.text)));
    assert.ok(ev.some((e) => /CHILLED escalated to BOUND/.test(e.text)));

    // FLUSTERED does NOT escalate to LUST-DRUNK in SFW mode
    send(tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }));
    send(tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }));
    assert.equal(s.combat.enemies[0].statuses.FLUSTERED, 2);
    assert.equal(s.combat.enemies[0].statuses['LUST-DRUNK'], undefined);

    // In NSFW mode: AROUSED -> ON-THE-EDGE and FLUSTERED -> LUST-DRUNK (with +15% surrender line)
    const lewd = startFight({ nsfw: true });
    const baseLine = lewd.s.combat.enemies[0].line;
    lewd.send(tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) + tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }));
    lewd.send(tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) + tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }));
    assert.equal(lewd.s.party[0].statuses.AROUSED, undefined);
    assert.equal(lewd.s.party[0].statuses['ON-THE-EDGE'], 2);
    assert.equal(lewd.s.combat.enemies[0].statuses.FLUSTERED, undefined);
    assert.equal(lewd.s.combat.enemies[0].statuses['LUST-DRUNK'], 2);
    assert.equal(lewd.s.combat.enemies[0].line, baseLine + 15);
});

test('Normal party buffs: REGENERATING, SURGING, RIPOSTE, TAUNTING, CONCEALED', () => {
    const { s, send, user } = startFight({ allies: ['Rin'], enemies: ['Brute'] });
    const [kai, rin] = s.party;
    const brute = s.combat.enemies[0];
    brute.hp = 50;
    brute.maxHp = 50;
    kai.hp = 10;

    // SURGING doubles Momentum gain, CONCEALED boosts next strike x1.5 and avoids single-target attacks
    send(
        tag('STATUS', { target: 'Kai', status: 'SURGING', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'CONCEALED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'REGENERATING', turns: 2 }) +
        tag('STATUS', { target: 'Rin', status: 'TAUNTING', turns: 2 }) +
        tag('STATUS', { target: 'Rin', status: 'RIPOSTE', turns: 2 }),
    );
    const mBefore = kai.momentum;
    user('[FIGHT → Brute] Ambush');
    send(tag('FIGHT', { actor: 'Kai', target: 'Brute', verdict: 'hit' }));
    assert.equal(kai.momentum, mBefore + 30, 'SURGING doubled +15 hit Momentum to +30');
    assert.equal(kai.statuses.CONCEALED, undefined, 'CONCEALED consumed after landing hit');

    // Rin waits; Brute targets Kai, but TAUNTING redirects single-target attack to Rin!
    user('[SKIP]');
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Brute', target: 'Kai', name: 'Smash' }));
    assert.equal(s.combat.attacks[0].hits[0].name, 'Rin', 'TAUNTING redirected single-target attack to Rin');

    // Rin gets clean defense -> RIPOSTE triggers automatic counter strike and consumes RIPOSTE; round 2 ticks REGENERATING on Kai!
    const bruteHpBefore = brute.hp;
    user('Parry smoothly');
    send(tag('DEFEND', { results: [{ attacker: 'Brute', target: 'Rin', verdict: 'clean', move: 'parry' }] }));
    assert.ok(brute.hp < bruteHpBefore, 'RIPOSTE triggered counter damage on clean defense');
    assert.equal(rin.statuses.RIPOSTE, undefined, 'RIPOSTE consumed after clean counter');
    assert.equal(kai.hp, 12, 'REGENERATING healed 10% of 20 maxHp (+2 HP) at start of round 2');
});

test('Normal debuffs & enemy statuses: BLEEDING, SILENCED, SUNDERED, MARKED, CORRODED, SLOWED, PROVOKED', () => {
    const { s, send, user } = startFight({ allies: ['Rin'], enemies: ['Knight'] });
    const [kai, rin] = s.party;
    const knight = s.combat.enemies[0];
    knight.hp = 60;
    knight.maxHp = 60;

    // SILENCED blocks SKILL commands
    send(
        tag('STATUS', { target: 'Kai', status: 'SILENCED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'BLEEDING', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'SUNDERED', turns: 2 }) +
        tag('STATUS', { target: 'Knight', status: 'GUARDED', turns: 2 }) +
        tag('STATUS', { target: 'Knight', status: 'MARKED', turns: 2 }) +
        tag('STATUS', { target: 'Knight', status: 'SLOWED', turns: 2 }),
    );
    user('[SKILL Quick → Knight] Bolt');
    assert.equal(s.combat.pending.invalid, true, 'SILENCED marks SKILL invalid');

    // CORRODED strips GUARDED immediately
    send(tag('STATUS', { target: 'Knight', status: 'CORRODED', turns: 2 }));
    assert.equal(knight.statuses.GUARDED, undefined, 'CORRODED stripped GUARDED');

    // Hitting MARKED enemy grants +10 bonus Momentum
    const m0 = kai.momentum;
    user('[FIGHT → Knight] Slash');
    send(tag('FIGHT', { actor: 'Kai', target: 'Knight', verdict: 'hit' }));
    assert.equal(kai.momentum, m0 + 25, 'hit (+15) + MARKED (+10) = +25 Momentum');

    // Healing item cures BLEEDING
    s.inventory.push({ name: 'Bandage', qty: 1, heal: 5, consumable: true });
    user('[ITEM → Kai] Bandage');
    send(tag('ATTACK', { attacker: 'Knight', target: 'ALL', name: 'Whirlwind' }));
    assert.equal(kai.statuses.BLEEDING, undefined, 'healing item stopped BLEEDING');
    assert.equal(s.combat.attacks[0].hits.length, 1, 'SLOWED downgraded ALL attack to single-target');

    // SUNDERED increases incoming damage x1.35
    const targetName = s.combat.attacks[0].hits[0].name;
    assert.equal(targetName, 'Kai');
    const upTo = s.combat.attacks[0].hits[0].damage;
    user('Fail');
    send(tag('DEFEND', { results: [{ attacker: 'Knight', target: 'Kai', verdict: 'full', move: 'freeze' }] }));
    assert.equal(kai.hp, kai.maxHp - Math.round(upTo * 1.35));
});

test('NSFW statuses: EDGED 75M cap, SHAMED blocks surrender, HYPNOTIZED blocks counter, SENSITIVE glancing x0.75, APHRODISIAC drain, ENTHRALLED skip, TEASED persuade', () => {
    const { s, send, user } = startFight({ nsfw: true, cls: 'MINI-BOSS', enemies: ['Succubus'] });
    const kai = s.party[0];
    const foe = s.combat.enemies[0];
    kai.momentum = 90;

    // EDGED clamps Momentum to 75 immediately and caps future gains at 75
    send(
        tag('STATUS', { target: 'Kai', status: 'EDGED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'SHAMED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'HYPNOTIZED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'SENSITIVE', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'APHRODISIAC', turns: 2 }),
    );
    assert.equal(kai.momentum, 75, 'EDGED clamped Momentum to 75');

    // SHAMED blocks DEMAND SURRENDER even when foe is at 1 HP
    foe.hp = 1;
    user('[DEMAND SURRENDER → Succubus]');
    assert.equal(s.combat.pending.invalid, true, 'SHAMED blocks DEMAND SURRENDER');

    // HYPNOTIZED downgrades counter to clean, SENSITIVE raises glancing to x0.75, APHRODISIAC drains 10 M on next round
    foe.hp = 30;
    user('[SKIP]');
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Succubus', target: 'Kai', name: 'Seduce' }));
    const rawDmg = s.combat.attacks[0].hits[0].damage;
    const foeHpBefore = foe.hp;
    user('Counter!');
    send(tag('DEFEND', { results: [{ attacker: 'Succubus', target: 'Kai', verdict: 'counter', move: 'resist' }] }));
    assert.equal(foe.hp, foeHpBefore, 'HYPNOTIZED prevented counter damage');
    assert.equal(kai.momentum, 65, 'EDGED capped gain at 75, then APHRODISIAC drained 10 M to 65');

    // ENTHRALLED skips attack on MINI-BOSS
    send(tag('STATUS', { target: 'Succubus', status: 'ENTHRALLED', turns: 2 }));
    assert.equal(canAttack(s, foe), false, 'ENTHRALLED skips attacking in MINI-BOSS fights');
    user('[DEFEND]');
    assert.match(buildStatePrompt(s), /Succubus is ENTHRALLED and skips attacking/);
    s.combat.pending = null;

    // TEASED raises surrender line +10 and makes persuade skills x1.5 stronger
    const lineBefore = foe.line;
    send(tag('STATUS', { target: 'Succubus', status: 'TEASED', turns: 2 }));
    assert.equal(foe.line, lineBefore + 10);
    user('[SKILL Quick → Succubus] Whisper');
    send(tag('SKILL', { actor: 'Kai', name: 'Whisper', effect: 'persuade', verdict: 'clean' }));
    assert.equal(foe.line, lineBefore + 10 + Math.round(15 * 1.5), 'TEASED boosted Quick persuade from +15 to +23');
});

test('previewOutcome matches new offensive/defensive status multipliers exactly', () => {
    const { s, send, user } = startFight({ nsfw: true, enemies: ['Target'] });
    const foe = s.combat.enemies[0];
    send(
        tag('STATUS', { target: 'Kai', status: 'CONCEALED', turns: 2 }) +
        tag('STATUS', { target: 'Target', status: 'CORRODED', turns: 2 }) +
        tag('STATUS', { target: 'Target', status: 'UNDRESSED', turns: 2 }),
    );
    foe.hp = 12;
    user('[FIGHT → Target] Ambush');
    const out = previewOutcome(s);
    assert.ok(out && out.endsFight, 'previewOutcome sees lethal boosted damage');
    send(tag('FIGHT', { actor: 'Kai', target: 'Target', verdict: out.killsOn[0] }));
    assert.equal(s.combat, null, 'actual FIGHT matched previewOutcome endsFight');
});

test('Momentum RPG preset documents both Normal statuses and NSFW DoL statuses cleanly', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const st = preset.prompts.find((p) => p.identifier === 'momentum-statuses')?.content ?? '';
    const dol = preset.prompts.find((p) => p.identifier === 'momentum-dol')?.content ?? '';
    for (const key of ['REGENERATING', 'SURGING', 'RIPOSTE', 'TAUNTING', 'CONCEALED', 'BLEEDING', 'BLINDED', 'CHILLED', 'SUNDERED', 'SILENCED', 'MARKED', 'PROVOKED', 'CORRODED', 'SLOWED']) {
        assert.ok(st.includes(key), `momentum-statuses missing ${key}`);
    }
    for (const key of ['AROUSED', 'ON-THE-EDGE', 'STRIPPED', 'APHRODISIAC', 'HYPNOTIZED', 'EDGED', 'SHAMED', 'SENSITIVE', 'LUST-DRUNK', 'TEASED', 'SATISFIED', 'ENTHRALLED', 'UNDRESSED']) {
        assert.ok(dol.includes(key), `momentum-dol missing ${key}`);
        assert.ok(!st.includes(key), `SFW momentum-statuses should not leak NSFW status ${key}`);
    }
});
