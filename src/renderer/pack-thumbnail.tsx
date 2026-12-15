import { useEffect, useState } from "react";
import { FolderOpen } from "@/icons.tsx";
import { packCover, selectedRevision, type Pack } from "@shared/pack.ts";
import { ModelThumbnail } from "@/model-thumbnail.tsx";
import { useCaptureAsset } from "./capture-preview.tsx";
import { readPack } from "./pack-read.ts";

/** Another pack, read again when `version` (such as its updatedAt) changes; null until loaded. */
export function usePack(packId: string | undefined, version?: string): Pack | null {
  const [pack, setPack] = useState<Pack | null>(null);
  useEffect(() => {
    if (!packId) return;
    let live = true;
    void readPack(packId).then(
      (result) => {
        if (live) setPack(result);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [packId, version]);
  return pack?.id === packId ? pack : null;
}

/** A pack shown as its cover capture, else its first built model, else a folder. */
export function PackThumbnail({
  packId,
  version,
  className,
  iconSize = 17,
}: {
  packId: string;
  version?: string;
  className: string;
  iconSize?: number;
}) {
  const pack = usePack(packId, version);
  const latestCapture = pack ? packCover(pack) : null;
  const model = pack?.models.find((item) => selectedRevision(item));
  const capture = useCaptureAsset(packId, latestCapture ?? "");

  return (
    <span className={className} aria-hidden="true">
      {latestCapture && !capture.error ? (
        <img
          src={capture.url}
          alt=""
          decoding="async"
          draggable={false}
          onError={capture.onError}
        />
      ) : model ? (
        <ModelThumbnail packId={packId} model={model} />
      ) : (
        <FolderOpen size={iconSize} strokeWidth={iconSize > 24 ? 1.25 : 1.75} />
      )}
    </span>
  );
}
