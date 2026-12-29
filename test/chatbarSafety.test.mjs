import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatProfile, chatRules, chatDefaults } from '../modules/engine/interpretation.js';
import { applyRuleChanges, ruleChanges } from '../modules/engine/turnRules.js';
import { previewChatAction, replayChat } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';

const ai = (mes, extra) => ({ is_user: false, mes, extra });
const user = mes => ({ is_user: true, mes });
const tag = (name, data = {}) => '<!-- RPG_' + name + ' ' + JSON.stringify(data) + ' -->';
const give = (item, heal, qty = 2) => tag('GIVE', { item, heal, qty });
const bag = give('Healing Potion', 8) + give('Field Medkit', 5) + tag('GIVE', { item: 'Vault Key' });
const gear = tag('GIVE', { item: 'Iron Sword', slot: 'weapon', atk: 3, equip: true }) +
    tag('GIVE', { item: 'Hunting Bow', slot: 'ranged', atk: 3, equip: true });
const attack = tag('ATTACK', { attacker: 'Raider', name: 'Slash', target: 'Sol' });
const defense = tag('DEFEND', { results: [{ attacker: 'Raider', target: 'Sol', move: 'sidestep', verdict: 'clean' }] });
const item = (name = 'Healing Potion', target = 'Sol') => tag('ITEM', { actor: 'Sol', item: name, target });
const hit = (target = 'Raider') => tag('FIGHT', { actor: 'Sol', target, verdict: 'hit' });
const fix = (op, target, value) => ({ op, target, value });
const play = (chat, rules = {}) => replayChat(chat, { pcName: 'Sol', forgiving: true, ...rules }).state;

function setup({ phase = 'player', foes = ['Raider', 'Scout'], items = bag, m = 50 } = {}) {
    const extra = { momentum_fixes: ['Sol', 'Mira'].flatMap(n => [fix('hp', n, 6), fix('momentum', n, m)]) };
    const encounter = tag('ENCOUNTER', {
        ambush: phase === 'defense', class: 'NORMAL BATTLE', enemies: foes.map(name => ({ name, size: 'strong' })),
    });
    return [ai(tag('JOIN', { name: 'Mira' }) + items + gear +
        (phase === 'story' ? '' : encounter) + (phase === 'defense' ? attack : ''), extra)];
}

const snap = s => ({
    hp: s.party.map(m => m.hp),
    m: s.party.map(m => m.momentum),
    items: s.inventory.map(i => [i.name, i.qty]),
    enemies: s.combat?.enemies.map(e => [e.name, e.maxHp - e.hp, e.resolve, e.state]),
    phase: s.combat?.phase ?? 'story',
    acted: s.combat?.acted,
    guard: s.party.map(m => !!m.guard),
    pos: s.party.map(m => m.pos),
    attacks: s.combat?.attacks.map(a => a.attacker),
    outcome: s.aftermath?.outcome,
});

function run(input, { reply = 'The scene continues.', ...opts } = {}) {
    const turns = setup(opts);
    const before = snap(play(turns));
    const paused = play([...turns, user(input)]).paused;
    const after = snap(play([...turns, user(input), ai(reply)]));
    return { paused, before, after };
}

const phases = ['story', 'player', 'defense'];
const body = { story: 'I drink a Healing Potion.', player: 'I surrender.', defense: 'I sidestep.' };
const healthInventory = s => [s.hp, s.items];
const noDamage = s => s.enemies.every(e => e[1] === 0);
const unchanged = ({ before, after }) => assert.deepEqual(healthInventory(after), healthInventory(before));

for (const phase of phases) {
    const tail = phase === 'defense' ? defense : '';
    const reply = tail || 'The scene continues.';
    for (const prefix of ['[OOC] ', '((OOC: ']) {
        test('pause with ' + prefix + ' in ' + phase, () => {
            const r = run(prefix + body[phase] + (prefix.startsWith('(') ? '))' : ''), { phase, reply: item() + tail });
            assert.equal(r.paused, true);
            assert.deepEqual(r.before, r.after);
        });
    }
    test('one valid potion use spends one stack unit in ' + phase, () => {
        const { after } = run('I drink the Healing Potion.', { phase, reply: item() + tail });
        assert.deepEqual(after.hp, [16, 6]);
        assert.deepEqual(after.items[0], ['Healing Potion', 1]);
    });
    test('never substitute a Healing Potion for a missing Mana Potion in ' + phase, () => {
        unchanged(run('I drink the Mana Potion.', { phase, reply }));
    });
    test('do not treat a missing recipient as self in ' + phase, () => {
        unchanged(run('I use the Field Medkit on Niko.', { phase, reply }));
    });
    test('do not consume a prepared potion in ' + phase, () => {
        unchanged(run('I prepare to drink the Healing Potion.', { phase, reply }));
    });
    test('a duplicated identical item tag resolves one declared use in ' + phase, () => {
        const drink = events => run('I drink the Healing Potion.', { phase, reply: events + tail }).after;
        assert.deepEqual(healthInventory(drink(item() + item())), healthInventory(drink(item())));
    });
    test('reject a conflicting item recipient in ' + phase, () => {
        const { after } = run('I drink the Healing Potion.', { phase, reply: item('Healing Potion', 'Mira') + tail });
        assert.equal(after.hp[1], 6);
    });
}

