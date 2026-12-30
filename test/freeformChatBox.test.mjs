import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    createState,
    applyMessage,
    replayChat,
    snapshotState,
    currentActor,
    activeEnemies,
    waitingMembers,
    previewOutcome,
    previewTurn,
    makeRng,
    inferFreeformCommand,
} from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { command } from '../modules/engine/momentum.js';

const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

function chatSession(opts = {}) {
    const chat = [];
    const cache = {};
    const tagCache = new WeakMap();
    const run = () => replayChat(chat, { pcName: 'Kai', cache, tagCache, ...opts });
    return {
        chat,
        opts: { pcName: 'Kai', ...opts },
        get state() {
            return run().state;
        },
        user(mes) {
            assert.equal(command(mes), null, `Expected pure chat-box prose (no bracket command): ${mes}`);
            chat.push({ is_user: true, mes });
            const res = run();
            return res.events.get(chat.length - 1) ?? [];
        },
        ai(mes) {
            chat.push({ is_user: false, mes });
            const res = run();
            return res.events.get(chat.length - 1) ?? [];
        },
        prompt() {
            const s = run().state;
            const last = chat.at(-1);
            return buildStatePrompt(s, { playerMessage: last?.is_user ? last.mes : '' });
        },
    };
}

test('Chat-box only: "I drink the potion" consumes items and heals across player turn, defense turn, story mode, and cheap models', () => {
    // 1. Combat player turn: "I drink the potion" + ally target + missing potion safeguard
    const g = chatSession({ forgiving: true });
    g.ai(
        tag('JOIN', { name: 'Mira', level: 1 }) +
            tag('GIVE', { item: 'Healing Potion', heal: 10, qty: 2 }) +
            tag('GIVE', { item: 'Field Medkit', heal: 10, qty: 1 }) +
            tag('ENCOUNTER', { ambush: true, enemies: [{ name: 'Bandit', cleave: true }] }) +
            tag('ATTACK', { attacker: 'Bandit', target: 'ALL', name: 'Cleaver Sweep' }),
    );
    // Take a heavy hit so both Kai and Mira need healing
    g.user('We fail to get out of the way in time');
    g.ai(
        tag('DEFEND', {
            results: [
                { attacker: 'Bandit', target: 'Kai', verdict: 'full', move: 'stumble' },
                { attacker: 'Bandit', target: 'Mira', verdict: 'full', move: 'stumble' },
            ],
        }),
    );
    const kaiDamagedHp = g.state.party[0].hp;
    const miraDamagedHp = g.state.party[1].hp;
    assert.ok(kaiDamagedHp < 20 && miraDamagedHp < 18);

    // Kai types "I drink the potion" in the chat box (no [ITEM] tag)
    g.user('I drink the potion');
    assert.equal(g.state.combat.pending?.action, 'ITEM');
    assert.equal(g.state.combat.pending?.description, 'Healing Potion');
    assert.equal(g.state.combat.pending?.target, 'Kai');
    assert.match(g.prompt(), /RPG_ITEM \{"actor":"Kai","item":"Healing Potion","target":"Kai"\}/);

    // Even if the AI writes pure prose and omits RPG_ITEM, the engine consumes the potion and heals Kai!
    g.ai('Kai uncorks the vial and gulps the ruby liquid down, color returning to his face.');
    assert.ok(g.state.party[0].hp > kaiDamagedHp, 'Kai healed from drinking the potion');
    assert.equal(g.state.inventory.find((i) => i.name === 'Healing Potion')?.qty, 1, '1 Healing Potion consumed');

    // Now it's Mira's turn: player types "Give the medkit to Kai" or "Use the Field Medkit on Mira"
    assert.equal(currentActor(g.state)?.name, 'Mira');
    g.user('I patch myself up and use the Field Medkit');
    assert.equal(g.state.combat.pending?.action, 'ITEM');
    assert.equal(g.state.combat.pending?.description, 'Field Medkit');
    g.ai('Mira straps a compress over her cut.\n' + tag('ATTACK', { attacker: 'Bandit', target: 'Kai', name: 'Heavy Chop' }));
    assert.ok(g.state.party[1].hp > miraDamagedHp, 'Mira healed from Field Medkit');
    assert.equal(g.state.inventory.find((i) => i.name === 'Field Medkit'), undefined, 'Field Medkit consumed');

    // 2. Defense phase: "I drink my last potion and roll left!"
    assert.equal(g.state.combat.phase, 'defense');
    g.state.party[0].hp; // check live replay
    g.user('I drink my last potion and roll left under his swing!');
    const defPrompt = g.prompt();
    assert.match(defPrompt, /Defensive item \("Healing Potion" → Kai\): also append <!-- RPG_ITEM/);
    // Even if the AI only emits RPG_DEFEND and forgets RPG_ITEM, the defensive potion is consumed before impact!
    g.ai(tag('DEFEND', { results: [{ attacker: 'Bandit', target: 'Kai', verdict: 'clean', move: 'roll left' }] }));
    assert.equal(g.state.inventory.find((i) => i.name === 'Healing Potion'), undefined, 'Last potion consumed during defense');

    // 3. Trying "I drink a potion" when out of potions warns & pauses instead of punching the enemy!
    const banditHpBefore = g.state.combat.enemies[0].hp;
    const warnEv = g.user('I drink a healing potion');
    assert.equal(g.state.combat.pending?.action, 'ITEM');
    assert.equal(g.state.combat.pending?.invalid, true);
    assert.ok(warnEv.some((e) => /no "potion" in the inventory/i.test(e.text)));
    assert.equal(g.state.combat.enemies[0].hp, banditHpBefore);

    // 4. Story mode: "I drink the potion" rescues mistaken RPG_TAKE into actual healing AND works tagless in forgiving mode
    const st = chatSession({ forgiving: true });
    st.ai(tag('GIVE', { item: 'Healing Potion', heal: 10, qty: 2 }));
    st.chat.push({ is_user: false, mes: 'Trap!', extra: { momentum_fixes: [{ op: 'hp', target: 'Kai', value: 6 }] } });
    assert.equal(st.state.party[0].hp, 6);

    st.user('I drink the potion');
    assert.match(st.prompt(), /Item action detected \("Healing Potion" → Kai\): emit <!-- RPG_ITEM/);
    // Sloppy model emits RPG_TAKE instead of RPG_ITEM!
    st.ai('You drink the potion.\n' + tag('TAKE', { item: 'Healing Potion' }));
    assert.equal(st.state.party[0].hp, 16, 'Mistaken RPG_TAKE on "I drink the potion" converted to RPG_ITEM heal');
    assert.equal(st.state.inventory[0]?.qty, 1);

    // Tagless story reply in forgiving mode also consumes & heals!
    st.user('I drink the remaining potion');
    st.ai('You finish the second bottle and feel completely refreshed.');
    assert.equal(st.state.party[0].hp, 20);
    assert.equal(st.state.inventory.length, 0);
});

