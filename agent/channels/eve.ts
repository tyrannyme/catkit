import { eveChannel, type EveAuthFn } from "eve/channels/eve";
import { packHeader } from "../../src/shared/pack-notes.ts";
import { chatThreadHeader } from "../../src/shared/chat-memory.ts";
import { stageChatImages } from "../lib/chat-memory.ts";

const catkitLocal: EveAuthFn = (request) => {
  const token = process.env.CATKIT_EVE_TOKEN;
  if (!token || request.headers.get("authorization") !== `Bearer ${token}`) return null;
  return {
    authenticator: "catkit-local",
    principalId: "local-owner",
    principalType: "user",
    attributes: {},
    // CatKit checks the agent it reuses is this checkout's by its info.
    allowAgentInfo: true,
    // Only scripts/eval-tool-use.mjs sets this, on an agent it starts itself: its
    // evals replace tool results with stubs. The app never does.
    ...(process.env.CATKIT_EVAL_TOOL_STUBS === "1" && { allowToolStubs: true }),
  };
};

/** Carry the pack a message belongs to, which scopes the pack notes memory. */
const withPack =
  (auth: EveAuthFn): EveAuthFn =>
  async (request) => {
    const result = await auth(request);
    const packId = request.headers.get(packHeader);
    const threadId = request.headers.get(chatThreadHeader);
    return result && packId
      ? { ...result, attributes: { ...result.attributes, packId, ...(threadId && { threadId }) } }
      : result;
  };

export default eveChannel({
  // Dev builds too: the port is on loopback, where any web page can reach it.
  auth: [withPack(catkitLocal)],
  onMessage: async (ctx, message) => {
    const auth = ctx.eve.caller;
    if (auth) await stageChatImages(auth.attributes, message);
    return { auth };
  },
  cors: true,
});
