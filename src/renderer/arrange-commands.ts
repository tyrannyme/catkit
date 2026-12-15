import type { AlignTo, Axis } from "@shared/scene-arrange.ts";
import {
  AlignBottom,
  AlignCenter,
  AlignLeft,
  AlignMiddle,
  AlignRight,
  AlignTop,
  DistributeHorizontally,
  DistributeVertically,
  type IconComponent,
} from "@/icons.tsx";

/**
 * The selection's align and distribute commands, as the Edit menu, command search and
 * the task bar list them. Seen from the front: X runs left to right, Y bottom to top
 * and Z back to front.
 */
export type AlignCommand = { axis: Axis; to: AlignTo; label: string; icon: IconComponent };

export const alignCommands: AlignCommand[] = [
  { axis: "x", to: "min", label: "Align left", icon: AlignLeft },
  { axis: "x", to: "center", label: "Align centres across", icon: AlignCenter },
  { axis: "x", to: "max", label: "Align right", icon: AlignRight },
  { axis: "y", to: "min", label: "Align bottoms", icon: AlignBottom },
  { axis: "y", to: "center", label: "Align middles", icon: AlignMiddle },
  { axis: "y", to: "max", label: "Align tops", icon: AlignTop },
  { axis: "z", to: "min", label: "Align backs", icon: AlignTop },
  { axis: "z", to: "center", label: "Align centres in depth", icon: AlignMiddle },
  { axis: "z", to: "max", label: "Align fronts", icon: AlignBottom },
];

export const distributeCommands: { axis: Axis; label: string; icon: IconComponent }[] = [
  { axis: "x", label: "Distribute across", icon: DistributeHorizontally },
  { axis: "y", label: "Distribute vertically", icon: DistributeVertically },
  { axis: "z", label: "Distribute in depth", icon: DistributeVertically },
];
