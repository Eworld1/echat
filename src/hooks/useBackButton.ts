import { useEffect, useId, useRef } from 'react';

/**
 * Phone Back button / swipe-back gesture, like WhatsApp and Facebook: Back closes the screen or sheet
 * that is on top (a chat, a photo viewer, a comments sheet…) before it ever leaves the page.
 * Every screen / sheet that opens over something else calls useBackButton(open, close). The main app
 * (App.tsx) and the Messenger app run the top action from their popstate handler.
 */
type BackAction = () => void;
const backActions = new Map<string, BackAction>();
const actionOrder: string[] = [];
const openListeners = new Set<() => void>();

/** `key` is optional: without one, each mounted copy gets its own id. */
export function useBackButton(enabled: boolean, action: BackAction, key?: string) {
  const actionRef = useRef(action);
  actionRef.current = action;
  const autoKey = useId();
  const id = key || `back-${autoKey}`;

  useEffect(() => {
    if (!enabled) return;
    backActions.set(id, () => actionRef.current());
    actionOrder.push(id);
    openListeners.forEach(listener => listener());
    return () => {
      backActions.delete(id);
      const index = actionOrder.lastIndexOf(id);
      if (index >= 0) actionOrder.splice(index, 1);
    };
  }, [enabled, id]);
}

export function runTopBackAction(): boolean {
  for (let index = actionOrder.length - 1; index >= 0; index -= 1) {
    const action = backActions.get(actionOrder[index]);
    if (!action) continue;
    action();
    return true;
  }
  return false;
}

/** Called each time a screen / sheet that Back can close opens (the Messenger app adds a history entry). */
export function onBackActionOpened(listener: () => void): () => void {
  openListeners.add(listener);
  return () => { openListeners.delete(listener); };
}
