import { randomBytes } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { damagedFile, readJson, writeJson } from "../main/json-file.ts";
import { lockOwner, ownerContents, withFileLock } from "../main/pack-lock.ts";
import { CatkitError } from "../shared/errors.ts";
import { creditsToUsd, estimateToolCredits } from "../shared/tripo.ts";
import type { Charge } from "./context.ts";
import { inputHash } from "./jobs.ts";
import type { Settings } from "./settings.ts";

const approvalSchema = z.object({
  id: z.string(),
  operation: z.string(),
  /** The exact request: an approval for one prompt buys no other. */
  requestHash: z.string(),
  /** What the person reads before answering. */
  request: z.string(),
  /** Null when the provider's price isn't known beforehand. */
  usd: z.number().nullable(),
  owner: z.string(),
  state: z.enum(["waiting", "approved", "declined", "used"]),
  createdAt: z.iso.datetime(),
});
export type Approval = z.infer<typeof approvalSchema>;

const paymentSchema = z.object({
  id: z.string(),
  operation: z.string(),
  request: z.string(),
  /** What the price list says, which counts until the real cost is known. Null without a price. */
  usd: z.number().nullable(),
  owner: z.string(),
  startedAt: z.iso.datetime(),
  /** The process that runs it, as a lock file names one. */
  by: z.string(),
});
type Payment = z.infer<typeof paymentSchema>;

const paidSchema = z.looseObject({
  approvals: z.array(approvalSchema),
  /** Dollars by day, for work whose cost is known. */
  spent: z.record(z.string(), z.number().min(0)),
  /** Paid work that started and wasn't settled: it runs, or what it cost was never recorded. */
  pending: z.array(paymentSchema).default([]),
});
type PaidRecord = z.infer<typeof paidSchema>;

const day = 24 * 60 * 60 * 1000;
const today = () => new Date().toISOString().slice(0, 10);
const isToday = ({ startedAt }: Payment) => startedAt.startsWith(today());
/** Without the dust that adding fractions leaves, which could pass a limit. */
const rounded = (usd: number) => Math.round(usd * 1e6) / 1e6;
const dollars = (usd: number) => `$${usd.toFixed(2)}`;

const self = ownerContents();
/** The payments whose work runs in this process. */
const running = new Set<string>();
const isRunning = ({ id, by }: Payment) =>
  by === self ? running.has(id) : lockOwner(by) === "running";

/** Today's dollars, with what isn't settled at its listed price. */
const spentIn = ({ spent, pending }: PaidRecord) =>
  rounded(pending.filter(isToday).reduce((sum, { usd }) => sum + (usd ?? 0), spent[today()] ?? 0));

/**
 * The one rule for paid work nobody looks at first, whoever asks: why the person's permission
 * ahead of time doesn't cover a request. Undefined when it does.
 */
function uncovered(record: PaidRecord, usd: number | null, limit: number | null) {
  const pending = record.pending.filter(isToday);
  const [lost, ...more] = pending.filter((item) => !isRunning(item));
  if (lost)
    return `What ${lost.operation} cost today (${lost.id}${more.length ? `, and ${more.length} more` : ""}) was never recorded, so what is left of the day's money isn't known. The person can look it up at the provider and run \`catkit approvals settle ${lost.id} USD\`, with 0 if it wasn't charged; until then CatKit asks each time.`;
  if (limit === null) return undefined;
  const spent = spentIn(record);
  const daily = `the day's limit of ${dollars(limit)} for paid work`;
  if (spent >= limit || rounded(spent + (usd ?? 0)) > limit)
    return `It would pass ${daily}; ${dollars(spent)} is spent or running.`;
  if (usd === null) return `Its price isn't known before it runs, so it can't be held to ${daily}.`;
  if (pending.some((item) => item.usd === null))
    return `Paid work still runs whose price isn't known yet, so this can't be held to ${daily}.`;
  return undefined;
}

const costText = (usd: number | null) =>
  usd === null ? "price set by the provider" : `about $${usd.toFixed(2)}`;

