const labelKey = value => String(value ?? '').normalize('NFC').trim().toLowerCase();
const nameInUse = (world, name) => {
    const target = labelKey(name);
    return (world.npcs ?? []).some(n =>
        [n.name, n.publicName, ...(n.aliases ?? []), ...(n.formerNames ?? [])].some(l => labelKey(l) === target));
};

// Shared by both Codex views. Treat all tracker values as plain text.
export function observationRows(world, save, buttonClass = '') {
    return (world.unresolved ?? []).map(item => {
        const box = document.createElement('fieldset');
        const title = document.createElement('legend');
        title.textContent = item.row.name + ' · Message ' + (item.at + 1);
        box.append(title);
        for (const [field, value] of Object.entries(item.row)) {
            if (field === 'name') continue;
            const line = document.createElement('div');
            line.textContent = field + ' · ' + value;
            box.append(line);
        }
        const help = document.createElement('p');
        help.textContent = 'Newer details take priority. Identity links and life status require separate edits.';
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
            if (item.newer[index].length) {
                const hint = document.createElement('small');
                hint.textContent = ' Keeping current ' + item.newer[index].join(', ');
                box.append(hint);
            }
        }
        if (!nameInUse(world, item.row.name)) add('Create ' + item.row.name, 'create');
        add('Dismiss', 'dismiss');
        return box;
    });
}
