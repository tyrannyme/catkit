import { z } from "zod";
import { operation } from "../operation.ts";
import { isTestedModel, knownConductorModel } from "../../shared/models.ts";
import { changeSetting, endpointAddresses } from "../settings.ts";
import { shortJob } from "./packs.ts";

const perPage = 30;

export const systemOperations = [
  operation({
    name: "get_job",
    summary: "Wait for a job, and get what its call would have returned",
    description:
      "Get the result of a call that came back as a running job, waiting up to 45 seconds for it. waitSeconds: 0 says at once how far it is. Results are kept for a day.",
    kind: "read",
    listed: true,
    cli: { path: "job wait", positional: ["jobId"] },
    input: z.object({
      jobId: z.string(),
      waitSeconds: z.number().int().min(0).max(45).default(45),
    }),
    run: async ({ jobId, waitSeconds }, { services }) => ({
      data: undefined,
      job: await services.jobs.wait(jobId, waitSeconds * 1000),
    }),
  }),
  operation({
    name: "job_state",
    summary: "See at once how far a job is, or its result if it has ended",
    description:
      "See how a job stands, without waiting: how far it is while it runs, or the result its call would have returned. get_job waits for it to end.",
    kind: "read",
    cli: { path: "job show", positional: ["jobId"] },
    input: z.object({ jobId: z.string() }),
    run: async ({ jobId }, { services }) => ({
      data: undefined,
      job: await services.jobs.wait(jobId, 0),
    }),
  }),
  operation({
    name: "list_jobs",
    summary: "List the last day's jobs, newest first",
    description: "List jobs of the last day, newest first, with their state and what they saved.",
    kind: "read",
    cli: { path: "job list", positional: ["packId"] },
    input: z.object({
      packId: z.string().uuid().optional(),
      state: z.enum(["queued", "running", "done", "failed", "cancelled", "interrupted"]).optional(),
      owner: z.string().optional(),
      page: z.number().int().min(1).default(1),
    }),
    run({ packId, state, owner, page }, { services }) {
      const jobs = services.jobs
        .list()
        .filter(
          (job) =>
            (!packId || job.packId === packId) &&
            (!state || job.state === state) &&
            (!owner || job.owner === owner),
        );
      return {
        data: {
          total: jobs.length,
          jobs: jobs.slice((page - 1) * perPage, page * perPage).map(shortJob),
          ...(jobs.length > page * perPage && { nextPage: page + 1 }),
        },
      };
    },
  }),
  operation({
    name: "cancel_job",
    summary: "Stop a job",
    description:
      "Stop a queued or running job. What it saved before stays. A paid task goes on at its provider and can still be collected.",
    kind: "write",
    cli: { path: "job cancel", positional: ["jobId"] },
    input: z.object({ jobId: z.string() }),
    targets: () => [],
    run: async ({ jobId }, { services }) => ({
      data: shortJob(await services.jobs.cancel(jobId)),
    }),
  }),
  operation({
    name: "settings",
    summary: "Read the person's settings: reviews, paid work, Blender workers",
    description: "Read the person's settings. Only they change them, with `catkit settings set`.",
    kind: "read",
    cli: { path: "settings" },
    input: z.object({}),
    run: (_input, { services }) => {
      const unsettled = services.paid.unsettled().length;
      return {
        data: {
          ...services.settings(),
          endpoints: endpointAddresses(services.userData),
          spentTodayUsd: services.paid.spentToday(),
          ...(unsettled && { unsettledPayments: unsettled }),
        },
      };
    },
  }),
  operation({
    name: "change_setting",
    summary: "Change a setting, such as paid.mode or review.by",
    description: "Change one of the person's settings.",
    kind: "write",
    person: true,
    cli: { path: "settings set", positional: ["name", "value"] },
    input: z.object({
      name: z.string().describe("Such as paid.mode."),
      value: z.union([z.number(), z.string(), z.null()]).describe("The new value; null for none."),
    }),
    run: ({ name, value }, { services }) => {
      const settings = changeSetting(services.userData, name, value);
      const model = name === "review.model" && knownConductorModel(value);
      return {
        data: {
          ...settings,
          endpoints: endpointAddresses(services.userData),
          ...(model &&
            !isTestedModel(model) && {
              note: `CatKit hasn't tested ${model}. Reviewing needs vision and tool calling.`,
            }),
        },
      };
    },
  }),
  operation({
    name: "approvals",
    summary: "List paid requests that wait for your yes, or whose cost isn't on record",
    description:
      "List paid requests waiting for the person's yes, with their cost, and the newest of those that ended without their cost on record.",
    kind: "read",
    person: true,
    cli: { path: "approvals" },
    input: z.object({}),
    run: (_input, { services }) => ({
      data: {
        waiting: services.paid.waiting(),
        unsettled: services.paid.unsettled().slice(0, 20),
      },
    }),
  }),
  operation({
    name: "settle_payment",
    summary: "Record what a paid request cost, when CatKit couldn't",
    description:
      "Record what a paid request cost, as the provider's own records say, when CatKit never learned it: 0 if it wasn't charged.",
    kind: "write",
    person: true,
    cli: { path: "approvals settle", positional: ["id", "usd"] },
    input: z.object({
      id: z.string().describe("Such as spend-1a2b3c, from approvals."),
      usd: z.number().min(0).describe("Its cost in dollars."),
    }),
    run: ({ id, usd }, { services }) => {
      services.paid.settle(id, usd);
      return { data: { settled: id, spentTodayUsd: services.paid.spentToday() } };
    },
  }),
  operation({
    name: "approve",
    summary: "Approve or decline a paid request",
    description: "Approve a paid request, once and for exactly what it says, or decline it.",
    kind: "write",
    person: true,
    cli: { path: "approve", positional: ["id"] },
    input: z.object({ id: z.string(), decline: z.boolean().default(false) }),
    run: ({ id, decline }, { services }) => ({ data: services.paid.answer(id, !decline) }),
  }),
];
