import { eventText, GAME_OVER } from './engine/eventText.js';
import { BATTLE_CLASSES } from './engine/rules.js';
import { isSystemMessage } from './engine/text.js';

export const IDLE_STATE = {
    inCombat: false,
    isDefense: false,
    isResult: false,
    isGameOver: false,
    outcome: null,
    battleClass: null,
};

export function parseCombatState(chat, stoppedMessages) {
    let combatState = null;

    for (let index = (chat?.length ?? 0) - 1; index >= 0; index--) {
        const message = chat[index];
        if (stoppedMessages?.has(message)) break;
        if (typeof message?.mes !== 'string' || message.is_user || isSystemMessage(message)) continue;

        const text = eventText(message.mes);
        if (!text.includes('<!--')) continue;
        const markers = [...text.matchAll(/<!--\s*(RPG_PLAYER_START|RPG_DEFENSE_START|RPG_RESULT_START|game_over)\s*-->/gi)];
        // Limit each field to its own block, even when a reply contains multiple phases.
        let end = text.length;
        for (const marker of markers.reverse()) {
            if (marker[1].toUpperCase() === 'GAME_OVER' && !GAME_OVER.test(text)) continue;
            const block = text.slice(marker.index + marker[0].length, end);
            end = marker.index;
            const kind = marker[1].toUpperCase();
            if (kind === 'GAME_OVER' || kind === 'RPG_RESULT_START') {
                if (combatState) return combatState;
                if (kind === 'GAME_OVER') return { ...IDLE_STATE, isGameOver: true };

                // Older presets only provided a result marker.
                const outcome = block.match(/\[OUTCOME\]\s*\n[ \t]*(VICTORY|ESCAPE|TRUCE)[ \t]*$/im)?.[1].toLowerCase() ?? 'victory';
                return { ...IDLE_STATE, isResult: true, outcome };
            }

            // Keep the newest phase, looking farther back only for a missing class.
            combatState ??= {
                ...IDLE_STATE, inCombat: true, isDefense: kind === 'RPG_DEFENSE_START', battleClass: 'NORMAL BATTLE',
            };
            const battleClass = block.match(/\[CLASS\]\s*\n[ \t]*([^\r\n]+)/i)?.[1].trim().toUpperCase();
            if (BATTLE_CLASSES.includes(battleClass)) return { ...combatState, battleClass };
        }
    }

    return combatState ?? IDLE_STATE;
}
