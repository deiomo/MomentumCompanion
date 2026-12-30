import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyMessage,
    createState,
    currentActor,
    previewOutcome,
    previewDamageBreakdown,
    previewDefenseBreakdown,
    canAttack,
    canMoveToPosition,
} from '../modules/engine/core.js';
import { canDemand, canFlee } from '../modules/engine/momentum.js';
import { activeStatusCues, buildStatePrompt } from '../modules/engine/prompt.js';
import {
    PARTY_BUFFS,
    NSFW_PARTY_BUFFS,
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

function checkStatusReference(s, options = {}) {
    const prompt = buildStatePrompt(s, options);
    const pool = (base, extra) => s.nsfw ? [...base, ...extra] : base;
    const expected = [
        ['Party buffs', pool(PARTY_BUFFS, NSFW_PARTY_BUFFS)],
        ['Party debuffs', pool(PARTY_DEBUFFS, NSFW_PARTY_DEBUFFS)],
        ['Enemy statuses', pool(ENEMY_STATUSES, NSFW_ENEMY_STATUSES)
            .filter(st => st !== 'FEAR' || !s.combat || s.combat.cls === 'NORMAL BATTLE')],
    ];
    for (const [label, statuses] of expected) {
        const rows = prompt.split('\n').filter(line => line.startsWith(label + ': '));
        assert.equal(rows.length, 1, label);
        const list = rows[0].slice(label.length + 2).split(' (')[0];
        assert.deepEqual(list.split(', '), statuses, label);
    }
    return prompt;
}

test('status reference follows inventory, player, enemy, defense and freeform prompts even with overrides', () => {
    const story = createState({ pcName: 'Kai' });
    assert.match(checkStatusReference(story), /FEAR only in normal battles/);
    for (const nsfw of [false, true]) {
        for (const codeAutoStatuses of [false, true]) {
            const { s, send, user } = startFight({ nsfw });
            s.codeAutoStatuses = codeAutoStatuses;
            const opts = { promptOverrides: { enemyTactics: 'Custom tactics.', combatExtra: 'Custom rules.' } };
            checkStatusReference(s, opts);
            user('[DEFEND]');
            checkStatusReference(s, opts);
            send(tag('ATTACK', { attacker: 'Guard', target: 'Kai', name: 'Strike' }));
            assert.equal(s.combat.phase, 'defense');
            checkStatusReference(s, opts);

            const enemy = startFight({ nsfw }).s;
            enemy.codeAutoStatuses = codeAutoStatuses;
            enemy.combat.phase = 'enemy';
            assert.match(checkStatusReference(enemy, opts), /Custom tactics/);

            const freeform = startFight({ nsfw }).s;
            freeform.codeAutoStatuses = codeAutoStatuses;
            freeform.combat.pending = { actor: 'Kai', action: 'INTENT', needsIntent: true };
            assert.match(checkStatusReference(freeform, opts), /Freeform chat input/);
        }
    }
});

test('status names survive identity redaction and respect class and pause restrictions', () => {
    const { s } = startFight({ cls: 'BOSS' });
    const opts = { placeLabels: [{ from: 'Guarded', to: 'Outpost' }], tagPrefix: 'MOM_' };
    const prompt = checkStatusReference(s, opts);
    assert.doesNotMatch(prompt, /\bFEAR\b|RPG_/);
    assert.match(prompt, /\bGUARDED\b/);
    s.paused = true;
    assert.doesNotMatch(buildStatePrompt(s), /Status reference/);
    s.paused = false;
    s.gameOver = true;
    assert.doesNotMatch(buildStatePrompt(s), /Status reference/);
});

test('all Normal and NSFW statuses have non-fallback HUD descriptions', () => {
    for (const st of [...PARTY_BUFFS, ...NSFW_PARTY_BUFFS, ...PARTY_DEBUFFS, ...NSFW_PARTY_DEBUFFS]) {
        assert.notEqual(statusInfo(st, false), 'A story status: the AI decides what it does.', `missing party info for ${st}`);
    }
    for (const st of [...ENEMY_STATUSES, ...NSFW_ENEMY_STATUSES]) {
        assert.notEqual(statusInfo(st, true), 'A story status: the AI decides what it does.', `missing enemy info for ${st}`);
    }
});

test('SFW vs NSFW gating hides NSFW statuses when nsfw is false and unlocks them when nsfw is true', () => {
    const sfw = startFight({ nsfw: false });
    sfw.send(
        tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'ALLURING', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'MOUNTED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }) +
        tag('STATUS', { target: 'Guard', status: 'TEASED', turns: 2 }) +
        tag('STATUS', { target: 'Guard', status: 'OVERSTIMULATED', turns: 2 }) +
        tag('STATUS', { target: 'Guard', status: 'SMITTEN', turns: 2 }),
    );
    assert.equal(sfw.s.party[0].statuses.AROUSED, undefined, 'SFW mode ignores NSFW party debuff');
    assert.equal(sfw.s.party[0].statuses.ALLURING, undefined, 'SFW mode ignores NSFW party buff');
    assert.equal(sfw.s.party[0].statuses.MOUNTED, undefined, 'SFW mode ignores MOUNTED');
    assert.equal(sfw.s.party[0].statuses.SUBMISSIVE, undefined, 'SFW mode ignores SUBMISSIVE');
    assert.equal(sfw.s.combat.enemies[0].statuses.TEASED, undefined, 'SFW mode ignores NSFW enemy status');
    assert.equal(sfw.s.combat.enemies[0].statuses.OVERSTIMULATED, undefined, 'SFW mode ignores OVERSTIMULATED');
    assert.equal(sfw.s.combat.enemies[0].statuses.SMITTEN, undefined, 'SFW mode ignores SMITTEN');

    sfw.s.party[0].momentum = 25;
    sfw.user('[SKILL Quick → Guard] Tease');
    const sfwPrompt = buildStatePrompt(sfw.s);
    assert.doesNotMatch(sfwPrompt, /LUST-DRUNK|TEASED|OVERSTIMULATED|SMITTEN|ENTHRALLED|SATISFIED|UNDRESSED|alluring/i);
    assert.match(sfwPrompt, /CORRODED|MARKED|PROVOKED|CHILLED|DISARMED|SUPPRESSED|SHOCKED/);

    sfw.s.combat.pending = null;
    sfw.s.party[0].momentum = 25;
    sfw.user('[SKILL Quick → Kai] Poise');
    const sfwAllyPrompt = buildStatePrompt(sfw.s);
    assert.doesNotMatch(sfwAllyPrompt, /\balluring\b/i, 'SFW ally buff pool never offers alluring');
    assert.match(sfwAllyPrompt, /\boverwatch\b.*\bwarded\b/i);

    const nsfw = startFight({ nsfw: true });
    nsfw.s.party[0].momentum = 25;
    nsfw.user('[SKILL Quick → Guard] Tease');
    const nsfwPrompt = buildStatePrompt(nsfw.s);
    assert.match(nsfwPrompt, /LUST-DRUNK.*TEASED.*SATISFIED.*ENTHRALLED.*UNDRESSED.*OVERSTIMULATED.*SMITTEN/);

    nsfw.s.combat.pending = null;
    nsfw.s.party[0].momentum = 25;
    nsfw.user('[SKILL Quick → Kai] Poise');
    const nsfwAllyPrompt = buildStatePrompt(nsfw.s);
    assert.match(nsfwAllyPrompt, /\balluring\b/i, 'NSFW ally buff pool unlocks alluring');
});

test('2-step escalations: CHILLED -> STUNNED/BOUND, SHOCKED -> STUNNED, AROUSED -> ON-THE-EDGE, FLUSTERED -> LUST-DRUNK, TEASED -> OVERSTIMULATED', () => {
    // CHILLED escalates to STUNNED on enemy and BOUND on party; SHOCKED escalates to STUNNED on enemy
    const { s, send } = startFight({ nsfw: false, enemies: ['Guard', 'Drone'] });
    send(
        tag('STATUS', { target: 'Guard', status: 'CHILLED', turns: 2 }) +
        tag('STATUS', { target: 'Drone', status: 'SHOCKED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'CHILLED', turns: 2 }),
    );
    assert.equal(s.combat.enemies[0].statuses.CHILLED, 2);
    assert.equal(s.combat.enemies[1].statuses.SHOCKED, 2);
    assert.equal(s.party[0].statuses.CHILLED, 2);
    const ev = send(
        tag('STATUS', { target: 'Guard', status: 'CHILLED', turns: 2 }) +
        tag('STATUS', { target: 'Drone', status: 'SHOCKED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'CHILLED', turns: 2 }),
    );
    assert.equal(s.combat.enemies[0].statuses.CHILLED, undefined);
    assert.equal(s.combat.enemies[0].statuses.STUNNED, 2);
    assert.equal(s.combat.enemies[1].statuses.SHOCKED, undefined);
    assert.equal(s.combat.enemies[1].statuses.STUNNED, 2);
    assert.equal(s.party[0].statuses.CHILLED, undefined);
    assert.equal(s.party[0].statuses.BOUND, 2);
    assert.ok(ev.some((e) => /CHILLED escalated to STUNNED/.test(e.text)));
    assert.ok(ev.some((e) => /SHOCKED escalated to STUNNED/.test(e.text)));
    assert.ok(ev.some((e) => /CHILLED escalated to BOUND/.test(e.text)));

    // FLUSTERED does NOT escalate to LUST-DRUNK in SFW mode
    send(tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }));
    send(tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }));
    assert.equal(s.combat.enemies[0].statuses.FLUSTERED, 2);
    assert.equal(s.combat.enemies[0].statuses['LUST-DRUNK'], undefined);

    // In NSFW mode: AROUSED -> ON-THE-EDGE, FLUSTERED -> LUST-DRUNK (+15%), TEASED -> OVERSTIMULATED (+10% then +20%)
    const lewd = startFight({ nsfw: true, enemies: ['Guard', 'Siren'] });
    const baseLine = lewd.s.combat.enemies[0].line;
    const sirenBaseLine = lewd.s.combat.enemies[1].line;
    lewd.send(
        tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) +
        tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }) +
        tag('STATUS', { target: 'Siren', status: 'TEASED', turns: 2 }),
    );
    assert.equal(lewd.s.combat.enemies[1].line, sirenBaseLine + 10);
    lewd.send(
        tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) +
        tag('STATUS', { target: 'Guard', status: 'FLUSTERED', turns: 2 }) +
        tag('STATUS', { target: 'Siren', status: 'TEASED', turns: 2 }),
    );
    assert.equal(lewd.s.party[0].statuses.AROUSED, undefined);
    assert.equal(lewd.s.party[0].statuses['ON-THE-EDGE'], 2);
    assert.equal(lewd.s.combat.enemies[0].statuses.FLUSTERED, undefined);
    assert.equal(lewd.s.combat.enemies[0].statuses['LUST-DRUNK'], 2);
    assert.equal(lewd.s.combat.enemies[0].line, baseLine + 15);
    assert.equal(lewd.s.combat.enemies[1].statuses.TEASED, undefined);
    assert.equal(lewd.s.combat.enemies[1].statuses.OVERSTIMULATED, 2);
    assert.equal(lewd.s.combat.enemies[1].line, sirenBaseLine + 30);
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

