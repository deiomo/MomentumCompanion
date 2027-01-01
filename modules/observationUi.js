const labelKey = value => String(value ?? '').normalize('NFC').trim().toLowerCase();
const nameInUse = (world, name) => {
    const target = labelKey(name);
    return (world.npcs ?? []).some(n =>
        [n.name, n.publicName, ...(n.aliases ?? []), ...(n.formerNames ?? [])].some(l => labelKey(l) === target));
};

const OBSERVATION_LABELS = {
    race: 'RACE / SPECIES', role: 'ROLE / OCCUPATION', statusWhere: 'LAST KNOWN WHEREABOUTS',
    statusFeel: 'EMOTIONAL STATE', connection: 'CONNECTION TO MAIN CAST', triggers: 'BEHAVIORAL TRIGGERS',
    tone: 'VOICE & TONE', dialogue: 'EXAMPLE DIALOGUE', factionStanding: 'FACTION STANDING',
    lifeState: 'LIFE STATUS', wrongBelief: 'MISTAKEN BELIEFS', bonds: 'RELATIONSHIPS',
    aliases: 'ALSO KNOWN AS', condition: 'CONDITION', traits: 'TRAITS', faction: 'FACTION',
    age: 'AGE', appearance: 'APPEARANCE', physiology: 'PHYSIOLOGY', psychology: 'PERSONALITY', backstory: 'BACKSTORY',
    memories: 'MEMORIES', knows: 'KNOWN FACTS', secrets: 'SECRETS',
};

const humanLabel = field => OBSERVATION_LABELS[field] ?? String(field).replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase();

const candidateSummary = npc => [npc.role, npc.faction, npc.statusWhere && 'at ' + npc.statusWhere]
    .filter(Boolean).join(' · ');

// Shared by both Codex views. Treat all tracker values as plain text.
export function observationRows(world, save, buttonClass = '') {
    return (world.unresolved ?? []).map(item => {
        const box = document.createElement('fieldset');
        const title = document.createElement('legend');
        title.textContent = item.row.name + ' · Message ' + (item.at + 1);
        box.append(title);
        const candidates = (item.targets ?? []).map(id => world.npcs.find(n => n.id === id)).filter(n => n?.id);
        const intro = document.createElement('p');
        intro.textContent = candidates.length > 1
            ? `Multiple existing NPCs could match “${item.row.name}”. Pick who this note belongs to, create a separate profile, or dismiss:`
            : candidates.length === 1
              ? `This note for “${item.row.name}” might belong to ${candidates[0].name}, or to a different person with a similar name:`
              : `Review who “${item.row.name}” refers to before updating the Codex:`;
        box.append(intro);
        for (const [field, value] of Object.entries(item.row)) {
            if (field === 'name') continue;
            const line = document.createElement('div');
            const text = Array.isArray(value) ? value.join('; ') : String(value);
            line.textContent = humanLabel(field) + ' · ' + text;
            box.append(line);
        }
        const help = document.createElement('p');
        help.textContent = 'Newer profile details stay intact. Identity reveals and life status can be adjusted in Edit profile.';
        box.append(help);
        function add(label, choice, target) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = buttonClass;
            button.textContent = label;
            button.addEventListener('click', async () => {
                box.disabled = true;
                try {
                    await save({ choice, observation: item.id, target: target?.id, name: target?.name ?? item.row.name });
                } catch (error) {
                    help.textContent = error.message;
                } finally {
                    box.disabled = false;
                }
            });
            box.append(button);
        }
        for (const [index, id] of item.targets.entries()) {
            const target = world.npcs.find(n => n.id === id);
            if (!target?.id) continue;
            add('Assign to ' + target.name, 'assign', target);
            const summary = candidateSummary(target);
            const kept = item.newer?.[index]?.length ? 'Keeping newer ' + item.newer[index].map(humanLabel).join(', ') : '';
            const detail = [summary && `(${summary})`, kept].filter(Boolean).join(' · ');
            if (detail) {
                const hint = document.createElement('small');
                hint.textContent = ' ' + detail + ' ';
                box.append(hint);
            }
        }
        if (!nameInUse(world, item.row.name)) add('Create ' + item.row.name, 'create');
        add('Dismiss', 'dismiss');
        return box;
    });
}

