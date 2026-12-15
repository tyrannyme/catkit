import { defineState } from "eve/context";
import {
  conductorModelId,
  modelFromMessageText,
  type ConductorModelId,
} from "../../src/shared/models.ts";

export const activeConductorModel = defineState<ConductorModelId | null>(
  "catkit.active-model",
  () => null,
);

export function rememberIncomingModel(message: string): void {
  const model = modelFromMessageText(message);
  if (model) activeConductorModel.update(() => model);
}

/** The model the latest incoming message chose, or the default. */
export function selectedConductorModel(): ConductorModelId {
  return conductorModelId(activeConductorModel.get() ?? "");
}
