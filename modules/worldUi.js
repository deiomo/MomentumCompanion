// The scene bar above the chat box and the NPC / location / news codex.
// Everything is built with DOM calls and textContent: all of it comes from an AI.

import { getContext } from '../../../../extensions.js';
import { LOCATION_FIELDS, NEWS_FIELDS, NPC_FIELDS } from './trackers/core.js';
import { nameChange } from './engine/npcIdentity.js';
import { nameKey, identityKey } from './engine/text.js';
import { hasSceneState, renderSceneBadges, sceneState } from './sceneBadges.js';

const BAR_ID = 'momentum-world';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

function button(label, className, onClick, title = '') {
    const node = el('button', className, label);
    node.type = 'button';
    if (title) {
        node.title = title;
        node.setAttribute('aria-label', title);
    }
    node.addEventListener('click', onClick);
    return node;
}

function field(label, value, className = '') {
    const box = el('div', `momentum-world-field ${className}`.trim());
    box.append(el('span', 'momentum-world-label', label));
    if (Array.isArray(value)) {
        if (!value.length) box.append(el('span', 'momentum-world-value momentum-muted', '—'));
        else {
            const list = el('ul', 'momentum-world-list');
            value.forEach((item) => list.append(el('li', '', item)));
            box.append(list);
        }
    } else {
        box.append(el('span', 'momentum-world-value', value || '—'));
    }
    return box;
}

const ALIFE_LABELS = { online: 'ONLINE', offline: 'OFFLINE', goals: 'GOALS', relations: 'RELATIONSHIPS', factions: 'FACTIONS', developments: 'DEVELOPMENTS' };

function scenePanel(world) {
    const panel = el('div', 'momentum-world-panel');
    const scene = world?.scene ?? {};
    const quick = el('div', 'momentum-world-grid');
    quick.append(field('DATE', scene.date), field('TIME', scene.time), field('WEATHER', scene.weather));
    panel.append(quick);
    const state = sceneState(scene);
    const status = el('div', 'momentum-world-grid');
    status.append(field('ZONE', state.zone ?? ''), field('ACTIVITY', state.activity), field('FREEDOM', state.captive ? 'Captive' : 'Free'));
    panel.append(status);
    const info = el('div', 'momentum-world-grid momentum-world-grid-2');
    info.append(field('NEARBY NPCS', scene.npcs ?? []), field('CURRENT TASKS', scene.tasks ?? []));
    panel.append(info);
    if (scene.ooc) {
        const notes = el('details', 'momentum-world-ooc');
        notes.append(el('summary', '', 'GM NOTES / OOC (POTENTIAL SPOILERS)'), el('div', 'momentum-world-value', scene.ooc));
        panel.append(notes);
    }
    const alife = world?.alife;
    panel.append(el('div', 'momentum-world-heading', 'WORLD ACTIVITY'));
    if (!alife) {
        panel.append(el('div', 'momentum-muted', 'Nothing tracked yet.'));
    } else {
        const grid = el('div', 'momentum-world-grid momentum-world-grid-2');
        for (const [key, label] of Object.entries(ALIFE_LABELS)) grid.append(field(label, alife[key] ?? []));
        panel.append(grid);
    }
    return panel;
}

export function removeWorldBar() {
    document.getElementById(BAR_ID)?.remove();
}

/** Draws the scene bar (hidden during battles, where the combat HUD takes over). */
export function renderWorldBar(world, { show, inCombat, status, open, onToggle, onUpdate, onCodex, onShowReply, onFix = null }) {
    const host = document.getElementById('form_sheld');
    if (!show || inCombat || !host) {
        removeWorldBar();
        return;
    }
    let bar = document.getElementById(BAR_ID);
    if (!bar) {
        bar = el('div');
        bar.id = BAR_ID;
        bar.setAttribute('aria-label', 'Momentum world trackers');
    }
    // Keep the bar right above the battle HUD or the chat box.
    const hud = document.getElementById('momentum-hud');
    if (hud && hud.parentElement === host) {
        if (bar.nextElementSibling !== hud) host.insertBefore(bar, hud);
    } else if (host.firstElementChild !== bar) {
        host.prepend(bar);
    }
    bar.replaceChildren();

    const scene = world?.scene;
    const row = el('div', 'momentum-world-row');
    const where = el('div', 'momentum-world-where');
    where.append(el('span', 'momentum-world-location', scene?.location || 'Unknown location'));
    if (scene?.region) where.append(el('span', 'momentum-world-region', scene.region));
    row.append(where);
    const meta = [scene?.date, scene?.time, scene?.weather].filter(Boolean).join(' · ');
    if (meta) row.append(el('span', 'momentum-world-meta', meta));
    if (hasSceneState(scene) || onFix) row.append(renderSceneBadges(scene, { onFix, className: 'momentum-world-scene' }));
    const tools = el('div', 'momentum-world-tools');
    if (status?.text) {
        const note = el('span', `momentum-world-status is-${status.kind}`, status.kind === 'error' ? 'Update failed' : status.text);
        if (status.kind === 'error') note.title = status.text;
        note.setAttribute('role', 'status');
        tools.append(note);
    }
    const toggle = button(open ? 'World ▾' : 'World ▸', 'momentum-world-btn', onToggle, open ? 'Hide scene details and world activity' : 'Show scene details and world activity');
    toggle.setAttribute('aria-expanded', String(open));
    tools.append(toggle, button('Codex', 'momentum-world-btn', onCodex, 'Open the NPC, location and news codex'));
    const refresh = button('↻', 'momentum-world-btn', onUpdate, 'Update the trackers now');
    refresh.disabled = status?.kind === 'busy';
    tools.append(refresh);
    row.append(tools);
    bar.append(row);
    if (status?.kind === 'error') {
        const error = el('div', 'momentum-world-error', status.text);
        if (onShowReply) error.append(' ', button('See reply', 'momentum-world-btn momentum-world-reply-btn', onShowReply, 'Show what the tracker AI sent back'));
        bar.append(error);
    }
    if (open) bar.append(scenePanel(world));
}

