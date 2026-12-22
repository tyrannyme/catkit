import fs from "node:fs";
import { getPack, recordEffectReview } from "../../main/store.ts";
import { readJson, writeJson } from "../../main/json-file.ts";
import { effectName } from "../../shared/effects.ts";
import path from "node:path";
import { z } from "zod";
import {
  recordVerdicts,
  reviewRubric,
  type ModelReview,
  type ReviewImage,
} from "../../../agent/lib/ready-review.ts";
import review from "../../../agent/tools/review.ts";
import { packFile } from "../../main/store.ts";
import { CatkitError } from "../../shared/errors.ts";
import { faceFeatures } from "../../shared/model-review.ts";
import { currentInvocation, runInvocation } from "../context.ts";
import { findNamed } from "../names.ts";
import { replyPictureBytes } from "../protocol.ts";
import { operation, type Output, type Run } from "../operation.ts";
import type { PendingReview } from "../reviews.ts";
import { rolesFor } from "../settings.ts";
import { inWorker } from "../worker.ts";

/** The saved review images, by the end of their file's name. */
const views = ["review", "contacts", "expressions", "portrait", "playback"] as const;
const shows = (image: ReviewImage, modelId: string, view: string) =>
  image.modelId === modelId && image.path.endsWith(`-${view}.png`);
/** Pictures in one answer. It names the calls that show the rest. */
const mostPictures = 6;
/** How many of these files go in one answer, which has `taken` bytes of pictures already. */
function fitting(files: string[], most: number, taken = 0): number {
  let size = taken;
  const over = files.findIndex(
    (file) => (size += fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0) > replyPictureBytes,
  );
  return Math.min(most, over < 0 ? files.length : over);
}
/** What to send first of several models: what their sheets show least of. */
const closer = ["playback", "portrait", "expressions", "contacts"] as const;

/** A name repeated in different folders is ambiguous on every page of the review. */
function reviewName(briefs: { id: string; name: string }[], id: string) {
  const { name } = briefs.find((item) => item.id === id)!;
  const key = name.normalize().toLocaleLowerCase();
  return briefs.some((item) => item.id !== id && item.name.normalize().toLocaleLowerCase() === key)
    ? id
    : name;
}

/** The call that shows one view of models in a review. */
const viewCall = (reviewId: string, models: string[], view: string) =>
  `review_view { reviewId: "${reviewId}", ${
    models.length > 1 ? `models: ${JSON.stringify(models)}` : `model: ${JSON.stringify(models[0])}`
  }, view: "${view}" }`;

/** The call that answers a review, with a place for everything it asks about each model. */
function answering({ id, candidates, briefs }: PendingReview): string {
  const verdicts = candidates.map(({ modelId, portrait }) => {
    const { name, findings = [] } = briefs.find((item) => item.id === modelId)!;
    return {
      model: name,
      verdict: "ready or revise",
      defects: ["what is wrong, and where; none for ready"],
      ...(findings.length && {
        previous: findings.map((_, index) => ({ finding: index + 1, status: "fixed or present" })),
      }),
      ...(portrait && {
        face: Object.fromEntries(faceFeatures.map((key) => [key, "clean, or defect: what"])),
      }),
    };
  });
  return `submit_review { reviewId: "${id}", verdicts: ${JSON.stringify(verdicts)} }`;
}

