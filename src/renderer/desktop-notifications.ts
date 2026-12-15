import {
  conversationKey,
  type AttentionEvent,
  type ConversationRegistry,
} from "./conversation-registry.ts";
import type { WindowAction } from "../shared/window-action.ts";

/** The user is looking at CatKit: its window is shown and has focus. */
export const windowSeen = (): boolean => !document.hidden && document.hasFocus();

const bodies: Record<AttentionEvent["kind"], string> = {
  approval: "Needs your approval",
  finished: "Finished",
  failed: "Failed",
};

/**
 * What the desktop shows for a conversation that needs the user: its title, what happened
 * and in which pack. The tag is per conversation, so a repeat replaces the one before.
 */
export function attentionNotification({ kind, status }: AttentionEvent): {
  title: string;
  body: string;
  tag: string;
} {
  return {
    title: status.title,
    body: `${bodies[kind]} · ${status.packName}`,
    tag: `catkit:${conversationKey(status.packId, status.threadId)}`,
  };
}

/**
 * Tells the user about a conversation that needs them while CatKit is behind another window:
 * a desktop notification that opens the conversation when clicked, and a flashing
 * taskbar entry. Both stop when they come back. In a focused window, the in-app toasts
 * and marks cover it.
 */
export function startDesktopNotifications(
  registry: ConversationRegistry,
  open: (packId: string, threadId: string) => void,
  bridge: { windowAction(action: WindowAction): void },
): () => void {
  const shown = new Map<string, Notification>();
  const stopAttention = registry.onAttention((event) => {
    if (windowSeen()) return;
    const { title, body, tag } = attentionNotification(event);
    shown.get(tag)?.close();
    try {
      const notification = new Notification(title, { body, tag });
      notification.onclick = () => {
        bridge.windowAction("focus");
        open(event.status.packId, event.status.threadId);
        notification.close();
      };
      notification.onclose = () => {
        if (shown.get(tag) === notification) shown.delete(tag);
      };
      shown.set(tag, notification);
    } catch {
      // Notifications the system refuses still leave the flashing taskbar entry.
    }
    bridge.windowAction("flash");
  });
  const onFocus = () => {
    registry.windowFocused();
    for (const notification of shown.values()) notification.close();
    shown.clear();
  };
  window.addEventListener("focus", onFocus);
  return () => {
    stopAttention();
    window.removeEventListener("focus", onFocus);
  };
}
