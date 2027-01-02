// One parser for the inline story sheets and background tracker updates.
// Both replays consume the same cleaned facts.
import { eventText } from '../engine/eventText.js';
import { normalizeSceneActivity, normalizeSceneCaptive, normalizeSceneZone } from '../engine/rules.js';
import { cleanIdentity, LIFE_STATES } from '../engine/npcIdentity.js';
import { nameKey } from '../engine/text.js';
import { PROFILE_LISTS } from './profiles.js';

export const SCENE_FIELDS = ['region', 'location', 'date', 'time', 'weather', 'npcs', 'tasks', 'ooc', 'zone', 'activity', 'captive'];
export const SCENE_LISTS = ['npcs', 'tasks'];
export const ALIFE_FIELDS = ['online', 'offline', 'goals', 'relations', 'factions', 'developments'];
// The reader, editor and both update paths share the same profile fields.
export const NPC_SECTIONS = [
    ['Identity', ['name', 'nickname', 'aliases', 'age', 'race', 'role']],
    ['Current status & whereabouts', ['lifeState', 'condition', 'statusWhere', 'statusFeel']],
    ['Appearance', ['colour', 'appearance', 'presence', 'physiology']],
    ['Personality & behavior', ['tags', 'psychology', 'traits', 'quirk', 'irrationality', 'triggers', 'ambition']],
    ['Voice & dialogue', ['tone', 'dialogue']],
    ['Relationships & allegiances', ['connection', 'bonds', 'sociology', 'loyalty', 'faction', 'factionStanding']],
    ['Knowledge, beliefs & secrets', ['knows', 'wrongBelief', 'secrets']],
    ['Memories & backstory', ['memories', 'backstory']],
    ['Strengths & weaknesses', ['strengths', 'weaknesses']],
    ['A-Life & Nemesis', ['alife', 'nemesis']],
];
export const LOCATION_SECTIONS = [
    ['Identity & geography', ['name', 'nickname', 'aliases', 'type', 'scale', 'region', 'partOf', 'contains']],
    ['Layout & accessibility', ['layout', 'access']],
    ['Atmosphere', ['atmosphere']],
    ['Occupants & notable people', ['traffic', 'people']],
    ['Activities & services', ['actions']],
    ['Objects & resources', ['objects']],
    ['Rules & dangers', ['rules']],
    ['Schedules & changes over time', ['time']],
    ['Current condition & ownership', ['condition', 'owner']],
    ['Backstory', ['backstory']],
    ['A-Life & Nemesis', ['alife', 'nemesis']],
];
export const NPC_FIELDS = NPC_SECTIONS.flatMap(([, keys]) => keys);
export const LOCATION_FIELDS = LOCATION_SECTIONS.flatMap(([, keys]) => keys);
export const NEWS_FIELDS = ['name', 'date', 'type', 'origin', 'involved', 'event', 'effect', 'backstory'];

import { MASTER_CONFIG, onMasterConfigChange } from '../masterConfig.js';

let FIELD_LENGTH = 600;
export let LIST_LENGTH = 8;

function syncTrackerSchemaFromMasterConfig(cfg = MASTER_CONFIG) {
    const tr = cfg?.prompts?.tracker ?? {};
    if (Number.isFinite(tr.fieldLength)) FIELD_LENGTH = Math.max(40, Math.trunc(tr.fieldLength));
    if (Number.isFinite(tr.listLength)) LIST_LENGTH = Math.max(1, Math.trunc(tr.listLength));
}
syncTrackerSchemaFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncTrackerSchemaFromMasterConfig);

export function profileFieldLength(key) {
    if (PROFILE_LISTS.includes(key)) return LIST_LENGTH * 201;
    if (key === 'dialogue') return 180;
    return ['name', 'nickname', 'partOf'].includes(key) ? 60 : FIELD_LENGTH;
}

const norm = nameKey;

