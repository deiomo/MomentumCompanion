// Interactive JRPG-style Shop Screen for persistent per-location shop ledgers.
// Pure DOM builder (`buildShopView`) is separated from SillyTavern popup wiring (`openShopScreen`)
// so it can be unit-tested cleanly in Node.
import * as R from './engine/rules.js';
import {
    applyShopRestock,
    cloneShops,
    estimateSellPrice,
    findShopForScene,
    isPartyAtShop,
    parseDayNumber,
} from './engine/shops.js';

function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== '') node.textContent = text;
    return node;
}

function btn(label, className, onClick, { disabled = false, title = '' } = {}) {
    const node = el('button', className, label);
    node.type = 'button';
    node.disabled = Boolean(disabled);
    if (title) node.title = title;
    if (onClick) node.addEventListener('click', onClick);
    return node;
}

function itemBadges(item) {
    const badges = [];
    if (item.slot && item.slot !== 'item') badges.push(item.slot.toUpperCase());
    if (item.tier) badges.push(item.tier.toUpperCase());
    if (item.atk) badges.push(`ATK +${item.atk}`);
    if (item.def) badges.push(`DEF +${item.def}`);
    if (item.heal) badges.push('HEAL');
    if (item.offense) badges.push(item.offense === 'area' ? 'AOE' : 'OFFENSE');
    if (item.inflict) badges.push(item.inflict);
    return badges;
}

/**
 * Builds an interactive Shop Screen DOM tree that re-renders in-place on every transaction.
 * @param {object} initialState
 * @param {{scene?: object|null, onFix?: (fix: object) => Promise<void>|void, getState?: () => object|null, getScene?: () => object|null}} options
 */
