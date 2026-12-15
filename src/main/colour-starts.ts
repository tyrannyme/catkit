import { createHash } from "node:crypto";

/**
 * Colours for a pack that has none yet. Left to themselves, models give nearly every pack the same
 * few colours and then find a setting that explains them, so the starting point is drawn from the
 * pack's ID: three sets that differ in hue, strength and lightness, the same at every read.
 */
export interface ColourStart {
  character: string;
  main: string;
  second: string;
  dark: string;
  light: string;
  accent: string;
  backdrop: string;
}

const strengths = [
  { name: "quiet", chroma: 0.035 },
  { name: "soft", chroma: 0.085 },
  { name: "vivid", chroma: 0.17 },
];
const keys = [
  { name: "dark", lightness: 0.36 },
  { name: "mid-toned", lightness: 0.6 },
  { name: "pale", lightness: 0.83 },
];

export function colourStarts(packId: string): ColourStart[] {
  const bytes = createHash("sha256").update(packId).digest();
  let at = 0;
  const draw = (count: number) => bytes.readUInt16BE((at++ % 16) * 2) % count;
  const hue = draw(360);
  const strengthTurn = draw(3);
  const keyTurn = draw(3);
  const keyStep = 1 + draw(2);
  return [0, 1, 2].map((index) => {
    const main = hue + index * 120 + draw(51) - 25;
    const strength = strengths[(strengthTurn + index) % 3]!;
    const key = keys[(keyTurn + index * keyStep) % 3]!;
    const second = main + [-60, -30, 30, 60, 150, 180][draw(6)]!;
    const accent = main + [-120, -90, 90, 120, 180][draw(5)]!;
    const isPale = key.lightness > 0.7;
    return {
      character: `${strength.name}, ${key.name}`,
      main: hex(key.lightness, strength.chroma, main),
      second: hex(key.lightness + (isPale ? -0.22 : 0.22), strength.chroma * 0.7, second),
      dark: hex(0.24, 0.03, main),
      light: hex(0.95, 0.015, second),
      accent: hex(key.name === "mid-toned" ? 0.8 : 0.64, 0.17, accent),
      backdrop: hex(isPale ? 0.5 : 0.86, 0.03, second),
    };
  });
}

/** An OKLCH colour as sRGB hex, with its chroma lowered until sRGB can show it. */
function hex(lightness: number, chroma: number, hue: number): string {
  const angle = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  if (linear.some((value) => value < 0 || value > 1)) return hex(lightness, chroma * 0.95, hue);
  return `#${linear
    .map((value) => (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055))
    .map((value) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}
