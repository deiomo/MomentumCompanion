import test from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, makeRng } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import {
    ENCOUNTER_DEFAULTS,
    NSFW_DEFAULTS,
    chatChoices,
    chatEncounterSettings,
    encounterLine,
    foeCountsForCompanions,
    nsfwThemeList,
    parseWeightedList,
    pickWeighted,
    resolveEncounterRules,
    rollEncounter,
} from '../modules/engine/encounters.js';
import { NSFW_THEMES, VANILLA_THEME, migrateNsfwOff } from '../modules/engine/nsfwThemes.js';

const tag = (name, data) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;
const ai = (mes) => ({ mes, is_user: false });
const user = (mes, send_date = mes) => ({ mes, is_user: true, send_date });
const always = (extra = {}) => resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0, ...extra });
const never = () => resolveEncounterRules({ mode: 'custom', chance: 0, anywhere: true, cooldown: 0 });
const play = (chat, encounters) => replayChat(chat, { pcName: 'Rowan', encounters });
const encounterTag = tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Glep', size: 'weak' }] });
const killTag = tag('FIGHT', { target: 'Glep', verdict: 'critical' });

test('weighted lists: weights, comments and blank lines', () => {
    const list = parseWeightedList('Duel x3\n\n# comment\nPrank war\nVanilla / whatever fits ×10');
    assert.deepEqual(list, [{ text: 'Duel', weight: 3 }, { text: 'Prank war', weight: 1 }, { text: 'Vanilla / whatever fits', weight: 10 }]);
    const rng = makeRng(1);
    const counts = {};
    for (let i = 0; i < 4000; i++) {
        const picked = pickWeighted(list, rng);
        counts[picked] = (counts[picked] ?? 0) + 1;
    }
    assert.ok(counts['Vanilla / whatever fits'] > counts.Duel && counts.Duel > counts['Prank war']);
});

test('modes match VOHAD encounter frequency defaults, and off is off', () => {
    assert.equal(resolveEncounterRules({ mode: 'off' }), null);
    const { chance, anywhere, cooldown, interrupt } = resolveEncounterRules({ mode: 'normal' });
    assert.deepEqual({ chance, anywhere, cooldown, interrupt }, { chance: 30, anywhere: false, cooldown: 5, interrupt: false });
    assert.equal(resolveEncounterRules({ mode: 'chaos' }).chance, 50);
    assert.equal(resolveEncounterRules({}).anywhere, false);
    assert.equal(resolveEncounterRules({ mode: 'custom', chance: 250 }).chance, 100);
});

test('encounter method defaults to Mixed and can be overridden independently of frequency', () => {
    for (const method of [undefined, null, '__proto__', 'unknown', ['field']]) {
        assert.equal(resolveEncounterRules({ method }).method, 'mixed');
    }
    const settings = { mode: 'custom', chance: 41, cooldown: 8, method: 'classic' };
    const chat = chatEncounterSettings(settings, { encounterMethod: 'field' });
    assert.equal(chat.overridden, true);
    const rules = resolveEncounterRules(chat.encounters, { enabled: true });
    assert.equal(rules.method, 'field');
    assert.equal(rules.chance, 41);
    assert.equal(rules.cooldown, 8);
    assert.equal(chatEncounterSettings(settings, { encounters: 'chaos' }).encounters.method, 'classic');
    assert.equal(chatEncounterSettings(settings, { encounterMethod: 'bogus' }).encounters.method, 'classic');
    assert.equal(chatEncounterSettings(settings, { encounterMethod: 'mixed' }).encounters.method, 'mixed');
    assert.equal(resolveEncounterRules(chatEncounterSettings(settings, { encounters: 'off', encounterMethod: 'field' }).encounters), null);
    assert.equal(settings.method, 'classic');
});

test('On-Field always spots, Classic always opens battle and only rolls surprise when enabled', () => {
    const field = always({ method: 'field', ambushes: true });
    const classic = always({ method: 'classic', ambushes: true });
    const noSurprise = always({ method: 'classic', ambushes: false });
    const rng = makeRng(1234);
    let surprises = 0;
    for (let i = 0; i < 3000; i++) {
        const sighting = rollEncounter(field, rng);
        assert.equal(sighting.onField, true);
        assert.equal(sighting.ambush, false);
        assert.ok(sighting.lurkTurns >= 2 && sighting.lurkTurns <= 4);
        const direct = rollEncounter(classic, rng);
        assert.equal(direct.hit, true);
        assert.equal(direct.onField, undefined);
        assert.equal(direct.lurkTurns, undefined);
        if (direct.ambush) surprises++;
        const ordinary = rollEncounter(noSurprise, rng);
        assert.equal(ordinary.ambush, false);
        assert.equal(ordinary.onField, undefined);
    }
    assert.ok(surprises > 230 && surprises < 370, `Classic surprise rounds: ${surprises}/3000`);
});

