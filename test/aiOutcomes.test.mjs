import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, currentActor } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { PURE_AI_DEFAULTS as pure, HYBRID_COMBAT_DEFAULTS as hybrid } from '../modules/engine/interpretation.js';
import { ruleChanges, previewRuleChanges } from '../modules/engine/turnRules.js';

const tag = (k, d) => '<!-- RPG_' + k + ' ' + JSON.stringify(d) + ' -->';
const gm = mes => ({ mes, is_user: false });
const user = mes => ({ mes, is_user: true });
const run = (chat, options = pure) => replayChat(chat, { ...options, pcName: 'Sol' }).state;
const start = (extra = '', cls = 'MINI-BOSS') => gm(extra + tag('ENCOUNTER', { class: cls, ambush: false, enemies: [{ name: 'Deputy', hp: 34 }] }));
const hit = tag('FIGHT', { actor:'Sol', target:'Deputy', verdict:'hit', changes:[{target:'Deputy', hp:-7}, {target:'Sol', momentum:15}] });
const attack = tag('ATTACK', { attacker:'Deputy', name:'Sweep and feint', target:'Sol', damage:6, status:'BURNING' });
const status = (target, status, turns) => tag('STATUS', { target, status, turns });
const defense = (damage, verdict = 'glancing', changes = []) => tag('DEFEND', {
    results: [{ attacker:'Deputy', target:'Sol', damage, verdict, move:'Step left' }], changes,
});
const strike = [start(), user('[Sol FIGHT → Deputy]'), gm(hit + attack)];

test('Pure AI keeps exact party and gear stats in the prompt and accepts HUD and typed actions alike', () => {
    const gear = ['weapon','armor','charm'].map((slot, i) => tag('EQUIP', {
        target:'Sol', item:['Bronze Sword','Iron Armor','Jade Charm'][i], slot, atk:2, def:2,
    })).join('');
    for (const cmd of [strike[1], user('I punch the Deputy')]) {
        const chat = [start(gear + tag('JOIN', {name:'Mira'})), cmd];
        const prompt = buildStatePrompt(run(chat));
        for (const term of ['PURE AI + HUD','HP 20/20 M 0','HP 34/34','Resolve 0%', 'Sol, Mira', 'Bronze Sword',
            'Iron Armor','Jade Charm','+2 ATK','BURNING','STUNNED','Stop for the next ally']) assert.ok(prompt.includes(term), term);
        assert.doesNotMatch(prompt, /Hybrid GM|engine owns HP|OUTCOME PREVIEW/);
        const s = run([...chat, gm(hit + attack)]);
        assert.equal(s.combat.enemies[0].hp, 27);
        assert.equal(s.party[0].momentum, 15);
        assert.equal(s.party[0].equipment.accessory.name, 'Jade Charm');
        assert.equal(currentActor(s).name, 'Mira');
        assert.equal(s.combat.attacks.length, 0);
    }
});

test('Enemy intent, impact, status and next-round ticks are separate AI decisions', () => {
    const before = run(strike);
    assert.equal(before.combat.phase, 'defense');
    assert.equal(before.party[0].hp, 20);
    assert.equal(before.party[0].statuses.BURNING, undefined);
    assert.match(buildStatePrompt(before), /"maxDamage":6,"onHit":"BURNING"/);
    const next = [...strike, user('Step left'), gm(defense(3) + status('Sol','BURNING',2))];
    const s = run(next);
    assert.equal(s.combat.round, 2);
    assert.equal(s.party[0].hp, 17);
    assert.equal(s.party[0].statuses.BURNING, 2);
    assert.match(buildStatePrompt(s), /BURNING\(2t\)/);
    const tick = run([...next, strike[1], strike[2], user('Duck'), gm(defense(0,'clean',[{target:'Sol',hp:-2}]))]);
    assert.equal(tick.party[0].hp, 15);
    assert.equal(tick.party[0].statuses.BURNING, 1);
    const clean = run([...strike,user('Duck'),gm(defense(0,'clean') + status('Sol','BURNING',2))]);
    assert.equal(clean.party[0].statuses.BURNING, undefined);
    assert.equal(clean.party[0].hp, 20);
});

test('An absent or malformed move never invents a defense or spends a turn twice', () => {
    const missing = run([start(), strike[1], gm(hit)]);
    assert.equal(missing.combat.phase, 'enemy');
    assert.equal(missing.combat.attacks.length, 0);
    for (const bad of [hit + hit, hit.replace('Sol','Mira'), hit.replace('-7','99999'), hit.replace('changes','nothing')]) {
        const s = run([start(), strike[1], gm(bad + attack + status('Deputy','STUNNED',1))]);
        assert.equal(currentActor(s).name,'Sol');
        assert.equal(s.combat.enemies[0].hp,34);
        assert.equal(s.combat.enemies[0].statuses.STUNNED, undefined);
    }
    for (const bad of [defense(7),defense(-1),defense(1,'clean'),defense(2) + defense(2),defense(2).replace('Sol','Mira')]) {
        const s = run([...strike,user('Duck'),gm(bad)]);
        assert.equal(s.combat.phase,'defense');
        assert.equal(s.party[0].hp,20);
    }
});

