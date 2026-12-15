import { z } from "zod";

export interface ScriptEdit {
  oldText: string;
  newText: string;
}

export const scriptEditSchema = z.object({
  oldText: z
    .string()
    .min(1)
    .describe(
      "Exact current text, including indentation, matching exactly once. Include a few surrounding lines when a line repeats.",
    ),
  newText: z.string().describe("Replacement text; empty deletes oldText."),
});

/** A patched script may outgrow one code input, but stays readable in pack_context. */
export const maxEditedScriptLength = 40_000;

/** What the edits change, for error messages that say where to reread it. */
export interface EditTarget {
  noun: string;
  reread: string;
  tooLong: string;
}

const modelScript: EditTarget = {
  noun: "script",
  reread: "pack_context model details",
  tooLong:
    "Simplify it, move shared code into a pack module, or add the next stage as a code refinement on the saved scene.",
};

export const packModuleTarget = (name: string): EditTarget => ({
  noun: `module ${name}`,
  reread: `pack_context module: "${name}"`,
  tooLong: "Split it into smaller modules.",
});

const lineAt = (text: string, index: number) => text.slice(0, index).split("\n").length;

function excerpt(lines: string[], first: number, count: number): string {
  return lines
    .slice(Math.max(0, first - 1), first - 1 + Math.min(count, 6))
    .map((line) => (line.length > 160 ? `${line.slice(0, 160)}…` : line))
    .join("\n");
}

/** Points at the script lines closest to text that did not match, so a retry can quote them. */
function nearest(script: string, oldText: string, target: EditTarget): string {
  const lines = script.split("\n");
  const wanted = oldText.split("\n").map((line) => line.trim());
  for (const [offset, line] of wanted.entries()) {
    if (line.length < 4) continue;
    const found = lines.findIndex((candidate) => candidate.includes(line));
    if (found < 0) continue;
    const start = Math.max(1, found + 1 - offset);
    return ` The ${target.noun} near line ${start} reads:\n${excerpt(lines, start, wanted.length)}\n`;
  }
  return ` None of its lines appear in the ${target.noun}; reread it with ${target.reread}.`;
}

/**
 * Applies exact replacements in order, each to the result of the ones before, like a
 * str_replace editor. Each oldText must match exactly once.
 */
export function applyScriptEdits(
  script: string,
  edits: ScriptEdit[],
  target: EditTarget = modelScript,
): string {
  let result = script;
  for (const [index, { oldText, newText }] of edits.entries()) {
    const label = `Edit ${index + 1} of ${edits.length}`;
    const matches: number[] = [];
    for (let at = result.indexOf(oldText); at >= 0; at = result.indexOf(oldText, at + 1))
      matches.push(at);
    if (!matches.length)
      throw new Error(
        `${label}: oldText was not found${index ? " after the earlier edits" : ""}. Copy it exactly from the current ${target.noun}, including indentation.${nearest(result, oldText, target)} Nothing was run or saved.`,
      );
    if (matches.length > 1) {
      const lines = matches.slice(0, 6).map((at) => lineAt(result, at));
      throw new Error(
        `${label}: oldText matches ${matches.length} places, at lines ${lines.join(", ")}. Include more surrounding lines so it matches once. Nothing was run or saved.`,
      );
    }
    const at = matches[0]!;
    result = result.slice(0, at) + newText + result.slice(at + oldText.length);
  }
  if (result === script)
    throw new Error(`The edits leave the ${target.noun} unchanged. Nothing was run or saved.`);
  if (result.length > maxEditedScriptLength)
    throw new Error(
      `The edited ${target.noun} would be ${result.length} characters, over the ${maxEditedScriptLength} limit. ${target.tooLong}`,
    );
  return result;
}