test('Chat-box only: "I do a twirl and hit all the enemies" defaults to Quick (25 M) SKILL, scales to Strong (50 M) / Ultimate (100 M) on explicit power cues, clamps safely, and prevents 0-Momentum AoE exploits', () => {
    const g = chatSession();
    g.ai(
        tag('ENCOUNTER', {
            enemies: [
                { name: 'Goblin A', size: 'normal' },
                { name: 'Goblin B', size: 'normal' },
                { name: 'Goblin C', size: 'normal' },
            ],
        }),
    );

    // 1. At 0 Momentum: typing "I do a twirl and hit all the enemies" cannot cheat free AoE;
    // it resolves as a basic single-target FIGHT against 1 foe and builds +15 Momentum!
    const lowEv = g.user('I do a twirl and hit all the enemies');
    assert.equal(g.state.combat.pending?.action, 'FIGHT');
    assert.equal(g.state.combat.pending?.unaffordableSkill, true);
    assert.ok(lowEv.some((e) => /needs 25 Momentum for a SKILL/i.test(e.text)));
    assert.match(g.prompt(), /Insufficient Momentum for SKILL \(0\/25\)/);

    g.ai(
        tag('FIGHT', { actor: 'Kai', target: 'Goblin A', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Goblin A', target: 'Kai', name: 'Stab' }) +
            tag('ATTACK', { attacker: 'Goblin B', target: 'Kai', name: 'Club' }) +
            tag('ATTACK', { attacker: 'Goblin C', target: 'Kai', name: 'Slash' }),
    );
    const damagedCountTurn1 = g.state.combat.enemies.filter((e) => e.hp < e.maxHp).length;
    assert.equal(damagedCountTurn1, 1, 'At 0 Momentum, only 1 enemy was hit');

    // Defend 3 attacks cleanly/counter in chat box -> builds 15 + 15 + 20 = +50 Momentum (total 65 Momentum!)
    g.user('I duck the stab, parry the club, and kick Goblin C back');
    g.ai(
        tag('DEFEND', {
            results: [
                { attacker: 'Goblin A', target: 'Kai', verdict: 'clean', move: 'duck stab' },
                { attacker: 'Goblin B', target: 'Kai', verdict: 'clean', move: 'parry club' },
                { attacker: 'Goblin C', target: 'Kai', verdict: 'counter', move: 'kick back' },
            ],
        }),
    );
    assert.equal(g.state.party[0].momentum, 65, 'Kai has 65 Momentum (can afford BOTH Quick 25 and Strong 50)');

    // 2. At 65 Momentum: "I do a twirl and hit all the enemies" MUST default to Quick (25 M), NOT Strong (50 M)!
    const hpBeforeTwirl = g.state.combat.enemies.map((e) => e.hp);
    g.user('I do a twirl and hit all the enemies');
    assert.equal(g.state.combat.pending?.action, 'SKILL');
    assert.equal(g.state.combat.pending?.tier, 0, 'Ambiguous AoE twirl defaults to Quick (tier 0 = 25 M)');
    assert.equal(g.state.combat.pending?.target, 'All enemies');
    assert.equal(g.state.party[0].momentum, 40, 'Spent 25 Momentum (65 -> 40), preserving remaining Momentum');
    const twirlPrompt = g.prompt();
    assert.match(twirlPrompt, /Quick already paid\. Target fixed to All enemies\./);
    assert.match(twirlPrompt, /RPG_SKILL.*"targets":\["All enemies"\]/);

    g.ai(
        tag('SKILL', { actor: 'Kai', name: 'Whirling Slash', effect: 'damage', targets: ['All enemies'], verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Goblin A', target: 'Kai', name: 'Lunge' }),
    );
    g.state.combat.enemies.forEach((e, idx) => {
        if (hpBeforeTwirl[idx] > 0) {
            assert.ok(e.hp < hpBeforeTwirl[idx], `Enemy ${e.name} took AoE damage from Quick twirl`);
        }
    });

    // Build back up to 55 Momentum via defense
    g.user('I vault over the lunge');
    g.ai(tag('DEFEND', { results: [{ attacker: 'Goblin A', target: 'Kai', verdict: 'clean', move: 'vault lunge' }] }));
    assert.equal(g.state.party[0].momentum, 55);

    // 3. Explicit heavy/strong wording at 55 Momentum -> Strong (50 M)!
    if (g.state.combat) {
        g.user('I put my full strength into a massive whirlwind cleave to smash all the enemies!');
        assert.equal(g.state.combat.pending?.action, 'SKILL');
        assert.equal(g.state.combat.pending?.tier, 1, 'Explicit heavy/full-strength wording selects Strong (tier 1 = 50 M)');
        assert.equal(g.state.combat.pending?.target, 'All enemies');
        assert.equal(g.state.party[0].momentum, 5, 'Spent 50 Momentum (55 -> 5)');
    }

    // 4. Clamping & Ultimate check: at 35 Momentum, asking for "massive/ultimate" clamps to Quick (25 M); at LV 3 & 100 M, "ultimate" selects Ultimate (100 M)
    const u = chatSession();
    u.chat.push({
        is_user: false,
        mes: tag('ENCOUNTER', { class: 'BOSS', enemies: ['Archdemon'] }),
        extra: { momentum_fixes: [{ op: 'lv', target: 'Kai', value: 3 }] },
    });
    u.chat.push({ is_user: false, mes: 'charge', extra: { momentum_fixes: [] } });
    // Build 35 M via defend + clean dodge
    u.user('I raise my shield and brace for impact');
    assert.equal(u.state.combat.pending?.action, 'DEFEND');
    u.ai(tag('ATTACK', { attacker: 'Archdemon', target: 'Kai', name: 'Claw' }));
    u.user('I sidestep the claw');
    u.ai(tag('DEFEND', { results: [{ attacker: 'Archdemon', target: 'Kai', verdict: 'clean', move: 'sidestep' }] }));
    assert.equal(u.state.party[0].momentum, 35);

    u.user('I unleash an ultimate fireball at the Archdemon!');
    assert.equal(u.state.combat.pending?.action, 'SKILL');
    assert.equal(u.state.combat.pending?.tier, 0, 'Clamped to Quick (25 M) when actor only has 35 M');
    assert.match(u.prompt(), /clamped to highest affordable tier: Quick/);
    // Test cheap-model safeguard too: model mistakenly emits RPG_FIGHT instead of RPG_SKILL!
    const demonHpBefore = u.state.combat.enemies[0].hp;
    u.ai(tag('FIGHT', { actor: 'Kai', target: 'Archdemon', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Archdemon', target: 'Kai', name: 'Tail' }));
    assert.ok(u.state.combat.enemies[0].hp < demonHpBefore, 'Stubborn cheap-model RPG_FIGHT rescued into pre-reserved SKILL damage');

    // Layer 2 AI-judged custom lore skill ("I activate my Mystic Eyes of Binding on Archdemon")
    u.user('I duck under the tail and counter');
    u.ai(tag('DEFEND', { results: [{ attacker: 'Archdemon', target: 'Kai', verdict: 'counter', move: 'duck counter', varied: true }] }));
    assert.equal(u.state.party[0].momentum, 35);
    u.user('I activate my Mystic Eyes on the Archdemon');
    assert.equal(u.state.combat.pending?.action, 'INTENT', 'Unrecognized custom power awaits a structured GM decision');
    assert.match(u.prompt(), /Freeform chat input.*RPG_SKILL/is);
    // AI judges it as a SKILL (even asking for "strong", which engine clamps to Quick 25 M!)
    u.ai(
        tag('SKILL', {
            actor: 'Kai',
            tier: 'strong',
            name: 'Mystic Eyes',
            effect: 'status',
            status: 'BOUND',
            targets: ['Archdemon'],
            verdict: 'clean',
        }) + tag('ATTACK', { attacker: 'Archdemon', target: 'Kai', name: 'Glare' }),
    );
    assert.equal(u.state.party[0].momentum, 10, 'Layer 2 clamped strong (50) to affordable Quick (25): 35 -> 10');
    assert.ok(u.state.combat.enemies[0].statuses.BOUND > 0, 'Archdemon afflicted with BOUND via Layer 2 freeform RPG_SKILL');
});

test('Chat-box only: freeform 0-turn cover/backline moves, SHOOT, Team SKILL combos, DEMAND SURRENDER, FLEE, and 1,500-message zero-button campaign stress test', () => {
    // 1. Freeform cover move + SHOOT + Team SKILL + Surrender
    const g = chatSession({ forgiving: true });
    g.ai(
        tag('JOIN', { name: 'Mira', level: 2 }) +
            tag('EQUIP', { item: 'Hunting Crossbow', slot: 'ranged', atk: 3, target: 'Kai' }) +
            tag('EQUIP', { item: 'Iron Sword', slot: 'weapon', atk: 2, target: 'Kai' }) +
            tag('ENCOUNTER', {
                enemies: [
                    { name: 'Shield Brute', guarded: true, pos: 'near' },
                    { name: 'Roof Sniper', pos: 'far' },
                ],
            }) +
            tag('ENV', { objects: ['Stone Pillar', 'Oil Barrel'] }),
    );

    // Kai ducks behind the stone pillar (0-turn move to COVER) AND shoots the Roof Sniper in one natural sentence!
    g.user('I duck behind the stone pillar and shoot my crossbow at the Roof Sniper');
    assert.equal(g.state.party[0].pos, 'cover', 'Kai moved to COVER for 0 turns');
    assert.equal(g.state.combat.pending?.action, 'SHOOT', 'Detected ranged SHOOT despite also carrying Iron Sword');
    assert.equal(g.state.combat.pending?.target, 'Roof Sniper', 'Matched Roof Sniper from prose');
    const sniperHp0 = g.state.combat.enemies[1].hp;
    g.ai(tag('SHOOT', { actor: 'Kai', target: 'Roof Sniper', verdict: 'hit' }));
    assert.ok(g.state.combat.enemies[1].hp < sniperHp0, 'Roof Sniper took ranged damage');
    assert.equal(g.state.party[0].pos, 'cover', 'SHOOT kept Kai in COVER');

    // Mira's turn: Mira steps back to far range without attacking
    assert.equal(currentActor(g.state)?.name, 'Mira');
    g.user('I fall back to the backline and keep my distance');
    assert.equal(g.state.party[1].pos, 'far', 'Mira moved to FAR');
    assert.equal(g.state.combat.pending?.action, 'TALK', 'Pure fallback did not charge back into melee');
    g.ai(
        'Mira slips back behind the pillar line.\n' +
            tag('ATTACK', { attacker: 'Shield Brute', target: 'Kai', name: 'Mace Slam' }) +
            tag('ATTACK', { attacker: 'Roof Sniper', target: 'Mira', name: 'Arrow Shot' }),
    );

    // Defend to build 25+ Momentum on BOTH Kai and Mira for a freeform Team SKILL!
    g.user('Kai catches the mace on the stone pillar and counters while Mira weaves past the arrow');
    g.ai(
        tag('DEFEND', {
            results: [
                { attacker: 'Shield Brute', target: 'Kai', verdict: 'counter', move: 'pillar deflection', varied: true },
                { attacker: 'Roof Sniper', target: 'Mira', verdict: 'counter', move: 'arrow weave', varied: true },
            ],
        }),
    );
    assert.ok(g.state.party[0].momentum >= 25 && g.state.party[1].momentum >= 20);
    // Give Mira +15 more Momentum if needed? Counter + varied gave Mira 25 Momentum (20 + 5)!
    assert.equal(g.state.party[1].momentum, 25);

    // Round 2: Freeform Team SKILL in chat box!
    assert.equal(waitingMembers(g.state).length, 2);
    assert.equal(previewTurn(g.state, 'Mira and I combine our attacks to ignite the Oil Barrel on all the enemies!').attacksDue, true);
    g.user('Mira and I combine our attacks to ignite the Oil Barrel on all the enemies!');
    assert.equal(g.state.combat.pending?.action, 'SKILL');
    assert.deepEqual(g.state.combat.pending?.team, ['Kai', 'Mira'], 'Detected 2-member freeform Team SKILL');
    assert.equal(g.state.combat.pending?.tier, 0, 'Quick Team SKILL (-25 M each)');
    assert.equal(g.state.combat.pending?.target, 'All enemies');
    g.ai(
        tag('SKILL', {
            actor: 'Kai',
            team: ['Kai', 'Mira'],
            name: 'Barrel Crossfire',
            effect: 'damage',
            targets: ['All enemies'],
            verdict: 'clean',
            creative: true,
        }) +
            (activeEnemies(g.state).length ? tag('ATTACK', { attacker: 'Shield Brute', target: 'Kai', name: 'Swing' }) : ''),
    );
    // Verify neither Kai nor Mira got an extra player turn after the Team SKILL!
    if (g.state.combat) {
        assert.equal(g.state.combat.phase, 'defense', 'Both Kai and Mira consumed their turns in the freeform Team SKILL');
    }

    // 2. Freeform DEMAND SURRENDER: shouting "Surrender!" at full HP = TALK (0 attack); at <=25% HP = SURRENDER!
    const sr = chatSession();
    sr.ai(tag('ENCOUNTER', { enemies: ['Highwayman'] }));
    const hwHpFull = sr.state.combat.enemies[0].hp;
    sr.user('Drop your weapon and surrender now!');
    assert.equal(sr.state.combat.pending?.action, 'TALK', 'Healthy foe cannot be demanded yet -> non-attack TALK');
    sr.ai('The Highwayman laughs!\n' + tag('ATTACK', { attacker: 'Highwayman', target: 'Kai', name: 'Cut' }));
    assert.equal(sr.state.combat.enemies[0].hp, hwHpFull, 'Did not auto-attack when shouting Surrender');
    sr.user('Parry and riposte');
    sr.ai(tag('DEFEND', { results: [{ attacker: 'Highwayman', target: 'Kai', verdict: 'clean', move: 'parry' }] }));
    // Weaken Highwayman to 1 HP, then shout "Drop your weapon and surrender now!" in chat box
    sr.chat.at(-1).extra = { momentum_fixes: [{ op: 'hp', target: 'Highwayman', value: 1 }] };
    assert.equal(sr.state.combat.enemies[0].hp, 1);
    sr.user('Drop your weapon and surrender now!');
    assert.equal(sr.state.combat.pending?.action, 'SURRENDER', 'Weakened foe triggers DEMAND SURRENDER from chat box');
    sr.ai(tag('SURRENDER', { enemy: 'Highwayman', verdict: 'yields' }));
    assert.equal(sr.state.combat, null);
    assert.equal(sr.state.aftermath?.outcome, 'victory');

    // 3. 1,500-message ZERO-BUTTON freeform chat-box campaign simulation!
    const rng = makeRng(20261224);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const sim = chatSession({ forgiving: true, noGameOver: true, maxCompanions: 3 });
    let freeformItemsUsed = 0;
    let freeformQuickSkills = 0;
    let freeformStrongSkills = 0;
    let freeformTeamSkills = 0;
    let freeformShoots = 0;
    let freeformMoves = 0;

    sim.ai(
        tag('JOIN', { name: 'Mira', tier: 'seasoned' }) +
            tag('JOIN', { name: 'Garrick', tier: 'veteran' }) +
            tag('EQUIP', { item: 'Composite Bow', slot: 'ranged', atk: 3, target: 'Kai' }) +
            tag('EQUIP', { item: 'Longsword', slot: 'weapon', atk: 3, target: 'Kai' }) +
            tag('EQUIP', { item: ' Flintlock Pistol', slot: 'ranged', atk: 3, target: 'Mira' }) +
            tag('GIVE', { item: 'Healing Potion', heal: 12, qty: 15 }) +
            tag('GIVE', { item: 'Antidote Salts', heal: 5, cure: true, qty: 10 }),
    );

    while (sim.chat.length < 1500) {
        const s = sim.state;
        if (!s.combat) {
            // Story turn using only natural chat-box sentences
            if (s.party[0].hp < s.party[0].maxHp * 0.6 && s.inventory.some((i) => i.name === 'Healing Potion')) {
                sim.user('I drink a healing potion before moving deeper into the ruins.');
                sim.ai('You drink the potion and press onward.\n' + tag('ITEM', { item: 'Healing Potion', target: 'Kai' }));
                freeformItemsUsed++;
            } else {
                sim.user('We explore the next chamber of the sunken fortress.');
                const enemyPool = [
                    { name: ' Crypt Stalker', size: 'normal' },
                    { name: 'Bone Archer', pos: 'far' },
                    { name: 'Iron Sentinel', guarded: true },
                ];
                const count = 1 + Math.floor(rng() * 3);
                sim.ai(
                    'Foes emerge from the shadows!\n' +
                        tag('ENCOUNTER', { class: pick(['NORMAL BATTLE', 'MINI-BOSS', 'BOSS']), enemies: enemyPool.slice(0, count) }) +
                        tag('ENV', { objects: ['Fallen Pillar', 'Brazier'], factors: ['Wet flagstones'] }),
                );
            }
        } else if (s.combat.phase === 'player') {
            const actor = currentActor(s);
            const foes = activeEnemies(s);
            const foe = pick(foes);
            const partners = waitingMembers(s).filter((m) => m !== actor && m.momentum >= 25 && !(m.statuses?.SILENCED > 0));
            const pot = s.inventory.find((i) => !i.slot && i.qty > 0 && i.heal > 0);
            const roll = rng();

            if (pot && actor.hp <= actor.maxHp * 0.45 && roll < 0.45) {
                sim.user(`I uncork and drink a ${pot.name.toLowerCase()} to recover.`);
                assert.equal(sim.state.combat.pending?.action, 'ITEM');
                sim.ai(`${actor.name} drinks the potion.` + (waitingMembers(sim.state).length <= 1 ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Strike' }) : ''));
                freeformItemsUsed++;
            } else if (actor.momentum >= 100 && (actor.level ?? s.level) >= 3 && !(actor.statuses?.SILENCED > 0) && roll < 0.6) {
                sim.user('I unleash my ultimate limit break cataclysm on all the enemies!');
                assert.equal(sim.state.combat.pending?.action, 'SKILL');
                assert.equal(sim.state.combat.pending?.tier, 2);
                freeformStrongSkills++;
                const out = previewOutcome(sim.state);
                sim.ai(
                    tag('SKILL', { actor: actor.name, name: 'Cataclysm', effect: 'damage', targets: ['All enemies'], verdict: 'clean' }) +
                        (!out?.endsOnClean && waitingMembers(sim.state).length <= 1
                            ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Slash' })
                            : ''),
                );
            } else if (actor.momentum >= 50 && !(actor.statuses?.SILENCED > 0) && roll < 0.7) {
                sim.user('I channel my full strength into a massive whirlwind slash to hit all the enemies!');
                assert.equal(sim.state.combat.pending?.action, 'SKILL');
                assert.equal(sim.state.combat.pending?.tier, 1);
                freeformStrongSkills++;
                const out = previewOutcome(sim.state);
                sim.ai(
                    tag('SKILL', { actor: actor.name, name: 'Heavy Whirlwind', effect: 'damage', targets: ['All enemies'], verdict: 'clean' }) +
                        (!out?.endsOnClean && waitingMembers(sim.state).length <= 1
                            ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Slash' })
                            : ''),
                );
            } else if (actor.momentum >= 25 && !(actor.statuses?.SILENCED > 0) && partners.length >= 1 && roll < 0.2) {
                const partner = partners[0];
                sim.user(`${partner.name} and I combine our attacks to blast all the enemies together!`);
                assert.equal(sim.state.combat.pending?.action, 'SKILL');
                assert.ok(sim.state.combat.pending?.team?.length >= 2);
                freeformTeamSkills++;
                const out = previewOutcome(sim.state);
                const killsAll = Boolean(out?.endsOnClean);
                sim.ai(
                    tag('SKILL', { actor: actor.name, team: sim.state.combat.pending.team, name: 'Twin Tempest', effect: 'damage', targets: ['All enemies'], verdict: 'clean', creative: true }) +
                        (!killsAll && waitingMembers(sim.state).length <= sim.state.combat.pending.team.length
                            ? '\n' + foes.map((f) => tag('ATTACK', { attacker: f.name, target: actor.name, name: 'Counter' })).join('')
                            : ''),
                );
            } else if (actor.momentum >= 25 && !(actor.statuses?.SILENCED > 0) && roll < 0.38) {
                sim.user('I do a twirl and hit all the enemies');
                assert.equal(sim.state.combat.pending?.action, 'SKILL');
                assert.equal(sim.state.combat.pending?.tier, 0);
                freeformQuickSkills++;
                const out = previewOutcome(sim.state);
                sim.ai(
                    tag('SKILL', { actor: actor.name, name: 'Twirl Slash', effect: 'damage', targets: ['All enemies'], verdict: 'clean' }) +
                        (!out?.endsOnClean && waitingMembers(sim.state).length <= 1
                            ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Slash' })
                            : ''),
                );
            } else if (roll < 0.55) {
                sim.user('I raise my guard and brace myself for the incoming assault');
                assert.equal(sim.state.combat.pending?.action, 'DEFEND');
                sim.ai(
                    `${actor.name} braces in a tight defensive guard.` +
                        (waitingMembers(sim.state).length === 0
                            ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Heavy Strike' })
                            : ''),
                );
            } else if (actor.equipment?.ranged?.name && roll < 0.8) {
                const wantCover = (actor.pos ?? 'near') !== 'cover' && !(actor.statuses?.BOUND > 0);
                sim.user(
                    wantCover
                        ? `I duck behind the Fallen Pillar and shoot an arrow at ${foe.name}`
                        : `I aim and fire a shot at ${foe.name}`,
                );
                if (wantCover) freeformMoves++;
                assert.equal(sim.state.combat.pending?.action, 'SHOOT');
                freeformShoots++;
                const out = previewOutcome(sim.state);
                sim.ai(
                    tag('SHOOT', { actor: actor.name, target: foe.name, verdict: 'hit' }) +
                        (!(out?.endsFight && out.killsOn.includes('hit')) && waitingMembers(sim.state).length <= 1
                            ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Bolt' })
                            : ''),
                );
            } else {
                sim.user(`I lunge forward and slash ${foe.name} across the ribs`);
                assert.equal(sim.state.combat.pending?.action, 'FIGHT');
                const out = previewOutcome(sim.state);
                sim.ai(
                    tag('FIGHT', { actor: actor.name, target: foe.name, verdict: 'hit' }) +
                        (!(out?.endsFight && out.killsOn.includes('hit')) && waitingMembers(sim.state).length <= 1
                            ? '\n' + tag('ATTACK', { attacker: foe.name, target: actor.name, name: 'Claw' })
                            : ''),
                );
            }
        } else if (s.combat.phase === 'defense') {
            sim.user(pick([
                'I duck behind the pillar and deflect the follow-up!',
                'I sidestep across the wet flagstones and trip their lead foot!',
                'I brace my blade at an angle to turn the blow aside!',
                'I vault over the low sweep and kick embers back!',
            ]));
            const res = s.combat.attacks.flatMap((a) =>
                a.hits.map((h) => ({
                    attacker: a.attacker,
                    target: h.name,
                    verdict: pick(['glancing', 'clean', 'counter']),
                    move: `def-${sim.chat.length % 5}`,
                    varied: true,
                })),
            );
            sim.ai(tag('DEFEND', { results: res }));
        } else {
            sim.user('I hold steady and watch their next move.');
            const foe = activeEnemies(s)[0];
            sim.ai(foe ? tag('ATTACK', { attacker: foe.name, target: 'Kai', name: 'Rush' }) : 'Quiet.');
        }

        const promptNow = sim.prompt();
        assert.doesNotMatch(promptNow, /\b(?:NaN|undefined)\b/);
        if (!sim.state.combat && !sim.state.gameOver) {
            assert.ok(snapshotState(sim.state));
        }
    }

    assert.ok(sim.chat.length >= 1500);
    assert.deepEqual(sim.state, replayChat(sim.chat, sim.opts).state, 'Cached vs uncached replay parity across 1,500 freeform messages');
    assert.ok(freeformItemsUsed >= 10, `Expected 10+ freeform items used, got ${freeformItemsUsed}`);
    assert.ok(freeformQuickSkills >= 15, `Expected 15+ freeform Quick skills, got ${freeformQuickSkills}`);
    assert.ok(freeformStrongSkills >= 10, `Expected 10+ freeform Strong skills, got ${freeformStrongSkills}`);
    assert.ok(freeformTeamSkills >= 5, `Expected 5+ freeform Team SKILLs, got ${freeformTeamSkills}`);
    assert.ok(freeformShoots >= 15, `Expected 15+ freeform SHOOTs, got ${freeformShoots}`);
    assert.ok(freeformMoves >= 5, `Expected 5+ freeform 0-turn cover moves, got ${freeformMoves}`);
});

test('Chat-box only targeting without HUD: short suffixes, multi-target subsets, ordinals, positions/roles, statuses/wounds/rank, ally cues, and AI prose context', () => {
    // 1. Short-suffix matching ("Goblin B" -> "Goblin Scout B"), indefinite-article guard ("a goblin"), and multi-target subset sweeps
    const g1 = chatSession();
    g1.ai(
        tag('EQUIP', { item: 'Iron Longsword', slot: 'weapon', atk: 3, target: 'Kai' }) +
            tag('EQUIP', { item: 'Ash Shortbow', slot: 'ranged', atk: 3, target: 'Kai' }) +
            tag('ENCOUNTER', {
                enemies: [
                    { name: 'Goblin Scout A', level: 4, size: 'strong' },
                    { name: 'Goblin Scout B', level: 4, size: 'strong' },
                    { name: 'Orc Warlord', level: 7, size: 'strong' },
                ],
            }) +
            tag('ENV', { objects: ['Stone Crate'] }),
    );
    g1.chat.push({
        is_user: false,
        mes: 'Battle!',
        extra: {
            momentum_fixes: [
                { op: 'momentum', target: 'Kai', value: 100 },
                { op: 'maxhp', target: 'Goblin Scout A', value: 80 },
                { op: 'hp', target: 'Goblin Scout A', value: 80 },
                { op: 'maxhp', target: 'Goblin Scout B', value: 80 },
                { op: 'hp', target: 'Goblin Scout B', value: 80 },
                { op: 'maxhp', target: 'Orc Warlord', value: 150 },
                { op: 'hp', target: 'Orc Warlord', value: 150 },
            ],
        },
    });

    // "Goblin B" deterministically locks onto "Goblin Scout B" (even if cheap AI omits target or writes Goblin Scout A!)
    g1.user('I lunge in and slash Goblin B across the chest');
    assert.equal(g1.state.combat.pending?.action, 'FIGHT');
    assert.equal(g1.state.combat.pending?.target, 'Goblin Scout B');
    const gobABefore = g1.state.combat.enemies[0].hp;
    const gobBBefore = g1.state.combat.enemies[1].hp;
    g1.ai(
        tag('FIGHT', { actor: 'Kai', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Orc Warlord', target: 'Kai', name: 'Smash' }),
    );
    assert.equal(g1.state.combat.enemies[0].hp, gobABefore, 'Goblin Scout A untouched');
    assert.ok(g1.state.combat.enemies[1].hp < gobBBefore, 'Goblin Scout B took the hit even when AI omitted target');
    g1.user('I sidestep the warlord');
    g1.ai(tag('DEFEND', { results: [{ attacker: 'Orc Warlord', target: 'Kai', verdict: 'clean', move: 'sidestep' }] }));

    // Indefinite article "a goblin" must NOT falsely hard-lock onto "Goblin Scout A"
    g1.user('I hurl a fireball at a goblin');
    assert.equal(g1.state.combat.pending?.action, 'SKILL');
    assert.equal(g1.state.combat.pending?.targetFlexible, true, '"a goblin" stays flexible instead of matching suffix A');
    g1.ai(
        tag('SKILL', { actor: 'Kai', name: 'Fireball', effect: 'damage', targets: ['Goblin Scout B'], verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Orc Warlord', target: 'Kai', name: 'Chop' }),
    );
    assert.equal(g1.state.combat.enemies[0].hp, gobABefore, 'Goblin Scout A still untouched');
    g1.user('I duck under the chop');
    g1.ai(tag('DEFEND', { results: [{ attacker: 'Orc Warlord', target: 'Kai', verdict: 'clean', move: 'duck' }] }));

    // Multi-target subset: "I sweep my blade across Goblin A and Goblin B" hits ONLY the two goblins (leaving Orc Warlord untouched!)
    const warlordHpBefore = g1.state.combat.enemies[2].hp;
    const gobABeforeSweep = g1.state.combat.enemies[0].hp;
    const gobBBeforeSweep = g1.state.combat.enemies[1].hp;
    g1.user('I sweep my blade across Goblin A and Goblin B');
    assert.equal(g1.state.combat.pending?.action, 'SKILL');
    assert.deepEqual(g1.state.combat.pending?.multiTargets, ['Goblin Scout A', 'Goblin Scout B']);
    assert.match(g1.prompt(), /Targets fixed to Goblin Scout A & Goblin Scout B/);
    g1.ai(
        tag('SKILL', {
            actor: 'Kai',
            name: 'Twin Goblin Sweep',
            effect: 'damage',
            targets: ['Goblin Scout A', 'Goblin Scout B'],
            verdict: 'clean',
        }) + tag('ATTACK', { attacker: 'Orc Warlord', target: 'Kai', name: 'Roar' }),
    );
    assert.ok(g1.state.combat.enemies[0].hp < gobABeforeSweep, 'Goblin Scout A hit by subset sweep');
    assert.ok(g1.state.combat.enemies[1].hp < gobBBeforeSweep, 'Goblin Scout B hit by subset sweep');
    assert.equal(g1.state.combat.enemies[2].hp, warlordHpBefore, 'Orc Warlord untouched by Goblin A & B subset sweep');
    g1.user('I roll clear');
    g1.ai(tag('DEFEND', { results: [{ attacker: 'Orc Warlord', target: 'Kai', verdict: 'clean', move: 'roll' }] }));

    // Group-noun subset ("both of the goblins") & rank cue ("their leader")
    const gobABeforeGroup = g1.state.combat.enemies[0].hp;
    const gobBBeforeGroup = g1.state.combat.enemies[1].hp;
    g1.user('I blast both of the goblins with a wave of flame');
    assert.equal(g1.state.combat.pending?.action, 'SKILL');
    assert.deepEqual(g1.state.combat.pending?.multiTargets, ['Goblin Scout A', 'Goblin Scout B']);
    g1.ai(
        tag('SKILL', { actor: 'Kai', name: 'Flame Wave', effect: 'damage', verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Orc Warlord', target: 'Kai', name: 'Cleave' }),
    );
    assert.ok(g1.state.combat.enemies[0].hp < gobABeforeGroup && g1.state.combat.enemies[1].hp < gobBBeforeGroup);
    assert.equal(g1.state.combat.enemies[2].hp, warlordHpBefore, 'Orc Warlord still untouched by "both of the goblins"');
    g1.user('I parry and pivot');
    g1.ai(tag('DEFEND', { results: [{ attacker: 'Orc Warlord', target: 'Kai', verdict: 'clean', move: 'parry' }] }));

    // "their leader" resolves to LV 4 Orc Warlord even though "leader" is not in its HUD name!
    g1.user('I charge straight at their leader and slash him');
    assert.equal(g1.state.combat.pending?.action, 'FIGHT');
    assert.equal(g1.state.combat.pending?.target, 'Orc Warlord');

    // 2. Ordinals ("the second bandit"), positional/role cues ("the archer in the back", self-cover + "one hiding behind cover"), and status/wound/armor cues
    const g2 = chatSession();
    g2.ai(
        tag('EQUIP', { item: 'War Mace', slot: 'weapon', atk: 3, target: 'Kai' }) +
            tag('EQUIP', { item: 'Hunting Bow', slot: 'ranged', atk: 3, target: 'Kai' }) +
            tag('ENCOUNTER', {
                enemies: [
                    { name: 'Dire Wolf' },
                    { name: 'Bandit Bruiser', guarded: true },
                    { name: 'Bandit Cutthroat' },
                    { name: 'Crossbow Marksman', pos: 'far' },
                ],
            }) +
            tag('ENV', { objects: ['Overturned Cart'] }) +
            tag('POS', { target: 'Bandit Cutthroat', pos: 'cover' }) +
            tag('STATUS', { target: 'Dire Wolf', status: 'CHILLED', turns: 2 }),
    );
    g2.chat.push({
        is_user: false,
        mes: 'Setup!',
        extra: {
            momentum_fixes: [
                { op: 'momentum', target: 'Kai', value: 100 },
                { op: 'hp', target: 'Bandit Cutthroat', value: 4 },
            ],
        },
    });

    // Noun-filtered ordinal: "the second bandit" skips Dire Wolf and Bandit Bruiser (#1 bandit) -> hits Bandit Cutthroat (#2 bandit)!
    g2.user('I shoot an arrow at the second bandit');
    assert.equal(g2.state.combat.pending?.action, 'SHOOT');
    assert.equal(g2.state.combat.pending?.target, 'Bandit Cutthroat');

    // Self-cover + enemy-in-cover: "I duck behind the cart and shoot the one hiding behind cover"
    g2.chat.pop();
    g2.user('I duck behind the Overturned Cart and shoot the one hiding behind cover');
    assert.equal(g2.state.party[0].pos, 'cover', 'Kai moved into COVER first');
    assert.equal(g2.state.combat.pending?.action, 'SHOOT');
    assert.equal(g2.state.combat.pending?.target, 'Bandit Cutthroat', 'Enemy in COVER targeted cleanly');

    // Role + backline cue: "I hurl a fireball at the archer in the back" -> "Crossbow Marksman"
    g2.chat.pop();
    g2.user('I hurl a fireball at the archer in the back');
    assert.equal(g2.state.combat.pending?.action, 'SKILL');
    assert.equal(g2.state.combat.pending?.target, 'Crossbow Marksman');
    assert.equal(g2.state.combat.pending?.targetFlexible, undefined);

    // Active status cue: "I shatter the frozen one with my mace" -> CHILLED Dire Wolf
    g2.chat.pop();
    g2.user('I cast a heavy blow to shatter the frozen one with my mace');
    assert.equal(g2.state.combat.pending?.target, 'Dire Wolf');

    // Armored / guarded cue: "I slash the guarded one" -> GUARDED Bandit Bruiser
    g2.chat.pop();
    g2.user('I slash the guarded one');
    assert.equal(g2.state.combat.pending?.target, 'Bandit Bruiser');

    // Wounded cue: "I finish off the wounded one" -> 4 HP Bandit Cutthroat
    g2.chat.pop();
    g2.user('I shoot the wounded one');
    assert.equal(g2.state.combat.pending?.target, 'Bandit Cutthroat');

    // 3. Ally condition & partial-name targeting for freeform ITEM and support SKILL
    const g3 = chatSession({ forgiving: true });
    g3.ai(
        tag('JOIN', { name: 'Sister Elara', level: 2 }) +
            tag('JOIN', { name: 'Captain Garrick', level: 2 }) +
            tag('GIVE', { item: 'Healing Potion', heal: 12, qty: 2 }) +
            tag('GIVE', { item: 'Antidote Vial', cure: true, qty: 1 }) +
            tag('ENCOUNTER', { enemies: ['Venom Wyrm'] }) +
            tag('STATUS', { target: 'Captain Garrick', status: 'POISONED', turns: 2 }),
    );
    g3.chat.push({
        is_user: false,
        mes: 'Setup allies!',
        extra: {
            momentum_fixes: [
                { op: 'hp', target: 'Sister Elara', value: 0 },
                { op: 'hp', target: 'Captain Garrick', value: 10 },
                { op: 'momentum', target: 'Kai', value: 50 },
                { op: 'momentum', target: 'Captain Garrick', value: 50 },
            ],
        },
    });
    assert.equal(g3.state.party[1].downed, true);

    // Kai: "I toss a healing potion to our downed companion" -> revives Sister Elara!
    g3.user('I toss a healing potion to our downed companion');
    assert.equal(g3.state.combat.pending?.action, 'ITEM');
    assert.equal(g3.state.combat.pending?.target, 'Sister Elara');
    g3.ai('Kai slides the uncorked vial to Sister Elara, pulling her back from the brink.');
    assert.equal(g3.state.party[1].downed, false);
    assert.ok(g3.state.party[1].hp > 0);

    // Sister Elara's turn: "I use the antidote on whoever is poisoned" -> cures Captain Garrick!
    assert.equal(currentActor(g3.state)?.name, 'Sister Elara');
    g3.user('I use the antidote on whoever is poisoned');
    assert.equal(g3.state.combat.pending?.action, 'ITEM');
    assert.equal(g3.state.combat.pending?.target, 'Captain Garrick');
    g3.ai('Elara presses the antidote into Garrick\'s palm.');
    assert.equal(g3.state.party[2].statuses.POISONED, undefined, 'Garrick cured of POISONED');

    // Captain Garrick's turn: "I heal Elara" matches multi-word "Sister Elara" by unique first/last name!
    assert.equal(currentActor(g3.state)?.name, 'Captain Garrick');
    const elaraHpBefore = g3.state.party[1].hp;
    g3.user('I cast a healing prayer on Elara');
    assert.equal(g3.state.combat.pending?.action, 'SKILL');
    assert.equal(g3.state.combat.pending?.target, 'Sister Elara');
    g3.ai(
        tag('SKILL', { actor: 'Captain Garrick', name: 'Healing Prayer', effect: 'heal', targets: ['Sister Elara'], verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Venom Wyrm', target: 'Kai', name: 'Bite' }),
    );
    assert.ok(g3.state.party[1].hp > elaraHpBefore, 'Sister Elara healed via shorthand name "Elara"');

    // 4. Pure story-prose AI target resolution (targetFlexible: true) across SKILL, multi-target prose SKILL, FIGHT, and forgiving tagless prose!
    const g4 = chatSession({ forgiving: true });
    g4.ai(
        tag('EQUIP', { item: 'Ash Bow', slot: 'ranged', atk: 3, target: 'Kai' }) +
            tag('ENCOUNTER', {
                enemies: [
                    { name: 'Bandit 1', level: 5, size: 'strong' },
                    { name: 'Bandit 2', level: 5, size: 'strong' },
                    { name: 'Bandit 3', level: 5, size: 'strong' },
                ],
            }),
    );
    g4.chat.push({
        is_user: false,
        mes: 'Bandit 1 hefts a rusted axe, Bandit 2 bears a jagged cheek scar and holds a torch, and Bandit 3 grins with twin daggers.',
        extra: {
            momentum_fixes: [
                { op: 'momentum', target: 'Kai', value: 100 },
                { op: 'maxhp', target: 'Bandit 1', value: 80 },
                { op: 'hp', target: 'Bandit 1', value: 80 },
                { op: 'maxhp', target: 'Bandit 2', value: 80 },
                { op: 'hp', target: 'Bandit 2', value: 80 },
                { op: 'maxhp', target: 'Bandit 3', value: 80 },
                { op: 'hp', target: 'Bandit 3', value: 80 },
            ],
        },
    });
    const b1Max = g4.state.combat.enemies[0].maxHp;
    const b2Max = g4.state.combat.enemies[1].maxHp;
    const b3Max = g4.state.combat.enemies[2].maxHp;

    // Pure prose SKILL: player describes "the scar-faced thug holding the torch" -> AI resolves "Bandit 2"!
    g4.user('I hurl a frost lance straight at the scar-faced thug holding the torch!');
    assert.equal(g4.state.combat.pending?.action, 'SKILL');
    assert.equal(g4.state.combat.pending?.targetFlexible, true);
    assert.equal(previewOutcome(g4.state), null, 'No premature kill preview on Bandit 1 while target is flexible');
    assert.match(g4.prompt(), /Resolve target from player's prose.*\[Bandit 1, Bandit 2, Bandit 3\]/);
    g4.ai(
        tag('SKILL', { actor: 'Kai', name: 'Frost Lance', effect: 'damage', targets: ['Bandit 2'], verdict: 'clean' }) +
            tag('ATTACK', { attacker: 'Bandit 1', target: 'Kai', name: 'Axe Swing' }),
    );
    assert.equal(g4.state.combat.enemies[0].hp, b1Max, 'Bandit 1 took 0 damage (was NOT falsely locked to foes[0])');
    assert.ok(g4.state.combat.enemies[1].hp < b2Max, 'Bandit 2 (the torch bearer) took full frost lance damage');
    assert.equal(g4.state.combat.enemies[2].hp, b3Max, 'Bandit 3 took 0 damage');
    g4.user('I weave past the axe');
    g4.ai(tag('DEFEND', { results: [{ attacker: 'Bandit 1', target: 'Kai', verdict: 'clean', move: 'weave' }] }));

    // Pure prose multi-target subset SKILL: AI resolves ["Bandit 2", "Bandit 3"], leaving Bandit 1 untouched!
    const b2BeforeChain = g4.state.combat.enemies[1].hp;
    g4.user('I arc chain lightning between the torch bearer and the grinning kid with the daggers!');
    assert.equal(g4.state.combat.pending?.action, 'SKILL');
    assert.equal(g4.state.combat.pending?.targetFlexible, true);
    g4.ai(
        tag('SKILL', {
            actor: 'Kai',
            name: 'Chain Lightning',
            effect: 'damage',
            targets: ['Bandit 2', 'Bandit 3'],
            verdict: 'clean',
        }) + tag('ATTACK', { attacker: 'Bandit 1', target: 'Kai', name: 'Chop' }),
    );
    assert.equal(g4.state.combat.enemies[0].hp, b1Max, 'Bandit 1 untouched by 2-target prose Chain Lightning');
    assert.ok(g4.state.combat.enemies[1].hp < b2BeforeChain, 'Bandit 2 damaged by Chain Lightning');
    assert.ok(g4.state.combat.enemies[2].hp < b3Max, 'Bandit 3 damaged by Chain Lightning');
    g4.user('I deflect the chop');
    g4.ai(tag('DEFEND', { results: [{ attacker: 'Bandit 1', target: 'Kai', verdict: 'clean', move: 'deflect' }] }));

    // Pure prose SHOOT: player describes "the grinning kid with the daggers" -> AI emits target: "Bandit 3"!
    const b3BeforeShot = g4.state.combat.enemies[2].hp;
    g4.user('I put an arrow into the grinning kid with the daggers');
    assert.equal(g4.state.combat.pending?.action, 'SHOOT');
    assert.match(g4.prompt(), /Set "target" to the matching foe from \[Bandit 1, Bandit 2, Bandit 3\]/);
    g4.ai(
        tag('SHOOT', { actor: 'Kai', target: 'Bandit 3', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Bandit 1', target: 'Kai', name: 'Lunge' }),
    );
    assert.equal(g4.state.combat.enemies[0].hp, b1Max, 'Bandit 1 still at max HP');
    assert.ok(g4.state.combat.enemies[2].hp < b3BeforeShot, 'Bandit 3 took the arrow');
    g4.user('I step aside');
    g4.ai(tag('DEFEND', { results: [{ attacker: 'Bandit 1', target: 'Kai', verdict: 'clean', move: 'step aside' }] }));

    // Forgiving tagless recovery on flexible prose target: 7B model forgets RPG_SKILL & RPG_ATTACK and only mentions Bandit 3 in prose!
    const b3BeforeTagless = g4.state.combat.enemies[2].hp;
    g4.user('I hurl an arcane bolt straight at the dagger kid!');
    assert.equal(g4.state.combat.pending?.action, 'SKILL');
    assert.equal(g4.state.combat.pending?.targetFlexible, true);
    g4.ai('Your arcane bolt slams into Bandit 3\'s shoulder, spinning him backward as the bandits regroup!');
    assert.equal(g4.state.combat.enemies[0].hp, b1Max, 'Bandit 1 still untouched');
    assert.ok(g4.state.combat.enemies[2].hp < b3BeforeTagless, 'Forgiving tagless prose recovery resolved Bandit 3 from AI narration');
});


test('Chat-box obscure targeting: exclusions, negations, wrong actor, friendly fire, enemy heals, pronouns, item+attack, missing targets', () => {
    const setup = (momentum = 0) => {
        const g = chatSession({ forgiving: true });
        g.ai(
            tag('JOIN', { name: 'Mira', level: 1 }) +
                tag('GIVE', { item: 'Healing Potion', heal: 10, qty: 2 }) +
                tag('ENCOUNTER', {
                    ambush: false,
                    enemies: [
                        { name: 'Goblin Archer', maxhp: 80, hp: 80 },
                        { name: 'Dire Wolf', maxhp: 80, hp: 80 },
                        { name: 'Goblin Warlord', maxhp: 150, hp: 150 },
                    ],
                }),
        );
        if (momentum) {
            g.chat.push({
                is_user: false,
                mes: 'Battle!',
                extra: { momentum_fixes: [{ op: 'momentum', target: 'Kai', value: momentum }] },
            });
        }
        return g;
    };
    const pending = (g) => g.state.combat.pending;
    const texts = (ev) => ev.map((e) => e.text ?? '').join(' | ');

    // Exclusion: "everyone except X" hits the others, never X
    let g = setup(60);
    g.user('I attack everyone except the warlord');
    let p = pending(g);
    assert.equal(p.action, 'SKILL');
    assert.deepEqual([...p.multiTargets].sort(), ['Dire Wolf', 'Goblin Archer']);
    g = setup(60);
    g.user('I spin and hit all enemies but the archer');
    p = pending(g);
    assert.equal(p.action, 'SKILL');
    assert.ok(!p.multiTargets.includes('Goblin Archer'));
    assert.notEqual(p.target, 'All enemies');
    g = setup(0);
    g.user('I attack everyone except the warlord');
    assert.notEqual(pending(g).target, 'Goblin Warlord');

    // Negation: the negated foe is not the target, and two names do not become a multi-target skill
    g = setup(60);
    g.user("I don't hit the archer, I slash the wolf");
    p = pending(g);
    assert.equal(p.action, 'FIGHT');
    assert.equal(p.target, 'Dire Wolf');
    g = setup(0);
    g.user('I slash the wolf, not the archer');
    assert.equal(pending(g).target, 'Dire Wolf');

    // Wrong actor named on someone else's turn
    g = setup();
    let ev = g.user('Mira shoots the archer');
    assert.equal(pending(g).invalid, true);
    assert.match(texts(ev), /It's Kai's turn/);

    // Friendly fire and enemy heals are rejected with a clear reason
    g = setup(60);
    ev = g.user('I punch Mira');
    assert.equal(pending(g).invalid, true);
    assert.match(texts(ev), /ally/);
    g = setup(60);
    ev = g.user('I heal the warlord');
    assert.equal(pending(g).invalid, true);
    assert.match(texts(ev), /enemy/);

    // Item + attack in the same message: item resolves, player is told the attack is dropped
    g = setup();
    ev = g.user('I drink the potion then slash the archer');
    assert.equal(pending(g).action, 'ITEM');
    assert.match(texts(ev), /One action per turn/);

    // Missing / defeated targets explain the fallback
    g = setup();
    ev = g.user('I attack the third goblin');
    assert.match(texts(ev), /No active foe matches/);

    // Pronoun resolves to the actor's last target (recorded when Kai's FIGHT resolves)
    g = setup();
    g.user('I slash the Dire Wolf');
    g.ai(tag('FIGHT', { target: 'Dire Wolf', verdict: 'hit' }));
    const s = g.state;
    assert.equal(s.combat.lastTargets.Kai, 'Dire Wolf');
    const mira = s.party.find((m) => m.name === 'Mira');
    s.combat.lastTargets.Mira = 'Goblin Warlord';
    assert.equal(inferFreeformCommand(s, mira, 'I hit him again').target, 'Goblin Warlord');
    assert.notEqual(inferFreeformCommand(s, mira, 'I heal him').target, 'Goblin Warlord');
});

test('Melee from own COVER deals reduced damage (×0.8) and moves the attacker to NEAR', () => {
    const run = (pos, mes, equip = '') => {
        const chat = [
            {
                is_user: false,
                mes:
                    tag('ENCOUNTER', { ambush: false, enemies: [{ name: 'Ogre', maxhp: 300, hp: 300 }] }) +
                    tag('ENV', { objects: ['stone pillar'] }) +
                    equip +
                    (pos === 'cover' ? tag('POS', { target: 'Kai', pos: 'cover' }) : ''),
            },
            { is_user: true, mes },
            { is_user: false, mes: tag(/shoot/i.test(mes) ? 'SHOOT' : 'FIGHT', { target: 'Ogre', verdict: 'hit' }) },
        ];
        const r = replayChat(chat, { pcName: 'Kai' });
        return { dealt: 300 - r.state.combat.enemies[0].hp, pos: r.state.party[0].pos, events: r.events.get(2) ?? [] };
    };
    const near = run('near', 'I slash the ogre');
    const cover = run('cover', 'I slash the ogre');
    assert.ok(cover.dealt < near.dealt, `cover melee ${cover.dealt} should be < near melee ${near.dealt}`);
    assert.equal(cover.pos, 'near');
    assert.ok(cover.events.some((e) => /breaking COVER ×0\.8/.test(e.detail ?? '')));
    assert.ok(!near.events.some((e) => /breaking COVER/.test(e.detail ?? '')));
});

test('TALK/ACT & Resolve system: Check, solo & Team TALK/ACT, class caps, repeat decay, statuses, forgiving fallback, and 0-damage non-violent victory', () => {
    // 1. Command syntax aliases: [TALK/ACT], [ACT], [TALK], [TEAM TALK/ACT], [TEAM ACT]
    assert.equal(command('[TALK/ACT → Bandit] Calm down!')?.action, 'TALK');
    assert.equal(command('[TALK/ACT → Bandit] Calm down!')?.isActCommand, true);
    assert.equal(command('[ACT → Bandit] Check')?.action, 'TALK');
    assert.deepEqual(command('[TEAM TALK/ACT (Kai + Mira) → Warlord] Appeal together')?.team, ['Kai', 'Mira']);
    assert.deepEqual(command('[TEAM ACT → Warlord] Bow in unison')?.team, ['*']);

    // 2. Full 0-damage non-violent victory using ONLY the chat box (no HUD buttons) + Team TALK/ACT turn consumption
    const g = chatSession({ forgiving: true });
    g.ai(
        tag('JOIN', { name: 'Mira', level: 1 }) +
            tag('ENCOUNTER', {
                ambush: false,
                enemies: [{ name: ' Stray Knight ', maxhp: 120, hp: 120 }],
            }),
    );
    const fullHp = g.state.combat.enemies[0].hp;

    // Kai checks the knight via chat box -> 0 damage, +5 Momentum, 0% Resolve
    let ev = g.user('I check the Stray Knight and study his stance');
    assert.equal(g.state.combat.pending?.action, 'TALK');
    assert.equal(g.state.combat.pending?.target, 'Stray Knight');
    ev = g.ai(
        'The Stray Knight grips a notched family sword, fighting only out of desperation.\n' +
            tag('TALK', { actor: 'Kai', target: 'Stray Knight', act: 'Check stance', verdict: 'check' }),
    );
    assert.equal(g.state.combat.enemies[0].hp, fullHp);
    assert.equal(g.state.combat.enemies[0].resolve, 0);
    assert.equal(g.state.party[0].momentum, 5, 'Check awards +5 Momentum');
    assert.equal(currentActor(g.state)?.name, 'Mira');

    // Mira makes a meaningful appeal -> inflicts HESITANT, skipping Stray Knight's Round 1 attack and advancing to Round 2!
    g.user('I lower my weapon and reason with the Stray Knight');
    assert.equal(g.state.combat.pending?.action, 'TALK');
    g.ai(
        tag('TALK', { actor: 'Mira', target: 'Stray Knight', act: 'Reason calmly', verdict: 'meaningful' }) +
            tag('STATUS', { target: 'Stray Knight', status: 'FLUSTERED', turns: 2 }) +
            tag('ATTACK', { attacker: 'Stray Knight', target: 'Kai', name: 'Hesitant Pommel Tap' }),
    );
    const resAfterR1 = g.state.combat.enemies[0].resolve;
    assert.ok(resAfterR1 >= 20 && resAfterR1 <= 40, `Expected 20-40% Resolve, got ${resAfterR1}`);
    assert.equal(g.state.party[1].momentum, 15, 'Meaningful TALK/ACT awards +15 Momentum');
    assert.equal(g.state.combat.round, 2, 'HESITANT skipped Stray Knight attack and advanced straight to Round 2');
    assert.equal(g.state.combat.phase, 'player');

    // Round 2: Kai + Mira combine a freeform Team TALK/ACT! Both spend their turn (0 Momentum cost), FLUSTERED x1.5 + Team x1.2 pushes Resolve to 100%
    g.user('Mira and I kneel and offer our rations to comfort the Stray Knight together');
    assert.equal(g.state.combat.pending?.action, 'TALK');
    assert.deepEqual(g.state.combat.pending?.team, ['Kai', 'Mira'], 'Freeform Team TALK/ACT detected');
    const teamPrompt = g.prompt();
    assert.match(teamPrompt, /TEAM TALK\/ACT/);
    assert.doesNotMatch(teamPrompt, /MERCY|UNDERTALE|VOHD_|RPG_SKILL/i);
    ev = g.ai(
        'Both Kai and Mira kneel in unison, holding out warm rations.\n' +
            tag('TALK', {
                actor: 'Kai',
                team: ['Kai', 'Mira'],
                target: 'Stray Knight',
                act: 'Offer rations together',
                verdict: 'breakthrough',
            }) +
            tag('ATTACK', { attacker: 'Stray Knight', target: 'Kai', name: 'Trembling Feint' }),
    );
    assert.equal(g.state.combat.enemies[0].resolve, 100, 'Breakthrough + Team + FLUSTERED reached 100% Resolve');
    assert.ok(ev.some((e) => /resolve broke \(100%\) — DEMAND SURRENDER unlocked/.test(e.text ?? '')));
    assert.equal(g.state.combat.enemies[0].statuses.HESITANT, undefined, 'Stray Knight cannot become HESITANT two rounds in a row');
    assert.equal(g.state.combat.phase, 'defense', 'Stray Knight still attacks on Round 2 instead of chain-hesitating');
    g.user('Step back and deflect the trembling feint cleanly');
    g.ai(tag('DEFEND', { results: [{ attacker: 'Stray Knight', target: 'Kai', verdict: 'clean', move: 'deflect' }] }));
    assert.equal(g.state.combat.round, 3);
    assert.equal(g.state.combat.phase, 'player');
    assert.equal(g.state.combat.enemies[0].hp, fullHp, 'Enemy is still at 100% full HP');

    // Now peacefully demand surrender at 100% HP via pure chat box!
    g.user('Drop your sword and surrender now — you do not need to fight!');
    assert.equal(g.state.combat.pending?.action, 'SURRENDER', '100% Resolve unlocks chat-box DEMAND SURRENDER at full HP');
    assert.match(g.prompt(), /Resolve reached 100%/);
    g.ai(tag('SURRENDER', { enemy: 'Stray Knight', verdict: 'yields' }));
    assert.equal(g.state.combat, null, 'Battle ended peacefully');
    assert.equal(g.state.aftermath?.outcome, 'victory');
    assert.equal(g.state.aftermath?.recap?.dealt, 0, 'Zero damage dealt in peaceful victory');
    assert.deepEqual(g.state.aftermath?.recap?.yielded, ['Stray Knight']);

    // 3. BOSS caps, Team cap doubling, ENRAGED minor immunity, INSPIRED consumption, repeat decay, hostile drain, and CLIMAX lock
    const bossChat = [];
    const runBoss = () => replayChat(bossChat, { pcName: 'Kai' });
    bossChat.push({
        is_user: false,
        mes:
            tag('JOIN', { name: 'Mira', level: 3 }) +
            tag('ENCOUNTER', {
                class: 'BOSS',
                ambush: false,
                enemies: [{ name: 'Iron Warden', maxhp: 200, hp: 200 }],
            }),
    });
    // Solo breakthrough on BOSS is capped at 15%
    bossChat.push({ is_user: true, mes: '[TALK/ACT → Iron Warden] Appeal to his oath' });
    bossChat.push({
        is_user: false,
        mes: tag('TALK', { actor: 'Kai', target: 'Iron Warden', act: 'Appeal to oath', verdict: 'breakthrough' }),
    });
    assert.equal(runBoss().state.combat.enemies[0].resolve, 15, 'Solo BOSS breakthrough capped at 15%');

    // Repeating exact same appeal on Mira's turn is halved (15 * 0.5) and boosted x1.25 by Kai's HESITANT (7.5 * 1.25 -> +9% = 24%)
    bossChat.push({ is_user: true, mes: '[TALK/ACT → Iron Warden] Appeal to his oath' });
    bossChat.push({
        is_user: false,
        mes:
            tag('TALK', { actor: 'Mira', target: 'Iron Warden', act: 'Appeal to oath', verdict: 'breakthrough' }) +
            tag('ATTACK', { attacker: 'Iron Warden', target: 'Kai', name: 'Halberd Sweep' }),
    });
    assert.equal(runBoss().state.combat.enemies[0].resolve, 24, 'Repeated BOSS appeal decayed x0.5 and boosted x1.25 by HESITANT (15 -> +9 = 24)');
    bossChat.push({ is_user: true, mes: 'Parry' });
    bossChat.push({
        is_user: false,
        mes: tag('DEFEND', { results: [{ attacker: 'Iron Warden', target: 'Kai', verdict: 'clean', move: 'parry' }] }),
    });

    // Round 2: 2-person Team TALK/ACT on BOSS doubles breakthrough cap from 15% to 30% (24 + 30 = 54%)
    bossChat.push({ is_user: true, mes: '[TEAM TALK/ACT (Kai + Mira) → Iron Warden] Show the royal seal together' });
    bossChat.push({
        is_user: false,
        mes:
            tag('ACT', {
                actor: 'Kai',
                team: ['Kai', 'Mira'],
                target: 'Iron Warden',
                act: 'Show royal seal',
                verdict: 'breakthrough',
            }) + tag('ATTACK', { attacker: 'Iron Warden', target: 'Kai', name: 'Pommel Check' }),
    });
    assert.equal(runBoss().state.combat.enemies[0].resolve, 54, '2-member Team TALK/ACT doubled BOSS cap to +30%');
    bossChat.push({ is_user: true, mes: 'Duck' });
    bossChat.push({
        is_user: false,
        mes:
            tag('DEFEND', { results: [{ attacker: 'Iron Warden', target: 'Kai', verdict: 'clean', move: 'duck' }] }) +
            tag('STATUS', { target: 'Iron Warden', status: 'ENRAGED', turns: 2 }) +
            tag('STATUS', { target: 'Mira', status: 'INSPIRED', turns: 2 }),
    });

    // ENRAGED ignores minor appeals (+0%), while hostile drains Resolve
    bossChat.push({ is_user: true, mes: '[TALK/ACT → Iron Warden] Weak small talk' });
    bossChat.push({
        is_user: false,
        mes: tag('TALK', { actor: 'Kai', target: 'Iron Warden', act: 'Small talk', verdict: 'minor' }),
    });
    assert.equal(runBoss().state.combat.enemies[0].resolve, 54, 'ENRAGED ignored minor appeal');

    // Mira has INSPIRED: meaningful on BOSS (cap 10%) * 1.5 INSPIRED = +15% -> 69%, and consumes INSPIRED!
    bossChat.push({ is_user: true, mes: '[TALK/ACT → Iron Warden] Invoke his fallen comrades' });
    bossChat.push({
        is_user: false,
        mes:
            tag('TALK', { actor: 'Mira', target: 'Iron Warden', act: 'Invoke comrades', verdict: 'meaningful' }) +
            tag('ATTACK', { attacker: 'Iron Warden', target: 'Mira', name: 'Slash' }),
    });
    const afterInspired = runBoss().state;
    assert.equal(afterInspired.combat.enemies[0].resolve, 69, 'INSPIRED multiplied capped BOSS meaningful 10% -> +15%');
    assert.ok(!afterInspired.party[1].statuses.INSPIRED, 'INSPIRED was consumed when it boosted Resolve');

    // Forgiving tagless cheap-model fallback + CLIMAX lock
    const fg = chatSession({ forgiving: true });
    fg.ai(tag('ENCOUNTER', { ambush: false, enemies: ['Bandit'] }));
    fg.user('I try to calm the Bandit down');
    fg.ai('The Bandit hesitates slightly at Kai’s calm words.'); // zero RPG tags emitted!
    assert.ok(fg.state.combat.enemies[0].resolve >= 5, 'Forgiving mode advanced Resolve even when cheap model omitted RPG_TALK');

    const climax = chatSession();
    climax.ai(tag('ENCOUNTER', { class: 'CLIMAX BATTLE', ambush: false, enemies: ['World Eater'] }));
    climax.chat.push({ is_user: true, mes: '[TALK/ACT → World Eater] Please stop!' });
    climax.ai(tag('TALK', { actor: 'Kai', target: 'World Eater', act: 'Plead', verdict: 'breakthrough' }));
    assert.equal(climax.state.combat.enemies[0].resolve, 0, 'Resolve stays locked at 0% in CLIMAX BATTLE');
});

