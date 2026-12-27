// Text sent to the tracker AI, and the short world block the story AI reads.

import { shortName } from './core.js';
import { nameKey, NO_SPACES } from '../engine/text.js';

const cut = (text, max) => {
    const value = String(text ?? '');
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

export const TRACKER_INSTRUCTIONS = `#### Tracker: Momentum world update
track the living world of a text rpg using the setting and tone of the current character card.
update from the newest message with stated or clearly implied facts, exact names, and brief entries; leave unknown fields out.
* treat proposed actions as possibilities until chosen and resolved.
* return ONE JSON object only, from { to }, plain json without markdown or commentary.

**fields**:
* \`scene\`: full current scene. use local dates and specific 12-hour clock times with AM/PM (e.g. \`"6:02 PM"\` or \`"8:15 AM, Morning"\`), advancing minutes and hours realistically as scenes progress. use \`zone\`: \`Safe\` ONLY inside a private home, locked bedroom/inn room, or protected sanctuary; use \`Dangerous\` everywhere else — including grass fields, dirt roads, trails, forests, public streets, shops, transit, and open outdoors EVEN when the mood or weather is sunny, calm, or peaceful (\`Dangerous\` simply means open to random encounters; actively flip \`Safe\` to \`Dangerous\` whenever the party steps outside or onto a road/field). determine \`activity\` (\`Exploring\` | \`Conversation\` | \`Resting\`) by the scene's primary narrative focus: incidental dialogue or banter during travel, investigation, or searching stays \`Exploring\`; use \`Conversation\` when meaningful dialogue, negotiation, interrogation, emotional bonding, or party planning takes priority over physical progression; use \`Resting\` for camp, meals, sleep, or recovery. set \`captive\` to \`true\` while the party is imprisoned, detained, or bound by captors, and \`false\` when free.
* \`alife\`: active threads on and off screen (online, offline, goals, relations, factions, developments). when unchanged, use \`null\`; otherwise give full lists of 1–4 short entries each.
* \`npcs\`, \`locations\`: for new notable entries or changes, give the exact name and only new or changed fields. track npc physiology, sociology, psychology, traits, alife, and nemesis; track location layout, atmosphere, alife, and nemesis.
* if the story explicitly identifies an existing npc or companion by a newly revealed name, send one npc with the new \`name\` and the exact old roster label in \`previousName\` (keep any number). use the new name in scene.npcs. never guess from a shared role, nickname, or proximity. omit previousName otherwise.
* when creating or changing an npc tier, use \`major\` for recurring or important characters and \`minor\` for passersby and random foes.
* \`news\`: add new facts or rumours only, with \`Fact\` or \`Rumour\`.
* when \`npcs\`, \`locations\`, or \`news\` have no updates, use \`[]\`.

**example** :
{
"scene":{"region":"","location":"","date":"Day 1, Monday","time":"6:02 PM","weather":"","npcs":["names present"],"tasks":["objectives"],"ooc":"GM intentions and notes","zone":"Dangerous","activity":"Exploring","captive":false},
"alife":{"online":["NPC — location — activity in scene"],"offline":["NPC — location — activity elsewhere"],"goals":["NPC — goal"],"relations":["NPCs — relationship change"],"factions":["activity or conflict"],"developments":["significant change"]},
"npcs":[{"name":"","nickname":"","tier":"minor","colour":"#7E8C54","physiology":"","sociology":"","psychology":"","irrationality":"","strengths":"","weaknesses":"","traits":"","alife":"","nemesis":"","backstory":""}],
"locations":[{"name":"","nickname":"","region":"","layout":"","atmosphere":"","alife":"","nemesis":"","backstory":""}],
"news":[{"name":"","date":"Day 1","type":"Fact","origin":"","involved":"","event":"","effect":"","backstory":""}]
}`;

function knownLine(label, list, describe) {
    if (!list.length) return `${label}: none yet`;
    return `${label}: ${list.map(describe).join('; ')}`;
}

const npcLabel = npc => npc.name + (npc.nickname ? ` ("${npc.nickname}")` : '') +
    (npc.aliases?.length ? ` (formerly ${npc.aliases.join(', ')})` : '');

/** Every major NPC (up to 80) and the 30 most recent minor ones, so the AI keeps names and tiers straight. */
function knownNpcLines(npcs) {
    const major = npcs.filter((npc) => npc.major);
    const minor = npcs.filter((npc) => !npc.major);
    if (!major.length) return [knownLine('Known NPCs', minor.slice(-60), npcLabel)];
    const lines = [knownLine('Known NPCs (major)', major.slice(-80), npcLabel)];
    if (minor.length) lines.push(knownLine('Known NPCs (minor, recent)', minor.slice(-30), npcLabel));
    return lines;
}

/**
 * Messages for the tracker AI.
 * @param {object} world the trackers before the newest reply
 * @param {{name: string, text: string}[]} recent the latest messages, oldest first
 */
export function buildTrackerRequest(world, recent, companions = []) {
    const current = [
        ...(companions.length ? ['Current party companions: ' + companions.join(', ')] : []),
        `Scene: ${world.scene ? JSON.stringify(world.scene) : 'none yet'}`,
        `A-Life: ${world.alife ? JSON.stringify(world.alife) : 'none yet'}`,
        ...knownNpcLines(world.npcs),
        knownLine('Known locations', world.locations.slice(-40), (place) => place.name),
        knownLine('Recent news', world.news.slice(-8), (item) => `${item.name} (${item.type ?? 'Fact'})`),
    ].map((line) => `*  ${line}`).join('\n');
    const story = recent.map((entry) => `${entry.name}: ${entry.text}`).join('\n\n');
    return [
        { role: 'system', content: TRACKER_INSTRUCTIONS },
        { role: 'user', content: `#### Tracker: current world\n${current}\n\n**story (oldest first)** :\n${story}\n\nreturn the tracker update as JSON only.` },
    ];
}

function npcSummary(npc) {
    const name = `*  ${npcLabel(npc)}`;
    // A minor NPC gets one short note: who they are at a glance.
    if (npc.major === false) return `${name} (minor): ${cut(npc.traits || npc.psychology || npc.physiology || 'no notes yet', 120)}`;
    const parts = [npc.psychology, npc.traits, npc.strengths && `strengths: ${npc.strengths}`, npc.weaknesses && `weaknesses: ${npc.weaknesses}`, npc.nemesis && `nemesis: ${npc.nemesis}`]
        .filter(Boolean).join('; ');
    return `${name}: ${cut(parts || npc.physiology || 'no notes yet', 320)}`;
}

/** Majors first (up to `majors`), then minors (up to `minors`), each group in list order. */
function byTier(list, majors, minors) {
    return [...list.filter((npc) => npc.major !== false).slice(0, majors), ...list.filter((npc) => npc.major === false).slice(0, minors)];
}

const norm = nameKey;

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const boundaryRegexCache = new Map();
const MAX_REGEX_CACHE = 512;

function boundaryRegex(word, flags) {
    const key = `${flags}|${word}`;
    let regex = boundaryRegexCache.get(key);
    if (!regex) {
        if (boundaryRegexCache.size >= MAX_REGEX_CACHE) boundaryRegexCache.clear();
        const literal = escapeRegex(word);
        regex = new RegExp(`(^|[^\\p{L}\\p{N}])${literal}(?=$|[^\\p{L}\\p{N}])`, flags);
        boundaryRegexCache.set(key, regex);
    }
    return regex;
}

/**
 * Whether `text` names this NPC or place: the full name or nickname (any case), or the first
 * word (3+ letters) of a longer name when written capitalised ("Jimble" for "Jimble Pebblesworth").
 */
export function isMentioned(entry, text, textLower = text ? text.toLowerCase() : '') {
    if (!text) return false;
    // Japanese, Chinese and Thai don't put spaces between words: any occurrence counts there.
    const found = (word, caseInsensitive) => {
        if (caseInsensitive) {
            if (!textLower.includes(word.toLowerCase())) return false;
            return NO_SPACES.test(word) ? true : boundaryRegex(word, 'iu').test(text);
        }
        if (!text.includes(word)) return false;
        return NO_SPACES.test(word) ? true : boundaryRegex(word, 'u').test(text);
    };
    for (const label of [entry.name, entry.nickname, ...(entry.aliases ?? [])]) {
        const value = String(label ?? '').trim();
        if (value.length >= 2 && found(value, true)) return true;
    }
    const short = shortName(entry.name);
    return Boolean(short) && /^\p{Lu}/u.test(short) && found(short, false);
}

const MAX_MENTIONED_NPCS = 4;
const MAX_MENTIONED_PLACES = 2;
const MAX_KNOWN_MAJORS = 50;
const MAX_RECENT_MINORS = 10;

/**
 * The world block the story AI reads before each reply.
 * @param {object} world
 * @param {{mentions?: string, battle?: boolean}} [options]
 *   mentions: the latest story text; known NPCs and places named in it get their full notes,
 *   even before the trackers list them as present.
 *   battle: during a fight the engine block carries the battle, so only the scene, the NPCs
 *   in it and the place are sent (world activity, news and the known lists wait until after).
 */
export function buildWorldPrompt(world, { mentions = '', battle = false } = {}) {
    const lines = [`#### Tracker: [Momentum WORLD]${battle ? ' (battle)' : ''}\nfollow these facts. leave sheets to the tracker.`];
    const scene = world.scene;
    if (scene) {
        const where = [scene.region, scene.location].filter(Boolean).join(' › ');
        const parts = battle
            ? [where, scene.time, scene.weather]
            : [
                  where,
                  scene.date,
                  scene.time,
                  scene.weather,
                  scene.zone && `Zone: ${scene.zone}`,
                  scene.activity && `Activity: ${scene.activity}`,
                  scene.captive ? 'Freedom: Captive' : '',
              ];
        if (parts.some(Boolean)) lines.push(`*  Scene: ${parts.filter(Boolean).join(' | ')}`);
        if (scene.npcs?.length) lines.push(`*  Present: ${scene.npcs.join(', ')}`);
        if (!battle && scene.tasks?.length) lines.push(`*  Tasks: ${scene.tasks.join('; ')}`);
        if (!battle && scene.ooc) lines.push(`*  GM notes: ${cut(scene.ooc, 300)}`);
    }
    const alife = world.alife;
    if (alife && !battle) {
        const parts = Object.entries(alife).filter(([, list]) => list?.length).map(([key, list]) => `${key}: ${list.join('; ')}`);
        if (parts.length) lines.push(`*  A-Life: ${cut(parts.join(' | '), 900)}`);
    }
    const mentionsLower = mentions ? mentions.toLowerCase() : '';
    const present = new Set((scene?.npcs ?? []).map(norm));
    const here = world.npcs.filter((npc) => [npc.name, npc.nickname, ...(npc.aliases ?? []), shortName(npc.name)].some((label) => label && present.has(norm(label))));
    if (here.length) lines.push('**NPCs present** :', ...byTier(here, battle ? 4 : 6, battle ? 2 : 4).map(npcSummary));
    // Newest first, so a recently met NPC wins over an old one with the same first name.
    const named = byTier(world.npcs.filter((npc) => !here.includes(npc) && isMentioned(npc, mentions, mentionsLower)).reverse(), battle ? 2 : MAX_MENTIONED_NPCS, battle ? 1 : 2);
    if (named.length) lines.push('**NPCs just mentioned (off scene)** :', ...named.map(npcSummary));
    const others = world.npcs.filter((npc) => !here.includes(npc) && !named.includes(npc));
    if (others.length && !battle) {
        // Every major NPC stays in view however long ago they appeared; minor ones only while recent.
        const major = others.filter((npc) => npc.major !== false);
        const minor = others.filter((npc) => npc.major === false).slice(-MAX_RECENT_MINORS);
        if (major.length) lines.push(`*  Other known NPCs: ${cut(major.slice(-MAX_KNOWN_MAJORS).map((npc) => npc.name).join(', '), 600)}`);
        if (minor.length) lines.push(`*  ${major.length ? 'Minor NPCs met recently' : 'Other known NPCs'}: ${cut(minor.map((npc) => npc.name).join(', '), 200)}`);
    }
    const place = world.locations.find((loc) => scene && (norm(loc.name) === norm(scene.location) || (loc.nickname && norm(loc.nickname) === norm(scene.location))));
    if (place) lines.push(`*  This place: ${cut([place.layout, place.atmosphere, place.alife].filter(Boolean).join('; '), battle ? 250 : 400)}`);
    if (battle) return lines.length > 1 ? lines.join('\n') : '';
    const places = world.locations.filter((loc) => loc !== place && isMentioned(loc, mentions, mentionsLower)).reverse().slice(0, MAX_MENTIONED_PLACES);
    for (const loc of places) {
        const where = loc.region ? ` (${loc.region})` : '';
        lines.push(`*  Mentioned place, ${loc.name}${where}: ${cut([loc.layout, loc.atmosphere, loc.alife].filter(Boolean).join('; ') || 'no notes yet', 300)}`);
    }
    if (world.locations.length) lines.push(`*  Known locations: ${cut(world.locations.slice(-20).map((loc) => loc.name).join(', '), 300)}`);
    if (world.news.length) {
        lines.push(`*  Recent news: ${world.news.slice(-3).map((item) => `[${item.type ?? 'Fact'}] ${item.name}: ${cut(item.event ?? '', 160)}`).join(' | ')}`);
    }
    return lines.length > 1 ? lines.join('\n') : '';
}
