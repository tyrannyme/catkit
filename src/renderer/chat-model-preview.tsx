import { Box } from "@/icons.tsx";
import type { PackModel } from "@shared/pack.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { useOpenModel } from "./open-model.ts";

export function ChatModelPreview({
  packId,
  model,
  label,
}: {
  packId: string;
  model: PackModel;
  label?: string;
}) {
  const openModel = useOpenModel();
  const content = (
    <>
      <ModelThumbnail packId={packId} model={model} className="chat-model-preview-thumb" />
      <div>
        <span className="chat-preview-kind">
          <Box size={12} aria-hidden="true" /> 3D model
        </span>
        <strong>{label ?? model.name}</strong>
      </div>
    </>
  );
  // The card opens the model in the Model view, like the selection task bar's "Open model".
  return openModel ? (
    <button
      type="button"
      className="chat-model-preview"
      aria-label={`Open ${model.name}`}
      title={`Open ${model.name}`}
      onClick={() => openModel(model.id)}
    >
      {content}
    </button>
  ) : (
    <div className="chat-model-preview" aria-label={`Model preview: ${model.name}`}>
      {content}
    </div>
  );
}