test('switching encounter method keeps the original opening and countdown on saved rolls', () => {
    for (const method of ['field', 'classic']) {
        const msg = user('We walk.');
        const chat = [ai('Hello.'), msg];
        const original = play(chat, always({ method, ambushes: false })).state.encounter;
        msg.extra = { momentum_encounter: { ...original.lastRoll.result, tracked: true } };
        const switched = play(chat, always({ method: method === 'field' ? 'classic' : 'field' })).state.encounter;
        assert.equal(switched.lastRoll.stored, true);
        assert.equal(switched.pending.turnsLeft, original.pending.turnsLeft);
        const prompt = encounterLine(switched.pending);
        if (method === 'field') {
            assert.match(prompt, /ON-FIELD SPOTTED.*RPG_SPOT/);
        } else {
            assert.match(prompt, /open a .* in this reply.*RPG_OPTIONS/);
            assert.doesNotMatch(prompt, /RPG_SPOT|"ambush":true/);
        }
    }
});

test('a 30% roll hits about 30% of the time', () => {
    const rules = resolveEncounterRules({ mode: 'anywhere' });
    const rng = makeRng(7);
    let hits = 0;
    for (let i = 0; i < 5000; i++) if (rollEncounter(rules, rng).hit) hits++;
    assert.ok(hits > 1350 && hits < 1650, `hits ${hits}`);
});

test('a hit is waiting after your message and the AI is told; a miss tells it nothing', () => {
    const hit = play([ai('Hello.'), user('We walk.')], always({ themes: 'Duel', pickGender: true }));
    const pending = hit.state.encounter.pending;
    assert.ok(pending);
    assert.equal(pending.theme, 'Duel');
    assert.match(pending.gender, /^(male|female)$/);
    const prompt = buildStatePrompt(hit.state, { encounter: { zone: null } });
    if (pending.ambush) {
        assert.match(prompt, /RANDOM ENCOUNTER: open a NORMAL BATTLE in this reply with (1 enemy|2 enemies|3 enemies|4 enemies|a horde)/);
        assert.match(prompt, /"ambush":true/);
    } else {
        assert.equal(pending.onField, true);
        assert.ok(pending.lurkTurns >= 2 && pending.lurkTurns <= 4);
        assert.match(prompt, /RANDOM ENCOUNTER: ON-FIELD SPOTTED \(\d+ turns until leaving\): introduce (1 enemy|2 enemies|3 enemies|4 enemies|a horde)/);
        assert.match(prompt, /RPG_SPOT/);
    }
    assert.match(prompt, /theme is "Duel"/);
    assert.doesNotMatch(buildStatePrompt(hit.state), /RANDOM ENCOUNTER:/);

    // An old saved direct start must still skip the spotting phase.
    const classic = play([ai('Hello.'), userRolled(true, rolled({ ambush: false }))], always());
    const classicPrompt = buildStatePrompt(classic.state, { encounter: { zone: null } });
    assert.equal(classic.state.encounter.pending.onField, undefined);
    assert.match(classicPrompt, /RANDOM ENCOUNTER: open a NORMAL BATTLE in this reply with (1 enemy|2 enemies|3 enemies|4 enemies|a horde)/);

    const miss = play([ai('Hello.'), user('We walk.')], never());
    assert.equal(miss.state.encounter.pending, null);
    assert.doesNotMatch(buildStatePrompt(miss.state, { encounter: { zone: null } }), /RANDOM ENCOUNTER:/);
});

test('the fight that starts takes the theme and keeps it in every combat block', () => {
    const { state } = play([ai('Hello.'), user('We walk.'), ai(`Glep leaps out! ${encounterTag}`)], always({ themes: 'Duel' }));
    assert.equal(state.combat.theme, 'Duel');
    assert.equal(state.combat.random, true);
    assert.equal(state.encounter.pending, null);
    assert.match(buildStatePrompt(state), /Encounter theme: Duel \(keep it until the fight ends\)/);
});