test('a condition is not unconditional surrender', () => {
    for (const reply of ['All quiet.', tag('YIELD', { verdict: 'accepted' })]) {
        assert.notEqual(run('I surrender if Mira goes free.', { reply }).after.outcome, 'surrender');
    }
});
test('holding a spell does not consume Momentum or deal damage', () => {
    const r = run('I prepare a fireball but hold it.');
    assert.ok(noDamage(r.after) && r.after.m[0] >= r.before.m[0]);
});
test('a protective stance does not order a team attack', () => {
    const r = run('I stand between Mira and the Raider.');
    assert.ok(noDamage(r.after) && r.after.m[1] === r.before.m[1]);
});
test('observing a second foe does not make a punch a paid area skill', () => {
    const r = run('I punch the Scout while keeping an eye on the Raider.');
    assert.equal(r.after.enemies[0][1], 0);
    assert.ok(r.after.enemies[1][1] > 0 && r.after.m[0] >= r.before.m[0]);
});
test('an absent named target cannot retarget the first enemy', () => {
    for (const foes of [['Scout', 'Raider'], ['Raider', 'Scout']]) {
        for (const input of ['I attack the Dragon.', 'I attack the dragon.', 'I attack the third enemy.']) {
            assert.ok(noDamage(run(input, { foes, reply: hit(foes[0]) }).after));
        }
    }
});
test('check gives the same reward in prose and HUD syntax without tags', () => {
    for (const verb of ['check', 'inspect']) {
        assert.deepEqual(run('I ' + verb + ' the Raider.').after, run('[TALK/ACT → Raider] Sol: Check').after);
    }
});
test('an explicit handoff for later cannot heal the recipient', () => {
    assert.deepEqual(run('I give the Healing Potion to Mira for later.').after.hp, [6, 6]);
});
test('the same potion cannot be used twice via ITEM and TAKE in story mode', () => {
    const s = run('I drink the Healing Potion.', { phase: 'story', reply: item() + tag('TAKE', { item: 'Healing Potion' }) });
    assert.deepEqual(s.after.items[0], ['Healing Potion', 1]);
});

const led = chatProfile('ai');
const skill = (fields = {}) => tag('SKILL', {
    actor: 'Sol', name: 'Pulse', tier: 'quick', targets: ['Scout'], verdict: 'clean', effect: 'damage', ...fields,
});

test('AI-led waits for a decision and shares the HUD roll, damage and cost validators', () => {
    const turns = [...setup(), user('I punch the Scout.')];
    const state = play(turns, led);
    assert.equal(state.combat.pending.action, 'INTENT');
    assert.equal(state.combat.pending.roll, undefined);
    assert.equal(state.party[0].momentum, 50);
    const prompt = buildStatePrompt(state, { tagPrefix: 'MOM_' });
    assert.match(prompt, /exactly one matching player event/);
    assert.match(prompt, /MOM_FIGHT/);
    assert.doesNotMatch(prompt, /RPG_|DAMAGE & HP FORECAST/);
    const resolved = play([...turns, ai(hit('Scout'))], led);
    const hud = play([...setup(), user('[FIGHT → Scout] Punch'), ai(hit('Scout'))], led);
    assert.deepEqual(snap(resolved), snap(hud));
    assert.ok(resolved.combat.enemies[1].hp < resolved.combat.enemies[1].maxHp);
    const casting = [...setup(), user('I cast a fireball at the Scout.')];
    assert.equal(play(casting, led).party[0].momentum, 50);
    assert.equal(play([...casting, ai(skill())], led).party[0].momentum, 25);
    assert.equal(play(casting, chatProfile('hybrid')).party[0].momentum, 25);
});

