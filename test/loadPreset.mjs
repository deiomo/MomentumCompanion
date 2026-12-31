import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const CANDIDATES = process.env.MOMENTUM_PRESET_PATH
    ? [process.env.MOMENTUM_PRESET_PATH]
    : [
        fileURLToPath(new URL('../../MomentumRPG/Momentum RPG Unlimited.json', import.meta.url)),
        fileURLToPath(new URL('../../MomentumRPG/Momentum RPG.json', import.meta.url)),
    ];

const SIMPLE_CANDIDATES = process.env.MOMENTUM_SIMPLE_PRESET_PATH
    ? [process.env.MOMENTUM_SIMPLE_PRESET_PATH]
    : [
        fileURLToPath(new URL('../../MomentumRPG/Momentum RPG Simple (Nocturne).json', import.meta.url)),
        fileURLToPath(new URL('../../MomentumRPG/Momentum RPG (Simple).json', import.meta.url)),
    ];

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

/**
 * Loads the Momentum RPG Simple (Nocturne) preset from the sibling MomentumRPG repository
 * (or MOMENTUM_SIMPLE_PRESET_PATH). Returns null when not present.
 */
export function loadSimplePreset() {
    for (const path of SIMPLE_CANDIDATES) {
        if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
    }
    return null;
}