test('no rolls during a fight, and a rest after it', () => {
    const rules = always({ cooldown: 2 });
    const chat = [ai('Hello.'), user('a'), ai(`Fight! ${encounterTag}`), user('[FIGHT → Glep] I strike!'), ai(`Glep drops! ${killTag}`), user('c')];
    let r = play(chat, rules);
    assert.equal(r.state.combat, null);
    assert.equal(r.state.encounter.pending, null, 'no roll right after the fight');
    chat.push(ai('Calm.'), user('d'));
    r = play(chat, rules);
    assert.equal(r.state.encounter.pending, null, 'one calm reply is not enough');
    chat.push(ai('Calmer.'), user('e'));
    r = play(chat, rules);
    assert.ok(r.state.encounter.pending, 'rolls again after two calm replies');
    const mid = play(chat.slice(0, 4), rules);
    assert.equal(mid.state.encounter.pending, null);
});

test('a held encounter is asked again once, then dropped', () => {
    const rules = always();
    const chat = [ai('Hello.'), user('a')];
    const first = play(chat, rules).state.encounter.pending;
    chat.push(ai('A tearful goodbye.'), user('b'));
    const held = play(chat, rules).state.encounter.pending;
    assert.equal(held.at, first.at, 'same encounter, not a new roll');
    assert.equal(held.waited, 1);
    const anywhereLine = encounterLine(held, null);
    assert.match(anywhereLine, /interrupt/);
    assert.match(encounterLine({ ...held, interrupt: false }, null), /already held/);
    chat.push(ai('Still talking.'));
    assert.equal(play(chat, rules).state.encounter.pending, null);
});

test('swipes keep the roll; a resent message rolls again', () => {
    const rules = resolveEncounterRules({ mode: 'custom', chance: 50, anywhere: true, cooldown: 0 });
    const results = new Set();
    for (let i = 0; i < 40; i++) {
        const chat = [ai('Hello.'), user('We walk.', `date-${i}`)];
        results.add(Boolean(play(chat, rules).state.encounter.pending));
        const again = play([...chat, ai('One version.')], rules).state.encounter.pending;
        const swiped = play([...chat, ai('Another version.')], rules).state.encounter.pending;
        assert.deepEqual(again, swiped);
    }
    assert.equal(results.size, 2, 'different send dates give different rolls');
});

test('dangerous-places-only: skipped when safe, asked to judge when unknown', () => {
    const pending = { foes: '1 enemy', anywhere: false, interrupt: false, waited: 0 };
    assert.equal(encounterLine(pending, 'Safe'), '');
    assert.match(encounterLine(pending, null), /fire in dangerous places/i);
    assert.doesNotMatch(encounterLine(pending, 'Dangerous'), /fire in dangerous places/i);
    assert.match(encounterLine({ ...pending, anywhere: true }, 'Safe'), /RANDOM ENCOUNTER/);
});

test('encounters off: no state change and old chats replay the same', () => {
    const chat = [ai('Hello.'), user('a'), ai(`Fight! ${encounterTag}`)];
    const off = play(chat, null);
    assert.equal(off.state.encounter.pending, null);
    assert.equal(off.state.combat.theme, undefined);
});

test('NSFW battles: built-in themes minus the unticked, plus custom; replaces general list', () => {
    assert.equal(NSFW_THEMES.length, 44);
    assert.equal(NSFW_THEMES.find((t) => t.text === VANILLA_THEME).weight, 28);
    const list = nsfwThemeList({ off: ['foot fetish / foot worship', VANILLA_THEME], mine: 'Tickle fight x2' });
    assert.equal(list.length, 43);
    assert.ok(!list.some((t) => t.text === VANILLA_THEME));
    assert.deepEqual(list.at(-1), { text: 'Tickle fight', weight: 2 });
    const rules = resolveEncounterRules({ mode: 'anywhere', themes: 'General theme', pickGender: false }, { enabled: true, female: 50, off: [], mine: '' });
    assert.equal(rules.pickGender, true);
    assert.ok(!rules.themes.some((t) => t.text === 'General theme'));
    const off = resolveEncounterRules({ mode: 'anywhere', themes: 'General theme' }, { enabled: false });
    assert.deepEqual(off.themes, [{ text: 'General theme', weight: 1 }]);
});

