export function checkSetup({ settings, mainApi, presetName = '', prompts = [], profiles = [], chat = null }) {
    // Imported presets can hold odd prompts (no name, a number for a name): read them as text.
    prompts = (Array.isArray(prompts) ? prompts : [])
        .filter((p) => p && typeof p === 'object')
        .map((p) => ({
            ...p,
            identifier: String(p.identifier ?? ''),
            name: typeof p.name === 'string' || typeof p.name === 'number' ? String(p.name) : '',
            content: typeof p.content === 'string' ? p.content : '',
        }));
    profiles = Array.isArray(profiles) ? profiles.filter((p) => p && typeof p === 'object') : [];
    presetName = typeof presetName === 'string' ? presetName : '';
    mainApi = typeof mainApi === 'string' ? mainApi : '';
    const out = [];
    const ok = (text) => out.push({ level: 'ok', text });
    const warn = (text, fixes = []) => out.push({ level: 'warn', text, ...(fixes.length ? { fixes } : {}) });

    if (!settings?.enabled) {
        warn('Momentum Companion is turned off ("Enable Momentum Companion" at the top of its settings).', [
            { label: 'Turn it on', setting: 'enabled', value: true },
        ]);
        return out;
    }

    if (mainApi && mainApi !== 'openai') {
        warn(
            `The Momentum presets are Chat Completion presets, but the API is set to "${mainApi}". Pick Chat Completion in API Connections.`,
        );
    } else {
        ok('API: Chat Completion.');
    }

    const worldOn = settings.world?.enabled;
    if (!prompts.some((p) => p.identifier === 'momentum-bridge' && p.enabled))
        warn('Select Momentum RPG in Chat Completion and enable Momentum Companion · continuity.');
    else ok('Momentum RPG preset active.');
    // These families offer alternatives. Voice and story mood can be layered.
    const active = new Map(prompts.filter((p) => p.enabled).map((p) => [p.identifier, p.name]));
    for (const keys of [
        ['lens-first', 'lens-second', 'lens-third'],
        ['lens-past', 'lens-present'],
        ['brief', 'pace', 'long'],
        ['responsive', 'active', 'driving'],
        ['beat', 'montage'],
        ['plain', 'precise'],
        ['quick', 'flow'],
        ['literal', 'image'],
        ['talk', 'reticent'],
        ['slowtrust', 'open'],
        ['action', 'cinematic'],
        ['voice-intimate', 'voice-outward'],
    ]) {
        const ids = keys.map((k) => 'momentum-' + k).filter((id) => active.has(id));
        if (ids.length > 1)
            warn('Choose one writing option in Prompt Manager. Currently enabled — ' + ids.map((id) => active.get(id)).join(', '));
    }
    if (!settings.engine?.enabled)
        warn('Enable the combat engine.', [{ label: 'Enable engine', setting: 'engine.enabled', value: true }]);
    else ok('Combat engine active.');
    // Connection Profiles.
    const byRef = (ref) => profiles.find((p) => p.id === ref) ?? profiles.find((p) => p.name === String(ref ?? '').trim());
    if (worldOn) {
        const ref = settings.world?.profile;
        if (!ref) ok("Tracker updates use the chat's current connection.");
        else if (!byRef(ref))
            warn('The tracker connection profile no longer exists. Pick another one under World Trackers.');
        else ok(`Tracker updates use the "${byRef(ref).name}" profile.`);
    }
    const ms = settings.modelSwitcher;
    if (ms?.enabled) {
        if (!profiles.length) {
            warn(
                'The model switcher is on, but there are no Connection Profiles. Make a Story and a Combat profile in API Connections, or turn the switcher off.',
                [{ label: 'Turn the switcher off', setting: 'modelSwitcher.enabled', value: false }],
            );
        } else {
            const story = byRef(ms.storyProfile || 'Story');
            const combat = byRef(ms.combatProfile || 'Combat');
            if (!story) warn('The model switcher has no Story profile. Pick one under Model Switcher.');
            if (!combat) warn('The model switcher has no Combat profile. Pick one under Model Switcher.');
            if (story && combat) ok(`Model switcher: "${story.name}" for story, "${combat.name}" for combat.`);
        }
    }
    return out;
}
