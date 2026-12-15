/**
 * The pure parts of the builder and reviewer benchmark: the build matrix, the
 * blind board's key and ratings, reviewer scoring and cost estimates. The
 * commands that run builds, reviews and Blender are in benchmark.ts and
 * eval-review.ts.
 */
import { roleChoice, type RoleChoice } from "../src/shared/agent-setup.ts";
import { apiRates, costAt, isPlanBilled, type Rates } from "../src/shared/model-pricing.ts";
import { conductorModels, knownConductorModel } from "../src/shared/models.ts";
import { reasoningLevel } from "../src/shared/reasoning.ts";

export type Verdict = "ready" | "revise";

/** `gpt-6.1-sol:high` or `claude-haiku-5-5`; a missing effort uses the provider's recommendation. */
export function parseRole(spec: string): RoleChoice {
  const at = spec.lastIndexOf(":");
  const id = at > 0 ? spec.slice(0, at) : spec;
  const effort = at > 0 ? spec.slice(at + 1) : undefined;
  const model = knownConductorModel(id);
  if (!model)
    throw new Error(
      `Unknown model ${id}. Choose from ${conductorModels.map((item) => item.id).join(", ")}.`,
    );
  if (effort !== undefined && !reasoningLevel(effort))
    throw new Error(`Unknown effort ${effort} for ${id}: use low, medium, high or xhigh.`);
  return roleChoice(model, effort);
}

export const roleSpec = (role: RoleChoice) =>
  role.reasoning ? `${role.model}:${role.reasoning}` : role.model;

/** Every chat model, each at its provider's recommended effort. */
export const allRoles = (): RoleChoice[] => conductorModels.map((item) => roleChoice(item.id));

export type MatrixRun = { id: string; builder: RoleChoice; trial: number };
export type MatrixBuilder = { role: RoleChoice; trials: number };

/** `claude-haiku-5-5@3`: a builder and its own number of trials, `trials` without one. */
export function parseBuilder(spec: string, trials: number): MatrixBuilder {
  const at = spec.lastIndexOf("@");
  return at > 0
    ? { role: parseRole(spec.slice(0, at)), trials: Number(spec.slice(at + 1)) }
    : { role: parseRole(spec), trials };
}

/**
 * Builders × their trials, trial by trial, so a matrix stopped part way has
 * compared every builder before any gets a second try.
 */
export function benchmarkMatrix(builders: MatrixBuilder[]): MatrixRun[] {
  for (const { trials } of builders)
    if (!Number.isInteger(trials) || trials < 1 || trials > 10)
      throw new Error("Trials must be a whole number from 1 to 10.");
  const unique = [...new Map(builders.map((item) => [roleSpec(item.role), item])).values()];
  if (!unique.length) throw new Error("Choose at least one builder.");
  const most = Math.max(...unique.map((item) => item.trials));
  return Array.from({ length: most }, (_, index) => index + 1).flatMap((trial) =>
    unique
      .filter((item) => item.trials >= trial)
      .map(({ role }) => ({
        id: `${roleSpec(role).replace(/[^a-z0-9.]+/gi, "-")}-t${trial}`,
        builder: role,
        trial,
      })),
  );
}

/**
 * Whether starting another billed run of a model would likely take the spend
 * past the limit, judged by that model's most expensive run so far. A model's
 * first run always starts.
 */
export function wouldExceed(spentUsd: number, modelRunsUsd: number[], limitUsd: number): boolean {
  return modelRunsUsd.length > 0 && spentUsd + Math.max(...modelRunsUsd) > limitUsd;
}

/** A Codex plan limit in an error or reply, which more runs would only repeat. */
export const usageLimitPattern =
  /usage[ _-]?limit|usage_limit_reached|insufficient_quota|quota (?:exceeded|reached)|you've hit your limit/i;

// The blind board

/** The 1–5 scale, the same for the human board and the LLM panel. */
export const scoreRubric = [
  "1 Failed: broken, or not recognisable as the subject.",
  "2 Poor: major defects (floating, broken, missing or intersecting parts) or weak resemblance to the reference.",
  "3 Borderline: clearly the subject, but visible defects or a loose match to the reference; needs another revision.",
  "4 Good: matches the reference with small flaws a player would hardly notice; would ship.",
  "5 Excellent: matches the reference closely with clean construction and no visible defects.",
] as const;