test('One bomb, one AI hit, one status and no repeat debit during replay or swipe', () => {
    const give = tag('GIVE',{item:'Small Bomb',qty:2});
    const use = tag('ITEM',{actor:'Sol',item:'Small Bomb',target:'Deputy',verdict:'hit',changes:[{target:'Deputy',hp:-9}]});
    for (const cmd of ['[Sol ITEM → Deputy] Small Bomb','I throw the Small Bomb at the Deputy.']) {
        const chat = [start(give),user(cmd)];
        const s = run([...chat,gm(use + status('Deputy','BLINDED',2) + tag('TAKE',{item:'Small Bomb'}) + attack)]);
        assert.equal(s.combat.enemies[0].hp,25);
        assert.equal(s.combat.enemies[0].statuses.BLINDED,2);
        assert.equal(s.inventory[0].qty,1);
        assert.equal(run(chat).inventory[0].qty,2);
        assert.equal(run([...chat, gm(use.replace('changes','bad'))]).inventory[0].qty,2);
    }
});

test('AI supplies healing, counters and Momentum. Companion charges skills once and refunds invalid decisions', () => {
    const next = [...strike,user('Step left'),gm(defense(0,'counter',[{target:'Sol',momentum:15},{target:'Deputy',hp:-3}]))];
    const chat = [...next,user('[SKILL Quick → Deputy] Stun')];
    const skill = tag('SKILL',{actor:'Sol',name:'Stun',verdict:'clean',targets:['Deputy'],changes:[{target:'Deputy',hp:-11}]});
    assert.equal(run(chat).party[0].momentum,5);
    const s = run([...chat,gm(skill + status('Deputy','STUNNED',1))]);
    assert.equal(s.party[0].momentum,5);
    assert.equal(s.combat.enemies[0].hp,13);
    assert.equal(s.combat.round,3);
    assert.equal(run([...chat,gm(skill.replace('changes','bad'))]).party[0].momentum,30);
    const potion = run([start(tag('GIVE',{item:'Potion',heal:6,qty:2})),strike[1],strike[2],user('Step left'),gm(defense(5,'full')),
        user('[Sol ITEM → Sol] Potion'),gm(tag('ITEM',{actor:'Sol',item:'Potion',target:'Sol',changes:[{target:'Sol',hp:3}]}))]);
    assert.equal(potion.party[0].hp,18);
    assert.equal(potion.inventory[0].qty,1);
});

test('Resolve and explicit surrender follow class constraints, with no phantom attacks', () => {
    for (const [cls,cap] of [['NORMAL BATTLE',45],['MINI-BOSS',25],['BOSS',10]]) {
        const talk = tag('TALK',{actor:'Sol',target:'Deputy',verdict:'meaningful',changes:[{target:'Deputy',resolve:45}]});
        const s = run([start('',cls),user('[Sol TALK → Deputy] Offer terms'),gm(talk + status('Deputy','HESITANT',1))]);
        assert.equal(s.combat.enemies[0].resolve,cap);
        assert.equal(s.combat.attacks.length,0);
    }
});

test('Switching modes preserves saved AI results and historical Hybrid turns without the new switch', () => {
    const saved = previewRuleChanges(strike,ruleChanges(strike,pure));
    const replay = run(saved,hybrid);
    assert.equal(replay.aiOutcomes, undefined);
    assert.equal(replay.combat.enemies[0].hp,27);
    const prior = previewRuleChanges(strike,ruleChanges(strike,hybrid));
    for (const m of prior) if (m.extra?.momentum_rules) delete m.extra.momentum_rules.aiOutcomes;
    assert.deepEqual(run(prior,pure).combat,run(prior,hybrid).combat);
});

