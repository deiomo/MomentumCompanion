import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, parseTags, replayChat } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (name, body) => `<!-- RPG_${name} ${JSON.stringify(body)} -->`;

test('parseTags ignores draft tags in <think> and [PLAN]/<details>, including sole tags inside [PLAN]', () => {
    // 1. Draft tags inside <think> / <thinking> are unconditionally ignored
    const withThinkDraft =
        '<think>Maybe <!-- RPG_FIGHT {"target":"Goblin","verdict":"miss"} -->? No, let it connect.</think>\n' +
        'Sol drives his blade home!\n' +
        '<!-- RPG_FIGHT {"target":"Goblin","verdict":"critical"} -->';
    const parsedThink = parseTags(withThinkDraft);
    assert.equal(parsedThink.length, 1);
    assert.equal(parsedThink[0].data.verdict, 'critical');

    // Unclosed <think> cut off at max_tokens never leaks half-baked draft tags
    assert.deepEqual(parseTags('<think>Drafting <!-- RPG_GOLD {"amount":9999} --> cut off'), []);

    // 2. Draft tag inside <details>[PLAN] is ignored when real tags appear outside
    const withPlanDraft =
        '<details><summary>Plan</summary>\n[PLAN]\n- draft: <!-- RPG_FIGHT {"target":"Goblin","verdict":"miss"} -->\n[/PLAN]\n</details>\n' +
        'The blow lands cleanly.\n<!-- RPG_FIGHT {"target":"Goblin","verdict":"hit"} -->';
    const parsedPlan = parseTags(withPlanDraft);
    assert.equal(parsedPlan.length, 1);
    assert.equal(parsedPlan[0].data.verdict, 'hit');

    // 3. A draft cannot grant gold even when the model omits a final event.
    const misplacedOnlyInPlan =
        '<details>\n[PLAN]\n- give loot <!-- RPG_GOLD {"amount":25} -->\n[/PLAN]\n</details>\nYou pocket the coins.';
    assert.deepEqual(parseTags(misplacedOnlyInPlan), []);
});

test('forgiving pseudo-JSON and sloppy tag wrapper repair handles small-model formatting quirks', () => {
    const messyReply = [
        'You loot the armory and strike out.',
        // Single-quoted JSON with inner apostrophe in double quotes & Python booleans
        `<!-- RPG_GIVE {'item': "Warden's Blade", 'slot': 'weapon', 'atk': +4, 'heal': False, 'equip': True} -->`,
        // Unquoted keys, unquoted multi-word string & array barewords, trailing comma
        `<!-- RPG_EQUIP {item: Dragon Scale Mail, slot: armor, def: +3, resist: [BURNING, POISONED],} -->`,
        // Bulleted + backticked line tag with +number
        '* `RPG_GOLD {"amount": +15}`',
        // Bare zero-arg line tag without braces
        'RPG_REST',
        // Truncated closing brace + unclosed trailing HTML comment at max_tokens
        '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":["Goblin Scout"]',
    ].join('\n');

    const s = createState({ pcName: 'Sol' });
    s.party[0].hp = 5;
    applyMessage(s, { is_user: false, mes: messyReply }, 0);

    assert.equal(s.party[0].equipment.weapon?.name, "Warden's Blade");
    assert.equal(s.party[0].equipment.weapon?.atk, 4);
    assert.equal(s.party[0].equipment.armor?.name, 'Dragon Scale Mail');
    assert.equal(s.party[0].equipment.armor?.def, 3);
    assert.deepEqual(s.party[0].equipment.armor?.resist, ['BURNING', 'POISONED']);
    assert.equal(s.gold, 15);
    assert.equal(s.party[0].hp, s.party[0].maxHp, 'bare RPG_REST line restored HP');
    assert.equal(s.combat?.enemies[0]?.name, 'Goblin Scout', 'unclosed comment + missing } parsed cleanly');
});