/** The 1–5 style-fit scale for subjects judged against a pack's style models. */
export const styleRubric = [
  "1 Foreign: reads as a different game's asset.",
  "2 Weak: some of the set's traits, but proportions, detail or palette clearly off.",
  "3 Close: recognisably the same family, with noticeable differences.",
  "4 Fits: would pass as part of the set, with small differences.",
  "5 Seamless: indistinguishable from the set's own models.",
] as const;

export type BoardEntry = {
  id: string;
  runId: string;
  /** Kept in the key, never on the board: the build ran past the suspicious threshold. */
  suspicious?: boolean;
};
/** Kept beside the board, never in it: which run each anonymous entry is. */
export type BoardKey = { board: string; createdAt: string; entries: BoardEntry[] };

/** Runs in a random order under anonymous IDs (K01, K02, …) that reveal nothing. */
export function blindEntries(
  runIds: string[],
  random: () => number = Math.random,
  prefix = "K",
): BoardEntry[] {
  const order = [...runIds];
  for (let index = order.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [order[index], order[other]] = [order[other]!, order[index]!];
  }
  return order.map((runId, index) => ({
    id: `${prefix}${String(index + 1).padStart(2, "0")}`,
    runId,
  }));
}

export type BoardRating = {
  id: string;
  score: number | null;
  ship: boolean | null;
  notes: string;
  /** Style fit, on boards that ask for it. */
  style?: number | null;
};
/** What the board's Export button downloads. */
export type BoardExport = {
  board: string;
  rater: string;
  exportedAt: string;
  ratings: BoardRating[];
};

/** Checks a board export against the board's key. */
export function parseBoardExport(value: unknown, key: BoardKey): BoardExport {
  const data = value as Partial<BoardExport> | null;
  if (!data || typeof data !== "object" || !Array.isArray(data.ratings))
    throw new Error("Not a board export: it has no ratings.");
  if (data.board !== key.board)
    throw new Error(`This export is for board ${data.board}, not ${key.board}.`);
  const known = new Set(key.entries.map((entry) => entry.id));
  const ratings = data.ratings.map((item, index): BoardRating => {
    const rating = item as Partial<BoardRating> | null;
    if (!rating || typeof rating.id !== "string" || !known.has(rating.id))
      throw new Error(`Rating ${index + 1} names no entry on this board.`);
    const score = rating.score ?? null;
    if (score !== null && (!Number.isInteger(score) || score < 1 || score > 5))
      throw new Error(`${rating.id}: the score must be 1 to 5.`);
    const ship = rating.ship ?? null;
    if (ship !== null && typeof ship !== "boolean")
      throw new Error(`${rating.id}: ship must be true, false or empty.`);
    const style = rating.style ?? null;
    if (style !== null && (!Number.isInteger(style) || style < 1 || style > 5))
      throw new Error(`${rating.id}: the style fit must be 1 to 5.`);
    return {
      id: rating.id,
      score,
      ship,
      notes: typeof rating.notes === "string" ? rating.notes.trim() : "",
      ...(rating.style !== undefined ? { style } : {}),
    };
  });
  return {
    board: key.board,
    rater: typeof data.rater === "string" && data.rater.trim() ? data.rater.trim() : "anonymous",
    exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : "",
    ratings,
  };
}

export type HumanRating = {
  id: string;
  runId: string;
  /** Mean over the raters who scored it. */
  score: number | null;
  /** The majority's ship call; null when nobody decided or the raters split evenly. */
  ship: boolean | null;
  /** Mean style fit over the raters who gave one. */
  style: number | null;
  notes: string[];
  raters: string[];
};

/** One rating per board entry from one or more raters' exports. */
export function mergeRatings(exports: BoardExport[], key: BoardKey): HumanRating[] {
  return key.entries.map(({ id, runId }) => {
    const given = exports.flatMap((data) =>
      data.ratings.filter((rating) => rating.id === id).map((rating) => ({ ...rating, data })),
    );
    const scores = given.flatMap((rating) => (rating.score === null ? [] : [rating.score]));
    const ships = given.flatMap((rating) => (rating.ship === null ? [] : [rating.ship]));
    const styles = given.flatMap((rating) =>
      typeof rating.style === "number" ? [rating.style] : [],
    );
    const yes = ships.filter(Boolean).length;
    const several = new Set(given.map((rating) => rating.data.rater)).size > 1;
    return {
      id,
      runId,
      score: scores.length ? mean(scores) : null,
      ship: !ships.length || yes * 2 === ships.length ? null : yes * 2 > ships.length,
      style: styles.length ? mean(styles) : null,
      notes: given.flatMap((rating) =>
        rating.notes ? [several ? `${rating.data.rater}: ${rating.notes}` : rating.notes] : [],
      ),
      raters: [...new Set(given.map((rating) => rating.data.rater))],
    };
  });
}

