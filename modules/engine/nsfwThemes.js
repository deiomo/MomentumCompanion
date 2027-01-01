// Built-in themes for NSFW battles (the preset's Horny Enemies / Degrees of Lewdity mode).
// Used only when "NSFW battles" is turned on; each can be unticked in the settings.
// The catch-all theme keeps the old "Vanilla" weight, so about two in five random encounters
// leave the kink to the AI.

import { MASTER_CONFIG, deepClone, onMasterConfigChange } from '../masterConfig.js';

export let VANILLA_THEME = 'Pervert that fits within context';

/** Theme texts that were renamed: old text → new, so a theme unticked under its old name stays off. */
export const RENAMED_NSFW_THEMES = { 'Vanilla / whatever you feel fits within context': VANILLA_THEME };

/** The unticked-theme list with renamed themes under their current text. */
export function migrateNsfwOff(off) {
    return [...new Set((Array.isArray(off) ? off : []).map((text) => RENAMED_NSFW_THEMES[text] ?? text))];
}

export const NSFW_THEMES = [
    { text: 'public masturbation', weight: 1 },
    { text: 'pissplay / watersports', weight: 1 },
    { text: 'scat / coprophilia', weight: 1 },
    { text: 'voyeurism / exhibitionism', weight: 1 },
    { text: 'upskirting / panty thief', weight: 1 },
    { text: 'fart fetish / eproctophilia', weight: 1 },
    { text: 'smell / musk fetish', weight: 1 },
    { text: 'foot fetish / foot worship', weight: 1 },
    { text: 'armpit fetish', weight: 1 },
    { text: 'bondage / restraint', weight: 1 },
    { text: 'public humiliation', weight: 1 },
    { text: 'forced stripping / clothes ripping', weight: 1 },
    { text: 'hypnosis / mind control', weight: 1 },
    { text: 'aphrodisiac / drugging', weight: 1 },
    { text: 'tentacles / slime', weight: 1 },
    { text: 'groping / chikan', weight: 1 },
    { text: 'lactation / breast milk', weight: 1 },
    { text: 'breeding / impregnation', weight: 1 },
    { text: 'creampie / bukkake', weight: 1 },
    { text: 'facesitting / smothering', weight: 1 },
    { text: 'spitting / saliva play', weight: 1 },
    { text: 'rimming / anal play', weight: 1 },
    { text: 'oral fixation / facefucking', weight: 1 },
    { text: 'size difference / giantess', weight: 1 },
    { text: 'pet play / collar and leash', weight: 1 },
    { text: 'tickle torture', weight: 1 },
    { text: 'overstimulation / forced orgasm', weight: 1 },
    { text: 'body worship', weight: 1 },
    { text: 'sweat / licking', weight: 1 },
    { text: 'inflation / belly play', weight: 1 },
    { text: 'transformation / TF', weight: 1 },
    { text: 'genderbend / feminization', weight: 1 },
    { text: 'parasite / oviposition', weight: 1 },
    { text: 'monster / beast lust', weight: 1 },
    { text: 'gangbang / outnumbered (5+ enemies but treat it as a singular entity for the battle)', weight: 1 },
    { text: 'spanking / impact play', weight: 1 },
    { text: 'choking / breath play', weight: 1 },
    { text: 'dirty talk / verbal degradation', weight: 1 },
    { text: 'chastity / denial', weight: 1 },
    { text: 'edging', weight: 1 },
    { text: 'frottage / grinding', weight: 1 },
    { text: 'thighjob / paizuri', weight: 1 },
    { text: 'invisible hands', weight: 1 },
    { text: VANILLA_THEME, weight: 28 },
];

function syncNsfwThemesFromMasterConfig(cfg = MASTER_CONFIG) {
    const fl = cfg?.prompts?.flavor;
    if (!fl) return;
    if (typeof fl.vanillaThemeText === 'string' && fl.vanillaThemeText.trim()) {
        VANILLA_THEME = fl.vanillaThemeText.trim();
        RENAMED_NSFW_THEMES['Vanilla / whatever you feel fits within context'] = VANILLA_THEME;
        RENAMED_NSFW_THEMES['Pervert that fits within context'] = VANILLA_THEME;
    }
    if (Array.isArray(fl.nsfwThemes) && fl.nsfwThemes.length > 0) {
        NSFW_THEMES.splice(
            0,
            NSFW_THEMES.length,
            ...fl.nsfwThemes
                .filter((t) => t && typeof t.text === 'string' && t.text.trim())
                .map((t) => ({ text: t.text.trim(), weight: Math.max(0, Number(t.weight) || 1) })),
        );
    }
}
syncNsfwThemesFromMasterConfig(MASTER_CONFIG);
onMasterConfigChange(syncNsfwThemesFromMasterConfig);
