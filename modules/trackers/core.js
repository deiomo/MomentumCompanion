// Momentum world trackers: scene, A-Life, NPCs, locations and news.
// Pure module (no SillyTavern imports) so it can be tested in Node.
// Updates come from a separate AI call (saved on the message they describe)
// or from sheets the story AI still writes in its replies.

import { hashString, parseTags, identityProse } from '../engine/core.js';
import { normalizeSceneActivity, normalizeSceneCaptive, normalizeSceneZone } from '../engine/rules.js';
import { resolveSelectedChoice, splitStoryChoices } from '../engine/choices.js';
import { replayMessages } from '../replay.js';
import { apart, combineProfiles, matches, noteReport, observe, profile, restoreProfile, NOTES, PROFILE_KINDS } from './profiles.js';
import { nameChange, replyNameChanges, identityReports, cleanIdentity, LIFE_STATES } from '../engine/npcIdentity.js';
import { isSystemMessage, isOutOfCharacter, nameKey, identityKey } from '../engine/text.js';

export const SCENE_FIELDS = ['region', 'location', 'date', 'time', 'weather', 'npcs', 'tasks', 'ooc', 'zone', 'activity', 'captive'];
export const SCENE_LISTS = ['npcs', 'tasks'];
export const ALIFE_FIELDS = ['online', 'offline', 'goals', 'relations', 'factions', 'developments'];
export const NPC_FIELDS = ['name', 'nickname', 'aliases', 'colour', 'physiology', 'sociology', 'psychology', 'irrationality', 'strengths', 'weaknesses', 'traits', 'alife', 'nemesis', 'backstory', 'lifeState', 'condition', 'ambition', 'loyalty', ...NOTES];
export const LOCATION_FIELDS = ['name', 'nickname', 'aliases', 'region', 'layout', 'atmosphere', 'alife', 'nemesis', 'backstory'];
export const NEWS_FIELDS = ['name', 'date', 'type', 'origin', 'involved', 'event', 'effect', 'backstory'];

const MAX_ENTRIES = { npcs: 300, locations: 200, news: 150 };
const FIELD_LENGTH = 600;
const LIST_LENGTH = 8;

const norm = nameKey;

