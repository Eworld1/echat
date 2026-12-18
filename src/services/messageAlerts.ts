/**
 * A new chat or group message arrived while that chat is not open (and it is not muted):
 * Settings > Notifications decides the tone (chats / groups), vibration and the in-app pop-up.
 * The settings are saved on the account (chatSettings.notify), so every phone behaves the same.
 */
import { getChatSettings, notifyOf } from './chatSettings';
import { playMessageTone } from '../utils/sounds';

export const MESSAGE_POPUP_EVENT = 'echat:message-popup';
/** Ask the Messages screen to open a chat: detail { userId } or { groupId }. */
export const OPEN_CHAT_EVENT = 'echat:open-chat';
export interface MessagePopup { chatId: string; group: boolean; title: string; sender: string; text: string; avatar?: string }

export function alertNewMessage(uid: string | undefined, kind: 'chat' | 'group', popup: MessagePopup): void {
  const notify = notifyOf(getChatSettings(uid));
  playMessageTone(kind === 'group' ? notify.groupTone : notify.messageTone);
  if (notify.vibrate) { try { navigator.vibrate?.(180); } catch { /* not allowed before the first tap */ } }
  if (notify.popup && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<MessagePopup>(MESSAGE_POPUP_EVENT, { detail: popup }));
}
