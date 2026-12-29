// Pre-computes [PLAN] header fields and theme/tone beat tags from the active Chat Completion
// preset toggles so smaller or cheaper models never have to scan 200+ prompts to deduce them.
// Pure module (no SillyTavern imports), tested against both Momentum RPG presets in Node.

import { hashString, makeRng } from './core.js';

const GLOBAL_ORDER_ID = '100001';
const SCENE_PLAN_ID = '4fc1f4bb-71ba-4b5c-bddd-d7f25c75f6e5';
const STORY_TONES_HEADER = '50d600d4-17c8-44da-8eb3-cd620accd048';
const NARRATOR_PRIMER = '7c2b6c2f-a6c9-45ce-99de-11e1eeaa2dca';
const CUSTOM_NARRATOR_HEADER = '25bc372f-b0ae-4a7d-a172-14b593c1c65c';
const VOLATILITY_HEADER = '05c87fa1-7439-4f74-a436-6e77820de6aa';

const PLOT_MOMENTUM_BY_ID = {
    '8ac12724-a7c0-4b84-a711-8e0e04377d0a': 'responsive',
    '71de43c0-836c-4959-970a-d8ff1101be84': 'active',
    'a76900ce-2322-499b-bef8-cf8b645ed617': 'driving',
};

export function globalOrder(oai) {
    const orders = Array.isArray(oai?.prompt_order) ? oai.prompt_order : [];
    return (
        orders.find((entry) => String(entry?.character_id) === GLOBAL_ORDER_ID)?.order ??
        orders[1]?.order ??
        orders[0]?.order ??
        []
    );
}

/** Extracts the preset's ordered prompts with their live `enabled` boolean. */
export function extractPresetPrompts(oai) {
    if (!oai || typeof oai !== 'object') return [];
    const byId = new Map((Array.isArray(oai.prompts) ? oai.prompts : []).map((p) => [p.identifier, p]));
    return globalOrder(oai)
        .filter((entry) => entry && byId.has(entry.identifier))
        .map((entry) => ({ ...byId.get(entry.identifier), enabled: Boolean(entry.enabled) }));
}