export function buildShopView(initialState, { scene: initialScene = null, onFix = null, getState = null, getScene = null } = {}) {
    const root = el('div', 'momentum-shop');
    const ui = {
        tab: 'buy',
        selectedShopId: '',
        addFormOpen: false,
        newShopOpen: false,
        busy: false,
        notice: '',
    };

    const currentState = () => (getState ? getState() : initialState) ?? initialState;
    const currentScene = () => (getScene ? getScene() : initialScene) ?? currentState()?.scene ?? null;

    const runFix = async (fix, okNotice = '') => {
        if (!onFix || ui.busy) return;
        ui.busy = true;
        ui.notice = '';
        draw();
        try {
            await onFix(fix);
            ui.notice = okNotice;
        } catch (err) {
            ui.notice = err?.message ?? String(err);
        } finally {
            ui.busy = false;
            draw();
        }
    };

    function draw() {
        root.replaceChildren();
        const state = currentState();
        const scene = currentScene();
        if (!state) {
            root.append(el('div', 'momentum-muted', 'No active RPG state.'));
            return;
        }
        const rawShops = Array.isArray(state.shops) ? cloneShops(state.shops) : [];
        const currentDay = parseDayNumber(scene?.date);
        for (const s of rawShops) {
            if (currentDay !== null) applyShopRestock(s, currentDay);
        }

        const sceneShop = findShopForScene(rawShops, scene);
        if (!ui.selectedShopId || !rawShops.some((s) => s.id === ui.selectedShopId)) {
            ui.selectedShopId = sceneShop?.id ?? rawShops.at(-1)?.id ?? '';
        }
        const shop = rawShops.find((s) => s.id === ui.selectedShopId) ?? null;
        const canEdit = Boolean(onFix && !state.combat && !state.gameOver);
        const atSelectedShop = Boolean(shop && isPartyAtShop(shop, scene));
        const canTrade = Boolean(canEdit && atSelectedShop);
        const awayTip = shop && !atSelectedShop ? `Head to ${shop.location || shop.name} in the story to trade here` : '';
        const cur = state.currency || 'money';

        // Header bar
        const header = el('div', 'momentum-shop-header');
        const left = el('div', 'momentum-shop-picker');
        if (rawShops.length) {
            const select = el('select', 'text_pole momentum-shop-select');
            select.setAttribute('aria-label', 'Select shop');
            for (const s of rawShops) {
                const opt = el('option', '', s.name + (s.region ? ` (${s.region})` : '') + (sceneShop?.id === s.id ? ' · here' : ''));
                opt.value = s.id;
                opt.selected = s.id === ui.selectedShopId;
                select.append(opt);
            }
            select.addEventListener('change', () => {
                ui.selectedShopId = select.value;
                ui.notice = '';
                draw();
            });
            left.append(select);
        } else {
            left.append(el('strong', '', 'Shops'));
        }
        if (canEdit) {
            left.append(
                btn(ui.newShopOpen ? 'Cancel' : '+ New Shop', 'momentum-world-btn', () => {
                    ui.newShopOpen = !ui.newShopOpen;
                    draw();
                }),
            );
        }
        const right = el('div', 'momentum-shop-wallet');
        right.append(el('span', 'momentum-shop-gold', `💰 ${R.money(state.gold ?? 0, cur)}`));
        if (shop && canEdit) {
            right.append(
                btn('↻ Restock staples', 'momentum-world-btn', () =>
                    runFix({ op: 'shop', action: 'restock', shopId: shop.id }, `Restocked staples at ${shop.name}.`),
                { disabled: ui.busy, title: 'Refill all staple items to their max stock' }),
            );
        }
        header.append(left, right);
        root.append(header);

        if (ui.notice) {
            root.append(el('div', 'momentum-shop-notice', ui.notice));
        }

        // New shop form
        if (ui.newShopOpen && canEdit) {
            const form = el('div', 'momentum-shop-form');
            const nameInput = el('input', 'text_pole');
            nameInput.placeholder = 'Shop name (e.g. Iron & Ember Smithy)';
            nameInput.value = scene?.location ?? '';
            const merchantInput = el('input', 'text_pole');
            merchantInput.placeholder = 'Merchant name (optional)';
            const daysInput = el('input', 'text_pole');
            daysInput.type = 'number';
            daysInput.min = '1';
            daysInput.max = '365';
            daysInput.value = '3';
            daysInput.title = 'In-game days before staples auto-restock';
            const createBtn = btn('Create Shop', 'momentum-world-btn', () => {
                const name = nameInput.value.trim();
                if (!name) return;
                ui.newShopOpen = false;
                runFix({
                    op: 'shop',
                    action: 'create',
                    name,
                    location: scene?.location || name,
                    region: scene?.region || '',
                    merchant: merchantInput.value.trim(),
                    restockDays: Number(daysInput.value) || 3,
                }, `Opened "${name}".`);
            });
            form.append(nameInput, merchantInput, daysInput, createBtn);
            root.append(form);
        }

        if (!shop) {
            root.append(
                el(
                    'div',
                    'momentum-muted momentum-shop-empty',
                    'No shops recorded yet. Visit a shop in the story (the AI will stock it via RPG_SHOP) or click "+ New Shop" to create one here.',
                ),
            );
            return;
        }

        // Shop meta line
        const metaBits = [
            shop.merchant && `Merchant: ${shop.merchant}`,
            shop.location && shop.location !== shop.name && `At: ${shop.location}`,
            shop.region && `Region: ${shop.region}`,
            shop.stockedDay != null && `Last stocked: Day ${shop.stockedDay}`,
            shop.stockedLevel != null && `Lv ${shop.stockedLevel}`,
            `Staples restock every ${shop.restockDays ?? 3}d`,
        ].filter(Boolean);
        root.append(el('div', 'momentum-shop-meta', metaBits.join(' · ')));

        if (state.combat) {
            root.append(el('div', 'momentum-muted', 'Trading is disabled during combat.'));
        } else if (!atSelectedShop) {
            const where = scene?.location ? ` (currently at ${scene.location})` : '';
            root.append(
                el(
                    'div',
                    'momentum-shop-notice momentum-shop-preview-banner',
                    `Preview only — head to ${shop.location || shop.name} in the story to buy or sell here${where}.`,
                ),
            );
        }

        // Tabs
        const tabs = el('div', 'momentum-shop-tabs');
        const tabDefs = [
            { key: 'buy', label: `Buy (${shop.stock.length})` },
            { key: 'sell', label: `Sell (${(state.inventory ?? []).length})` },
            { key: 'buyback', label: `Buyback (${(shop.buyback ?? []).length})` },
        ];
        for (const t of tabDefs) {
            const b = btn(t.label, `momentum-world-btn${ui.tab === t.key ? ' is-active' : ''}`, () => {
                ui.tab = t.key;
                draw();
            });
            tabs.append(b);
        }
        root.append(tabs);

        const body = el('div', 'momentum-shop-list');

        if (ui.tab === 'buy') {
            if (!shop.stock.length) {
                body.append(el('div', 'momentum-muted', 'No wares stocked yet.'));
            }
            for (const item of shop.stock) {
                const row = el('div', `momentum-shop-row${item.qty === 0 ? ' is-soldout' : ''}`);
                const info = el('div', 'momentum-shop-item-info');
                const titleLine = el('div', 'momentum-shop-item-title');
                titleLine.append(el('strong', '', item.name));
                titleLine.append(el('span', `momentum-shop-tag ${item.staple ? 'is-staple' : 'is-unique'}`, item.staple ? 'Staple' : 'Unique'));
                for (const badge of itemBadges(item)) {
                    titleLine.append(el('span', 'momentum-shop-tag', badge));
                }
                info.append(titleLine);
                if (item.note) info.append(el('div', 'momentum-muted', item.note));

                const actions = el('div', 'momentum-shop-item-actions');
                const stockLabel = item.qty === 0 ? 'SOLD OUT' : item.qty != null ? `x${item.qty}` : '∞';
                actions.append(el('span', 'momentum-shop-stock', stockLabel));
                actions.append(el('span', 'momentum-shop-price', R.money(item.price, cur)));

                const canBuyOne = canTrade && !ui.busy && (item.qty == null || item.qty >= 1) && (state.gold ?? 0) >= item.price;
                actions.append(
                    btn('Buy', 'momentum-world-btn momentum-shop-buy', () =>
                        runFix({ op: 'shop', action: 'buy', shopId: shop.id, item: item.name, qty: 1 }, `Bought ${item.name}.`),
                    { disabled: !canBuyOne, title: awayTip }),
                );
                if ((item.qty == null || item.qty >= 5) && (state.gold ?? 0) >= item.price * 5) {
                    actions.append(
                        btn('×5', 'momentum-world-btn', () =>
                            runFix({ op: 'shop', action: 'buy', shopId: shop.id, item: item.name, qty: 5 }, `Bought 5× ${item.name}.`),
                        { disabled: !canTrade || ui.busy, title: awayTip }),
                    );
                }
                if (canEdit) {
                    actions.append(
                        btn('×', 'momentum-world-btn momentum-shop-remove', () =>
                            runFix({ op: 'shop', action: 'removeItem', shopId: shop.id, item: item.name }, `Removed ${item.name}.`),
                        { disabled: ui.busy, title: 'Remove item from shop stock' }),
                    );
                }
                row.append(info, actions);
                body.append(row);
            }

            // Manual add/edit stock toggle
            if (canEdit) {
                const addWrap = el('div', 'momentum-shop-add-wrap');
                addWrap.append(
                    btn(ui.addFormOpen ? 'Hide Stock Editor' : '+ Add / Edit Stock', 'momentum-world-btn', () => {
                        ui.addFormOpen = !ui.addFormOpen;
                        draw();
                    }),
                );
                if (ui.addFormOpen) {
                    const form = el('div', 'momentum-shop-form');
                    const nameIn = el('input', 'text_pole');
                    nameIn.placeholder = 'Item name';
                    const priceIn = el('input', 'text_pole');
                    priceIn.type = 'number';
                    priceIn.min = '1';
                    priceIn.placeholder = 'Price';
                    priceIn.value = '25';
                    const qtyIn = el('input', 'text_pole');
                    qtyIn.type = 'number';
                    qtyIn.min = '0';
                    qtyIn.placeholder = 'Qty (blank = ∞)';
                    qtyIn.value = '5';
                    const slotIn = el('select', 'text_pole');
                    for (const s of ['item', 'weapon', 'ranged', 'armor', 'accessory']) {
                        const o = el('option', '', s);
                        o.value = s;
                        slotIn.append(o);
                    }
                    const atkIn = el('input', 'text_pole');
                    atkIn.type = 'number';
                    atkIn.min = '0';
                    atkIn.placeholder = 'ATK';
                    const defIn = el('input', 'text_pole');
                    defIn.type = 'number';
                    defIn.min = '0';
                    defIn.placeholder = 'DEF';
                    const noteIn = el('input', 'text_pole');
                    noteIn.placeholder = 'Short note (optional)';
                    const stapleBox = el('input');
                    stapleBox.type = 'checkbox';
                    stapleBox.checked = true;
                    const stapleLbl = el('label', 'momentum-profile-lock');
                    stapleLbl.append(stapleBox, ' Staple (auto-restocks)');
                    const healBox = el('input');
                    healBox.type = 'checkbox';
                    const healLbl = el('label', 'momentum-profile-lock');
                    healLbl.append(healBox, ' Healing');
                    const saveBtn = btn('Save Item', 'momentum-world-btn', () => {
                        const name = nameIn.value.trim();
                        if (!name) return;
                        const item = {
                            name,
                            price: Math.max(1, Number(priceIn.value) || 10),
                            qty: qtyIn.value.trim() === '' ? null : Math.max(0, Number(qtyIn.value) || 0),
                            slot: slotIn.value,
                            staple: stapleBox.checked,
                            heal: healBox.checked || undefined,
                            atk: Number(atkIn.value) > 0 ? Number(atkIn.value) : undefined,
                            def: Number(defIn.value) > 0 ? Number(defIn.value) : undefined,
                            note: noteIn.value.trim() || undefined,
                        };
                        runFix({ op: 'shop', action: 'addItem', shopId: shop.id, item }, `Saved "${name}".`);
                    });
                    form.append(nameIn, priceIn, qtyIn, slotIn, atkIn, defIn, noteIn, stapleLbl, healLbl, saveBtn);
                    addWrap.append(form);
                }
                body.append(addWrap);
            }
        } else if (ui.tab === 'sell') {
            const bag = state.inventory ?? [];
            if (!bag.length) {
                body.append(el('div', 'momentum-muted', 'Your bag is empty.'));
            }
            for (const item of bag) {
                const row = el('div', 'momentum-shop-row');
                const info = el('div', 'momentum-shop-item-info');
                const titleLine = el('div', 'momentum-shop-item-title');
                titleLine.append(el('strong', '', `${item.name}${item.qty > 1 ? ` ×${item.qty}` : ''}`));
                for (const badge of itemBadges(item)) {
                    titleLine.append(el('span', 'momentum-shop-tag', badge));
                }
                info.append(titleLine);

                const actions = el('div', 'momentum-shop-item-actions');
                const suggested = estimateSellPrice(item, shop, state);
                const priceIn = el('input', 'text_pole momentum-shop-sell-price');
                priceIn.type = 'number';
                priceIn.min = '1';
                priceIn.value = String(suggested);
                priceIn.disabled = !canTrade || ui.busy;
                priceIn.setAttribute('aria-label', `Sell price for ${item.name}`);
                actions.append(priceIn, el('span', 'momentum-muted', cur));
                actions.append(
                    btn('Sell 1', 'momentum-world-btn momentum-shop-sell', () => {
                        const unit = Math.max(1, Number(priceIn.value) || suggested);
                        runFix({ op: 'shop', action: 'sell', shopId: shop.id, item: item.name, qty: 1, price: unit }, `Sold ${item.name}.`);
                    }, { disabled: !canTrade || ui.busy, title: awayTip }),
                );
                if (item.qty > 1) {
                    actions.append(
                        btn(`Sell all (${item.qty})`, 'momentum-world-btn', () => {
                            const unit = Math.max(1, Number(priceIn.value) || suggested);
                            runFix({ op: 'shop', action: 'sell', shopId: shop.id, item: item.name, qty: item.qty, price: unit }, `Sold ${item.qty}× ${item.name}.`);
                        }, { disabled: !canTrade || ui.busy, title: awayTip }),
                    );
                }
                row.append(info, actions);
                body.append(row);
            }
        } else {
            const buyback = shop.buyback ?? [];
            if (!buyback.length) {
                body.append(el('div', 'momentum-muted', 'No items sold to this merchant yet.'));
            }
            for (const item of buyback) {
                const row = el('div', 'momentum-shop-row');
                const info = el('div', 'momentum-shop-item-info');
                const titleLine = el('div', 'momentum-shop-item-title');
                titleLine.append(el('strong', '', `${item.name}${item.qty > 1 ? ` ×${item.qty}` : ''}`));
                for (const badge of itemBadges(item)) {
                    titleLine.append(el('span', 'momentum-shop-tag', badge));
                }
                info.append(titleLine);

                const actions = el('div', 'momentum-shop-item-actions');
                actions.append(el('span', 'momentum-shop-price', R.money(item.price, cur)));
                const canAfford = canTrade && !ui.busy && (state.gold ?? 0) >= item.price;
                actions.append(
                    btn('Buy back', 'momentum-world-btn momentum-shop-buy', () =>
                        runFix({ op: 'shop', action: 'buyback', shopId: shop.id, item: item.name, qty: 1 }, `Bought back ${item.name}.`),
                    { disabled: !canAfford, title: awayTip }),
                );
                row.append(info, actions);
                body.append(row);
            }
        }

        root.append(body);
    }

    draw();
    return root;
}

/** Opens the Shop Screen inside SillyTavern's popup modal. */
export async function openShopScreen(getContext, options) {
    const { callGenericPopup, POPUP_TYPE } = getContext();
    const initial = options.getState ? options.getState() : options.state;
    const view = buildShopView(initial, options);
    await callGenericPopup(view, POPUP_TYPE?.TEXT ?? 1, '', {
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        okButton: 'Close',
    });
}
