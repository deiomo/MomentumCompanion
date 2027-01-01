import { MASTER_CONFIG, deepClone, onMasterConfigChange } from './masterConfig.js';

export const DEFAULT_VISUAL_THEME = 'classic';
export const VISUAL_THEMES = {
    [DEFAULT_VISUAL_THEME]: 'Classic (default)',
    duskfall: 'Duskfall',
};
// Old theme ids that live on in saved settings.
const RENAMED_THEMES = { undertale: 'classic', starfall: 'duskfall' };

let ENCOUNTER_MS = 1300;
let DEFENSE_MS = 650;
let RESULT_MS = 2300;
let ENCOUNTER_BURST_COUNT = 14;
let VICTORY_BURST_COUNT = 28;
let OTHER_RESULT_BURST_COUNT = 12;

// Ambient particles per battle class: more and busier as the stakes rise.
const AMBIENT_PARTICLES = {
    'NORMAL BATTLE': 10,
    'MINI-BOSS': 14,
    BOSS: 20,
    'CLIMAX BATTLE': 26,
};

function syncVisualFxFromMasterConfig(cfg = MASTER_CONFIG) {
    const fx = cfg?.visuals?.fx;
    if (!fx) return;
    if (Number.isFinite(fx.encounterMs)) ENCOUNTER_MS = Math.max(100, Math.trunc(fx.encounterMs));
    if (Number.isFinite(fx.defenseMs)) DEFENSE_MS = Math.max(100, Math.trunc(fx.defenseMs));
    if (Number.isFinite(fx.resultMs)) RESULT_MS = Math.max(100, Math.trunc(fx.resultMs));
    if (Number.isFinite(fx.encounterBurstCount)) ENCOUNTER_BURST_COUNT = Math.max(0, Math.trunc(fx.encounterBurstCount));
    if (Number.isFinite(fx.victoryBurstCount)) VICTORY_BURST_COUNT = Math.max(0, Math.trunc(fx.victoryBurstCount));
    if (Number.isFinite(fx.otherResultBurstCount)) OTHER_RESULT_BURST_COUNT = Math.max(0, Math.trunc(fx.otherResultBurstCount));
    if (fx.ambientParticles) {
        Object.assign(AMBIENT_PARTICLES, deepClone(fx.ambientParticles));
        ambientKey = null;
    }
}

let overlayRoot = null;
let backdrop = null;
let ambientKey = null;
const timers = {};

syncVisualFxFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncVisualFxFromMasterConfig);

export function resolveVisualTheme(theme) {
    if (typeof theme === 'string' && Object.hasOwn(RENAMED_THEMES, theme)) return RENAMED_THEMES[theme];
    return typeof theme === 'string' && Object.hasOwn(VISUAL_THEMES, theme) ? theme : DEFAULT_VISUAL_THEME;
}

function ensureOverlayRoot() {
    if (overlayRoot) return overlayRoot;

    overlayRoot = document.createElement('div');
    overlayRoot.id = 'momentum-fx-overlay';
    overlayRoot.setAttribute('aria-hidden', 'true');
    overlayRoot.innerHTML = `
        <div class="momentum-fx-ambient"></div>
        <div class="momentum-fx-particles"></div>
        <div class="momentum-fx-phase"></div>
        <div class="momentum-fx-impact"></div>
        <div class="momentum-fx-encounter">
            <div class="momentum-fx-rays"></div>
            <div class="momentum-fx-streaks"><i></i><i></i><i></i></div>
            <div class="momentum-fx-ring"></div>
            <div class="momentum-fx-burst"></div>
            <div class="momentum-fx-crest">✦</div>
        </div>
        <div class="momentum-fx-result">
            <div class="momentum-fx-result-burst"></div>
            <div class="momentum-fx-break"><span>✦</span><span>✦</span></div>
            <div class="momentum-fx-banner"></div>
        </div>
    `;
    document.body.appendChild(overlayRoot);
    return overlayRoot;
}

