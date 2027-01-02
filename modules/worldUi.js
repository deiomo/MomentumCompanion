import { observationRows } from './observationUi.js';
// The scene bar above the chat box and the NPC / location / news codex.
// Everything is built with DOM calls and textContent: all of it comes from an AI.

import { getContext } from '../../../../extensions.js';
import { LOCATION_FIELDS, NEWS_FIELDS, NPC_FIELDS } from './trackers/core.js';
import { mergeEntries, duplicatePairs, conflicts, mergeBlock, mergeExplanation, selectable, overflowProblem } from './trackers/merges.js';
import { undoDependencies } from './trackers/timeline.js';
import { scanCodex } from './trackers/review.js';
import { NPC_SECTIONS, LOCATION_SECTIONS, profileFieldLength } from './trackers/schema.js';
import { placeLinks, relatedActivity } from './trackers/references.js';
import { NOTES, PROFILE_LISTS, suggestions, apart, placeProfile } from './trackers/profiles.js';
import { nameChange, LIFE_STATES } from './engine/npcIdentity.js';
import { nameKey, identityKey } from './engine/text.js';
import { hasSceneState, renderSceneBadges, sceneState } from './sceneBadges.js';

const BAR_ID = 'momentum-world';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

function optionEl(text, value = text, selected = false) {
    const node = el('option', '', text);
    node.value = value;
    if (selected) node.selected = true;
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
export function renderWorldBar(world, { show, inCombat, spotted = null, status, open, reviewCount = 0, onToggle, onUpdate, onCodex, onShowReply, onFix = null }) {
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
    if (spotted || hasSceneState(scene) || onFix) row.append(renderSceneBadges(scene, { onFix, spotted, className: 'momentum-world-scene' }));
    const tools = el('div', 'momentum-world-tools');
    if (status?.text) {
        const note = el('span', `momentum-world-status is-${status.kind}`, status.kind === 'error' ? 'Update failed' : status.text);
        if (status.kind === 'error') note.title = status.text;
        note.setAttribute('role', 'status');
        tools.append(note);
    }
    const toggle = button(open ? 'World ▾' : 'World ▸', 'momentum-world-btn', onToggle, open ? 'Hide scene details and world activity' : 'Show scene details and world activity');
    toggle.setAttribute('aria-expanded', String(open));
    const codexLabel = reviewCount > 0 ? `Codex (${reviewCount})` : 'Codex';
    const codexTitle = reviewCount > 0
        ? `Open the Codex (${reviewCount} item${reviewCount === 1 ? '' : 's'} awaiting review)`
        : 'Open the NPC, location and news codex';
    tools.append(toggle, button(codexLabel, `momentum-world-btn${reviewCount > 0 ? ' has-review' : ''}`, onCodex, codexTitle));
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
    race: 'RACE / SPECIES', role: 'ROLE / OCCUPATION', statusWhere: 'LAST KNOWN WHEREABOUTS',
    statusFeel: 'EMOTIONAL STATE', connection: 'CONNECTION TO MAIN CAST', triggers: 'BEHAVIORAL TRIGGERS',
    tone: 'VOICE & TONE', dialogue: 'EXAMPLE DIALOGUE', partOf: 'PART OF', traffic: 'USUAL OCCUPANTS & TRAFFIC',
    people: 'NOTABLE PEOPLE', actions: 'ACTIVITIES & SERVICES', objects: 'OBJECTS & RESOURCES',
    rules: 'RULES & DANGERS', time: 'SCHEDULE & CHANGES', access: 'WAYS IN, OUT & NEARBY DESTINATIONS',
    factionStanding: 'FACTION STANDING', lifeState: 'LIFE STATUS', wrongBelief: 'MISTAKEN BELIEFS', bonds: 'RELATIONSHIPS',
    aliases: 'ALSO KNOWN AS', alife: 'A-LIFE', ooc: 'OOC', colour: 'COLOUR', appearance: 'APPEARANCE',
    presence: 'PRESENCE & BODY LANGUAGE', quirk: 'QUIRK / HABIT', tags: 'PERSONALITY TAGS',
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

function section(title, open = false) {
    const group = el('details', 'momentum-codex-section');
    group.open = open;
    group.append(el('summary', '', title));
    return group;
}

function sectionsFor(fields) {
    return fields === NPC_FIELDS ? NPC_SECTIONS : LOCATION_SECTIONS;
}

function profileSections(box, world, entry, tab, navigate) {
    const links = tab.key === 'locations' ? placeLinks(world, entry) : {};
    for (const [title, keys] of sectionsFor(tab.fields)) {
        const group = section(title, keys.includes('name') || keys.includes('condition'));
        for (const key of keys) {
            if (['name', 'nickname', 'colour'].includes(key)) continue;
            const label = FIELD_LABELS[key] ?? key.toUpperCase();
            if (links[key]) {
                if (!links[key].length) continue;
                const row = el('div', 'momentum-world-field');
                row.append(el('span', 'momentum-world-label', label));
                const values = el('div', 'momentum-codex-links');
                for (const { kind, target, label } of links[key]) {
                    values.append(target ? button(label, 'momentum-world-btn', () => navigate(kind, target)) : el('span', '', label));
                }
                row.append(values);
                group.append(row);
            } else if (entry[key]?.length) group.append(field(label, entry[key]));
        }
        if (group.children.length > 1) box.append(group);
    }
    const { activity, news } = relatedActivity(world, tab.key, entry);
    if (activity.length || news.length) {
        const group = section('Related activity & news');
        for (const { key, text } of activity) group.append(field(ALIFE_LABELS[key] ?? key, text));
        for (const item of news) {
            const label = [item.date, item.type, item.name].filter(Boolean).join(' · ');
            group.append(button(label, 'momentum-world-btn', () => navigate('news', item)));
        }
        box.append(group);
    }
}

const humanFieldLabel = key => FIELD_LABELS[key] ?? String(key).replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();

const npcQuickSummary = (entry, companions = []) => {
    const bits = [];
    if (companions.some(n => identityKey(n) === identityKey(entry.name))) bits.push('Party companion');
    if (entry.rosterOnly) bits.push('no Codex notes yet');
    if (entry.role) bits.push(entry.role);
    if (entry.race) bits.push(entry.race);
    if (entry.faction) bits.push(entry.faction);
    if (entry.statusWhere) bits.push('at ' + entry.statusWhere);
    if (entry.publicName) bits.push('publicly ' + entry.publicName);
    if (entry.firstSeen != null) bits.push(entry.firstSeen < 0 ? 'start' : 'msg ' + (entry.firstSeen + 1));
    return bits.join(' · ') || 'No details recorded yet';
};

function entryDetails(entry, tab, tier, world, navigate, onMakePublic = null) {
    const box = el('div', 'momentum-codex-details');
    const title = el('div', 'momentum-codex-title', entry.name);
    if (entry.colour) title.style.borderLeftColor = entry.colour;
    box.append(title);
    if (entry.nickname) box.append(el('div', 'momentum-codex-sub', `"${entry.nickname}"`));
    if (tier) box.append(tier);
    if (entry.lifeReview) box.append(field('NEEDS REVIEW', entry.lifeReview));
    if (entry.publicName) {
        const pubBox = field('PUBLIC NAME (PRIVATE IDENTITY)', `Known publicly as “${entry.publicName}” — “${entry.name}” was revealed privately.`);
        if (onMakePublic) {
            pubBox.append(button(`Make “${entry.name}” public`, 'momentum-world-btn momentum-codex-pin', onMakePublic,
                `Everyone can now use ${entry.name} openly (also unblocks merging with other profiles)`));
        }
        box.append(pubBox);
    }
    if (entry.locks?.length) box.append(field('LOCKED', entry.locks.map(humanFieldLabel).join(', ')));
    if (entry.identities?.length) {
        const reports = entry.identities.map(r => {
            const scope = r.public ? 'public' : 'private' + (r.knownBy.length ? ' · witnesses ' + r.knownBy.join(', ') : '');
            return r.from + ' → ' + r.to + ' · ' + r.status + ' · ' + scope + (r.evidence ? ' · “' + r.evidence + '”' : '');
        });
        box.append(field('IDENTITY REPORTS', reports.reverse()));
    }
    if (tab.key === 'news') {
        for (const key of tab.fields) {
            if (key !== 'name' && entry[key]) box.append(field(humanFieldLabel(key), entry[key]));
        }
    } else profileSections(box, world, entry, tab, navigate);
    const when = at => at < 0 ? 'Earlier chat or start' : 'Message ' + (at + 1);
    if (entry.firstSeen != null) {
        const timeline = el('details', 'momentum-codex-history');
        timeline.append(el('summary', '', 'Profile timeline'));
        const events = [
            { at: entry.firstSeen, key: 'First recorded', value: '' },
            ...(entry.sources ?? []),
            ...(entry.identities ?? []).map(r => ({ at: r.at ?? -1, key: 'Identity · ' + r.status, value: r.from + ' → ' + r.to })),
            ...(entry.history ?? []).filter(h => !NOTES.includes(h.key)).map(h =>
                ({ at: h.at, key: h.key, value: (h.before || '—') + ' → ' + (h.after || '—') })),
        ];
        for (const event of events.sort((a,b) => a.at - b.at)) {
            timeline.append(field(when(event.at), [humanFieldLabel(event.key), event.value].filter(Boolean).join(' · ')));
        }
        box.append(timeline);
    }
    if (entry.history?.length) {
        const history = el('details', 'momentum-codex-history');
        history.append(el('summary', '', 'Development history (' + entry.history.length + ')'));
        for (const h of [...entry.history].reverse()) history.append(field(when(h.at) + ' · ' + humanFieldLabel(h.key), (h.before || '—') + ' → ' + (h.after || '—')));
        box.append(history);
    }
    return box;
}

function editProfile(entry, keys, submit, cancel) {
    const form = el('div', 'momentum-profile-editor');
    const controls = new Map();
    const addControl = (group, key) => {
        const label = humanFieldLabel(key);
        const row = el('div', 'momentum-profile-row');
        const input = el(key === 'lifeState' ? 'select' : 'textarea', 'text_pole');
        if (key === 'lifeState') {
            for (const value of ['', ...LIFE_STATES]) {
                const option = el('option', '', value || 'Unknown');
                option.value = value;
                input.append(option);
            }
        } else {
            input.rows = PROFILE_LISTS.includes(key) ? 3 : 2;
            input.maxLength = profileFieldLength(key);
        }
        input.setAttribute('aria-label', label);
        input.value = PROFILE_LISTS.includes(key) ? (entry[key] ?? []).join('\n') : entry[key] ?? '';
        const lock = el('input');
        lock.type = 'checkbox';
        lock.checked = entry.locks?.includes(key) ?? false;
        lock.setAttribute('aria-label', 'Lock ' + label);
        const toggle = el('label', 'momentum-profile-lock');
        toggle.append(lock, ' Lock');
        row.append(el('span', 'momentum-world-label', label + (PROFILE_LISTS.includes(key) ? ' · ONE PER LINE' : '')), toggle, input);
        group.append(row);
        controls.set(key, { input, lock, initial: input.value });
    };
    for (const [title, fields] of sectionsFor(keys)) {
        const group = section(title, fields.includes('name') || fields.includes('condition'));
        for (const key of fields) {
            if (key !== 'name' && key !== 'aliases') addControl(group, key);
        }
        form.append(group);
    }
    const save = button('Save profile', 'momentum-world-btn', async () => {
        const fields = {};
        const locks = [];
        for (const [key, { input, lock, initial }] of controls) {
            if (lock.checked) locks.push(key);
            if (input.value !== initial || (key === 'lifeState' && lock.checked !== !!entry.locks?.includes(key))) {
                fields[key] = PROFILE_LISTS.includes(key) ? input.value.split(/\r?\n/) : input.value.trim();
            }
        }
        save.disabled = true;
        try { await submit({ action: 'edit', fields, locks }); }
        finally { save.disabled = false; }
    });
    form.prepend(el('div', 'momentum-muted', 'Locked fields ignore tracker changes. Enter one note per line for lists, up to eight.'));
    form.append(save, button('Cancel', 'momentum-world-btn', cancel));
    return form;
}

/**
 * Opens the codex popup with NPCs (major ones first), locations and news, newest first.
 * @param {{getPins?: () => object, onPin?: (npc: object, tier: string|null) => object}} [options]
 *   onPin pins an NPC (null unpins) and returns the recomputed world.
 */
export function openCodex(initialWorld, { getPins = () => ({}), onPin = null, onCorrect = null, corrections = () => [], onUndo = null, health = null,
    onMerge = null, getCompanions = () => [], autoMerge = () => true, setAutoMerge = null,
    mergeProfiles = () => [], mergeProfile = () => '', mergeProfileOverride = null, setMergeProfile = null,
    trackingEnabled = null, onTrackingOptions = null, onUpdateNow = null } = {}) {
    let world = initialWorld;
    const root = el('div', 'momentum-codex');
    const state = { tab: 'npcs', query: '', selected: null };
    const statusBanner = el('div', 'momentum-codex-banner');
    statusBanner.hidden = true;
    const tabRow = el('div', 'momentum-codex-tabs');
    tabRow.setAttribute('role', 'tablist');
    const search = el('input', 'text_pole momentum-codex-search');
    search.type = 'search';
    search.placeholder = 'Search people, aliases, places or news…';
    search.setAttribute('aria-label', 'Search the codex');
    const body = el('div', 'momentum-codex-body');
    const list = el('div', 'momentum-codex-list');
    list.setAttribute('role', 'listbox');
    const details = el('div', 'momentum-codex-pane');
    body.append(list, details);
    const archived = el('input');
    archived.type = 'checkbox';
    const showArchived = el('label', 'momentum-profile-lock');
    showArchived.append(archived, ' Include archived');
    const tools = el('div', 'momentum-codex-tier');
    const panel = el('div', 'momentum-codex-review');
    panel.hidden = true;
    const close = () => { panel.hidden = true; panel.replaceChildren(); };
    const display = (heading, rows) => {
        panel.hidden = false;
        panel.replaceChildren(el('strong', '', heading), button('Close', 'momentum-world-btn', close), ...rows);
    };
    const navigate = (kind, entry) => {
        state.tab = kind;
        state.selected = entry;
        if (entry.archived) archived.checked = true;
        search.value = state.query = '';
        close();
        draw();
        details.scrollTop = 0;
    };
    const makePublic = async (npc) => {
        if (!onCorrect || !npc?.publicName) return false;
        const next = await onCorrect({ op: 'rename', kind: 'npcs', action: 'rename', from: npc.publicName, id: npc.id, to: npc.name });
        if (!next) return false;
        world = next;
        state.selected = world.npcs.find(n => n.id === npc.id) ?? world.npcs.find(n => identityKey(n.name) === identityKey(npc.name)) ?? state.selected;
        return true;
    };
    const markSeparate = async (a, b) => {
        if (!onCorrect || !a?.id || !b?.id || a.rosterOnly || b.rosterOnly) return false;
        const next = await onCorrect({ op: 'codex', kind: 'npcs', action: 'separate', from: a.name, id: a.id, to: b.name, targetId: b.id });
        if (!next) return false;
        world = next;
        globalThis.toastr?.info?.(`Marked ${a.name} and ${b.name} as different people. Undo anytime in Correction history.`, 'Momentum');
        return true;
    };
    const scan = () => {
        const issues = scanCodex(world);
        display(issues.length ? 'Items to review (' + issues.length + ')' : 'No consistency issues found', issues.length
            ? issues.map(({ entry, kind, reason }) => button(entry.name + ' · ' + reason, 'momentum-world-btn', () => navigate(kind, entry)))
            : [el('div', 'momentum-muted', 'All tracked NPCs, locations and relationships look consistent.')]);
    };
    const log = () => {
        const rows = corrections();
        display(rows.length ? 'Corrections on this timeline (' + rows.length + ')' : 'No corrections yet', rows.length ? rows.map(row => {
            const { index, fix } = row;
            const line = el('div', 'momentum-codex-tier');
            const what = fix.to ? fix.from + ' → ' + fix.to : fix.from;
            const fields = Object.keys(fix.fields ?? {}).map(humanFieldLabel).join(', ');
            const when = index < 0 ? 'Start' : 'Message ' + (index + 1);
            const action = fix.aiReview ? 'AI auto-merge · source message ' + fix.aiReview.message :
                fix.merge ? (fix.automatic ? 'automatic merge' : 'merge') :
                fix.action === 'separate' ? 'kept separate' :
                fix.action === 'archive' && !fix.value ? 'restore' : fix.action || fix.op;
            line.append(el('span', '', [when, what, action, fields].filter(Boolean).join(' · ')));
            if (row.skipped) line.append(el('small', '', 'Skipped · ' + row.skipped));
            const undo = button('Undo', 'momentum-world-btn', () => {
                const affected = undoDependencies(rows, row);
                const preview = el('div');
                const select = el('select', 'text_pole');
                if (affected.length) {
                    preview.append(field('Later corrections affected', affected.map(r =>
                        [r.index < 0 ? 'Start' : 'Message ' + (r.index + 1), r.fix.from, r.fix.action || r.fix.op,
                            ...Object.keys(r.fix.fields ?? {}).map(humanFieldLabel), ...(r.fix.locks ?? []).map(k => 'lock ' + humanFieldLabel(k))].join(' · '))));
                    select.setAttribute('aria-label', 'Later corrections');
                    const add = (key, text) => {
                        const option = el('option', '', text);
                        option.value = key;
                        select.append(option);
                    };
                    add('', 'Choose what to do with later corrections');
                    if (affected.every(r => ['edit', 'archive'].includes(r.fix.action))) {
                        if (fix.id && !fix.id.startsWith('party:')) add('source', 'Apply to ' + fix.from);
                        if (fix.targetId && !fix.targetId.startsWith('party:')) add('destination', 'Apply to ' + fix.to);
                    }
                    add('remove', 'Undo these corrections together');
                    preview.append(select);
                }
                const confirm = button('Confirm undo', 'momentum-world-btn', async () => {
                    confirm.disabled = true;
                    const next = await onUndo(row, select.value, affected);
                    if (!next) { confirm.disabled = false; return; }
                    world = next;
                    draw();
                    log();
                });
                confirm.disabled = affected.length > 0;
                select.addEventListener('change', () => { confirm.disabled = !select.value; });
                undo.replaceWith(preview, el('span', 'momentum-muted', row.fix.automatic || affected.some(r => r.fix.automatic) ? 'Undo and turn off automatic merges for this chat?' : 'Replay later events without this correction?'),
                    confirm, button('Cancel', 'momentum-world-btn', log));
            });
            line.append(undo);
            return line;
        }) : [el('div', 'momentum-muted', 'Edits, renames, merges and Keep separate decisions appear here and can be undone.')]);
    };
    function conflictChoices(box, drop, keep, take, kind) {
        const list = conflicts(drop, keep, kind);
        if (!list.length) return 0;
        box.append(el('div', 'momentum-world-label', 'CONFLICTING DETAILS — CHOOSE WHICH TO KEEP'));
        for (const key of list) {
            const human = humanFieldLabel(key);
            const line = el('div', 'momentum-merge-conflict');
            const fmt = v => Array.isArray(v) ? v.join('; ') : String(v);
            line.append(field(human, [keep.name + ': ' + fmt(keep[key]), drop.name + ': ' + fmt(drop[key])]));
            if (selectable(drop, keep, key, kind)) {
                const pick = el('select', 'text_pole');
                pick.setAttribute('aria-label', 'Keep ' + human + ' from');
                pick.append(optionEl('Keep from ' + keep.name, 'keep'), optionEl('Keep from ' + drop.name, 'drop'));
                pick.checked = take.has(key);
                if (take.has(key)) pick.value = 'drop';
                pick.addEventListener('change', () => {
                    if (pick.value === 'drop') take.add(key);
                    else take.delete(key);
                });
                line.append(pick);
            } else {
                const locked = [drop, keep].find(entry => entry.locks?.includes(key));
                line.append(el('small', 'momentum-muted', locked ? 'Locked on ' + locked.name
                    : PROFILE_LISTS.includes(key) ? 'Both lists will combine automatically' : 'Uses life status from ' + keep.name));
            }
            box.append(line);
        }
        return list.length;
    }

    /** 1-screen side-by-side Merge view rendered directly in the detail pane for an NPC. */
    function openSingleMerge(sourceEntry, initialOther = null, { onBack = null } = {}) {
        const companions = getCompanions();
        const entries = mergeEntries(world.npcs, companions);
        const others = entries.filter(e => e.id !== sourceEntry.id && identityKey(e.name) !== identityKey(sourceEntry.name));
        const back = onBack ?? (() => draw());
        if (!others.length) {
            details.replaceChildren(
                el('div', 'momentum-codex-title', 'Merge ' + sourceEntry.name),
                el('div', 'momentum-muted', 'No other NPC profiles exist yet to merge with.'),
                button('Back to profile', 'momentum-world-btn', back),
            );
            return;
        }
        const suggestedSet = new Set(suggestions(entries, sourceEntry));
        const ordered = [
            ...others.filter(e => suggestedSet.has(e)).sort((a, b) => a.name.localeCompare(b.name)),
            ...others.filter(e => !suggestedSet.has(e)).sort((a, b) => a.name.localeCompare(b.name)),
        ];
        let partner = (initialOther && ordered.find(e => e.id === initialOther.id || identityKey(e.name) === identityKey(initialOther.name))) ?? ordered[0];
        const isParty = e => companions.some(n => identityKey(n) === identityKey(e.name));
        const defaultKeepFirst = (a, b) => {
            if (isParty(b) && !isParty(a)) return false;
            if (isParty(a) && !isParty(b)) return true;
            return a.name.length >= b.name.length;
        };
        let keepFirst = defaultKeepFirst(sourceEntry, partner);
        const take = new Set();

        const wrap = el('div', 'momentum-profile-editor momentum-single-merge');
        const renderForm = () => {
            wrap.replaceChildren();
            wrap.append(
                el('div', 'momentum-codex-title', `Merge “${sourceEntry.name}” with another NPC`),
                el('div', 'momentum-muted', 'Fixes duplicate Codex records for the same character — not for fusing demons (yet!). The other name stays searchable as an alias, and you can undo anytime in Correction history.'),
            );

            const step1 = el('div', 'momentum-merge-step');
            step1.append(el('span', 'momentum-world-label', '1. WHO IS THE SAME PERSON?'));
            const partnerPick = el('select', 'text_pole');
            partnerPick.setAttribute('aria-label', 'Merge target NPC');
            for (const cand of ordered) {
                const tag = (suggestedSet.has(cand) ? '★ Suggested · ' : '') + cand.name +
                    (isParty(cand) ? ' (party)' : '') + (cand.archived ? ' (archived)' : '');
                partnerPick.append(optionEl(tag, cand.id, cand === partner));
            }
            partnerPick.selectedIndex = Math.max(0, ordered.indexOf(partner));
            partnerPick.addEventListener('change', () => {
                partner = ordered[partnerPick.selectedIndex] ?? ordered[0];
                keepFirst = defaultKeepFirst(sourceEntry, partner);
                take.clear();
                renderForm();
            });
            step1.append(partnerPick);
            wrap.append(step1);

            // Side-by-side summary cards
            const compare = el('div', 'momentum-merge-compare');
            for (const person of [sourceEntry, partner]) {
                const card = el('div', 'momentum-merge-card');
                card.append(
                    el('strong', '', person.name + (isParty(person) ? ' (party)' : '')),
                    el('div', 'momentum-muted', npcQuickSummary(person, companions)),
                );
                compare.append(card);
            }
            wrap.append(compare);

            const keep = keepFirst ? sourceEntry : partner;
            const drop = keepFirst ? partner : sourceEntry;

            const step2 = el('div', 'momentum-merge-step');
            step2.append(el('span', 'momentum-world-label', '2. WHICH PUBLIC NAME SHOULD STAY?'));
            const keepPick = el('select', 'text_pole');
            keepPick.setAttribute('aria-label', 'Public name to keep');
            keepPick.append(
                optionEl(`Keep “${sourceEntry.name}” (“${partner.name}” becomes an alias)`, 'first', keepFirst),
                optionEl(`Keep “${partner.name}” (“${sourceEntry.name}” becomes an alias)`, 'second', !keepFirst),
            );
            keepPick.value = keepFirst ? 'first' : 'second';
            keepPick.addEventListener('change', () => {
                keepFirst = keepPick.value === 'first';
                take.clear();
                renderForm();
            });
            step2.append(keepPick);
            wrap.append(step2);

            const problem = mergeBlock(drop, keep, companions);
            if (problem) {
                const warn = el('div', 'momentum-merge-block');
                warn.append(el('strong', '', 'Cannot merge yet: '), el('span', '', problem));
                for (const p of [sourceEntry, partner]) {
                    if (p.publicName && onCorrect) {
                        warn.append(' ', button(`Make “${p.name}” public`, 'momentum-world-btn', async () => {
                            if (await makePublic(p)) {
                                const refreshedA = world.npcs.find(n => n.id === sourceEntry.id) ?? sourceEntry;
                                const refreshedB = world.npcs.find(n => n.id === partner.id) ?? partner;
                                openSingleMerge(refreshedA, refreshedB, { onBack });
                            }
                        }));
                    }
                }
                if (apart(sourceEntry, partner) && onUndo) {
                    warn.append(' ', button('Open Correction history', 'momentum-world-btn', () => { draw(); log(); }));
                }
                wrap.append(warn);
            } else {
                const conflictBox = el('div', 'momentum-merge-step');
                const count = conflictChoices(conflictBox, drop, keep, take, 'npcs');
                if (count) wrap.append(conflictBox);
                else wrap.append(el('div', 'momentum-muted', 'No conflicting fields — notes and aliases will combine cleanly.'));
            }

            const btnRow = el('div', 'momentum-codex-tier');
            const confirm = button(`Merge into “${keep.name}”`, 'momentum-world-btn is-primary', async () => {
                confirm.disabled = true;
                try {
                    const next = await onMerge([{ drop, keep, take: [...take] }]);
                    if (!next) return;
                    world = next;
                    state.tab = 'npcs';
                    state.selected = world.npcs.find(n => n.id === keep.id || identityKey(n.name) === identityKey(keep.name)) ?? world.npcs[0] ?? null;
                    if (state.selected?.archived) archived.checked = true;
                    search.value = state.query = '';
                    close();
                    draw();
                    globalThis.toastr?.success?.(`Merged ${drop.name} into ${keep.name}. Undo anytime in Correction history.`, 'Momentum');
                } finally {
                    confirm.disabled = false;
                }
            });
            confirm.disabled = Boolean(problem);
            btnRow.append(confirm);
            if (!sourceEntry.rosterOnly && !partner.rosterOnly && onCorrect && !apart(sourceEntry, partner)) {
                btnRow.append(button('Not same person (Keep separate)', 'momentum-world-btn', async () => {
                    if (await markSeparate(sourceEntry, partner)) back();
                }));
            }
            btnRow.append(button('Cancel', 'momentum-world-btn', back));
            wrap.append(btnRow);
        };
        renderForm();
        details.replaceChildren(wrap);
        details.scrollTop = 0;
    }

    function mergePanel(first = null, second = null) {
        if (first && !second) {
            close();
            openSingleMerge(first, null);
            return;
        }
        if (first && second) {
            close();
            openSingleMerge(first, second);
            return;
        }
        const companions = getCompanions();
        const entries = mergeEntries(world.npcs, companions);
        const pairs = duplicatePairs(entries, companions);
        const label = e => e.name + (companions.some(n => identityKey(n) === identityKey(e.name)) ? ' (party)' : '') +
            (e.archived ? ' (archived)' : '');
        const pick = (names, title, selected) => {
            const select = el('select', 'text_pole');
            select.setAttribute('aria-label', title);
            for (const e of names) select.append(el('option', '', label(e)));
            select.selectedIndex = Math.max(0, names.indexOf(selected));
            return select;
        };

        const feedback = el('div', 'momentum-muted');
        feedback.setAttribute('role', 'status');
        const list = el('div', 'momentum-merge-list');
        const cards = [];

        const finishBatch = async (chosen) => {
            const next = await onMerge(chosen.map(pair => ({ ...pair, take: [...(pair.take ?? [])] })));
            if (!next) return false;
            world = next;
            const kept = chosen[0].keep.name;
            state.tab = 'npcs';
            state.selected = world.npcs.find(n => n.name === kept) ?? state.selected;
            if (state.selected?.archived) archived.checked = true;
            search.value = state.query = '';
            close();
            draw();
            globalThis.toastr?.success?.('Merged ' + chosen.length + ' pair(s). Undo in Correction history.', 'Momentum');
            return true;
        };

        const review = button('Merge selected', 'momentum-world-btn', async () => {
            const selected = cards.filter(c => c.check.checked);
            if (!selected.length) { feedback.textContent = 'Tick one or more pairs below, or click Merge on any card.'; return; }
            const chosen = selected.map(c => c.read());
            const unique = new Set(chosen.flatMap(p => [p.drop, p.keep]));
            if (unique.size !== chosen.length * 2) {
                feedback.textContent = 'An NPC appears in two selected pairs. Merge one pair first, then review the rest.';
                return;
            }
            const hasConflicts = chosen.some(({ drop, keep }) => conflicts(drop, keep, 'npcs').some(k => selectable(drop, keep, k, 'npcs')));
            if (!hasConflicts) {
                review.disabled = true;
                try { await finishBatch(chosen); }
                finally { review.disabled = false; }
                return;
            }
            const save = button('Confirm merge (' + chosen.length + ')', 'momentum-world-btn is-primary', async () => {
                save.disabled = true;
                try { await finishBatch(chosen); }
                finally { save.disabled = false; }
            });
            const summaries = chosen.map(pair => {
                const { drop, keep } = pair;
                pair.take = new Set();
                const summary = el('div', 'momentum-merge-step', label(drop) + ' → ' + label(keep));
                conflictChoices(summary, drop, keep, pair.take, 'npcs');
                return summary;
            });
            display('Resolve conflicting fields', [...summaries, save, button('Back', 'momentum-world-btn', show)]);
            panel.scrollTop = 0;
        });

        for (const pair of pairs) {
            const { drop, keep, reason } = pair;
            const block = mergeBlock(drop, keep, companions);
            const box = el('div', 'momentum-merge-pair-card');
            const head = el('div', 'momentum-codex-tier');
            const check = el('input');
            check.type = 'checkbox';
            check.disabled = Boolean(block);
            const heading = el('label', 'momentum-profile-lock');
            heading.append(check, ' ', el('strong', '', label(drop) + '  ↔  ' + label(keep)));
            const weak = ['Shared name or prefix', 'Matching nickname'].includes(reason);
            const confidence = pair.auto ? '✓ Verified alias' : weak ? 'Possible match' : 'Needs review';
            head.append(heading, el('span', 'momentum-codex-badge' + (pair.auto ? ' is-major' : ''), confidence + ' · ' + reason));
            box.append(head);

            const summaries = el('div', 'momentum-merge-compare');
            for (const person of [drop, keep]) {
                const sub = el('div', 'momentum-merge-card');
                sub.append(el('strong', '', person.name), el('div', 'momentum-muted', npcQuickSummary(person, companions)));
                summaries.append(sub);
            }
            box.append(summaries);

            const names = [keep, drop];
            const choice = pick(names, 'Name to keep for ' + drop.name + ' and ' + keep.name, keep);
            choice.disabled = Boolean(block);
            const readPair = () => ({ keep: names[choice.selectedIndex], drop: names[1 - choice.selectedIndex] });

            const controls = el('div', 'momentum-codex-tier');
            if (block) {
                controls.append(el('small', 'momentum-muted', 'Blocked: ' + block));
                for (const p of [drop, keep]) {
                    if (p.publicName && onCorrect) {
                        controls.append(button(`Make “${p.name}” public`, 'momentum-world-btn', async () => {
                            if (await makePublic(p)) { draw(); mergePanel(); }
                        }));
                    }
                }
            } else {
                controls.append(el('span', 'momentum-muted', 'Keep name:'), choice);
                const pairConflicts = conflicts(drop, keep, 'npcs').some(k => selectable(drop, keep, k, 'npcs'));
                const quickMerge = button(pairConflicts ? 'Compare & merge…' : 'Merge now', 'momentum-world-btn', async () => {
                    const currentPair = readPair();
                    if (conflicts(currentPair.drop, currentPair.keep, 'npcs').some(k => selectable(currentPair.drop, currentPair.keep, k, 'npcs'))) {
                        close();
                        openSingleMerge(currentPair.keep, currentPair.drop, { onBack: () => { draw(); mergePanel(); } });
                        return;
                    }
                    quickMerge.disabled = true;
                    try { await finishBatch([currentPair]); }
                    finally { quickMerge.disabled = false; }
                });
                controls.append(quickMerge);
            }
            if (!drop.rosterOnly && !keep.rosterOnly && onCorrect && !apart(drop, keep)) {
                controls.append(button('Not same person', 'momentum-world-btn', async () => {
                    if (await markSeparate(drop, keep)) {
                        draw();
                        mergePanel();
                    }
                }));
            }
            box.append(controls);
            cards.push({ check, box, pair, read: readPair });
            list.append(box);
        }

        if (!pairs.length) {
            list.append(el('div', 'momentum-muted', 'No duplicate NPCs detected right now. You can still compare any two NPCs below, or select an NPC and click “Merge into…”.'));
        }

        const actions = el('div', 'momentum-codex-tier');
        if (pairs.length > 0) {
            actions.append(review);
            const verifiedCount = cards.filter(c => c.pair.auto).length;
            if (verifiedCount > 0) {
                actions.append(button(`Select verified aliases (${verifiedCount})`, 'momentum-world-btn', () => {
                    for (const c of cards) c.check.checked = Boolean(c.pair.auto);
                    feedback.textContent = verifiedCount + ' verified pair(s) selected.';
                }));
            }
        }

        // Manual two-NPC picker (1 click straight to side-by-side comparison!)
        const manualBox = el('details', 'momentum-codex-section');
        manualBox.open = pairs.length === 0 && entries.length >= 2;
        manualBox.append(el('summary', '', 'Compare & merge any two NPCs manually'));
        if (entries.length >= 2) {
            const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
            const left = pick(sorted, 'First NPC', sorted[0]);
            const right = pick(sorted, 'Second NPC', sorted[1]);
            const manualRow = el('div', 'momentum-codex-tier');
            manualRow.append(left, right, button('Compare & merge…', 'momentum-world-btn', () => {
                const a = sorted[left.selectedIndex];
                const b = sorted[right.selectedIndex];
                if (!a || !b || a === b) { feedback.textContent = 'Choose two different NPCs.'; return; }
                close();
                openSingleMerge(a, b, { onBack: () => { draw(); mergePanel(); } });
            }));
            manualBox.append(manualRow);
        } else {
            manualBox.append(el('div', 'momentum-muted', 'At least two NPCs are needed to merge.'));
        }

        // Collapsible Auto-Merge Settings & Rules (automatic by default; collapsed to keep Merge screen clean)
        const settingsBox = el('details', 'momentum-codex-section');
        settingsBox.open = false;
        const effectiveProfileId = mergeProfile();
        const profiles = [...mergeProfiles()].sort((a, b) => a.name.localeCompare(b.name));
        const activeProfileName = profiles.find(p => p.id === effectiveProfileId)?.name;
        const activeAutoSummary = [
            autoMerge() ? 'verified aliases on' : 'paused in this chat',
            effectiveProfileId && (activeProfileName ? `AI review: ${activeProfileName}` : 'AI review on'),
        ].filter(Boolean).join(', ');
        settingsBox.append(el('summary', '', 'Auto-merge settings & rules' + (activeAutoSummary ? ` (${activeAutoSummary})` : '')));
        const options = el('div', 'momentum-profile-editor');
        const automatic = el('input');
        automatic.type = 'checkbox';
        automatic.checked = autoMerge();
        automatic.disabled = !setAutoMerge;
        automatic.addEventListener('change', () => {
            if (!setAutoMerge?.(automatic.checked)) automatic.checked = autoMerge();
        });
        const autoLabel = el('label', 'momentum-profile-lock');
        autoLabel.append(automatic, ' Auto-merge duplicate NPCs in this chat (on by default)');
        options.append(autoLabel, el('small', 'momentum-muted', 'Merges verified public aliases locally (0 extra AI calls) and checks suspect duplicates automatically after tracker updates. Undoing an auto-merge pauses it in this chat.'));
        const aiRow = el('div', 'momentum-codex-tier');
        const aiLabel = el('label', 'momentum-codex-tier', 'AI auto-merge profile in this chat:');
        const connection = el('select', 'text_pole');
        connection.setAttribute('aria-label', 'AI auto-merge connection profile');
        const overrideMode = mergeProfileOverride ? mergeProfileOverride() : (effectiveProfileId || '');
        const autoOptionLabel = activeProfileName && overrideMode === 'auto'
            ? `Automatic (${activeProfileName})`
            : 'Automatic (tracker / active profile)';
        connection.append(
            optionEl(autoOptionLabel, 'auto'),
            optionEl('Off in this chat', ''),
            ...profiles.map(p => optionEl(p.name, p.id)),
        );
        const selected = overrideMode;
        if (selected && selected !== 'auto' && !profiles.some(p => p.id === selected)) {
            const missing = optionEl('Missing profile (paused)', selected);
            missing.disabled = true;
            connection.append(missing);
        }
        connection.value = selected;
        connection.disabled = !setMergeProfile;
        connection.addEventListener('change', () => {
            if (!setMergeProfile?.(connection.value)) {
                connection.value = mergeProfileOverride ? mergeProfileOverride() : (mergeProfile() || '');
            }
        });
        aiLabel.append(connection);
        aiRow.append(aiLabel);
        options.append(aiRow, el('small', 'momentum-muted', 'Automatically uses your World Trackers / active Connection Profile when an explicit identity reveal appears in story prose (up to 1 extra request per tracker update outside combat). Party members, private identities and conflicting profiles always stay manual.'));
        if (!profiles.length) options.append(el('small', 'momentum-muted', 'Create a SillyTavern Connection Profile to enable background AI duplicate review (verified alias merges still run automatically with 0 extra calls).'));
        options.append(el('small', 'momentum-muted', mergeExplanation));
        settingsBox.append(options);

        const mergeDisclaimer = el('div', 'momentum-muted', 'For fixing duplicate Codex entries of the same character — not for fusing demons (yet!).');

        function show() {
            const heading = pairs.length ? `Merge duplicate NPCs (${pairs.length} suggested)` : 'Merge duplicate NPCs';
            display(heading, [mergeDisclaimer, ...(actions.children.length ? [actions] : []), feedback, list, manualBox, settingsBox]);
            panel.scrollTop = 0;
        }
        show();
    }

    function healthPanel() {
        const data = health.inspect();
        if (!data) {
            display('Chat changed', [el('div', '', 'Reopen the Codex in the current chat.')]);
            return;
        }
        world = data.world;
        draw();
        const { stale, suspended, snapshots, issues, repairs } = data;
        const findings = scanCodex(world);
        const count = stale.length + suspended.length + issues.length + findings.length;
        const rows = [el('div', '', 'Scan, rebuild, repair and snapshots run locally. Only Regenerate sends a tracker request.')];
        const action = (label, key, input, confirmation) => {
            const run = async () => {
                const buttons = panel.querySelectorAll('button');
                for (const control of buttons) control.disabled = true;
                try {
                    const next = await health.perform(key, input);
                    if (next) {
                        world = next;
                        healthPanel();
                        globalThis.toastr?.success?.(label + ' complete.', 'Momentum');
                    }
                } finally {
                    for (const control of buttons) control.disabled = false;
                }
            };
            return button(label, 'momentum-world-btn', !confirmation ? run : () => {
                display(label, [el('div', '', confirmation), button('Confirm', 'momentum-world-btn', run),
                    button('Cancel', 'momentum-world-btn', healthPanel)]);
                panel.scrollTop = 0;
            });
        };
        const controls = el('div', 'momentum-codex-tier');
        controls.append(action('Rebuild Codex', 'rebuild'), button('Review profiles (' + findings.length + ')', 'momentum-world-btn', scan));
        if (onUndo) controls.append(button('View corrections', 'momentum-world-btn', log));
        rows.push(controls);
        if (issues.length) rows.push(field('Party and continuity', issues));
        if (repairs.length) {
            const names = { roster: 'Create party profile', archive: 'Restore active companion', cleanLinks: 'Clear missing separation links' };
            const preview = repairs.map(r => names[r.action] + ' · ' + r.from);
            rows.push(field('Available repairs', preview), action('Repair Safe Issues', 'repair', repairs,
                'Save these changes in Correction history? ' + preview.join(', ')));
        }
        if (suspended.length) rows.push(field('Skipped corrections · review in Correction history', suspended.map(r =>
            (r.index < 0 ? 'Start' : 'Message ' + (r.index + 1)) + ' · ' + r.name + ' · ' + r.reason)));
        if (stale.length) rows.push(el('div', '', 'Review from oldest to newest. Edited replies lose their own update. Later replies may still contain outdated details.'));
        for (const row of stale) {
            const line = el('div', 'momentum-codex-tier');
            const title = 'Message ' + (row.index + 1) + ' · ' + row.reason;
            line.append(el('span', '', title), action('Regenerate', 'regenerate', row,
                title + '. Send one AI tracker request and replace this reply’s tracker data? Later updates stay in place.'));
            rows.push(line);
        }
        rows.push(el('strong', '', 'Manual snapshots (' + snapshots.length + '/5)'),
            el('small', '', 'Saved in this chat. Restore requires the same messages and swipes. Later messages replay normally.'));
        if (snapshots.length < 5) rows.push(action('Save snapshot', 'snapshot'));
        for (const item of [...snapshots].reverse()) {
            const line = el('div', 'momentum-codex-tier');
            const title = new Date(item.at).toLocaleString() + ' · ' + item.messages.length + ' messages';
            line.append(el('span', '', title), action('Restore snapshot', 'restore', item,
                'Restore tracker data, profile corrections and pins through ' + title + '? Party names and life status may change on replay.'),
                action('Delete snapshot', 'remove', item, 'Delete the saved snapshot from ' + title + '?'));
            rows.push(line);
        }
        display('Codex Health & Repair · ' + count + ' to review', rows);
        panel.scrollTop = 0;
    }

    const runUpdateNow = async (triggerBtn) => {
        if (!onUpdateNow) return;
        if (triggerBtn) triggerBtn.disabled = true;
        try {
            const next = await onUpdateNow();
            if (next) {
                world = next;
                draw();
            }
        } finally {
            if (triggerBtn) triggerBtn.disabled = false;
        }
    };

    const unresolved = button('Unresolved names', 'momentum-world-btn', () => {
        display('Unresolved names (' + (world.unresolved?.length ?? 0) + ')', observationRows(world, async decision => {
            const next = await onCorrect({ op: 'codex', kind: 'npcs', action: 'resolve',
                from: decision.name, id: decision.target, observation: decision.observation, choice: decision.choice });
            if (!next) return;
            world = next;
            close();
            draw();
            if (world.unresolved?.length) unresolved.click();
        }, 'momentum-world-btn'));
    });
    const mergeBtn = onMerge ? button('Merge duplicates', 'momentum-world-btn', () => mergePanel()) : null;
    const consistencyBtn = button('Check consistency', 'momentum-world-btn', scan);
    if (onCorrect) tools.append(unresolved);
    if (mergeBtn) tools.append(mergeBtn);
    tools.append(consistencyBtn);
    if (health) tools.append(button('Codex Health & Repair', 'momentum-world-btn', healthPanel));
    if (onUndo) tools.append(button('Correction history', 'momentum-world-btn', log));
    if (onUpdateNow) {
        const updateBtn = button('↻ Update now', 'momentum-world-btn', () => runUpdateNow(updateBtn), 'Scan the latest story messages into the Codex');
        tools.append(updateBtn);
    }
    if (onTrackingOptions) {
        tools.append(button('Tracking settings', 'momentum-world-btn', async () => {
            const next = await onTrackingOptions();
            if (next) world = next;
            draw();
        }, 'Choose automatic, manual, or inline-sheet tracking'));
    }
    root.append(statusBanner, tabRow, tools, panel, search, showArchived, body);
    archived.addEventListener('change', () => draw());

    const draw = () => {
        const isTrackingOn = trackingEnabled ? Boolean(trackingEnabled()) : true;
        if (!isTrackingOn) {
            statusBanner.hidden = false;
            statusBanner.replaceChildren(
                el('span', '', 'Background AI updates are off — showing saved Codex records and any inline story sheets (0 extra calls).'),
            );
            if (onTrackingOptions) {
                statusBanner.append(button('Enable automatic or manual updates…', 'momentum-world-btn', async () => {
                    const next = await onTrackingOptions();
                    if (next) world = next;
                    draw();
                }));
            }
        } else {
            statusBanner.hidden = true;
            statusBanner.replaceChildren();
        }

        const unresolvedCount = world.unresolved?.length ?? 0;
        unresolved.hidden = !unresolvedCount;
        unresolved.textContent = `Unresolved names (${unresolvedCount})`;
        unresolved.className = `momentum-world-btn${unresolvedCount ? ' has-review' : ''}`;

        if (mergeBtn) {
            const companions = getCompanions();
            const pairs = duplicatePairs(mergeEntries(world.npcs ?? [], companions), companions);
            const verifiedCount = pairs.filter(p => p.auto).length;
            mergeBtn.textContent = pairs.length ? `Merge duplicates (${pairs.length})` : 'Merge duplicates';
            mergeBtn.className = `momentum-world-btn${verifiedCount > 0 ? ' has-review' : ''}`;
            mergeBtn.title = verifiedCount > 0
                ? `${verifiedCount} verified alias pair(s) ready to merge (${pairs.length} total suggestion${pairs.length === 1 ? '' : 's'})`
                : 'Review and combine duplicate NPC profiles';
        }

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
        showArchived.hidden = tab.key !== 'npcs' || !world.npcs.some(n => n.archived);
        const matches = [...world[tab.key]].reverse()
            .filter(entry => !entry.archived || archived.checked || query)
            .filter((entry) => !query || Object.values(entry).some((value) => String(value).toLowerCase().includes(query)));
        const npcs = tab.key === 'npcs';
        const majors = npcs ? matches.filter((entry) => entry.major !== false) : matches;
        const minors = npcs ? matches.filter((entry) => entry.major === false) : [];
        const entries = [...majors, ...minors];
        // Keep the same profile selected across a rebuild, even with namesakes.
        if (state.selected && !entries.includes(state.selected)) {
            state.selected = entries.find(entry => state.selected.id ? entry.id === state.selected.id : entry.name === state.selected.name) ?? null;
        }
        if (!entries.includes(state.selected)) state.selected = entries[0] ?? null;
        const item = (entry) => {
            const label = entry.type ? `${entry.name} · ${entry.type}` : entry.name + (entry.archived ? ' · archived' : '');
            const place = tab.key === 'locations' && (entry.region || entry.partOf);
            const node = button(place ? label + ' · ' + place : label, 'momentum-codex-item', () => {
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
        if (!entries.length) {
            const emptyBox = el('div', 'momentum-codex-empty');
            emptyBox.append(el('div', 'momentum-muted', query ? 'No matches.' : 'Nothing tracked yet in this chat.'));
            if (!query && onUpdateNow) {
                const scanBtn = button('↻ Scan latest scene now', 'momentum-world-btn', () => runUpdateNow(scanBtn));
                emptyBox.append(scanBtn);
            }
            list.append(emptyBox);
        }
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
        let onMakeEntryPublic = null;
        if (state.selected && tab.key !== 'news' && onCorrect) {
            tier ??= el('div', 'momentum-codex-tier');
            const entry = state.selected;
            const from = entry.name;
            const kind = tab.key;
            if (npcs && entry.publicName) {
                onMakeEntryPublic = async () => {
                    if (await makePublic(entry)) draw();
                };
            }
            const findTarget = (pool, name) => npcs ? pool.find(n => identityKey(n.name) === identityKey(name))
                : placeProfile(pool, name, entry.region);
            const submit = async change => {
                const op = npcs && change.action === 'rename' ? 'rename' : 'codex';
                const target = change.to && findTarget(world[kind], change.to);
                const next = await onCorrect({ op, kind, from, id: entry.id, ...(target && { targetId: target.id }), ...change });
                if (!next) return;
                world = next;
                close();
                if (change.action === 'rename') {
                    state.selected = world[kind].find(n => n.id === entry.id) ?? world[kind].find(n => identityKey(n.name) === identityKey(change.to));
                    search.value = state.query = '';
                }
                draw();
            };
            const openRenameInput = (proposed = '') => {
                const pool = npcs && onMerge ? mergeEntries(world.npcs, getCompanions()) : world[kind];
                const input = el('input', 'text_pole');
                input.placeholder = npcs ? 'New public name (e.g. Tomas Vale)' : 'New name or existing location to merge';
                input.maxLength = 40;
                input.value = proposed;
                input.setAttribute('aria-label', 'New name for ' + from);
                const note = el('div', 'momentum-muted momentum-profile-review');
                const take = new Set();
                const save = button('Save name', 'momentum-world-btn', async () => {
                    const link = nameChange(from, input.value);
                    if (!link || save.disabled) return;
                    const target = findTarget(pool, link.to);
                    if (npcs && onMerge && target && target.id !== entry.id) {
                        openSingleMerge(entry, target);
                        return;
                    }
                    save.disabled = true;
                    try { await submit({ action: 'rename', to: link.to, take: [...take] }); }
                    finally { save.disabled = false; }
                });
                const separate = button('Keep separate', 'momentum-world-btn', () => submit({ action: 'separate', to: input.value.trim() }));
                const check = () => {
                    const link = nameChange(from, input.value);
                    const target = link && findTarget(pool, link.to);
                    take.clear();
                    if (npcs && onMerge && target && target.id !== entry.id) {
                        save.disabled = false;
                        save.textContent = `Compare & merge with ${target.name} →`;
                        separate.hidden = true;
                        note.textContent = `“${target.name}” already exists in the Codex. Click “Compare & merge” to combine them safely.`;
                        return;
                    }
                    const problem = target === null ? 'Several places match. Choose a unique name first.'
                        : !target ? '' : npcs ? mergeBlock(entry, target, getCompanions())
                        : apart(entry, target) ? 'Undo Keep separate first.' : overflowProblem(entry, target);
                    save.disabled = !link || Boolean(problem);
                    save.textContent = target ? 'Confirm merge' : 'Save name';
                    separate.hidden = !target || apart(entry, target);
                    note.textContent = target
                        ? `Merge ${from} into ${target.name}? Choose which conflicting values to keep. Source locks take priority. Lists combine. The old name stays searchable.`
                        : `Updates ${from}’s public name. "${from}" stays searchable as an alias.`;
                    if (problem) note.textContent = problem;
                    else if (target && npcs) note.append(el('p', '', mergeExplanation));
                    if (target) conflictChoices(note, entry, target, take, kind);
                };
                input.addEventListener('input', check);
                check();
                tier.replaceChildren(input, note, save, separate, button('Cancel', 'momentum-world-btn', draw));
                input.focus();
            };
            tier.append(button(npcs && onMerge ? 'Rename' : 'Rename / merge', 'momentum-world-btn', () => openRenameInput(),
                npcs && onMerge ? 'Change this NPC’s public name (keeping the old name as an alias)' : 'Rename or merge into another location'));
            if (npcs && onMerge) {
                const mergeCandidates = mergeEntries(world.npcs, getCompanions()).filter(e => e.id !== entry.id);
                const mergeSingleBtn = button('Merge into…', 'momentum-world-btn', () => openSingleMerge(entry),
                    'Combine this NPC with another profile for the same person');
                mergeSingleBtn.disabled = mergeCandidates.length === 0;
                tier.append(mergeSingleBtn);
            }
            tier.append(button('Edit profile', 'momentum-world-btn', () => {
                details.replaceChildren(editProfile(entry, tab.fields, submit, draw));
                details.scrollTop = 0;
            }));
            if (npcs) tier.append(button(entry.archived ? 'Restore' : 'Archive', 'momentum-world-btn',
                () => submit({ action: 'archive', value: !entry.archived })));
            for (const other of suggestions(world[kind], entry).slice(0, 3)) {
                tier.append(button('Possible match: ' + other.name, 'momentum-world-btn has-review',
                    () => npcs && onMerge ? openSingleMerge(entry, other) : openRenameInput(other.name),
                    `Compare ${entry.name} and ${other.name} side-by-side to merge or keep separate`));
            }
        }
        details.replaceChildren(state.selected ? entryDetails(state.selected, tab, tier, world, navigate, onMakeEntryPublic) : el('div', 'momentum-muted', ''));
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