test('NSFW battles: the male/female mix follows the slider', () => {
    const count = (female) => {
        const rules = { ...resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0 }, { enabled: true, female }) };
        const rng = makeRng(11);
        let women = 0;
        for (let i = 0; i < 2000; i++) if (rollEncounter(rules, rng).gender === 'female') women++;
        return women / 2000;
    };
    assert.equal(count(0), 0);
    assert.equal(count(100), 1);
    const mixed = count(70);
    assert.ok(mixed > 0.66 && mixed < 0.74, `share ${mixed}`);
});

test('a roll saved on the message wins over the current settings', () => {
    const saved = { roll: 4, hit: true, foes: '2 enemies', gender: 'female', theme: 'Saved theme', anywhere: true, interrupt: true };
    const chat = [ai('Hello.'), { mes: 'We walk.', is_user: true, send_date: 'x', extra: { momentum_encounter: saved } }];
    const rules = resolveEncounterRules({ mode: 'custom', chance: 0, anywhere: false, cooldown: 0, themes: 'Other' });
    const { state } = play(chat, rules);
    assert.equal(state.encounter.pending.theme, 'Saved theme');
    assert.equal(state.encounter.pending.anywhere, true);
    assert.equal(state.encounter.lastRoll.stored, true);
    chat[1].extra.momentum_encounter = { roll: 90, hit: false };
    assert.equal(play(chat, always()).state.encounter.pending, null);
    delete chat[1].extra;
    const fresh = play(chat, always({ themes: 'Fresh' })).state.encounter.lastRoll;
    assert.equal(fresh.at, 1);
    assert.equal(fresh.stored, false);
    assert.equal(fresh.result.theme, 'Fresh');
});

test('per-chat choices win over the settings; unknown values mean "use the settings"', () => {
    const settings = { ...ENCOUNTER_DEFAULTS, mode: 'normal', themes: 'Ghosts' };
    const nsfw = { ...NSFW_DEFAULTS, enabled: false, female: 80 };
    const same = chatEncounterSettings(settings, nsfw, null);
    assert.equal(same.overridden, false);
    assert.equal(same.encounters.mode, 'normal');

    const chaos = chatEncounterSettings(settings, nsfw, { encounters: 'chaos', nsfw: 'on' });
    assert.equal(chaos.overridden, true);
    assert.equal(chaos.encounters.mode, 'chaos');
    assert.equal(chaos.encounters.themes, 'Ghosts', 'everything else is kept');
    assert.equal(chaos.nsfw.enabled, true);
    assert.equal(chaos.nsfw.female, 80);
    assert.equal(resolveEncounterRules(chaos.encounters, chaos.nsfw).chance, 50);

    assert.equal(resolveEncounterRules(chatEncounterSettings(settings, nsfw, { encounters: 'off' }).encounters), null);
    assert.deepEqual(chatChoices({ encounters: 'sometimes', nsfw: true }), {
        encounters: 'default',
        encounterMethod: 'default',
        nsfw: 'default',
        battleLength: 'default',
        battleDensity: 'default',
    });
    const proseOverride = chatEncounterSettings(
        settings,
        nsfw,
        { battleLength: 'long', battleDensity: 'dense' },
        { battleLength: 'match', battleDensity: 'match' },
    );
    assert.equal(proseOverride.overridden, true);
    assert.equal(proseOverride.battleLength, 'long');
    assert.equal(proseOverride.battleDensity, 'dense');
    assert.equal(
        chatEncounterSettings(
            settings,
            nsfw,
            { battleLength: 'bogus', battleDensity: 'bogus' },
            { battleLength: 'adaptive_medium', battleDensity: 'full' },
        ).battleDensity,
        'full',
    );
    assert.equal(settings.mode, 'normal', 'the settings themselves are not changed');
});

const rolled = (extra = {}) => ({ roll: 5, hit: true, foes: '1 enemy', gender: 'female', theme: 'Rolled theme', anywhere: true, interrupt: false, tracked: true, ...extra });
const userRolled = (told, saved = rolled()) => ({ ...user('We walk.'), extra: { momentum_encounter: saved, ...(told ? { momentum_enc_told: 1 } : {}) } });

