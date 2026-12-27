// Continue in a new chat: starts a fresh chat with the party, items, gold, LV and the World
// Trackers carried over, so a long campaign can drop its old messages without losing progress.
// The snapshot is saved in the new chat's metadata (`momentum_carry`); the engine and the trackers
// start from it before reading any message.

import { getContext } from '../../../../extensions.js';
import { EQUIP_SLOTS, money } from './engine/rules.js';
import { engineSnapshot, refreshEngine } from './combatEngine.js';
import { currentWorldSnapshot, refreshWorld } from './worldTrackers.js';

let busy = false;

function escapeHtml(text) {
    return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
}

/** The confirm popup's list of what carries (pure, so it can be tested). */
export function describeCarry(engine, world) {
    const lines = [];
    if (engine) {
        const party = engine.party
            .map((m) => {
                const lvBit = m.level && m.level !== engine.level ? ` (LV ${m.level})` : '';
                return `${m.name}${lvBit} ${m.hp}/${m.maxHp} HP`;
            })
            .join(', ');
        lines.push(`Party: ${party}`);
        lines.push(`LV ${engine.level} · ${engine.xp} XP · ${money(engine.gold, engine.currency)}`);
        const gearByMember = engine.party
            .map((m) => {
                const worn = EQUIP_SLOTS.map((s) => m.equipment?.[s]?.name).filter(Boolean);
                return worn.length ? `${m.name} (${worn.join(', ')})` : '';
            })
            .filter(Boolean);
        if (gearByMember.length) lines.push(`Equipment: ${gearByMember.join(', ')}`);
        const items = engine.inventory.filter((i) => i.qty > 0);
        lines.push(items.length ? `Items: ${items.map((i) => `${i.name} ×${i.qty}`).join(', ')}` : 'Items: none');
    }
    if (world) {
        const count = (list, one, many) => `${list.length} ${list.length === 1 ? one : many}`;
        lines.push(`World Trackers: ${[world.scene ? 'the scene' : '', count(world.npcs, 'NPC', 'NPCs'), count(world.locations, 'place', 'places'), count(world.news, 'news item', 'news items')].filter(Boolean).join(', ')}`);
    }
    return lines;
}

/**
 * Wand menu, `/momentum continue` and the HUD's Party & items panel.
 * @returns {Promise<boolean>} true when a new chat was started with the carry.
 */
export async function continueInNewChat() {
    if (busy) return false;
    const context = getContext();
    if (!context.getCurrentChatId?.()) {
        toastr.info('Open a chat first.', 'Momentum');
        return false;
    }
    const fromId = context.getCurrentChatId();
    const { snapshot: engine, reason } = engineSnapshot();
    if (reason) {
        toastr.warning(reason, 'Momentum');
        return false;
    }
    const world = currentWorldSnapshot();
    if (!engine && !world) {
        toastr.info('Nothing to carry yet: the combat engine and the World Trackers have no state in this chat.', 'Momentum');
        return false;
    }

    const lines = describeCarry(engine, world).map((line) => `<li>${escapeHtml(line)}</li>`).join('');
    const html = `<div class="momentum-carry-popup">
        <h3>Continue in a new chat</h3>
        <p>Starts a new chat with ${escapeHtml(context.name2 || 'this character')}. This carries over:</p>
        <ul>${lines}</ul>
        <p class="momentum-muted">The old chat stays as it is. The story text does not carry: the AI starts from the greeting, so say in your first message where things stand. Your per-chat battle choices come along too.</p>
    </div>`;
    const answer = await context.callGenericPopup(html, context.POPUP_TYPE?.CONFIRM ?? 2, '', { okButton: 'Start the new chat', cancelButton: 'Cancel' });
    if (answer !== (context.POPUP_RESULT?.AFFIRMATIVE ?? 1)) return false;

    busy = true;
    try {
        const latest = engineSnapshot();
        if (getContext().getCurrentChatId?.() !== fromId || latest.reason ||
            JSON.stringify(latest.snapshot) !== JSON.stringify(engine) ||
            JSON.stringify(currentWorldSnapshot()) !== JSON.stringify(world)) {
            toastr.warning('The campaign changed while the preview was open. Open Continue again to review the updated party, inventory and Codex.', 'Momentum');
            return false;
        }
        const choices = context.chatMetadata?.momentum ? { ...context.chatMetadata.momentum } : null;
        const pins = context.chatMetadata?.momentum_npc_pins ? { ...context.chatMetadata.momentum_npc_pins } : null;
        await context.executeSlashCommandsWithOptions('/newchat', { handleParserErrors: true, handleExecutionErrors: true });
        // ST swaps the metadata object for the new chat: read the context again.
        const fresh = getContext();
        const newId = fresh.getCurrentChatId?.();
        if (!newId || newId === fromId) {
            toastr.error('Could not start a new chat.', 'Momentum');
            return false;
        }
        const meta = fresh.chatMetadata;
        meta.momentum_carry = { v: 1, engine, world, from: String(fromId), at: new Date().toISOString() };
        if (choices) meta.momentum = choices;
        if (pins) meta.momentum_npc_pins = pins;
        await fresh.saveMetadata();
        refreshEngine();
        refreshWorld();
        toastr.success('New chat started. Your party, items and trackers came along.', 'Momentum');
        return true;
    } catch (error) {
        console.error('[Momentum Companion] Continue in a new chat failed.', error);
        toastr.error(`Could not continue in a new chat: ${error?.message ?? error}`, 'Momentum');
        return false;
    } finally {
        busy = false;
    }
}
