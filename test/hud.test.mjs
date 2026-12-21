import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createState, replayChat, snapshotState } from '../modules/engine/core.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { renderHud, removeHud } from '../modules/engineHud.js';

function makeDom() {
    class FakeEl {
        constructor(tag) {
            this.tagName = tag.toUpperCase();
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
            if (this.children.length) return this.children.map((c) => c.textContent).join('');
            return this._text;
        }
        set textContent(v) {
            this._text = String(v ?? '');
            this.children = [];
        }
        get classList() {
            const self = this;
            const set = () => new Set(self.className.split(/\s+/).filter(Boolean));
            const save = (s) => { self.className = [...s].join(' '); };
            return {
                add: (...cls) => { const s = set(); cls.forEach((c) => s.add(c)); save(s); },
                remove: (...cls) => { const s = set(); cls.forEach((c) => s.delete(c)); save(s); },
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
        setAttribute(k, v) { this.attrs[k] = String(v); }
        getAttribute(k) { return this.attrs[k] ?? null; }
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
            this.children.forEach((c) => { c.parentElement = null; });
            this.children = [];
            this._text = '';
            this.append(...nodes);
        }
        remove() {
            if (this.parentElement) {
                this.parentElement.children = this.parentElement.children.filter((x) => x !== this);
                this.parentElement = null;
            }
        }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        }
        click() {
            (this.listeners.get('click') ?? []).forEach((fn) => fn({ detail: 1 }));
        }
        contains(target) {
            let cur = target;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        findAll(pred, out = []) {
            if (pred(this)) out.push(this);
            for (const c of this.children) c.findAll(pred, out);
            return out;
        }
        querySelector(sel) {
            if (sel.startsWith('.')) {
                const cls = sel.slice(1);
                return this.findAll((n) => n.classList.contains(cls))[0] ?? null;
            }
            if (sel.startsWith('[data-momentum-key=')) {
                const key = sel.slice(20, -2);
                return this.findAll((n) => n.dataset.momentumKey === key)[0] ?? null;
            }
            return null;
        }
    }

    const body = new FakeEl('body');
    const host = new FakeEl('div');
    host.id = 'form_sheld';
    body.append(host);

    const doc = {
        body,
        activeElement: null,
        createElement: (tag) => new FakeEl(tag),
        getElementById: (id) => body.findAll((n) => n.id === id)[0] ?? null,
        querySelector: () => null,
    };
    const win = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener() {},
        removeEventListener() {},
        matchMedia: () => ({ matches: true }),
    };
    return { doc, win, body, host };
}