function cleanText(value, max = FIELD_LENGTH) {
    if (value === null || value === undefined || typeof value === 'boolean') return '';
    if (typeof value === 'number' && !Number.isFinite(value)) return '';
    if (Array.isArray(value)) return cleanText(value.map((item) => cleanText(item, max)).filter(Boolean).join('; '), max);
    if (typeof value === 'object') return cleanText(value.name ?? value.text ?? '', max);
    return String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const EMPTY = /^(none|n\/a|na|nothing|-|—|null|unknown|blank|empty)$/i;

function cleanList(value, commas = false) {
    const items = Array.isArray(value) ? value
        : value && typeof value === 'object' ? [value]
            : String(value ?? '').split(commas ? /\r?\n|[;,]\s*/ : /\r?\n|;\s*/);
    return items.map((item) => cleanText(cleanText(item, 200).replace(/^\s*[-*•]\s*/, ''), 200))
        .filter((item) => item && !EMPTY.test(item))
        .slice(0, LIST_LENGTH);
}

/** Field names as AIs write them, e.g. "A-Life", "color", "NPCs present". */
function fieldKey(raw) {
    const key = norm(raw);
    const aliases = {
        lifestate: 'lifeState', lifeevidence: 'lifeEvidence', wrongbelief: 'wrongBelief', relationships: 'bonds', color: 'colour', alifestatus: 'alife', npcspresent: 'npcs', presentnpcs: 'npcs', npc: 'npcs',
        task: 'tasks', objectives: 'tasks', notes: 'ooc', gmnotes: 'ooc', place: 'location',
        nick: 'nickname', alias: 'aliases', previousname: 'previousName', title: 'name', kind: 'type', development: 'developments', faction: 'factions',
        relation: 'relations', goal: 'goals', zonetype: 'zone',
        sceneactivity: 'activity', focus: 'activity', freedom: 'captive', captivity: 'captive', prisoner: 'captive',
    };
    return Object.hasOwn(aliases, key) ? aliases[key] : key;
}

/** "major" or "minor" from what an AI or a chat file says, else ''. */
export function cleanTier(value) {
    const text = String(value ?? '').trim().toLowerCase();
    if (/^(major|main|important|recurring|key)/.test(text)) return 'major';
    if (/^(minor|side|background|passing|one[- ]?off)/.test(text)) return 'minor';
    return '';
}

export function createWorld() {
    return { scene: null, alife: null, npcs: [], locations: [], news: [] };
}

function cleanEntity(raw, fields) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entity = {};
    for (const [rawKey, value] of Object.entries(raw)) {
        const key = fieldKey(rawKey);
        if (fields === NPC_FIELDS && key === 'previousName') {
            if (typeof value === 'string' && value.trim()) entity.previousName = value.trim();
            continue;
        }
        if (fields === NPC_FIELDS && key === 'lifeEvidence') {
            entity.lifeEvidence = cleanText(value, 400);
            continue;
        }
        if (!fields.includes(key)) continue;
        if (NOTES.includes(key)) {
            const items = cleanList(value);
            if (items.length) entity[key] = items;
            continue;
        }
        if (key === 'lifeState') {
            const life = cleanText(value).toLowerCase();
            if (LIFE_STATES.includes(life)) entity.lifeState = life;
            continue;
        }
        if (key === 'aliases') {
            const labels = cleanList(value, true).filter(label => label.length <= 60);
            if (labels.length) entity.aliases = labels;
            continue;
        }
        const text = cleanText(value, key === 'name' || key === 'nickname' ? 60 : FIELD_LENGTH);
        if (text && !EMPTY.test(text)) entity[key] = text;
    }
    if (entity.colour && !/^#[0-9a-f]{3,8}$/i.test(entity.colour)) delete entity.colour;
    if (fields === NPC_FIELDS) {
        // The tracker AI's word on how much the NPC matters (see rankNpcs).
        const word = Object.entries(raw).find(([key]) => ['tier', 'importance', 'rank'].includes(norm(key)))?.[1];
        const tier = cleanTier(word);
        if (tier) entity.tier = tier;
    }
    return entity.name ? entity : null;
}

export function cleanScene(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const scene = {};
    for (const [rawKey, value] of Object.entries(raw)) {
        const key = fieldKey(rawKey);
        if (!SCENE_FIELDS.includes(key)) continue;
        if (key === 'captive') {
            const cap = normalizeSceneCaptive(value);
            if (cap !== null) scene.captive = cap;
        } else if (key === 'activity') {
            const act = normalizeSceneActivity(value);
            if (act) scene.activity = act;
        } else if (SCENE_LISTS.includes(key)) {
            scene[key] = cleanList(value, key === 'npcs');
        } else {
            const text = cleanText(value, key === 'ooc' ? FIELD_LENGTH : 120);
            if (text && !EMPTY.test(text)) scene[key] = text;
        }
    }
    if (scene.zone) scene.zone = normalizeSceneZone(scene.zone) || scene.zone;
    return Object.keys(scene).length ? scene : null;
}

function cleanAlife(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const alife = {};
    for (const [rawKey, value] of Object.entries(raw)) {
        const key = fieldKey(rawKey);
        if (ALIFE_FIELDS.includes(key)) alife[key] = cleanList(value);
    }
    return Object.keys(alife).length ? alife : null;
}

function asArray(value) {
    if (Array.isArray(value)) return value;
    return value && typeof value === 'object' ? [value] : [];
}

/** Turns any AI-shaped update into the one shape the trackers use. */
export function normalizeUpdate(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const pick = (...keys) => raw[Object.keys(raw).find((k) => keys.includes(norm(k)))];
    const update = {
        scene: cleanScene(pick('scene')),
        alife: cleanAlife(pick('alife', 'world', 'alifesheet')),
        npcs: asArray(pick('npcs', 'npc', 'characters')).map((e) => cleanEntity(e, NPC_FIELDS)).filter(Boolean),
        locations: asArray(pick('locations', 'location', 'places')).map((e) => cleanEntity(e, LOCATION_FIELDS)).filter(Boolean),
        news: asArray(pick('news', 'rumours', 'rumors')).map((e) => cleanEntity(e, NEWS_FIELDS)).filter(Boolean),
    };
    const identities = asArray(pick('identities')).slice(0, 32).map(cleanIdentity).filter(Boolean);
    if (identities.length) update.identities = identities;
    const empty = !identities.length && !update.scene && !update.alife && !update.npcs.length && !update.locations.length && !update.news.length;
    return empty ? null : update;
}

// Titles that start many names: "Lady" alone must never stand for "Lady Lunchroom".
export const NAME_TITLES = new Set(['the', 'a', 'an', 'old', 'big', 'little', 'young', 'lady', 'lord', 'sir', 'dame', 'mr', 'mrs', 'ms', 'miss', 'mister', 'madam', 'dr', 'doctor', 'professor', 'prof', 'king', 'queen', 'prince', 'princess', 'captain', 'general', 'officer', 'guard', 'saint', 'st', 'uncle', 'aunt', 'grandma', 'grandpa',
    // Words that start sentences, so a name beginning with one is never matched on it alone.
    'you', 'and', 'but', 'her', 'his', 'its', 'not', 'now', 'yes', 'why', 'how', 'who', 'all', 'one', 'two', 'our', 'new', 'red', 'mad', 'sad', 'shy']);

/** "Jimble" for "Jimble Pebblesworth": the first word of a longer name, when it can stand alone. */
export function shortName(name) {
    const words = String(name ?? '').trim().split(/\s+/);
    if (words.length < 2 || /^#?\d+$/.test(words.at(-1))) return '';
    const first = words[0].replace(/[^\p{L}\p{N}'-]/gu, '');
    return first.length >= 3 && !NAME_TITLES.has(first.toLowerCase()) ? first : '';
}

const isOneWord = (name) => !/\s/.test(String(name ?? '').trim());

// Name keys per entity, worked out again only when its name or nickname changes (replays are hot).
const keyCache = new WeakMap();

function entityKeys(entity) {
    const cached = keyCache.get(entity);
    if (cached && cached.name === entity.name && cached.nickname === entity.nickname) return cached;
    const keys = { name: entity.name, nickname: entity.nickname, full: norm(entity.name), nick: norm(entity.nickname), short: norm(shortName(entity.name)) };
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
            (entity.nickname && !/ #?\d+$/.test(entity.nickname) && full === norm(entity.nickname));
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

/** Drops the oldest entries over `max`, but never a protected one (major NPCs). */
function prune(list, max, protect) {
    let over = list.length - max;
    for (let i = 0; i < list.length && over > 0;) {
        if (protect?.(list[i])) {
            i++;
            continue;
        }
        list.splice(i, 1);
        over--;
    }
    // Everything left is protected: the oldest go after all.
    if (list.length > max) list.splice(0, list.length - max);
}

function mergeEntities(list, entries, max, at, { shortNames = false, protect = null, strict = false, prose = null } = {}) {
    for (const raw of entries) {
        const { previousName: _previous, ...entry } = raw;
        if (shortNames && entry.aliases) {
            entry.aliases = cleanList(entry.aliases, true).filter(label => label.length <= 60);
        }
        // Modern updates can only match a primary name or a verified
        // former name. Similar first names and nicknames go to review.
        const found = strict ? profile(list, entry.name) : findEntity(list, entry, shortNames);
        if (strict) {
            delete entry.aliases;
            if (found) entry.name = found.name;
        }
        if (found) {
            if (shortNames) {
                // A later observation under an old label must not undo a reveal.
                if (found.aliases?.some(label => norm(label) === norm(entry.name)) ||
                    (found.aliases?.length && norm(entry.name) === norm(found.nickname))) entry.name = found.name;
                if (entry.aliases) entry.aliases = aliasList(entry.name, [...(found.aliases ?? []), ...entry.aliases]);
            }
            observe(found, entry, at, prose);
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
    if (list.length > max) prune(list, max, protect);
}

// ---------- NPC tiers: major (recurring, story-relevant) and minor (met in passing) ----------

const MAJOR_SCENES = 3;
const MAX_PENDING = 300;

/** How many NPCs share each first word, so a shared one ("Jimble" for two Jimbles) is never a label. */
function shortCounts(list) {
    const counts = new Map();
    for (const npc of list) {
        const { short } = entityKeys(npc);
        if (short) counts.set(short, (counts.get(short) ?? 0) + 1);
    }
    return counts;
}

/** The keys an NPC answers to: name, nickname and, when no other NPC shares it, the first word. */
function npcLabels(npc, counts) {
    const { full, nick, short } = entityKeys(npc);
    const labels = [];
    if (full) labels.push(full);
    if (nick && nick !== full) labels.push(nick);
    for (const alias of npc.aliases ?? []) {
        const key = norm(alias);
        if (key && !labels.includes(key)) labels.push(key);
    }
    if (short && short !== full && short !== nick && counts.get(short) === 1) labels.push(short);
    return labels;
}

/** label → NPC for the whole list. Full names win over nicknames and first words. */
function labelIndex(list) {
    const counts = shortCounts(list);
    const index = new Map();
    for (const npc of list) {
        const { full } = entityKeys(npc);
        if (full && !index.has(full)) index.set(full, npc);
    }
    for (const npc of list) {
        for (const label of npcLabels(npc, counts)) if (!index.has(label)) index.set(label, npc);
    }
    return { index, counts };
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
    const { index, counts } = labelIndex(world.npcs);
    for (const entry of update.npcs ?? []) {
        const npc = index.get(norm(entry.name)) ?? (entry.nickname && index.get(norm(entry.nickname)));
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
            const npc = label && index.get(label);
            if (npc) addSeen(npc, key);
            else if (label) notePending(world, label, { seen: key });
        }
    }
    for (const name of threads.flatMap(alifeSubjects)) {
        const label = norm(name);
        const npc = label && index.get(label);
        if (npc) npc.goals = true;
        else if (label) notePending(world, label, { goals: true });
    }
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
export function tierNames({ party = [], foes = [], pins = null } = {}) {
    const cleanPins = {};
    for (const [key, value] of Object.entries(pins && typeof pins === 'object' ? pins : {})) {
        const tier = cleanTier(value);
        const k = norm(key);
        if (tier && k && k !== '__proto__') cleanPins[k] = tier;
    }
    return {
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
    const old = profile(list, from);
    const target = list.find(n => identityKey(n.name) === identityKey(to));
    if (old && old === target && old.publicName && link.public === false) {
        const witnesses = new Set([...(old.hidden?.[old.name] ?? []), ...(link.knownBy ?? [])]);
        (old.hidden ??= {})[old.name] = [...witnesses].slice(-12);
        return old;
    }
    if (old && old === target && (!old.publicName || link.private)) return;
    if (old && !old.publicName && identityKey(old.name) !== identityKey(from) && !link.manual) return;
    if (!target && profile(list, to) && profile(list, to) !== old) return;
    if (apart(old, target) && !link.manual) return;
    const npc = { ...old, ...target, name: to, updatedAt: at };
    npc.aliases = aliasList(to, [from, old?.name, old?.publicName, ...(target?.aliases ?? []), ...(old?.aliases ?? []), old?.nickname]);
    combineProfiles(old, old === target ? null : target, npc, link, at);
    if (identityKey(npc.nickname) === identityKey(to) || npc.aliases.some(a => identityKey(a) === identityKey(npc.nickname))) delete npc.nickname;
    const seen = new Set([...(old?.seen ?? []), ...(target?.seen ?? [])]);
    if (seen.size) npc.seen = [...seen].slice(0, MAJOR_SCENES);
    if (old?.goals) npc.goals = true;
    if (old?.aiMajor || old?.tier === 'major') npc.aiMajor = true;
    world[kind] = list.filter(other => other !== old && other !== target);
    world[kind].push(npc);
    if (kind === 'npcs') noteEvidence(world, { npcs: [npc] });
    else if (world.scene && matches(npc, world.scene.location)) world.scene.location = npc.name;
    return npc;
}

function canonicalScene(world) {
    if (world.scene?.location) {
        const location = profile(world.locations, world.scene.location);
        if (location) world.scene.location = location.name;
    }
    if (!world.scene?.npcs?.length || !world.npcs.some(npc => npc.aliases?.length)) return;
    const { index } = labelIndex(world.npcs);
    world.scene.npcs = [...new Set(world.scene.npcs.map(label => {
        const npc = index.get(norm(label));
        return npc?.aliases?.some(a => norm(a) === norm(label)) ? npc.name : label;
    }))];
}

/** Applies one update to the world (mutates it). Given fields replace old ones; NPCs, places and news merge by name. */
export function applyUpdate(world, update, at = 0, names = null, changes = replyNameChanges([], update?.npcs), options = {}) {
    if (!update) return world;
    if (update.scene) world.scene = { ...(world.scene ?? {}), ...update.scene };
    if (update.alife) world.alife = { ...(world.alife ?? {}), ...update.alife };
    for (const link of changes) renameWorldNpc(world, link, at);
    // At the cap, minor NPCs go first: a major one is never dropped for a newcomer.
    let counts = null;
    const protect = (npc) => Boolean(majorWhy(npc, npcLabels(npc, counts ??= shortCounts(world.npcs)), names ?? {}));
    mergeEntities(world.npcs, update.npcs ?? [], MAX_ENTRIES.npcs, at, { shortNames: true, protect, ...options });
    noteEvidence(world, update);
    if (changes.length || update.scene?.npcs || update.scene?.location) canonicalScene(world);
    mergeEntities(world.locations, update.locations ?? [], MAX_ENTRIES.locations, at, options);
    mergeEntities(world.news, update.news ?? [], MAX_ENTRIES.news, at);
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
    const body = String(text ?? '')
        .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
        .replace(/^[\s\S]*<\/think(?:ing)?>/i, '')
        .replace(/<think(?:ing)?>[\s\S]*$/i, '')
        .replace(/```(?:json)?/gi, '');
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

const SHEET_NAMES = { scene: 'scene', alife: 'alife', npc: 'npcs', location: 'locations', news: 'news' };
// A sheet starts with a bold name (**scene**:), so a blank "* location:" field is never read as a new sheet.
const SHEET_HEADER = /^\s*(?:[-•]\s+)?\*\*\s*(scene|a-?life|npc|location|news)\s*:?\s*\*\*\s*:?\s*$/i;
const FIELD_LINE = /^\s*(?:[-*•]\s*)?\*{0,2}([A-Za-z][A-Za-z \-]{0,24}?)\*{0,2}\s*:\s*(.*)$/;

/**
 * Reads the hidden sheets a story AI writes (<!-- **scene**: ... -->), forgiving the usual
 * slips: "-" bullets, missing or reordered lines, values that run onto the next line.
 */
export function parseSheets(text) {
    const raw = { scene: null, alife: null, npcs: [], locations: [], news: [] };
    let found = false;
    for (const comment of String(text ?? '').matchAll(/<!--([\s\S]*?)-->/g)) {
        let section = null;
        let fields = null;
        let last = null;
        const flush = () => {
            if (!section || !fields || !Object.keys(fields).length) return;
            found = true;
            if (section === 'scene' || section === 'alife') raw[section] = { ...(raw[section] ?? {}), ...fields };
            else raw[section].push(fields);
        };
        for (const line of comment[1].split(/\r?\n/)) {
            const header = line.match(SHEET_HEADER);
            if (header) {
                flush();
                section = SHEET_NAMES[norm(header[1])];
                fields = {};
                last = null;
                continue;
            }
            if (!section) continue;
            const field = line.match(FIELD_LINE);
            if (field) {
                last = fieldKey(field[1]);
                fields[last] = field[2];
            } else if (last && line.trim()) {
                fields[last] += `\n${line.trim()}`;
            }
        }
        flush();
    }
    return found ? normalizeUpdate(raw) : null;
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
    return { hash: hashString(message?.mes ?? ''), identityVersion: 1, update, at: Date.now() };
}

/** The trackers as they stand, to carry into a new chat (see replayWorld's `start`). */
export function snapshotWorld(world) {
    if (!world) return null;
    const strip = (list) => (list ?? []).map(({ updatedAt: _at, ...entry }) => entry);
    // NPCs keep their tier (as the AI's word) instead of the evidence behind it.
    const npcs = (world.npcs ?? []).map(({ updatedAt: _at, seen: _seen, goals: _goals, aiMajor, major, majorWhy: _why, ...npc }) => {
        const tier = major === undefined ? (aiMajor ? 'major' : npc.tier) : (major ? 'major' : 'minor');
        return tier ? { ...npc, tier } : npc;
    });
    return { ...(world.tick ? { tick: world.tick } : {}), scene: world.scene ? { ...world.scene } : null, alife: world.alife ? { ...world.alife } : null, npcs, locations: strip(world.locations), news: strip(world.news) };
}

function stamp(world, at) {
    for (const kind of PROFILE_KINDS) {
        for (const entry of world[kind]) {
            entry.id ??= kind + '-' + hashString(at + '|' + identityKey(entry.name)).toString(36);
            if (kind === 'npcs' && (entry.updatedAt === at || world.scene?.npcs?.some(n => matches(entry, n)))) {
                entry.lastSeen = world.tick ?? 0;
            }
        }
    }
}

function correctProfile(world, fix, at) {
    if (!PROFILE_KINDS.includes(fix.kind)) return;
    const list = world[fix.kind];
    const entry = profile(list, fix.from);
    if (!entry || (fix.id && entry.id !== fix.id)) return;
    if (fix.action === 'separate') {
        const other = profile(list, fix.to);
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
        const entry = profile(list, r.from);
        const target = profile(list, r.to);
        const accepted = r.status === 'confirmed' && !apart(entry, target) &&
            (entry === target || !target?.aliases?.length || (r.kind === 'npcs' && links)) &&
            (!entry || entry.publicName || identityKey(entry.name) === identityKey(r.from)) &&
            (r.kind === 'locations' || !links || links.some(l => !l.manual && identityKey(l.to) === identityKey(r.to)));
        const next = accepted && renameWorldNpc(world, r, at);
        if (next) {
            if (!r.legacy) noteReport(next, r);
        } else if (entry && !matches(entry, r.to)) {
            noteReport(entry, r.status === 'confirmed' ? { ...r, status: 'suspected', conflict: true } : r);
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
export function replayWorld(chat, { upTo = Infinity, readSheets = true, skipStoredAt = -1, sheetCache = null, cache = null, start = null, tiers = null, initialFixes = null } = {}) {
    const names = tierNames(tiers ?? {});
    // When the engine is active, replay only links it accepted on this timeline.
    // A rejected name collision must never merge the two Codex profiles.
    const linksByIndex = new Map();
    for (const link of tiers?.renames ?? []) {
        if (link.tracker && link.at === skipStoredAt) continue;
        if (!linksByIndex.has(link.at)) linksByIndex.set(link.at, []);
        linksByIndex.get(link.at).push(link);
    }
    const last = Math.min(upTo, (chat?.length ?? 0) - 1);
    const applyWorldFixes = (result, fixes, at) => {
        if (!Array.isArray(fixes) || !fixes.length) return;
        for (const fix of fixes) {
            if (fix?.op === 'codex') correctProfile(result.world, fix, at);
            if (fix?.op === 'rename' && (!tiers?.renames || linksByIndex.get(at)?.some(l => l.manual && l.to === fix.to))) {
                renameWorldNpc(result.world, { ...fix, manual: true }, at);
            }
            if (fix?.op !== 'scene') continue;
            if (fix.clear === true) {
                result.world.scene = null;
                result.pinnedZone = null;
                continue;
            }
            const cleaned = cleanScene(fix);
            if (cleaned) {
                result.world.scene = { ...(result.world.scene ?? {}), ...cleaned };
                if (cleaned.zone) {
                    result.pinnedZone = {
                        locKey: nameKey(result.world.scene.location ?? ''),
                        zone: cleaned.zone,
                    };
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
            initialFixes: Array.isArray(initialFixes) ? initialFixes.filter((f) => ['scene', 'rename', 'codex'].includes(f?.op)) : null,
        },
        metadata: (message, index) => {
            const w = index === skipStoredAt ? undefined : message?.extra?.momentum_world;
            const worldFixes = Array.isArray(message?.extra?.momentum_fixes)
                ? message.extra.momentum_fixes.filter((f) => ['scene', 'rename', 'codex'].includes(f?.op))
                : [];
            const version = message?.extra?.momentum_identity;
            if (!version && w === undefined && !worldFixes.length) return undefined;
            return JSON.stringify([w, worldFixes, version]);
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
                            const raw = Array.isArray(start[kind]) && start[kind].find(r => r?.name === entry.name);
                            restoreProfile(entry, raw, kind === 'npcs' ? NPC_FIELDS : LOCATION_FIELDS);
                        }
                    }
                    stamp(world, -1);
                }
            }
            const result = { world, lastTracked: -1, repliesSince: 0, pinnedZone: null };
            applyWorldFixes(result, initialFixes, -1);
            if (!start) for (const link of linksByIndex.get(-1) ?? []) renameWorldNpc(world, link, -1);
            canonicalScene(world);
            return result;
        },
        apply(result, message, index) {
            if (!message) return;
            const links = tiers?.renames ? linksByIndex.get(index) ?? [] : null;
            let reports = [];
            let sceneChanged = false;
            if (!message.is_user && !isSystemMessage(message) && !isAside(chat, index)) {
                const prevLocKey = nameKey(result.world.scene?.location ?? '');
                let explicitTagZone = null;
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
                    if (sheets) {
                        applyUpdate(result.world, structuredClone(sheets), index, names, [], { strict: true });
                        sceneChanged = true;
                    }
                }
                const tags = parseTags(message.mes);
                for (const tag of tags) {
                    if (tag.name === 'SCENE' && tag.data && typeof tag.data === 'object') {
                        if (tag.data.clear === true || /^(true|1|yes)$/i.test(String(tag.data.clear ?? ''))) {
                            result.world.scene = null;
                            result.pinnedZone = null;
                        } else {
                            const cleanedTagScene = cleanScene(tag.data);
                            if (cleanedTagScene) {
                                result.world.scene = { ...(result.world.scene ?? {}), ...cleanedTagScene };
                                if (cleanedTagScene.npcs || cleanedTagScene.location) sceneChanged = true;
                                if (cleanedTagScene.zone) explicitTagZone = cleanedTagScene.zone;
                            }
                        }
                    }
                }
                const stored = index === skipStoredAt ? null : storedUpdate(message);
                const prose = () => identityProse(message.mes);
                const strict = message.extra?.momentum_world?.identityVersion === 1 || !!stored?.identities;
                reports = identityReports(tags, stored ?? sheets, prose, {
                    strictTags: message.extra?.momentum_identity === 1, strictTracker: strict || !stored,
                });
                if (stored) {
                    result.world.tick = (result.world.tick ?? 0) + 1;
                    applyUpdate(result.world, normalizeUpdate(stored), index, names, [], { strict, prose });
                    result.lastTracked = index;
                    result.repliesSince = 0;
                }
                if (result.pinnedZone && result.world.scene) {
                    const nextLocKey = nameKey(result.world.scene.location ?? '');
                    if (nextLocKey && prevLocKey && nextLocKey !== prevLocKey) {
                        result.pinnedZone = null;
                    } else if (explicitTagZone) {
                        result.world.scene.zone = explicitTagZone;
                        result.pinnedZone = null;
                    } else {
                        result.world.scene.zone = result.pinnedZone.zone;
                    }
                }
            }
            if (reports.length || links?.length) applyReports(result.world, reports, links, index);
            if (reports.length || links?.length || sceneChanged || result.lastTracked === index) stamp(result.world, index);
            applyWorldFixes(result, message.extra?.momentum_fixes, index);
            if (reports.length || links?.length || sceneChanged || message.extra?.momentum_fixes?.length) canonicalScene(result.world);
            if (message.extra?.momentum_fixes?.length) stamp(result.world, index);
        },
        finish(result) {
            // Pending evidence is needed for later NPC sheets, so only strip it on the copy.
            delete result.world.pending;
            if (result.world.npcs.length > MAX_ENTRIES.npcs) {
                const counts = shortCounts(result.world.npcs);
                prune(result.world.npcs, MAX_ENTRIES.npcs, npc => majorWhy(npc, npcLabels(npc, counts), names));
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
    let clean = visibleText(text);
    if (!isUser) {
        clean = splitStoryChoices(clean)?.story ?? clean;
    } else {
        // The HUD sends the full action. A player typing just "2" still needs that choice's text.
        if (previous && clean.length < 32) {
            const items = splitStoryChoices(visibleText(previous))?.items;
            const choice = items && resolveSelectedChoice(clean, items);
            if (choice) clean += ' → ' + choice.text;
        }
    }
    return clean.length > max ? `…${clean.slice(clean.length - max)}` : clean;
}