// Persistent Duskfall overlays are above the chat and floating HUD. Cut out the HUD's
// actual rectangle via event-driven observers + drag/layout notifications (0 FPS when idle).
let cutoutEnabled = false;
let hudCutoutFrame = null;
let lastHudCutout = '';
let cutoutObserver = null;
let observedHud = null;
let observedSheld = null;

function syncCutoutTargets() {
    if (!cutoutObserver) return;
    const hud = document.getElementById('momentum-hud');
    if (hud !== observedHud) {
        if (observedHud) cutoutObserver.unobserve(observedHud);
        observedHud = hud;
        if (observedHud) cutoutObserver.observe(observedHud);
    }
    const sheld = document.getElementById('sheld');
    if (sheld !== observedSheld) {
        if (observedSheld) cutoutObserver.unobserve(observedSheld);
        observedSheld = sheld;
        if (observedSheld) cutoutObserver.observe(observedSheld);
    }
}

function applyHudCutout() {
    if (!cutoutEnabled || !overlayRoot) return;
    syncCutoutTargets();
    const hud = document.getElementById('momentum-hud');
    const rect = hud?.getBoundingClientRect();
    const viewport = overlayRoot.getBoundingClientRect();
    let cutout = '';
    if (rect?.width && rect.height) {
        const x1 = Math.max(0, Math.floor(rect.left - viewport.left));
        const y1 = Math.max(0, Math.floor(rect.top - viewport.top));
        const x2 = Math.min(Math.ceil(viewport.width), Math.ceil(rect.right - viewport.left));
        const y2 = Math.min(Math.ceil(viewport.height), Math.ceil(rect.bottom - viewport.top));
        if (x2 > x1 && y2 > y1) {
            // An even-odd polygon cuts a rectangular hole out of the full-screen overlay.
            cutout = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1}px ${y1}px, ${x1}px ${y2}px, ${x2}px ${y2}px, ${x2}px ${y1}px, ${x1}px ${y1}px, 0 0)`;
        }
    }
    if (cutout !== lastHudCutout) {
        if (cutout) overlayRoot.style.setProperty('--momentum-hud-cutout', cutout);
        else overlayRoot.style.removeProperty('--momentum-hud-cutout');
        lastHudCutout = cutout;
    }
}

function flushHudCutout() {
    hudCutoutFrame = null;
    applyHudCutout();
}

export function notifyHudCutout() {
    if (!cutoutEnabled) return;
    if (typeof requestAnimationFrame === 'function') {
        if (hudCutoutFrame === null) hudCutoutFrame = requestAnimationFrame(flushHudCutout);
    } else {
        applyHudCutout();
    }
}

function syncHudCutout(enabled) {
    if (enabled) {
        const wasEnabled = cutoutEnabled;
        cutoutEnabled = true;
        if (!wasEnabled) {
            if (typeof ResizeObserver === 'function') {
                cutoutObserver = new ResizeObserver(notifyHudCutout);
                if (overlayRoot) cutoutObserver.observe(overlayRoot);
            }
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                window.addEventListener('resize', notifyHudCutout);
                window.addEventListener('scroll', notifyHudCutout, { passive: true, capture: true });
            }
        }
        applyHudCutout();
        return;
    }
    cutoutEnabled = false;
    if (hudCutoutFrame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(hudCutoutFrame);
    hudCutoutFrame = null;
    cutoutObserver?.disconnect();
    cutoutObserver = null;
    observedHud = null;
    observedSheld = null;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('resize', notifyHudCutout);
        window.removeEventListener('scroll', notifyHudCutout, { capture: true });
    }
    overlayRoot?.style.removeProperty('--momentum-hud-cutout');
    lastHudCutout = '';
}

function randomBetween(min, max) {
    return min + Math.random() * (max - min);
}

function fillParticles(container, count, makeVars) {
    const particles = [];
    for (let i = 0; i < count; i++) {
        const particle = document.createElement('i');
        for (const [name, value] of Object.entries(makeVars(i, count))) {
            particle.style.setProperty(name, value);
        }
        particles.push(particle);
    }
    container.replaceChildren(...particles);
}

function burstVars(minDist, maxDist) {
    return (i, count) => {
        const angle = (i / count) * Math.PI * 2 + randomBetween(-0.2, 0.2);
        const dist = randomBetween(minDist, maxDist);
        return {
            '--dx': `${(Math.cos(angle) * dist).toFixed(1)}vmin`,
            '--dy': `${(Math.sin(angle) * dist).toFixed(1)}vmin`,
            '--size': `${randomBetween(5, 12).toFixed(1)}px`,
            '--delay': `${randomBetween(0, 0.12).toFixed(2)}s`,
            '--spin': `${Math.round(randomBetween(-260, 260))}deg`,
        };
    };
}

// Restart a CSS animation class and remove it when the effect is over.
function playEffect(el, key, durationMs, className = 'active') {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth; // Force reflow so the animation restarts
    el.classList.add(className);
    clearTimeout(timers[key]);
    timers[key] = setTimeout(() => el.classList.remove(className), durationMs);
}

export function triggerEncounter() {
    const root = ensureOverlayRoot();
    fillParticles(root.querySelector('.momentum-fx-burst'), ENCOUNTER_BURST_COUNT, burstVars(18, 34));
    playEffect(root.querySelector('.momentum-fx-encounter'), 'encounter', ENCOUNTER_MS);
}

export function triggerDefense() {
    const root = ensureOverlayRoot();
    playEffect(root.querySelector('.momentum-fx-impact'), 'impact', DEFENSE_MS);
    playEffect(document.getElementById('chat') || document.body, 'shake', DEFENSE_MS, 'momentum-defense-shake');
}

export function triggerResult(kind) {
    const root = ensureOverlayRoot();
    const resultEl = root.querySelector('.momentum-fx-result');
    resultEl.dataset.kind = kind;
    const banners = MASTER_CONFIG.uiText?.banners ?? {};
    const labels = {
        victory: banners.fxVictory ?? 'Victory',
        escape: banners.fxEscape ?? 'Escaped',
        truce: banners.fxTruce ?? 'Truce',
        surrender: banners.fxSurrender ?? 'Surrendered',
    };
    resultEl.querySelector('.momentum-fx-banner').textContent = labels[kind] ?? '';
    fillParticles(
        root.querySelector('.momentum-fx-result-burst'),
        kind === 'victory' ? VICTORY_BURST_COUNT : OTHER_RESULT_BURST_COUNT,
        burstVars(20, 44),
    );
    playEffect(resultEl, 'result', RESULT_MS);
}

function stopResult() {
    clearTimeout(timers.result);
    overlayRoot?.querySelector('.momentum-fx-result')?.classList.remove('active');
}

function syncAmbientParticles(battleClass) {
    if (!battleClass) {
        ambientKey = null;
        overlayRoot?.querySelector('.momentum-fx-particles')?.replaceChildren();
        return;
    }

    const key = `${document.body.dataset.momentumTheme}|${battleClass}`;
    if (key === ambientKey) return;
    ambientKey = key;
    const container = ensureOverlayRoot().querySelector('.momentum-fx-particles');

    // Keep particles near the left and right edges so they frame the chat instead of covering it.
    fillParticles(container, AMBIENT_PARTICLES[battleClass] ?? 10, (i) => {
        const r = Math.random();
        const duration = randomBetween(5, 10);
        return {
            '--x': `${(i % 2 ? 84 + r * 15 : r * 15).toFixed(1)}%`,
            '--y': `${randomBetween(5, 95).toFixed(1)}%`,
            '--size': `${randomBetween(2, 6).toFixed(1)}px`,
            '--dur': `${duration.toFixed(2)}s`,
            '--delay': `${(-Math.random() * duration).toFixed(2)}s`,
            '--drift': `${Math.round(randomBetween(-40, 40))}px`,
            '--alpha': randomBetween(0.45, 0.95).toFixed(2),
        };
    });
}

/**
 * The battle backdrop: black everywhere except a hole over the chat column, so the sides go
 * dark while the chat keeps its own colour. It sits right above SillyTavern's background
 * (#bg1), under the chat, sprites and panels.
 */
function ensureBackdrop() {
    if (backdrop?.isConnected) return backdrop;
    backdrop = document.createElement('div');
    backdrop.id = 'momentum-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    const bg = document.getElementById('bg1');
    if (bg?.parentElement) bg.after(backdrop);
    else document.body.prepend(backdrop);
    const place = () => {
        const sheld = document.getElementById('sheld');
        const rect = sheld?.getBoundingClientRect();
        // No column (or a full-width one on phones): nothing beside it to darken.
        const full = !rect || rect.width >= window.innerWidth - 2;
        backdrop.style.display = full ? 'none' : '';
        if (full) return;
        backdrop.style.left = `${Math.round(rect.left)}px`;
        backdrop.style.width = `${Math.round(rect.width)}px`;
    };
    place();
    window.addEventListener('resize', place);
    const sheld = document.getElementById('sheld');
    if (sheld) {
        new ResizeObserver(place).observe(sheld);
        // Movable UI changes the column's position through its style attribute.
        new MutationObserver(place).observe(sheld, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    return backdrop;
}

export function updateVisualFxForState(state, prevState, settings) {
    if (!settings?.enabled || !settings.visualFx?.enabled) {
        clearVisualFx();
        return;
    }

    const fx = settings.visualFx;
    ensureOverlayRoot();
    document.body.dataset.momentumTheme = resolveVisualTheme(fx.theme);

    syncHudCutout(state.inCombat && document.body.dataset.momentumTheme === 'duskfall' && (fx.ambientOverlays || state.isDefense));

    if (state.inCombat) {
        const battleClass = state.battleClass || 'NORMAL BATTLE';
        document.body.classList.add('momentum-combat-active');
        document.body.dataset.momentumClass = battleClass;
        if (fx.blackSides !== false) ensureBackdrop();
        document.body.classList.toggle('momentum-black-sides', fx.blackSides !== false);
        document.body.classList.toggle('momentum-ambient-enabled', Boolean(fx.ambientOverlays));
        document.body.classList.toggle('momentum-defense-phase', Boolean(state.isDefense));
        document.body.classList.remove('momentum-gameover-dim');
        syncAmbientParticles(fx.ambientOverlays ? battleClass : null);

        stopResult();
        if (!prevState.inCombat && fx.encounterFlash) triggerEncounter();

        if (state.isDefense && !prevState.isDefense && fx.defenseShake) {
            triggerDefense();
        }
    } else {
        document.body.classList.remove('momentum-combat-active', 'momentum-ambient-enabled', 'momentum-defense-phase', 'momentum-black-sides');
        delete document.body.dataset.momentumClass;
        document.body.classList.toggle('momentum-gameover-dim', Boolean(state.isGameOver));
        syncAmbientParticles(null);

        if (prevState.inCombat && fx.resultEffects !== false) {
            if (state.isGameOver) triggerResult('gameover');
            else if (state.isResult) triggerResult(state.outcome);
        }
    }
}

export function clearVisualFx() {
    syncHudCutout(false);
    for (const key of Object.keys(timers)) clearTimeout(timers[key]);
    if (overlayRoot) {
        for (const el of overlayRoot.querySelectorAll('.active')) el.classList.remove('active');
    }
    syncAmbientParticles(null);
    document.body.classList.remove('momentum-combat-active', 'momentum-ambient-enabled', 'momentum-defense-phase', 'momentum-gameover-dim', 'momentum-black-sides');
    delete document.body.dataset.momentumClass;
    delete document.body.dataset.momentumTheme;
    const chatEl = document.getElementById('chat') || document.body;
    chatEl.classList.remove('momentum-defense-shake');
}
