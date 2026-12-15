import { validateBytes, type ValidationMessage, type ValidationReport } from "gltf-validator";
import type { GlbDocument } from "../../src/shared/glb-complexity.ts";
import { parseGlb } from "../../src/shared/glb.ts";

/** What the validator found, once for each kind of it. */
export type ValidationIssue = Pick<ValidationMessage, "code" | "severity" | "message"> & {
  /** How often, when more than once. */
  count?: number;
  /** The first few meshes, materials or other things it is about. */
  in?: string[];
};

export type GlbValidation =
  | {
      status: "ok" | "issues" | "incomplete";
      errors: number;
      warnings: number;
      infos: number;
      hints: number;
      truncated: boolean;
      issues: ValidationIssue[];
      guidance: string;
    }
  | { status: "failed"; error: string; guidance: string };

type Validator = typeof validateBytes;

/** `/meshes/3/primitives/0` as the mesh's name, which a build script knows it by. */
function named(pointer: string, document: GlbDocument): string {
  const [, kind, index] = pointer.split("/");
  const lists = document as unknown as Record<string, { name?: string }[] | undefined>;
  const name = kind && lists[kind]?.[Number(index)]?.name;
  return name ? `${kind.replace(/(?<=mesh)es$|s$/, "")} "${name}"` : pointer;
}

/** A model of twenty meshes repeats one fault twenty times. */
function grouped(messages: ValidationMessage[], bytes: Uint8Array): ValidationIssue[] {
  const found = new Map<string, ValidationIssue & { count: number; in: string[] }>();
  let document: GlbDocument | undefined;
  for (const { code, severity, message, pointer } of messages) {
    if (severity > 1) continue;
    const known = found.get(code) ?? { code, severity, message, count: 0, in: [] };
    found.set(code, known);
    known.count += 1;
    if (!pointer || known.in.length >= 4) continue;
    try {
      document ??= parseGlb(bytes).document as GlbDocument;
    } catch {
      document = {} as GlbDocument;
    }
    const name = named(pointer, document);
    if (!known.in.includes(name)) known.in.push(name);
  }
  return [...found.values()].slice(0, 8).map(({ count, in: places, ...issue }) => ({
    ...issue,
    ...(count > 1 && { count }),
    ...(places.length && { in: places }),
  }));
}

/** Validate the exported artifact once; return bounded diagnostics in the tool result. */
export async function inspectGlbValidation(
  bytes: Uint8Array,
  validator: Validator = validateBytes,
): Promise<GlbValidation> {
  try {
    const report: ValidationReport = await validator(bytes, {
      format: "glb",
      maxIssues: 100,
      writeTimestamp: false,
      // A normal map without tangents: glTF has every program work them out the same way, the
      // one Blender paints normal maps for, and the file is smaller without them.
      ignoredIssues: ["MESH_PRIMITIVE_GENERATED_TANGENT_SPACE"],
    });
    const found = report.issues;
    if (!found || !Array.isArray(found.messages)) throw new Error("Invalid validation report.");
    const status = found.truncated
      ? "incomplete"
      : found.numErrors || found.numWarnings
        ? "issues"
        : "ok";
    return {
      status,
      errors: found.numErrors,
      warnings: found.numWarnings,
      infos: found.numInfos,
      hints: found.numHints,
      truncated: found.truncated,
      issues: grouped(found.messages, bytes),
      guidance:
        status === "ok"
          ? "GLB validation found no errors or warnings. Review the exported preview and task requirements before marking ready."
          : status === "incomplete"
            ? "GLB validation found more issues than it could report. Review the diagnostics and rerun validation before marking ready."
            : "Review GLB diagnostics and repair errors before marking ready. Validation does not assess visual quality.",
    };
  } catch (cause) {
    return {
      status: "failed",
      error: (cause instanceof Error ? cause.message : String(cause)).slice(0, 300),
      guidance:
        "GLB validation did not complete. Do not treat this revision as validated or ready.",
    };
  }
}
