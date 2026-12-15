import { useEffect, useState, type ReactNode } from "react";
import { FileText, Layers3, Quote } from "@/icons.tsx";
import type { Pack } from "@shared/pack.ts";
import { assetUrl } from "./asset-url.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { mentionsAnotherPack, splitMessageText, type TagTarget } from "./message-tags.ts";
import { useOpenModel } from "./open-model.ts";
import { PackThumbnail } from "./pack-thumbnail.tsx";
import "./user-message-text.css";

type PackName = { id: string; name: string };

// Every message that names another pack asks, so the list is read once for a few seconds.
let listed: { at: number; packs: Promise<PackName[]> } | undefined;
function listPacks(): Promise<PackName[]> {
  if (!listed || Date.now() - listed.at > 5000)
    listed = {
      at: Date.now(),
      packs: Promise.resolve()
        .then(() => window.catkit.listPacks())
        .catch(() => []),
    };
  return listed.packs;
}

/** The packs a `@{pack: Name}` can mean, read only when the text names one. */
function useNamedPacks(needed: boolean): PackName[] {
  const [packs, setPacks] = useState<PackName[]>([]);
  useEffect(() => {
    if (!needed) return;
    let live = true;
    void listPacks().then((list) => live && setPacks(list));
    return () => {
      live = false;
    };
  }, [needed]);
  return packs;
}

function TagChip({ source, target, pack }: { source: string; target: TagTarget; pack: Pack }) {
  const openModel = useOpenModel();
  let thumbnail: ReactNode;
  let name: string;
  let title: string;
  if (target.kind === "model") {
    name = target.model.name;
    title = openModel ? `Open ${name}` : name;
    thumbnail = <ModelThumbnail packId={pack.id} model={target.model} className="chat-tag-thumb" />;
  } else if (target.kind === "pack") {
    name = target.name;
    title = target.packId === pack.id ? `${name}, this pack` : `${name}, another pack`;
    thumbnail = <PackThumbnail packId={target.packId} className="chat-tag-thumb" iconSize={12} />;
  } else if (target.kind === "reference") {
    name = target.name;
    title = `${name}, reference`;
    thumbnail = (
      <span className="chat-tag-thumb">
        <img src={assetUrl(pack.id, target.path)} alt="" decoding="async" draggable={false} />
      </span>
    );
  } else {
    name = target.name;
    title = target.kind === "scene" ? `${name}, scene` : `${name}, document`;
    thumbnail = (
      <span className="chat-tag-thumb chat-tag-icon" aria-hidden="true">
        {target.kind === "scene" ? <Layers3 size={12} /> : <FileText size={12} />}
      </span>
    );
  }
  const content = (
    <>
      {thumbnail}
      <span className="chat-tag-name">{name}</span>
    </>
  );
  return target.kind === "model" && openModel ? (
    <button
      type="button"
      className="chat-tag chat-tag-link"
      title={title}
      aria-label={title}
      data-tag={source}
      onClick={() => openModel(target.model.id)}
    >
      {content}
    </button>
  ) : (
    <span className="chat-tag" title={title} data-tag={source}>
      {content}
    </span>
  );
}

/** A sent message's text: `**bold**` and `code`, tags as chips and quoted lines as quotes. */
export function UserMessageText({ text, pack }: { text: string; pack: Pack }) {
  const packs = useNamedPacks(mentionsAnotherPack(text));
  return splitMessageText(text, pack, packs).map((part, index) => {
    if (part.type === "tag")
      return <TagChip key={index} source={part.source} target={part.target} pack={pack} />;
    if (part.type === "quote")
      return (
        <blockquote className="chat-quote" key={index}>
          <Quote size={12} aria-hidden="true" />
          <span>{part.text}</span>
        </blockquote>
      );
    return part.text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((segment, segmentIndex) => {
      const key = `${index}:${segmentIndex}`;
      if (segment.startsWith("**") && segment.endsWith("**"))
        return <strong key={key}>{segment.slice(2, -2)}</strong>;
      if (segment.startsWith("`") && segment.endsWith("`"))
        return <code key={key}>{segment.slice(1, -1)}</code>;
      return segment;
    });
  });
}