// ---------- codex ----------

const TABS = [
    { key: 'npcs', label: 'NPCs', fields: NPC_FIELDS },
    { key: 'locations', label: 'Locations', fields: LOCATION_FIELDS },
    { key: 'news', label: 'News', fields: NEWS_FIELDS },
];

const FIELD_LABELS = {
    aliases: 'ALSO KNOWN AS', alife: 'A-LIFE', ooc: 'OOC', colour: 'COLOUR',
};

const WHY_TEXT = {
    pinned: 'you pinned them',
    party: 'joined the party',
    recurring: 'seen in 3+ scenes',
    'story thread': 'part of an A-Life goal or relation',
    'story AI': 'the tracker AI called them major',
};

/** "Major · joined the party" and the pin buttons for an NPC. */
function tierRow(npc, pinned, onPin) {
    const row = el('div', 'momentum-codex-tier');
    const major = npc.major !== false;
    const why = pinned ? 'pinned by you' : (WHY_TEXT[npc.majorWhy] ?? (major ? '' : 'met in passing'));
    row.append(el('span', `momentum-codex-badge ${major ? 'is-major' : 'is-minor'}`, major ? 'MAJOR' : 'MINOR'));
    if (why) row.append(el('span', 'momentum-muted', why));
    if (!onPin) return row;
    const pin = (tier) => () => onPin(npc, tier);
    if (pinned) {
        row.append(button('Unpin', 'momentum-world-btn momentum-codex-pin', pin(null), 'Let the story decide this NPC\'s tier again'));
    } else {
        const other = major ? 'minor' : 'major';
        row.append(button(`Pin as ${other}`, 'momentum-world-btn momentum-codex-pin', pin(other), other === 'major'
            ? 'Always treat this NPC as major: their notes stay in view and they are never dropped'
            : 'Treat this NPC as minor: a one-line note, and only listed while recent'));
        if (major) row.append(button('Pin as major', 'momentum-world-btn momentum-codex-pin', pin('major'), 'Keep this NPC major whatever happens'));
    }
    return row;
}

function entryDetails(entry, fields, tier = null) {
    const box = el('div', 'momentum-codex-details');
    const title = el('div', 'momentum-codex-title', entry.name);
    if (entry.colour) title.style.borderLeftColor = entry.colour;
    box.append(title);
    if (entry.nickname) box.append(el('div', 'momentum-codex-sub', `"${entry.nickname}"`));
    if (tier) box.append(tier);
    for (const key of fields) {
        if (['name', 'nickname', 'colour'].includes(key) || !entry[key]) continue;
        box.append(field(FIELD_LABELS[key] ?? key.toUpperCase(), entry[key]));
    }
    return box;
}

/**
 * Opens the codex popup with NPCs (major ones first), locations and news, newest first.
 * @param {{getPins?: () => object, onPin?: (npc: object, tier: string|null) => object}} [options]
 *   onPin pins an NPC (null unpins) and returns the recomputed world.
 */