test('pre-filled concrete prompt templates and literal placeholder fallbacks protect weak models that copy templates verbatim', () => {
    const s = createState({ pcName: 'Sol' });
    applyMessage(s, { is_user: false, mes: tag('ENCOUNTER', { enemies: ['Goblin'] }) }, 0);
    s.combat.enemies[0].hp = 50;
    s.combat.enemies[0].maxHp = 50;

    // 1. SKILL prompt pre-fills actual skill name, scope-matched effect ("damage"), and valid verdict ("clean")
    s.party[0].momentum = 25;
    applyMessage(s, { is_user: true, mes: '[SKILL Quick → Goblin] Firebolt' }, 1);
    const skillPrompt = buildStatePrompt(s);
    assert.match(skillPrompt, /"name":"Firebolt","effect":"damage","targets":\["Goblin"\],"verdict":"clean"/);
    // Attack prompt pre-fills actual foe ("Goblin") and standing party member ("Sol") instead of "foe name" / "standing member"
    assert.match(skillPrompt, /"attacker":"Goblin","name":"Strike","target":"Sol"/);
    assert.doesNotMatch(skillPrompt, /"foe name"|"standing member"/);

    // Even if a weak model echoes legacy placeholders ("name":"skill name","effect":"effect","verdict":"verdict",
    // "attacker":"foe name","target":"standing member", and dummy options ["idea A","idea B"]), all resolve cleanly!
    applyMessage(
        s,
        {
            is_user: false,
            mes:
                tag('SKILL', { actor: 'Sol', name: 'skill name', effect: 'effect', verdict: 'verdict' }) +
                tag('OPTIONS', { actor: 'Sol', options: ['idea A', 'idea B'] }) +
                tag('ATTACK', { attacker: 'foe name', name: 'move', target: 'standing member' }),
        },
        2,
    );
    assert.ok(s.combat.enemies[0].hp < 50, 'placeholder SKILL inferred damage effect and partial verdict');
    assert.equal(s.party[0].recent[0].name, 'Firebolt', 'placeholder skill name fell back to declared description');
    assert.equal(s.combat.options, null, 'dummy idea A / idea B options were filtered out');
    assert.equal(s.combat.phase, 'defense', 'placeholder ATTACK resolved to Goblin -> Sol');
    assert.equal(s.combat.attacks[0].attacker, 'Goblin');
    assert.equal(s.combat.attacks[0].hits[0].name, 'Sol');

    // 2. Defense prompt pre-fills valid "glancing" verdict, and literal "verdict" + "brief tactic" placeholders don't trigger repeated-habit penalties
    const defPrompt = buildStatePrompt(s);
    assert.match(defPrompt, /"verdict":"glancing"/);
    applyMessage(s, { is_user: true, mes: 'Sol raises his forearm to deflect the blow.' }, 3);
    applyMessage(
        s,
        {
            is_user: false,
            mes: tag('DEFEND', {
                results: [{ attacker: 'Goblin', target: 'Sol', verdict: 'verdict', move: 'brief tactic', varied: false }],
            }),
        },
        4,
    );
    assert.equal(s.combat.round, 2);
    assert.equal(s.combat.defenses.length, 0, 'placeholder "brief tactic" is not logged as a repeated habit');
});

test('forgiving small-model assist resolves a full multi-round battle to victory even when the model forgets every combat tag', () => {
    const chat = [
        { is_user: false, mes: 'A snarling bandit leaps out!\n' + tag('ENCOUNTER', { enemies: [{ name: 'Bandit', size: 'weak' }] }) },
    ];
    const opts = { pcName: 'Sol', forgiving: true };

    for (let step = 0; step < 20; step++) {
        const { state } = replayChat(chat, opts);
        if (!state.combat) break;
        if (state.combat.phase === 'player') {
            const useSkill = state.party[0].momentum >= 25;
            chat.push({
                is_user: true,
                mes: useSkill ? '[SKILL Quick → Bandit] Heavy Slash' : '[FIGHT → Bandit] Slash',
            });
            // Simulated 7B model writes pure narration and forgets RPG_FIGHT / RPG_SKILL AND RPG_ATTACK!
            chat.push({
                is_user: false,
                mes: 'Sol slashes across the Bandit, and the Bandit lunges back with a rusted knife!',
            });
        } else if (state.combat.phase === 'defense') {
            chat.push({ is_user: true, mes: 'Sol sidesteps the knife.' });
            // Simulated 7B model writes pure narration and forgets RPG_DEFEND!
            chat.push({
                is_user: false,
                mes: 'Sol twists clear as the blade grazes his coat, resetting his stance for the next exchange.',
            });
        }
    }

    const cache = {};
    const cached = replayChat(chat, { ...opts, cache });
    const clean = replayChat(chat, opts);
    assert.deepEqual(cached.state, clean.state, 'cached vs uncached parity holds with forgiving auto-recovery');
    assert.equal(clean.state.combat, null, 'battle completed to victory without a single combat tag after ENCOUNTER');
    assert.equal(clean.state.aftermath?.outcome, 'victory');
    assert.ok(clean.state.xp > 0 && clean.state.gold > 0);
});

