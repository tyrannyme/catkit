import { useState } from "react";
import { maxArrayCount, type ArrayJitter, type ArrayLayout } from "@shared/scene-arrange.ts";
import { LayoutGrid, X } from "@/icons.tsx";
import { Modal } from "./modal.tsx";
import "./generate-dialog.css";
import "./array-dialog.css";

type Shape = ArrayLayout["shape"];
export type ArrayRequest = { layout: ArrayLayout; jitter?: ArrayJitter; group: boolean };

/**
 * Array… for the selection: copies of it, as one set, in a row, a grid or a circle that
 * starts where it stands. The copies are plain objects, one undo step.
 */
export function ArrayDialog({
  label,
  spacing: suggested,
  onClose,
  onApply,
}: {
  /** What is being repeated: a model's name, a group's or a count. */
  label: string;
  /** A spacing that clears the selection's footprint, in metres. */
  spacing: number;
  onClose(): void;
  onApply(request: ArrayRequest): void;
}) {
  const [shape, setShape] = useState<Shape>("row");
  const [count, setCount] = useState("4");
  const [spacing, setSpacing] = useState(String(suggested));
  const [depth, setDepth] = useState(String(suggested));
  const [columns, setColumns] = useState("");
  const [axis, setAxis] = useState<"x" | "z">("x");
  const [radius, setRadius] = useState(String(Math.max(1, round((suggested * 4) / (2 * Math.PI)))));
  const [facing, setFacing] = useState<"keep" | "center" | "outward">("center");
  const [offset, setOffset] = useState("0");
  const [turn, setTurn] = useState("0");
  const [size, setSize] = useState("0");
  const [seed] = useState(() => Math.floor(Math.random() * 1_000_000));
  const [group, setGroup] = useState(false);

  const total = Number(count);
  const numbers = { spacing: Number(spacing), depth: Number(depth), radius: Number(radius) };
  const problem =
    !Number.isInteger(total) || total < 2 || total > maxArrayCount
      ? `Count is a whole number from 2 to ${maxArrayCount}, the selection included.`
      : shape === "circle"
        ? !(numbers.radius > 0) && "The radius is more than 0 m."
        : !(numbers.spacing > 0) || (shape === "grid" && !(numbers.depth > 0))
          ? "Spacing is more than 0 m."
          : shape === "grid" &&
              columns &&
              !(Number.isInteger(Number(columns)) && Number(columns) >= 1)
            ? "Columns is a whole number."
            : [offset, turn, size].some((value) => !(Number(value) >= 0))
              ? "Variation can't be negative."
              : null;

  const apply = () => {
    if (problem) return;
    const layout: ArrayLayout =
      shape === "row"
        ? { shape, count: total, spacing: numbers.spacing, axis }
        : shape === "grid"
          ? {
              shape,
              count: total,
              spacing: [numbers.spacing, numbers.depth],
              ...(columns ? { columns: Number(columns) } : {}),
            }
          : {
              shape,
              count: total,
              radius: numbers.radius,
              ...(facing === "keep" ? {} : { facing }),
            };
    const jitter: ArrayJitter = {
      ...(Number(offset) ? { position: Math.min(10, Number(offset)) } : {}),
      ...(Number(turn) ? { rotation: Math.min(Math.PI, (Number(turn) * Math.PI) / 180) } : {}),
      ...(Number(size) ? { scale: Math.min(0.9, Number(size) / 100) } : {}),
    };
    onApply({
      layout,
      ...(Object.keys(jitter).length ? { jitter: { ...jitter, seed } } : {}),
      group,
    });
  };

  const field = (
    id: string,
    text: string,
    value: string,
    set: (value: string) => void,
    unit?: string,
  ) => (
    <div className="generate-field">
      <label htmlFor={id}>{text}</label>
      <span className="array-number">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          step="any"
          min="0"
          value={value}
          onChange={(event) => set(event.target.value)}
        />
        {unit && <span aria-hidden="true">{unit}</span>}
      </span>
    </div>
  );
  const segmented = <T extends string>(
    id: string,
    text: string,
    value: T,
    set: (value: T) => void,
    options: [T, string][],
  ) => (
    <div className="generate-field">
      <label id={id}>{text}</label>
      <div className="generate-segmented" role="radiogroup" aria-labelledby={id}>
        {options.map(([option, name]) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={value === option}
            onClick={() => set(option)}
          >
            {name}
          </button>
        ))}
      </div>
    </div>
  );

  return (
    <Modal label="Array" className="generate-modal array-modal" onClose={onClose}>
      <form
        className="generate-form"
        onSubmit={(event) => {
          event.preventDefault();
          apply();
        }}
      >
        <header className="generate-head">
          <span className="generate-icon">
            <LayoutGrid size={20} aria-hidden="true" />
          </span>
          <div>
            <h2>Array</h2>
            <span>
              Copies of <b>{label}</b>, starting where it stands
            </span>
          </div>
          <button type="button" className="generate-close" aria-label="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="generate-body">
          {segmented("array-shape", "Shape", shape, setShape, [
            ["row", "Row"],
            ["grid", "Grid"],
            ["circle", "Circle"],
          ])}
          <div className="generate-row">
            {field("array-count", "Count, with the selection", count, setCount)}
            {shape === "row" &&
              segmented("array-axis", "Direction", axis, setAxis, [
                ["x", "Across (X)"],
                ["z", "In depth (Z)"],
              ])}
            {shape === "grid" && field("array-columns", "Columns", columns, setColumns)}
            {shape === "circle" && field("array-radius", "Radius", radius, setRadius, "m")}
          </div>
          {shape === "row" && field("array-spacing", "Spacing", spacing, setSpacing, "m")}
          {shape === "grid" && (
            <div className="generate-row">
              {field("array-spacing", "Spacing across", spacing, setSpacing, "m")}
              {field("array-depth", "Spacing in depth", depth, setDepth, "m")}
            </div>
          )}
          {shape === "circle" &&
            segmented("array-facing", "Facing", facing, setFacing, [
              ["center", "The centre"],
              ["outward", "Outward"],
              ["keep", "As it is"],
            ])}
          <div className="generate-field">
            <label id="array-variation">Variation</label>
            <div className="array-variation" role="group" aria-labelledby="array-variation">
              {field("array-offset", "Offset", offset, setOffset, "m")}
              {field("array-turn", "Turn", turn, setTurn, "°")}
              {field("array-size", "Size", size, setSize, "%")}
            </div>
            <small className="generate-hint">
              Up to this much off each copy, the same each time this dialog is open.
            </small>
          </div>
          <label className="array-check">
            <input
              type="checkbox"
              checked={group}
              onChange={(event) => setGroup(event.target.checked)}
            />
            Group the copies with the selection
          </label>
        </div>
        {problem && (
          <p className="generate-error" role="alert">
            {problem}
          </p>
        )}
        <footer className="generate-foot">
          <span />
          <div className="generate-actions">
            <button type="button" className="secondary-button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={Boolean(problem)}>
              Make {Number.isInteger(total) && total > 1 ? total - 1 : ""} copies
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}

const round = (value: number) => Math.round(value * 20) / 20;

/** A spacing that leaves a little room beside a footprint `width` metres across. */
export function suggestedSpacing(width: number): number {
  return Math.max(0.25, round(width + 0.3));
}
