import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyMessage,
    createState,
    currentActor,
    activeEnemies,
    previewOutcome,
    replayChat,
    snapshotState,
    makeRng,
    ensureEquipment,
} from '../modules/engine/core.js';
import * as R from '../modules/engine/rules.js';
import * as M from '../modules/engine/momentum.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { encounterLines, resolveEncounterRules, rollEncounter } from '../modules/engine/encounters.js';

const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

test('1. automatic on-hit enemy statuses: thematic SFW/NSFW mapping, 1t glancing / 2t full, clean & counter stay clean, gear resist wards', () => {
    // SFW thematic mapping + duration + clean/counter avoidance
    const s = createState({ pcName: 'Kai', baseMaxHp: 60 });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    send(tag('ENCOUNTER', { enemies: ['Bandit'] }));
    s.combat.enemies[0].hp = 90;
    s.combat.enemies[0].maxHp = 90;

    // Clean and counter inflict NO status
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Flame Torch' }));
    send('roll clear', true);
    send(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'clean', move: 'roll' }] }));
    assert.deepEqual(s.party[0].statuses, {}, 'clean defense avoids on-hit debuff');

    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Venom Fang' }));
    send('parry & riposte', true);
    send(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'counter', move: 'riposte' }] }));
    assert.deepEqual(s.party[0].statuses, {}, 'counter defense avoids on-hit debuff');

    // Glancing inflicts 1 turn (survives into upcoming round via markFresh), Full inflicts 2 turns
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Frost Bolt' }));
    send('half-turn', true);
    send(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'glancing', move: 'half-turn' }] }));
    assert.equal(s.party[0].statuses.CHILLED, 1, 'glancing Frost Bolt inflicted 1-turn CHILLED');

    // Second CHILLED hit escalates CHILLED -> BOUND (2 turns on full hit)
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Ice Shard' }));
    send('stumble', true);
    send(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'full', move: 'stumble' }] }));
    assert.equal(s.party[0].statuses.CHILLED, undefined);
    assert.equal(s.party[0].statuses.BOUND, 2, 'second frost hit escalated CHILLED -> 2-turn BOUND on full hit');

    // Gear resist blocks automatic on-hit debuff
    send(tag('EQUIP', { item: 'Flameproof Cloak', slot: 'accessory', def: 1, resist: ['BURNING'] }));
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Flame Breath' }));
    send('eat it', true);
    const wardEv = send(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'full', move: 'eat' }] }));
    assert.equal(s.party[0].statuses.BURNING, undefined, 'equipped resist blocked on-hit BURNING');
    assert.ok(wardEv.some((e) => /Flameproof Cloak protected against BURNING/.test(e.text)));

    // SFW mode never inflicts NSFW debuffs even with NSFW keywords; NSFW mode maps & escalates them
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Tentacle Caress' }));
    send('freeze', true);
    send(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'glancing', move: 'freeze1' }] }));
    for (const nsfwSt of R.NSFW_PARTY_DEBUFFS) {
        assert.equal(s.party[0].statuses[nsfwSt], undefined, `SFW mode did not leak ${nsfwSt}`);
    }

    const lewd = createState({ pcName: 'Kai', baseMaxHp: 80, nsfw: true });
    let lIdx = 0;
    const lSend = (mes, is_user = false) => applyMessage(lewd, { mes, is_user }, lIdx++);
    lSend(tag('ENCOUNTER', { enemies: ['Succubus'] }));
    for (const [moveName, expected] of [
        ['Skirt Rip', 'STRIPPED'],
        ['Crop Spank', 'SENSITIVE'],
        ['Sweet Spores', 'APHRODISIAC'],
        ['Siren Gaze', 'HYPNOTIZED'],
        ['Cruel Denial', 'EDGED'],
        ['Collar Mock', 'SHAMED'],
        ['Tentacle Caress', 'AROUSED'],
    ]) {
        lewd.party[0].hp = 80;
        lewd.party[0].statuses = {};
        lewd.combat.defenses = []; // Each independent status case needs an unmodified glancing hit.
        lSend('[SKIP]', true);
        lSend(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Succubus', target: 'Kai', name: moveName }));
        lSend('falter', true);
        lSend(tag('DEFEND', { results: [{ attacker: 'Succubus', target: 'Kai', verdict: 'glancing', move: moveName }] }));
        assert.equal(lewd.party[0].statuses[expected], 1, `${moveName} inflicted ${expected} in NSFW mode`);
    }
    // Second pleasure hit escalates AROUSED -> ON-THE-EDGE
    lSend('[SKIP]', true);
    lSend(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Succubus', target: 'Kai', name: 'Lustful Caress' }));
    lSend('yield', true);
    lSend(tag('DEFEND', { results: [{ attacker: 'Succubus', target: 'Kai', verdict: 'full', move: 'yield' }] }));
    assert.equal(lewd.party[0].statuses.AROUSED, undefined);
    assert.equal(lewd.party[0].statuses['ON-THE-EDGE'], 2, 'second pleasure hit escalated AROUSED -> ON-THE-EDGE');
});

