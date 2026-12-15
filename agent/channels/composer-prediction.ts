import { streamText } from "ai";
import { defineChannel, POST } from "eve/channels";
import {
  predictionInstructions,
  predictionPrompt,
  predictionText,
  type PredictionTurn,
} from "../../src/shared/composer-prediction.ts";
import { backgroundModel, knownConductorModel } from "../../src/shared/models.ts";
import { chatThreadHeader } from "../../src/shared/chat-memory.ts";
import { packHeader } from "../../src/shared/pack-notes.ts";
import { recordThreadBackgroundCall } from "../../src/main/store.ts";
import { roleModel, streamErrors } from "../lib/agent-roles.ts";
import { callUsage } from "../lib/call-usage.ts";

/** Suggests the user's next message with the cheap background model, outside any session. */
export default defineChannel({
  cors: true,
  routes: [
    POST("/catkit/v1/composer-prediction", async (request) => {
      const token = process.env.CATKIT_EVE_TOKEN;
      if (!token || request.headers.get("authorization") !== `Bearer ${token}`)
        return Response.json({ error: "Unauthorized." }, { status: 401 });

      const body = (await request.json().catch(() => null)) as {
        model?: unknown;
        turns?: PredictionTurn[];
      } | null;
      const builder = knownConductorModel(body?.model);
      const model = builder && backgroundModel(builder);
      const turns = Array.isArray(body?.turns)
        ? body.turns.filter(
            (turn) =>
              (turn?.role === "user" || turn?.role === "assistant") &&
              typeof turn.text === "string",
          )
        : [];
      if (!model || !turns.length)
        return Response.json(
          { error: "A model and a conversation are required." },
          { status: 400 },
        );

      // The Codex backend only serves streamed responses.
      const errors = streamErrors();
      const started = Date.now();
      const result = streamText({
        // A suggestion should be quick and cheap: the background model, whatever the builder is.
        ...roleModel({ model, reasoning: "medium" }),
        system: predictionInstructions,
        prompt: predictionPrompt(turns),
        onError: errors.onError,
        abortSignal: request.signal,
      });
      try {
        const text = predictionText(await errors.read(result.text));
        // Counted in the thread's spend and call log, so run reports include it.
        const packId = request.headers.get(packHeader);
        const threadId = request.headers.get(chatThreadHeader);
        if (packId && threadId)
          try {
            recordThreadBackgroundCall(packId, threadId, {
              ...callUsage(model, await result.usage),
              source: "prediction",
              startedAt: new Date(started).toISOString(),
              ms: Date.now() - started,
            });
          } catch (cause) {
            console.warn("[catkit] Could not record the composer prediction's usage:", cause);
          }
        return Response.json({ text }, { headers: { "cache-control": "no-store" } });
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "The prediction failed.";
        return Response.json({ error: message }, { status: 502 });
      }
    }),
  ],
});
