import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyMessage,
    createState,
    currentActor,
    activeEnemies,
    parseTags,
    previewOutcome,
    replayChat,
    snapshotState,
    makeRng,
} from '../modules/engine/core.js';
import * as M from '../modules/engine/momentum.js';
import * as R from '../modules/engine/rules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';
import {
    applyUpdate,
    createWorld,
    makeStored,
    normalizeUpdate,
    parseSheets,
    readTrackerReply,
    replayWorld,
    storyText,
    tierNames,
} from '../modules/trackers/core.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';
import { findChoices } from '../modules/engine/choices.js';
import { placeHud } from '../modules/hudWindow.js';
import { loadPreset } from './loadPreset.mjs';

const preset = loadPreset();
const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

function assertInvariants(state, label = '') {
    assert.ok(Number.isInteger(state.level) && state.level >= 1, `${label}: bad level`);
    assert.ok(Number.isFinite(state.xp) && state.xp >= 0 && state.xp < 40 * state.level, `${label}: bad xp`);
    assert.ok(Number.isFinite(state.gold) && state.gold >= 0, `${label}: bad gold`);
    for (const m of state.party) {
        assert.ok(Number.isFinite(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${label}: bad member hp`);
        assert.ok(Number.isFinite(m.momentum) && m.momentum >= 0 && m.momentum <= 100, `${label}: bad momentum`);
        assert.ok(Number.isInteger(m.level) && m.level >= 1, `${label}: bad member level`);
        assert.ok(Number.isFinite(m.xp) && m.xp >= 0 && m.xp < 40 * m.level, `${label}: bad member xp`);
    }
    if (state.combat) {
        assert.ok(activeEnemies(state).length > 0, `${label}: combat has 0 active enemies`);
        assert.ok(state.party.some((m) => !m.downed), `${label}: combat active with wiped party`);
        if (state.combat.phase === 'player') {
            assert.ok(currentActor(state) !== null, `${label}: player phase without currentActor`);
        }
        for (const e of state.combat.enemies) {
            assert.ok(Number.isFinite(e.hp) && e.hp >= 0 && e.hp <= e.maxHp, `${label}: bad enemy hp ${e.hp}/${e.maxHp}`);
            assert.ok(Number.isInteger(e.level) && e.level >= 1, `${label}: bad enemy level ${e.level}`);
        }
    }
}

test('DoT downing the party on a skipped enemy turn resolves game over or defeat without softlocking', () => {
    for (const noGameOver of [false, true]) {
        const s = createState({ pcName: 'Kai', noGameOver });
        applyMessage(s, { mes: tag('ENCOUNTER', { enemies: ['Mage'] }), is_user: false }, 0);
        applyMessage(s, { mes: tag('STATUS', { target: 'Kai', status: 'BURNING', turns: 2 }), is_user: false }, 1);
        s.party[0].hp = 2;
        s.party[0].momentum = 25;
        applyMessage(s, { mes: '[SKILL Quick → Mage] Stun', is_user: true }, 2);
        applyMessage(s, { mes: tag('SKILL', { effect: 'status', status: 'STUNNED', verdict: 'clean' }), is_user: false }, 3);
        assert.equal(s.combat, null);
        assert.equal(s.gameOver, !noGameOver);
        if (noGameOver) {
            assert.equal(s.aftermath?.outcome, 'defeat');
            assert.equal(s.party[0].hp, 1);
            assert.equal(s.party[0].downed, false);
        }
    }
});

test('refunding a reserved skill never crashes when the actor is downed or phase shifts via fixes', () => {
    const chat = [
        { mes: tag('JOIN', { name: 'Rin' }) + tag('ENCOUNTER', { enemies: ['Guard'] }), is_user: false },
        { mes: '[DEFEND]', is_user: true },
        { mes: '', is_user: false },
        { mes: '[DEFEND]', is_user: true },
        { mes: tag('ATTACK', { attacker: 'Guard', target: 'ALL' }), is_user: false },
        { mes: 'dodge', is_user: true },
        { mes: tag('DEFEND', { results: [{ target: 'Kai', verdict: 'clean' }, { target: 'Rin', verdict: 'clean' }] }), is_user: false },
        { mes: '[DEFEND]', is_user: true },
        { mes: '', is_user: false },
        { mes: '[SKILL Quick → Guard] Slash', is_user: true, extra: { momentum_fixes: [{ op: 'hp', target: 'Rin', value: 0 }] } },
        { mes: tag('ATTACK', { attacker: 'Guard', target: 'Kai' }), is_user: false },
    ];
    const { state } = replayChat(chat, { pcName: 'Kai' });
    assertInvariants(state, 'downed-pending-refund');
    assert.equal(state.combat?.phase, 'defense');
    assert.equal(state.party[1].momentum, 35, 'Rin receives her prepaid Momentum back when downed before resolution');
});

test('bracketed enemy and companion names work in FIGHT, SKILL, ITEM, and DEMAND SURRENDER commands', () => {
    const s = createState({ pcName: 'Kai' });
    applyMessage(
        s,
        {
            mes:
                tag('JOIN', { name: 'Lyra [Medic]' }) +
                tag('GIVE', { item: 'Herb', heal: true }) +
                tag('ENCOUNTER', { enemies: ['[Elite] Drone [04]'] }),
            is_user: false,
        },
        0,
    );
    const foe = s.combat.enemies[0];
    applyMessage(s, { mes: `[FIGHT → ${foe.name}] Slash [fast]`, is_user: true }, 1);
    assert.ok(!s.combat.pending?.invalid);
    assert.equal(s.combat.pending.target, '[Elite] Drone [04]');
    assert.equal(s.combat.pending.description, 'Slash [fast]');

    s.party[0].momentum = 25;
    applyMessage(s, { mes: `[SKILL Quick → ${foe.name}] Pulse`, is_user: true }, 2);
    assert.ok(!s.combat.pending?.invalid);
    assert.equal(M.skillScope(s, s.combat.pending).enemy, foe);

    applyMessage(s, { mes: '[ITEM → Lyra [Medic]] Herb', is_user: true }, 3);
    assert.ok(!s.combat.pending?.invalid);
    applyMessage(s, { mes: '', is_user: false }, 4);

    foe.hp = 1;
    applyMessage(s, { mes: `[DEMAND SURRENDER] Yield!`, is_user: true }, 5);
    assert.ok(!s.combat.pending?.invalid);
    applyMessage(s, { mes: tag('SURRENDER', { verdict: 'yields' }), is_user: false }, 6);
    assert.equal(s.combat, null);
    assert.equal(s.aftermath?.outcome, 'victory');
});

test('whole-word and exact-first target matching prevents substring hijacking while keeping multi-word matching', () => {
    const s = createState({ pcName: 'Sol' });
    applyMessage(
        s,
        {
            mes:
                tag('JOIN', { name: 'Rin' }) +
                tag('CLOTHING', { target: 'Sol', outfit: 'Dark coat' }) +
                tag('CLOTHING', { target: 'Karina', outfit: 'Silk dress' }) +
                tag('LEAVE', { name: 'Karina' }) +
                tag('ENCOUNTER', { enemies: ['Soldier', 'Marine', 'Squirrel-Girl Peepers'] }),
            is_user: false,
        },
        0,
    );
    assert.equal(s.party.length, 2, 'Rin is not removed by RPG_LEAVE for Karina');
    assert.equal(s.party[0].clothing, 'Dark coat');

    applyMessage(
        s,
        {
            mes:
                tag('STATUS', { target: 'Soldier', status: 'BURNING', turns: 2 }) +
                tag('STATUS', { target: 'Marine', status: 'STUNNED', turns: 2 }) +
                tag('STATUS', { target: 'Peepers', status: 'EXPOSED', turns: 2 }),
            is_user: false,
        },
        1,
    );
    assert.equal(s.party[0].statuses.BURNING, undefined);
    assert.equal(s.party[1].statuses.STUNNED, undefined);
    assert.equal(s.combat.enemies[0].statuses.BURNING, 2);
    assert.equal(s.combat.enemies[1].statuses.STUNNED, 2);
    assert.equal(s.combat.enemies[2].statuses.EXPOSED, 2, 'whole-word shorthand "Peepers" still resolves');
});

test('Object.prototype keys never corrupt enemy HP, encounter modes, or NPC major tiers', () => {
    const s = createState({ pcName: 'Kai' });
    applyMessage(
        s,
        { mes: tag('ENCOUNTER', { enemies: [{ name: 'Automaton', size: 'constructor' }] }), is_user: false },
        0,
    );
    assert.ok(Number.isInteger(s.combat.enemies[0].maxHp) && s.combat.enemies[0].maxHp >= 10);

    for (const mode of ['constructor', 'toString', '__proto__', 'valueOf']) {
        const rules = resolveEncounterRules({ mode });
        assert.equal(rules.chance, 30);
        assert.equal(rules.cooldown, 2);
    }

    const msg = { is_user: false, mes: 'Constructor arrives.', extra: {} };
    msg.extra.momentum_world = makeStored(msg, { npcs: [{ name: 'Constructor', tier: 'major', traits: 'golem' }] });
    const { world } = replayWorld([msg], { tiers: { party: ['Constructor'], pins: {} } });
    assert.equal(world.npcs[0].major, true);
    assert.equal(world.npcs[0].majorWhy, 'party');
});

test('story tags survive in replies that also open combat, string "false" heal is ignored, and high stacks carry cleanly', () => {
    const s = createState({ pcName: 'Kai' });
    applyMessage(
        s,
        {
            mes:
                tag('ENCOUNTER', { enemies: ['Raider'] }) +
                tag('SETUP', { currency: 'Credits' }) +
                tag('GIVE', { item: 'Arrow', qty: 80, heal: 'false' }) +
                tag('GIVE', { item: 'Medkit', qty: 80, heal: true }) +
                tag('GOLD', { amount: 40 }),
            is_user: false,
        },
        0,
    );
    assert.equal(s.currency, 'Credits');
    assert.equal(s.gold, 40);
    assert.equal(s.inventory.find((i) => i.name === 'Arrow')?.heal, 0);
    assert.equal(s.inventory.find((i) => i.name === 'Arrow')?.consumable, false);
    assert.ok(s.inventory.find((i) => i.name === 'Medkit')?.heal > 0);

    // End battle, stack past 99, lower maxHp below lvBonus via fix, and verify lossless carryOver
    s.level = 5;
    s.party[0].lvBonus = 16;
    s.party[0].maxHp = 36;
    applyMessage(
        s,
        {
            mes: 'Done.',
            is_user: false,
            extra: {
                momentum_fixes: [
                    { op: 'end' },
                    { op: 'give', item: 'Arrow', qty: 120 },
                    { op: 'maxhp', target: 'Kai', value: 12 },
                ],
            },
        },
        1,
    );
    assert.equal(s.inventory.find((i) => i.name === 'Arrow')?.qty, 200);
    assert.equal(s.party[0].lvBonus, 11);
    const carried = replayChat([], { pcName: 'Kai', carry: snapshotState(s) }).state;
    assert.equal(carried.inventory.find((i) => i.name === 'Arrow')?.qty, 200);
    assert.equal(carried.party[0].lvBonus, s.party[0].lvBonus);
});

test('quote-aware parseTags, boolean field cleaning, truncated <think>/<!-- stripping, and floating HUD NaN safety', () => {
    const tags = parseTags(
        '<!-- RPG_OPTIONS {"actor":"Kai","options":["Read MOM_GUIDE poster","Use RPG_SKILL"]} (two ideas) -->',
    );
    assert.equal(tags.length, 1);
    assert.deepEqual(tags[0].data.options, ['Read MOM_GUIDE poster', 'Use RPG_SKILL']);

    assert.equal(readTrackerReply('<think>Draft: {"scene":{"location":"Wrong"}} cut off').update, null);
    assert.equal(storyText('Visible scene.\n<!-- **scene**:\n* location: Cut off'), 'Visible scene.');

    const world = createWorld();
    applyUpdate(world, normalizeUpdate({ scene: { location: 'Inn', weather: false }, npcs: [{ name: 'Ada', nickname: false, nemesis: false }] }));
    assert.equal(world.scene.weather, undefined);
    assert.equal(world.npcs[0].nickname, undefined);
    assert.equal(world.npcs[0].nemesis, undefined);

    // Floating HUD NaN/negative rect resilience
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    try {
        const hud = {
            dataset: {},
            style: {},
            parentElement: null,
            classList: {
                _s: new Set(),
                contains(c) { return this._s.has(c); },
                add(...cs) { cs.forEach((c) => this._s.add(c)); },
                remove(...cs) { cs.forEach((c) => this._s.delete(c)); },
            },
            addEventListener() {},
        };
        const body = { append(n) { n.parentElement = this; } };
        globalThis.document = { body, getElementById: () => null };
        globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
        placeHud(hud, { floating: true, host: body, rect: { x: NaN, y: Infinity, w: -200, h: -10 } });
        assert.doesNotMatch(String(hud.style.left), /NaN|Infinity/);
        assert.doesNotMatch(String(hud.style.top), /NaN|Infinity/);
        assert.equal(hud.style.height, '');
    } finally {
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
    }
});

test('preset history cleaners trim 2-to-9 story choices with trailing sheets and sloppy sheet headers', (t) => {
    if (!preset) return t.skip('MomentumRPG preset not present alongside MomentumCompanion');
    const compile = (raw) => {
        if (!raw.startsWith('/')) return new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
        const last = raw.lastIndexOf('/');
        return new RegExp(raw.slice(1, last), raw.slice(last + 1));
    };
    const scripts = preset.extensions.regex_scripts.filter((r) => !r.disabled);
    const runAtDepth = (input, depth) => {
        let out = input;
        for (const s of scripts) {
            if (depth >= (s.minDepth ?? 0)) out = out.replace(compile(s.findRegex), s.replaceString);
        }
        return out;
    };

    const withSheet = 'The fire crackles.\nWhat will you do?\n1. Stay.\n2. Leave.\n<!-- **scene**:\n* location: Camp\n-->';
    assert.equal(runAtDepth(withSheet, 10).includes('The fire crackles.'), true);
    assert.doesNotMatch(runAtDepth(withSheet, 10), /What will you do\?/i);

    const sixChoices = 'Six paths.\nWhat will you do?\n1. A\n2. B\n3. C\n4. D\n5. E\n6. F';
    assert.doesNotMatch(runAtDepth(sixChoices, 10), /What will you do\?/i);

    const sloppySheet = '<!-- **Scene:**\n- Location: Pier\n-->\nCold spray.';
    assert.equal(runAtDepth(sloppySheet, 35).trim(), 'Cold spray.');
});

test('3,000-message multi-scenario stress simulation preserves invariants, cached replay parity, and previewOutcome accuracy', () => {
    const rng = makeRng(424242);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const encRules = resolveEncounterRules({ mode: 'chaos' }, { enabled: true, female: 60, off: [], mine: 'Rivalry x2' });
    const opts = { pcName: 'Rowan', baseMaxHp: 22, noGameOver: true, encounters: encRules };
    const cache = {};
    const tagCache = new WeakMap();
    const chat = [];

    for (let step = 0; step < 1500; step++) {
        const { state: s } = replayChat(chat, { ...opts, cache, tagCache });
        assertInvariants(s, `step=${step}`);

        if (rng() < 0.04) {
            chat.push(
                { is_user: true, mes: '(OOC: status check?)' },
                { is_user: false, mes: `Paused answer ${tag('GOLD', { amount: 9999 })}` },
            );
            continue;
        }

        if (!s.combat) {
            chat.push({ is_user: true, mes: `Move ${step}`, send_date: `t-${step}` });
            const tags = [];
            if (rng() < 0.15) tags.push(tag('GIVE', { item: pick(['Herb', 'Tonic', 'None']), heal: rng() < 0.7, cure: rng() < 0.3 }));
            if (rng() < 0.15) tags.push(tag('GOLD', { amount: rng() < 0.7 ? 12 : -4 }));
            if (rng() < 0.08)
                tags.push(
                    tag('JOIN', {
                        name: pick(['Lyra [Scout]', 'Bram', 'ALL', 'Zoë']),
                        ...(rng() < 0.6 ? { level: pick([1, 3, 5, '+2', 'veteran', 'rookie', 999, null]) } : {}),
                    }),
                );
            if (rng() < 0.04 && s.party.length > 1) tags.push(tag('LEAVE', { name: pick(s.party.slice(1)).name }));
            if (rng() < 0.35) {
                const foes = Array.from({ length: 1 + Math.floor(rng() * 3) }, (_, k) => ({
                    name: pick(['[Apex] Wolf', 'Soldier', 'Marine', 'Squirrel-Girl Peepers']) + (k ? ` ${k + 1}` : ''),
                    size: pick(['weak', 'normal', 'strong', 'constructor']),
                    ...(rng() < 0.5 ? { level: pick([1, 4, '+3', 'elite', 'veteran', 'rookie', 9999, '__proto__']) } : {}),
                }));
                tags.push(tag('ENCOUNTER', { class: pick(R.BATTLE_CLASSES), enemies: foes }));
            }
            chat.push({ is_user: false, mes: `Scene ${step}.\n${tags.join('\n')}` });
        } else {
            const c = s.combat;
            if (c.phase === 'player') {
                const actor = currentActor(s);
                const foes = activeEnemies(s);
                const target = pick(foes);
                const useSkill = actor.momentum >= 25 && rng() < 0.45;
                const tier = useSkill ? pick(M.tiers.filter((t) => M.affordable(actor, actor.level ?? s.level, t))) : null;
                const cmd = useSkill
                    ? `[SKILL ${tier.name} → ${rng() < 0.3 && foes.length > 1 ? 'All enemies' : target.name}] Strike`
                    : `[FIGHT → ${target.name}] Slash`;
                chat.push({ is_user: true, mes: cmd });
                const mid = replayChat(chat, { ...opts, cache, tagCache }).state;
                const out = previewOutcome(mid);
                const pPrompt = buildStatePrompt(mid);
                assert.doesNotMatch(pPrompt, /NaN|undefined/);

                const verdict = useSkill ? pick(['clean', 'partial', 'fizzle']) : pick(['miss', 'glancing', 'hit', 'critical']);
                const actionTag = useSkill
                    ? tag('SKILL', { actor: actor.name, name: 'Strike', effect: 'damage', verdict })
                    : tag('FIGHT', { actor: actor.name, target: target.name, verdict });
                const atkTags = foes.map((f) => tag('ATTACK', { attacker: f.name, target: pick(mid.party.filter((m) => !m.downed)).name, name: 'Swing' }));
                chat.push({ is_user: false, mes: `${actionTag}\n${atkTags.join('\n')}` });

                const post = replayChat(chat, { ...opts, cache, tagCache }).state;
                if (!useSkill && out?.endsFight && out.killsOn.includes(verdict)) {
                    assert.equal(post.combat, null, 'previewOutcome endsFight matched actual combat end');
                }
                if (useSkill && ((verdict === 'clean' && out?.endsOnClean) || (verdict === 'partial' && out?.endsOnPartial))) {
                    assert.equal(post.combat, null, 'previewOutcome skill wipe matched actual combat end');
                }
            } else if (c.phase === 'defense') {
                chat.push({ is_user: true, mes: `DODGE: step ${step % 5}` });
                const results = c.attacks.flatMap((a) =>
                    a.hits.map((h) => ({
                        attacker: a.attacker,
                        target: h.name,
                        verdict: pick(['full', 'glancing', 'clean', 'counter']),
                        move: `move-${(step + h.name.length) % 5}`,
                        varied: rng() < 0.5,
                    })),
                );
                chat.push({ is_user: false, mes: tag('DEFEND', { results }) });
            } else {
                chat.push({ is_user: true, mes: '(Wait)' });
                chat.push({ is_user: false, mes: tag('ATTACK', { attacker: activeEnemies(s)[0].name, target: 'Rowan' }) });
            }
        }
    }

    // Verify cached 3,000-message replay is 100% identical to a fresh uncached replay
    const finalCached = replayChat(chat, { ...opts, cache, tagCache });
    const finalClean = replayChat(chat, opts);
    assert.deepEqual(finalCached.state, finalClean.state);
    assert.deepEqual(finalCached.events, finalClean.events);
    assert.deepEqual(finalCached.battle, finalClean.battle);
    assertInvariants(finalClean.state, 'final-3000');

    // Also fuzz malformed/garbage messages without breaking invariants
    const weird = [null, false, true, NaN, Infinity, '__proto__', 'constructor', 'None', 'ALL', '[Tag]', ''];
    const fuzzState = createState({ pcName: 'Sol', noGameOver: true });
    for (let i = 0; i < 600; i++) {
        const v = pick(weird);
        const t = pick(R.BATTLE_CLASSES);
        const mes = i % 2 === 0
            ? `[SKILL Quick → ${String(v)}] ${String(v)}`
            : `<!-- RPG_${pick(['ENCOUNTER', 'FIGHT', 'SKILL', 'STATUS', 'GIVE', 'JOIN', 'CLOTHING', 'DEFEND'])} ${rng() < 0.2 ? '{bad' : JSON.stringify({ class: t, enemies: [v, 'Imp'], target: v, item: v, name: v, status: v, heal: v, size: v, verdict: v })} -->`;
        applyMessage(fuzzState, { is_user: i % 2 === 0, mes }, i);
        assertInvariants(fuzzState, `fuzz-${i}`);
        findChoices(mes);
        parseSheets(mes);
        readTrackerReply(mes);
        storyText(mes);
    }
    const worldPrompt = buildWorldPrompt(createWorld());
    assert.equal(worldPrompt, '');
});
