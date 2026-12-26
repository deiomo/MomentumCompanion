import { createState, applyMessage, currentActor } from '../modules/engine/core.js';
import assert from 'node:assert/strict';
const tag = (name, body) => '<!-- RPG_' + name + ' ' + JSON.stringify(body) + ' -->';
function fight(cls, n, skills, seed) {
    let i = seed * 200;
    const state = createState({ pcName: 'Kai' });
    const send = (mes, is_user = false) => applyMessage(state, { mes, is_user }, i++);
    if (n > 1) send(tag('JOIN', { name: 'Rin' }) + tag('JOIN', { name: 'Sal' }));
    send(tag('ENCOUNTER', { class: cls, enemies: ['Guard'] }));
    while (state.combat) {
        const c = state.combat;
        assert.ok(c.round < 50 && i < seed * 200 + 199);
        const a = currentActor(state);
        if (a) {
            const strong = skills && a.momentum >= 50;
            send(strong ? '[SKILL Strong → Guard] Driving blow' : '[FIGHT → Guard]', true);
            const result = strong
                ? tag('SKILL', { name: 'Driving blow', effect: 'damage', verdict: 'clean' })
                : tag('FIGHT', { verdict: 'hit' });
            const target = state.party[(c.round - 1) % n].name;
            send(result + (c.acted.length === n - 1 ? tag('ATTACK', { attacker: 'Guard', target }) : ''));
        } else {
            const target = c.attacks[0].hits[0].name;
            // Keep this offense benchmark at clean defense without recycling the same declaration.
            const move = ['parry high', 'sidestep left', 'duck low', 'dodge right'][c.round % 4];
            send(move, true);
            send(tag('DEFEND', { target, verdict: 'clean', move }));
        }
        assert.ok(state.party.every((m) => m.momentum >= 0 && m.momentum <= 100 && m.hp >= 0 && m.hp <= m.maxHp));
    }
    assert.equal(state.aftermath.outcome, 'victory');
    return state.aftermath.recap.rounds;
}
for (const [cls, size] of [
    ['NORMAL BATTLE', 1],
    ['MINI-BOSS', 1],
    ['BOSS', 3],
]) {
    for (const skills of [false, true]) {
        const a = Array.from({ length: 1000 }, (_, i) => fight(cls, size, skills, i));
        console.log(
            cls,
            size,
            skills ? 'Strong when affordable' : 'FIGHT only',
            (a.reduce((x, y) => x + y, 0) / a.length).toFixed(2),
        );
    }
}