test('New SFW tactical statuses: OVERWATCH, WARDED, DISARMED, SUPPRESSED, CONCUSSED, and SHOCKED', () => {
    const { s, send, user } = startFight({
        allies: ['Rin'],
        enemies: [{ name: 'Sniper', pos: 'cover' }, { name: 'Heavy', pos: 'near' }],
    });
    send(tag('ENV', { objects: ['Concrete barrier'], factors: [] }));
    const [kai, rin] = s.party;
    const [sniper, heavy] = s.combat.enemies;
    sniper.hp = 40;
    sniper.maxHp = 40;
    heavy.hp = 50;
    heavy.maxHp = 50;

    // Equip Kai with both melee and ranged weapons
    send(tag('GIVE', { item: 'Combat Knife', slot: 'weapon', atk: 2 }) + tag('EQUIP', { actor: 'Kai', item: 'Combat Knife' }));
    send(tag('GIVE', { item: 'Service Pistol', slot: 'ranged', atk: 3 }) + tag('EQUIP', { actor: 'Kai', item: 'Service Pistol' }));
    send(tag('STATUS', { target: 'Sniper', status: 'GUARDED', turns: 2 }));

    // OVERWATCH boosts SHOOT x1.5, pierces COVER and GUARDED completely, matches previewDamageBreakdown, and is consumed
    send(
        tag('POS', { target: 'Kai', pos: 'far' }) +
        tag('STATUS', { target: 'Kai', status: 'OVERWATCH', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'WARDED', turns: 2 }),
    );
    user('[SHOOT → Sniper] Deadeye shot');
    const breakdown = previewDamageBreakdown(s);
    assert.ok(breakdown && breakdown.action === 'SHOOT');
    const expectedHit = breakdown.targets[0].outcomes.find((o) => o.verdict === 'hit').damage;
    const pistolAtk = kai.equipment.ranged.atk;
    const basePlusGear = s.combat.pending.roll + 1 + pistolAtk;
    assert.equal(
        expectedHit,
        Math.max(1, Math.round(basePlusGear * 1.1 * 1.5)),
        'OVERWATCH x1.5 (in FAR x1.1) ignored COVER (x0.65) and GUARDED (x0.75)',
    );
    send(tag('FIGHT', { actor: 'Kai', target: 'Sniper', verdict: 'hit' }));
    assert.equal(sniper.hp, 40 - expectedHit, 'actual SHOOT damage matched previewDamageBreakdown with OVERWATCH');
    assert.equal(kai.statuses.OVERWATCH, undefined, 'OVERWATCH consumed after ranged shot');

    // WARDED blocks and consumes the next incoming party debuff
    const wardEv = send(tag('STATUS', { target: 'Kai', status: 'POISONED', turns: 2 }));
    assert.equal(kai.statuses.POISONED, undefined, 'WARDED blocked incoming POISONED');
    assert.equal(kai.statuses.WARDED, undefined, 'WARDED consumed on block');
    assert.ok(wardEv.some((e) => /WARDED barrier protected against POISONED/.test(e.text)));

    // Enemy SHOCKED strips GUARDED and boosts incoming damage by x1.25; Enemy DISARMED strips GUARDED, halves attack, raises line +15%, boosts Resolve x1.5
    send(tag('STATUS', { target: 'Heavy', status: 'GUARDED', turns: 2 }));
    assert.equal(heavy.statuses.GUARDED, 2);
    send(tag('STATUS', { target: 'Heavy', status: 'SHOCKED', turns: 2 }));
    assert.equal(heavy.statuses.GUARDED, undefined, 'SHOCKED stripped GUARDED');
    const sniperBaseLine = sniper.line;
    send(tag('STATUS', { target: 'Sniper', status: 'GUARDED', turns: 2 }));
    send(tag('STATUS', { target: 'Sniper', status: 'DISARMED', turns: 2 }));
    assert.equal(sniper.statuses.GUARDED, undefined, 'DISARMED stripped GUARDED');
    assert.equal(sniper.line, sniperBaseLine + 15, 'DISARMED raised surrender line by +15%');

    // Rin is still waiting on round 1 -> minor TALK/ACT against DISARMED Sniper gains x1.5 Resolve without skipping Sniper's attack
    user('[Rin TALK/ACT → Sniper] Kick his rifle over the rail');
    send(
        tag('TALK', { actor: 'Rin', target: 'Sniper', act: 'Kick rifle away', verdict: 'minor' }) +
        tag('ATTACK', { attacker: 'Sniper', target: 'Kai', name: 'Desperate Swing' }) +
        tag('ATTACK', { attacker: 'Heavy', target: 'ALL', name: 'Suppressing Burst' }),
    );
    assert.ok((sniper.resolve ?? 0) >= 8, 'DISARMED boosted minor TALK/ACT Resolve gain');
    // DISARMED halves Sniper's attack damage (base 30% of 20 = 6 -> x0.5 = 3)
    assert.equal(s.combat.attacks[0].hits[0].damage, 3, 'DISARMED halved enemy attack damage from 6 to 3');

    // Resolve defense to enter Round 2
    user('Duck low');
    send(
        tag('DEFEND', {
            results: [
                { attacker: 'Sniper', target: 'Kai', verdict: 'clean', move: 'duck' },
                { attacker: 'Heavy', target: 'Kai', verdict: 'clean', move: 'duck' },
                { attacker: 'Heavy', target: 'Rin', verdict: 'clean', move: 'roll' },
            ],
        }),
    );

    // Party DISARMED blocks SHOOT and zeroes equipped weapon +ATK bonus on melee FIGHT
    send(
        tag('STATUS', { target: 'Kai', status: 'DISARMED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'SUPPRESSED', turns: 2 }) +
        tag('STATUS', { target: 'Heavy', status: 'SUPPRESSED', turns: 2 }),
    );
    assert.equal(canMoveToPosition(s, kai, 'cover').ok, false, 'SUPPRESSED blocks Stance repositioning');
    assert.equal(canFlee(s.combat, kai), false, 'SUPPRESSED blocks FLEE for pinned actor');
    assert.equal(canFlee(s.combat, rin), true, 'unpinned ally can still flee');

    user('[Kai SHOOT → Sniper]');
    assert.equal(s.combat.pending.invalid, true, 'DISARMED blocks SHOOT commands');

    // Kai melee FIGHT while DISARMED (no +2 knife ATK) and SUPPRESSED (x0.6 melee) vs SHOCKED Heavy (x1.25)
    user('[Kai FIGHT → Heavy] Shoulder check');
    const supBreak = previewDamageBreakdown(s);
    const supHit = supBreak.targets[0].outcomes.find((o) => o.verdict === 'hit').damage;
    const rawRollOnly = s.combat.pending.roll + 1; // LV1 attack 1, Combat Knife +2 disabled by DISARMED!
    assert.equal(supHit, Math.max(1, Math.round(rawRollOnly * 0.6 * 1.25)), 'DISARMED removed +2 weapon ATK, SUPPRESSED x0.6, SHOCKED x1.25');
    send(tag('FIGHT', { actor: 'Kai', target: 'Heavy', verdict: 'hit' }));

    // CONCUSSED drains -10 Momentum on application and blocks counter-attacks on defense; Enemy SUPPRESSED blocks ALL sweeps & cuts damage x0.7
    kai.momentum = 35;
    send(tag('STATUS', { target: 'Kai', status: 'CONCUSSED', turns: 2 }));
    assert.equal(kai.momentum, 25, 'CONCUSSED drained 10 Momentum immediately');

    user('[Rin SKIP]');
    send(tag('SKIP', { actor: 'Rin' }) + tag('ATTACK', { attacker: 'Heavy', target: 'ALL', name: 'Sweep' }));
    assert.equal(s.combat.attacks[0].hits.length, 1, 'enemy SUPPRESSED downgraded ALL sweep to single-target');
    assert.equal(s.combat.attacks[0].hits[0].damage, Math.max(1, Math.round(6 * 0.7)), 'enemy SUPPRESSED reduced attack damage x0.7');
    const attackedMember = s.party.find((m) => m.name === s.combat.attacks[0].hits[0].name);
    if (attackedMember !== kai) send(tag('STATUS', { target: attackedMember.name, status: 'CONCUSSED', turns: 2 }));
    const heavyHpBefore = heavy.hp;
    user('Counter!');
    send(tag('DEFEND', { results: [{ attacker: 'Heavy', target: attackedMember.name, verdict: 'counter', move: 'parry' }] }));
    assert.equal(heavy.hp, heavyHpBefore, 'CONCUSSED downgraded counter defense to clean (no counter damage)');
});

test('Normal debuffs & enemy statuses: BLEEDING, SILENCED, SUNDERED, MARKED, CORRODED, SLOWED, PROVOKED', () => {
    const { s, send, user } = startFight({ allies: ['Rin'], enemies: ['Knight'] });
    const [kai] = s.party;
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

test('New NSFW statuses: ALLURING, MOUNTED, SUBMISSIVE, OVERSTIMULATED, and SMITTEN', () => {
    const { s, send, user } = startFight({ nsfw: true, allies: ['Rin'], enemies: ['Incubus'] });
    send(tag('ENV', { objects: ['Velvet Pillar'], factors: [] }));
    const [kai, rin] = s.party;
    const foe = s.combat.enemies[0];
    foe.hp = 60;
    foe.maxHp = 60;

    // Put Kai in COVER, then apply MOUNTED -> forces NEAR, locks Stance & FLEE
    send(tag('POS', { target: 'Kai', pos: 'cover' }));
    assert.equal(kai.pos, 'cover');
    send(tag('STATUS', { target: 'Kai', status: 'MOUNTED', turns: 2 }) + tag('STATUS', { target: 'Rin', status: 'ALLURING', turns: 2 }));
    assert.equal(kai.pos, 'near', 'MOUNTED pulled target out of COVER into NEAR');
    assert.equal(canMoveToPosition(s, kai, 'cover').ok, false, 'MOUNTED blocks repositioning');
    assert.equal(canFlee(s.combat, kai), false, 'MOUNTED blocks FLEE');

    // Kai acts first with SUBMISSIVE -> weakens outgoing FIGHT x0.6
    send(tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }));
    user('[Kai FIGHT → Incubus] Weak push');
    const subBreak = previewDamageBreakdown(s);
    const subHit = subBreak.targets[0].outcomes.find((o) => o.verdict === 'hit').damage;
    const subBase = s.combat.pending.roll + 1;
    assert.equal(subHit, Math.max(1, Math.round(subBase * 0.6)), 'SUBMISSIVE weakened outgoing FIGHT to x0.6');
    send(tag('FIGHT', { actor: 'Kai', target: 'Incubus', verdict: 'hit' }));

    // Now it's Rin's turn: apply SMITTEN on Incubus from Rin -> fixates single-target attacks on Rin, blocks ALL sweeps, x0.75 attack, +10% line
    const line0 = foe.line;
    user('[Rin TALK/ACT → Incubus] Blow a teasing kiss');
    // Incubus attempts ALL sweep, but SMITTEN forces single-target focus on smittenBy (Rin) with x0.75 damage!
    send(
        tag('TALK', { actor: 'Rin', target: 'Incubus', act: 'Blow kiss', verdict: 'solid' }) +
        tag('STATUS', { target: 'Incubus', status: 'SMITTEN', turns: 2 }) +
        tag('ATTACK', { attacker: 'Incubus', target: 'ALL', name: 'Sweeping Embrace' }),
    );
    assert.equal(foe.line, line0 + 25, 'solid TALK HESITANT (+15%) + SMITTEN (+10%) raised surrender line +25%, and SMITTEN pursuit cleared HESITANT skip');
    assert.equal(foe.smittenBy, 'Rin');
    assert.equal(s.combat.attacks[0].hits.length, 1, 'SMITTEN blocked ALL sweep');
    assert.equal(s.combat.attacks[0].hits[0].name, 'Rin', 'SMITTEN redirected single-target focus onto smittenBy (Rin)');
    assert.equal(s.combat.attacks[0].hits[0].damage, 4, 'SMITTEN reduced attack damage x0.75 (from 6 down to 4)');

    // Rin has ALLURING and gets a clean defense -> automatically inflicts TEASED on Incubus!
    user('Slip aside gracefully');
    send(tag('DEFEND', { results: [{ attacker: 'Incubus', target: 'Rin', verdict: 'clean', move: 'graceful sidestep' }] }));
    assert.equal(foe.statuses.TEASED, 2, 'ALLURING clean defense automatically inflicted TEASED on attacker');

    // Round 2: Re-applying TEASED escalates Incubus to OVERSTIMULATED (x1.5 damage taken, x0.75 attack);
    // Kai takes glancing hit while MOUNTED (x1.35) + SUBMISSIVE (glancing x0.8), then counter breaks MOUNTED!
    send(tag('STATUS', { target: 'Incubus', status: 'TEASED', turns: 2 }));
    assert.equal(foe.statuses.OVERSTIMULATED, 2, 'second TEASED escalated to OVERSTIMULATED');
    delete foe.statuses.SMITTEN;
    foe.smittenBy = null;
    send(tag('STATUS', { target: 'Kai', status: 'MOUNTED', turns: 2 }) + tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }));
    user('[Kai SKIP]');
    send(tag('SKIP', { actor: 'Kai' }));
    user('[Rin SKIP]');
    send(tag('SKIP', { actor: 'Rin' }) + tag('ATTACK', { attacker: 'Incubus', target: 'Kai', name: 'Pinning Grind' }));
    const defPreview = previewDefenseBreakdown(s);
    assert.equal(defPreview.length, 1);
    const expectedGlancing = defPreview[0].glancing.damage;
    const hpBefore = kai.hp;
    user('Struggle');
    send(tag('DEFEND', { results: [{ attacker: 'Incubus', target: 'Kai', verdict: 'glancing', move: 'twist' }] }));
    assert.equal(hpBefore - kai.hp, expectedGlancing, 'MOUNTED x1.35 + SUBMISSIVE x0.8 glancing matched previewDefenseBreakdown');
    assert.ok(kai.statuses.MOUNTED > 0, 'glancing defense did not break MOUNTED');

    // Next attack: counter defense breaks MOUNTED immediately!
    send(tag('STATUS', { target: 'Kai', status: 'MOUNTED', turns: 2 }));
    user('[Kai SKIP]');
    send(tag('SKIP', { actor: 'Kai' }));
    user('[Rin SKIP]');
    send(tag('SKIP', { actor: 'Rin' }) + tag('ATTACK', { attacker: 'Incubus', target: 'Kai', name: 'Lunge' }));
    user('Throw him off and counter!');
    send(tag('DEFEND', { results: [{ attacker: 'Incubus', target: 'Kai', verdict: 'counter', move: 'hip throw' }] }));
    assert.equal(kai.statuses.MOUNTED, undefined, 'counter defense immediately broke MOUNTED');
});

