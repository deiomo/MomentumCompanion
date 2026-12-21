import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CANDIDATES = process.env.MOMENTUM_PRESET_PATH
    ? [process.env.MOMENTUM_PRESET_PATH]
    : [fileURLToPath(new URL('../../MomentumRPG/Momentum RPG.json', import.meta.url))];

/**
 * Loads the canonical Momentum RPG preset from the sibling MomentumRPG repository
 * (or MOMENTUM_PRESET_PATH). Returns null when running standalone without MomentumRPG.
 */
export function loadPreset() {
    for (const path of CANDIDATES) {
        if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
    }
    return null;
}
