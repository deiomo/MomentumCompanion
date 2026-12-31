import { executeSlashCommandsWithOptions } from '../../../../slash-commands.js';
import { extension_settings } from '../../../../extensions.js';
import { SlashCommandScope } from '../../../../slash-commands/SlashCommandScope.js';

let activeMode = 'story'; // 'story' | 'combat'
let activeProfileId = null;
let failedProfileReference = null;
let pendingSwitch = Promise.resolve();

export function getConnectionProfiles() {
    return extension_settings.connectionManager?.profiles ?? [];
}

export function getActiveConnectionProfileId() {
    const selected = extension_settings.connectionManager?.selectedProfile;
    if (!selected) return '';
    return getConnectionProfiles().some((profile) => profile.id === selected) ? selected : '';
}

export function resolveConnectionProfile(reference) {
    if (typeof reference !== 'string') return;
    const profiles = getConnectionProfiles();
    return profiles.find((profile) => profile.id === reference)
        ?? profiles.find((profile) => profile.name === reference?.trim());
}

export async function updateProfileForState(state, settings) {
    if (!settings.enabled || !settings.modelSwitcher.enabled) {
        return;
    }

    const { inCombat, battleClass } = state;
    const keepStoryClasses = settings.modelSwitcher.keepStoryClasses || [];

    let targetMode = 'story';
    if (inCombat && !keepStoryClasses.includes(battleClass)) {
        targetMode = 'combat';
    }

    await switchProfile(targetMode, settings);
}

export function switchProfile(targetMode, settings) {
    const roleName = targetMode === 'combat' ? 'Combat' : 'Story';
    const selection = targetMode === 'combat' ? settings.modelSwitcher.combatProfile : settings.modelSwitcher.storyProfile;
    const reference = selection || roleName;

    pendingSwitch = pendingSwitch.then(async () => {
        const profile = resolveConnectionProfile(reference);
        if (activeMode === targetMode && (!activeProfileId || activeProfileId === profile?.id)) return;

        try {
            if (!profile) {
                throw new Error(`No Connection Profile is available for ${roleName}.`);
            }
            const scope = new SlashCommandScope();
            scope.letVariable('profileName', profile.name);
            const result = await executeSlashCommandsWithOptions('/profile {{var::profileName}}', {
                handleParserErrors: false,
                scope,
            });
            if (result?.isAborted || result?.pipe !== profile.name) {
                throw new Error('SillyTavern did not confirm the requested profile.');
            }
            activeMode = targetMode;
            activeProfileId = profile.id;
            failedProfileReference = null;
            console.log(`[Momentum Companion] Switched Connection Profile -> ${profile.name}`);
            if (settings.modelSwitcher.showToast && typeof toastr !== 'undefined') {
                toastr.info(`Switched profile to ${profile.name}`, 'Momentum Companion', { timeOut: 2500, escapeHtml: true });
            }
        } catch (err) {
            if (failedProfileReference !== reference) {
                failedProfileReference = reference;
                console.error(`[Momentum Companion] Failed to switch to the ${roleName} profile:`, err);
                if (typeof toastr !== 'undefined') {
                    toastr.warning(`Could not switch to the ${roleName} profile. Check the Connection Profile selected in Momentum Companion.`, 'Momentum Companion');
                }
            }
        }
    });
    return pendingSwitch;
}

export function resetProfileState() {
    activeMode = 'story';
    activeProfileId = null;
    failedProfileReference = null;
}