test('Scene Plan and Custom CoTs pause during combat, inline sheets gate out when World Trackers are active, and README prompts remain intact', (t) => {
    const presets = [
        ['Unlimited', loadPreset()],
        ['Simple', loadSimplePreset()],
    ].filter(([, p]) => p);
    if (!presets.length) return t.skip('MomentumRPG presets not present');

    const storyState = createState({ pcName: 'Sol' });
    const combatState = createState({ pcName: 'Sol' });
    applyMessage(combatState, { is_user: false, mes: tag('ENCOUNTER', { enemies: ['Wolf'] }) }, 0);

    const storyWithSheets = rulePhases(storyState, '', { sheets: true });
    const storyWorldTrackersOn = rulePhases(storyState, '', { sheets: false });
    const combatPhases = rulePhases(combatState);

    for (const [label, preset] of presets) {
        const byId = new Map(preset.prompts.map((p) => [p.identifier, p]));

        // 1. README prompts were preserved intact
        const readmes = preset.prompts.filter((p) => /READ\s*ME/i.test(p.name));
        assert.ok(readmes.length >= (label === 'Simple' ? 1 : 5), `${label}: README prompts preserved`);
        for (const r of readmes) {
            assert.ok(r.content.trim().length > 100, `${label}: ${r.name} content intact`);
        }

        // 2. Scene Plan and all 3 Custom CoTs are active in story and gated out in combat
        for (const id of [
            '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5',
            'b970bb09-5eed-4055-8d96-5c83f62c2351',
            '44971f64-16a4-45d5-a787-8a35be1313cc',
            'd454aeef-3639-40e8-80f1-4ab0a4cdb40f',
        ]) {
            const p = byId.get(id);
            if (!p) continue;
            assert.ok(gateText(p.content, storyWithSheets).trim().length > 0, `${label}: ${id} active in story`);
            assert.equal(gateText(p.content, combatPhases).trim(), '', `${label}: ${id} paused in combat`);
        }

        // 3. Inline prose sheets (momentum-sheet-*) and reply-struct sheet bullet gate out when World Trackers run
        for (const id of ['momentum-sheet-scene', 'momentum-sheet-alife', 'momentum-sheet-codex']) {
            const p = byId.get(id);
            assert.ok(gateText(p.content, storyWithSheets).trim().length > 0, `${label}: ${id} active when sheets=true`);
            assert.equal(
                gateText(p.content, storyWorldTrackersOn).trim(),
                '',
                `${label}: ${id} gated out when World Trackers run (sheets=false)`,
            );
            assert.equal(gateText(p.content, combatPhases).trim(), '', `${label}: ${id} gated out in combat`);
        }

        const replyStruct = byId.get('momentum-reply-struct');
        assert.match(gateText(replyStruct.content, storyWithSheets), /write enabled hidden sheets/);
        assert.doesNotMatch(gateText(replyStruct.content, storyWorldTrackersOn), /write enabled hidden sheets/);
        assert.match(gateText(replyStruct.content, storyWorldTrackersOn), /follow with story prose/);
    }
});

