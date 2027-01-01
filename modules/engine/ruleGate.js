// Sends only the rules a reply needs. The preset wraps conditional instructions in
//   <!-- Momentum rules: turn, defense --> ... <!-- /Momentum rules -->
// and the extension drops the blocks whose phases don't match this reply. The rules stay in the
// preset, so editing them needs no extension update. Blocks without markers are always sent.

import { activeEnemies, hashString, makeRng, previewTurn } from './core.js';
import { hasParentheticalDirection } from './text.js';
import { MASTER_CONFIG } from '../masterConfig.js';

export const RULE_PHASES = [
    'story',
    'choices',
    'sheets',
    'sheet_scene', 'sheet_alife', 'sheet_profiles', 'sheet_news',
    'director',
    'ecchi',
    'aftermath',
    'combat',
    'turn',
    'action',
    'attack',
    'defense',
    'status_ref',
    'climax',
];

// The body can't contain another start marker, so a block whose end marker was deleted doesn't
// swallow the next block: its start marker is dropped and its text is kept.
const BLOCK =
    /<!--\s*Momentum rules:\s*([^>]*?)\s*-->((?:(?!<!--\s*Momentum rules:)[\s\S])*?)<!--\s*\/\s*Momentum rules\s*-->[ \t]*(\n?)/gi;
const LONE_MARKER = /<!--\s*\/?\s*Momentum rules\b[^>]*-->[ \t]*\n?/gi;

function applyConfiguredGateOverrides(phases) {
    const rg = MASTER_CONFIG.prompts?.ruleGates;
    if (!rg) return phases;
    if (Array.isArray(rg.alwaysKeepPhases)) {
        for (const p of rg.alwaysKeepPhases) if (typeof p === 'string' && p) phases.add(p);
    }
    if (Array.isArray(rg.forceDisablePhases)) {
        for (const p of rg.forceDisablePhases) if (typeof p === 'string' && p) phases.delete(p);
    }
    return phases;
}

/**
 * What the next reply has to do, as rule phases.
 * @param {object} state engine state
 * @param {string} [playerMessage] the message the reply answers
 * @param {{sheets?: boolean|object, choices?: boolean, trimStatusRef?: boolean, trimDirector?: boolean, messageIndex?: number}} [options]
 * @returns {Set<string>}
 */
export function rulePhases(
    state,
    playerMessage = '',
    { sheets = true, choices = true, trimStatusRef = false, trimDirector = false, messageIndex = 0 } = {},
) {
    const phases = new Set();
    if (state?.gameOver || state?.paused) return phases;
    const ecchiChance = Number.isFinite(MASTER_CONFIG.prompts?.ruleGates?.ecchiChance)
        ? MASTER_CONFIG.prompts.ruleGates.ecchiChance
        : 1 / 6;
    const combat = state?.combat;
    if (!combat) {
        phases.add('story');
        if (state?.turnChoices ?? choices) phases.add('choices');
        if (sheets === true) phases.add('sheets');
        else if (sheets) {
            for (const [name, active] of Object.entries(sheets)) {
                if (active) phases.add('sheets');
                else phases.add('omit_' + name);
            }
        }
        if (!trimDirector || hasParentheticalDirection(playerMessage)) phases.add('director');
        if (!trimDirector || makeRng(hashString(`ecchi|${messageIndex}`))() < ecchiChance) phases.add('ecchi');
        if (state?.aftermath) phases.add('aftermath');
        return applyConfiguredGateOverrides(phases);
    }
    // Pure AI has its own event format and difficulty cues in the live prompt.
    if (state.aiOutcomes) return phases;
    phases.add('combat');
    if (combat.cls === 'CLIMAX BATTLE') phases.add('climax');
    if (combat.phase === 'player') {
        phases.add('turn');
        phases.add('action');
        if (!trimStatusRef) phases.add('status_ref');
        if (previewTurn(state, playerMessage).attacksDue) phases.add('attack');
    } else if (combat.phase === 'enemy') {
        phases.add('attack');
        if (!trimStatusRef) phases.add('status_ref');
    } else {
        // Keep item and next-turn formats, including the combined turn block in older presets.
        phases.add('defense');
        phases.add('turn');
        if (!trimStatusRef) phases.add('status_ref');
    }
    if (!activeEnemies(state).length) phases.add('aftermath');
    return applyConfiguredGateOverrides(phases);
}

