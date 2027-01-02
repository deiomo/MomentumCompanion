// Text sent to the tracker AI, and the short world block the story AI reads.

import { selectReport } from './coverage.js';
import { identityKey, NO_SPACES } from '../engine/text.js';
import { mentionedProfiles } from '../identityReview.js';
import { redactNames } from '../engine/npcIdentity.js';
import { profile, labels, placeProfile } from './profiles.js';
import { labelIndex, shortName } from './core.js';
import { isMentioned, placeLinks } from './references.js';
import { MASTER_CONFIG, onMasterConfigChange } from '../masterConfig.js';
export { isMentioned } from './references.js';

function mentionedNpcs(list, text, lookup) {
    return mentionedProfiles(list, text, {
        labels: entry => [...labels(entry), entry.nickname], lookup, shortName, unspaced: NO_SPACES,
    });
}

const cut = (text, max) => {
    const value = String(text ?? '');
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

const example = {
    "scene":{"region":"","location":"","date":"Day 1, Monday","time":"6:02 PM","weather":"","npcs":["names present"],"tasks":["objectives"],"ooc":"GM intentions and notes","zone":"Dangerous","activity":"Exploring","captive":false},
    "alife":{"online":["NPC — location — activity in scene"],"offline":["NPC — location — activity elsewhere"],"goals":["NPC — goal"],"relations":["NPCs — relationship change"],"factions":["activity or conflict"],"developments":["significant change"]},
    "identities":[{"kind":"npcs","from":"Pointman 2","name":"Tomas","status":"confirmed","evidence":"Pointman 2 is Tomas.","public":false,"knownBy":["Mara"]}],
    "transfers":[{"from":"","to":"","fact":"","evidence":""}],
    "npcs":[{"name":"","nickname":"","age":"","race":"","role":"","statusWhere":"","statusFeel":"","connection":"","triggers":"","tone":"","dialogue":"","faction":"","factionStanding":"","correctedBeliefs":[],"disclosedSecrets":[],"lifeState":"","lifeEvidence":"","condition":"","ambition":"","loyalty":"","bonds":[],"memories":[],"knows":[],"wrongBelief":[],"secrets":[],"tier":"minor","colour":"#7E8C54","appearance":"","presence":"","physiology":"","sociology":"","tags":[],"psychology":"","quirk":"","irrationality":"","strengths":"","weaknesses":"","traits":"","alife":"","nemesis":"","backstory":""}],
    "locations":[{"name":"","nickname":"","type":"","scale":"","partOf":"","contains":[],"traffic":"","people":[],"actions":"","objects":"","rules":"","time":"","region":"","owner":"","condition":"","access":"","layout":"","atmosphere":"","alife":"","nemesis":"","backstory":""}],
    "news":[{"name":"","date":"Day 1","type":"Fact","origin":"","involved":"","event":"","effect":"","backstory":""}]
};

export function buildDefaultTrackerInstructions(settings = {}) {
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
    if (fields.npcs) lines.push(`* \`npcs\`, \`locations\`: for new notable entries or changes, give the exact name and only new or changed fields. keep minor profiles brief. record established facts only. keep A-Life plans and Nemesis possibilities separate from confirmed changes.
* npc: age, race/species, role, appearance (visible features, hair, eyes, build, scars, clothing), presence (body language, posture, mannerisms), tags (short lasting personality tags separate from current mood), quirk (distinctive habit or tell), statusWhere (last confirmed whereabouts), statusFeel (current emotion), connection to the main cast, triggers (situation → observed reaction), tone (voice), dialogue (one short exact line spoken by that npc in the newest visible reply, no attribution). never invent examples or copy private facts into voice notes.
* location: include region to distinguish same-named places. type, scale, partOf (direct parent), contains (direct sublocations), access (ways in/out and nearby destinations), traffic (usual occupants), people (associated npcs), actions (activities/services), objects (resources), rules (restrictions/dangers), time (hours, shifts or cycles). respect condition and local time. usual visitors are not necessarily present. keep neighboring places separate.
* use exact names for links. replace people or contains with the full current list only when changed. send "[clear]" for explicitly removed whereabouts, emotion, condition, owner, links, traffic, services, objects, rules, schedule or access. omit guesses and unchanged details.
* use identities for npc or location reveals. include the exact earlier label with any number, proposed name, status (confirmed, suspected, claimed, false, unknown), public (true only for public reveals), knownBy (exact witness names), and evidence (one exact quote from the newest story reply containing both labels separately and directly stating they refer to the same person or place). never infer identity from proximity, a nickname, or a shared role. keep the old name in profiles and scene until confirmed. a claim by an unreliable speaker alone is claimed.
* update personal bonds ("other person — trust or grievance"), memories (including being spared, betrayed or defeated), ambition, loyalty, condition, knows, wrongBelief and secrets only when changed. send short additions to npc note lists. keep each person's knowledge separate. lifeState is alive, missing or deceased. defeat, unconsciousness or absence alone do not mean death. a return from death requires lifeEvidence quoting the named character and explanation in the newest story.
* use one bond per person ("Mara — trusts her judgment but fears her temper"). update trust, affection, fear, respect, resentment and loyalty only as the story establishes them. keep personal bonds separate from faction membership and factionStanding. track a location's current owner, condition and access after destruction, repairs, abandonment or takeover.
* use correctedBeliefs to remove exact old wrongBelief entries. put newly learned truths in knows. use disclosedSecrets only for exact secrets made public. for private information sharing, transfers must quote the newest reply with both names and the exact fact already held by the source. never spread knowledge to bystanders.
* a denial, disguise, rumor or hypothetical is never confirmation. lifeEvidence must explicitly describe a successful return to life in the same sentence as the character's name. never declare an active companion dead from a tracker inference.
* when creating or changing an npc tier, use \`major\` for recurring or important characters and \`minor\` for passersby and random foes.`);
    if (fields.news) lines.push(`* \`news\`: add new facts or rumours only, with \`Fact\` or \`Rumour\`.`);
    lines.push('* Return only the requested fields. Use [] for unchanged lists.', '', '**example** :', JSON.stringify(fields));
    return lines.join('\n');
}

function trackerInstructions(settings = {}) {
    const tr = MASTER_CONFIG.prompts?.tracker ?? {};
    const override = typeof tr.systemPromptOverride === 'string' ? tr.systemPromptOverride.trim() : '';
    const extra = typeof tr.extraInstructions === 'string' ? tr.extraInstructions.trim() : '';
    const base = override || buildDefaultTrackerInstructions(settings);
    return extra ? `${base}\n\n${extra}` : base;
}

export let TRACKER_INSTRUCTIONS = trackerInstructions({});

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
    const people = labelIndex(world.npcs);
    const currentPlace = world.scene?.location && placeProfile(world.locations, world.scene.location, world.scene.region);
    const mentioned = mentionedNpcs(world.npcs, recentText, people.lookup);
    const current = [
        ...(companions.length ? ['Current party companions: ' + companions.join(', ')] : []),
        `Scene: ${world.scene ? JSON.stringify(world.scene) : 'none yet'}`,
        `A-Life: ${world.alife ? JSON.stringify(world.alife) : 'none yet'}`,
        ...knownNpcLines(world.npcs.filter(n => !n.archived)),
        ...world.npcs.filter(n => n.lifeState || n.publicName).slice(-24).map(n =>
            [n.name, n.lifeState, n.publicName && 'public label ' + n.publicName].filter(Boolean).join(' · ')),
        ...world.npcs.filter(n => !n.archived && (n.bonds || n.wrongBelief || n.faction || n.statusWhere || n.statusFeel || n.role || n.triggers) && mentioned.has(n))
            .slice(-5).map(n => cut([n.name, n.role, n.statusWhere && 'last known ' + cut(n.statusWhere, 48), n.statusFeel && cut(n.statusFeel, 32),
                n.faction, n.factionStanding, n.bonds?.join(' / '), n.triggers && cut(n.triggers, 60),
                n.wrongBelief && 'mistaken beliefs ' + n.wrongBelief.join(' / ')].filter(Boolean).join(' · '), 320)),
        ...(currentPlace ? ['Current location notes: ' + cut(placeNotes(currentPlace, false, placeLinks(world, currentPlace, people)), 400)] : []),
        knownLine('Known locations', world.locations.slice(-40), (place) => place.name),
        knownLine('Recent news', world.news.slice(-8), (item) => `${item.name} (${item.type ?? 'Fact'})`),
    ].map((line) => `*  ${line}`).join('\n');
    const story = recent.map((entry) => `${entry.name}: ${entry.text}`).join('\n\n');
    return [
        { role: 'system', content: filtered ? trackerInstructions(settings) : TRACKER_INSTRUCTIONS },
        { role: 'user', content: `#### Tracker: current world\n${current}\n\n**story (oldest first)** :\n${story}\n\nreturn the tracker update as JSON only.` },
    ];
}

