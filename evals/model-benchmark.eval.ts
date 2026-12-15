import fs from "node:fs";
import path from "node:path";
import { defineEval } from "eve/evals";
import { eveMessageBody } from "../src/shared/chat-message.ts";
import { chatThreadContext, activeChatThread } from "../src/shared/chat-threads.ts";
import { continuationMessage, unfinishedModels } from "../src/shared/chat-continuation.ts";
import { packHeader } from "../src/shared/pack-notes.ts";
import { sampleFixtures, selectedRevision } from "../src/shared/pack.ts";
import { defaultRoles, defaultReviewer, rolesContext } from "../src/shared/agent-setup.ts";
import {
  addFixture,
  addReference,
  createPack,
  getPack,
  readModelBytes,
  updateModel,
  updatePack,
} from "../src/main/store.ts";
import { renderBlenderPreview } from "../agent/lib/blender-preview.ts";
import { glbExpressions } from "../src/shared/glb-clips.ts";
import { parseRole, roleSpec } from "../scripts/benchmark-lib.ts";
import { runReviews, type ReportEvent } from "../scripts/run-report-lib.ts";
import { renderStage } from "../scripts/stage-render.ts";
import { sessionsReport } from "./efficiency.ts";

/**
 * One benchmark subject built from scratch in a fresh pack the way a person would ask
 * for it in chat. Pick the subject with CATKIT_BENCHMARK_SUBJECT, the builder with
 * CATKIT_BENCHMARK_MODEL (`model[:effort]`, the default builder) and the reviewer
 * with CATKIT_BENCHMARK_REVIEWER (Sol at high by default); both travel in
 * the message like the chat's agent setup. A subject with a reference gets it as
 * a pack reference first, as if added in the Pack inspector. Concept-image
 * approvals are granted, as the user would in the app, unless the subject supplies
 * its target and rejects them. One automatic follow-up is sent like the chat's.
 * A style subject gets Kenney Fantasy Town models instead, named as the style
 * reference in the pack style. CATKIT_BENCHMARK_MINUTES caps the run's wall time:
 * at the limit the turn is cancelled and the run kept as timed out.
 * The selected GLB, its review sheet and close-ups (and for a style subject the
 * model staged beside Kenney models), the reviews the builder got and the run
 * report are written to CATKIT_BENCHMARK_OUT/<round>/<subject>.
 * scripts/benchmark.ts runs it as a matrix of builders and trials.
 */
type Subject = {
  request: string;
  /** Appended to the request: the quality bar. */
  quality?: string;
  reference?: { name: string; file: string };
  /** Answer to paid concept-image approvals. */
  images?: "approve" | "reject";
  /** Bundled Kenney fixtures added as models first: the pack's style reference. */
  samples?: Array<(typeof sampleFixtures)[number]["file"]>;
};

const polished =
  "It should look right at home in a polished big-studio 3D platformer, in both detail and visual quality.";

const ps1 =
  "It should look like it came from a PlayStation 1 game, like the PS1-style horror games made today.";

