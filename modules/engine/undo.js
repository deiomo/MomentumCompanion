// Which messages the HUD's Undo button deletes. Pure, for tests.

/**
 * The messages "undo" removes: the trailing replies back to and including your last message.
 * Returns [] when there is nothing safe to remove (never the greeting).
 * @param {{is_user?: boolean}[]} chat
 * @returns {number[]} indexes, newest first
 */
export function undoRange(chat) {
    const ids = [];
    for (let i = chat.length - 1; i > 0; i--) {
        ids.push(i);
        if (chat[i]?.is_user) return ids;
    }
    return [];
}
