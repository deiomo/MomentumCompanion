import test from 'node:test';
import assert from 'node:assert/strict';
import {
    activeEnemies,
    applyMessage,
    createState,
    currentActor,
    ensureEquipment,
    makeRng,
    memberAtkBonus,
    memberDefBonus,
    memberInflicts,
    parseFixCommand,
    previewOutcome,
    replayChat,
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

    // 1. AI gives explicit stats exceeding caps -> clamped cleanly at LV 1 (weapon maxAtk = 6, armor maxDef = 5)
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
    assert.equal(blade.atk, 6);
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