export function openCodex(initialWorld, { getPins = () => ({}), onPin = null, onRename = null } = {}) {
    let world = initialWorld;
    const root = el('div', 'momentum-codex');
    const state = { tab: 'npcs', query: '', selected: null };
    const tabRow = el('div', 'momentum-codex-tabs');
    tabRow.setAttribute('role', 'tablist');
    const search = el('input', 'text_pole momentum-codex-search');
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search the codex');
    const body = el('div', 'momentum-codex-body');
    const list = el('div', 'momentum-codex-list');
    list.setAttribute('role', 'listbox');
    const details = el('div', 'momentum-codex-pane');
    body.append(list, details);
    root.append(tabRow, search, body);

    const draw = () => {
        tabRow.replaceChildren(...TABS.map((tab) => {
            const node = button(`${tab.label} (${world[tab.key].length})`, 'momentum-codex-tab', () => {
                state.tab = tab.key;
                state.selected = null;
                draw();
            });
            node.setAttribute('role', 'tab');
            node.setAttribute('aria-selected', String(state.tab === tab.key));
            if (state.tab === tab.key) node.classList.add('is-selected');
            return node;
        }));
        const tab = TABS.find((t) => t.key === state.tab);
        const query = state.query.toLowerCase();
        const matches = [...world[tab.key]].reverse()
            .filter((entry) => !query || Object.values(entry).some((value) => String(value).toLowerCase().includes(query)));
        const npcs = tab.key === 'npcs';
        const majors = npcs ? matches.filter((entry) => entry.major !== false) : matches;
        const minors = npcs ? matches.filter((entry) => entry.major === false) : [];
        const entries = [...majors, ...minors];
        // After a pin the world is rebuilt: keep the same NPC selected by name.
        if (state.selected && !entries.includes(state.selected)) {
            state.selected = entries.find((entry) => entry.name === state.selected.name) ?? null;
        }
        if (!entries.includes(state.selected)) state.selected = entries[0] ?? null;
        const item = (entry) => {
            const label = entry.type ? `${entry.name} · ${entry.type}` : entry.name;
            const node = button(label, 'momentum-codex-item', () => {
                state.selected = entry;
                draw();
            });
            node.setAttribute('role', 'option');
            node.setAttribute('aria-selected', String(entry === state.selected));
            if (entry === state.selected) node.classList.add('is-selected');
            if (entry.colour) node.style.borderLeftColor = entry.colour;
            if (npcs && entry.major === false) node.classList.add('is-minor');
            return node;
        };
        const nodes = [];
        // Headings only when both groups have someone in them.
        if (majors.length && minors.length) nodes.push(el('div', 'momentum-world-heading momentum-codex-group', 'MAJOR'));
        nodes.push(...majors.map(item));
        if (majors.length && minors.length) nodes.push(el('div', 'momentum-world-heading momentum-codex-group', 'MINOR'));
        nodes.push(...minors.map(item));
        list.replaceChildren(...nodes);
        // A pin can move the NPC to the other group: keep it in view.
        list.querySelector('.momentum-codex-item.is-selected')?.scrollIntoView?.({ block: 'nearest' });
        if (!entries.length) list.append(el('div', 'momentum-muted', query ? 'No matches.' : 'Nothing tracked yet.'));
        let tier = null;
        if (npcs && state.selected && state.selected.major !== undefined) {
            const pins = getPins() ?? {};
            const pinned = [state.selected.name, state.selected.nickname, ...(state.selected.aliases ?? [])].some((label) => {
                const k = label ? nameKey(label) : '';
                return Boolean(k && Object.hasOwn(pins, k) && pins[k]);
            });
            tier = tierRow(state.selected, pinned, onPin && ((npc, value) => {
                world = onPin(npc, value) ?? world;
                draw();
            }));
        }
        if (tier && onRename) {
            const from = state.selected.name;
            tier.append(button('Rename / merge', 'momentum-world-btn', () => {
                const input = el('input', 'text_pole');
                input.placeholder = 'Revealed name or existing NPC';
                input.maxLength = 40;
                input.setAttribute('aria-label', 'New name for ' + from);
                const note = el('span', 'momentum-muted');
                const save = button('Rename', 'momentum-world-btn', async () => {
                    const link = nameChange(from, input.value);
                    if (!link || save.disabled) return;
                    save.disabled = true;
                    const next = await onRename(from, link.to);
                    save.disabled = false;
                    if (!next) return;
                    world = next;
                    state.selected = world.npcs.find(npc => identityKey(npc.name) === identityKey(link.to));
                    search.value = state.query = '';
                    draw();
                });
                const check = () => {
                    const link = nameChange(from, input.value);
                    const target = link && world.npcs.find(n => identityKey(n.name) === identityKey(link.to));
                    save.disabled = !link;
                    save.textContent = target ? 'Confirm merge' : 'Rename';
                    note.textContent = target
                        ? `Merge ${from} into ${target.name}? Keep ${target.name}’s fields on conflicts and retain ${from} as an alias.`
                        : 'Updates the party and Codex. The old name stays searchable.';
                };
                input.addEventListener('input', check);
                check();
                tier.replaceChildren(input, note, save, button('Cancel', 'momentum-world-btn', draw));
                input.focus();
            }));
        }
        details.replaceChildren(state.selected ? entryDetails(state.selected, tab.fields, tier) : el('div', 'momentum-muted', ''));
    };
    search.addEventListener('input', () => {
        state.query = search.value.trim();
        draw();
    });
    draw();
    const { callGenericPopup, POPUP_TYPE } = getContext();
    callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true, okButton: 'Close' });
}

/** Shows the tracker AI's last raw reply (and thinking), to see why an update failed. */
export function openReply({ content, reasoning }) {
    const root = el('div', 'momentum-reply');
    root.append(el('div', 'momentum-world-heading', 'REPLY'), el('pre', 'momentum-reply-text', content || '(empty)'));
    if (reasoning) root.append(el('div', 'momentum-world-heading', 'THINKING'), el('pre', 'momentum-reply-text', reasoning));
    const { callGenericPopup, POPUP_TYPE } = getContext();
    callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true, okButton: 'Close' });
}

