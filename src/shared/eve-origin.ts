/** The relay origin a conversation talks to Eve through: the same one for a thread every time. */
export function conversationOrigin(origins: readonly string[], threadId: string): string {
  let hash = 0;
  for (const char of threadId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return origins[hash % origins.length]!;
}