function parsePhases(list) {
    return String(list ?? '')
        .toLowerCase()
        .split(/[\s,;|]+/)
        .filter(Boolean);
}

// New prompts qualify "sheets" with a section. Keep the common marker
// for older Companion installs, and recognize older unqualified templates.
function filterSheets(body, wanted, phases) {
    if (phases.has('omit_scene') && (wanted.includes('sheet_scene') || /##\s*tracker:\s*scene\b/i.test(body))) return '';
    if (wanted.includes('sheet_alife') || /##\s*tracker:\s*a-life\b/i.test(body)) {
        if (phases.has('omit_alife')) return '';
        if (phases.has('omit_news')) return body.replace(/^[ \t]*\* (?:factions|developments):.*\n?/gim, '');
    }
    if (wanted.includes('sheet_news')) return phases.has('omit_news') ? '' : body;
    if (wanted.includes('sheet_profiles')) return phases.has('omit_profiles') ? '' : body;
    if (/##\s*tracker:\s*npcs\b/i.test(body)) {
        const news = body.search(/^\*\*news\*\*:/im);
        if (phases.has('omit_profiles')) return news < 0 || phases.has('omit_news') ? '' : body.slice(news);
        if (phases.has('omit_news') && news >= 0) return body.slice(0, news);
    }
    return body;
}

/**
 * Keeps or drops each marked block in one piece of text.
 * @param {string} text
 * @param {Set<string>|null} phases null keeps every block (only the markers are removed)
 */
export function gateText(text, phases) {
    if (typeof text !== 'string' || !/Momentum rules\b/i.test(text)) return text;
    const out = text.replace(BLOCK, (_match, list, body, newline) => {
        const wanted = parsePhases(list);
        // A block that names no known phase is kept, so a typo never hides rules.
        const known = wanted.filter((phase) => RULE_PHASES.includes(phase));
        const keep = !phases || !known.length || known.some((phase) => phases.has(phase));
        if (keep && phases && wanted.includes('sheets')) body = filterSheets(body, wanted, phases);
        return keep ? body.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '') + newline : '';
    });
    return out.replace(LONE_MARKER, '');
}

/**
 * Applies gateText to an outgoing chat-completion message list (mutated in place), removing
 * system messages left empty.
 * @param {Array<{role?: string, content?: unknown}>} messages
 * @param {Set<string>|null} phases
 * @returns {number} characters removed
 */
export function gateMessages(messages, phases) {
    if (!Array.isArray(messages)) return 0;
    let removed = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
        const message = messages[i];
        if (!message || typeof message !== 'object') continue;
        if (typeof message.content === 'string') {
            const before = message.content.length;
            message.content = gateText(message.content, phases);
            removed += before - message.content.length;
            if (message.role === 'system' && before && !message.content.trim()) messages.splice(i, 1);
        } else if (Array.isArray(message.content)) {
            const parts = message.content;
            let emptied = false;
            for (let j = parts.length - 1; j >= 0; j--) {
                const part = parts[j];
                if (part && typeof part.text === 'string') {
                    const before = part.text.length;
                    part.text = gateText(part.text, phases);
                    removed += before - part.text.length;
                    if (
                        message.role === 'system' &&
                        before > part.text.length &&
                        !part.text.trim() &&
                        part.type === 'text'
                    ) {
                        parts.splice(j, 1);
                        emptied = true;
                    }
                }
            }
            if (emptied && !parts.length) messages.splice(i, 1);
        }
    }
    return removed;
}