/** The renders of a review, its rubric and what each model is held to. */
async function handOver(pending: PendingReview, run: Run): Promise<Output> {
  const { id, packId, candidates, images, briefs, mode } = pending;
  const file = (relative: string) => packFile(packId, relative);
  const several = candidates.length > 1;
  const wanted = several
    ? [
        ...closer.flatMap((view) =>
          candidates.flatMap(({ modelId }) =>
            images.filter((image) => shows(image, modelId, view)),
          ),
        ),
        ...images.filter(({ modelId }) => !modelId),
      ]
    : images;
  const shown: { path: string; shows: string }[] = [];
  if (several) {
    const sheet = path.join(run.folder, "review.png");
    const sheets = candidates.flatMap(
      ({ modelId }) => images.find((image) => shows(image, modelId, "review")) ?? [],
    );
    await inWorker("sheet", [
      sheets.map((image) => file(image.path)),
      sheet,
      { columns: 2, width: 768, height: 512 },
    ]);
    shown.push({ path: sheet, shows: "Each model's review sheet, numbered as in models" });
  }
  const here = fitting(
    wanted.map((image) => file(image.path)),
    mostPictures - shown.length,
    shown[0] && fs.statSync(shown[0].path).size,
  );
  shown.push(
    ...wanted.slice(0, here).map((image) => ({ path: file(image.path), shows: image.label })),
  );
  const left = wanted.slice(here);
  const { references, models } = getPack(packId);
  const stored = [...references, ...models.flatMap((model) => model.references)];
  const notShown = [
    ...views.flatMap((view) => {
      const names = candidates
        .filter(({ modelId }) => left.some((image) => shows(image, modelId, view)))
        .map(({ modelId }) => reviewName(briefs, modelId));
      return names.length ? [{ view, models: names, call: viewCall(id, names, view) }] : [];
    }),
    ...left.flatMap(({ modelId, path, label }) => {
      const reference = !modelId && stored.find((item) => item.path === path);
      return reference
        ? [
            {
              view: label,
              call: `read_reference_image { packId: "${packId}", referenceId: "${reference.id}" }`,
            },
          ]
        : [];
    }),
  ];
  return {
    data: {
      reviewId: id,
      ...(pending.by === "person"
        ? {
            next: `A person decides this one: \`catkit review approve ${id}\`, or with --defects what to change.`,
          }
        : {
            next: `${notShown.length ? "See the pictures in notShown as well: these are not all of them. " : ""}Judge the renders against each brief by the rubric, or better, have a fresh subagent that didn't build them do it. Then send the answer with your verdicts filled in.`,
            answer: answering(pending),
            rubric: reviewRubric(
              mode,
              candidates.some(({ portrait }) => portrait),
            ),
          }),
      ...(pending.scope && { scope: pending.scope }),
      models: candidates.map(({ modelId, measured, portrait }, index) => {
        const { name, brief, measurements, contacts, twinOf, findings } = briefs.find(
          (item) => item.id === modelId,
        )!;
        return {
          number: index + 1,
          modelId,
          name,
          brief,
          ...measurements,
          size: measurements.size.map((metres) => +metres.toFixed(3)),
          ...(contacts?.length && {
            closeUps: contacts.map(({ kind, parts }) => `${kind}: ${parts.join(" / ")}`),
          }),
          ...(twinOf && { closeUpsOf: `${twinOf}, which has the same geometry` }),
          ...(findings?.length && { lastFindings: findings }),
          ...(measured.length && { measuredDefects: measured }),
          ...(portrait && { needsFace: true }),
          views: views.filter((view) => images.some((image) => shows(image, modelId, view))),
        };
      }),
      shown: shown.map((image) => image.shows),
      ...(notShown.length && { notShown }),
      ...(several && {
        larger: `The sheets are smaller here. ${viewCall(
          id,
          candidates.map(({ modelId }) => reviewName(briefs, modelId)),
          "review",
        )} shows them in full.`,
      }),
    },
    images: shown.map(({ path }) => ({ path })),
  };
}

/** Removes what only the studio shows: image paths, and checks that passed. */
const outcome = ({ checks, clips: _clips, ...review }: ModelReview) => ({
  ...review,
  ...(checks?.status === "fail" && { checks }),
});

const person = (owner: string) => `${owner === "shell" ? "The person" : owner}, by hand`;

