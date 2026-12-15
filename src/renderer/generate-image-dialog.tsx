import { useMemo, useState } from "react";
import { Coins, Image as ImageIcon, X } from "@/icons.tsx";
import { defaultImages } from "@shared/agent-setup.ts";
import type { Pack } from "@shared/pack.ts";
import { Modal } from "./modal.tsx";
import { ImageModelMenu, savedRoles, useImageModels } from "./agent-setup-picker.tsx";
import { conversationKey } from "./conversations.ts";
import { generations } from "./generations.ts";
import { ReferencePicker } from "./reference-picker.tsx";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import "./generate-dialog.css";

const packDestination = "pack";

/** The concept image model the open conversation uses, else the one chosen last anywhere. */
export function conversationImageModel(pack: Pack): string {
  try {
    return savedRoles(conversationKey(pack.id, pack.activeThreadId ?? pack.id)).images.model;
  } catch {
    return defaultImages.model;
  }
}

/**
 * Generate image: draws one concept image with the chosen OpenRouter model and saves it as
 * a pack or model reference, the way the agent's tool does. Generate is the approval; the
 * run continues in a card, so the dialog closes at once.
 */
export function GenerateImageDialog({
  pack,
  modelId,
  openRouterConnected,
  onClose,
  onOpenSettings,
}: {
  pack: Pack;
  /** Preselects this model's references as the destination. */
  modelId: string | null;
  openRouterConnected: boolean;
  onClose(): void;
  onOpenSettings(): void;
}) {
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [imageModel, setImageModel] = useState(() => conversationImageModel(pack));
  const [destination, setDestination] = useState(modelId ?? packDestination);
  const [aspectRatio, setAspectRatio] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { models, failed } = useImageModels(openRouterConnected);
  const info = models?.find((item) => item.id === imageModel);
  const limit = !info ? 4 : info.acceptsReferences ? Math.min(4, info.maxReferences ?? 4) : 0;
  const references = chosen.slice(0, limit);
  const ratios = info?.aspectRatios ?? [];
  const ratio = ratios.includes(aspectRatio) ? aspectRatio : "";
  const autoName = useMemo(
    () =>
      prompt
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 40)
        .replace(/[.,;:\s]+$/, "") || "Concept image",
    [prompt],
  );
  const target =
    destination === packDestination
      ? null
      : (pack.models.find((item) => item.id === destination) ?? null);
  const blocked = !openRouterConnected
    ? "Connect OpenRouter in Settings → Connections to draw images."
    : failed
      ? "Couldn’t load OpenRouter’s image models. Check OpenRouter in Settings → Connections."
      : models && !info
        ? "OpenRouter no longer lists this model; choose another."
        : null;

  async function generate(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await generations.startImage({
        packId: pack.id,
        modelId: target?.id ?? null,
        name: name.trim() || autoName,
        prompt: prompt.trim(),
        imageModel,
        referenceIds: references,
        aspectRatio: ratio || null,
        threadId: pack.activeThreadId ?? null,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  return (
    <Modal label="Generate image" className="generate-modal" onClose={onClose}>
      <form
        className="generate-form"
        // A paid run starts from the Generate button or Ctrl+Enter, never from Enter in a field.
        onSubmit={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            (event.ctrlKey || event.metaKey) &&
            prompt.trim() &&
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
            <ImageIcon size={20} aria-hidden="true" />
          </span>
          <div>
            <h2>Generate image</h2>
            <span>OpenRouter · saved as a reference with its prompt</span>
          </div>
          <button type="button" className="generate-close" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="generate-body">
          <div className="generate-field">
            <label htmlFor="generate-prompt">Prompt</label>
            <textarea
              id="generate-prompt"
              autoFocus
              rows={4}
              maxLength={4000}
              placeholder="Describe the concept: subject, style, view. Say what each reference supplies."
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
            {(pack.styleNotes || target?.brief) && (
              <small className="generate-hint">
                The pack’s style notes{target?.brief ? " and this model’s brief" : ""} are added to
                the prompt.
              </small>
            )}
          </div>
          <div className="generate-row">
            <div className="generate-field">
              <label id="generate-model-label">Image model</label>
              <ImageModelMenu
                value={imageModel}
                connected={openRouterConnected}
                onChange={setImageModel}
              />
            </div>
            {ratios.length > 0 && (
              <div className="generate-field">
                <label id="generate-ratio-label">Aspect ratio</label>
                <Select
                  value={ratio || "default"}
                  onValueChange={(value) => setAspectRatio(value === "default" ? "" : value)}
                >
                  <SelectTrigger aria-labelledby="generate-ratio-label">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">Model default</SelectItem>
                    {ratios.map((item) => (
                      <SelectItem key={item} value={item}>
                        {item}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div className="generate-field">
            <label id="generate-destination-label">Save to</label>
            <Select value={destination} onValueChange={setDestination}>
              <SelectTrigger aria-labelledby="generate-destination-label">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={packDestination}>Pack references</SelectItem>
                {pack.models.map((model) => (
                  <SelectItem key={model.id} value={model.id}>
                    {model.name}’s references
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="generate-field">
            <label htmlFor="generate-name">Name</label>
            <input
              id="generate-name"
              maxLength={120}
              placeholder={autoName}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="generate-field">
            <div className="generate-label-row">
              <label>References</label>
              <small>
                {limit === 0
                  ? "This model takes no reference images"
                  : `${references.length} of ${limit}`}
              </small>
            </div>
            <small className="generate-hint">
              Optional. Images that guide the result; say in the prompt which one supplies style and
              which shape.
            </small>
            {limit > 0 && (
              <ReferencePicker
                pack={pack}
                label="Reference images"
                badges={Object.fromEntries(references.map((id, index) => [id, String(index + 1)]))}
                full={references.length >= limit}
                onPick={(id) =>
                  setChosen(
                    references.includes(id)
                      ? references.filter((item) => item !== id)
                      : [...references, id],
                  )
                }
              />
            )}
          </div>
        </div>
        {(blocked || error) && (
          <p className="generate-error" role="alert">
            {error ?? blocked}
            {!error && !openRouterConnected && (
              <button type="button" className="generate-link" onClick={onOpenSettings}>
                Open Settings
              </button>
            )}
          </p>
        )}
        <footer className="generate-foot">
          <p className="generate-price">
            <Coins size={14} aria-hidden="true" />
            <span>
              <b>Paid</b> · OpenRouter bills per image. The cost is shown when the image is saved
              and added to Usage.
            </span>
          </p>
          <div className="generate-actions">
            <button type="button" className="secondary-button" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="accent-button"
              onClick={() => void generate()}
              disabled={!prompt.trim() || Boolean(blocked) || busy}
            >
              Generate
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