const paidOff = () =>
  new CatkitError(
    "paid_off",
    "Paid generation is off in CatKit's settings.",
    "Build it in Blender instead. Only the person can turn paid work on, with `catkit settings set paid.mode ask`.",
  );

/**
 * The person's say over their money. Approvals and spending are theirs, not a
 * library's, so the record sits with their settings.
 */
export function createPaidGate(userData: string) {
  const file = path.join(userData, "paid.json");
  /** Nothing paid runs while this can't be read: what is spent, and what was agreed to, is unknown. */
  const read = (): PaidRecord => {
    const next =
      "No paid work runs until that file is corrected or deleted. Deleting it forgets what was spent today and what was approved.";
    const saved = readJson<unknown>(file, next);
    if (saved === undefined) return { approvals: [], spent: {}, pending: [] };
    const { data, error } = paidSchema.safeParse(saved);
    if (error) throw damagedFile(file, z.prettifyError(error), next);
    return data;
  };
  const change = <T>(edit: (record: PaidRecord) => T): T =>
    withFileLock(`${file}.lock`, () => {
      const record = read();
      const younger = (days: number, at: string) => Date.now() - Date.parse(at) < days * day;
      record.approvals = record.approvals.filter((item) => younger(1, item.createdAt));
      record.pending = record.pending.filter((item) => younger(30, item.startedAt));
      const result = edit(record);
      writeJson(file, record);
      return result;
    });
  /** Counts what a payment cost in its place, on the day it started. */
  const settle = (record: PaidRecord, id: string, usd: number) => {
    const at = record.pending.findIndex((item) => item.id === id);
    const [payment] = at < 0 ? [] : record.pending.splice(at, 1);
    if (payment && isToday(payment))
      record.spent = { [today()]: rounded((record.spent[today()] ?? 0) + usd) };
    return payment;
  };

  /** Follows what a payment's requests cost, and settles it when its work ends. */
  const follow = ({ id, usd }: Payment) => {
    running.add(id);
    /** Requests that left and haven't said what they cost. */
    let open = 0;
    let known = 0;
    const charge: Charge = {
      sent: () => void (open += 1),
      cost(dollars) {
        if (!(dollars >= 0)) return;
        open -= 1;
        known += dollars;
      },
    };
    const end = () => {
      running.delete(id);
      // It may have been charged and nobody knows how much: only the person can find out.
      if (open > 0 && usd === null) return;
      try {
        change((record) => settle(record, id, open > 0 ? Math.max(known, usd!) : known));
      } catch (error) {
        // The work is done and paid for, so its result must reach whoever asked.
        console.error(`[catkit] Could not record what paid request ${id} cost:`, error);
      }
    };
    return {
      charge,
      end,
      async during<T>(work: () => Promise<T>): Promise<T> {
        try {
          return await work();
        } finally {
          end();
        }
      },
    };
  };

  const find = (record: PaidRecord, id: string) => {
    const approval = record.approvals.find((item) => item.id === id);
    if (approval) return approval;
    throw new CatkitError(
      "not_found",
      `No approval ${id}. They last a day.`,
      "Run `catkit approvals` for the ones waiting.",
    );
  };

  return {
    /**
     * Lets a request run and counts it from now on, or throws what it needs. A chat has asked
     * the person itself, for this call (`approved`) or ahead of time. Undefined when it is free.
     */
    begin(
      operation: string,
      input: Record<string, unknown>,
      caller: {
        owner: string;
        paid: Settings["paid"];
        conversation?: { approved: boolean } | undefined;
      },
    ) {
      const { owner, paid, conversation } = caller;
      const credits = estimateToolCredits(operation, input);
      // Collecting a task that was paid for costs nothing.
      if (credits === 0) return undefined;
      if (paid.mode === "off") throw paidOff();
      const usd = credits === null ? null : creditsToUsd(credits);
      const requestHash = inputHash({ operation, input });
      const ahead = conversation ? !conversation.approved : paid.mode === "allow";
      // A shell's permission ahead of time is the limit itself, so without one there is none.
      const limit = paid.dailyLimitUsd ?? (conversation ? null : 0);
      const outcome = change(
        (record): { payment: Payment } | { asks?: Approval; why?: string | undefined } => {
          const run = () => {
            const payment: Payment = {
              id: `spend-${randomBytes(3).toString("hex")}`,
              operation,
              request: describe(input),
              usd,
              owner,
              startedAt: new Date().toISOString(),
              by: self,
            };
            record.pending.push(payment);
            return { payment };
          };
          if (conversation?.approved) return run();
          const earlier = conversation
            ? undefined
            : record.approvals.find(
                (item) => item.requestHash === requestHash && item.state !== "used",
              );
          if (earlier?.state === "approved") {
            earlier.state = "used";
            return run();
          }
          if (earlier?.state === "declined") {
            // Said once. Asking again later, because the person changed their mind, is a new request.
            earlier.state = "used";
            return { asks: { ...earlier, state: "declined" } };
          }
          const why = ahead ? uncovered(record, usd, limit) : undefined;
          if (ahead && !why) return run();
          if (conversation) return { why };
          if (earlier) return { asks: earlier, why };
          const approval: Approval = {
            id: `pay-${randomBytes(3).toString("hex")}`,
            operation,
            requestHash,
            request: describe(input),
            usd,
            owner,
            state: "waiting",
            createdAt: new Date().toISOString(),
          };
          record.approvals.push(approval);
          return { asks: approval, why };
        },
      );
      if ("payment" in outcome) return follow(outcome.payment);
      const { asks, why } = outcome;
      if (asks?.state === "declined")
        throw new CatkitError(
          "needs_approval",
          `The person declined this ${operation}.`,
          "Don't ask again unless they bring it up.",
        );
      throw new CatkitError(
        "needs_approval",
        `${operation} costs money (${costText(usd)}) and waits for the person's yes.${why ? ` ${why}` : ""}`,
        asks
          ? `Ask them to run \`catkit approve ${asks.id}\`, then make the same call again.`
          : "Make the same call again: CatKit then asks them here.",
        asks && { approvalId: asks.id, usd, request: asks.request, ...(why && { why }) },
      );
    },
    /** Why a chat must ask for this request although the person allowed paid work ahead of time. */
    asksFor(operation: string, input: Record<string, unknown>, paid: Settings["paid"]) {
      const credits = estimateToolCredits(operation, input);
      if (credits === 0 || paid.mode === "off") return undefined;
      return uncovered(read(), credits === null ? null : creditsToUsd(credits), paid.dailyLimitUsd);
    },
    waiting: () =>
      read().approvals.filter(
        (item) => item.state === "waiting" && Date.now() - Date.parse(item.createdAt) < day,
      ),
    answer: (id: string, approve: boolean) =>
      change((record) => {
        const approval = find(record, id);
        if (approval.state === "used")
          throw new CatkitError("conflict", `${id} was already used. Each approval runs one call.`);
        approval.state = approve ? "approved" : "declined";
        return approval;
      }),
    /** Work that ended without its cost on record, newest first. */
    unsettled: () =>
      read()
        .pending.filter((item) => !isRunning(item))
        .map(({ by: _by, ...item }) => item)
        .reverse(),
    /** Records what the person found that it cost. */
    settle: (id: string, usd: number) =>
      change((record) => {
        const payment = record.pending.find((item) => item.id === id);
        if (!payment)
          throw new CatkitError(
            "not_found",
            `No payment ${id} waits for its cost.`,
            "Run `catkit approvals` for those that do.",
          );
        if (isRunning(payment))
          throw new CatkitError(
            "conflict",
            `${id} still runs. CatKit records what it costs when it ends.`,
          );
        settle(record, id, usd);
      }),
    spentToday: () => spentIn(read()),
  };
}

export type PaidGate = ReturnType<typeof createPaidGate>;

function describe(input: Record<string, unknown>): string {
  return Object.entries(input)
    .filter(([key, value]) => value != null && key !== "userPrompt")
    .map(([key, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value);
      return `${key}: ${text.length > 400 ? `${text.slice(0, 400)}…` : text}`;
    })
    .join("\n");
}