test('One-turn stun skips one enemy round. A partial team action cannot pull in a waiting ally', () => {
    const stunned = [...strike.slice(0,2), gm(hit + status('Deputy','STUNNED',1))];
    const next = run(stunned);
    assert.equal(next.combat.round, 2);
    assert.equal(next.combat.enemies[0].statuses.STUNNED, undefined);
    assert.equal(run([...stunned, ...strike.slice(1)]).combat.phase,'defense');
    const opener = start(tag('JOIN',{name:'Mira'}));
    const teamwork = tag('TALK',{actor:'Sol',target:'Deputy',verdict:'meaningful',changes:[{target:'Deputy',resolve:39}]});
    const team = run([opener,user('[TEAM TALK (Sol + Mira) → Deputy] Appeal'),gm(teamwork + attack)]);
    assert.deepEqual(team.combat.acted,['Sol','Mira']);
    assert.equal(team.combat.phase,'defense');
    assert.equal(team.combat.enemies[0].resolve,39);
    const solo = run([opener,user('[Sol TALK → Deputy] Appeal'),gm(teamwork + attack)]);
    assert.equal(currentActor(solo).name,'Mira');
    assert.equal(solo.combat.enemies[0].resolve,25);
});

test('Opening throws respect the ambush turn and defensive items heal before damage', () => {
    const item = tag('ITEM',{actor:'Sol',item:'Small Bomb',target:'Deputy',verdict:'hit',changes:[{target:'Deputy',hp:-9}]});
    const spawn = tag('ENCOUNTER',{class:'NORMAL BATTLE',playerAmbush:true,enemies:[{name:'Deputy',hp:19}]});
    const s = run([gm(tag('GIVE',{item:'Small Bomb',qty:2})),user('I throw the Small Bomb at the Deputy.'),
        gm(spawn + item + status('Deputy','BLINDED',1))]);
    assert.equal(s.combat.enemies[0].hp,10);
    assert.equal(s.combat.enemies[0].statuses.BLINDED,1);
    assert.equal(currentActor(s).name,'Sol');
    assert.equal(s.inventory[0].qty,1);
    const block = run([start(tag('GIVE',{item:'Potion',heal:4,qty:2})),...strike.slice(1),
        user('I drink my Potion and block the sweep.'),gm(tag('ITEM',{actor:'Sol',item:'Potion',target:'Sol'}) +
        defense(4,'full',[{target:'Sol',hp:2}]))]);
    assert.equal(block.party[0].hp,16);
    assert.equal(block.inventory[0].qty,1);
});

test('Victory pays once and an explicit enemy skip does not create a phantom attack', () => {
    const kill = hit.replace('-7','-34');
    const s = run([start(), strike[1], gm(kill + attack)]);
    assert.equal(s.combat,null);
    assert.equal(s.aftermath.outcome,'victory');
    assert.equal(s.gold,s.aftermath.gold);
    const pass = run([start(),strike[1],gm(hit + tag('ATTACK',{attacker:'Deputy',kind:'skip'}))]);
    assert.equal(pass.combat.phase,'player');
    assert.equal(pass.combat.round,2);
    assert.equal(pass.combat.attacks.length,0);
});

test('Allies defend a sweep together. Missing rows leave defense open and a downed leader waits', () => {
    const c = [start(tag('JOIN',{name:'Mira'})),strike[1],gm(hit),user('[Mira SKIP]'),
        gm(tag('SKIP',{actor:'Mira',changes:[]})+tag('ATTACK',{attacker:'Deputy',name:'Slam',target:'ALL',damage:20})), user('Mira dives, Sol stands still')];
    const defend = results => gm(tag('DEFEND',{results,changes:[]}));
    const full = {attacker:'Deputy',target:'Sol',verdict:'full',damage:20};
    assert.equal(run([...c,defend([full])]).combat.phase,'defense');
    const s = run([...c,defend([full,{attacker:'Deputy',target:'Mira',verdict:'clean',damage:0}])]);
    assert.equal(s.party[0].downed,true);
    assert.equal(currentActor(s).name,'Mira');
});

test('Pure AI respects the narrated target through taunts and rejects an unknown defender', () => {
    const chat = [start(tag('JOIN',{name:'Mira'})), strike[1], gm(hit + status('Sol','TAUNTING',2)), user('[Mira SKIP]')];
    const reply = target => gm(tag('SKIP',{actor:'Mira',changes:[]}) +
        tag('ATTACK',{attacker:'Deputy',name:'Feint past the decoy',target,damage:4}));
    const s = run([...chat,reply('Mira')]);
    assert.equal(s.party[0].statuses.TAUNTING,2);
    assert.deepEqual(s.combat.attacks[0].hits,[{name:'Mira',damage:4}]);
    assert.equal(run([...chat,reply('Missing')]).combat.phase,'enemy');
});