test('previewOutcome matches new offensive/defensive status multipliers exactly', () => {
    const { s, send, user } = startFight({ nsfw: true, enemies: ['Target'] });
    const foe = s.combat.enemies[0];
    send(
        tag('STATUS', { target: 'Kai', status: 'CONCEALED', turns: 2 }) +
        tag('STATUS', { target: 'Target', status: 'CORRODED', turns: 2 }) +
        tag('STATUS', { target: 'Target', status: 'OVERSTIMULATED', turns: 2 }) +
        tag('STATUS', { target: 'Target', status: 'UNDRESSED', turns: 2 }),
    );
    foe.hp = 16;
    user('[FIGHT → Target] Ambush');
    const out = previewOutcome(s);
    assert.ok(out && out.endsFight, 'previewOutcome sees lethal boosted damage');
    send(tag('FIGHT', { actor: 'Kai', target: 'Target', verdict: out.killsOn[0] }));
    assert.equal(s.combat, null, 'actual FIGHT matched previewOutcome endsFight');
});

test('Momentum RPG presets document all Normal statuses and NSFW DoL statuses cleanly without cross-leakage', (t) => {
    const unlimited = loadPreset('Momentum RPG Unlimited.json');
    const simple = loadPreset('Momentum RPG (Simple).json');
    if (!unlimited && !simple) return t.skip('MomentumRPG presets not present alongside MomentumCompanion');
    for (const [label, pObj] of [
        ['Unlimited', unlimited],
        ['Simple', simple],
    ]) {
        if (!pObj) continue;
        const st = pObj.prompts.find((p) => p.identifier === 'momentum-statuses')?.content ?? '';
        const dol = pObj.prompts.find((p) => p.identifier === 'momentum-dol')?.content ?? '';
        for (const key of [
            'REGENERATING',
            'SURGING',
            'RIPOSTE',
            'TAUNTING',
            'CONCEALED',
            'OVERWATCH',
            'WARDED',
            'BLEEDING',
            'BLINDED',
            'CHILLED',
            'SUNDERED',
            'SILENCED',
            'DISARMED',
            'SUPPRESSED',
            'CONCUSSED',
            'SHOCKED',
            'MARKED',
            'PROVOKED',
            'CORRODED',
            'SLOWED',
            'HESITANT',
        ]) {
            assert.ok(st.includes(key), `${label} momentum-statuses missing ${key}`);
        }
        for (const key of [
            'ALLURING',
            'AROUSED',
            'ON-THE-EDGE',
            'STRIPPED',
            'MOUNTED',
            'SUBMISSIVE',
            'APHRODISIAC',
            'HYPNOTIZED',
            'EDGED',
            'SHAMED',
            'SENSITIVE',
            'LUST-DRUNK',
            'TEASED',
            'OVERSTIMULATED',
            'SMITTEN',
            'SATISFIED',
            'ENTHRALLED',
            'UNDRESSED',
        ]) {
            assert.ok(dol.includes(key), `${label} momentum-dol missing ${key}`);
            assert.ok(!st.includes(key), `${label} SFW momentum-statuses should not leak NSFW status ${key}`);
        }
        const battle = pObj.prompts.find((p) => p.identifier === 'momentum-battle')?.content ?? '';
        assert.ok(battle.includes('ENEMY TACTICS & COMBOS'), `${label} momentum-battle encourages enemy status combos`);
        assert.ok(st.includes('Pin & Flank') && st.includes('Takedown'), `${label} momentum-statuses documents non-elemental combos`);
    }
});

