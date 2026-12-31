import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createState,
    applyMessage,
    replayChat,
    snapshotState,
    currentActor,
    activeEnemies,
    previewOutcome,
    makeRng,
    getLv,
    getMemberLv,
    memberAtkBonus,
    memberDefBonus,
    equippedItems,
    parseFixCommand,
} from '../modules/engine/core.js';
import * as M from '../modules/engine/momentum.js';
import * as R from '../modules/engine/rules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';
import { renderHud, removeHud } from '../modules/engineHud.js';

const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

function makeFakeDom() {
    class FakeEl {
        constructor(tagName) {
            this.tagName = tagName.toUpperCase();
            this.id = '';
            this.className = '';
            this.dataset = {};
            this.style = {};
            this.attrs = {};
            this.children = [];
            this.parentElement = null;
            this.listeners = new Map();
            this._text = '';
            this.disabled = false;
            this.value = '';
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
        getAttribute(k) {
            return this.attrs[k] ?? null;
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
            this.children.forEach((c) => {
                c.parentElement = null;
            });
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
        querySelector(sel) {
            if (sel.startsWith('#')) return this.findAll((n) => n.id === sel.slice(1))[0] ?? null;
            if (sel.startsWith('.')) return this.findAll((n) => n.classList?.contains(sel.slice(1)))[0] ?? null;
            const m = sel.match(/^\[data-momentum-key="(.+)"\]$/);
            if (m) return this.findAll((n) => n.dataset?.momentumKey === m[1])[0] ?? null;
            return null;
        }
        querySelectorAll(sel) {
            const parts = sel.trim().split(/\s+/);
            const matchToken = (node, tok) => {
                if (tok.startsWith('#')) return node.id === tok.slice(1);
                if (tok.startsWith('.')) return node.classList?.contains(tok.slice(1));
                const attr = tok.match(/^\[data-momentum-key="(.+)"\]$/);
                if (attr) return node.dataset?.momentumKey === attr[1];
                return node.tagName === tok.toUpperCase();
            };
            const matchChain = (node, idx) => {
                if (!matchToken(node, parts[idx])) return false;
                if (idx === 0) return true;
                let cur = node.parentElement;
                while (cur) {
                    if (matchChain(cur, idx - 1)) return true;
                    cur = cur.parentElement;
                }
                return false;
            };
            return this.findAll((n) => matchChain(n, parts.length - 1));
        }
    }
    const body = new FakeEl('body');
    const host = new FakeEl('div');
    host.id = 'form_sheld';
    body.append(host);
    const doc = {
        body,
        activeElement: null,
        createElement: (t) => new FakeEl(t),
        getElementById: (id) => body.findAll((n) => n.id === id)[0] ?? null,
        querySelector: (sel) => body.querySelector(sel),
        querySelectorAll: (sel) => body.querySelectorAll(sel),
    };
    const win = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener() {},
        removeEventListener() {},
        matchMedia: () => ({ matches: true }),
    };
    return { doc, win };
}

function assertDeepInvariants(state, label = '') {
    assert.ok(Number.isInteger(state.level) && state.level >= 1, `${label}: bad state.level ${state.level}`);
    assert.ok(
        Number.isFinite(state.xp) && state.xp >= 0 && state.xp < 40 * state.level,
        `${label}: bad state.xp ${state.xp} for LV ${state.level}`,
    );
    assert.ok(Number.isFinite(state.gold) && state.gold >= 0, `${label}: bad gold ${state.gold}`);
    assert.ok(state.party.length >= 1 && state.party.length <= 1 + R.MAX_COMPANIONS, `${label}: bad party size`);
    assert.equal(state.party[0].pc, true, `${label}: party[0] must be PC`);
    assert.equal(state.party[0].level, state.level, `${label}: PC level out of sync with state.level`);
    assert.equal(state.party[0].xp, state.xp, `${label}: PC xp out of sync with state.xp`);

    const partyNames = new Set();
    for (const m of state.party) {
        const key = m.name.toLowerCase();
        assert.ok(!partyNames.has(key), `${label}: duplicate party member ${m.name}`);
        partyNames.add(key);
        assert.ok(Number.isInteger(m.level) && m.level >= 1, `${label}: bad member level on ${m.name}`);
        assert.ok(Number.isFinite(m.xp) && m.xp >= 0 && m.xp < 40 * m.level, `${label}: bad member xp on ${m.name}`);
        assert.ok(Number.isFinite(m.maxHp) && m.maxHp >= 1, `${label}: bad maxHp on ${m.name}`);
        assert.ok(Number.isFinite(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${label}: bad hp ${m.hp}/${m.maxHp} on ${m.name}`);
        assert.ok(
            Number.isFinite(m.lvBonus) && m.lvBonus >= 0 && m.lvBonus < m.maxHp,
            `${label}: bad lvBonus ${m.lvBonus} vs maxHp ${m.maxHp} on ${m.name}`,
        );
        assert.ok(Number.isFinite(m.momentum) && m.momentum >= 0 && m.momentum <= 100, `${label}: bad momentum on ${m.name}`);
        assert.ok(memberDefBonus(m) <= R.MAX_TOTAL_DEF, `${label}: DEF cap exceeded on ${m.name}`);
        for (const slot of R.EQUIP_SLOTS) {
            const g = m.equipment?.[slot];
            if (g) {
                assert.equal(g.slot, slot, `${label}: mismatched slot on ${m.name}`);
                assert.ok(g.name && Number.isFinite(g.atk) && Number.isFinite(g.def), `${label}: malformed gear on ${m.name}`);
            }
        }
    }

    // No current party member may remain listed as a hostile nemesis
    for (const nem of state.nemeses ?? []) {
        assert.ok(!partyNames.has(nem.name.toLowerCase()), `${label}: party member ${nem.name} leaked into state.nemeses`);
    }

    for (const item of state.inventory) {
        assert.ok(item.name && Number.isInteger(item.qty) && item.qty >= 1 && item.qty <= 999, `${label}: bad inv item ${item.name}`);
    }

    if (state.combat) {
        const active = activeEnemies(state);
        assert.ok(active.length > 0, `${label}: combat active with 0 active enemies`);
        assert.ok(state.party.some((m) => !m.downed), `${label}: combat active with wiped party`);
        if (state.combat.phase === 'player') {
            assert.ok(currentActor(state) !== null, `${label}: player phase without currentActor`);
        }
        for (const e of state.combat.enemies) {
            assert.ok(Number.isInteger(e.level) && e.level >= 1, `${label}: bad enemy level on ${e.name}`);
            assert.ok(Number.isFinite(e.hp) && e.hp >= 0 && e.hp <= e.maxHp, `${label}: bad enemy hp ${e.hp}/${e.maxHp}`);
        }
    }

    const prompt = buildStatePrompt(state);
    assert.doesNotMatch(prompt, /\bNaN\b|\bundefined\b/, `${label}: NaN/undefined in state prompt`);
}

test('Edge-case regression: out-of-order gear/clothing before JOIN, anti-downgrade level memory, and solo-foe defection cleanup', () => {
    const s = createState({ pcName: 'Sol', forgiving: true });

    // 1. Out-of-order CLOTHING + EQUIP + GIVE(equip) appearing BEFORE RPG_JOIN in the same AI reply
    applyMessage(
        s,
        {
            is_user: false,
            mes:
                'Garrick straps on his kit and joins you.\n' +
                tag('CLOTHING', { target: 'Garrick', outfit: 'Scarred mercenary brigandine' }) +
                tag('EQUIP', { target: 'Garrick', item: 'Veteran Halberd', slot: 'weapon', atk: 7 }) +
                tag('GIVE', { item: 'Iron Ward Ring', slot: 'accessory', resist: ['BLEEDING'], equip: 'Garrick' }) +
                tag('JOIN', { name: 'Garrick', level: 5 }),
        },
        0,
    );
    const garrick = s.party.find((m) => m.name === 'Garrick');
    assert.ok(garrick, 'Garrick joined');
    assert.equal(garrick.level, 5);
    assert.equal(garrick.clothing, 'Scarred mercenary brigandine', 'Out-of-order CLOTHING applied after JOIN');
    assert.equal(garrick.equipment.weapon?.name, 'Veteran Halberd', 'Out-of-order EQUIP applied after JOIN');
    assert.equal(garrick.equipment.weapon?.atk, 7, 'LV 5 companion weapon allowed LV 5 maxAtk scaling (6 + 2 = 8)');
    assert.equal(garrick.equipment.accessory?.name, 'Iron Ward Ring', 'Out-of-order GIVE+equip applied after JOIN');

    // 2. Garrick earns XP and levels up to LV 6 (threshold 40*5 = 200 XP), leaves, and later rejoins with a stale lower AI tag ("level": 3) -> stays LV 6 with saved XP!
    garrick.xp = 165;
    applyMessage(s, { is_user: false, mes: tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Wyvern', level: 5 }] }) }, 1);
    s.combat.enemies[0].hp = 1;
    applyMessage(s, { is_user: true, mes: '[FIGHT → Wyvern] Strike' }, 2);
    applyMessage(s, { is_user: false, mes: tag('FIGHT', { actor: 'Sol', target: 'Wyvern', verdict: 'critical' }) }, 3);
    assert.equal(garrick.level, 6, 'Garrick leveled from LV 5 to LV 6');
    const savedXp = garrick.xp;
    assert.ok(savedXp > 0);

    applyMessage(s, { is_user: false, mes: tag('LEAVE', { name: 'Garrick' }) }, 4);
    applyMessage(s, { is_user: false, mes: tag('JOIN', { name: 'Garrick', level: 3 }) }, 5);
    const rejoined = s.party.find((m) => m.name === 'Garrick');
    assert.equal(rejoined.level, 6, 'Stale lower AI level tag did not downgrade LV 6 Garrick');
    assert.equal(rejoined.xp, savedXp, 'Saved XP preserved on rejoin');

    // 3. Solo enemy yields in Fight 1 (recorded as Nemesis), then defects mid-fight in Fight 2: removed from nemeses and gets 0 self-defeat XP
    applyMessage(s, { is_user: false, mes: tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Kira the Blade', level: 6 }] }) }, 6);
    s.combat.enemies[0].hp = 1;
    applyMessage(s, { is_user: true, mes: '[DEMAND SURRENDER → Kira the Blade]' }, 7);
    applyMessage(s, { is_user: false, mes: tag('SURRENDER', { enemy: 'Kira the Blade', verdict: 'yields' }) }, 8);
    assert.ok(s.nemeses?.some((n) => n.name === 'Kira the Blade'), 'Kira recorded as nemesis after yielding');

    // Rematch where AI forgets "level" (or writes lower level 2) -> Kira keeps LV 6, then defects via TALK!
    applyMessage(s, { is_user: false, mes: tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Kira the Blade', level: 2 }] }) }, 9);
    assert.equal(s.combat.enemies[0].level, 6, 'Recurring rival Kira did not downgrade below remembered LV 6');
    applyMessage(s, { is_user: true, mes: '[TALK → Kira the Blade] Join our company!' }, 10);
    applyMessage(s, { is_user: false, mes: 'Kira sheathes her sword and joins you!\n' + tag('JOIN', { name: 'Kira the Blade' }) }, 11);

    assert.equal(s.combat, null, 'Solo enemy defecting ended battle cleanly');
    const kira = s.party.find((m) => m.name === 'Kira the Blade');
    assert.ok(kira, 'Kira is now in the party');
    assert.equal(kira.level, 6);
    assert.equal(kira.xp, 0, 'Defecting foe did not earn XP for defeating herself');
    assert.ok(!s.nemeses?.some((n) => n.name === 'Kira the Blade'), 'Recruited ally purged from state.nemeses');
    assertDeepInvariants(s, 'edge-regression-end');
});

test('5,400-message multi-campaign RPG & HUD stress test across diverse recruits, levels, gear, TALK, Forgiving mode, NSFW mode, and 4-chapter carry-over', () => {
    const { doc, win } = makeFakeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (x) => x };

    const COMPANION_POOL = [
        { name: 'Pip', spec: { tier: 'rookie' }, gear: { item: 'Squire Buckler', slot: 'armor', def: 1 } },
        { name: 'Lyra', spec: { tier: 'seasoned' }, gear: { item: 'Frostbow', slot: 'weapon', inflict: 'CHILLED' } },
        { name: 'Garrick', spec: { level: 4 }, gear: { item: 'Mercenary Greatsword', slot: 'weapon', tier: 'uncommon' } },
        { name: 'Sir Valeria', spec: { tier: 'captain' }, gear: { item: 'Aegis Plate', slot: 'armor', tier: 'rare', resist: ['BLEEDING', 'SUNDERED'] } },
        { name: 'Master Orin', spec: { tier: 'elite' }, gear: { item: 'Storm Staff', slot: 'weapon', tier: 'rare', inflict: 'STUNNED' } },
        { name: 'Archmage Solon', spec: { level: 99 }, gear: { item: 'Dragonfire Talisman', slot: 'accessory', tier: 'epic', atk: 3, resist: ['BURNING', 'SILENCED'] } },
        { name: 'Toma', spec: { level: 1 }, gear: { item: 'Rusty Shiv', slot: 'weapon', tier: 'common' } },
    ];

    const ENEMY_ARCHETYPES = [
        { name: 'Alley Cutthroat', levelSpec: 'rookie', size: 'weak' },
        { name: 'Sewer Rat Swarm', levelSpec: null, size: 'horde', cleave: true },
        { name: 'Ironclad Sentinel', levelSpec: 'veteran', size: 'strong', guarded: true },
        { name: 'Royal Inquisitor Vane', levelSpec: 6, size: 'normal' },
        { name: 'Crimson Wyvern', levelSpec: 'elite', size: 'strong', cleave: true },
        { name: 'Dread Warlord Malakor', levelSpec: 'legendary', size: 'strong', guarded: true, cleave: true },
        { name: 'Velvet Siren', levelSpec: '+2', size: 'normal' },
        { name: 'Shadow Assassin Kael', levelSpec: '+4', size: 'normal' },
    ];

    const CONSUMABLES = [
        { item: 'Field Bandage', heal: 12, cure: false },
        { item: 'Purifying Tonic', heal: 6, cure: true },
        { item: 'Vanguard Draught', heal: 0, status: 'EMPOWERED' },
        { item: 'Aegis Elixir', heal: 8, status: 'SHIELDED' },
        { item: 'Smelling Salts', heal: 4, cure: true },
    ];

    const LOOT_GEAR = [
        { item: 'Serrated Sabre', slot: 'weapon', tier: 'uncommon', inflict: 'BLEEDING' },
        { item: 'Flamebrand Katana', slot: 'weapon', tier: 'rare', inflict: 'BURNING' },
        { item: 'Tempered Brigandine', slot: 'armor', tier: 'uncommon', def: 3 },
        { item: 'Dragonscale Cuirass', slot: 'armor', tier: 'epic', def: 5, resist: ['BURNING'] },
        { item: 'Clarity Ribbon', slot: 'accessory', tier: 'rare', resist: ['RATTLED', 'HYPNOTIZED', 'EXHAUSTED'] },
        { item: 'Chastity Ward Brooch', slot: 'accessory', tier: 'rare', resist: ['AROUSED', 'STRIPPED'] },
        { item: 'Berserker Fang', slot: 'accessory', tier: 'uncommon', atk: 2 },
    ];

    const CAMPAIGNS = [
        { label: 'Standard Tactical 4-Chapter Campaign', seed: 10101, forgiving: false, nsfw: false, ambushes: true, enemyTraits: true, chapters: 4, stepsPerChapter: 350 },
        { label: 'Forgiving Cheap-Model Campaign', seed: 20202, forgiving: true, nsfw: false, ambushes: true, enemyTraits: true, chapters: 2, stepsPerChapter: 350 },
        { label: 'NSFW / DoL Living-World Campaign', seed: 30303, forgiving: true, nsfw: true, ambushes: true, enemyTraits: false, chapters: 2, stepsPerChapter: 300 },
    ];

    let totalMessages = 0;
    let hudChecks = 0;
    let midBattleRecruits = 0;
    let underdogWins = 0;

    try {
        for (const cfg of CAMPAIGNS) {
            const rng = makeRng(cfg.seed);
            const pick = (arr) => arr[Math.floor(rng() * arr.length)];
            let carry = null;

            for (let chapter = 0; chapter < cfg.chapters; chapter++) {
                const encRules = resolveEncounterRules(
                    { mode: chapter % 2 === 0 ? 'normal' : 'anywhere' },
                    { enabled: cfg.nsfw, female: 65, off: [], mine: 'Mercenary ambush x2' },
                );
                const opts = {
                    pcName: 'Rowan',
                    baseMaxHp: 20,
                    currency: 'Crowns',
                    noGameOver: chapter > 0 || cfg.nsfw,
                    nsfw: cfg.nsfw,
                    forgiving: cfg.forgiving,
                    ambushes: cfg.ambushes,
                    enemyTraits: cfg.enemyTraits,
                    encounters: encRules,
                    ...(carry ? { carry } : {}),
                };
                const cache = {};
                const tagCache = new WeakMap();
                const chat = [];

                for (let step = 0; step < cfg.stepsPerChapter; step++) {
                    const { state: s } = replayChat(chat, { ...opts, cache, tagCache });
                    assertDeepInvariants(s, `${cfg.label} ch=${chapter} step=${step}`);

                    if (s.gameOver) {
                        // Exercise /momentum revive mid-campaign when noGameOver is false!
                        chat.push({
                            is_user: false,
                            mes: 'Revived!',
                            extra: { momentum_fixes: [parseFixCommand('revive'), parseFixCommand('hp Rowan 20')] },
                        });
                        totalMessages += 1;
                        continue;
                    }

                    // Periodically test HUD DOM rendering & clickable multi-enemy card targeting
                    if (step % 15 === 0) {
                        hudChecks++;
                        for (const skin of ['slate', 'classic', 'duskfall']) {
                            renderHud(s, {
                                enabled: true,
                                collapsed: false,
                                skin,
                                send: () => {},
                                onToggle: () => {},
                                onFix: () => {},
                            });
                            const hud = doc.getElementById('momentum-hud');
                            assert.ok(hud, 'HUD rendered');
                            assert.doesNotMatch(hud.textContent, /\bNaN\b|\bundefined\b/);
                            if (s.combat?.phase === 'player' && activeEnemies(s).length > 1) {
                                const foes = activeEnemies(s);
                                const secondBtn = hud.querySelector(`[data-momentum-key="target:${foes[1].name}"]`);
                                assert.ok(secondBtn, 'Second enemy clickable target button exists');
                                secondBtn.click();
                                const cards = hud.findAll((n) => n.classList?.contains('momentum-enemy-active'));
                                assert.ok(cards[1].classList.contains('is-targeted'), 'Clicking second enemy highlighted its card');
                            }
                        }
                    }

                    if (!s.combat) {
                        // If previous battle owed an item drop, fulfill it cleanly
                        const tags = [];
                        if (s.aftermath?.drop) {
                            const drop = rng() < 0.5 ? pick(LOOT_GEAR) : pick(CONSUMABLES);
                            tags.push(tag('GIVE', { ...drop, ...(drop.slot && rng() < 0.5 ? { equip: pick(s.party).name } : {}) }));
                        }
                        if (s.aftermath?.xp) {
                            const enemyCount = s.aftermath.recap
                                ? s.aftermath.recap.defeated.length +
                                  s.aftermath.recap.killed.length +
                                  s.aftermath.recap.yielded.length +
                                  (s.aftermath.recap.fled?.length ?? 0)
                                : 1;
                            if (s.aftermath.xp > M.awards[s.aftermath.cls ?? 'NORMAL BATTLE'] * Math.max(1, enemyCount)) {
                                underdogWins++;
                            }
                        }

                        chat.push({ is_user: true, mes: `Explore turn ${step}`, send_date: `c${chapter}-${step}` });

                        if (rng() < 0.12) {
                            tags.push(
                                tag('SCENE', {
                                    location: pick(['Ironhaven Tavern', 'Ashwood Trail', 'Sunken Ruins', 'Citadel Gate']),
                                    time: pick(['Dawn', 'Noon', 'Dusk', 'Midnight']),
                                    weather: pick(['Clear', 'Rain', 'Fog', 'Ashfall']),
                                    zone: rng() < 0.35 ? 'Safe' : 'Dangerous',
                                }),
                            );
                        }
                        if (rng() < 0.1 && s.party.some((m) => m.hp < m.maxHp || m.wounded)) {
                            tags.push(tag('REST', {}));
                        }
                        if (rng() < 0.18) {
                            const c = pick(CONSUMABLES);
                            tags.push(tag('GIVE', { ...c, qty: 1 + Math.floor(rng() * 2) }));
                        }
                        if (rng() < 0.15) {
                            const g = pick(LOOT_GEAR);
                            const target = pick(s.party).name;
                            tags.push(rng() < 0.5 ? tag('GIVE', { ...g, equip: target }) : tag('EQUIP', { ...g, target }));
                        }
                        if (rng() < 0.06 && s.party.length > 1) {
                            const donor = pick(s.party);
                            const worn = equippedItems(donor);
                            if (worn.length) {
                                const recipient = pick(s.party);
                                tags.push(tag('EQUIP', { item: worn[0].name, target: recipient.name }));
                            }
                        }
                        if (rng() < 0.1) {
                            tags.push(tag('GOLD', { amount: rng() < 0.75 ? 20 : -8 }));
                        }

                        // Recruit archetype-appropriate companions (sometimes with out-of-order CLOTHING/EQUIP before JOIN!)
                        if (rng() < 0.14 && s.party.length <= R.MAX_COMPANIONS) {
                            const cand = pick(COMPANION_POOL);
                            if (!s.party.some((m) => m.name === cand.name)) {
                                const outOfOrder = rng() < 0.5;
                                const clothTag = tag('CLOTHING', { target: cand.name, outfit: 'Travel-worn cloak and harness' });
                                const gearTag = tag('EQUIP', { ...cand.gear, target: cand.name });
                                const joinTag = tag('JOIN', { name: cand.name, ...cand.spec });
                                if (outOfOrder) tags.push(clothTag, gearTag, joinTag);
                                else tags.push(joinTag, clothTag, gearTag);
                            }
                        } else if (rng() < 0.06 && s.party.length > 1) {
                            const leaver = pick(s.party.slice(1));
                            tags.push(tag('LEAVE', { name: leaver.name }));
                        }

                        // Open a story or random fight with varied enemy counts, classes, traits, and levels
                        if (rng() < 0.42) {
                            const cls = pick(R.BATTLE_CLASSES);
                            const count = cls === 'BOSS' || cls === 'CLIMAX BATTLE' ? (rng() < 0.5 ? 1 : 2) : 1 + Math.floor(rng() * 3);
                            const used = new Set();
                            const foes = [];
                            for (let k = 0; k < count; k++) {
                                const arch = pick(ENEMY_ARCHETYPES);
                                const name = used.has(arch.name) ? `${arch.name} ${k + 1}` : arch.name;
                                used.add(name);
                                foes.push({
                                    name,
                                    size: arch.size,
                                    ...(arch.guarded ? { guarded: true } : {}),
                                    ...(arch.cleave ? { cleave: true } : {}),
                                    ...(arch.levelSpec !== null ? { level: arch.levelSpec } : {}),
                                });
                            }
                            const bystanders = rng() < 0.35 ? [pick(['Mira', 'Sera', 'Bram'])] : [];
                            tags.push(
                                tag('ENCOUNTER', {
                                    class: cls,
                                    enemies: foes,
                                    ...(rng() < 0.2 ? { ambush: true } : {}),
                                    ...(cls === 'CLIMAX BATTLE' ? { surrender: false } : {}),
                                }),
                                tag('ENV', {
                                    objects: ['Crates', 'Brazier'],
                                    bystanders,
                                    factors: ['Narrow bridge'],
                                }),
                            );
                        }

                        const fixes =
                            rng() < 0.04
                                ? [parseFixCommand(`lv ${pick(s.party).name} ${Math.max(1, s.level + (rng() < 0.7 ? 1 : 0))}`)].filter(Boolean)
                                : undefined;
                        chat.push({
                            is_user: false,
                            mes: `Story beat ${step}.\n${tags.join('\n')}`,
                            ...(fixes ? { extra: { momentum_fixes: fixes } } : {}),
                        });
                        totalMessages += 2;
                    } else {
                        const c = s.combat;
                        if (c.phase === 'player') {
                            const actor = currentActor(s);
                            const actorLv = getMemberLv(actor, s);
                            const foes = activeEnemies(s);
                            const target = pick(foes);
                            const consumables = s.inventory.filter((i) => !i.slot);
                            const hurtAlly = s.party.find((m) => m.downed || m.hp * 2 <= m.maxHp);
                            const affordableTiers = !actor.statuses?.SILENCED
                                ? M.tiers.filter((t) => M.affordable(actor, actorLv, t))
                                : [];

                            let cmd;
                            let kind;
                            const roll = rng();

                            if (hurtAlly && consumables.length && roll < 0.22) {
                                const it = consumables.find((i) => i.heal > 0 || i.cure) ?? consumables[0];
                                cmd = `[ITEM → ${hurtAlly.name}] ${it.name}`;
                                kind = 'ITEM';
                            } else if (
                                c.env?.bystanders?.length &&
                                s.party.length <= R.MAX_COMPANIONS &&
                                !s.party.some((m) => m.name === c.env.bystanders[0]) &&
                                roll < 0.14
                            ) {
                                const recruitName = c.env.bystanders[0];
                                cmd = rng() < 0.65 ? `[TALK → ${recruitName}] Fight alongside us!` : `"Come join our party, ${recruitName}!"`;
                                kind = 'RECRUIT_TALK';
                            } else if (!c.locked && M.canDemand(target) && !actor.statuses?.SHAMED && roll < 0.2) {
                                cmd = `[DEMAND SURRENDER → ${target.name}] Yield now!`;
                                kind = 'SURRENDER';
                            } else if (affordableTiers.length && roll < 0.62) {
                                const tier = affordableTiers[affordableTiers.length - 1]; // favor highest unlocked tier (including Ultimate on LV 3+ companions!)
                                const skillMode = rng();
                                if (hurtAlly && skillMode < 0.25) {
                                    const skTarget = tier.party && s.party.length > 1 && rng() < 0.5 ? 'Party' : hurtAlly.name;
                                    cmd = `[SKILL ${tier.name} → ${skTarget}] Rallying Light`;
                                    kind = 'SKILL_HEAL';
                                } else if (skillMode < 0.38) {
                                    cmd = `[SKILL ${tier.name} → ${actor.name}] Battle Focus`;
                                    kind = 'SKILL_BUFF';
                                } else if (skillMode < 0.52) {
                                    cmd = `[SKILL ${tier.name} → ${target.name}] Frost Shackle`;
                                    kind = 'SKILL_STATUS';
                                } else {
                                    const skTarget = foes.length > 1 && rng() < 0.4 ? 'All enemies' : target.name;
                                    cmd = `[SKILL ${tier.name} → ${skTarget}] Driving Cleave`;
                                    kind = 'SKILL_DMG';
                                }
                            } else if (roll < 0.7) {
                                cmd = `[DEFEND] Brace behind cover`;
                                kind = 'DEFEND';
                            } else if (M.canFlee(c) && roll < 0.73) {
                                cmd = `[FLEE]`;
                                kind = 'FLEE';
                            } else {
                                cmd = `[FIGHT → ${target.name}] Heavy strike`;
                                kind = 'FIGHT';
                            }

                            chat.push({ is_user: true, mes: cmd });
                            const mid = replayChat(chat, { ...opts, cache, tagCache }).state;
                            const out = previewOutcome(mid);
                            assertDeepInvariants(mid, `${cfg.label} mid ch=${chapter} step=${step}`);

                            const omitTagForForgiving = cfg.forgiving && rng() < 0.22;
                            const replyParts = [`Combat exchange ${step}.`];
                            let chosenFightVerdict = null;
                            let chosenSkillVerdict = null;

                            if (kind === 'RECRUIT_TALK') {
                                const recruitName = c.env.bystanders[0];
                                midBattleRecruits++;
                                if (cfg.forgiving && rng() < 0.4) {
                                    replyParts.push(`## ${recruitName} joined the party.`);
                                } else {
                                    replyParts.push(tag('TALK', { actor: actor.name }), tag('JOIN', { name: recruitName, tier: pick(['seasoned', 'veteran']) }));
                                }
                            } else if (!omitTagForForgiving) {
                                if (kind === 'FIGHT') {
                                    chosenFightVerdict = pick(['miss', 'glancing', 'hit', 'critical']);
                                    replyParts.push(
                                        tag('FIGHT', {
                                            actor: actor.name,
                                            target: target.name,
                                            verdict: chosenFightVerdict,
                                            ...(rng() < 0.15 ? { lethal: true } : {}),
                                        }),
                                    );
                                } else if (kind.startsWith('SKILL_')) {
                                    chosenSkillVerdict = pick(['clean', 'partial', 'fizzle']);
                                    const skPayload =
                                        kind === 'SKILL_HEAL'
                                            ? { actor: actor.name, name: 'Rallying Light', effect: 'heal', verdict: chosenSkillVerdict }
                                            : kind === 'SKILL_BUFF'
                                              ? { actor: actor.name, name: 'Battle Focus', effect: 'buff', buff: pick(['EMPOWERED', 'FOCUSED', 'RIPOSTE', 'SHIELDED']), verdict: chosenSkillVerdict }
                                              : kind === 'SKILL_STATUS'
                                                ? { actor: actor.name, name: 'Frost Shackle', effect: 'status', status: pick(['CHILLED', 'EXPOSED', 'MARKED', 'CORRODED', ...(cfg.nsfw ? ['FLUSTERED', 'TEASED'] : [])]), verdict: chosenSkillVerdict }
                                                : { actor: actor.name, name: 'Driving Cleave', effect: 'damage', verdict: chosenSkillVerdict };
                                    replyParts.push(tag('SKILL', skPayload));
                                } else if (kind === 'SURRENDER') {
                                    replyParts.push(tag('SURRENDER', { enemy: target.name, verdict: rng() < 0.7 ? 'yields' : 'refuses' }));
                                }
                            }

                            // If this actor was the last waiting party member, emit enemy attacks (unless forgiving test omits them to test auto-attack synthesis!)
                            const othersStillWaiting = mid.party.some(
                                (m) => !m.downed && m.name !== actor.name && !mid.combat.acted.includes(m.name),
                            );
                            if (!othersStillWaiting && !(cfg.forgiving && rng() < 0.2)) {
                                const standing = mid.party.filter((m) => !m.downed);
                                for (const f of activeEnemies(mid)) {
                                    const atkName = cfg.nsfw
                                        ? pick(['Siren Caress', 'Shredding Lash', 'Hypnotic Whisper', 'Aphrodisiac Mist'])
                                        : pick(['Flame Slash', 'Venom Fang', 'Frost Lance', 'Crushing Maul', 'Shadow Flash']);
                                    const atkTarget = f.cleave && standing.length > 1 && rng() < 0.6 ? 'ALL' : pick(standing).name;
                                    replyParts.push(tag('ATTACK', { attacker: f.name, target: atkTarget, name: atkName }));
                                }
                            }

                            chat.push({ is_user: false, mes: replyParts.join('\n') });
                            totalMessages += 2;

                            const post = replayChat(chat, { ...opts, cache, tagCache }).state;
                            if (chosenFightVerdict && out?.endsFight && out.killsOn.includes(chosenFightVerdict)) {
                                assert.equal(post.combat, null, 'previewOutcome endsFight matched actual combat end');
                            }
                            if (
                                kind === 'SKILL_DMG' &&
                                chosenSkillVerdict &&
                                ((chosenSkillVerdict === 'clean' && out?.endsOnClean) ||
                                    (chosenSkillVerdict === 'partial' && out?.endsOnPartial))
                            ) {
                                assert.equal(post.combat, null, 'previewOutcome SKILL wipe matched actual combat end');
                            }
                        } else if (c.phase === 'defense') {
                            chat.push({ is_user: true, mes: `Weave and counter step ${step % 7}` });
                            const omitDefForForgiving = cfg.forgiving && rng() < 0.2;
                            if (omitDefForForgiving) {
                                chat.push({ is_user: false, mes: 'Blades clash as the party scrambles through the sparks!' });
                            } else {
                                const results = c.attacks.flatMap((a) =>
                                    a.hits.map((h) => ({
                                        attacker: a.attacker,
                                        target: h.name,
                                        verdict: pick(['full', 'glancing', 'clean', 'counter']),
                                        move: `${pick(['sidestep', 'parry', 'vault crate', 'kick sand', 'duck'])}-${(step + h.name.length) % 6}`,
                                        varied: rng() < 0.55,
                                    })),
                                );
                                const clothTear =
                                    rng() < 0.2
                                        ? '\n' + tag('CLOTHING', { target: pick(s.party).name, outfit: 'Torn tunic and scuffed boots' })
                                        : '';
                                chat.push({ is_user: false, mes: `Impact!\n${tag('DEFEND', { results })}${clothTear}` });
                            }
                            totalMessages += 2;
                        } else {
                            // Enemy turn phase (e.g. ambush or after turn skip)
                            chat.push({ is_user: true, mes: '(Wait for the enemies to make their move.)' });
                            const standing = s.party.filter((m) => !m.downed);
                            const atkTags = activeEnemies(s).map((f) =>
                                tag('ATTACK', {
                                    attacker: f.name,
                                    target: f.cleave && standing.length > 1 ? 'ALL' : pick(standing).name,
                                    name: 'Opening Rush',
                                }),
                            );
                            chat.push({ is_user: false, mes: `The enemies surge!\n${atkTags.join('\n')}` });
                            totalMessages += 2;
                        }
                    }
                }

                // End of chapter: verify cached replay parity against fresh uncached replay!
                const finalCached = replayChat(chat, { ...opts, cache, tagCache });
                const finalClean = replayChat(chat, opts);
                assert.deepEqual(finalCached.state, finalClean.state, `${cfg.label} ch=${chapter}: cached state parity`);
                assert.deepEqual(finalCached.events, finalClean.events, `${cfg.label} ch=${chapter}: cached events parity`);
                assertDeepInvariants(finalClean.state, `${cfg.label} ch=${chapter} final`);

                // If mid-battle at chapter boundary, finish/end battle cleanly so we can carry party, levels, gear, and npcLevels into the next chapter!
                if (finalClean.state.combat || finalClean.state.gameOver) {
                    chat.push({
                        is_user: false,
                        mes: 'Chapter transition.',
                        extra: { momentum_fixes: [parseFixCommand('revive'), parseFixCommand('end')] },
                    });
                    totalMessages += 1;
                }
                const readyForCarry = replayChat(chat, opts).state;
                carry = snapshotState(readyForCarry);
                assert.ok(carry, `${cfg.label} ch=${chapter}: snapshotState produced valid carry snapshot`);
            }
        }

        assert.ok(totalMessages >= 5000, `Expected 5,000+ simulated messages, ran ${totalMessages}`);
        assert.ok(hudChecks >= 150, `Expected 150+ HUD render checks, ran ${hudChecks}`);
        assert.ok(midBattleRecruits >= 5, `Expected mid-battle recruits to be exercised, got ${midBattleRecruits}`);
        assert.ok(underdogWins >= 5, `Expected underdog XP victories to be exercised, got ${underdogWins}`);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});
