// Persistent, living shop ledgers keyed by location + region.
// Stock survives hundreds of turns, swipes, branching, and chat carry-over
// without relying on LLM context memory.
import { PLACEHOLDER_NAMES } from './npcIdentity.js';
import { identityKey, nameKey } from './text.js';
import * as R from './rules.js';
import { MASTER_CONFIG, onMasterConfigChange } from '../masterConfig.js';

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const toInt = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number) : null;
};

export let MAX_SHOPS = 60;
export let MAX_SHOP_STOCK = 40;
export let MAX_SHOP_BUYBACK = 20;
export const MAX_BAG_ITEM_QTY = 999;
export let DEFAULT_RESTOCK_DAYS = 3;
export let DEFAULT_BUYBACK_RATE = 0.5;

function syncShopsFromMasterConfig(cfg = MASTER_CONFIG) {
    const sh = cfg?.balance?.economy?.shops;
    if (!sh) return;
    if (Number.isFinite(sh.maxShops)) MAX_SHOPS = clamp(Math.trunc(sh.maxShops), 5, 200);
    if (Number.isFinite(sh.maxShopStock)) MAX_SHOP_STOCK = clamp(Math.trunc(sh.maxShopStock), 5, 100);
    if (Number.isFinite(sh.maxShopBuyback)) MAX_SHOP_BUYBACK = clamp(Math.trunc(sh.maxShopBuyback), 5, 60);
    if (Number.isFinite(sh.defaultRestockDays)) DEFAULT_RESTOCK_DAYS = clamp(Math.trunc(sh.defaultRestockDays), 1, 365);
    if (Number.isFinite(sh.defaultBuybackRate)) DEFAULT_BUYBACK_RATE = clamp(sh.defaultBuybackRate, 0.05, 1);
}
syncShopsFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncShopsFromMasterConfig);

const VALID_SLOTS = new Set(['item', 'weapon', 'ranged', 'armor', 'accessory']);
const VALID_TIERS = new Set(['common', 'uncommon', 'rare', 'epic', 'legendary']);

