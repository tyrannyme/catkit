import { useEffect, useId, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { X } from "@/icons.tsx";
import "./tag-input.css";

type Props = {
  value: string[];
  onChange(value: string[]): void;
};

export function TagInput({ value, onChange }: Props) {
  const [tags, setTags] = useState(value);
  const [draft, setDraft] = useState("");
  const id = useId();

  useEffect(() => setTags(value), [value]);

  function update(next: string[]): void {
    setTags(next);
    onChange(next);
  }

  function add(raw: string): void {
    const entries = raw
      .split(/[,\n]/)
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (!entries.length) return;
    const next = [...tags];
    for (const entry of entries) {
      if (!next.some((tag) => tag.toLocaleLowerCase() === entry.toLocaleLowerCase())) {
        next.push(entry);
      }
    }
    setDraft("");
    if (next.length !== tags.length) update(next);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      add(draft);
    } else if (event.key === "Backspace" && !draft && tags.length) {
      update(tags.slice(0, -1));
    }
  }

  function onPaste(event: ClipboardEvent<HTMLInputElement>): void {
    const pasted = event.clipboardData.getData("text");
    if (!/[,\n]/.test(pasted)) return;
    event.preventDefault();
    add(`${draft}${pasted}`);
  }

  return (
    <div
      className="tag-input"
      onClick={(event) => event.currentTarget.querySelector("input")?.focus()}
    >
      {tags.map((tag) => (
        <span className="tag-input-chip" key={tag}>
          {tag}
          <button
            type="button"
            aria-label={`Remove ${tag} tag`}
            onClick={() => update(tags.filter((item) => item !== tag))}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        id={id}
        aria-label="Add tag"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onBlur={() => add(draft)}
        placeholder={tags.length ? "Add tag…" : "Add tags…"}
      />
    </div>
  );
}
