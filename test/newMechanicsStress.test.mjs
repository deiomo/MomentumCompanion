import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createState,
    applyMessage,
    replayChat,
    snapshotState,
    currentActor,
    waitingMembers,
    eligibleTeamPartners,
    activeEnemies,
    canMoveToPosition,
    previewOutcome,
    previewTurn,
    makeRng,
    getMemberLv,
    memberDefBonus,
    equippedItems,
    parseFixCommand,
} from '../modules/engine/core.js';
import * as M from '../modules/engine/momentum.js';
import * as R from '../modules/engine/rules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { rulePhases } from '../modules/engine/ruleGate.js';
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
        closest(sel) {
            const targets = sel.split(',').map((s) => s.trim());
            let cur = this;
            while (cur) {
                for (const t of targets) {
                    if (t.startsWith('.') && cur.classList?.contains(t.slice(1))) return cur;
                    if (t.startsWith('#') && cur.id === t.slice(1)) return cur;
                }
                cur = cur.parentElement;
            }
            return null;
        }
        querySelector(sel) {
            if (sel.startsWith('#')) return this.findAll((n) => n.id === sel.slice(1))[0] ?? null;
            if (sel.startsWith('.')) return this.findAll((n) => n.classList?.contains(sel.slice(1)))[0] ?? null;
            const m = sel.match(/^\[data-momentum-key="(.+)"\]$/);
            if (m) return this.findAll((n) => n.dataset?.momentumKey === m[1])[0] ?? null;
            return this.querySelectorAll(sel)[0] ?? null;
        }
        querySelectorAll(sel) {
            const groups = sel.split(',').map((s) => s.trim()).filter(Boolean);
            const matchSingleSelector = (node, single) => {
                const parts = single.split(/\s+/);
                const matchToken = (nd, tok) => {
                    if (tok.startsWith('#')) return nd.id === tok.slice(1);
                    if (tok.startsWith('.')) return nd.classList?.contains(tok.slice(1));
                    const attr = tok.match(/^\[data-momentum-key="(.+)"\]$/);
                    if (attr) return nd.dataset?.momentumKey === attr[1];
                    return nd.tagName === tok.toUpperCase();
                };
                const matchChain = (nd, idx) => {
                    if (!matchToken(nd, parts[idx])) return false;
                    if (idx === 0) return true;
                    let cur = nd.parentElement;
                    while (cur) {
                        if (matchChain(cur, idx - 1)) return true;
                        cur = cur.parentElement;
                    }
                    return false;
                };
                return matchChain(node, parts.length - 1);
            };
            return this.findAll((n) => groups.some((g) => matchSingleSelector(n, g)));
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

function assertAllInvariants(state, label = '') {
    const maxComp = R.clampMaxCompanions(state.maxCompanions);
    const maxEnemies = R.maxEnemiesForCompanions(maxComp);
    assert.ok(Number.isInteger(state.level) && state.level >= 1, `${label}: bad state.level ${state.level}`);
    assert.ok(
        Number.isFinite(state.xp) && state.xp >= 0 && state.xp < 40 * state.level,
        `${label}: bad state.xp ${state.xp} for LV ${state.level}`,
    );
    assert.ok(Number.isFinite(state.gold) && state.gold >= 0, `${label}: bad gold ${state.gold}`);
    assert.ok(
        state.party.length >= 1 && state.party.length <= 1 + maxComp,
        `${label}: party length ${state.party.length} exceeds 1 + ${maxComp}`,
    );
    assert.equal(state.party[0].pc, true, `${label}: party[0] must be PC`);
    assert.equal(state.party[0].level, state.level, `${label}: PC level out of sync`);
    assert.equal(state.party[0].xp, state.xp, `${label}: PC xp out of sync`);

    if (state.gameOver) {
        assert.equal(state.combat, null, `${label}: combat must be null during gameOver`);
    }

    const seenParty = new Set();
    for (const m of state.party) {
        const k = m.name.toLowerCase();
        assert.ok(!seenParty.has(k), `${label}: duplicate member ${m.name}`);
        seenParty.add(k);
        assert.ok(Number.isInteger(m.level) && m.level >= 1, `${label}: bad level on ${m.name}`);
        assert.ok(Number.isFinite(m.xp) && m.xp >= 0 && m.xp < 40 * m.level, `${label}: bad xp on ${m.name}`);
        assert.ok(Number.isFinite(m.maxHp) && m.maxHp >= 1, `${label}: bad maxHp on ${m.name}`);
        assert.ok(Number.isFinite(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${label}: bad hp on ${m.name}`);
        assert.equal(m.downed, m.hp === 0, `${label}: downed mismatch on ${m.name} (hp=${m.hp}, downed=${m.downed})`);
        assert.ok(Number.isFinite(m.momentum) && m.momentum >= 0 && m.momentum <= 100, `${label}: bad momentum on ${m.name}`);
        assert.ok(R.POSITIONS.includes(m.pos ?? 'near'), `${label}: invalid pos ${m.pos} on ${m.name}`);
        assert.ok(['near', 'far'].includes(m.formation ?? 'near'), `${label}: invalid formation ${m.formation} on ${m.name}`);
        assert.ok(memberDefBonus(m) <= R.MAX_TOTAL_DEF, `${label}: DEF cap exceeded on ${m.name}`);
        for (const slot of R.EQUIP_SLOTS) {
            const g = m.equipment?.[slot];
            if (g) {
                assert.equal(g.slot, slot, `${label}: slot mismatch on ${m.name}`);
                assert.ok(g.name && Number.isFinite(g.atk) && Number.isFinite(g.def), `${label}: bad gear stats on ${m.name}`);
            }
        }
    }

    if (!state.combat) {
        // Out of combat: nobody can be in 'cover', and if solo party, formation & pos must be 'near'
        for (const m of state.party) {
            assert.notEqual(m.pos, 'cover', `${label}: out-of-combat member ${m.name} stuck in cover`);
        }
        if (state.party.length === 1) {
            assert.equal(state.party[0].formation, 'near', `${label}: solo PC formation must be near`);
            assert.equal(state.party[0].pos, 'near', `${label}: solo PC pos must be near`);
        } else {
            assert.ok(
                state.party.some((m) => m.formation === 'near'),
                `${label}: party formation has no frontliner`,
            );
        }
    } else {
        const c = state.combat;
        const foes = activeEnemies(state);
        assert.ok(foes.length > 0 && foes.length <= maxEnemies, `${label}: bad active enemy count ${foes.length}`);
        const standing = state.party.filter((m) => !m.downed);
        assert.ok(standing.length > 0, `${label}: combat active with 0 standing party members`);

        // Position invariants in combat:
        // 1. Nobody in COVER unless R.hasCoverProps(c.env) is true
        const hasCover = R.hasCoverProps(c.env);
        if (!hasCover) {
            for (const m of standing) {
                assert.notEqual(m.pos, 'cover', `${label}: member ${m.name} in phantom COVER with no arena objects`);
            }
            for (const e of foes) {
                assert.notEqual(e.pos, 'cover', `${label}: enemy ${e.name} in phantom COVER with no arena objects`);
            }
        }
        // 2. At least one standing party member and at least one active enemy must hold non-FAR frontline
        assert.ok(
            standing.some((m) => (m.pos ?? 'near') !== 'far'),
            `${label}: standing party has 0 non-FAR frontliners`,
        );
        assert.ok(
            foes.some((e) => (e.pos ?? 'near') !== 'far'),
            `${label}: active enemies have 0 non-FAR frontliners`,
        );

        if (c.phase === 'player') {
            const actor = currentActor(state);
            assert.ok(actor && !actor.downed, `${label}: player phase missing standing currentActor`);
            if (c.pending && !c.pending.invalid && c.pending.action === 'SKILL' && Array.isArray(c.pending.team)) {
                assert.ok(c.pending.team.length >= 2, `${label}: pending.team must have >=2 members`);
                for (const tName of c.pending.team) {
                    const tm = state.party.find((m) => m.name === tName);
                    assert.ok(tm && !tm.downed && !c.acted.includes(tm.name) && !(tm.statuses?.SILENCED > 0), `${label}: invalid member ${tName} in pending.team`);
                }
            }
        }

        for (const e of c.enemies) {
            assert.ok(Number.isInteger(e.level) && e.level >= 1, `${label}: bad enemy level`);
            assert.ok(Number.isFinite(e.hp) && e.hp >= 0 && e.hp <= e.maxHp, `${label}: bad enemy hp`);
            assert.ok(R.POSITIONS.includes(e.pos ?? 'near'), `${label}: bad enemy pos ${e.pos}`);
        }
    }

    const prompt = buildStatePrompt(state);
    assert.doesNotMatch(prompt, /\bNaN\b|\bundefined\b/, `${label}: NaN or undefined in buildStatePrompt`);
}

test('Safeguard regressions: multi-trap opening ambush attacks, Team SKILL partner invalidation refunds, phantom/out-of-order COVER, SHOOT guards, and HUD Recent safety', () => {
    // 1. Multi-enemy / multi-trap opening ambush: ALL ambushers' RPG_ATTACKs resolve, traps cannot surrender or adapt
    const trapState = createState({ pcName: 'Hana' });
    applyMessage(
        trapState,
        {
            is_user: false,
            mes:
                'The seal shears off as a lurking orderly lunges!\n' +
                tag('ENCOUNTER', {
                    class: 'NORMAL BATTLE',
                    ambush: true,
                    enemies: [
                        { name: 'Boiling Enzyme Trap', pos: 'cover' }, // no cover objects -> must collapse to NEAR!
                        { name: 'Morgue Sniper' }, // auto FAR behind trap
                    ],
                }) +
                tag('ATTACK', { attacker: 'Boiling Enzyme Trap', name: 'Acid Spray', target: 'Hana' }) +
                tag('ATTACK', { attacker: 'Morgue Sniper', name: ' Bolt Shot', target: 'Hana' }),
        },
        0,
    );
    assert.equal(trapState.combat.phase, 'defense');
    assert.equal(trapState.combat.attacks.length, 2, 'Both opening ambush attacks resolved instead of dropping the 2nd');
    assert.equal(trapState.combat.enemies[0].pos, 'near', 'Phantom COVER without RPG_ENV objects collapsed to NEAR');
    assert.equal(trapState.combat.enemies[0].line, 0, 'Inanimate trap enemy has 0% surrender line');
    assert.equal(R.isSmartEnemy(trapState.combat.enemies[0]), false, 'Inanimate trap never adapts skill counter-stances');
    assert.equal(trapState.combat.enemies[1].pos, 'far', 'Ranged Morgue Sniper spawned FAR behind frontline trap');
    assertAllInvariants(trapState, 'multi-trap-ambush');

    // 2. Out-of-order RPG_POS and RPG_JOIN(pos:cover) emitted BEFORE RPG_ENCOUNTER and RPG_ENV in the same reply
    const ordState = createState({ pcName: 'Kai' });
    applyMessage(
        ordState,
        {
            is_user: false,
            mes:
                tag('POS', { target: 'Roof Crossbowman', pos: 'cover' }) +
                tag('JOIN', { name: 'Mira (Medic)', level: 3, pos: 'cover' }) +
                tag('ENCOUNTER', { enemies: ['Alley Bruiser', 'Roof Crossbowman'] }) +
                tag('ENV', { objects: ['Stone parapet'] }),
        },
        0,
    );
    assert.equal(ordState.party[1].name, 'Mira (Medic)');
    assert.equal(ordState.party[1].pos, 'cover', 'Out-of-order JOIN pos:cover preserved once RPG_ENV supplied cover');
    assert.equal(ordState.combat.enemies[1].pos, 'cover', 'Out-of-order POS before ENCOUNTER+ENV applied cleanly');
    assertAllInvariants(ordState, 'out-of-order-pos-env');

    // 3. Team SKILL with parenthesized/bracketed names, partner downed/leaving mid-pending refunds ALL participants!
    applyMessage(
        ordState,
        {
            is_user: false,
            mes: tag('JOIN', { name: 'Lyra [Scout, Sniper]', level: 3 }),
        },
        1,
    );
    ordState.party[0].momentum = 50;
    ordState.party[1].momentum = 50;
    ordState.party[2].momentum = 50;

    // Reserve a 3-person Team SKILL with nested parens and brackets/commas in companion names, then down partner Mira via fix!
    applyMessage(
        ordState,
        {
            is_user: true,
            mes: '[TEAM SKILL Strong (Kai + Mira (Medic) + Lyra [Scout, Sniper]) → Roof Crossbowman] Tri-vector barrage',
            extra: { momentum_fixes: [{ op: 'hp', target: 'Mira (Medic)', value: 0 }] },
        },
        2,
    );
    assert.equal(ordState.combat.pending, undefined, 'Pending Team SKILL cancelled when partner Mira was downed');
    assert.equal(ordState.party[0].momentum, 50, 'Kai refunded full 50 M');
    assert.equal(ordState.party[1].momentum, 50, 'Mira refunded full 50 M');
    assert.equal(ordState.party[2].momentum, 50, 'Lyra refunded full 50 M');

    // Revive Mira, reserve a 2-person Team SKILL (Kai + Lyra), then have Lyra leave via fix -> Kai gets full refund!
    applyMessage(
        ordState,
        {
            is_user: true,
            mes: '[TEAM SKILL Quick (Kai + Lyra [Scout, Sniper]) → Alley Bruiser] Flanking cross-cut',
            extra: {
                momentum_fixes: [
                    { op: 'hp', target: 'Mira (Medic)', value: 15 },
                    { op: 'leave', name: 'Lyra [Scout, Sniper]' },
                ],
            },
        },
        3,
    );
    assert.equal(ordState.combat.pending, undefined, 'Pending Team SKILL cancelled when partner left party');
    assert.equal(ordState.party[0].momentum, 50, 'Kai refunded full 25 M when partner left');
    assertAllInvariants(ordState, 'team-skill-partner-refund');

    // 4. SHOOT vs FIGHT safeguard: AI writing "ranged":true on an explicit [FIGHT] never strips melee sword ATK
    const shootGuard = createState({ pcName: 'Kai' });
    applyMessage(
        shootGuard,
        {
            is_user: false,
            mes:
                tag('EQUIP', { item: 'Greatsword', slot: 'weapon', atk: 6, target: 'Kai' }) +
                tag('ENCOUNTER', { enemies: ['Goblin Scout'] }),
        },
        0,
    );
    const foe = shootGuard.combat.enemies[0];
    foe.hp = 30;
    foe.maxHp = 30;
    // Shorthand target "Scout" on explicit [FIGHT]
    applyMessage(shootGuard, { is_user: true, mes: '[FIGHT → Scout] Heavy overhead chop' }, 1);
    assert.equal(shootGuard.combat.pending.invalid, undefined);
    assert.equal(shootGuard.combat.pending.target, 'Goblin Scout');
    const expectedMeleeDmg = shootGuard.combat.pending.roll + R.fightPower(1, true) + 6;
    applyMessage(
        shootGuard,
        {
            is_user: false,
            mes: tag('FIGHT', { actor: 'Kai', target: 'Goblin Scout', verdict: 'hit', ranged: true }) +
                tag('ATTACK', { attacker: 'Goblin Scout', target: 'Kai', name: 'Stab' }),
        },
        2,
    );
    assert.equal(30 - foe.hp, expectedMeleeDmg, 'Sloppy ranged:true on explicit FIGHT did not drop +6 melee weapon ATK');

    // 5. HUD safeguards: BOUND-in-FAR disables FIGHT (keeping SHOOT enabled), and Recent Quick->Party disabled solo
    const { doc, win } = makeFakeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (x) => x };
    try {
        const hudState = replayChat(
            [
                {
                    is_user: false,
                    mes:
                        tag('JOIN', { name: 'Mira', level: 2 }) +
                        tag('EQUIP', { item: 'Longbow', slot: 'ranged', atk: 4, target: 'Kai' }) +
                        tag('POS', { target: 'Kai', pos: 'far' }) +
                        tag('ENCOUNTER', { enemies: ['Drake'] }),
                },
            ],
            { pcName: 'Kai' },
        ).state;
        hudState.party[0].statuses.BOUND = 2;
        hudState.party[0].momentum = 40;
        hudState.party[1].momentum = 40;
        hudState.party[0].recent = [{ name: 'Harmonized Renewal', tier: 0, description: 'Heal all', target: 'Party' }];

        renderHud(hudState, { enabled: true, collapsed: false, send: () => {}, onToggle: () => {} });
        let hud = doc.getElementById('momentum-hud');
        assert.equal(hud.querySelector('[data-momentum-key="cmd:FIGHT"]').disabled, true, 'FIGHT disabled while BOUND in FAR');
        assert.equal(hud.querySelector('[data-momentum-key="cmd:SHOOT"]').disabled, false, 'SHOOT remains enabled while BOUND in FAR');

        hud.querySelector('[data-momentum-key="cmd:SKILL"]').click();
        hud = doc.getElementById('momentum-hud');
        let allOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        const recentSolo = allOpts[allOpts.length - 1];
        assert.match(recentSolo.textContent, /Harmonized Renewal/);
        assert.equal(recentSolo.disabled, true, 'Solo Quick -> Party disabled in Recent to prevent auto-fizzle');

        // Toggling Mira in Combine with re-enables the Quick -> Party Recent skill!
        hud.querySelector('[data-momentum-key="skteam:Mira"]').click();
        hud = doc.getElementById('momentum-hud');
        allOpts = hud.findAll((n) => n.classList?.contains('momentum-option'));
        const recentTeam = allOpts[allOpts.length - 1];
        assert.equal(recentTeam.disabled, false, 'Team Quick -> Party enabled once Mira joins');

        // 7) Cheap-model placeholder fields ("null"/"none"/"undefined"), mystery "???" enemies, and garbage symbol/number rejection
        const sloppyChat = [
            {
                is_user: false,
                mes:
                    tag('JOIN', { name: '*' }) +
                    tag('JOIN', { name: 'undefined' }) +
                    tag('JOIN', { name: -99 }) +
                    tag('EQUIP', { item: 'Shortbow', slot: 'ranged', atk: 3, target: 'null' }) +
                    tag('GIVE', { item: 'Potion', heal: 8 }) +
                    tag('ENCOUNTER', { enemies: [{ name: '???', pos: 'cover' }, { name: '*' }, { name: 'undefined' }] }) +
                    tag('ENV', { objects: ['null', 'undefined', 'N/A'] }),
            },
            { is_user: true, mes: '[SHOOT]' },
            {
                is_user: false,
                mes: tag('SHOOT', { actor: 'null', target: '???', verdict: 'hit' }),
            },
        ];
        const sloppyState = replayChat(sloppyChat, { pcName: 'Kai' }).state;
        assert.equal(sloppyState.party.length, 1, 'Garbage companion names (*, undefined, -99) rejected');
        assert.equal(sloppyState.party[0].equipment.ranged?.name, 'Shortbow', 'target:"null" fell back to PC cleanly');
        if (sloppyState.combat) {
            assert.equal(sloppyState.combat.enemies.length, 1, 'Only mystery ??? enemy spawned');
            assert.equal(sloppyState.combat.enemies[0].name, 'Unknown Stranger', '??? mapped to targetable Unknown Stranger');
            assert.equal(sloppyState.combat.enemies[0].pos, 'near', 'Placeholder ENV objects ("null") did not count as cover');
            assert.ok(
                sloppyState.combat.enemies[0].hp < sloppyState.combat.enemies[0].maxHp,
                'SHOOT with actor:"null" and target:"???" hit Unknown Stranger',
            );
        }
        assertAllInvariants(sloppyState, 'sloppy-placeholder-regression');
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});

test('9,500-message full-spectrum stress & adversarial fuzz test across traps, recruiting, SHOOT, free NEAR/FAR/COVER positioning, and 2-to-4-member Team SKILLs', () => {
    const { doc, win } = makeFakeDom();
    globalThis.document = doc;
    globalThis.window = win;
    globalThis.CSS = { escape: (x) => x };

    const RECRUITS = [
        { name: 'Mira (Medic)', spec: { tier: 'seasoned', pos: 'far' }, melee: { item: 'Silver Scalpel', slot: 'weapon', inflict: 'BLEEDING' }, ranged: { item: 'repeating Crossbow', slot: 'ranged', atk: 3 } },
        { name: 'Garrick', spec: { level: 4, pos: 'near' }, melee: { item: 'Mercenary Halberd', slot: 'weapon', tier: 'uncommon' }, ranged: null },
        { name: 'Lyra [Scout]', spec: { tier: 'veteran', pos: 'far' }, melee: { item: 'Hunting Knife', slot: 'weapon', atk: 2 }, ranged: { item: 'Frost Longbow', slot: 'ranged', tier: 'rare', inflict: 'CHILLED' } },
        { name: 'Sir Valeria', spec: { tier: 'captain' }, melee: { item: 'Sunblade', slot: 'weapon', tier: 'rare', inflict: 'BURNING' }, ranged: null },
        { name: 'Kaelen', spec: { tier: 'elite', pos: 'far' }, melee: null, ranged: { item: ' Flintlock Twin-Pistols', slot: 'ranged', tier: 'rare', inflict: 'EXPOSED' } },
        { name: 'Pip', spec: { tier: 'rookie' }, melee: { item: 'Oak Club', slot: 'weapon', tier: 'common' }, ranged: { item: 'Sling', slot: 'ranged', atk: 2 } },
        { name: 'Nyx', spec: { level: 5 }, melee: { item: 'Venom Kris', slot: 'weapon', inflict: 'POISONED' }, ranged: { item: 'Throwing Knives', slot: 'ranged', inflict: 'BLEEDING' } },
    ];

    const FOES = [
        { name: 'Ironclad Vanguard', level: 'veteran', size: 'strong', guarded: true, pos: 'near' },
        { name: 'Roof Sniper', level: '+2', size: 'normal', pos: 'far' },
        { name: 'Crossbow Marksman', level: 'seasoned', size: 'normal', pos: 'cover' },
        { name: 'Boiling Enzyme Trap', level: '+1', size: 'normal', trap: true },
        { name: 'Pendulum Blade Mechanism', level: 'veteran', size: 'strong', cleave: true, trap: true },
        { name: 'Laser Grid Hazard', level: 'elite', size: 'normal', cleave: true, trap: true },
        { name: 'Goblin Raider Swarm', level: null, size: 'horde', cleave: true },
        { name: 'Royal Inquisitor Vane', level: 'elite', size: 'normal', guarded: true },
        { name: 'Velvet Siren', level: '+3', size: 'normal', pos: 'far' },
        { name: 'Dread Wyvern', level: 'legendary', size: 'strong', cleave: true },
    ];

    const RANGED_LOOT = [
        { item: 'Composite Bow', slot: 'ranged', tier: 'uncommon', atk: 3 },
        { item: 'Storm Carbine', slot: 'ranged', tier: 'rare', inflict: 'STUNNED' },
        { item: 'Caustic Dartgun', slot: 'ranged', tier: 'uncommon', inflict: 'CORRODED' },
        { item: 'Chakram of Ember', slot: 'ranged', tier: 'rare', inflict: 'BURNING' },
    ];

    const MELEE_ARMOR_LOOT = [
        { item: 'Serrated Broadsword', slot: 'weapon', tier: 'uncommon', inflict: 'BLEEDING' },
        { item: 'Brigandine Coat', slot: 'armor', tier: 'uncommon', def: 3 },
        { item: 'Aegis Cuirass', slot: 'armor', tier: 'rare', def: 4, resist: ['BLEEDING', 'SUNDERED'] },
        { item: 'Clear-Lens Goggles', slot: 'accessory', tier: 'rare', resist: ['BLINDED', 'SILENCED'] },
    ];

    const ITEMS = [
        { item: 'Field Medkit', heal: 12, cure: false },
        { item: 'Antidote Salts', heal: 6, cure: true },
        { item: 'Surge Tonic', heal: 0, status: 'SURGING' },
        { item: 'Smoke Vial', heal: 0, status: 'CONCEALED' },
    ];

    const SCENARIOS = [
        { name: 'Hardcore Tactical Traps & Squads', seed: 71001, maxCompanions: 3, noGameOver: false, forgiving: false, nsfw: false, chapters: 2, steps: 500 },
        { name: 'Large Warband (6 Companions / 7 Enemies)', seed: 72002, maxCompanions: 6, noGameOver: true, forgiving: false, nsfw: false, chapters: 2, steps: 500 },
        { name: 'Cheap-Model Sloppy/Forgiving Campaign', seed: 73003, maxCompanions: 4, noGameOver: false, forgiving: true, nsfw: false, chapters: 2, steps: 500 },
        { name: 'Solo Gunslinger & Traps (0 Companions)', seed: 74004, maxCompanions: 0, noGameOver: false, forgiving: true, nsfw: false, chapters: 1, steps: 300 },
        { name: 'NSFW / DoL Ambush & Team Combo Campaign', seed: 75005, maxCompanions: 3, noGameOver: false, forgiving: true, nsfw: true, chapters: 1, steps: 350 },
    ];

    let totalMessages = 0;
    let trapAmbushesRun = 0;
    let shootActionsRun = 0;
    let freeMovesRun = 0;
    let teamSkills2Run = 0;
    let teamSkills3PlusRun = 0;
    let recruitsRun = 0;
    let hudInteractionsRun = 0;

    try {
        for (const sc of SCENARIOS) {
            const rng = makeRng(sc.seed);
            const pick = (arr) => arr[Math.floor(rng() * arr.length)];
            let carry = null;

            for (let ch = 0; ch < sc.chapters; ch++) {
                const encRules = resolveEncounterRules(
                    { mode: ch % 2 === 0 ? 'normal' : 'chaos' },
                    { enabled: sc.nsfw, female: 60, off: [], mine: 'Crossfire ambush x2' },
                    { maxCompanions: sc.maxCompanions },
                );
                const opts = {
                    pcName: 'Kai',
                    baseMaxHp: 22,
                    maxCompanions: sc.maxCompanions,
                    currency: 'Marks',
                    noGameOver: sc.noGameOver,
                    nsfw: sc.nsfw,
                    forgiving: sc.forgiving,
                    ambushes: true,
                    enemyTraits: true,
                    encounters: encRules,
                    ...(carry ? { carry } : {}),
                };
                if (sc.nsfw) {
                    // Verify NSFW automatically enables noGameOver even when sc.noGameOver is false!
                    assert.equal(createState(opts).noGameOver, true);
                }

                const cache = {};
                const tagCache = new WeakMap();
                const chat = [];

                // Equip PC with both a melee weapon and a ranged weapon at chapter 0 start so SHOOT is heavily exercised
                if (ch === 0) {
                    chat.push({
                        is_user: false,
                        mes:
                            'Campaign begins.\n' +
                            tag('EQUIP', { item: 'Iron Sabre', slot: 'weapon', atk: 2, target: 'Kai' }) +
                            tag('EQUIP', { item: 'Service Revolver', slot: 'ranged', atk: 3, target: 'Kai' }),
                    });
                    totalMessages += 1;
                }

                for (let step = 0; step < sc.steps; step++) {
                    const { state: s } = replayChat(chat, { ...opts, cache, tagCache });
                    assertAllInvariants(s, `${sc.name} ch=${ch} step=${step}`);

                    if (s.gameOver) {
                        assert.equal(s.noGameOver, false, 'gameOver only triggers when effective noGameOver is false');
                        chat.push({
                            is_user: false,
                            mes: 'Checkpoint reload.',
                            extra: { momentum_fixes: [parseFixCommand('revive'), parseFixCommand('hp Kai 22')] },
                        });
                        totalMessages += 1;
                        continue;
                    }

                    // Periodically exercise live HUD rendering & interactive button checks
                    if (step % 18 === 0) {
                        hudInteractionsRun++;
                        renderHud(s, {
                            enabled: true,
                            collapsed: false,
                            keyboard: true,
                            skin: pick(['classic', 'slate', 'duskfall']),
                            send: () => {},
                            onToggle: () => {},
                            onFix: () => {},
                        });
                        const hud = doc.getElementById('momentum-hud');
                        assert.ok(hud);
                        assert.doesNotMatch(hud.textContent, /\bNaN\b|\bundefined\b/);
                        if (s.combat?.phase === 'player') {
                            const actor = currentActor(s);
                            const shootBtn = hud.querySelector('[data-momentum-key="cmd:SHOOT"]');
                            assert.equal(Boolean(shootBtn), Boolean(actor?.equipment?.ranged?.name));
                            if (actor && !(actor.statuses?.SILENCED > 0)) {
                                hud.querySelector('[data-momentum-key="cmd:SKILL"]')?.click();
                                assert.doesNotMatch(doc.getElementById('momentum-hud').textContent, /\bNaN\b|\bundefined\b/);
                            }
                        }
                    }

                    if (!s.combat) {
                        // Out-of-combat formation adjustments (0-turn free moves)
                        if (s.party.length > 1 && rng() < 0.2 && chat.length > 0) {
                            const member = pick(s.party);
                            const desired = member.equipment?.ranged?.name && rng() < 0.7 ? 'far' : 'near';
                            const fix = parseFixCommand(`pos ${member.name}: ${desired}`);
                            if (fix) {
                                chat[chat.length - 1].extra ??= {};
                                chat[chat.length - 1].extra.momentum_fixes ??= [];
                                chat[chat.length - 1].extra.momentum_fixes.push(fix);
                                freeMovesRun++;
                            }
                        }

                        chat.push({ is_user: true, mes: `Explore ${step}`, send_date: `s-${sc.seed}-${ch}-${step}` });
                        const tags = [];

                        if (s.aftermath?.drop) {
                            const loot = rng() < 0.45 ? pick(RANGED_LOOT) : rng() < 0.75 ? pick(MELEE_ARMOR_LOOT) : pick(ITEMS);
                            tags.push(tag('GIVE', { ...loot, ...(loot.slot && rng() < 0.6 ? { equip: pick(s.party).name } : {}) }));
                        }
                        if (rng() < 0.14) tags.push(tag('GIVE', { ...pick(ITEMS), qty: 1 + Math.floor(rng() * 2) }));
                        if (rng() < 0.14) {
                            const gear = rng() < 0.55 ? pick(RANGED_LOOT) : pick(MELEE_ARMOR_LOOT);
                            tags.push(tag('EQUIP', { ...gear, target: pick(s.party).name }));
                        }
                        if (rng() < 0.1 && s.party.some((m) => m.hp < m.maxHp || m.wounded)) tags.push(tag('REST', {}));

                        // Recruit companions up to maxCompanions (including out-of-order ranged/melee EQUIP + POS before JOIN!)
                        if (rng() < 0.22) {
                            const cand = pick(RECRUITS);
                            if (!s.party.some((m) => m.name === cand.name)) {
                                const joinTags = [tag('JOIN', { name: cand.name, ...cand.spec })];
                                if (cand.melee) joinTags.push(tag('EQUIP', { ...cand.melee, target: cand.name }));
                                if (cand.ranged) joinTags.push(tag('EQUIP', { ...cand.ranged, target: cand.name }));
                                if (rng() < 0.5) joinTags.reverse(); // test out-of-order EQUIP before JOIN!
                                tags.push(...joinTags);
                                recruitsRun++;
                            }
                        } else if (rng() < 0.06 && s.party.length > 1) {
                            tags.push(tag('LEAVE', { name: pick(s.party.slice(1)).name }));
                        }

                        // Sudden lethal trap hazard OR normal/boss combat encounter!
                        const rollEvent = rng();
                        if (rollEvent < 0.05) {
                            // Direct story <!-- game_over --> trap test (tests both hardcore death + revive and NSFW/noGameOver 1-HP survival)
                            tags.push('<!-- game_over -->');
                        } else if (rollEvent < 0.2) {
                            // Sudden Trap Ambush Encounter (1-2 traps/ambushers striking first!)
                            const traps = [
                                { name: pick(['Boiling Enzyme Trap', 'Pendulum Blade Mechanism', 'Laser Grid Hazard']), level: '+1' },
                                ...(rng() < 0.5 ? [{ name: 'Corridor Marksman', pos: 'far', level: 'seasoned' }] : []),
                            ];
                            const hasProps = rng() < 0.6;
                            tags.push(
                                tag('ENCOUNTER', { class: 'NORMAL BATTLE', ambush: true, enemies: traps }),
                                tag('ENV', {
                                    objects: hasProps ? ['Steel Gurney', 'Oil Barrel'] : [],
                                    bystanders: rng() < 0.3 ? [pick(RECRUITS).name] : [],
                                    factors: [pick(['Wet tile floor', 'Flammable fumes', 'Dim emergency lights'])],
                                }),
                            );
                            // Sometimes emit explicit opening RPG_ATTACK for every trap/ambusher; sometimes omit to test auto-ambush synthesis!
                            if (rng() < 0.7) {
                                for (const tr of traps) {
                                    tags.push(tag('ATTACK', { attacker: tr.name, target: pick(s.party).name, name: 'Acid Jet' }));
                                }
                            }
                            trapAmbushesRun++;
                        } else if (rollEvent < 0.52) {
                            const cls = pick(R.BATTLE_CLASSES);
                            const maxFoes = Math.min(R.maxEnemiesForCompanions(sc.maxCompanions) + 1, 5); // occasionally exceed cap to test enemy-cap guard!
                            const count = 1 + Math.floor(rng() * maxFoes);
                            const used = new Set();
                            const foes = [];
                            for (let k = 0; k < count; k++) {
                                const f = pick(FOES);
                                const name = used.has(f.name) ? `${f.name} ${k + 1}` : f.name;
                                used.add(name);
                                foes.push({
                                    name,
                                    size: f.size,
                                    ...(f.pos ? { pos: f.pos } : {}),
                                    ...(f.guarded ? { guarded: true } : {}),
                                    ...(f.cleave ? { cleave: true } : {}),
                                    ...(f.level ? { level: f.level } : {}),
                                });
                            }
                            const hasObjects = rng() < 0.65;
                            const envTag = tag('ENV', {
                                objects: hasObjects ? [pick(['Stone Pillar', 'Overturned Cart', 'Oil Barrel'])] : [],
                                bystanders: rng() < 0.35 ? [pick(RECRUITS).name] : [],
                                factors: rng() < 0.7 ? [pick(['Rain-slick cobblestones', 'Grease puddle', 'High wind'])] : [],
                            });
                            const encTag = tag('ENCOUNTER', {
                                class: cls,
                                enemies: foes,
                                ...(rng() < 0.18 ? { ambush: true } : {}),
                            });
                            tags.push(encTag, envTag);
                        }

                        chat.push({ is_user: false, mes: `Story scene ${step}.\n${tags.join('\n')}` });
                        totalMessages += 2;
                    } else {
                        const c = s.combat;
                        if (c.phase === 'player') {
                            const actor = currentActor(s);
                            const actorLv = getMemberLv(actor, s);
                            const foes = activeEnemies(s);
                            const target = pick(foes);

                            // 1. Exercise 0-turn free movement before acting (via HUD fix OR [POS ...] prefix!)
                            let posPrefix = '';
                            if (rng() < 0.38) {
                                const desiredPos = pick(['near', 'far', 'cover']);
                                const check = canMoveToPosition(s, actor, desiredPos);
                                if (check.ok && (actor.pos ?? 'near') !== desiredPos) {
                                    if (rng() < 0.5 && chat.length > 0) {
                                        chat[chat.length - 1].extra ??= {};
                                        chat[chat.length - 1].extra.momentum_fixes ??= [];
                                        chat[chat.length - 1].extra.momentum_fixes.push({
                                            op: 'pos',
                                            target: actor.name,
                                            pos: desiredPos,
                                        });
                                    } else {
                                        posPrefix = `[POS ${R.POS_LABELS[desiredPos]}] `;
                                    }
                                    freeMovesRun++;
                                }
                            }

                            // Re-read state if we attached a free-move fix above
                            const live = posPrefix ? s : replayChat(chat, { ...opts, cache, tagCache }).state;
                            const liveActor = currentActor(live);
                            const liveActorLv = getMemberLv(liveActor, live);
                            const liveFoes = activeEnemies(live);
                            const liveTarget = liveFoes.find((e) => e.name === target.name) ?? pick(liveFoes);
                            const effectivePos = posPrefix
                                ? R.normalizePosition(posPrefix.replace(/[\[\]]/g, '').split(/\s+/)[1])
                                : (liveActor.pos ?? 'near');
                            const hasRanged = Boolean(liveActor.equipment?.ranged?.name);
                            const boundInFar = Boolean(liveActor.statuses?.BOUND > 0 && effectivePos === 'far');
                            const partners = !(liveActor.statuses?.SILENCED > 0) ? eligibleTeamPartners(live, liveActor) : [];

                            // Find affordable Team SKILL tiers for 2+ members!
                            let teamPick = null;
                            if (partners.length > 0 && rng() < 0.48) {
                                const wantCount = Math.min(partners.length, rng() < 0.45 ? 2 + Math.floor(rng() * 2) : 1);
                                const chosenPartners = partners.slice(0, wantCount);
                                const group = [liveActor, ...chosenPartners];
                                const sharedTiers = M.tiers.filter((t) =>
                                    group.every((m) => M.affordable(m, getMemberLv(m, live), t)),
                                );
                                if (sharedTiers.length) {
                                    teamPick = {
                                        members: group,
                                        tier: sharedTiers[sharedTiers.length - 1],
                                    };
                                }
                            }

                            const soloTiers = !(liveActor.statuses?.SILENCED > 0)
                                ? M.tiers.filter((t) => M.affordable(liveActor, liveActorLv, t))
                                : [];
                            const consumables = live.inventory.filter((i) => !i.slot);
                            const hurtAlly = live.party.find((m) => m.downed || m.hp * 2 <= m.maxHp);

                            let coreCmd;
                            let kind;
                            const r = rng();

                            if (teamPick) {
                                const names = teamPick.members.map((m) => m.name);
                                const useWildcard = names.length === 1 + partners.length && rng() < 0.18;
                                const teamSyntax = useWildcard ? '' : ` (${names.join(' + ')})`;
                                const subMode = rng();
                                if (hurtAlly && subMode < 0.2) {
                                    const skTo = live.party.length > 1 && rng() < 0.7 ? 'Party' : hurtAlly.name;
                                    coreCmd = `[TEAM SKILL ${teamPick.tier.name}${teamSyntax} → ${skTo}] Synchronized Renewal`;
                                    kind = 'TEAM_HEAL';
                                } else if (subMode < 0.32) {
                                    const skTo = live.party.length > 1 && rng() < 0.7 ? 'Party' : liveActor.name;
                                    coreCmd = `[TEAM SKILL ${teamPick.tier.name}${teamSyntax} → ${skTo}] Linked Phalanx`;
                                    kind = 'TEAM_BUFF';
                                } else if (subMode < 0.44) {
                                    coreCmd = `[TEAM SKILL ${teamPick.tier.name}${teamSyntax} → ${liveTarget.name}] Shatter Pin`;
                                    kind = 'TEAM_STATUS';
                                } else {
                                    const skTo = liveFoes.length > 1 && rng() < 0.4 ? 'All enemies' : liveTarget.name;
                                    const desc = pick([
                                        'Ignite the oil barrel in a twin crossfire pincer',
                                        'Shatter the frozen flank with a combined hammer plunge',
                                        'Electrify the wet floor with synchronized arc bolts',
                                    ]);
                                    coreCmd = `[TEAM SKILL ${teamPick.tier.name}${teamSyntax} → ${skTo}] ${desc}`;
                                    kind = 'TEAM_DMG';
                                }
                                if (teamPick.members.length >= 3) teamSkills3PlusRun++;
                                else teamSkills2Run++;
                            } else if (
                                live.combat.env?.bystanders?.length &&
                                live.party.length <= sc.maxCompanions &&
                                !live.party.some((m) => m.name === live.combat.env.bystanders[0]) &&
                                r < 0.15
                            ) {
                                const who = live.combat.env.bystanders[0];
                                coreCmd = rng() < 0.6 ? `[TALK → ${who}] Join our squad!` : `"Fight with us, ${who}!"`;
                                kind = 'RECRUIT_MIDFIGHT';
                            } else if (hurtAlly && consumables.length && r < 0.22) {
                                coreCmd = `[ITEM → ${hurtAlly.name}] ${consumables[0].name}`;
                                kind = 'ITEM';
                            } else if (!live.combat.locked && M.canDemand(liveTarget) && !liveActor.statuses?.SHAMED && r < 0.25) {
                                coreCmd = `[DEMAND SURRENDER → ${liveTarget.name}] Drop your weapon!`;
                                kind = 'SURRENDER';
                            } else if (soloTiers.length && r < 0.55) {
                                const t = soloTiers[soloTiers.length - 1];
                                const skTo = liveFoes.length > 1 && rng() < 0.35 ? 'All enemies' : liveTarget.name;
                                coreCmd = `[SKILL ${t.name} → ${skTo}] Kick the brazier into their legs`;
                                kind = 'SOLO_SKILL_DMG';
                            } else if (hasRanged && (boundInFar || effectivePos !== 'near' || liveTarget.pos !== 'near' || r < 0.78)) {
                                coreCmd = `[SHOOT → ${liveTarget.name}] Aimed shot from cover`;
                                kind = 'SHOOT';
                                shootActionsRun++;
                            } else if (boundInFar || r < 0.86) {
                                coreCmd = `[DEFEND] Hold guard`;
                                kind = 'DEFEND';
                            } else {
                                coreCmd = `[FIGHT → ${liveTarget.name}] Close-quarters strike`;
                                kind = 'FIGHT';
                            }

                            const fullUserCmd = `${posPrefix}${coreCmd}`;
                            const preWaitCount = waitingMembers(live).length;
                            const expectedTeamCount = teamPick ? teamPick.members.length : 1;
                            const preTurnPreview = previewTurn(live, fullUserCmd);
                            const anyFoeCanAttack = liveFoes.some((e) =>
                                !(e.statuses?.STUNNED > 0) &&
                                !(e.statuses?.FEAR > 0) &&
                                !(e.statuses?.ENTHRALLED > 0 && M.ordinary(live.combat.cls)),
                            );
                            if (!liveFoes.some((e) => e.statuses?.CONFUSED > 0) && kind !== 'SURRENDER') {
                                assert.equal(
                                    preTurnPreview.attacksDue,
                                    preWaitCount <= expectedTeamCount && anyFoeCanAttack,
                                    'Pre-reserve previewTurn accurately accounts for Team SKILL turn count',
                                );
                                if (preTurnPreview.attacksDue) {
                                    assert.equal(rulePhases(live, fullUserCmd).has('attack'), true);
                                }
                            }

                            const preMomentums = new Map(live.party.map((m) => [m.name, m.momentum]));
                            chat.push({ is_user: true, mes: fullUserCmd });
                            const mid = replayChat(chat, { ...opts, cache, tagCache }).state;
                            assertAllInvariants(mid, `${sc.name} mid ch=${ch} step=${step}`);
                            assert.ok(!mid.combat.pending?.invalid, `Unexpected invalid command: ${fullUserCmd}`);

                            if (teamPick) {
                                for (const tm of teamPick.members) {
                                    const nowM = mid.party.find((x) => x.name === tm.name).momentum;
                                    assert.equal(
                                        preMomentums.get(tm.name) - nowM,
                                        teamPick.tier.cost,
                                        `Team SKILL prepaid ${teamPick.tier.cost} from ${tm.name}`,
                                    );
                                }
                            }

                            const out = previewOutcome(mid);
                            const omitForForgiving = sc.forgiving && rng() < 0.2;
                            const replyTags = [`Exchange ${step}.`];
                            let fightVerdict = null;
                            let skillVerdict = null;

                            if (kind === 'RECRUIT_MIDFIGHT') {
                                const who = live.combat.env.bystanders[0];
                                const recSpec = RECRUITS.find((rc) => rc.name === who);
                                recruitsRun++;
                                if (sc.forgiving && rng() < 0.4) {
                                    replyTags.push(`## ${who} joined the party.`);
                                } else {
                                    replyTags.push(
                                        tag('TALK', { actor: liveActor.name, target: who }),
                                        tag('JOIN', { name: who, ...(recSpec?.spec ?? { tier: 'veteran' }) }),
                                    );
                                    if (recSpec?.ranged) replyTags.push(tag('EQUIP', { ...recSpec.ranged, target: who }));
                                }
                            } else if (!omitForForgiving) {
                                if (kind === 'FIGHT' || kind === 'SHOOT') {
                                    fightVerdict = pick(['miss', 'glancing', 'hit', 'critical']);
                                    // Test both RPG_FIGHT and RPG_SHOOT tags (plus adversarial ranged:true on FIGHT!)
                                    const tagName = kind === 'SHOOT' && rng() < 0.5 ? 'SHOOT' : 'FIGHT';
                                    replyTags.push(
                                        tag(tagName, {
                                            actor: liveActor.name,
                                            target: liveTarget.name,
                                            verdict: fightVerdict,
                                            ...(rng() < 0.2 ? { ranged: rng() < 0.5 } : {}),
                                        }),
                                    );
                                } else if (kind.startsWith('TEAM_') || kind === 'SOLO_SKILL_DMG') {
                                    skillVerdict = pick(['clean', 'partial', 'fizzle']);
                                    const creative = rng() < 0.55;
                                    if (kind === 'TEAM_HEAL') {
                                        replyTags.push(tag('SKILL', { actor: liveActor.name, name: 'Synchronized Renewal', effect: 'heal', verdict: skillVerdict, creative }));
                                    } else if (kind === 'TEAM_BUFF') {
                                        replyTags.push(tag('SKILL', { actor: liveActor.name, name: 'Linked Phalanx', effect: 'buff', buff: pick(['SHIELDED', 'EMPOWERED', 'FOCUSED', 'RIPOSTE']), verdict: skillVerdict, creative }));
                                    } else if (kind === 'TEAM_STATUS') {
                                        replyTags.push(tag('SKILL', { actor: liveActor.name, name: 'Shatter Pin', effect: 'status', status: pick(['EXPOSED', 'CORRODED', 'CHILLED', 'BOUND']), verdict: skillVerdict, creative }));
                                    } else {
                                        replyTags.push(tag('SKILL', { actor: liveActor.name, name: 'Combo Strike', effect: 'damage', verdict: skillVerdict, creative, ...(creative && rng() < 0.4 ? { status: 'BURNING' } : {}) }));
                                    }
                                } else if (kind === 'SURRENDER') {
                                    replyTags.push(tag('SURRENDER', { enemy: liveTarget.name, verdict: rng() < 0.7 ? 'yields' : 'refuses' }));
                                }
                            }

                            // Enemy repositioning + env updates mid-fight (including out-of-order POS before ENV!)
                            if (rng() < 0.22) {
                                const moveFoe = pick(liveFoes);
                                const foeNewPos = pick(['near', 'far', 'cover']);
                                const newObjs = rng() < 0.25 ? [] : ['Cracked Pillar', 'Crate'];
                                const posT = tag('POS', { target: moveFoe.name, pos: foeNewPos });
                                const envT = tag('ENV', { objects: newObjs });
                                if (rng() < 0.5) replyTags.push(posT, envT);
                                else replyTags.push(envT, posT);
                            }

                            // Check if all waiting party members will have acted after this turn!
                            const actingSet = new Set(teamPick ? teamPick.members.map((m) => m.name) : [liveActor.name]);
                            const remainingWaiting = waitingMembers(mid).filter((m) => !actingSet.has(m.name));
                            if (remainingWaiting.length === 0 && !(sc.forgiving && rng() < 0.2)) {
                                const standing = mid.party.filter((m) => !m.downed);
                                for (const f of activeEnemies(mid)) {
                                    const atkName = pick(['Crossbow Bolt', 'Acid Spray', 'Heavy Cleave', 'Frost Slash', 'Flame Breath']);
                                    const atkTo = f.cleave && standing.length > 1 && rng() < 0.5 ? 'ALL' : pick(standing).name;
                                    replyTags.push(tag('ATTACK', { attacker: f.name, target: atkTo, name: atkName }));
                                }
                            }

                            chat.push({ is_user: false, mes: replyTags.join('\n') });
                            totalMessages += 2;

                            const post = replayChat(chat, { ...opts, cache, tagCache }).state;
                            assertAllInvariants(post, `${sc.name} post ch=${ch} step=${step}`);

                            // STRICT TEAM SKILL TURN CONSUMPTION ASSERTION:
                            // If combat is still in player phase of the same round, ZERO participating Team SKILL members may remain in waitingMembers!
                            if (teamPick && post.combat && post.combat.round === mid.combat.round && post.combat.phase === 'player') {
                                const stillWaitingNames = waitingMembers(post).map((m) => m.name);
                                for (const tm of teamPick.members) {
                                    assert.ok(
                                        !stillWaitingNames.includes(tm.name),
                                        `Team SKILL participant ${tm.name} MUST NOT have a turn remaining afterwards!`,
                                    );
                                }
                            }

                            // STRICT previewOutcome PARITY ASSERTION (for FIGHT, SHOOT, SOLO SKILL, AND TEAM SKILL!):
                            if (fightVerdict && out?.endsFight && out.killsOn.includes(fightVerdict)) {
                                assert.equal(post.combat, null, `${kind} previewOutcome endsFight matched actual combat end`);
                            }
                            if (
                                (kind === 'TEAM_DMG' || kind === 'SOLO_SKILL_DMG') &&
                                skillVerdict &&
                                ((skillVerdict === 'clean' && out?.endsOnClean) ||
                                    (skillVerdict === 'partial' && out?.endsOnPartial))
                            ) {
                                assert.equal(post.combat, null, `${kind} previewOutcome endsOnClean/Partial matched actual combat end`);
                            }
                        } else if (c.phase === 'defense') {
                            chat.push({ is_user: true, mes: `Dive and counter ${step % 6}` });
                            if (sc.forgiving && rng() < 0.18) {
                                chat.push({ is_user: false, mes: 'Sparks fly as the squad scrambles clear!' });
                            } else {
                                const results = c.attacks.flatMap((a) =>
                                    a.hits.map((h) => ({
                                        attacker: a.attacker,
                                        target: h.name,
                                        verdict: pick(['full', 'glancing', 'clean', 'counter']),
                                        move: `${pick(['roll', 'parry', 'duck behind pillar', 'vault', 'sidestep'])}-${(step + h.name.length) % 6}`,
                                        varied: rng() < 0.5,
                                    })),
                                );
                                chat.push({ is_user: false, mes: `Defense!\n${tag('DEFEND', { results })}` });
                            }
                            totalMessages += 2;
                        } else {
                            chat.push({ is_user: true, mes: '(Wait for the enemies to make their move.)' });
                            const standing = s.party.filter((m) => !m.downed);
                            const atkTags = activeEnemies(s).map((f) =>
                                tag('ATTACK', {
                                    attacker: f.name,
                                    target: f.cleave && standing.length > 1 ? 'ALL' : pick(standing).name,
                                    name: 'Rush',
                                }),
                            );
                            chat.push({ is_user: false, mes: `Enemies strike!\n${atkTags.join('\n')}` });
                            totalMessages += 2;
                        }
                    }
                }

                // End-of-chapter full cached vs uncached replay parity check!
                const cachedRun = replayChat(chat, { ...opts, cache, tagCache });
                const cleanRun = replayChat(chat, opts);
                assert.deepEqual(cachedRun.state, cleanRun.state, `${sc.name} ch=${ch}: cached vs clean state parity`);
                assert.deepEqual(cachedRun.events, cleanRun.events, `${sc.name} ch=${ch}: cached vs clean events parity`);
                assert.deepEqual(cachedRun.battle, cleanRun.battle, `${sc.name} ch=${ch}: cached vs clean battle parity`);
                assertAllInvariants(cleanRun.state, `${sc.name} ch=${ch} final`);

                if (cleanRun.state.combat || cleanRun.state.gameOver) {
                    chat.push({
                        is_user: false,
                        mes: 'Chapter wrap.',
                        extra: { momentum_fixes: [parseFixCommand('revive'), parseFixCommand('end')] },
                    });
                    totalMessages += 1;
                }
                carry = snapshotState(replayChat(chat, opts).state);
                assert.ok(carry, `${sc.name} ch=${ch}: snapshotState succeeded`);
            }
        }

        // Adversarial 3,000-message malformed/chaotic fuzzing specifically targeting SHOOT, POS, TEAM SKILL, JOIN/LEAVE, SURRENDER, and GAME_OVER!
        const fuzzRng = makeRng(998877);
        const fPick = (arr) => arr[Math.floor(fuzzRng() * arr.length)];
        const weirdVals = [null, undefined, false, true, 0, -99, 1e9, NaN, '__proto__', 'constructor', 'ALL', 'Party', '*', '???', 'cover', 'far', 'near', 'flying', 'Mira (Medic)', 'Lyra [Scout, Sniper]', ''];
        const fuzzState = createState({ pcName: 'Kai', noGameOver: false, forgiving: true, maxCompanions: 4 });
        for (let i = 0; i < 3000; i++) {
            if (fuzzState.gameOver && i % 7 === 0) {
                applyMessage(fuzzState, { is_user: false, mes: 'revive', extra: { momentum_fixes: [{ op: 'revive' }] } }, i);
            }
            const v1 = fPick(weirdVals);
            const v2 = fPick(weirdVals);
            const isUser = i % 2 === 0;
            const mes = isUser
                ? fPick([
                      `[POS ${String(v1)}] [TEAM SKILL ${fPick(['Quick', 'Strong', 'Ultimate', 'Bad'])} (${String(v1)} + ${String(v2)}) → ${String(v2)}] Arcane Crossfire`,
                      `[TEAM SKILL Quick → ${String(v1)}] Combo`,
                      `[SHOOT → ${String(v1)}] Shot`,
                      `[POS ${String(v1)}] [FIGHT → ${String(v2)}] Strike`,
                      `[TALK → ${String(v1)}] Join us!`,
                      `[DEMAND SURRENDER → ${String(v1)}] Yield!`,
                  ])
                : fPick([
                      `Prose ${tag('ENCOUNTER', { ambush: v1, enemies: [{ name: 'Trap Mechanism', pos: v2 }, { name: String(v1), pos: 'cover' }] })}${tag('ATTACK', { attacker: 'Trap Mechanism', target: v2 })}`,
                      `Prose ${tag('POS', { target: v1, pos: v2 })}${tag('ENV', { objects: v1 ? [String(v1)] : [] })}${tag('OPTIONS', { actor: v1, options: [v1, v2] })}`,
                      `Prose ${tag('JOIN', { name: v1, level: v2, pos: v1 })}${tag('EQUIP', { item: v2, slot: 'ranged', atk: v1, target: v1 })}`,
                      `Prose ${tag('LEAVE', { name: v1 })}${tag('STATUS', { target: v2, status: fPick(['BOUND', 'SILENCED', 'GUARDED', v1]), turns: v2 })}`,
                      `Prose ${tag('SHOOT', { actor: v1, target: v2, verdict: v1, ranged: v2 })}${tag('SURRENDER', { verdict: fPick(['yields', 'refuses', v1]) })}`,
                      `Prose ${tag('SKILL', { actor: v1, team: [v1, v2], effect: v2, verdict: fPick(['clean', 'partial', 'fizzle', v1]), creative: true })}`,
                      i % 41 === 0 ? 'Trap springs!\n<!-- game_over -->' : ` Clash! ${tag('DEFEND', { target: v1, verdict: v2 })}`,
                  ]);
            applyMessage(fuzzState, { is_user: isUser, mes }, i);
            assertAllInvariants(fuzzState, `adversarial-fuzz-${i}`);
            totalMessages += 1;
        }

        assert.ok(totalMessages >= 10000, `Expected 10,000+ stress/fuzz messages, ran ${totalMessages}`);
        assert.ok(trapAmbushesRun >= 40, `Expected 40+ trap ambushes, ran ${trapAmbushesRun}`);
        assert.ok(shootActionsRun >= 80, `Expected 80+ SHOOT actions, ran ${shootActionsRun}`);
        assert.ok(freeMovesRun >= 100, `Expected 100+ free NEAR/FAR/COVER moves, ran ${freeMovesRun}`);
        assert.ok(teamSkills2Run >= 50, `Expected 50+ 2-member Team SKILLs, ran ${teamSkills2Run}`);
        assert.ok(teamSkills3PlusRun >= 20, `Expected 20+ 3+-member Team SKILLs, ran ${teamSkills3PlusRun}`);
        assert.ok(recruitsRun >= 30, `Expected 30+ recruits, ran ${recruitsRun}`);
        assert.ok(hudInteractionsRun >= 100, `Expected 100+ live HUD checks, ran ${hudInteractionsRun}`);
    } finally {
        removeHud();
        delete globalThis.document;
        delete globalThis.window;
        delete globalThis.CSS;
    }
});
