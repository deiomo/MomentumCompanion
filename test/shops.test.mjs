import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replayChat, snapshotState } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { applyShopRestock, findShopForScene, parseDayNumber } from '../modules/engine/shops.js';
import { buildShopView } from '../modules/shopUi.js';

const ai = (mes, extra) => ({ is_user: false, mes, ...(extra ? { extra } : {}) });
const user = (mes) => ({ is_user: true, mes });

test('shop stock stays 100% consistent after 200+ turns away and survives carry-over', () => {
    const chat = [
        ai(
            'Welcome to the smithy!\n' +
            '<!-- RPG_SETUP {"currency":"gold"} -->\n' +
            '<!-- RPG_GOLD {"amount":300} -->\n' +
            '<!-- RPG_SCENE {"location":"Iron & Ember Smithy","region":"Oakhaven","date":"Day 1","zone":"Dangerous"} -->\n' +
            '<!-- RPG_SHOP {"name":"Iron & Ember Smithy","merchant":"Bram","restockDays":3,"add":[' +
            '{"name":"Health Potion","price":25,"qty":4,"staple":true,"heal":true},' +
            '{"name":"Ashwood Blade","price":120,"qty":1,"staple":false,"slot":"weapon","tier":"uncommon","atk":4}' +
            ']} -->',
            {
                momentum_fixes: [
                    { op: 'shop', action: 'buy', shop: 'Iron & Ember Smithy', item: 'Health Potion', qty: 2 },
                    { op: 'shop', action: 'buy', shop: 'Iron & Ember Smithy', item: 'Ashwood Blade', qty: 1 },
                ],
            },
        ),
        // Leave the shop and adventure for 200 turns elsewhere on the same day.
        ai('You head out.\n<!-- RPG_SCENE {"location":"Whispering Woods","region":"Oakhaven","date":"Day 1"} -->'),
    ];
    for (let i = 0; i < 100; i++) {
        chat.push(user(`Explore step ${i}`), ai(`Nothing happens on step ${i}.`));
    }
    // Return to the exact same shop 200+ messages later.
    chat.push(ai('Back at the smithy.\n<!-- RPG_SCENE {"location":"Iron & Ember Smithy","region":"Oakhaven","date":"Day 1"} -->'));

    const { state } = replayChat(chat);
    assert.equal(state.gold, 300 - 50 - 120);
    assert.equal(state.inventory.find((i) => i.name === 'Health Potion')?.qty, 2);
    assert.equal(state.inventory.find((i) => i.name === 'Ashwood Blade')?.atk, 4);

    const shop = findShopForScene(state.shops, state.scene);
    assert.ok(shop);
    assert.equal(shop.merchant, 'Bram');
    assert.equal(shop.stock.find((i) => i.name === 'Health Potion').qty, 2);
    assert.equal(shop.stock.find((i) => i.name === 'Ashwood Blade').qty, 0);

    // Carry-over into a brand new chat preserves the shop ledger intact.
    const snap = snapshotState(state);
    const carried = replayChat([], { carry: snap }).state;
    const carriedShop = findShopForScene(carried.shops, carried.scene);
    assert.ok(carriedShop);
    assert.equal(carriedShop.stock.find((i) => i.name === 'Health Potion').qty, 2);
    assert.equal(carriedShop.stock.find((i) => i.name === 'Ashwood Blade').qty, 0);
});