const STORY_NPC_BUDGET = 1200;
const STORY_PLACE_BUDGET = 1100;
const STORY_MENTIONED_PLACE_BUDGET = 700;

/**
 * Renders a profile as clean sectioned Markdown, allocating budget in priority order
 * and then restoring display order so high-value fields (like atmosphere, layout,
 * voice and triggers) are never starved by long secondary notes.
 */
function renderSectionedMarkdown(header, sections, priority, budget) {
    const available = new Map(sections.map(([key, label, value, max]) => [key, { label, value, max }]));
    const order = [...new Set([...priority, ...sections.map(([key]) => key)])];
    const included = new Map();
    let remaining = budget - header.length;
    for (const key of order) {
        const item = available.get(key);
        if (!item?.value) continue;
        const prefix = `- **${item.label}:** `;
        const room = remaining - prefix.length - 1;
        if (room < 16) continue;
        const text = cut(item.value, Math.min(room, item.max));
        const line = prefix + text;
        included.set(key, line);
        remaining -= line.length + 1;
    }
    const body = sections.map(([key]) => included.get(key)).filter(Boolean);
    return body.length ? [header, ...body].join('\n') : `${header}\n- no notes yet`;
}

const NPC_PRIORITY = ['identity', 'status', 'voice', 'tags', 'personality', 'appearance', 'relationships', 'knowledge', 'combat'];
const PLACE_PRIORITY = ['condition', 'atmosphere', 'access', 'rules', 'occupants', 'identity', 'alife'];