export const expectedVerdict = (rating: Pick<HumanRating, "ship">): Verdict | undefined =>
  rating.ship === null ? undefined : rating.ship ? "ready" : "revise";

// Scoring

export const mean = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Ranks from 1, ties sharing their mean rank. */
function ranks(values: number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const result = Array<number>(values.length);
  for (let start = 0; start < order.length;) {
    let end = start;
    while (end + 1 < order.length && order[end + 1]!.value === order[start]!.value) end++;
    for (let index = start; index <= end; index++)
      result[order[index]!.index] = (start + end) / 2 + 1;
    start = end + 1;
  }
  return result;
}

export function pearson(a: number[], b: number[]): number | null {
  if (a.length !== b.length || a.length < 3) return null;
  const ma = mean(a);
  const mb = mean(b);
  let covariance = 0;
  let va = 0;
  let vb = 0;
  for (let index = 0; index < a.length; index++) {
    covariance += (a[index]! - ma) * (b[index]! - mb);
    va += (a[index]! - ma) ** 2;
    vb += (b[index]! - mb) ** 2;
  }
  return va && vb ? covariance / Math.sqrt(va * vb) : null;
}

/** Rank correlation: do the two raters order the items the same way? Null below three items. */
export const spearman = (a: number[], b: number[]) =>
  a.length === b.length ? pearson(ranks(a), ranks(b)) : null;

/** The more common verdict, or undefined on a tie. */
export function majority(verdicts: Verdict[]): Verdict | undefined {
  const ready = verdicts.filter((verdict) => verdict === "ready").length;
  if (!verdicts.length || ready * 2 === verdicts.length) return undefined;
  return ready * 2 > verdicts.length ? "ready" : "revise";
}

export type CallTokens = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

/** One reviewer call on one case: a verdict, or a 1–5 panel score with a ship call. */
export type ReviewResult = {
  case: string;
  reviewer: string;
  run: number;
  verdict?: Verdict;
  defects?: string[];
  /** Models and references the reviewer opened with its pack tools. */
  opened?: string[];
  score?: number;
  ship?: boolean;
  /** Panel style fit, for subjects judged against a pack's style models. */
  style?: number;
  error?: string;
  judgeMs?: number;
  usage?: CallTokens;
  /** Billed per token (Claude); 0 for plan-billed models. */
  billedUsd?: number;
  /** At API prices; absent for models without published rates. */
  apiUsd?: number;
};

/** What a case should get, from the human ratings. */
export type CaseTruth = {
  case: string;
  verdict?: Verdict;
  score?: number | null;
  style?: number | null;
  /** Cases with the same geometry key show the same geometry. */
  geometry?: string;
};

export type ReviewerStats = {
  reviewer: string;
  calls: number;
  errors: number;
  /** Share of answered verdicts that were ready: how lenient it is, before any rating. */
  readyRate: number | null;
  /** Calls whose case has a human verdict. */
  judged: number;
  agreement: number | null;
  /** Said ready when the human failed it. */
  falsePasses: number;
  /** Of the calls on cases the human failed. */
  falsePassRate: number | null;
  /** Said revise when the human passed it. */
  falseFails: number;
  falseFailRate: number | null;
  /** Cases with two or more answers where every answer agreed. */
  repeatConsistency: number | null;
  /** Geometry shared by two or more cases where every case got the same majority verdict. */
  geometryConsistency: number | null;
  medianMs: number | null;
  billedUsd: number;
  /** Null when the model has no published API price. */
  apiUsd: number | null;
  /** Mean tokens per answered call, for estimates. */
  tokensPerCall: CallTokens | null;
  /** Mean models and references opened per answered verdict, when it had pack tools. */
  openedPerCall?: number;
  panel?: {
    meanScore: number;
    /** Mean absolute difference from the human score, per case. */
    mae: number | null;
    spearman: number | null;
    shipAgreement: number | null;
    /** Style fit, when the panel gave one: its mean and agreement with the human's. */
    meanStyle?: number;
    styleMae?: number | null;
    styleSpearman?: number | null;
  };
};