test('non-elemental 2-step escalations: SUPPRESSED -> FEAR/WEAKENED, OFF-BALANCE -> EXPOSED, RATTLED -> CONCUSSED, and NSFW SUBMISSIVE -> AROUSED/ON-THE-EDGE', () => {
    const { s, send } = startFight({ cls: 'NORMAL BATTLE', enemies: ['Trooper', 'Brawler'] });
    const kai = s.party[0];
    const [trooper, brawler] = s.combat.enemies;

    // SUPPRESSED x2 on NORMAL BATTLE enemy -> FEAR
    send(tag('STATUS', { target: 'Trooper', status: 'SUPPRESSED', turns: 2 }));
    send(tag('STATUS', { target: 'Trooper', status: 'SUPPRESSED', turns: 2 }));
    assert.equal(trooper.statuses.SUPPRESSED, undefined);
    assert.equal(trooper.statuses.FEAR, 2, 'SUPPRESSED x2 escalated to FEAR on NORMAL BATTLE enemy');

    // OFF-BALANCE x2 -> EXPOSED + +10% surrender line
    const baseLine = brawler.line;
    send(tag('STATUS', { target: 'Brawler', status: 'OFF-BALANCE', turns: 2 }));
    send(tag('STATUS', { target: 'Brawler', status: 'OFF-BALANCE', turns: 2 }));
    assert.equal(brawler.statuses['OFF-BALANCE'], undefined);
    assert.equal(brawler.statuses.EXPOSED, 2, 'OFF-BALANCE x2 escalated to EXPOSED');
    assert.equal(brawler.line, baseLine + 10);

    // RATTLED x2 on party -> CONCUSSED (-10 Momentum)
    kai.momentum = 30;
    send(tag('STATUS', { target: 'Kai', status: 'RATTLED', turns: 2 }));
    send(tag('STATUS', { target: 'Kai', status: 'RATTLED', turns: 2 }));
    assert.equal(kai.statuses.RATTLED, undefined);
    assert.equal(kai.statuses.CONCUSSED, 2, 'RATTLED x2 escalated to CONCUSSED');
    assert.equal(kai.momentum, 20, 'escalated CONCUSSED drained 10 Momentum');

    // SUPPRESSED x2 on MINI-BOSS -> WEAKENED + +15% surrender line (not FEAR)
    const mb = startFight({ cls: 'MINI-BOSS', enemies: ['Captain'] });
    const cap = mb.s.combat.enemies[0];
    const capLine = cap.line;
    mb.send(tag('STATUS', { target: 'Captain', status: 'SUPPRESSED', turns: 2 }));
    mb.send(tag('STATUS', { target: 'Captain', status: 'SUPPRESSED', turns: 2 }));
    assert.equal(cap.statuses.WEAKENED, 2, 'SUPPRESSED x2 escalated to WEAKENED on MINI-BOSS');
    assert.equal(cap.line, capLine + 15);

    // NSFW SUBMISSIVE x2 -> AROUSED, and if already AROUSED -> ON-THE-EDGE
    const lewd = startFight({ nsfw: true });
    lewd.send(tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }));
    lewd.send(tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }));
    assert.equal(lewd.s.party[0].statuses.SUBMISSIVE, undefined);
    assert.equal(lewd.s.party[0].statuses.AROUSED, 2, 'NSFW SUBMISSIVE x2 escalated to AROUSED');
    lewd.send(tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }));
    lewd.send(tag('STATUS', { target: 'Kai', status: 'SUBMISSIVE', turns: 2 }));
    assert.equal(lewd.s.party[0].statuses['ON-THE-EDGE'], 2, 'NSFW SUBMISSIVE x2 while AROUSED escalated to ON-THE-EDGE');
});