function formatNpcMarkdown(npc, present, label, budget = STORY_NPC_BUDGET) {
    const sample = present && npc.dialogue &&
        !npc.secrets?.some(fact => identityKey(npc.dialogue).includes(identityKey(fact)));
    const sections = [
        ['identity', 'Identity', [npc.role, npc.race, npc.age && 'age ' + npc.age].filter(Boolean).join(', '), 140],
        ['status', 'Status', [
            npc.lifeState,
            npc.condition && cut(npc.condition, 100),
            !present && npc.statusWhere && 'last known: ' + cut(npc.statusWhere, 80),
            present && npc.statusFeel && 'mood: ' + cut(npc.statusFeel, 60),
        ].filter(Boolean).join('; '), 220],
        ['appearance', 'Appearance & presence', [
            npc.appearance && 'appearance: ' + cut(npc.appearance, 160),
            npc.presence && 'presence: ' + cut(npc.presence, 140),
            !npc.appearance && npc.physiology && cut(npc.physiology, 120),
        ].filter(Boolean).join('; '), 280],
        ['tags', 'Personality tags', npc.tags?.length ? npc.tags.join(', ') : '', 160],
        ['personality', 'Personality & behavior', [
            npc.psychology,
            npc.traits,
            npc.quirk && 'quirk: ' + npc.quirk,
            present && npc.triggers && 'triggers: ' + npc.triggers,
            npc.ambition && 'aim: ' + npc.ambition,
        ].filter(Boolean).join('; '), 300],
        ['voice', 'Voice & dialogue', present ? [
            npc.tone && 'voice: ' + cut(npc.tone, 80),
            sample && 'past speech: “' + cut(npc.dialogue, 120) + '”',
        ].filter(Boolean).join('; ') : '', 220],
        ['relationships', 'Relationships', [
            npc.connection && 'connection: ' + cut(npc.connection, 90),
            npc.faction && 'faction: ' + npc.faction,
            npc.factionStanding && 'faction standing: ' + npc.factionStanding,
            npc.loyalty && 'loyalty: ' + npc.loyalty,
            npc.bonds?.length && 'relationships: ' + cut(npc.bonds.slice(-3).join(' / '), 200),
        ].filter(Boolean).join('; '), 300],
        ['knowledge', 'Knowledge & memories', [
            npc.memories?.length && 'remembers: ' + cut(npc.memories.slice(-3).join(' / '), 180),
            present && npc.knows?.length && 'knows: ' + cut(npc.knows.slice(-3).join(' / '), 180),
            present && npc.wrongBelief?.length && 'mistakenly believes: ' + cut(npc.wrongBelief.slice(-3).join(' / '), 180),
        ].filter(Boolean).join('; '), 280],
        ['combat', 'Strengths & weaknesses', [
            npc.strengths && 'strengths: ' + npc.strengths,
            npc.weaknesses && 'weaknesses: ' + npc.weaknesses,
            npc.nemesis && 'nemesis: ' + npc.nemesis,
        ].filter(Boolean).join('; '), 220],
    ];
    return renderSectionedMarkdown(`### ${label}`, sections, NPC_PRIORITY, budget);
}