const share = (part: number, whole: number) => (whole ? part / whole : null);

export function reviewerStats(results: ReviewResult[], truths: CaseTruth[]): ReviewerStats[] {
  const truth = new Map(truths.map((item) => [item.case, item]));
  const reviewers = [...new Set(results.map((result) => result.reviewer))];
  return reviewers.map((reviewer) => {
    const mine = results.filter((result) => result.reviewer === reviewer);
    const answered = mine.filter((result) => !result.error);
    const verdicts = answered.filter((result) => result.verdict);
    const judged = verdicts.filter((result) => truth.get(result.case)?.verdict);
    const correct = judged.filter((result) => result.verdict === truth.get(result.case)!.verdict);
    const onFailed = judged.filter((result) => truth.get(result.case)!.verdict === "revise");
    const onPassed = judged.filter((result) => truth.get(result.case)!.verdict === "ready");
    const falsePasses = onFailed.filter((result) => result.verdict === "ready").length;
    const falseFails = onPassed.filter((result) => result.verdict === "revise").length;
    const byCase = new Map<string, Verdict[]>();
    for (const result of verdicts)
      byCase.set(result.case, [...(byCase.get(result.case) ?? []), result.verdict!]);
    const repeated = [...byCase.values()].filter((list) => list.length > 1);
    const groups = new Map<string, Array<Verdict | undefined>>();
    for (const [name, list] of byCase) {
      const geometry = truth.get(name)?.geometry;
      if (geometry) groups.set(geometry, [...(groups.get(geometry) ?? []), majority(list)]);
    }
    const shared = [...groups.values()].filter((list) => list.length > 1);
    const times = answered.flatMap((result) => (result.judgeMs ? [result.judgeMs] : []));
    const priced = mine.filter((result) => result.apiUsd !== undefined);
    const used = answered.flatMap((result) => (result.usage ? [result.usage] : []));
    const scored = answered.filter((result) => result.score !== undefined);
    const withTools = verdicts.filter((result) => result.opened);
    return {
      reviewer,
      calls: mine.length,
      errors: mine.length - answered.length,
      readyRate: share(
        verdicts.filter((result) => result.verdict === "ready").length,
        verdicts.length,
      ),
      judged: judged.length,
      agreement: share(correct.length, judged.length),
      falsePasses,
      falsePassRate: share(falsePasses, onFailed.length),
      falseFails,
      falseFailRate: share(falseFails, onPassed.length),
      repeatConsistency: share(
        repeated.filter((list) => list.every((verdict) => verdict === list[0])).length,
        repeated.length,
      ),
      geometryConsistency: share(
        shared.filter((list) => list[0] && list.every((verdict) => verdict === list[0])).length,
        shared.length,
      ),
      medianMs: times.length ? median(times) : null,
      billedUsd: mine.reduce((sum, result) => sum + (result.billedUsd ?? 0), 0),
      apiUsd: priced.length ? priced.reduce((sum, result) => sum + result.apiUsd!, 0) : null,
      tokensPerCall: used.length
        ? {
            inputTokens: mean(used.map((usage) => usage.inputTokens)),
            outputTokens: mean(used.map((usage) => usage.outputTokens)),
            cacheReadTokens: mean(used.map((usage) => usage.cacheReadTokens)),
            cacheWriteTokens: mean(used.map((usage) => usage.cacheWriteTokens)),
          }
        : null,
      ...(withTools.length
        ? { openedPerCall: mean(withTools.map((result) => result.opened!.length)) }
        : {}),
      ...(scored.length ? { panel: panelStats(scored, truth) } : {}),
    };
  });
}