test('Floating HUD renders immediately on fresh chats, toggles VOHAD Player Status card, and supports skins & floating', () => {
    const { doc, win, body, host } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const state = createState({ pcName: 'Rowan', baseMaxHp: 26 });
        state.party[0].hp = 24;
        state.party[0].momentum = 50;
        state.party[0].statuses = { GUARD: 1 };
        state.party[0].clothing = 'Oversized hoodie, dark jeans, sneakers';
        state.level = 3;
        state.xp = 85;
        state.gold = 145;
        state.currency = 'Gold';
        state.inventory = [{ name: 'Medkit', qty: 2, heal: 8 }];
        state.party.push({ name: 'Lyra', hp: 18, maxHp: 22, momentum: 75, statuses: {}, clothing: 'Leather jacket', downed: false });

        // Fresh chat (usesEngine is false, no combat, no story choices) still renders the HUD.
        assert.equal(state.usesEngine, false);
        let laidOut = null;
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
            canFloat: true,
            floating: false,
            skin: 'classic',
            onLayout: (m) => { laidOut = m; },
        });
        const hud = doc.getElementById('momentum-hud');
        assert.ok(hud, 'HUD renders on fresh chat');
        assert.equal(hud.parentElement, host);
        assert.equal(hud.dataset.skin, 'classic');
        assert.match(hud.textContent, /✦.*Rowan.*HP 24\/26.*50M.*LV 3.*145 Gold/);

        // Click Status button to expand the VOHAD-style Player Status card.
        const statusBtn = hud.querySelector('[data-momentum-key="details"]');
        assert.ok(statusBtn);
        statusBtn.click();
        const card = hud.querySelector('.momentum-status-card');
        assert.ok(card, 'Player Status card expands');
        assert.match(card.textContent, /HP.*24 \/ 26/);
        assert.match(card.textContent, /MOMENTUM.*50 \/ 100 M/);
        assert.match(card.textContent, /XP TO LV 4.*85 \/ 120/);
        assert.match(card.textContent, /GUARD 1t/);
        assert.match(card.textContent, /CLOTHING.*Oversized hoodie, dark jeans, sneakers/);
        assert.match(card.textContent, /Lyra: Leather jacket/);
        assert.match(card.textContent, /Medkit ×2 \(heals 8\)/);

        // Float button switches layout; floating mode mounts HUD on body with coordinates and Duskfall skin.
        hud.querySelector('[data-momentum-key="layout"]').click();
        assert.equal(laidOut, 'floating');
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
            canFloat: true,
            floating: true,
            skin: 'duskfall',
            onLayout: () => {},
        });
        assert.equal(hud.parentElement, body);
        assert.equal(hud.classList.contains('is-floating'), true);
        assert.equal(hud.dataset.skin, 'duskfall');
        assert.match(hud.style.width, /^\d+px$/);
        assert.match(hud.style.left, /^\d+px$/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('RPG_CLOTHING tracks outfits in story and combat, feeds engine prompt, and carries across chats', () => {
    const chat = [
        { is_user: false, mes: 'You step into the rain. <!-- RPG_CLOTHING {"outfit":"Trench coat, boots"} --><!-- RPG_JOIN {"name":"Lyra"} --><!-- RPG_CLOTHING {"target":"Lyra","outfit":"School blazer"} -->' },
        { is_user: false, mes: 'Ambush! <!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Thug","size":"weak"}]} -->' },
        { is_user: true, mes: '[FIGHT → Thug] Slash!' },
        { is_user: false, mes: 'Coat snags! <!-- RPG_FIGHT {"target":"Thug","verdict":"critical"} --><!-- RPG_CLOTHING {"outfit":"Torn trench coat, boots"} -->' },
    ];
    const { state } = replayChat(chat, { pcName: 'Rowan' });
    assert.ok(state.combat, 'combat is still active after first blow');
    assert.equal(state.party[0].clothing, 'Torn trench coat, boots');
    assert.equal(state.party[1].clothing, 'School blazer');
    const prompt = buildStatePrompt(state);
    assert.match(prompt, /Clothing: Rowan: Torn trench coat, boots \| Lyra: School blazer/);

    chat.push({ is_user: false, mes: 'Cleared.', extra: { momentum_fixes: [{ op: 'end' }] } });
    const ended = replayChat(chat, { pcName: 'Rowan' }).state;
    const carried = replayChat([], { pcName: 'Rowan', carry: snapshotState(ended) }).state;
    assert.equal(carried.party[0].clothing, 'Torn trench coat, boots');
    assert.equal(carried.party[1].clothing, 'School blazer');
});

test('style.css places #momentum-hud.is-floating overrides after base #momentum-hud rules', () => {
    const css = readFileSync(new URL('../style.css', import.meta.url), 'utf8');
    const baseIdx = css.lastIndexOf('\n#momentum-hud {');
    const floatIdx = css.lastIndexOf('\n#momentum-hud.is-floating {');
    assert.ok(baseIdx > 0 && floatIdx > baseIdx, 'floating overrides must come after base #momentum-hud rules');
    assert.match(css, /#momentum-hud\[data-skin="classic"\]/);
    assert.match(css, /#momentum-hud\[data-skin="slate"\]/);
    assert.match(css, /#momentum-hud\[data-skin="duskfall"\]/);
});
