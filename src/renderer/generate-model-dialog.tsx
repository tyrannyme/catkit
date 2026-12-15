import { useState } from "react";
import { Box, Coins, Wallet, X } from "@/icons.tsx";
import type { Pack } from "@shared/pack.ts";
import {
  creditsToUsd,
  defaultTripoModel,
  estimateGenerationCredits,
  formatCredits,
  isPSeries,
  tripoGenerationModels,
  tripoSpendCheck,
  type TripoTextureQuality,
} from "@shared/tripo.ts";
import {
  generationPlan,
  startingFaceLimit,
  tripoFaceLimitRange,
  tripoVersion3,
  type TripoView,
} from "@shared/tripo-generation.ts";
import { budgetSourceLabel, effectiveTriangleBudget } from "@shared/triangle-budget.ts";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import { Modal } from "./modal.tsx";
import { generations, type ModelRequest } from "./generations.ts";
import { ReferencePicker } from "./reference-picker.tsx";
import { useTripoBalance } from "./tripo-balance.ts";
import "./generate-dialog.css";

type Source = "text" | "image" | "multiview";

const sources: Array<{ value: Source; label: string; hint: string }> = [
  { value: "text", label: "Text prompt", hint: "Describe the shape, material and style." },
  { value: "image", label: "One image", hint: "A clear subject on a clean background." },
  { value: "multiview", label: "Multiview", hint: "A front view plus at least one other." },
];

const views: Array<{ value: TripoView; label: string }> = [
  { value: "front", label: "Front" },
  { value: "left", label: "Left" },
  { value: "back", label: "Back" },
  { value: "right", label: "Right" },
];

const versionLabels: Record<string, string> = {
  "P2-20260801": "P2 · game topology (about 110 credits)",
  "P1-20260311": "P1 · low-poly (about 110 credits)",
  "v3.1-20260211": "v3.1 · high-detail sculpt",
  "v3.0-20250812": "v3.0 · textured",
  "v2.5-20250123": "v2.5 · older, standard texture only",
};

const qualityLabels: Record<TripoTextureQuality, string> = {
  standard: "Standard",
  detailed: "Detailed (+10 credits)",
  extreme: "Extreme 8K (+20 credits)",
};

/**
 * Generate with Tripo: a 3D model from a prompt, an image or several views, saved as a new
 * revision of this model (or as a new model) with its provenance. Generate is the approval:
 * the credits and the live balance are here, and Generate is off when the balance is short.
 */
