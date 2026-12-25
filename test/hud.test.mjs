import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyMessage, createState, replayChat, snapshotState } from '../modules/engine/core.js';
import { command } from '../modules/engine/momentum.js';
import {
    buildStatePrompt,
    SIMPLE_LENGTH_TO_DENSITY,
    WBU_PARAGRAPH_DENSITY_PROMPTS,
    WBU_RESPONSE_LENGTH_PROMPTS,
} from '../modules/engine/prompt.js';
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
            if (this.disabled) return;
            (this.listeners.get('click') ?? []).forEach((fn) => fn({ detail: 1, target: this }));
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
        focus() {}
        querySelectorAll(sel) {
            const parts = sel.trim().split(/\s+/);
            const matchPart = (node, p) => (p.startsWith('.') ? Boolean(node.classList?.contains(p.slice(1))) : node.tagName === p.toUpperCase());
            return this.findAll((node) => {
                if (!matchPart(node, parts[parts.length - 1])) return false;
                if (parts.length === 1) return true;
                let cur = node.parentElement;
                while (cur) {
                    if (matchPart(cur, parts[0])) return true;
                    cur = cur.parentElement;
                }
                return false;
            });
        }
        querySelector(sel) {
            if (sel.startsWith('.')) {
                const cls = sel.slice(1);
                return this.findAll((n) => n.classList?.contains(cls))[0] ?? null;
            }
            if (sel.startsWith('[data-momentum-key=')) {
                const key = sel.slice(20, -2);
                return this.findAll((n) => n.dataset?.momentumKey === key)[0] ?? null;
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

test('Battle HUD renders TALK button with Anyone, bystanders, enemies, and companions, sending [TALK] or prefilling chat box', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const chat = [
            {
                is_user: false,
                mes: '<!-- RPG_JOIN {"name":"Rin"} --><!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Bandit"}]} --><!-- RPG_ENV {"bystanders":["Mira"]} -->',
            },
        ];
        const { state } = replayChat(chat, { pcName: 'Sol' });
        const sent = [];
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: (txt, auto) => sent.push({ txt, auto }),
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');
        const talkBtn = hud.querySelector('[data-momentum-key="cmd:TALK"]');
        assert.ok(talkBtn, 'TALK/ACT button renders in player turn menu');
        assert.equal(talkBtn.textContent, 'TALK/ACT');
        talkBtn.click();

        // Opening TALK/ACT reveals the RES (Resolve) bar on swayable active enemies
        assert.ok(hud.querySelector('.momentum-bar-resolve'), 'Opening TALK/ACT displays enemy Resolve bar');

        assert.equal(hud.findAll((n) => n.tagName === 'SELECT').length, 0, 'TALK/ACT submenu uses clickable chips instead of dropdown');
        const chipKeys = hud
            .findAll((n) => typeof n.dataset?.momentumKey === 'string' && n.dataset.momentumKey.startsWith('talk:'))
            .map((n) => n.dataset.momentumKey);
        assert.deepEqual(
            chipKeys,
            ['talk:Anyone', 'talk:npc:Mira', 'talk:enemy:Bandit', 'talk:ally:Rin'],
            'Speak / Act lists Anyone, bystanders, targeted enemy, and companions',
        );

        // Opening TALK/ACT defaults target to the selected enemy (Bandit) automatically
        let opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(opts[0].textContent, 'Talk/Act → Bandit');

        hud.querySelector('[data-momentum-key="talk:npc:Mira"]').click();
        let textarea = hud.querySelector('.momentum-draft-input');
        assert.ok(textarea, 'TALK/ACT submenu renders draft textarea');
        textarea.value = 'Join our party!';
        opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(opts[0].textContent, 'Talk/Act → Mira');
        opts[0].click();
        assert.deepEqual(sent[0], { txt: '[TALK/ACT → Mira] Sol: Join our party!', auto: true });

        hud.querySelector('[data-momentum-key="talk:Anyone"]').click();
        textarea = hud.querySelector('.momentum-draft-input');
        textarea.value = 'Hold your fire!';
        opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        opts[1].click(); // Chat box...
        assert.deepEqual(sent[1], { txt: '[TALK/ACT] Sol: Hold your fire!', auto: false });

        // 1-click Check -> Bandit button
        opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(opts[2].textContent, 'Check → Bandit');
        opts[2].click();
        assert.deepEqual(sent[2], { txt: '[TALK/ACT → Bandit] Sol: Check', auto: true });

        // Combine Team TALK/ACT with Rin
        hud.querySelector('[data-momentum-key="talk:enemy:Bandit"]').click();
        hud.querySelector('[data-momentum-key="tkteam:Rin"]').click();
        textarea = hud.querySelector('.momentum-draft-input');
        textarea.value = 'Lower our weapons together and appeal for peace!';
        opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(opts[0].textContent, 'Team Talk/Act (Sol + Rin) → Bandit');
        opts[0].click();
        assert.deepEqual(sent[3], {
            txt: '[TEAM TALK/ACT (Sol + Rin) → Bandit] Lower our weapons together and appeal for peace!',
            auto: true,
        });

        // At 100% Resolve and FULL HP, DEMAND SURRENDER unlocks on the enemy card!
        state.combat.enemies[0].resolve = 100;
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: (txt, auto) => sent.push({ txt, auto }),
            onToggle: () => {},
        });
        const demandBtn = hud.querySelector('.momentum-demand');
        assert.ok(demandBtn, '100% Resolve unlocks DEMAND SURRENDER button even at full HP');
        demandBtn.click();
        assert.deepEqual(sent[4], { txt: '[Sol DEMAND SURRENDER → Bandit]', auto: true });
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Multi-enemy Battle HUD highlights clickable enemy cards instead of target dropdowns across FIGHT, SKILL, and TALK', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const chat = [
            {
                is_user: false,
                mes: '<!-- RPG_JOIN {"name":"Rin"} --><!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Bandit"},{"name":"Shaman"}]} -->',
            },
        ];
        const { state } = replayChat(chat, { pcName: 'Sol' });
        state.party[0].momentum = 60;
        const sent = [];
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: (txt, auto) => sent.push({ txt, auto }),
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');

        const hint = hud.querySelector('.momentum-target-hint');
        assert.ok(hint, 'Multi-enemy battle renders SELECT TARGET hint banner');
        assert.match(hint.textContent, /SELECT TARGET · click an enemy card \(Bandit targeted\)/);

        let enemyCards = hud.findAll((n) => n.classList?.contains('momentum-enemy'));
        assert.equal(enemyCards.length, 2);
        assert.ok(enemyCards[0].classList.contains('is-selectable') && enemyCards[0].classList.contains('is-targeted'));
        assert.ok(enemyCards[1].classList.contains('is-selectable') && !enemyCards[1].classList.contains('is-targeted'));
        assert.match(enemyCards[0].textContent, /TARGET/);
        assert.match(enemyCards[1].textContent, /SELECT/);

        // FIGHT submenu: no <select>, preserves draft text when clicking enemy name button
        hud.querySelector('[data-momentum-key="cmd:FIGHT"]').click();
        assert.equal(hud.findAll((n) => n.tagName === 'SELECT').length, 0, 'FIGHT has no dropdown');
        hud.querySelector('.momentum-draft-input').value = 'Overhead cleave!';
        hud.querySelector('[data-momentum-key="target:Shaman"]').click();

        enemyCards = hud.findAll((n) => n.classList?.contains('momentum-enemy'));
        assert.ok(!enemyCards[0].classList.contains('is-targeted'));
        assert.ok(enemyCards[1].classList.contains('is-targeted'));
        assert.match(hud.querySelector('.momentum-target-hint').textContent, /\(Shaman targeted\)/);
        assert.equal(hud.querySelector('.momentum-draft-input').value, 'Overhead cleave!', 'Draft preserved on target click');

        const fightSubmit = hud.findAll((n) => n.classList?.contains('momentum-option'))[0];
        assert.equal(fightSubmit.textContent, 'FIGHT → Shaman');
        fightSubmit.click();
        assert.deepEqual(sent[0], { txt: '[Sol FIGHT → Shaman] Overhead cleave!', auto: true });

        // SKILL submenu: no <select>, preserves chosen tier & draft when clicking enemy card directly or All enemies chip
        hud.querySelector('[data-momentum-key="cmd:SKILL"]').click();
        assert.equal(hud.findAll((n) => n.tagName === 'SELECT').length, 0, 'SKILL has no dropdown');
        let skillOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        skillOpts[1].click(); // Strong · 50
        hud.querySelector('.momentum-draft-input').value = 'Arcane Lance';

        // Click Bandit's enemy card container directly (not the inner button)
        enemyCards = hud.findAll((n) => n.classList?.contains('momentum-enemy'));
        enemyCards[0].click();
        assert.ok(hud.findAll((n) => n.classList?.contains('momentum-enemy'))[0].classList.contains('is-targeted'));
        assert.equal(hud.querySelector('.momentum-draft-input').value, 'Arcane Lance');
        skillOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(skillOpts[3].textContent, 'Use Strong (−50) → Bandit');

        // Switch to All enemies scope chip, then fire
        hud.querySelector('[data-momentum-key="sktarget:All enemies"]').click();
        skillOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(skillOpts[3].textContent, 'Use Strong (−50) → All enemies');
        skillOpts[3].click();
        assert.deepEqual(sent[1], { txt: '[SKILL Strong → All enemies] Sol: Arcane Lance', auto: true });

        // TALK submenu: clicking an enemy card snaps TALK onto that enemy
        hud.querySelector('[data-momentum-key="cmd:TALK"]').click();
        hud.querySelector('.momentum-draft-input').value = 'Drop your staff!';
        hud.querySelector('[data-momentum-key="target:Shaman"]').click();
        const talkOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(talkOpts[0].textContent, 'Talk/Act → Shaman');
        talkOpts[0].click();
        assert.deepEqual(sent[2], { txt: '[TALK/ACT → Shaman] Sol: Drop your staff!', auto: true });
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Battle & Status HUD display companion and enemy LV badges, danger warnings, and unlock Ultimate on a LV 4 companion turn', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const chat = [
            {
                is_user: false,
                mes: '<!-- RPG_JOIN {"name":"Garrick","level":4} --><!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Mercenary Captain","level":5},{"name":"Thug","level":1}]} -->',
            },
            { is_user: true, mes: '[SKIP]' },
            { is_user: false, mes: '<!-- RPG_SKIP {} -->' },
        ];
        const { state } = replayChat(chat, { pcName: 'Sol' });
        state.party[1].momentum = 100;
        state.party[1].xp = 45;

        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');

        // Enemy danger badge on LV 5 Mercenary Captain (+4 LV above LV 1 PC)
        const enemyCards = hud.findAll((n) => n.classList?.contains('momentum-enemy'));
        const dangerBadge = enemyCards[0].querySelector('.momentum-lv-badge');
        assert.ok(dangerBadge?.classList.contains('is-danger'), 'LV 5 enemy renders .is-danger LV badge');
        assert.equal(dangerBadge.textContent, 'LV 5 ⚠');
        assert.equal(enemyCards[1].querySelector('.momentum-lv-badge')?.textContent, 'LV 1');

        // Party strip shows LV 1 on Sol and veteran LV 4 badge on Garrick
        const partyChips = hud.findAll((n) => n.classList?.contains('momentum-party-chip'));
        assert.equal(partyChips[0].querySelector('.momentum-lv-badge')?.textContent, 'LV 1');
        const vetBadge = partyChips[1].querySelector('.momentum-lv-badge');
        assert.ok(vetBadge?.classList.contains('is-veteran'), 'LV 4 companion renders .is-veteran LV badge');
        assert.equal(vetBadge.textContent, 'LV 4');

        // It is Garrick's turn (LV 4, 100M): Ultimate · 100 button in SKILL submenu is enabled even though PC is LV 1!
        hud.querySelector('[data-momentum-key="cmd:SKILL"]').click();
        const skillOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(skillOpts[2].textContent, 'Ultimate · 100');
        assert.equal(skillOpts[2].disabled, false, 'LV 4 companion has Ultimate enabled in HUD while PC is LV 1');

        // Ensure Status ▾ is open and verify Active Party shows Garrick's individual LV 4 and 45/160 XP progress
        if (!hud.querySelector('.momentum-status-card')) {
            hud.querySelector('[data-momentum-key="details"]').click();
        }
        const memberRow = hud.querySelector('.momentum-member-row');
        assert.ok(memberRow, 'Active Party row renders in Status card');
        assert.match(memberRow.textContent, /Garrick/);
        assert.match(memberRow.textContent, /LV 4/);
        assert.match(memberRow.textContent, /45\/160 XP/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Battle HUD displays clickable ADAPTED: <APPROACH> chip on adapted smart enemies and clears it when broken', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const chat = [
            {
                is_user: false,
                mes: '<!-- RPG_ENCOUNTER {"class":"MINI-BOSS","enemies":[{"name":"Crimson Duelist"},{"name":"Cave Slime"}]} -->',
            },
        ];
        const { state } = replayChat(chat, { pcName: 'Sol' });
        const duelist = state.combat.enemies[0];
        const slime = state.combat.enemies[1];
        duelist.hp = 200;
        duelist.maxHp = 200;
        slime.hp = 200;
        slime.maxHp = 200;

        // 2 consecutive FIRE skills on Crimson Duelist activate ADAPTED: FIRE
        for (let i = 0; i < 2; i++) {
            state.party[0].momentum = 25;
            applyMessage(state, { is_user: true, mes: `[SKILL Quick → Crimson Duelist] ${i === 0 ? 'Firebolt' : 'Flame Slash'}` }, i * 4 + 1);
            applyMessage(
                state,
                {
                    is_user: false,
                    mes:
                        `<!-- RPG_SKILL {"actor":"Sol","name":"Fire_${i}","effect":"damage","verdict":"clean"} -->` +
                        '<!-- RPG_ATTACK {"attacker":"Crimson Duelist","target":"Sol","name":"Lunge"} -->',
                },
                i * 4 + 2,
            );
            applyMessage(state, { is_user: true, mes: `dodge ${i}` }, i * 4 + 3);
            applyMessage(
                state,
                {
                    is_user: false,
                    mes: `<!-- RPG_DEFEND {"results":[{"attacker":"Crimson Duelist","target":"Sol","verdict":"clean","move":"dodge_${i}"}]} -->`,
                },
                i * 4 + 4,
            );
        }

        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');
        const adaptChip = hud.querySelector('.momentum-adapt-chip');
        assert.ok(adaptChip, 'HUD renders .momentum-adapt-chip after 2 same-approach SKILL hits');
        assert.equal(adaptChip.textContent, 'ADAPTED: FIRE');

        // Clicking the adaptation chip opens its explanation drawer without switching target to Cave Slime
        adaptChip.click();
        const info = hud.querySelector('.momentum-status-info');
        assert.ok(info, 'clicking ADAPTED: FIRE opens status explanation');
        assert.match(info.textContent, /Takes ×0\.7 damage and max 1t status from FIRE skills/);

        // Switching to an ICE skill breaks the adaptation and removes .momentum-adapt-chip from HUD
        state.party[0].momentum = 25;
        applyMessage(state, { is_user: true, mes: '[SKILL Quick → Crimson Duelist] Frost Nova' }, 9);
        applyMessage(
            state,
            {
                is_user: false,
                mes:
                    '<!-- RPG_SKILL {"actor":"Sol","name":"Frost Nova","effect":"damage","verdict":"clean"} -->' +
                    '<!-- RPG_ATTACK {"attacker":"Crimson Duelist","target":"Sol","name":"Lunge"} -->',
            },
            10,
        );
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
        });
        assert.equal(hud.querySelector('.momentum-adapt-chip'), null, 'breaking adaptation removes .momentum-adapt-chip');

        // Custom maxCompanions=5 shows ▸ ACTIVE PARTY (2/5) in Status drawer
        const wide = replayChat(
            [{ is_user: false, mes: '<!-- RPG_JOIN {"name":"Mira"} --><!-- RPG_JOIN {"name":"Garrick"} -->' }],
            { pcName: 'Sol', maxCompanions: 5 },
        ).state;
        renderHud(wide, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
        });
        if (!hud.querySelector('.momentum-status-card')) {
            hud.querySelector('[data-momentum-key="details"]').click();
        }
        const captions = hud.findAll((n) => n.classList?.contains('momentum-status-caption')).map((n) => n.textContent);
        assert.ok(captions.includes('▸ ACTIVE PARTY (2/5)'), 'Status drawer shows (2/5) companion slot counter');

        // Defense HUD incoming row warns when an incoming enemy attack threatens an elemental synergy on a party member
        const defState = replayChat(
            [
                { is_user: false, mes: '<!-- RPG_ENCOUNTER {"enemies":["Frost Giant"]} -->' },
                { is_user: true, mes: '[SKIP]' },
                {
                    is_user: false,
                    mes: '<!-- RPG_SKIP {} --><!-- RPG_STATUS {"target":"Sol","status":"CHILLED","turns":2} --><!-- RPG_ATTACK {"attacker":"Frost Giant","name":"Club Smash","target":"Sol"} -->',
                },
            ],
            { pcName: 'Sol' },
        ).state;
        renderHud(defState, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
        });
        const incomingRow = hud.querySelector('.momentum-incoming-row');
        assert.ok(incomingRow, 'defense HUD renders incoming attack row');
        assert.match(incomingRow.textContent, /Frost Giant: Club Smash → Sol · ⚠ Shatter/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('SKILL submenu renders clickable Arena (ENV) chips that prefill the skill draft', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const state = replayChat(
            [
                {
                    is_user: false,
                    mes: '<!-- RPG_ENCOUNTER {"enemies":["Raider"]} --><!-- RPG_ENV {"objects":["Oil barrel"],"bystanders":["Innkeeper"],"factors":["Wet floor"]} -->',
                },
            ],
            { pcName: 'Sol' },
        ).state;
        state.party[0].momentum = 50;
        const sent = [];
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: (cmd) => sent.push(cmd),
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');
        hud.querySelector('[data-momentum-key="cmd:SKILL"]').click();
        const envBtns = hud.findAll((n) => n.classList?.contains('momentum-env-option'));
        assert.deepEqual(
            envBtns.map((b) => b.textContent.trim()),
            ['Oil barrel', 'Innkeeper', 'Wet floor'],
        );
        envBtns[0].click();
        const draft = hud.querySelector('.momentum-draft-input');
        assert.equal(draft.value, 'Use Oil barrel to ');
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('<!-- game_over --> zeroes HP and renders GAME OVER / FALLEN instead of Healthy in the HUD', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const state = replayChat(
            [
                { is_user: false, mes: '<!-- RPG_JOIN {"name":"Mira","level":2} -->' },
                { is_user: true, mes: 'Pull the corroded canister free.' },
                { is_user: false, mes: 'The pressurized seal shears off.\n<!-- game_over -->' },
            ],
            { pcName: 'Hana' },
        ).state;
        assert.equal(state.noGameOver, false);
        assert.equal(state.gameOver, true);
        assert.equal(state.party[0].hp, 0);
        assert.equal(state.party[0].downed, true);
        assert.equal(state.party[1].hp, 0);
        assert.equal(state.party[1].downed, true);

        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: () => {},
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');
        assert.match(hud.querySelector('.momentum-hud-summary').textContent, /HP 0\/20.*GAME OVER/);
        assert.equal(hud.querySelector('.momentum-gameover').textContent, 'GAME OVER');

        const detailsBtn = hud.querySelector('[data-momentum-key="details"]');
        if (detailsBtn.getAttribute('aria-expanded') !== 'true') detailsBtn.click();
        const details = hud.querySelector('.momentum-hud-details');
        assert.match(details.textContent, /Hana \(DOWNED\)/);
        assert.match(details.textContent, /0 \/ 20/);
        assert.match(details.textContent, /FALLEN \(GAME OVER\)/);
        assert.doesNotMatch(details.textContent, /Healthy/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('HUD free Position Bar (Front, Back, Cover) and Status formation toggles switch positions in 0 turns without shifting 1-9 shortcuts', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        // 1. Pre-battle Status panel: Front/Back formation toggles for PC and companion
        let chat = [
            {
                is_user: false,
                mes: '<!-- RPG_JOIN {"name":"Mira","level":2} --><!-- RPG_EQUIP {"item":"Longbow","slot":"ranged","atk":3,"target":"Mira"} -->',
            },
        ];
        let state = replayChat(chat, { pcName: 'Kai' }).state;
        const fixes = [];
        const applyHudFix = (fix) => {
            fixes.push(fix);
            chat[chat.length - 1].extra ??= {};
            chat[chat.length - 1].extra.momentum_fixes ??= [];
            chat[chat.length - 1].extra.momentum_fixes.push(fix);
            state = replayChat(chat, { pcName: 'Kai' }).state;
            renderHud(state, {
                enabled: true,
                collapsed: false,
                keyboard: true,
                send: () => {},
                onToggle: () => {},
                onFix: applyHudFix,
            });
        };

        renderHud(state, {
            enabled: true,
            collapsed: false,
            keyboard: true,
            send: () => {},
            onToggle: () => {},
            onFix: applyHudFix,
        });
        let hud = doc.getElementById('momentum-hud');
        const detailsBtn = hud.querySelector('[data-momentum-key="details"]');
        if (detailsBtn.getAttribute('aria-expanded') !== 'true') detailsBtn.click();

        const miraFormBtn = hud.querySelector('[data-momentum-key="formation:Mira"]');
        assert.ok(miraFormBtn);
        assert.match(miraFormBtn.textContent, /Front/);
        miraFormBtn.click();
        assert.equal(state.party[1].formation, 'far');
        assert.match(doc.getElementById('momentum-hud').querySelector('[data-momentum-key="formation:Mira"]').textContent, /Back/);

        // 2. Enter battle with arena objects: Mira starts FAR, Kai starts NEAR; free Position Bar does not shift [1] from FIGHT
        chat.push({
            is_user: false,
            mes: '<!-- RPG_ENCOUNTER {"enemies":["Bandit","Sniper"]} --><!-- RPG_ENV {"objects":["Stone pillar"]} -->',
        });
        state = replayChat(chat, { pcName: 'Kai' }).state;
        assert.equal(state.party[0].pos, 'near');
        assert.equal(state.party[1].pos, 'far');
        assert.equal(state.combat.enemies[1].pos, 'far', 'Sniper auto-spawns FAR behind Bandit');

        const sent = [];
        const redrawBattle = () =>
            renderHud(state, {
                enabled: true,
                collapsed: false,
                keyboard: true,
                send: (txt, auto) => sent.push({ txt, auto }),
                onToggle: () => {},
                onFix: (fix) => {
                    chat[chat.length - 1].extra ??= {};
                    chat[chat.length - 1].extra.momentum_fixes ??= [];
                    chat[chat.length - 1].extra.momentum_fixes.push(fix);
                    state = replayChat(chat, { pcName: 'Kai' }).state;
                    redrawBattle();
                },
            });
        redrawBattle();
        hud = doc.getElementById('momentum-hud');

        // Keyboard shortcut 1 stays on FIGHT (position chips do not steal 1-9)
        const fightBtn = hud.querySelector('[data-momentum-key="cmd:FIGHT"]');
        assert.equal(fightBtn.getAttribute('aria-keyshortcuts'), '1');

        // Kai is sole frontliner (Mira is FAR): Back is disabled on Kai's turn, Cover is enabled
        const posNear = hud.querySelector('[data-momentum-key="pos:near"]');
        const posFar = hud.querySelector('[data-momentum-key="pos:far"]');
        const posCover = hud.querySelector('[data-momentum-key="pos:cover"]');
        assert.equal(posNear.getAttribute('aria-pressed'), 'true');
        assert.equal(posFar.disabled, true, 'Kai cannot fall back to FAR while Mira is already FAR');
        assert.equal(posCover.disabled, false, 'Kai can take COVER behind Stone pillar');

        // Clicking Cover changes Kai's position for free in 0 turns and preserves open draft text!
        fightBtn.click();
        doc.getElementById('momentum-hud').querySelector('.momentum-draft-input').value = 'Peek and strike';
        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="pos:cover"]').click();
        assert.equal(state.party[0].pos, 'cover');
        assert.equal(state.party[1].pos, 'far', 'Kai taking COVER keeps Mira screened in FAR');
        assert.equal(sent.length, 0, 'Free reposition sends zero chat messages');
        assert.equal(doc.getElementById('momentum-hud').querySelector('.momentum-draft-input').value, 'Peek and strike');
        assert.ok(
            doc
                .getElementById('momentum-hud')
                .findAll((n) => n.classList?.contains('momentum-pos-badge'))
                .some((b) => b.textContent === 'COVER'),
        );
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('HUD SKILL menu toggles Combine with partner chips, enforces shared tier Momentum, shows acted status, and sends [TEAM SKILL ...]', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const state = replayChat(
            [
                {
                    is_user: false,
                    mes: '<!-- RPG_JOIN {"name":"Mira","level":2} --><!-- RPG_JOIN {"name":"Garrick","level":3} --><!-- RPG_ENCOUNTER {"class":"BOSS","enemies":["Drake"]} -->',
                },
            ],
            { pcName: 'Kai' },
        ).state;
        state.party[0].momentum = 60; // Kai: can afford Quick & Strong solo
        state.party[1].momentum = 30; // Mira: can afford Quick (25), NOT Strong (50)
        state.party[2].momentum = 55; // Garrick
        state.combat.acted.push('Garrick'); // Garrick already acted!

        const sent = [];
        const redraw = () =>
            renderHud(state, {
                enabled: true,
                collapsed: false,
                keyboard: true,
                send: (cmd) => sent.push(cmd),
                onToggle: () => {},
            });
        redraw();

        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="cmd:SKILL"]').click();
        let hud = doc.getElementById('momentum-hud');

        const miraChip = hud.querySelector('[data-momentum-key="skteam:Mira"]');
        const garrickChip = hud.querySelector('[data-momentum-key="skteam:Garrick"]');
        assert.ok(miraChip && garrickChip);
        assert.equal(miraChip.disabled, false);
        assert.match(miraChip.textContent, /\+ Mira \(30M\)/);
        assert.equal(garrickChip.disabled, true, 'Garrick already used his turn and cannot join');
        assert.match(garrickChip.textContent, /Garrick \(acted\)/);

        // Solo: Strong (50) is enabled for Kai (60M)
        let tierOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(tierOpts[1].disabled, false, 'Solo Strong enabled for Kai (60M)');

        // Toggle Mira into Team SKILL -> Strong (50 each) becomes disabled because Mira has 30M; Quick becomes "Quick · 25 each"
        miraChip.click();
        hud = doc.getElementById('momentum-hud');
        tierOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.match(tierOpts[0].textContent, /Quick · 25 each/);
        assert.equal(tierOpts[0].disabled, false);
        assert.match(tierOpts[1].textContent, /Strong · 50 each/);
        assert.equal(tierOpts[1].disabled, true, 'Strong disabled when partner Mira only has 30M');
        assert.match(tierOpts[3].textContent, /Use Team Quick \(−25 each · Kai \+ Mira\) → Drake/);

        const draft = hud.querySelector('.momentum-draft-input');
        draft.value = 'Vault off Mira shield for a twin plunge';
        tierOpts[3].click();
        assert.deepEqual(sent, ['[TEAM SKILL Quick (Kai + Mira) → Drake] Vault off Mira shield for a twin plunge']);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Battle HUD color-codes Enemies vs Allies vs Bystanders, groups SKILL targets by side, folds SKILL shortcuts, and uses clickable ITEM chips', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const state = replayChat(
            [
                {
                    is_user: false,
                    mes:
                        '<!-- RPG_JOIN {"name":"Lyra","level":2} -->' +
                        '<!-- RPG_GIVE {"item":"Medkit","qty":2,"heal":10} -->' +
                        '<!-- RPG_GIVE {"item":"Focus Tonic","qty":1,"momentum":25} -->' +
                        '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":["Bandit","Shaman"]} -->' +
                        '<!-- RPG_ENV {"objects":["Brazier"],"bystanders":["Mira"]} -->',
                },
            ],
            { pcName: 'Sol' },
        ).state;
        state.party[0].momentum = 50;
        state.party[1].hp = 12;

        const sent = [];
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: (txt, auto) => sent.push({ txt, auto }),
            onToggle: () => {},
        });
        let hud = doc.getElementById('momentum-hud');

        // 1. Distinct Enemies vs Allies lane headers
        const foeTag = hud.findAll((n) => n.classList?.contains('momentum-side-tag') && n.classList?.contains('is-foe'))[0];
        const allyTag = hud.findAll((n) => n.classList?.contains('momentum-side-tag') && n.classList?.contains('is-ally'))[0];
        assert.ok(foeTag && /ENEMIES \(2\)/.test(foeTag.textContent));
        assert.ok(allyTag && /ALLIES \(2\)/.test(allyTag.textContent));

        // 2. SKILL submenu: split Enemies (.is-foe) vs Allies (.is-ally) target groups, dynamic submit button color, and collapsible Shortcuts & Arena
        hud.querySelector('[data-momentum-key="cmd:SKILL"]').click();
        hud = doc.getElementById('momentum-hud');
        assert.ok(hud.findAll((n) => n.classList?.contains('momentum-target-group') && n.classList?.contains('is-foe')).length === 1);
        assert.ok(hud.findAll((n) => n.classList?.contains('momentum-target-group') && n.classList?.contains('is-ally')).length === 1);
        assert.ok(hud.querySelector('[data-momentum-key="sktarget:enemy"]').classList.contains('is-foe'));
        assert.ok(hud.querySelector('[data-momentum-key="sktarget:All enemies"]').classList.contains('is-foe'));
        assert.ok(hud.querySelector('[data-momentum-key="sktarget:Lyra"]').classList.contains('is-ally'));
        assert.ok(hud.querySelector('[data-momentum-key="skteam:Lyra"]').classList.contains('is-ally'));
        assert.ok(hud.querySelector('.momentum-submit-btn').classList.contains('is-foe'), 'Submit CTA is foe-colored when targeting enemy');

        // Switching target to an ally switches submit CTA to ally-colored
        hud.querySelector('[data-momentum-key="sktarget:Lyra"]').click();
        hud = doc.getElementById('momentum-hud');
        assert.ok(hud.querySelector('.momentum-submit-btn').classList.contains('is-ally'), 'Submit CTA switches to ally-colored when targeting ally');

        // Extras drawer starts folded and toggles open on click
        let extrasToggle = hud.querySelector('[data-momentum-key="skextras"]');
        assert.ok(extrasToggle);
        assert.equal(extrasToggle.getAttribute('aria-expanded'), 'false');
        assert.equal(hud.querySelector('.momentum-extras-body').classList.contains('is-open'), false);
        extrasToggle.click();
        hud = doc.getElementById('momentum-hud');
        assert.equal(hud.querySelector('[data-momentum-key="skextras"]').getAttribute('aria-expanded'), 'true');
        assert.equal(hud.querySelector('.momentum-extras-body').classList.contains('is-open'), true);

        // 3. TALK/ACT submenu: color-codes bystander (.is-npc), enemy (.is-foe), and ally (.is-ally) chips
        hud.querySelector('[data-momentum-key="cmd:TALK"]').click();
        hud = doc.getElementById('momentum-hud');
        assert.ok(hud.querySelector('[data-momentum-key="talk:npc:Mira"]').classList.contains('is-npc'));
        assert.ok(hud.querySelector('[data-momentum-key="talk:enemy:Bandit"]').classList.contains('is-foe'));
        assert.ok(hud.querySelector('[data-momentum-key="talk:ally:Lyra"]').classList.contains('is-ally'));

        // 4. ITEM submenu: zero <select> dropdowns; clickable item & ally recipient chips with live HP
        hud.querySelector('[data-momentum-key="cmd:ITEM"]').click();
        hud = doc.getElementById('momentum-hud');
        assert.equal(hud.findAll((n) => n.tagName === 'SELECT').length, 0, 'ITEM submenu uses clickable chips instead of <select>');
        const medkitChip = hud.querySelector('[data-momentum-key="item:Medkit"]');
        const tonicChip = hud.querySelector('[data-momentum-key="item:Focus Tonic"]');
        const lyraToChip = hud.querySelector('[data-momentum-key="itemto:Lyra"]');
        assert.ok(medkitChip && tonicChip && lyraToChip);
        assert.match(medkitChip.textContent, /Medkit \(×2 · \+10 HP\)/);
        assert.ok(lyraToChip.classList.contains('is-ally'));
        assert.match(lyraToChip.textContent, /Lyra \(12\/22\)/);

        tonicChip.click();
        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="itemto:Lyra"]').click();
        hud = doc.getElementById('momentum-hud');
        const itemSubmit = hud.querySelector('.momentum-submit-btn');
        assert.ok(itemSubmit.classList.contains('is-ally'));
        assert.equal(itemSubmit.textContent, 'Use Focus Tonic → Lyra');
        itemSubmit.click();
        assert.deepEqual(sent[0], { txt: '[Sol ITEM → Lyra] Focus Tonic', auto: true });
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('HUD commands include acting PC/Companion name and target enemy, parse end-to-end in the engine, and strip speaker prefixes cleanly', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        // 1. Parser accepts multi-word actor names inside [...] while rejecting OOC/meta bracket stage notes
        assert.deepEqual(command('[Sir Garrick II FIGHT → Bandit] Heavy slash!'), {
            action: 'FIGHT',
            tier: -1,
            target: 'Bandit',
            description: 'Heavy slash!',
            commandActor: 'Sir Garrick II',
        });
        assert.deepEqual(command('[Lyra ITEM → Blaze] Medkit'), {
            action: 'ITEM',
            tier: -1,
            target: 'Blaze',
            description: 'Medkit',
            commandActor: 'Lyra',
        });
        assert.equal(command('[OOC: fight carefully]'), null);
        assert.equal(command('[Note: skip]'), null);

        // 2. End-to-end battle: PC named "Blaze" + multi-word companion "Sir Garrick"
        const chat = [
            {
                is_user: false,
                mes:
                    '<!-- RPG_JOIN {"name":"Sir Garrick","level":3} -->' +
                    '<!-- RPG_EQUIP {"item":"Longbow","slot":"ranged","atk":3,"target":"Sir Garrick"} -->' +
                    '<!-- RPG_GIVE {"item":"Medkit","qty":2,"heal":10} -->' +
                    '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Bandit"},{"name":"Shaman"}]} -->',
            },
        ];
        let state = replayChat(chat, { pcName: 'Blaze' }).state;
        state.party[0].momentum = 50;

        let lastSent = null;
        const redraw = () =>
            renderHud(state, {
                enabled: true,
                collapsed: false,
                send: (txt, auto) => {
                    lastSent = { txt, auto };
                },
                onToggle: () => {},
            });
        redraw();

        // Blaze casts an ICE skill on Shaman via HUD: "[SKILL Quick → Shaman] Blaze: Frost Shard"
        // Speaker prefix "Blaze:" is stripped in reserve(), so description is pure "Frost Shard" (not misread as FIRE, no double prefix in Recent)
        let hud = doc.getElementById('momentum-hud');
        hud.querySelector('[data-momentum-key="target:Shaman"]').click();
        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="cmd:SKILL"]').click();
        hud = doc.getElementById('momentum-hud');
        hud.querySelector('.momentum-draft-input').value = 'Frost Shard';
        let skillOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        skillOpts[3].click();
        assert.equal(lastSent.txt, '[SKILL Quick → Shaman] Blaze: Frost Shard');

        applyMessage(state, { is_user: true, mes: lastSent.txt }, 1);
        assert.equal(state.combat.pending.action, 'SKILL');
        assert.equal(state.combat.pending.target, 'Shaman');
        assert.equal(state.combat.pending.description, 'Frost Shard', 'Speaker prefix stripped cleanly');
        assert.doesNotMatch(buildStatePrompt(state), /Blaze: Frost Shard/);
        assert.match(buildStatePrompt(state), /"name":"Frost Shard"/);
        applyMessage(
            state,
            { is_user: false, mes: '<!-- RPG_SKILL {"actor":"Blaze","name":"Frost Shard","effect":"damage","verdict":"clean"} -->' },
            2,
        );
        assert.equal(state.party[0].recent[0].description, 'Frost Shard', 'Recent skill stores unprefixed description');

        // Companion turn (Sir Garrick): test SHOOT, DEFEND, FLEE, and default TALK/ACT -> Enemy
        redraw();
        hud = doc.getElementById('momentum-hud');
        hud.querySelector('[data-momentum-key="cmd:SHOOT"]').click();
        hud = doc.getElementById('momentum-hud');
        hud.querySelector('.momentum-option').click();
        assert.equal(lastSent.txt, '[Sir Garrick SHOOT → Shaman]');

        hud.querySelector('[data-momentum-key="cmd:DEFEND"]').click();
        hud = doc.getElementById('momentum-hud');
        hud.querySelector('.momentum-option').click();
        assert.equal(lastSent.txt, '[Sir Garrick DEFEND]');

        hud.querySelector('[data-momentum-key="cmd:FLEE"]').click();
        assert.equal(lastSent.txt, '[Sir Garrick FLEE]');

        // Opening TALK/ACT on Sir Garrick's turn defaults directly to targeted enemy Shaman and prefixes "Sir Garrick:"
        hud.querySelector('[data-momentum-key="cmd:TALK"]').click();
        hud = doc.getElementById('momentum-hud');
        hud.querySelector('.momentum-draft-input').value = 'Lay down your arms!';
        hud.findAll((n) => n.classList?.contains('momentum-option'))[0].click();
        assert.equal(lastSent.txt, '[TALK/ACT → Shaman] Sir Garrick: Lay down your arms!');

        // Wrong-turn bracket command ("[Blaze FIGHT → Shaman]" on Sir Garrick's turn) warns cleanly
        const wrongEv = applyMessage(state, { is_user: true, mes: '[Blaze FIGHT → Shaman]' }, 3);
        assert.equal(state.combat.pending.invalid, true);
        assert.ok(wrongEv.some((e) => /It's Sir Garrick's turn — Blaze already acted/i.test(e.text)));

        // Valid companion HUD command "[Sir Garrick SHOOT → Shaman]" executes cleanly
        applyMessage(state, { is_user: true, mes: '[Sir Garrick SHOOT → Shaman]' }, 4);
        assert.equal(state.combat.pending.invalid, undefined);
        assert.equal(state.combat.pending.action, 'SHOOT');
        assert.equal(state.combat.pending.actor, 'Sir Garrick');
        assert.equal(state.combat.pending.target, 'Shaman');
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Battle prose length & paragraph density inject verbatim WBU V5 prompts, combine length+density on Simple (Long -> Dense), and expose mid-battle HUD gear controls', () => {
    const wbuRaw = JSON.parse(
        readFileSync(new URL('../../Writer-s-Block-Unlimited/WBU V5 Github (1).json', import.meta.url), 'utf8'),
    );
    const wbuById = Object.fromEntries((wbuRaw.prompts ?? []).map((p) => [p.identifier, p.content]));

    // 1. Verify our 7 WBU_RESPONSE_LENGTH_PROMPTS and 6 WBU_PARAGRAPH_DENSITY_PROMPTS match Writer's Block Unlimited V5 verbatim
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.short, wbuById['3640a447-f687-4477-9954-9126cde01cbe']);
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.adaptive_short, wbuById['c8ed6bc6-3c44-4371-bba2-9b2d3264315a']);
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.medium, wbuById['7be471b3-be43-4b36-92f3-6844e06cb552']);
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.adaptive_medium, wbuById['ded0e680-caae-480a-9e1d-15ebebf3e2b4']);
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.long, wbuById['4c091fe9-ca1b-4a1d-9bab-1d4a7525e429']);
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.adaptive_long, wbuById['8e4acefc-b319-436d-8e55-36c1ae015247']);
    assert.equal(WBU_RESPONSE_LENGTH_PROMPTS.open, wbuById['1b6a78e5-4518-47d2-8c54-9ee4060baefa']);

    assert.equal(WBU_PARAGRAPH_DENSITY_PROMPTS.minimal, wbuById['92bf6795-e467-4ad3-a315-66d9160207df']);
    assert.equal(WBU_PARAGRAPH_DENSITY_PROMPTS.light, wbuById['05f6e108-d160-4789-a1f0-f911da10e41b']);
    assert.equal(WBU_PARAGRAPH_DENSITY_PROMPTS.standard, wbuById['cdade6f2-aa2c-4414-9fdd-d29c735db048']);
    assert.equal(WBU_PARAGRAPH_DENSITY_PROMPTS.full, wbuById['518ab104-430b-48b6-9ad5-42a2e36578da']);
    assert.equal(WBU_PARAGRAPH_DENSITY_PROMPTS.dense, wbuById['218f5630-0109-47d8-8734-3b3f848d1fa3']);
    assert.equal(WBU_PARAGRAPH_DENSITY_PROMPTS.adaptive, wbuById['f82824da-9abe-425b-83a7-cfc229ecedd0']);

    // 2. Player phase & defense phase inject verbatim WBU rules and remove old hardcoded brevity compression
    const { state } = replayChat(
        [
            { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Bandit"}]} -->' },
            { is_user: true, mes: '[Sol FIGHT → Bandit]' },
        ],
        { pcName: 'Sol' },
    );
    for (const [mode, expected] of Object.entries(WBU_RESPONSE_LENGTH_PROMPTS)) {
        const prompt = buildStatePrompt(state, { battleLength: mode });
        assert.ok(prompt.includes(expected), `player phase includes verbatim WBU rule for ${mode}`);
        assert.doesNotMatch(prompt, /Keep this exchange brief/i);
        assert.doesNotMatch(prompt, /Show the immediate response/i);
        assert.doesNotMatch(prompt, /RPG_SKILL/, 'no RPG_SKILL leaked on FIGHT');
    }

    // 3. Simple preset combines Paragraph Density directly with Battle Response Length (Long -> Dense, Short -> Minimal, etc.)
    const simplePrompts = [{ identifier: 'momentum-pacing-header', enabled: true, content: '' }];
    assert.equal(SIMPLE_LENGTH_TO_DENSITY.long, 'dense');
    assert.equal(SIMPLE_LENGTH_TO_DENSITY.short, 'minimal');
    for (const [lenMode, denMode] of Object.entries(SIMPLE_LENGTH_TO_DENSITY)) {
        const combinedPrompt = buildStatePrompt(state, { battleLength: lenMode, presetPrompts: simplePrompts });
        assert.ok(combinedPrompt.includes(WBU_RESPONSE_LENGTH_PROMPTS[lenMode]), `Simple ${lenMode} includes WBU length`);
        assert.ok(
            combinedPrompt.includes(WBU_PARAGRAPH_DENSITY_PROMPTS[denMode]),
            `Simple ${lenMode} auto-pairs WBU ${denMode} paragraph density`,
        );
    }

    // Unlimited preset supports independent Battle Response Length + Battle Paragraph Density (e.g., Short + Dense, or Off)
    const shortDense = buildStatePrompt(state, { battleLength: 'short', battleDensity: 'dense' });
    assert.ok(shortDense.includes(WBU_RESPONSE_LENGTH_PROMPTS.short));
    assert.ok(shortDense.includes(WBU_PARAGRAPH_DENSITY_PROMPTS.dense));
    const densityOff = buildStatePrompt(state, {
        battleLength: 'long',
        battleDensity: 'none',
        presetPrompts: [{ identifier: '218f5630-0109-47d8-8734-3b3f848d1fa3', enabled: true, content: WBU_PARAGRAPH_DENSITY_PROMPTS.dense }],
    });
    assert.ok(densityOff.includes(WBU_RESPONSE_LENGTH_PROMPTS.long));
    assert.doesNotMatch(densityOff, /## rule: paragraph density/);

    // Adaptive modes classify FIGHT as developmental, DEFEND as reactive, and BOSS/Ultimate as climax
    assert.match(buildStatePrompt(state, { battleLength: 'adaptive_medium' }), /current combat beat: \*\*developmental\*\*/);
    const defendState = replayChat(
        [
            { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Bandit"}]} -->' },
            { is_user: true, mes: '[Sol DEFEND]' },
        ],
        { pcName: 'Sol' },
    ).state;
    assert.match(buildStatePrompt(defendState, { battleLength: 'adaptive_medium' }), /current combat beat: \*\*reactive\*\*/);
    const bossState = replayChat(
        [{ is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Archfiend"}]} -->' }],
        { pcName: 'Sol' },
    ).state;
    assert.match(buildStatePrompt(bossState, { battleLength: 'adaptive_long' }), /current combat beat: \*\*climax\*\*/);

    // Defense phase also receives active WBU response length & paragraph density rules without leaking RPG_SKILL
    applyMessage(state, { is_user: false, mes: '<!-- RPG_ATTACK {"attacker":"Bandit","target":"Sol","name":"Slash"} -->' }, 2);
    applyMessage(state, { is_user: true, mes: 'I duck under the blade and roll aside' }, 3);
    const defPrompt = buildStatePrompt(state, { battleLength: 'long', presetPrompts: simplePrompts });
    assert.ok(defPrompt.includes(WBU_RESPONSE_LENGTH_PROMPTS.long));
    assert.ok(defPrompt.includes(WBU_PARAGRAPH_DENSITY_PROMPTS.dense));
    assert.doesNotMatch(defPrompt, /Keep this exchange brief/i);
    assert.doesNotMatch(defPrompt, /RPG_SKILL/);

    // 4. battleLength: 'match' picks up Unlimited WBU Response Length + Paragraph Density toggles AND Simple pacing toggles (with paired density)
    const unlimitedMatch = buildStatePrompt(state, {
        battleLength: 'match',
        presetPrompts: [
            { identifier: '4c091fe9-ca1b-4a1d-9bab-1d4a7525e429', enabled: true, content: wbuById['4c091fe9-ca1b-4a1d-9bab-1d4a7525e429'] },
            { identifier: '518ab104-430b-48b6-9ad5-42a2e36578da', enabled: true, content: wbuById['518ab104-430b-48b6-9ad5-42a2e36578da'] },
        ],
    });
    assert.ok(unlimitedMatch.includes(WBU_RESPONSE_LENGTH_PROMPTS.long), 'matches Unlimited Long toggle');
    assert.ok(unlimitedMatch.includes(WBU_PARAGRAPH_DENSITY_PROMPTS.full), 'carries active WBU Paragraph Density into combat');

    const simpleMatch = buildStatePrompt(state, {
        battleLength: 'match',
        presetPrompts: [{ identifier: 'momentum-pacing-snappy', enabled: true, content: '## Rule: prose pacing — snappy' }],
    });
    assert.ok(simpleMatch.includes(WBU_RESPONSE_LENGTH_PROMPTS.adaptive_short), 'matches Simple Snappy toggle to WBU Adaptive Short');
    assert.ok(simpleMatch.includes(WBU_PARAGRAPH_DENSITY_PROMPTS.light), 'matches Simple Snappy toggle to WBU Light density');

    // 5. Mid-battle HUD gear button shows 2 rows on Unlimited (Length + Density) vs 1 combined row on Simple
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };
    try {
        const picked = [];
        const draw = ({ simplePreset = false, lenChoice = 'default', denChoice = 'default' } = {}) =>
            renderHud(bossState, {
                enabled: true,
                collapsed: false,
                send: () => {},
                onToggle: () => {},
                chat: {
                    simplePreset,
                    overridden: lenChoice !== 'default' || denChoice !== 'default',
                    choices: { encounters: 'default', nsfw: 'default', battleLength: lenChoice, battleDensity: denChoice },
                    defaults: { encounters: 'normal', nsfw: 'off', battleLength: 'match', battleDensity: 'match' },
                    onChoice: (key, val) => picked.push([key, val]),
                },
            });

        // Unlimited mid-battle HUD shows both Battle response length and Battle paragraph density
        draw({ simplePreset: false });
        let hud = doc.getElementById('momentum-hud');
        const gearBtn = hud.querySelector('[data-momentum-key="chat"]');
        assert.ok(gearBtn, '⚙ gear button is rendered on HUD mid-battle');

        gearBtn.click();
        hud = doc.getElementById('momentum-hud');
        let chatPanel = hud.querySelector('.momentum-chat-panel');
        assert.ok(chatPanel, 'clicking ⚙ mid-battle opens battle prose length drawer');
        assert.equal(chatPanel.querySelector('.momentum-hud-label')?.textContent, 'BATTLE PROSE LENGTH');
        let rowLabels = chatPanel.findAll((n) => n.classList?.contains('momentum-chat-label')).map((n) => n.textContent);
        assert.deepEqual(
            rowLabels,
            ['Battle response length', 'Battle paragraph density'],
            'Unlimited mid-battle drawer shows both Response Length and Paragraph Density',
        );

        chatPanel.querySelector('[data-momentum-key="chat:battleLength:long"]').click();
        chatPanel.querySelector('[data-momentum-key="chat:battleDensity:dense"]').click();
        assert.deepEqual(picked, [
            ['battleLength', 'long'],
            ['battleDensity', 'dense'],
        ]);

        // Simple mid-battle HUD hides the extra Paragraph Density row and combines it into Battle response length
        draw({ simplePreset: true, lenChoice: 'long' });
        hud = doc.getElementById('momentum-hud');
        assert.equal(hud.querySelector('[data-momentum-key="chat"]')?.textContent, '⚙*');
        chatPanel = hud.querySelector('.momentum-chat-panel');
        rowLabels = chatPanel.findAll((n) => n.classList?.contains('momentum-chat-label')).map((n) => n.textContent);
        assert.deepEqual(
            rowLabels,
            ['Battle response length'],
            'Simple mid-battle drawer combines density into the single Battle response length row',
        );
        const simpleLongChip = chatPanel.querySelector('[data-momentum-key="chat:battleLength:long"]');
        assert.match(simpleLongChip?.attrs?.title ?? simpleLongChip?.title ?? '', /Long \+ Dense/i);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

