import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

export type SunAngles = { sunAzimuth: number; sunElevation: number };

const MIN_ELEVATION = 5;
const directions = ["front", "front-right", "right", "back-right", "back"] as const;

/** The dial is the Top view: +X to the right, +Z (the Front camera) at the bottom. */
function toPoint({ sunAzimuth, sunElevation }: SunAngles): [number, number] {
  const radius = (90 - sunElevation) / (90 - MIN_ELEVATION);
  const angle = (sunAzimuth * Math.PI) / 180;
  return [Math.sin(angle) * radius, Math.cos(angle) * radius];
}

function fromPoint(x: number, y: number): SunAngles {
  const radius = Math.min(1, Math.hypot(x, y));
  return {
    sunAzimuth: Math.round((Math.atan2(x, y) * 180) / Math.PI),
    sunElevation: Math.round(90 - radius * (90 - MIN_ELEVATION)),
  };
}

function describe({ sunAzimuth, sunElevation }: SunAngles): string {
  if (sunElevation >= 85) return "Overhead";
  const sector = Math.round(Math.abs(sunAzimuth) / 45);
  const side = directions[sector]!.replace("right", sunAzimuth < 0 ? "left" : "right");
  return `${side[0]!.toUpperCase()}${side.slice(1)} · ${Math.round(sunElevation)}° high`;
}

const wrap = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;
const clampElevation = (degrees: number) => Math.min(90, Math.max(MIN_ELEVATION, degrees));

/**
 * Drag the sun around the scene seen from above: the angle sets where light comes
 * from and the distance from the centre how low it sits. Its shadow points away.
 */
export function SunDial({
  value,
  sunColor,
  skyTop,
  skyHorizon,
  onPreview,
  onChange,
}: {
  value: SunAngles;
  sunColor: string;
  skyTop: string;
  skyHorizon: string;
  onPreview(value: SunAngles | null): void;
  onChange(value: SunAngles): void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [draft, setDraft] = useState<SunAngles | null>(null);
  // Set while a drag or key press has previewed a value that is not yet saved.
  const pending = useRef<SunAngles | null>(null);
  const shown = draft ?? value;
  useEffect(() => setDraft(null), [value.sunAzimuth, value.sunElevation]);

  const preview = (next: SunAngles) => {
    pending.current = next;
    setDraft(next);
    onPreview(next);
  };
  const commit = () => {
    const draft = pending.current;
    if (!draft) return;
    pending.current = null;
    if (
      draft.sunAzimuth === Math.round(value.sunAzimuth) &&
      draft.sunElevation === Math.round(value.sunElevation)
    ) {
      setDraft(null);
      onPreview(null);
    } else onChange(draft);
  };
  const track = (event: PointerEvent<SVGSVGElement>) => {
    const box = svg.current!.getBoundingClientRect();
    // The dial circle spans 1/1.3 of the half-width; labels sit outside it.
    const scale = box.width / 2 / 1.3;
    preview(
      fromPoint(
        (event.clientX - box.left - box.width / 2) / scale,
        (event.clientY - box.top - box.height / 2) / scale,
      ),
    );
  };
  const nudge = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = event.shiftKey ? 1 : 5;
    const change: Record<string, (angles: SunAngles) => SunAngles> = {
      ArrowLeft: (a) => ({ ...a, sunAzimuth: wrap(a.sunAzimuth - step) }),
      ArrowRight: (a) => ({ ...a, sunAzimuth: wrap(a.sunAzimuth + step) }),
      ArrowUp: (a) => ({ ...a, sunElevation: clampElevation(a.sunElevation + step) }),
      ArrowDown: (a) => ({ ...a, sunElevation: clampElevation(a.sunElevation - step) }),
    };
    const apply = change[event.key];
    if (!apply) return;
    event.preventDefault();
    preview(
      apply({
        sunAzimuth: Math.round(shown.sunAzimuth),
        sunElevation: Math.round(shown.sunElevation),
      }),
    );
  };

  const [x, y] = toPoint(shown);
  const shadow = Math.min(1, 0.3 / Math.tan((shown.sunElevation * Math.PI) / 180));
  const length = Math.hypot(x, y) || 1;
  const label = describe(shown);
  return (
    <div className="sun-dial">
      <svg
        ref={svg}
        viewBox="-1.3 -1.3 2.6 2.6"
        role="slider"
        tabIndex={0}
        aria-label="Sun position"
        aria-valuetext={label}
        aria-valuenow={Math.round(shown.sunElevation)}
        aria-valuemin={MIN_ELEVATION}
        aria-valuemax={90}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          track(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) track(event);
        }}
        onPointerUp={commit}
        onPointerCancel={commit}
        onKeyDown={nudge}
        onKeyUp={commit}
        onBlur={commit}
      >
        <defs>
          <radialGradient id="sun-dial-sky">
            <stop offset="0" stopColor={skyTop} />
            <stop offset="1" stopColor={skyHorizon} />
          </radialGradient>
        </defs>
        <circle className="sun-dial-face" r="1" fill="url(#sun-dial-sky)" />
        <circle className="sun-dial-ring" r={30 / 85} />
        <circle className="sun-dial-ring" r={60 / 85} />
        <path className="sun-dial-axis" d="M -1 0 H 1 M 0 -1 V 1" />
        <text x="0" y="-1.14">
          Back
        </text>
        <text x="0" y="1.16">
          Front
        </text>
        <text x="-1.16" y="0.01">
          L
        </text>
        <text x="1.16" y="0.01">
          R
        </text>
        <line
          className="sun-dial-shadow"
          x1="0"
          y1="0"
          x2={(-x / length) * shadow}
          y2={(-y / length) * shadow}
        />
        <rect
          className="sun-dial-subject"
          x="-0.07"
          y="-0.07"
          width="0.14"
          height="0.14"
          rx="0.02"
        />
        <circle cx={x} cy={y} r="0.2" fill={sunColor} opacity="0.4" />
        <circle className="sun-dial-sun" cx={x} cy={y} r="0.12" fill={sunColor} />
      </svg>
      <p aria-hidden="true">{label}</p>
    </div>
  );
}