test('Pure AI + HUD allows mid-battle enemy recruitment via RPG_JOIN (alone or with RPG_TALK) and ends combat when sole foe joins', () => {
    const solo = gm(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: [{ name: 'Deputy', hp: 14, level: 2 }] }));
    const sway = [
        solo,
        user('[TALK → Deputy] Drop the badge and join me.'),
        gm(tag('TALK', { actor: 'Sol', target: 'Deputy', verdict: 'breakthrough', changes: [{ target: 'Deputy', resolve: 100 }] })),
    ];
    assert.equal(run(sway).combat.enemies[0].resolve, 100);

    const joinOnly = run([
        ...sway,
        user('Come with me, Deputy!'),
        gm('The deputy lowers her rifle and steps to your side. ' + tag('JOIN', { name: 'Deputy' })),
    ]);
    assert.equal(joinOnly.combat, null, 'battle ends when sole enemy defects');
    assert.equal(joinOnly.aftermath?.outcome, 'victory');
    assert.equal(joinOnly.party.find(m => m.name === 'Deputy')?.level, 2);

    const talkAndJoin = run([
        ...sway,
        user('[TALK → Deputy] Ride with us.'),
        gm(tag('TALK', { actor: 'Sol', target: 'Deputy', verdict: 'breakthrough', changes: [] }) + tag('JOIN', { name: 'Deputy' })),
    ]);
    assert.equal(talkAndJoin.combat, null);
    assert.ok(talkAndJoin.party.some(m => m.name === 'Deputy'));
});

test('Pure AI + HUD ends combat cleanly in victory when enemies flee via RPG_LEAVE, RPG_TALK fled, or RPG_ATTACK kind:flee', () => {
    const solo = gm(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: false, enemies: [{ name: 'Deputy', hp: 14, level: 2 }] }));

    const leaveOnly = run([
        solo,
        user('I let Deputy run away.'),
        gm('Deputy holsters her sidearm and bolts down the alley. ' + tag('LEAVE', { name: 'Deputy' })),
    ]);
    assert.equal(leaveOnly.combat, null);
    assert.equal(leaveOnly.aftermath?.outcome, 'victory');
    assert.deepEqual(leaveOnly.aftermath?.recap?.fled, ['Deputy']);

    const talkFled = run([
        solo,
        user('[Sol TALK → Deputy] Get out of here!'),
        gm(tag('TALK', { actor: 'Sol', target: 'Deputy', verdict: 'fled', changes: [] })),
    ]);
    assert.equal(talkFled.combat, null);
    assert.deepEqual(talkFled.aftermath?.recap?.fled, ['Deputy']);

    const atkFlee = run([
        solo,
        user('[Sol FIGHT → Deputy]'),
        gm(
            tag('FIGHT', { actor: 'Sol', target: 'Deputy', verdict: 'hit', changes: [{ target: 'Deputy', hp: -8 }] }) +
            tag('ATTACK', { attacker: 'Deputy', name: 'Flees into the night', kind: 'flee' }),
        ),
    ]);
    assert.equal(atkFlee.combat, null);
    assert.deepEqual(atkFlee.aftermath?.recap?.fled, ['Deputy']);
});

test('Pure AI + HUD accepts overkill damage exceeding enemy maxHp (e.g. ×10 one-hit skills) and clamps cleanly to 0 HP', () => {
    const overkill = tag('FIGHT', {
        actor: 'Sol',
        target: 'Deputy',
        verdict: 'critical',
        changes: [{ target: 'Deputy', hp: -120 }, { target: 'Sol', momentum: 20 }],
    });
    const s = run([start(), strike[1], gm(overkill)]);
    assert.equal(s.combat, null, 'Overkill hit defeats Deputy (34 maxHp) and ends battle cleanly');
    assert.equal(s.aftermath?.outcome, 'victory');
    assert.equal(s.aftermath?.recap?.dealt, 34, 'Actual HP dealt clamps to Deputy maxHp');
});

test('Pure AI + HUD exposes exact STR/VIT/DEF/SPD stats and calculation guidance while keeping Hybrid number-free', () => {
    const setup = [
        {
            is_user: false,
            mes: tag('JOIN', { name: 'Mira', build: 'agile' }),
            extra: { momentum_fixes: [{ op: 'stats', target: 'Sol', stats: { str: 3, vit: 2, def: 1, spd: 2 } }] },
        },
        start(),
        user('[Sol FIGHT → Deputy]'),
    ];
    const purePrompt = buildStatePrompt(run(setup, pure));
    assert.match(purePrompt, /Stats: Sol STR 3 VIT 2 DEF 1 SPD 2 \| Mira STR 2 VIT 1 DEF 1 SPD 4/);
    assert.match(purePrompt, /Account for stats \(STR attack, VIT endurance, DEF mitigation, SPD dodge\/flee\)/);

    const pureOff = buildStatePrompt(run(setup, { ...pure, characterStats: false }));
    assert.doesNotMatch(pureOff, /Stats: Sol|STR attack/);

    const hybridPrompt = buildStatePrompt(run(setup, hybrid));
    assert.doesNotMatch(hybridPrompt, /Stats: Sol STR/, 'Hybrid stays strictly number-free');
});