test('missing, wrong, conflicting or malformed decisions leave the turn open, including side effects', () => {
    const before = snap(play(setup()));
    const extra = attack + tag('STATUS', { target: 'Sol', status: 'POISONED', turns: 2 }) + tag('TAKE', { item: 'Healing Potion' });
    for (const reply of ['', hit('Raider'), hit('Scout') + skill(), tag('FIGHT', { target: 'Scout' }),
        tag('FIGHT', { actor: 'Mira', target: 'Scout', verdict: 'hit' }), skill(), item(), tag('YIELD', { verdict: 'accepted' })]) {
        const s = play([...setup(), user('I punch the Scout.'), ai(reply + extra)], led);
        assert.deepEqual(snap(s), before, reply);
        assert.equal(s.party[0].statuses?.POISONED, undefined);
        assert.match(s.lastEvents.at(-1).text, /still open/);
    }
    for (const fields of [{ tier: 'legendary' }, { targets: ['Dragon'] }, { targets: ['Scout', 'Raider'] },
        { team: ['Sol', 'Mira'] }, { effect: 'heal' }, { verdict: '1d6' }]) {
        const s = play([...setup(), user('I cast a fireball at the Scout.'), ai(skill(fields))], led);
        assert.deepEqual(snap(s), before, JSON.stringify(fields));
    }
});

test('hybrid delegates lore, social tricks, other languages and environmental actions in the ordinary GM reply', () => {
    for (const input of ['Ataco al Scout.', '我攻击 Scout。', 'I invoke the Ninth Seal on the Scout.']) {
        const chat = [...setup(), user(input)];
        assert.equal(play(chat).combat.pending.action, 'INTENT', input);
        assert.equal(play(chat, chatProfile('code')).combat.pending.invalid, true);
        assert.ok(snap(play([...chat, ai(hit('Scout'))])).enemies[1][1] > 0);
    }
    const prop = [...setup(), user('I drop the chandelier on the Scout.')];
    assert.equal(play(prop).combat.pending.action, 'INTENT');
    assert.equal(play(prop, { chatEnvironment: 'code' }).combat.pending.action, 'SKILL');
    const trick = [...setup(), user('I taunt the Scout.')];
    assert.equal(play(trick).combat.pending.action, 'INTENT');
    assert.equal(play(trick, { chatSkill: 'code' }).combat.pending.action, 'SKILL');
    assert.equal(play([...trick, ai(tag('TALK', { target: 'Scout' }))]).party[0].momentum, 50);
});

test('strict recovery leaves inferred actions open and refunds costs, HUD commands stay deterministic', () => {
    const strict = { chatRecovery: 'strict' };
    for (const input of ['I punch the Scout.', 'I drink the potion.', 'I cast fireball at the Scout.', 'I raise my guard.']) {
        const s = play([...setup(), user(input), ai('All quiet.')], strict);
        assert.deepEqual(snap(s), snap(play(setup())), input);
    }
    for (const mode of ['code', 'hybrid', 'ai']) {
        const s = play([...setup(), user('[ITEM → Mira] Healing Potion'), ai('Done.')], { ...chatProfile(mode), ...strict });
        assert.deepEqual(s.party.map(m => m.hp), [6, 16]);
        assert.equal(s.inventory[0].qty, 1);
    }
});

test('profile switches protect saved settings and rolls through replay, cache reuse, system notes and reload', () => {
    const cache = {};
    const chat = [...setup(), user('I punch the Scout.'), { is_system: true, mes: 'note' }, ai('It connects.')];
    const before = play(chat, { cache });
    assert.ok(snap(before).enemies[1][1] > 0);
    assert.ok(noDamage(snap(play(chat, { ...led, cache }))));
    applyRuleChanges(ruleChanges(chat, { ...chatDefaults, forgiving: true }));
    assert.deepEqual(snap(play(chat, { ...led, cache })), snap(before));
    assert.deepEqual(snap(play(JSON.parse(JSON.stringify(chat)), led)), snap(before));
    assert.deepEqual(chatRules({ chatAction: 'bogus', chatSkill: 0, chatRecovery: 'ai' }), chatDefaults);
    assert.equal(play(chat, led).chatAction, 'ai');
});