test('non-elemental player & enemy status combos (Pin & Flank, Takedown, Deepen the Wound, Weakpoint Breach, Flash & Clear) + ENEMY TACTICS prompt cues', () => {
    const { s, send, user } = startFight({ nsfw: false, enemies: ['Pointman', 'Breacher'] });
    const kai = s.party[0];
    const [pointman, breacher] = s.combat.enemies;
    pointman.hp = 60;
    pointman.maxHp = 60;
    breacher.hp = 60;
    breacher.maxHp = 60;

    // 1. Player Takedown: OFF-BALANCE foe + grapple/slam SKILL -> x1.30 + STUNNED (consumes OFF-BALANCE)
    kai.momentum = 50;
    send(tag('STATUS', { target: 'Pointman', status: 'OFF-BALANCE', turns: 2 }));
    user('[SKILL Quick → Pointman] Sweep his legs and slam him down');
    const takedownPrompt = buildStatePrompt(s);
    assert.match(takedownPrompt, /SKILL SYNERGY:.*Takedown/);
    // Also verify ENEMY TACTICS & COMBOS cue appears when enemies can attack!
    assert.match(takedownPrompt, /ENEMY TACTICS & COMBOS:/);
    assert.doesNotMatch(takedownPrompt, /Relentless Pin|Skirt Rip|Teasing Caress/, 'SFW enemy tactics never leak NSFW moves');
    send(
        tag('SKILL', { actor: 'Kai', name: 'Leg Sweep Slam', effect: 'damage', verdict: 'clean' }) +
        tag('ATTACK', { attacker: 'Breacher', target: 'Kai', name: 'Suppressing Burst' }),
    );
    assert.equal(pointman.statuses.STUNNED, 1, 'Takedown inflicted 1t STUNNED');
    assert.equal(pointman.statuses['OFF-BALANCE'], undefined, 'Takedown consumed OFF-BALANCE');

    // Breacher's Suppressing Burst hits Kai glancing -> inflicts SUPPRESSED
    user('Duck half behind the doorway');
    send(tag('DEFEND', { results: [{ attacker: 'Breacher', target: 'Kai', verdict: 'glancing', move: 'duck' }] }));
    assert.ok(kai.statuses.SUPPRESSED > 0, 'Suppressing Burst inflicted SUPPRESSED on glancing hit');

    // 2. Prompt now surfaces active Pin & Flank enemy combo opening against SUPPRESSED Kai!
    // Meanwhile Kai executes Pin & Flank + Deepen the Wound on foes
    send(tag('STATUS', { target: 'Breacher', status: 'BLEEDING', turns: 1 }));
    kai.momentum = 50;
    user('[SKILL Quick → Breacher] Slash across his wounded forearm');
    const prompt2 = buildStatePrompt(s);
    assert.match(prompt2, /SKILL SYNERGY:.*Deepen the Wound/);
    assert.match(prompt2, /ENEMY TACTICS & COMBOS:.*Kai is SUPPRESSED → flanking\/breach\/CQC triggers Pin & Flank/);

    // Breacher detonates Pin & Flank against SUPPRESSED Kai!
    send(
        tag('SKILL', { actor: 'Kai', name: 'Rending Slash', effect: 'damage', verdict: 'clean' }) +
        tag('ATTACK', { attacker: 'Breacher', target: 'Kai', name: 'Flanking Breach' }),
    );
    assert.equal(breacher.statuses.WEAKENED, 1, 'Deepen the Wound inflicted WEAKENED');
    assert.equal(breacher.statuses.BLEEDING, 3, 'Deepen the Wound refreshed BLEEDING to 3 turns');

    // Defense phase warns about Pin & Flank and matches previewDefenseBreakdown exactly
    const defPrompt = buildStatePrompt(s);
    assert.match(defPrompt, /INCOMING SYNERGY DANGER:.*Pin & Flank/);
    const defPreview = previewDefenseBreakdown(s);
    const expectedFull = defPreview[0].full.damage;
    const hpBefore = kai.hp;
    user('Too slow to react');
    send(tag('DEFEND', { results: [{ attacker: 'Breacher', target: 'Kai', verdict: 'full', move: 'freeze' }] }));
    assert.equal(hpBefore - kai.hp, expectedFull, 'Enemy Pin & Flank damage matched previewDefenseBreakdown');
    assert.equal(kai.statuses.SUNDERED, 2, 'Enemy Pin & Flank full hit inflicted 2t SUNDERED');

    // 3. NSFW-only enemy combo (Relentless Pin) triggers ONLY when nsfw === true
    const lewd = startFight({ nsfw: true, enemies: ['Incubus'] });
    lewd.send(tag('STATUS', { target: 'Kai', status: 'MOUNTED', turns: 2 }));
    lewd.user('[SKIP]');
    const lewdPrompt = buildStatePrompt(lewd.s);
    assert.match(lewdPrompt, /ENEMY TACTICS & COMBOS:.*Relentless Pin/);
    lewd.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Incubus', target: 'Kai', name: 'Pinning Grind' }));
    assert.match(buildStatePrompt(lewd.s), /INCOMING SYNERGY DANGER:.*Relentless Pin/);
    lewd.user('Cannot escape');
    lewd.send(tag('DEFEND', { results: [{ attacker: 'Incubus', target: 'Kai', verdict: 'full', move: 'struggle' }] }));
    assert.equal(lewd.s.party[0].statuses.AROUSED, 2, 'NSFW Relentless Pin inflicted 2t AROUSED');
});

