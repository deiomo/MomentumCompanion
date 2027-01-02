import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    applyMessage,
    createState,
    ensureMemberStats,
    ensurePresetSkills,
    getMemberLv,
    parseFixCommand,
    replayChat,
    snapshotState,
} from '../modules/engine/core.js';
import * as R from '../modules/engine/rules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { findShopForScene } from '../modules/engine/shops.js';
import { buildShopView } from '../modules/shopUi.js';
import { makeStored, normalizeUpdate, parseSheets, replayWorld, snapshotWorld } from '../modules/trackers/core.js';
import { buildWorldPrompt } from '../modules/trackers/prompt.js';

const ai = (mes, extra) => ({ is_user: false, mes, ...(extra ? { extra } : {}) });
const user = (mes, extra) => ({ is_user: true, mes, ...(extra ? { extra } : {}) });
const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

function assertStateInvariants(state, label = '') {
    assert.ok(Number.isSafeInteger(state.gold) && state.gold >= 0, `${label}: bad gold ${state.gold}`);
    assert.ok(Number.isInteger(state.level) && state.level >= 1 && state.level <= 2000, `${label}: bad level ${state.level}`);
    for (const m of state.party) {
        const lv = getMemberLv(m, state);
        assert.ok(Number.isInteger(m.maxHp) && m.maxHp >= 1 && m.maxHp <= 99999, `${label}: bad maxHp on ${m.name}`);
        assert.ok(Number.isInteger(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${label}: bad hp ${m.hp}/${m.maxHp} on ${m.name}`);
        assert.ok(
            Number.isFinite(m.lvBonus) && m.lvBonus >= 0 && m.lvBonus < m.maxHp,
            `${label}: bad lvBonus ${m.lvBonus} vs maxHp ${m.maxHp} on ${m.name}`,
        );
        const st = ensureMemberStats(m, state);
        const sum = R.STAT_KEYS.reduce((a, k) => a + st[k], 0);
        assert.ok(sum <= R.statBudgetForLv(lv), `${label}: stats exceed budget (${sum} > ${R.statBudgetForLv(lv)})`);
        for (const k of R.STAT_KEYS) {
            assert.ok(
                Number.isInteger(st[k]) && st[k] >= R.MIN_STAT_VALUE && st[k] <= R.maxStatForLv(lv),
                `${label}: stat ${k}=${st[k]} out of bounds at lv ${lv}`,
            );
        }
        const skills = ensurePresetSkills(m);
        assert.ok(skills.length <= 8, `${label}: preset skills exceeded cap (${skills.length})`);
    }
    for (const it of state.inventory) {
        assert.ok(it.name && Number.isInteger(it.qty) && it.qty >= 1 && it.qty <= 999, `${label}: bad bag item ${JSON.stringify(it)}`);
    }
    assert.ok((state.shops?.length ?? 0) <= 60, `${label}: shops exceeded MAX_SHOPS`);
    for (const shop of state.shops ?? []) {
        assert.ok(shop.stock.length <= 40, `${label}: shop ${shop.name} exceeded MAX_SHOP_STOCK`);
        assert.ok((shop.buyback?.length ?? 0) <= 20, `${label}: shop ${shop.name} exceeded MAX_SHOP_BUYBACK`);
        for (const s of shop.stock) {
            assert.ok(s.name && Number.isInteger(s.price) && s.price >= 1, `${label}: bad stock item ${JSON.stringify(s)}`);
            if (s.qty != null) assert.ok(Number.isInteger(s.qty) && s.qty >= 0 && s.qty <= 999, `${label}: bad stock qty`);
        }
    }
}

test('STRESS 1: 1,000-message campaign marathon across 75 shops, stats scaling, preset skills, companion leave/rejoin, and 3 carry-overs', () => {
    const startMs = Date.now();
    const chat = [
        ai(
            'Campaign begins.\n' +
            tag('SETUP', { currency: 'crowns', mealPrice: 20 }) + '\n' +
            tag('GOLD', { amount: 50000 }) + '\n' +
            tag('JOIN', { name: 'Lyra', level: 3, build: 'agile' }),
            {
                momentum_fixes: [
                    parseFixCommand('stats PC striker'),
                    parseFixCommand('skill PC: strong enemy Meteor Slash | Blazing overhead cleave'),
                    parseFixCommand('skill Lyra: quick self Wind Step | Blur past incoming strikes'),
                ],
            },
        ),
    ];

    // Visit 75 distinct shops across 3 regions (exceeds MAX_SHOPS = 60 to test LRU eviction + region disambiguation)
    const regions = ['Oakhaven', 'Ironhold', 'Sunspire'];
    for (let i = 1; i <= 75; i++) {
        const region = regions[i % regions.length];
        // Deliberately reuse "General Store" across all 3 regions for i = 73, 74, 75!
        const shopName = i > 72 ? 'General Store' : `Outpost Bazaar ${i}`;
        const day = Math.ceil(i / 2);
        const items = [];
        // On shop 70, try stocking 55 items to test MAX_SHOP_STOCK = 40 cap
        const itemCount = i === 70 ? 55 : 3;
        for (let j = 1; j <= itemCount; j++) {
            items.push({
                name: j === 1 ? 'Field Ration' : `Relic_${i}_${j}`,
                price: 10 + j * 5,
                qty: j === 1 ? 6 : 1,
                staple: j === 1,
                slot: j === 2 ? 'weapon' : 'item',
                ...(j === 2 ? { atk: 3 + (i % 5), tier: 'uncommon' } : {}),
            });
        }
        const fixes = [
            { op: 'shop', action: 'buy', shop: shopName, region, item: 'Field Ration', qty: 2 },
        ];
        if (i === 75) {
            fixes.push({ op: 'shop', action: 'buy', shop: shopName, region, item: `Relic_${i}_2`, qty: 1 });
        }
        chat.push(
            user(`Travel to ${shopName} in ${region}`),
            ai(
                `Arrived at ${shopName}.\n` +
                // Deliberately put RPG_SHOP BEFORE RPG_SCENE on odd turns to stress tag ordering!
                (i % 2 === 1
                    ? tag('SHOP', { name: shopName, merchant: `Keeper ${i}`, add: items }) + '\n' +
                      tag('SCENE', { location: shopName, region, date: `Day ${day}` })
                    : tag('SCENE', { location: shopName, region, date: `Day ${day}` }) + '\n' +
                      tag('SHOP', { name: shopName, merchant: `Keeper ${i}`, add: items })),
                { momentum_fixes: fixes },
            ),
        );
    }

    // Companion leaves, PC levels up, companion rejoins at higher level — must retain preset skills & custom stats!
    chat.push(
        ai('Lyra scouts ahead.\n' + tag('LEAVE', { name: 'Lyra' })),
        ai('Training montage.', {
            momentum_fixes: [
                parseFixCommand('lv PC 25'),
                parseFixCommand('stats PC +str'),
            ],
        }),
    );

    // 420 pairs (840 messages) of rapid exploration, combat bursts, and skill casts -> total > 1,000 messages!
    for (let t = 0; t < 420; t++) {
        if (t === 200) {
            chat.push(
                user('Reunite with Lyra'),
                ai('Lyra returns!\n' + tag('JOIN', { name: 'Lyra', level: 24 })),
            );
            continue;
        }
        chat.push(
            user(`Step ${t} onward`),
            ai(`The trail winds forward (${t}).`),
        );
    }

    assert.ok(chat.length >= 990, `expected ~1000 messages, got ${chat.length}`);
    const { state } = replayChat(chat, { contextualCombat: true });
    const elapsedMs = Date.now() - startMs;
    assert.ok(elapsedMs < 3000, `1,000-message replay took too long: ${elapsedMs}ms`);
    assertStateInvariants(state, 'after 1,000 messages');

    // Verify LRU shop cap (60) and region-distinct "General Store" instances
    assert.equal(state.shops.length, 60);
    assert.equal(findShopForScene(state.shops, { location: 'Outpost Bazaar 1', region: regions[1] }), null, 'oldest shop evicted cleanly');
    const storeA = findShopForScene(state.shops, { location: 'General Store', region: regions[73 % 3] });
    const storeB = findShopForScene(state.shops, { location: 'General Store', region: regions[74 % 3] });
    const storeC = findShopForScene(state.shops, { location: 'General Store', region: regions[75 % 3] });
    assert.ok(storeA && storeB && storeC);
    assert.notEqual(storeA.id, storeB.id);
    assert.notEqual(storeB.id, storeC.id);
    // Only storeC had Relic_75_2 bought out; storeA and storeB kept their uniques untouched
    assert.equal(storeC.stock.find((s) => s.name === 'Relic_75_2').qty, 0);
    assert.equal(storeA.stock.find((s) => s.name === 'Relic_73_2').qty, 1);

    // Shop 70 capped at 40 stock items
    const shop70 = findShopForScene(state.shops, { location: 'Outpost Bazaar 70', region: regions[70 % 3] });
    assert.equal(shop70.stock.length, 40);

    // Lyra retained her preset skill across leave & rejoin
    const lyra = state.party.find((m) => m.name === 'Lyra');
    assert.ok(lyra);
    assert.equal(lyra.skills.length, 1);
    assert.equal(lyra.skills[0].name, 'Wind Step');

    // 3 chained carry-overs preserve state losslessly
    let current = state;
    for (let c = 1; c <= 3; c++) {
        const snap = snapshotState(current);
        assert.ok(snap);
        current = replayChat([], { carry: snap, contextualCombat: true }).state;
        assertStateInvariants(current, `carry-over #${c}`);
    }
    assert.equal(current.shops.length, 60);
    assert.equal(current.party.find((m) => m.name === 'Lyra')?.skills[0]?.name, 'Wind Step');
    assert.equal(current.party[0].skills[0]?.name, 'Meteor Slash');
});

test('STRESS 2: Shop + RPG_TRADE sync, inline sheet dates, bag 999 cap, combat lock, Codex place rename, and adversarial fuzzing', () => {
    const chat = [
        // 1. Date & location come from inline **scene** sheet while RPG_SHOP is emitted without RPG_SCENE!
        ai(
            'Welcome to Strange Tent!\n' +
            '<!--\n**scene**:\n* location: Strange Tent\n* region: Dustlands\n* date: Day 2\n-->\n' +
            tag('SETUP', { currency: 'gil' }) + '\n' +
            tag('GOLD', { amount: 10000 }) + '\n' +
            tag('SHOP', {
                name: 'Strange Tent',
                merchant: 'Vex',
                restockDays: 3,
                add: [
                    { name: 'Sunblade', price: 250, qty: 1, staple: false, slot: 'weapon', tier: 'rare', atk: 7 },
                    { name: 'Hi-Potion', price: 20, qty: 10, staple: true, heal: true },
                    // Adversarial garbage entries that must be sanitized or rejected:
                    null,
                    'bad-string',
                    { name: '???', price: 50 },
                    { name: 'none', price: 50 },
                    { name: 'unknown', price: 50 },
                    { name: -123, price: 50 },
                    { name: '<script>alert(1)</script>Elixir', price: -999, qty: -5, slot: 'invalid_slot', tier: 'godlike' },
                ],
            }),
        ),
        // 2. Player buys Sunblade via prose RPG_TRADE (WITHOUT repeating slot/atk on RPG_TRADE!)
        ai(
            'Vex hands over the Sunblade.\n' +
            tag('TRADE', { side: 'buy', item: 'Sunblade', qty: 1, total: 250 }),
        ),
        // 3. AI hallucinates a second RPG_TRADE for the SOLD OUT Sunblade — must be rejected!
        ai(
            'Hallucinated duplicate purchase.\n' +
            tag('TRADE', { side: 'buy', item: 'Sunblade', qty: 1, total: 250 }),
        ),
        // 4. Player sells an item via prose RPG_TRADE — must appear in Vex's buyback list!
        ai(
            'Found and sold a ruby.\n' +
            tag('GIVE', { item: 'Desert Ruby', qty: 2, slot: 'item' }) + '\n' +
            tag('TRADE', { side: 'sell', item: 'Desert Ruby', qty: 2, total: 160 }),
        ),
    ];

    let { state } = replayChat(chat);
    assertStateInvariants(state, 'prose RPG_TRADE sync');

    const shop = findShopForScene(state.shops, state.scene);
    assert.ok(shop);
    assert.equal(shop.stockedDay, 2, 'stockedDay parsed from inline **scene** sheet');
    // Garbage items rejected, XSS stripped, negative price clamped to 10, negative qty clamped to 0
    assert.equal(shop.stock.length, 3);
    const elixir = shop.stock.find((s) => s.name.includes('Elixir'));
    assert.equal(elixir.name, 'alert(1)Elixir');
    assert.equal(elixir.price, 10);
    assert.equal(elixir.qty, 0);

    // Sunblade inherited weapon slot & atk: 7 from catalog, stock decremented to 0, and 2nd purchase was blocked!
    const sunblade = state.inventory.find((i) => i.name === 'Sunblade');
    assert.ok(sunblade);
    assert.equal(sunblade.qty, 1);
    assert.equal(sunblade.slot, 'weapon');
    assert.equal(shop.stock.find((s) => s.name === 'Sunblade').qty, 0);
    assert.equal(state.gold, 10000 - 250 + 160);

    // Sold Desert Ruby recorded in buyback at unit price 80
    assert.equal(shop.buyback.length, 1);
    assert.equal(shop.buyback[0].name, 'Desert Ruby');
    assert.equal(shop.buyback[0].qty, 2);
    assert.equal(shop.buyback[0].price, 80);

    // 5. Bag 999 cap boundary: give 998 Hi-Potions, then try buying 5 from Shop Screen -> rejected cleanly!
    chat.push(
        ai('Stocking up.', {
            momentum_fixes: [
                { op: 'give', item: 'Hi-Potion', qty: 998, heal: true },
                { op: 'shop', action: 'buy', shop: 'Strange Tent', item: 'Hi-Potion', qty: 5 },
            ],
        }),
    );
    state = replayChat(chat).state;
    assert.equal(state.inventory.find((i) => i.name === 'Hi-Potion').qty, 998, 'bag stayed at 998');
    assert.equal(state.shops[0].stock.find((s) => s.name === 'Hi-Potion').qty, 10, 'shop stock untouched on rejected buy');
    assert.equal(state.gold, 10000 - 250 + 160, 'gold untouched on rejected buy');

    // 6. Combat trade lock: start a fight and attempt a shop buy fix during combat -> rejected!
    chat.push(
        ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Sand Raider', level: 2 }] }), {
            momentum_fixes: [
                { op: 'shop', action: 'buy', shop: 'Strange Tent', item: 'Hi-Potion', qty: 1 },
            ],
        }),
    );
    state = replayChat(chat).state;
    assert.ok(state.combat);
    assert.equal(state.shops[0].stock.find((s) => s.name === 'Hi-Potion').qty, 10, 'cannot buy during combat');
    assert.equal(state.gold, 10000 - 250 + 160);

    // End combat and test Codex location rename ("Strange Tent" -> "Vex's Emporium")
    chat.push(
        ai(' Fight reset.', {
            momentum_fixes: [
                { op: 'end' },
                { op: 'codex', kind: 'locations', action: 'rename', from: 'Strange Tent', to: "Vex's Emporium" },
            ],
        }),
    );
    state = replayChat(chat).state;
    assert.equal(state.scene.location, "Vex's Emporium");
    const renamedShop = findShopForScene(state.shops, state.scene);
    assert.ok(renamedShop, 'shop remains linked after Codex location rename');
    assert.equal(renamedShop.name, "Vex's Emporium");
    assert.equal(renamedShop.buyback[0].name, 'Desert Ruby');
});