test('ambiguity never silently chooses a foe, a consumable size or an extra team member', () => {
    const chat = [...setup(), user('I hit him.')];
    assert.ok(noDamage(snap(play([...chat, ai('It connects.')]))));
    assert.ok(snap(play([...chat, ai(hit('Scout'))])).enemies[1][1] > 0);
    assert.ok(snap(play([...chat, ai('It connects.')], chatProfile('code'))).enemies[0][1] > 0);
    const items = give('Small Potion', 4) + give('Large Potion', 9);
    const drink = [...setup({ items }), user('I drink a potion.')];
    assert.equal(play(drink).combat.pending.action, 'INTENT');
    assert.equal(play(drink, { chatItem: 'code' }).combat.pending.invalid, true);
    assert.equal(play([...drink, ai(item('Large Potion'))]).inventory[1].qty, 1);
    const talk = play([...setup(), user('I check the Scout.'), ai(tag('TALK', { target: 'Scout', team: ['Sol', 'Mira'] }))]);
    assert.deepEqual(talk.combat.acted, ['Sol']);
});

test('preview reports item count, recipient, cost, ambiguity and OOC without changing the save', () => {
    const s = play(setup());
    const before = structuredClone(s);
    assert.match(previewChatAction(s, 'I use the Healing Potion on Mira.'), /Healing Potion ×2 → Mira/);
    assert.match(previewChatAction(s, 'I cast fireball at the Scout.'), /SKILL.*Scout.*25 M/);
    assert.match(previewChatAction(s, 'I punch the Scout, then drink a potion.'), /FIGHT.*Scout.*First action only/);
    assert.match(previewChatAction(s, 'I invoke a lost power.'), /AI will interpret this when you send/);
    assert.match(previewChatAction(s, '((OOC: I shoot.))'), /paused/);
    assert.equal(previewChatAction(s, '/momentum state'), '');
    assert.deepEqual(s, before);
});

test('AI-led and strict items require matching declarations in all three phases', () => {
    for (const phase of phases) {
        const tail = phase === 'defense' ? defense : '';
        const turns = [...setup({ phase }), user('I drink the Healing Potion.')];
        for (const settings of [led, { chatRecovery: 'strict' }]) {
            for (const reply of ['Done.', item('Field Medkit'), item('Healing Potion', 'Mira'), tag('TAKE', { item: 'Healing Potion' })]) {
                const s = play([...turns, ai(reply + tail)], settings);
                assert.equal(s.inventory[0].qty, 2);
                assert.deepEqual(s.party.map(m => m.hp), [6, 6]);
            }
            const s = play([...turns, ai(tail + item())], settings);
            assert.deepEqual(s.party.map(m => m.hp), [16, 6]);
            assert.equal(s.inventory[0].qty, 1);
        }
    }
});

test('mixed attacks and items keep their declared order without a second debit', () => {
    const reply = hit('Raider') + item() + tag('TAKE', { item: 'Healing Potion' });
    const sword = run('I attack the Raider, then drink the Healing Potion.', { reply });
    unchanged(sword);
    assert.ok(sword.after.enemies[0][1] > 0);
    const drink = run('I drink the Healing Potion then attack the Raider.', { reply });
    assert.deepEqual(drink.after.hp, [16, 6]);
    assert.equal(drink.after.items[0][1], 1);
    assert.ok(noDamage(drink.after));
});

test('cancelled and misdirected item requests stay safe across profiles, phases and recovery settings', () => {
    for (const phase of phases) {
        const start = setup({ phase });
        const reply = ai(item() + (phase === 'defense' ? defense : ''));
        for (const mode of ['ai', 'hybrid', 'code']) {
            for (const forgiving of [true, false]) {
                for (const input of [
                    'I prepare to drink a potion.', 'I drink the Mana Potion.', 'I use the Field Medkit on Niko.',
                    'I drink a potion but stop.', 'I give the Healing Potion to Mira for later.',
                    'I start to drink a potion. Actually, cancel that.', 'I will drink the potion after the fight.',
                    'I drink the potion?', 'I refuse to drink it.', 'I plan to drink the Healing Potion.',
                ]) {
                    const s = play([...start, user(input), reply], { ...chatProfile(mode), forgiving });
                    assert.deepEqual(healthInventory(snap(s)), healthInventory(snap(play(start))), phase + ' ' + mode + ' ' + input);
                }
            }
        }
    }
});

test('incidental names and unaffordable scenery tricks cannot trigger a substitute action', () => {
    for (const phase of phases) {
        const reply = item('Field Medkit', 'Mira') + (phase === 'defense' ? defense : '');
        unchanged(run('I use the Field Medkit on Niko while Mira watches.', { phase, reply }));
    }
    const low = run('I drop the chandelier on the Scout.', { m: 0 });
    assert.ok(noDamage(low.after));
    const transfer = run('I hand the Healing Potion to Mira for later.', {
        phase: 'story', reply: tag('TAKE', { item: 'Healing Potion' }),
    });
    assert.equal(transfer.after.items[0][1], 1);
    assert.deepEqual(transfer.after.hp, [6, 6]);
});