test('ENEMY TACTICS & COMBOS scanner covers arena hazards, party buff counterplay, Ultimate denial, and all earlier SFW/NSFW statuses', () => {
    // 1. SFW arena hazards, high-Momentum Ultimate denial, and party buff counterplay (RIPOSTE, OVERWATCH, WARDED, CONCEALED)
    const sfw = startFight({ nsfw: false, allies: ['Rin'], enemies: ['Warden'] });
    sfw.send(
        tag('ENV', { objects: ['Leaking oil barrel'], factors: ['Flooded floor'] }) +
        tag('STATUS', { target: 'Kai', status: 'RIPOSTE', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'WARDED', turns: 2 }) +
        tag('STATUS', { target: 'Rin', status: 'CONCEALED', turns: 2 }) +
        tag('STATUS', { target: 'Rin', status: 'OVERWATCH', turns: 2 }),
    );
    sfw.s.party[0].momentum = 85;
    sfw.user('[Kai SKIP]');
    sfw.send(tag('SKIP', { actor: 'Kai' }));
    sfw.user('[Rin SKIP]');
    const sfwTactics = buildStatePrompt(sfw.s);
    assert.match(sfwTactics, /Wet arena\/weather → shock\/taser\/lightning triggers Conductive Shock/);
    assert.match(sfwTactics, /Flammable arena props → fire\/sparks\/incendiary triggers Volatile Ignition/);
    assert.match(sfwTactics, /Kai has 85M \(Ultimate range!\) → choke\/gag\/sonic\/hex for SILENCED/);
    assert.match(sfwTactics, /Kai has RIPOSTE/);
    assert.match(sfwTactics, /Kai has WARDED/);
    assert.match(sfwTactics, /Rin is CONCEALED/);
    assert.doesNotMatch(sfwTactics, /EDGED|APHRODISIAC|SHAMED|AROUSED|ON-THE-EDGE|HYPNOTIZED/, 'SFW tactics never mention NSFW statuses');

    // 2. NSFW earlier statuses (AROUSED -> ON-THE-EDGE, SENSITIVE, HYPNOTIZED, EDGED/APHRODISIAC Ultimate denial, SHAMED surrender block)
    const nsfw = startFight({ nsfw: true, enemies: ['Siren'] });
    nsfw.s.combat.enemies[0].resolve = 85;
    nsfw.s.party[0].momentum = 90;
    nsfw.send(
        tag('STATUS', { target: 'Kai', status: 'AROUSED', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'SENSITIVE', turns: 2 }) +
        tag('STATUS', { target: 'Kai', status: 'HYPNOTIZED', turns: 2 }),
    );
    nsfw.user('[SKIP]');
    const nsfwTactics = buildStatePrompt(nsfw.s);
    assert.match(nsfwTactics, /Kai is AROUSED → teasing\/caressing\/pleasure escalates to ON-THE-EDGE/);
    assert.match(nsfwTactics, /Kai is SENSITIVE \(heavy glancing\) → focus rapid\/heavy pleasure finishers/);
    assert.match(nsfwTactics, /Kai is HYPNOTIZED \(no counters\)/);
    assert.match(nsfwTactics, /Kai can demand surrender soon → mock\/humiliate\/expose for SHAMED/);
    assert.match(nsfwTactics, /Kai has 90M \(Ultimate range!\) → deny\/edge for EDGED/);
});

