import { useEffect, useState } from "react";
import { ChartNoAxesCombined } from "@/icons.tsx";
import type { PackModel } from "@shared/pack.ts";
import { comparisonRevision } from "@shared/model-comparison.ts";
import { selectedRevision } from "@shared/pack.ts";
import { inspectGlbComplexity, type GlbComplexity } from "@shared/glb-complexity.ts";
import { InspectorSection } from "./inspector-fields.tsx";
import "./model-complexity.css";

type State = { key: string; current?: GlbComplexity; previous?: GlbComplexity; error?: string };
const count = (value: number) => new Intl.NumberFormat().format(value);
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;

function delta(
  current: number,
  previous: number | undefined,
  sourceVersion: string,
): string | undefined {
  if (previous === undefined) return undefined;
  const difference = current - previous;
  return `${difference > 0 ? "+" : ""}${count(difference)} vs ${sourceVersion}`;
}

async function readComplexity(packId: string, path: string): Promise<GlbComplexity> {
  return inspectGlbComplexity(await window.catkit.readAssetBytes(packId, path));
}

export function ModelComplexity({ packId, model }: { packId: string; model: PackModel }) {
  const revision = selectedRevision(model);
  const previous = revision ? comparisonRevision(model, revision) : undefined;
  const sourceVersion = previous ? `v${model.revisions.indexOf(previous) + 1}` : "base version";
  const key = `${packId}:${revision?.path ?? ""}:${previous?.path ?? ""}`;
  const [state, setState] = useState<State>();
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    if (!revision) return;
    let current = true;
    setShowAll(false);
    void readComplexity(packId, revision.path).then(
      async (metrics) => {
        if (!current) return;
        setState({ key, current: metrics });
        if (previous) {
          try {
            const parent = await readComplexity(packId, previous.path);
            if (current) setState({ key, current: metrics, previous: parent });
          } catch {
            // Current revision remains inspectable when an old source file is missing.
          }
        }
      },
      (cause) => {
        if (current)
          setState({ key, error: cause instanceof Error ? cause.message : String(cause) });
      },
    );
    return () => {
      current = false;
    };
  }, [key, packId, revision?.path, previous?.path]);

  if (!revision) return null;
  const ready = state?.key === key ? state : undefined;
  const metrics = ready?.current;
  const triangleDelta = metrics
    ? delta(metrics.triangles, ready?.previous?.triangles, sourceVersion)
    : undefined;
  const vertexDelta = metrics
    ? delta(metrics.exportedVertices, ready?.previous?.exportedVertices, sourceVersion)
    : undefined;
  return (
    <InspectorSection
      title="Complexity"
      icon={<ChartNoAxesCombined size={15} aria-hidden="true" />}
      hint={metrics ? `${count(metrics.triangles)} tris` : undefined}
    >
      {!ready ? (
        <p className="inspector-hint">Reading model geometry…</p>
      ) : ready.error ? (
        <p className="inspector-hint" role="alert">
          {ready.error}
        </p>
      ) : (
        metrics && (
          <>
            <div className="model-complexity-stats">
              <div title="Rendered triangles in this GLB scene, including repeated mesh nodes.">
                <strong>{count(metrics.triangles)}</strong>
                <span>Triangles</span>
                {triangleDelta && <small>{triangleDelta}</small>}
              </div>
              <div title="Unique used POSITION accessor records in the GLB. UV seams and hard normals can duplicate source vertices in the export.">
                <strong>{count(metrics.exportedVertices)}</strong>
                <span>Exported vertices</span>
                {vertexDelta && <small>{vertexDelta}</small>}
              </div>
            </div>
            <p className="model-complexity-note">
              Triangles include repeated mesh nodes. Exported vertices count each used geometry
              accessor once and can include copies at UV seams or hard edges.
            </p>
            {metrics.warnings
              .filter((warning) => warning.includes("UV coordinates"))
              .map((warning) => (
                <p className="model-complexity-warning" key={warning}>
                  {warning}
                </p>
              ))}
            <details className="model-complexity-details">
              <summary>Geometry and texture details</summary>
              <dl>
                <div title="One base primitive submission per mesh part before batching, shadows, or other render passes.">
                  <dt>Mesh parts</dt>
                  <dd>{count(metrics.primitivePasses)}</dd>
                </div>
                <div>
                  <dt>Mesh nodes</dt>
                  <dd>{count(metrics.meshInstances)}</dd>
                </div>
                <div>
                  <dt>Materials used</dt>
                  <dd>{count(metrics.uniqueMaterials)}</dd>
                </div>
                <div>
                  <dt>Images in file</dt>
                  <dd>{count(metrics.images)}</dd>
                </div>
                {metrics.dimensions && (
                  <div title="Axis-aligned X × Y × Z size from accessor bounds and GLB node transforms. glTF uses meters; authoring scale may vary.">
                    <dt>Size (m)</dt>
                    <dd>{metrics.dimensions.map((value) => value.toFixed(2)).join(" × ")}</dd>
                  </div>
                )}
                <div title="Compressed image data stored in the GLB, not estimated GPU memory.">
                  <dt>Embedded image data</dt>
                  <dd>{size(metrics.embeddedImageBytes)}</dd>
                </div>
                <div>
                  <dt>GLB file</dt>
                  <dd>{size(metrics.fileBytes)}</dd>
                </div>
              </dl>
              <p className="model-complexity-note">
                Mesh parts approximate base primitive passes before batching. Actual draw calls
                depend on the scene and renderer.
              </p>
              {metrics.parts.length > 0 && (
                <div className="model-complexity-parts">
                  <h4>Heaviest parts</h4>
                  {(showAll ? metrics.parts : metrics.parts.slice(0, 5)).map((part, partIndex) => (
                    <div key={`${part.name}:${partIndex}`}>
                      <span title={part.name}>{part.name}</span>
                      <strong>{count(part.triangles)} tris</strong>
                    </div>
                  ))}
                  {metrics.parts.length > 5 && (
                    <button type="button" onClick={() => setShowAll(!showAll)}>
                      {showAll ? "Show top 5" : `Show all ${metrics.parts.length} parts`}
                    </button>
                  )}
                </div>
              )}
              {metrics.warnings
                .filter((warning) => !warning.includes("UV coordinates"))
                .map((warning) => (
                  <p className="model-complexity-note" key={warning}>
                    {warning}
                  </p>
                ))}
            </details>
          </>
        )
      )}
    </InspectorSection>
  );
}