export const subjects: Record<string, Subject> = {
  chest: {
    request: "Make a wooden treasure chest with metal bands and a lock, about knee height.",
    quality: polished,
  },
  mushroom: {
    request: "Make a big spotted mushroom, about as tall as a person.",
    quality: polished,
  },
  creature: {
    request: "Make a small round beetle-like critter with stubby legs, about knee height.",
    quality: polished,
  },
  key: {
    request: "Make a golden key collectible, about half a metre long, standing upright.",
    quality: polished,
  },
  // The builder benchmark's target: one piece every builder makes from the same concept.
  knight: {
    request:
      "Model the Knight from this pack's chess concept as a single game-ready chess piece, about 10 cm tall. Match the concept's knight: the faceted horse head with its ears, muzzle and mane, the neck, the collar ring and the round stepped base, in the same flat-shaded low-poly style and pastel pink colour.",
    reference: { name: "Chess knight concept", file: "references/chess-knight-concept.png" },
    images: "reject",
  },
  // The style benchmark: no concept, so the look has to come from the Kenney models.
  well: {
    request:
      "Using this pack's Kenney Fantasy Town models as the style reference, model a village well that belongs in the same set: a round stone base, two wooden posts with a small gabled roof, a crank and a bucket on a rope. Match Kenney's proportions, bevels, flat-shaded faces and palette.",
    samples: ["tree.glb", "cart.glb", "lantern.glb", "rock-large.glb"],
    images: "reject",
  },
  // The PS1 benchmark: a prop and a character with no concept, so the look comes from the brief.
  "gas-pump": {
    request:
      "Make a 1990s gas station fuel pump for a survival horror game, about 1.8 m tall: a boxy body with a price display, a hose and nozzle hanging on its side, and worn, dirty decals.",
    quality: ps1,
    images: "reject",
  },
  doll: {
    request:
      "Make a creepy porcelain doll for a survival horror game, about 60 cm tall, standing in a frilly dress, with a cracked painted face and glassy eyes.",
    quality: ps1,
    images: "reject",
  },
  // The expression benchmark: a painted face that must change, so a blink has to read.
  expressive: {
    request:
      "Make a chibi village girl for a platformer, about a metre tall, with big painted eyes, a small painted mouth, short auburn hair and a green dress. Game code will drive her face, so she needs expressions: both eyes blink together and one at a time, an open talking mouth, happy and angry. Add an idle clip where she breathes and blinks once, and a talk clip where her mouth opens and closes.",
    quality: polished,
    images: "reject",
  },
  // The same on a faceted head with a tight budget, where patches must follow the facets.
  "expressive-low": {
    request:
      "Make a goblin scout for a stylized low-poly game, about 80 cm tall and at most 2,000 triangles, flat-shaded with visible facets, big pointed ears, a leather tunic and a painted face. Game code will drive the face, so it needs expressions: both eyes blink, an open talking mouth and angry. Add an idle clip where it breathes and blinks once.",
    images: "reject",
  },
  // The kit benchmark: pieces that must pivot off centre and meet on a grid.
  kit: {
    request:
      "Make a small modular stone wall kit for a fantasy town builder, on a 2 m grid and 3 m tall: a straight wall, an outer corner, a wall with a doorway, a wooden door that swings on its hinge inside that doorway, and an iron wall lamp that mounts on a wall. Pieces must meet without gaps when placed on the grid. Stage them together as a little building in the playground.",
    images: "reject",
  },
};