test('2. sharper ATTACK_POWER and tighter glancing multipliers (0.65 / 0.85 SENSITIVE) without altering ENEMY_HP or ENEMY_GROWTH_PER_LV', () => {
    assert.deepEqual(R.ATTACK_POWER, {
        'NORMAL BATTLE': 0.3,
        'MINI-BOSS': 0.42,
        BOSS: 0.6,
        'CLIMAX BATTLE': 0.65,
    });
    assert.equal(R.DEFENSE_VERDICTS.glancing, 0.65);
    assert.equal(R.SENSITIVE_GLANCING_MULT, 0.85);
    // Unchanged enemy HP tables & growth per user specification
    assert.deepEqual(R.ENEMY_HP, {
        'NORMAL BATTLE': [10, 20],
        'MINI-BOSS': [30, 45],
        BOSS: [90, 135],
        'CLIMAX BATTLE': [120, 165],
    });
    assert.deepEqual(R.ENEMY_GROWTH_PER_LV, {
        'NORMAL BATTLE': { hp: 0.22, attack: 0 },
        'MINI-BOSS': { hp: 0.25, attack: 0.03 },
        BOSS: { hp: 0.28, attack: 0.05 },
        'CLIMAX BATTLE': { hp: 0.28, attack: 0.05 },
    });

    // Verify exact glancing math: baseMaxHp 100 in NORMAL BATTLE -> full hit 30, glancing round(30 * 0.65) = 20, SENSITIVE glancing round(30 * 0.85) = 26
    const s = createState({ pcName: 'Kai', baseMaxHp: 100, nsfw: true });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Duelist'] }));
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Duelist', target: 'Kai', name: 'Mock Jab' }));
    send('I step left', true);
    send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Kai', verdict: 'glancing', move: 'step left' }] }));
    assert.equal(s.party[0].hp, 80, 'glancing took round(30 * 0.65) = 20 damage');

    send(tag('STATUS', { target: 'Kai', status: 'SENSITIVE', turns: 2 }));
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Duelist', target: 'Kai', name: 'Mock Thrust' }));
    send('I step right', true);
    send(tag('DEFEND', { results: [{ attacker: 'Duelist', target: 'Kai', verdict: 'glancing', move: 'step right' }] }));
    assert.equal(s.party[0].hp, 54, 'SENSITIVE glancing took round(30 * 0.85) = 26 damage');
});

test('3. battles and mid-fight joins start at 0 Momentum, and full hits stagger -10 Momentum without varied bonus', () => {
    const s = createState({ pcName: 'Kai', baseMaxHp: 40 });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    send(tag('JOIN', { name: 'Rin' }));
    send(tag('ENCOUNTER', { enemies: ['Brute'] }));
    assert.equal(s.party[0].momentum, 0);
    assert.equal(s.party[1].momentum, 0);

    // Mid-fight /momentum join also starts at 0 Momentum
    applyMessage(s, { mes: 'help!', is_user: true, extra: { momentum_fixes: [{ op: 'join', name: 'Paz' }] } }, idx++);
    assert.equal(s.party[2].momentum, 0);

    // Build Momentum to 20 via DEFEND, then take a full hit even with varied: true -> drains -10 to 10 (no +5 varied bonus)
    s.party[0].momentum = 20;
    s.party[1].momentum = 5;
    s.combat.acted = ['Kai', 'Rin', 'Paz'];
    s.combat.phase = 'enemy';
    send(tag('ATTACK', { attacker: 'Brute', target: 'ALL', name: 'Sweep' }));
    send('fail', true);
    send(
        tag('DEFEND', {
            results: [
                { attacker: 'Brute', target: 'Kai', verdict: 'full', move: 'backflip', varied: true },
                { attacker: 'Brute', target: 'Rin', verdict: 'full', move: 'duck', varied: true },
                { attacker: 'Brute', target: 'Paz', verdict: 'clean', move: 'leap', varied: true },
            ],
        }),
    );
    assert.equal(s.party[0].momentum, 10, 'full hit drained -10 Momentum and ignored varied:true');
    assert.equal(s.party[1].momentum, 0, 'full hit drain clamps cleanly at 0');
    assert.equal(s.party[2].momentum, 20, 'clean avoid still earns +15 + 5 varied = +20');
});

