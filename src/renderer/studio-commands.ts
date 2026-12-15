import type { PackModel } from "@shared/pack.ts";
import type { AlignTo, Axis } from "@shared/scene-arrange.ts";
import type { ConversationSource } from "./conversation-commands.ts";
import type { StudioView } from "./inspector-rail.tsx";

/**
 * What the open studio can do, for the app's menus and shortcuts, which live outside
 * it. The studio rewrites this on every render, so readers always see current state.
 */
export type StudioCommands = {
  view: StudioView;
  showView(view: StudioView): void;
  inspectorOpen: boolean;
  toggleInspector(): void;
  assetsOpen: boolean;
  toggleAssets(): void;
  canUndo: boolean;
  canRedo: boolean;
  /** The step Undo would take back, such as "Agent: arrange playground". */
  undoLabel: string | null;
  redoLabel: string | null;
  undo(): void;
  redo(): void;
  /** Groups the selected scene objects (Ctrl G); missing with nothing selected. */
  group: (() => void) | undefined;
  /** Takes the selected objects out of their groups (Ctrl Shift G); missing when none are grouped. */
  ungroup: (() => void) | undefined;
  /** Lines up the selection (two or more objects); missing otherwise. */
  align: ((axis: Axis, to: AlignTo) => void) | undefined;
  /** Spaces the selection evenly (three or more objects); missing otherwise. */
  distribute: ((axis: Axis) => void) | undefined;
  /** Opens Array… for the selection; missing with nothing selected. */
  array: (() => void) | undefined;
  /** Shows only the ready models in the Assets panel. */
  showReadyModels(): void;
  frame(all?: boolean): void;
  capture(): void;
  annotate(): void;
  newModel(): void;
  importModel(): void;
  /** The pack's models, which command search shows by their thumbnails. */
  models: readonly PackModel[];
  openModel(id: string): void;
  scenes: ReadonlyArray<{ id: string; name: string }>;
  activeSceneId: string;
  openScene(id: string): void;
  /** The open pack's conversations and what Ctrl K can do with them. */
  conversations: Omit<ConversationSource, "statuses" | "open">;
};