export default defineEval({
  description: "Build one benchmark subject from scratch and save its renders and run report.",
  tags: ["live-app", "blender", "vision", "mutating", "paid-images"],
  timeoutMs: 240 * 60_000,
  async test(t) {
    const root = process.env.CATKIT_APP_ROOT ?? process.cwd();
    process.env.CATKIT_APP_ROOT ??= root;
    process.env.CATKIT_DATA_DIR ??= path.join(root, ".catkit-data", "packs-data");
    const subject = process.env.CATKIT_BENCHMARK_SUBJECT ?? "chest";
    const brief = subjects[subject];
    if (!brief) throw new Error(`Unknown subject ${subject}.`);
    const builder = parseRole(process.env.CATKIT_BENCHMARK_MODEL ?? "gpt-6.3-astra");
    const reviewer = process.env.CATKIT_BENCHMARK_REVIEWER
      ? parseRole(process.env.CATKIT_BENCHMARK_REVIEWER)
      : defaultReviewer;
    const round = process.env.CATKIT_BENCHMARK_ROUND ?? "round";
    const out = path.join(
      process.env.CATKIT_BENCHMARK_OUT ?? path.join(root, ".catkit-data", "benchmark-runs"),
      round,
      subject,
    );
    fs.mkdirSync(out, { recursive: true });

    const { id: packId } = createPack(`Benchmark ${round} ${subject}`);
    if (brief.reference) {
      const image = fs.readFileSync(path.join(root, brief.reference.file)).toString("base64");
      addReference(packId, brief.reference.name, image, "image/png");
    }
    const fixtureRoot = path.join(root, "fixtures");
    if (brief.samples) {
      for (const file of brief.samples) {
        const pack = addFixture(packId, file, fixtureRoot);
        updateModel(packId, pack.models.at(-1)!.id, {
          brief: "Kenney Fantasy Town Kit model (CC0): part of this pack's style reference.",
        });
      }
      const names = brief.samples.map(
        (file) => sampleFixtures.find((item) => item.file === file)!.name,
      );
      updatePack(packId, {
        styleNotes: `Style reference: the Kenney Fantasy Town Kit models in this pack (${names.join(", ")}). New models belong in the same set: match their proportions, bevels, flat-shaded faces and palette.`,
      });
    }
    const given = new Set(getPack(packId).models.map((item) => item.id));
    const request = brief.quality ? `${brief.request} ${brief.quality}` : brief.request;
    const headers = { [packHeader]: packId };
    // What the chat composer sends with every message for this agent setup.
    const composer = {
      ...(builder.reasoning ? { reasoning: builder.reasoning } : {}),
      roles: rolesContext({ ...defaultRoles, builder, reviewer }),
    };
    // Each message names its turn, as CatKit's do, so the turn's revisions carry it.
    const body = (text: string, turnId: string) => {
      const pack = getPack(packId);
      return eveMessageBody(builder.model, text, [], {
        ...chatThreadContext(pack, activeChatThread(pack), []),
        ...composer,
        catkitTurnId: turnId,
      }).message;
    };
    const answer = new RegExp(
      brief.images === "reject" ? "cancel|reject|deny|decline" : "approve|allow|yes",
      "i",
    );
    // Answer concept-image approvals until the turn ends without asking.
    const settle = async (turn: Awaited<ReturnType<typeof t.send>>) => {
      const open = () => turn.interactions.filter((item) => item.status === "open");
      for (let asked = 0; open().length && asked < 6; asked++) {
        const responses = open().map(({ interactionId, request }) => {
          const text = (item: { id: string; label?: string }) => `${item.id} ${item.label ?? ""}`;
          // A question, such as whether to make a concept image first, gets the answer
          // that goes on without paying when the subject declines images.
          const option =
            request.kind === "approval" || brief.images !== "reject"
              ? request.options?.find((item) => answer.test(item.id))
              : (request.options?.find(
                  (item) =>
                    /proceed|without|direct|skip|continue|\bno\b/i.test(text(item)) &&
                    !/generate|paid/i.test(text(item)),
                ) ?? request.options?.find((item) => !/generate|concept|paid/i.test(text(item))));
          if (!option) throw new Error(`Unexpected input request: ${JSON.stringify(request)}`);
          return { interactionId, optionId: option.id };
        });
        turn = await turn.session.respond(responses, { headers });
      }
      return turn;
    };

    const started = Date.now();
    // One session for the request and its follow-up; its events outlive a failed turn.
    const session = await t.session();
    let turn: Awaited<ReturnType<typeof settle>> | undefined;
    let followUp = false;
    let failure: string | undefined;
    // At the limit the active turn is cancelled; what the pack holds then is the result.
    const limitMinutes = Number(process.env.CATKIT_BENCHMARK_MINUTES) || 0;
    let timedOut = false;
    const limit = limitMinutes
      ? setTimeout(() => {
          timedOut = true;
          session.cancel().catch(() => {});
        }, limitMinutes * 60_000)
      : undefined;
    try {
      const turnId = crypto.randomUUID();
      turn = await settle(await session.send(body(request, turnId), { headers }));
      const unfinished = unfinishedModels(getPack(packId), turnId);
      if (unfinished.length && !timedOut) {
        followUp = true;
        turn = await settle(
          await session.send(body(continuationMessage(unfinished), crypto.randomUUID()), {
            headers,
          }),
        );
      }
    } catch (cause) {
      // An agent failure is part of the result: keep what the builder made so far.
      if (!timedOut) failure = cause instanceof Error ? cause.message : String(cause);
    } finally {
      clearTimeout(limit);
    }
    const evalMs = Date.now() - started;
    // A turn whose session failed, such as a provider error, returns rather than throws.
    const failed = (session.events as unknown as ReportEvent[]).findLast(
      (event) => event.type === "session.ended" && event.data?.outcome === "failed",
    );
    if (!timedOut)
      failure ??=
        failed && String(failed.data?.error?.message ?? failed.data?.error?.code ?? "failed");

    // The run's record is written whatever the outcome, so a failed build still counts.
    const pack = getPack(packId);
    // The style models were there before the request; the result is a model the builder made.
    const built = pack.models.find((item) => !given.has(item.id) && selectedRevision(item));
    const events = session.events as unknown as ReportEvent[];
    const report = sessionsReport([{ sessionId: session.id, events }], {
      run: { subject, builder: roleSpec(builder), reviewer: roleSpec(reviewer), packId },
      models: pack.models,
    });
    fs.writeFileSync(path.join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    const record = {
      subject,
      builder: roleSpec(builder),
      reviewer: roleSpec(reviewer),
      request,
      packId,
      sessionId: session.id,
      followUp,
      evalMs,
      status: built?.status ?? "none",
      ...(failure ? { error: failure } : {}),
      ...(timedOut ? { timedOut: true, limitMinutes } : {}),
      reviews: runReviews(events),
      reply: turn?.reply,
    };
    const write = (extra: Record<string, unknown>) =>
      fs.writeFileSync(
        path.join(out, "run.json"),
        `${JSON.stringify({ ...record, ...extra }, null, 2)}\n`,
      );
    write({});
    if (!failure && !timedOut) turn!.succeeded();
    if (!built) throw new Error(failure ?? "The agent saved no model revision.");

    const bytes = readModelBytes(packId, built.id);
    fs.writeFileSync(path.join(out, `${subject}.glb`), bytes);
    // What the reviewer sees, so a human-rated run can become a reviewer case.
    const sheets = [];
    for (const view of ["review", "contacts"] as const) {
      const render = await renderBlenderPreview({ model: bytes, userPrompt: request, view });
      fs.writeFileSync(path.join(out, `${view}.png`), Buffer.from(render.previewBase64, "base64"));
      sheets.push(render);
    }
    const [review, contacts] = sheets;
    const expressions = glbExpressions(bytes);
    if (expressions.length) {
      const render = await renderBlenderPreview({
        model: bytes,
        userPrompt: request,
        view: "expressions",
      });
      fs.writeFileSync(
        path.join(out, "expressions.png"),
        Buffer.from(render.previewBase64, "base64"),
      );
    }
    // A style result is judged in the set it should belong to.
    if (brief.samples)
      fs.writeFileSync(path.join(out, "stage.png"), await renderStage(bytes, fixtureRoot));
    write({
      modelId: built.id,
      brief: built.brief,
      revisions: built.revisions.length,
      triangles: review!.report.triangles,
      materials: review!.report.materials.length,
      size: review!.report.bounds.size,
      expressions,
      contacts: contacts!.contactLayout?.panels.map(({ kind, parts }) => ({ kind, parts })) ?? [],
    });
    const { time, cost } = report;
    t.log(
      `Pack ${packId}; model ${built.id} (${built.status}); session ${session.id}; ` +
        `${Math.round(time.wallMs / 1000)} s wall, $${cost.totalUsd.toFixed(3)} billed, ` +
        `$${cost.apiEquivalentUsd.toFixed(3)} API-equivalent`,
    );
    t.log(turn?.reply ?? "No message returned");
    if (failure) throw new Error(`The session failed: ${failure}`);
  },
});
