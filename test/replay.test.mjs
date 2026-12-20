import assert from 'node:assert/strict';
import test from 'node:test';
import { replayChat } from '../modules/engine/core.js';
import { resolveEncounterRules } from '../modules/engine/encounters.js';
import { makeStored, replayWorld } from '../modules/trackers/core.js';

const ai = (mes) => ({ mes, is_user: false, extra: {} });
const user = (mes) => ({ mes, is_user: true, extra: {} });
const tag = (name, data) => `<!-- RPG_${name} ${JSON.stringify(data)} -->`;
const tracked = (mes, update) => {
    const message = ai(mes);
    message.extra.momentum_world = makeStored(message, update);
    return message;
};

// Use the extension's caches across calls and compare each result to a clean replay.
function checkedReplay(replay) {
    const caches = { cache: {}, tagCache: new WeakMap(), sheetCache: new WeakMap() };
    return (chat, options = {}) => {
        const result = replay(chat, { ...options, ...caches });
        assert.deepEqual(result, replay(chat, options));
        return result;
    };
}

test('combat reuses unchanged history without changing past HUD results or dice', () => {
    const play = checkedReplay(replayChat);
    const chat = [
        ai(tag('GOLD', { amount: 4 })),
        user('Enter'),
        ai(tag('ENCOUNTER', { enemies: [{ name: 'Moss', hp: 100 }] })),
        user('FIGHT'),
        ai(tag('FIGHT', { target: 'Moss', verdict: 'hit' })),
    ];
    const first = play(chat);
    const snapshot = structuredClone(first);
    assert.equal(play(chat), first);
    chat.push(user('Wait'), ai(tag('END', { outcome: 'truce' })));
    const next = play(chat);
    assert.ok(first.events.has(0));
    assert.equal(next.events.get(0), first.events.get(0));
    assert.deepEqual(first, snapshot);

    chat.at(-1).mes = tag('END', { outcome: 'escape' });
    play(chat);
    play(chat, { upTo: chat.length - 2 });
    play(chat);
    chat.splice(-2);
    play(chat);
    chat.splice(1, 1);
    play(chat);
    play(chat, { upTo: -1 });
    play(chat);
});

test('combat invalidates old edits, role changes, corrections and campaign settings', () => {
    const play = checkedReplay(replayChat);
    const chat = [ai(tag('GOLD', { amount: 2 })), ai('Hi'), user('Go'), ai('Ok')];
    const options = { pcName: 'Ari', carry: { gold: 10 } };
    play(chat, options);
    chat[0].mes = tag('GOLD', { amount: 7 });
    play(chat, options);
    chat[0].is_system = true; // hidden, still part of the story
    play(chat, options);
    chat[0].extra.type = 'comment';
    play(chat, options);
    chat[0].is_system = false;
    chat[0].is_user = true;
    play(chat, options);
    chat[1].extra.momentum_fixes = [{ op: 'hp', value: 12 }];
    play(chat, options);
    chat[1].extra.momentum_fixes[0].value = 5;
    play(chat, options);
    options.carry.gold = 30;
    play(chat, options);
    play(chat, { ...options, pcName: 'Rowan', baseMaxHp: 40, currency: 'GP' });
    const other = structuredClone(chat);
    other[1].mes = tag('JOIN', { name: 'June' });
    play(other, options);
});

test('saving an encounter, telling the AI and changing a roll invalidate the right turn', () => {
    const play = checkedReplay(replayChat);
    const chat = [user('Go'), ai(tag('ENCOUNTER', { enemies: [{ name: 'Moss' }] })), user('Wait'), ai('...')];
    const options = { encounters: resolveEncounterRules({ mode: 'custom', chance: 100, themes: 'Forest' }) };
    play(chat, options);
    chat[0].send_date = 'new seed';
    play(chat, options);
    const extra = chat[0].extra;
    extra.momentum_encounter = { hit: true, theme: 'Cave', tracked: true };
    assert.equal(play(chat, options).state.combat.theme, undefined);
    extra.momentum_enc_told = 0;
    assert.equal(play(chat, options).state.combat.theme, 'Cave');
    extra.momentum_encounter.theme = 'Sea';
    assert.equal(play(chat, options).state.combat.theme, 'Sea');
    play(chat, { encounters: null });
});

test('world checkpoints keep pending NPC evidence, reply counts and history boundaries', () => {
    const play = checkedReplay(replayWorld);
    const chat = ['Inn', 'Lake', 'Hill'].map((location) => tracked(location, { scene: { location, npcs: ['Pip'] } }));
    const first = play(chat);
    assert.equal(play(chat), first);
    chat.push(user('Hi'), tracked('Hello', { npcs: [{ name: 'Pip' }] }));
    assert.equal(play(chat).world.npcs[0].majorWhy, 'recurring');
    assert.deepEqual(first.world.npcs, []);
    play(chat, { skipStoredAt: 4 });
    play(chat);
    play(chat, { skipStoredAt: 0 });
    play(chat, { upTo: 2 });
    chat[1].mes = 'Edited';
    play(chat);
    chat[1].mes = 'Lake';
    chat[1].extra.momentum_world.update.scene.npcs = [];
    play(chat);
    chat.at(-1).extra.momentum_world = makeStored(chat.at(-1), { scene: { zone: 'Safe' } });
    play(chat);
    chat.splice(0, 1);
    play(chat);
    chat.length = 0;
    play(chat);
});

test('world checkpoints account for sheets, carried data, party and NPC pins', () => {
    const play = checkedReplay(replayWorld);
    const chat = [ai('<!-- **scene**:\n* Location: Bridge\n-->'), ai('Hello'), user('Go'), ai('Bye')];
    const options = { start: { npcs: [{ name: 'Pip' }] }, tiers: { party: [], pins: {} } };
    assert.equal(play(chat, options).world.scene.location, 'Bridge');
    play(chat, { ...options, readSheets: false });
    play(chat, options);
    options.tiers.party.push('Pip');
    play(chat, options);
    options.tiers.pins.pip = 'minor';
    play(chat, options);
    options.start.npcs.push({ name: 'Bram' });
    play(chat, options);
    chat[0].mes = chat[0].mes.replace('Bridge', 'Park');
    play(chat, options);
});
