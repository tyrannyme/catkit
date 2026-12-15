import { glbColorSlotReport } from "../../agent/lib/glb-palette.ts";
import { palettesFor, type ColorSlot } from "../shared/instance-colors.ts";
import { selectedRevision, type Pack } from "../shared/pack.ts";
import { readAssetBytes } from "./store.ts";

type SlotReport = { slots: ColorSlot[]; unnamed: number };
const reports = new Map<string, SlotReport>();

/**
 * The colours a placed copy of a model can override, read from its selected GLB: the
 * list the agent's playground_context shows and the inspector's colour swatches edit.
 */
export function modelColorSlots(pack: Pack, modelId: string): SlotReport {
  const model = pack.models.find((item) => item.id === modelId);
  const revision = model && selectedRevision(model);
  if (!revision) return { slots: [], unnamed: 0 };
  const palettes = palettesFor(pack.palettes, revision.paletteId);
  // A revision's file never changes, so its slots only depend on the palettes that
  // name them. Reading them decodes the GLB's textures, too slow to repeat on every
  // selection.
  const key = `${pack.id}\n${revision.path}\n${JSON.stringify(palettes)}`;
  const known = reports.get(key);
  if (known) return known;
  const report = glbColorSlotReport(readAssetBytes(pack.id, revision.path), palettes);
  if (reports.size >= 64) reports.delete(reports.keys().next().value!);
  reports.set(key, report);
  return report;
}
