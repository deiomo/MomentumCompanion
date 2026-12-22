import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMessage, createState, parseTags, replayChat } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (name, body) => `<!-- RPG_${name} ${JSON.stringify(body)} -->`;

test('parseTags ignores draft tags in <think> and [PLAN]/<details>, with fallback when sole tags sit inside [PLAN]', () => {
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

    // 3. Fallback: if a small model accidentally placed its ONLY tag inside <details> or [PLAN], it still resolves
    const misplacedOnlyInPlan =
        '<details>\n[PLAN]\n- give loot <!-- RPG_GOLD {"amount":25} -->\n[/PLAN]\n</details>\nYou pocket the coins.';
    const fallbackTags = parseTags(misplacedOnlyInPlan);
    assert.equal(fallbackTags.length, 1);
    assert.equal(fallbackTags[0].name, 'GOLD');
    assert.equal(fallbackTags[0].data.amount, 25);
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
        assert.ok(readmes.length >= 5, `${label}: README prompts preserved`);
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
