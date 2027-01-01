// Scene State badges: Zone · Activity · Freedom.
// Shared by the World Bar (#momentum-world) and the HUD (#momentum-hud).
// Built with DOM calls and textContent only: the scene values come from an AI.

import { normalizeSceneActivity, normalizeSceneCaptive, normalizeSceneZone } from './engine/rules.js';
import { MASTER_CONFIG } from './masterConfig.js';

const ACTIVITY_ORDER = ['Exploring', 'Conversation', 'Resting'];
const ACTIVITY_ICON = { Exploring: '🧭', Conversation: '💬', Resting: '💤' };
const ACTIVITY_HELP = {
    Exploring: 'Exploring: travel, searching, investigating (random encounters at the full rate)',
    Conversation:
        'Conversation: meaningful dialogue, negotiation, bonding or planning (random encounters 10% by default, configurable in Random Encounters; full in Fight Anywhere)',
    Resting: 'Resting: camp, meals, sleep or recovery (random encounters 25% in Normal, 50% in Chaos, full in Fight Anywhere)',
};

function pill(label, { onClick, title, data, extraClass = '' }) {
    const node = document.createElement(onClick ? 'button' : 'span');
    node.className = `momentum-scene-pill ${extraClass}`.trim();
    node.textContent = label;
    if (onClick) {
        node.type = 'button';
        node.addEventListener('click', onClick);
    }
    if (title) {
        node.title = title;
        node.setAttribute('aria-label', title);
    }
    for (const [key, value] of Object.entries(data ?? {})) {
        if (key === 'momentumKey') node.dataset.momentumKey = value;
        else node.dataset[key] = value;
    }
    return node;
}

/** Normalised view of a scene: {zone: 'Safe'|'Dangerous'|null, activity, captive}. */
export function sceneState(scene) {
    const zone = normalizeSceneZone(scene?.zone) || null;
    const activity = normalizeSceneActivity(scene?.activity) || 'Exploring';
    const captive = normalizeSceneCaptive(scene?.captive) === true;
    return { zone, activity, captive };
}

// The World Bar and HUD must agree on when an on-field encounter is visible.
export function activeSpottedEncounter(state, scene = null) {
    if (!state || state.combat || state.gameOver) return null;
    const p = state.encounter?.pending;
    if (!p || !p.onField || !p.spotted || !(p.turnsLeft >= 1)) return null;
    if (!state.usesEngine && !p.label) return null;
    if (!p.anywhere && scene) {
        const s = sceneState(scene);
        if (s.zone === 'Safe' || s.captive) return null;
    }
    return p;
}

export function spottedCountdown({ turnsLeft }) {
    return `${turnsLeft} ${turnsLeft === 1 ? 'turn' : 'turns'} left`;
}

/** True when the scene has anything worth showing. */
export function hasSceneState(scene) {
    if (!scene) return false;
    return Boolean(
        scene.location ||
            scene.date ||
            scene.time ||
            scene.weather ||
            normalizeSceneZone(scene.zone) ||
            normalizeSceneActivity(scene.activity) ||
            normalizeSceneCaptive(scene.captive),
    );
}

/**
 * The three clickable pills. With onFix, clicking cycles the value through
 * {op:'scene', ...}; without it they're read-only labels.
 */
export function renderSceneBadges(scene, { onFix = null, className = '', spotted = null } = {}) {
    const { zone, activity, captive } = sceneState(scene);
    const sb = MASTER_CONFIG.uiText?.sceneBadges ?? {};
    const box = document.createElement('div');
    box.className = `momentum-scene-badges ${className}`.trim();
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Scene state');

    if (zone || onFix || spotted) {
        const spottedPrefix = sb.spottedPrefix ?? '👁 Random Enemy Spotted:';
        const label = spotted
            ? `${spottedPrefix} ${spottedCountdown(spotted)}`
            : zone === 'Safe'
              ? (sb.safe ?? '🟢 Safe')
              : zone === 'Dangerous'
                ? (sb.dangerous ?? '🟠 Dangerous')
                : (sb.unknownZone ?? '⚪ Zone?');
        const zoneTitle = zone ? `Zone: ${zone}` : 'Zone not set';
        const hint = spotted
            ? `${label}${spotted.label ? ' · ' + spotted.label : ''} · ${zoneTitle}`
            : `${zoneTitle} — Safe zones never roll random encounters`;
        const next = zone === 'Dangerous' ? 'Safe' : 'Dangerous';
        box.append(
            pill(label, {
                extraClass: spotted ? 'momentum-world-zone is-zone is-spotted' : 'momentum-world-zone is-zone',
                onClick: onFix ? () => onFix({ op: 'scene', zone: next }) : null,
                title: `${hint}${onFix ? ` · click to switch to ${next}` : ''}`,
                data: { zone: zone === 'Safe' ? 'safe' : zone === 'Dangerous' ? 'danger' : 'unknown', momentumKey: 'scene:zone' },
            }),
        );
    }

    const nextActivity = ACTIVITY_ORDER[(ACTIVITY_ORDER.indexOf(activity) + 1) % ACTIVITY_ORDER.length];
    const actText =
        activity === 'Conversation'
            ? (sb.conversation ?? 'Conversation')
            : activity === 'Resting'
              ? (sb.resting ?? 'Resting')
              : (sb.exploring ?? 'Exploring');
    box.append(
        pill(`${ACTIVITY_ICON[activity]} ${actText}`, {
            extraClass: 'is-activity',
            onClick: onFix ? () => onFix({ op: 'scene', activity: nextActivity }) : null,
            title: `${ACTIVITY_HELP[activity]}${onFix ? ` · click to switch to ${nextActivity}` : ''}`,
            data: { activity: activity.toLowerCase(), momentumKey: 'scene:activity' },
        }),
    );

    box.append(
        pill(captive ? (sb.captive ?? '🔒 Captive') : (sb.free ?? '🔓 Free'), {
            extraClass: 'is-freedom',
            onClick: onFix ? () => onFix({ op: 'scene', captive: !captive }) : null,
            title: `${captive ? 'Captive: held by foes — ordinary random encounters are paused; escape and captor fights still happen' : 'Free: not held captive'}${onFix ? ` · click to switch to ${captive ? 'Free' : 'Captive'}` : ''}`,
            data: { captive: String(captive), momentumKey: 'scene:captive' },
        }),
    );
    return box;
}