function cleanLabel(raw) {
    return String(raw ?? '')
        .replace(/[`*_]+/g, '')
        .replace(/\s*\([^)]*\)\s*/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function pickSuggestedBeats(palette, volatility, seed) {
    if (!palette.length) return [];
    if (volatility === 'stable') {
        return [palette.slice(0, 3).join(' + ')];
    }
    const rng = makeRng(hashString(`plan-beats|${volatility || 'shifting'}|${seed}`));
    const pool = [...palette];
    for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const count = Math.min(3, Math.max(1, pool.length));
    const picks = [];
    for (let k = 0; k < 3; k++) picks.push(pool[k % count]);
    return picks;
}

/** True when the preset's Scene Plan (`[PLAN]...[/PLAN]`) prompt is enabled. */
export function isScenePlanEnabled(prompts) {
    if (!Array.isArray(prompts) || !prompts.length) return false;
    return prompts.some(
        (p) => p?.enabled && (p.identifier === SCENE_PLAN_ID || /##\s*rule:\s*scene plan/i.test(p.content ?? '')),
    );
}

/**
 * Inspects ordered `{identifier, name, content, enabled}` prompts and builds a compact `[PLAN] LOCK`
 * cue with pre-resolved theme/tones, narrator, adherence, pacing/rhythm, vocab, plot momentum,
 * and merged beat palette. Returns `null` when Scene Plan is off or no active values are found.
 */
export function parsePlanSettings(prompts, { seed = 0 } = {}) {
    if (!isScenePlanEnabled(prompts)) return null;
    const planPrompt = prompts.find(
        (p) => p?.enabled && (p.identifier === SCENE_PLAN_ID || /##\s*rule:\s*scene plan/i.test(p.content ?? '')),
    );
    if (!planPrompt) return null;

    const isSimple = /-\s*theme\s*:/i.test(planPrompt.content ?? '');
    const themes = [];
    const beats = [];
    const narrators = [];
    let adherence = '';
    let pacing = '';
    let rhythm = '';
    let vocab = '';
    let volatility = '';
    let themeVolatility = '';
    let plotMomentum = '';
    let modePlotMomentum = '';
    const VOL_RANK = { stable: 1, shifting: 2, whiplash: 3 };

    const idxStoryHeader = prompts.findIndex((p) => p?.identifier === STORY_TONES_HEADER);
    const idxNarrPrimer = prompts.findIndex((p) => p?.identifier === NARRATOR_PRIMER);
    const idxCustomNarr = prompts.findIndex((p) => p?.identifier === CUSTOM_NARRATOR_HEADER);
    const idxVolHeader = prompts.findIndex((p) => p?.identifier === VOLATILITY_HEADER);

    prompts.forEach((p, idx) => {
        if (!p?.enabled) return;
        const id = String(p.identifier ?? '');
        const body = String(p.content ?? '');

        if (Object.hasOwn(PLOT_MOMENTUM_BY_ID, id)) {
            plotMomentum = PLOT_MOMENTUM_BY_ID[id];
        } else {
            const pmMatch = body.match(/##\s*rule:\s*plot momentum\s*[—-]\s*([^\r\n]+)/i);
            if (pmMatch) plotMomentum = cleanLabel(pmMatch[1]).toLowerCase();
            const modePmMatch = body.match(/\*\*plot momentum\s*[—-]\s*(responsive|active|driving)\*\*/i);
            if (modePmMatch) modePlotMomentum = modePmMatch[1].toLowerCase();
        }

        const themeMatch = body.match(/\*\*theme\s*[—-]\s*([^*]+)\*\*(?:\s*\(beats:\s*([^)]+)\))?/i);
        if (themeMatch) {
            const tName = cleanLabel(themeMatch[1]).toLowerCase();
            if (tName && !themes.includes(tName)) themes.push(tName);
            if (themeMatch[2]) {
                for (const rawBeat of themeMatch[2].split(',')) {
                    const b = cleanLabel(rawBeat).toLowerCase();
                    if (b && !beats.includes(b)) beats.push(b);
                }
            }
            const themeVolMatch = body.match(/\*prose & cast\s*\((stable|shifting|whiplash)\s+beats\)\*/i);
            if (themeVolMatch) {
                const candidate = themeVolMatch[1].toLowerCase();
                if ((VOL_RANK[candidate] ?? 0) > (VOL_RANK[themeVolatility] ?? 0)) {
                    themeVolatility = candidate;
                }
            }
            return;
        }

        const lensMatch = body.match(/\*\*narrator\s*[—-]\s*([^*]+)\*\*/i);
        if (lensMatch) {
            const nName = cleanLabel(lensMatch[1]).toLowerCase();
            if (nName && !narrators.includes(nName)) narrators.push(nName);
            return;
        }

        const premadeMatch = body.match(/\*?\s*active tone:?\s*\*\*([^*(]+)(?:\([^)]*\))?\*\*/i);
        if (premadeMatch) {
            const pName = cleanLabel(premadeMatch[1]);
            if (pName && !narrators.includes(pName)) narrators.push(pName);
            return;
        }

        if (!isSimple) {
            const inStorySection =
                idxStoryHeader >= 0 && idx > idxStoryHeader && (idxNarrPrimer < 0 || idx < idxNarrPrimer);
            const inCustomNarrSection =
                idxCustomNarr >= 0 && idx > idxCustomNarr && (idxVolHeader < 0 || idx < idxVolHeader);
            if (inStorySection || inCustomNarrSection) {
                const bulletMatch = body.match(/^\s*\*\s*\*\*([^*:]+)\*\*\s*:/m);
                if (bulletMatch) {
                    const label = cleanLabel(bulletMatch[1]).toLowerCase();
                    if (label) {
                        if (inStorySection && !beats.includes(label)) beats.push(label);
                        if (inCustomNarrSection && !narrators.includes(label)) narrators.push(label);
                    }
                    return;
                }
            }
        }

        const adhMatch = body.match(/##\s*rule:\s*trait adherence\s*[—-]\s*([^\r\n]+)/i);
        if (adhMatch) {
            adherence = cleanLabel(adhMatch[1]).toLowerCase();
            return;
        }

        const paceMatch = body.match(/##\s*rule:\s*prose pacing\s*[—-]\s*([^\r\n]+)/i);
        if (paceMatch) {
            pacing = cleanLabel(paceMatch[1]).toLowerCase();
            return;
        }

        const rhythmMatch = body.match(/##\s*rule:\s*sentence rhythm\s*[—-]\s*([^\r\n]+)/i);
        if (rhythmMatch) {
            rhythm = cleanLabel(rhythmMatch[1]).toLowerCase();
            return;
        }

        const vocabMatch = body.match(/##\s*rule:\s*(?:narration\s+)?vocabulary level\s*[—-]\s*([^\r\n]+)/i);
        if (vocabMatch) {
            vocab = cleanLabel(vocabMatch[1]).toLowerCase();
            return;
        }

        const volMatch = body.match(/##\s*rule:\s*tonal volatility\s*[—-]\s*([^\r\n]+)/i);
        if (volMatch) {
            volatility = cleanLabel(volMatch[1]).toLowerCase();
        }
    });

    const hasAny =
        themes.length ||
        narrators.length ||
        beats.length ||
        adherence ||
        pacing ||
        rhythm ||
        vocab ||
        volatility ||
        plotMomentum;
    if (!hasAny) return null;

    const resolvedVolatility = volatility || themeVolatility;
    const resolvedPlotMomentum = plotMomentum || modePlotMomentum;
    const suggestedBeats = pickSuggestedBeats(beats, resolvedVolatility || 'shifting', seed);
    return {
        mode: isSimple ? 'simple' : 'unlimited',
        theme: themes.join(' + ') || '',
        narrator: narrators.join(', ') || '',
        adherence,
        pacing,
        rhythm,
        vocab,
        volatility: resolvedVolatility,
        plotMomentum: resolvedPlotMomentum,
        beats,
        suggestedBeats,
    };
}

/** Builds the single-line `[PLAN] LOCK` prompt helper for `prompt.js`, or `null` when inactive. */
export function buildPlanPrefill(prompts, options = {}) {
    const info = parsePlanSettings(prompts, options);
    if (!info) return null;
    const fields = [];
    if (info.mode === 'simple') {
        if (info.theme) fields.push(`theme: ${info.theme}`);
        if (info.narrator) fields.push(`narrator: ${info.narrator}`);
        if (info.adherence) fields.push(`character trait adherence: ${info.adherence}`);
        if (info.pacing) fields.push(`pacing: ${info.pacing}`);
        if (info.vocab) fields.push(`narration vocabulary level: ${info.vocab}`);
    } else {
        if (info.narrator) fields.push(`narrator voice: ${info.narrator}`);
        if (info.adherence) fields.push(`character trait adherence: ${info.adherence}`);
        if (info.rhythm) fields.push(`sentence rhythm: ${info.rhythm}`);
        if (info.vocab) fields.push(`narration vocabulary level: ${info.vocab}`);
    }
    if (info.volatility) fields.push(`volatility: ${info.volatility}`);
    if (info.plotMomentum) fields.push(`closing plot momentum: ${info.plotMomentum}`);

    let beatHint = '';
    if (info.beats.length) {
        if (info.volatility === 'stable') {
            beatHint = ` Allowed beat palette (blend steadily): [${info.beats.join(', ')}].`;
        } else {
            const picks = info.suggestedBeats;
            const lastTag = info.plotMomentum ? `${picks[2] ?? picks[0]}, ${info.plotMomentum}` : (picks[2] ?? picks[0]);
            beatHint =
                ` Allowed beat tags: [${info.beats.join(', ')}]` +
                (picks.length >= 3
                    ? ` (pre-rolled sequence you may use directly: 1="${picks[0]}", 2="${picks[1]}", final="${lastTag}").`
                    : '.');
        }
    }
    return `[PLAN] LOCK (copy these exact active settings into [PLAN]): ${fields.join(' | ')}.${beatHint}`;
}
