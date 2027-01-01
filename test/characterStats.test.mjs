import test from 'node:test';
import assert from 'node:assert/strict';

import {
    applyMessage,
    createState,
    memberEffectiveStats,
    memberFightPower,
    parseFixCommand,
    replayChat,
    snapshotState,
} from '../modules/engine/core.js';
import * as R from '../modules/engine/rules.js';
import { HYBRID_COMBAT_DEFAULTS } from '../modules/engine/interpretation.js';
import { previewRuleChanges, ruleChanges, turnRules } from '../modules/engine/turnRules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { renderHud, removeHud } from '../modules/engineHud.js';

const tag = (name, body) => `<!-- RPG_${name} ${JSON.stringify(body)} -->`;

function play(options = {}) {
    const state = createState({ pcName: 'Sol', ...options });
    let idx = 0;
    return {
        state,
        user(mes, extra = undefined) {
            return applyMessage(state, { is_user: true, mes, ...(extra ? { extra } : {}) }, idx++);
        },
        send(mes, extra = undefined) {
            return applyMessage(state, { is_user: false, mes, ...(extra ? { extra } : {}) }, idx++);
        },
        fix(cmdOrObj) {
            const fixObj = typeof cmdOrObj === 'string' ? parseFixCommand(cmdOrObj) : cmdOrObj;
            assert.ok(fixObj, `expected valid fix for ${JSON.stringify(cmdOrObj)}`);
            return applyMessage(state, { is_user: true, mes: '', is_system: true, extra: { momentum_fixes: [fixObj] } }, idx++);
        },
    };
}