test('STRESS 3: Character Stats boundary extremes, low-baseMaxHp VIT toggle invariance, and Pure AI + HUD 10x overkill', () => {
    // 1. Extreme level & stat inputs must finish in <20ms with zero NaN/Infinity
    const t0 = Date.now();
    for (const weirdLv of [-999, 0, NaN, Infinity, -Infinity, 1, 50, 2000, 1e9, 'abc', null]) {
        const b = R.statBudgetForLv(weirdLv);
        const cap = R.maxStatForLv(weirdLv);
        assert.ok(Number.isInteger(b) && b >= 8 && b <= 8004);
        assert.ok(Number.isInteger(cap) && cap >= 5 && cap <= 4003);
        for (const archetype of ['balanced', 'striker', 'tank', 'agile', 'unknown']) {
            const st = R.defaultStatsForLv(weirdLv, archetype);
            const sum = R.STAT_KEYS.reduce((a, k) => a + st[k], 0);
            assert.equal(sum, b);
        }
        const dirty = R.sanitizeStatsForLv(
            { str: Infinity, vit: -500, def: NaN, spd: 999999999 },
            weirdLv,
            { fillBudget: true },
        );
        assert.equal(R.STAT_KEYS.reduce((a, k) => a + dirty[k], 0), b);
        const scaled = R.scaleStatsOnLevelChange(dirty, weirdLv, 15);
        assert.ok(R.STAT_KEYS.reduce((a, k) => a + scaled[k], 0) <= R.statBudgetForLv(15));
    }
    assert.ok(Date.now() - t0 < 200, 'extreme stat fuzzing ran instantaneously');

    // 2. Fragile low-baseMaxHp (baseMaxHp = 5) toggling VIT 2 -> 1 -> 2 -> 5 -> 1 -> 2 must NEVER inflate maxHp!
    const fragile = createState({ pcName: 'Pip', baseMaxHp: 5 });
    assert.equal(fragile.party[0].maxHp, 5);
    const applyFixes = (fixes) =>
        applyMessage(fragile, ai('Adjust.', { momentum_fixes: fixes }), 0);
    applyFixes([{ op: 'stats', target: 'Pip', stat: 'vit', delta: -1 }]); // VIT 1 -> maxHp clamped to 4
    assert.equal(fragile.party[0].maxHp, 4);
    assertStateInvariants(fragile, 'fragile VIT 1');
    applyFixes([{ op: 'stats', target: 'Pip', stat: 'vit', delta: 1 }]); // VIT 2 -> must return to 5, NOT 8!
    assert.equal(fragile.party[0].maxHp, 5);
    assertStateInvariants(fragile, 'fragile VIT 2');
    // Respec striker -> tank -> balanced 20 times in a row
    for (let i = 0; i < 20; i++) {
        applyFixes([
            { op: 'stats', target: 'Pip', build: 'striker' },
            { op: 'stats', target: 'Pip', build: 'tank' },
            { op: 'stats', target: 'Pip', build: 'balanced' },
        ]);
    }
    assert.equal(fragile.party[0].maxHp, 5, 'zero HP drift after 60 respecs');
    assertStateInvariants(fragile, 'fragile 60 respecs');

    // 3. Pure AI + HUD 10x overkill damage + exact stats prompt vs Hybrid qualitative prompt
    const pureChat = [
        ai('Setup.', {
            momentum_fixes: [
                parseFixCommand('lv PC 10'),
                parseFixCommand('stats PC striker'),
            ],
        }),
        ai('Boss appears!\n' + tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Colossus', level: 12, maxHp: 300 }] })),
        user('[FIGHT → Colossus]'),
        ai(
            'A catastrophic 10x passive blow shatters the Colossus in one hit!\n' +
            tag('FIGHT', {
                actor: 'You',
                target: 'Colossus',
                verdict: 'critical',
                changes: [
                    { target: 'You', targetSide: 'party', momentum: 25 },
                    { target: 'Colossus', targetSide: 'enemy', hp: -5000 },
                ],
            }),
        ),
    ];
    const pureState = replayChat(pureChat, { aiOutcomes: true, contextualCombat: true }).state;
    assert.equal(pureState.combat, null, '10x overkill (-5000 vs 459 HP boss) ended combat cleanly in Pure AI + HUD');
    assert.equal(pureState.aftermath?.outcome, 'victory');

    const purePrompt = buildStatePrompt(pureState);
    assert.match(purePrompt, /^Stats: You STR \d+ VIT \d+ DEF \d+ SPD \d+/m, 'Pure AI gets exact numerical stats');

    const hybridState = replayChat([pureChat[0]], { aiOutcomes: false, contextualCombat: true }).state;
    const hybridPrompt = buildStatePrompt(hybridState);
    assert.doesNotMatch(hybridPrompt, /^Stats: You STR \d+/m, 'Hybrid stays number-free');
    assert.match(hybridPrompt, /powerhouse/, 'Hybrid gets qualitative build cues');
});

test('STRESS 4: Codex appearance field across 120 NPCs, XSS/truncation, locks, private identity merge, and Shop UI tab switching', async () => {
    const npcs = [];
    for (let i = 1; i <= 120; i++) {
        npcs.push({
            name: `Traveler ${i}`,
            tier: i <= 25 ? 'major' : 'minor',
            role: 'wanderer',
            ...(i % 3 === 0
                ? { looks: `<b>Scarred</b> cloak #${i} ` + 'x'.repeat(800) }
                : i % 3 === 1
                  ? { visuals: ['Tall frame', `amber eyes #${i}`] }
                  : { physicalDescription: `Silver braid #${i}` }),
        });
    }
    const msg1 = {
        mes: 'Crowded plaza.',
        is_user: false,
        extra: { momentum_identity: 1 },
    };
    msg1.extra.momentum_world = makeStored(msg1, normalizeUpdate({
        scene: { location: 'Plaza', npcs: ['Traveler 1', 'Traveler 2', 'Traveler 3', 'Masked Hood'] },
        npcs: [
            ...npcs,
            { name: 'Masked Hood', tier: 'major', appearance: 'Tattered grey hood hiding face' },
        ],
    }));

    // Lock Traveler 3's appearance, then send a conflicting update + a private reveal for Masked Hood -> Sera
    const msg2 = {
        mes: 'Edit.',
        is_user: false,
        extra: {
            momentum_identity: 1,
            momentum_fixes: [
                { op: 'codex', kind: 'npcs', action: 'edit', from: 'Traveler 3', fields: { appearance: 'Locked crimson coat' }, locks: ['appearance'] },
            ],
        },
    };
    const msg3 = {
        mes: 'Masked Hood is Sera.\n<!--\n**npc**:\n* name: Traveler 3\n* appearance: Overwritten coat\n-->',
        is_user: false,
        extra: { momentum_identity: 1 },
    };
    msg3.extra.momentum_world = makeStored(msg3, normalizeUpdate({
        identities: [{
            kind: 'npcs',
            from: 'Masked Hood',
            name: 'Sera',
            status: 'confirmed',
            public: false,
            knownBy: ['Rowan'],
            evidence: 'Masked Hood is Sera.',
        }],
        npcs: [
            { name: 'Traveler 3', appearance: 'Overwritten by JSON' },
            { name: 'Traveler 1', appearance: 'none' }, // EMPTY placeholder ignored!
        ],
    }));

    const { world } = replayWorld([msg1, msg2, msg3]);
    const t1 = world.npcs.find((n) => n.name === 'Traveler 1');
    const t3 = world.npcs.find((n) => n.name === 'Traveler 3');
    const sera = world.npcs.find((n) => n.name === 'Sera');

    assert.equal(t1.appearance, 'Tall frame; amber eyes #1', '"none" did not wipe valid appearance');
    assert.equal(t3.appearance, 'Locked crimson coat', 'locked appearance resisted both inline and JSON overwrites');
    assert.ok(!t3.appearance.includes('<b>'), 'HTML tags stripped');
    assert.equal(world.npcs.find((n) => n.name === 'Traveler 6').appearance.length, 600, 'truncated cleanly at 600 chars');
    assert.ok(sera);
    assert.equal(sera.appearance, 'Tattered grey hood hiding face', 'appearance survived private identity merge');

    const prompt = buildWorldPrompt(world);
    assert.match(prompt, /appearance: Locked crimson coat/);
    assert.doesNotMatch(prompt, /Sera/, 'private identity stays redacted in world prompt while keeping appearance');
    assert.match(prompt, /### Masked Hood[\s\S]*?appearance: Tattered grey hood hiding face/);

    // Carry-over snapshot preserves locked appearance
    const carriedWorld = replayWorld([], { start: snapshotWorld(world) }).world;
    assert.equal(carriedWorld.npcs.find((n) => n.name === 'Traveler 3').appearance, 'Locked crimson coat');

    // Shop UI DOM stress: rapid tab switching, creating shop, adding stock, buying, selling, buying back
    const prevDoc = globalThis.document;
    class FakeEl {
        constructor(tag) {
            this.tagName = tag.toUpperCase();
            this.className = '';
            this._text = '';
            this.children = [];
            this.listeners = new Map();
            this.attributes = new Map();
            this.disabled = false;
            this.value = '';
            this.checked = false;
        }
        get textContent() {
            return this.children.length ? this.children.map((c) => c.textContent).join('') : this._text;
        }
        set textContent(v) {
            this._text = String(v ?? '');
            this.children = [];
        }
        append(...nodes) {
            for (const n of nodes) {
                if (typeof n === 'string') {
                    const t = new FakeEl('#text');
                    t._text = n;
                    this.children.push(t);
                } else if (n) this.children.push(n);
            }
        }
        replaceChildren(...nodes) {
            this.children = [];
            this.append(...nodes);
        }
        setAttribute(k, v) {
            this.attributes.set(k, String(v));
        }
        addEventListener(ev, fn) {
            this.listeners.set(ev, fn);
        }
        click() {
            if (!this.disabled) this.listeners.get('click')?.();
        }
        findAll(pred, out = []) {
            if (pred(this)) out.push(this);
            for (const c of this.children) if (c instanceof FakeEl) c.findAll(pred, out);
            return out;
        }
    }
    globalThis.document = { createElement: (tag) => new FakeEl(tag) };
    try {
        const live = createState({ pcName: 'Hero' });
        applyMessage(
            live,
            ai(
                tag('SETUP', { currency: 'gold' }) +
                tag('GOLD', { amount: 500 }) +
                tag('GIVE', { item: 'Wolf Pelt', qty: 3, slot: 'item' }) +
                tag('SCENE', { location: 'Guild Counter', date: 'Day 1' }),
            ),
            0,
        );
        const view = buildShopView(live, {
            getState: () => live,
            onFix: (fix) => {
                applyMessage(live, ai('', { momentum_fixes: [fix] }), 1);
            },
        });
        // 1. Click "+ New Shop" and create "Guild Counter"
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('+ New Shop'))[0].click();
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Create Shop')[0].click();
        await Promise.resolve();
        assert.equal(live.shops.length, 1);

        // 2. Open "+ Add / Edit Stock", add "Mana Tonic", and buy it
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent.includes('+ Add / Edit Stock'))[0].click();
        const inputs = view.findAll((n) => n.tagName === 'INPUT');
        inputs[0].value = 'Mana Tonic';
        inputs[1].value = '40';
        inputs[2].value = '5';
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Save Item')[0].click();
        await Promise.resolve();
        assert.equal(live.shops[0].stock[0].name, 'Mana Tonic');

        view.findAll((n) => n.className.includes('momentum-shop-buy'))[0].click();
        await Promise.resolve();
        assert.equal(live.inventory.find((i) => i.name === 'Mana Tonic')?.qty, 1);
        assert.equal(live.gold, 460);

        // 3. Switch to Sell tab, sell all 3 Wolf Pelts, then switch to Buyback tab and buy 1 back!
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent.startsWith('Sell ('))[0].click();
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent.startsWith('Sell all'))[0].click();
        await Promise.resolve();
        assert.equal(live.inventory.find((i) => i.name === 'Wolf Pelt'), undefined);
        assert.equal(live.shops[0].buyback[0].qty, 3);

        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent.startsWith('Buyback ('))[0].click();
        view.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Buy back')[0].click();
        await Promise.resolve();
        assert.equal(live.inventory.find((i) => i.name === 'Wolf Pelt')?.qty, 1);
        assert.equal(live.shops[0].buyback[0].qty, 2);
        assertStateInvariants(live, 'after Shop UI stress workflow');
    } finally {
        globalThis.document = prevDoc;
    }
});

