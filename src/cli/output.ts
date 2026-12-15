import type { Result } from "../engine/protocol.ts";
import type { ErrorCode, ErrorInfo } from "../shared/errors.ts";

/** What a program reads: the operation's own data, with the images' files beside it. */
export function resultValue(
  { data, images, warning }: Result,
  more: { jobId?: string; repeat?: true | undefined } = {},
): unknown {
  const { jobId, repeat } = more;
  const extra = {
    ...(images?.length && { images: images.map(({ path }) => path) }),
    ...(warning && { warning }),
    ...(jobId && { jobId }),
    ...(repeat && { repeat }),
  };
  if (!data || typeof data !== "object" || Array.isArray(data))
    return Object.keys(extra).length ? { result: data, ...extra } : data;
  return { ...data, ...extra };
}

/** Plain text for a person: names and values, indented, without JSON's punctuation. */
export function readable(value: unknown, indent = ""): string {
  if (value === null || value === undefined) return "none";
  if (typeof value !== "object") return String(value).trimEnd().replaceAll("\n", `\n${indent}`);
  if (Array.isArray(value) && value.length && value.every((item) => typeof item === "number"))
    return value.join(" × ");
  const inner = `${indent}  `;
  const lines = Array.isArray(value)
    ? value.map((item) => `- ${readable(item, inner)}`)
    : Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => {
          const text = readable(item, inner);
          const below =
            text.includes("\n") || (typeof item === "object" && /^(- |\w+: )/.test(text));
          return below ? `${key}:\n${inner}${text}` : `${key}: ${text}`;
        });
  return lines.length ? lines.join(`\n${indent}`) : "none";
}

const codes: Partial<Record<ErrorCode, number>> = {
  bad_input: 2,
  not_found: 3,
  ambiguous: 3,
  needs_approval: 4,
  needs_person: 4,
  paid_off: 4,
  blender_missing: 5,
  renderer_unavailable: 5,
  missing: 5,
  damaged: 5,
  engine_unreachable: 5,
  claimed: 6,
  conflict: 6,
  busy: 6,
  checks_failed: 8,
};
export const stillRunning = 7;
export const notPassed = 8;
export const exitCode = ({ code }: ErrorInfo): number => codes[code] ?? 1;

export const exitCodes = `0 done, 1 failed, 2 wrong usage, 3 not found or ambiguous, 4 needs the person,
5 something is missing or damaged (Blender, a browser, a file), 6 claimed, busy or changed by someone,
7 still running when the wait ended, 8 the checks or the review said no`;
