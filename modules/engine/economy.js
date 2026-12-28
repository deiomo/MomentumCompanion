// A currency label may change without the local cost of living changing.
// Keep ambiguous symbols separate from the unit codes (¥ can mean CNY or JPY).
import { identityKey } from './text.js';

const units = [
    ['jpy', 'yen', 'japanese yen', '円', '日本円'],
    ['cny', 'yuan', 'rmb', 'renminbi', '元', '人民币'],
    ['krw', 'won', 'korean won', '원', '₩'],
    ['eur', 'euro', 'euros', '€'],
    ['gbp', 'pound', 'pounds', 'pound sterling', 'sterling', '£'],
    ['usd', 'us dollar', 'us dollars', 'us$', 'dollar', 'dollars'],
    ['inr', 'rupee', 'rupees', '₹'],
    ['rub', 'ruble', 'rubles', 'rouble', 'roubles', '₽'],
    ['vnd', 'dong', 'đồng', '₫'],
    ['brl', 'real', 'reais', 'r$'],
];
const symbols = { '¥': ['jpy', 'cny'], '$': ['usd', 'cad', 'aud', 'nzd', 'hkd', 'sgd', 'mxn'] };
const key = name => identityKey(name).normalize('NFKC');
const byLabel = new Map(units.flatMap(group => group.map(label => [label, group[0]])));
const unit = name => byLabel.get(key(name)) ?? key(name);

export function currencyAliases(values) {
    if (!Array.isArray(values)) return [];
    return [...new Set(values.filter(v => typeof v === 'string' && v.length <= 20 && !/[<>\r\n]/.test(v))
        .map(key).filter(Boolean))].slice(0, 12);
}

export function setCurrency(state, currency, aliases) {
    const current = currencyAliases(state.currencyAliases);
    const next = currencyAliases(aliases);
    const old = unit(state.currency);
    const incoming = unit(currency);
    const anchor = current.map(unit).find(k => !Object.hasOwn(symbols, k)) ?? old;
    const same = old === incoming || anchor === incoming || current.includes(key(currency)) ||
        next.includes(key(state.currency)) || (Object.hasOwn(symbols, incoming) && symbols[incoming].includes(anchor)) ||
        (Object.hasOwn(symbols, anchor) && symbols[anchor].includes(incoming));
    if (!same && !state.rewardManual) delete state.rewardBase;
    const labels = currencyAliases([...(same ? [...current, state.currency] : []), currency, ...next]);
    if (labels.length > 1) state.currencyAliases = labels;
    else delete state.currencyAliases;
    state.currency = currency;
}

export function wholeAmount(value) {
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
}

const itemKey = tag => identityKey(tag.data?.item ?? tag.data?.name);

// Older models paired GIVE/TAKE with GOLD. Link only a single, clearly
// described purchase/sale of that item. A fine and a gift can coexist.
function describesTrade(input, side, item) {
    const verb = side === 'buy' ? /\b(?:buy|bought|purchase[ds]?)\b/i : /\b(?:sell|sold)\b/i;
    const words = item.match(/[\p{L}\p{N}]+/gu) ?? [];
    return input.split(/[.!?;\n]/).some(clause => {
        const match = verb.exec(clause);
        if (!match) return false;
        const after = identityKey(clause.slice(match.index + match[0].length).split(/\b(?:for|and|but|then)\b/i)[0]);
        const tokens = after.match(/[\p{L}\p{N}]+/gu) ?? [];
        return after.includes(item) || words.some(word => word.length >= 3 && tokens.includes(word));
    });
}

// Return replacements without mutating cached tags or renumbering subsequent dice seeds.
export function tradeEvents(tags, input) {
    const trades = new Map();
    const changes = new Map();
    const seen = new Set();
    for (const tag of tags) {
        if (tag.name !== 'TRADE' || !tag.data) continue;
        const data = tag.data;
        const id = JSON.stringify([data.side, itemKey(tag), data.qty ?? data.quantity ?? 1, data.total]);
        if (seen.has(id)) changes.set(tag, null);
        else trades.set(tag, tag);
        seen.add(id);
    }
    const goods = tags.filter(t => (t.name === 'GIVE' || t.name === 'TAKE') && t.data);
    const money = tags.filter(t => t.name === 'GOLD' && t.data);
    if (!trades.size && goods.length === 1 && money.length === 1) {
        const [item] = goods;
        const [gold] = money;
        const amount = gold.data.amount ?? gold.data.value;
        const side = item.name === 'GIVE' ? 'buy' : 'sell';
        if (itemKey(item) && describesTrade(input, side, itemKey(item)) &&
            ['string', 'number'].includes(typeof amount) && (side === 'buy' ? amount < 0 : amount > 0)) {
            const total = typeof amount === 'string' ? amount.trim().replace(/^-/, '') :
                Math.abs(amount);
            const trade = { ...item, name: 'TRADE', data: { ...item.data, side, total } };
            changes.set(item, trade);
            changes.set(gold, null);
            trades.set(item, trade);
        }
    }
    for (const [source, trade] of trades) {
        const name = itemKey(trade);
        const buy = trade.data.side === 'buy';
        if (!name) continue;
        // Suppress a redundant legacy pair if the model emitted both formats.
        const echo = goods.find(t => !changes.has(t) && t.name === (buy ? 'GIVE' : 'TAKE') && itemKey(t) === name);
        const total = wholeAmount(trade.data.total);
        const payment = total && money.find(t => {
            const amount = t.data.amount ?? t.data.value;
            return !changes.has(t) && ['string', 'number'].includes(typeof amount) &&
                Number(amount) === (buy ? -total : total);
        });
        if (echo) changes.set(echo, null);
        if (payment) changes.set(payment, null);
        // EQUIP can create starter gear. Fold it into the purchase so it
        // cannot materialize the item before a failed debit.
        if (buy) for (const tag of tags) {
            if (tag.name !== 'EQUIP' || !tag.data || itemKey(tag) !== name) continue;
            changes.set(tag, null);
            changes.set(source, { ...trade, data: { ...tag.data, ...trade.data, equip: true } });
        }
    }
    return changes;
}
