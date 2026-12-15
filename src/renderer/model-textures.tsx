import { useEffect, useState } from "react";
import { Image, Maximize2, X } from "@/icons.tsx";
import type { PackModel } from "@shared/pack.ts";
import { selectedRevision } from "@shared/pack.ts";
import { inspectGlbTextures } from "@shared/glb-textures.ts";
import { InspectorSection } from "./inspector-fields.tsx";
import "./model-textures.css";

type Texture = { name: string; url: string; usages: string[] };
type State = { key: string; textures: Texture[]; unsupported: number; error?: string };

export function ModelTextures({ packId, model }: { packId: string; model: PackModel }) {
  const revision = selectedRevision(model);
  const path = revision?.path;
  const key = `${packId}:${path ?? ""}`;
  const [state, setState] = useState<State>();
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => {
    setExpanded(null);
    if (!path) return;
    let current = true;
    const urls: string[] = [];
    void window.catkit
      .readAssetBytes(packId, path)
      .then((bytes) => {
        if (!current) return;
        const result = inspectGlbTextures(bytes);
        const textures = result.textures.map((texture) => {
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(texture.bytes)], { type: texture.mimeType }),
          );
          urls.push(url);
          return { name: texture.name, usages: texture.usages, url };
        });
        setState({ key, textures, unsupported: result.unsupportedImages });
      })
      .catch((cause) => {
        if (current)
          setState({
            key,
            textures: [],
            unsupported: 0,
            error: cause instanceof Error ? cause.message : String(cause),
          });
      });
    return () => {
      current = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [key, packId, path]);
  if (!path) return null;
  const ready = state?.key === key ? state : undefined;
  const active = ready?.textures.find((texture) => texture.url === expanded);
  return (
    <InspectorSection
      title="Textures"
      icon={<Image size={15} aria-hidden="true" />}
      hint={ready ? String(ready.textures.length + ready.unsupported) : undefined}
    >
      {!ready ? (
        <p className="inspector-hint">Reading embedded images…</p>
      ) : ready.error ? (
        <p className="inspector-hint" role="alert">
          {ready.error}
        </p>
      ) : (
        <>
          {!ready.textures.length && !ready.unsupported && (
            <p className="inspector-hint">
              No image textures in this version. Ask CatKit to texture the model.
            </p>
          )}
          {ready.textures.map((texture) => (
            <button
              key={texture.url}
              type="button"
              className="model-texture-row"
              onClick={() => setExpanded(texture.url)}
              title={`Inspect ${texture.name}`}
            >
              <img src={texture.url} alt="" />
              <span>
                <strong>{texture.name}</strong>
                <small>{texture.usages.join(" · ") || "Embedded image"}</small>
              </span>
              <Maximize2 size={13} />
            </button>
          ))}
          {ready.unsupported > 0 && (
            <p className="inspector-hint">
              {ready.unsupported} compressed or external image{ready.unsupported === 1 ? "" : "s"}{" "}
              cannot be previewed here.
            </p>
          )}
        </>
      )}
      {active && <TextureDialog texture={active} onClose={() => setExpanded(null)} />}
    </InspectorSection>
  );
}

function TextureDialog({ texture, onClose }: { texture: Texture; onClose(): void }) {
  const [dimensions, setDimensions] = useState("");
  return (
    <dialog
      className="texture-dialog"
      aria-label={`Texture: ${texture.name}`}
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="texture-dialog-content">
        <header>
          <div>
            <strong>{texture.name}</strong>
            <span>{[texture.usages.join(" · "), dimensions].filter(Boolean).join(" — ")}</span>
          </div>
          <button autoFocus type="button" onClick={onClose} aria-label="Close texture preview">
            <X size={18} />
          </button>
        </header>
        <img
          src={texture.url}
          alt={`${texture.name} texture map`}
          onLoad={(event) =>
            setDimensions(
              `${event.currentTarget.naturalWidth} × ${event.currentTarget.naturalHeight}`,
            )
          }
        />
      </div>
    </dialog>
  );
}
