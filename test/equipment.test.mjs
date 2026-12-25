import test from 'node:test';
import assert from 'node:assert/strict';
import {
    activeEnemies,
    applyMessage,
    canMoveToPosition,
    createState,
    currentActor,
    ensureEquipment,
    makeRng,
    memberAtkBonus,
    memberDefBonus,
    memberInflicts,
    memberRangedBonus,
    parseFixCommand,
    previewOutcome,
    replayChat,
    skillAttackMode,
    snapshotState,
} from '../modules/engine/core.js';
import * as M from '../modules/engine/momentum.js';
import * as R from '../modules/engine/rules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { renderHud, removeHud } from '../modules/engineHud.js';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';

const tag = (name, body) => `<!-- RPG_${name} ${JSON.stringify(body)} -->`;

function play(opts = {}) {
    const state = createState({ pcName: 'Sol', ...opts });
    let index = 0;
    const send = (mes, is_user = false, extra = undefined) =>
        applyMessage(state, { mes, is_user, ...(extra ? { extra } : {}) }, index++);
    return { state, send, user: (mes) => send(mes, true) };
}

test('hybrid gear assignment: AI stats clamp to balance limits, omitted stats roll deterministically, and locked stats persist', () => {
    const { state, send } = play();

    // 1. AI gives explicit stats exceeding caps -> clamped cleanly at LV 1 (weapon maxAtk = 10, armor maxDef = 5)
    send(
        tag('GIVE', {
            item: 'Overpowered Blade',
            slot: 'weapon',
            tier: 'epic',
            atk: 99,
            inflict: 'burning',
            chance: 99,
        }) +
            tag('GIVE', {
                item: ' Fortress Plate ',
                slot: 'armor',
                def: 99,
                resist: ['bleeding', 'poisoned'],
            }),
    );
    const blade = state.inventory.find((i) => i.name === 'Overpowered Blade');
    const plate = state.inventory.find((i) => i.name === 'Fortress Plate');
    assert.ok(blade && plate);
    assert.equal(blade.slot, 'weapon');
    assert.equal(blade.atk, 10);
    assert.equal(blade.inflict, 'BURNING');
    assert.equal(blade.chance, 75);
    assert.equal(blade.consumable, false);

    assert.equal(plate.slot, 'armor');
    assert.equal(plate.def, 5);
    assert.deepEqual(plate.resist, ['BLEEDING', 'POISONED']);

    // 2. AI omits stats -> engine assigns deterministic stats and infers thematic perks from name
    send(
        tag('GIVE', { item: 'Frostbite Dagger', slot: 'weapon' }) +
            tag('GIVE', { item: 'Antivenom Charm', slot: 'accessory', equip: true }) +
            tag('GIVE', { item: 'Brass Key' }) +
            tag('GIVE', { item: 'Health Potion', heal: true }),
    );
    const dagger = state.inventory.find((i) => i.name === 'Frostbite Dagger');
    assert.ok(dagger);
    assert.equal(dagger.slot, 'weapon');
    assert.ok(dagger.atk >= 1 && dagger.atk <= 2);
    assert.equal(dagger.inflict, 'CHILLED');

    // Antivenom Charm auto-equipped via equip: true
    const charm = state.party[0].equipment.accessory;
    assert.ok(charm);
    assert.equal(charm.name, 'Antivenom Charm');
    assert.ok(charm.resist.includes('POISONED'));
    assert.equal(
        state.inventory.find((i) => i.name === 'Antivenom Charm'),
        undefined,
    );

    // Ordinary story items & consumables remain non-gear
    assert.equal(state.inventory.find((i) => i.name === 'Brass Key')?.slot, undefined);
    assert.equal(state.inventory.find((i) => i.name === 'Health Potion')?.slot, undefined);

    // 3. Equipping, swapping, and re-acquiring preserves the original locked stats
    const lockedAtk = dagger.atk;
    send(tag('EQUIP', { item: 'Frostbite Dagger' }));
    assert.equal(state.party[0].equipment.weapon?.name, 'Frostbite Dagger');
    assert.equal(state.party[0].equipment.weapon?.atk, lockedAtk);

    // Swapping to Overpowered Blade returns Frostbite Dagger to inventory with locked stats intact
    send(tag('EQUIP', { item: 'Overpowered Blade' }));
    assert.equal(state.party[0].equipment.weapon?.name, 'Overpowered Blade');
    const returnedDagger = state.inventory.find((i) => i.name === 'Frostbite Dagger');
    assert.equal(returnedDagger?.atk, lockedAtk);
    assert.equal(returnedDagger?.inflict, 'CHILLED');

    // Even if the AI later emits RPG_GIVE for the same item with bogus numbers, locked stats never drift
    send(tag('GIVE', { item: 'Frostbite Dagger', slot: 'weapon', atk: 6, inflict: 'STUNNED' }));
    assert.equal(state.inventory.find((i) => i.name === 'Frostbite Dagger')?.qty, 2);
    assert.equal(state.inventory.find((i) => i.name === 'Frostbite Dagger')?.atk, lockedAtk);
    assert.equal(state.inventory.find((i) => i.name === 'Frostbite Dagger')?.inflict, 'CHILLED');
});

