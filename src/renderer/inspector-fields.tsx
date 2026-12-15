import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight } from "@/icons.tsx";

const openKey = (title: string) => `catkit.section-open:${title}`;

/** Open state for a disclosure, remembered per key across models and scenes. */
function useRememberedOpen(key: string, fallback: boolean) {
  const [isOpen, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(openKey(key));
      return saved === null ? fallback : saved === "1";
    } catch {
      return fallback;
    }
  });
  const toggle = (next: boolean) => {
    setOpen(next);
    try {
      localStorage.setItem(openKey(key), next ? "1" : "0");
    } catch {
      /* Sections still toggle without browser storage. */
    }
  };
  return [isOpen, toggle] as const;
}

/**
 * A collapsible inspector group. Whether it is open is remembered per title, so
 * a section the user expanded stays expanded across models and scenes.
 */
export function InspectorSection({
  title,
  children,
  open = false,
  hint,
  hintClassName,
  actions,
}: {
  title: string;
  /** Accepted for older call sites; Spectrum accordion headers carry no icon. */
  icon?: ReactNode;
  children: ReactNode;
  open?: boolean;
  hint?: string | number | undefined;
  hintClassName?: string | undefined;
  /** Buttons at the right of the header, outside the toggle. */
  actions?: ReactNode;
}) {
  const [isOpen, setOpen] = useRememberedOpen(title, open);
  return (
    <Collapsible.Root className="inspector-section" open={isOpen} onOpenChange={setOpen}>
      <div className="inspector-section-header">
        <Collapsible.Trigger className="inspector-section-trigger">
          <ChevronRight size={14} className="inspector-section-chevron" />
          <span>{title}</span>
          {hint !== undefined && hint !== "" && <small className={hintClassName}>{hint}</small>}
        </Collapsible.Trigger>
        {actions}
      </div>
      <Collapsible.Panel className="inspector-section-body">{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** Settings most people leave alone, folded inside a section. */
export function InspectorMore({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useRememberedOpen(id, false);
  return (
    <details
      className="inspector-more"
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{title}</summary>
      <div className="inspector-more-body">{children}</div>
    </details>
  );
}

/** A small heading that splits one section into readable groups. */
export function InspectorGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="inspector-group" role="group" aria-label={title}>
      <h4>{title}</h4>
      {children}
    </div>
  );
}

export function SegmentedField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange(value: T): void;
}) {
  return (
    <div className="inspector-segmented" role="radiogroup" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={value === option}
          onClick={() => {
            if (value !== option) onChange(option);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const round = (value: number) => Number(value.toFixed(3));

/**
 * A bounded amount. Dragging previews the value and saves once on release, so a
 * drag is one undo step. The number beside the label accepts exact values.
 */
export function SliderField({
  label,
  value,
  min,
  max,
  step = 0.1,
  onChange,
  onPreview,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange(value: number): void;
  onPreview?: ((value: number | null) => void) | undefined;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const range = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, onChange, onPreview });
  latest.current = { value, onChange, onPreview };
  useEffect(() => setDraft(null), [value]);
  useEffect(() => {
    const input = range.current;
    if (!input) return;
    // React's onChange fires on every step; the native change event fires on release.
    const commit = () => {
      const next = input.valueAsNumber;
      const current = latest.current;
      if (next !== round(current.value)) current.onChange(next);
      else {
        setDraft(null);
        current.onPreview?.(null);
      }
    };
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, []);
  const shown = draft ?? value;
  return (
    <div className="inspector-slider">
      <label>
        <span>{label}</span>
        <input
          key={shown}
          type="number"
          aria-label={`${label} value`}
          min={min}
          max={max}
          step={step}
          defaultValue={round(shown)}
          onBlur={(event) => {
            const v = event.currentTarget.valueAsNumber;
            if (Number.isFinite(v) && v >= min && v <= max) {
              if (v !== round(value)) onChange(v);
            } else event.currentTarget.value = String(round(value));
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </label>
      <input
        ref={range}
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={shown}
        style={{ "--fill": `${((shown - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={(event) => {
          const next = event.currentTarget.valueAsNumber;
          setDraft(next);
          onPreview?.(next);
        }}
      />
    </div>
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  step = 0.1,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange(value: number): void;
}) {
  return (
    <label className="inspector-number">
      <span>{label}</span>
      <input
        key={value}
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step={step}
        defaultValue={Number(value.toFixed(3))}
        onBlur={(event) => {
          const v = event.currentTarget.valueAsNumber;
          if (Number.isFinite(v) && v >= min && v <= max) {
            if (v !== value) onChange(v);
          } else event.currentTarget.value = String(value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}
/**
 * A whole number that may be left empty: empty means the setting is off and `placeholder`
 * shows what applies instead. Saves on blur or Enter; a value out of range goes back.
 */
export function OptionalNumberField({
  label,
  value,
  placeholder,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number | undefined;
  placeholder: string;
  min: number;
  max: number;
  onChange(value: number | null): void;
}) {
  return (
    <label className="inspector-number">
      <span>{label}</span>
      <input
        key={value ?? "empty"}
        aria-label={label}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        placeholder={placeholder}
        defaultValue={value ?? ""}
        onBlur={(event) => {
          const input = event.currentTarget;
          if (input.value.trim() === "") {
            if (value !== undefined) onChange(null);
            return;
          }
          const next = input.valueAsNumber;
          if (Number.isInteger(next) && next >= min && next <= max) {
            if (next !== value) onChange(next);
          } else input.value = value === undefined ? "" : String(value);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}
/** Two or three axes on one row, such as a position. */
export function VectorField({
  label,
  axes,
  value,
  min,
  max,
  step = 0.1,
  onChange,
}: {
  label: string;
  axes: readonly string[];
  value: readonly number[];
  min: number;
  max: number;
  step?: number;
  onChange(value: number[]): void;
}) {
  return (
    <fieldset className="inspector-vector">
      <legend>{label}</legend>
      <div style={{ gridTemplateColumns: `repeat(${axes.length}, minmax(0, 1fr))` }}>
        {axes.map((axis, index) => {
          const current = value[index]!;
          return (
            <label key={axis} data-axis={axis}>
              <span aria-hidden="true">{axis}</span>
              <input
                key={current}
                type="number"
                aria-label={`${label} ${axis}`}
                min={min}
                max={max}
                step={step}
                defaultValue={round(current)}
                onBlur={(event) => {
                  const v = event.currentTarget.valueAsNumber;
                  if (Number.isFinite(v) && v >= min && v <= max) {
                    if (v === round(current)) return;
                    const next = [...value];
                    next[index] = v;
                    onChange(next);
                  } else event.currentTarget.value = String(round(current));
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.currentTarget.blur();
                }}
              />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function ColorField({
  label,
  value,
  onChange,
  onPreview,
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  /** The colour while the picker is open; null when it closes unchanged. */
  onPreview?: ((value: string | null) => void) | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ value, onChange, onPreview });
  latest.current = { value, onChange, onPreview };
  // The input remounts with each saved value, so the listener follows it.
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    // React's onChange fires on every input event; the native change event fires once,
    // when the picker closes, so a pick is one undo step.
    const commit = () => {
      const current = latest.current;
      if (element.value !== current.value) current.onChange(element.value);
      else current.onPreview?.(null);
    };
    element.addEventListener("change", commit);
    return () => element.removeEventListener("change", commit);
  }, [value]);
  return (
    <label className="inspector-color">
      <span>{label}</span>
      <input
        ref={input}
        key={value}
        type="color"
        aria-label={label}
        defaultValue={value}
        onChange={(event) => onPreview?.(event.currentTarget.value)}
        onBlur={(event) => {
          // A picker closed without a pick leaves no preview behind.
          if (event.currentTarget.value === value) onPreview?.(null);
        }}
      />
    </label>
  );
}