function npcSummary(npc, present, battle) {
    const publicLabel = npc.publicName || npc.name;
    const aliases = npc.aliases?.filter(label => label !== publicLabel && !Object.hasOwn(npc.hidden ?? {}, label));
    const displayLabel = npcLabel({ ...npc, name: publicLabel, aliases });
    if (!battle && npc.major !== false) return formatNpcMarkdown(npc, present, displayLabel);
    const context = [
        npc.lifeState, cut(npc.condition, 80), !present && npc.statusWhere && 'last known: ' + cut(npc.statusWhere, 64),
        present && npc.statusFeel && 'mood: ' + cut(npc.statusFeel, 45),
        present && npc.triggers && 'reaction: ' + cut(npc.triggers, 90),
        npc.connection && 'connection: ' + cut(npc.connection, 70), npc.faction && 'faction: ' + npc.faction,
        npc.factionStanding && 'faction standing: ' + npc.factionStanding, npc.ambition && 'aim: ' + npc.ambition, npc.loyalty && 'loyalty: ' + npc.loyalty,
        ...[['bonds', 'relationships'], ['memories', 'remembers'], ['knows', 'knows'], ['wrongBelief', 'mistakenly believes']]
            .filter(([key]) => present || !['knows', 'wrongBelief'].includes(key))
            .map(([key, label]) => npc[key]?.length && label + ': ' + cut(npc[key].slice(-2).join(' / '), 130)),
    ].filter(Boolean);
    const notes = context.length ? ' | ' + cut(context.join('; '), 550) : '';
    const name = `*  ${displayLabel}`;
    const identity = [npc.role, npc.race, npc.age && 'age ' + npc.age].filter(Boolean).join(', ');
    // A minor NPC gets one short note: who they are at a glance.
    if (npc.major === false) return `${name} (minor): ${cut(identity || npc.appearance || npc.presence || npc.tags?.join(', ') || npc.traits || npc.quirk || npc.psychology || npc.physiology || 'no notes yet', 120)}${notes}`;
    const sample = present && !battle && npc.dialogue &&
        !npc.secrets?.some(fact => identityKey(npc.dialogue).includes(identityKey(fact)));
    const personality = [npc.tags?.join(', '), npc.psychology, npc.traits];
    const combat = [npc.strengths && 'strengths: ' + npc.strengths, npc.weaknesses && 'weaknesses: ' + npc.weaknesses,
        npc.nemesis && 'nemesis: ' + npc.nemesis];
    const parts = [cut(identity, 65), npc.appearance && 'appearance: ' + cut(npc.appearance, 90), present && npc.tone && 'voice: ' + cut(npc.tone, 55),
        sample && 'past speech: “' + cut(npc.dialogue, 85) + '”',
        ...(battle ? [...combat, ...personality] : [...personality, ...combat])]
        .filter(Boolean).join('; ');
    return `${name}: ${cut(parts || npc.appearance || npc.physiology || 'no notes yet', 320)}${notes}`;
}

/** Majors first (up to `majors`), then minors (up to `minors`), each group in list order. */
function byTier(list, majors, minors) {
    return [...list.filter((npc) => npc.major !== false).slice(0, majors), ...list.filter((npc) => npc.major === false).slice(0, minors)];
}

