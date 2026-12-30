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
export function renderWorldBar(world, { show, inCombat, spotted = null, status, open, onToggle, onUpdate, onCodex, onShowReply, onFix = null }) {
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
    race: 'RACE / SPECIES', role: 'ROLE / OCCUPATION', statusWhere: 'LAST KNOWN WHEREABOUTS',
    statusFeel: 'EMOTIONAL STATE', connection: 'CONNECTION TO MAIN CAST', triggers: 'BEHAVIORAL TRIGGERS',
    tone: 'VOICE & TONE', dialogue: 'EXAMPLE DIALOGUE', partOf: 'PART OF', traffic: 'USUAL OCCUPANTS & TRAFFIC',
    people: 'NOTABLE PEOPLE', actions: 'ACTIVITIES & SERVICES', objects: 'OBJECTS & RESOURCES',
    rules: 'RULES & DANGERS', time: 'SCHEDULE & CHANGES', access: 'WAYS IN, OUT & NEARBY DESTINATIONS',
    factionStanding: 'FACTION STANDING', lifeState: 'LIFE STATUS', wrongBelief: 'MISTAKEN BELIEFS', bonds: 'RELATIONSHIPS',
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

function entryDetails(entry, tab, tier, world, navigate) {
    const box = el('div', 'momentum-codex-details');
    const title = el('div', 'momentum-codex-title', entry.name);
    if (entry.colour) title.style.borderLeftColor = entry.colour;
    box.append(title);
    if (entry.nickname) box.append(el('div', 'momentum-codex-sub', `"${entry.nickname}"`));
    if (tier) box.append(tier);
    if (entry.lifeReview) box.append(field('NEEDS REVIEW', entry.lifeReview));
    if (entry.publicName) box.append(field('PUBLIC NAME', entry.publicName));
    if (entry.locks?.length) box.append(field('LOCKED', entry.locks.map(k => FIELD_LABELS[k] ?? k.toUpperCase()).join(', ')));
    if (entry.identities?.length) {
        const reports = entry.identities.map(r => {
            const scope = r.public ? 'public' : 'private' + (r.knownBy.length ? ' · witnesses ' + r.knownBy.join(', ') : '');
            return r.from + ' → ' + r.to + ' · ' + r.status + ' · ' + scope + (r.evidence ? ' · “' + r.evidence + '”' : '');
        });
        box.append(field('IDENTITY REPORTS', reports.reverse()));
    }
    if (tab.key === 'news') {
        for (const key of tab.fields) {
            if (key !== 'name' && entry[key]) box.append(field(FIELD_LABELS[key] ?? key.toUpperCase(), entry[key]));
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
            timeline.append(field(when(event.at), [FIELD_LABELS[event.key] || event.key, event.value].filter(Boolean).join(' · ')));
        }
        box.append(timeline);
    }
    if (entry.history?.length) {
        const history = el('details', 'momentum-codex-history');
        history.append(el('summary', '', 'Development history (' + entry.history.length + ')'));
        for (const h of [...entry.history].reverse()) history.append(field(when(h.at) + ' · ' + (FIELD_LABELS[h.key] ?? h.key), (h.before || '—') + ' → ' + (h.after || '—')));
        box.append(history);
    }
    return box;
}

function editProfile(entry, keys, submit, cancel) {
    const form = el('div', 'momentum-profile-editor');
    const controls = new Map();
    const addControl = (group, key) => {
        const label = FIELD_LABELS[key] ?? key.toUpperCase();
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
    onMerge = null, getCompanions = () => [], autoMerge = () => false, setAutoMerge = null,
    mergeProfiles = () => [], mergeProfile = () => '', setMergeProfile = null } = {}) {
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
        panel.replaceChildren(el('strong', '', heading), button('Close review', 'momentum-world-btn', close), ...rows);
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
    const scan = () => {
        const issues = scanCodex(world);
        display(issues.length ? 'Items to review (' + issues.length + ')' : 'No issues found', issues.map(({ entry, kind, reason }) =>
            button(entry.name + ' · ' + reason, 'momentum-world-btn', () => navigate(kind, entry))));
    };
    const log = () => {
        const rows = corrections();
        display(rows.length ? 'Corrections on this timeline' : 'No corrections yet', rows.map(row => {
            const { index, fix } = row;
            const line = el('div', 'momentum-codex-tier');
            const what = fix.to ? fix.from + ' → ' + fix.to : fix.from;
            const fields = Object.keys(fix.fields ?? {}).join(', ');
            const when = index < 0 ? 'Start' : 'Message ' + (index + 1);
            const action = fix.aiReview ? 'AI auto-merge · source message ' + fix.aiReview.message :
                fix.merge ? (fix.automatic ? 'automatic merge' : 'merge') : fix.action === 'archive' && !fix.value ? 'restore' : fix.action || fix.op;
            line.append(el('span', '', [when, what, action, fields].filter(Boolean).join(' · ')));
            if (row.skipped) line.append(el('small', '', 'Skipped · ' + row.skipped));
            const undo = button('Undo', 'momentum-world-btn', () => {
                const affected = undoDependencies(rows, row);
                const preview = el('div');
                const select = el('select', 'text_pole');
                if (affected.length) {
                    preview.append(field('Later corrections affected', affected.map(r =>
                        [r.index < 0 ? 'Start' : 'Message ' + (r.index + 1), r.fix.from, r.fix.action || r.fix.op,
                            ...Object.keys(r.fix.fields ?? {}), ...(r.fix.locks ?? []).map(k => 'lock ' + k)].join(' · '))));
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
        }));
    };
    function conflictChoices(box, drop, keep, take, kind) {
        for (const key of conflicts(drop, keep, kind)) {
            const line = el('div');
            line.append(field(key, [drop.name + ' · ' + drop[key], keep.name + ' · ' + keep[key]]));
            if (selectable(drop, keep, key, kind)) {
                const pick = el('select', 'text_pole');
                pick.setAttribute('aria-label', 'Keep ' + key + ' from');
                pick.append(new Option('Use ' + keep.name, 'keep'), new Option('Use ' + drop.name, 'drop'));
                pick.addEventListener('change', () => {
                    if (pick.value === 'drop') take.add(key);
                    else take.delete(key);
                });
                line.append(pick);
            } else {
                const locked = [drop, keep].find(entry => entry.locks?.includes(key));
                line.append(el('small', '', locked ? 'Locked · ' + locked.name
                    : PROFILE_LISTS.includes(key) ? 'Combine lists' : 'Life status · ' + keep.name));
            }
            box.append(line);
        }
    }

    function mergePanel(first = null, second = null) {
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
        const help = el('div', '', mergeExplanation);
        const options = el('div', 'momentum-codex-tier');
        const automatic = el('input');
        automatic.type = 'checkbox';
        automatic.checked = autoMerge();
        automatic.disabled = !setAutoMerge;
        automatic.addEventListener('change', () => {
            if (!setAutoMerge?.(automatic.checked)) automatic.checked = autoMerge();
        });
        const autoLabel = el('label', 'momentum-profile-lock');
        autoLabel.append(automatic, ' Auto-merge verified aliases in this chat');
        options.append(autoLabel, el('small', '', 'Local check after tracker updates outside combat. Requires a unique alias and a confirmed public identity or matching actor ID. No extra AI request.'));
        const aiLabel = el('label', 'momentum-codex-tier', 'AI auto-merge in this chat');
        const connection = el('select', 'text_pole');
        connection.setAttribute('aria-label', 'AI auto-merge connection profile');
        const profiles = [...mergeProfiles()].sort((a, b) => a.name.localeCompare(b.name));
        connection.append(new Option('Off', ''), ...profiles.map(p => new Option(p.name, p.id)));
        const selected = mergeProfile();
        if (selected && !profiles.some(p => p.id === selected)) {
            const missing = new Option('Missing profile (paused)', selected);
            missing.disabled = true;
            connection.append(missing);
        }
        connection.value = selected;
        connection.disabled = !setMergeProfile || (!profiles.length && !selected);
        connection.addEventListener('change', () => {
            if (!setMergeProfile?.(connection.value)) connection.value = mergeProfile();
        });
        aiLabel.append(connection);
        options.append(aiLabel, el('small', '', 'Choosing a profile sends it two NPC summaries and up to eight relevant chat excerpts. Costs up to one extra request per tracker update outside combat. Requires high confidence and a public reveal verified in the story. Party members, private identities and conflicts need manual review.'));
        if (!profiles.length) options.append(el('small', '', 'Create a SillyTavern Connection Profile to enable AI review.'));
        const manual = el('div', 'momentum-codex-tier');
        const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));
        const left = pick(sorted, 'First NPC', first ?? sorted[0]);
        const right = pick(sorted, 'Second NPC', second ?? sorted.find(e => e !== (first ?? sorted[0])));
        const list = el('div', 'momentum-merge-list');
        const feedback = el('div');
        feedback.setAttribute('role', 'status');
        const cards = [];
        const review = button('Review selected', 'momentum-world-btn', () => {
            const selected = cards.filter(c => c.check.checked);
            if (!selected.length) { feedback.textContent = 'Select a pair to merge.'; return; }
            const chosen = selected.map(c => c.read());
            const unique = new Set(chosen.flatMap(p => [p.drop, p.keep]));
            if (unique.size !== chosen.length * 2) {
                feedback.textContent = 'An NPC appears twice. Merge one pair first, then review the remaining suggestions.';
                return;
            }
            const save = button('Confirm merge (' + chosen.length + ')', 'momentum-world-btn', async () => {
                save.disabled = true;
                try {
                    const next = await onMerge(chosen.map(pair => ({ ...pair, take: [...pair.take] })));
                    if (!next) return;
                    world = next;
                    const kept = chosen[0].keep.name;
                    state.tab = 'npcs';
                    state.selected = world.npcs.find(n => n.name === kept);
                    if (state.selected?.archived) archived.checked = true;
                    search.value = state.query = '';
                    close();
                    draw();
                    toastr.success('Merged ' + chosen.length + ' pair(s). Undo in Correction history.', 'Momentum');
                } finally { save.disabled = false; }
            });
            const summaries = chosen.map(pair => {
                const { drop, keep } = pair;
                pair.take = new Set();
                const summary = el('div', '', label(drop) + ' → ' + label(keep));
                conflictChoices(summary, drop, keep, pair.take, 'npcs');
                return summary;
            });
            display('Confirm public names', [help, ...summaries, save,
                button('Back', 'momentum-world-btn', show)]);
            panel.scrollTop = 0;
        });
        function add(pair, select = false) {
            const { drop, keep, reason } = pair;
            const block = mergeBlock(drop, keep, companions);
            const box = el('div', 'momentum-codex-tier');
            const check = el('input');
            check.type = 'checkbox';
            check.disabled = Boolean(block);
            check.checked = select && !block;
            const heading = el('label', 'momentum-profile-lock');
            heading.append(check, label(drop) + ' + ' + label(keep));
            const names = [keep, drop];
            const choice = pick(names, 'Name to keep for ' + drop.name + ' and ' + keep.name, keep);
            choice.disabled = Boolean(block);
            const weak = ['Shared name or prefix', 'Matching nickname'].includes(reason);
            const confidence = pair.auto ? 'Verified' : weak ? 'Low confidence' : 'Review';
            box.append(heading, el('small', '', block || confidence + ' · ' + reason));
            if (!block) box.append(el('span', '', 'Keep name'), choice);
            const card = { check, box, pair, read: () => ({
                keep: names[choice.selectedIndex], drop: names[1 - choice.selectedIndex],
            }) };
            cards.push(card);
            if (select) list.prepend(box);
            else list.append(box);
        }
        function addManual(a, b) {
            if (!a || !b || a === b) { feedback.textContent = 'Choose two different NPCs.'; return; }
            const found = cards.find(c => [c.pair.keep, c.pair.drop].includes(a) && [c.pair.keep, c.pair.drop].includes(b));
            if (found) {
                found.check.checked = !found.check.disabled;
                list.prepend(found.box);
            } else add({ drop: a, keep: b, reason: 'Manual selection' }, true);
            feedback.textContent = '';
        }
        manual.append(el('span', '', 'Missing a match? Choose any two NPCs.'), left, right,
            button('Add pair', 'momentum-world-btn', () => addManual(sorted[left.selectedIndex], sorted[right.selectedIndex])));
        for (const pair of pairs) add(pair);
        if (first && second) addManual(first, second);
        const actions = el('div', 'momentum-codex-tier');
        actions.append(review, button('Select verified aliases', 'momentum-world-btn', () => {
            const verified = cards.filter(c => c.pair.auto);
            for (const c of cards) c.check.checked = Boolean(c.pair.auto);
            feedback.textContent = verified.length + ' locally verified pair(s) selected. A shared first name or nickname alone is insufficient.';
        }));
        function show() {
            display('Merge duplicate NPCs', [help, options, manual, actions, feedback, list]);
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
                        toastr.success(label + ' complete.', 'Momentum');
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
    const unresolved = button('Unresolved names', 'momentum-world-btn', () => {
        display('Unresolved names', observationRows(world, async decision => {
            const next = await onCorrect({ op: 'codex', kind: 'npcs', action: 'resolve',
                from: decision.name, id: decision.target, observation: decision.observation, choice: decision.choice });
            if (!next) return;
            world = next;
            close();
            draw();
            if (world.unresolved?.length) unresolved.click();
        }, 'momentum-world-btn'));
    });
    if (onCorrect) tools.append(unresolved);
    if (health) tools.append(button('Codex Health & Repair', 'momentum-world-btn', healthPanel));
    if (onMerge) tools.append(button('Merge duplicates', 'momentum-world-btn', () => mergePanel()));
    tools.append(button('Check consistency', 'momentum-world-btn', scan));
    if (onUndo) tools.append(button('Correction history', 'momentum-world-btn', log));
    root.append(tabRow, tools, panel, search, showArchived, body);
    archived.addEventListener('change', () => draw());

    const draw = () => {
        unresolved.hidden = !world.unresolved?.length;
        unresolved.textContent = 'Unresolved names (' + (world.unresolved?.length ?? 0) + ')';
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
        if (state.selected && tab.key !== 'news' && onCorrect) {
            tier ??= el('div', 'momentum-codex-tier');
            const entry = state.selected;
            const from = entry.name;
            const kind = tab.key;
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
            const review = (proposed = '') => {
                const pool = npcs && onMerge ? mergeEntries(world.npcs, getCompanions()) : world[kind];
                const input = el('input', 'text_pole');
                input.placeholder = 'Revealed name or existing profile';
                input.maxLength = 40;
                input.value = proposed;
                input.setAttribute('aria-label', 'New name for ' + from);
                const note = el('div', 'momentum-muted momentum-profile-review');
                const take = new Set();
                const save = button('Rename', 'momentum-world-btn', async () => {
                    const link = nameChange(from, input.value);
                    if (!link || save.disabled) return;
                    save.disabled = true;
                    try { await submit({ action: 'rename', to: link.to, take: [...take] }); }
                    finally { save.disabled = false; }
                });
                const separate = button('Keep separate', 'momentum-world-btn', () => submit({ action: 'separate', to: input.value.trim() }));
                const check = () => {
                    const link = nameChange(from, input.value);
                    const target = link && findTarget(pool, link.to);
                    take.clear();
                    const problem = target === null ? 'Several places match. Choose a unique name first.'
                        : !target ? '' : npcs ? mergeBlock(entry, target, getCompanions())
                        : apart(entry, target) ? 'Undo Keep separate first.' : overflowProblem(entry, target);
                    save.disabled = !link || Boolean(problem);
                    save.textContent = target ? 'Confirm merge' : 'Rename';
                    separate.hidden = !target || apart(entry, target);
                    note.textContent = target
                        ? `Merge ${from} into ${target.name}? Choose which conflicting values to keep. Source locks take priority. Lists combine. The old name stays searchable.`
                        : 'The new name becomes public. The old name stays searchable.';
                    if (problem) note.textContent = problem;
                    else if (target && npcs) note.append(el('p', '', mergeExplanation));
                    if (target) conflictChoices(note, entry, target, take, kind);
                };
                input.addEventListener('input', check);
                check();
                tier.replaceChildren(input, note, save, separate, button('Cancel', 'momentum-world-btn', draw));
                input.focus();
            };
            if (npcs && onMerge) {
                tier.append(button('Merge with another NPC', 'momentum-world-btn', () => mergePanel(entry)));
            }
            tier.append(button('Rename / merge', 'momentum-world-btn', () => review()));
            tier.append(button('Edit profile', 'momentum-world-btn', () => {
                details.replaceChildren(editProfile(entry, tab.fields, submit, draw));
                details.scrollTop = 0;
            }));
            if (npcs) tier.append(button(entry.archived ? 'Restore' : 'Archive', 'momentum-world-btn',
                () => submit({ action: 'archive', value: !entry.archived })));
            for (const other of suggestions(world[kind], entry).slice(0, 4)) {
                tier.append(button('Review ' + other.name, 'momentum-world-btn', () => npcs && onMerge ? mergePanel(entry, other) : review(other.name)));
            }
        }
        details.replaceChildren(state.selected ? entryDetails(state.selected, tab, tier, world, navigate) : el('div', 'momentum-muted', ''));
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

