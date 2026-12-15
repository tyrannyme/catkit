import { defineChannel, POST } from "eve/channels";
import type { PredictionTurn } from "../../src/shared/composer-prediction.ts";
import { chatThreadHeader } from "../../src/shared/chat-memory.ts";
import { knownConductorModel } from "../../src/shared/models.ts";
import { packHeader } from "../../src/shared/pack-notes.ts";
import { titleThread } from "../lib/thread-title.ts";

/** Names a conversation with a cheap model, outside any session. */
export default defineChannel({
  cors: true,
  routes: [
    POST("/catkit/v1/thread-title", async (request) => {
      const token = process.env.CATKIT_EVE_TOKEN;
      if (!token || request.headers.get("authorization") !== `Bearer ${token}`)
        return Response.json({ error: "Unauthorized." }, { status: 401 });

      const body = (await request.json().catch(() => null)) as {
        model?: unknown;
        turns?: PredictionTurn[];
        regenerate?: unknown;
      } | null;
      const model = knownConductorModel(body?.model);
      const turns = Array.isArray(body?.turns)
        ? body.turns.filter(
            (turn) =>
              (turn?.role === "user" || turn?.role === "assistant") &&
              typeof turn.text === "string",
          )
        : [];
      const packId = request.headers.get(packHeader);
      const threadId = request.headers.get(chatThreadHeader);
      if (!model || !turns.length || !packId || !threadId)
        return Response.json(
          { error: "A model, a conversation and its thread are required." },
          { status: 400 },
        );
      try {
        const title = await titleThread({
          packId,
          threadId,
          builder: model,
          turns,
          regenerate: body?.regenerate === true,
          signal: request.signal,
        });
        return Response.json({ title }, { headers: { "cache-control": "no-store" } });
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "The title failed.";
        console.warn("[catkit] Could not title the conversation:", message);
        return Response.json({ error: message }, { status: 502 });
      }
    }),
  ],
});
