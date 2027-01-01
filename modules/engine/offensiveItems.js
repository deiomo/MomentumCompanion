// A stack owns its effects. The use event can select a target, never supply
// damage, upgrade a single shot to an area attack or invent a status.
import { ENEMY_STATUSES, inferSetupStatus } from './rules.js';

const area = /\b(?:bombs?|grenades?|flash[ -]?bangs?|firebombs?|molotovs?(?: cocktails?)?)$/i;
const single = /\b(?:throwing (?:knives|knife|stars?|axes?|darts?)|shuriken|(?:acid|poison|poisoned|venom|fire|frost|shock) (?:vials?|flasks?|darts?)|(?:vial|flask|bottle) of (?:acid|poison|venom))$/i;
const harmless = /\b(?:bath|chocolate|cocoa|candy|seed|yarn|training|dummy|defused|inert|replica|toy|fake|spent|broken|quest|deactivated)\b/i;
const utility = /\b(?:flash[ -]?bangs?|(?:smoke|flash|stun|sleep) (?:bombs?|grenades?))$/i;

export function familiarOffense(name) {
    if (harmless.test(name)) return null;
    return area.test(name) ? 'area' : single.test(name) ? 'single' : null;
}

function inferredStatus(name) {
    const setup = inferSetupStatus(name);
    if (setup) return setup;
    if (/\b(?:flash|flashbangs?|smoke)\b/i.test(name)) return 'BLINDED';
    if (/\b(?:stun|sleep)\b/i.test(name)) return 'STUNNED';
    if (/\b(?:fire|firebombs?|flame|incendiary|molotovs?)\b/i.test(name)) return 'BURNING';
    if (/\b(?:cryo|ice|frost|freezing)\b/i.test(name)) return 'CHILLED';
    if (/\b(?:shock|lightning|electric|emp)\b/i.test(name)) return 'SHOCKED';
    if (/\b(?:poison|poisoned|venom|toxic)\b/i.test(name)) return 'POISONED';
    if (/\b(?:acid|corrosive)\b/i.test(name)) return 'CORRODED';
    return null;
}

export function offensiveFields(name, data) {
    const slot = String(data.slot ?? data.type ?? data.kind ?? '').toLowerCase();
    if (slot && !['item', 'consumable'].includes(slot)) return null;
    if (data.consumable === false || data.consumable === 'false' || data.equip || data.weapon || data.ranged) return null;
    const explicit = data.offense === 'area' || data.offense === 'single';
    if (!explicit && (data.offense != null || data.atk != null || data.def != null)) return null;
    const offense = explicit ? data.offense : familiarOffense(name);
    if (!offense) return null;
    const raw = String(data.inflict ?? data.status ?? '').trim().toUpperCase().replace(/\s+/g, '-');
    const status = ENEMY_STATUSES.includes(raw) && !['GUARDED', 'ENRAGED'].includes(raw) ? raw : null;
    const noDamage = data.damage === false || (data.damage == null && utility.test(name));
    const inflict = status || (noDamage && inferredStatus(name));
    if (noDamage && !inflict) return null;
    return { offense, ...(inflict ? { inflict } : {}), ...(noDamage ? { damage: false } : {}) };
}

export function itemStatus(item, auto = true) {
    return item.inflict || (auto ? inferredStatus(item.name) : null);
}

export function offensiveLabel(item, auto = true) {
    const scope = item.offense === 'area' ? 'one or all foes' : 'one foe';
    return [scope, item.damage !== false && 'damage', itemStatus(item, auto)].filter(Boolean).join(' · ');
}