function panelStats(
  scored: ReviewResult[],
  truth: Map<string, CaseTruth>,
): NonNullable<ReviewerStats["panel"]> {
  const byCase = new Map<string, number[]>();
  for (const result of scored)
    byCase.set(result.case, [...(byCase.get(result.case) ?? []), result.score!]);
  const pairs = [...byCase].flatMap(([name, scores]) => {
    const human = truth.get(name)?.score;
    return typeof human === "number" ? [{ model: mean(scores), human }] : [];
  });
  const ships = scored.filter(
    (result) => result.ship !== undefined && truth.get(result.case)?.verdict,
  );
  const styled = scored.filter((result) => result.style !== undefined);
  const styleByCase = new Map<string, number[]>();
  for (const result of styled)
    styleByCase.set(result.case, [...(styleByCase.get(result.case) ?? []), result.style!]);
  const stylePairs = [...styleByCase].flatMap(([name, styles]) => {
    const human = truth.get(name)?.style;
    return typeof human === "number" ? [{ model: mean(styles), human }] : [];
  });
  return {
    ...(styled.length
      ? {
          meanStyle: mean(styled.map((result) => result.style!)),
          styleMae: stylePairs.length
            ? mean(stylePairs.map((pair) => Math.abs(pair.model - pair.human)))
            : null,
          styleSpearman: spearman(
            stylePairs.map((pair) => pair.model),
            stylePairs.map((pair) => pair.human),
          ),
        }
      : {}),
    meanScore: mean(scored.map((result) => result.score!)),
    mae: pairs.length ? mean(pairs.map((pair) => Math.abs(pair.model - pair.human))) : null,
    spearman: spearman(
      pairs.map((pair) => pair.model),
      pairs.map((pair) => pair.human),
    ),
    shipAgreement: share(
      ships.filter(
        (result) => (result.ship ? "ready" : "revise") === truth.get(result.case)!.verdict,
      ).length,
      ships.length,
    ),
  };
}

// Prices and estimates

/** A token mix, priced as a fraction of its steps at a model's long-prompt rates. */
export type TokenProfile = CallTokens & { longShare: number };

/** API price of a token mix at a model's rates; undefined without published rates. */
export function profileUsd(model: string, profile: TokenProfile): number | undefined {
  const standard = apiRates(model, 0);
  if (!standard) return undefined;
  const long = apiRates(model, Number.MAX_SAFE_INTEGER) ?? standard;
  const at = (rates: Rates) => costAt(rates, profile);
  return at(standard) * (1 - profile.longShare) + at(long) * profile.longShare;
}

export const billedPerToken = (model: string) => !isPlanBilled(model);

export type BuildMeasure = {
  builder: string;
  wallMs: number;
  billedUsd: number;
  apiUsd: number;
  profile: TokenProfile;
};

export type Estimate = {
  model: string;
  runs: number;
  /** Measured mean per run, or the range of measured token mixes at this model's rates. */
  usdPerRun: { low: number; high: number } | null;
  usd: { low: number; high: number } | null;
  billed: boolean;
  minutes: { low: number; high: number };
  measured: boolean;
};

/**
 * Cost and time of `runs` runs per model. A measured model uses its own mean;
 * any other prices each measured run's token mix at its own rates, which only
 * bounds it: larger models usually take fewer steps but think longer.
 */
export function estimateRuns(
  measures: Array<Omit<BuildMeasure, "builder"> & { model: string }>,
  models: string[],
  runs: number,
): Estimate[] {
  const range = (values: number[]) => ({ low: Math.min(...values), high: Math.max(...values) });
  const allMinutes = measures.map((item) => item.wallMs / 60_000);
  return models.map((model) => {
    const own = measures.filter((item) => item.model === model);
    const measured = own.length > 0;
    const prices = measured
      ? [mean(own.map((item) => item.apiUsd))]
      : measures.flatMap((item) => {
          const usd = profileUsd(model, item.profile);
          return usd === undefined ? [] : [usd];
        });
    const perRun = prices.length ? range(prices) : null;
    const minutes = measured
      ? range([mean(own.map((item) => item.wallMs / 60_000))])
      : range(allMinutes);
    return {
      model,
      runs,
      usdPerRun: perRun,
      usd: perRun && { low: perRun.low * runs, high: perRun.high * runs },
      billed: billedPerToken(model),
      minutes: { low: minutes.low * runs, high: minutes.high * runs },
      measured,
    };
  });
}

// Formatting

export const usd = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "–"
    : `$${value < 1 ? value.toFixed(3) : value.toFixed(2)}`;
export const percent = (value: number | null | undefined) =>
  value === null || value === undefined ? "–" : `${Math.round(value * 100)}%`;
export const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`;

export function table(head: string[], rows: Array<Array<string | number>>): string {
  const line = (cells: Array<string | number>) => `| ${cells.join(" | ")} |`;
  return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}