test('forgiving defense recovers per-member verdicts from [PLAN] and spotless prose instead of forcing glancing, and Gravel Grind / Spear Thrust do not false-trigger AROUSED', () => {
    const setupCragsworth = () => {
        const s = createState({ pcName: 'Kou', forgiving: true, nsfw: true });
        applyMessage(s, { is_user: false, mes: tag('JOIN', { name: 'Hana Kuroda', level: 2 }) }, 0);
        s.level = 2;
        s.party[0].level = 2;
        s.party[0].maxHp = 24;
        s.party[0].lvBonus = 4;
        s.party[0].hp = 21;
        s.party[1].maxHp = 22;
        s.party[1].lvBonus = 4;
        s.party[1].hp = 19;
        applyMessage(
            s,
            { is_user: false, mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Cragsworth', size: 'strong' }] }) },
            1,
        );
        s.party[0].momentum = 15;
        s.party[1].momentum = 15;
        s.combat.acted = ['Kou', 'Hana Kuroda'];
        s.combat.phase = 'enemy';
        applyMessage(
            s,
            { is_user: false, mes: tag('ATTACK', { attacker: 'Cragsworth', name: 'Gravel Grind Sweep', target: 'ALL' }) },
            2,
        );
        applyMessage(s, { is_user: true, mes: 'Kou and Hana split apart and dive clear to either side!' }, 3);
        return s;
    };

    // 1. Defense prompt places <!-- RPG_DEFEND ... --> at the very end so models do not stop early
    const defPrompt = buildStatePrompt(setupCragsworth(), {
        presetPrompts: [{ identifier: '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5', enabled: true, content: '## rule: scene plan' }],
    });
    assert.match(defPrompt.trim(), /<!-- RPG_DEFEND \{.*\} -->$/);

    // 2. Exact Swipe 0 reproduction: [PLAN] + spotless prose say clean dodge, RPG_DEFEND tag omitted -> BOTH resolve clean (0 dmg, no AROUSED)
    const swipe0 = setupCragsworth();
    applyMessage(
        swipe0,
        {
            is_user: false,
            mes:
                '[PLAN]\n' +
                'Verdicts: clean dodge for Kou (21/24 HP left — ALIVE & fighting) and clean dodge for Hana Kuroda (19/22 HP left — ALIVE & fighting).\n' +
                'Next: Cragsworth skids past in a cloud of dust; stop cleanly before the next player turn.\n' +
                '[/PLAN]\n' +
                'You throw yourself left in a tight, nimble dive across the packed dirt road, rolling clear of the boulder. ' +
                'Hana dives sideways, landing cleanly beside her dropped notepad without a single scratch as Cragsworth barrels right through the empty space between you both.',
        },
        4,
    );
    assert.equal(swipe0.party[0].hp, 21, 'Kou took 0 damage on clean dodge');
    assert.equal(swipe0.party[1].hp, 19, 'Hana Kuroda took 0 damage on clean dodge');
    assert.equal(swipe0.party[0].momentum, 30, 'Kou gained +15 Momentum for clean dodge');
    assert.equal(swipe0.party[1].momentum, 30, 'Hana gained +15 Momentum for clean dodge');
    assert.equal(swipe0.party[0].statuses.AROUSED, undefined);
    assert.equal(swipe0.party[1].statuses.AROUSED, undefined);

    // 3. Tagless spotless prose WITHOUT [PLAN] also recovers clean instead of glancing
    const proseClean = setupCragsworth();
    applyMessage(
        proseClean,
        {
            is_user: false,
            mes:
                'You roll clear of the heavy curve while Hana lands cleanly beside her notepad without a single scratch, ' +
                'and Cragsworth barrels right through the empty space between you both.',
        },
        4,
    );
    assert.equal(proseClean.party[0].hp, 21);
    assert.equal(proseClean.party[1].hp, 19);

    // 4. Exact Swipe 1 reproduction: grazing prose (and "stop cleanly" in [PLAN] must not pollute glancing!) -> glancing 3 dmg, BLINDED (from Gravel/dust) instead of false AROUSED on "Grind"
    const swipe1 = setupCragsworth();
    applyMessage(
        swipe1,
        {
            is_user: false,
            mes:
                '[PLAN]\n' +
                'Verdicts: glancing graze for Kou (18/24 HP left) and glancing graze for Hana (16/22 HP left); stop cleanly before next turn.\n' +
                '[/PLAN]\n' +
                'His warm sandstone flanks graze straight past both of you on the follow-through—rough grit scraping against your hoodie.',
        },
        4,
    );
    assert.equal(swipe1.party[0].hp, 18);
    assert.equal(swipe1.party[1].hp, 16);
    assert.equal(swipe1.party[0].statuses.AROUSED, undefined, 'Gravel Grind Sweep no longer false-matches AROUSED');
    assert.equal(swipe1.party[0].statuses.BLINDED, 1, 'Gravel Grind Sweep inflicts BLINDED instead of AROUSED');

    // 5. Mixed per-member [PLAN] verdicts (Kou clean, Hana glancing) resolve individually
    const mixed = setupCragsworth();
    applyMessage(
        mixed,
        {
            is_user: false,
            mes:
                '[PLAN]\nKou: clean dodge (21/24 HP left) | Hana Kuroda: glancing hit (16/22 HP left). Clean stop.\n[/PLAN]\n' +
                'Kou vaults clear while the boulder clips Hana on the turn.',
        },
        4,
    );
    assert.equal(mixed.party[0].hp, 21, 'Kou resolved as clean');
    assert.equal(mixed.party[1].hp, 16, 'Hana resolved as glancing');
});

test('parseTags handles large malformed apostrophe and whitespace comments without quadratic slowdown', () => {
    const ws = ' '.repeat(16000);
    const apostrophes = `<!-- RPG_STATUS {note: ${"it's ".repeat(3000)}} -->`;
    const spaced = `<!-- RPG_STATUS {a:${ws}'x${ws}'} -->`;
    const started = performance.now();
    const parsedA = parseTags(apostrophes);
    const parsedB = parseTags(spaced);
    const elapsed = performance.now() - started;
    assert.equal(parsedA.length, 1);
    assert.equal(parsedB.length, 1);
    assert.ok(elapsed < 500, `expected linear parse under 500ms, took ${elapsed.toFixed(1)}ms`);
});