export function GenerateModelDialog({
  pack,
  modelId,
  tripoConnected,
  onClose,
  onOpenSettings,
}: {
  pack: Pack;
  /** The model that receives the revision; null makes a new one. */
  modelId: string | null;
  tripoConnected: boolean;
  onClose(): void;
  onOpenSettings(): void;
}) {
  const target = modelId ? pack.models.find((item) => item.id === modelId) : undefined;
  const budget = effectiveTriangleBudget(pack, target);
  const [name, setName] = useState("");
  const [source, setSource] = useState<Source>("text");
  const [prompt, setPrompt] = useState(target?.brief ?? "");
  const [image, setImage] = useState<string | null>(null);
  const [viewIds, setViewIds] = useState<Partial<Record<TripoView, string>>>({});
  const [activeView, setActiveView] = useState<TripoView>("front");
  const [model, setModel] = useState<string>(defaultTripoModel);
  const [texture, setTexture] = useState(true);
  const [quality, setQuality] = useState<TripoTextureQuality>("standard");
  // Null follows the budget; a typed value is kept and clamped to the version's range.
  const [faceText, setFaceText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [balance] = useTripoBalance(tripoConnected);

  const version3 = tripoVersion3(model);
  const [low, high] = tripoFaceLimitRange(model, false);
  const auto = startingFaceLimit(budget.triangles, model);
  const typed = faceText === null ? null : Number(faceText.replace(/[,\s]/g, ""));
  const faceLimit = typed === null ? auto : typed;
  const effectiveQuality = texture && version3 ? quality : "standard";
  const viewList = views.flatMap(({ value }) =>
    viewIds[value] ? [{ view: value, referenceId: viewIds[value]! }] : [],
  );
  const request: ModelRequest = {
    packId: pack.id,
    modelId: target?.id ?? null,
    ...(target ? {} : { name: name.trim() }),
    source,
    ...(source === "text" ? { prompt: prompt.trim() } : {}),
    ...(source === "image" && image ? { referenceId: image } : {}),
    ...(source === "multiview" ? { views: viewList } : {}),
    model,
    texture,
    textureQuality: effectiveQuality,
    faceLimit,
    threadId: pack.activeThreadId ?? null,
  };
  const credits = estimateGenerationCredits({
    source,
    model,
    texture,
    textureQuality: effectiveQuality,
    detailedGeometry: false,
    quad: false,
    smartLowPoly: false,
    generateParts: false,
  });
  // The same checks the agent's tool makes before anything is paid.
  let invalid: string | null = null;
  try {
    if (!target && !name.trim()) throw new Error("Name the new model.");
    generationPlan({ ...request, ...(source === "text" ? { prompt: prompt.trim() } : {}) }, budget);
    if (!Number.isInteger(faceLimit)) throw new Error("The triangle limit is a whole number.");
  } catch (cause) {
    invalid = cause instanceof Error ? cause.message : String(cause);
  }
  const spend = balance.status === "ready" ? tripoSpendCheck(balance.balance, credits) : null;
  const blocked = !tripoConnected
    ? "Connect Tripo in Settings → Connections to generate 3D models."
    : spend?.short
      ? `Not enough credits: ${formatCredits(balance.status === "ready" ? balance.balance.balance : 0)} left, this needs about ${credits}. Add credits at the Tripo console.`
      : null;

  const chosen: Record<string, string> =
    source === "image"
      ? image
        ? { [image]: "Image" }
        : {}
      : Object.fromEntries(
          viewList.map(({ view, referenceId }) => [
            referenceId,
            views.find((item) => item.value === view)!.label,
          ]),
        );

  function pick(referenceId: string): void {
    if (source === "image") {
      setImage(image === referenceId ? null : referenceId);
      return;
    }
    const existing = views.find(({ value }) => viewIds[value] === referenceId);
    if (existing) {
      setViewIds({ ...viewIds, [existing.value]: undefined });
      setActiveView(existing.value);
      return;
    }
    setViewIds({ ...viewIds, [activeView]: referenceId });
    const next = views.find(({ value }) => !viewIds[value] && value !== activeView);
    if (next) setActiveView(next.value);
  }

  async function generate(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await generations.startModel(request);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  const problem = error ?? blocked ?? (invalid && sourceReady(invalid) ? invalid : null);

  return (
    <Modal label="Generate with Tripo" className="generate-modal" onClose={onClose}>
      <form
        className="generate-form"
        // A paid run starts from the Generate button or Ctrl+Enter, never from Enter in a field.
        onSubmit={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey) &&
            !invalid &&
            !blocked &&
            !busy
          ) {
            event.preventDefault();
            void generate();
          }
        }}
      >
        <header className="generate-head">
          <span className="generate-icon">
            <Box size={20} aria-hidden="true" />
          </span>
          <div>
            <h2>Generate with Tripo</h2>
            <span>
              {target ? (
                <>
                  Adds a version to <b>{target.name}</b>
                </>
              ) : (
                "Creates a new model"
              )}
            </span>
          </div>
          <button type="button" className="generate-close" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="generate-body">
          {!target && (
            <div className="generate-field">
              <label htmlFor="generate-model-name">Model name</label>
              <input
                id="generate-model-name"
                autoFocus
                maxLength={120}
                placeholder="e.g. Red fox"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
          )}
          <div className="generate-field">
            <label id="generate-source-label">Source</label>
            <div
              className="generate-segmented"
              role="radiogroup"
              aria-labelledby="generate-source-label"
            >
              {sources.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={source === item.value}
                  onClick={() => setSource(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <small className="generate-hint">
              {sources.find((item) => item.value === source)!.hint}
            </small>
          </div>
          {source === "text" ? (
            <div className="generate-field">
              <label htmlFor="generate-tripo-prompt">Prompt</label>
              <textarea
                id="generate-tripo-prompt"
                autoFocus={Boolean(target)}
                rows={3}
                maxLength={1024}
                placeholder="A low-slung red fox, painterly, standing"
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </div>
          ) : (
            <div className="generate-field">
              <div className="generate-label-row">
                <label>{source === "image" ? "Reference image" : "Views"}</label>
                <small>
                  {source === "image"
                    ? image
                      ? "1 chosen"
                      : "Choose one"
                    : `${viewList.length} of 4 · front required`}
                </small>
              </div>
              {source === "multiview" && (
                <div className="generate-views" role="radiogroup" aria-label="View to fill">
                  {views.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      role="radio"
                      aria-checked={activeView === item.value}
                      data-filled={Boolean(viewIds[item.value])}
                      onClick={() => setActiveView(item.value)}
                    >
                      {item.label}
                      {item.value === "front" && " *"}
                    </button>
                  ))}
                </div>
              )}
              <ReferencePicker
                pack={pack}
                label={source === "image" ? "Reference image" : "View images"}
                badges={chosen}
                full={source === "image" ? image !== null : viewList.length >= 4}
                onPick={pick}
              />
            </div>
          )}
          <div className="generate-row">
            <div className="generate-field">
              <label id="generate-version-label">Tripo version</label>
              <Select value={model} onValueChange={setModel}>
                <SelectTrigger aria-labelledby="generate-version-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tripoGenerationModels.map((item) => (
                    <SelectItem key={item} value={item}>
                      {versionLabels[item] ?? item}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="generate-field">
              <label htmlFor="generate-faces">Triangle limit</label>
              <input
                id="generate-faces"
                inputMode="numeric"
                aria-describedby="generate-faces-hint"
                value={faceText ?? String(auto)}
                onChange={(event) => setFaceText(event.target.value)}
                onBlur={() => {
                  // A value outside the version's range snaps to its edge, as the prefill does.
                  if (faceText === null) return;
                  const parsed = Math.round(Number(faceText.replace(/[,\s]/g, "")));
                  setFaceText(
                    Number.isFinite(parsed) ? String(Math.min(high, Math.max(low, parsed))) : null,
                  );
                }}
              />
            </div>
          </div>
          <small id="generate-faces-hint" className="generate-hint">
            {faceText === null && auto === budget.triangles
              ? `From the ${budgetSourceLabel[budget.source]}`
              : faceText === null
                ? `The ${budgetSourceLabel[budget.source]} is ${budget.triangles.toLocaleString("en-US")}; held within this version’s range`
                : "Typed by you"}
            {" · "}
            {isPSeries(model) ? "this version accepts" : "range"} {low.toLocaleString("en-US")}–
            {high.toLocaleString("en-US")}
          </small>
          <div className="generate-row">
            <div className="generate-field">
              <label id="generate-texture-label">Texture</label>
              <div
                className="generate-segmented"
                role="radiogroup"
                aria-labelledby="generate-texture-label"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={texture}
                  onClick={() => setTexture(true)}
                >
                  On
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!texture}
                  onClick={() => setTexture(false)}
                >
                  Off (bare geometry)
                </button>
              </div>
            </div>
            <div className="generate-field">
              <label id="generate-quality-label">Texture quality</label>
              <Select
                value={effectiveQuality}
                disabled={!texture || !version3}
                onValueChange={(value) => setQuality(value as TripoTextureQuality)}
              >
                <SelectTrigger aria-labelledby="generate-quality-label">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(qualityLabels) as TripoTextureQuality[]).map((item) => (
                    <SelectItem key={item} value={item}>
                      {qualityLabels[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
        {problem && (
          <p className="generate-error" role="alert">
            {problem}
            {!tripoConnected && (
              <button type="button" className="generate-link" onClick={onOpenSettings}>
                Open Settings
              </button>
            )}
          </p>
        )}
        <footer className="generate-foot">
          <div className="generate-price">
            <Coins size={14} aria-hidden="true" />
            <span>
              <b>≈ {formatCredits(credits)}</b> · ≈ ${creditsToUsd(credits).toFixed(2)}
            </span>
            <Wallet size={14} aria-hidden="true" />
            <span className={spend?.short ? "generate-short" : undefined}>
              {!tripoConnected ? (
                "Tripo isn’t connected"
              ) : balance.status === "loading" ? (
                "Checking your balance…"
              ) : balance.status === "unavailable" ? (
                "Couldn’t read your balance"
              ) : spend?.short ? (
                <>
                  Balance <b>{formatCredits(balance.balance.balance)}</b> is short
                </>
              ) : (
                <>
                  Balance <b>{formatCredits(balance.balance.balance)}</b>
                  {spend?.after != null && <> → ≈ {formatCredits(spend.after)}</>}
                </>
              )}
            </span>
          </div>
          <div className="generate-actions">
            <button type="button" className="secondary-button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="accent-button"
              onClick={() => void generate()}
              disabled={Boolean(invalid) || Boolean(blocked) || busy}
              title={invalid ?? blocked ?? undefined}
            >
              Generate
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}

/** Messages about a missing source are shown on the form itself; the rest need saying. */
function sourceReady(message: string): boolean {
  return /faceLimit|whole number/.test(message);
}
