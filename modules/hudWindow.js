// Lets the battle HUD float as a window on desktop: drag it by its top row, resize it from
// the corner, and it remembers where it was. Phones always keep it docked above the chat box.

import { notifyHudCutout } from './visualFx.js';
import { MASTER_CONFIG, onMasterConfigChange } from './masterConfig.js';

let DEFAULT_WIDTH = 440;
function syncHudWindowFromMasterConfig(cfg = MASTER_CONFIG) {
    const w = cfg?.visuals?.hudLayout?.floatingDefaultWidth;
    if (Number.isFinite(w) && w >= 280) DEFAULT_WIDTH = Math.trunc(w);
}
syncHudWindowFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncHudWindowFromMasterConfig);

const MIN_VISIBLE = 48;
// The same breakpoint as the phone layout in style.css.
const DESKTOP = '(min-width: 701px) and (min-height: 561px)';

let drag = null;
let resizeStart = null;
let lastOptions = null;
// Where the user put the window; screen-size changes clamp a copy, never this.
let saved = null;
// False while the window sits at its default spot (it follows the screen then).
let placedByUser = false;
let lastBarPress = null;

export function canFloat() {
    return window.matchMedia?.(DESKTOP).matches ?? true;
}

/** Keeps at least the title row on screen. */
function clamp(rect) {
    const vw = window.innerWidth || DEFAULT_WIDTH;
    const vh = window.innerHeight || 600;
    const fallback = Number.isFinite(rect?.x) && Number.isFinite(rect?.y) ? null : defaultRect();
    const rawW = Number.isFinite(rect?.w) && rect.w > 0 ? rect.w : DEFAULT_WIDTH;
    const w = Math.min(Math.max(280, rawW), vw);
    const rx = Number.isFinite(rect?.x) ? rect.x : fallback.x;
    const ry = Number.isFinite(rect?.y) ? rect.y : fallback.y;
    const h = Number.isFinite(rect?.h) && rect.h >= MIN_VISIBLE ? Math.round(rect.h) : null;
    return {
        ...rect,
        w,
        h,
        x: Math.round(Math.min(Math.max(rx, MIN_VISIBLE - w), vw - MIN_VISIBLE)),
        y: Math.round(Math.min(Math.max(ry, 0), vh - MIN_VISIBLE)),
    };
}

/** Beside the chat column if there is room, else over its bottom-right corner. */
export function defaultRect() {
    const sheld = document.getElementById('sheld')?.getBoundingClientRect();
    const vw = window.innerWidth;
    const w = Math.min(DEFAULT_WIDTH, vw - 32);
    let x = vw - w - 16;
    if (sheld && vw - sheld.right >= w + 24) x = sheld.right + 12;
    else if (sheld && sheld.left >= w + 24) x = sheld.left - w - 12;
    const top = document.getElementById('top-settings-holder')?.getBoundingClientRect().bottom ?? 0;
    return { x, y: Math.max(56, Math.round(top) + 8), w, h: null };
}

function apply(hud, rect) {
    const r = clamp(rect);
    hud.style.left = `${r.x}px`;
    hud.style.top = `${r.y}px`;
    hud.style.width = `${r.w}px`;
    hud.style.height = r.h ? `${r.h}px` : '';
    notifyHudCutout();
}

function currentRect(hud) {
    return {
        x: hud.offsetLeft,
        y: hud.offsetTop,
        w: hud.offsetWidth,
        // Only a height the user dragged to is kept; otherwise the window fits its content.
        h: hud.style.height ? hud.offsetHeight : null,
    };
}

function onPointerDown(event) {
    const hud = event.currentTarget;
    if (!hud.classList.contains('is-floating') || event.button !== 0) return;
    const bar = event.target.closest('.momentum-hud-top');
    if (bar && !event.target.closest('button')) {
        // Two quick presses on the bar: back to the default spot. (A pointer capture would
        // send the dblclick event to the window itself, so it's detected here.)
        if (lastBarPress !== null && event.timeStamp - lastBarPress < 400) {
            lastBarPress = null;
            saved = defaultRect();
            placedByUser = false;
            apply(hud, saved);
            lastOptions?.onChange?.(currentRect(hud));
            event.preventDefault();
            return;
        }
        lastBarPress = event.timeStamp;
        drag = { id: event.pointerId, dx: event.clientX - hud.offsetLeft, dy: event.clientY - hud.offsetTop };
        hud.setPointerCapture(event.pointerId);
        hud.classList.add('is-dragging');
        event.preventDefault();
        return;
    }
    // Maybe the resize corner: compare the size when the pointer comes up.
    resizeStart = { w: hud.offsetWidth, h: hud.offsetHeight };
}

function onPointerMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const hud = event.currentTarget;
    const r = clamp({ x: event.clientX - drag.dx, y: event.clientY - drag.dy, w: hud.offsetWidth });
    hud.style.left = `${r.x}px`;
    hud.style.top = `${r.y}px`;
    notifyHudCutout();
}

function onPointerUp(event) {
    const hud = event.currentTarget;
    if (drag && event.pointerId === drag.id) {
        drag = null;
        hud.classList.remove('is-dragging');
        saved = currentRect(hud);
        placedByUser = true;
        lastOptions?.onChange?.(saved);
        return;
    }
    if (resizeStart && (hud.offsetWidth !== resizeStart.w || hud.offsetHeight !== resizeStart.h)) {
        saved = currentRect(hud);
        placedByUser = true;
        lastOptions?.onChange?.(saved);
    }
    resizeStart = null;
}

/** After the browser window changes size: the whole HUD back on screen if it fits. */
function fit(rect) {
    const vw = window.innerWidth || DEFAULT_WIDTH;
    const rawW = Number.isFinite(rect?.w) && rect.w > 0 ? rect.w : DEFAULT_WIDTH;
    const w = Math.min(Math.max(280, rawW), vw);
    const rx = Number.isFinite(rect?.x) ? rect.x : defaultRect().x;
    return { ...rect, w, x: Math.max(0, Math.min(rx, vw - w)) };
}

function onWindowResize() {
    const hud = document.querySelector('#momentum-hud.is-floating');
    if (!hud) return;
    // Never moved: recompute the default spot (beside the chat if there's room now).
    if (!placedByUser) saved = defaultRect();
    apply(hud, fit(saved ?? currentRect(hud)));
}

/**
 * Puts the HUD where it belongs: floating on the page, or docked at the top of the chat box.
 * @param {HTMLElement} hud
 * @param {{floating: boolean, host: HTMLElement, rect?: object|null, onChange?: (rect: object) => void}} options
 */
export function placeHud(hud, options) {
    lastOptions = options;
    const { floating, host } = options;
    // Reparenting can interrupt pointer capture without delivering pointerup.
    // A new window must not inherit a drag or double press from the old one.
    if (!hud.dataset.momentumWindow || !floating) {
        drag = null;
        resizeStart = null;
        lastBarPress = null;
    }
    if (!hud.dataset.momentumWindow) {
        hud.dataset.momentumWindow = '1';
        hud.addEventListener('pointerdown', onPointerDown);
        hud.addEventListener('pointermove', onPointerMove);
        hud.addEventListener('pointerup', onPointerUp);
        hud.addEventListener('pointercancel', onPointerUp);
    }
    if (floating) {
        if (hud.parentElement !== document.body) document.body.append(hud);
        if (!hud.classList.contains('is-floating')) {
            hud.classList.add('is-floating');
            const r = options.rect;
            placedByUser = Boolean(r && Number.isFinite(r.x) && Number.isFinite(r.y) && Number.isFinite(r.w) && r.w > 0);
            saved = placedByUser ? { ...r } : defaultRect();
            apply(hud, placedByUser ? fit(saved) : saved);
        }
        window.addEventListener('resize', onWindowResize);
    } else {
        if (hud.parentElement !== host) host.prepend(hud);
        if (hud.classList.contains('is-floating')) {
            hud.classList.remove('is-floating', 'is-dragging');
            for (const prop of ['left', 'top', 'width', 'height']) hud.style[prop] = '';
        }
        window.removeEventListener('resize', onWindowResize);
    }
    notifyHudCutout();
}
