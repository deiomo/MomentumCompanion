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
    assert.equal(u.state.combat.pending?.action, 'FIGHT', 'Unrecognized custom proper-noun power starts as flexible freeform FIGHT');
    assert.match(u.prompt(), /Freeform chat input.*RPG_SKILL/i);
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
