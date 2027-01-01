import { selectable } from './merges.js';
import { prefixKeys } from './timeline.js';
import { reviewNames, resolveObservation, bindObservations, finishObservations, observation, recordFields } from '../identityReview.js';
// Momentum world trackers: scene, A-Life, NPCs, locations and news.
// Pure module (no SillyTavern imports) so it can be tested in Node.
// Updates come from a separate AI call (saved on the message they describe)
// or from sheets the story AI still writes in its replies.

import { eventText } from '../engine/eventText.js';
import { hashString, parseTags, identityProse } from '../engine/tags.js';
import { resolveSelectedChoice, splitStoryChoices } from '../engine/choices.js';
import { replayMessages } from '../replay.js';
import { apart, combineProfiles, matches, noteReport, observe, profile, placeProfile, changedPlace, restoreProfile, labels as profileLabels, reassignRole, resolveBonds, updateKnowledge, traceNotes, PROFILE_KINDS } from './profiles.js';
import { nameChange, replyNameChanges, identityReports } from '../engine/npcIdentity.js';
import { isSystemMessage, isOutOfCharacter, nameKey, identityKey, numberedRole } from '../engine/text.js';

import { normalizeUpdate, parseSheets, cleanList, cleanTier, cleanScene, cleanEntity, createWorld, NPC_FIELDS, LOCATION_FIELDS, LIST_LENGTH } from './schema.js';
export { normalizeUpdate, parseSheets, cleanTier, cleanScene, createWorld, NPC_FIELDS, LOCATION_FIELDS, NEWS_FIELDS, SCENE_FIELDS, ALIFE_FIELDS, SCENE_LISTS } from './schema.js';

const MAX_ENTRIES = { npcs: 300, locations: 200, news: 150 };
const norm = nameKey;

// Titles that start many names: "Lady" alone must never stand for "Lady Lunchroom".
export const NAME_TITLES = new Set(['the', 'a', 'an', 'old', 'big', 'little', 'young', 'lady', 'lord', 'sir', 'dame', 'mr', 'mrs', 'ms', 'miss', 'mister', 'madam', 'dr', 'doctor', 'professor', 'prof', 'king', 'queen', 'prince', 'princess', 'captain', 'general', 'officer', 'guard', 'saint', 'st', 'uncle', 'aunt', 'grandma', 'grandpa',
    // Words that start sentences, so a name beginning with one is never matched on it alone.
    'you', 'and', 'but', 'her', 'his', 'its', 'not', 'now', 'yes', 'why', 'how', 'who', 'all', 'one', 'two', 'our', 'new', 'red', 'mad', 'sad', 'shy']);

