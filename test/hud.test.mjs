import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyMessage, createState, replayChat, snapshotState } from '../modules/engine/core.js';
import { gateText } from '../modules/engine/ruleGate.js';
import { command } from '../modules/engine/momentum.js';
import {
    buildStatePrompt,
    hasHornyEnemiesPrompt,
    SIMPLE_LENGTH_TO_DENSITY,
    WBU_PARAGRAPH_DENSITY_PROMPTS,
    WBU_RESPONSE_LENGTH_PROMPTS,
} from '../modules/engine/prompt.js';
import { extractPresetPrompts } from '../modules/engine/planPrefill.js';
import { NSFW_PARTY_DEBUFFS } from '../modules/engine/rules.js';
import { activeSpottedEncounter } from '../modules/sceneBadges.js';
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
            for (let n of nodes) {
                if (!n) continue;
                if (typeof n === 'string') n = Object.assign(new FakeEl('#text'), { textContent: n });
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
        assert.match(hud.textContent, /✦.*Rowan.*LV 3.*HP 24\/26.*50M.*85\/120 XP.*145 Gold.*Lyra.*LV 3.*18\/22/);

        // Click Status button to expand the VOHAD-style Player Status card.
        // Another file may have left the drawer open in a shared-process run.
        if (hud.querySelector('.momentum-status-card')) hud.querySelector('[data-momentum-key="details"]').click();
        assert.equal(hud.querySelector('.momentum-status-card'), null);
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

test('a shortened HUD option sends its entire action including the final clause', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };
    try {
        const action = 'Move along the wall and '.repeat(7) + 'signal Mira to retreat.';
        let sent;
        renderHud(createState({ pcName: 'Sol' }), {
            enabled: true, collapsed: false, send: (text) => { sent = text; }, onToggle: () => {},
            choices: { key: 'long-menu', list: [action, 'Wait.'] },
        });
        const option = doc.getElementById('momentum-hud').querySelector('.momentum-choice');
        assert.match(option.textContent, /…/);
        option.click();
        assert.equal(sent, action);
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
        assert.equal(opts[0].querySelector('.momentum-opt-label').textContent, 'Talk/Act → Bandit');

        hud.querySelector('[data-momentum-key="talk:npc:Mira"]').click();
        let textarea = hud.querySelector('.momentum-draft-input');
        assert.ok(textarea, 'TALK/ACT submenu renders draft textarea');
        textarea.value = 'Join our party!';
        opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(opts[0].querySelector('.momentum-opt-label').textContent, 'Talk/Act → Mira');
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
        assert.equal(opts[2].querySelector('.momentum-opt-label').textContent, 'Check → Bandit');
        opts[2].click();
        assert.deepEqual(sent[2], { txt: '[TALK/ACT → Bandit] Sol: Check', auto: true });

        // Combine Team TALK/ACT with Rin
        hud.querySelector('[data-momentum-key="talk:enemy:Bandit"]').click();
        hud.querySelector('[data-momentum-key="tkteam:Rin"]').click();
        textarea = hud.querySelector('.momentum-draft-input');
        textarea.value = 'Lower our weapons together and appeal for peace!';
        opts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(opts[0].querySelector('.momentum-opt-label').textContent, 'Team Talk/Act (Sol + Rin) → Bandit');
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
        assert.equal(fightSubmit.querySelector('.momentum-opt-label').textContent, 'FIGHT → Shaman');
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
        assert.equal(skillOpts[3].querySelector('.momentum-opt-label').textContent, 'Use Strong (−50) → Bandit');

        // Switch to All enemies scope chip, then fire
        hud.querySelector('[data-momentum-key="sktarget:All enemies"]').click();
        skillOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(skillOpts[3].querySelector('.momentum-opt-label').textContent, 'Use Strong (−50) → All enemies');
        skillOpts[3].click();
        assert.deepEqual(sent[1], { txt: '[SKILL Strong → All enemies] Sol: Arcane Lance', auto: true });

        // TALK submenu: clicking an enemy card snaps TALK onto that enemy
        hud.querySelector('[data-momentum-key="cmd:TALK"]').click();
        hud.querySelector('.momentum-draft-input').value = 'Drop your staff!';
        hud.querySelector('[data-momentum-key="target:Shaman"]').click();
        const talkOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(talkOpts[0].querySelector('.momentum-opt-label').textContent, 'Talk/Act → Shaman');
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
        defState.combat.attacks[0].autoStatuses = false;
        renderHud(defState, { enabled: true, collapsed: false, send: () => {}, onToggle: () => {} });
        assert.doesNotMatch(hud.querySelector('.momentum-incoming-row').textContent, /Shatter/);
        assert.doesNotMatch(buildStatePrompt(defState), /INCOMING SYNERGY DANGER/);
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
        assert.equal(itemSubmit.querySelector('.momentum-opt-label').textContent, 'Use Focus Tonic → Lyra');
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

        const fleeMenuBtn = hud.querySelector('[data-momentum-key="cmd:FLEE"]');
        assert.equal(fleeMenuBtn.textContent, 'FLEE/SURRENDER');
        fleeMenuBtn.click();
        hud = doc.getElementById('momentum-hud');
        const fleeOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(fleeOpts[0].querySelector('.momentum-opt-label').textContent, 'Flee');
        assert.equal(fleeOpts[1].querySelector('.momentum-opt-label').textContent, 'Surrender');
        fleeOpts[0].click();
        assert.equal(lastSent.txt, '[Sir Garrick FLEE]');
        fleeOpts[1].click();
        assert.equal(lastSent.txt, '[Sir Garrick YIELD]');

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
    const wbuUrl = new URL('../../Writer-s-Block-Unlimited/WBU V5 Github (1).json', import.meta.url);
    const unlimUrl = new URL('../../MomentumRPG/Momentum RPG Unlimited.json', import.meta.url);
    const refUrl = existsSync(wbuUrl) ? wbuUrl : existsSync(unlimUrl) ? unlimUrl : null;
    const wbuById = refUrl
        ? Object.fromEntries((JSON.parse(readFileSync(refUrl, 'utf8')).prompts ?? []).map((p) => [
              p.identifier,
              // Unlimited wraps the same prose in phase markers that live generation removes.
              refUrl === unlimUrl ? gateText(p.content, null)?.trim() : p.content,
          ]))
        : {
              '3640a447-f687-4477-9954-9126cde01cbe': WBU_RESPONSE_LENGTH_PROMPTS.short,
              'c8ed6bc6-3c44-4371-bba2-9b2d3264315a': WBU_RESPONSE_LENGTH_PROMPTS.adaptive_short,
              '7be471b3-be43-4b36-92f3-6844e06cb552': WBU_RESPONSE_LENGTH_PROMPTS.medium,
              'ded0e680-caae-480a-9e1d-15ebebf3e2b4': WBU_RESPONSE_LENGTH_PROMPTS.adaptive_medium,
              '4c091fe9-ca1b-4a1d-9bab-1d4a7525e429': WBU_RESPONSE_LENGTH_PROMPTS.long,
              '8e4acefc-b319-436d-8e55-36c1ae015247': WBU_RESPONSE_LENGTH_PROMPTS.adaptive_long,
              '1b6a78e5-4518-47d2-8c54-9ee4060baefa': WBU_RESPONSE_LENGTH_PROMPTS.open,
              '92bf6795-e467-4ad3-a315-66d9160207df': WBU_PARAGRAPH_DENSITY_PROMPTS.minimal,
              '05f6e108-d160-4789-a1f0-f911da10e41b': WBU_PARAGRAPH_DENSITY_PROMPTS.light,
              'cdade6f2-aa2c-4414-9fdd-d29c735db048': WBU_PARAGRAPH_DENSITY_PROMPTS.standard,
              '518ab104-430b-48b6-9ad5-42a2e36578da': WBU_PARAGRAPH_DENSITY_PROMPTS.full,
              '218f5630-0109-47d8-8734-3b3f848d1fa3': WBU_PARAGRAPH_DENSITY_PROMPTS.dense,
              'f82824da-9abe-425b-83a7-cfc229ecedd0': WBU_PARAGRAPH_DENSITY_PROMPTS.adaptive,
          };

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
        assert.equal(chatPanel.querySelector('.momentum-hud-label')?.textContent, 'BATTLE PROSE LENGTH · THIS CHAT');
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

test('Tactical non-damaging enemy moves (e.g. Radio Call, alarms, buffs, flashbangs) show INTERRUPT on Defense HUD and never deal HP damage or flush COVER', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };
    try {
        // Reproduce exact user scenario: Intake Guard reaches for Radio Call while Aiko is in COVER behind the desk
        const { state } = replayChat(
            [
                {
                    is_user: false,
                    mes:
                        '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Intake Guard"}]} -->' +
                        '<!-- RPG_ENV {"objects":["Intake Desk","Belt Radio"]} -->' +
                        '<!-- RPG_POS {"target":"Aiko","pos":"cover"} -->',
                },
                { is_user: true, mes: '[Aiko DEFEND]' },
            ],
            { pcName: 'Aiko' },
        );
        state.party[0].momentum = 50;
        assert.equal(state.party[0].pos, 'cover');

        // Even WITHOUT explicit "damage":false, "Radio Call" is recognized as a tactical alarm move
        const atkEvents = applyMessage(
            state,
            {
                is_user: false,
                mes:
                    '<!-- RPG_GUARD {"actor":"Aiko"} -->' +
                    '<!-- RPG_ATTACK {"attacker":"Intake Guard","name":"Radio Call","target":"Aiko"} -->',
            },
            2,
        );
        assert.equal(state.combat.phase, 'defense');
        assert.equal(state.combat.attacks[0].nonDamaging, true);
        assert.equal(state.combat.attacks[0].moveKind, 'alarm');
        assert.ok(
            atkEvents.some((e) => /Radio Call → Aiko \(tactical action — interrupt or counter!\)/.test(e.text)),
            'Telegraph banner shows tactical action instead of fake HP damage',
        );

        // Defense prompt tags [TACTICAL · 0 DMG] and instructs AI to judge interruption
        const defPrompt = buildStatePrompt(state);
        assert.match(defPrompt, /Intake Guard \/ Radio Call \[TACTICAL · 0 DMG\] → Aiko/);
        assert.match(defPrompt, /judge whether the party interrupts or foils/);

        // Defense HUD shows [TACTICAL · 0 DMG] and puts INTERRUPT first
        let prefilled = '';
        renderHud(state, {
            enabled: true,
            collapsed: false,
            send: (txt) => {
                prefilled = txt;
            },
            onToggle: () => {},
        });
        const hud = doc.getElementById('momentum-hud');
        assert.match(hud.querySelector('.momentum-incoming-row')?.textContent ?? '', /Radio Call \[TACTICAL · 0 DMG\] → Aiko/);
        const defButtons = hud.findAll((n) => n.classList?.contains('momentum-menu-btn')).map((n) => n.querySelector('.momentum-menu-label').textContent);
        assert.equal(defButtons[0], 'INTERRUPT', 'Defense HUD leads with INTERRUPT for tactical enemy moves');
        hud.findAll((n) => n.classList?.contains('momentum-menu-btn'))[0].click();
        assert.equal(prefilled, 'INTERRUPT: ');

        // Player sends vague "DODGE" -> AI judges "full" (radio call succeeds) + spawns Responding Guard reinforcement:
        // Aiko takes 0 HP damage, is NOT flushed out of COVER, and is NOT given random EXHAUSTED!
        const hpBefore = state.party[0].hp;
        applyMessage(state, { is_user: true, mes: 'DODGE' }, 3);
        const resEvents = applyMessage(
            state,
            {
                is_user: false,
                mes:
                    '<!-- RPG_DEFEND {"results":[{"attacker":"Intake Guard","target":"Aiko","verdict":"full","move":"dodge"}]} -->' +
                    '<!-- RPG_ENCOUNTER {"enemies":[{"name":"Responding Guard"}]} -->',
            },
            4,
        );
        assert.equal(state.party[0].hp, hpBefore, 'Radio Call deals 0 HP damage even on full verdict');
        assert.equal(state.party[0].pos, 'cover', 'Radio Call never flushes Aiko out of COVER');
        assert.equal(state.party[0].statuses.EXHAUSTED, undefined, 'No random EXHAUSTED debuff from Radio Call');
        assert.equal(state.party[0].statuses.RATTLED, 1, 'Completed alarm applies 1t RATTLED morale pressure');
        assert.equal(resEvents.some((e) => /flushed .* out of COVER/i.test(e.text)), false);
        assert.equal(state.combat.enemies.length, 2, 'Mid-fight Responding Guard reinforcement joins cleanly');

        // Countering a tactical move foils it cleanly AND deals counter-strike damage back to the enemy!
        const guardHpBefore = state.combat.enemies[0].hp;
        applyMessage(state, { is_user: true, mes: '[Aiko DEFEND]' }, 5);
        applyMessage(
            state,
            {
                is_user: false,
                mes:
                    '<!-- RPG_GUARD {"actor":"Aiko"} -->' +
                    '<!-- RPG_ATTACK {"attacker":"Intake Guard","name":"Drink Potion","target":"Aiko"} -->',
            },
            6,
        );
        assert.equal(state.combat.attacks[0].nonDamaging, true);
        assert.equal(state.combat.attacks[0].moveKind, 'buff');
        applyMessage(state, { is_user: true, mes: 'INTERRUPT: I shoot the flask right out of his hand!' }, 7);
        applyMessage(
            state,
            {
                is_user: false,
                mes: '<!-- RPG_DEFEND {"results":[{"attacker":"Intake Guard","target":"Aiko","verdict":"counter","move":"shoot flask"}]} -->',
            },
            8,
        );
        assert.equal(state.party[0].hp, hpBefore, '0 damage taken on counter');
        assert.equal(state.party[0].guard, true, 'Non-damaging move did not consume Aiko DEFEND guard');
        assert.ok(state.combat.enemies[0].hp < guardHpBefore, 'Counter-strike damaged Intake Guard and foiled potion');

        // Real physical strike with overlapping word ("Radio Bash") still deals normal physical damage
        applyMessage(state, { is_user: true, mes: '[Aiko SKIP]' }, 9);
        applyMessage(
            state,
            {
                is_user: false,
                mes:
                    '<!-- RPG_SKIP {} -->' +
                    '<!-- RPG_ATTACK {"attacker":"Responding Guard","name":"Radio Bash","target":"Aiko"} -->',
            },
            10,
        );
        assert.equal(Boolean(state.combat.attacks[0].nonDamaging), false, '"Radio Bash" is a real physical strike');
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('SURVIVAL LOCK warns AI against premature prose kills, and forgiving mode finishes bloodied NORMAL BATTLE mooks instead of making corpses attack', () => {
    // 1. Reproduce exact debug report (#4 -> #6 -> #8): Intake Guard at 13/19 HP, Aiko has Makarov PM (+2 ATK) at 35 M
    const { state } = replayChat(
        [
            {
                is_user: false,
                mes:
                    '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Intake Guard"}]} -->' +
                    '<!-- RPG_EQUIP {"target":"Aiko","slot":"ranged","item":"Makarov PM","atk":2} -->',
            },
        ],
        { pcName: 'Aiko', forgiving: true },
    );
    const guard = state.combat.enemies[0];
    guard.maxHp = 19;
    guard.hp = 13;
    state.party[0].momentum = 35;

    applyMessage(state, { is_user: true, mes: '[SKILL Quick → Intake Guard] Aiko: quick draw shoot to head' }, 1);
    // Force low roll = 1 so max Quick creative damage is round((1 + 1 + 2) * 1.5 * 1.25) = 8 < 13 HP
    state.combat.pending.roll = 1;

    // Prevention: engine prompt explicitly shows DAMAGE & HP FORECAST (exact dmg + remaining HP per verdict) AND SURVIVAL LOCK
    const promptBeforeReply = buildStatePrompt(state);
    assert.match(promptBeforeReply, /DAMAGE & HP FORECAST .*ALLOWED and EXPECTED to keep any enemy with > 0 HP left alive and fighting/);
    assert.match(
        promptBeforeReply,
        /Intake Guard \(now 13\/19 HP\): partial = 3 dmg → 10\/19 HP left \(ALIVE & fighting\) \| clean = 6 dmg → 7\/19 HP left \(ALIVE & fighting, bloodied\) \| fizzle = 0 dmg → 13\/19 HP left/,
    );
    assert.match(promptBeforeReply, /SURVIVAL LOCK: Intake Guard SURVIVES this turn/);
    assert.match(promptBeforeReply, /NEVER narrate Intake Guard dying, becoming a corpse, or dropping post-fight loot/);

    // Safeguard (existing saved chat #8): AI ignored non-lethal HP, wrote "Guard corpse" + "dead man on the floor" + omitted RPG_ATTACK
    const ev = applyMessage(
        state,
        {
            is_user: false,
            mes:
                'The first round punches through his left eye. Silence from the dead man on the floor.' +
                '<!-- RPG_SKILL {"actor":"Aiko","name":"quick draw shoot to head","effect":"damage","targets":["Intake Guard"],"verdict":"clean","creative":false} -->' +
                '<!-- RPG_ENV {"objects":["Steel cell door (open)","Desk with radio","Guard corpse"],"factors":["Cramped cell"]} -->' +
                '<!-- RPG_GIVE {"item":"Glock 19","qty":1} -->',
        },
        2,
    );
    assert.equal(state.combat, null, 'Bloodied NORMAL BATTLE mook marked as corpse settles combat in victory instead of corpse-attacking');
    assert.equal(state.aftermath?.outcome, 'victory');
    assert.deepEqual(state.aftermath?.recap?.killed, ['Intake Guard']);
    assert.equal(ev.some((e) => /Intake Guard: Attack → Aiko/.test(e.text)), false, 'Corpse never launches phantom auto-attack');

    // Boss safeguard + FIGHT & DEFENSE DAMAGE & HP FORECAST verification
    const boss = replayChat(
        [{ is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Warden"}]} -->' }],
        { pcName: 'Aiko', forgiving: true },
    ).state;
    boss.combat.enemies[0].maxHp = 80;
    boss.combat.enemies[0].hp = 30; // bloodied (<= 50%), but BOSS class
    applyMessage(boss, { is_user: true, mes: '[Aiko FIGHT → Warden]' }, 1);
    boss.combat.pending.roll = 1;
    const bossFightPrompt = buildStatePrompt(boss);
    assert.match(
        bossFightPrompt,
        /DAMAGE & HP FORECAST .*: Warden \(now 30\/80 HP\): glancing = 1 dmg → 29\/80 HP left .* \| hit = 2 dmg → 28\/80 HP left .* \| critical = 3 dmg → 27\/80 HP left/,
    );
    assert.doesNotMatch(bossFightPrompt, /RPG_SKILL/);
    applyMessage(
        boss,
        {
            is_user: false,
            mes:
                'Silence from the dead man on the floor.' +
                '<!-- RPG_FIGHT {"actor":"Aiko","target":"Warden","verdict":"hit"} -->' +
                '<!-- RPG_ENV {"objects":["Warden corpse"]} -->',
        },
        2,
    );
    assert.ok(boss.combat, 'BOSS HP cannot be bypassed by prose corpse markers');
    assert.ok(boss.combat.enemies[0].hp > 0);
    assert.deepEqual(boss.combat.env.objects, [], 'Hallucinated "Warden corpse" prop is stripped while Warden is still alive');
    assert.equal(boss.combat.phase, 'defense');
    applyMessage(boss, { is_user: true, mes: 'I dive behind the pillar!' }, 3);
    const bossDefPrompt = buildStatePrompt(boss);
    assert.match(bossDefPrompt, /DEFENSE DAMAGE & HP FORECAST .*Attack → Aiko \(now 20\/20 HP\): full = \d+ dmg → \d+\/20 HP left/);
    assert.doesNotMatch(bossDefPrompt, /Warden corpse/);
    assert.doesNotMatch(bossDefPrompt, /RPG_SKILL/);
});

test('vital-aim redirect, combat [PLAN] lock, premature corpse/loot sanitization, kind:skip enemy turns, condition tags, and NSFW bloodied suppression', () => {
    // 1. Enemy physical condition tags (unharmed / wounded / bloodied / critical), VITAL-AIM REDIRECT, and COMBAT [PLAN] LOCK
    const { state } = replayChat(
        [
            {
                is_user: false,
                mes:
                    '<!-- RPG_ENCOUNTER {"class":"MINI-BOSS","enemies":[{"name":"Vault Captain"}]} -->' +
                    '<!-- RPG_ENV {"objects":["Ancient skeleton corpse","Concrete pillar"]} -->',
            },
        ],
        { pcName: 'Aiko', forgiving: true },
    );
    const cap = state.combat.enemies[0];
    cap.maxHp = 40;
    cap.hp = 40;
    state.party[0].momentum = 50;

    const scenePlanPrompts = [
        { identifier: '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5', enabled: true, content: '## Rule: scene plan' },
    ];
    applyMessage(state, { is_user: true, mes: '[SKILL Quick → Vault Captain] Aiko: snap shot to his head' }, 1);
    assert.match(buildStatePrompt(state), /Vault Captain 40\/40 \(unharmed\)/);

    cap.hp = 28; // 70% -> wounded
    assert.match(buildStatePrompt(state), /Vault Captain 28\/40 \(wounded\)/);

    cap.hp = 16; // 40% -> bloodied
    const sfwVitalPrompt = buildStatePrompt(state, {
        playerMessage: '[SKILL Quick → Vault Captain] Aiko: snap shot to his head',
        presetPrompts: scenePlanPrompts,
    });
    assert.match(sfwVitalPrompt, /Vault Captain 16\/40 \(bloodied\)/);
    assert.match(sfwVitalPrompt, /COMBAT \[PLAN\] LOCK: before prose, open with a 2-line \[PLAN\]\.\.\.\[\/PLAN\]/);
    assert.match(sfwVitalPrompt, /VITAL-AIM REDIRECT \(player aimed for "head", but Vault Captain still has HP left and survives\)/);
    assert.doesNotMatch(buildStatePrompt(state), /COMBAT \[PLAN\] LOCK/, 'Omitted when Scene Plan prompt is off');

    cap.hp = 6; // 15% -> critical (still test high enough vs roll=1 if needed)
    state.combat.pending.roll = 1;
    assert.match(buildStatePrompt(state), /Vault Captain 6\/40 \(critical\)/);

    // 2. Sanitize mid-fight hallucinated living-enemy corpse props & block premature RPG_GIVE loot while preserving opening room props
    cap.hp = 25;
    const midEv = applyMessage(
        state,
        {
            is_user: false,
            mes:
                '[PLAN]\nverdict: clean | post-hit: ALIVE\n[/PLAN]\n' +
                'The bullet grazes his temple!' +
                '<!-- RPG_SKILL {"actor":"Aiko","name":"snap shot","effect":"damage","targets":["Vault Captain"],"verdict":"clean"} -->' +
                '<!-- RPG_ENV {"objects":["Ancient skeleton corpse","Concrete pillar","Vault Captain corpse"]} -->' +
                '<!-- RPG_GIVE {"item":"Captain Keycard","qty":1} -->' +
                '<!-- RPG_ATTACK {"attacker":"Vault Captain","name":"Baton Sweep","target":"Aiko"} -->',
        },
        2,
    );
    assert.deepEqual(
        state.combat.env.objects,
        ['Ancient skeleton corpse', 'Concrete pillar'],
        'Pre-existing room corpse prop stays, while living Vault Captain corpse prop is stripped',
    );
    assert.equal(state.inventory.length, 0, 'Premature mid-combat RPG_GIVE loot is blocked');
    assert.equal(
        midEv.some((e) => /Blocked premature loot \(Captain Keycard\).*Vault Captain .* is still active and fighting/.test(e.text)),
        true,
    );
    // Defense phase also shows COMBAT [PLAN] LOCK when Scene Plan is enabled
    applyMessage(state, { is_user: true, mes: 'Duck behind the concrete pillar!' }, 3);
    assert.match(buildStatePrompt(state, { presetPrompts: scenePlanPrompts }), /COMBAT \[PLAN\] LOCK:.*DEFENSE DAMAGE & HP FORECAST/);
    applyMessage(
        state,
        {
            is_user: false,
            mes: 'You duck cleanly! <!-- RPG_DEFEND {"results":[{"attacker":"Vault Captain","target":"Aiko","verdict":"clean","move":"duck behind pillar","varied":true}]} -->',
        },
        4,
    );
    assert.equal(state.combat.phase, 'player');
    assert.equal(state.combat.round, 2);

    // 3. First-class non-attacking enemy turns ("kind":"skip" and weapon-jam heuristic) advance straight to next round
    applyMessage(state, { is_user: true, mes: '[Aiko FIGHT → Vault Captain]' }, 5);
    const skipEv = applyMessage(
        state,
        {
            is_user: false,
            mes:
                'You slash his arm; he stumbles back as his sidearm jams!' +
                '<!-- RPG_FIGHT {"actor":"Aiko","target":"Vault Captain","verdict":"glancing"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Vault Captain","name":"Jammed Sidearm","kind":"skip"} -->',
        },
        6,
    );
    assert.equal(state.combat.phase, 'player', 'kind:skip advances straight to next player round without fake defense phase');
    assert.equal(state.combat.round, 3);
    assert.equal(skipEv.some((e) => /Vault Captain: Jammed Sidearm \(turn spent — no incoming attack\)/.test(e.text)), true);
    assert.equal(skipEv.some((e) => /No incoming attack to defend this round — next round/.test(e.text)), true);

    // Multi-enemy mixed skip + real attack: skipped foe stays skipped (no forgiving auto-attack), attacking foe enters defense
    const duo = replayChat(
        [{ is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Bandit A"},{"name":"Bandit B"}]} -->' }],
        { pcName: 'Aiko', forgiving: true },
    ).state;
    duo.combat.enemies[0].hp = 18;
    duo.combat.enemies[1].hp = 18;
    applyMessage(duo, { is_user: true, mes: '[Aiko FIGHT → Bandit A]' }, 1);
    applyMessage(
        duo,
        {
            is_user: false,
            mes:
                'Bandit A cowers while Bandit B lunges!' +
                '<!-- RPG_FIGHT {"actor":"Aiko","target":"Bandit A","verdict":"glancing"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Bandit A","name":"Pistol Jammed"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Bandit B","name":"Knife Lunge","target":"Aiko"} -->',
        },
        2,
    );
    assert.equal(duo.combat.phase, 'defense');
    assert.equal(duo.combat.attacks.length, 1, 'Only Bandit B enters combat.attacks; Bandit A weapon jam spent turn cleanly');
    assert.equal(duo.combat.attacks[0].attacker, 'Bandit B');

    // 4. NSFW Battles & Horny Enemies preset prompt remove ALL "bloodied" statuses, labels, and gore forecast tags
    const nsfwGame = replayChat(
        [{ is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Incubus"}]} -->' }],
        { pcName: 'Aiko', nsfw: true, forgiving: true },
    ).state;
    const incubus = nsfwGame.combat.enemies[0];
    incubus.maxHp = 20;
    incubus.hp = 12;
    nsfwGame.party[0].momentum = 30;
    applyMessage(nsfwGame, { is_user: true, mes: '[SKILL Quick → Incubus] Aiko: teasing touch to head' }, 1);
    nsfwGame.combat.pending.roll = 1;
    const nsfwPrompt = buildStatePrompt(nsfwGame, { playerMessage: '[SKILL Quick → Incubus] Aiko: teasing touch to head' });
    assert.doesNotMatch(nsfwPrompt, /\bbloodied\b/i, 'No bloodied label in NSFW enemy state or DAMAGE & HP FORECAST');
    assert.doesNotMatch(nsfwPrompt, /\(unharmed\)|\(wounded\)|\(critical\)/i);
    assert.doesNotMatch(nsfwPrompt, /VITAL-AIM REDIRECT/);
    const nsfwHitEv = applyMessage(
        nsfwGame,
        {
            is_user: false,
            mes:
                'He shudders!' +
                '<!-- RPG_SKILL {"actor":"Aiko","name":"teasing touch","effect":"damage","targets":["Incubus"],"verdict":"clean"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Incubus","name":"Embrace","target":"Aiko"} -->',
        },
        2,
    );
    assert.ok(incubus.hp > 0 && incubus.hp <= 10, 'Incubus dropped to <= 50% maxHp');
    assert.ok(!incubus.bloodied, 'NSFW enemies never trigger bloodied flag');
    assert.ok(!incubus.statuses.ENRAGED, 'NSFW enemies never get bloodied ENRAGED');
    assert.equal(nsfwHitEv.some((e) => /bloodied/i.test(e.text)), false);

    // Also verify Horny Enemies preset prompt alone suppresses bloodied labels in buildStatePrompt even before state.nsfw
    const sfwStateWithDolPrompt = replayChat(
        [{ is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Rogue"}]} -->' }],
        { pcName: 'Aiko' },
    ).state;
    sfwStateWithDolPrompt.combat.enemies[0].maxHp = 20;
    sfwStateWithDolPrompt.combat.enemies[0].hp = 8;
    applyMessage(sfwStateWithDolPrompt, { is_user: true, mes: '[Aiko FIGHT → Rogue]' }, 1);
    sfwStateWithDolPrompt.combat.pending.roll = 1;
    const dolPromptOut = buildStatePrompt(sfwStateWithDolPrompt, {
        presetPrompts: [{ identifier: 'momentum-dol', enabled: true, name: '🥵 Horny Enemies / Degrees of Lewdity Mode 🥵' }],
    });
    assert.doesNotMatch(dolPromptOut, /\bbloodied\b/i, 'Horny Enemies preset prompt removes bloodied from prompt & forecast');
});

test('gunfight with NSFW Battles off never triggers AROUSED / ON-THE-EDGE or false Horny Enemies detection from default preset prompts', () => {
    // 1. Verify against both real Momentum RPG presets (whose enabled Game Over / Battle / Status prompts mention "horny enemies" in prose)
    for (const rel of ['../../MomentumRPG/Momentum RPG Simple (Nocturne).json', '../../MomentumRPG/Momentum RPG Unlimited.json']) {
        let preset = null;
        try {
            preset = JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
        } catch {
            continue;
        }
        const extracted = extractPresetPrompts(preset);
        assert.equal(
            hasHornyEnemiesPrompt(extracted),
            false,
            `${rel}: default-enabled prompts mentioning "horny enemies" in rule text must NOT trigger hasHornyEnemiesPrompt`,
        );
        const withDolOn = extracted.map((p) => (p.identifier === 'momentum-dol' ? { ...p, enabled: true } : p));
        assert.equal(hasHornyEnemiesPrompt(withDolOn), true, `${rel}: enabling momentum-dol triggers hasHornyEnemiesPrompt`);
    }

    // 2. Reproduce exact Stairwell B gunfight (#18 -> #20 -> #22 forgiving auto-defend) with nsfw: false (and even suppressBloodied: true)
    for (const suppressBloodied of [false, true]) {
        const { state, events } = replayChat(
            [
                {
                    is_user: false,
                    mes:
                        '<!-- RPG_EQUIP {"target":"Aiko","slot":"ranged","item":"Glock 19","atk":3} -->' +
                        '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Unit Two Pointman","size":"normal","pos":"far"},{"name":"Unit Two Breacher","size":"normal","pos":"cover"}]} -->' +
                        '<!-- RPG_ENV {"objects":["Concrete half-wall","CO2 fire extinguisher","Steel stairwell door"],"factors":["Dim amber light"]} -->',
                },
                { is_user: true, mes: '[Aiko SHOOT → Unit Two Pointman]' },
                {
                    is_user: false,
                    mes:
                        'Shots ring out!' +
                        '<!-- RPG_FIGHT {"actor":"Aiko","target":"Unit Two Pointman","verdict":"hit"} -->' +
                        '<!-- RPG_ATTACK {"attacker":"Unit Two Pointman","name":"Shot","target":"Aiko"} -->' +
                        '<!-- RPG_ATTACK {"attacker":"Unit Two Breacher","name":"Strike","target":"Aiko"} -->',
                },
                { is_user: true, mes: 'Drop flat behind the concrete half-wall!' },
                {
                    is_user: false,
                    mes: 'You drop flat behind the concrete half-wall as rounds chip the landing!',
                },
            ],
            { pcName: 'Aiko', nsfw: false, suppressBloodied, forgiving: true },
        );
        const aiko = state.party[0];
        for (const nsfwDebuff of NSFW_PARTY_DEBUFFS) {
            assert.ok(!aiko.statuses[nsfwDebuff], `Aiko must never receive ${nsfwDebuff} when nsfw is false`);
        }
        const msg4Events = events.get(4) ?? [];
        assert.equal(
            msg4Events.some((e) => /AROUSED|ON-THE-EDGE|SENSITIVE|STRIPPED|SHAMED|APHRODISIAC|HYPNOTIZED|EDGED/.test(e.text)),
            false,
            'Gunfight glancing hits never roll NSFW party debuffs when nsfw is false',
        );
        if (!suppressBloodied) {
            const promptOut = buildStatePrompt(state);
            assert.match(promptOut, /Unit Two Breacher \[COVER\] \d+\/\d+ \(unharmed\)/);
        }
    }
});

test('HUD renders Arena spot badges on enemy cards and party chips, and Cover prop picker switches cover objects in live onFix and staged modes', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };

    try {
        const chat = [
            {
                is_user: false,
                mes:
                    '<!-- RPG_EQUIP {"target":"Aiko","slot":"ranged","item":"Glock 19","atk":3} -->' +
                    '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Unit Two Pointman","pos":"far","spot":"upper doorway"},{"name":"Unit Two Breacher","pos":"cover","spot":"Steel stairwell door"}]} -->' +
                    '<!-- RPG_ENV {"objects":["Concrete half-wall","Wooden crate (destroyed)","Steel stairwell door"],"factors":["Dim amber light"]} -->',
            },
        ];
        let state = replayChat(chat, { pcName: 'Aiko' }).state;
        const sent = [];
        const applyHudFix = (fix) => {
            chat[chat.length - 1].extra ??= {};
            chat[chat.length - 1].extra.momentum_fixes ??= [];
            chat[chat.length - 1].extra.momentum_fixes.push(fix);
            state = replayChat(chat, { pcName: 'Aiko' }).state;
            redraw(true);
        };
        const redraw = (withFix = true) =>
            renderHud(state, {
                enabled: true,
                send: (text, auto) => sent.push({ text, auto }),
                collapsed: false,
                onToggle: () => {},
                writing: false,
                keyboard: true,
                onFix: withFix ? applyHudFix : null,
            });

        redraw(true);
        let hud = doc.getElementById('momentum-hud');

        // Enemy spot badges show "@ upper doorway" and "@ Steel stairwell door"
        const spotTexts = () =>
            doc
                .getElementById('momentum-hud')
                .findAll((n) => n.classList?.contains('momentum-spot-badge'))
                .map((n) => n.textContent);
        assert.ok(spotTexts().includes('@ upper doorway'));
        assert.ok(spotTexts().includes('@ Steel stairwell door'));

        // Cover prop picker lists intact cover objects and excludes destroyed ones ("Wooden crate (destroyed)")
        assert.ok(hud.querySelector('[data-momentum-key="cover-prop:Concrete half-wall"]'));
        assert.ok(hud.querySelector('[data-momentum-key="cover-prop:Steel stairwell door"]'));
        assert.equal(hud.querySelector('[data-momentum-key="cover-prop:Wooden crate (destroyed)"]'), null);

        // Live onFix mode: clicking a specific cover prop moves Aiko into COVER behind that exact prop in 0 turns and preserves draft text
        hud.querySelector('[data-momentum-key="cmd:SHOOT"]').click();
        doc.getElementById('momentum-hud').querySelector('.momentum-draft-input').value = 'Lean out and fire twice';
        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="cover-prop:Steel stairwell door"]').click();
        assert.equal(state.party[0].pos, 'cover');
        assert.equal(state.party[0].coverProp, 'Steel stairwell door');
        assert.equal(state.party[0].spot, 'behind Steel stairwell door');
        assert.equal(sent.length, 0);
        assert.equal(doc.getElementById('momentum-hud').querySelector('.momentum-draft-input').value, 'Lean out and fire twice');

        // Switching to Concrete half-wall in live onFix mode updates Aiko's coverProp & spot badge immediately
        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="cover-prop:Concrete half-wall"]').click();
        assert.equal(state.party[0].coverProp, 'Concrete half-wall');
        assert.equal(spotTexts().filter((t) => t === '@ Concrete half-wall').length, 1);

        // Staged mode (onFix = null): switching cover from Concrete half-wall -> Steel stairwell door prefixes [POS COVER @ Steel stairwell door]
        redraw(false);
        doc.getElementById('momentum-hud').querySelector('[data-momentum-key="cover-prop:Steel stairwell door"]').click();
        const shootSendBtn = doc.getElementById('momentum-hud').querySelector('.momentum-submit-btn');
        shootSendBtn.click();
        assert.equal(sent.length, 1);
        assert.match(sent[0].text, /^\[POS COVER @ Steel stairwell door\] \[Aiko SHOOT → Unit Two Pointman\]/);

        // Replaying that staged command shifts Aiko's coverProp to Steel stairwell door!
        chat.push({ is_user: true, mes: sent[0].text });
        state = replayChat(chat, { pcName: 'Aiko' }).state;
        assert.equal(state.party[0].pos, 'cover');
        assert.equal(state.party[0].coverProp, 'Steel stairwell door');
        assert.equal(state.party[0].spot, 'behind Steel stairwell door');
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});


test('Scene State badges on the story HUD: shown when the World Bar is hidden, clickable, and in Status ▾', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };
    try {
        const state = createState({ pcName: 'Rowan' });
        state.scene = { location: 'Ridge', time: '6:02 PM', zone: 'Dangerous', activity: 'Conversation' };
        const fixes = [];
        const opts = { enabled: true, collapsed: false, send: () => {}, onToggle: () => {}, onFix: (f) => fixes.push(f) };
        renderHud(state, { ...opts, worldBarShown: false });
        let hud = doc.getElementById('momentum-hud');
        // Close Status ▾ if an earlier test left it open, so the story strip shows.
        if (hud.querySelector('.momentum-status-card')) hud.querySelector('[data-momentum-key="details"]').click();
        hud = doc.getElementById('momentum-hud');
        const bar = hud.querySelector('.momentum-hud-scene-bar');
        assert.ok(bar, 'scene strip shows on the story HUD when the World Bar is hidden');
        assert.match(bar.textContent, /Ridge.*6:02 PM.*🟠 Dangerous.*💬 Conversation.*🔓 Free/);

        hud.querySelector('[data-momentum-key="scene:zone"]').click();
        hud.querySelector('[data-momentum-key="scene:activity"]').click();
        hud.querySelector('[data-momentum-key="scene:captive"]').click();
        assert.deepEqual(fixes, [
            { op: 'scene', zone: 'Safe' },
            { op: 'scene', activity: 'Resting' },
            { op: 'scene', captive: true },
        ]);

        // No duplicate strip when the World Bar already shows the badges.
        renderHud(state, { ...opts, worldBarShown: true });
        hud = doc.getElementById('momentum-hud');
        assert.equal(hud.querySelector('.momentum-hud-scene-bar'), null);

        // Writing a reply: badges are read-only.
        renderHud(state, { ...opts, worldBarShown: false, writing: true });
        hud = doc.getElementById('momentum-hud');
        assert.equal(hud.querySelector('.momentum-hud-scene-bar').querySelectorAll('button').length, 0);

        // Captive: summary flags it, and Status ▾ always offers the badges (even with no scene yet).
        const captive = createState({ pcName: 'Rowan' });
        captive.scene = { captive: true };
        renderHud(captive, { ...opts, worldBarShown: false });
        hud = doc.getElementById('momentum-hud');
        assert.match(hud.querySelector('.momentum-hud-summary').textContent, /🔒 CAPTIVE/);

        const fresh = createState({ pcName: 'Rowan' });
        renderHud(fresh, { ...opts, worldBarShown: false });
        hud = doc.getElementById('momentum-hud');
        assert.equal(hud.querySelector('.momentum-hud-scene-bar'), null, 'no empty strip before any scene is known');
        hud.querySelector('[data-momentum-key="details"]').click();
        hud = doc.getElementById('momentum-hud');
        const sceneRow = hud.querySelector('.momentum-status-scene');
        assert.ok(sceneRow, 'Status ▾ always offers the scene badges');
        assert.match(sceneRow.textContent, /⚪ Zone\?.*🧭 Exploring.*🔓 Free/);
        fixes.length = 0;
        hud.querySelector('[data-momentum-key="scene:zone"]').click();
        assert.deepEqual(fixes, [{ op: 'scene', zone: 'Dangerous' }]);
        hud.querySelector('[data-momentum-key="details"]').click();
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('FLEE/SURRENDER menu and YIELD command: player surrender ends combat cleanly without enemy attacks, stays enabled when Flee is blocked, and works in forgiving & freeform modes', () => {
    // 1. Accepted surrender via [Kou YIELD] ends combat immediately, ignores stray RPG_ATTACK, and supports RPG_SCENE captive
    const s = createState({ pcName: 'Kou', forgiving: true });
    applyMessage(s, { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Swordmaster"}]} -->' }, 0);
    applyMessage(s, { is_user: true, mes: '[Kou YIELD] Kou: I lower my weapon and raise both hands.' }, 1);
    assert.equal(s.combat.pending.action, 'YIELD');
    const yieldPrompt = buildStatePrompt(s);
    assert.match(yieldPrompt, /RPG_YIELD \{"verdict":"accepted"\}/);
    assert.match(yieldPrompt, /OMIT RPG_ATTACK completely/);

    applyMessage(
        s,
        {
            is_user: false,
            mes:
                'The Swordmaster sheathes his blade and nods coldly.' +
                '<!-- RPG_YIELD {"verdict":"accepted"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Swordmaster","name":"Stray Slash","target":"Kou"} -->' +
                '<!-- RPG_SCENE {"captive":true,"activity":"Conversation"} -->',
        },
        2,
    );
    assert.equal(s.combat, null, 'Accepted surrender ended combat immediately');
    assert.equal(s.aftermath?.outcome, 'surrender');
    assert.equal(s.party[0].hp, 20, 'Stray attack after accepted surrender did not trigger or deal damage');
    assert.equal(s.scene?.captive, true, 'Captive state applied on surrender');
    assert.match(buildStatePrompt(s), /BATTLE OVER — SURRENDER/);

    // 2. Forgiving mode: if the AI narrates the enemy sheathing their sword and forgets RPG_YIELD (and emits no RPG_ATTACK), combat still ends cleanly instead of hitting the PC!
    const fg = createState({ pcName: 'Kou', forgiving: true });
    applyMessage(fg, { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Knight"}]} -->' }, 0);
    applyMessage(fg, { is_user: true, mes: 'I drop my sword and surrender.' }, 1);
    assert.equal(fg.combat.pending.action, 'YIELD', 'Freeform "I drop my sword and surrender." resolves to YIELD');
    applyMessage(fg, { is_user: false, mes: 'The knight lowers his visor and slides his sword back into its scabbard.' }, 2);
    assert.equal(fg.combat, null, 'Forgiving tagless surrender without RPG_ATTACK ends combat cleanly');
    assert.equal(fg.aftermath?.outcome, 'surrender');
    assert.equal(fg.party[0].hp, 20);

    // 3. Refused surrender (e.g. mindless beast) continues combat into defense
    const ref = createState({ pcName: 'Kou', forgiving: true });
    applyMessage(ref, { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Feral Wolf","mindless":true}]} -->' }, 0);
    applyMessage(ref, { is_user: true, mes: '[Kou YIELD]' }, 1);
    applyMessage(
        ref,
        {
            is_user: false,
            mes:
                'The wolf snarls and lunges anyway!' +
                '<!-- RPG_YIELD {"verdict":"refused"} -->' +
                '<!-- RPG_ATTACK {"attacker":"Feral Wolf","name":"Lunge Bite","target":"Kou"} -->',
        },
        2,
    );
    assert.equal(ref.combat?.phase, 'defense', 'Refused surrender continues into defense phase');

    // 3b. Surrendering during a [TALK/ACT] turn also honors RPG_YIELD {"verdict":"accepted"} cleanly
    const talkYield = createState({ pcName: 'Kou', forgiving: true });
    applyMessage(talkYield, { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":[{"name":"Guard"}]} -->' }, 0);
    applyMessage(talkYield, { is_user: true, mes: '[TALK/ACT → Guard] Kou: Fine, I give up, take me in.' }, 1);
    applyMessage(
        talkYield,
        {
            is_user: false,
            mes: 'The guard lowers his baton. <!-- RPG_TALK {"actor":"Kou","target":"Guard","verdict":"minor"} --><!-- RPG_YIELD {"verdict":"accepted"} -->',
        },
        2,
    );
    assert.equal(talkYield.combat, null, 'Accepted RPG_YIELD during TALK/ACT ends combat immediately');
    assert.equal(talkYield.aftermath?.outcome, 'surrender');

    // 4. HUD FLEE/SURRENDER submenu keeps Surrender enabled even in a BOSS fight where Flee is disabled
    const { doc } = makeDom();
    globalThis.document = doc;
    globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
    globalThis.CSS = { escape: (x) => String(x) };
    try {
        const bossState = createState({ pcName: 'Kou' });
        applyMessage(bossState, { is_user: false, mes: '<!-- RPG_ENCOUNTER {"class":"BOSS","enemies":[{"name":"Warden"}]} -->' }, 0);
        let sent = null;
        const redraw = () =>
            renderHud(bossState, {
                enabled: true,
                collapsed: false,
                send: (txt, auto) => {
                    sent = { txt, auto };
                },
                onToggle: () => {},
            });
        redraw();
        let hud = doc.getElementById('momentum-hud');
        hud.querySelector('[data-momentum-key="cmd:FLEE"]').click();
        hud = doc.getElementById('momentum-hud');
        const bossFleeOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        assert.equal(bossFleeOpts[0].disabled, true, 'Flee disabled in BOSS fight');
        assert.equal(bossFleeOpts[1].disabled, false, 'Surrender stays enabled in BOSS fight');
        hud.querySelector('.momentum-draft-input').value = 'Hands up!';
        bossFleeOpts[1].click();
        assert.equal(sent.txt, '[Kou YIELD] Kou: Hands up!');
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Story HUD renders Encounter Spotted countdown banner, quick-draft actions, dismiss fix, and collapsed summary pill', () => {
    const { doc } = makeDom();
    globalThis.document = doc;
    globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
    globalThis.CSS = { escape: (x) => String(x) };

    try {
        const s = createState({ pcName: 'Aiko' });
        applyMessage(
            s,
            {
                is_user: false,
                mes: '<!-- RPG_SCENE {"location":"Sector 4","zone":"Dangerous","activity":"Exploring"} --><!-- RPG_GIVE {"item":"Glock 19","slot":"ranged","atk":3,"equip":true} --><!-- RPG_SPOT {"foes":"Unit Two Patrol","turns":3} -->',
            },
            0,
        );
        // Simulate post-message encounterAfter marking the story spot active
        s.encounter.pending.spotted = true;
        s.encounter.pending.turnsLeft = 3;

        let drafted = null;
        let fixed = null;
        renderHud(s, {
            enabled: true,
            collapsed: false,
            worldBarShown: true,
            send: (txt, auto) => {
                drafted = { txt, auto };
            },
            onFix: (fix) => {
                fixed = fix;
            },
            onToggle: () => {},
        });
        let hud = doc.getElementById('momentum-hud');
        const banner = hud.querySelector('.momentum-hud-spotted');
        assert.ok(banner, 'Encounter Spotted banner renders even when worldBarShown is true');
        assert.equal(
            banner.querySelector('.momentum-hud-spotted-title')?.textContent,
            'Unit Two Patrol',
        );

        // Equip weaker melee weapon alongside stronger Glock 19 -> Ambush draft picks Glock 19 (+3 > +2)
        applyMessage(
            s,
            { is_user: false, mes: '<!-- RPG_GIVE {"item":"Combat Knife","slot":"weapon","atk":2,"equip":true} -->' },
            1,
        );
        s.level = 2;
        s.party[0].level = 2;
        s.encounter.pending.spotted = true;
        s.encounter.pending.turnsLeft = 3;
        s.encounter.pending.cls = 'MINI-BOSS';
        s.encounter.pending.tier = 'veteran';
        renderHud(s, {
            enabled: true,
            collapsed: false,
            worldBarShown: true,
            send: (txt, auto) => {
                drafted = { txt, auto };
            },
            onFix: (fix) => {
                fixed = fix;
            },
            onToggle: () => {},
        });
        hud = doc.getElementById('momentum-hud');
        const tierBadges = hud.findAll((n) => n.classList?.contains('momentum-hud-spotted-tier')).map((n) => n.textContent);
        assert.deepEqual(tierBadges, ['MINI-BOSS', 'VETERAN +2 LV']);

        // Quick-draft buttons populate chat box with auto=false and name Aiko's stronger Glock 19
        hud.querySelector('[data-momentum-key="spot:ambush"]').click();
        assert.equal(drafted.auto, false);
        assert.match(drafted.txt, /ambush Unit Two Patrol with Glock 19 and open fire/i);

        hud.querySelector('[data-momentum-key="spot:sneak"]').click();
        assert.equal(drafted.auto, false);
        assert.match(drafted.txt, /sneak past Unit Two Patrol/i);

        hud.querySelector('[data-momentum-key="spot:wait"]').click();
        assert.equal(drafted.auto, false);
        assert.match(drafted.txt, /wait for Unit Two Patrol to move on/i);

        hud.querySelector('[data-momentum-key="spot:dismiss"]').click();
        assert.deepEqual(fixed, { op: 'evade' });

        // Final turn (1 turn until leaving) uses singular "1 turn" and .is-final highlight
        s.encounter.pending.turnsLeft = 1;
        renderHud(s, { enabled: true, collapsed: false, worldBarShown: true, send: () => {}, onToggle: () => {} });
        hud = doc.getElementById('momentum-hud');
        const finalBanner = hud.querySelector('.momentum-hud-spotted');
        assert.ok(finalBanner.classList.contains('is-final'));
        assert.equal(
            finalBanner.querySelector('.momentum-hud-spotted-title')?.textContent,
            'Unit Two Patrol',
        );

        assert.equal(finalBanner.dataset.turnsLeft, '1');
        // Leave the countdown to the World Bar, or show the collapsed HUD pill on its own.
        renderHud(s, { enabled: true, collapsed: true, worldBarShown: true, send: () => {}, onToggle: () => {} });
        assert.equal(hud.querySelector('.momentum-hud-spotted-pill'), null);
        renderHud(s, { enabled: true, collapsed: true, worldBarShown: false, send: () => {}, onToggle: () => {} });
        hud = doc.getElementById('momentum-hud');
        const pill = hud.querySelector('.momentum-hud-spotted-pill');
        assert.ok(pill, 'Collapsed HUD displays compact spotted pill');
        assert.equal(pill.textContent, '👁 Spotted · 1 turn left');
        assert.match(pill.title, /1 turn until leaving/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});


test('defense HUD shows the applied verdict, actor and reason for a repeat, retaining three turns', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (s) => s };
    try {
        const state = createState({ pcName: 'Aiko' });
        let i = 0;
        const send = (mes, is_user = false) => applyMessage(state, { mes, is_user }, i++);
        send('<!-- RPG_ENCOUNTER {"enemies":["Rifleman"]} -->');
        const incoming = '<!-- RPG_SKIP {} --><!-- RPG_ATTACK {"attacker":"Rifleman","target":"Aiko","name":"Rifle Burst"} -->';
        for (const move of ['I roll right.', 'I dodge left.', 'I dodge left.']) {
            send('[SKIP]', true);
            send(incoming);
            send(move, true);
            send('<!-- RPG_DEFEND {"target":"Aiko","move":"dodge","verdict":"clean"} -->');
        }
        send('[SKIP]', true);
        send(incoming);
        renderHud(state, { enabled: true, collapsed: false, send: () => {}, onToggle: () => {} });
        const history = doc.getElementById('momentum-hud').querySelector('.momentum-habits');
        assert.match(history.textContent, /dodge right \(R1 vs Rifleman, clean\)/);
        assert.match(history.textContent, /dodge left \(R2 vs Rifleman, clean\)/);
        assert.match(history.textContent, /dodge left \(R3 vs Rifleman, repeat clean → glancing\)/);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('offensive ITEM chips switch between foes, group aim and friendly recipients at zero Momentum', () => {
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
                        '<!-- RPG_GIVE {"item":"Small Bomb","qty":2} -->' +
                        '<!-- RPG_GIVE {"item":"Throwing Knife"} -->' +
                        '<!-- RPG_GIVE {"item":"Medkit","heal":4} -->' +
                        '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":["Bandit","Shaman"]} -->' +
                        '<!-- RPG_ENV {"objects":["Brazier"],"bystanders":["Mira"]} -->',
                },
            ],
            { pcName: 'Sol' },
        ).state;
        state.party[0].momentum = 0;
        state.party[1].hp = 12;

        const sent = [];
        renderHud(state, { enabled: true, collapsed: false, send: (txt, auto) => sent.push({ txt, auto }), onToggle() {} });
        const hud = () => doc.getElementById('momentum-hud');
        const key = name => hud().querySelector('[data-momentum-key="' + name + '"]');
        key('cmd:ITEM').click();
        assert.ok(key('itemto:Bandit').classList.contains('is-foe'));
        assert.ok(!key('itemto:Lyra'));
        assert.match(hud().textContent, /1 action · 1 item · 0 Momentum/);
        key('item:Throwing Knife').click();
        assert.ok(!key('itemto:All enemies'));
        key('itemto:Shaman').click();
        assert.equal(hud().querySelector('.momentum-submit-btn').querySelector('.momentum-opt-label').textContent, 'Use Throwing Knife → Shaman');
        key('item:Medkit').click();
        assert.ok(key('itemto:Lyra'));
        assert.ok(!key('itemto:Bandit'));
        key('item:Small Bomb').click();
        key('itemto:All enemies').click();
        hud().querySelector('.momentum-submit-btn').click();
        assert.deepEqual(sent, [{ txt: '[Sol ITEM → All enemies] Small Bomb', auto: true }]);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Hybrid ITEM shows both sides for a prop and sends the intended use with its target', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: s => s };
    try {
        const state = replayChat([{
            is_user: false,
            mes: '<!-- RPG_GIVE {"item":"Mirror","slot":"item"} -->' +
                '<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":["Scout"],"ambush":false} -->',
        }], { pcName: 'Sol', contextualCombat: true }).state;
        const sent = [];
        renderHud(state, { enabled: true, collapsed: false, send: txt => sent.push(txt), onToggle() {} });
        const hud = () => doc.getElementById('momentum-hud');
        const key = name => hud().querySelector('[data-momentum-key="' + name + '"]');
        key('cmd:ITEM').click();
        assert.ok(key('itemto:Scout').classList.contains('is-foe'));
        assert.ok(key('itemto:Sol').classList.contains('is-ally'));
        key('itemto:Scout').click();
        hud().querySelector('.momentum-draft-input').value = 'Reflect sunlight';
        hud().querySelector('.momentum-submit-btn').click();
        assert.deepEqual(sent, ['[Sol ITEM → Scout] Mirror | Reflect sunlight']);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

async function loadWorldUi() {
    const { registerHooks } = await import('node:module');
    const hooks = registerHooks({
        resolve(specifier, context, next) {
            if (!context.parentURL?.endsWith('/worldUi.js') || specifier !== '../../../../extensions.js') return next(specifier, context);
            const host = 'export const getContext = () => ({ POPUP_TYPE: {}, callGenericPopup: root => document.body.append(root) });';
            return { url: 'data:text/javascript,' + encodeURIComponent(host), shortCircuit: true };
        },
    });
    return import('../modules/worldUi.js').finally(() => hooks.deregister());
}

test('spotted badge counts down remaining turns, survives redraws, and restores the zone on expiry or evasion', async () => {
    const { renderWorldBar } = await loadWorldUi();
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: s => s };
    try {
        const gm = mes => ({ is_user: false, mes });
        const wait = { is_user: true, mes: 'I watch the patrol.' };
        const start = gm('<!-- RPG_SCENE {"zone":"Dangerous"} --><!-- RPG_SPOT {"foes":"Patrol","turns":3} -->');
        const chat = [start];
        const cache = {};
        const play = () => replayChat(chat, { pcName: 'Sol', cache }).state;
        const hud = () => doc.getElementById('momentum-hud');
        const zone = root => root.querySelector('[data-momentum-key="scene:zone"]');
        const fixes = [];
        const opts = { enabled: true, collapsed: false, onFix: f => fixes.push(f), send() {}, onToggle() {} };
        const world = state => {
            const spotted = activeSpottedEncounter(state, state.scene);
            renderWorldBar({ scene: state.scene }, { show: true, inCombat: Boolean(state.combat), spotted });
            return doc.getElementById('momentum-world');
        };
        const first = play();
        assert.equal(zone(world(first)).textContent, '👁 Random Enemy Spotted: 3 turns left');
        assert.equal(zone(world(first)).tagName, 'SPAN');
        assert.equal(zone(world({ ...first, encounter: {} })).textContent, '🟠 Dangerous');
        assert.equal(world({ ...first, combat: {} }), null);

        for (const remaining of ['3 turns left', '2 turns left', '1 turn left']) {
            const state = play();
            renderHud(state, opts);
            renderHud(state, opts);
            const badge = zone(hud());
            assert.equal(badge.textContent, '👁 Random Enemy Spotted: ' + remaining);
            assert.ok(badge.classList.contains('is-spotted'));
            assert.equal(badge.dataset.zone, 'danger');
            assert.match(badge.title, /Patrol/);
            assert.ok(badge.title.includes(remaining));
            if (remaining === '3 turns left') {
                badge.click();
                assert.deepEqual(fixes, [{ op: 'scene', zone: 'Safe' }]);
                hud().querySelector('[data-momentum-key="details"]').click();
                assert.equal(zone(hud()).textContent, badge.textContent);
                hud().querySelector('[data-momentum-key="details"]').click();
            }
            chat.push(wait, gm('The patrol keeps moving.'));
        }
        renderHud(play(), opts);
        assert.equal(zone(hud()).textContent, '🟠 Dangerous');
        chat.splice(1);
        renderHud(play(), opts);
        assert.match(zone(hud()).textContent, /3 turns left/);
        chat.push(wait, gm('<!-- RPG_EVADE {} -->'));
        renderHud(play(), opts);
        assert.equal(zone(hud()).textContent, '🟠 Dangerous');
        chat[2] = gm('<!-- RPG_ENCOUNTER {"class":"NORMAL BATTLE","enemies":["Patrol"]} -->');
        const engaged = play();
        assert.ok(engaged.combat);
        renderHud(engaged, opts);
        assert.doesNotMatch(hud().textContent, /Random Enemy Spotted/);
        assert.equal(activeSpottedEncounter(first, { zone: 'Safe' }), null);
        assert.equal(activeSpottedEncounter(first, { captive: true }), null);
        first.encounter.pending.spotted = false;
        assert.equal(activeSpottedEncounter(first), null);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('Codex groups, linked navigation and edits work across all three tabs', async () => {
    const { openCodex } = await loadWorldUi();
    const { doc, body } = makeDom();
    const oldDocument = globalThis.document;
    globalThis.document = doc;
    try {
        const edits = [];
        openCodex({
            npcs: [{ name: 'Ava', role: 'Pilot', tone: 'low' }],
            locations: [{ name: 'Port', people: ['Ava'], rules: 'No fire' }, { name: 'Dock', partOf: 'Port' }],
            news: [{ name: 'Arrival', type: 'Fact', origin: 'Port', event: 'Ava returns' }],
        }, { onCorrect: change => edits.push(change) && null });
        const pane = () => body.querySelector('.momentum-codex-pane');
        const headings = () => pane().querySelectorAll('summary').map(el => el.textContent);
        const click = label => body.querySelectorAll('button').find(el => el.textContent === label).click();
        assert.deepEqual(headings(), ['Identity', 'Voice & dialogue', 'Related activity & news']);
        click('Edit profile');
        assert.ok(headings().includes('Knowledge, beliefs & secrets'));
        const control = name => pane().findAll(el => el.getAttribute('aria-label') === name)[0];
        control('VOICE & TONE').value = 'dry';
        control('Lock VOICE & TONE').checked = true;
        click('Save profile');
        assert.deepEqual(edits[0].fields, { tone: 'dry' });
        assert.deepEqual(edits[0].locks, ['tone']);
        click('Cancel');
        click('Locations (2)');
        pane().querySelectorAll('.momentum-codex-links button')[0].click();
        assert.equal(pane().querySelector('.momentum-codex-title').textContent, 'Port');
        assert.ok(headings().includes('Rules & dangers'));
        pane().querySelectorAll('.momentum-codex-links button').find(el => el.textContent === 'Ava').click();
        assert.equal(pane().querySelector('.momentum-codex-title').textContent, 'Ava');
        click('Fact · Arrival');
        assert.match(pane().textContent, /Ava returns/);
    } finally {
        globalThis.document = oldDocument;
    }
});

test('First story choices, Codex access and item ambushes reflect what the HUD will actually do', t => {
    const { doc } = makeDom();
    globalThis.document = doc;
    globalThis.window = { innerWidth: 390, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
    globalThis.CSS = { escape: String };
    t.after(() => {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    });
    const { state } = replayChat([{ is_user: false,
        mes: '<!-- RPG_GIVE {"item":"Small Bomb","qty":2} --><!-- RPG_GIVE {"item":"Potion"} --><!-- RPG_SPOT {"foes":"Scout","turns":2} -->',
    }], { pcName: 'Sol' });
    const hints = {};
    const drafts = [];
    let opened = 0;
    const opts = { enabled: true, sendOnClick: false, hints, onDismissHint: key => { hints[key] = true; },
        send: (text, auto) => drafts.push({ text, auto }), onCodex: () => opened++,
        choices: { key: 'intro', list: ['Hide in the corner'] } };
    const hud = () => doc.getElementById('momentum-hud');
    const get = selector => hud().querySelectorAll(selector)[0] ?? null;
    renderHud(state, opts);
    assert.equal(get('.momentum-choice .momentum-action-kind').textContent, 'Draft');
    assert.match(get('.momentum-play-tip').textContent, /write your own/);
    get('.momentum-play-tip button').click();
    opts.sendOnClick = true;
    renderHud(state, opts);
    assert.equal(get('.momentum-play-tip'), null);
    assert.equal(get('.momentum-choice .momentum-action-kind').textContent, 'Send');
    assert.equal(hud().textContent.match(/turns left/g)?.length, 1);
    const picker = get('.momentum-item-ambush');
    assert.match(picker.textContent, /Small Bomb ×2/);
    assert.doesNotMatch(picker.textContent, /Potion/);
    picker.querySelectorAll('button')[0].click();
    assert.deepEqual(drafts, [{ text: 'From cover I throw my Small Bomb at Scout.', auto: false }]);
    assert.equal(state.inventory.find(it => it.name === 'Small Bomb').qty, 2);
    state.encounter.pending.label = '';
    renderHud(state, opts);
    get('.momentum-item-ambush button').click();
    assert.deepEqual(drafts[1], { text: 'From cover I throw my Small Bomb at all enemies.', auto: false });
    const toggle = () => hud().findAll(n => n.dataset.momentumKey === 'details')[0].click();
    if (!get('.momentum-open-codex')) toggle();
    get('.momentum-open-codex').click();
    assert.equal(opened, 1);
    toggle();
    renderHud(state, { ...opts, worldBarShown: true });
    assert.doesNotMatch(hud().textContent, /turns left/);
});

test('Codex 1-screen Merge into…, Merge duplicates summaries, Not same person, Make public, and background-off banner work seamlessly', async () => {
    const { openCodex } = await loadWorldUi();
    const { doc, body } = makeDom();
    const oldDocument = globalThis.document;
    globalThis.document = doc;
    try {
        const merges = [];
        const corrections = [];
        let updatesRun = 0;
        let trackingModalOpened = 0;
        const world = {
            npcs: [
                { id: 'n1', name: 'Tomas', role: 'Gate Guard', statusWhere: 'North Gate', firstSeen: 1 },
                { id: 'n2', name: 'Tomas Vale', role: 'Guard Captain', statusWhere: 'Citadel', firstSeen: 4 },
                { id: 'n3', name: 'Mara Vale', publicName: 'Sparrow', role: 'Courier', firstSeen: 2 },
            ],
            locations: [],
            news: [],
        };
        openCodex(world, {
            trackingEnabled: () => false,
            onTrackingOptions: async () => { trackingModalOpened++; return world; },
            onUpdateNow: async () => { updatesRun++; return world; },
            onMerge: async (pairs) => {
                merges.push(pairs);
                return {
                    ...world,
                    npcs: [
                        { id: 'n2', name: pairs[0].keep.name, role: 'Guard Captain', aliases: [pairs[0].drop.name] },
                        world.npcs[2],
                    ],
                };
            },
            onCorrect: async (fix) => {
                corrections.push(fix);
                if (fix.op === 'rename' && fix.from === 'Sparrow') {
                    return {
                        ...world,
                        npcs: [world.npcs[0], world.npcs[1], { id: 'n3', name: 'Mara Vale', role: 'Courier', aliases: ['Sparrow'] }],
                    };
                }
                if (fix.action === 'separate') {
                    return {
                        ...world,
                        npcs: [
                            { ...world.npcs[0], apart: ['n2'] },
                            { ...world.npcs[1], apart: ['n1'] },
                            world.npcs[2],
                        ],
                    };
                }
                return world;
            },
        });

        const pane = () => body.querySelector('.momentum-codex-pane');
        const reviewBox = () => body.querySelector('.momentum-codex-review');
        const findBtn = (root, text) => root.querySelectorAll('button').find((b) => b.textContent === text);

        // Background-off status banner & toolbar badge count
        const banner = body.querySelector('.momentum-codex-banner');
        assert.equal(banner.hidden, false);
        assert.match(banner.textContent, /Background AI updates are off/);
        findBtn(banner, 'Enable automatic or manual updates…').click();
        assert.equal(trackingModalOpened, 1);

        assert.ok(findBtn(body, '↻ Update now'));
        findBtn(body, '↻ Update now').click();
        await new Promise((r) => setImmediate(r));
        assert.equal(updatesRun, 1);

        // Selected NPC ("Mara Vale" is newest -> selected first) shows 1-click Make public button
        assert.equal(pane().querySelector('.momentum-codex-title').textContent, 'Mara Vale');
        assert.match(pane().textContent, /Known publicly as “Sparrow”/);
        findBtn(pane(), 'Make “Mara Vale” public').click();
        await new Promise((r) => setImmediate(r));
        assert.equal(corrections[0].op, 'rename');
        assert.equal(corrections[0].from, 'Sparrow');
        assert.equal(corrections[0].to, 'Mara Vale');

        // Merge duplicates (1) badge shows inline NPC summaries and humanized conflict labels
        const mergeToolbarBtn = findBtn(body, 'Merge duplicates (1)');
        assert.ok(mergeToolbarBtn, 'Merge duplicates toolbar button shows live pair count');
        mergeToolbarBtn.click();
        assert.match(reviewBox().textContent, /Gate Guard · at North Gate/);
        assert.match(reviewBox().textContent, /Guard Captain · at Citadel/);
        assert.ok(findBtn(reviewBox(), 'Not same person'));

        // Clicking Compare & merge… on conflicting pair opens 1-screen side-by-side Merge view with human labels
        findBtn(reviewBox(), 'Compare & merge…').click();
        assert.match(pane().textContent, /1\. WHO IS THE SAME PERSON\?/);
        assert.match(pane().textContent, /2\. WHICH PUBLIC NAME SHOULD STAY\?/);
        assert.match(pane().textContent, /LAST KNOWN WHEREABOUTS/);
        assert.doesNotMatch(pane().textContent, /statusWhere/);

        // Typing an existing NPC name in Rename offers a 1-click jump to Compare & merge
        findBtn(pane(), 'Cancel').click();
        findBtn(body, 'Tomas').click();
        findBtn(pane(), 'Rename').click();
        const renameInput = pane().findAll((n) => n.getAttribute('aria-label') === 'New name for Tomas')[0];
        renameInput.value = 'Tomas Vale';
        (renameInput.listeners.get('input') ?? []).forEach((fn) => fn());
        assert.ok(findBtn(pane(), 'Compare & merge with Tomas Vale →'));
        findBtn(pane(), 'Compare & merge with Tomas Vale →').click();
        findBtn(pane(), 'Merge into “Tomas Vale”').click();
        await new Promise((r) => setImmediate(r));
        assert.equal(merges.length, 1);
        assert.equal(merges[0][0].keep.name, 'Tomas Vale');
        assert.equal(merges[0][0].drop.name, 'Tomas');
    } finally {
        globalThis.document = oldDocument;
    }
});

test('HUD top bar shows Codex review badge when World Bar is hidden, quick tools in gear menu, and dismissible setup nudge', (t) => {
    const { doc } = makeDom();
    globalThis.document = doc;
    globalThis.window = { innerWidth: 1024, innerHeight: 800, addEventListener() {}, removeEventListener() {} };
    globalThis.CSS = { escape: String };
    t.after(() => {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    });
    const { state } = replayChat([], { pcName: 'Sol' });
    const hints = {};
    let codexClicks = 0;
    let setupClicks = 0;
    let controlClicks = 0;
    let guideClicks = 0;
    const baseOpts = {
        enabled: true,
        send: () => {},
        onCodex: () => codexClicks++,
        codexReviewCount: 2,
        setupWarning: 'Momentum RPG preset is not selected in Chat Completion.',
        onSetupCheck: () => setupClicks++,
        hints,
        onDismissHint: (k) => { hints[k] = true; },
        chat: {
            choices: {},
            defaults: {},
            onChoice: () => {},
            onSetupCheck: () => setupClicks++,
            onMasterControl: () => controlClicks++,
            onPlayerGuide: () => guideClicks++,
        },
    };
    const hud = () => doc.getElementById('momentum-hud');
    renderHud(state, baseOpts);

    // Top-bar Codex button with review badge
    const codexTop = hud().querySelector('.momentum-hud-codex');
    assert.ok(codexTop);
    assert.match(codexTop.textContent, /Codex \(2\)/);
    codexTop.click();
    assert.equal(codexClicks, 1);

    // Dismissible setup nudge on idle HUD
    const nudge = hud().querySelector('.momentum-setup-nudge');
    assert.ok(nudge);
    assert.match(nudge.textContent, /Momentum RPG preset is not selected/);
    hud().querySelector('.momentum-setup-nudge-open').click();
    assert.equal(setupClicks, 1);
    hud().querySelector('.momentum-setup-nudge-dismiss').click();
    assert.equal(hints['setup-nudge'], true);
    renderHud(state, baseOpts);
    assert.equal(hud().querySelector('.momentum-setup-nudge'), null);

    // Gear panel quick tools
    if (!hud().querySelector('.momentum-chat-panel')) hud().querySelector('.momentum-hud-chat').click();
    const panelButtons = hud().querySelector('.momentum-chat-panel').querySelectorAll('button');
    panelButtons.find((b) => b.textContent === 'Setup Check').click();
    panelButtons.find((b) => b.textContent === 'Master Control').click();
    panelButtons.find((b) => b.textContent === 'How to Play').click();
    assert.equal(setupClicks, 2);
    assert.equal(controlClicks, 1);
    assert.equal(guideClicks, 1);
    hud().querySelector('.momentum-hud-chat').click();

    // When World Bar is already shown, top-bar Codex button yields space to World Bar's Codex button
    renderHud(state, { ...baseOpts, worldBarShown: true });
    assert.equal(hud().querySelector('.momentum-hud-codex'), null);
});


test('a fast first press can drag, and docking mid-drag discards the active pointer', () => {
    const { doc, win } = makeDom();
    globalThis.document = doc;
    globalThis.window = win;
    try {
        const state = createState({ pcName: 'Sol' });
        const draw = floating => renderHud(state, { enabled: true, floating, windowRect: { x: 20, y: 50, w: 440 } });
        draw(true);
        const hud = doc.getElementById('momentum-hud');
        Object.assign(hud, { offsetLeft: 20, offsetTop: 50, offsetWidth: 440, setPointerCapture() {} });
        const pointer = (type, timeStamp) => {
            for (const handler of hud.listeners.get(type)) handler({
                currentTarget: hud, target: { closest: selector => selector === '.momentum-hud-top' },
                pointerId: 1, button: 0, clientX: timeStamp, clientY: 60, timeStamp, preventDefault() {},
            });
        };
        pointer('pointerdown', 100);
        assert.ok(hud.classList.contains('is-dragging'));
        pointer('pointermove', 120);
        assert.equal(hud.style.left, '40px');
        draw(false);
        pointer('pointermove', 150);
        assert.equal(hud.style.left, '');
        draw(true);
        pointer('pointerdown', 200);
        assert.ok(hud.classList.contains('is-dragging'));
        pointer('pointerup', 210);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
    }
});
