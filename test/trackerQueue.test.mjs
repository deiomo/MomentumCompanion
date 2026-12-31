import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Exercise the real scheduler, timeline writes and tracker replay without a host or LLM.
const host = new Map([
    ['../../../../../script.js', 'export const extension_prompt_roles = {}, extension_prompt_types = {};'],
    ['../../../../extensions.js', 'export const getContext = () => globalThis.testTrackerContext;'],
    ['./worldUi.js', 'export function openCodex(_, options){globalThis.testTrackerContext.codex = options} export function openReply(){} export function removeWorldBar(){} export function renderWorldBar(){}'],
    ['./profileSwitcher.js', 'export const getConnectionProfiles = () => globalThis.testTrackerContext.profiles ?? []; export const getActiveConnectionProfileId = () => globalThis.testTrackerContext.selectedProfile ?? "";'],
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
            return new Promise(resolve => calls.push({ prompt, finish: (location, npcs, extra = {}) => resolve(JSON.stringify({ scene: { location }, npcs, ...extra })) }));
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

const reveal = 'Sparrow is Mara Vale.';
const answer = JSON.stringify({ decision: 'same', confidence: 0.99, public: true, message: 1, quote: reveal });
const suspects = [{ name: 'Sparrow', role: 'Pilot' }, { name: 'Mara Vale', nickname: 'Sparrow' }];

function reviewSession(t) {
    const session = start(t);
    const { ctx, calls, settings } = session;
    ctx.profiles = [{ name: 'Reviewer', id: 'review' }, { name: 'Other', id: 'other' }];
    ctx.chat = [{ mes: reveal, is_user: false }, { mes: 'The ship lands.', is_user: false }];
    const reviews = [], fixes = [], warnings = [];
    const original = globalThis.toastr;
    globalThis.toastr = { warning: text => warnings.push(text), info() {} };
    t.after(() => {
        if (original === undefined) delete globalThis.toastr;
        else globalThis.toastr = original;
    });
    ctx.ConnectionManagerRequestService = {
        sendRequest(profile, messages, maxTokens, options) {
            return new Promise((finish, fail) => reviews.push({ profile, messages, maxTokens, options, finish, fail }));
        },
    };
    session.combat = false;
    tracker.initWorld(() => settings, {
        inCombat: () => session.combat,
        onFix: async batch => {
            fixes.push(batch);
            ctx.chat.at(-1).extra.momentum_fixes = batch.fixes;
            return true;
        },
    });
    tracker.showCodex();
    session.begin = () => {
        const update = tracker.updateWorldNow();
        calls.at(-1).finish('Hangar', suspects);
        return update;
    };
    return Object.assign(session, { reviews, fixes, warnings });
}

test('AI auto-merge supports explicit profile overrides, one call on the selected profile and one undoable batch', async t => {
    const { ctx, begin, reviews, fixes, calls } = reviewSession(t);
    assert.equal(ctx.codex.autoMerge(), true);
    assert.equal(ctx.codex.mergeProfile(), '');
    assert.equal(ctx.codex.setMergeProfile('nonexistent'), false);
    await begin();
    assert.equal(reviews.length, 0);
    assert.equal(ctx.codex.setMergeProfile('review'), true);
    assert.equal(ctx.codex.autoMerge(), true);
    assert.equal(ctx.codex.mergeProfile(), 'review');
    tracker.showCodex();
    assert.equal(reviews.length, 0);
    const update = begin();
    await new Promise(setImmediate);
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].profile, 'review');
    assert.equal(reviews[0].options.includePreset, false);
    assert.equal(JSON.parse(reviews[0].messages[1].content).profiles.length, 2);
    reviews[0].finish({ content: answer });
    assert.equal(await update, true);
    assert.equal(calls.length, 2);
    assert.equal(fixes.length, 1);
    assert.equal(fixes[0].op, 'mergeProfiles');
    const [fix] = fixes[0].fixes;
    assert.equal(fix.from, 'Sparrow');
    assert.equal(fix.to, 'Mara Vale');
    assert.equal(fix.automatic, true);
    assert.equal(fix.aiReview.message, 1);
    assert.equal(ctx.codex.corrections()[0].fix, fix);
});

for (const [reason, change] of Object.entries({
    'older edit': ({ctx}) => { ctx.chat[0].mes = 'Sparrow flies.'; },
    hidden: ({ctx}) => { ctx.chat[0].is_system = true; },
    swipe: ({ctx}) => { ctx.chat[0].swipe_id = 1; },
    deletion: ({ctx}) => { ctx.chat.pop(); },
    'new turn': ({ctx}) => { ctx.chat.push({ is_user: true, mes: 'Go on.' }); },
    'manual edit': ({ctx}) => { ctx.chat[1].extra.momentum_fixes = [{ op: 'codex', action: 'edit' }]; },
    'chat switch': ({ctx}) => { ctx.chat = [...ctx.chat]; ctx.id = 'another'; },
    'profile removed': ({ctx}) => { ctx.profiles = []; },
    'profile changed': ({ctx}) => ctx.codex.setMergeProfile('other'),
    'opt out': ({ctx}) => ctx.codex.setMergeProfile(''),
    'tracker paused': ({settings}) => { settings.world.trackProfiles = false; },
    combat: session => { session.combat = true; },
})) {
    test('late duplicate review discarded after ' + reason, async t => {
        const session = reviewSession(t);
        session.ctx.codex.setMergeProfile('review');
        const update = session.begin();
        await new Promise(setImmediate);
        change(session);
        session.reviews[0].finish(answer);
        assert.equal(await update, true);
        assert.deepEqual(session.fixes, []);
    });
}