test('staples auto-restock after restockDays while uniques stay sold out, and RPG_SHOP patches incrementally', () => {
    const chat = [
        ai(
            'Opening shop.\n' +
            '<!-- RPG_SETUP {"currency":"gold"} -->\n' +
            '<!-- RPG_GOLD {"amount":500} -->\n' +
            '<!-- RPG_SCENE {"location":"Market Stall","date":"Day 1"} -->\n' +
            '<!-- RPG_SHOP {"name":"Market Stall","restockDays":3,"add":[' +
            '{"name":"Ration","price":10,"qty":5,"staple":true},' +
            '{"name":"Moonlight Ring","price":200,"qty":1,"staple":false,"slot":"accessory","def":3}' +
            ']} -->',
            {
                momentum_fixes: [
                    { op: 'shop', action: 'buy', shop: 'Market Stall', item: 'Ration', qty: 4 },
                    { op: 'shop', action: 'buy', shop: 'Market Stall', item: 'Moonlight Ring', qty: 1 },
                ],
            },
        ),
        // Leave for 4 days.
        ai('Travel.\n<!-- RPG_SCENE {"location":"High Road","date":"Day 5"} -->'),
        // Return on Day 5: prompt should show restocked staples, sold-out unique, and expansion cue!
        ai('Return.\n<!-- RPG_SCENE {"location":"Market Stall","date":"Day 5"} -->'),
    ];
    const { state } = replayChat(chat);
    const awayPrompt = buildStatePrompt({ ...state, scene: { location: 'High Road', date: 'Day 5' } });
    assert.doesNotMatch(awayPrompt, /Shop "Market Stall"/, 'zero shop tokens when away from the shop');

    const atShopPrompt = buildStatePrompt(state);
    assert.match(atShopPrompt, /Shop "Market Stall"/);
    assert.match(atShopPrompt, /Ration \(10 gold, x5\)/, 'staple auto-restocked on Day 5');
    assert.match(atShopPrompt, /Moonlight Ring \(200 gold, SOLD OUT\)/, 'unique stays sold out');
    assert.match(atShopPrompt, /Time or level progressed/, 'expansion cue shown after restockDays');

    // AI expands stock incrementally without wiping existing items.
    chat.push(ai(
        'A new shipment arrived!\n' +
        '<!-- RPG_SHOP {"name":"Market Stall","add":[{"name":"Silver Dagger","price":90,"qty":2,"staple":false,"slot":"weapon","atk":3}]} -->',
    ));
    const expanded = replayChat(chat).state;
    const shop = findShopForScene(expanded.shops, expanded.scene);
    assert.equal(shop.stock.length, 3);
    assert.equal(shop.stock.find((i) => i.name === 'Ration').qty, 5);
    assert.equal(shop.stock.find((i) => i.name === 'Moonlight Ring').qty, 0);
    assert.equal(shop.stock.find((i) => i.name === 'Silver Dagger').qty, 2);

    // After AI restocks/expands on Day 5, the expansion cue clears.
    assert.doesNotMatch(buildStatePrompt(expanded), /Time or level progressed/);
});

test('selling to a shop adds to that merchant buyback list and buyback restores the item', () => {
    const chat = [
        ai(
            'Shop.\n' +
            '<!-- RPG_SETUP {"currency":"gold"} -->\n' +
            '<!-- RPG_GIVE {"item":"Old Compass","qty":1,"slot":"item"} -->\n' +
            '<!-- RPG_SCENE {"location":"Curio Shop","date":"Day 2"} -->\n' +
            '<!-- RPG_SHOP {"name":"Curio Shop","merchant":"Vex","add":[{"name":"Lantern Oil","price":15,"qty":3,"staple":true}]} -->',
            {
                momentum_fixes: [
                    { op: 'shop', action: 'sell', shop: 'Curio Shop', item: 'Old Compass', qty: 1, price: 30 },
                ],
            },
        ),
    ];
    const afterSell = replayChat(chat).state;
    assert.equal(afterSell.gold, 30);
    assert.equal(afterSell.inventory.find((i) => i.name === 'Old Compass'), undefined);
    assert.equal(afterSell.shops[0].buyback.length, 1);
    assert.equal(afterSell.shops[0].buyback[0].name, 'Old Compass');
    assert.equal(afterSell.shops[0].buyback[0].price, 30);

    // Now buy it back from the same shop.
    chat[0].extra.momentum_fixes.push({ op: 'shop', action: 'buyback', shop: 'Curio Shop', item: 'Old Compass', qty: 1 });
    const afterBuyback = replayChat(chat).state;
    assert.equal(afterBuyback.gold, 0);
    assert.equal(afterBuyback.inventory.find((i) => i.name === 'Old Compass')?.qty, 1);
    assert.equal(afterBuyback.shops[0].buyback.length, 0);
});

test('parseDayNumber and applyShopRestock handle varied date formats cleanly', () => {
    assert.equal(parseDayNumber('Day 14, Tuesday'), 14);
    assert.equal(parseDayNumber('day 1'), 1);
    assert.equal(parseDayNumber('Autumn'), null);
    const shop = {
        restockDays: 2,
        stockedDay: 1,
        stock: [
            { name: 'Herb', price: 5, qty: 1, maxStock: 5, staple: true },
            { name: 'Relic', price: 500, qty: 0, staple: false },
        ],
    };
    assert.equal(applyShopRestock(shop, 2), 0);
    assert.equal(applyShopRestock(shop, 3), 1);
    assert.equal(shop.stock[0].qty, 5);
    assert.equal(shop.stock[1].qty, 0);
});