test('4. enemy traits (Armored GUARDED + SKILL/counter cracking, Cleave ALL sweeps, and Bloodied ENRAGED fury)', () => {
    const s = createState({ pcName: 'Kai', baseMaxHp: 40 });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    send(tag('JOIN', { name: 'Rin' }));
    send(
        tag('ENCOUNTER', {
            class: 'NORMAL BATTLE',
            enemies: [
                { name: 'Armored Sentinel' },
                { name: 'Ogre', size: 'strong' },
            ],
        }),
    );
    const [sentinel, ogre] = s.combat.enemies;
    sentinel.hp = 30;
    sentinel.maxHp = 30;
    ogre.hp = 30;
    ogre.maxHp = 30;

    assert.equal(sentinel.armored, true);
    assert.equal(sentinel.statuses.GUARDED, 2, 'Armored Sentinel spawned with 2-turn GUARDED');
    assert.equal(ogre.cleave, true, 'strong Ogre spawned with Cleave');

    // FIGHT does NOT crack GUARDED and takes x0.5 damage
    send('[FIGHT → Armored Sentinel] strike', true);
    send(tag('FIGHT', { actor: 'Kai', target: 'Armored Sentinel', verdict: 'hit' }));
    assert.equal(sentinel.statuses.GUARDED, 2, 'ordinary FIGHT does not crack GUARDED');

    // SKILL damage strike respects GUARDED x0.5 for its own hit (matching previewOutcome) AND shatters GUARDED afterward!
    s.party[1].momentum = 25;
    sentinel.hp = 20;
    send('[SKILL Quick → Armored Sentinel] Piercing Thrust', true);
    const expectedRoll = s.combat.pending.roll;
    const expectedSkillDmg = Math.max(1, Math.round((expectedRoll + R.fightPower(1, false)) * 1.5 * 0.5));
    // Prompt pre-fills target:"ALL" for Cleave Ogre when 2+ party members stand
    const prompt = buildStatePrompt(s);
    assert.match(prompt, /\[Armored\]/);
    assert.match(prompt, /\[Cleave\]/);
    assert.match(prompt, /"attacker":"Ogre","name":"Sweep","target":"ALL"/);

    // Omitting target on Ogre's RPG_ATTACK defaults to ALL because Ogre has cleave;
    // Armored Sentinel keeps FULL attack power (not halved) even if re-guarded!
    send(
        tag('SKILL', { actor: 'Rin', name: 'Piercing Thrust', effect: 'damage', verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Ogre', name: 'Club Sweep' }) +
            tag('ATTACK', { attacker: 'Armored Sentinel', target: 'Kai', name: 'Halberd Chop' }),
    );
    assert.equal(sentinel.hp, 20 - expectedSkillDmg, 'SKILL damage matched GUARDED x0.5 calculation');
    assert.equal(sentinel.statuses.GUARDED, undefined, 'SKILL strike shattered GUARDED');
    assert.equal(s.combat.attacks[0].hits.length, 2, 'Cleave Ogre defaulted omitted target to ALL standing party members');
    assert.equal(s.combat.attacks[1].hits[0].damage, 12, 'Armored foe attacked for full 30% of 40 = 12');

    // Re-apply GUARDED to Sentinel, then counter-attack during defense -> shatters GUARDED AND triggers Bloodied ENRAGED at <=50% HP!
    sentinel.statuses.GUARDED = 2;
    sentinel.hp = 16; // 16/30 (>50%); counter will drop it to <=15/30 (<=50%)!
    send('parry & counter', true);
    send(
        tag('DEFEND', {
            results: [
                { attacker: 'Ogre', target: 'Kai', verdict: 'clean', move: 'duck' },
                { attacker: 'Ogre', target: 'Rin', verdict: 'clean', move: 'jump' },
                { attacker: 'Armored Sentinel', target: 'Kai', verdict: 'counter', move: 'parry-counter' },
            ],
        }),
    );
    assert.equal(sentinel.statuses.GUARDED, undefined, 'counter defense shattered GUARDED');
    assert.ok(sentinel.hp <= 15 && sentinel.hp > 0);
    assert.equal(sentinel.bloodied, true, 'dropping to <=50% maxHp marked sentinel bloodied');
    assert.equal(sentinel.statuses.ENRAGED, 2, 'Bloodied Fury granted 2 full rounds of ENRAGED');

    // Bloodied Fury only triggers once per enemy even if ENRAGED is cleared and hit again
    delete sentinel.statuses.ENRAGED;
    send('[FIGHT → Armored Sentinel] poke', true);
    sentinel.hp = 14;
    send(tag('FIGHT', { actor: 'Kai', target: 'Armored Sentinel', verdict: 'glancing' }));
    if (sentinel.hp > 0) {
        assert.equal(sentinel.statuses.ENRAGED, undefined, 'Bloodied Fury only triggers once per enemy');
    }

    // Random trait rolling when enemyTraits: true produces ~30% traits across generic foes
    let armoredCount = 0;
    let cleaveCount = 0;
    for (let i = 0; i < 200; i++) {
        const ts = createState({ pcName: 'Kai', enemyTraits: true });
        applyMessage(ts, { mes: tag('ENCOUNTER', { enemies: [`Bandit ${i}`] }), is_user: false }, i);
        if (ts.combat.enemies[0].armored) armoredCount++;
        if (ts.combat.enemies[0].cleave) cleaveCount++;
    }
    assert.ok(armoredCount > 30 && armoredCount < 90, `expected ~30% armored rolls, got ${armoredCount}/200`);
    assert.ok(cleaveCount > 30 && cleaveCount < 90, `expected ~30% cleave rolls, got ${cleaveCount}/200`);
});

test('5. enemy ambush rounds: explicit ambush:true, missing RPG_ATTACK synthesis, rolled random encounter ambushes, and ambush:false opt-out', () => {
    // Explicit ambush WITH AI RPG_ATTACK
    const s1 = createState({ pcName: 'Kai' });
    applyMessage(
        s1,
        {
            mes:
                tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Assassin'], ambush: true }) +
                tag('ATTACK', { attacker: 'Assassin', target: 'Kai', name: 'Backstab' }),
            is_user: false,
        },
        0,
    );
    assert.equal(s1.combat.ambush, true);
    assert.equal(s1.combat.round, 1);
    assert.equal(s1.combat.phase, 'defense', 'Ambush jumped straight to Round 1 defense');
    assert.equal(s1.combat.attacks[0].name, 'Backstab');

    // Explicit ambush WITHOUT AI RPG_ATTACK -> engine synthesizes Ambush Strike so combat never stalls in enemy phase
    const s2 = createState({ pcName: 'Kai' });
    applyMessage(s2, { mes: tag('JOIN', { name: 'Rin' }), is_user: false }, 0);
    applyMessage(
        s2,
        { mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Hydra', cleave: true }], ambush: true }), is_user: false },
        1,
    );
    assert.equal(s2.combat.phase, 'defense', 'Ambush without RPG_ATTACK auto-fired opening ambush attacks');
    assert.equal(s2.combat.attacks[0].name, 'Ambush Strike');
    assert.equal(s2.combat.attacks[0].hits.length, 2, 'Cleave foe swept ALL on synthesized ambush strike');

    // After defending Round 1 ambush, Round 2 gives the party its normal player turn
    applyMessage(s2, { mes: 'dive aside', is_user: true }, 2);
    applyMessage(
        s2,
        {
            mes: tag('DEFEND', {
                results: [
                    { attacker: 'Hydra', target: 'Kai', verdict: 'clean', move: 'dive' },
                    { attacker: 'Hydra', target: 'Rin', verdict: 'clean', move: 'roll' },
                ],
            }),
            is_user: false,
        },
        3,
    );
    assert.equal(s2.combat.round, 2);
    assert.equal(s2.combat.phase, 'player');
    assert.equal(currentActor(s2)?.name, 'Kai');

    // Random encounter rolls ~10% sudden ambush in default On-Field mode (~30% in classic onField:false) and encounterLines instructs "ambush":true + opening RPG_ATTACK
    const rules = resolveEncounterRules({ mode: 'custom', chance: 100 });
    const rng = makeRng(999);
    let ambushes = 0;
    for (let i = 0; i < 200; i++) {
        if (rollEncounter(rules, rng).ambush) ambushes++;
    }
    assert.ok(ambushes >= 8 && ambushes <= 38, `expected ~10% on-field random encounter ambushes, got ${ambushes}/200`);
    const classicRules = resolveEncounterRules({ mode: 'custom', chance: 100, onField: false });
    const classicRng = makeRng(999);
    let classicAmbushes = 0;
    for (let i = 0; i < 200; i++) {
        if (rollEncounter(classicRules, classicRng).ambush) classicAmbushes++;
    }
    assert.ok(classicAmbushes > 35 && classicAmbushes < 85, `expected ~30% classic random encounter ambushes, got ${classicAmbushes}/200`);
    const ambushPrompt = encounterLines({ foes: '2 enemies', ambush: true }, 'Dangerous').join(' ');
    assert.match(ambushPrompt, /"ambush":true/);
    assert.match(ambushPrompt, /RPG_ATTACK/);

    // Live ambushes: true setting rolls ~30% ambushes on NORMAL BATTLE, while ambush: false always prevents ambush
    let liveAmbushes = 0;
    for (let i = 0; i < 200; i++) {
        const ls = createState({ pcName: 'Kai', ambushes: true });
        applyMessage(ls, { mes: tag('ENCOUNTER', { enemies: [`Wolf ${i}`] }), is_user: false }, i);
        if (ls.combat.ambush) {
            liveAmbushes++;
            assert.equal(ls.combat.phase, 'defense', 'live rolled ambush auto-entered defense');
        }
        const optOut = createState({ pcName: 'Kai', ambushes: true });
        applyMessage(optOut, { mes: tag('ENCOUNTER', { enemies: [`Wolf ${i}`], ambush: false }), is_user: false }, i);
        assert.equal(optOut.combat.ambush, undefined);
        assert.equal(optOut.combat.phase, 'player');
    }
    assert.ok(liveAmbushes > 35 && liveAmbushes < 85, `expected ~30% live ambushes, got ${liveAmbushes}/200`);
});

test('6. lingering EXHAUSTED wounds persist across rounds, battles, and carry-over until cured or rested, with NO item cooldown', () => {
    const s = createState({ pcName: 'Kai', baseMaxHp: 20, noGameOver: true });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    send(tag('JOIN', { name: 'Rin' }));
    send(tag('GIVE', { item: 'Potion', heal: 10, qty: 5 }));
    send(tag('GIVE', { item: 'Smelling Salts', heal: 5, cure: true, qty: 2 }));

    // Battle 1: Rin gets knocked DOWNED (0 HP), Kai heals her mid-fight with a plain Potion (no cure) and wins!
    send(tag('ENCOUNTER', { enemies: ['Goblin'] }));
    s.party[1].hp = 1;
    send('[SKIP]', true);
    send(tag('SKIP', {}));
    send('[SKIP]', true);
    send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Goblin', target: 'Rin', name: 'Club' }));
    send('take hit', true);
    send(tag('DEFEND', { results: [{ attacker: 'Goblin', target: 'Rin', verdict: 'full', move: 'none' }] }));
    assert.equal(s.party[1].downed, true);
    assert.equal(s.party[1].wasDowned, true);

    // NO item cooldown: Kai uses Potion to revive Rin, Rin immediately uses Potion on her turn, and Kai uses defensive RPG_ITEM!
    send('[ITEM → Rin] Potion', true);
    send('');
    assert.equal(s.party[1].downed, false);
    assert.equal(s.party[1].hp, 10);
    assert.equal(s.party[1].wasDowned, true, 'plain heal revives Rin but wasDowned stays true');

    send('[ITEM → Rin] Potion', true);
    send(tag('ATTACK', { attacker: 'Goblin', target: 'Kai', name: 'Slash' }));
    send('drink potion & block', true);
    send(
        tag('ITEM', { actor: 'Kai', item: 'Potion', target: 'Kai' }) +
            tag('DEFEND', { results: [{ attacker: 'Goblin', target: 'Kai', verdict: 'clean', move: 'block' }] }),
    );
    assert.equal(s.inventory.find((i) => i.name === 'Potion')?.qty, 2, '3 consecutive ITEM uses succeeded with zero cooldown');

    // Finish Battle 1 -> Rin acquires lingering EXHAUSTED wound!
    s.combat.enemies[0].hp = 1;
    send('[FIGHT → Goblin] Finish', true);
    send(tag('FIGHT', { actor: 'Kai', target: 'Goblin', verdict: 'hit' }));
    assert.equal(s.combat, null);
    assert.equal(s.party[1].wounded, true, 'Rin received a lingering wound after Battle 1');
    assert.equal(s.party[1].statuses.EXHAUSTED, 1, 'lingering EXHAUSTED active outside combat');

    // Carry snapshot into a new chat -> wound persists!
    const snap = snapshotState(s);
    assert.equal(snap.party[1].wounded, true);
    const carried = replayChat([], { pcName: 'Kai', noGameOver: true, carry: snap }).state;
    assert.equal(carried.party[1].wounded, true);
    assert.equal(carried.party[1].statuses.EXHAUSTED, 1);

    // Battle 2 in carried chat: Rin's EXHAUSTED does NOT tick down after Round 1, Round 2, or end of Battle 2!
    let cIdx = 0;
    const cSend = (mes, is_user = false) => applyMessage(carried, { mes, is_user }, cIdx++);
    cSend(tag('ENCOUNTER', { enemies: ['Slime'] }));
    carried.combat.enemies[0].hp = 40;
    carried.combat.enemies[0].maxHp = 40;
    for (let r = 0; r < 2; r++) {
        cSend('[SKIP]', true);
        cSend('');
        cSend('[SKIP]', true);
        cSend(tag('ATTACK', { attacker: 'Slime', target: 'Kai', name: 'Bump' }));
        cSend('dodge', true);
        cSend(tag('DEFEND', { results: [{ attacker: 'Slime', target: 'Kai', verdict: 'clean', move: `dodge-${r}` }] }));
        assert.equal(carried.party[1].statuses.EXHAUSTED, 1, `EXHAUSTED wound did not expire after round ${r + 1}`);
    }
    carried.combat.enemies[0].hp = 1;
    cSend('[FIGHT → Slime] Finish', true);
    cSend(tag('FIGHT', { actor: 'Kai', target: 'Slime', verdict: 'hit' }));
    assert.equal(carried.combat, null);
    assert.equal(carried.party[1].wounded, true, 'lingering wound persisted across Battle 2 victory');
    assert.equal(carried.party[1].statuses.EXHAUSTED, 1);

    // Using a cure item clears the lingering wound immediately!
    cSend(tag('ITEM', { item: 'Smelling Salts', target: 'Rin' }));
    assert.equal(carried.party[1].wounded, undefined);
    assert.equal(carried.party[1].statuses.EXHAUSTED, undefined);

    // Also verify RPG_REST clears a lingering wound after a wipe/defeat
    cSend(tag('ENCOUNTER', { class: 'BOSS', enemies: ['Titan'] }));
    carried.party[0].hp = 1;
    carried.party[1].hp = 1;
    cSend('[SKIP]', true);
    cSend('');
    cSend('[SKIP]', true);
    cSend(tag('ATTACK', { attacker: 'Titan', target: 'ALL', name: 'Stomp' }));
    cSend('fail', true);
    cSend(
        tag('DEFEND', {
            results: [
                { attacker: 'Titan', target: 'Kai', verdict: 'full' },
                { attacker: 'Titan', target: 'Rin', verdict: 'full' },
            ],
        }),
    );
    assert.equal(carried.combat, null);
    assert.equal(carried.party[0].wounded, true);
    assert.equal(carried.party[0].statuses.EXHAUSTED, 1);
    cSend(tag('REST', {}));
    assert.equal(carried.party[0].wounded, undefined);
    assert.equal(carried.party[0].statuses.EXHAUSTED, undefined);
    assert.equal(carried.party[0].hp, carried.party[0].maxHp);
});

test('2,500-message full combat-hardening stress simulation (ambushes + enemyTraits + forgiving + SFW/NSFW + carry-over)', () => {
    const rng = makeRng(20261223);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const foeNames = ['Armored Sentinel', 'Frost Wraith', 'Venom Spider', 'Flame Wyrm', 'Succubus Lash', 'Bandit', 'Hydra', 'Cultist'];
    const moveNames = ['Flame Breath', 'Venom Fang', 'Frost Bolt', 'Razor Claw', 'Hammer Slam', 'Hex Scream', 'Web Snare', 'Tentacle Caress', 'Skirt Rip', 'Sweet Spores'];
    const gearNames = ['Dragonmail Cuirass', 'Stamina Talisman', 'Flamebrand Sword', 'Aegis Ring', 'Chastity Ribbon'];

    const checkInvariants = (s, at) => {
        for (const m of s.party) {
            assert.ok(Number.isFinite(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${at}: bad hp`);
            assert.ok(Number.isFinite(m.momentum) && m.momentum >= 0 && m.momentum <= 100, `${at}: bad momentum`);
            const eq = ensureEquipment(m);
            for (const slot of R.EQUIP_SLOTS) {
                for (const st of eq[slot]?.resist ?? []) {
                    assert.equal(m.statuses[st], undefined, `${at}: active resisted status ${st}`);
                    if (st === 'EXHAUSTED') assert.equal(m.wounded, undefined, `${at}: wounded despite EXHAUSTED resist`);
                }
            }
            if (m.wounded) {
                assert.equal(m.statuses.EXHAUSTED, 1, `${at}: wounded member missing EXHAUSTED`);
            }
            if (!s.nsfw) {
                for (const st of R.NSFW_PARTY_DEBUFFS) {
                    assert.equal(m.statuses[st], undefined, `${at}: leaked NSFW party debuff ${st}`);
                }
            }
        }
        if (s.combat) {
            assert.ok(activeEnemies(s).length > 0, `${at}: 0 active enemies`);
            assert.ok(s.party.some((m) => !m.downed), `${at}: wiped party in active combat`);
            if (s.combat.phase === 'player') assert.ok(currentActor(s) !== null, `${at}: null currentActor`);
            if (s.combat.phase === 'defense') assert.ok(s.combat.attacks.length > 0, `${at}: defense without attacks`);
        }
    };

    let chat = [];
    let carry = null;
    let cache = {};
    const encRules = resolveEncounterRules({ mode: 'chaos' });

    for (let step = 0; step < 1250; step++) {
        const nsfw = step >= 625;
        const opts = {
            pcName: 'Rowan',
            baseMaxHp: 26,
            noGameOver: true,
            nsfw,
            forgiving: true,
            ambushes: true,
            enemyTraits: true,
            encounters: encRules,
            carry,
        };
        if (chat.length >= 250) {
            const cur = replayChat(chat, { ...opts, cache }).state;
            if (!cur.combat) {
                carry = snapshotState(cur);
                chat = [];
                cache = {};
            }
        }

        const before = replayChat(chat, { ...opts, cache }).state;
        checkInvariants(before, `step ${step} before`);

        if (!before.combat) {
            chat.push({ is_user: true, mes: 'Advance deeper into the dungeon.' });
            const tags = [];
            if (before.party.length < 3 && rng() < 0.25) tags.push(tag('JOIN', { name: pick(['Lyra', 'Garrick', 'Paz']) }));
            if (rng() < 0.25) tags.push(tag('GIVE', { item: 'Panacea', heal: 10, cure: true, qty: 2 }));
            if (rng() < 0.2) {
                const g = pick(gearNames);
                tags.push(
                    tag('GIVE', {
                        item: g,
                        ...(g === 'Stamina Talisman' ? { slot: 'accessory', def: 1, resist: ['EXHAUSTED'] } : {}),
                        equip: true,
                    }),
                );
            }
            if (rng() < 0.15) tags.push(tag('REST', {}));
            if (rng() < 0.65) {
                const cls = pick(['NORMAL BATTLE', 'NORMAL BATTLE', 'MINI-BOSS', 'BOSS']);
                const count = 1 + Math.floor(rng() * 2);
                const enemies = Array.from({ length: count }, (_, k) => ({
                    name: `${pick(foeNames)} ${k + 1}`,
                    ...(rng() < 0.2 ? { size: pick(['weak', 'normal', 'strong', 'horde']) } : {}),
                }));
                // Mix explicit ambush, normal, and omitted-attack ambushes
                const ambushFlag = rng() < 0.2 ? { ambush: true } : {};
                tags.push(tag('ENCOUNTER', { class: cls, enemies, ...ambushFlag }));
                if (ambushFlag.ambush && rng() < 0.5) {
                    tags.push(tag('ATTACK', { attacker: enemies[0].name, name: pick(moveNames), target: 'Rowan' }));
                }
            }
            chat.push({ is_user: false, mes: `The hall echoes. ${tags.join(' ')}` });
        } else if (before.combat.phase === 'player') {
            const actor = currentActor(before);
            const foes = activeEnemies(before);
            const foe = pick(foes);
            const rollCmd = rng();
            let userCmd = `[FIGHT → ${foe.name}] Strike`;
            let mode = 'FIGHT';
            if (rollCmd < 0.25 && actor.momentum >= 25 && !(actor.statuses.SILENCED > 0)) {
                userCmd = `[SKILL Quick → ${rng() < 0.3 ? 'All enemies' : foe.name}] Burst`;
                mode = 'SKILL';
            } else if (rollCmd < 0.35 && before.inventory.some((i) => !i.slot && i.qty > 0)) {
                const item = before.inventory.find((i) => !i.slot && i.qty > 0);
                userCmd = `[ITEM → ${pick(before.party).name}] ${item.name}`;
                mode = 'ITEM';
            } else if (rollCmd < 0.45) {
                userCmd = '[DEFEND]';
                mode = 'DEFEND';
            }
            chat.push({ is_user: true, mes: userCmd });
            const mid = replayChat(chat, { ...opts, cache }).state;
            const preview = previewOutcome(mid);

            const aiTags = [];
            let chosenVerdict = null;
            if (mode === 'FIGHT') {
                chosenVerdict = pick(['miss', 'glancing', 'hit', 'critical']);
                if (rng() > 0.1) aiTags.push(tag('FIGHT', { actor: actor.name, target: foe.name, verdict: chosenVerdict }));
            } else if (mode === 'SKILL') {
                chosenVerdict = pick(['clean', 'partial', 'fizzle']);
                if (rng() > 0.1) aiTags.push(tag('SKILL', { actor: actor.name, name: 'Burst', effect: 'damage', verdict: chosenVerdict }));
            }
            const waitingAfter = mid.party.filter((m) => !m.downed && !mid.combat.acted.includes(m.name)).length;
            if (waitingAfter <= 1 && rng() > 0.15) {
                for (const f of foes) {
                    aiTags.push(
                        tag('ATTACK', {
                            attacker: f.name,
                            name: pick(moveNames),
                            ...(rng() < 0.5 ? { target: pick(mid.party.filter((m) => !m.downed)).name } : {}),
                        }),
                    );
                }
            }
            chat.push({ is_user: false, mes: `Steel clashes! ${aiTags.join(' ')}` });
            const after = replayChat(chat, { ...opts, cache }).state;
            const emittedActionTag = aiTags.some((t) => t.includes('RPG_FIGHT') || t.includes('RPG_SKILL'));
            if (preview && chosenVerdict && emittedActionTag) {
                if (preview.action === 'FIGHT' && preview.endsFight && preview.killsOn.includes(chosenVerdict)) {
                    assert.equal(after.combat, null, `step ${step}: previewOutcome endsFight mismatch`);
                }
                if (
                    preview.action === 'SKILL' &&
                    ((chosenVerdict === 'clean' && preview.endsOnClean) ||
                        (chosenVerdict === 'partial' && preview.endsOnPartial))
                ) {
                    assert.equal(after.combat, null, `step ${step}: previewOutcome SKILL ends mismatch`);
                }
            }
        } else if (before.combat.phase === 'defense') {
            chat.push({ is_user: true, mes: `Weave and counter step ${step}` });
            const results = before.combat.attacks.flatMap((att) =>
                att.hits.map((h) => ({
                    attacker: att.attacker,
                    target: h.name,
                    verdict: pick(['full', 'glancing', 'clean', 'counter']),
                    move: `tactic-${step % 5}-${h.name}`,
                    varied: rng() < 0.4,
                })),
            );
            chat.push({
                is_user: false,
                mes: `Sparks fly! ${rng() > 0.1 ? tag('DEFEND', { results }) : ''}`,
            });
        } else {
            chat.push({ is_user: true, mes: 'Hold formation!' });
            const foes = activeEnemies(before);
            chat.push({
                is_user: false,
                mes: `Foes lunge! ${foes.map((f) => tag('ATTACK', { attacker: f.name, name: pick(moveNames) })).join(' ')}`,
            });
        }

        const latest = replayChat(chat, { ...opts, cache }).state;
        checkInvariants(latest, `step ${step} after`);
        if (step % 250 === 0) {
            const fresh = replayChat(chat, opts).state;
            assert.deepEqual(latest, fresh, `step ${step}: cached vs fresh replay mismatch`);
        }
    }
    assert.equal(chat.length > 0, true);
});

test('8. consecutive FIGHT spam without SKILL escalates enemy dodge and GUARDED adaptation, and SKILL resets the streak', () => {
    // 1. Exact escalation curve: 0% -> 10% -> 20% -> 30% -> 40% -> 50% cap
    assert.equal(R.fightStreakAdaptChance(0), 0);
    assert.equal(Math.round(R.fightStreakAdaptChance(1) * 100), 10);
    assert.equal(Math.round(R.fightStreakAdaptChance(2) * 100), 20);
    assert.equal(Math.round(R.fightStreakAdaptChance(3) * 100), 30);
    assert.equal(Math.round(R.fightStreakAdaptChance(4) * 100), 40);
    assert.equal(Math.round(R.fightStreakAdaptChance(5) * 100), 50);
    assert.equal(Math.round(R.fightStreakAdaptChance(8) * 100), 50);

    // 2. End-to-end battle: spam FIGHT repeatedly until both dodge and guard fire, then verify SKILL resets streak
    const s = createState({ pcName: 'Kai', baseMaxHp: 80, enemyTraits: false });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { mes, is_user }, idx++);
    send(tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Blade Master' }] }));
    const foe = s.combat.enemies[0];
    foe.hp = 500;
    foe.maxHp = 500;

    // 1st FIGHT never triggers adaptation
    send('[FIGHT → Blade Master]', true);
    assert.equal(s.combat.pending.adaptation, undefined);
    send(tag('FIGHT', { actor: 'Kai', target: 'Blade Master', verdict: 'hit' }) + ' ' + tag('ATTACK', { attacker: 'Blade Master', target: 'Kai', name: 'Cut' }));
    assert.equal(s.combat.fightStreaks?.Kai, 1);

    let sawDodge = false;
    let sawGuard = false;
    for (let round = 0; round < 30 && (!sawDodge || !sawGuard); round++) {
        // Vary the declared defense too, to isolate offensive adaptation.
        const move = ['parry high', 'sidestep left', 'duck low', 'dodge right'][round % 4];
        send(move, true);
        send(tag('DEFEND', { results: [{ attacker: 'Blade Master', target: 'Kai', verdict: 'clean', move }] }));
        // Clear GUARDED when we already saw guard so we can observe both outcomes cleanly
        if (sawGuard && foe.statuses.GUARDED) delete foe.statuses.GUARDED;

        const hpBefore = foe.hp;
        const momBefore = s.party[0].momentum;
        send('[FIGHT → Blade Master]', true);
        const pendingAdapt = s.combat.pending?.adaptation;
        const prompt = buildStatePrompt(s);
        if (pendingAdapt?.kind === 'dodge') {
            sawDodge = true;
            assert.match(prompt, /ENEMY READ & DODGE/);
            assert.equal(previewOutcome(s), null, 'dodged FIGHT cannot have a lethal previewOutcome');
            const ev = send(tag('FIGHT', { actor: 'Kai', target: 'Blade Master', verdict: 'critical' }) + ' ' + tag('ATTACK', { attacker: 'Blade Master', target: 'Kai', name: 'Cut' }));
            assert.equal(foe.hp, hpBefore, 'dodged FIGHT deals 0 damage even if AI wrote critical');
            assert.equal(s.party[0].momentum, Math.min(100, momBefore + M.gain.miss), 'dodged FIGHT still awards +5 miss Momentum');
            assert.ok(ev.some((e) => /read Kai's repeated FIGHTs.*and dodged/i.test(e.text)));
        } else if (pendingAdapt?.kind === 'guard') {
            sawGuard = true;
            assert.match(prompt, /ENEMY READ & GUARD/);
            const ev = send(tag('FIGHT', { actor: 'Kai', target: 'Blade Master', verdict: 'hit' }) + ' ' + tag('ATTACK', { attacker: 'Blade Master', target: 'Kai', name: 'Cut' }));
            assert.ok(foe.statuses.GUARDED > 0, 'enemy raised GUARDED against repeated FIGHT');
            assert.ok(ev.some((e) => /read Kai's repeated FIGHTs.*and raised GUARDED/i.test(e.text)));
        } else {
            send(tag('FIGHT', { actor: 'Kai', target: 'Blade Master', verdict: 'hit' }) + ' ' + tag('ATTACK', { attacker: 'Blade Master', target: 'Kai', name: 'Cut' }));
        }
    }
    assert.equal(sawDodge, true, 'expected enemy dodge adaptation during FIGHT spam');
    assert.equal(sawGuard, true, 'expected enemy GUARDED adaptation during FIGHT spam');
    assert.ok((s.combat.fightStreaks?.Kai ?? 0) >= 3);

    // 3. Using a SKILL resets the FIGHT streak back to 0 (and shatters GUARDED)
    send('step-aside', true);
    send(tag('DEFEND', { results: [{ attacker: 'Blade Master', target: 'Kai', verdict: 'clean', move: 'step-aside' }] }));
    foe.statuses.GUARDED = 2;
    s.party[0].momentum = 50;
    send('[SKILL Quick → Blade Master] Lunging Piercer', true);
    send(tag('SKILL', { actor: 'Kai', name: 'Lunging Piercer', effect: 'damage', targets: ['Blade Master'], verdict: 'clean' }) + ' ' + tag('ATTACK', { attacker: 'Blade Master', target: 'Kai', name: 'Cut' }));
    assert.equal(s.combat.fightStreaks?.Kai ?? 0, 0, 'SKILL resets FIGHT streak to 0');
    assert.equal(foe.statuses.GUARDED, undefined, 'SKILL damage shatters GUARDED');

    // Immediately next FIGHT is back to streak 0 -> 0% adaptation chance
    send('lean back', true);
    send(tag('DEFEND', { results: [{ attacker: 'Blade Master', target: 'Kai', verdict: 'clean', move: 'lean back' }] }));
    send('[FIGHT → Blade Master]', true);
    assert.equal(s.combat.pending?.adaptation, undefined);

    // 4. BOUND foes cannot dodge (only guard), and STUNNED foes cannot adapt at all
    let boundDodges = 0;
    let boundGuards = 0;
    let stunnedAdapts = 0;
    for (let trial = 0; trial < 40; trial++) {
        const b = createState({ pcName: 'Kai', enemyTraits: false });
        applyMessage(b, { mes: tag('ENCOUNTER', { enemies: [`Duelist-${trial}`] }), is_user: false }, 0);
        b.combat.fightStreaks = { Kai: 5 }; // 75% chance
        b.combat.enemies[0].statuses = { BOUND: 2 };
        applyMessage(b, { mes: `[FIGHT → Duelist-${trial}]`, is_user: true }, trial + 1);
        if (b.combat.pending?.adaptation?.kind === 'dodge') boundDodges++;
        if (b.combat.pending?.adaptation?.kind === 'guard') boundGuards++;

        const st = createState({ pcName: 'Kai', enemyTraits: false });
        applyMessage(st, { mes: tag('ENCOUNTER', { enemies: [`Dazed-${trial}`] }), is_user: false }, 0);
        st.combat.fightStreaks = { Kai: 5 };
        st.combat.enemies[0].statuses = { STUNNED: 2 };
        applyMessage(st, { mes: `[FIGHT → Dazed-${trial}]`, is_user: true }, trial + 1);
        if (st.combat.pending?.adaptation) stunnedAdapts++;
    }
    assert.equal(boundDodges, 0, 'BOUND foes never dodge');
    assert.ok(boundGuards >= 15, 'BOUND foes brace into GUARDED instead');
    assert.equal(stunnedAdapts, 0, 'STUNNED foes cannot adapt');
});

