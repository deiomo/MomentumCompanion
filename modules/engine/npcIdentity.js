// Only explicit identity links are authoritative. A shared role, first name,
// or appearance in the same scene is insufficient to merge two actors.
import { identityKey, nameKey, NO_SPACES } from './text.js';

export const PC_ALIASES = new Set(['you', 'pc', 'player', 'user', 'me', '{{user}}']);
export const PLACEHOLDER_NAMES = new Set([
    'none',
    'null',
    'undefined',
    'nan',
    'true',
    'false',
    'n/a',
    'na',
    'nothing',
    'empty',
    '__proto__',
    'constructor',
    'prototype',
]);
export const RESERVED_COMBAT_NAMES = new Set([
    ...PC_ALIASES,
    ...PLACEHOLDER_NAMES,
    '*',
    'all',
    'all enemies',
    'all foes',
    'party',
    'all allies',
    'whole party',
]);

function validName(raw) {
    if (typeof raw !== 'string' || /[<>\r\n|]/.test(raw)) return '';
    const name = raw.trim().replace(/\s+/g, ' ');
    if (name.length > 40 || !nameKey(name) || /^-?\d+(?:\.\d+)?$/.test(name)) return '';
    if (RESERVED_COMBAT_NAMES.has(identityKey(name)) || /^(?:unknown|unnamed|blank)$/i.test(name)) return '';
    return name;
}

export function nameChange(source, destination) {
    const from = validName(source);
    const to = validName(destination);
    return from && to && identityKey(from) !== identityKey(to) ? { from, to } : null;
}

