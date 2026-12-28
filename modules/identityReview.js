// Bundled in both companions so either can be installed alone.
export const plain = (s, limit = 400) => typeof s === 'string' ? s.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, limit) : '';
export function namePattern(label, flags = 'iu') {
    const literal = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp('(?<![\\p{L}\\p{M}\\p{N}_])' + literal + '(?![\\p{L}\\p{M}\\p{N}_])', flags);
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
const UNCERTAIN = /\b(?:might be|could be|if|perhaps|possibly|rumou?red|impersonat(?:es|ed|ing)|disguised as|posing as|twins?|lookalike)\b|[?？]/iu;

export function verifiedIdentity(story, evidence, from, to) {
    if (!from || !to || !evidence || DENIAL.test(evidence) || UNCERTAIN.test(evidence)) return false;
    const labels = from.toLowerCase() === to.toLowerCase() ? [from] : [from, to];
    return verifiedPassage(story, evidence, ...labels);
}

const key = name => String(name ?? '').normalize('NFC').trim().toLowerCase();

// A first name is an observation hint, never a permanent alias. In particular,
// a second namesake arriving later must make the next short mention ambiguous.
export function reviewNames(world, rows, at, { shortName, aliases, hash, origin, reserved, links, preparePending }) {
    const accepted = [];
    for (const row of rows) {
        const label = key(row.name);
        if (world.npcs.some(n => key(n.name) === label) || reserved?.has(label)
            || links?.some(link => link.kind === 'npcs' && [link.from, link.to ?? link.name].some(n => key(n) === label))) {
            accepted.push(row);
            continue;
        }
        const owners = world.npcs.filter(n => aliases(n).some(a => key(a) === label));
        if (owners.length === 1) {
            accepted.push(row);
            continue;
        }
        const candidates = owners.length ? owners : world.npcs.filter(n => key(shortName(n.name)) === label);
        // A second namesake can be introduced in the same report, even
        // after the ambiguous observation. Do not depend on row order.
        if (!owners.length && rows.length > 1) {
            const incoming = rows.filter(n => key(shortName(n.name)) === label);
            if (candidates.length || incoming.length > 1) {
                for (const other of incoming) {
                    if (!candidates.some(n => key(n.name) === key(other.name))) candidates.push(other);
                }
            }
        }
        if (!candidates.length) {
            accepted.push(row);
            continue;
        }
        const [match] = candidates;
        const privateName = match.identity?.status === 'confirmed' && !match.identity.public;
        const conflict = ['role', 'race', 'age', 'lifeState', 'fullName'].some(k => row[k] && match[k] && key(row[k]) !== key(match[k]));
        if (candidates.length === 1 && !conflict && !privateName && !match.publicName && !match.hidden
            && !match.apart?.length && !match.lifeReview && match.lifeState !== 'deceased'
            && !row.lifeState && !row.aliases && !row.fullName && !row.previousName
            && !row.secrets && !row.knows && !row.wrongBelief && !row.disclosedSecrets && !row.correctedBeliefs
            && !rows.some(r => key(r.name) === key(match.name))) {
            accepted.push({ ...row, name: match.name });
            continue;
        }
        // Rebuild the inbox from the active timeline. An edit or new tracker
        // report must not inherit a decision for different observations.
        const names = candidates.map(n => n.name);
        const id = [at, origin, hash(JSON.stringify([row, names]))].join('/');
        const inbox = world.unresolved ??= [];
        if (!inbox.some(item => item.id === id)) {
            const pending = { ...row };
            preparePending?.(pending);
            inbox.push({ id, at, row: pending, candidates: names });
        }
    }
    return accepted;
}

// Resolutions are one-time observations. Never teach the matcher that a
// shared first name belongs to the chosen person on every future turn.
export function resolveObservation(world, decision, apply) {
    const item = world.unresolved?.find(r => r.id === decision.observation);
    if (!item || !['assign', 'create', 'dismiss'].includes(decision.choice)) return false;
    if (decision.choice !== 'dismiss') {
        const target = world.npcs.find(n => n.id === decision.target);
        const create = decision.choice === 'create';
        if (create ? world.npcs.some(n => key(n.name) === key(item.row.name))
            : !target || !item.candidates.includes(target.name) || key(target.name) !== key(decision.name)) return false;
        const { aliases, fullName, previousName, lifeState, lifeEvidence, nickname, ...data } = item.row;
        apply({ ...data, name: create ? item.row.name : target.name }, create);
    }
    world.unresolved = world.unresolved.filter(r => r !== item);
    return true;
}
