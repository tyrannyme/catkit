import { defineEval } from "eve/evals";
import { satisfies } from "eve/evals/expect";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { conductorModelId } from "../src/shared/models.ts";

export default defineEval({
  description:
    "A real model sees the existing playground, then sees it again after a durable turn boundary.",
  tags: ["live-app", "vision", "read-only"],
  async test(t) {
    const packId = process.env.CATKIT_EVAL_PACK_ID;
    if (!packId || !/^[a-f0-9-]{36}$/.test(packId))
      throw new Error("Set CATKIT_EVAL_PACK_ID to an existing pack with a staged scene.");
    const context = {
      catkitPackId: packId,
      ...(process.env.CATKIT_EVAL_SCENE_ID
        ? { selectedSceneId: process.env.CATKIT_EVAL_SCENE_ID }
        : {}),
    };
    const model = conductorModelId(process.env.CATKIT_EVAL_MODEL ?? "gpt-6-luna");
    const message = (text: string) => eveMessageBody(model, text, [], context).message;
    const first = await t.send(
      message(
        "Look at the existing scene in this pack and describe three concrete visible details, including its focal subject. This is a read-only review: do not edit assets or settings, move the camera, or save a capture.",
      ),
    );
    first.succeeded();
    first.calledTool("pack_context");
    first.calledTool("playground_context", {
      output: (value) =>
        typeof value === "object" &&
        value !== null &&
        "base64" in value &&
        typeof value.base64 === "string" &&
        value.base64.length > 100,
    });
    const second = await first.session.send(
      message(
        "Look at the scene again. Name the most valuable visual improvement and explain which visible detail makes you choose it. Keep this review read-only.",
      ),
    );
    second.succeeded();
    second.calledTool("playground_context");
    t.check(
      second.reply,
      satisfies(
        (value) => typeof value === "string" && value.length > 60,
        "visual review contains an explanation",
      ),
    );
    t.noFailedCalls();
    t.maxToolCalls(10);
    for (const tool of [
      "arrange_playground",
      "ground_playground",
      "set_playground_camera",
      "capture_playground",
      "blender_create_model",
      "blender_refine_model",
      "edit_model",
      "plan_model",
      "manage_playground_scene",
      "add_sample_model",
      "save_style",
      "generate_reference_image",
    ])
      t.notCalledTool(tool);
    t.log(`Review model: ${model}; session: ${second.sessionId}`);
    t.log(second.reply ?? "No review returned");
  },
});