test('rolled encounter: a fight the AI was told to start takes the theme and foeGender', () => {
    const { state } = play([ai('Hello.'), userRolled(true), ai(`Glep leaps out! ${encounterTag}`)], never());
    assert.equal(state.combat.theme, 'Rolled theme');
    assert.equal(state.combat.foeGender, 'female');
    assert.equal(state.combat.random, true);
    assert.match(buildStatePrompt(state), /Encounter theme: Rolled theme \(female foe\)/);
});

test('rolled encounter: a fight the AI was never told about does not take the theme', () => {
    const { state } = play([ai('Hello.'), userRolled(false), ai(`Jimble challenges you! ${encounterTag}`)], never());
    assert.ok(state.combat);
    assert.equal(state.combat.theme, undefined);
    assert.equal(state.combat.foeGender, undefined);
    assert.ok(!state.combat.random);
    assert.equal(state.encounter.pending, null);
});

test('rolled encounter: "random": false keeps the player\'s own fight theme-free', () => {
    for (const flag of [false, 'false', 'no']) {
        const tagged = tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Jimble' }], random: flag });
        const { state } = play([ai('Hello.'), userRolled(true), ai(`You punch Jimble. ${tagged}`)], never());
        assert.equal(state.combat.theme, undefined, String(flag));
        assert.ok(!('notRandom' in state.combat));
    }
    const yes = tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Glep' }], random: true });
    assert.equal(play([ai('Hello.'), userRolled(true), ai(yes)], never()).state.combat.theme, 'Rolled theme');
});

test('NSFW: catch-all theme migration keeps legacy unticked names off', () => {
    assert.equal(VANILLA_THEME, 'Pervert that fits within context');
    assert.equal(NSFW_THEMES.find((t) => t.text === VANILLA_THEME)?.weight, 28);
    const old = 'Vanilla / whatever you feel fits within context';
    assert.deepEqual(migrateNsfwOff([old, 'scat / coprophilia', VANILLA_THEME]), [VANILLA_THEME, 'scat / coprophilia']);
    const themes = nsfwThemeList({ off: [old] }).map((t) => t.text);
    assert.ok(!themes.includes(VANILLA_THEME) && !themes.includes(old));
});

test('random encounter foe counts and horde threshold scale 1:1 with maxCompanions (3 -> up to 4 enemies & 5+ horde; 4 -> up to 5 enemies & 6+ horde)', () => {
    assert.deepEqual(
        foeCountsForCompanions(3).map((x) => x.text),
        [
            '1 enemy',
            '2 enemies',
            '3 enemies',
            '4 enemies',
            'a horde (5+ foes fought as one enemy, "size":"horde")',
        ],
    );
    assert.deepEqual(
        foeCountsForCompanions(4).map((x) => x.text),
        [
            '1 enemy',
            '2 enemies',
            '3 enemies',
            '4 enemies',
            '5 enemies',
            'a horde (6+ foes fought as one enemy, "size":"horde")',
        ],
    );
    assert.deepEqual(
        foeCountsForCompanions(0).map((x) => x.text),
        ['1 enemy', 'a horde (2+ foes fought as one enemy, "size":"horde")'],
    );

    // replayChat passes maxCompanions automatically to rollEncounter even if resolveEncounterRules was called without maxCompanions
    const seen4 = new Set();
    for (let i = 0; i < 120; i++) {
        const { state } = replayChat([ai('Hello.'), user('Walk.', `seed4-${i}`)], {
            pcName: 'Rowan',
            maxCompanions: 4,
            encounters: always(),
        });
        seen4.add(state.encounter.pending.foes);
    }
    assert.ok(seen4.has('5 enemies'), 'maxCompanions=4 rolls 5-enemy encounters');
    assert.ok(
        seen4.has('a horde (6+ foes fought as one enemy, "size":"horde")'),
        'maxCompanions=4 shifts horde threshold to 6+',
    );
});