test('STR / VIT / DEF / SPD budgets, presets, and auto level-up (+1 each per LV) preserve LV 1 baseline and custom spreads', () => {
    assert.deepEqual(R.defaultStatsForLv(1, 'balanced'), { str: 2, vit: 2, def: 2, spd: 2 });
    assert.equal(R.statBudgetForLv(1), 8);
    assert.equal(R.maxStatForLv(1), 5);
    assert.equal(R.statBudgetForLv(5), 24);
    assert.equal(R.maxStatForLv(5), 13);

    for (const lv of [1, 2, 3, 5, 10]) {
        for (const build of R.STAT_BUILDS) {
            const spread = R.defaultStatsForLv(lv, build);
            const sum = R.STAT_KEYS.reduce((a, k) => a + spread[k], 0);
            assert.equal(sum, R.statBudgetForLv(lv), `${build} @ LV ${lv} uses full budget`);
            for (const k of R.STAT_KEYS) {
                assert.ok(spread[k] >= 1 && spread[k] <= R.maxStatForLv(lv), `${build} @ LV ${lv} ${k}=${spread[k]} within bounds`);
            }
        }
    }

    // Specialized Striker at LV 1 (STR 5, VIT 1, DEF 1, SPD 1) levels up -> auto +1/+1/+1/+1 = 6/2/2/2 at LV 2
    const g = play();
    assert.deepEqual(g.state.party[0].stats, { str: 2, vit: 2, def: 2, spd: 2 });
    assert.equal(g.state.party[0].maxHp, 20);
    assert.equal(memberFightPower(g.state, g.state.party[0]), 1);

    g.fix('stats str 5 vit 1 def 1 spd 1');
    assert.deepEqual(g.state.party[0].stats, { str: 5, vit: 1, def: 1, spd: 1 });
    assert.equal(g.state.party[0].maxHp, 16, 'VIT 1 reduces Max HP by 4 (20 -> 16)');
    assert.equal(memberFightPower(g.state, g.state.party[0]), 7, 'PC STR 5 gives 1 + 2*(5-2) = 7 base ATK at LV 1');

    // Win a MINI-BOSS fight at LV 4 (Underdog XP = 25 * 1.6 = 40 XP -> LV 2!)
    g.send(tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Brute', level: 4 }] }));
    // Mid-battle stat edits are blocked cleanly
    const midFightWarn = g.fix('stats tank');
    assert.ok(midFightWarn.some((e) => /between battles/i.test(e.text)));
    assert.deepEqual(g.state.party[0].stats, { str: 5, vit: 1, def: 1, spd: 1 });

    g.state.combat.enemies[0].hp = 1;
    g.user('[FIGHT → Brute]');
    g.send(tag('FIGHT', { actor: 'Sol', target: 'Brute', verdict: 'hit' }));
    assert.equal(g.state.level, 2);
    assert.deepEqual(g.state.party[0].stats, { str: 6, vit: 2, def: 2, spd: 2 }, 'Level-up adds +1 to every stat automatically');
    assert.equal(g.state.party[0].maxHp, 20, 'VIT 1 -> 2 restores +4 Max HP (16 -> 20)');

    // Raising VIT back and forth when injured preserves HP ratio without free healing exploit
    g.fix('hp Sol 10');
    assert.equal(g.state.party[0].hp, 10);
    g.fix('stats vit -1');
    assert.equal(g.state.party[0].maxHp, 16);
    assert.equal(g.state.party[0].hp, 8);
    g.fix('stats vit +1');
    assert.equal(g.state.party[0].maxHp, 20);
    assert.equal(g.state.party[0].hp, 10, 'Toggling VIT -1/+1 does not grant free healing');
});

test('STR, VIT, DEF, and SPD each drive combat outcomes (attack/skill/item/counter, baseHp stability & DoT resist, DEF mitigation & ×0.4 guard, SPD Momentum & FLEE)', () => {
    // 1. STR comparison on FIGHT, SKILL, offensive ITEM, and counter-strike
    const balanced = play();
    const striker = play();
    striker.fix('stats str 5 vit 1 def 1 spd 1');

    balanced.fix('give Firebomb offense single');
    striker.fix('give Firebomb offense single');

    balanced.send(tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Golem' }] }));
    striker.send(tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Golem' }] }));
    balanced.state.combat.enemies[0].hp = 500;
    balanced.state.combat.enemies[0].maxHp = 500;
    striker.state.combat.enemies[0].hp = 500;
    striker.state.combat.enemies[0].maxHp = 500;

    // FIGHT
    balanced.user('[FIGHT → Golem]');
    striker.user('[FIGHT → Golem]');
    balanced.send(tag('FIGHT', { actor: 'Sol', target: 'Golem', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Golem', target: 'Sol', name: 'Smash' }));
    striker.send(tag('FIGHT', { actor: 'Sol', target: 'Golem', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Golem', target: 'Sol', name: 'Smash' }));
    const balFightDmg = 500 - balanced.state.combat.enemies[0].hp;
    const strFightDmg = 500 - striker.state.combat.enemies[0].hp;
    assert.equal(strFightDmg - balFightDmg, 6, 'STR 5 deals +6 more base FIGHT damage than STR 2');

    // Counter-strike during defense
    const balBeforeCounter = balanced.state.combat.enemies[0].hp;
    const strBeforeCounter = striker.state.combat.enemies[0].hp;
    balanced.user('parry and riposte');
    striker.user('parry and riposte');
    balanced.send(tag('DEFEND', { results: [{ attacker: 'Golem', target: 'Sol', verdict: 'counter', move: 'parry riposte' }] }));
    striker.send(tag('DEFEND', { results: [{ attacker: 'Golem', target: 'Sol', verdict: 'counter', move: 'parry riposte' }] }));
    assert.ok(
        strBeforeCounter - striker.state.combat.enemies[0].hp > balBeforeCounter - balanced.state.combat.enemies[0].hp,
        'STR 5 deals higher counter-strike damage than STR 2',
    );

    // Offensive ITEM
    const balBeforeItem = balanced.state.combat.enemies[0].hp;
    const strBeforeItem = striker.state.combat.enemies[0].hp;
    balanced.user('[ITEM → Golem] Firebomb');
    striker.user('[ITEM → Golem] Firebomb');
    balanced.send(tag('ITEM', { actor: 'Sol', item: 'Firebomb', target: 'Golem', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Golem', target: 'Sol', name: 'Smash' }));
    striker.send(tag('ITEM', { actor: 'Sol', item: 'Firebomb', target: 'Golem', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Golem', target: 'Sol', name: 'Smash' }));
    assert.equal(
        (strBeforeItem - striker.state.combat.enemies[0].hp) - (balBeforeItem - balanced.state.combat.enemies[0].hp),
        6,
        'STR 5 adds +6 damage to offensive consumables',
    );

    // 2. VIT & DEF: enemy % attack power stays anchored to base 20 HP (not inflated by VIT 5), DEF 5 mitigates + strengthens DEFEND to ×0.4, DEF 1 takes +5% fragile damage, VIT >= 4 reduces BURNING tick by 1
    const fragile = play({ baseMaxHp: 40 });
    const tank = play({ baseMaxHp: 40 });
    fragile.fix('stats str 5 vit 1 def 1 spd 1'); // maxHp = 36, baseHp = 40, DEF 1 -> ×1.05
    tank.fix('stats str 1 vit 2 def 4 spd 1'); // maxHp = 40, baseHp = 40, DEF 4 -> innate mitigation + Guard ×0.4

    fragile.send(tag('ENCOUNTER', { class: 'BOSS', enemies: ['Titan'] }));
    tank.send(tag('ENCOUNTER', { class: 'BOSS', enemies: ['Titan'] }));
    fragile.user('[DEFEND]');
    tank.user('[DEFEND]');
    fragile.send(tag('GUARD', {}) + tag('ATTACK', { attacker: 'Titan', target: 'Sol', name: 'Hammer' }));
    tank.send(tag('GUARD', {}) + tag('ATTACK', { attacker: 'Titan', target: 'Sol', name: 'Hammer' }));
    // Raw incoming attack hit damage is identical (60% of 40 baseHp = 24), proving VIT 1 didn't shrink enemy attack power
    assert.equal(fragile.state.combat.attacks[0].hits[0].damage, 24);
    assert.equal(tank.state.combat.attacks[0].hits[0].damage, 24);

    fragile.user('brace');
    tank.user('brace');
    fragile.send(tag('DEFEND', { results: [{ attacker: 'Titan', target: 'Sol', verdict: 'full', move: 'stumble' }] }));
    tank.send(tag('DEFEND', { results: [{ attacker: 'Titan', target: 'Sol', verdict: 'full', move: 'stumble' }] }));
    const fragileTaken = 36 - fragile.state.party[0].hp; // round(24 * 1.05 * 0.5) = 13
    const tankTaken = 40 - tank.state.party[0].hp; // round(24 * (1 - 3/23) * 0.4) = round(20.87 * 0.4) = 8
    assert.equal(fragileTaken, 13);
    assert.equal(tankTaken, 8);

    // High VIT (>= 4 at LV 1) reduces BURNING tick by -1 (min 1)
    const vitTank = play();
    vitTank.fix('stats str 1 vit 5 def 1 spd 1');
    assert.equal(vitTank.state.party[0].maxHp, 32);
    assert.equal(R.vitDotReduction(5, 1), 1);

    // 3. SPD: clean dodge grants +5 bonus Momentum at SPD 5 (+20 total vs +15 balanced, and +12 at SPD 1), and FLEE gets +1/+2 modifier
    const slow = play();
    const agile = play();
    slow.fix('stats str 3 vit 2 def 2 spd 1');
    agile.fix('stats str 1 vit 1 def 1 spd 5');

    slow.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: true, enemies: ['Wolf'] }) + tag('ATTACK', { attacker: 'Wolf', target: 'Sol', name: 'Bite' }));
    agile.send(tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: true, enemies: ['Wolf'] }) + tag('ATTACK', { attacker: 'Wolf', target: 'Sol', name: 'Bite' }));
    slow.user('sidestep');
    agile.user('sidestep');
    slow.send(tag('DEFEND', { results: [{ attacker: 'Wolf', target: 'Sol', verdict: 'clean', move: 'sidestep' }] }));
    agile.send(tag('DEFEND', { results: [{ attacker: 'Wolf', target: 'Sol', verdict: 'clean', move: 'sidestep' }] }));
    assert.equal(slow.state.party[0].momentum, 12, 'SPD 1 gets 15 - 3 = 12 Momentum on clean dodge');
    assert.equal(agile.state.party[0].momentum, 20, 'SPD 5 gets 15 + 5 = 20 Momentum on clean dodge');

    slow.user('[FLEE]');
    agile.user('[FLEE]');
    assert.equal(slow.state.combat.pending.fleeBonus, -1);
    assert.equal(agile.state.combat.pending.fleeBonus, 1);
    assert.equal(agile.state.combat.pending.roll - slow.state.combat.pending.roll, 2);
});

test('Two-layer qualitative AI build cues stay number-free, omit balanced builds, target only acting/defending members, and respect characterStats toggle', () => {
    const hybridOpts = { pcName: 'Sol', ...turnRules(HYBRID_COMBAT_DEFAULTS) };
    const s = createState(hybridOpts);

    // Balanced party -> 0 build tokens in prompt
    applyMessage(s, { is_user: false, mes: tag('JOIN', { name: 'Mira' }) }, 0);
    const balancedStory = buildStatePrompt(s);
    assert.doesNotMatch(balancedStory, /Builds:|Build cue/);

    // Specialize Sol as Striker (STR 4, VIT 1, DEF 1, SPD 2) and recruit Kael with "build":"agile"
    applyMessage(s, { is_user: true, mes: '', is_system: true, extra: { momentum_fixes: [parseFixCommand('stats Sol: striker')] } }, 1);
    applyMessage(s, { is_user: false, mes: tag('JOIN', { name: 'Kael', build: 'agile' }) }, 2);
    assert.deepEqual(memberEffectiveStats(s, s.party[2]), { str: 2, vit: 1, def: 1, spd: 4 });

    const specStory = buildStatePrompt(s);
    assert.match(specStory, /Builds: Sol is powerhouse, glass-jawed, fragile guard \| Kael is glass-jawed, fragile guard, agile/);
    assert.doesNotMatch(specStory, /Mira is/, 'Balanced Mira stays omitted from Builds line');

    // Start battle: Sol acts first (non-attack turn because Mira & Kael are still waiting!)
    applyMessage(s, { is_user: false, mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Raider'] }) }, 3);
    applyMessage(s, { is_user: true, mes: '[FIGHT → Raider]' }, 4);
    const solTurnPrompt = buildStatePrompt(s, { playerMessage: '[FIGHT → Raider]', tagPrefix: 'MOM_' });
    assert.match(solTurnPrompt, /Build cue · Sol \(powerhouse — brute force/);
    assert.doesNotMatch(solTurnPrompt, /Build cue · .*Kael/, 'Kael is not acting on Sol turn');
    assert.doesNotMatch(solTurnPrompt, /RPG_/, 'MOM_ prefix conversion stayed clean');
    const codeTurnPrompt = buildStatePrompt({ ...s, contextualCombat: false, codeAutoStatuses: true }, { playerMessage: '[FIGHT → Raider]', tagPrefix: 'MOM_' });
    assert.doesNotMatch(codeTurnPrompt, /RPG_ATTACK|MOM_ATTACK/, 'No attack tag leaked onto non-attack turn');

    // Verify Hybrid zero-number hygiene on Build lines
    const buildLines = solTurnPrompt.split('\n').filter((l) => /^Builds:|^Build cue/.test(l));
    assert.equal(buildLines.length, 2);
    for (const line of buildLines) {
        assert.doesNotMatch(line, /\d|[×%]/, `Build cue line must remain 100% number-free: ${line}`);
    }

    // Advance to Defense phase targeting ONLY Kael -> Defense build cue mentions Kael's agile/fragile traits, not Sol
    applyMessage(s, { is_user: false, mes: tag('FIGHT', { actor: 'Sol', target: 'Raider', verdict: 'miss' }) }, 5);
    applyMessage(s, { is_user: true, mes: '[SKIP]' }, 6);
    applyMessage(s, { is_user: false, mes: tag('SKIP', { actor: 'Mira' }) }, 7);
    applyMessage(s, { is_user: true, mes: '[SKIP]' }, 8);
    applyMessage(
        s,
        {
            is_user: false,
            mes: tag('SKIP', { actor: 'Kael' }) + tag('ATTACK', { attacker: 'Raider', target: 'Kael', name: 'Cleaver Swing' }),
        },
        9,
    );
    assert.equal(s.combat.phase, 'defense');
    const defPrompt = buildStatePrompt(s, { playerMessage: 'Kael backflips away!' });
    assert.match(defPrompt, /Build cue · Kael \(agile — widened dodge and footwork timing/);
    assert.doesNotMatch(defPrompt, /Build cue · .*Sol/, 'Untargeted Sol omitted from Defense build cue');
    assert.doesNotMatch(defPrompt, /RPG_ATTACK/, 'No RPG_ATTACK leaked into Defense phase');

    // Turning characterStats off hides all build cues and reverts fightPower to LV baseline
    s.characterStats = false;
    const statsOffPrompt = buildStatePrompt(s, { playerMessage: 'Kael backflips away!' });
    assert.doesNotMatch(statsOffPrompt, /Builds:|Build cue/);
    assert.equal(memberFightPower(s, s.party[0]), 1);
});

test('Companion custom stats persist across leave/rejoin, chat carry-over, turnRules snapshots, and HUD Party & Inventory buttons', () => {
    const chat = [
        {
            is_user: false,
            mes: tag('JOIN', { name: 'Lyra', level: 3, build: 'tank' }),
            extra: { momentum_fixes: [parseFixCommand('stats Sol: agile')] },
        },
        { is_user: false, mes: tag('LEAVE', { name: 'Lyra' }) },
        { is_user: false, mes: tag('JOIN', { name: 'Lyra' }) },
    ];
    const replayed = replayChat(chat, { pcName: 'Sol' }).state;
    assert.deepEqual(replayed.party[0].stats, { str: 2, vit: 1, def: 1, spd: 4 });
    assert.deepEqual(replayed.party[1].stats, R.defaultStatsForLv(3, 'tank'), 'Rejoining companion restores custom Tank stats');

    // Carry-over into a new chat preserves both Sol's and Lyra's custom stats
    const snap = snapshotState(replayed);
    const carried = replayChat([], { pcName: 'Sol', carry: snap }).state;
    assert.deepEqual(carried.party[0].stats, { str: 2, vit: 1, def: 1, spd: 4 });
    assert.deepEqual(carried.party[1].stats, R.defaultStatsForLv(3, 'tank'));

    // Saved turnRules freeze characterStats per turn when toggled later
    const fightChat = [
        {
            is_user: false,
            mes: 'An Ogre blocks the bridge!',
            extra: { momentum_fixes: [parseFixCommand('stats Sol: str 5 vit 1 def 1 spd 1')] },
        },
        {
            is_user: false,
            mes: tag('ENCOUNTER', { class: 'BOSS', enemies: ['Ogre'] }),
            extra: { momentum_fixes: [{ op: 'maxhp', target: 'Ogre', value: 100 }, { op: 'hp', target: 'Ogre', value: 100 }] },
        },
        { is_user: true, mes: '[FIGHT → Ogre]' },
        { is_user: false, mes: tag('FIGHT', { actor: 'Sol', target: 'Ogre', verdict: 'hit' }) },
    ];
    const frozenWithStats = previewRuleChanges(fightChat, ruleChanges(fightChat, { characterStats: true }));
    const ogreHpStatsOn = replayChat(frozenWithStats, { pcName: 'Sol', characterStats: false }).state.combat.enemies[0].hp;
    const ogreHpStatsOff = replayChat(fightChat, { pcName: 'Sol', characterStats: false }).state.combat.enemies[0].hp;
    assert.equal(ogreHpStatsOff - ogreHpStatsOn, 6, 'Saved turn snapshot preserves STR 5 (+6 damage) even after live characterStats is turned off');

    // HUD DOM test: STATS card renders presets, steppers, companion tabs, and hides when characterStats is false
    class FakeEl {
        constructor(tagName) {
            this.tagName = tagName.toUpperCase();
            this.className = '';
            this.id = '';
            this.title = '';
            this.disabled = false;
            this.dataset = {};
            this.attrs = {};
            this.style = { setProperty() {}, removeProperty() {} };
            this.children = [];
            this.parentElement = null;
            this.listeners = new Map();
            this._text = '';
            this.classList = {
                add: (...cls) => {
                    const set = new Set(this.className.split(/\s+/).filter(Boolean));
                    for (const c of cls) set.add(c);
                    this.className = [...set].join(' ');
                },
                remove: (...cls) => {
                    const set = new Set(this.className.split(/\s+/).filter(Boolean));
                    for (const c of cls) set.delete(c);
                    this.className = [...set].join(' ');
                },
                toggle: (c, force) => {
                    const has = this.classList.contains(c);
                    const next = force === undefined ? !has : Boolean(force);
                    if (next) this.classList.add(c);
                    else this.classList.remove(c);
                    return next;
                },
                contains: (c) => this.className.split(/\s+/).includes(c),
            };
        }
        get textContent() {
            return this._text + this.children.map((c) => c.textContent).join('');
        }
        set textContent(v) {
            this._text = String(v ?? '');
            this.children = [];
        }
        contains(node) {
            let cur = node;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        setAttribute(k, v) {
            this.attrs[k] = String(v);
        }
        append(...nodes) {
            for (const n of nodes) {
                if (!n) continue;
                if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((x) => x !== n);
                n.parentElement = this;
                this.children.push(n);
            }
        }
        prepend(...nodes) {
            for (const n of nodes.reverse()) {
                if (!n) continue;
                if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((x) => x !== n);
                n.parentElement = this;
                this.children.unshift(n);
            }
        }
        replaceChildren(...nodes) {
            this.children = [];
            this.append(...nodes);
        }
        remove() {
            if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
            this.parentElement = null;
        }
        addEventListener(ev, fn) {
            this.listeners.set(ev, fn);
        }
        click() {
            if (!this.disabled) this.listeners.get('click')?.({ detail: 1 });
        }
        focus() {
            globalThis.document.activeElement = this;
        }
        querySelector(sel) {
            return this.querySelectorAll(sel)[0] ?? null;
        }
        querySelectorAll(sel) {
            const out = [];
            const match = (node) => {
                if (sel.startsWith('#')) return node.id === sel.slice(1);
                if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
                const m = sel.match(/^\[data-momentum-key="(.+)"\]$/);
                if (m) return node.dataset.momentumKey === m[1];
                return false;
            };
            const walk = (n) => {
                for (const c of n.children) {
                    if (match(c)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
    }

    const body = new FakeEl('body');
    const host = new FakeEl('div');
    host.id = 'form_sheld';
    body.append(host);
    globalThis.document = {
        body,
        activeElement: null,
        createElement: (t) => new FakeEl(t),
        getElementById: (id) => (id === 'form_sheld' ? host : body.querySelector(`#${id}`)),
    };
    globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} };
    globalThis.CSS = { escape: (s) => s };

    try {
        const fixes = [];
        renderHud(carried, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
            onFix: (f) => fixes.push(f),
        });
        const hud = globalThis.document.getElementById('momentum-hud');
        hud.querySelector('[data-momentum-key="details"]').click();
        assert.match(hud.textContent, /▸ STATS · Sol/);

        // Click Striker preset and decrease SPD
        hud.querySelector('[data-momentum-key="stat-preset:Sol:striker"]').click();
        hud.querySelector('[data-momentum-key="stat-dec:Sol:spd"]').click();
        assert.deepEqual(fixes, [
            { op: 'stats', target: 'Sol', build: 'striker' },
            { op: 'stats', target: 'Sol', stat: 'spd', delta: -1 },
        ]);

        // When characterStats is false, STATS card disappears cleanly
        carried.characterStats = false;
        renderHud(carried, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
            onFix: (f) => fixes.push(f),
        });
        assert.doesNotMatch(hud.textContent, /▸ STATS/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Preset Skills: /momentum skill parsing, leave/rejoin & carry-over persistence, Party & Inventory card, and 1-click combat casting', () => {
    assert.deepEqual(parseFixCommand('skill strong all Flame Wave | Sweeping arc of fire'), {
        op: 'skill',
        action: 'add',
        target: 'PC',
        name: 'Flame Wave',
        tier: 1,
        scope: 'all',
        description: 'Sweeping arc of fire',
    });
    assert.deepEqual(parseFixCommand('skill Lyra: quick self Aegis Ward'), {
        op: 'skill',
        action: 'add',
        target: 'Lyra',
        name: 'Aegis Ward',
        tier: 0,
        scope: 'self',
        description: '',
    });
    assert.deepEqual(parseFixCommand('skill remove Flame Wave'), {
        op: 'skill',
        action: 'remove',
        target: 'PC',
        name: 'Flame Wave',
    });

    const chat = [
        {
            is_user: false,
            mes: tag('JOIN', { name: 'Lyra' }),
            extra: {
                momentum_fixes: [
                    parseFixCommand('skill quick Flame Slash | Blazing diagonal cut'),
                    parseFixCommand('skill strong all Inferno Nova | Scorch every foe'),
                    parseFixCommand('skill Lyra: quick self Shield Bash'),
                ],
            },
        },
        { is_user: false, mes: tag('LEAVE', { name: 'Lyra' }) },
        { is_user: false, mes: tag('JOIN', { name: 'Lyra' }) },
    ];
    const replayed = replayChat(chat, { pcName: 'Sol' }).state;
    assert.equal(replayed.party[0].skills.length, 2);
    assert.equal(replayed.party[1].skills.length, 1, 'Rejoining companion restores saved preset skills');
    assert.equal(replayed.party[1].skills[0].name, 'Shield Bash');

    // Carry-over into a new chat preserves preset skills
    const snap = snapshotState(replayed);
    const carried = replayChat([], { pcName: 'Sol', carry: snap }).state;
    assert.deepEqual(carried.party[0].skills.map((s) => s.name), ['Flame Slash', 'Inferno Nova']);
    assert.deepEqual(carried.party[1].skills.map((s) => s.name), ['Shield Bash']);

    // Start a battle with 50 Momentum on Sol and verify 1-click preset casting + Party & Inventory removal in HUD
    applyMessage(carried, { is_user: false, mes: tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: ['Raider', 'Scout'] }) }, 1);
    carried.party[0].momentum = 50;

    class FakeEl {
        constructor(tagName) {
            this.tagName = tagName.toUpperCase();
            this.className = '';
            this.id = '';
            this.title = '';
            this.disabled = false;
            this.value = '';
            this.dataset = {};
            this.attrs = {};
            this.style = { setProperty() {}, removeProperty() {} };
            this.children = [];
            this.parentElement = null;
            this.listeners = new Map();
            this._text = '';
            this.classList = {
                add: (...cls) => {
                    const set = new Set(this.className.split(/\s+/).filter(Boolean));
                    for (const c of cls) set.add(c);
                    this.className = [...set].join(' ');
                },
                remove: (...cls) => {
                    const set = new Set(this.className.split(/\s+/).filter(Boolean));
                    for (const c of cls) set.delete(c);
                    this.className = [...set].join(' ');
                },
                toggle: (c, force) => {
                    const has = this.classList.contains(c);
                    const next = force === undefined ? !has : Boolean(force);
                    if (next) this.classList.add(c);
                    else this.classList.remove(c);
                    return next;
                },
                contains: (c) => this.className.split(/\s+/).includes(c),
            };
        }
        get textContent() {
            return this._text + this.children.map((c) => c.textContent).join('');
        }
        set textContent(v) {
            this._text = String(v ?? '');
            this.children = [];
        }
        contains(node) {
            let cur = node;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        setAttribute(k, v) {
            this.attrs[k] = String(v);
        }
        getAttribute(k) {
            return this.attrs[k] ?? null;
        }
        append(...nodes) {
            for (const n of nodes) {
                if (!n) continue;
                if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((x) => x !== n);
                n.parentElement = this;
                this.children.push(n);
            }
        }
        prepend(...nodes) {
            for (const n of nodes.reverse()) {
                if (!n) continue;
                if (n.parentElement) n.parentElement.children = n.parentElement.children.filter((x) => x !== n);
                n.parentElement = this;
                this.children.unshift(n);
            }
        }
        replaceChildren(...nodes) {
            this.children = [];
            this.append(...nodes);
        }
        remove() {
            if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
            this.parentElement = null;
        }
        addEventListener(ev, fn) {
            this.listeners.set(ev, fn);
        }
        click() {
            if (!this.disabled) this.listeners.get('click')?.({ detail: 1 });
        }
        focus() {
            globalThis.document.activeElement = this;
        }
        querySelector(sel) {
            return this.querySelectorAll(sel)[0] ?? null;
        }
        querySelectorAll(sel) {
            const out = [];
            const match = (node) => {
                if (sel.startsWith('#')) return node.id === sel.slice(1);
                if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
                const m = sel.match(/^\[data-momentum-key="(.+)"\]$/);
                if (m) return node.dataset.momentumKey === m[1];
                return false;
            };
            const walk = (n) => {
                for (const c of n.children) {
                    if (match(c)) out.push(c);
                    walk(c);
                }
            };
            walk(this);
            return out;
        }
    }

    const body = new FakeEl('body');
    const host = new FakeEl('div');
    host.id = 'form_sheld';
    body.append(host);
    globalThis.document = {
        body,
        activeElement: null,
        createElement: (t) => new FakeEl(t),
        getElementById: (id) => (id === 'form_sheld' ? host : body.querySelector(`#${id}`)),
    };
    globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener: () => {}, removeEventListener: () => {} };
    globalThis.CSS = { escape: (s) => s };

    try {
        const sent = [];
        const fixes = [];
        renderHud(carried, {
            enabled: true,
            collapsed: false,
            send: (cmd, auto) => sent.push({ cmd, auto }),
            onToggle: () => {},
            onFix: (f) => fixes.push(f),
        });
        const hud = globalThis.document.getElementById('momentum-hud');
        // Open SKILL menu and 1-click cast Inferno Nova (Strong, All enemies)
        hud.querySelector('[data-momentum-key="cmd:SKILL"]').click();
        assert.match(hud.textContent, /★ Flame Slash/);
        assert.match(hud.textContent, /★ Inferno Nova · 50 → All enemies/);
        const infernoBtn = hud
            .querySelectorAll('.momentum-preset-cast')
            .find((b) => b.textContent.includes('Inferno Nova'));
        assert.ok(infernoBtn, 'Inferno Nova preset button rendered');
        infernoBtn.click();
        assert.equal(sent.length, 1);
        assert.equal(sent[0].cmd, '[SKILL Strong → All enemies] Sol: Inferno Nova — Scorch every foe');
        assert.equal(sent[0].auto, true);

        // Open Party & Inventory and click remove on Flame Slash
        if (!hud.textContent.includes('▸ PRESET SKILLS')) {
            hud.querySelector('[data-momentum-key="details"]').click();
        }
        assert.match(hud.textContent, /▸ PRESET SKILLS · Sol/);
        hud.querySelector('[data-momentum-key="rm-skill:Sol:Flame Slash"]').click();
        assert.deepEqual(fixes.at(-1), { op: 'skill', action: 'remove', target: 'Sol', name: 'Flame Slash' });
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