function cleanText(value, max = FIELD_LENGTH) {
    if (value === null || value === undefined || typeof value === 'boolean') return '';
    if (typeof value === 'number' && !Number.isFinite(value)) return '';
    if (Array.isArray(value)) return cleanText(value.map((item) => cleanText(item, max)).filter(Boolean).join('; '), max);
    if (typeof value === 'object') return cleanText(value.name ?? value.text ?? '', max);
    return String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

const EMPTY = /^(none|n\/a|na|nothing|-|—|null|unknown|blank|empty)$/i;

export function cleanList(value, commas = false) {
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
        species: 'race', racespecies: 'race', occupation: 'role', roleoccupation: 'role',
        statuswhere: 'statusWhere', whereabouts: 'statusWhere', statusfeel: 'statusFeel', emotionalstate: 'statusFeel',
        behavioraltriggers: 'triggers', voice: 'tone', exampledialogue: 'dialogue',
        partof: 'partOf', locationtype: 'type', schedule: 'time', services: 'actions', notablepeople: 'people',
        factionstanding: 'factionStanding', correctedbeliefs: 'correctedBeliefs', disclosedsecrets: 'disclosedSecrets',
        lifestate: 'lifeState', lifeevidence: 'lifeEvidence', wrongbelief: 'wrongBelief', relationships: 'bonds',
        color: 'colour', alifestatus: 'alife', npcspresent: 'npcs', presentnpcs: 'npcs', npc: 'npcs',
        task: 'tasks', objectives: 'tasks', notes: 'ooc', gmnotes: 'ooc', place: 'location',
        nick: 'nickname', alias: 'aliases', previousname: 'previousName', title: 'name', kind: 'type', development: 'developments', faction: 'factions',
        relation: 'relations', goal: 'goals', zonetype: 'zone',
        looks: 'appearance', visuals: 'appearance', physicalappearance: 'appearance', physicaldescription: 'appearance',
        bodylanguage: 'presence', mannerisms: 'presence', presencebodylanguage: 'presence',
        quirks: 'quirk', habit: 'quirk', habits: 'quirk', personalitytags: 'tags',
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

export function cleanEntity(raw, fields) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entity = {};
    for (const [rawKey, value] of Object.entries(raw)) {
        const key = fields === NPC_FIELDS && norm(rawKey) === 'faction' ? 'faction' : fieldKey(rawKey);
        if (fields === NPC_FIELDS && key === 'previousName') {
            if (typeof value === 'string' && value.trim()) entity.previousName = value.trim();
            continue;
        }
        if (fields === NPC_FIELDS && ['correctedBeliefs', 'disclosedSecrets'].includes(key)) {
            entity[key] = cleanList(value);
            continue;
        }
        if (fields === NPC_FIELDS && key === 'lifeEvidence') {
            entity.lifeEvidence = cleanText(value, 400);
            continue;
        }
        if (!fields.includes(key)) continue;
        if (PROFILE_LISTS.includes(key)) {
            const items = cleanList(value, key === 'tags');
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
        const text = cleanText(value, profileFieldLength(key));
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
        } else if (key === 'zone') {
            const zone = normalizeSceneZone(value);
            if (zone) scene.zone = zone;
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
    const transfers = asArray(pick('transfers')).slice(0, 8).map(row => ({
        from: cleanText(row?.from, 60), to: cleanText(row?.to, 60),
        fact: cleanText(row?.fact, 200), evidence: cleanText(row?.evidence, 400),
    })).filter(row => row.from && row.to && row.fact && row.evidence);
    if (transfers.length) update.transfers = transfers;
    const empty = !transfers.length && !identities.length && !update.scene && !update.alife && !update.npcs.length && !update.locations.length && !update.news.length;
    return empty ? null : update;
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
    if (typeof text !== 'string' || !text.includes('<!--') || !text.includes('**')) return null;
    const raw = { scene: null, alife: null, npcs: [], locations: [], news: [] };
    let found = false;
    for (const comment of eventText(text).matchAll(/<!--([\s\S]*?)-->/g)) {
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
                last = section === 'npcs' && norm(field[1]) === 'faction' ? 'faction' : fieldKey(field[1]);
                fields[last] = field[2];
            } else if (last && line.trim()) {
                fields[last] += `\n${line.trim()}`;
            }
        }
        flush();
    }
    return found ? normalizeUpdate(raw) : null;
}
