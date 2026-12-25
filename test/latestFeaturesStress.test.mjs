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
    eligibleTalkPartners,
    activeEnemies,
    canMoveToPosition,
    previewOutcome,
    previewSurvival,
    previewDamageBreakdown,
    previewDefenseBreakdown,
    makeRng,
    getMemberLv,
    getMaxCompanions,
    getMaxEnemies,
    equippedItems,
    skillAttackMode,
} from '../modules/engine/core.js';
import * as R from '../modules/engine/rules.js';
import { buildStatePrompt } from '../modules/engine/prompt.js';
import { renderHud, removeHud } from '../modules/engineHud.js';

const tag = (name, data = {}) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;

const ALL_NSFW_STATUS_SET = new Set([
    ...R.NSFW_PARTY_BUFFS,
    ...R.NSFW_PARTY_DEBUFFS,
    ...R.NSFW_ENEMY_STATUSES,
]);

const SFW_FORBIDDEN_PROMPT_RE =
    /\b(ALLURING|AROUSED|ON-THE-EDGE|STRIPPED|APHRODISIAC|HYPNOTIZED|EDGED|SHAMED|SENSITIVE|MOUNTED|SUBMISSIVE|LUST-DRUNK|TEASED|OVERSTIMULATED|SMITTEN|SATISFIED|ENTHRALLED|UNDRESSED|Relentless Pin|Break Will)\b/;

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
                if (n == null) continue;
                const child = typeof n === 'string' ? Object.assign(new FakeEl('#text'), { _text: n }) : n;
                child.parentElement = this;
                this.children.push(child);
            }
        }
        appendChild(n) {
            this.append(n);
            return n;
        }
        prepend(...nodes) {
            for (let i = nodes.length - 1; i >= 0; i--) {
                const n = nodes[i];
                if (n == null) continue;
                const child = typeof n === 'string' ? Object.assign(new FakeEl('#text'), { _text: n }) : n;
                child.parentElement = this;
                this.children.unshift(child);
            }
        }
        replaceChildren(...nodes) {
            this.children = [];
            this._text = '';
            this.append(...nodes);
        }
        remove() {
            if (!this.parentElement) return;
            this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
            this.parentElement = null;
        }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, []);
            this.listeners.get(type).push(fn);
        }
        removeEventListener() {}
        focus() {}
        select() {}
        getBoundingClientRect() {
            return { left: 20, top: 20, width: 360, height: 420, right: 380, bottom: 440 };
        }
        contains(target) {
            if (target === this) return true;
            return this.children.some((c) => c.contains?.(target));
        }
        closest(sel) {
            let cur = this;
            while (cur) {
                if (matchesSelector(cur, sel)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        querySelector(sel) {
            return this.querySelectorAll(sel)[0] ?? null;
        }
        querySelectorAll(sel) {
            const out = [];
            const walk = (node) => {
                for (const c of node.children) {
                    if (c.tagName !== '#TEXT') {
                        if (matchesSelector(c, sel)) out.push(c);
                        walk(c);
                    }
                }
            };
            walk(this);
            return out;
        }
    }

    function matchesSelector(el, sel) {
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
        return el.tagName === sel.toUpperCase();
    }

    const body = new FakeEl('body');
    const form = new FakeEl('form');
    form.id = 'send_form';
    const ta = new FakeEl('textarea');
    ta.id = 'send_textarea';
    form.append(ta);
    body.append(form);

    const doc = {
        body,
        createElement: (t) => new FakeEl(t),
        getElementById: (id) => (body.id === id ? body : body.querySelector(`#${id}`)),
        querySelector: (sel) => body.querySelector(sel),
        querySelectorAll: (sel) => body.querySelectorAll(sel),
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    const win = {
        innerWidth: 1440,
        innerHeight: 900,
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    return { doc, win };
}

function assertStateInvariants(state, label = '') {
    const ctx = label ? `[${label}] ` : '';
    assert.ok(Number.isInteger(state.level) && state.level >= 1, `${ctx}valid state.level`);
    assert.ok(Number.isFinite(state.xp) && state.xp >= 0, `${ctx}valid state.xp`);
    const maxComp = getMaxCompanions(state);
    assert.ok(state.party.length >= 1 && state.party.length <= 1 + maxComp, `${ctx}party size within cap`);

    for (const m of state.party) {
        assert.ok(Number.isInteger(m.hp) && m.hp >= 0 && m.hp <= m.maxHp, `${ctx}${m.name} HP ${m.hp}/${m.maxHp}`);
        assert.ok(Number.isInteger(m.momentum) && m.momentum >= 0 && m.momentum <= 100, `${ctx}${m.name} Momentum ${m.momentum}`);
        assert.equal(m.downed, m.hp === 0, `${ctx}${m.name} downed flag matches HP===0`);
        assert.ok(['near', 'far', 'cover'].includes(m.pos ?? 'near'), `${ctx}${m.name} valid pos`);
        for (const [st, turns] of Object.entries(m.statuses ?? {})) {
            assert.ok(Number.isInteger(turns) && turns > 0, `${ctx}${m.name} positive status duration ${st}=${turns}`);
            if (!state.nsfw) {
                assert.equal(ALL_NSFW_STATUS_SET.has(st), false, `${ctx}NSFW status ${st} leaked onto ${m.name} in SFW mode`);
            }
        }
        for (const eq of equippedItems(m)) {
            if (!state.nsfw) {
                if (eq.inflict) {
                    assert.equal(ALL_NSFW_STATUS_SET.has(eq.inflict), false, `${ctx}NSFW inflict ${eq.inflict} on ${eq.name} in SFW`);
                }
                for (const r of eq.resist ?? []) {
                    assert.equal(ALL_NSFW_STATUS_SET.has(r), false, `${ctx}NSFW resist ${r} on ${eq.name} in SFW`);
                }
            }
        }
    }

    for (const item of state.inventory) {
        assert.ok(item.qty > 0, `${ctx}positive inventory qty on ${item.name}`);
        if (!state.nsfw) {
            if (item.status) assert.equal(ALL_NSFW_STATUS_SET.has(item.status), false, `${ctx}NSFW buff item ${item.status} in SFW`);
            if (item.inflict) assert.equal(ALL_NSFW_STATUS_SET.has(item.inflict), false, `${ctx}NSFW inflict ${item.inflict} in SFW`);
            for (const r of item.resist ?? []) {
                assert.equal(ALL_NSFW_STATUS_SET.has(r), false, `${ctx}NSFW resist ${r} in SFW`);
            }
        }
    }

    if (state.combat) {
        const c = state.combat;
        const foes = activeEnemies(state);
        assert.ok(foes.length <= getMaxEnemies(state), `${ctx}active enemies within cap`);
        const hasCover = R.hasCoverProps(c.env);
        if (c.env !== null && !hasCover) {
            for (const m of state.party) {
                if (!m.downed) assert.notEqual(m.pos, 'cover', `${ctx}${m.name} not in cover without props`);
            }
            for (const e of foes) {
                assert.notEqual(e.pos, 'cover', `${ctx}${e.name} not in cover without props`);
            }
        }
        const standing = state.party.filter((m) => !m.downed);
        if (standing.length > 0) {
            assert.ok(standing.some((m) => (m.pos ?? 'near') !== 'far'), `${ctx}standing party never stranded all in FAR`);
        }
        if (foes.length > 0) {
            assert.ok(foes.some((e) => (e.pos ?? 'near') !== 'far'), `${ctx}active foes never stranded all in FAR`);
        }
        for (const e of c.enemies) {
            assert.ok(Number.isInteger(e.hp) && e.hp >= 0 && e.hp <= e.maxHp, `${ctx}enemy ${e.name} HP ${e.hp}/${e.maxHp}`);
            if (!e.statuses?.PROVOKED) {
                assert.equal(e.provokedBy, undefined, `${ctx}dangling provokedBy on ${e.name}`);
            }
            if (!e.statuses?.SMITTEN) {
                assert.equal(e.smittenBy, undefined, `${ctx}dangling smittenBy on ${e.name}`);
            }
            for (const [st, turns] of Object.entries(e.statuses ?? {})) {
                assert.ok(Number.isInteger(turns) && turns > 0, `${ctx}${e.name} positive status ${st}=${turns}`);
                if (!state.nsfw) {
                    assert.equal(ALL_NSFW_STATUS_SET.has(st), false, `${ctx}NSFW enemy status ${st} on ${e.name} in SFW`);
                }
            }
        }
    }

    const prompt = buildStatePrompt(state);
    assert.ok(typeof prompt === 'string' && prompt.length > 20, `${ctx}prompt generated`);
    if (!state.nsfw) {
        assert.doesNotMatch(prompt, SFW_FORBIDDEN_PROMPT_RE, `${ctx}SFW prompt leaked NSFW token:\n${prompt}`);
        assert.doesNotMatch(prompt, /one pins, blinds, chills, strips,/i, `${ctx}SFW prompt leaked strips wording`);
    }
}

test('obscure edge cases: DISARMED freeform chat-box fallback, DISARMED melee SKILL mode, and mixed melee+ranged Team SKILL OVERWATCH', () => {
    const s = createState({ pcName: 'Aiko', forgiving: true });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { is_user, mes }, idx++);

    // Equip ONLY a ranged pistol (no melee weapon), open combat with cover, and inflict DISARMED (1 full round after fresh) on Aiko
    send(
        tag('GIVE', { item: 'Glock 19', equip: true }) +
            tag('JOIN', { name: 'Kai' }) +
            tag('EQUIP', { target: 'Kai', slot: 'weapon', item: 'Katana', atk: 4 }) +
            tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Armored Enforcer', pos: 'cover', guarded: true }] }) +
            tag('ENV', { objects: ['Concrete barrier'], factors: [] }) +
            tag('STATUS', { target: 'Aiko', status: 'DISARMED', turns: 1 }),
    );
    const aiko = s.party[0];
    const kai = s.party[1];
    const foe = s.combat.enemies[0];
    assert.equal(aiko.equipment.ranged?.name, 'Glock 19');
    assert.equal(aiko.equipment.weapon, null);
    assert.equal(aiko.statuses.DISARMED, 1);

    // 1. Freeform chat-box input while DISARMED & ranged-only must NOT stall on invalid SHOOT!
    const evFreeform = send('I lunge across the concrete and slam my elbow into the Armored Enforcer!', true);
    assert.equal(s.combat.pending.invalid, undefined, 'DISARMED freeform brawl should not be marked invalid');
    assert.equal(s.combat.pending.action, 'FIGHT', 'DISARMED ranged-only combatant falls back to unarmed FIGHT');
    assert.equal(evFreeform.some((e) => /cannot use SHOOT/i.test(e.text)), false);

    // Even typing "I try to shoot him!" in freeform falls back to unarmed FIGHT with an info note instead of locking the turn
    send('I try to shoot the Armored Enforcer!', true);
    assert.equal(s.combat.pending.invalid, undefined);
    assert.equal(s.combat.pending.action, 'FIGHT');

    // Explicit bracket [SHOOT] still properly warns & rejects
    send('[Aiko SHOOT → Armored Enforcer]', true);
    assert.equal(s.combat.pending.invalid, true);

    // Resume with freeform punch -> resolves turn cleanly with 0 weapon ATK bonus
    send('I rush in and punch the Armored Enforcer!', true);
    foe.maxHp = 80;
    foe.hp = 80;
    s.combat.pending.roll = 4;
    const fightForecast = previewDamageBreakdown(s);
    const expectedPunch = fightForecast.targets[0].outcomes.find((o) => o.verdict === 'hit').damage;
    send(tag('FIGHT', { actor: 'Aiko', target: 'Armored Enforcer', verdict: 'hit' }));
    assert.equal(80 - foe.hp, expectedPunch, 'DISARMED unarmed punch dealt exact 0-gear forecast damage');

    // 2. DISARMED ranged-only character using a melee SKILL ("Flying dropkick") uses melee mode (not ranged cover x0.65)
    // Finish round 1 (fresh DISARMED stays at 1 entering round 2)
    send('[Kai DEFEND]', true);
    send(tag('ATTACK', { attacker: 'Armored Enforcer', name: 'Baton Swing', target: 'Kai' }));
    send('Block with katana', true);
    send(tag('DEFEND', { results: [{ attacker: 'Armored Enforcer', target: 'Kai', verdict: 'clean', move: 'katana parry' }] }));

    // Round 2: Aiko still has 1t DISARMED; give her 25M + OVERWATCH and move enemy back to COVER
    aiko.momentum = 30;
    aiko.pos = 'far';
    foe.pos = 'cover';
    delete foe.statuses.GUARDED;
    send(tag('STATUS', { target: 'Aiko', status: 'OVERWATCH', turns: 2 }));
    assert.equal(skillAttackMode(aiko, 'Flying dropkick to his chest'), 'melee', 'DISARMED dropkick is melee, not ranged');
    send('[SKILL Quick → Armored Enforcer] Aiko: Flying dropkick to his chest', true);
    s.combat.pending.roll = 4;
    const dropkickPreview = previewDamageBreakdown(s).targets[0].outcomes.find((o) => o.verdict === 'clean').damage;
    const hpBeforeDropkick = foe.hp;
    send(tag('SKILL', { actor: 'Aiko', name: 'Flying Dropkick', effect: 'damage', targets: ['Armored Enforcer'], verdict: 'clean' }));
    assert.equal(hpBeforeDropkick - foe.hp, dropkickPreview, 'DISARMED melee SKILL matched forecast without ranged cover penalty');
    assert.equal(aiko.statuses.OVERWATCH, 2, 'OVERWATCH was NOT consumed by a DISARMED melee dropkick');
    assert.equal(aiko.pos, 'near', 'Melee SKILL pulled Aiko into NEAR');

    // End round 2 so Aiko's DISARMED expires!
    send('[Kai DEFEND]', true);
    send(tag('ATTACK', { attacker: 'Armored Enforcer', name: 'Baton Swing', target: 'Kai' }));
    send('Sidestep baton', true);
    send(tag('DEFEND', { results: [{ attacker: 'Armored Enforcer', target: 'Kai', verdict: 'clean', move: 'sidestepped' }] }));
    assert.equal(aiko.statuses.DISARMED, undefined, 'DISARMED expired cleanly');

    // 3. Mixed Melee (Garrick, primary actor!) + Ranged (Mira, holds OVERWATCH!) Team SKILL!
    const s2 = createState({ pcName: 'Garrick', forgiving: true });
    let idx2 = 0;
    const send2 = (mes, is_user = false) => applyMessage(s2, { is_user, mes }, idx2++);
    send2(
        tag('EQUIP', { target: 'Garrick', slot: 'weapon', item: 'Warhammer', atk: 5 }) +
            tag('JOIN', { name: 'Mira' }) +
            tag('EQUIP', { target: 'Mira', slot: 'ranged', item: 'Sniper Rifle', atk: 6 }) +
            tag('ENCOUNTER', { class: 'BOSS', enemies: [{ name: 'Iron Juggernaut', pos: 'cover', guarded: true }] }) +
            tag('ENV', { objects: ['Steel bunker'], factors: [] }) +
            tag('STATUS', { target: 'Mira', status: 'OVERWATCH', turns: 2 }),
    );
    s2.party[0].momentum = 50;
    s2.party[1].momentum = 50;
    const boss = s2.combat.enemies[0];
    boss.maxHp = 120;
    boss.hp = 120;

    // Garrick (melee Warhammer) initiates Team SKILL with Mira (ranged Sniper Rifle + OVERWATCH)!
    send2('[TEAM SKILL Strong (Garrick + Mira) → Iron Juggernaut] Warhammer breach & sniper headshot', true);
    s2.combat.pending.roll = 4;
    s2.combat.pending.teamRolls = [4, 5];
    const teamForecast = previewDamageBreakdown(s2).targets[0].outcomes.find((o) => o.verdict === 'clean').damage;

    // Compare against without OVERWATCH to prove Mira's OVERWATCH actually boosted & pierced GUARDED!
    delete s2.party[1].statuses.OVERWATCH;
    const noOwForecast = previewDamageBreakdown(s2).targets[0].outcomes.find((o) => o.verdict === 'clean').damage;
    s2.party[1].statuses.OVERWATCH = 2;
    assert.ok(teamForecast > noOwForecast, `Ranged partner's OVERWATCH boosted mixed Team SKILL (${teamForecast} > ${noOwForecast})`);

    send2(
        tag('SKILL', {
            actor: 'Garrick',
            team: ['Garrick', 'Mira'],
            name: 'Breach & Snipe',
            effect: 'damage',
            targets: ['Iron Juggernaut'],
            verdict: 'clean',
        }),
    );
    assert.equal(120 - boss.hp, teamForecast, 'Mixed Team SKILL dealt exact forecast damage with ranged partner OVERWATCH');
    assert.equal(s2.party[1].statuses.OVERWATCH, undefined, "Ranged partner Mira's OVERWATCH was consumed after firing");
});

test('obscure edge cases: exact SKILL survival lock boundary and multi-attacker stateful previewDefenseBreakdown parity', () => {
    // 1. Boundary test: clean SKILL deals 6 damage to 7 HP enemy (6 < 7, even though 6 * 1.25 = 8 >= 7).
    // Must lock SURVIVAL LOCK + VITAL-AIM REDIRECT and deal exact 6 damage even when AI emits creative:true!
    const s = createState({ pcName: 'Aiko', forgiving: true });
    let idx = 0;
    const send = (mes, is_user = false) => applyMessage(s, { is_user, mes }, idx++);
    send(
        tag('EQUIP', { target: 'Aiko', slot: 'ranged', item: 'Makarov PM', atk: 2 }) +
            tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Vault Officer' }] }),
    );
    const officer = s.combat.enemies[0];
    officer.maxHp = 20;
    officer.hp = 7;
    s.party[0].momentum = 25;

    send('[SKILL Quick → Vault Officer] Aiko: snap headshot between the eyes', true);
    s.combat.pending.roll = 1; // base = 1 + 1 + 2 = 4; Quick x1.5 = 6 damage (< 7 HP!)
    assert.equal(previewOutcome(s), null, '6 max damage vs 7 HP cannot kill');
    assert.deepEqual(previewSurvival(s), { targets: ['Vault Officer'] }, 'SURVIVAL LOCK triggers at 6 dmg vs 7 HP');
    const prompt = buildStatePrompt(s);
    assert.match(prompt, /SURVIVAL LOCK: Vault Officer SURVIVES this turn/);
    assert.match(prompt, /VITAL-AIM REDIRECT/);
    assert.doesNotMatch(prompt, /clean\+creative/);

    send(
        tag('SKILL', {
            actor: 'Aiko',
            name: 'Snap Shot',
            effect: 'damage',
            targets: ['Vault Officer'],
            verdict: 'clean',
            creative: true,
        }) + tag('ATTACK', { attacker: 'Vault Officer', name: 'Pistol Shot', target: 'Aiko' }),
    );
    assert.equal(officer.hp, 1, 'clean + creative:true dealt exact 6 damage (7 -> 1 HP), matching forecast 100%');

    // 2. Multi-attacker Defense Forecast Parity (WARDED + DEFEND guard + BRACED + COVER flush + SUNDERED + combo!)
    const makeMultiDefState = () => {
        const st = createState({ pcName: 'Aiko', forgiving: true });
        let i = 0;
        const step = (m, u = false) => applyMessage(st, { is_user: u, mes: m }, i++);
        step(
            tag('ENCOUNTER', {
                class: 'MINI-BOSS',
                enemies: [{ name: 'Scout' }, { name: 'Breacher' }, { name: 'Rifleman' }],
            }) +
                tag('ENV', { objects: ['Concrete half-wall'], factors: [] }) +
                tag('POS', { target: 'Aiko', pos: 'cover' }) +
                tag('STATUS', { target: 'Aiko', status: 'WARDED', turns: 2 }) +
                tag('STATUS', { target: 'Aiko', status: 'BRACED', turns: 2 }),
        );
        st.party[0].hp = 18;
        step('[Aiko DEFEND]', true); // sets aiko.guard = true
        step(
            // Attack 1: 0-damage status toss (consumes WARDED!)
            tag('ATTACK', { attacker: 'Scout', name: 'Flashbang Toss', target: 'Aiko', damage: false }) +
                // Attack 2: heavy melee smash (consumes DEFEND + BRACED, flushes COVER on full, inflicts SUNDERED!)
                tag('ATTACK', { attacker: 'Breacher', name: 'Heavy Hammer Smash', target: 'Aiko' }) +
                // Attack 3: ranged burst (hits un-braced, un-guarded, SUNDERED x1.35 Aiko!)
                tag('ATTACK', { attacker: 'Rifleman', name: 'Rifle Burst', target: 'Aiko' }),
        );
        return { st, step };
    };

    // Trajectory A: all 'full'
    const fullRun = makeMultiDefState();
    const forecastFull = previewDefenseBreakdown(fullRun.st);
    assert.equal(forecastFull.length, 2, '2 damaging rows forecast after 0-dmg tactical primer');
    assert.equal(forecastFull[0].priorHits, 0);
    assert.equal(forecastFull[1].priorHits, 1);
    const defPrompt = buildStatePrompt(fullRun.st);
    assert.match(defPrompt, /cumulative if prior hit also land/);

    fullRun.step('Stand there', true);
    fullRun.step(
        tag('DEFEND', {
            results: [
                { attacker: 'Scout', target: 'Aiko', verdict: 'full', move: 'stood still' },
                { attacker: 'Breacher', target: 'Aiko', verdict: 'full', move: 'stood still' },
                { attacker: 'Rifleman', target: 'Aiko', verdict: 'full', move: 'stood still' },
            ],
        }),
    );
    assert.equal(
        fullRun.st.party[0].hp,
        forecastFull[1].full.hpLeft,
        `Multi-attacker all-full final HP (${fullRun.st.party[0].hp}) matched previewDefenseBreakdown (${forecastFull[1].full.hpLeft})`,
    );

    // Trajectory B: all 'glancing'
    const glanceRun = makeMultiDefState();
    const forecastGlance = previewDefenseBreakdown(glanceRun.st);
    glanceRun.step('Brace low', true);
    glanceRun.step(
        tag('DEFEND', {
            results: [
                { attacker: 'Scout', target: 'Aiko', verdict: 'glancing', move: 'squinted behind wall' },
                { attacker: 'Breacher', target: 'Aiko', verdict: 'glancing', move: 'angled shoulder' },
                { attacker: 'Rifleman', target: 'Aiko', verdict: 'glancing', move: 'tucked low' },
            ],
        }),
    );
    assert.equal(
        glanceRun.st.party[0].hp,
        forecastGlance[1].glancing.hpLeft,
        `Multi-attacker all-glancing final HP (${glanceRun.st.party[0].hp}) matched previewDefenseBreakdown (${forecastGlance[1].glancing.hpLeft})`,
    );
});

test('obscure edge cases: NSFW -> SFW campaign carry-over firewall, CONCEALED vs SMITTEN/PROVOKED, and non-weapon firearm attachments', () => {
    // 1. Play Chapter 1 in NSFW mode with NSFW weapon inflict, NSFW ward charm, and NSFW buff potion
    const ch1 = createState({ pcName: 'Aiko', nsfw: true, forgiving: true });
    let idx = 0;
    applyMessage(
        ch1,
        {
            is_user: false,
            mes:
                tag('GIVE', { item: 'Siren Whip', slot: 'weapon', atk: 4, inflict: 'TEASED', equip: true }) +
                tag('GIVE', { item: 'Modest Ribbon', slot: 'accessory', def: 1, resist: ['STRIPPED', 'AROUSED', 'BLEEDING'], equip: true }) +
                tag('GIVE', { item: 'Allure Perfume', status: 'ALLURING', qty: 2 }),
        },
        idx++,
    );
    assert.equal(ch1.party[0].equipment.weapon.inflict, 'TEASED');
    assert.deepEqual(ch1.party[0].equipment.accessory.resist, ['STRIPPED', 'AROUSED', 'BLEEDING']);
    assert.equal(ch1.inventory[0].status, 'ALLURING');

    const carry = snapshotState(ch1);
    assert.ok(carry);

    // Chapter 2: User turns NSFW Battles OFF (nsfw: false)!
    const { state: ch2 } = replayChat(
        [
            {
                is_user: false,
                mes:
                    // Adversarially try to inject NSFW gear & statuses & 2-enemy battle in SFW mode!
                    tag('GIVE', { item: 'Succubus Crop', slot: 'weapon', atk: 3, inflict: 'OVERSTIMULATED', resist: ['SUBMISSIVE'] }) +
                    tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Pointman' }, { name: 'Breacher' }] }),
            },
        ],
        { pcName: 'Aiko', nsfw: false, carry },
    );
    assert.equal(ch2.party[0].equipment.weapon.inflict, null, 'Carried NSFW weapon inflict stripped in SFW mode');
    assert.deepEqual(ch2.party[0].equipment.accessory.resist, ['BLEEDING'], 'Carried NSFW resists stripped while SFW BLEEDING kept');
    const carriedPerfume = ch2.inventory.find((i) => i.name === 'Allure Perfume');
    assert.equal(carriedPerfume.status, null, 'Carried NSFW item buff stripped in SFW mode');
    const crop = ch2.inventory.find((i) => i.name === 'Succubus Crop');
    assert.equal(crop.inflict, null, 'Explicit NSFW inflict blocked in SFW mode');
    assert.deepEqual(crop.resist, [], 'Explicit NSFW resist blocked in SFW mode');
    assertStateInvariants(ch2, 'NSFW->SFW carry firewall');

    // 2. CONCEALED stealth hides a SMITTEN / PROVOKED target while visible allies stand
    const stealth = createState({ pcName: 'Aiko', nsfw: true, forgiving: true });
    let sIdx = 0;
    const sendS = (m, u = false) => applyMessage(stealth, { is_user: u, mes: m }, sIdx++);
    sendS(
        tag('JOIN', { name: 'Garrick' }) +
            tag('ENCOUNTER', { class: 'MINI-BOSS', enemies: [{ name: 'Siren Duelist' }] }),
    );
    sendS('[TALK/ACT → Siren Duelist] Aiko: wink and blow a kiss', true);
    sendS(
        tag('TALK', { actor: 'Aiko', target: 'Siren Duelist', act: 'Blow a kiss', verdict: 'meaningful' }) +
            tag('STATUS', { target: 'Siren Duelist', status: 'SMITTEN', turns: 1 }),
    );
    const siren = stealth.combat.enemies[0];
    assert.equal(siren.smittenBy, 'Aiko');

    // Now conceal Aiko before Garrick finishes the player phase!
    stealth.party[0].statuses.CONCEALED = 2;
    sendS('[Garrick DEFEND]', true);
    const stealthPrompt = buildStatePrompt(stealth);
    assert.match(stealthPrompt, /"target":"Garrick"/, 'attackExamples prefill skips CONCEALED Aiko in favor of visible Garrick');
    sendS(tag('ATTACK', { attacker: 'Siren Duelist', name: 'Love Lash', target: 'Aiko' }));
    assert.equal(stealth.combat.attacks[0].hits[0].name, 'Garrick', 'doAttack redirected away from CONCEALED beloved Aiko to visible Garrick');

    // Tick through 2 rounds to verify SMITTEN (1t fresh) expiry cleans up smittenBy
    sendS('Parry lash', true);
    sendS(tag('DEFEND', { results: [{ attacker: 'Siren Duelist', target: 'Garrick', verdict: 'clean', move: 'shield block' }] }));
    sendS('[Aiko DEFEND]', true);
    sendS('Wait', false);
    sendS('[Garrick DEFEND]', true);
    sendS(tag('ATTACK', { attacker: 'Siren Duelist', name: 'Love Lash', target: 'Garrick' }));
    sendS('Sidestep', true);
    sendS(tag('DEFEND', { results: [{ attacker: 'Siren Duelist', target: 'Garrick', verdict: 'clean', move: 'sidestep' }] }));
    assert.equal(siren.statuses.SMITTEN, undefined);
    assert.equal(siren.smittenBy, undefined, 'smittenBy cleaned up when SMITTEN ticked down to 0');

    // 3. Firearm attachments, cases, ammo, and non-weapon tools never auto-slot on bare RPG_GIVE
    const loot = createState({ pcName: 'Aiko' });
    const nonWeapons = [
        'Rifle Scope',
        'Pistol Suppressor',
        'Handgun Case',
        'Rifle Sling',
        'Spare Glock Magazine',
        '12-Gauge Shotgun Shells',
        'Water Gun',
        'Glue Gun',
        'Plastic Knife',
        'Butter Knife',
    ];
    applyMessage(
        loot,
        {
            is_user: false,
            mes:
                nonWeapons.map((item) => tag('GIVE', { item })).join('') +
                tag('GIVE', { item: 'Leather Sling' }) +
                tag('GIVE', { item: 'Combat Knife' }) +
                tag('GIVE', { item: 'Glock 19' }) +
                tag('GIVE', { item: 'Mossberg 500 Shotgun' }) +
                tag('GIVE', { item: 'Barrett .50 Cal Sniper' }),
        },
        0,
    );
    for (const nw of nonWeapons) {
        const found = loot.inventory.find((i) => i.name === nw);
        assert.ok(found, `Found ${nw}`);
        assert.equal(found.slot, undefined, `"${nw}" must NOT auto-slot as weapon/gear`);
    }
    const sling = loot.inventory.find((i) => i.name === 'Leather Sling');
    const knife = loot.inventory.find((i) => i.name === 'Combat Knife');
    const glock = loot.inventory.find((i) => i.name === 'Glock 19');
    const shotgun = loot.inventory.find((i) => i.name === 'Mossberg 500 Shotgun');
    const sniper = loot.inventory.find((i) => i.name === 'Barrett .50 Cal Sniper');
    assert.equal(sling.slot, 'ranged', 'Real "Leather Sling" weapon still auto-slots as ranged');
    assert.equal(knife.slot, 'weapon');
    assert.equal(glock.slot, 'ranged');
    assert.equal(shotgun.slot, 'ranged');
    assert.equal(sniper.slot, 'ranged');
    assert.ok(knife.atk <= glock.atk && glock.atk < shotgun.atk && shotgun.atk < sniper.atk, 'Caliber scaling monotonic: knife <= pistol < shotgun < sniper');
});

test('obscure edge cases: newly expanded non-elemental SKILL & enemy combos and firefight cover vs reworded tells', () => {
    // 1. Verify expanded inflected matchers across SFW & NSFW synergies and approach classifier
    assert.equal(R.classifySkillApproach('Electrify the wet grate').key, 'SHOCK');
    assert.equal(R.classifySkillApproach('Incinerate the oil slick').key, 'FIRE');
    assert.equal(R.classifySkillApproach('Magnetize his gauntlet').key, 'CONTROL');
    assert.equal(R.inferSkillStatus('Electrify his armor', { isBuff: false }), 'SHOCKED');
    assert.equal(
        R.detectSkillSynergy({ target: { statuses: { 'OFF-BALANCE': 1 } }, skillText: 'Grapple and yank his leg out' })?.id,
        'TAKEDOWN',
    );
    assert.equal(
        R.detectSkillSynergy({ target: { statuses: { SUPPRESSED: 1 } }, skillText: 'Cleave and explosive breach through cover' })?.id,
        'PIN_AND_FLANK',
    );
    assert.equal(
        R.detectSkillSynergy({ target: { statuses: { BLEEDING: 2 } }, skillText: 'Lunge forward and pierce deep' })?.id,
        'DEEPEN_WOUND',
    );
    assert.equal(
        R.detectSkillSynergy({ target: { statuses: { MARKED: 2 } }, skillText: 'Loose a volley of arrows to penetrate armor' })?.id,
        'WEAKPOINT_BREACH',
    );
    assert.equal(
        R.detectSkillSynergy({ target: { statuses: { BLINDED: 1 } }, skillText: 'Flurry of rapid strikes' })?.id,
        'FLASH_AND_CLEAR',
    );

    assert.equal(
        R.detectEnemyAttackSynergy({ member: { statuses: { SUPPRESSED: 1 } }, attackName: 'Bayonet Cleave' })?.id,
        'PIN_AND_FLANK',
    );
    assert.equal(
        R.detectEnemyAttackSynergy({ member: { statuses: { BLEEDING: 1 } }, attackName: 'Riposte Lunge' })?.id,
        'DEEPEN_WOUND',
    );
    assert.equal(
        R.detectEnemyAttackSynergy({ member: { statuses: { BLINDED: 1 } }, attackName: 'Rifle Volley' })?.id,
        'FLASH_AND_CLEAR',
    );
    assert.equal(
        R.detectEnemyAttackSynergy({ member: { statuses: { MOUNTED: 1 } }, attackName: 'Teasing Fondle & Straddle', nsfw: true })?.id,
        'RELENTLESS_PIN',
    );
    assert.equal(
        R.detectEnemyAttackSynergy({ member: { statuses: { SUBMISSIVE: 1 } }, attackName: 'Dominate & Humiliate', nsfw: true })?.id,
        'BREAK_WILL',
    );

    // 2. Firefight cover exemption vs reworded directional dive tell
    const s = createState({ pcName: 'Aiko', forgiving: true });
    let idx = 0;
    const send = (m, u = false) => applyMessage(s, { is_user: u, mes: m }, idx++);
    send(
        tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Rifleman' }] }) +
            tag('ENV', { objects: ['Concrete pillar', 'Steel desk'], factors: [] }),
    );
    // 3 consecutive rounds of logical cover against un-flanked gunfire stay CLEAN even if AI writes identical move summary "ducked behind cover"
    const coverInputs = [
        'I drop low behind the concrete pillar!',
        'I shift behind the steel desk to block his line of fire!',
        'I press flat behind the base of the concrete pillar!',
    ];
    for (const inp of coverInputs) {
        send('[Aiko DEFEND]', true);
        send(tag('ATTACK', { attacker: 'Rifleman', name: 'Rifle Burst', target: 'Aiko' }));
        send(inp, true);
        const hpBefore = s.party[0].hp;
        send(tag('DEFEND', { results: [{ attacker: 'Rifleman', target: 'Aiko', verdict: 'clean', move: 'ducked behind cover' }] }));
        assert.equal(s.party[0].hp, hpBefore, `Distinct firefight cover "${inp}" stayed clean (0 damage)`);
    }

    // Now test reworded directional tell ("I dive to the left!" -> "I throw myself leftward!")
    send('[Aiko DEFEND]', true);
    send(tag('ATTACK', { attacker: 'Rifleman', name: 'Bayonet Slash', target: 'Aiko' }));
    send('I dive to the left!', true);
    send(tag('DEFEND', { results: [{ attacker: 'Rifleman', target: 'Aiko', verdict: 'clean', move: 'dived left' }] }));

    send('[Aiko DEFEND]', true);
    send(tag('ATTACK', { attacker: 'Rifleman', name: 'Bayonet Thrust', target: 'Aiko' }));
    send('I throw myself leftward out of the way!', true);
    const habitPrompt = buildStatePrompt(s, { playerMessage: 'I throw myself leftward out of the way!' });
    assert.match(habitPrompt, /REPEATED tactic matching "dived left".*same move\/direction disguised in new wording/);

    // 3. Identical-wording maintained hard cover ("I stay behind the concrete wall." x2) vs Flank / Flanking / Breaching / Explosive parity
    const runMaintainedCoverCase = (secondAttackName, secondInput = 'I stay behind the concrete wall.') => {
        const st = createState({ pcName: 'Aiko', forgiving: true });
        let i = 0;
        const step = (m, u = false) => applyMessage(st, { is_user: u, mes: m }, i++);
        step(
            tag('ENCOUNTER', { class: 'NORMAL BATTLE', enemies: [{ name: 'Rifleman' }] }) +
                tag('ENV', { objects: ['Concrete wall'], factors: [] }),
        );
        // Round 1: take/hold cover behind concrete wall
        step('[Aiko SKIP]', true);
        step(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Rifleman', name: 'Rifle Burst', target: 'Aiko' }));
        step('I stay behind the concrete wall.', true);
        step(
            tag('DEFEND', {
                results: [{ attacker: 'Rifleman', target: 'Aiko', verdict: 'clean', move: 'stay behind concrete wall', varied: true }],
            }),
        );
        assert.equal(st.party[0].hp, 20);
        const momAfterRound1 = st.party[0].momentum;

        // Round 2: repeat exact same message against secondAttackName
        step('[Aiko SKIP]', true);
        step(tag('SKIP', {}) + tag('ATTACK', { attacker: 'Rifleman', name: secondAttackName, target: 'Aiko' }));
        step(secondInput, true);
        const prompt2 = buildStatePrompt(st, { playerMessage: secondInput });
        step(
            tag('DEFEND', {
                results: [{ attacker: 'Rifleman', target: 'Aiko', verdict: 'clean', move: 'stay behind concrete wall', varied: true }],
            }),
        );
        return { hp: st.party[0].hp, momGain: st.party[0].momentum - momAfterRound1, prompt2 };
    };

    // Identical wording against un-flanked gunfire: 20 HP (0 damage), NO "REPEATED tactic" prompt scolding, and NO +5 varied bonus farming (+15 clean, not +20)
    const maintained = runMaintainedCoverCase('Rifle Burst');
    assert.equal(maintained.hp, 20, 'Identical maintained hard cover against un-flanked gunfire preserves all 20 HP');
    assert.equal(maintained.momGain, 15, 'Identical maintained cover earns normal +15 clean Momentum without farming +5 varied bonus');
    assert.match(maintained.prompt2, /Habit check: maintained cover in firefight.*DO NOT penalize holding logical hard cover/);
    assert.doesNotMatch(maintained.prompt2, /Habit check: REPEATED tactic/);

    // Both "Flank Rifle Burst" AND "Flanking Rifle Burst" (plus Breaching / Explosive / Flushing) break static cover identically -> 16 HP!
    const flankExact = runMaintainedCoverCase('Flank Rifle Burst');
    const flankingInflected = runMaintainedCoverCase('Flanking Rifle Burst');
    const breachingInflected = runMaintainedCoverCase('Breaching Shotgun Blast');
    const explosiveInflected = runMaintainedCoverCase('Explosive Rifle Shell');
    const flushingInflected = runMaintainedCoverCase('Flushing Burst');
    assert.equal(flankExact.hp, 16, 'Flank Rifle Burst downgrades static cover to glancing (16 HP)');
    assert.equal(flankingInflected.hp, 16, 'Flanking Rifle Burst matches Flank Rifle Burst (16 HP)');
    assert.equal(breachingInflected.hp, 16, 'Breaching Shotgun Blast breaks static cover exemption (16 HP)');
    assert.equal(explosiveInflected.hp, 16, 'Explosive Rifle Shell breaks static cover exemption (16 HP)');
    assert.equal(flushingInflected.hp, 16, 'Flushing Burst breaks static cover exemption (16 HP)');
    assert.match(flankingInflected.prompt2, /Habit check: REPEATED tactic/);

    // Bare 1-word lazy "cover" stub does NOT get a maintained-cover free pass
    const bareLazy = runMaintainedCoverCase('Rifle Burst', 'cover');
    assert.equal(bareLazy.hp, 16, 'Bare 1-word "cover" repeat is still downgraded');
});

test('4,800-message multi-chapter SFW/NSFW stress test exercises all 65 statuses, combos, weapon calibers, freeform chat, forecasts, and carry-over', () => {
    const { doc, win } = makeFakeDom();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;
    globalThis.window = win;
    const SETTINGS = [
        { seed: 101, nsfw: false, nextNsfw: false, mode: 'gunfight', freeformRate: 0.45 },
        { seed: 202, nsfw: false, nextNsfw: true, mode: 'martial', freeformRate: 0.35 },
        { seed: 303, nsfw: true, nextNsfw: false, mode: 'nsfw_to_sfw', freeformRate: 0.4 },
        { seed: 404, nsfw: true, nextNsfw: true, mode: 'lewd_dungeon', freeformRate: 0.3 },
        { seed: 505, nsfw: false, nextNsfw: false, mode: 'elemental', freeformRate: 0.5 },
        { seed: 606, nsfw: false, nextNsfw: false, mode: 'pure_freeform', freeformRate: 0.95 },
        { seed: 707, nsfw: true, nextNsfw: false, mode: 'pure_freeform_nsfw', freeformRate: 0.9 },
        { seed: 808, nsfw: false, nextNsfw: false, mode: 'tactical_squad', freeformRate: 0.25 },
    ];

    const WEAPON_POOL = [
        { item: 'Combat Knife' },
        { item: 'Switchblade' },
        { item: 'Glock 19' },
        { item: 'Makarov PM' },
        { item: 'Mossberg 500 Shotgun' },
        { item: 'Tactical M4A1 Carbine' },
        { item: 'Masterwork Katana' },
        { item: 'Barrett .50 Cal Sniper' },
        { item: 'Spec-Ops Railgun' },
        { item: 'Kevlar Ballistic Vest' },
        { item: 'Insulated Storm Cloak' },
        { item: 'Spare Rifle Magazine' },
        { item: 'Rifle Scope' },
        { item: 'First-Aid Bandage', heal: 12 },
        { item: 'Smelling Salts', cure: true, heal: 5 },
    ];

    const NSFW_LOOT = [
        { item: 'Siren Whip', slot: 'weapon', inflict: 'TEASED', equip: true },
        { item: 'Modest Charm', slot: 'accessory', resist: ['STRIPPED', 'AROUSED'], equip: true },
        { item: 'Allure Perfume', status: 'ALLURING', qty: 2 },
    ];

    const SFW_ENEMY_ATTACKS = [
        'Suppressing Burst',
        'Flanking Shotgun Breach',
        'Flashbang Toss',
        'Disarming Baton Sweep',
        'Concussive Grenade Slam',
        'Serrated Bayonet Slash',
        'Grapple Tackle',
        'Frost Bolt',
        'Arc Taser Jolt',
        'Incendiary Torch Sweep',
        'Heavy Maul Crush',
    ];

    const NSFW_ENEMY_ATTACKS = [
        ...SFW_ENEMY_ATTACKS,
        'Pinning Straddle Mount',
        'Dominant Heel Command',
        'Skirt Rip Grab',
        'Teasing Feather Caress',
        'Cruel Edging Denial',
        'Humiliating Collar Taunt',
        'Siren Hypno Gaze',
        'Sweet Aphrodisiac Mist',
        'Crop Spank',
    ];

    const PLAYER_SKILL_MOVES = [
        'Arc lightning jolt across the wet floor',
        'Ignite the oil barrel beneath them',
        'Heavy warhammer slam to shatter their stance',
        'Sweep and yank their legs into a takedown',
        'Flank around the pillar with a buckshot breach',
        'Lunge forward with a deep serrated slash',
        'Quickdraw sniper shot straight to the weakpoint',
        'Blindside strike from the smoke shadow',
    ];

    let totalMessages = 0;
    let forecastChecks = 0;
    let defenseForecastChecks = 0;
    let hudRenders = 0;

    try {
        for (const cfg of SETTINGS) {
            const rng = makeRng(cfg.seed);
            const pick = (arr) => arr[Math.floor(rng() * arr.length)];
            let carry = null;

            // 2 chapters per seed x 300 messages = 600 messages per seed x 8 seeds = 4,800 messages!
            for (let chapter = 0; chapter < 2; chapter++) {
                const chapterNsfw = chapter === 0 ? cfg.nsfw : cfg.nextNsfw;
                const chat = [];
                const replayOpts = {
                    pcName: 'Aiko',
                    nsfw: chapterNsfw,
                    forgiving: true,
                    noGameOver: true,
                    ambushes: rng() < 0.35,
                    enemyTraits: true,
                    maxCompanions: 4,
                    ...(carry ? { carry } : {}),
                };
                const cache = new Map();
                let { state } = replayChat(chat, { ...replayOpts, cache });
                assertStateInvariants(state, `seed=${cfg.seed} ch=${chapter} init`);

                const pushMsg = (is_user, mes) => {
                    const idx = chat.length;
                    const msg = { is_user, mes };
                    chat.push(msg);
                    const events = applyMessage(state, msg, idx);
                    totalMessages++;
                    assertStateInvariants(state, `seed=${cfg.seed} ch=${chapter} msg=${idx}`);

                    if (totalMessages % 45 === 0) {
                        const cached = replayChat(chat, { ...replayOpts, cache }).state;
                        const fresh = replayChat(chat, replayOpts).state;
                        assert.equal(cached.level, fresh.level);
                        assert.equal(cached.xp, fresh.xp);
                        assert.equal(cached.gold, fresh.gold);
                        assert.equal(Boolean(cached.combat), Boolean(fresh.combat));
                        assert.deepEqual(
                            cached.party.map((m) => ({ name: m.name, hp: m.hp, maxHp: m.maxHp, m: m.momentum, pos: m.pos, st: m.statuses })),
                            fresh.party.map((m) => ({ name: m.name, hp: m.hp, maxHp: m.maxHp, m: m.momentum, pos: m.pos, st: m.statuses })),
                            `Cached replay parity at seed=${cfg.seed} ch=${chapter} msg=${idx}`,
                        );
                    }
                    if (totalMessages % 60 === 0) {
                        renderHud(state, {
                            enabled: true,
                            collapsed: false,
                            layout: 'floating',
                            skin: pick(['classic', 'slate', 'duskfall']),
                            battleLength: 'adaptive_short',
                            battleDensity: 'light',
                            send: () => {},
                            onToggle: () => {},
                        });
                        hudRenders++;
                    }
                    return events;
                };

            const COMPANIONS = ['Kai', 'Mira', 'Garrick'];

            while (chat.length < 300) {
                if (!state.combat) {
                    // Story beat: recruit, loot, rest, or start a battle!
                    pushMsg(true, pick(['We push deeper into the sector.', 'Search the armory.', 'Check on the squad.']));
                    if (chat.length >= 300) break;

                    const tags = [];
                    if (state.party.length < 3 && rng() < 0.45) {
                        const recruit = COMPANIONS.find((c) => !state.party.some((m) => m.name === c));
                        if (recruit) tags.push(tag('JOIN', { name: recruit }));
                    }
                    if (rng() < 0.55) {
                        const drop = chapterNsfw && rng() < 0.3 ? pick(NSFW_LOOT) : pick(WEAPON_POOL);
                        const targetMember = pick(state.party);
                        tags.push(
                            tag('GIVE', {
                                ...drop,
                                ...(rng() < 0.6 && !drop.heal && !drop.cure && !drop.status
                                    ? { equip: targetMember.name }
                                    : {}),
                            }),
                        );
                    }
                    if (state.party.some((m) => m.hp < m.maxHp * 0.5 || m.wounded) && rng() < 0.4) {
                        tags.push(tag('REST', {}));
                    }
                    if (chat.length < 275 && rng() < 0.75) {
                        const cls = pick(['NORMAL BATTLE', 'NORMAL BATTLE', 'MINI-BOSS', 'BOSS']);
                        const foeCount = 1 + Math.floor(rng() * 3);
                        const enemies = [];
                        for (let f = 0; f < foeCount; f++) {
                            enemies.push({
                                name: `${pick(['Unit Guard', 'Shock Trooper', 'Frost Stalker', 'Siren Assassin', 'Breacher'])} ${String.fromCharCode(65 + f)}`,
                                pos: pick(['near', 'cover', 'far']),
                                ...(rng() < 0.25 ? { guarded: true } : {}),
                                ...(rng() < 0.2 ? { cleave: true } : {}),
                            });
                        }
                        const envProps = pick([
                            { objects: ['Concrete pillar', 'Oil barrel'], factors: ['Wet floor'] },
                            { objects: ['Steel desk', 'Crate stack'], factors: ['Flickering lights'] },
                            { objects: [], factors: ['Open corridor'] },
                        ]);
                        tags.push(tag('ENCOUNTER', { class: cls, enemies }), tag('ENV', envProps));
                    }
                    pushMsg(false, `The corridor shifts ahead. ${tags.join('')}`);
                    continue;
                }

                const c = state.combat;
                if (c.phase === 'enemy') {
                    // Ambush opening enemy turn
                    const attackers = activeEnemies(state).filter((e) => !e.statuses.STUNNED && !e.statuses.FEAR);
                    const standing = state.party.filter((m) => !m.downed);
                    const atkTags = attackers.map((e) =>
                        tag('ATTACK', {
                            attacker: e.name,
                            name: pick(chapterNsfw ? NSFW_ENEMY_ATTACKS : SFW_ENEMY_ATTACKS),
                            target: pick(standing).name,
                        }),
                    );
                    pushMsg(false, `Ambush! ${atkTags.join('')}`);
                    continue;
                }

                if (c.phase === 'defense') {
                    const defForecast = previewDefenseBreakdown(state);
                    const uniformMode = rng() < 0.3 ? 'full' : rng() < 0.5 ? 'glancing' : null;
                    const coverDefense = rng() < 0.4;
                    const userDefText = coverDefense
                        ? `I drop behind cover angle #${chat.length} to block the fire!`
                        : `I weave and parry pattern #${chat.length}!`;
                    pushMsg(true, userDefText);
                    if (chat.length >= 300) break;

                    const results = [];
                    for (const atk of c.attacks) {
                        for (const hit of atk.hits) {
                            const v = uniformMode ?? pick(['clean', 'glancing', 'counter', 'full']);
                            results.push({
                                attacker: atk.attacker,
                                target: hit.name,
                                verdict: v,
                                move:
                                    !uniformMode && coverDefense
                                        ? 'ducked behind cover'
                                        : `tactic-${chat.length}-${hit.name}`,
                                varied: rng() < 0.4,
                            });
                        }
                    }

                    const hasBacklineShiftRisk =
                        state.party.filter((m) => !m.downed).length > 1 &&
                        state.party.some((m) => !m.downed && m.pos === 'far');
                    const canVerifyExactDef = Boolean(uniformMode && defForecast?.length && !hasBacklineShiftRisk);

                    const defEvents = pushMsg(false, `The exchange clashes across the room! ${tag('DEFEND', { results })}`);

                    if (canVerifyExactDef && !state.gameOver) {
                        const lastRowByTarget = new Map();
                        for (const row of defForecast) lastRowByTarget.set(row.target, row);
                        if (state.combat) {
                            for (const [tName, row] of lastRowByTarget.entries()) {
                                const mem = state.party.find((m) => m.name === tName);
                                if (mem) {
                                    // Account for any round-start BLEEDING / BURNING / POISONED / APHRODISIAC / REGENERATING ticks
                                    // that fired in startNextRound immediately after defense impact settled!
                                    let roundTickDelta = 0;
                                    for (const ev of defEvents) {
                                        if (!ev?.text?.startsWith(`${tName} `)) continue;
                                        const bleedM = ev.text.match(/bled for (\d+) damage/);
                                        if (bleedM) roundTickDelta += Number(bleedM[1]);
                                        const tickM = ev.text.match(/took (\d+) from (?:BURNING|POISONED|APHRODISIAC)/);
                                        if (tickM) roundTickDelta += Number(tickM[1]);
                                        const regenM = ev.text.match(/regenerated (\d+) HP/);
                                        if (regenM) roundTickDelta -= Number(regenM[1]);
                                    }
                                    // If a round-start DoT itself downed the survivor from >0 post-impact HP to 0, mem.hp is 0
                                    const postImpactHp = mem.hp + roundTickDelta;
                                    const expectedHp = row[uniformMode].hpLeft;
                                    if (!(mem.hp === 0 && roundTickDelta > 0 && expectedHp <= roundTickDelta)) {
                                        assert.equal(
                                            postImpactHp,
                                            expectedHp,
                                            `Defense forecast ${uniformMode} parity for ${tName}: postImpact ${postImpactHp} (hp=${mem.hp}, tick=${roundTickDelta}) vs forecast ${expectedHp}`,
                                        );
                                    }
                                    defenseForecastChecks++;
                                }
                            }
                        } else if (state.aftermath?.outcome === 'defeat') {
                            // Party wipe (either on impact or round-start DoT immediately following impact)
                            defenseForecastChecks++;
                        }
                    }
                    continue;
                }

                // Player phase!
                const actor = currentActor(state);
                const foes = activeEnemies(state);
                if (!actor || !foes.length) break;
                const targetFoe = pick(foes);
                const useFreeform = rng() < cfg.freeformRate;
                const hasRanged = Boolean(actor.equipment?.ranged?.name) && !actor.statuses.DISARMED;
                const partners = eligibleTeamPartners(state, actor);
                const talkPartners = eligibleTalkPartners(state, actor);

                let userCmd = '';
                if (!actor.statuses.SILENCED && actor.momentum >= 50 && partners.length >= 1 && partners[0].momentum >= 50 && rng() < 0.25) {
                    const partner = partners[0];
                    const move = pick(PLAYER_SKILL_MOVES);
                    userCmd = useFreeform
                        ? `Together with ${partner.name}, I unleash a combined ${move} on ${targetFoe.name}!`
                        : `[TEAM SKILL Strong (${actor.name} + ${partner.name}) → ${targetFoe.name}] ${actor.name} + ${partner.name}: ${move}`;
                } else if (!actor.statuses.SILENCED && actor.momentum >= 25 && rng() < 0.45) {
                    const move = pick(PLAYER_SKILL_MOVES);
                    if (rng() < 0.25) {
                        const buffChoice = pick(
                            chapterNsfw
                                ? ['OVERWATCH', 'WARDED', 'ALLURING', 'FOCUSED', 'RIPOSTE', 'SHIELDED']
                                : ['OVERWATCH', 'WARDED', 'FOCUSED', 'RIPOSTE', 'SHIELDED', 'CONCEALED'],
                        );
                        userCmd = `[SKILL Quick → ${actor.name}] ${actor.name}: ${buffChoice.toLowerCase()} stance`;
                    } else {
                        userCmd = useFreeform
                            ? `I unleash a special ${move} against ${targetFoe.name}!`
                            : `[SKILL Quick → ${targetFoe.name}] ${actor.name}: ${move}`;
                    }
                } else if (rng() < 0.16) {
                    if (talkPartners.length >= 1 && rng() < 0.4) {
                        userCmd = `[TEAM TALK/ACT (${actor.name} + ${talkPartners[0].name}) → ${targetFoe.name}] Stand down right now!`;
                    } else {
                        userCmd = useFreeform
                            ? `I shout to ${targetFoe.name}, asking why they are fighting!`
                            : `[TALK/ACT → ${targetFoe.name}] ${actor.name} ${rng() < 0.35 ? 'Check' : 'Lower your weapon!'}`;
                    }
                } else if (hasRanged && rng() < 0.65) {
                    const movePre =
                        canMoveToPosition(state, actor, 'cover').ok && rng() < 0.3 ? '[MOVE cover] ' : '';
                    userCmd = useFreeform
                        ? `I aim and shoot ${targetFoe.name}!`
                        : `${movePre}[${actor.name} SHOOT → ${targetFoe.name}]`;
                } else {
                    userCmd = useFreeform
                        ? `I rush in and strike ${targetFoe.name}!`
                        : `[${actor.name} FIGHT → ${targetFoe.name}]`;
                }

                pushMsg(true, userCmd);
                if (chat.length >= 300) break;

                const p = state.combat?.pending;
                if (!p || p.invalid) {
                    // Recover cleanly with a guaranteed valid basic command
                    pushMsg(true, `[${actor.name} DEFEND]`);
                    if (chat.length >= 300) break;
                }

                const livePending = state.combat.pending;
                const dmgForecast = previewDamageBreakdown(state);
                const survivalLock = previewSurvival(state);
                const outcomeLock = previewOutcome(state);

                const aiTags = [];
                let chosenVerdict = null;
                let trackedTargetName = null;
                let expectedHpLeft = null;

                if (livePending.action === 'FIGHT' || livePending.action === 'SHOOT') {
                    chosenVerdict = pick(['glancing', 'hit', 'critical']);
                    const tName = livePending.target || targetFoe.name;
                    const row = dmgForecast?.targets?.find((r) => r.name === tName);
                    if (row && !row.dodged) {
                        trackedTargetName = row.name;
                        expectedHpLeft = row.outcomes.find((o) => o.verdict === chosenVerdict)?.hpLeft ?? null;
                        if (survivalLock?.targets?.includes(row.name)) {
                            assert.ok(expectedHpLeft > 0, 'SURVIVAL LOCK target must have > 0 forecast HP');
                        }
                    }
                    aiTags.push(tag('FIGHT', { actor: actor.name, target: tName, verdict: chosenVerdict }));
                } else if (livePending.action === 'SKILL') {
                    const isSelfBuff = livePending.target === actor.name;
                    if (isSelfBuff) {
                        const buffChoice = pick(
                            chapterNsfw
                                ? ['OVERWATCH', 'WARDED', 'ALLURING', 'FOCUSED', 'RIPOSTE', 'BRACED']
                                : ['OVERWATCH', 'WARDED', 'FOCUSED', 'RIPOSTE', 'BRACED', 'CONCEALED'],
                        );
                        aiTags.push(
                            tag('SKILL', {
                                actor: actor.name,
                                name: 'Tactical Stance',
                                effect: 'buff',
                                buff: buffChoice,
                                targets: [actor.name],
                                verdict: 'clean',
                            }),
                        );
                    } else {
                        chosenVerdict = pick(['partial', 'clean']);
                        const tName = livePending.target || targetFoe.name;
                        const row = dmgForecast?.targets?.find((r) => r.name === tName);
                        if (row && !livePending.targetFlexible) {
                            trackedTargetName = row.name;
                            expectedHpLeft = row.outcomes.find((o) => o.verdict === chosenVerdict)?.hpLeft ?? null;
                            if (survivalLock?.targets?.includes(row.name)) {
                                assert.ok(expectedHpLeft > 0, 'SKILL SURVIVAL LOCK target must have > 0 forecast HP');
                            }
                            if (outcomeLock && chosenVerdict === 'clean' && outcomeLock.cleanKills.includes(row.name)) {
                                assert.equal(expectedHpLeft, 0, 'OUTCOME PREVIEW cleanKill matches 0 forecast HP');
                            }
                        }
                        const riderPool = chapterNsfw
                            ? ['DISARMED', 'SUPPRESSED', 'SHOCKED', 'OFF-BALANCE', 'BLEEDING', 'MARKED', 'TEASED', 'SMITTEN', 'OVERSTIMULATED']
                            : ['DISARMED', 'SUPPRESSED', 'SHOCKED', 'OFF-BALANCE', 'BLEEDING', 'MARKED', 'BLINDED', 'CHILLED', 'POISONED'];
                        aiTags.push(
                            tag('SKILL', {
                                actor: actor.name,
                                ...(livePending.team ? { team: livePending.team } : {}),
                                name: 'Tactical Strike',
                                effect: 'damage',
                                targets: [tName],
                                verdict: chosenVerdict,
                                creative: rng() < 0.5,
                                ...(rng() < 0.4 ? { status: pick(riderPool) } : {}),
                            }),
                        );
                    }
                } else if (livePending.action === 'TALK') {
                    aiTags.push(
                        tag('TALK', {
                            actor: actor.name,
                            ...(livePending.team ? { team: livePending.team } : {}),
                            target: targetFoe.name,
                            act: livePending.description || 'Appeal',
                            verdict: /^check\b/i.test(livePending.description || '')
                                ? 'check'
                                : pick(['minor', 'meaningful', 'breakthrough']),
                        }),
                    );
                    if (rng() < 0.35) {
                        aiTags.push(
                            tag('STATUS', {
                                target: targetFoe.name,
                                status: pick(chapterNsfw ? ['FLUSTERED', 'DISARMED', 'SMITTEN', 'TEASED'] : ['FLUSTERED', 'DISARMED', 'PROVOKED', 'DISTRACTED']),
                                turns: 2,
                            }),
                        );
                    }
                }

                // Determine if enemy attacks are due after this player action
                const actingCount = Array.isArray(livePending.team) && livePending.team.length >= 2 ? livePending.team.length : 1;
                const willEndPlayerPhase = waitingMembers(state).length <= actingCount;
                if (willEndPlayerPhase) {
                    const standing = state.party.filter((m) => !m.downed);
                    for (const foe of activeEnemies(state)) {
                        if (foe.name === trackedTargetName && expectedHpLeft === 0) continue;
                        if (foe.statuses.STUNNED || foe.statuses.FEAR) continue;
                        if (rng() < 0.12) {
                            aiTags.push(tag('ATTACK', { attacker: foe.name, name: 'Weapon Jam', kind: 'skip' }));
                        } else if (rng() < 0.18) {
                            aiTags.push(
                                tag('ATTACK', {
                                    attacker: foe.name,
                                    name: pick(['Radio Backup Call', 'Take Cover & Brace', 'Flashbang Pin']),
                                    target: pick(standing).name,
                                    damage: false,
                                }),
                            );
                        } else {
                            aiTags.push(
                                tag('ATTACK', {
                                    attacker: foe.name,
                                    name: pick(chapterNsfw ? NSFW_ENEMY_ATTACKS : SFW_ENEMY_ATTACKS),
                                    target: foe.cleave && standing.length > 1 && rng() < 0.35 ? 'ALL' : pick(standing).name,
                                }),
                            );
                        }
                    }
                }

                const roundBeforeAction = c.round;
                const actionEvents = pushMsg(false, `Action resolves! ${aiTags.join('')}`);

                // Verify exact player damage forecast parity!
                if (trackedTargetName && expectedHpLeft !== null) {
                    const postFoe = c.enemies.find((e) => e.name === trackedTargetName);
                    if (postFoe) {
                        let foeTickDelta = 0;
                        if (c.round > roundBeforeAction) {
                            for (const ev of actionEvents) {
                                if (!ev?.text) continue;
                                if (ev.text.startsWith(`${trackedTargetName} `)) {
                                    const b = ev.text.match(/bled for (\d+) damage/);
                                    if (b) foeTickDelta += Number(b[1]);
                                    const t = ev.text.match(/took (\d+) from (?:BURNING|POISONED)/);
                                    if (t) foeTickDelta += Number(t[1]);
                                }
                                const wildSelf = ev.text.match(
                                    new RegExp(`^${trackedTargetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is CONFUSED and hits itself for (\\d+)\\.`),
                                );
                                if (wildSelf) foeTickDelta += Number(wildSelf[1]);
                            }
                        }
                        assert.equal(
                            postFoe.hp + foeTickDelta,
                            expectedHpLeft,
                            `Forecast parity failed on ${livePending.action} (${chosenVerdict}) vs ${trackedTargetName}: actual ${postFoe.hp} (+tick ${foeTickDelta}) != forecast ${expectedHpLeft}`,
                        );
                        forecastChecks++;
                    }
                }
            }

            // Settle combat if mid-fight at chapter boundary so snapshotState can carry into next chapter
            if (state.combat) {
                state.combat = null;
            }
            carry = snapshotState(state);
            assert.ok(carry, 'snapshotState succeeded at chapter boundary');
        }
    }
    } finally {
        removeHud();
        globalThis.document = prevDoc;
        globalThis.window = prevWin;
    }

    assert.ok(totalMessages >= 4800, `Expected >= 4800 stress messages, ran ${totalMessages}`);
    assert.ok(forecastChecks >= 500, `Expected >= 500 verified player forecast checks, ran ${forecastChecks}`);
    assert.ok(defenseForecastChecks >= 80, `Expected >= 80 verified multi-hit defense forecast checks, ran ${defenseForecastChecks}`);
    assert.ok(hudRenders >= 70, `Expected >= 70 HUD renders, ran ${hudRenders}`);
});