let MAX_MENTIONED_NPCS = 4;
let MAX_MENTIONED_PLACES = 2;
let MAX_KNOWN_MAJORS = 50;
let MAX_RECENT_MINORS = 10;

function syncTrackerPromptFromMasterConfig(cfg = MASTER_CONFIG) {
    const tr = cfg?.prompts?.tracker ?? {};
    if (Number.isFinite(tr.maxMentionedNpcs)) MAX_MENTIONED_NPCS = Math.max(0, Math.trunc(tr.maxMentionedNpcs));
    if (Number.isFinite(tr.maxMentionedPlaces)) MAX_MENTIONED_PLACES = Math.max(0, Math.trunc(tr.maxMentionedPlaces));
    if (Number.isFinite(tr.maxKnownMajors)) MAX_KNOWN_MAJORS = Math.max(0, Math.trunc(tr.maxKnownMajors));
    if (Number.isFinite(tr.maxRecentMinors)) MAX_RECENT_MINORS = Math.max(0, Math.trunc(tr.maxRecentMinors));
    TRACKER_INSTRUCTIONS = trackerInstructions({});
}
syncTrackerPromptFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncTrackerPromptFromMasterConfig);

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
            replacements.push({ from: secret, to: label });
            const here = knownBy.map(n => profile(world.npcs, n) ?? { name: n })
                .filter(n => witnessesHere.has(identityKey(n.name))).map(n => n.publicName || n.name);
            if (here.length) witnesses.push(label + ' is ' + secret + ' (known here only by ' + here.join(', ') + ')');
        }
    }
    // Also redact names repeated in news, relationships and A-Life text.
    text = redactNames(text, replacements);
    if (witnesses.length) text += '\nPrivate identities. Keep public labels for actions. ' + witnesses.join(' | ');
    if (world.npcs.some(n => n.lifeState || n.bonds || n.memories || n.knows || n.wrongBelief)) {
        text += '\nFor TALK/ACT, recruitment and rival encounters, respect individual loyalties, memories, knowledge and mistaken beliefs. Missing people need a return scene. Deceased people cannot act again without an established explanation.';
    }
    return text;
}

function placeNotes(place, battle, links) {
    const detail = (label, value, limit = 48) => value?.length && label + ': ' + cut(value, limit);
    const tactical = [detail('access', place.access, 60), detail('hazards/rules', place.rules, 60),
        detail('objects', place.objects, 60), detail('schedule', place.time)];
    const names = key => links[key].map(row => row.label).join(', ');
    const ordinary = battle ? [] : [detail('services', place.actions),
        detail('part of', names('partOf')), detail('contains', names('contains')),
        detail('usual traffic', place.traffic), detail('associated', names('people')),
        place.type, place.scale];
    return [cut(place.condition, 55), !battle && detail('owner', place.owner), ...tactical,
        ...(battle ? [place.layout, place.atmosphere] : [...ordinary, place.layout, place.atmosphere, place.alife])]
        .filter(Boolean).join('; ');
}

