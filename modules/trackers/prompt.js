// Text sent to the tracker AI, and the short world block the story AI reads.

import { selectReport } from './coverage.js';
import { identityKey, NO_SPACES } from '../engine/text.js';
import { redactName } from '../engine/npcIdentity.js';
import { profile, labels } from './profiles.js';
import { labelIndex, shortName } from './core.js';

const cut = (text, max) => {
    const value = String(text ?? '');
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

const example = {
    "scene":{"region":"","location":"","date":"Day 1, Monday","time":"6:02 PM","weather":"","npcs":["names present"],"tasks":["objectives"],"ooc":"GM intentions and notes","zone":"Dangerous","activity":"Exploring","captive":false},
    "alife":{"online":["NPC — location — activity in scene"],"offline":["NPC — location — activity elsewhere"],"goals":["NPC — goal"],"relations":["NPCs — relationship change"],"factions":["activity or conflict"],"developments":["significant change"]},
    "identities":[{"kind":"npcs","from":"Pointman 2","name":"Tomas","status":"confirmed","evidence":"Pointman 2 is Tomas.","public":false,"knownBy":["Mara"]}],
    "transfers":[{"from":"","to":"","fact":"","evidence":""}],
    "npcs":[{"name":"","nickname":"","faction":"","factionStanding":"","correctedBeliefs":[],"disclosedSecrets":[],"lifeState":"","lifeEvidence":"","condition":"","ambition":"","loyalty":"","bonds":[],"memories":[],"knows":[],"wrongBelief":[],"secrets":[],"tier":"minor","colour":"#7E8C54","physiology":"","sociology":"","psychology":"","irrationality":"","strengths":"","weaknesses":"","traits":"","alife":"","nemesis":"","backstory":""}],
    "locations":[{"name":"","nickname":"","region":"","owner":"","condition":"","access":"","layout":"","atmosphere":"","alife":"","nemesis":"","backstory":""}],
    "news":[{"name":"","date":"Day 1","type":"Fact","origin":"","involved":"","event":"","effect":"","backstory":""}]
};

function trackerInstructions(settings) {
    const fields = selectReport(example, settings);
    if (settings.trackProfiles === false) {
        delete fields.npcs;
        delete fields.locations;
    }
    if (settings.trackAlife === false) delete fields.alife;
    if (settings.trackNews === false) delete fields.news;
    const lines = [`#### Tracker: Momentum world update
track the living world of a text rpg using the setting and tone of the current character card.
update from the newest message with stated or clearly implied facts, exact names, and brief entries; leave unknown fields out.
* treat proposed actions as possibilities until chosen and resolved.
* return ONE JSON object only, from { to }, plain json without markdown or commentary.

**fields**:
* \`scene\`: full current scene. use local dates and specific 12-hour clock times with AM/PM (e.g. \`"6:02 PM"\` or \`"8:15 AM, Morning"\`), advancing minutes and hours realistically as scenes progress. use \`zone\`: \`Safe\` ONLY inside a private home, locked bedroom/inn room, or protected sanctuary; use \`Dangerous\` everywhere else — including grass fields, dirt roads, trails, forests, public streets, shops, transit, and open outdoors EVEN when the mood or weather is sunny, calm, or peaceful (\`Dangerous\` simply means open to random encounters; actively flip \`Safe\` to \`Dangerous\` whenever the party steps outside or onto a road/field). determine \`activity\` (\`Exploring\` | \`Conversation\` | \`Resting\`) by the scene's primary narrative focus: incidental dialogue or banter during travel, investigation, or searching stays \`Exploring\`; use \`Conversation\` when meaningful dialogue, negotiation, interrogation, emotional bonding, or party planning takes priority over physical progression; use \`Resting\` for camp, meals, sleep, or recovery. set \`captive\` to \`true\` while the party is imprisoned, detained, or bound by captors, and \`false\` when free.`];
    if (fields.alife) lines.push(`* \`alife\`: active threads on and off screen (online, offline, goals, relations${settings.trackNews === false ? '' : ', factions, developments'}). when unchanged, use \`null\`; otherwise give full lists of 1–4 short entries each.`);
    if (fields.npcs) lines.push(`* \`npcs\`, \`locations\`: for new notable entries or changes, give the exact name and only new or changed fields. track npc physiology, sociology, psychology, traits, alife, and nemesis; track location layout, atmosphere, alife, and nemesis.
* use identities for npc or location reveals. include the exact earlier label with any number, proposed name, status (confirmed, suspected, claimed, false, unknown), public (true only for public reveals), knownBy (exact witness names), and evidence (one exact quote from the newest story reply containing both labels). never infer identity from proximity, a nickname, or a shared role. keep the old name in profiles and scene until confirmed. a claim by an unreliable speaker alone is claimed.
* update personal bonds ("other person — trust or grievance"), memories (including mercy, betrayal, and prior defeats), ambition, loyalty, condition, knows, wrongBelief and secrets only when changed. send short additions to lists. keep each person's knowledge separate. lifeState is alive, missing or deceased. defeat, unconsciousness or absence alone do not mean death. a return from death requires lifeEvidence quoting the named character and explanation in the newest story.
* use one bond per person ("Mara — trusts her judgment but fears her temper"). update trust, affection, fear, respect, resentment and loyalty only as the story establishes them. keep personal bonds separate from faction membership and factionStanding. track a location's current owner, condition and access after destruction, repairs, abandonment or takeover.
* use correctedBeliefs to remove exact old wrongBelief entries. put newly learned truths in knows. use disclosedSecrets only for exact secrets made public. for private information sharing, transfers must quote the newest reply with both names and the exact fact already held by the source. never spread knowledge to bystanders.
* a denial, disguise, rumor or hypothetical is never confirmation. lifeEvidence must explicitly describe a successful return to life in the same sentence as the character's name. never declare an active companion dead from a tracker inference.
* when creating or changing an npc tier, use \`major\` for recurring or important characters and \`minor\` for passersby and random foes.`);
    if (fields.news) lines.push(`* \`news\`: add new facts or rumours only, with \`Fact\` or \`Rumour\`.`);
    lines.push('* Return only the requested fields. Use [] for unchanged lists.', '', '**example** :', JSON.stringify(fields));
    return lines.join('\n');
}

export const TRACKER_INSTRUCTIONS = trackerInstructions({});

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
export function buildTrackerRequest(world, recent, companions = [], settings = {}) {
    const filtered = settings.trackProfiles === false || settings.trackAlife === false || settings.trackNews === false;
    if (filtered) world = selectReport(world, settings);
    const recentText = recent.map(r => r.text).join(' ');
    const current = [
        ...(companions.length ? ['Current party companions: ' + companions.join(', ')] : []),
        `Scene: ${world.scene ? JSON.stringify(world.scene) : 'none yet'}`,
        `A-Life: ${world.alife ? JSON.stringify(world.alife) : 'none yet'}`,
        ...knownNpcLines(world.npcs.filter(n => !n.archived)),
        ...world.npcs.filter(n => n.lifeState || n.publicName).slice(-24).map(n =>
            [n.name, n.lifeState, n.publicName && 'public label ' + n.publicName].filter(Boolean).join(' · ')),
        ...world.npcs.filter(n => !n.archived && (n.bonds || n.wrongBelief || n.faction) && isMentioned(n, recentText))
            .slice(-5).map(n => cut([n.name, n.faction, n.factionStanding, n.bonds?.join(' / '),
                n.wrongBelief && 'mistaken beliefs ' + n.wrongBelief.join(' / ')].filter(Boolean).join(' · '), 320)),
        knownLine('Known locations', world.locations.slice(-40), (place) => place.name),
        knownLine('Recent news', world.news.slice(-8), (item) => `${item.name} (${item.type ?? 'Fact'})`),
    ].map((line) => `*  ${line}`).join('\n');
    const story = recent.map((entry) => `${entry.name}: ${entry.text}`).join('\n\n');
    return [
        { role: 'system', content: filtered ? trackerInstructions(settings) : TRACKER_INSTRUCTIONS },
        { role: 'user', content: `#### Tracker: current world\n${current}\n\n**story (oldest first)** :\n${story}\n\nreturn the tracker update as JSON only.` },
    ];
}

function npcSummary(npc, present) {
    const context = [
        npc.lifeState, npc.condition, npc.faction && 'faction: ' + npc.faction,
        npc.factionStanding && 'faction standing: ' + npc.factionStanding, npc.ambition && 'aim: ' + npc.ambition, npc.loyalty && 'loyalty: ' + npc.loyalty,
        ...[['bonds', 'relationships'], ['memories', 'remembers'], ['knows', 'knows'], ['wrongBelief', 'mistakenly believes']]
            .filter(([key]) => present || !['knows', 'wrongBelief'].includes(key))
            .map(([key, label]) => npc[key]?.length && label + ': ' + cut(npc[key].slice(-2).join(' / '), 130)),
    ].filter(Boolean);
    const notes = context.length ? ' | ' + cut(context.join('; '), 550) : '';
    const publicLabel = npc.publicName || npc.name;
    const aliases = npc.aliases?.filter(label => label !== publicLabel && !Object.hasOwn(npc.hidden ?? {}, label));
    const name = `*  ${npcLabel({ ...npc, name: publicLabel, aliases })}`;
    // A minor NPC gets one short note: who they are at a glance.
    if (npc.major === false) return `${name} (minor): ${cut(npc.traits || npc.psychology || npc.physiology || 'no notes yet', 120)}${notes}`;
    const parts = [npc.psychology, npc.traits, npc.strengths && `strengths: ${npc.strengths}`, npc.weaknesses && `weaknesses: ${npc.weaknesses}`, npc.nemesis && `nemesis: ${npc.nemesis}`]
        .filter(Boolean).join('; ');
    return `${name}: ${cut(parts || npc.physiology || 'no notes yet', 320)}${notes}`;
}

/** Majors first (up to `majors`), then minors (up to `minors`), each group in list order. */
function byTier(list, majors, minors) {
    return [...list.filter((npc) => npc.major !== false).slice(0, majors), ...list.filter((npc) => npc.major === false).slice(0, minors)];
}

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
export function isMentioned(entry, text, textLower = text ? text.toLowerCase() : '', lookup = null) {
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
    for (const label of [...labels(entry), entry.nickname]) {
        const value = String(label ?? '').trim();
        if (value.length >= 2 && found(value, true) && (!lookup || lookup(value) === entry)) return true;
    }
    const short = shortName(entry.name);
    return Boolean(short) && /^\p{Lu}/u.test(short) && found(short, false) && (!lookup || lookup(short) === entry);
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
export function buildWorldPrompt(world, options = {}) {
    let text = worldBlock(world, options);
    if (!text) return text;
    const present = world.scene?.npcs ?? [];
    const witnessesHere = new Set(present.flatMap(n => {
        const person = profile(world.npcs, n);
        return [identityKey(n), ...(person ? [identityKey(person.name)] : [])];
    }));
    const witnesses = [];
    const replacements = [];
    for (const entry of [...world.npcs, ...world.locations]) {
        for (const [secret, knownBy] of Object.entries(entry.hidden ?? {})) {
            const label = entry.publicName || entry.name;
            replacements.push([secret, label]);
            const here = knownBy.map(n => profile(world.npcs, n) ?? { name: n })
                .filter(n => witnessesHere.has(identityKey(n.name))).map(n => n.publicName || n.name);
            if (here.length) witnesses.push(label + ' is ' + secret + ' (known here only by ' + here.join(', ') + ')');
        }
    }
    // Also redact names repeated in news, relationships and A-Life text.
    for (const [secret, label] of replacements.sort((a,b) => b[0].length - a[0].length)) {
        text = redactName(text, secret, label);
    }
    if (witnesses.length) text += '\nPrivate identities. Keep public labels for actions. ' + witnesses.join(' | ');
    if (world.npcs.some(n => n.lifeState || n.bonds || n.memories || n.knows || n.wrongBelief)) {
        text += '\nFor TALK/ACT, recruitment and rival encounters, respect individual loyalties, memories, knowledge and mistaken beliefs. Missing people need a return scene. Deceased people cannot act again without an established explanation.';
    }
    return text;
}

function placeNotes(place) {
    return [place.condition, place.owner && 'owner: ' + place.owner, place.access && 'access: ' + place.access,
        place.layout, place.atmosphere, place.alife].filter(Boolean).join('; ');
}

function worldBlock(world, { mentions = '', battle = false } = {}) {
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
    const { lookup } = labelIndex(world.npcs);
    const present = new Set((scene?.npcs ?? []).map(label => lookup(label)).filter(Boolean));
    const here = world.npcs.filter(npc => present.has(npc));
    if (here.length) lines.push('**NPCs present** :', ...byTier(here, battle ? 4 : 6, battle ? 2 : 4).map(n => npcSummary(n, true)));
    // Newest first, so a recently met NPC wins over an old one with the same first name.
    const named = byTier(world.npcs.filter((npc) => !here.includes(npc) && isMentioned(npc, mentions, mentionsLower, lookup)).reverse(), battle ? 2 : MAX_MENTIONED_NPCS, battle ? 1 : 2);
    if (named.length) lines.push('**NPCs just mentioned (off scene)** :', ...named.map(n => npcSummary(n, false)));
    const others = world.npcs.filter((npc) => !npc.archived && !here.includes(npc) && !named.includes(npc));
    if (others.length && !battle) {
        // Every major NPC stays in view however long ago they appeared; minor ones only while recent.
        const major = others.filter((npc) => npc.major !== false);
        const minor = others.filter((npc) => npc.major === false).slice(-MAX_RECENT_MINORS);
        if (major.length) lines.push(`*  Other known NPCs: ${cut(major.slice(-MAX_KNOWN_MAJORS).map((npc) => npc.lifeState ? npc.name + ' (' + npc.lifeState + ')' : npc.name).join(', '), 600)}`);
        if (minor.length) lines.push(`*  ${major.length ? 'Minor NPCs met recently' : 'Other known NPCs'}: ${cut(minor.map((npc) => npc.name).join(', '), 200)}`);
    }
    const place = scene?.location && (profile(world.locations, scene.location) ??
        labelIndex(world.locations).lookup(scene.location));
    if (place) lines.push(`*  This place: ${cut(placeNotes(place), battle ? 250 : 400)}`);
    if (battle) return lines.length > 1 ? lines.join('\n') : '';
    const places = world.locations.filter((loc) => loc !== place && isMentioned(loc, mentions, mentionsLower)).reverse().slice(0, MAX_MENTIONED_PLACES);
    for (const loc of places) {
        const where = loc.region ? ` (${loc.region})` : '';
        lines.push(`*  Mentioned place, ${loc.name}${where}: ${cut(placeNotes(loc) || 'no notes yet', 300)}`);
    }
    if (world.locations.length) lines.push(`*  Known locations: ${cut(world.locations.slice(-20).map((loc) => loc.name).join(', '), 300)}`);
    if (world.news.length) {
        lines.push(`*  Recent news: ${world.news.slice(-3).map((item) => `[${item.type ?? 'Fact'}] ${item.name}: ${cut(item.event ?? '', 160)}`).join(' | ')}`);
    }
    return lines.length > 1 ? lines.join('\n') : '';
}
