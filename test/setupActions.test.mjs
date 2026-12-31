import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { HYBRID_COMBAT_DEFAULTS, chatProfile } from '../modules/engine/interpretation.js';
import { CONTROL_PRESETS } from '../modules/setup/controlPanel.js';

// Click through the real setup popup with only its SillyTavern dependencies stubbed.
const host = new Map([
    ['../../../../../script.js', 'export const saveSettingsDebounced = () => globalThis.setupHost.save();'],
    ['../../../../extensions.js', 'export const getContext = () => globalThis.setupHost;'],
    ['../../../../openai.js', 'export const promptManager = null;'],
    ['./profileSwitcher.js', 'export const getConnectionProfiles = () => [];'],
    ['./combatEngine.js', `
        export function getLiveEnginePromptPreview() {}
        export function previewHistoryRecalculation() {}
        export function setChatChoice() {}
        export const protectHistory = () => globalThis.setupHost.protect();
        export const refreshEngine = () => globalThis.setupHost.refresh();
    `],
]);
const hooks = registerHooks({
    resolve(specifier, context, next) {
        if (!context.parentURL?.endsWith('/setupCheck.js') || !host.has(specifier)) return next(specifier, context);
        return { url: 'data:text/javascript,' + encodeURIComponent(host.get(specifier)), shortCircuit: true };
    },
});
const { showControlPanel, showTrackerOptions } = await import('../modules/setupCheck.js').finally(() => hooks.deregister());

for (const [mounted, confirm] of [[false, true], [true, true], [true, false]]) {
    test('Hybrid preset preview with drawer mounted = ' + mounted + ', confirmed = ' + confirm, async t => {
        const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS, ...chatProfile('code'),
            encounters: { mode: 'off', method: 'classic' }, forgiving: false } };
        const before = structuredClone(settings);
        const events = [];
        const calls = [];
        const input = { type: 'checkbox', checked: false, dispatchEvent() { calls.push('second history check'); } };
        const button = {
            dataset: { preset: CONTROL_PRESETS.findIndex(p => p.id === 'hybrid_light') },
            addEventListener(type, fn) { this.click = fn; },
        };
        const box = { querySelector() {}, querySelectorAll(selector) { return selector === '.momentum-cp-preset' ? [button] : []; } };
        const original = globalThis.document;
        t.after(() => {
            delete globalThis.setupHost;
            if (original === undefined) delete globalThis.document;
            else globalThis.document = original;
        });
        globalThis.document = {
            createElement: () => box,
            querySelector: selector => mounted && selector === '#momentum_engine_forgiving' ? input : null,
        };
        globalThis.setupHost = {
            async protect() { calls.push('protect'); events.push(structuredClone(settings.engine)); },
            save() { calls.push('save'); },
            refresh() { calls.push('refresh'); events.push(structuredClone(settings.engine)); },
            async callGenericPopup(content, type) {
                if (type === 2) {
                    assert.match(content.innerHTML, /Random encounters · Off → Normal/);
                    assert.equal(settings.engine.chatAction, 'code');
                    return confirm;
                }
                button.click();
                assert.equal(settings.engine.chatAction, 'code');
                await new Promise(resolve => setImmediate(resolve));
            },
        };
        const result = await showControlPanel(() => settings);
        if (!confirm) {
            assert.deepEqual(calls, []);
            assert.deepEqual(settings, before);
            assert.equal(input.checked, false);
            return;
        }
        assert.deepEqual(calls, ['protect', 'save', 'refresh']);
        assert.equal(events[0].chatAction, 'code');
        assert.deepEqual(events[1], { ...HYBRID_COMBAT_DEFAULTS, encounters: { mode: 'normal', method: 'classic' } });
        assert.match(result, /\[AI-led\] Chatbar profile/i);
        if (mounted) assert.ok(input.checked);
    });
}

test('Update method · All chats persists as Automatic Codex across turns and never resets back to manual on reopen', async t => {
    const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS }, world: { enabled: false, frequency: 0, profile: '', autoMerge: true } };
    let selectEl = null;
    let previewEl = null;
    const makeBox = () => {
        const listeners = {};
        selectEl = {
            value: 'off',
            addEventListener(type, fn) { listeners[type] = fn; },
            triggerChange(val) { this.value = val; listeners.change?.(); },
        };
        previewEl = { innerHTML: '', querySelector: () => null };
        return {
            className: '',
            innerHTML: '',
            querySelector(sel) {
                if (sel === '.momentum-track-mode') return selectEl;
                if (sel === '.momentum-track-preview') return previewEl;
                return null;
            },
        };
    };
    const original = globalThis.document;
    t.after(() => {
        delete globalThis.setupHost;
        if (original === undefined) delete globalThis.document;
        else globalThis.document = original;
    });
    globalThis.document = {
        createElement: () => makeBox(),
        querySelector: () => null,
    };

    // 1. User opens Tracking settings on first session (desired = 'manual'), switches dropdown to 'auto', and applies
    globalThis.setupHost = {
        getCurrentChatId: () => 'chat-1',
        save() {},
        refresh() {},
        async callGenericPopup() {
            assert.equal(selectEl.value, 'manual');
            selectEl.triggerChange('auto');
            return true;
        },
    };
    const applied = await showTrackerOptions(() => settings, 'manual');
    assert.equal(applied?.enabled, true);
    assert.equal(settings.world.enabled, true);
    assert.equal(settings.world.frequency, 1);

    // 2. After sending messages, reopening Tracking settings (with no desired arg OR even with 'manual') stays on 'auto'!
    const seenValues = [];
    globalThis.setupHost.callGenericPopup = async () => {
        seenValues.push(selectEl.value);
        return false;
    };
    await showTrackerOptions(() => settings);
    await showTrackerOptions(() => settings, 'manual');
    assert.deepEqual(seenValues, ['auto', 'auto']);
    assert.equal(settings.world.frequency, 1);
});
