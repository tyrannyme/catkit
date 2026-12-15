import fs from "node:fs";
import path from "node:path";
import type { EvalReporter } from "eve/evals/reporters";
import {
  buildRunReport,
  mergeSessions,
  type ReportContext,
  type RunReport,
} from "../scripts/run-report-lib.ts";

/** One report over the events of every captured session, in time order. */
export function sessionsReport(
  sessions: ReadonlyArray<{ sessionId?: string | undefined; events: readonly unknown[] }>,
  context: ReportContext = {},
): RunReport {
  return buildRunReport(mergeSessions(sessions), context);
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Wall time, steps, tokens and cost beside every eval's verdict, computed from
 * the events the runner captured with scripts/run-report-lib.ts. Prints a line
 * per eval and saves efficiency.json in the run's .eve/evals artifact folder.
 */
export function efficiencyReporter(): EvalReporter {
  const cases: Array<{ id: string; verdict: string; report: RunReport }> = [];
  return {
    onRunStart() {
      cases.length = 0;
    },
    onEvalComplete(result) {
      const { sessions = [], events, sessionId } = result.result;
      const captured = sessions.length ? sessions : [{ sessionId, events }];
      const report = sessionsReport(captured, {
        run: { eval: result.id, sessionIds: [...new Set(captured.map((item) => item.sessionId))] },
      });
      cases.push({ id: result.id, verdict: result.verdict, report });
      const { time, tokens, cost } = report;
      console.log(
        `[efficiency] ${result.id} (${result.verdict}): ${seconds(time.wallMs)} wall, ` +
          `${seconds(time.modelMs)} model, ${seconds(time.toolMs)} tools, ${report.steps} steps, ` +
          `${report.toolCalls} tool calls, ${tokens.input.toLocaleString("en-US")} in / ` +
          `${tokens.output.toLocaleString("en-US")} out tokens, $${cost.totalUsd.toFixed(4)} billed, ` +
          `$${cost.apiEquivalentUsd.toFixed(4)} API-equivalent`,
      );
    },
    onRunComplete() {
      // Eve writes the run's artifacts, named by time, just before this call.
      const root = path.join(process.env.CATKIT_APP_ROOT ?? process.cwd(), ".eve/evals");
      const latest = fs.existsSync(root)
        ? fs
            .readdirSync(root)
            .filter((name) => /^\d{4}-\d\d-\d\dT/.test(name))
            .sort()
            .at(-1)
        : undefined;
      if (!latest || !cases.length) return;
      fs.writeFileSync(
        path.join(root, latest, "efficiency.json"),
        `${JSON.stringify(cases, null, 2)}\n`,
      );
    },
  };
}