function formatPlaceMarkdown(place, links, heading, budget) {
    const names = key => (links?.[key] ?? []).map(row => row.label).join(', ');
    const where = place.region ? ` (${place.region})` : '';
    const title = `### ${heading}: ${place.publicName || place.name}${where}`;
    const sections = [
        ['identity', 'Identity', [
            place.type,
            place.scale,
            names('partOf') && 'part of: ' + names('partOf'),
            names('contains') && 'contains: ' + names('contains'),
        ].filter(Boolean).join('; '), 180],
        ['atmosphere', 'Atmosphere & layout', [
            place.atmosphere && 'atmosphere: ' + place.atmosphere,
            place.layout && 'layout: ' + place.layout,
        ].filter(Boolean).join('; '), 340],
        ['access', 'Access & schedule', [
            place.access && 'access: ' + place.access,
            place.time && 'schedule: ' + place.time,
        ].filter(Boolean).join('; '), 220],
        ['rules', 'Rules & objects', [
            place.rules && 'hazards/rules: ' + place.rules,
            place.objects && 'objects: ' + place.objects,
        ].filter(Boolean).join('; '), 220],
        ['occupants', 'Occupants & services', [
            place.traffic && 'usual traffic: ' + place.traffic,
            names('people') && 'associated: ' + names('people'),
            place.actions && 'services: ' + place.actions,
        ].filter(Boolean).join('; '), 220],
        ['condition', 'Condition & ownership', [
            place.condition,
            place.owner && 'owner: ' + place.owner,
        ].filter(Boolean).join('; '), 160],
        ['alife', 'A-Life', place.alife || '', 160],
    ];
    return renderSectionedMarkdown(title, sections, PLACE_PRIORITY, budget);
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
    const people = labelIndex(world.npcs);
    const { lookup } = people;
    const present = new Set((scene?.npcs ?? []).map(label => lookup(label)).filter(Boolean));
    const here = world.npcs.filter(npc => present.has(npc));
    if (here.some(n => n.triggers || n.tone || n.dialogue)) {
        lines.push('For TALK/ACT, surrender and recruitment, use observed reactions as context. Keep each voice distinct. Past speech is a style example only.');
    }
    if (here.length) lines.push('**NPCs present** :', ...byTier(here, battle ? 4 : 6, battle ? 2 : 4).map(n => npcSummary(n, true, battle)));
    // Newest first, so a recently met NPC wins over an old one with the same first name.
    const mentioned = mentionedNpcs(world.npcs, mentions, lookup);
    const named = byTier(world.npcs.filter((npc) => !here.includes(npc) && mentioned.has(npc)).reverse(), battle ? 2 : MAX_MENTIONED_NPCS, battle ? 1 : 2);
    if (named.length) lines.push('**NPCs just mentioned (off scene)** :', ...named.map(n => npcSummary(n, false, battle)));
    const others = world.npcs.filter((npc) => !npc.archived && !here.includes(npc) && !named.includes(npc));
    if (others.length && !battle) {
        // Every major NPC stays in view however long ago they appeared; minor ones only while recent.
        const major = others.filter((npc) => npc.major !== false);
        const minor = others.filter((npc) => npc.major === false).slice(-MAX_RECENT_MINORS);
        if (major.length) lines.push(`*  Other known NPCs: ${cut(major.slice(-MAX_KNOWN_MAJORS).map((npc) => npc.lifeState ? npc.name + ' (' + npc.lifeState + ')' : npc.name).join(', '), 600)}`);
        if (minor.length) lines.push(`*  ${major.length ? 'Minor NPCs met recently' : 'Other known NPCs'}: ${cut(minor.map((npc) => npc.name).join(', '), 200)}`);
    }
    const locations = labelIndex(world.locations);
    const place = scene?.location && placeProfile(world.locations, scene.location, scene.region);
    if (place) {
        lines.push(battle
            ? `*  This place: ${cut(placeNotes(place, true, false), 250)}`
            : formatPlaceMarkdown(place, placeLinks(world, place, people, locations), 'This place', STORY_PLACE_BUDGET));
    }
    if (place && (place.traffic || place.people || place.time || place.objects || place.actions || place.rules)) {
        lines.push('Check time and scene evidence for attendance, services, routes and hazards. Only currently usable objects qualify for RPG_ENV. No automatic rewards or effects.');
    }
    if (battle) return lines.length > 1 ? lines.join('\n') : '';
    const places = world.locations.filter((loc) => loc !== place && isMentioned(loc, mentions, mentionsLower, locations.lookup)).reverse().slice(0, MAX_MENTIONED_PLACES);
    for (const loc of places) {
        lines.push(formatPlaceMarkdown(loc, placeLinks(world, loc, people, locations), 'Mentioned place', STORY_MENTIONED_PLACE_BUDGET));
    }
    if (world.locations.length) lines.push(`*  Known locations: ${cut(world.locations.slice(-20).map((loc) => loc.name).join(', '), 300)}`);
    if (world.news.length) {
        lines.push(`*  Recent news: ${world.news.slice(-3).map((item) => `[${item.type ?? 'Fact'}] ${item.name}: ${cut(item.event ?? '', 160)}`).join(' | ')}`);
    }
    return lines.length > 1 ? lines.join('\n') : '';
}