// Older tracker replies sometimes put a numbered role in nickname or aliases.
// Never infer a change from a shared ordinary nickname ("Doc", "Captain").
function previousLabel(npc) {
    if (npc?.previousName) return npc.previousName;
    const labels = [npc?.nickname, ...(Array.isArray(npc?.aliases) ? npc.aliases : [])]
        .filter(n => typeof n === 'string' && /\s+#?\d+$/.test(n));
    return labels.length === 1 && !/\s+#?\d+$/.test(npc?.name) ? labels[0] : '';
}

export function replyNameChanges(tags, npcs) {
    const links = [];
    for (const { name, data } of tags) {
        const link = name === 'RENAME' ? nameChange(data?.from, data?.to)
            : name === 'JOIN' ? nameChange(data?.previousName, data?.name) : null;
        if (link) links.push(link);
    }
    // An explicit story event wins over an asynchronous tracker guess.
    const explicit = new Set(links.flatMap(l => [identityKey(l.from), identityKey(l.to)]));
    if (Array.isArray(npcs)) {
        for (const npc of npcs) {
            const link = nameChange(previousLabel(npc), npc?.name);
            if (link && !explicit.has(identityKey(link.from)) && !explicit.has(identityKey(link.to))) {
                links.push({ ...link, tracker: true });
            }
        }
    }
    if (links.length < 2) return links;
    // Reject contradictory directions, multiple destinations or two recruits
    // claiming the same identity in one update. Identical reports are harmless.
    const unique = new Map(links.map(link => [identityKey(link.from) + '|' + identityKey(link.to), link]));
    const counts = new Map();
    for (const { from, to } of unique.values()) {
        for (const key of [identityKey(from), identityKey(to)]) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...unique.values()].filter(l => counts.get(identityKey(l.from)) === 1 && counts.get(identityKey(l.to)) === 1);
}

// Conservative recovery for older chats with numbered recruits. Require an
// attributed introduction, never an isolated name, pronoun or menu choice.
export function attributedReveals(party, prose) {
    const links = [];
    for (const raw of prose.split(/\r?\n/)) {
        const line = raw.trim().replaceAll('*', '');
        const match = line.match(/^(.{1,36} #?\d+)(?:['’]s (?:real )?name is |(?:\s*:\s*| (?:says|replies|answers)[,:] +)["“]?(?:my (?:real )?name is |(?:my )?name['’]s ))([\p{L}\p{M}'’-]+(?: [\p{L}\p{M}'’-]+){0,2})[.!]?[”"]?$/iu);
        if (!match || !party.some(m => !m.pc && identityKey(m.name) === identityKey(match[1]))) continue;
        if (!match[2].split(' ').every(part => /^[\p{Lu}\p{Lo}]/u.test(part))) continue;
        links.push({ name: 'RENAME', data: { from: match[1], to: match[2] } });
    }
    return replyNameChanges(links);
}

export function canonicalName(state, name) {
    // Private names point back to the public roster label. They never
    // replace it on the HUD or in the combat prompt.
    for (const link of state.npcRenames ?? []) {
        if (link.retired) continue;
        if (link.private) {
            if (identityKey(link.to) === identityKey(name)) name = link.from;
            continue;
        }
        if (identityKey(link.from) === identityKey(name)) name = link.to;
    }
    return name;
}

// Only private identities may use a non-roster label as the source of
// another reveal. An old public alias must never redirect its successor.
export function revealSource(state, name) {
    return state.npcRenames?.some(link => link.private && identityKey(link.to) === identityKey(name))
        ? canonicalName(state, name) : name;
}

export function renameProblem(state, change, { joining = false } = {}) {
    const link = nameChange(change?.from, change?.to);
    if (!link) return 'Use two different NPC names of up to 40 characters.';
    const { from, to } = link;
    const labels = new Set([nameKey(from), nameKey(to)]);
    const involved = name => labels.has(nameKey(name));
    if (involved(state.party[0].name)) return 'The player cannot be renamed or merged with an NPC.';
    // Only an explicit Codex merge may absorb a profile into a live companion.
    // Story events, tracker guesses and ordinary renames never get this permission.
    const members = state.party.filter(m => involved(m.name));
    const intoCompanion = change.op === 'rename' && change.merge === true &&
        members.length === 1 && identityKey(members[0].name) === identityKey(to);
    if (!intoCompanion && members.some(m => identityKey(m.name) !== identityKey(from))) {
        return 'That name belongs to another party member.';
    }
    if (change.merge && members.length && (deceased(state, from) || deceased(state, to))) {
        return 'Resolve the conflicting death record in Edit profile before merging with a companion.';
    }
    if (state.combat?.enemies.some(e => !e.defected && involved(e.name) &&
        !(joining && e.state === 'active' && identityKey(e.name) === identityKey(from)))) {
        return 'Finish the encounter or recruit the enemy before renaming them.';
    }
    if (change.op !== 'rename' && state.npcRenames?.some(r => !r.private && identityKey(r.to) === identityKey(to))) {
        return 'That name was already revealed for a different NPC. Review the merge in the Codex.';
    }
    const alreadyLinked = change.merge && change.op === 'rename' &&
        identityKey(canonicalName(state, from)) === identityKey(to);
    if ((!alreadyLinked && canonicalName(state, from) !== from) || (canonicalName(state, to) !== to &&
        identityKey(canonicalName(state, to)) !== identityKey(from))) {
        return 'A former name is already linked. Use the current name.';
    }
    return '';
}

// Change only references to the actor. Equipment names, history text, attack
// names, seeds and rolled damage must remain untouched.
export function renameInCombat(state, from, to) {
    const c = state.combat;
    if (!c) return;
    const replace = value => value === from ? to : value;
    c.acted = c.acted.map(replace);
    c.fresh = c.fresh.map(key => key.startsWith(from + '|') ? to + key.slice(from.length) : key);
    for (const table of [c.moved, c.movedSpot, c.lastTargets, c.fightStreaks]) {
        if (!table || !Object.hasOwn(table, from)) continue;
        table[to] = table[from];
        delete table[from];
    }
    for (const foe of c.enemies) {
        if (foe.defected) foe.name = replace(foe.name);
        if (foe.engagedWith === from) foe.engagedWith = to;
    }
    for (const attack of c.attacks) for (const hit of attack.hits) hit.name = replace(hit.name);
    for (const row of c.defenses) row.name = replace(row.name);
    for (const p of [c.pending, c.defenseItem]) {
        if (!p) continue;
        if (p.actor === from) p.actor = to;
        if (p.target === from) p.target = to;
        if (Array.isArray(p.team)) p.team = p.team.map(replace);
        for (const pay of p.payments ?? []) pay.name = replace(pay.name);
    }
}

// The same validation runs in combat replay and in tracker-only chats. The
// model interprets the scene, but must cite one passage in this actual reply.
export const LIFE_STATES = ['alive', 'missing', 'deceased'];
const statuses = ['confirmed', 'unknown', 'suspected', 'claimed', 'false'];
const plain = (s, limit = 400) => typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
export function namePattern(label, flags = 'iu') {
    const literal = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?<![\\p{L}\\p{M}\\p{N}_])' + literal + '(?![\\p{L}\\p{M}\\p{N}_])', flags);
}

// Redaction errs on the side of privacy in languages without word
// separators. Evidence matching remains strict even for short names.
export function redactName(text, name, label) {
    const pattern = NO_SPACES.test(name)
        ? new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
        : namePattern(name, 'giu');
    return text.replace(pattern, () => label);
}

export function verifiedPassage(text, evidence, ...labels) {
    const quote = plain(evidence);
    if (!quote || !labels.every(n => n && namePattern(n).test(quote))) return false;
    if (labels.length === 2) {
        // "Tomas Vale" alone is not two separate references to Tomas and Tomas Vale.
        const [long, short] = [...labels].sort((a, b) => b.length - a.length);
        if (!namePattern(short).test(quote.replace(namePattern(long, 'giu'), ' '))) return false;
    }
    // Check the boundaries in the reply too. A truncated quote ending just
    // before the "ina" in Tomasina must never validate Tomas.
    const story = plain(text, Infinity);
    let offset = story.indexOf(quote);
    while (offset !== -1) {
        const end = offset + quote.length;
        const split = /[\p{L}\p{M}\p{N}_]$/u;
        const starts = /^[\p{L}\p{M}\p{N}_]/u;
        if (!(split.test(story.slice(0, offset)) && starts.test(quote)) &&
            !(split.test(quote) && starts.test(story.slice(end)))) return true;
        offset = story.indexOf(quote, offset + 1);
    }
    return false;
}

// A quote can contain both labels while explicitly denying the link.
// This is a veto for obvious contradictions, not a classifier of intent.
const DENIAL = /\b(?:not|never|isn['’]t|wasn['’]t|aren['’]t|is\s+no|unrelated|different\s+(?:person|people)|den(?:y|ies|ied)|impostor|pretend(?:s|ed|ing)?|no\s+es|n['’]est\s+pas|ist\s+nicht)\b|ではない|じゃない|不是|并非/iu;
const FAILED = /\b(?:not|couldn['’]t|didn['’]t|failed|attempt(?:ed|s)?|try|tried|hopes?|wish(?:es)?|might|may|would|could|if|will|unable|refused|rumou?red|unsuccessful(?:ly)?|wasn['’]t)\b|[?？]/iu;
const RETURN_PATIENT = /\b(?:revived|resurrected|reanimated|revives|resurrects|reanimates|resucitó|ressuscit[eé])\s+@|\b(?:brought|restored|brings)\s+@\s+(?:back\s+)?(?:to\s+life|from\s+the\s+dead)/iu;
const RETURN_SUBJECT = /@\s+(?:(?:(?:is|was|has been|had been|got)\s+(?:successfully\s+)?(?:revived|resurrected|reanimated))|(?:(?:is|was|came|returned|has returned|was brought|was restored)\s+(?:back\s+)?(?:to life|from the dead|alive (?:again|after all)))|survived|faked (?:his|her|their|the) death|never died|revivió|wurde wiederbelebt)\b|@['’]s death was (?:faked|a mistake)\b/iu;

export function supportedReturn(prose, quote, name) {
    if (!prose || !verifiedPassage(prose(), quote, name)) return false;
    // Bind the return to the named person. Visiting a grave or seeing
    // someone else's resurrection does not establish this actor's return.
    return plain(quote).split(/(?<=[.!?。！？])\s*/u).some(sentence => {
        if (FAILED.test(sentence)) return false;
        const marked = sentence.replaceAll('@', ' ').replace(namePattern(name, 'giu'), '@');
        return RETURN_PATIENT.test(marked) || RETURN_SUBJECT.test(marked);
    });
}

export function cleanIdentity(raw) {
    const link = nameChange(raw?.from, raw?.to ?? raw?.name);
    if (!link || (raw.kind && !['npcs', 'locations'].includes(raw.kind))) return null;
    return {
        ...link, kind: raw.kind || 'npcs', status: statuses.includes(raw.status) ? raw.status : 'unknown',
        public: raw.public === true, evidence: plain(raw.evidence),
        knownBy: Array.isArray(raw.knownBy) ? raw.knownBy.map(validName).filter(Boolean).slice(0, 12) : [],
    };
}

export function identityReports(tags, update, prose, { strictTags = false, strictTracker = false } = {}) {
    const reports = [];
    const add = (raw, legacy, tracker) => {
        const row = cleanIdentity(raw);
        if (!row) return;
        if (legacy) Object.assign(row, { status: 'confirmed', public: true, legacy: true });
        else if (row.status === 'confirmed' && (DENIAL.test(row.evidence) || !verifiedPassage(prose(), row.evidence, row.from, row.to))) {
            row.status = 'suspected';
        }
        if (tracker) row.tracker = true;
        reports.push(row);
    };
    for (const { name, data } of tags) {
        if (!data || !['RENAME', 'JOIN'].includes(name)) continue;
        const from = name === 'JOIN' ? data.previousName : data.from;
        if (!from) continue;
        const legacy = !strictTags && data.status == null && data.evidence == null && data.public == null && !data.knownBy;
        add({ ...data, from, kind: 'npcs', status: data.status ?? 'confirmed' }, legacy, false);
    }
    if (Array.isArray(update?.identities)) {
        for (const report of update.identities.slice(0, 32)) add(report, false, true);
    }
    if (Array.isArray(update?.npcs)) {
        for (const npc of update.npcs) {
            const from = previousLabel(npc);
            if (!from || reports.some(r => r.kind === 'npcs' && identityKey(r.from) === identityKey(from))) continue;
            add({ from, to: npc.name, status: 'suspected' }, !strictTracker && !update.identities, true);
        }
    }
    const unique = new Map();
    for (const r of reports) {
        const key = [r.kind, identityKey(r.from), identityKey(r.to)].join('|');
        const prev = unique.get(key);
        if (!prev) unique.set(key, r);
        else {
            // Duplicate channels must agree before a name becomes public.
            const best = r.status === 'confirmed' ? r : prev;
            unique.set(key, { ...best, public: prev.public && r.public,
                knownBy: [...new Set([...prev.knownBy, ...r.knownBy])].slice(0, 12),
                status: prev.status === r.status ? best.status : 'suspected' });
        }
    }
    const counts = new Map();
    const keys = r => [r.from, r.to].map(n => r.kind + '|' + identityKey(n));
    for (const r of unique.values()) {
        if (r.status !== 'confirmed') continue;
        for (const key of keys(r)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...unique.values()].map(r => r.status === 'confirmed' && keys(r).some(k => counts.get(k) > 1)
        ? { ...r, status: 'suspected', conflict: true } : r);
}

export function separated(pairs, a, b) {
    const matches = n => identityKey(n) === identityKey(a) || identityKey(n) === identityKey(b);
    return pairs?.some(pair => identityKey(pair.from) !== identityKey(pair.to) && matches(pair.from) && matches(pair.to));
}

export function deceased(state, name) {
    const key = identityKey(canonicalName(state, name));
    return state.npcLife?.some(row => identityKey(row.name) === key && row.lifeState === 'deceased');
}

export function setLife(state, row, prose = null) {
    const name = canonicalName(state, validName(row?.name));
    if (!name || identityKey(name) === identityKey(state.party[0].name)) return;
    const old = state.npcLife?.find(n => identityKey(n.name) === identityKey(name));
    if (prose && (old?.locked || !LIFE_STATES.includes(row.lifeState))) return;
    const lifeState = LIFE_STATES.includes(row.lifeState) ? row.lifeState : '';
    if (lifeState === 'deceased' && state.party.some(m => identityKey(m.name) === identityKey(name))) return;
    if (prose && old?.lifeState === 'deceased' && lifeState !== 'deceased' &&
        (lifeState !== 'alive' || !supportedReturn(prose, row.lifeEvidence, row.evidenceName ?? row.name))) return;
    const next = { name, lifeState, locked: !prose && row.locked === true };
    if (old) Object.assign(old, next);
    else (state.npcLife ??= []).push(next);
}