test('uncapped story enemy levels (LV 1 PC vs LV 20 NPC), outnumbered party-size HP scaling, random encounter level variance, and stone/construct GUARDED traits', () => {
    // 1. Story enemy levels are uncapped: a LV 1 PC can encounter a LV 20 Royal Captain NPC!
    const storyChat = [
        ai('The Royal Captain blocks the gate. ' + tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Royal Captain', level: 20 }] })),
        user('[SKIP]'),
        ai('He swings lazily! ' + tag('SKIP', {}) + tag('ATTACK', { attacker: 'Royal Captain', target: 'Rowan', name: 'Pommel Check' })),
    ];
    const storyFight = replayChat(storyChat, { pcName: 'Rowan' }).state;
    const captain = storyFight.combat.enemies[0];
    assert.equal(storyFight.level, 1);
    assert.equal(captain.level, 20, 'Story enemy keeps uncapped LV 20 against LV 1 PC');
    assert.ok(captain.maxHp >= 52 && captain.maxHp <= 104, `LV 20 NORMAL BATTLE HP scales to [52, 104], got ${captain.maxHp}`);
    assert.match(buildStatePrompt(storyFight), /Royal Captain \[LV 20\]/);
    // Incoming full-hit damage reflects +19 LV gap (×2.52 on 6 base = 15 dmg)
    assert.equal(storyFight.combat.attacks[0].hits[0].damage, 15, 'LV 20 vs LV 1 (+19 LV = ×2.52) deals 15 full-hit damage');

    // 2. Outnumbered solo enemy HP scales up against multi-member parties (2v1 -> ×1.25, 4v1 -> ×1.75) while 1v1 stays ×1.0
    const soloCrag = replayChat(
        [ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Cragsworth', size: 'strong', level: 2 }] }))],
        { pcName: 'Kou' },
    ).state.combat.enemies[0];
    const duoCrag = replayChat(
        [
            ai(tag('JOIN', { name: 'Hana Kuroda', level: 2 })),
            ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Cragsworth', size: 'strong', level: 2 }] })),
        ],
        { pcName: 'Kou' },
    ).state.combat.enemies[0];
    assert.ok(soloCrag.maxHp >= 17 && soloCrag.maxHp <= 34, `1v1 LV 2 strong HP in [17, 34]: ${soloCrag.maxHp}`);
    assert.ok(duoCrag.maxHp >= 21 && duoCrag.maxHp <= 43, `2v1 LV 2 strong HP in [21, 43]: ${duoCrag.maxHp}`);

    // Stone-plated construct names automatically gain Armored: GUARDED
    const golem = replayChat(
        [ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Stoneclad Golem' }] }))],
        { pcName: 'Kou', enemyTraits: false },
    ).state.combat.enemies[0];
    assert.equal(golem.armored, true);
    assert.equal(golem.statuses.GUARDED, 2);

    // 3. Random encounters roll rookie / seasoned / veteran level variance & occasional solo MINI-BOSS, and engine enforces them from LV 2+ even if AI omits "tier"/"class"
    const rng = makeRng(42);
    const seenTiers = new Set();
    let miniBossCount = 0;
    for (let i = 0; i < 600; i++) {
        const r = rollEncounter(always(), rng);
        seenTiers.add(r.tier ?? 'peer');
        if (r.cls === 'MINI-BOSS') miniBossCount++;
    }
    assert.deepEqual([...seenTiers].sort(), ['peer', 'rookie', 'seasoned', 'veteran']);
    assert.ok(miniBossCount > 10 && miniBossCount < 80, `solo MINI-BOSS rolls ${miniBossCount}/600`);

    const savedVeteranMini = rolled({ tier: 'veteran', cls: 'MINI-BOSS', foes: '1 enemy' });
    const promptVet = encounterLine(savedVeteranMini, 'Dangerous');
    assert.match(promptVet, /RANDOM ENCOUNTER: open a MINI-BOSS in this reply with 1 enemy/);
    assert.match(promptVet, /threat tier is "veteran"/);

    // Fresh LV 1 PC stays protected on Turn 1, while LV 2+ PC gets the rolled MINI-BOSS at PC LV + 2 (LV 4)!
    const lv1Safe = play(
        [ai('Hello.'), userRolled(true, savedVeteranMini), ai(tag('ENCOUNTER', { enemies: [{ name: 'Wandering Boulder' }] }))],
        never(),
    ).state;
    assert.equal(lv1Safe.combat.cls, 'NORMAL BATTLE');
    assert.equal(lv1Safe.combat.enemies[0].level, 1);

    const enforced = replayChat(
        [ai('Hello.'), userRolled(true, savedVeteranMini), ai(tag('ENCOUNTER', { enemies: [{ name: 'Wandering Boulder' }] }))],
        { pcName: 'Rowan', encounters: never(), carry: { v: 1, level: 2, xp: 0 } },
    ).state;
    assert.equal(enforced.combat.random, true);
    assert.equal(enforced.combat.cls, 'MINI-BOSS');
    assert.equal(enforced.combat.enemies[0].level, 4, 'Rolled veteran random encounter spawns at PC LV 2 + 2 = LV 4');
});

test('On-Field Encounters: 10% sudden ambush (0% when ambushes off), 2–4 turn countdown, no overlapping rolls, RPG_EVADE, and pre-emptive Player Ambush', () => {
    // 1. One shared roll gives ~10% sudden starts, or 0% when automatic ambushes are disabled.
    const rngDefault = makeRng(314);
    let defaultAmbushes = 0;
    const lurkValues = new Set();
    for (let i = 0; i < 3000; i++) {
        const r = rollEncounter(always(), rngDefault);
        if (r.ambush) {
            defaultAmbushes++;
            assert.equal(r.onField, undefined);
        } else {
            assert.equal(r.onField, true);
            lurkValues.add(r.lurkTurns);
        }
    }
    assert.ok(defaultAmbushes > 230 && defaultAmbushes < 370, `10% sudden ambush rate: got ${defaultAmbushes}/3000`);
    assert.deepEqual([...lurkValues].sort(), [2, 3, 4], 'On-field lurk duration rolls 2, 3, or 4 turns');

    const noAmbushRules = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: true, cooldown: 0 }, null, { ambushes: false });
    const rngNoAmb = makeRng(99);
    for (let i = 0; i < 500; i++) {
        const r = rollEncounter(noAmbushRules, rngNoAmb);
        assert.equal(r.ambush, false);
        assert.equal(r.onField, true);
    }

    // The retired drawer checkbox cannot silently disable the combined setting.
    assert.deepEqual(always({ onField: false }), always());
    assert.deepEqual(always({ onField: true }), always());

    // 2. Full 3-turn On-Field countdown (spot -> lurk 3 -> lurk 2 -> final turn 1 -> moves on + breather cooldown)
    const savedOnField = rolled({
        foes: '2 enemies',
        theme: 'Scavenger Patrol',
        gender: 'male',
        ambush: false,
        onField: true,
        lurkTurns: 3,
        anywhere: false,
    });
    const rulesWithCooldown = resolveEncounterRules({ mode: 'custom', chance: 100, anywhere: false, cooldown: 4 });
    const chat = [
        ai('You step onto the ruined highway. ' + tag('SCENE', { location: 'Ruined Highway', zone: 'Dangerous', activity: 'Exploring' })),
        { ...user('We walk along the cracked asphalt.'), extra: { momentum_encounter: savedOnField, momentum_enc_told: 1 } },
    ];
    let res = replayChat(chat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(res.state.encounter.pending.spotted, false);
    assert.match(
        buildStatePrompt(res.state, { encounter: { zone: 'Dangerous' } }),
        /RANDOM ENCOUNTER: ON-FIELD SPOTTED \(3 turns until leaving\): introduce 2 enemies/,
    );

    // AI introduces the patrol on the field with RPG_SPOT (no battle started yet)
    chat.push(ai('Two armed scavengers patrol near an overturned bus ahead. ' + tag('SPOT', { foes: 'Highway Scavengers' })));
    res = replayChat(chat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(res.state.combat, null);
    assert.equal(res.state.encounter.pending.spotted, true);
    assert.equal(res.state.encounter.pending.label, 'Highway Scavengers');
    assert.equal(res.state.encounter.pending.turnsLeft, 3);
    assert.ok(res.events.get(2).some((e) => /Encounter spotted: Highway Scavengers \(3 turns until leaving\)/.test(e.text)));

    // Turn 1 of lurking: whispering/planning with a companion (Conversation) keeps the already-spotted patrol active & no new roll happens!
    chat.push(
        user('We crouch behind a rusted sedan and whisper a plan.', 'turn-1'),
        ai('You duck low while they kick at debris. ' + tag('SCENE', { activity: 'Conversation' })),
    );
    res = replayChat(chat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(res.state.encounter.pending.at, 1, 'Same spotted encounter — no overlapping sudden encounter rolled');
    assert.equal(res.state.encounter.pending.turnsLeft, 2);
    assert.match(
        buildStatePrompt(res.state, { encounter: { zone: 'Dangerous', activity: 'Conversation' } }),
        /RANDOM ENCOUNTER: ON-FIELD LURKING \(2 turns until leaving\): "Highway Scavengers"/,
    );

    // Turn 2 of lurking -> decrements to 1 turn left (FINAL TURN prompt)
    chat.push(user('We hold still behind the bumper.', 'turn-2'), ai('They start walking toward the overpass ramp.'));
    res = replayChat(chat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(res.state.encounter.pending.turnsLeft, 1);
    assert.match(
        buildStatePrompt(res.state, { encounter: { zone: 'Dangerous' } }),
        /RANDOM ENCOUNTER: ON-FIELD FINAL TURN \(1 turn until leaving\): "Highway Scavengers"/,
    );

    // Turn 3 (Final Turn): waiting them out clears the encounter and grants a 2-reply breather cooldown
    chat.push(user('We wait until they disappear up the ramp.', 'turn-3'), ai('The scavengers wander out of sight over the ridge.'));
    res = replayChat(chat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(res.state.encounter.pending, null, 'Spotted encounter leaves once countdown reaches 0');
    assert.ok(res.events.get(8).some((e) => /Highway Scavengers moved on\./.test(e.text)));

    // Next immediate message is protected by the breather cooldown (calm = 2 < cooldown 4)
    chat.push(user('We stand back up and check the bus.', 'post-breather-1'));
    res = replayChat(chat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(res.state.encounter.pending, null, 'Breather prevents an instant back-to-back roll on the very next turn');

    // 3. Sneaking away early via RPG_EVADE clears immediately
    const evadeChat = [
        ai(tag('SCENE', { location: 'Alley', zone: 'Dangerous', activity: 'Exploring' })),
        { ...user('We move forward.'), extra: { momentum_encounter: savedOnField, momentum_enc_told: 1 } },
        ai('Sentries ahead! ' + tag('SPOT', { foes: 'Alley Sentries' })),
        user('We slip through a side cellar window and bypass them completely.'),
        ai('You ghost into the next street unseen. ' + tag('EVADE', {})),
    ];
    const evaded = replayChat(evadeChat, { pcName: 'Aiko', encounters: rulesWithCooldown });
    assert.equal(evaded.state.encounter.pending, null);
    assert.ok(evaded.events.get(4).some((e) => /Evaded Alley Sentries!/.test(e.text)));

    // 4. Pre-emptive Player Ambush against a spotted On-Field Encounter (even if AI omits "playerAmbush":true)
    const ambushChat = [
        ai(
            tag('SCENE', { location: 'Depot', zone: 'Dangerous', activity: 'Exploring' }) +
                tag('GIVE', { item: 'Glock 19', slot: 'ranged', atk: 3, equip: true }),
        ),
        { ...user('We scout the depot.'), extra: { momentum_encounter: savedOnField, momentum_enc_told: 1 } },
        ai('Two raiders are looting crates ahead, backs turned.'), // No RPG_SPOT tag -> forgiving auto-spot!
        user('From behind cover, I ambush the lead raider and shoot him!'),
        ai(
            'Your shot catches him square in the shoulder before he can turn! ' +
                tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Depot Raider' }, { name: 'Loot Carrier' }] }) +
                tag('SHOOT', { actor: 'Aiko', target: 'Depot Raider', verdict: 'hit' }),
        ),
    ];
    const ambushed = replayChat(ambushChat, { pcName: 'Aiko', encounters: never() }).state;
    assert.ok(ambushed.combat, 'Combat opens from the spotted encounter');
    assert.equal(ambushed.combat.random, true, 'Inherits rolled encounter flag even turns after initial roll');
    assert.equal(ambushed.combat.theme, 'Scavenger Patrol', 'Inherits rolled encounter theme');
    assert.equal(ambushed.combat.foeGender, 'male', 'Inherits rolled encounter gender');
    assert.equal(ambushed.combat.playerAmbush, true, 'Stealth strike against spotted encounter grants Player Ambush');
    assert.ok(ambushed.party[0].momentum >= 40, `Aiko gets +25 ambush Momentum + shot Momentum (${ambushed.party[0].momentum})`);
    assert.ok(ambushed.combat.enemies[0].hp < ambushed.combat.enemies[0].maxHp, 'Opening shot damaged Depot Raider');
    assert.ok(ambushed.combat.enemies[1].statuses['OFF-BALANCE'] >= 1, 'Surprised foes start OFF-BALANCE');
    assert.deepEqual(ambushed.combat.acted, [], 'Free opening ambush shot leaves Round 1 player turn ready');
});



