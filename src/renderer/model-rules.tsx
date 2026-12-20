import { useEffect, useMemo, useState } from "react";
import { CircleAlert, CircleCheck, CircleX, ListChecks } from "@/icons.tsx";
import type { Pack, PackModel } from "@shared/pack.ts";
import { selectedRevision } from "@shared/pack.ts";
import { inspectGlbComplexity, type GlbComplexity } from "@shared/glb-complexity.ts";
import { checkModelRules, type ModelRuleCheck, type RuleStatus } from "@shared/model-rules.ts";
import { effectiveTriangleBudget, TRIANGLE_BUDGET_RANGE } from "@shared/triangle-budget.ts";
import { OptionalNumberField } from "./inspector-fields.tsx";
import { CapturePreview } from "./capture-preview.tsx";
import { budgetMeters } from "./model-history.ts";
import { ensureTurnaround, readModelBytes } from "./model-turnaround.ts";
import "./model-rules.css";

type State = {
  key: string;
  complexity?: GlbComplexity;
  turnaround?: string;
  turnaroundError?: string;
  error?: string;
};

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

function StatusIcon({ status }: { status: RuleStatus }) {
  if (status === "pass") return <CircleCheck size={14} aria-label="Pass" />;
  if (status === "warn") return <CircleAlert size={14} aria-label="Warning" />;
  return <CircleX size={14} aria-label="Fail" />;
}

function summary(check: ModelRuleCheck): string {
  const failed = check.rules.filter((rule) => rule.status === "fail").length;
  const warned = check.rules.filter((rule) => rule.status === "warn").length;
  if (failed) return `Fails ${failed} ${failed === 1 ? "rule" : "rules"} · warns in Releases`;
  return warned ? `Passes · ${warned} ${warned === 1 ? "warning" : "warnings"}` : "Passes";
}

/** The pack rules for the selected version, and its turnaround sheet. */
export function ModelRules({
  pack,
  model,
  onTriangleBudget,
}: {
  pack: Pack;
  model: PackModel;
  /** Saves the model's own triangle budget; null goes back to the pack's. */
  onTriangleBudget(budget: number | null): void;
}) {
  const packId = pack.id;
  const revision = selectedRevision(model);
  const key = `${packId}:${model.id}:${revision?.id ?? ""}:${model.name}`;
  const [state, setState] = useState<State>();

  useEffect(() => {
    if (!revision) return;
    let current = true;
    const update = (patch: Omit<State, "key">) => {
      if (current)
        setState((previous) => ({ ...(previous?.key === key ? previous : {}), key, ...patch }));
    };
    void (async () => {
      const bytes = await readModelBytes(packId, revision.path);
      const complexity = inspectGlbComplexity(bytes);
      update({ complexity });
      try {
        update({ turnaround: await ensureTurnaround(packId, model.id, revision, bytes) });
      } catch (cause) {
        update({ turnaroundError: message(cause) });
      }
    })().catch((cause: unknown) => update({ error: message(cause) }));
    return () => {
      current = false;
    };
  }, [key]);
  const [listOpen, setListOpen] = useState(false);
  const ready = state?.key === key ? state : undefined;
  const budget = effectiveTriangleBudget(pack, model);
  // Computed here, so a new budget re-checks without reading the model again.
  const check = useMemo(
    () =>
      ready?.complexity
        ? checkModelRules(model, ready.complexity, budget, pack.noTextures)
        : undefined,
    [
      ready?.complexity,
      model.name,
      model.acceptance?.pivot,
      model.acceptance?.grid,
      budget.triangles,
      budget.source,
      pack.noTextures,
    ],
  );

  if (!revision) return null;
  const passed = check?.rules.filter((rule) => rule.status === "pass").length ?? 0;
  // A clean check folds to one chip; anything to fix stays listed.
  const showList = check && (check.status !== "pass" || listOpen);
  const count = (value: number) => value.toLocaleString("en-US");
  return (
    <section className="model-checks" aria-label="Pack rules">
      {ready?.complexity && (
        <div className="model-meters">
          {budgetMeters(model, ready.complexity, budget).map((meter) => {
            const over = meter.max !== null && meter.value > meter.max;
            return (
              <div
                key={meter.label}
                className={`model-meter${over ? " over" : ""}`}
                title={meter.note}
              >
                <span>{meter.label}</span>
                <strong>
                  {count(meter.value)}
                  {meter.max !== null && <small> / {count(meter.max)}</small>}
                </strong>
                {meter.max !== null && (
                  <span
                    className="model-meter-bar"
                    role="meter"
                    aria-label={`${meter.label}: ${count(meter.value)} of ${count(meter.max)}`}
                    aria-valuemin={0}
                    aria-valuemax={meter.max}
                    aria-valuenow={meter.value}
                  >
                    <i style={{ width: `${Math.min(100, (meter.value / meter.max) * 100)}%` }} />
                  </span>
                )}
              </div>
            );
          })}
          {ready.complexity.dimensions && (
            <div className="model-meter">
              <span>Size</span>
              <strong
                className="model-meter-size"
                title={`${ready.complexity.dimensions.map((value) => value.toFixed(2)).join(" × ")} m (W × H × D)`}
              >
                {ready.complexity.dimensions.map((value) => value.toFixed(2)).join(" × ")}
                <small> m</small>
              </strong>
            </div>
          )}
        </div>
      )}
      <OptionalNumberField
        label="Triangle budget"
        value={model.triangleBudget}
        placeholder={`${effectiveTriangleBudget(pack, undefined).triangles.toLocaleString("en-US")} · ${pack.triangleBudget ? "pack" : "default"}`}
        min={TRIANGLE_BUDGET_RANGE[0]}
        max={TRIANGLE_BUDGET_RANGE[1]}
        onChange={onTriangleBudget}
      />
      {ready?.error ? (
        <p className="inspector-hint" role="alert">
          {ready.error}
        </p>
      ) : !check ? (
        <p className="inspector-hint">Checking the selected version…</p>
      ) : (
        <>
          <button
            type="button"
            className={`model-rules-chip ${check.status}`}
            aria-expanded={!!showList}
            disabled={check.status !== "pass"}
            onClick={() => setListOpen((value) => !value)}
          >
            <ListChecks size={13} aria-hidden="true" />
            {check.status === "pass"
              ? `${passed}/${check.rules.length} pack rules pass`
              : summary(check)}
          </button>
          {showList && (
            <ul className="model-rules-list">
              {check.rules.map((rule) => (
                <li key={rule.rule} className={rule.status}>
                  <StatusIcon status={rule.status} />
                  <div>
                    <strong>{rule.label}</strong>
                    <span>{rule.detail}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {ready?.turnaround ? (
        <CapturePreview packId={packId} path={ready.turnaround} label={`${model.name} turnaround`}>
          Turnaround · front, side, back, top
        </CapturePreview>
      ) : ready?.turnaroundError ? (
        <p className="inspector-hint" role="alert">
          Turnaround failed: {ready.turnaroundError}
        </p>
      ) : (
        check && <p className="inspector-hint">Rendering turnaround…</p>
      )}
    </section>
  );
}
