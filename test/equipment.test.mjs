import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyMessage,
    createState,
    memberAtkBonus,
    memberDefBonus,
    parseFixCommand,
    previewOutcome,
    replayChat,
    snapshotState,
} from '../modules/engine/core.js';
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

    // Combat defense: 7 DEF reduces BOSS full hit (50% of 50 = 25) by 42% -> round(25 * 0.58) = 15 vs 25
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

    assert.equal(50 - unarmored.state.party[0].hp, 25);
    assert.equal(50 - armored.state.party[0].hp, 15);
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
