import { activeChatProfile, CHAT_PROFILES } from '../engine/interpretation.js';
import { chatChoices, ENCOUNTER_METHODS } from '../engine/encounters.js';

export function combatSummary(settings) {
    if (!settings.enabled) return 'Companion is off';
    const engine = settings.engine ?? {};
    if (engine.enabled === false) return 'Prose only · No battle HUD or chat preview';
    const profile = CHAT_PROFILES[activeChatProfile(engine)] ?? 'Custom';
    return 'Combat · ' + (engine.aiOutcomes ? 'Pure AI + HUD' : engine.contextualCombat ? 'Hybrid' : 'Code') + '   /   Typed actions · ' + profile;
}

// Only offer the pair on a blank Simple preset. Never replace a selected voice or mix.
export function starterStyle(rows) {
    const pick = (key, id) => rows.find(r => r.key === key && r.level === 'info')?.fixes?.find(f => f.prompts?.[id]);
    const theme = pick('theme', 'momentum-theme-jrpg');
    const narrator = pick('narrator', 'momentum-narrator-chronicler');
    return theme && narrator ? [theme, narrator] : [];
}

export function scopeLabel(fixes = []) {
    const labels = new Set();
    for (const f of fixes) {
        if (f.prompts) labels.add('Current preset');
        if (f.setting) labels.add('All chats');
        if (f.chat) labels.add('This chat');
    }
    return [...labels].join(' · ');
}

const settingLabels = {
    enabled: 'Companion', 'engine.enabled': 'Battle HUD and engine', 'engine.contextualCombat': 'Contextual combat', 'engine.aiOutcomes': 'AI calculates combat outcomes',
    'engine.encounters.mode': 'Random encounters', 'engine.ambushes': 'Automatic ambushes',
    'engine.showChatPreview': 'Chat preview', 'engine.forgiving': 'Small-model assist',
    'engine.enemyTraits': 'Automatic enemy traits', 'engine.deltaScene': 'Scene changes only',
    'engine.trimRules': 'Send relevant rules only', 'engine.codeAutoStatuses': 'Automatic status effects',
    'engine.codeStatusCombos': 'Code combo calculations', 'engine.codeDefenseHabits': 'Code defense penalties',
    'engine.codeEnemyAdapt': 'Code enemy adaptation', 'engine.codeGearScaling': 'Gear limits',
    'engine.chatAction': 'Typed actions', 'engine.chatTarget': 'Targets', 'engine.chatItem': 'Items',
    'engine.chatSkill': 'Skills', 'engine.chatEnvironment': 'Scenery', 'engine.chatRecovery': 'Missing actions',
};

export function presetChanges(settings, fixes) {
    const label = value => value === true ? 'On' : value === false ? 'Off' :
        typeof value === 'string' ? value.charAt(0).toUpperCase() + value.slice(1) : 'Default';
    return fixes.flatMap(({ setting, value }) => {
        const before = setting.split('.').reduce((v, k) => v?.[k], settings);
        return before === value ? [] : [(settingLabels[setting] ?? setting) + ' · ' + label(before) + ' → ' + label(value)];
    });
}

export function chatOverrides(saved, simple) {
    const labels = { encounters: 'Random encounters', encounterMethod: 'Encounter method', nsfw: 'NSFW battles',
        battleLength: 'Battle length', battleDensity: 'Paragraph density' };
    return Object.entries(chatChoices(saved)).flatMap(([key, value]) => {
        if (value === 'default' || (key === 'battleDensity' && simple)) return [];
        const text = key === 'encounterMethod' ? ENCOUNTER_METHODS[value] : value.replaceAll('_', ' ');
        return [{ key, label: labels[key] + ' · ' + text }];
    });
}

export function trackerPlan(world, prompts, mode, profiles) {
    const connection = !world.profile ? 'Current chat connection' : profiles.find(p => p.id === world.profile)?.name;
    const frequency = mode === 'manual' ? 0 : Math.max(1, Number(world.frequency) || 1);
    const enabled = mode !== 'off';
    const schedule = !enabled ? 'No extra AI calls. The Codex still opens to browse saved records and any enabled inline story sheets.' :
        !frequency ? 'Manual. Use ↻ on the World Bar, “↻ Update now” inside the Codex, or /momentum-world update. Each update makes one extra AI call.' :
        'Automatic. One extra AI call ' + (frequency === 1 ? 'after each eligible story reply.' :
            'after the first eligible reply and then every ' + frequency + ' story replies.');
    const fixes = [{ setting: 'world.enabled', value: enabled }];
    if (enabled) fixes.push({ setting: 'world.frequency', value: frequency });
    const changes = {};
    const labels = [];
    for (const p of prompts) {
        const companion = p.identifier === 'momentum-companion-trackers';
        if (!companion && !['momentum-sheet-scene', 'momentum-sheet-alife', 'momentum-sheet-codex'].includes(p.identifier)) continue;
        const on = companion ? enabled : !enabled;
        if (p.enabled !== on) {
            changes[p.identifier] = on;
            labels.push((on ? 'Enable ' : 'Disable ') + p.name);
        }
    }
    const review = enabled && world.autoMerge !== false
        ? ' Duplicate NPCs merge automatically (verified aliases in 0 calls; AI review adds 1 call only when a reveal appears).'
        : '';
    return { connection, schedule: schedule + review, fixes, changes, labels };
}