test('weapon ATK boosts FIGHT, SKILL, counter, and previewOutcome, and inflicts on-hit statuses', () => {
    const unarmed = play();
    const armed = play();

    unarmed.send('You step onto the bridge bare-handed.');
    armed.send(tag('EQUIP', { item: 'Glacial Greatsword', slot: 'weapon', atk: 5, inflict: 'CHILLED', chance: 75 }));
    assert.equal(memberAtkBonus(armed.state.party[0]), 5);
    assert.match(buildStatePrompt(armed.state), /Equipment: Sol \[weapon: Glacial Greatsword \(\+5 ATK, CHILLED 75%\)\]/);

    unarmed.send(tag('ENCOUNTER', { enemies: ['Golem'] }));
    armed.send(tag('ENCOUNTER', { enemies: ['Golem'] }));
    unarmed.state.combat.enemies[0].hp = 40;
    unarmed.state.combat.enemies[0].maxHp = 40;
    armed.state.combat.enemies[0].hp = 40;
    armed.state.combat.enemies[0].maxHp = 40;

    // 1. FIGHT damage scales by +5 weapon ATK
    unarmed.user('[FIGHT → Golem]');
    armed.user('[FIGHT → Golem]');
    unarmed.send(tag('FIGHT', { target: 'Golem', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Golem', target: 'Sol' }));
    armed.send(tag('FIGHT', { target: 'Golem', verdict: 'hit' }) + tag('ATTACK', { attacker: 'Golem', target: 'Sol' }));
    const unarmedDealt = 40 - unarmed.state.combat.enemies[0].hp;
    const armedDealt = 40 - armed.state.combat.enemies[0].hp;
    assert.equal(armedDealt - unarmedDealt, 5);

    // 2. Counter damage on defense also includes weapon ATK
    const hpBeforeCounterU = unarmed.state.combat.enemies[0].hp;
    const hpBeforeCounterA = armed.state.combat.enemies[0].hp;
    unarmed.user('Counter strike');
    armed.user('Counter strike');
    unarmed.send(tag('DEFEND', { results: [{ attacker: 'Golem', target: 'Sol', verdict: 'counter', move: 'parry' }] }));
    armed.send(tag('DEFEND', { results: [{ attacker: 'Golem', target: 'Sol', verdict: 'counter', move: 'parry' }] }));
    assert.ok(hpBeforeCounterA - armed.state.combat.enemies[0].hp > hpBeforeCounterU - unarmed.state.combat.enemies[0].hp);

    // 3. previewOutcome accurately accounts for weapon ATK on lethal threshold
    const fin = play();
    fin.send(tag('EQUIP', { item: 'Knight Blade', slot: 'weapon', atk: 6 }));
    fin.send(tag('ENCOUNTER', { enemies: ['Bandit'] }));
    // Minimum roll 1 + LV1 power 1 + weapon 6 = 8 damage on 'hit'
    fin.state.combat.enemies[0].hp = 8;
    fin.user('[FIGHT → Bandit]');
    const preview = previewOutcome(fin.state);
    assert.ok(preview?.killsOn.includes('hit'), 'weapon +6 ATK makes every hit lethal at 8 HP');
    assert.equal(preview?.endsFight, true);

    // 4. Weapon on-hit status infliction procs and escalates CHILLED -> STUNNED across swings
    const procGame = play();
    procGame.send(tag('EQUIP', { item: 'Rime Fang', slot: 'weapon', atk: 1, inflict: 'CHILLED', chance: 75 }));
    procGame.send(tag('ENCOUNTER', { enemies: ['Ogre'] }));
    procGame.state.combat.enemies[0].hp = 200;
    procGame.state.combat.enemies[0].maxHp = 200;
    let sawChillOrStun = false;
    for (let turn = 0; turn < 12; turn++) {
        procGame.user('[FIGHT → Ogre]');
        procGame.send(tag('FIGHT', { target: 'Ogre', verdict: 'critical' }));
        const st = procGame.state.combat.enemies[0].statuses;
        if (st.CHILLED > 0 || st.STUNNED > 0) {
            sawChillOrStun = true;
            break;
        }
        procGame.state.combat.phase = 'player';
        procGame.state.combat.acted = [];
    }
    assert.ok(sawChillOrStun, 'expected Rime Fang to inflict CHILLED/STUNNED');
});

test('armor and accessories reduce enemy hit damage and protect against resisted status effects', () => {
    const unarmored = play({ baseMaxHp: 50 });
    const armored = play({ baseMaxHp: 50 });

    // 5 DEF armor (-30%) + 3 DEF accessory (clamped to total MAX_TOTAL_DEF = 7 -> -42%)
    armored.send(
        tag('EQUIP', { item: 'Dragonscale Mail', slot: 'armor', def: 5, resist: ['BURNING', 'BLEEDING'] }) +
            tag('EQUIP', { item: 'Aegis Ring', slot: 'accessory', def: 3, resist: ['POISONED', 'BOUND'] }),
    );
    assert.equal(memberDefBonus(armored.state.party[0]), 7);

    // Status resistance blocks RPG_STATUS debuffs
    const statusEvents = armored.send(
        tag('STATUS', { target: 'Sol', status: 'BURNING', turns: 2 }) +
            tag('STATUS', { target: 'Sol', status: 'POISONED', turns: 2 }),
    );
    assert.equal(armored.state.party[0].statuses.BURNING, undefined);
    assert.equal(armored.state.party[0].statuses.POISONED, undefined);
    assert.ok(statusEvents.some((e) => /Dragonscale Mail protected against BURNING/i.test(e.text)));
    assert.ok(statusEvents.some((e) => /Aegis Ring protected against POISONED/i.test(e.text)));

    // Escalation CHILLED -> BOUND is blocked when BOUND is resisted
    armored.send(tag('STATUS', { target: 'Sol', status: 'CHILLED', turns: 2 }));
    assert.equal(armored.state.party[0].statuses.CHILLED, 2);
    const escEvents = armored.send(tag('STATUS', { target: 'Sol', status: 'CHILLED', turns: 2 }));
    assert.equal(armored.state.party[0].statuses.BOUND, undefined);
    assert.ok(escEvents.some((e) => /Aegis Ring protected against BOUND/i.test(e.text)));

    // Equipping a resisting item while already afflicted purges the active debuff immediately
    unarmored.send(tag('STATUS', { target: 'Sol', status: 'BURNING', turns: 3 }));
    assert.equal(unarmored.state.party[0].statuses.BURNING, 3);
    unarmored.send(tag('EQUIP', { item: 'Fireproof Cloak', slot: 'accessory', def: 1, resist: ['BURNING'] }));
    assert.equal(unarmored.state.party[0].statuses.BURNING, undefined);
    unarmored.send(tag('UNEQUIP', { slot: 'accessory' }));

    // Combat defense: BOSS full hit is 60% of 50 = 30, plus Claw inflicts BLEEDING (10% of 50 = 5 tick -> 35 total);
    // 7 DEF reduces 30 by 42% -> round(30 * 0.58) = 17, and Dragonscale Mail resists Claw's BLEEDING!
    unarmored.send(tag('ENCOUNTER', { class: 'BOSS', enemies: ['Wyrm'] }));
    armored.send(tag('ENCOUNTER', { class: 'BOSS', enemies: ['Wyrm'] }));
    unarmored.user('[SKIP]');
    armored.user('[SKIP]');
    unarmored.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Wyrm', target: 'Sol', name: 'Claw' }));
    armored.send(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Wyrm', target: 'Sol', name: 'Claw' }));
    unarmored.user('brace');
    armored.user('brace');
    unarmored.send(tag('DEFEND', { results: [{ attacker: 'Wyrm', target: 'Sol', verdict: 'full', move: 'stumble' }] }));
    armored.send(tag('DEFEND', { results: [{ attacker: 'Wyrm', target: 'Sol', verdict: 'full', move: 'stumble' }] }));

    assert.equal(50 - unarmored.state.party[0].hp, 35);
    assert.equal(50 - armored.state.party[0].hp, 17);
});

test('companion gear, /momentum fix commands, chat carry-over, and HUD Equip/Unequip buttons work end-to-end', () => {
    // 1. Slash command parser
    assert.deepEqual(parseFixCommand('give Flamebrand weapon rare atk 4 inflict burning equip'), {
        op: 'give',
        qty: 1,
        slot: 'weapon',
        tier: 'rare',
        atk: 4,
        inflict: 'BURNING',
        equip: true,
        item: 'Flamebrand',
    });
    assert.deepEqual(parseFixCommand('equip Lyra: Silver Mail armor def 3 resist bleeding,poisoned'), {
        op: 'equip',
        target: 'Lyra',
        slot: 'armor',
        def: 3,
        resist: ['BLEEDING', 'POISONED'],
        item: 'Silver Mail',
    });
    assert.deepEqual(parseFixCommand('unequip Lyra: armor'), {
        op: 'unequip',
        target: 'Lyra',
        slot: 'armor',
    });

    // 2. Apply fixes, companion gear return on RPG_LEAVE, and chat carry-over
    const chat = [
        {
            is_user: false,
            mes: tag('JOIN', { name: 'Lyra' }) + tag('GIVE', { item: 'Spare Buckler', slot: 'armor', def: 2 }),
            extra: {
                momentum_fixes: [
                    parseFixCommand('give Sunblade weapon rare atk 4 inflict burning equip'),
                    parseFixCommand('equip Lyra: Silver Mail armor def 3 resist bleeding'),
                ],
            },
        },
    ];
    const { state } = replayChat(chat, { pcName: 'Sol' });
    assert.equal(state.party[0].equipment.weapon?.name, 'Sunblade');
    assert.equal(state.party[0].equipment.weapon?.atk, 4);
    assert.equal(state.party[1].equipment.armor?.name, 'Silver Mail');
    assert.equal(state.party[1].equipment.armor?.def, 3);

    // Snapshot & carry into a new chat preserves equipped gear and unequipped gear stats
    const snap = snapshotState(state);
    const carried = replayChat([], { pcName: 'Sol', carry: snap }).state;
    assert.equal(carried.party[0].equipment.weapon?.name, 'Sunblade');
    assert.equal(carried.party[0].equipment.weapon?.inflict, 'BURNING');
    assert.equal(carried.party[1].equipment.armor?.name, 'Silver Mail');
    assert.deepEqual(carried.party[1].equipment.armor?.resist, ['BLEEDING']);
    assert.equal(carried.inventory.find((i) => i.name === 'Spare Buckler')?.def, 2);

    // If Lyra leaves the party, her Silver Mail returns to party inventory automatically
    applyMessage(carried, { is_user: false, mes: tag('LEAVE', { name: 'Lyra' }) }, 1);
    assert.equal(carried.inventory.find((i) => i.name === 'Silver Mail')?.def, 3);

    // 3. HUD Equipment panel & interactive Equip/Unequip buttons
    class FakeEl {
        constructor(t) {
            this.tagName = t.toUpperCase();
            this.id = '';
            this.className = '';
            this.dataset = {};
            this.style = {};
            this.attrs = {};
            this.children = [];
            this.parentElement = null;
            this.listeners = new Map();
            this._text = '';
        }
        get textContent() {
            return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text;
        }
        set textContent(v) {
            this._text = String(v ?? '');
            this.children = [];
        }
        get classList() {
            const self = this;
            const set = () => new Set(self.className.split(/\s+/).filter(Boolean));
            const save = (s) => {
                self.className = [...s].join(' ');
            };
            return {
                add: (...cls) => {
                    const s = set();
                    cls.forEach((c) => s.add(c));
                    save(s);
                },
                remove: (...cls) => {
                    const s = set();
                    cls.forEach((c) => s.delete(c));
                    save(s);
                },
                toggle: (c, force) => {
                    const s = set();
                    const on = force === undefined ? !s.has(c) : Boolean(force);
                    if (on) s.add(c);
                    else s.delete(c);
                    save(s);
                    return on;
                },
                contains: (c) => set().has(c),
            };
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
            if (this.parentElement)
                this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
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
    globalThis.window = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    globalThis.CSS = { escape: (s) => s };

    try {
        const fixes = [];
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
            onFix: (f) => fixes.push(f),
        });
        const hud = globalThis.document.getElementById('momentum-hud');
        hud.querySelector('[data-momentum-key="details"]').click();
        assert.match(hud.textContent, /EQUIPMENT/);
        assert.match(hud.textContent, /Sunblade/);
        assert.match(hud.textContent, /Spare Buckler ×1/);

        // Click Unequip on Sol's weapon and Equip on Spare Buckler
        hud.querySelector('[data-momentum-key="unequip:Sol:weapon"]').click();
        hud.querySelector('[data-momentum-key="equip:Spare Buckler"]').click();
        assert.deepEqual(fixes, [
            { op: 'unequip', target: 'Sol', slot: 'weapon' },
            { op: 'equip', target: 'Sol', item: 'Spare Buckler' },
        ]);

        // Switch equipment tab to Lyra and click Equip on Spare Buckler -> targets Lyra
        hud.querySelector('[data-momentum-key="eqtab:Lyra"]').click();
        assert.match(hud.textContent, /Silver Mail/);
        hud.querySelector('[data-momentum-key="equip:Spare Buckler"]').click();
        assert.deepEqual(fixes.at(-1), { op: 'equip', target: 'Lyra', item: 'Spare Buckler' });
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }

    // 4. Both presets mention equipment and locked weapon/armor/accessory stats in momentum-bridge
    for (const p of [loadPreset(), loadSimplePreset()]) {
        if (!p) continue;
        const bridge = p.prompts.find((x) => x.identifier === 'momentum-bridge');
        assert.match(bridge.content, /equipment/i);
        assert.match(bridge.content, /RPG_EQUIP/);
    }
});

test('equipment edge cases: string booleans, zero-fill JSON, unique transfers, hijack safety, name parsing, mid-turn preview parity, and carry-over sanitization', () => {
    // 1. String booleans ("false" / "true") & full-schema zero-filled story items
    const g1 = play();
    g1.send(
        tag('GIVE', { item: 'Iron Cuirass', slot: 'armor', def: 3, heal: 'false', cure: 'false', consumable: 'false' }) +
            tag('GIVE', { item: 'Brass Key', slot: null, atk: 0, def: 0, inflict: null, resist: [] }) +
            tag('EQUIP', { weapon: false, armor: 'Steel Plate', def: 4 }) +
            tag('STATUS', { target: 'Sol', status: 'POISONED', turns: 3 }) +
            tag('STATUS', { target: 'Sol', status: 'POISONED', remove: 'true' }),
    );
    const cuirass = g1.state.inventory.find((i) => i.name === 'Iron Cuirass');
    assert.equal(cuirass?.slot, 'armor');
    assert.equal(cuirass?.def, 3);
    assert.equal(cuirass?.consumable, false);
    assert.equal(g1.state.inventory.find((i) => i.name === 'Brass Key')?.slot, undefined);
    assert.equal(g1.state.party[0].equipment.armor?.name, 'Steel Plate');
    assert.equal(g1.state.party[0].equipment.weapon, null);
    assert.equal(g1.state.party[0].statuses.POISONED, undefined);

    // 2. Unique equipped gear transfers cleanly between companions without duplicating
    const g2 = play();
    g2.send(
        tag('JOIN', { name: 'Lyra' }) +
            tag('GIVE', { item: 'Unique Relic Ring', slot: 'accessory', def: 2, resist: ['BURNING'], equip: 'Sol' }),
    );
    assert.equal(g2.state.party[0].equipment.accessory?.name, 'Unique Relic Ring');
    assert.equal(g2.state.inventory.length, 0);
    g2.send(tag('EQUIP', { item: 'Unique Relic Ring', target: 'Lyra' }));
    assert.equal(g2.state.party[0].equipment.accessory, null);
    assert.equal(g2.state.party[1].equipment.accessory?.name, 'Unique Relic Ring');
    assert.equal(g2.state.inventory.length, 0);

    // 3. Generic 1-word items ("Sword") never hijack specific multi-word gear ("Legendary Flamebrand Sword")
    const g3 = play();
    g3.send(
        tag('GIVE', { item: 'Sword', slot: 'weapon', atk: 1 }) +
            tag('EQUIP', { item: 'Legendary Flamebrand Sword', atk: 5, inflict: 'BURNING' }) +
            tag('TAKE', { item: 'Cursed Demon Sword' }),
    );
    assert.equal(g3.state.party[0].equipment.weapon?.name, 'Legendary Flamebrand Sword');
    assert.equal(g3.state.party[0].equipment.weapon?.atk, 5);
    assert.equal(g3.state.inventory.find((i) => i.name === 'Sword')?.qty, 1);

    // 4. Plain story items upgrade cleanly in place when equipped or given gear stats
    const g4 = play();
    g4.send(tag('GIVE', { item: 'Ancient Ring', qty: 2 }));
    assert.equal(g4.state.inventory[0].slot, undefined);
    g4.send(tag('EQUIP', { item: 'Ancient Ring', def: 2, resist: ['RATTLED'] }));
    assert.equal(g4.state.party[0].equipment.accessory?.def, 2);
    assert.equal(g4.state.inventory.find((i) => i.name === 'Ancient Ring')?.slot, 'accessory');
    assert.equal(g4.state.inventory.find((i) => i.name === 'Ancient Ring')?.def, 2);

    // 5. /momentum slash command parser preserves item names containing Armor / Weapon / Rare / Epic / Cure
    assert.deepEqual(parseFixCommand('equip Leather Armor'), { op: 'equip', target: 'PC', item: 'Leather Armor' });
    assert.deepEqual(parseFixCommand('give Leather Armor def 3'), { op: 'give', qty: 1, def: 3, item: 'Leather Armor' });
    assert.deepEqual(parseFixCommand('equip Rare Jade Ring'), { op: 'equip', target: 'PC', item: 'Rare Jade Ring' });
    assert.deepEqual(parseFixCommand('give Rare Jade Ring def 2'), { op: 'give', qty: 1, def: 2, item: 'Rare Jade Ring' });
    assert.deepEqual(parseFixCommand('equip Epic Weapon'), { op: 'equip', target: 'PC', item: 'Epic Weapon' });
    assert.deepEqual(parseFixCommand('give Cure Potion heal 10'), { op: 'give', qty: 1, heal: 10, item: 'Cure Potion' });

    // 6. Mid-reply RPG_UNEQUIP / RPG_EQUIP before RPG_FIGHT defers until after the turn action so previewOutcome stays exact
    const g5 = play();
    g5.send(tag('EQUIP', { item: 'Knight Blade', slot: 'weapon', atk: 6 }) + tag('ENCOUNTER', { enemies: ['Bandit'] }));
    g5.state.combat.enemies[0].hp = 8;
    g5.user('[FIGHT → Bandit]');
    const preview = previewOutcome(g5.state);
    assert.ok(preview?.killsOn.includes('hit') && preview.endsFight);
    g5.send(tag('UNEQUIP', { slot: 'weapon' }) + tag('FIGHT', { target: 'Bandit', verdict: 'hit' }));
    assert.equal(g5.state.combat, null);
    assert.equal(g5.state.party[0].equipment.weapon, null);

    // 7. Corrupted carry-over drops 0/negative-qty inventory gear and sanitizes invalid slot/status fields
    const carried = replayChat([], {
        pcName: 'Sol',
        carry: {
            v: 1,
            level: 2,
            party: [
                {
                    name: 'Sol',
                    pc: true,
                    hp: 20,
                    maxHp: 24,
                    equipment: {
                        weapon: { name: 'Hellblade', slot: 'armor', tier: '__proto__', atk: 999, inflict: 'GUARDED' },
                        accessory: { name: 'None', slot: 'accessory', def: 2 },
                    },
                },
            ],
            inventory: [
                { name: 'Zero Gear', slot: 'armor', qty: 0, def: 3 },
                { name: 'Negative Gear', slot: 'weapon', qty: -4, atk: 2 },
                { name: 'Spare Shield', slot: 'armor', qty: 2, def: 3 },
            ],
        },
    }).state;
    assert.equal(carried.inventory.length, 1);
    assert.equal(carried.inventory[0].name, 'Spare Shield');
    assert.equal(carried.party[0].equipment.weapon?.slot, 'weapon');
    assert.equal(carried.party[0].equipment.weapon?.inflict, null);
    assert.equal(carried.party[0].equipment.accessory, null);
});

test('3,000-message multi-scenario equipment stress simulation preserves gear invariants, cached replay parity, and previewOutcome accuracy', () => {
    const rng = makeRng(20261222);
    const pick = (arr) => arr[Math.floor(rng() * arr.length)];
    const gearPool = [
        'Flamebrand Greatsword',
        'Frostbite Dagger',
        'Venomfang Spear',
        'Thunderclap Hammer',
        'Succubus Lash',
        'Dragonmail Cuirass',
        'Leather Armor',
        'Rare Jade Ring',
        'Fireproof Cloak',
        'Antivenom Ring',
        'Chastity Ribbon',
        'Sword',
        'Legendary Flamebrand Sword',
        '__proto__',
        'constructor',
        'None',
    ];
    const statusPool = [...R.ENEMY_STATUSES, ...R.NSFW_ENEMY_STATUSES, ...R.PARTY_DEBUFFS, ...R.NSFW_PARTY_DEBUFFS, 'GUARDED', 'FAKE'];

    const checkInvariants = (s, at) => {
        for (const item of s.inventory) {
            assert.ok(item.qty >= 1 && item.qty <= 999, `${at}: bad qty`);
            if (item.slot) {
                assert.ok(R.EQUIP_SLOTS.includes(item.slot), `${at}: bad slot`);
                assert.ok(R.EQUIP_TIERS.includes(item.tier), `${at}: bad tier`);
                assert.equal(item.consumable, false, `${at}: gear marked consumable`);
                assert.notEqual(item.inflict, 'GUARDED', `${at}: GUARDED inflict`);
            }
        }
        for (const m of s.party) {
            const eq = ensureEquipment(m);
            for (const slot of R.EQUIP_SLOTS) {
                const g = eq[slot];
                if (!g) continue;
                assert.equal(g.slot, slot, `${at}: wrong slot`);
                assert.equal(g.qty, 1, `${at}: equipped qty`);
                for (const st of g.resist ?? []) {
                    assert.equal(m.statuses[st], undefined, `${at}: active resisted status ${st}`);
                }
            }
            if (!s.nsfw) {
                for (const inf of memberInflicts(s, m)) {
                    assert.ok(!R.NSFW_ENEMY_STATUSES.includes(inf.status), `${at}: leaked NSFW inflict`);
                }
            }
        }
    };

    let chat = [];
    let carry = null;
    let cache = {};
    let tagCache = new WeakMap();
    let previewChecks = 0;

    for (let step = 0; step < 1500; step++) {
        const nsfw = step % 300 < 150;
        const opts = { pcName: 'Sol', baseMaxHp: 24, noGameOver: true, nsfw, carry };
        const { state: s } = replayChat(chat, { ...opts, cache, tagCache });
        checkInvariants(s, `step=${step}`);

        if (step > 0 && step % 500 === 0 && !s.combat) {
            carry = snapshotState(s);
            chat = [];
            cache = {};
            tagCache = new WeakMap();
            continue;
        }

        if (!s.combat) {
            chat.push({ is_user: true, mes: `Explore ${step}`, send_date: `d-${step}` });
            const tags = [];
            if (rng() < 0.5) {
                tags.push(
                    tag('GIVE', {
                        item: pick(gearPool),
                        slot: pick(['weapon', 'armor', 'accessory', 'ring', null, undefined]),
                        tier: pick(['common', 'uncommon', 'rare', 'epic', 'constructor', undefined]),
                        atk: pick([undefined, 0, 3, 99]),
                        def: pick([undefined, 0, 2, 50]),
                        inflict: pick(statusPool),
                        resist: [pick(statusPool)],
                        heal: pick([false, 'false', undefined]),
                        cure: pick([false, 'false', undefined]),
                        equip: rng() < 0.35 ? pick([true, 'true', 'false', pick(s.party).name]) : undefined,
                    }),
                );
            }
            if (rng() < 0.25) tags.push(tag('EQUIP', { item: pick(gearPool), target: pick(s.party).name }));
            if (rng() < 0.18) tags.push(tag('UNEQUIP', { slot: pick(['weapon', 'armor', 'accessory', 'all']), target: pick(s.party).name }));
            if (rng() < 0.15) tags.push(tag('STATUS', { target: pick(s.party).name, status: pick(statusPool), turns: 2 }));
            if (rng() < 0.1) tags.push(tag('JOIN', { name: pick(['Lyra', 'Bram', 'Kira']) }));
            if (rng() < 0.05 && s.party.length > 1) tags.push(tag('LEAVE', { name: pick(s.party.slice(1)).name }));
            if (rng() < 0.35) tags.push(tag('ENCOUNTER', { class: pick(R.BATTLE_CLASSES), enemies: [pick(['Orc', 'Wraith', 'Golem'])] }));
            chat.push({ is_user: false, mes: tags.join('\n') || 'Quiet road.' });
        } else if (s.combat.phase === 'player') {
            const actor = currentActor(s);
            const foe = pick(activeEnemies(s));
            const useSkill = actor.momentum >= 25 && !(actor.statuses.SILENCED > 0) && rng() < 0.4;
            chat.push({
                is_user: true,
                mes: useSkill ? `[SKILL Quick → ${foe.name}] Surge` : `[FIGHT → ${foe.name}] Strike`,
            });
            const mid = replayChat(chat, { ...opts, cache, tagCache }).state;
            const out = previewOutcome(mid);
            const verdict = useSkill ? pick(['clean', 'partial', 'fizzle']) : pick(['miss', 'glancing', 'hit', 'critical']);
            const actTag = useSkill
                ? tag('SKILL', { actor: actor.name, name: 'Surge', effect: 'damage', verdict })
                : tag('FIGHT', { actor: actor.name, target: foe.name, verdict });
            const swapTag = rng() < 0.15 ? tag('EQUIP', { item: pick(gearPool), target: actor.name, atk: 5 }) : '';
            const pre = rng() < 0.5 ? swapTag : '';
            const postSwap = pre ? '' : swapTag;
            const atkTags = activeEnemies(mid).map((f) => tag('ATTACK', { attacker: f.name, target: actor.name, name: 'Hit' }));
            chat.push({ is_user: false, mes: [pre, actTag, postSwap, ...atkTags].filter(Boolean).join('\n') });

            const after = replayChat(chat, { ...opts, cache, tagCache }).state;
            if (!useSkill && out) {
                previewChecks++;
                if (out.endsFight && out.killsOn.includes(verdict)) assert.equal(after.combat, null);
            }
            if (useSkill && out) {
                previewChecks++;
                if ((verdict === 'clean' && out.endsOnClean) || (verdict === 'partial' && out.endsOnPartial)) {
                    assert.equal(after.combat, null);
                }
            }
        } else if (s.combat.phase === 'defense') {
            chat.push({ is_user: true, mes: 'Parry' });
            const results = s.combat.attacks.flatMap((a) =>
                a.hits.map((h) => ({
                    attacker: a.attacker,
                    target: h.name,
                    verdict: pick(['full', 'glancing', 'clean', 'counter']),
                    move: `m-${step % 5}`,
                })),
            );
            chat.push({ is_user: false, mes: tag('DEFEND', { results }) });
        } else {
            chat.push({ is_user: true, mes: 'Wait' });
            chat.push({ is_user: false, mes: tag('ATTACK', { attacker: activeEnemies(s)[0].name, target: 'Sol' }) });
        }
    }

    const finalOpts = { pcName: 'Sol', baseMaxHp: 24, noGameOver: true, nsfw: true, carry };
    const cached = replayChat(chat, { ...finalOpts, cache, tagCache });
    const uncached = replayChat(chat, finalOpts);
    assert.deepEqual(cached.state, uncached.state);
    assert.deepEqual(cached.events, uncached.events);
    assert.ok(previewChecks > 50);
});

test('ranged weapon slot: auto-classification, non-stacking melee/ranged ATK & inflicts, SHOOT GUARDED pierce, SKILL mode detection, HUD SHOOT button, and carry-over', () => {
    const g = play();
    const pc = g.state.party[0];

    // 1. Auto-classification into ranged vs weapon, plus explicit slot and slash command
    g.send(
        tag('GIVE', { item: 'Iron Sword', atk: 4, inflict: 'BLEEDING', equip: true }) +
            tag('GIVE', { item: 'Flame Longbow', atk: 3, inflict: 'BURNING', equip: true }) +
            tag('GIVE', { item: 'Power Ring', slot: 'accessory', atk: 1, equip: true }) +
            tag('GIVE', { item: 'Flintlock Pistol', tier: 'uncommon' }),
    );
    assert.equal(pc.equipment.weapon?.name, 'Iron Sword');
    assert.equal(pc.equipment.ranged?.name, 'Flame Longbow');
    assert.equal(pc.equipment.ranged?.slot, 'ranged');
    assert.equal(pc.equipment.accessory?.name, 'Power Ring');
    const pistol = g.state.inventory.find((i) => i.name === 'Flintlock Pistol');
    assert.equal(pistol?.slot, 'ranged', 'pistol auto-classifies as ranged slot');

    // Non-stacking: melee uses weapon (4) + accessory (1) = 5; ranged uses ranged (3) + accessory (1) = 4
    assert.equal(memberAtkBonus(pc), 5);
    assert.equal(memberAtkBonus(pc, { mode: 'melee' }), 5);
    assert.equal(memberRangedBonus(pc), 4);
    assert.deepEqual(
        memberInflicts(g.state, pc, { mode: 'melee' }).map((p) => p.status),
        ['BLEEDING'],
    );
    assert.deepEqual(
        memberInflicts(g.state, pc, { mode: 'ranged' }).map((p) => p.status),
        ['BURNING'],
    );

    // SKILL attack mode chooses ranged on ranged keywords or weapon name, melee otherwise
    assert.equal(skillAttackMode(pc, 'Fire a piercing arrow through the gap'), 'ranged');
    assert.equal(skillAttackMode(pc, 'Loose a Flame Longbow volley'), 'ranged');
    assert.equal(skillAttackMode(pc, 'Slash across the knee'), 'melee');

    // /momentum equip & unequip parse ranged slot cleanly
    const eqCmd = parseFixCommand('equip Sol: Flintlock Pistol ranged atk 4');
    assert.equal(eqCmd.op, 'equip');
    assert.equal(eqCmd.slot, 'ranged');
    const uneqCmd = parseFixCommand('unequip Sol: ranged');
    assert.equal(uneqCmd.op, 'unequip');
    assert.equal(uneqCmd.slot, 'ranged');

    // 2. SHOOT command: pierces GUARDED at ×0.75 instead of melee's ×0.5, accepts RPG_FIGHT or RPG_SHOOT, and matches previewOutcome
    g.send(tag('ENCOUNTER', { enemies: [{ name: 'Shield Knight', guarded: true }] }));
    const foe = activeEnemies(g.state)[0];
    assert.ok(foe.statuses.GUARDED > 0);
    const startHp = foe.hp;

    g.send('[SHOOT → Shield Knight] Aim through the visor slit.', true);
    assert.equal(g.state.combat.pending.action, 'SHOOT');
    assert.equal(g.state.combat.pending.weapon, 'Flame Longbow');
    const shootRoll = g.state.combat.pending.roll;
    const shootPrompt = buildStatePrompt(g.state);
    assert.match(shootPrompt, /Ranged shot using Flame Longbow/i);
    assert.match(shootPrompt, /pierces GUARDED at ×0\.75/i);

    const expectedShootDmg = Math.max(1, Math.round((shootRoll + R.fightPower(1, true) + 4) * 1 * R.RANGED_GUARDED_MULT));
    const shootEvents = g.send(tag('FIGHT', { actor: 'Sol', target: 'Shield Knight', verdict: 'hit' }));
    assert.equal(startHp - foe.hp, expectedShootDmg, 'SHOOT applies ranged ATK + ×0.75 GUARDED pierce');
    assert.ok(shootEvents.some((e) => /shot Shield Knight with Flame Longbow/i.test(e.text)));
    assert.ok(shootEvents.some((e) => /ranged gear \+4/.test(e.detail ?? '') && /ranged pierce/.test(e.detail ?? '')));

    // Enemy turn + defense to start round 2, then verify RPG_SHOOT alias + lethal previewOutcome parity
    g.send(tag('ATTACK', { attacker: 'Shield Knight', target: 'Sol', name: 'Bash' }));
    g.send('Sidestep the shield', true);
    g.send(tag('DEFEND', { results: [{ attacker: 'Shield Knight', target: 'Sol', verdict: 'clean', move: 'sidestep' }] }));
    foe.hp = 2;
    g.send('[SHOOT → Shield Knight]', true);
    const preview = previewOutcome(g.state);
    assert.equal(preview?.action, 'SHOOT');
    assert.equal(preview?.endsFight, true);
    assert.ok(preview?.killsOn.includes('hit'));
    g.send(tag('SHOOT', { actor: 'Sol', target: 'Shield Knight', verdict: 'hit' }));
    assert.equal(g.state.combat, null, 'RPG_SHOOT alias resolves lethal SHOOT and ends combat');

    // 3. Invalid SHOOT when actor has no ranged weapon equipped
    const g2 = play();
    g2.send(tag('ENCOUNTER', { enemies: ['Goblin'] }));
    const warnEv = g2.send('[SHOOT → Goblin]', true);
    assert.equal(g2.state.combat.pending.invalid, true);
    assert.ok(warnEv.some((e) => /no ranged weapon equipped/i.test(e.text)));

    // 4. Carry-over preserves ranged slot
    const snap = snapshotState(g.state);
    assert.equal(snap.party[0].equipment.ranged?.name, 'Flame Longbow');
    const carried = replayChat([], { pcName: 'Sol', carry: snap }).state;
    assert.equal(carried.party[0].equipment.ranged?.name, 'Flame Longbow');
    assert.equal(carried.party[0].equipment.weapon?.name, 'Iron Sword');

    // 5. HUD shows SHOOT button only when ranged weapon is equipped and sends [SHOOT → Target]
    const makeEl = (tagName) => {
        const node = {
            tagName: tagName.toUpperCase(),
            id: '',
            className: '',
            textContent: '',
            value: '',
            disabled: false,
            title: '',
            type: '',
            rows: 0,
            maxLength: 0,
            placeholder: '',
            children: [],
            parentNode: null,
            dataset: {},
            attrs: {},
            listeners: {},
            style: {},
            classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
            setAttribute(k, v) {
                this.attrs[k] = String(v);
            },
            getAttribute(k) {
                return this.attrs[k] ?? null;
            },
            append(...kids) {
                for (const k of kids) {
                    if (k === null || k === undefined) continue;
                    if (typeof k === 'object') k.parentNode = this;
                    this.children.push(k);
                }
            },
            replaceChildren(...kids) {
                this.children = [];
                this.append(...kids);
            },
            contains(other) {
                if (other === this) return true;
                return this.children.some((c) => typeof c === 'object' && c?.contains?.(other));
            },
            prepend(...kids) {
                for (const k of kids.reverse()) {
                    if (k === null || k === undefined) continue;
                    if (typeof k === 'object') k.parentNode = this;
                    this.children.unshift(k);
                }
            },
            insertBefore(child, ref) {
                if (child && typeof child === 'object') child.parentNode = this;
                const idx = this.children.indexOf(ref);
                if (idx >= 0) this.children.splice(idx, 0, child);
                else this.children.push(child);
            },
            addEventListener(ev, fn) {
                this.listeners[ev] = fn;
            },
            remove() {
                if (this.parentNode) {
                    const idx = this.parentNode.children.indexOf(this);
                    if (idx >= 0) this.parentNode.children.splice(idx, 1);
                }
            },
            querySelector(sel) {
                const wantClass = sel.startsWith('.') ? sel.slice(1) : null;
                let hit = null;
                walk(this, (n) => {
                    if (hit || n === this) return;
                    if (wantClass && String(n.className).split(/\s+/).includes(wantClass)) hit = n;
                });
                return hit;
            },
            querySelectorAll: () => [],
            focus() {},
        };
        return node;
    };
    const walk = (root, fn) => {
        if (!root || typeof root !== 'object') return;
        fn(root);
        for (const ch of root.children ?? []) walk(ch, fn);
    };
    const findById = (root, id) => {
        let hit = null;
        walk(root, (n) => {
            if (!hit && n.id === id) hit = n;
        });
        return hit;
    };
    const nodeText = (n) =>
        typeof n === 'string'
            ? n
            : `${n?.textContent ?? ''}${(n?.children ?? []).map(nodeText).join('')}`;
    const allButtons = (root) => {
        const list = [];
        walk(root, (n) => {
            if (n.tagName === 'BUTTON') list.push(n);
        });
        return list;
    };
    const body = makeEl('body');
    const host = makeEl('div');
    host.id = 'form_sheld';
    body.append(host);
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevCss = globalThis.CSS;
    const prevOpt = globalThis.Option;
    globalThis.Option = function Option(text, value) {
        return { text, value: value ?? text };
    };
    globalThis.CSS = { escape: (s) => String(s) };
    globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
    globalThis.document = {
        body,
        activeElement: null,
        createElement: makeEl,
        getElementById: (id) => (id === 'form_sheld' ? host : findById(body, id)),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
    };
    try {
        const sent = [];
        const gHud = play();
        gHud.send(tag('GIVE', { item: 'Crossbow', atk: 3, equip: true }));
        gHud.send(tag('ENCOUNTER', { enemies: ['Harpy'] }));
        const hudOpts = { enabled: true, collapsed: false, send: (cmd) => sent.push(cmd), onToggle: () => {} };
        renderHud(gHud.state, hudOpts);
        const hud = globalThis.document.getElementById('momentum-hud');
        const shootToggle = allButtons(hud).find((b) => nodeText(b).trim() === 'SHOOT');
        assert.ok(shootToggle, 'SHOOT button rendered when ranged weapon is equipped');
        shootToggle.listeners.click?.();
        const hud2 = globalThis.document.getElementById('momentum-hud');
        const fireBtn = allButtons(hud2).find((b) => /SHOOT \(Crossbow\) → Harpy/.test(nodeText(b)));
        assert.ok(fireBtn, 'SHOOT submenu displays equipped ranged weapon and target');
        fireBtn.listeners.click?.();
        assert.equal(sent[0], '[Sol SHOOT → Harpy]');

        // No SHOOT button when actor has no ranged weapon
        const gMelee = play();
        gMelee.send(tag('ENCOUNTER', { enemies: ['Slime'] }));
        renderHud(gMelee.state, hudOpts);
        const hudMelee = globalThis.document.getElementById('momentum-hud');
        assert.equal(
            allButtons(hudMelee).find((b) => nodeText(b).trim() === 'SHOOT'),
            undefined,
            'SHOOT button hidden when no ranged weapon is equipped',
        );
        removeHud();
    } finally {
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
        globalThis.CSS = prevCss;
        globalThis.Option = prevOpt;
    }
});

test('starter loadout sync on Turn 1, Turn-0 initialFixes persistence, and Status panel quick-add UI for gear, items, and clothing', () => {
    // 1. Fresh chat with empty gear/inventory emits STARTER LOADOUT on Turn 1 (and Turn 2 if only RPG_SCENE arrived), then stops
    const g = play();
    assert.match(buildStatePrompt(g.state, { messageIndex: 1 }), /STARTER LOADOUT:/);

    g.send(tag('SCENE', { location: 'Guild Hall', zone: 'Safe' }));
    assert.equal(g.state.usesEngine, true);
    assert.match(
        buildStatePrompt(g.state, { messageIndex: 3 }),
        /STARTER LOADOUT:/,
        'still prompts on Turn 2 if Turn 1 only tagged scene without gear/items',
    );
    assert.doesNotMatch(
        buildStatePrompt(g.state, { messageIndex: 5 }),
        /STARTER LOADOUT:/,
        'stops nagging after opening turns if character is genuinely unarmed/empty-handed',
    );

    // Once starter gear or items are registered, STARTER LOADOUT immediately disappears
    g.send(tag('GIVE', { item: 'Traveler Blade', slot: 'weapon', equip: true }));
    assert.doesNotMatch(buildStatePrompt(g.state, { messageIndex: 1 }), /STARTER LOADOUT:/);

    // Carried-over chats never trigger STARTER LOADOUT even if unarmed
    const unarmedSnap = snapshotState(createState({ pcName: 'Sol' }));
    const carriedUnarmed = replayChat([], { pcName: 'Sol', carry: unarmedSnap }).state;
    assert.doesNotMatch(buildStatePrompt(carriedUnarmed, { messageIndex: 1 }), /STARTER LOADOUT:/);

    // 2. Turn-0 initialFixes (for 0-message chats) + Status panel quick-add UI (+ Add Gear, + Add Item, + Set Clothing)
    const makeEl = (tagName) => {
        const node = {
            tagName: tagName.toUpperCase(),
            id: '',
            className: '',
            textContent: '',
            value: '',
            selected: false,
            disabled: false,
            title: '',
            type: '',
            min: '',
            max: '',
            maxLength: 0,
            placeholder: '',
            children: [],
            parentNode: null,
            dataset: {},
            attrs: {},
            listeners: {},
            style: {},
            classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
            setAttribute(k, v) {
                this.attrs[k] = String(v);
            },
            getAttribute(k) {
                return this.attrs[k] ?? null;
            },
            append(...kids) {
                for (const k of kids) {
                    if (k === null || k === undefined) continue;
                    if (typeof k === 'object') k.parentNode = this;
                    this.children.push(k);
                }
            },
            replaceChildren(...kids) {
                this.children = [];
                this.append(...kids);
            },
            contains(other) {
                if (other === this) return true;
                return this.children.some((c) => typeof c === 'object' && c?.contains?.(other));
            },
            prepend(...kids) {
                for (const k of kids.reverse()) {
                    if (k === null || k === undefined) continue;
                    if (typeof k === 'object') k.parentNode = this;
                    this.children.unshift(k);
                }
            },
            insertBefore(child, ref) {
                if (child && typeof child === 'object') child.parentNode = this;
                const idx = this.children.indexOf(ref);
                if (idx >= 0) this.children.splice(idx, 0, child);
                else this.children.push(child);
            },
            addEventListener(ev, fn) {
                this.listeners[ev] = fn;
            },
            remove() {
                if (this.parentNode) {
                    const idx = this.parentNode.children.indexOf(this);
                    if (idx >= 0) this.parentNode.children.splice(idx, 1);
                }
            },
            querySelector(sel) {
                const keyMatch = sel.match(/^\[data-momentum-key="([^"]+)"\]$/);
                const wantClass = sel.startsWith('.') ? sel.slice(1) : null;
                let hit = null;
                const walk = (n) => {
                    if (hit || !n || typeof n !== 'object') return;
                    if (n !== this) {
                        if (keyMatch && n.dataset?.momentumKey === keyMatch[1]) {
                            hit = n;
                            return;
                        }
                        if (wantClass && String(n.className).split(/\s+/).includes(wantClass)) {
                            hit = n;
                            return;
                        }
                    }
                    for (const ch of n.children ?? []) walk(ch);
                };
                walk(this);
                return hit;
            },
            querySelectorAll: () => [],
            focus() {},
        };
        return node;
    };
    const findById = (root, id) => {
        let hit = null;
        const walk = (n) => {
            if (hit || !n || typeof n !== 'object') return;
            if (n.id === id) {
                hit = n;
                return;
            }
            for (const ch of n.children ?? []) walk(ch);
        };
        walk(root);
        return hit;
    };
    const body = makeEl('body');
    const host = makeEl('div');
    host.id = 'form_sheld';
    body.append(host);
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevCss = globalThis.CSS;
    globalThis.CSS = { escape: (s) => String(s) };
    globalThis.window = { innerWidth: 1200, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
    globalThis.document = {
        body,
        activeElement: null,
        createElement: makeEl,
        getElementById: (id) => (id === 'form_sheld' ? host : findById(body, id)),
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
    };

    try {
        const initialFixes = [];
        let turn0State = replayChat([], { pcName: 'Sol', initialFixes }).state;
        const redraw = () =>
            renderHud(turn0State, {
                enabled: true,
                collapsed: false,
                send: () => {},
                onToggle: () => {},
                onFix: (f) => {
                    initialFixes.push(f);
                    turn0State = replayChat([], { pcName: 'Sol', initialFixes }).state;
                    redraw();
                },
            });

        redraw();
        const hud = globalThis.document.getElementById('momentum-hud');
        // Ensure Status panel is open
        if (!hud.querySelector('[data-momentum-key="quick-slot:ranged"]')) {
            hud.querySelector('[data-momentum-key="details"]').listeners.click();
        }

        // Click per-slot "+ Add" on Ranged slot -> pre-selects ranged, equip Uncommon Hunting Bow
        hud.querySelector('[data-momentum-key="quick-slot:ranged"]').listeners.click();
        const slotSel = hud.querySelector('[data-momentum-key="add-gear-slot"]');
        assert.equal(slotSel.value, 'ranged');
        const gearInput = hud.querySelector('[data-momentum-key="add-gear-name"]');
        gearInput.value = 'Hunting Bow';
        gearInput.listeners.input?.();
        const tierSel = hud.querySelector('[data-momentum-key="add-gear-tier"]');
        tierSel.value = 'uncommon';
        tierSel.listeners.change?.();
        hud.querySelector('[data-momentum-key="submit-add-gear"]').listeners.click();

        assert.equal(turn0State.party[0].equipment.ranged?.name, 'Hunting Bow');
        assert.equal(turn0State.party[0].equipment.ranged?.tier, 'uncommon');
        assert.ok(turn0State.party[0].equipment.ranged?.atk >= 2);

        // Optional custom +ATK override in "+ Add Gear" sets exact weapon ATK (up to LV cap 10)
        hud.querySelector('[data-momentum-key="quick-slot:weapon"]').listeners.click();
        const customGearInput = hud.querySelector('[data-momentum-key="add-gear-name"]');
        customGearInput.value = 'Sawed-Off Shotgun';
        customGearInput.listeners.input?.();
        const customSlotSel = hud.querySelector('[data-momentum-key="add-gear-slot"]');
        customSlotSel.value = 'ranged';
        customSlotSel.listeners.change?.();
        const customStatInput = hud.querySelector('[data-momentum-key="add-gear-stat"]');
        customStatInput.value = '7';
        customStatInput.listeners.input?.();
        hud.querySelector('[data-momentum-key="submit-add-gear"]').listeners.click();
        assert.equal(turn0State.party[0].equipment.ranged?.name, 'Sawed-Off Shotgun');
        assert.equal(turn0State.party[0].equipment.ranged?.atk, 7);

        // Add 2x Healing Potion via "+ Add Item" -> heal:true gives full itemHealCap (10 HP at LV 1, not 1 HP)
        hud.querySelector('[data-momentum-key="toggle-add-item"]').listeners.click();
        const itemInput = hud.querySelector('[data-momentum-key="add-item-name"]');
        itemInput.value = 'Healing Potion';
        itemInput.listeners.input?.();
        const kindSel = hud.querySelector('[data-momentum-key="add-item-kind"]');
        kindSel.value = 'heal';
        kindSel.listeners.change?.();
        const qtyInput = hud.querySelector('[data-momentum-key="add-item-qty"]');
        qtyInput.value = '2';
        qtyInput.listeners.input?.();
        hud.querySelector('[data-momentum-key="submit-add-item"]').listeners.click();

        const potion = turn0State.inventory.find((i) => i.name === 'Healing Potion');
        assert.equal(potion?.qty, 2);
        assert.equal(potion?.heal, 10, 'boolean heal:true resolves to half PC max HP (10), not 1');

        // Set starter outfit via "+ Set" on Clothing
        hud.querySelector('[data-momentum-key="toggle-edit-clothing"]').listeners.click();
        const clothInput = hud.querySelector('[data-momentum-key="edit-clothing-input"]');
        clothInput.value = 'Ranger cloak, leather boots';
        clothInput.listeners.input?.();
        hud.querySelector('[data-momentum-key="submit-edit-clothing"]').listeners.click();

        assert.equal(turn0State.party[0].clothing, 'Ranger cloak, leather boots');
        assert.equal(turn0State.usesEngine, true);
        assert.doesNotMatch(buildStatePrompt(turn0State, { messageIndex: 1 }), /STARTER LOADOUT:/);

        removeHud();
    } finally {
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
        globalThis.CSS = prevCss;
    }
});

test('NEAR, FAR, and COVER positioning: 2v3 clash zone, free moves, FIGHT vs SHOOT multipliers, frontline collapse, BOUND lockouts, and carry-over (no FLYING)', () => {
    // 0. Flying is intentionally omitted
    assert.equal(R.normalizePosition('flying'), null);
    assert.equal(R.normalizePosition('frontline'), 'near');
    assert.equal(R.normalizePosition('backline'), 'far');
    assert.equal(R.normalizePosition('behind cover'), 'cover');

    // Solo Sniper without a frontline starts NEAR (frontline collapse on spawn)
    const soloFoe = play();
    soloFoe.send(tag('ENCOUNTER', { enemies: ['Sniper'] }));
    assert.equal(soloFoe.state.combat.enemies[0].pos, 'near');
    assert.equal(canMoveToPosition(soloFoe.state, soloFoe.state.party[0], 'far').ok, false, 'Solo PC cannot move to FAR');
    assert.equal(canMoveToPosition(soloFoe.state, soloFoe.state.party[0], 'cover').ok, false, 'No cover on open ground');

    // 1. 2v3 Clash Zone: Kai (NEAR) + Mira (FAR formation, Longbow) vs Bandit 1 (NEAR), Bandit 2 (NEAR), Sniper (FAR)
    const g = play({ pcName: 'Kai' });
    g.send(
        tag('JOIN', { name: 'Mira', level: 1, formation: 'far' }) +
            tag('EQUIP', { item: 'Longbow', slot: 'ranged', atk: 3, target: 'Mira' }) +
            tag('EQUIP', { item: 'Iron Sword', slot: 'weapon', atk: 2, target: 'Kai' }),
    );
    assert.equal(g.state.party[0].formation, 'near');
    assert.equal(g.state.party[1].formation, 'far');

    // Carry-over preserves formation
    const snap = snapshotState(g.state);
    assert.equal(snap.party[1].formation, 'far');
    const carried = replayChat([], { pcName: 'Kai', carry: snap }).state;
    assert.equal(carried.party[1].formation, 'far');

    // Start 2v3 encounter with arena cover props
    g.send(
        tag('ENCOUNTER', {
            enemies: ['Bandit 1', { name: 'Bandit 2', pos: 'cover' }, 'Sniper'],
        }) + tag('ENV', { objects: ['Overturned crate'] }),
    );
    const [kai, mira] = g.state.party;
    const [b1, b2, sniper] = g.state.combat.enemies;
    b1.hp = b1.maxHp = 40;
    b2.hp = b2.maxHp = 40;
    sniper.hp = sniper.maxHp = 40;
    assert.equal(kai.pos, 'near');
    assert.equal(mira.pos, 'far');
    assert.equal(b1.pos, 'near');
    assert.equal(b2.pos, 'cover');
    assert.equal(sniper.pos, 'far');
    assert.match(buildStatePrompt(g.state), /Mira \[FAR\]/);
    assert.match(buildStatePrompt(g.state), /Bandit 2 \[COVER\].*Sniper \[FAR\]/);

    // Turn 1 (Kai, NEAR): melee FIGHT on Bandit 2 (COVER) flanks at full ×1.0 and flushes Bandit 2 out of COVER -> NEAR!
    // Bandit 1 stays NEAR and Sniper stays FAR.
    g.send('[FIGHT → Bandit 2] Flank around the crate', true);
    const kaiRoll1 = g.state.combat.pending.roll;
    const expectedFlank = kaiRoll1 + R.fightPower(1, true) + 2;
    g.send(tag('FIGHT', { actor: 'Kai', target: 'Bandit 2', verdict: 'hit' }));
    assert.equal(40 - b2.hp, expectedFlank, 'Melee FIGHT hits COVER at full ×1.0');
    assert.equal(b2.pos, 'near', 'Melee FIGHT flushes Bandit 2 out of COVER to NEAR');
    assert.equal(b1.pos, 'near');
    assert.equal(sniper.pos, 'far', 'Other enemies keep their own positions');

    // Turn 1 (Mira, FAR): SHOOT on Sniper (FAR) gets ×1.1 FAR vantage bonus!
    g.send('[SHOOT → Sniper] Snipe across the room', true);
    const miraRoll1 = g.state.combat.pending.roll;
    const expectedFarShot = Math.max(1, Math.round((miraRoll1 + R.fightPower(1, false) + 3) * R.SHOOT_FAR_MULT));
    g.send(
        tag('SHOOT', { actor: 'Mira', target: 'Sniper', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Bandit 1', name: 'Club Bash', target: 'Mira' }) +
            tag('ATTACK', { attacker: 'Sniper', name: 'Rifle Shot', target: 'Kai' }),
    );
    assert.equal(40 - sniper.hp, expectedFarShot, 'SHOOT from FAR gets ×1.1 vantage bonus');
    assert.equal(mira.pos, 'far', 'SHOOT keeps Mira in FAR');

    // Defense: Mira in FAR takes ×0.75 screened melee damage from Bandit 1 while Kai holds NEAR!
    const b1RawHit = g.state.combat.attacks[0].hits[0].damage;
    const expectedScreenedDmg = Math.max(1, Math.round(b1RawHit * R.BACKLINE_SCREENED_MELEE_MULT));
    const miraHpBefore = mira.hp;
    g.send('Brace and dodge', true);
    g.send(
        tag('DEFEND', {
            results: [
                { attacker: 'Bandit 1', target: 'Mira', verdict: 'full', move: 'step back' },
                { attacker: 'Sniper', target: 'Kai', verdict: 'clean', move: 'duck behind crate' },
            ],
        }),
    );
    assert.equal(miraHpBefore - mira.hp, expectedScreenedDmg, 'Standing frontliner screens FAR backline from melee (×0.75)');

    // Round 2: Enemy Bandit 2 ducks back into COVER via RPG_POS; Kai rushes Sniper (FAR) with melee FIGHT (×0.75 + pulls Sniper to NEAR)!
    g.send(tag('POS', { target: 'Bandit 2', pos: 'cover' }));
    assert.equal(b2.pos, 'cover');
    sniper.hp = 5;
    g.send('[FIGHT → Sniper] Charge through!', true);
    const rushPreview = previewOutcome(g.state);
    const kaiRoll2 = g.state.combat.pending.roll;
    const expectedRushDmg = Math.max(1, Math.round((kaiRoll2 + R.fightPower(1, true) + 2) * R.FIGHT_VS_FAR_MULT));
    if (expectedRushDmg >= 5) assert.ok(rushPreview?.killsOn.includes('hit'));
    sniper.hp = 40; // keep alive to test pull to NEAR
    g.send(tag('FIGHT', { actor: 'Kai', target: 'Sniper', verdict: 'hit' }));
    assert.equal(40 - sniper.hp, expectedRushDmg, 'Melee FIGHT vs FAR deals ×0.75 break-through damage');
    assert.equal(sniper.pos, 'near', 'Melee rush pulls FAR enemy into NEAR');

    // Mira Turn (Round 2): free move [POS COVER] + SHOOT against Bandit 2 (in COVER -> ×0.65)
    b2.hp = 40;
    g.send('[POS Cover] [SHOOT → Bandit 2] Fire from behind the crate', true);
    assert.equal(mira.pos, 'cover', '[POS Cover] prefix moves Mira into COVER for 0 turns');
    assert.match(buildStatePrompt(g.state), /Mira just ducked into COVER behind Overturned crate/);
    const miraRoll2 = g.state.combat.pending.roll;
    const expectedVsCover = Math.max(1, Math.round((miraRoll2 + R.fightPower(1, false) + 3) * R.SHOOT_VS_COVER_MULT));
    g.send(
        tag('SHOOT', { actor: 'Mira', target: 'Bandit 2', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Sniper', name: 'Rifle Shot', target: 'Mira' }),
    );
    assert.equal(40 - b2.hp, expectedVsCover, 'SHOOT vs COVER target deals ×0.65');

    // Defense: Mira in COVER takes ×0.65 from ranged Rifle Shot!
    const sniperRawHit = g.state.combat.attacks[0].hits[0].damage;
    const expectedCoverRanged = Math.max(1, Math.round(sniperRawHit * R.COVER_RANGED_TAKE_MULT));
    mira.statuses = {};
    mira.hp = mira.maxHp;
    g.send('Stay low behind the crate', true);
    g.send(tag('DEFEND', { results: [{ attacker: 'Sniper', target: 'Mira', verdict: 'full', move: 'hunker' }] }));
    assert.equal(mira.maxHp - mira.hp, expectedCoverRanged, 'COVER reduces incoming ranged attack to ×0.65');

    // Clearing RPG_ENV objects flushes everyone out of COVER -> NEAR!
    g.send(tag('ENV', { objects: [] }));
    assert.equal(mira.pos, 'near');
    assert.equal(b2.pos, 'near');

    // 2. BOUND lockout + Frontline Collapse when frontliner goes down
    const g2 = play({ pcName: 'Kai' });
    g2.send(
        tag('JOIN', { name: 'Mira', formation: 'far' }) +
            tag('EQUIP', { item: 'Longbow', slot: 'ranged', atk: 2, target: 'Mira' }) +
            tag('ENCOUNTER', { enemies: ['Brute', 'Archer'] }),
    );
    assert.equal(g2.state.party[1].pos, 'far');
    assert.equal(g2.state.combat.enemies[1].pos, 'far');

    // Defeating Brute (the sole enemy frontliner) automatically collapses Archer from FAR -> NEAR!
    g2.state.combat.enemies[0].hp = 1;
    g2.send('[FIGHT → Brute]', true);
    g2.send(tag('FIGHT', { actor: 'Kai', target: 'Brute', verdict: 'hit' }));
    assert.equal(g2.state.combat.enemies[0].state, 'defeated');
    assert.equal(g2.state.combat.enemies[1].pos, 'near', 'Enemy FAR backline collapses to NEAR when frontline falls');

    // BOUND pins Mira in FAR: cannot reposition AND cannot rush into melee FIGHT, but CAN still SHOOT!
    g2.send(tag('STATUS', { target: 'Mira', status: 'BOUND', turns: 2 }));
    assert.equal(canMoveToPosition(g2.state, g2.state.party[1], 'near').ok, false);
    g2.send('[FIGHT → Archer]', true);
    assert.equal(g2.state.combat.pending.invalid, true, 'BOUND character in FAR cannot rush into melee FIGHT');
    g2.send('[SHOOT → Archer]', true);
    assert.equal(g2.state.combat.pending.invalid, undefined, 'BOUND character in FAR can still SHOOT');
    g2.send(
        tag('SHOOT', { actor: 'Mira', target: 'Archer', verdict: 'glancing' }) +
            tag('ATTACK', { attacker: 'Archer', name: 'Heavy Arrow', target: 'Kai' }),
    );

    // Downing Kai (the sole party frontliner) automatically collapses Mira from FAR -> NEAR!
    g2.state.party[0].hp = 1;
    g2.send('Fail to dodge', true);
    g2.send(tag('DEFEND', { results: [{ attacker: 'Archer', target: 'Kai', verdict: 'full', move: 'stumble' }] }));
    assert.equal(g2.state.party[0].downed, true);
    assert.equal(g2.state.party[1].pos, 'near', 'Party FAR backline collapses to NEAR when frontline falls');

    // /momentum pos parses target & position cleanly
    assert.deepEqual(parseFixCommand('pos Mira: back'), { op: 'pos', target: 'Mira', pos: 'far' });
    assert.deepEqual(parseFixCommand('pos cover'), { op: 'pos', target: 'PC', pos: 'cover' });
});

test('weapon caliber & weight scaling: shotguns/rifles/2H out-damage pistols and knives, bare RPG_GIVE auto-slots guns while ignoring magazines/shells, and higher ATK caps hold', () => {
    const { state, send } = play();

    // Bare RPG_GIVE (no slot, no atk) auto-slots unambiguous firearms & blades while keeping magazines/shells/keys non-gear
    send(
        tag('GIVE', { item: 'Pocket Knife', qty: 1 }) +
            tag('GIVE', { item: 'Makarov PM', qty: 1 }) +
            tag('GIVE', { item: 'Glock 19', qty: 1 }) +
            tag('GIVE', { item: 'Glock 19 Magazine', qty: 2 }) +
            tag('GIVE', { item: 'Pump Shotgun', qty: 1 }) +
            tag('GIVE', { item: 'Shotgun Shells', qty: 6 }) +
            tag('GIVE', { item: 'Remington 870', qty: 1 }) +
            tag('GIVE', { item: 'Assault Rifle', qty: 1 }) +
            tag('GIVE', { item: 'Iron Greatsword', qty: 1 }) +
            tag('GIVE', { item: 'Anti-Materiel Sniper', qty: 1 }),
    );

    const findInv = (name) => state.inventory.find((i) => i.name === name);
    const knife = findInv('Pocket Knife');
    const makarov = findInv('Makarov PM');
    const glock = findInv('Glock 19');
    const mag = findInv('Glock 19 Magazine');
    const shotgun = findInv('Pump Shotgun');
    const shells = findInv('Shotgun Shells');
    const remington = findInv('Remington 870');
    const rifle = findInv('Assault Rifle');
    const greatsword = findInv('Iron Greatsword');
    const sniper = findInv('Anti-Materiel Sniper');

    // Magazines and shells stay plain inventory items (never accidentally slotted as ranged weapons)
    assert.equal(mag?.slot, undefined, 'Glock 19 Magazine stays non-gear');
    assert.equal(shells?.slot, undefined, 'Shotgun Shells stay non-gear');

    // Firearms and melee weapons auto-slot cleanly even when AI omits "slot"
    assert.equal(knife?.slot, 'weapon');
    assert.equal(makarov?.slot, 'ranged');
    assert.equal(glock?.slot, 'ranged');
    assert.equal(shotgun?.slot, 'ranged');
    assert.equal(remington?.slot, 'ranged');
    assert.equal(rifle?.slot, 'ranged');
    assert.equal(greatsword?.slot, 'weapon');
    assert.equal(sniper?.slot, 'ranged');

    // Physical weapon class hierarchy at LV 1 Common:
    // Light knife (1..2) <= Pistol (2..3) < Shotgun / Rifle / Greatsword (4..5) < Anti-Materiel Sniper (6..7)
    assert.ok(knife.atk >= 1 && knife.atk <= 2, `knife atk=${knife.atk} expected 1..2`);
    assert.ok(makarov.atk >= 2 && makarov.atk <= 3, `makarov atk=${makarov.atk} expected 2..3`);
    assert.ok(glock.atk >= 2 && glock.atk <= 3, `glock atk=${glock.atk} expected 2..3`);
    assert.ok(shotgun.atk >= 4 && shotgun.atk <= 5, `shotgun atk=${shotgun.atk} expected 4..5`);
    assert.ok(remington.atk >= 4 && remington.atk <= 5, `remington atk=${remington.atk} expected 4..5`);
    assert.ok(rifle.atk >= 4 && rifle.atk <= 5, `rifle atk=${rifle.atk} expected 4..5`);
    assert.ok(greatsword.atk >= 4 && greatsword.atk <= 5, `greatsword atk=${greatsword.atk} expected 4..5`);
    assert.ok(sniper.atk >= 6 && sniper.atk <= 7, `sniper atk=${sniper.atk} expected 6..7`);

    assert.ok(shotgun.atk > glock.atk && shotgun.atk > makarov.atk, 'Pump Shotgun always out-damages common pistols');
    assert.ok(sniper.atk > shotgun.atk, 'Anti-Materiel Sniper out-damages common shotgun');

    // Tactical / Spec-Ops adjectives bump modern tier naturally, and explicit high ATK (up to 10 at LV 1) is preserved
    send(
        tag('GIVE', { item: 'Tactical Shotgun', equip: true }) +
            tag('GIVE', { item: 'Heavy Breacher Shotgun', slot: 'ranged', atk: 8 }),
    );
    assert.equal(state.party[0].equipment.ranged?.name, 'Tactical Shotgun');
    assert.equal(state.party[0].equipment.ranged?.tier, 'uncommon');
    assert.ok(state.party[0].equipment.ranged?.atk >= 5 && state.party[0].equipment.ranged?.atk <= 6);
    assert.equal(findInv('Heavy Breacher Shotgun')?.atk, 8, 'LV 1 explicit +8 ATK shotgun is no longer clamped down to +6');
});

test('combat positional spot tracker, prop-specific cover destruction, defense context prop binding, and automatic spot syncing', () => {
    const g = play({ pcName: 'Kai', nsfw: true });
    g.send(
        tag('JOIN', { name: 'Mira' }) +
            tag('POS', { target: 'Mira', pos: 'far' }) +
            tag('EQUIP', { target: 'Kai', item: 'Iron Sword', slot: 'weapon', atk: 3 }) +
            tag('EQUIP', { target: 'Mira', item: 'Glock 19', slot: 'ranged', atk: 3 }) +
            tag('ENCOUNTER', {
                class: 'MINI-BOSS',
                enemies: [
                    { name: 'Pointman', pos: 'far', spot: 'upper catwalk' },
                    { name: 'Breacher', pos: 'cover', spot: 'Steel stairwell door' },
                ],
            }) +
            tag('ENV', {
                objects: ['Wooden crate', 'Stone pillar', 'Steel stairwell door'],
                factors: ['Dim amber light'],
            }),
    );

    const kai = g.state.party[0];
    const mira = g.state.party[1];
    const [pointman, breacher] = g.state.combat.enemies;

    assert.equal(pointman.spot, 'upper catwalk');
    assert.equal(breacher.coverProp, 'Steel stairwell door');
    assert.equal(breacher.spot, 'behind Steel stairwell door');

    let prompt = buildStatePrompt(g.state);
    assert.match(
        prompt,
        /Positions: Kai \[NEAR\] \| Mira \[FAR\] \|\| Pointman \[FAR @ upper catwalk\] \| Breacher \[COVER @ Steel stairwell door\]/,
    );

    // Bracket [POS COVER @ Prop] binds Kai to Wooden crate and updates moveCue
    g.send('[POS COVER @ Wooden crate] [Kai DEFEND]', true);
    assert.equal(kai.pos, 'cover');
    assert.equal(kai.coverProp, 'Wooden crate');
    assert.equal(kai.spot, 'behind Wooden crate');
    prompt = buildStatePrompt(g.state);
    assert.match(prompt, /Kai just ducked into COVER behind Wooden crate before acting/);
    g.send(tag('GUARD', { actor: 'Kai' }));

    // /momentum pos fix command supports '@ <spot>' and binds Mira to Stone pillar
    const parsedFix = parseFixCommand('pos Mira cover @ Stone pillar');
    assert.deepEqual(parsedFix, { op: 'pos', target: 'Mira', pos: 'cover', spot: 'Stone pillar' });
    g.send('', false, { momentum_fixes: [parsedFix] });
    assert.equal(mira.pos, 'cover');
    assert.equal(mira.coverProp, 'Stone pillar');
    assert.equal(mira.spot, 'behind Stone pillar');

    prompt = buildStatePrompt(g.state);
    assert.match(
        prompt,
        /Positions: Kai \[COVER @ Wooden crate\] \| Mira \[COVER @ Stone pillar\] \|\| Pointman \[FAR @ upper catwalk\] \| Breacher \[COVER @ Steel stairwell door\]/,
    );

    // 1. Prop-specific cover destruction: smashing Wooden crate flushes ONLY Kai, leaving Mira & Breacher in COVER!
    const destroyEv = g.send(
        tag('ENV', {
            objects: ['Wooden crate (destroyed)', 'Stone pillar', 'Steel stairwell door'],
            factors: ['Splintered wood'],
        }),
    );
    assert.equal(kai.pos, 'near', 'Kai is flushed to NEAR when Wooden crate is destroyed');
    assert.equal(kai.coverProp, undefined);
    assert.equal(kai.spot, undefined);
    assert.equal(mira.pos, 'cover', 'Mira remains in COVER behind intact Stone pillar');
    assert.equal(mira.coverProp, 'Stone pillar');
    assert.equal(breacher.pos, 'cover', 'Breacher remains in COVER behind intact Steel stairwell door');
    assert.ok(destroyEv.some((e) => /Kai's cover \(Wooden crate\) was destroyed/.test(e.text)));

    // Removing Steel stairwell door from RPG_ENV flushes ONLY Breacher while Mira stays behind Stone pillar!
    const foeFlushEv = g.send(tag('ENV', { objects: ['Stone pillar', 'Desk with radio'] }));
    assert.equal(breacher.pos, 'near', 'Breacher is flushed when Steel stairwell door is removed');
    assert.equal(breacher.coverProp, undefined);
    assert.equal(breacher.spot, undefined);
    assert.equal(mira.pos, 'cover', 'Mira still remains in COVER behind Stone pillar');
    assert.ok(foeFlushEv.some((e) => /Breacher's cover \(Steel stairwell door\) was destroyed/.test(e.text)));

    // 2. Mira acts -> enemies attack -> RPG_DEFEND move context binds bare RPG_POS {"pos":"cover"} to "Desk with radio" (objects[1])!
    g.send('[Mira SHOOT → Pointman]', true);
    g.send(
        tag('SHOOT', { actor: 'Mira', target: 'Pointman', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Pointman', name: 'Pistol Shot', target: 'Kai' }) +
            tag('ATTACK', { attacker: 'Breacher', name: 'Pinning Mount', target: 'Mira' }),
    );
    g.send('I shove past into desk cover!', true);
    g.send(
        tag('DEFEND', {
            results: [
                {
                    attacker: 'Pointman',
                    target: 'Kai',
                    verdict: 'clean',
                    move: 'ducked under sloppy muzzle sweep, shoved to desk cover',
                    varied: true,
                },
                {
                    attacker: 'Breacher',
                    target: 'Mira',
                    verdict: 'full',
                    move: 'caught in the open',
                },
            ],
        }) + tag('POS', { target: 'Kai', pos: 'cover' }),
    );
    assert.equal(kai.pos, 'cover');
    assert.equal(kai.coverProp, 'Desk with radio', 'Defense move context binds bare RPG_POS cover to Desk with radio instead of objects[0]');
    assert.equal(kai.spot, 'behind Desk with radio');

    // 3. MOUNTED pin auto-syncs Mira to NEAR + "pinned by Breacher"
    assert.equal(mira.pos, 'near');
    assert.equal(mira.coverProp, undefined);
    assert.equal(mira.spot, 'pinned by Breacher');

    // 4. Melee rush auto-syncs Kai from "behind Desk with radio" -> NEAR "clashing with Breacher"
    breacher.hp = 20;
    g.send('[Kai FIGHT → Breacher]', true);
    g.send(tag('FIGHT', { actor: 'Kai', target: 'Breacher', verdict: 'hit' }));
    assert.equal(kai.pos, 'near');
    assert.equal(kai.coverProp, undefined);
    assert.equal(kai.spot, 'clashing with Breacher');

    // 5. Defeating Breacher clears Breacher's spot AND clears engagement spots referencing Breacher!
    breacher.hp = 1;
    g.send('[Mira SHOOT → Breacher]', true);
    g.send(
        tag('SHOOT', { actor: 'Mira', target: 'Breacher', verdict: 'hit' }) +
            tag('ATTACK', { attacker: 'Pointman', name: 'Shot', target: 'Mira' }),
    );
    assert.equal(breacher.state, 'defeated');
    assert.equal(kai.spot, undefined, 'Defeating Breacher clears Kai clashing engagement spot');
    assert.equal(mira.spot, undefined, 'Defeating Breacher clears Mira pinned engagement spot');

    // Countering breaks MOUNTED cleanly as well, and ending combat clears all remaining spots
    g.send('Counter the shot!', true);
    pointman.hp = 1;
    g.send(tag('DEFEND', { results: [{ attacker: 'Pointman', target: 'Mira', verdict: 'counter', move: 'return fire' }] }));
    assert.equal(g.state.combat, null, 'Battle ended in victory');
    assert.equal(kai.spot, undefined);
    assert.equal(mira.spot, undefined);
});


