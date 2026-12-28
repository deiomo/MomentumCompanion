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
        help.textContent = 'Apply now as a new observation. This can replace current details. Identity links and life status require separate edits.';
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
        for (const name of item.candidates) {
            const target = world.npcs.find(n => n.name === name);
            if (target?.id) add('Assign to ' + name, 'assign', target);
        }
        if (!world.npcs.some(n => n.name === item.row.name)) add('Create ' + item.row.name, 'create');
        add('Dismiss', 'dismiss');
        return box;
    });
}
