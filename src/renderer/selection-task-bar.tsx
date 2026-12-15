import type { PackModel } from "@shared/pack.ts";
import type { AlignTo, Axis } from "@shared/scene-arrange.ts";
import {
  AlignLeft,
  Box,
  Copy,
  Eye,
  EyeOff,
  Focus,
  Group,
  LayoutGrid,
  Maximize2,
  MessageSquareQuote,
  MoreHorizontal,
  Trash2,
  Ungroup,
} from "@/icons.tsx";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/menu.tsx";
import { alignCommands, distributeCommands } from "./arrange-commands.ts";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import { shortcuts } from "./shortcuts.ts";

/**
 * Photoshop's contextual task bar for the selection: actions about the selected
 * objects only, floating above the viewport's bottom edge. Its labels drop below 640px
 * of viewport. Ask agent mentions the models in the composer; it never sends.
 */
export function SelectionTaskBar({
  packId,
  models,
  label,
  hidden,
  grouped,
  onOpenModel,
  onDuplicate,
  onToggleHidden,
  onGroup,
  onUngroup,
  onFrame,
  onAskAgent,
  onFocus,
  onRemove,
  onAlign,
  onDistribute,
  onArray,
}: {
  packId: string;
  /** The selected objects' models, each once; the first is shown. */
  models: readonly PackModel[];
  /** The model's name for one object, otherwise the group's name or a count. */
  label: string;
  hidden: boolean;
  /** Whether any selected object is in a group. */
  grouped: boolean;
  /** Missing when the selection shows several models. */
  onOpenModel: (() => void) | undefined;
  onDuplicate(): void;
  onToggleHidden(): void;
  onGroup(): void;
  onUngroup(): void;
  onFrame(): void;
  onAskAgent(): void;
  /** Missing for several objects; focus is on one subject. */
  onFocus: (() => void) | undefined;
  onRemove(): void;
  /** Missing for one object. */
  onAlign: ((axis: Axis, to: AlignTo) => void) | undefined;
  /** Missing for fewer than three objects. */
  onDistribute: ((axis: Axis) => void) | undefined;
  onArray(): void;
}) {
  const model = models[0]!;
  return (
    <div className="selection-task-bar viewport-bar" role="toolbar" aria-label={`${label} actions`}>
      <span className="selection-task-name" title={label}>
        <ModelThumbnail packId={packId} model={model} className="selection-task-thumb" />
        <strong>{label}</strong>
      </span>
      <div className="viewport-tool-divider" />
      {onOpenModel && (
        <button
          type="button"
          className="viewport-text-button"
          onClick={onOpenModel}
          title="Open in the Model view"
        >
          <Box size={16} />
          <span className="selection-task-label">Open model</span>
        </button>
      )}
      <button type="button" aria-label="Duplicate" title="Duplicate" onClick={onDuplicate}>
        <Copy size={16} />
      </button>
      <button
        type="button"
        aria-label={hidden ? "Show" : "Hide"}
        title={hidden ? "Show" : "Hide"}
        aria-pressed={hidden}
        onClick={onToggleHidden}
      >
        {hidden ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
      {grouped ? (
        <button
          type="button"
          aria-label="Ungroup"
          title={`Ungroup (${shortcuts.ungroup})`}
          onClick={onUngroup}
        >
          <Ungroup size={16} />
        </button>
      ) : (
        <button
          type="button"
          aria-label="Group"
          title={`Group (${shortcuts.group})`}
          onClick={onGroup}
        >
          <Group size={16} />
        </button>
      )}
      {onAlign && (
        <Menu>
          <MenuTrigger aria-label="Align and distribute" title="Align and distribute">
            <AlignLeft size={16} />
          </MenuTrigger>
          <MenuContent side="top" align="center">
            {alignCommands.map(({ axis, to, label, icon: Icon }) => (
              <MenuItem
                key={`${axis}-${to}`}
                icon={<Icon size={16} />}
                onClick={() => onAlign(axis, to)}
              >
                {label}
              </MenuItem>
            ))}
            <MenuSeparator />
            {distributeCommands.map(({ axis, label, icon: Icon }) => (
              <MenuItem
                key={axis}
                icon={<Icon size={16} />}
                disabled={!onDistribute}
                onClick={() => onDistribute?.(axis)}
              >
                {label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
      <button
        type="button"
        aria-label="Array"
        title="Array: copies in a row, grid or circle"
        onClick={onArray}
      >
        <LayoutGrid size={16} />
      </button>
      <button
        type="button"
        aria-label="Frame selection"
        title={`Frame selection (${shortcuts.frameSelection})`}
        onClick={onFrame}
      >
        <Maximize2 size={16} />
      </button>
      <div className="viewport-tool-divider" />
      <button
        type="button"
        className="viewport-text-button"
        onClick={onAskAgent}
        title={`Mention ${models.length === 1 ? "this model" : "these models"} in a message to the agent`}
      >
        <MessageSquareQuote size={16} />
        <span className="selection-task-label">Ask agent</span>
      </button>
      <Menu>
        <MenuTrigger aria-label="More actions" title="More actions">
          <MoreHorizontal size={16} />
        </MenuTrigger>
        <MenuContent side="top" align="end">
          {onFocus && (
            <MenuItem icon={<Focus size={16} />} onClick={onFocus} disabled={hidden}>
              Focus camera here
            </MenuItem>
          )}
          <MenuItem
            icon={<Trash2 size={16} />}
            shortcut={shortcuts.deleteObject}
            onClick={onRemove}
          >
            Remove from scene
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