test('STRESS 5: Expanded fizzle & immunity rules (Fireball vs Fire Wizard = 0 dmg & no refund, ordinary fizzle = 50% refund, immune FIGHT & ITEM)', () => {
    // 1. Prompt includes expanded fizzle/immunity guidance in both Hybrid and Full Code modes
    const promptState = createState({ pcName: 'Sol', contextualCombat: true });
    applyMessage(promptState, ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Fire Wizard', maxHp: 40 }] })), 0);
    promptState.party[0].momentum = 50;
    applyMessage(promptState, user('[SKILL Strong → Fire Wizard] Sol: Fireball'), 1);
    const hybridSkillPrompt = buildStatePrompt(promptState);
    assert.match(hybridSkillPrompt, /fire vs fire wizard/i);
    assert.match(hybridSkillPrompt, /"immune":true/);

    // 2. Immune SKILL (Fireball vs Fire Wizard): 0 damage, no BURNING, NO 50% Momentum refund (50 -> 0)
    const immuneEvents = applyMessage(
        promptState,
        ai(
            'The Fire Wizard absorbs the flames effortlessly!\n' +
            tag('SKILL', { actor: 'Sol', name: 'Fireball', effect: 'damage', targets: ['Fire Wizard'], verdict: 'fizzle', immune: true }),
        ),
        2,
    );
    assert.equal(promptState.combat.enemies[0].hp, promptState.combat.enemies[0].maxHp, 'Fire Wizard took 0 damage from Fireball');
    assert.equal(promptState.combat.enemies[0].statuses.BURNING, undefined, 'no BURNING applied on immune');
    assert.equal(promptState.party[0].momentum, 0, 'no Momentum refunded on immune fizzle');
    assert.ok(immuneEvents.some((e) => /immune \(no Momentum refunded\)/i.test(e.text)));

    // 3. Ordinary fizzle (non-immune, e.g. out of reach): 0 damage + 50% Momentum refund (50 -> 25)
    const fizzleState = createState({ pcName: 'Sol', contextualCombat: true });
    applyMessage(fizzleState, ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Sky Hawk', maxHp: 30 }] })), 0);
    fizzleState.party[0].momentum = 50;
    applyMessage(fizzleState, user('[SKILL Strong → Sky Hawk] Sol: Ground Slam'), 1);
    applyMessage(
        fizzleState,
        ai(tag('SKILL', { actor: 'Sol', name: 'Ground Slam', effect: 'damage', targets: ['Sky Hawk'], verdict: 'fizzle' })),
        2,
    );
    assert.equal(fizzleState.combat.enemies[0].hp, fizzleState.combat.enemies[0].maxHp);
    assert.equal(fizzleState.party[0].momentum, 25, 'ordinary fizzle still refunds 50% Momentum');

    // 4. Immune FIGHT (mundane blade vs Ghost) and Immune offensive ITEM (Poison Vial vs Skeleton)
    const fightState = createState({ pcName: 'Sol', contextualCombat: true });
    applyMessage(
        fightState,
        ai(
            tag('GIVE', { item: 'Poison Vial', qty: 1, slot: 'item', offense: 'single', inflict: 'POISONED' }) +
            tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Phantom', maxHp: 30 }, { name: 'Skeleton', maxHp: 30 }] }),
        ),
        0,
    );
    applyMessage(fightState, user('[FIGHT → Phantom]'), 1);
    const fightEv = applyMessage(
        fightState,
        ai(tag('FIGHT', { actor: 'Sol', target: 'Phantom', verdict: 'miss', immune: true })),
        2,
    );
    assert.equal(fightState.combat.enemies[0].hp, fightState.combat.enemies[0].maxHp, 'Phantom took 0 damage from mundane blade');
    assert.ok(fightEv.some((e) => /Phantom is immune/i.test(e.text)));

    // Next round: throw Poison Vial at immune Skeleton
    fightState.combat.phase = 'player';
    fightState.combat.acted = [];
    applyMessage(fightState, user('[ITEM → Skeleton] Poison Vial'), 3);
    const itemEv = applyMessage(
        fightState,
        ai(tag('ITEM', { actor: 'Sol', item: 'Poison Vial', target: 'Skeleton', verdict: 'immune', immune: true })),
        4,
    );
    assert.equal(fightState.combat.enemies[1].hp, fightState.combat.enemies[1].maxHp, 'Skeleton took 0 damage from Poison Vial');
    assert.equal(fightState.combat.enemies[1].statuses.POISONED, undefined, 'Skeleton not poisoned');
    assert.equal(fightState.inventory.find((i) => i.name === 'Poison Vial'), undefined, 'vial still consumed');
    assert.ok(itemEv.some((e) => /Skeleton is immune to Poison Vial/i.test(e.text)));

    // 5. Two-way immunity: Fire Wizard launches Flame Wave at a fire-immune PC -> 0 damage, no BURNING!
    const defState = createState({ pcName: 'Pyra', contextualCombat: true });
    applyMessage(defState, ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Fire Wizard', maxHp: 40 }] })), 0);
    applyMessage(defState, user('[SKIP]'), 1);
    applyMessage(
        defState,
        ai(tag('SKIP', { actor: 'Pyra' }) + tag('ATTACK', { attacker: 'Fire Wizard', name: 'Flame Wave', target: 'Pyra', status: 'BURNING' })),
        2,
    );
    const defPrompt = buildStatePrompt(defState);
    assert.match(defPrompt, /"immune":true/);
    applyMessage(defState, user('Pyra walks straight through the flames unbothered.'), 3);
    const defEv = applyMessage(
        defState,
        ai(tag('DEFEND', { results: [{ attacker: 'Fire Wizard', target: 'Pyra', verdict: 'clean', immune: true, move: 'fire immunity' }] })),
        4,
    );
    assert.equal(defState.party[0].hp, defState.party[0].maxHp, 'fire-immune PC took 0 damage from Flame Wave');
    assert.equal(defState.party[0].statuses.BURNING, undefined, 'fire-immune PC did not catch BURNING');
    assert.ok(defEv.some((e) => /Pyra is immune to Fire Wizard's Flame Wave/i.test(e.text)));

    // 6. Ungeared companion gear-sync cue clears as soon as RPG_EQUIP registers her shotgun
    const gearState = createState({ pcName: 'Sol' });
    applyMessage(
        gearState,
        ai(
            tag('GIVE', { item: 'Pocket Knife', slot: 'weapon', equip: true }) +
            tag('JOIN', { name: 'Hana' }),
        ),
        0,
    );
    const beforeGearPrompt = buildStatePrompt(gearState);
    assert.match(beforeGearPrompt, /Unrecorded gear: Hana currently has no equipped gear in the HUD/);
    applyMessage(gearState, ai('Hana pumps her shotgun.\n' + tag('EQUIP', { item: 'Pump Shotgun', slot: 'ranged', target: 'Hana' })), 1);
    assert.equal(gearState.party[1].equipment.ranged?.name, 'Pump Shotgun');
    assert.doesNotMatch(buildStatePrompt(gearState), /Unrecorded gear:/);

    // 7. Recruiting a numbered enemy with a revealed name ("Demon 2" -> "Asmodeus") renames them immediately!
    const demonChat = [
        ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Demon 1', level: 3 }, { name: 'Demon 2', level: 6 }] })),
        ai('Demon 2 grins and bows: "Call me Asmodeus."\n' + tag('JOIN', { name: 'Demon 2', as: 'Asmodeus' })),
    ];
    const demonState = replayChat(demonChat).state;
    assert.equal(demonState.party.length, 2);
    assert.equal(demonState.party[1].name, 'Asmodeus');
    assert.equal(demonState.party[1].level, 6, 'preserved Demon 2 level after instant rename');
    assert.equal(demonState.combat.enemies.filter((e) => e.state === 'active').length, 1, 'Demon 2 left active enemies');
    assert.equal(demonState.npcRenames?.at(-1)?.from, 'Demon 2');
    assert.equal(demonState.npcRenames?.at(-1)?.to, 'Asmodeus');

    // Also works with {"from":"Demon 2","name":"Asmodeus"}
    const demonChat2 = [
        ai(tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Demon 2', level: 5 }] })),
        ai('She gives her name as Asmodeus.\n' + tag('JOIN', { from: 'Demon 2', name: 'Asmodeus' })),
    ];
    const demonState2 = replayChat(demonChat2).state;
    assert.equal(demonState2.party[1].name, 'Asmodeus');
    assert.equal(demonState2.party[1].level, 5);
});

test('Boss & Climax multi-action turns: solo/Phase-2 BOSS and CLIMAX get 2 distinct actions, scaled x0.75, stripped by SLOWED', () => {
    // 1. Solo BOSS can emit 2 distinct RPG_ATTACKs (scaled x0.75 when both are damaging), capped at 2
    const bossChat = [
        {
            is_user: false,
            mes: 'A horned tyrant steps out.<!-- RPG_JOIN {"name":"Maya"} --><!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Tyrant"}]} -->',
        },
        { is_user: true, mes: '[SKIP]' },
        { is_user: false, mes: 'Wait.<!-- RPG_SKIP {"actor":"Hero"} -->' },
        { is_user: true, mes: '[SKIP]' },
        {
            is_user: false,
            mes:
                'The Tyrant unleashes a combo!' +
                '<!-- RPG_SKIP {"actor":"Maya"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Tyrant","name":"Hell Cleave","target":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Tyrant","name":"Dark Wave","target":"ALL"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Tyrant","name":"Extra Third","target":"Maya"} -->',
        },
    ];
    const bossRes = replayChat(bossChat, { pcName: 'Hero', codeAutoStatuses: false });
    assert.equal(bossRes.state.combat.attacks.length, 2, 'Solo BOSS emits 2 distinct attacks and caps at 2');
    assert.equal(bossRes.state.combat.attacks[0].name, 'Hell Cleave');
    assert.equal(bossRes.state.combat.attacks[1].name, 'Dark Wave');
    assert.equal(bossRes.state.combat.attacks[0].multiActionScaled, true, '1st damaging attack retroactively scaled');
    assert.equal(bossRes.state.combat.attacks[1].multiActionScaled, true, '2nd damaging attack scaled');
    // Base BOSS damage on 20 HP is 12; x0.75 = 9
    assert.equal(bossRes.state.combat.attacks[0].hits[0].damage, 9);

    // Defense prompt includes attack names and multi-part defense bar
    const defPrompt = buildStatePrompt(bossRes.state, { playerMessage: 'Hero parries the cleave and ducks the wave. Maya raises her guard.' });
    assert.match(defPrompt, /multi-part layered signature patterns.*one-step defense gets at most glancing/i);
    assert.match(defPrompt, /"attack":"Hell Cleave"/);
    assert.match(defPrompt, /"attack":"Dark Wave"/);
    assert.match(defPrompt, /glancing hits on PC\/companions always inflict a 1-turn status effect/i);

    // Resolving 2 distinct verdicts against the same boss matches each attack cleanly
    bossChat.push(
        { is_user: true, mes: 'Hero parries the cleave and gets grazed by the wave. Maya blocks the wave.' },
        {
            is_user: false,
            mes:
                'Exchange!' +
                '<!-- RPG_DEFEND {"results":[' +
                '{"attacker":"Tyrant","attack":"Hell Cleave","target":"Hero","verdict":"clean","move":"parry"},' +
                '{"attacker":"Tyrant","attack":"Dark Wave","target":"Hero","verdict":"glancing","move":"late duck"},' +
                '{"attacker":"Tyrant","attack":"Dark Wave","target":"Maya","verdict":"clean","move":"shield block"}' +
                ']} -->',
        },
    );
    const afterDef = replayChat(bossChat, { pcName: 'Hero', codeAutoStatuses: false });
    assert.ok(afterDef.state.party[0].hp < 20, 'Hero took glancing damage from Dark Wave');
    assert.ok(Object.keys(afterDef.state.party[0].statuses).length > 0, 'Hero got a 1-turn status from glancing even in Hybrid mode');
    assert.equal(afterDef.state.party[1].hp, afterDef.state.party[1].maxHp, 'Maya cleanly blocked Dark Wave');
    assert.equal(Object.keys(afterDef.state.party[1].statuses).length, 0, 'Clean defense avoids status');

    // 2. BOSS with an add stays at 1 action until Phase 2 (<=50% HP), while CLIMAX BATTLE always gets 2 actions
    const bossWithAdd = [
        {
            is_user: false,
            mes: 'Boss and minion!<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Warlord"},{"name":"Imp"}]} -->',
        },
        { is_user: true, mes: '[SKIP]' },
        {
            is_user: false,
            mes:
                'Attacks!' +
                '<!-- RPG_SKIP {"actor":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Warlord","name":"Axe Smash","target":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Warlord","name":"War Cry","target":"Hero"} -->',
        },
    ];
    const addRes = replayChat(bossWithAdd, { pcName: 'Hero' });
    assert.equal(addRes.state.combat.attacks.length, 1, 'Non-solo full-HP BOSS is limited to 1 action');

    const climaxWithAdd = [
        {
            is_user: false,
            mes: 'Climax!<!-- RPG_ENCOUNTER {"class":"CLIMAX BATTLE","enemies":[{"name":"Archfiend"},{"name":"Wisp"}]} -->',
        },
        { is_user: true, mes: '[SKIP]' },
        {
            is_user: false,
            mes:
                'Attacks!' +
                '<!-- RPG_SKIP {"actor":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Archfiend","name":"Void Rend","target":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Archfiend","name":"Ruin Pulse","target":"Hero"} -->',
        },
    ];
    const climaxRes = replayChat(climaxWithAdd, { pcName: 'Hero' });
    assert.equal(climaxRes.state.combat.attacks.length, 2, 'CLIMAX BATTLE gets 2 actions even with adds');

    // 3. SLOWED strips a CLIMAX boss back to 1 action
    const slowedClimax = [
        {
            is_user: false,
            mes: 'Climax!<!-- RPG_ENCOUNTER {"class":"CLIMAX BATTLE","enemies":[{"name":"Archfiend"}]} --><!-- RPG_STATUS {"target":"Archfiend","status":"SLOWED","turns":2} -->',
        },
        { is_user: true, mes: '[SKIP]' },
        {
            is_user: false,
            mes:
                'Slowed!' +
                '<!-- RPG_SKIP {"actor":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Archfiend","name":"Void Rend","target":"Hero"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Archfiend","name":"Ruin Pulse","target":"Hero"} -->',
        },
    ];
    const slowedRes = replayChat(slowedClimax, { pcName: 'Hero' });
    assert.equal(slowedRes.state.combat.attacks.length, 1, 'SLOWED strips multi-action boss back to 1 action');

    // 4. NORMAL BATTLE and MINI-BOSS remain capped at 1 action
    for (const cls of ['NORMAL BATTLE', 'MINI-BOSS']) {
        const res = replayChat(
            [
                { is_user: false, mes: `Fight!<!-- RPG_ENCOUNTER {"class":"${cls}","enemies":[{"name":"Brute"}]} -->` },
                { is_user: true, mes: '[SKIP]' },
                {
                    is_user: false,
                    mes:
                        'Swings!<!-- RPG_SKIP {"actor":"Hero"} -->' +
                        '<!-- RPG_ATTACK {"attacker":"Brute","name":"Jab","target":"Hero"} -->' +
                        '<!-- RPG_ATTACK {"attacker":"Brute","name":"Hook","target":"Hero"} -->',
                },
            ],
            { pcName: 'Hero' },
        );
        assert.equal(res.state.combat.attacks.length, 1, `${cls} stays at 1 action per enemy`);
    }
});

test('Glancing hits always inflict a 1-turn status effect on PC and companions across all encounters (including NORMAL and Hybrid/Pure AI)', () => {
    // 1. Hybrid mode (codeAutoStatuses: false) in a NORMAL BATTLE on both PC and companion
    const normalHybrid = [
        {
            is_user: false,
            mes: 'Ambush!<!-- RPG_JOIN {"name":"Nora"} --><!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","ambush":true,"enemies":[{"name":"Thug"}]} --><!-- RPG_ATTACK {"attacker":"Thug","name":"Wild Swing","target":"ALL"} -->',
        },
        { is_user: true, mes: 'We both try to lean back.' },
        {
            is_user: false,
            mes: 'Grazed!<!-- RPG_DEFEND {"results":[{"attacker":"Thug","target":"Hero","verdict":"glancing","move":"lean back"},{"attacker":"Thug","target":"Nora","verdict":"glancing","move":"lean back"}]} -->',
        },
    ];
    const hybridRes = replayChat(normalHybrid, { pcName: 'Hero', codeAutoStatuses: false });
    const heroStatuses = Object.entries(hybridRes.state.party[0].statuses);
    const noraStatuses = Object.entries(hybridRes.state.party[1].statuses);
    assert.ok(heroStatuses.length >= 1, 'PC receives a status effect on glancing in NORMAL BATTLE (Hybrid)');
    assert.equal(heroStatuses[0][1], 1, 'Glancing status lasts 1 turn on PC');
    assert.ok(noraStatuses.length >= 1, 'Companion receives a status effect on glancing in NORMAL BATTLE (Hybrid)');
    assert.equal(noraStatuses[0][1], 1, 'Glancing status lasts 1 turn on companion');

    // 2. Pure AI + HUD mode (aiOutcomes: true) in a NORMAL BATTLE
    const pureAiChat = [
        {
            is_user: false,
            mes: 'Ambush!<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","ambush":true,"enemies":[{"name":"Pyromancer"}]} --><!-- RPG_ATTACK {"attacker":"Pyromancer","name":"Flame Swipe","target":"Hero","damage":6} -->',
        },
        { is_user: true, mes: 'I sidestep late.' },
        {
            is_user: false,
            mes: 'Singed!<!-- RPG_DEFEND {"results":[{"attacker":"Pyromancer","target":"Hero","verdict":"glancing","damage":4,"move":"late sidestep"}],"changes":[{"target":"Hero","targetSide":"party","momentum":10}]} -->',
        },
    ];
    const pureAiRes = replayChat(pureAiChat, { pcName: 'Hero', aiOutcomes: true, codeAutoStatuses: false });
    assert.equal(pureAiRes.state.party[0].statuses.BURNING, 1, 'Pure AI + HUD glancing hit inflicts 1-turn thematic status');
});

test('Per-enemy combat class decouples weak mastermind from monstrous bodyguard in a CLIMAX BATTLE', () => {
    const storyState = createState({ pcName: 'Hero' });
    const storyPrompt = buildStatePrompt(storyState);
    assert.match(storyPrompt, /every enemy MUST ALSO have its own "class"/i);

    const climaxChat = [
        {
            is_user: false,
            mes:
                'The schemer hides behind his monstrous hound!' +
                '<!-- RPG_ENCOUNTER {"class":"CLIMAX BATTLE","enemies":[' +
                '{"name":"Lord Coward","class":"NORMAL BATTLE","size":"weak","level":1},' +
                '{"name":"Iron Hound","class":"CLIMAX BATTLE","size":"strong","level":5}' +
                ']} -->',
        },
        { is_user: true, mes: '[SKIP]' },
    ];
    const startRes = replayChat(climaxChat, { pcName: 'Hero' });
    const [coward, hound] = startRes.state.combat.enemies;

    assert.equal(startRes.state.combat.cls, 'CLIMAX BATTLE', 'Encounter stakes stay CLIMAX BATTLE');
    assert.equal(coward.cls, 'NORMAL BATTLE');
    assert.equal(hound.cls, 'CLIMAX BATTLE');
    assert.ok(coward.maxHp <= 15, `Weak NORMAL mastermind gets Normal weak HP (got ${coward.maxHp})`);
    assert.ok(hound.maxHp >= 250, `Strong LV 5 CLIMAX bodyguard gets massive Climax HP (got ${hound.maxHp})`);
    assert.equal(coward.noResolve, true, 'CLIMAX encounter still locks Resolve');

    const turnPrompt = buildStatePrompt(startRes.state, { playerMessage: '[SKIP]' });
    assert.match(turnPrompt, /Lord Coward \[NORMAL\]/);
    assert.match(turnPrompt, /Multi-action boss turn: Iron Hound may emit up to 2/);
    assert.doesNotMatch(turnPrompt, /Multi-action boss turn:.*Lord Coward/);

    // Enemy turn: Lord Coward is capped at 1 Normal-power attack; Iron Hound gets 2 Climax-power attacks
    climaxChat.push({
        is_user: false,
        mes:
            'They move!' +
            '<!-- RPG_SKIP {"actor":"Hero"} -->' +
            '<!-- RPG_ATTACK {"attacker":"Lord Coward","name":"Panic Slap","target":"Hero"} -->' +
            '<!-- RPG_ATTACK {"attacker":"Lord Coward","name":"Second Slap","target":"Hero"} -->' +
            '<!-- RPG_ATTACK {"attacker":"Iron Hound","name":"Rend","target":"Hero"} -->' +
            '<!-- RPG_ATTACK {"attacker":"Iron Hound","name":"Tremor","target":"Hero"} -->',
    });
    const atkRes = replayChat(climaxChat, { pcName: 'Hero' });
    const cowardAtks = atkRes.state.combat.attacks.filter((a) => a.attacker === 'Lord Coward');
    const houndAtks = atkRes.state.combat.attacks.filter((a) => a.attacker === 'Iron Hound');
    assert.equal(cowardAtks.length, 1, 'NORMAL-classed mastermind is capped at 1 action');
    assert.equal(cowardAtks[0].hits[0].damage, 6, 'NORMAL-classed mastermind deals 30% base HP (6 on 20 HP), not Climax damage');
    assert.equal(houndAtks.length, 2, 'CLIMAX-classed bodyguard gets 2 actions');
    assert.ok(houndAtks[0].hits[0].damage > cowardAtks[0].hits[0].damage * 2, 'CLIMAX bodyguard hits far harder');

    // FEAR works on the NORMAL mastermind but is blocked on the CLIMAX bodyguard
    const fearChat = [
        climaxChat[0],
        { is_user: true, mes: '[SKIP]' },
        {
            is_user: false,
            mes:
                'Terror!<!-- RPG_SKIP {"actor":"Hero"} -->' +
                '<!-- RPG_STATUS {"target":"Lord Coward","status":"FEAR","turns":2} -->' +
                '<!-- RPG_STATUS {"target":"Iron Hound","status":"FEAR","turns":2} -->',
        },
    ];
    const fearRes = replayChat(fearChat, { pcName: 'Hero' });
    assert.equal(fearRes.state.combat.enemies[0].statuses.FEAR, 2, 'NORMAL mastermind can be affected by FEAR');
    assert.equal(fearRes.state.combat.enemies[1].statuses.FEAR, undefined, 'CLIMAX bodyguard is immune to FEAR');
});

test('Opening PC level calibration via RPG_SETUP scales experienced PCs once and never overwrites repeat tags or carried campaigns', () => {
    const fresh = createState({ pcName: 'Vex' });
    const openPrompt = buildStatePrompt(fresh);
    assert.match(openPrompt, /"pcLevel":L/);

    const chat = [
        {
            is_user: false,
            mes: 'You are a seasoned mercenary walking into Neo-Osaka.<!-- RPG_SETUP {"currency":"Credits","mealPrice":15,"pcLevel":6,"build":"striker"} -->',
        },
        { is_user: true, mes: 'I check my rifle.' },
        {
            is_user: false,
            mes: 'Everything checks out.<!-- RPG_SETUP {"pcLevel":50} -->',
        },
    ];
    const res = replayChat(chat, { pcName: 'Vex' });
    assert.equal(res.state.level, 6, 'PC calibrated to LV 6 on opening RPG_SETUP and ignored repeat pcLevel:50');
    assert.equal(res.state.party[0].level, 6);
    assert.equal(res.state.pcLevelCalibrated, true);
    assert.ok(res.state.party[0].maxHp > 20, `LV 6 PC maxHp scaled up (got ${res.state.party[0].maxHp})`);
    assert.equal(res.state.party[0].hp, res.state.party[0].maxHp, 'PC starts at full calibrated HP');
    assert.ok(res.state.party[0].stats.str > res.state.party[0].stats.def, 'Optional striker build applied on calibration');

    const afterPrompt = buildStatePrompt(res.state);
    assert.doesNotMatch(afterPrompt, /"pcLevel":L/, 'pcLevel calibration hint disappears once calibrated');

    // Carried-over LV 1 campaign cannot be overwritten by RPG_SETUP pcLevel
    const lv1Carry = snapshotState(createState({ pcName: 'Rookie' }));
    const carriedRes = replayChat(
        [{ is_user: false, mes: 'New chapter!<!-- RPG_SETUP {"pcLevel":12} -->' }],
        { pcName: 'Rookie', carry: lv1Carry },
    );
    assert.equal(carriedRes.state.level, 1, 'Carried-over campaign ignores opening RPG_SETUP pcLevel');

    // Explicit pcLevel:1 keeps LV 1 and suppresses future calibration hints
    const rookieRes = replayChat(
        [{ is_user: false, mes: 'Your first day out.<!-- RPG_SETUP {"currency":"Gold","mealPrice":10,"pcLevel":1} -->' }],
        { pcName: 'Rookie' },
    );
    assert.equal(rookieRes.state.level, 1);
    assert.equal(rookieRes.state.pcLevelCalibrated, true);
    assert.doesNotMatch(buildStatePrompt(rookieRes.state), /"pcLevel":L/);
});

test('Instant ambush kill marks INSTANT AMBUSH VICTORY clearly and allows immediate instant-win narration', () => {
    const setupChat = [
        { is_user: false, mes: 'You stalk a lone sentry.<!-- RPG_SETUP {"currency":"Gold","mealPrice":10,"pcLevel":5} -->' },
    ];
    const preState = replayChat(setupChat, { pcName: 'Vex' }).state;
    const ambushPrompt = buildStatePrompt(preState, {
        playerMessage: 'I ambush the sentry from the shadows and slash him down!',
    });
    assert.match(ambushPrompt, /OPENING STRIKE DETECTED/);
    assert.match(ambushPrompt, /allowed to narrate the instant kill and immediate victory right in this reply/i);

    const ambushChat = [
        ...setupChat,
        { is_user: true, mes: 'I ambush the sentry from the shadows and slash him down!' },
        {
            is_user: false,
            mes:
                'Before the sentry can draw breath, Vex drops him cleanly in a single lethal strike.' +
                '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","playerAmbush":true,"enemies":[{"name":"Sentry","class":"NORMAL BATTLE","size":"weak","level":1}]} -->' +
                '<!-- RPG_ENV {"objects":["Stone pillar"],"bystanders":[],"factors":["Shadows"]} -->' +
                '<!-- RPG_FIGHT {"actor":"Vex","target":"Sentry","verdict":"critical","lethal":true} -->',
        },
    ];
    const res = replayChat(ambushChat, { pcName: 'Vex' });
    assert.equal(res.state.combat, null, 'Instant ambush kill ends combat immediately');
    assert.equal(res.state.aftermath?.outcome, 'victory');
    assert.equal(res.state.aftermath?.instantAmbush, true, 'aftermath flagged as instantAmbush');
    assert.equal(res.state.aftermath?.recap?.instantAmbush, true, 'recap flagged as instantAmbush');
    assert.deepEqual(res.state.aftermath?.recap?.killed, ['Sentry']);
    const turnEvents = (res.events.get(2) ?? []).map((e) => e.text).join('\n');
    assert.match(turnEvents, /INSTANT AMBUSH VICTORY! Eliminated all foes before they could react!/);
    assert.match(turnEvents, /Recap: instant ambush win/);

    const aftermathPrompt = buildStatePrompt(res.state);
    assert.match(aftermathPrompt, /BATTLE OVER — INSTANT AMBUSH VICTORY/);
});