function cleanStr(value, max = 60) {
    if (value === null || value === undefined || typeof value === 'boolean') return '';
    return String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanShopItemName(value, max = 40) {
    if (typeof value === 'number') return '';
    const cleaned = cleanStr(value, max);
    if (!cleaned || (!nameKey(cleaned) && !/\p{Extended_Pictographic}/u.test(cleaned)) || /^-\d+(?:\.\d+)?$/.test(cleaned)) {
        return '';
    }
    if (PLACEHOLDER_NAMES.has(cleaned.toLowerCase()) || /^(?:unknown|unnamed|blank|\?+)$/i.test(cleaned)) return '';
    return cleaned;
}

/** Extracts an in-game day number from a scene date string like "Day 14, Tuesday". */
export function parseDayNumber(dateStr) {
    const m = String(dateStr ?? '').match(/\bday\s+(\d{1,6})\b/i);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** Canonical lookup key for a shop (name/location + optional region). */
export function shopKey(name, region = '') {
    const loc = identityKey(name);
    if (!loc) return '';
    const reg = identityKey(region);
    return reg ? `${loc}::${reg}` : loc;
}

/** Normalizes a single shop catalog or buyback item. */
export function normalizeShopItem(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const name = cleanShopItemName(raw.name ?? raw.item, 40);
    if (!name) return null;
    const rawPrice = toInt(raw.price ?? raw.cost ?? raw.value);
    const price = rawPrice !== null && rawPrice > 0 ? clamp(rawPrice, 1, 999999999) : 10;
    const slot = VALID_SLOTS.has(String(raw.slot ?? '').toLowerCase()) ? String(raw.slot).toLowerCase() : 'item';
    const tier = VALID_TIERS.has(String(raw.tier ?? '').toLowerCase()) ? String(raw.tier).toLowerCase() : '';
    const staple = raw.staple === true || raw.restock === true || (raw.staple !== false && slot === 'item' && raw.unique !== true);

    let qty = null;
    if (raw.qty !== null && raw.qty !== undefined && raw.qty !== '' && raw.qty !== '∞' && raw.qty !== 'inf') {
        const parsedQty = toInt(raw.qty ?? raw.quantity ?? raw.stock);
        if (parsedQty !== null) qty = clamp(parsedQty, 0, 999);
    } else if (raw.stock !== null && raw.stock !== undefined && raw.stock !== '' && raw.stock !== '∞') {
        const parsedStock = toInt(raw.stock);
        if (parsedStock !== null) qty = clamp(parsedStock, 0, 999);
    }
    let maxStock = null;
    if (raw.maxStock !== null && raw.maxStock !== undefined && raw.maxStock !== '') {
        const parsedMax = toInt(raw.maxStock);
        if (parsedMax !== null && parsedMax > 0) maxStock = clamp(parsedMax, 1, 999);
    } else if (staple && qty !== null && qty > 0) {
        maxStock = qty;
    }

    const item = {
        name,
        price,
        ...(qty !== null ? { qty } : {}),
        ...(maxStock !== null ? { maxStock } : {}),
        staple: Boolean(staple),
        slot,
    };
    if (tier) item.tier = tier;
    const atk = toInt(raw.atk);
    if (atk !== null && atk > 0) item.atk = clamp(atk, 1, 999);
    const def = toInt(raw.def);
    if (def !== null && def > 0) item.def = clamp(def, 1, 999);
    if (raw.heal === true) item.heal = true;
    const offense = String(raw.offense ?? '').toLowerCase();
    if (offense === 'single' || offense === 'area') item.offense = offense;
    if (raw.damage === false) item.damage = false;
    const inflict = cleanStr(raw.inflict, 24);
    if (inflict) item.inflict = inflict.toUpperCase();
    if (Array.isArray(raw.resist) && raw.resist.length) {
        const resist = raw.resist.map((r) => cleanStr(r, 24).toUpperCase()).filter(Boolean).slice(0, 4);
        if (resist.length) item.resist = resist;
    }
    const note = cleanStr(raw.note ?? raw.desc ?? raw.description, 120);
    if (note) item.note = note;
    return item;
}

/** Normalizes a full shop record (e.g. from carry-over snapshot). */
export function normalizeShop(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const name = cleanStr(raw.name ?? raw.shop ?? raw.location, 60);
    if (!name) return null;
    const location = cleanStr(raw.location, 60) || name;
    const region = cleanStr(raw.region, 60);
    const id = shopKey(location, region) || shopKey(name, region);
    if (!id) return null;
    const merchant = cleanStr(raw.merchant ?? raw.keeper ?? raw.owner, 40);
    const restockDaysRaw = toInt(raw.restockDays);
    const restockDays = restockDaysRaw !== null ? clamp(restockDaysRaw, 1, 365) : DEFAULT_RESTOCK_DAYS;
    const rateNum = Number(raw.buybackRate);
    const buybackRate = Number.isFinite(rateNum) && rateNum > 0 && rateNum <= 1 ? rateNum : DEFAULT_BUYBACK_RATE;
    const stockedDay = toInt(raw.stockedDay);
    const restockedDay = toInt(raw.restockedDay);
    const stockedLevel = toInt(raw.stockedLevel);
    const stock = Array.isArray(raw.stock)
        ? raw.stock.map(normalizeShopItem).filter(Boolean).slice(0, MAX_SHOP_STOCK)
        : [];
    const buyback = Array.isArray(raw.buyback)
        ? raw.buyback.map(normalizeShopItem).filter(Boolean).slice(0, MAX_SHOP_BUYBACK)
        : [];
    return {
        id,
        name,
        location,
        ...(region ? { region } : {}),
        ...(merchant ? { merchant } : {}),
        restockDays,
        buybackRate,
        ...(stockedDay !== null && stockedDay >= 0 ? { stockedDay } : {}),
        ...(restockedDay !== null && restockedDay >= 0 ? { restockedDay } : {}),
        ...(stockedLevel !== null && stockedLevel >= 1 ? { stockedLevel } : {}),
        stock,
        buyback,
    };
}

export function cloneShops(shops) {
    if (!Array.isArray(shops) || !shops.length) return [];
    return shops.map((s) => ({
        ...s,
        stock: (s.stock ?? []).map((it) => ({ ...it, ...(it.resist ? { resist: [...it.resist] } : {}) })),
        buyback: (s.buyback ?? []).map((it) => ({ ...it, ...(it.resist ? { resist: [...it.resist] } : {}) })),
    }));
}

/** Finds a shop by exact id, name, or location (+ optional region, never colliding across distinct regions). */
export function findShop(shops, query, region = '') {
    if (!Array.isArray(shops) || !shops.length) return null;
    const q = cleanStr(query, 60);
    if (!q) return null;
    const byId = shops.find((s) => s.id === q);
    if (byId) return byId;
    const exactId = shopKey(q, region);
    const qKey = identityKey(q);
    const rKey = identityKey(region);
    if (rKey) {
        const regMatch = shops.find(
            (s) =>
                s.id === exactId ||
                (identityKey(s.region) === rKey && (identityKey(s.location) === qKey || identityKey(s.name) === qKey)),
        );
        if (regMatch) return regMatch;
        return shops.find((s) => !s.region && (identityKey(s.location) === qKey || identityKey(s.name) === qKey)) ?? null;
    }
    return shops.find((s) => identityKey(s.location) === qKey || identityKey(s.name) === qKey) ?? null;
}

/** Finds the shop matching the current scene (if any). */
export function findShopForScene(shops, scene) {
    if (!scene?.location || !Array.isArray(shops) || !shops.length) return null;
    return findShop(shops, scene.location, scene.region ?? '');
}

/** True when the party's current scene is at this shop. */
export function isPartyAtShop(shop, scene) {
    if (!shop || !scene?.location) return false;
    return Boolean(findShopForScene([shop], scene));
}

/** Refills staple items in a shop if enough in-game days have elapsed. Returns number of restocked items. */
export function applyShopRestock(shop, currentDay, { force = false } = {}) {
    if (!shop || !Array.isArray(shop.stock)) return 0;
    const lastRefill = shop.restockedDay ?? shop.stockedDay ?? null;
    const interval = shop.restockDays ?? DEFAULT_RESTOCK_DAYS;
    const due = force || (currentDay !== null && lastRefill !== null && currentDay - lastRefill >= interval);
    if (!due) return 0;
    let count = 0;
    for (const item of shop.stock) {
        if (!item.staple || item.maxStock == null) continue;
        if (item.qty != null && item.qty < item.maxStock) {
            item.qty = item.maxStock;
            count++;
        }
    }
    if (currentDay !== null) shop.restockedDay = currentDay;
    return count;
}

/** Estimates a reasonable sell price for a bag item at a given shop. */
export function estimateSellPrice(item, shop, state) {
    if (!item) return 1;
    const rate = shop?.buybackRate ?? DEFAULT_BUYBACK_RATE;
    const key = identityKey(item.name);
    const listed = shop?.stock?.find((s) => identityKey(s.name) === key);
    if (listed?.price) return Math.max(1, Math.round(listed.price * rate));
    const base = state?.rewardBase || 20;
    const tierMult = { common: 0.6, uncommon: 1.4, rare: 2.8, epic: 5, legendary: 9 }[item.tier] ?? 0;
    if (tierMult) return Math.max(1, Math.round(base * tierMult * rate));
    if (item.slot && item.slot !== 'item') {
        const power = (item.atk ?? 0) + (item.def ?? 0);
        return Math.max(1, Math.round((base * 0.5 + power * Math.max(3, Math.round(base * 0.25))) * rate));
    }
    if (item.heal || item.offense) return Math.max(1, Math.round(base * 0.4 * rate));
    return Math.max(1, Math.round(base * 0.25 * rate));
}

function upsertStockItem(stock, rawItem) {
    const item = normalizeShopItem(rawItem);
    if (!item) return null;
    const key = identityKey(item.name);
    const idx = stock.findIndex((entry) => identityKey(entry.name) === key);
    if (idx >= 0) {
        const prev = stock[idx];
        const merged = {
            ...prev,
            ...item,
            maxStock: item.maxStock ?? prev.maxStock,
        };
        if (merged.maxStock == null) delete merged.maxStock;
        stock[idx] = merged;
        return merged;
    }
    if (stock.length >= MAX_SHOP_STOCK) return null;
    stock.push(item);
    return item;
}

/** Records a sold item into a shop's per-merchant buyback ledger. */
export function recordShopBuyback(shop, held, qty, unitPrice) {
    if (!shop || !held) return;
    const price = clamp(toInt(unitPrice) ?? 1, 1, 999999999);
    const amount = clamp(toInt(qty) ?? 1, 1, MAX_BAG_ITEM_QTY);
    const buybackSnap = normalizeShopItem({ ...held, price, qty: amount, staple: false });
    if (!buybackSnap) return;
    shop.buyback ??= [];
    const existingBb = shop.buyback.find(
        (b) => identityKey(b.name) === identityKey(buybackSnap.name) && b.price === price,
    );
    if (existingBb) {
        existingBb.qty = clamp((existingBb.qty ?? 1) + amount, 1, MAX_BAG_ITEM_QTY);
    } else {
        shop.buyback.push(buybackSnap);
        if (shop.buyback.length > MAX_SHOP_BUYBACK) shop.buyback.shift();
    }
}

/**
 * Applies an incremental RPG_SHOP tag from the AI.
 * Never wipes existing stock unless `data.replace === true`.
 */
export function applyShopTag(state, data, events, { day = null, scene = null } = {}) {
    if (!data || typeof data !== 'object') return null;
    const activeScene = scene ?? state.scene;
    const effDay = day ?? parseDayNumber(activeScene?.date);
    const rawName = cleanStr(data.name ?? data.shop ?? data.location ?? activeScene?.location, 60);
    if (!rawName || PLACEHOLDER_NAMES.has(rawName.toLowerCase())) return null;
    const location = cleanStr(data.location ?? activeScene?.location, 60) || rawName;
    const region = cleanStr(data.region ?? activeScene?.region, 60);
    state.shops ??= [];

    let shop = findShop(state.shops, rawName, region) ?? findShop(state.shops, location, region);
    const created = !shop;
    if (!shop) {
        if (state.shops.length >= MAX_SHOPS) state.shops.shift();
        shop = normalizeShop({
            name: rawName,
            location,
            region,
            merchant: data.merchant ?? data.keeper ?? data.owner,
            restockDays: data.restockDays,
            buybackRate: data.buybackRate,
            stockedDay: effDay ?? undefined,
            stockedLevel: state.level ?? 1,
            stock: [],
            buyback: [],
        });
        if (!shop) return null;
        state.shops.push(shop);
    } else {
        if (data.merchant || data.keeper || data.owner) {
            shop.merchant = cleanStr(data.merchant ?? data.keeper ?? data.owner, 40) || shop.merchant;
        }
        if (region && !shop.region) {
            shop.region = region;
            shop.id = shopKey(shop.location, region) || shop.id;
        }
        const rDays = toInt(data.restockDays);
        if (rDays !== null) shop.restockDays = clamp(rDays, 1, 365);
    }

    if (effDay !== null) applyShopRestock(shop, effDay);

    if (data.replace === true) shop.stock = [];

    const added = [];
    const incoming = Array.isArray(data.add) ? data.add : Array.isArray(data.items) ? data.items : Array.isArray(data.stock) ? data.stock : [];
    for (const rawItem of incoming) {
        const saved = upsertStockItem(shop.stock, rawItem);
        if (saved) added.push(saved.name);
    }

    const removed = [];
    const removals = Array.isArray(data.remove) ? data.remove : typeof data.remove === 'string' ? [data.remove] : [];
    for (const rawRem of removals) {
        const key = identityKey(rawRem);
        if (!key) continue;
        const before = shop.stock.length;
        shop.stock = shop.stock.filter((entry) => identityKey(entry.name) !== key);
        if (shop.stock.length < before) removed.push(cleanStr(rawRem, 40));
    }

    let restocked = 0;
    if (data.restock === true) {
        restocked = applyShopRestock(shop, effDay, { force: true });
    }

    if (created || added.length || data.replace === true) {
        if (effDay !== null) shop.stockedDay = effDay;
        shop.stockedLevel = state.level ?? 1;
    }

    const summary = [];
    if (created) summary.push(`Opened shop "${shop.name}"`);
    if (added.length) summary.push(`stocked ${added.length} item${added.length === 1 ? '' : 's'}`);
    if (removed.length) summary.push(`removed ${removed.length}`);
    if (restocked) summary.push(`restocked ${restocked} staple${restocked === 1 ? '' : 's'}`);
    if (summary.length && events) {
        events.push({ kind: 'info', text: `${summary.join(', ')} (${shop.name}).`, playerOnly: true });
    }
    return shop;
}

/**
 * Applies a deterministic player Shop Screen fix (`op: 'shop'`).
 */
export function applyShopFix(state, fix, rng, events, { day = null, doGive, doTake, doGold, findItem, say }) {
    state.shops ??= [];
    const action = String(fix.action ?? '').toLowerCase();
    if (['buy', 'sell', 'buyback'].includes(action) && (state.combat || state.gameOver)) {
        say(events, 'warn', 'Cannot trade during combat.');
        return;
    }
    const region = cleanStr(fix.region ?? state.scene?.region, 60);
    const shopRef = cleanStr(fix.shopId ?? fix.shop ?? fix.location ?? state.scene?.location, 60);

    if (action === 'create') {
        const name = cleanStr(fix.name ?? shopRef, 60);
        if (!name || PLACEHOLDER_NAMES.has(name.toLowerCase())) return;
        const existing = findShop(state.shops, name, region);
        if (existing) {
            say(events, 'fix', `Shop "${existing.name}" is already open.`);
            return;
        }
        applyShopTag(state, {
            name,
            location: cleanStr(fix.location ?? state.scene?.location ?? name, 60),
            region,
            merchant: fix.merchant,
            restockDays: fix.restockDays,
            add: Array.isArray(fix.items) ? fix.items : [],
        }, events, { day });
        return;
    }

    let shop = findShop(state.shops, shopRef, region);
    if (!shop && (action === 'additem' || action === 'stock')) {
        shop = applyShopTag(state, {
            name: shopRef || state.scene?.location || 'Local Shop',
            location: state.scene?.location || shopRef || 'Local Shop',
            region,
            merchant: fix.merchant,
        }, null, { day });
    }
    if (!shop) {
        say(events, 'warn', `Shop "${shopRef || '?'}" not found.`);
        return;
    }
    if (['buy', 'sell', 'buyback'].includes(action) && !fix.force && !isPartyAtShop(shop, state.scene)) {
        const where = state.scene?.location ? ` (currently at ${state.scene.location})` : '';
        say(events, 'warn', `Preview only: head to ${shop.location || shop.name} in the story to trade there${where}.`);
        return;
    }
    if (day !== null) applyShopRestock(shop, day);

    if (action === 'restock') {
        const count = applyShopRestock(shop, day, { force: true });
        if (day !== null) shop.stockedDay = day;
        shop.stockedLevel = state.level ?? 1;
        say(events, 'fix', count > 0
            ? `Restocked ${count} staple item${count === 1 ? '' : 's'} at ${shop.name}.`
            : `All staples at ${shop.name} are already full.`);
        return;
    }

    if (action === 'additem' || action === 'stock') {
        const saved = upsertStockItem(shop.stock, fix.item && typeof fix.item === 'object' ? fix.item : fix);
        if (!saved) {
            say(events, 'warn', `Could not add item to ${shop.name}.`);
            return;
        }
        if (day !== null) shop.stockedDay = day;
        shop.stockedLevel = state.level ?? 1;
        say(events, 'fix', `Updated "${saved.name}" (${R.money(saved.price, state.currency)}) at ${shop.name}.`);
        return;
    }

    if (action === 'removeitem') {
        const key = identityKey(fix.item ?? fix.name);
        const before = shop.stock.length;
        shop.stock = shop.stock.filter((entry) => identityKey(entry.name) !== key);
        if (shop.stock.length < before) {
            say(events, 'fix', `Removed "${cleanStr(fix.item ?? fix.name, 40)}" from ${shop.name}.`);
        }
        return;
    }

    if (action === 'buy') {
        const key = identityKey(fix.item ?? fix.name);
        const entry = shop.stock.find((it) => identityKey(it.name) === key);
        if (!entry) {
            say(events, 'warn', `"${cleanStr(fix.item ?? fix.name, 40) || '?'}" is not sold at ${shop.name}.`);
            return;
        }
        const qty = clamp(toInt(fix.qty) ?? 1, 1, 99);
        if (entry.qty != null && entry.qty < qty) {
            say(events, 'warn', `${shop.name} only has ${entry.qty}× ${entry.name} left.`);
            return;
        }
        const held = findItem(state, entry.name, { allowShorthand: false });
        if ((held?.qty ?? 0) + qty > MAX_BAG_ITEM_QTY) {
            say(events, 'warn', `The full quantity of ${entry.name} would exceed the ${MAX_BAG_ITEM_QTY} item limit.`);
            return;
        }
        const total = entry.price * qty;
        if (!Number.isSafeInteger(total) || total <= 0) {
            say(events, 'warn', 'Purchase total exceeds the money limit.');
            return;
        }
        if (state.gold < total) {
            say(events, 'warn', `Not enough ${state.currency || 'money'} for ${qty}× ${entry.name} (need ${R.money(total, state.currency)}).`);
            return;
        }
        doGive(state, { ...entry, item: entry.name, qty }, events, { uncapped: true, rng });
        doGold(state, { amount: -total }, events);
        if (entry.qty != null) entry.qty = Math.max(0, entry.qty - qty);
        say(events, 'good', `Bought ${qty > 1 ? qty + '× ' : ''}${entry.name} from ${shop.name} for ${R.money(total, state.currency)}.`);
        return;
    }

    if (action === 'sell') {
        const itemName = cleanStr(fix.item ?? fix.name, 40);
        const held = findItem(state, itemName, { allowShorthand: false });
        const qty = clamp(toInt(fix.qty) ?? 1, 1, 99);
        if (!held || held.qty < qty) {
            say(events, 'warn', `Not enough "${itemName || '?'}" in the bag to sell.`);
            return;
        }
        const unitPrice = toInt(fix.price) > 0 ? clamp(toInt(fix.price), 1, 999999999) : estimateSellPrice(held, shop, state);
        const total = unitPrice * qty;
        if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(state.gold + total)) {
            say(events, 'warn', 'Sale would exceed the money limit.');
            return;
        }
        const heldCopy = { ...held };
        doTake(state, { item: held.name, qty }, events);
        doGold(state, { amount: total }, events);
        recordShopBuyback(shop, heldCopy, qty, unitPrice);
        say(events, 'good', `Sold ${qty > 1 ? qty + '× ' : ''}${heldCopy.name} to ${shop.name} for ${R.money(total, state.currency)}.`);
        return;
    }

    if (action === 'buyback') {
        shop.buyback ??= [];
        const key = identityKey(fix.item ?? fix.name);
        const idx = shop.buyback.findIndex((b) => identityKey(b.name) === key);
        if (idx < 0) {
            say(events, 'warn', `"${cleanStr(fix.item ?? fix.name, 40) || '?'}" is not in ${shop.name}'s buyback list.`);
            return;
        }
        const entry = shop.buyback[idx];
        const qty = clamp(toInt(fix.qty) ?? 1, 1, Math.min(99, entry.qty ?? 1));
        const held = findItem(state, entry.name, { allowShorthand: false });
        if ((held?.qty ?? 0) + qty > MAX_BAG_ITEM_QTY) {
            say(events, 'warn', `The full quantity of ${entry.name} would exceed the ${MAX_BAG_ITEM_QTY} item limit.`);
            return;
        }
        const total = entry.price * qty;
        if (!Number.isSafeInteger(total) || total <= 0) {
            say(events, 'warn', 'Buyback total exceeds the money limit.');
            return;
        }
        if (state.gold < total) {
            say(events, 'warn', `Not enough ${state.currency || 'money'} to buy back ${entry.name}.`);
            return;
        }
        doGive(state, { ...entry, item: entry.name, qty }, events, { uncapped: true, rng });
        doGold(state, { amount: -total }, events);
        entry.qty = Math.max(0, (entry.qty ?? 1) - qty);
        if (entry.qty <= 0) shop.buyback.splice(idx, 1);
        say(events, 'good', `Bought back ${qty > 1 ? qty + '× ' : ''}${entry.name} from ${shop.name} for ${R.money(total, state.currency)}.`);
    }
}

/**
 * Formats a concise prompt line ONLY when the party is at a known shop outside combat.
 * Includes an organic expansion cue when in-game days or party level have progressed.
 */
export function formatShopPromptLine(state, scene = null) {
    if (!state || state.combat || !Array.isArray(state.shops) || !state.shops.length) return '';
    const activeScene = scene ?? state.scene;
    const shop = findShopForScene(state.shops, activeScene);
    if (!shop) return '';
    const currentDay = parseDayNumber(activeScene?.date);
    const view = cloneShops([shop])[0];
    if (currentDay !== null) applyShopRestock(view, currentDay);
    const cur = state.currency || 'money';
    const items = view.stock.slice(0, 14).map((it) => {
        const stockText = it.qty === 0 ? 'SOLD OUT' : it.qty != null ? `x${it.qty}` : '∞';
        return `${it.name} (${it.price} ${cur}, ${stockText})`;
    });
    const header = `Shop "${view.name}"${view.merchant ? ` (${view.merchant})` : ''}`;
    const stockStr = items.length ? items.join(', ') : 'no items stocked yet';
    const daysPassed = currentDay !== null && view.stockedDay != null ? currentDay - view.stockedDay : 0;
    const lvDelta = view.stockedLevel != null ? (state.level ?? 1) - view.stockedLevel : 0;
    const expandCue = daysPassed >= (view.restockDays ?? DEFAULT_RESTOCK_DAYS) || lvDelta >= 2
        ? ' [Time or level progressed since last restock — you may emit RPG_SHOP with "add" to introduce 1–3 new setting-appropriate wares; existing stock stays intact.]'
        : '';
    return `${header}: ${stockStr}.${expandCue}`;
}
