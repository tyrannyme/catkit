import { useEffect, useSyncExternalStore } from "react";
import {
  conversationKey,
  createRegistry,
  type ConversationStatus,
} from "./conversation-registry.ts";
import { windowSeen } from "./desktop-notifications.ts";
import { readPack } from "./pack-read.ts";

export * from "./conversation-registry.ts";

/** The app's registry, reading packs and keeping its list in browser storage. */
export const conversations = createRegistry({
  getPack: readPack,
  seen: windowSeen,
  storage: () => localStorage,
});

/** Shows the conversation in the chat panel and returns its runner's API once it has one. */
export function useVisibleConversation<T>(packId: string, threadId: string): T | null {
  const key = conversationKey(packId, threadId);
  useEffect(() => conversations.show(packId, threadId), [packId, threadId]);
  return useSyncExternalStore(
    (listener) => {
      const unsubscribeApi = conversations.subscribeApi(key, listener);
      const unsubscribeLive = conversations.subscribeLive(listener);
      return () => {
        unsubscribeApi();
        unsubscribeLive();
      };
    },
    () => conversations.api(key) as T | null,
  );
}

export function useConversationStatuses(): ConversationStatus[] {
  return useSyncExternalStore(conversations.subscribeStatus, conversations.statuses);
}