test('explicit retractions keep the turn open even with a fabricated hit or automatic recovery', () => {
    for (const profile of ['code', 'hybrid', 'ai']) {
        for (const input of [
            'I was going to attack the Raider, but I changed my mind.',
            'I strike the Raider. Actually, cancel that.',
            'I cast fireball, then take that back.',
            'I drink a Healing Potion. Actually, I changed my mind.',
        ]) {
            for (const reply of ['You hold back.', hit(), item(), hit() + attack]) {
                const opts = chatProfile(profile);
                const chat = setup();
                const before = play(chat, opts);
                const result = play([...chat, user(input), ai(reply)], opts);
                assert.deepEqual(snap(result), snap(before), profile + ': ' + input);
                assert.match(previewChatAction(before, input), /cancel|no action/i);
            }
        }
    }
});

test('resolve the immediate action without importing a conditional target or a later plan', () => {
    for (const profile of ['code', 'hybrid', 'ai']) {
        for (const input of [
            'I attack the Raider until he falls.',
            'I attack the Raider. If he survives, I call for help.',
            'I attack the Raider, then plan to shoot the Scout next turn.',
        ]) {
            const opts = chatProfile(profile);
            const s = play([...setup(), user(input), ai(hit())], opts);
            assert.ok(s.combat.enemies[0].hp < s.combat.enemies[0].maxHp, profile + ': ' + input);
            assert.equal(s.combat.enemies[1].hp, s.combat.enemies[1].maxHp);
        }
        for (const phase of phases) {
            const opts = chatProfile(profile);
            const chat = setup({ phase });
            const tail = phase === 'defense' ? defense : '';
            const s = play([...chat, user('I drink the Healing Potion now. If it works, I will run.'), ai(item() + tail)], opts);
            assert.equal(s.inventory[0].qty, 1, profile + ' ' + phase);
            for (const wait of ['I drink the Healing Potion. Actually I changed my mind.', 'I drink the Healing Potion only if needed.']) {
                assert.equal(play([...chat, user(wait), ai(item() + tail)], opts).inventory[0].qty, 2);
            }
        }
    }
    for (const input of ['If he moves, I attack the Raider.', 'I attack the Raider if he moves.', 'I wait until dawn to attack the Raider.']) {
        assert.ok(noDamage(run(input, { reply: hit() }).after), input);
    }
});

test('past denials and aborted attacks cannot be turned into opening damage', () => {
    for (const input of ["I didn't attack the Raider.", 'I did not attack the Raider.', 'I attack the Raider. Cancel that.']) {
        assert.ok(noDamage(run(input, { reply: hit() }).after));
        const story = setup({ phase: 'story' });
        const opening = tag('ENCOUNTER', { enemies: ['Raider'], ambush: false }) + hit();
        const s = play([...story, user(input), ai(opening)]);
        assert.ok(noDamage(snap(s)), input);
    }
    const literal = run('I drink the Healing Potion, then plan to rest.', { reply: item() });
    assert.equal(literal.after.items[0][1], 1);
});

test('multilingual item requests require a valid decision, a real recipient and an available item', () => {
    const start = setup();
    const before = snap(play(start));
    for (const input of ['わたしはミラに回復薬を飲ませる。', 'أعطي ميرا جرعة الشفاء.', 'Даю Мире зелье лечения.', 'Dou uma poção de cura para Mira.']) {
        const chat = [...start, user(input)];
        assert.equal(play(chat, chatProfile('code')).combat.pending.invalid, true, input);
        for (const mode of ['hybrid', 'ai']) {
            const rules = chatProfile(mode);
            assert.equal(play(chat, rules).combat.pending.action, 'INTENT', input);
            for (const invalid of ['…', item('Healing Potion', 'Ghost'), item('Elixir', 'Mira')]) {
                assert.deepEqual(snap(play([...chat, ai(invalid)], rules)), before, input + ' ' + invalid);
            }
            const after = snap(play([...chat, ai(item('Healing Potion', 'Mira'))], rules));
            assert.deepEqual(after.hp, [6, 16], input);
            assert.deepEqual(after.items, [['Healing Potion', 1], ...before.items.slice(1)], input);
            assert.ok(noDamage(after), input);
        }
    }
});
