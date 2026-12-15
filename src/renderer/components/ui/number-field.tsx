import { useEffect, useState } from "react";
import { NumberField as NumberFieldPrimitive } from "@base-ui/react/number-field";
import { cn } from "@/lib/utils";
import { committedValue, fieldDecimals } from "@/number-commit.ts";

/**
 * A compact number field on Base UI. Dragging its label scrubs the value, the
 * Substance and Photoshop pattern; the change is committed once, when the drag ends
 * or the field loses focus, so a scrub is one undo step. It is controlled, so a saved
 * step (Arrow Up) keeps focus in the field.
 */
export function ScrubNumberField({
  label,
  axis,
  value,
  step = 0.1,
  min,
  max,
  unit,
  className,
  onCommit,
}: {
  /** The accessible name. */
  label: string;
  /** A short visible label such as an axis letter, coloured by axis when x, y or z. */
  axis: string;
  /** Null for a mixed value, such as several objects' differing scales; the field shows a dash. */
  value: number | null;
  step?: number | undefined;
  min?: number | undefined;
  max?: number | undefined;
  unit?: string | undefined;
  className?: string | undefined;
  onCommit(value: number): void;
}) {
  const [draft, setDraft] = useState<number | null>(value);
  // A saved edit, undo or the gizmo moves the value; the field follows it.
  useEffect(() => setDraft(value), [value]);
  return (
    <NumberFieldPrimitive.Root
      className={cn("ck-number", className)}
      value={draft}
      onValueChange={setDraft}
      step={step}
      smallStep={step / 10}
      largeStep={step * 10}
      min={min}
      max={max}
      format={{ maximumFractionDigits: fieldDecimals }}
      onValueCommitted={(next) => {
        const saved = committedValue(next, value);
        if (saved === null) setDraft(value);
        else onCommit(saved);
      }}
    >
      <NumberFieldPrimitive.ScrubArea className="ck-number-scrub" pixelSensitivity={2}>
        <span data-axis={axis.toLowerCase()} aria-hidden="true">
          {axis}
        </span>
      </NumberFieldPrimitive.ScrubArea>
      <NumberFieldPrimitive.Input
        className="ck-number-input"
        aria-label={value === null ? `${label}, mixed` : label}
        placeholder={value === null ? "—" : undefined}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        // An emptied field goes back to the value. Base UI redraws the text only when
        // the value changes, so it steps through empty first.
        onBlur={(event) => {
          if (event.currentTarget.value.trim() !== "") return;
          setDraft(null);
          setTimeout(() => setDraft(value));
        }}
      />
      {unit && (
        <span className="ck-number-unit" aria-hidden="true">
          {unit}
        </span>
      )}
    </NumberFieldPrimitive.Root>
  );
}

/**
 * Three axes on one row: position, rotation. An axis may be null when it is mixed;
 * `onCommitAxis`, when given, takes each axis's edit on its own instead of `onCommit`.
 */
export function XyzField({
  label,
  value,
  step,
  unit,
  onCommit,
  onCommitAxis,
}: {
  label: string;
  value: readonly [number | null, number | null, number | null];
  step?: number | undefined;
  unit?: string | undefined;
  onCommit?(value: [number, number, number]): void;
  onCommitAxis?(axis: 0 | 1 | 2, value: number): void;
}) {
  return (
    <div className="ck-xyz" role="group" aria-label={label}>
      <span className="ck-field-label">{label}</span>
      {(["X", "Y", "Z"] as const).map((axis, index) => (
        <ScrubNumberField
          key={axis}
          label={`${label} ${axis}`}
          axis={axis.toLowerCase()}
          value={value[index]!}
          step={step}
          unit={unit}
          onCommit={(next) => {
            if (onCommitAxis) return onCommitAxis(index as 0 | 1 | 2, next);
            const vector = value.map((item) => item ?? 0) as [number, number, number];
            vector[index] = next;
            onCommit?.(vector);
          }}
        />
      ))}
    </div>
  );
}
