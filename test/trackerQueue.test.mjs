import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Exercise the real scheduler, timeline writes and tracker replay without a host or LLM.
const host = new Map([
    ['../../../../../script.js', 'export const extension_prompt_roles = {}, extension_prompt_types = {};'],
    ['../../../../extensions.js', 'export const getContext = () => globalThis.testTrackerContext;'],
    ['./worldUi.js', 'export function openCodex(){} export function openReply(){} export function removeWorldBar(){} export function renderWorldBar(){}'],
    ['./profileSwitcher.js', 'export const getConnectionProfiles = () => [];'],
]);
const hooks = registerHooks({
    resolve(specifier, context, next) {
        if (!context.parentURL?.endsWith('/worldTrackers.js') || !host.has(specifier)) return next(specifier, context);
        return { url: 'data:text/javascript,' + encodeURIComponent(host.get(specifier)), shortCircuit: true };
    },
});
const tracker = await import('../modules/worldTrackers.js').finally(() => hooks.deregister());

function start(t) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const settings = { enabled: true, world: { ...tracker.WORLD_DEFAULTS, enabled: true, tokenDefaults: 2, waitForUpdate: false } };
    const calls = [];
    let inCombat = false;
    const original = globalThis.document;
    globalThis.document = { body: { classList: { toggle() {} } } };
    const ctx = globalThis.testTrackerContext = {
        chat: [{ is_user: false, mes: 'At the docks.' }], chatMetadata: {}, id: 'voyage',
        getCurrentChatId() { return this.id; },
        async saveChat() {}, setExtensionPrompt() {},
        generateRaw({ prompt }) {
            return new Promise(resolve => calls.push({ prompt, finish: location => resolve(JSON.stringify({ scene: { location } })) }));
        },
    };
    t.after(() => {
        delete globalThis.testTrackerContext;
        if (original === undefined) delete globalThis.document;
        else globalThis.document = original;
    });
    tracker.initWorld(() => settings, { inCombat: () => inCombat });
    function arrive(place) {
        const message = { is_user: false, mes: 'Arrived at ' + place + '.' };
        ctx.chat.push({ is_user: true, mes: 'Travel.' }, message);
        tracker.onWorldMessageReceived(ctx.chat.length - 1, 'normal');
        t.mock.timers.tick(55);
        return message;
    }
    return { ctx, settings, calls, arrive, fight: () => { inCombat = true; } };
}

test('a busy tracker catches up once at the newest eligible reply and uses the preceding saved report', async t => {
    const { calls, arrive, settings } = start(t);
    const first = tracker.updateWorldNow();
    const middle = arrive('Bridge');
    const last = arrive('Inn');
    assert.equal(calls.length, 1);
    calls[0].finish('Dock');
    await first;
    assert.equal(calls.length, 2);
    assert.match(calls[1].prompt.at(-1).content, /Dock/);
    assert.match(calls[1].prompt.at(-1).content, /Arrived at Inn/);
    settings.world.waitForUpdate = true;
    const waiting = tracker.worldInterceptor([], 0, null, 'normal');
    calls[1].finish('Inn');
    await waiting;
    assert.equal(last.extra.momentum_world.update.scene.location, 'Inn');
    assert.ok(!middle.extra?.momentum_world);
    assert.equal(tracker.getWorldScene().location, 'Inn');
});

for (const [reason, change] of Object.entries({
    edit: ({ ctx }) => { ctx.chat.at(-1).mes = 'Other'; },
    swipe: ({ ctx }) => { ctx.chat.at(-1).swipe_id = 1; },
    deletion: ({ ctx }) => { ctx.chat.pop(); },
    switch: ({ ctx }) => { ctx.id = 'other'; ctx.chat = []; },
    manual: ({ settings }) => { settings.world.frequency = 0; },
    frequency: ({ settings }) => { settings.world.frequency = 2; },
    combat: ({ fight }) => fight(),
})) {
    test('queued tracker rechecks ' + reason + ' before sending', async t => {
        const session = start(t);
        const first = tracker.updateWorldNow();
        const queued = session.arrive('Inn');
        change(session);
        session.calls[0].finish('Dock');
        await first;
        assert.equal(session.calls.length, 1);
        assert.ok(!queued.extra?.momentum_world);
    });
}

test('a new chat can queue behind an old request without inheriting its update', async t => {
    const { ctx, calls, arrive, settings } = start(t);
    const stale = tracker.updateWorldNow();
    const old = ctx.chat[0];
    ctx.chat = [];
    ctx.id = 'home';
    const last = arrive('Garden');
    ctx.chat.push({ is_user: true, mes: 'Look around.' });
    settings.world.waitForUpdate = true;
    const waiting = tracker.worldInterceptor([], 0, null, 'normal');
    calls[0].finish('Dock');
    await stale;
    assert.equal(calls.length, 2);
    assert.doesNotMatch(calls[1].prompt.at(-1).content, /Dock/);
    calls[1].finish('Garden');
    await waiting;
    assert.ok(!old.extra?.momentum_world);
    assert.equal(last.extra.momentum_world.update.scene.location, 'Garden');
});

test('changing tracking options during a request preserves the old paused sections', async t => {
    const { ctx, calls, settings } = start(t);
    const update = tracker.updateWorldNow();
    settings.world.trackProfiles = false;
    calls[0].finish('Inn');
    await update;
    const message = ctx.chat[0];
    message.extra.momentum_world.update.npcs = [{ name: 'Mara', condition: 'awake' }];
    const refresh = tracker.updateWorldNow();
    calls[1].finish('Library');
    await refresh;
    assert.equal(message.extra.momentum_world.update.scene.location, 'Library');
    assert.equal(message.extra.momentum_world.update.npcs[0].condition, 'awake');
});
