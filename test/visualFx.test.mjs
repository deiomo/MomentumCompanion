import assert from 'node:assert/strict';
import test from 'node:test';
import { updateVisualFxForState, clearVisualFx, resolveVisualTheme, notifyHudCutout } from '../modules/visualFx.js';

test('theme resolution supports classic, duskfall, and legacy aliases', () => {
    assert.equal(resolveVisualTheme('classic'), 'classic');
    assert.equal(resolveVisualTheme('duskfall'), 'duskfall');
    assert.equal(resolveVisualTheme('undertale'), 'classic');
    assert.equal(resolveVisualTheme('starfall'), 'duskfall');
    assert.equal(resolveVisualTheme('unknown'), 'classic');
});

test('Duskfall keeps persistent visual effects outside the moving HUD at 0 FPS when idle', () => {
    const frames = new Map();
    let next = 0;
    globalThis.requestAnimationFrame = (fn) => {
        frames.set(++next, fn);
        return next;
    };
    globalThis.cancelAnimationFrame = (id) => frames.delete(id);
    const step = () => {
        const jobs = [...frames.values()];
        frames.clear();
        jobs.forEach((fn) => fn());
    };
    const observers = [];
    globalThis.ResizeObserver = class {
        constructor(cb) {
            this.cb = cb;
            this.targets = new Set();
            this.disconnected = false;
            observers.push(this);
        }
        observe(target) { this.targets.add(target); }
        unobserve(target) { this.targets.delete(target); }
        disconnect() { this.disconnected = true; this.targets.clear(); }
    };
    const css = new Map();
    const style = {
        setProperty: (key, value) => css.set(key, value),
        removeProperty: (key) => css.delete(key),
    };
    const classList = { add() {}, remove() {}, toggle() {} };
    const viewport = { left: 0, top: 0, width: 900, height: 600 };
    let rect = { left: 200, top: 100, right: 540, bottom: 300, width: 340, height: 200 };
    let hud = { getBoundingClientRect: () => rect };
    const particle = { replaceChildren() {}, style, classList };
    globalThis.document = {
        body: { dataset: {}, classList, appendChild() {} },
        createElement: () => ({
            style, classList, setAttribute() {},
            querySelector: () => particle,
            querySelectorAll: () => [],
            getBoundingClientRect: () => viewport,
        }),
        getElementById: (id) => (id === 'momentum-hud' ? hud : null),
    };
    const combat = { inCombat: true, battleClass: 'NORMAL BATTLE', isDefense: false };
    const settings = {
        enabled: true,
        visualFx: { enabled: true, theme: 'starfall', ambientOverlays: true, blackSides: false, encounterFlash: false },
    };
    const cut = () => css.get('--momentum-hud-cutout');

    try {
        updateVisualFxForState(combat, combat, settings);
        assert.equal(document.body.dataset.momentumTheme, 'duskfall');
        assert.match(cut(), /200px 100px, 200px 300px, 540px 300px, 540px 100px/);
        // Event-driven: 0 animation frames queued while idle.
        assert.equal(frames.size, 0);
        assert.equal(observers.length, 1);
        assert.ok(observers[0].targets.has(hud));

        // Multiple drag/resize notifications in one frame coalesce into 1 rAF and settle back to 0.
        rect = { left: -20, top: 120, right: 400, bottom: 650, width: 420, height: 530 };
        notifyHudCutout();
        notifyHudCutout();
        assert.equal(frames.size, 1);
        step();
        assert.equal(frames.size, 0);
        assert.match(cut(), /0px 120px, 0px 600px, 400px 600px, 400px 120px/);

        // ResizeObserver callback also updates offscreen cutout cleanly.
        rect = { left: 1000, top: 100, right: 1300, bottom: 300, width: 300, height: 200 };
        observers[0].cb();
        step();
        assert.equal(cut(), undefined);

        // Hiding and recreating the HUD updates observed element and cutout without stale holes.
        hud = null;
        notifyHudCutout();
        step();
        assert.equal(cut(), undefined);
        rect = { left: 50, top: 100, right: 400, bottom: 300, width: 350, height: 200 };
        hud = { getBoundingClientRect: () => rect };
        notifyHudCutout();
        step();
        assert.match(cut(), /50px 100px/);
        assert.ok(observers[0].targets.has(hud));

        // Classic disables the HUD cutout and disconnects the observer.
        settings.visualFx.theme = 'classic';
        updateVisualFxForState(combat, combat, settings);
        assert.equal(document.body.dataset.momentumTheme, 'classic');
        assert.equal(cut(), undefined);
        assert.equal(frames.size, 0);
        assert.equal(observers[0].disconnected, true);

        settings.visualFx.theme = 'duskfall';
        updateVisualFxForState(combat, combat, settings);
        assert.ok(cut());
        assert.equal(frames.size, 0);
    } finally {
        clearVisualFx();
        delete globalThis.document;
        delete globalThis.requestAnimationFrame;
        delete globalThis.cancelAnimationFrame;
        delete globalThis.ResizeObserver;
    }
    assert.equal(cut(), undefined);
    assert.equal(frames.size, 0);
});