test('buildShopView renders Buy/Sell/Buyback tabs and dispatches shop fixes', async () => {
    const prevDoc = globalThis.document;
    class FakeEl {
        constructor(tag) {
            this.tagName = tag.toUpperCase();
            this.className = '';
            this.textContent = '';
            this.children = [];
            this.listeners = new Map();
            this.attributes = new Map();
            this.disabled = false;
            this.value = '';
            this.checked = false;
        }
        append(...nodes) {
            for (const n of nodes) this.children.push(n);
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
        const fixes = [];
        const state = {
            gold: 100,
            currency: 'gold',
            level: 2,
            combat: null,
            gameOver: false,
            scene: { location: 'Forge', date: 'Day 1' },
            inventory: [{ name: 'Scrap Metal', qty: 2, slot: 'item' }],
            shops: [
                {
                    id: 'forge',
                    name: 'Forge',
                    location: 'Forge',
                    merchant: 'Bram',
                    restockDays: 3,
                    stockedDay: 1,
                    stockedLevel: 2,
                    stock: [{ name: 'Iron Sword', price: 60, qty: 1, staple: false, slot: 'weapon', atk: 3 }],
                    buyback: [],
                },
            ],
        };
        const view = buildShopView(state, {
            onFix: (fix) => fixes.push(fix),
            getState: () => state,
        });
        const buyBtn = view.findAll((n) => n.className.includes('momentum-shop-buy'))[0];
        assert.ok(buyBtn, 'Buy button rendered');
        buyBtn.click();
        await Promise.resolve();
        assert.equal(fixes.length, 1);
        assert.deepEqual(fixes[0], { op: 'shop', action: 'buy', shopId: 'forge', item: 'Iron Sword', qty: 1 });

        // Moving away from the shop turns it into preview-only mode: stock stays visible, Buy/Sell/Buyback are disabled.
        state.scene = { location: 'Town Square', date: 'Day 1' };
        state.shops[0].buyback = [{ name: 'Old Dagger', price: 15, qty: 1, slot: 'weapon', atk: 1 }];
        const awayView = buildShopView(state, {
            onFix: (fix) => fixes.push(fix),
            getState: () => state,
        });
        const banner = awayView.findAll((n) => n.className.includes('momentum-shop-preview-banner'))[0];
        assert.ok(banner, 'Preview-only banner shown when away from shop');
        assert.match(banner.textContent, /Preview only — head to Forge.*currently at Town Square/);
        const awayBuyBtn = awayView.findAll((n) => n.className.includes('momentum-shop-buy'))[0];
        assert.equal(awayBuyBtn.disabled, true, 'Buy button disabled while away from shop');
        // Switch to Sell tab and verify Sell is disabled
        const sellTab = awayView.findAll((n) => n.tagName === 'BUTTON' && n.textContent.startsWith('Sell'))[0];
        sellTab.click();
        const awaySellBtn = awayView.findAll((n) => n.tagName === 'BUTTON' && n.className.includes('momentum-shop-sell'))[0];
        assert.equal(awaySellBtn.disabled, true, 'Sell button disabled while away from shop');
        // Switch to Buyback tab and verify Buy back is disabled
        const buybackTab = awayView.findAll((n) => n.tagName === 'BUTTON' && n.textContent.startsWith('Buyback'))[0];
        buybackTab.click();
        const awayBuybackBtn = awayView.findAll((n) => n.className.includes('momentum-shop-buy'))[0];
        assert.equal(awayBuybackBtn.disabled, true, 'Buyback button disabled while away from shop');
    } finally {
        globalThis.document = prevDoc;
    }

    // Engine-level guard: remote buy/sell fixes are rejected while away, and succeed once back at the shop
    const remoteChat = [
        ai(
            '<!-- RPG_SETUP {"currency":"gold","mealPrice":10} -->' +
            '<!-- RPG_GOLD {"amount":100} -->' +
            '<!-- RPG_SCENE {"location":"Forge","date":"Day 1"} -->' +
            '<!-- RPG_SHOP {"name":"Forge","location":"Forge","add":[{"name":"Iron Sword","price":60,"qty":1,"staple":false,"slot":"weapon","atk":3}]} -->',
        ),
        user('I head out to the Town Square.'),
        ai(
            'You step into the Town Square.<!-- RPG_SCENE {"location":"Town Square","date":"Day 1"} -->',
            {
                momentum_fixes: [
                    { op: 'shop', action: 'buy', shop: 'Forge', item: 'Iron Sword', qty: 1 },
                ],
            },
        ),
    ];
    const awayRes = replayChat(remoteChat);
    assert.equal(awayRes.state.gold, 100, 'Remote buy did not spend gold while away from Forge');
    assert.equal(awayRes.state.shops[0].stock[0].qty, 1, 'Remote buy did not decrement Forge stock');
    assert.match(
        (awayRes.events.get(2) ?? []).map((e) => e.text).join('\n'),
        /Preview only: head to Forge in the story to trade there/,
    );

    // Returning to Forge allows buying normally
    remoteChat.push(
        user('I head back into the Forge.'),
        ai(
            'Back at the anvil.<!-- RPG_SCENE {"location":"Forge","date":"Day 1"} -->',
            {
                momentum_fixes: [
                    { op: 'shop', action: 'buy', shop: 'Forge', item: 'Iron Sword', qty: 1 },
                ],
            },
        ),
    );
    const backRes = replayChat(remoteChat);
    assert.equal(backRes.state.gold, 40, 'Returning to Forge allows buying Iron Sword');
    assert.equal(backRes.state.shops[0].stock[0].qty, 0);
});

