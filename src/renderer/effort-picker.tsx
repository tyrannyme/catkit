import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { Brain, CircleHelp } from "@/icons.tsx";
import { reasoningLabels, reasoningLevels, type ReasoningLevel } from "@shared/reasoning.ts";
import { Popover } from "./popover.tsx";
import "./effort-picker.css";

const last = reasoningLevels.length - 1;

/**
 * Reasoning effort for the next message. `recommended` is null for models that
 * keep their own default, which disables the picker.
 */
export function EffortPicker({
  value,
  recommended,
  onChange,
}: {
  value: ReasoningLevel;
  recommended: ReasoningLevel | null;
  onChange(level: ReasoningLevel): void;
}) {
  if (!recommended)
    return (
      <button
        type="button"
        className="effort-trigger"
        disabled
        title="This model uses its own reasoning default."
      >
        <Brain size={15} aria-hidden="true" />
        Default
      </button>
    );
  return (
    <Popover
      label="Reasoning effort"
      className="effort-popover"
      trigger={({ ref, open, id, toggle }) => (
        <button
          ref={ref}
          type="button"
          className={`effort-trigger effort-${value}`}
          aria-expanded={open}
          aria-controls={id}
          aria-label={`Reasoning effort: ${reasoningLabels[value]}`}
          title="Reasoning effort"
          onClick={toggle}
        >
          <Brain size={15} aria-hidden="true" />
          {value === "xhigh" ? "Extra" : reasoningLabels[value]}
        </button>
      )}
    >
      {() => <EffortCard value={value} recommended={recommended} onChange={onChange} />}
    </Popover>
  );
}

function EffortCard({
  value,
  recommended,
  onChange,
}: {
  value: ReasoningLevel;
  recommended: ReasoningLevel;
  onChange(level: ReasoningLevel): void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const index = reasoningLevels.indexOf(value);
  // Stops sit inside the track's rounded ends, `inset` pixels from each edge.
  const inset = 11;
  const position = (step: number) => `calc(${inset}px + (100% - ${2 * inset}px) * ${step / last})`;

  function pick(clientX: number): void {
    const box = track.current?.getBoundingClientRect();
    if (!box) return;
    const step = Math.round(((clientX - box.left - inset) / (box.width - 2 * inset)) * last);
    onChange(reasoningLevels[Math.max(0, Math.min(last, step))]!);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>): void {
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus();
    pick(event.clientX);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const next =
      event.key === "ArrowRight" || event.key === "ArrowUp"
        ? index + 1
        : event.key === "ArrowLeft" || event.key === "ArrowDown"
          ? index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : undefined;
    if (next === undefined) return;
    event.preventDefault();
    onChange(reasoningLevels[Math.max(0, Math.min(last, next))]!);
  }

  return (
    <div className={`effort-card effort-${value}`}>
      <div className="effort-heading">
        <span>
          Effort <strong>{reasoningLabels[value]}</strong>
        </span>
        <CircleHelp
          size={14}
          aria-label="More effort thinks longer before acting: better results on hard work, slower and more tokens."
          title="More effort thinks longer before acting: better results on hard work, slower and more tokens."
        />
      </div>
      <div className="effort-ends" aria-hidden="true">
        <span>Faster</span>
        <span>Smarter</span>
      </div>
      <div
        ref={track}
        className="effort-track"
        role="slider"
        tabIndex={0}
        aria-label="Reasoning effort"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={index}
        aria-valuetext={reasoningLabels[value]}
        onPointerDown={onPointerDown}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event.clientX);
        }}
        onKeyDown={onKeyDown}
      >
        <div className="effort-fill" style={{ width: `calc(${position(index)} + ${inset}px)` }} />
        {reasoningLevels.map((level, step) => (
          <span
            key={level}
            className={level === recommended ? "effort-stop recommended" : "effort-stop"}
            style={{ left: position(step) }}
          />
        ))}
        <span className="effort-thumb" style={{ left: position(index) }}>
          <Brain size={14} aria-hidden="true" />
        </span>
      </div>
      <div className="effort-recommended">
        <span style={{ left: position(reasoningLevels.indexOf(recommended)) }}>Recommended</span>
      </div>
    </div>
  );
}