test('HESITANT status: meaningful TALK/ACT skips attack before 100% Resolve, alternating-round grace x0.75, damage break, +15% surrender line, and BOSS/mindless rules', () => {
    // 1. Solo MINI-BOSS: meaningful TALK/ACT at 0% -> 20-25% Resolve inflicts HESITANT, skips Round 1 attack,
    //    Round 2 grace weakens attack x0.75 instead of chain-skipping, and Round 3 skips again!
    const { s, send, user } = startFight({ cls: 'MINI-BOSS', enemies: ['Mercenary Captain'] });
    const cap = s.combat.enemies[0];
    const baseLine = cap.line; // 20%
    user('[TALK/ACT → Mercenary Captain] Remind him of the civilians inside');
    assert.match(buildStatePrompt(s), /"meaningful" or "breakthrough" inflicts HESITANT.*SKIPS attacking this round/);

    const r1Ev = send(
        tag('TALK', { actor: 'Kai', target: 'Mercenary Captain', act: 'Remind of civilians', verdict: 'meaningful' }) +
            tag('ATTACK', { attacker: 'Mercenary Captain', target: 'Kai', name: 'Rifle Butt' }),
    );
    assert.ok(cap.resolve >= 20 && cap.resolve <= 25, `MINI-BOSS meaningful Resolve ${cap.resolve}% is well below 100%`);
    assert.equal(cap.line, baseLine + 15, 'HESITANT raised surrender line by +15% (20% -> 35%)');
    assert.equal(s.combat.round, 2, 'HESITANT skipped Mercenary Captain Round 1 attack and advanced to Round 2');
    assert.equal(s.combat.phase, 'player');
    assert.ok(r1Ev.some((e) => /Mercenary Captain hesitates and holds back from attacking/.test(e.text ?? '')));

    // Early surrender check: at 35% HP and only ~25% Resolve, DEMAND SURRENDER is now unlocked!
    cap.hp = Math.floor(cap.maxHp * 0.35);
    assert.equal(canDemand(cap), true, '+15% surrender line unlocks DEMAND SURRENDER on wounded foe well before 100% Resolve');

    // Round 2: consecutive meaningful TALK/ACT cannot inflict HESITANT twice in a row (attack stays full 8 dmg, surrender line unchanged)
    const lineAfterR1 = cap.line;
    user('[TALK/ACT → Mercenary Captain] Offer safe passage for his squad');
    assert.match(buildStatePrompt(s), /already hesitated last round and cannot become HESITANT twice in a row/);
    send(
        tag('TALK', { actor: 'Kai', target: 'Mercenary Captain', act: 'Offer safe passage', verdict: 'meaningful' }) +
            tag('ATTACK', { attacker: 'Mercenary Captain', target: 'Kai', name: 'Conflicted Strike' }),
    );
    assert.equal(s.combat.phase, 'defense', 'Consecutive-round cooldown prevented back-to-back HESITANT');
    assert.equal(cap.statuses.HESITANT, undefined, 'HESITANT is not applied two rounds in a row');
    assert.equal(cap.line, lineAfterR1, 'No second +15% surrender line when HESITANT is on cooldown');
    assert.equal(s.combat.attacks[0].hits[0].damage, 8, 'Attack deals full unweakened damage (8) on cooldown round');

    user('Step back behind cover');
    send(tag('DEFEND', { results: [{ attacker: 'Mercenary Captain', target: 'Kai', verdict: 'clean', move: 'step back' }] }));
    assert.equal(s.combat.round, 3);

    // Round 3: cooldown passed -> meaningful TALK/ACT inflicts HESITANT and skips Mercenary Captain's attack again!
    user('[TALK/ACT → Mercenary Captain] Lower your weapon now');
    send(tag('TALK', { actor: 'Kai', target: 'Mercenary Captain', act: 'Lower weapon', verdict: 'meaningful' }));
    assert.equal(s.combat.round, 4, 'Round 3 meaningful TALK/ACT skipped enemy attack again after cooldown round');
    assert.equal(s.combat.phase, 'player');

    // 2. Multi-enemy + multi-ally: HESITANT crowd-controls Guard A while Guard B fights, AND attacking a HESITANT foe snaps them out of it!
    const duo = startFight({ cls: 'NORMAL BATTLE', enemies: ['Guard A', 'Guard B'], allies: ['Rin'] });
    const [guardA, guardB] = duo.s.combat.enemies;

    duo.user('[Kai TALK/ACT → Guard A] You do not have to die for them');
    duo.send(tag('TALK', { actor: 'Kai', target: 'Guard A', act: 'Appeal for life', verdict: 'meaningful' }));
    assert.equal(guardA.statuses.HESITANT, 1);
    assert.equal(canAttack(duo.s, guardA), false, 'HESITANT Guard A cannot attack while Rin decides her turn');

    // When Rin queues her action (ending Player Phase), prompt tells AI Guard A is HESITANT and skips attacking!
    duo.user('[Rin FIGHT → Guard A]');
    assert.match(buildStatePrompt(duo.s), /Guard A is HESITANT and skips attacking this round/);

    // Rin attacks Guard A instead of leaving him alone -> snaps Guard A out of HESITANT immediately!
    const snapEv = duo.send(
        tag('FIGHT', { actor: 'Rin', target: 'Guard A', verdict: 'glancing' }) +
            tag('ATTACK', { attacker: 'Guard A', target: 'Rin', name: 'Baton Swing' }) +
            tag('ATTACK', { attacker: 'Guard B', target: 'Kai', name: 'Pistol Shot' }),
    );
    assert.equal(guardA.statuses.HESITANT, undefined, 'Attacking Guard A snapped off HESITANT');
    assert.ok(snapEv.some((e) => /Rin's attack snapped Guard A out of HESITANT/.test(e.text ?? '')));
    assert.equal(duo.s.combat.attacks.length, 2, 'Both Guard A and Guard B attacked after Guard A was struck');
    assert.equal(guardA.hesitantSkipRound, undefined, 'Broken HESITANT did not consume next-round skip eligibility');

    // 3. BOSS resists turn-skip (x0.75 damage instead), also cannot get HESITANT two rounds in a row, and mindless/trap foes block HESITANT
    const boss = startFight({ cls: 'BOSS', enemies: ['Warlord'] });
    boss.user('[TALK/ACT → Warlord] Recall your brother');
    boss.send(
        tag('TALK', { actor: 'Kai', target: 'Warlord', act: 'Recall brother', verdict: 'breakthrough' }) +
            tag('ATTACK', { attacker: 'Warlord', target: 'Kai', name: 'Greatsword Cleave' }),
    );
    assert.equal(boss.s.combat.phase, 'defense', 'BOSS never loses its turn to HESITANT');
    assert.equal(boss.s.combat.attacks[0].hits[0].damage, 9, 'BOSS attack (60% of 20 = 12) weakened x0.75 -> 9');
    boss.user('Roll clear');
    boss.send(tag('DEFEND', { results: [{ attacker: 'Warlord', target: 'Kai', verdict: 'clean', move: 'roll' }] }));
    assert.equal(boss.s.combat.round, 2);
    boss.user('[TALK/ACT → Warlord] Think of your oath');
    boss.send(
        tag('TALK', { actor: 'Kai', target: 'Warlord', act: 'Think of oath', verdict: 'meaningful' }) +
            tag('ATTACK', { attacker: 'Warlord', target: 'Kai', name: 'Overhead Cleave' }),
    );
    assert.equal(boss.s.combat.enemies[0].statuses.HESITANT, undefined, 'BOSS cannot get HESITANT two rounds in a row');
    assert.equal(boss.s.combat.attacks[0].hits[0].damage, 12, 'BOSS Round 2 attack deals full 12 dmg without HESITANT');

    const trap = startFight({ cls: 'NORMAL BATTLE', enemies: ['Spinning Blade Trap'] });
    trap.send(tag('STATUS', { target: 'Spinning Blade Trap', status: 'WAVERING', turns: 1 }));
    assert.equal(trap.s.combat.enemies[0].statuses.HESITANT, undefined, 'Unswayable hazard/trap cannot become HESITANT');
});





test('Hybrid supplies a narrative cue for every active party and enemy condition without numeric mechanics', () => {
    const { s } = startFight({ nsfw: true });
    s.contextualCombat = true;
    for (const [entity, pool] of [
        [s.party[0], [...PARTY_BUFFS, ...NSFW_PARTY_BUFFS, ...PARTY_DEBUFFS, ...NSFW_PARTY_DEBUFFS]],
        [s.combat.enemies[0], [...ENEMY_STATUSES, ...NSFW_ENEMY_STATUSES]],
    ]) {
        for (const status of pool) {
            entity.statuses = { [status]: 2 };
            const cue = activeStatusCues(s);
            assert.ok(cue?.includes(entity.name + ': ' + status + ' ('), status);
            assert.doesNotMatch(cue, /[\d×%]|half damage/);
            entity.statuses = {};
            assert.equal(activeStatusCues(s), null);
        }
    }
});