test('reasoning alone cannot approve a merge and unchanged evidence does not trigger repeated calls', async t => {
    const { ctx, begin, reviews, fixes } = reviewSession(t);
    ctx.codex.setMergeProfile('review');
    const update = begin();
    await new Promise(setImmediate);
    reviews[0].finish({ reasoning: answer, content: '{"decision":"uncertain"}' });
    await update;
    ctx.chat.push({ mes: 'A storm arrived.', is_user: false });
    await begin();
    assert.equal(reviews.length, 1);
    assert.equal(fixes.length, 0);
});

test('review failure or missing profile keeps tracker result and never falls back to the main model', async t => {
    const { ctx, begin, reviews, fixes, warnings, calls } = reviewSession(t);
    ctx.codex.setMergeProfile('review');
    const update = begin();
    await new Promise(setImmediate);
    reviews[0].fail(new Error('Offline'));
    assert.equal(await update, true);
    assert.equal(tracker.getWorldScene().location, 'Hangar');
    await begin();
    assert.equal(reviews.length, 1);
    ctx.codex.setMergeProfile('');
    ctx.codex.setMergeProfile('review');
    ctx.profiles = [];
    await begin();
    assert.equal(warnings.length, 2);
    assert.equal(calls.length, 3);
    assert.equal(reviews.length, 1);
    assert.equal(fixes.length, 0);
});

test('a stalled review releases the tracker queue and a late answer cannot merge', async t => {
    const { ctx, begin, reviews, fixes, warnings } = reviewSession(t);
    ctx.codex.setMergeProfile('review');
    const update = begin();
    await new Promise(setImmediate);
    t.mock.timers.tick(45001);
    assert.equal(await update, true);
    assert.equal(warnings.length, 1);
    reviews[0].finish(answer);
    await new Promise(setImmediate);
    assert.deepEqual(fixes, []);
    assert.equal(tracker.getWorldScene().location, 'Hangar');
    ctx.codex.setMergeProfile('');
    assert.equal(await begin(), true);
    assert.equal(reviews.length, 1);
});

test('showCodex and getCodexSummary remain accessible even when background World Trackers are turned off', async t => {
    const { ctx, settings, begin } = reviewSession(t);
    await begin();
    settings.world.enabled = false;
    ctx.codex = null;
    tracker.showCodex();
    assert.ok(ctx.codex, 'Codex opens with saved/inline records even while background AI calls are off');
    assert.equal(ctx.codex.trackingEnabled(), false);
    const summary = tracker.getCodexSummary();
    assert.equal(summary.hasEntries, true);
    assert.equal(summary.trackingEnabled, false);
});

test('automatic merging runs out of the box using tracker or active Connection Profile without per-chat setup, and respects opt-out', async t => {
    const { ctx, settings, reviews, fixes, calls } = reviewSession(t);
    // Out of the box: user has active Connection Profile 'review' (and never touched Codex merge settings)
    ctx.selectedProfile = 'review';
    assert.equal(ctx.codex.autoMerge(), true);
    assert.equal(ctx.codex.mergeProfile(), 'review');
    assert.equal(ctx.codex.mergeProfileOverride(), 'auto');

    // Pausing autoMerge in this chat disables both local and AI auto-merge; re-enabling restores automatic profile
    assert.equal(ctx.codex.setAutoMerge(false), true);
    assert.equal(ctx.codex.autoMerge(), false);
    assert.equal(ctx.codex.mergeProfile(), '');
    assert.equal(ctx.codex.setAutoMerge(true), true);
    assert.equal(ctx.codex.mergeProfile(), 'review');

    // Triggering a normal tracker update automatically runs AI duplicate review and merges Sparrow -> Mara Vale!
    const update = tracker.updateWorldNow();
    calls.at(-1).finish('Hangar', suspects);
    await new Promise(setImmediate);
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0].profile, 'review');
    reviews[0].finish({ content: answer });
    assert.equal(await update, true);
    assert.equal(fixes.length, 1);
    assert.equal(fixes[0].fixes[0].from, 'Sparrow');
    assert.equal(fixes[0].fixes[0].to, 'Mara Vale');
    assert.equal(fixes[0].fixes[0].automatic, true);
});

test('verified public aliases merge automatically out of the box with 0 extra AI calls', async t => {
    const { ctx, calls, reviews, fixes } = reviewSession(t);
    ctx.chatMetadata = {
        momentum_carry: {
            world: {
                npcs: [
                    { id: 'old', name: 'Sparrow', role: 'Pilot' },
                    {
                        id: 'new',
                        name: 'Mara Vale',
                        role: 'Pilot',
                        aliases: ['Sparrow'],
                        identities: [{ from: 'Sparrow', to: 'Mara Vale', status: 'confirmed', public: true }],
                    },
                ],
                locations: [],
                news: [],
            },
        },
    };
    ctx.chat = [{ mes: 'The ship lands at the dock.', is_user: false }];
    const run = tracker.updateWorldNow();
    calls.at(-1).finish('Dock', []);
    assert.equal(await run, true);
    assert.equal(reviews.length, 0, 'zero extra AI review calls needed for verified public alias');
    assert.equal(fixes.length, 1, 'verified public alias merged automatically out of the box');
    assert.equal(fixes[0].fixes[0].from, 'Sparrow');
    assert.equal(fixes[0].fixes[0].to, 'Mara Vale');
    assert.equal(fixes[0].fixes[0].automatic, true);
});

