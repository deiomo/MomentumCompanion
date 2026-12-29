// All HUD commands, including keyboard shortcuts, go through this one writer.
export function createCommandSender(getContext, isBusy, sendOnClick) {
    let confirming = false;
    return async function sendCommand(text, autoSend) {
        const input = document.getElementById('send_textarea');
        if (!input || confirming || isBusy()) return false;
        const draft = input.value;
        if (draft && draft === text) {
            input.focus();
            return true;
        }
        if (draft) {
            const context = getContext();
            const chatId = context.getCurrentChatId?.();
            const chat = context.chat;
            const count = chat?.length;
            const last = chat?.at(-1);
            const swipe = last?.swipe_id;
            const message = last?.mes;
            confirming = true;
            try {
                const answer = await context.callGenericPopup(
                    'You have an unsent message. Replace it with this action? You can edit the action before sending.',
                    context.POPUP_TYPE?.CONFIRM ?? 2, '', { okButton: 'Replace draft', cancelButton: 'Keep writing' },
                );
                const now = getContext();
                if (now.getCurrentChatId?.() !== chatId || now.chat !== chat || chat?.length !== count ||
                    chat?.at(-1) !== last || last?.swipe_id !== swipe || last?.mes !== message ||
                    document.getElementById('send_textarea') !== input || input.value !== draft || isBusy()) return false;
                if (answer !== true && answer !== 1) {
                    input.focus();
                    return false;
                }
                autoSend = false;
            } catch (error) {
                console.warn('[Momentum Companion] Kept the current draft.', error);
                return false;
            } finally {
                confirming = false;
            }
        }
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        const send = document.getElementById('send_but');
        if (autoSend && sendOnClick() && send && !send.disabled && getComputedStyle(send).display !== 'none' && input.value === text) {
            send.click();
        } else {
            input.focus();
            input.setSelectionRange(text.length, text.length);
        }
        return true;
    };
}