/** "Jimble" for "Jimble Pebblesworth": the first word of a longer name, when it can stand alone. */
export function shortName(name) {
    const words = String(name ?? '').trim().split(/\s+/);
    if (words.length < 2 || numberedRole(name)) return '';
    const first = words[0].replace(/[^\p{L}\p{N}'-]/gu, '');
    return first.length >= 3 && !NAME_TITLES.has(first.toLowerCase()) ? first : '';
}

const isOneWord = (name) => !/\s/.test(String(name ?? '').trim());

// Name keys per entity, worked out again only when its name or nickname changes (replays are hot).
const keyCache = new WeakMap();

function entityKeys(entity) {
    const cached = keyCache.get(entity);
    if (cached && cached.name === entity.name && cached.nickname === entity.nickname) return cached;
    const keys = { exact: identityKey(entity.name), name: entity.name, nickname: entity.nickname, full: norm(entity.name), nick: norm(entity.nickname), short: norm(shortName(entity.name)) };
    keyCache.set(entity, keys);
    return keys;
}

function findEntity(list, entity, npc) {
    // The same name first, so a nickname that matches another entry never renames it into a duplicate.
    const name = norm(entity.name);
    const exact = name && list.find((item) => entityKeys(item).full === name);
    if (exact) return exact;
    if (!npc) {
        const keys = [name, norm(entity.nickname)].filter(Boolean);
        return list.find(item => keys.includes(entityKeys(item).full) || keys.includes(entityKeys(item).nick));
    }
    const matches = list.filter(item => {
        const { full, nick } = entityKeys(item);
        return nick === name || item.aliases?.some(label => norm(label) === name) ||
            (entity.nickname && !numberedRole(entity.nickname) && full === norm(entity.nickname));
    });
    return matches.length === 1 ? matches[0] : null;
}

/**
 * The same NPC under a shorter or longer name: "Jimble" and "Jimble Pebblesworth". Only when
 * exactly one NPC fits, so two Jimbles are never merged.
 */
function findByShortName(list, entity) {
    if (isOneWord(entity.name)) {
        const key = norm(entity.name);
        const matches = list.filter((item) => entityKeys(item).short === key);
        return matches.length === 1 ? { found: matches[0], keepName: true } : null;
    }
    const short = norm(shortName(entity.name));
    if (!short) return null;
    const matches = list.filter((item) => entityKeys(item).full === short && isOneWord(item.name));
    const longer = list.filter((item) => entityKeys(item).short === short);
    return matches.length === 1 && !longer.length ? { found: matches[0], keepName: false } : null;
}

// Evict older background records first. A campaign with 300 majors
// must still retain its active party and current scene.
function prune(list, max, priority) {
    if (list.length <= max) return;
    if (!priority) return list.splice(0, list.length - max);
    const groups = [[], [], [], []];
    for (const npc of list) groups[priority(npc)].push(npc);
    const remove = new Set(groups.flat().slice(0, list.length - max));
    list.splice(0, list.length, ...list.filter(e => !remove.has(e)));
}

function prunePlaces(list, scene) {
    if (list.length <= MAX_ENTRIES.locations) return;
    const current = placeProfile(list, scene?.location, scene?.region);
    prune(list, MAX_ENTRIES.locations, p => p === current ? 3 : p.hidden ? 2 : p.locks?.length ? 1 : 0);
}

function retention(world, names) {
    let counts;
    const present = new Set((world.scene?.npcs ?? []).map(identityKey));
    return npc => {
        const key = identityKey(npc.publicName || npc.name);
        if (names?.companions?.has(key)) return 3;
        if (present.has(key) || npc.locks?.length || npc.hidden || npc.apart?.length) return 2;
        const why = majorWhy(npc, npcLabels(npc, counts ??= shortCounts(world.npcs)), names ?? {});
        return why === 'party' || why === 'pinned' ? 2 : why ? 1 : 0;
    };
}

// Empty or omitted tracker fields are no-ops. Explicit removals survive
// storage and normalization so a closed shop can actually lose its services.
const CLEARABLE = ['statusWhere', 'statusFeel', 'condition', 'owner', 'partOf', 'contains',
    'people', 'traffic', 'actions', 'objects', 'rules', 'time', 'access'];

function checkProfilePatch(entry, found, prose) {
    for (const key of CLEARABLE) {
        if (entry[key] == null || String(entry[key]) !== '[clear]') continue;
        if (found?.[key] != null) entry[key] = null;
        else delete entry[key];
    }
    if (entry.dialogue && prose) checkDialogue(entry, prose);
}

function checkDialogue(entry, prose) {
    // Only a line of visible speech can serve as a voice sample. A hidden
    // sheet, a suggested choice or an unquoted narrative phrase cannot.
    const quotes = [['"', '"'], ['“', '”'], ['‘', '’'], ["'", "'"], ['「', '」'], ['『', '』'], ['«', '»']];
    const wrapped = quotes.some(([left, right]) => entry.dialogue.startsWith(left) && entry.dialogue.endsWith(right));
    const sample = wrapped ? entry.dialogue.slice(1, -1).trim() : entry.dialogue;
    const story = prose().replace(/[ \t]+/g, ' ');
    const spoken = story.split('\n').some(line => {
        const pair = line.match(/^\s*(.{1,60}?)\s*[:：]\s*(.+)$/u);
        const quoted = quotes.some(([left, right]) => line.includes(left + sample + right));
        if (!pair) return quoted;
        return identityKey(pair[1]) === identityKey(entry.name) && (quoted || pair[2].trim() === sample);
    });
    if (sample && spoken) entry.dialogue = sample;
    else delete entry.dialogue;
}

function mergeEntities(list, entries, max, at, { shortNames = false, protect = null, places = false, scene, strict = false, prose = null, recent = false } = {}) {
    for (const raw of entries) {
        const { previousName: _previous, correctedBeliefs, disclosedSecrets, ...entry } = raw;
        if (shortNames && entry.aliases) {
            entry.aliases = cleanList(entry.aliases, true).filter(label => label.length <= 60);
        }
        // Modern updates can only match a primary name or a verified
        // former name. Similar first names and nicknames go to review.
        const region = entry.region || (places && identityKey(scene?.location) === identityKey(entry.name) ? scene?.region : undefined);
        const found = places ? placeProfile(list, entry.name, region, entry.partOf === '[clear]' ? null : entry.partOf)
            : strict ? profile(list, entry.name) : findEntity(list, entry, shortNames);
        if (found === null && places) continue;
        if (found && (places || strict)) entry.name = found.name;
        if (places && region && !entry.region && !found?.region) entry.region = region;
        checkProfilePatch(entry, found, prose);
        if (strict || places) delete entry.aliases;
        if (found) {
            if (shortNames) {
                // A later observation under an old label must not undo a reveal.
                if (found.aliases?.some(label => norm(label) === norm(entry.name)) ||
                    (found.aliases?.length && norm(entry.name) === norm(found.nickname))) entry.name = found.name;
                if (entry.aliases) entry.aliases = aliasList(entry.name, [...(found.aliases ?? []), ...entry.aliases]);
            }
            if (places && found.partOf && entry.partOf === null && !found.locks?.includes('partOf')) {
                const parent = placeProfile(list, found.partOf, found.region);
                if (parent?.contains && !parent.locks?.includes('contains')) {
                    const contains = parent.contains.filter(label => placeProfile(list, label, parent.region) !== found);
                    if (contains.length !== parent.contains.length) observe(parent, { contains }, at);
                }
            }
            observe(found, entry, at, prose, false, raw.name);
            // News and place prompts take the last few records by position.
            if (recent && list.at(-1) !== found) {
                list.splice(list.indexOf(found), 1);
                list.push(found);
            }
            continue;
        }
        const alias = !strict && shortNames ? findByShortName(list, entry) : null;
        if (alias) {
            const { found: known, keepName } = alias;
            const oldName = known.name;
            const { name, ...rest } = entry;
            Object.assign(known, rest, { updatedAt: at });
            if (keepName) {
                // "Jimble" arrived for "Jimble Pebblesworth": keep the full name.
                known.nickname ||= name;
            } else {
                // "Jimble Pebblesworth" arrived for "Jimble": take the full name.
                known.name = name;
                known.nickname ||= oldName;
            }
            continue;
        }
        delete entry.lifeEvidence;
        list.push({ ...entry, updatedAt: at });
    }
    if (places) prunePlaces(list, scene);
    else if (list.length > max) prune(list, max, protect);
}

// ---------- NPC tiers: major (recurring, story-relevant) and minor (met in passing) ----------

const MAJOR_SCENES = 3;
const MAX_PENDING = 300;

/** How many NPCs share each first word, so a shared one ("Jimble" for two Jimbles) is never a label. */
function shortCounts(list) {
    const counts = new Map();
    for (const npc of list) {
        const { short, full } = entityKeys(npc);
        const label = short || (isOneWord(npc.name) ? full : '');
        if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    return counts;
}

/** The keys an NPC answers to: name, nickname and, when no other NPC shares it, the first word. */
function npcLabels(npc, counts) {
    const { full, nick, short } = entityKeys(npc);
    const labels = [];
    if (full) labels.push(full);
    if (nick && nick !== full) labels.push(nick);
    const aliases = npc.aliases || npc.formerNames || npc.publicName ? profileLabels(npc) : [];
    for (const alias of aliases) {
        const key = norm(alias);
        if (key && !labels.includes(key)) labels.push(key);
    }
    if (short && short !== full && short !== nick && counts.get(short) === 1) labels.push(short);
    return labels;
}

// Exact names outrank former names. A loose label (short name,
// nickname or spelling without punctuation) must have just one owner.
export function labelIndex(list) {
    const counts = shortCounts(list);
    const primary = new Map(), aliases = new Map(), loose = new Map();
    const add = (map, key, npc) => {
        if (key) map.set(key, map.has(key) && map.get(key) !== npc ? null : npc);
    };
    for (const npc of list) {
        const { exact, full, nick, short } = entityKeys(npc);
        add(primary, exact, npc);
        add(loose, full, npc);
        add(loose, nick, npc);
        add(loose, short, npc);
        if (npc.aliases || npc.formerNames || npc.publicName) {
            for (const name of profileLabels(npc)) {
                add(aliases, identityKey(name), npc);
                add(loose, norm(name), npc);
            }
        }
    }
    const lookup = (label, fallback = true) => {
        const key = identityKey(label);
        if (primary.has(key)) return primary.get(key);
        if (aliases.has(key)) return aliases.get(key);
        return fallback ? loose.get(norm(label)) : undefined;
    };
    return { lookup, counts, hasAliases: aliases.size > 0 };
}

/** "Jimble & Bram — rivals now" → ["Jimble", "Bram"]: who an A-Life goal or relation is about. */
export function alifeSubjects(entry) {
    const head = String(entry ?? '').split(/\s+[—–-]\s+|:\s/)[0];
    return head.split(/\s*(?:,|&|\/|\+|\band\b|\bwith\b|\bvs\.?)\s*/i).map((name) => name.trim()).filter((name) => name.length >= 2 && name.length <= 60);
}

/** Evidence kept while replaying, for names that have no NPC sheet yet. */
function pendingFor(world) {
    world.pending ??= new Map();
    return world.pending;
}

function notePending(world, label, mark) {
    const pending = pendingFor(world);
    const entry = pending.get(label) ?? { seen: [], goals: false };
    pending.delete(label);
    if (mark.seen && !entry.seen.includes(mark.seen) && entry.seen.length < MAJOR_SCENES) entry.seen.push(mark.seen);
    if (mark.goals) entry.goals = true;
    pending.set(label, entry);
    if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value);
}

function addSeen(npc, key) {
    npc.seen ??= [];
    if (!npc.seen.includes(key) && npc.seen.length < MAJOR_SCENES) npc.seen.push(key);
}

/** Records the evidence an update gives: scenes an NPC was in, A-Life threads, the AI's word. */
function noteEvidence(world, update) {
    const threads = [...(update.alife?.goals ?? []), ...(update.alife?.relations ?? [])];
    if (!update.npcs?.length && !update.scene?.npcs?.length && !threads.length) return;
    const index = labelIndex(world.npcs);
    const { lookup, counts } = index;
    for (const entry of update.npcs ?? []) {
        const npc = lookup(entry.name) ?? (entry.nickname && lookup(entry.nickname));
        if (!npc) continue;
        // The AI's "major" sticks: a later "minor" never demotes the NPC.
        if (entry.tier === 'major') npc.aiMajor = true;
        const pending = world.pending;
        if (!pending?.size) continue;
        for (const label of npcLabels(npc, counts)) {
            const found = pending.get(label);
            if (!found) continue;
            for (const key of found.seen) addSeen(npc, key);
            if (found.goals) npc.goals = true;
            pending.delete(label);
        }
    }
    const scene = world.scene;
    const where = scene?.location || scene?.region;
    if (update.scene?.npcs?.length && (where || scene?.date)) {
        const key = norm(`${where ?? ''}|${scene.date ?? ''}`);
        for (const name of update.scene.npcs) {
            const label = norm(name);
            const npc = label && lookup(name);
            if (npc) addSeen(npc, key);
            else if (label) notePending(world, label, { seen: key });
        }
    }
    for (const name of threads.flatMap(alifeSubjects)) {
        const label = norm(name);
        const npc = label && lookup(name);
        if (npc) npc.goals = true;
        else if (label) notePending(world, label, { goals: true });
    }
    return index;
}

/**
 * Why this NPC is major, or '' for a minor one.
 * @param {{party?: Set<string>, foes?: Set<string>, pins?: object}} names normalized names from the
 *   engine (party members ever, random-encounter foes) and the player's pins ({key: 'major'|'minor'})
 */
function majorWhy(npc, labels, { party, foes, pins } = {}) {
    const pin = pins ? labels.map((label) => (Object.hasOwn(pins, label) ? pins[label] : '')).find(Boolean) : '';
    if (pin) return pin === 'major' ? 'pinned' : '';
    if (labels.some((label) => party?.has(label))) return 'party';
    if ((npc.seen?.length ?? 0) >= MAJOR_SCENES) return 'recurring';
    // A random-encounter foe stays minor unless it joins, recurs or is pinned: the AI's word
    // and a passing A-Life line ("grateful after being spared") aren't enough.
    if (labels.some((label) => foes?.has(label))) return '';
    if (npc.goals) return 'story thread';
    if (npc.aiMajor || npc.tier === 'major') return 'story AI';
    return '';
}

/** Sets `major` and `majorWhy` on every NPC (mutates them). */
export function rankNpcs(world, names = {}) {
    const counts = shortCounts(world.npcs);
    for (const npc of world.npcs) {
        const why = majorWhy(npc, npcLabels(npc, counts), names);
        npc.major = Boolean(why);
        npc.majorWhy = why;
    }
    return world;
}

/** Normalizes the engine's names and the pins for rankNpcs and replayWorld. */
export function tierNames({ party = [], companions = [], foes = [], pins = null } = {}) {
    const cleanPins = {};
    for (const [key, value] of Object.entries(pins && typeof pins === 'object' ? pins : {})) {
        const tier = cleanTier(value);
        const k = norm(key);
        if (tier && k && k !== '__proto__') cleanPins[k] = tier;
    }
    return {
        companions: new Set(companions.map(identityKey)),
        party: new Set(party.map(norm).filter(Boolean)),
        foes: new Set(foes.map(norm).filter(Boolean)),
        pins: cleanPins,
    };
}

function aliasList(name, labels) {
    const seen = new Set([identityKey(name)]);
    return labels.filter(label => {
        const key = identityKey(label);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).slice(0, LIST_LENGTH);
}

// Keep the destination's profile and fill gaps from the old one. The old
// label remains searchable and links late observations, tier pins and scenes.
function renameWorldNpc(world, link, at) {
    const kind = link.kind === 'locations' ? 'locations' : 'npcs';
    const list = world[kind];
    const change = nameChange(link?.from, link?.to);
    if (!change) return;
    const { from, to } = change;
    const place = kind === 'locations';
    const old = place ? correctedPlace(list, from, link.id, world.scene) : profile(list, from);
    const target = place ? (link.targetId ? correctedPlace(list, to, link.targetId) : placeProfile(list, to, old?.region ?? world.scene?.region))
        : list.find(n => identityKey(n.name) === identityKey(to));
    if (place && (old === null || target === null)) return;
    if (old && old === target && old.publicName && link.public === false) {
        const witnesses = new Set([...(old.hidden?.[old.name] ?? []), ...(link.knownBy ?? [])]);
        (old.hidden ??= {})[old.name] = [...witnesses].slice(-12);
        return old;
    }
    if (old && old === target && (!old.publicName || link.private)) return;
    if (old && !old.publicName && identityKey(old.name) !== identityKey(from) && !link.manual) return;
    if (!place && !target && profile(list, to) && profile(list, to) !== old) return;
    if (apart(old, target) && !link.manual) return;
    const npc = { ...old, ...target, name: to, updatedAt: at };
    npc.aliases = aliasList(to, [from, old?.name, old?.publicName, ...(target?.aliases ?? []), ...(old?.aliases ?? [])]);
    combineProfiles(old, old === target ? null : target, npc, link, at);
    if (link.manual && old && target && Array.isArray(link.take)) {
        for (const key of link.take) {
            if (selectable(old, target, key, kind)) npc[key] = old[key];
        }
    }
    if (link.merge && link.keepParty && target) {
        npc.id = target.id;
        npc.legacyId = target.legacyId;
        if (target.actorId) npc.actorId = target.actorId;
        else delete npc.actorId;
    }
    if (link.merge && (link.keepParty || !old?.archive || !target?.archive)) npc.archive = false;
    if (identityKey(npc.nickname) === identityKey(to) || npc.aliases.some(a => identityKey(a) === identityKey(npc.nickname))) delete npc.nickname;
    const seen = new Set([...(old?.seen ?? []), ...(target?.seen ?? [])]);
    if (seen.size) npc.seen = [...seen].slice(0, MAJOR_SCENES);
    if (old?.goals) npc.goals = true;
    if (old?.aiMajor || old?.tier === 'major') npc.aiMajor = true;
    world[kind] = list.filter(other => other !== old && other !== target);
    if (old && target && old !== target) recordFields(npc, npc, at);
    world[kind].push(npc);
    if (kind === 'npcs') {
        noteEvidence(world, { npcs: [npc] });
        resolveBonds(world.npcs, at);
    }
    else if (world.scene && placeProfile(world.locations, world.scene.location, world.scene.region) === npc) {
        world.scene.location = npc.publicName || npc.name;
    }
    if (place) prunePlaces(world.locations, world.scene);
    refreshPlaceLinks(world, world.locations, at);
    return npc;
}

// Store public labels before an old role can be reused. Never create a
// profile from a reference, infer a short name or rewrite locked fields.
function refreshPlaceLinks(world, places, at, people) {
    let locations;
    for (const place of places) {
        for (const key of ['people', 'partOf', 'contains']) {
            if (!place[key] || place.locks?.includes(key)) continue;
            const index = key === 'people' ? (people ??= labelIndex(world.npcs)) : (locations ??= labelIndex(world.locations));
            const names = new Set();
            for (const name of [place[key]].flat()) {
                const target = index.lookup(name, false);
                if (target !== place) names.add(target?.publicName || target?.name || name);
            }
            const next = key === 'partOf' ? [...names][0] : [...names];
            if (JSON.stringify(place[key]) !== JSON.stringify(next)) observe(place, { [key]: names.size ? next : null }, at);
        }
    }
}

// Rewrite only the subject before a tracker delimiter. Leave quoted
// history, event prose, faction names and speculative nicknames alone.
function canonicalThreads(alife, lookup) {
    const resolve = name => {
        const person = lookup(name, false);
        return person?.publicName || person?.name;
    };
    for (const field of ['online', 'offline', 'goals', 'relations']) {
        if (!alife[field]?.length) continue;
        const rows = alife[field].map(line => {
            const end = line.search(/\s+[—–-]\s+|:\s/u);
            if (end < 1) return line;
            const subject = line.slice(0, end);
            const name = resolve(subject);
            if (name) return name + line.slice(end);
            if (field !== 'relations') return line;
            const parts = subject.split(/(,\s*|\s+(?:&|and|with|vs\.?|\/|\+)\s+)/iu);
            return parts.map((part, i) => i % 2 ? part : resolve(part) ?? part).join('') + line.slice(end);
        });
        alife[field] = [...new Set(rows)];
    }
}

function canonicalScene(world, index) {
    if (world.scene?.location) {
        const location = placeProfile(world.locations, world.scene.location, world.scene.region);
        if (location) world.scene.location = location.publicName || location.name;
    }
    if (!world.scene?.npcs?.length && !world.alife) return;
    index ??= labelIndex(world.npcs);
    if (world.scene?.npcs?.length) {
        world.scene.npcs = [...new Set(world.scene.npcs.map(label => {
            const npc = index.lookup(label, false);
            return npc?.publicName || npc?.name || label;
        }))];
    }
    if (world.alife && index.hasAliases) canonicalThreads(world.alife, index.lookup);
}

/** Applies one update to the world (mutates it). Given fields replace old ones; NPCs, places and news merge by name. */
export function applyUpdate(world, update, at = 0, names = null, changes = replyNameChanges([], update?.npcs), options = {}) {
    if (!update) return world;
    if (options.review && update.npcs?.length) {
        update = { ...update, npcs: reviewNames(world, update.npcs, at, {
            shortName, aliases: n => profileLabels(n).slice(1), hash: hashString, origin: options.origin,
            reserved: options.reserved, source: options.source,
            // Check a deferred sample against the original reply. A player
            // may assign it much later, when this prose is out of scope.
            preparePending(row) {
                if (row.dialogue && options.prose) checkDialogue(row, options.prose);
            },
        }) };
    }
    if (update.scene) world.scene = { ...(world.scene ?? {}), ...update.scene };
    if (update.alife) world.alife = { ...(world.alife ?? {}), ...update.alife };
    for (const link of changes) renameWorldNpc(world, link, at);
    const protect = world.npcs.length + (update.npcs?.length ?? 0) > MAX_ENTRIES.npcs ? retention(world, names) : null;
    mergeEntities(world.npcs, update.npcs ?? [], MAX_ENTRIES.npcs, at, { shortNames: true, protect, ...options });
    if (update.npcs?.some(n => n.bonds)) resolveBonds(world.npcs, at);
    updateKnowledge(world, update, at, options.prose);
    const index = noteEvidence(world, update);
    mergeEntities(world.locations, update.locations ?? [], MAX_ENTRIES.locations, at, { ...options, recent: true, places: true, scene: world.scene });
    if (update.locations?.some(p => p.partOf || p.people || p.contains)) {
        refreshPlaceLinks(world, world.locations.filter(p => p.updatedAt === at), at, index);
    }
    mergeEntities(world.news, update.news ?? [], MAX_ENTRIES.news, at, { strict: options.strict, recent: true });
    if (changes.length || update.scene?.npcs || update.scene?.location || update.alife) canonicalScene(world, index);
    // A partial update moving a named actor between lists supersedes their
    // previous location. Leave unrelated threads and unstructured prose alone.
    const { online, offline } = update.alife ?? {};
    if (!!online !== !!offline) {
        const old = online ? 'offline' : 'online';
        const fresh = online ? 'online' : 'offline';
        if (world.alife[old]?.length && world.alife[fresh]?.length) {
            const subject = line => identityKey(line.match(/^(.+?)(?:\s+[—–-]\s+|:\s)/u)?.[1]);
            const moved = new Set(world.alife[fresh].map(subject).filter(Boolean));
            world.alife[old] = world.alife[old].filter(line => !moved.has(subject(line)));
        }
    }
    return world;
}

// ---------- reading what AIs write ----------

/**
 * Reads one JSON object starting at `start`, repairing what models get wrong: raw line breaks
 * inside strings, // comments, and replies cut off by the token limit (the unfinished part is
 * dropped and the brackets are closed).
 * @returns {{text: string, complete: boolean}[]} candidates to try, best first
 */
function scanJson(source, start) {
    let out = '';
    const stack = [];
    const cuts = [];
    let inString = false;
    let escaped = false;
    const closers = (list) => list.slice().reverse().join('');
    for (let i = start; i < source.length; i++) {
        const c = source[i];
        if (inString) {
            if (escaped) { out += c; escaped = false; continue; }
            if (c === '\\') { out += c; escaped = true; continue; }
            if (c === '"') { inString = false; out += c; continue; }
            if (c === '\n') { out += '\\n'; continue; }
            if (c === '\r') continue;
            if (c === '\t') { out += '\\t'; continue; }
            out += c;
            continue;
        }
        if (c === '"' || c === '“' || c === '”') { inString = true; out += '"'; continue; }
        if (c === '/' && source[i + 1] === '/') {
            while (i < source.length && source[i] !== '\n') i++;
            continue;
        }
        if (c === '{' || c === '[') { stack.push(c === '{' ? '}' : ']'); out += c; continue; }
        if (c === '}' || c === ']') {
            if (stack[stack.length - 1] !== c) return [];
            stack.pop();
            out += c;
            if (!stack.length) return [{ text: out, complete: true }];
            continue;
        }
        if (c === ',') cuts.push({ at: out.length, stack: stack.slice() });
        out += c;
    }
    // Cut off: close everything as it stands, then try again from each earlier comma.
    const candidates = [{ text: out + (inString ? '"' : '') + closers(stack), complete: false }];
    for (let n = cuts.length - 1; n >= 0 && candidates.length < 40; n--) {
        candidates.push({ text: out.slice(0, cuts[n].at) + closers(cuts[n].stack), complete: false });
    }
    return candidates;
}

function tryParse(text) {
    const fixed = text.replace(/[‘’]/g, '\'').replace(/,\s*([}\]])/g, '$1');
    for (const attempt of [text, fixed]) {
        try {
            const value = JSON.parse(attempt);
            if (value && typeof value === 'object' && !Array.isArray(value)) return value;
        } catch { /* try the next form */ }
    }
    return null;
}

/**
 * Pulls the tracker update out of an AI reply (thinking, code fences, chatter, broken or
 * cut-off JSON allowed).
 * @returns {{update: object|null, truncated: boolean, hadJson: boolean}}
 */
export function readTrackerReply(text) {
    // The tracker endpoint accepts fenced JSON answers. Draft blocks and
    // Markdown quotations still cannot contribute facts.
    const body = eventText(String(text ?? '').replace(/```(?:json)?/gi, ''))
        .replace(/^[\s\S]*<\/think(?:ing)?>/i, '');
    let hadJson = false;
    let from = body.indexOf('{');
    for (let tries = 0; from >= 0 && tries < 20; tries++) {
        for (const candidate of scanJson(body, from)) {
            hadJson = true;
            const parsed = tryParse(candidate.text);
            const update = parsed && normalizeUpdate(parsed);
            if (update) return { update, truncated: !candidate.complete, hadJson };
        }
        from = body.indexOf('{', from + 1);
    }
    return { update: null, truncated: false, hadJson };
}

/** The update in an AI reply, or null. */
export function parseTrackerReply(text) {
    return readTrackerReply(text).update;
}

// ---------- the whole chat ----------

/** The saved tracker update of a message, if it still matches the message's text. */
export function storedUpdate(message) {
    const saved = message?.extra?.momentum_world;
    if (!saved || saved.hash !== hashString(message.mes ?? '')) return null;
    return saved.update ?? null;
}

/** What to save on a message after a tracker call. */
export function makeStored(message, update) {
    return { hash: hashString(message?.mes ?? ''), identityVersion: 1, reviewNames: true, update, at: Date.now() };
}

/** The trackers as they stand, to carry into a new chat (see replayWorld's `start`). */
export function snapshotWorld(world) {
    if (!world) return null;
    const strip = (list) => (list ?? []).map(({ updatedAt: _at, firstSeen, sources, ...entry }) => entry);
    // NPCs keep their tier (as the AI's word) instead of the evidence behind it.
    const npcs = (world.npcs ?? []).map(({ updatedAt: _at, firstSeen, sources, actorReview, seen: _seen, goals: _goals, aiMajor, major, majorWhy: _why, ...npc }) => {
        const tier = major === undefined ? (aiMajor ? 'major' : npc.tier) : (major ? 'major' : 'minor');
        return tier ? { ...npc, tier } : npc;
    });
    return { ...(world.tick ? { tick: world.tick } : {}), ...(world.zonePinned ? { zonePinned: true } : {}), scene: world.scene ? { ...world.scene } : null, alife: world.alife ? { ...world.alife } : null, npcs, locations: strip(world.locations), news: strip(world.news) };
}

function stamp(world, at, message) {
    // Anchor to the original message, not its position in a mutable array.
    const origin = message ? JSON.stringify([message.send_date || message.mes, message.swipe_id ?? 0]) : 'carry';
    const present = new Set((world.scene?.npcs ?? []).map(identityKey));
    for (const kind of PROFILE_KINDS) {
        let used;
        for (const entry of world[kind]) {
            if (!entry.id) {
                used ??= new Set(world[kind].map(e => e.id));
                const key = identityKey(entry.name);
                // Reused numbered roles can arrive with identical prose and
                // timestamps. Never share an ID with an earlier holder.
                const base = kind + '-v2-' + hashString(origin + '|' + key).toString(36);
                entry.id = base;
                for (let n = 2; used.has(entry.id); n++) entry.id = base + '-' + n;
                used.add(entry.id);
                // Old corrections still work on their original timeline.
                entry.legacyId ??= kind + '-' + hashString(at + '|' + key).toString(36);
            }
            entry.firstSeen ??= at;
            if (entry.updatedAt === at || at === -1 || entry.bonds) traceNotes(entry, at);
            if (kind === 'npcs' && (entry.updatedAt === at || present.has(identityKey(entry.publicName || entry.name)))) {
                entry.lastSeen = world.tick ?? 0;
            }
        }
    }
}

function correctedPlace(list, name, id, scene) {
    if (id) return list.find(p => (p.id === id || p.legacyId === id) && matches(p, name));
    return placeProfile(list, name, scene?.region);
}

function correctionProblem(world, fix, companions) {
    const list = world[fix.kind ?? 'npcs'];
    if (!Array.isArray(list)) return 'Unknown profile type';
    if (fix.action === 'resolve') {
        if (!observation(world, fix.observation)) return 'Observation changed or no longer ambiguous';
        if (fix.choice === 'create' && profile(list, fix.from)) return 'Name already in use';
    }
    const exists = (name, id) => {
        if (id === 'party:' + identityKey(name)) {
            // The engine validates membership at the original turn. The
            // current party may already have adopted the new name.
            return !companions || companions.some(n => identityKey(n) === identityKey(name));
        }
        const entry = fix.kind === 'locations' ? correctedPlace(list, name, id, world.scene) : profile(list, name);
        return entry && (!id || entry.id === id || entry.legacyId === id);
    };
    if ((fix.id || fix.merge) && !exists(fix.from, fix.id)) return 'Missing original profile · ' + fix.from;
    if ((fix.merge || fix.targetId || fix.action === 'separate') && !exists(fix.to, fix.targetId)) {
        return 'Missing second profile · ' + fix.to;
    }
    if (fix.merge) {
        const a = profile(list, fix.from);
        const b = profile(list, fix.to);
        if (a && a === b) return 'Already the same profile';
        if (a?.publicName || b?.publicName) return 'Private identity needs review';
        if (apart(a, b)) return 'Marked Keep separate';
    }
    return '';
}

// This probe runs only on turns with identity-sensitive corrections. Run
// once per batch, even when the player confirms many disjoint merges.
export function validateReplayFixes(chat, state, fixes, at, options, cache) {
    if (!fixes.some(f => (f?.merge || f?.id) && (f.op === 'rename' ||
        (f.op === 'codex' && (f.action === 'separate' || f.action === 'rename' || f.fields?.lifeState !== undefined))))) return null;
    const probe = { at, companions: state.party.slice(1).map(m => m.name), allowed: [] };
    replayWorld(chat, {
        upTo: at, probe, cache, start: options.worldStart, initialFixes: options.initialFixes,
        readSheets: options.readSheets !== false,
        tiers: { actors: state.npcActors, repairs: state.npcRepairs, renames: state.npcRenames ?? [], party: state.npcLog?.party, companions: probe.companions },
    });
    return probe.allowed;
}

function correctProfile(world, fix, at) {
    if (!PROFILE_KINDS.includes(fix.kind)) return;
    const list = world[fix.kind];
    const entry = fix.kind === 'locations' ? correctedPlace(list, fix.from, fix.id, world.scene) : profile(list, fix.from);
    if (fix.action === 'resolve' && fix.kind === 'npcs') {
        resolveObservation(world, { ...fix, target: fix.id, name: fix.from }, row => {
            applyUpdate(world, { npcs: [row] }, at, null, [], { strict: true });
        });
        return;
    }
    if (!entry) return;
    if (fix.action === 'cleanLinks') {
        entry.apart = (entry.apart ?? []).filter(id => list.some(e => e.id === id));
    } else if (fix.action === 'separate') {
        const other = fix.kind === 'locations' ? correctedPlace(list, fix.to, fix.targetId, entry) : profile(list, fix.to);
        if (!other || other === entry || apart(entry, other)) return;
        (entry.apart ??= []).push(other.id);
        (other.apart ??= []).push(entry.id);
    } else if (fix.action === 'archive') {
        entry.archive = fix.value === true;
    } else if (fix.action === 'rename' && fix.kind === 'locations') {
        renameWorldNpc(world, { ...fix, manual: true }, at);
    } else if (fix.action === 'edit') {
        const fields = fix.kind === 'npcs' ? NPC_FIELDS : LOCATION_FIELDS;
        const editable = fields.filter(k => !['name', 'aliases'].includes(k));
        const patch = cleanEntity({ ...fix.fields, name: entry.name }, fields);
        const changes = {};
        for (const key of editable) {
            if (Object.hasOwn(fix.fields ?? {}, key)) changes[key] = patch?.[key] ?? null;
        }
        if (Array.isArray(fix.locks)) entry.locks = editable.filter(k => fix.locks.includes(k));
        observe(entry, changes, at, null, true);
    }
}

function applyReports(world, reports, links, at) {
    for (const r of reports) {
        const list = world[r.kind];
        const entry = r.kind === 'locations' ? correctedPlace(list, r.from, null, world.scene) : profile(list, r.from);
        const target = r.kind === 'locations' ? correctedPlace(list, r.to, null, entry ?? world.scene) : profile(list, r.to);
        const accepted = r.status === 'confirmed' && !apart(entry, target) &&
            (entry === target || !target?.aliases?.length || (r.kind === 'npcs' && links)) &&
            (!entry || entry.publicName || identityKey(entry.name) === identityKey(r.from)) &&
            (r.kind === 'locations' || !links || links.some(l => !l.manual && identityKey(l.to) === identityKey(r.to)));
        const next = accepted && renameWorldNpc(world, r, at);
        if (next) {
            if (!r.legacy) noteReport(next, r, at);
        } else if (entry && !matches(entry, r.to)) {
            noteReport(entry, r.status === 'confirmed' ? { ...r, status: 'suspected', conflict: true } : r, at);
        }
    }
    // Manual renames and forgiving recovery have no tracker report.
    for (const link of links ?? []) {
        if (!link.manual && !reports.some(r => r.kind === 'npcs' && identityKey(r.to) === identityKey(link.to))) {
            renameWorldNpc(world, link, at);
        }
    }
}

/**
 * Rebuilds the world from the chat. Returns the world and how many AI replies came after the
 * last tracker call (so the caller can decide when the next one is due).
 * @param {Array} chat
 * @param {{upTo?: number, readSheets?: boolean, skipStoredAt?: number, sheetCache?: WeakMap, cache?: object, start?: object, tiers?: object}} options
 *   `tiers`: {party, foes, pins} for NPC tiers (see tierNames); minor NPCs are dropped first at the cap
 */
export function replayWorld(chat, { upTo = Infinity, readSheets = true, skipStoredAt = -1, sheetCache = null, cache = null, start = null, tiers = null, initialFixes = null, probe = null } = {}) {
    const replayFix = f => ['scene', 'rename', 'codex'].includes(f?.op) ? f : null;
    const names = tierNames(tiers ?? {});
    // When the engine is active, replay only links it accepted on this timeline.
    // A rejected name collision must never merge the two Codex profiles.
    const recycled = new Map();
    for (const actor of tiers?.actors ?? []) {
        if (!actor.recycled || actor.at < 0) continue;
        if (!recycled.has(actor.at)) recycled.set(actor.at, []);
        recycled.get(actor.at).push(actor);
    }
    const linksByIndex = new Map();
    for (const link of tiers?.renames ?? []) {
        if (link.tracker && link.at === skipStoredAt) continue;
        if (!linksByIndex.has(link.at)) linksByIndex.set(link.at, []);
        linksByIndex.get(link.at).push(link);
    }
    const last = Math.min(upTo, (chat?.length ?? 0) - 1);
    if (!Number.isInteger(skipStoredAt) || skipStoredAt > last) skipStoredAt = -1;
    let prefixes;
    const applyWorldFixes = (result, fixes, at) => {
        if (!Array.isArray(fixes) || !fixes.length) return;
        for (const [position, fix] of fixes.entries()) {
            const checking = probe?.at === at;
            // Keep the original index for the dice seed if a neighboring
            // correction is suspended. Never edit the saved message.
            if (checking) probe.allowed[position] = fix;
            if (fix?.op === 'codex' || fix?.op === 'rename') {
                if (fix.action === 'roster' && fix.op === 'codex' && fix.kind === 'npcs') {
                    const accepted = checking ? probe.companions.includes(fix.from) :
                        tiers?.repairs?.some(r => r.at === at && r.from === fix.from && r.actorId === fix.actorId);
                    if (!accepted) {
                        result.suspended.push({ index: at, position, reason: 'Companion missing at this turn', name: fix.from });
                    } else if (!profile(result.world.npcs, fix.from)) {
                        result.world.npcs.push({ name: fix.from, actorId: fix.actorId, updatedAt: at });
                        stamp(result.world, at, chat[at]);
                    }
                    continue;
                }
                const companions = checking ? probe.companions : tiers?.renames ? null : [...result.joined];
                let reason = correctionProblem(result.world, fix, companions);
                // A reviewer saw only this branch. Apply the same check to the
                // combat probe so neither replay can keep a withdrawn reveal.
                if (!reason && fix.aiReview && (prefixes ??= prefixKeys(chat, last))[at + 1] !== fix.aiReview.prefix) {
                    reason = 'Story changed since AI review';
                }
                if (!checking && !reason && fix.op === 'rename' && tiers?.renames &&
                    !linksByIndex.get(at)?.some(l => l.manual && l.to === fix.to && (!fix.merge || l.from === fix.from))) {
                    reason = 'Roster rejected this rename';
                }
                if (reason) {
                    if (checking) probe.allowed[position] = null;
                    result.suspended.push({ index: at, position, reason, name: fix.from });
                    continue;
                }
                if (checking && fix.kind === 'locations' && fix.action === 'rename') {
                    const place = correctedPlace(result.world.locations, fix.from, fix.id, result.world.scene);
                    probe.allowed[position] = place ? { ...fix, region: place.region } : null;
                }
                if (fix.op === 'codex') correctProfile(result.world, fix, at);
                else renameWorldNpc(result.world, { ...fix, manual: true }, at);
            }
            if (fix?.op !== 'scene') continue;
            if (fix.clear === true) {
                result.world.scene = null;
                result.pinnedZone = null;
                continue;
            }
            const cleaned = cleanScene(fix);
            if (cleaned) {
                const next = { ...(result.world.scene ?? {}), ...cleaned };
                if (result.pinnedZone && changedPlace(result.world.scene, next, result.world.locations)) result.pinnedZone = null;
                result.world.scene = next;
                if (cleaned.zone) {
                    result.pinnedZone = { zone: cleaned.zone };
                }
            }
        }
    };
    return replayMessages(chat, last, {
        cache,
        settings: {
            readSheets,
            start,
            tiers,
            initialFixes: Array.isArray(initialFixes) ? initialFixes.map(replayFix) : null,
        },
        metadata: (message, index) => {
            // A preview also skips life reconciliation in finish(), even
            // before the reply has its first stored tracker report. Mark just
            // this turn so the checkpoint before it remains reusable.
            const preview = index === skipStoredAt;
            const w = preview ? undefined : message?.extra?.momentum_world;
            const worldFixes = Array.isArray(message?.extra?.momentum_fixes)
                ? message.extra.momentum_fixes.map(replayFix)
                : [];
            const version = message?.extra?.momentum_identity;
            if (!preview && !version && w === undefined && !worldFixes.length) return JSON.stringify([message?.send_date, message?.swipe_id]);
            return JSON.stringify([preview, w, worldFixes, version, message?.send_date, message?.swipe_id]);
        },
        create() {
            const world = createWorld();
            // A carried snapshot is older than every message.
            if (start) {
                const data = normalizeUpdate(start);
                if (data) {
                    // Preserve distinct records even when they share a short name.
                    applyUpdate(world, { ...data, npcs: [], locations: [] }, -1, names, []);
                    if (Number.isSafeInteger(start.tick)) world.tick = start.tick;
                    for (const kind of PROFILE_KINDS) {
                        world[kind] = data[kind].slice(-MAX_ENTRIES[kind]);
                        for (const entry of world[kind]) {
                            const raw = Array.isArray(start[kind]) && start[kind].find(r => r?.name === entry.name &&
                                (kind !== 'locations' || (r.region === entry.region && r.partOf === entry.partOf)));
                            restoreProfile(entry, raw, kind === 'npcs' ? NPC_FIELDS : LOCATION_FIELDS);
                        }
                    }
                    stamp(world, -1);
                }
            }
            const result = { world, suspended: [], joined: new Set(), lastTracked: -1, repliesSince: 0, pinnedZone: null };
            if (start?.zonePinned === true && world.scene?.zone) result.pinnedZone = { zone: world.scene.zone };
            applyWorldFixes(result, initialFixes, -1);
            if (!start) for (const link of linksByIndex.get(-1) ?? []) renameWorldNpc(world, link, -1);
            if (initialFixes?.length || !start) stamp(world, -1);
            canonicalScene(world);
            return result;
        },
        apply(result, message, index) {
            if (!message) return;
            for (const actor of recycled.get(index) ?? []) reassignRole(result.world, actor, index);
            const links = tiers?.renames ? linksByIndex.get(index) ?? [] : null;
            const source = [message.send_date, message.swipe_id ?? 0];
            let reports = [];
            let sceneChanged = false;
            const previousScene = result.pinnedZone && result.world.scene ? { ...result.world.scene } : null;
            let explicitZone;
            let visible;
            const prose = () => (visible ??= identityProse(message.mes));
            if (!message.is_user && !isSystemMessage(message) && !isAside(chat, index)) {
                let explicitScene;
                let cleared = false;
                result.repliesSince++;
                let sheets;
                if (readSheets) {
                    const cached = sheetCache?.get(message);
                    if (cached && cached.mes === message.mes) {
                        sheets = cached.sheets;
                    } else {
                        sheets = parseSheets(message.mes);
                        sheetCache?.set(message, { mes: message.mes, sheets });
                    }
                }
                const tags = parseTags(message.mes);
                const stored = index === skipStoredAt ? null : storedUpdate(message);
                const strict = message.extra?.momentum_world?.identityVersion === 1 || !!stored?.identities;
                reports = identityReports(tags, stored ?? sheets, prose, {
                    strictTags: message.extra?.momentum_identity === 1, strictTracker: strict || !stored,
                });
                // Only a verified reveal can reserve a new short label. When
                // the RPG engine is active it also has to accept the link.
                const revealed = reports.filter(r => r.kind === 'npcs' && r.status === 'confirmed' &&
                    (!links || links.some(l => !l.manual && identityKey(l.to) === identityKey(r.to))));
                const reserved = () => revealed.length
                    ? new Set([...result.joined, ...revealed.map(r => identityKey(r.to))]) : result.joined;
                if (sheets) {
                    applyUpdate(result.world, structuredClone(sheets), index, names, [], {
                        strict: true, prose, review: true, source, reserved: reserved(), origin: hashString(message.mes),
                    });
                    sceneChanged = true;
                }
                for (const tag of tags) {
                    if (tag.name === 'JOIN' && profile(result.world.npcs, tag.data?.name)?.lifeState !== 'deceased') result.joined.add(identityKey(tag.data?.name));
                    if (tag.name === 'LEAVE') result.joined.delete(identityKey(tag.data?.name));
                    if (tag.name === 'SCENE' && tag.data && typeof tag.data === 'object') {
                        if (tag.data.clear === true || /^(true|1|yes)$/i.test(String(tag.data.clear ?? ''))) {
                            result.world.scene = null;
                            result.pinnedZone = null;
                            cleared = true;
                            explicitScene = undefined;
                        } else {
                            const cleanedTagScene = cleanScene(tag.data);
                            if (cleanedTagScene) {
                                result.world.scene = { ...(result.world.scene ?? {}), ...cleanedTagScene };
                                if (cleanedTagScene.npcs || cleanedTagScene.location) sceneChanged = true;
                                explicitScene = { ...explicitScene, ...cleanedTagScene };
                            }
                        }
                    }
                }
                if (stored) {
                    result.world.tick = (result.world.tick ?? 0) + 1;
                    // Match combat replay. An explicit RPG_SCENE field wins
                    // over the background reading of the same story turn.
                    const update = normalizeUpdate(stored);
                    if (update?.scene && cleared) update.scene = null;
                    else if (update?.scene && explicitScene) Object.assign(update.scene, explicitScene);
                    applyUpdate(result.world, update, index, names, [], { strict, prose,
                        review: strict && message.extra.momentum_world.reviewNames, reserved: reserved(),
                        source, origin: message.extra.momentum_world.hash });
                    result.lastTracked = index;
                    result.repliesSince = 0;
                }
                explicitZone = explicitScene?.zone;
            }
            if (reports.length || links?.length) applyReports(result.world, reports, links, index);
            // Resolve a same-turn location reveal before testing for travel.
            if (result.pinnedZone && result.world.scene) {
                if (changedPlace(previousScene, result.world.scene, result.world.locations)) {
                    result.pinnedZone = null;
                } else if (explicitZone) {
                    result.world.scene.zone = explicitZone;
                    result.pinnedZone = null;
                } else {
                    result.world.scene.zone = result.pinnedZone.zone;
                }
            }
            if (recycled.has(index) || reports.length || links?.length || sceneChanged || result.lastTracked === index) stamp(result.world, index, message);
            bindObservations(result.world, index);
            applyWorldFixes(result, message.extra?.momentum_fixes, index);
            if (reports.length || links?.length || sceneChanged || message.extra?.momentum_fixes?.length) canonicalScene(result.world);
            if (message.extra?.momentum_fixes?.length) stamp(result.world, index, message);
        },
        finish(result) {
            // Pending evidence is needed for later NPC sheets, so only strip it on the copy.
            if (result.pinnedZone) result.world.zonePinned = true;
            delete result.world.pending;
            finishObservations(result.world);
            for (const kind of PROFILE_KINDS) for (const entry of result.world[kind]) delete entry.legacyId;
            if (result.world.npcs.length > MAX_ENTRIES.npcs) {
                prune(result.world.npcs, MAX_ENTRIES.npcs, retention(result.world, names));
            }
            const joined = tiers?.renames && tiers?.companions ? new Set(tiers.companions.map(identityKey)) : result.joined;
            delete result.joined;
            const actors = new Map((tiers?.actors ?? []).map(a => [identityKey(a.name), a.id]));
            const lives = new Map((tiers?.life ?? []).map(n => [identityKey(n.name), n.lifeState]));
            for (const npc of result.world.npcs) {
                const key = identityKey(npc.publicName || npc.name);
                if (actors.has(key)) {
                    if (npc.actorId && npc.actorId !== actors.get(key)) npc.actorReview = true;
                    npc.actorId = actors.get(key);
                }
                if (npc.lifeState === 'deceased' && profileLabels(npc).some(n => joined.has(identityKey(n)))) {
                    npc.lifeState = 'alive';
                    npc.lifeReview = 'Death reported for an active companion';
                } else if (tiers?.life && skipStoredAt < 0 && npc.lifeState && npc.lifeState !== lives.get(key)) {
                    npc.lifeReview = 'Life status differs from the engine';
                    if (lives.get(key)) npc.lifeState = lives.get(key);
                    else delete npc.lifeState;
                }
            }
            rankNpcs(result.world, names);
            for (const entry of result.world.npcs) {
                const inactive = (result.world.tick ?? 0) - (entry.lastSeen ?? 0);
                if (entry.archive ?? (!entry.major && inactive >= 30)) entry.archived = true;
            }
            return result;
        },
    });
}

function isAside(chat, index) {
    if (chat[index]?.is_user) return isOutOfCharacter(chat[index]);
    let prev = index - 1;
    while (prev >= 0 && isSystemMessage(chat[prev])) prev--;
    return isOutOfCharacter(chat[prev]);
}

// Use the same visible events for tracker updates and for pulling in NPC/place notes.
export function trackerText(chat, index, max) {
    const message = chat[index];
    if (!message || isSystemMessage(message) || isAside(chat, index)) return '';
    if (!message.is_user) return storyText(message.mes, max);
    let prev = index - 1;
    while (prev >= 0 && (isSystemMessage(chat[prev]) || isAside(chat, prev))) prev--;
    const previous = chat[prev]?.is_user || message.extra?.momentum_rules?.storyChoices === false ? '' : chat[prev]?.mes;
    return storyText(message.mes, max, { isUser: true, previous });
}

function visibleText(text) {
    return String(text ?? '')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
        .replace(/\[PLAN\][\s\S]*?(?:\[\/PLAN\]|$)/gi, '')
        .replace(/<(style|script|details|svt|trk|bst|svg)\b[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]*>/g, '')
        .replace(/\r/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Remove GM suggestions before truncation, keeping the actual story and all player input. */
export function storyText(text, max = 2500, { isUser = false, previous = '' } = {}) {
    let clean = visibleText(isUser ? text : eventText(text));
    if (!isUser) {
        clean = splitStoryChoices(clean)?.story ?? clean;
    } else {
        // The HUD sends the full action. A player typing just "2" still needs that choice's text.
        if (previous && clean.length < 32) {
            const items = splitStoryChoices(visibleText(eventText(previous)))?.items;
            const choice = items && resolveSelectedChoice(clean, items);
            if (choice) clean += ' → ' + choice.text;
        }
    }
    return clean.length > max ? `…${clean.slice(clean.length - max)}` : clean;
}
