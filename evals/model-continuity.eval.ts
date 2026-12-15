import { defineEval } from "eve/evals";
import { messageForModel } from "../src/shared/models.ts";

export default defineEval({
  description:
    "The selected model survives clearing conversation history and still changes on a new explicit user selection.",
  tags: ["harness", "read-only"],
  async test(t) {
    const first = await t.send(messageForModel("gpt-6.1-sol", "Reply exactly: ready"));
    first.succeeded();
    first.event("model.started", { data: { modelId: /gpt-\d+(?:\.\d+)?-sol/ } });

    const { streamIndex } = first.session.state;
    const cleared = await t.target.fetch(`/eve/v1/session/${first.sessionId}/clear`, {
      method: "POST",
    });
    if (!cleared.ok) throw new Error(`Context clear failed (${cleared.status})`);
    const session = t.target.attach(first.sessionId, { startIndex: streamIndex });
    const clear = await session.nextTurn({ until: (event) => event.type === "context.settled" });
    clear.event("context.settled", { data: { kind: "clear", outcome: "completed" } });

    const afterClear = await session.send("Reply exactly: still here");
    afterClear.succeeded();
    afterClear.event("model.started", { data: { modelId: /gpt-\d+(?:\.\d+)?-sol/ } });

    const switched = await session.send(messageForModel("gpt-6-luna", "Reply exactly: changed"));
    switched.succeeded();
    switched.event("model.started", { data: { modelId: /gpt-6-luna/ } });
    t.usedNoTools();
    t.log(`Model continuity session: ${first.sessionId}`);
  },
});
