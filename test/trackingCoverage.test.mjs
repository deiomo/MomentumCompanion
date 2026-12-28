import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPreset, loadSimplePreset } from './loadPreset.mjs';
import { gateText, rulePhases } from '../modules/engine/ruleGate.js';
import { extractPresetPrompts } from '../modules/engine/planPrefill.js';
import { HYBRID_COMBAT_DEFAULTS } from '../modules/engine/interpretation.js';
import { checkSetup } from '../modules/setup/check.js';
import { buildTrackerRequest } from '../modules/trackers/prompt.js';
import { createWorld, parseSheets } from '../modules/trackers/core.js';
import { trackingPlan, selectReport } from '../modules/trackers/coverage.js';

for (const [name, preset] of [['Simple', loadSimplePreset()], ['Unlimited', loadPreset()]]) {
    test(name + ' Hybrid scene deltas and tracker selections are independent', { skip: !preset }, () => {
        const prompts = extractPresetPrompts(preset);
        const settings = { enabled: true, engine: { ...HYBRID_COMBAT_DEFAULTS }, world: { enabled: false } };
        const sheets = prompts.filter(p => p.enabled && p.identifier.startsWith('momentum-sheet-'));
        const render = (state = {}) => {
            const phases = rulePhases(state, '', { sheets: trackingPlan(settings, prompts).inline });
            return sheets.map(p => gateText(p.content, phases)).join('\n').trim();
        };
        const checks = () => checkSetup({ settings, prompts }).map(r => r.text).join('\n');
        const hybrid = parseSheets(render());
        assert.equal(hybrid.scene, null);
        assert.ok(hybrid.alife.offline.length);
        assert.equal(hybrid.npcs.length, 1);
        assert.equal(hybrid.locations.length, 1);
        assert.equal(hybrid.news.length, 1);
        assert.match(checks(), /A-Life.*inline/i);
        assert.equal(render({ combat: { phase: 'defense', enemies: [] } }), '');
        settings.engine.deltaScene = false;
        assert.ok(parseSheets(render()).scene);
        settings.world.trackNews = false;
        const noNews = parseSheets(render());
        assert.ok(noNews.npcs.length && noNews.alife.offline.length);
        assert.equal(noNews.news.length, 0);
        assert.equal(noNews.alife.factions, undefined);
        settings.world.trackProfiles = false;
        settings.world.trackNews = true;
        settings.world.trackAlife = false;
        const newsOnly = parseSheets(render());
        assert.equal(newsOnly.npcs.length, 0);
        assert.equal(newsOnly.news.length, 1);
        assert.equal(newsOnly.alife, null);
        settings.world.enabled = true;
        assert.equal(render(), '');
        assert.match(checks(), /news.*background/i);
        settings.world.frequency = 0;
        assert.match(checks(), /news.*manual/i);
    });
}

test('disabled background sections do not leak into fresh reports or consume context', () => {
    const world = createWorld();
    world.npcs.push({ name: 'Mara' });
    world.news.push({ name: 'Blackout' });
    world.alife = { offline: ['Shopping'], factions: ['March'] };
    const settings = { trackProfiles: false, trackNews: false };
    const [system, request] = buildTrackerRequest(world, [], [], settings);
    assert.doesNotMatch(request.content, /Mara|Blackout|March/);
    assert.match(request.content, /Shopping/);
    assert.doesNotMatch(system.content, /"identities"|"news"|"factions"/);
    const result = selectReport({ ...world, identities: [{}], transfers: [{}] }, settings);
    assert.deepEqual(result.npcs, []);
    assert.deepEqual(result.news, []);
    assert.ok(!result.transfers && !result.identities);
    assert.deepEqual(result.alife, { offline: ['Shopping'] });
    assert.equal(world.npcs.length, 1);
    assert.deepEqual(world.alife.factions, ['March']);
});

for (const [name, preset] of [['Simple', loadSimplePreset()], ['Unlimited', loadPreset()]]) {
    test(name + ' respects all 64 combinations of rule trimming, scene deltas, background updates and tracker switches', { skip: !preset }, () => {
        const prompts = extractPresetPrompts(preset);
        const sheets = prompts.filter(p => p.enabled && p.identifier.startsWith('momentum-sheet-'));
        for (let flags = 0; flags < 64; flags++) {
            const [trimRules, deltaScene, enabled, trackAlife, trackProfiles, trackNews] =
                Array.from({ length: 6 }, (_, i) => Boolean(flags & (1 << i)));
            const world = { enabled, trackAlife, trackProfiles, trackNews };
            const settings = { enabled: true, engine: { enabled: true, trimRules, deltaScene }, world };
            const plan = trackingPlan(settings, prompts);
            const phases = plan.trimming ? rulePhases({}, '', { sheets: plan.inline }) : null;
            const output = parseSheets(sheets.map(p => gateText(p.content, phases)).join('\n'));
            const expected = section => !trimRules || (!enabled && section);
            assert.equal(Boolean(output?.scene), expected(!deltaScene), 'scene ' + flags);
            assert.equal(Boolean(output?.alife), expected(trackAlife), 'A-Life ' + flags);
            assert.equal(Boolean(output?.npcs.length), expected(trackProfiles), 'NPCs ' + flags);
            assert.equal(Boolean(output?.locations.length), expected(trackProfiles), 'places ' + flags);
            assert.equal(Boolean(output?.news.length), expected(trackNews), 'news ' + flags);
            assert.equal(Boolean(output?.alife?.factions?.length), expected(trackNews && trackAlife), 'factions ' + flags);
        }
    });
}

test('Setup Check requires a saved tracker profile ID even when another connection reuses its name', () => {
    const settings = { enabled: true, engine: { enabled: true }, world: { enabled: true, profile: 'old-id' } };
    const profiles = [{ id: 'new-id', name: 'old-id' }];
    const checks = () => checkSetup({ settings, profiles, prompts: [] });
    assert.ok(checks().some(r => r.level === 'warn' && /tracker connection profile/i.test(r.text)));
    settings.world.profile = 'new-id';
    assert.ok(checks().some(r => r.level === 'ok' && /Tracker updates use the "old-id" profile/.test(r.text)));
});
