import {
  Box,
  ChevronDown,
  Coins,
  Folder,
  Image as ImageIcon,
  Images,
  Layers3,
  Wallet,
} from "@/icons.tsx";
import type { Pack, PackModel } from "@shared/pack.ts";
import {
  creditsToUsd,
  tripoSpendCheck,
  defaultTripoModel,
  estimateToolCredits,
  formatCredits,
  isTripoTool,
} from "@shared/tripo.ts";
import type { PendingInput } from "./eve-chat-input.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { assetUrl } from "./asset-url.ts";
import { useTripoBalance } from "./tripo-balance.ts";

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function modelSources(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((item) =>
        item && typeof item === "object" && typeof item.modelId === "string" ? [item.modelId] : [],
      )
    : [];
}

function imageModelName(id: string): string {
  return id
    .split("/")
    .at(-1)!
    .split("-")
    .map((word) => (word === "gpt" ? "GPT" : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");
}

function SourceImage({ packId, path }: { packId: string; path: string }) {
  return (
    <span className="approval-source-thumb">
      <img src={assetUrl(packId, path)} alt="" decoding="async" />
    </span>
  );
}

/** Why a paid call asks although the user pre-approved them; its prompt is empty otherwise. */
const WhyAsked = ({ request }: { request: PendingInput }) =>
  request.prompt && <p className="approval-why">{request.prompt}</p>;

function ImageApproval({
  request,
  pack,
  imageModel,
  respond,
}: {
  request: PendingInput;
  pack: Pack;
  imageModel: string;
  respond(optionId: string): void;
}) {
  const input = request.action?.input;
  const referenceIds = strings(input?.referenceIds);
  const captures = strings(input?.capturePaths).filter((path) => pack.captures.includes(path));
  const modelIds = modelSources(input?.modelImages);
  const references = [
    ...pack.references,
    ...pack.models.flatMap((model) => model.references),
  ].filter((reference) => referenceIds.includes(reference.id));
  const sourceModels = modelIds
    .map((id) => pack.models.find((model) => model.id === id))
    .filter((model): model is PackModel => Boolean(model));
  const sourceCount = captures.length + references.length + sourceModels.length;
  const target =
    typeof input?.modelId === "string"
      ? (pack.models.find((model) => model.id === input.modelId)?.name ?? "Model")
      : "Pack references";

  return (
    <div className="chat-approval image-approval">
      <div className="approval-heading">
        <span className="approval-icon">
          <ImageIcon size={17} aria-hidden="true" />
        </span>
        <div>
          <strong>Generate reference image</strong>
          <span title={imageModel}>OpenRouter · {imageModelName(imageModel)}</span>
        </div>
        <span className="approval-paid">
          <Coins size={12} aria-hidden="true" /> Paid
        </span>
      </div>
      <p className="approval-name">
        {typeof input?.name === "string" ? input.name : "Concept image"}
      </p>
      <WhyAsked request={request} />
      <div className="approval-fact">
        <Folder size={14} aria-hidden="true" />
        <span>
          Save to <b>{target}</b>
        </span>
      </div>
      <div className="approval-fact">
        <Images size={14} aria-hidden="true" />
        <span>
          {sourceCount
            ? `${sourceCount} visual ${sourceCount === 1 ? "reference" : "references"}`
            : "No visual references"}
        </span>
      </div>
      {sourceCount > 0 && (
        <div className="approval-sources" aria-label="Visual references">
          {captures.map((path) => (
            <SourceImage key={path} packId={pack.id} path={path} />
          ))}
          {references.map((reference) => (
            <SourceImage key={reference.id} packId={pack.id} path={reference.path} />
          ))}
          {sourceModels.map((model) => (
            <ModelThumbnail
              key={model.id}
              packId={pack.id}
              model={model}
              className="approval-source-thumb"
            />
          ))}
        </div>
      )}
      {typeof input?.prompt === "string" && (
        <details className="approval-prompt">
          <summary>
            <Layers3 size={13} aria-hidden="true" /> View prompt{" "}
            <ChevronDown size={13} aria-hidden="true" />
          </summary>
          <p>{input.prompt}</p>
        </details>
      )}
      <div className="approval-actions">
        {request.options?.map((option) => (
          <button
            key={option.id}
            type="button"
            className={
              /approv|allow|continue/i.test(`${option.id} ${option.label}`)
                ? "approval-primary"
                : undefined
            }
            onClick={() => respond(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const operationTitles: Record<string, string> = {
  texture: "Retexture model",
  convert: "Convert model",
  retopology: "Retopologize model",
  rig: "Rig model",
};

/** A Tripo task asks first: what it makes, from what, and what it costs in credits and dollars. */
function TripoApproval({
  request,
  pack,
  respond,
}: {
  request: PendingInput;
  pack: Pack;
  respond(optionId: string): void;
}) {
  const input = request.action?.input;
  const toolName = request.action?.toolName ?? "";
  const credits = estimateToolCredits(toolName, input);
  const [balance] = useTripoBalance(credits !== 0);
  const spend = balance.status === "ready" ? tripoSpendCheck(balance.balance, credits) : null;
  const processing = toolName === "process_3d_model";
  const collecting = typeof input?.collectTaskId === "string" && input.collectTaskId.length > 0;
  const operation = typeof input?.operation === "string" ? input.operation : "";
  const views = Array.isArray(input?.views)
    ? input.views.flatMap((item: unknown) =>
        item &&
        typeof item === "object" &&
        typeof (item as { referenceId?: unknown }).referenceId === "string"
          ? [(item as { referenceId: string }).referenceId]
          : [],
      )
    : [];
  const referenceIds = [
    ...(typeof input?.referenceId === "string" ? [input.referenceId] : []),
    ...views,
  ];
  const references = [
    ...pack.references,
    ...pack.models.flatMap((model) => model.references),
  ].filter((reference) => referenceIds.includes(reference.id));
  const model =
    typeof input?.modelId === "string"
      ? pack.models.find((item) => item.id === input.modelId)
      : undefined;
  const target =
    model?.name ?? (typeof input?.name === "string" ? `${input.name} (new)` : "A new model");
  const version =
    processing || collecting
      ? null
      : typeof input?.model === "string"
        ? input.model
        : defaultTripoModel;
  const source =
    input?.source === "text"
      ? "Text prompt"
      : input?.source === "multiview"
        ? `${views.length} views`
        : input?.source === "image"
          ? "One reference image"
          : null;
  const prompt =
    typeof input?.prompt === "string"
      ? input.prompt
      : typeof input?.texturePrompt === "string"
        ? input.texturePrompt
        : null;
  return (
    <div className="chat-approval image-approval">
      <div className="approval-heading">
        <span className="approval-icon">
          <Box size={17} aria-hidden="true" />
        </span>
        <div>
          <strong>
            {collecting
              ? "Save finished 3D task"
              : processing
                ? (operationTitles[operation] ?? "Process model")
                : "Generate 3D model"}
          </strong>
          <span title={version ?? undefined}>Tripo{version ? ` · ${version}` : ""}</span>
        </div>
        <span className="approval-paid">
          <Coins size={12} aria-hidden="true" /> Paid
        </span>
      </div>
      <WhyAsked request={request} />
      <div className="approval-fact approval-cost">
        <Coins size={14} aria-hidden="true" />
        <span>
          {credits === null ? (
            "Cost depends on the options"
          ) : credits === 0 ? (
            <b>No new charge</b>
          ) : (
            <>
              <b>≈ {formatCredits(credits)}</b> · ≈ ${creditsToUsd(credits).toFixed(2)}
            </>
          )}
        </span>
      </div>
      {credits !== 0 && (
        <div className={`approval-fact${spend?.short ? " approval-short" : ""}`}>
          <Wallet size={14} aria-hidden="true" />
          <span>
            {balance.status === "loading" ? (
              "Checking your Tripo balance…"
            ) : balance.status === "unavailable" ? (
              "Couldn’t read your Tripo balance"
            ) : spend?.short ? (
              <>
                Not enough credits: <b>{formatCredits(balance.balance.balance)}</b> left
              </>
            ) : (
              <>
                Balance <b>{formatCredits(balance.balance.balance)}</b>
                {spend?.after != null && <> → ≈ {formatCredits(spend.after)} after</>}
              </>
            )}
          </span>
        </div>
      )}
      <div className="approval-fact">
        <Folder size={14} aria-hidden="true" />
        <span>
          {processing ? "Adds a revision to" : "Save to"} <b>{target}</b>
        </span>
      </div>
      {source && (
        <div className="approval-fact">
          <Images size={14} aria-hidden="true" />
          <span>{source}</span>
        </div>
      )}
      {references.length > 0 && (
        <div className="approval-sources" aria-label="Input images">
          {references.map((reference) => (
            <SourceImage key={reference.id} packId={pack.id} path={reference.path} />
          ))}
        </div>
      )}
      {prompt && (
        <details className="approval-prompt">
          <summary>
            <Layers3 size={13} aria-hidden="true" /> View prompt{" "}
            <ChevronDown size={13} aria-hidden="true" />
          </summary>
          <p>{prompt}</p>
        </details>
      )}
      <div className="approval-actions">
        {request.options?.map((option) => (
          <button
            key={option.id}
            type="button"
            disabled={
              spend?.short === true && /approv|allow|continue/i.test(`${option.id} ${option.label}`)
            }
            className={
              /approv|allow|continue/i.test(`${option.id} ${option.label}`)
                ? "approval-primary"
                : undefined
            }
            onClick={() => respond(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ChatApprovalCard({
  request,
  pack,
  imageModel,
  respond,
}: {
  request: PendingInput;
  pack: Pack;
  /** The image model the agent's latest message chose; the tool's input doesn't name one. */
  imageModel: string;
  respond(optionId: string): void;
}) {
  if (request.kind === "tool-approval" && request.action?.toolName === "generate_reference_image")
    return (
      <ImageApproval request={request} pack={pack} imageModel={imageModel} respond={respond} />
    );
  if (request.kind === "tool-approval" && isTripoTool(request.action?.toolName))
    return <TripoApproval request={request} pack={pack} respond={respond} />;
  return (
    <div className="chat-approval">
      <strong>{request.kind === "question" ? "Question" : "Approval needed"}</strong>
      <p>{request.prompt}</p>
      <div className="approval-actions">
        {request.options?.map((option) => (
          <button key={option.id} type="button" onClick={() => respond(option.id)}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