export const reviewOperations = [
  operation({
    name: "review",
    summary: "Review built models or a set of particle effects",
    description:
      "For effects, pass set and effects instead of models, then submit each verdict with the effect name as model. Start a review of built models, the only way they become ready. Automatic checks run first, and models that fail them come back with their defects. The rest come back as a numbered sheet with the rubric and a reviewId: judge them, or have a fresh subagent do it, then call submit_review.",
    kind: "review",
    listed: true,
    cli: { path: "review start", positional: ["models"] },
    input: z.object({
      packId: z.string().uuid(),
      models: z
        .array(z.string().uuid())
        .min(1)
        .max(
          12,
          "Split the models into groups of up to 12. Start a separate review for each group and submit its verdicts with that group's review ID.",
        )
        .optional()
        .describe("Names or IDs."),
      set: effectName.optional(),
      effects: z.array(effectName).min(1).max(8).optional(),
      mount: z.enum(["still", "moving"]).optional(),
      scope: z.string().max(2000).default("").describe("What changed and where to look."),
      mode: z
        .enum(["ready", "blockout"])
        .default("ready")
        .describe("blockout judges only the rough shape and its plan, and changes no status."),
      by: z
        .enum(["agent", "model", "person", "off"])
        .optional()
        .describe("Who judges; the person's setting if left out, which is agent at first."),
    }),
    async run({ by: chosen, set, effects, mount, models, ...rest }, run) {
      if (set || effects) {
        if (!set || !effects || models)
          throw new Error("Give set and effects together, without models.");
        if (chosen && chosen !== "agent") throw new Error("Effect reviews use an agent verdict.");
        const version = getPack(rest.packId).effectSets?.find((s) => s.name === set)?.version;
        if (!version) throw new Error("Unknown effect set");
        const output = await run.perform("preview_effects", {
          packId: rest.packId,
          set,
          effects,
          mount,
        });
        const reviewId = "fx-" + crypto.randomUUID();
        writeJson(path.join(run.services.library, "effect-reviews", reviewId + ".json"), {
          packId: rest.packId,
          set,
          effects,
          version,
        });
        return {
          ...output,
          data: {
            ...(output.data as object),
            reviewId,
            version,
            next: "Check the silhouette, contrast, timing, seam and cost. Call submit_review with each effect name as model.",
          },
        };
      }
      if (!models) throw new Error("Give models or set and effects.");
      const input = { ...rest, models };
      const { services, owner, signal } = run;
      const settings = services.settings();
      const by = chosen ?? settings.review.by;
      let opened: string | undefined;
      const { openReview: _none, ...invocation } = currentInvocation()!;
      const judged = await runInvocation(
        {
          ...invocation,
          roles: rolesFor(settings, by),
          ...((by === "agent" || by === "person") && {
            openReview: (...[review, candidates, images]) =>
              (opened = services.reviews.open(review, candidates, images, { by, owner })),
          }),
        },
        () => review.execute(input, { abortSignal: signal } as never),
      );
      const { reviews, family } = judged as { reviews: ModelReview[]; family?: string[] };
      const settled = reviews.filter(({ awaiting }) => !awaiting).map(outcome);
      const revise = settled.some(({ verdict }) => verdict !== "ready");
      const pending = opened && (await handOver(services.reviews.read(opened), run));
      return {
        passed: !revise,
        data: {
          ...(pending && (pending.data as object)),
          ...(settled.length && { settled }),
          ...(family?.length && { family }),
        },
        ...(pending && { images: pending.images }),
      } as Output;
    },
  }),
  operation({
    name: "submit_review",
    summary: "Give the verdicts of a review",
    description:
      "Give the verdict on models from review. Approved ones become ready; the others stay in progress with their defects. A model changed since its renders is refused: review it again.",
    kind: "write",
    listed: true,
    annotations: { destructiveHint: false },
    cli: { path: "review submit", positional: ["reviewId"] },
    examples: {
      verdicts: [
        { model: "Crate", verdict: "ready" },
        { model: "Barrel", verdict: "revise", defects: ["The top hoop floats off the staves."] },
      ],
    },
    input: z.object({
      reviewId: z.string(),
      verdicts: z
        .array(
          z.object({
            model: z.string().describe("Name or ID."),
            verdict: z.enum(["ready", "revise"]),
            defects: z
              .array(z.string().max(600))
              .max(12)
              .default([])
              .describe("Every defect you see, each with where it is. None for ready."),
            previous: z
              .array(z.object({ finding: z.number().int(), status: z.enum(["fixed", "present"]) }))
              .optional()
              .describe("For each of lastFindings, by number, whether it is fixed."),
            face: z
              .object(Object.fromEntries(faceFeatures.map((key) => [key, z.string()])))
              .optional()
              .describe('For needsFace: "clean" or "defect: what is wrong" for each.'),
          }),
        )
        .min(1)
        .max(12),
      independent: z
        .boolean()
        .default(false)
        .describe("True only if you saw just the renders and didn't build these models."),
    }),
    targets: () => [],
    run({ reviewId, verdicts, independent }, { services, owner }) {
      if (/^fx-[a-f0-9-]{36}$/.test(reviewId)) {
        const file = path.join(services.library, "effect-reviews", reviewId + ".json");
        const pending = readJson<{
          packId: string;
          set: string;
          version: string;
          effects: string[];
        }>(file, "Start the review again.");
        if (
          !pending ||
          verdicts.length !== pending.effects.length ||
          !pending.effects.every((name) => verdicts.some((v) => v.model === name))
        )
          throw new Error("Submit each reviewed effect once.");
        const data = recordEffectReview(pending.packId, pending.set, pending.version, verdicts);
        fs.rmSync(file, { force: true });
        return { data, passed: verdicts.every((v) => v.verdict === "ready") };
      }
      const pending = services.reviews.read(reviewId);
      if (pending.by === "person")
        throw new CatkitError(
          "needs_person",
          "A person decides this review.",
          `Ask them to run \`catkit review approve ${reviewId}\`.`,
        );
      const given = byModel(
        pending,
        verdicts.map(({ model, ...verdict }) => [model, verdict]),
      );
      const reviewer = `${owner}, ${independent ? "independent" : "who may have built it"}`;
      return settle(services.reviews, pending, given, reviewer);
    },
  }),
  operation({
    name: "review_view",
    summary: "See a review's images at full size",
    description:
      "A review's images at full size, up to six a call: the sheets, close-ups, expressions, portraits or clips of one model, of several, or of every model in it.",
    kind: "read",
    cli: { path: "review view", positional: ["reviewId", "model", "view"] },
    input: z.object({
      reviewId: z.string(),
      model: z.string().optional().describe("Name or ID."),
      models: z
        .array(z.string())
        .min(1)
        .max(12)
        .optional()
        .describe("Names or IDs; every model in the review without model or models."),
      view: z.enum(views).default("review"),
    }),
    run({ reviewId, model, models, view }, { services }) {
      const { packId, images, briefs } = services.reviews.pictures(reviewId);
      const named = [...(models ?? []), ...(model === undefined ? [] : [model])];
      const wanted = named.length
        ? named.map((name) => findNamed(name, briefs, "model in this review"))
        : briefs;
      const available = images.filter(
        (image) => image.modelId && fs.existsSync(packFile(packId, image.path)),
      );
      const found = wanted.flatMap(({ id }) => {
        const image = available.find((item) => shows(item, id, view));
        return image ? [{ id, name: reviewName(briefs, id), path: image.path }] : [];
      });
      const without = wanted
        .filter(({ id }) => !found.some((image) => image.id === id))
        .map(({ id }) => reviewName(briefs, id));
      if (!found.length) {
        const has = views.filter((item) =>
          available.some((image) => wanted.some(({ id }) => shows(image, id, item))),
        );
        throw new CatkitError(
          "not_found",
          `${wanted.length > 1 ? "Those models have" : `${wanted[0]!.name} has`} no ${view} image in this review.`,
          has.length
            ? `There ${has.length === 1 ? "is" : "are"} ${has.join(", ")}.`
            : "No images remain for this selection.",
        );
      }
      const files = found.map((image) => packFile(packId, image.path));
      // One that is too large by itself still goes: its file is in the answer.
      const here = Math.max(1, fitting(files, mostPictures));
      const left = found.slice(here).map(({ name }) => name);
      return {
        data: {
          view,
          shown: found.slice(0, here).map(({ name }) => name),
          ...(without.length && { without }),
          ...(left.length && { notShown: left, next: viewCall(reviewId, left, view) }),
        },
        images: files.slice(0, here).map((path) => ({ path })),
      };
    },
  }),
  operation({
    name: "list_reviews",
    summary: "List reviews waiting for a verdict",
    description: "List the reviews still waiting for a verdict.",
    kind: "read",
    cli: { path: "review list", positional: ["packId"] },
    input: z.object({ packId: z.string().uuid().optional() }),
    run: ({ packId }, { services }) => ({
      data: {
        reviews: services.reviews.list(packId).map(({ id, by, owner, createdAt, ...review }) => ({
          reviewId: id,
          by,
          owner,
          createdAt,
          packId: review.packId,
          models: review.briefs
            .filter(({ id }) => review.candidates.some(({ modelId }) => modelId === id))
            .map(({ name }) => name),
        })),
      },
    }),
  }),
  operation({
    name: "approve_review",
    summary: "Decide a review yourself, as a person",
    description: "Settle a review by hand: approve its models, or say what to change.",
    kind: "write",
    person: true,
    cli: { path: "review approve", positional: ["reviewId", "models"] },
    input: z.object({
      reviewId: z.string(),
      models: z.array(z.string()).optional().describe("Only these; all of them if left out."),
      defects: z.array(z.string()).optional().describe("Send them back with these instead."),
    }),
    targets: () => [],
    run({ reviewId, models, defects = [] }, { services, owner }) {
      const pending = services.reviews.read(reviewId);
      const named = models ?? pending.candidates.map(({ modelId }) => modelId);
      // A person looking at the whole picture needn't fill in the reviewer's face form.
      const face = Object.fromEntries(faceFeatures.map((key) => [key, "clean"]));
      const given = byModel(
        pending,
        named.map((model) => [
          model,
          { verdict: defects.length ? "revise" : "ready", defects, face, previous: [] },
        ]),
      );
      return settle(services.reviews, pending, given, person(owner));
    },
  }),
];

