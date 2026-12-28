// The same plan drives the outgoing prompt filter and Setup Check. The
// player's preset toggles are authoritative, even when the engine trims rules.
export function trackingPlan(settings, prompts = []) {
    const { engine = {}, world = {} } = settings;
    const trimming = settings.enabled && engine.enabled && engine.trimRules !== false;
    const background = Boolean(world.enabled);
    const enabled = id => prompts.some(p => p.identifier === 'momentum-sheet-' + id && p.enabled);
    const allowed = !trimming || !background;
    const inline = {
        scene: allowed && enabled('scene') && (!trimming || engine.deltaScene === false),
        alife: allowed && enabled('alife') && (!trimming || world.trackAlife !== false),
        profiles: allowed && enabled('codex') && (!trimming || world.trackProfiles !== false),
        news: allowed && enabled('codex') && (!trimming || world.trackNews !== false),
    };
    return { inline, background, trimming };
}

// Apply switches to newly generated data only. Previously saved history,
// including carried profiles, stays intact when a tracker is paused.
export function selectReport(report, settings, previous = null) {
    const result = { ...report };
    if (settings.trackProfiles === false) {
        result.npcs = previous?.npcs ?? [];
        result.locations = previous?.locations ?? [];
        for (const key of ['identities', 'transfers']) {
            if (previous?.[key]) result[key] = previous[key];
            else delete result[key];
        }
    }
    if (settings.trackAlife === false) result.alife = previous?.alife ?? null;
    if (settings.trackNews === false) {
        result.news = previous?.news ?? [];
        if (settings.trackAlife !== false) {
            const threads = { ...result.alife };
            for (const key of ['factions', 'developments']) {
                if (previous?.alife?.[key]) threads[key] = previous.alife[key];
                else delete threads[key];
            }
            result.alife = Object.keys(threads).length ? threads : null;
        }
    }
    return result;
}