function byModel(
  { briefs }: PendingReview,
  verdicts: [model: string, verdict: Record<string, unknown>][],
) {
  return new Map(
    verdicts.map(([model, verdict]) => [
      findNamed(model, briefs, "model in this review").id,
      verdict,
    ]),
  );
}

/** Keep every decision ahead of the detailed findings, even in a truncated reply. */
function decision(review?: ModelReview): string {
  if (!review) return "refused (no longer waiting for a verdict)";
  if (review.superseded)
    return review.supersededBy === "revision"
      ? "refused (reviewed revision no longer selected)"
      : "refused (brief, acceptance, references or style changed)";
  if (review.verdict === "ready") return "accepted ready";
  const count = review.defects.length;
  const where = review.earlierRevision ? " on the earlier revision" : "";
  return `accepted revise (${count} defect${count === 1 ? "" : "s"}${where})`;
}

function settle(
  reviews: Run["services"]["reviews"],
  pending: PendingReview,
  verdicts: Map<string, Record<string, unknown>>,
  reviewer: string,
): Output {
  const outcomes = recordVerdicts(pending, verdicts, reviewer);
  reviews.settle(
    pending.id,
    outcomes.map(({ modelId }) => modelId),
  );
  const waiting = pending.candidates.length - outcomes.length;
  return {
    passed: outcomes.every(({ verdict, superseded }) => verdict === "ready" && !superseded),
    data: {
      summary: [...verdicts.keys()].map((id) => {
        const { name } = pending.briefs.find((item) => item.id === id)!;
        const unique = !pending.briefs.some((item) => item.name === name && item.id !== id);
        const label = unique && name.length <= 80 ? name.replaceAll(/\s+/g, " ") : id;
        return `${label} — ${decision(outcomes.find((item) => item.modelId === id))}`;
      }),
      reviews: outcomes.map(outcome),
      ...(waiting && { waiting, next: "Give the other models' verdicts with the same reviewId." }),
    },
  };
}
