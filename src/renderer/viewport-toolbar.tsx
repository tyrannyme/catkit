import { useEffect, useState, type ReactNode } from "react";
import {
  ChevronDown,
  Grid3X3,
  HelpCircle,
  Magnet,
  Move3D,
  Rotate3D,
  Scaling,
  Undo2,
  Redo2,
  Box,
  User,
} from "@/icons.tsx";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuGroup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu.tsx";
import type { PlaygroundCamera } from "@shared/playground-agent.ts";
import type { TransformMode } from "./viewport-transform.ts";
import type { StandardView } from "./viewport-navigation.ts";
import { axisView, gizmoAxes, type GizmoAxis } from "./axis-gizmo.ts";
import { shortcuts } from "./shortcuts.ts";

/**
 * The viewport's floating chrome (board 04): the tool bar at the top left, the axis
 * gizmo at the top right and the camera menu at the bottom right. Bars are dark glass
 * so they read over light and dark scenes alike.
 */
export function ViewportToolbar({
  editing,
  hasModel,
  wireframe,
  rig,
  rigged,
  selected,
  mode,
  snap,
  local,
  orthographic,
  canUndo,
  canRedo,
  camera,
  onCameraChange,
  onUndo,
  onRedo,
  onMode,
  onSnap,
  onLocal,
  onFrame,
  onView,
  onProjection,
  onWireframe,
  onRig,
  cameraMenu,
}: {
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
  editing: boolean;
  hasModel: boolean;
  wireframe: boolean;
  rig: boolean;
  /** Whether the model has bones to show. */
  rigged: boolean;
  selected: boolean;
  mode: TransformMode;
  snap: boolean;
  local: boolean;
  orthographic: boolean;
  /** The camera now, read each frame for the axis gizmo. */
  camera(): PlaygroundCamera | null;
  /** Subscribes to camera moves; returns the unsubscribe. */
  onCameraChange(listener: () => void): () => void;
  onMode(mode: TransformMode): void;
  onSnap(): void;
  onLocal(): void;
  onFrame(all?: boolean): void;
  onView(view: StandardView, opposite: boolean): void;
  onProjection(): void;
  onWireframe(): void;
  onRig(): void;
  /** Entries for the end of the camera menu. */
  cameraMenu?: ReactNode;
}) {
  return (
    <>
      {!editing && (
        <div className="viewport-tools viewport-bar" role="group" aria-label="Model display">
          <button
            type="button"
            aria-pressed={!wireframe}
            disabled={!hasModel}
            title="Shaded"
            onClick={() => wireframe && onWireframe()}
          >
            <Box size={16} />
            <span>Shaded</span>
          </button>
          <button
            type="button"
            className="viewport-wireframe-button"
            aria-label="Wireframe overlay"
            aria-pressed={wireframe}
            title={`${wireframe ? "Hide" : "Show"} triangle edges over the shaded model`}
            disabled={!hasModel}
            onClick={onWireframe}
          >
            <Grid3X3 size={16} />
            <span>Wireframe</span>
          </button>
          <button
            type="button"
            aria-label="Rig overlay"
            aria-pressed={rig && rigged}
            title={
              rigged ? `${rig ? "Hide" : "Show"} the bones over the model` : "This model has no rig"
            }
            disabled={!hasModel || !rigged}
            onClick={onRig}
          >
            <User size={16} />
            <span>Rig</span>
          </button>
        </div>
      )}
      {editing && (
        <div className="viewport-tools viewport-bar" role="group" aria-label="Scene tools">
          {(
            [
              ["translate", "Move", shortcuts.move, Move3D],
              ["rotate", "Rotate", shortcuts.rotate, Rotate3D],
              ["scale", "Scale proportionally", shortcuts.scale, Scaling],
            ] as const
          ).map(([value, label, key, Icon]) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              title={`${label} (${key})`}
              aria-pressed={mode === value}
              disabled={!selected}
              onClick={() => onMode(value)}
            >
              <Icon size={16} />
            </button>
          ))}
          <div className="viewport-tool-divider" />
          <button
            type="button"
            aria-label="Snap transforms"
            title="Snap: free spots or 0.25 units · 15° · 0.1 scale (or hold Ctrl)"
            aria-pressed={snap}
            onClick={onSnap}
          >
            <Magnet size={16} />
          </button>
          <button
            type="button"
            className="viewport-text-button"
            aria-label="Local transform axes"
            title="Toggle world / local axes"
            aria-pressed={local}
            onClick={onLocal}
          >
            {local ? "Local" : "World"}
          </button>
          <div className="viewport-tool-divider" />
          <button
            type="button"
            aria-label="Undo scene edit"
            title={`Undo (${shortcuts.undo})`}
            disabled={!canUndo}
            onClick={onUndo}
          >
            <Undo2 size={16} />
          </button>
          <button
            type="button"
            aria-label="Redo scene edit"
            title={`Redo (${shortcuts.redo})`}
            disabled={!canRedo}
            onClick={onRedo}
          >
            <Redo2 size={16} />
          </button>
        </div>
      )}
      <AxisGizmo camera={camera} onCameraChange={onCameraChange} onView={onView} />
      <div className="viewport-navigation viewport-bar" role="group" aria-label="View controls">
        <Menu>
          <MenuTrigger className="viewport-camera-trigger" aria-label="Camera">
            <span className="viewport-camera-icon" aria-hidden="true" />
            {orthographic ? "Ortho" : "Persp"}
            <ChevronDown size={14} />
          </MenuTrigger>
          <MenuContent side="top" align="end" className="viewport-camera-menu">
            <MenuGroup>
              <MenuLabel>Camera</MenuLabel>
              <MenuRadioGroup
                value={orthographic ? "orthographic" : "perspective"}
                onValueChange={(value) =>
                  (value === "orthographic") !== orthographic && onProjection()
                }
              >
                <MenuRadioItem value="perspective" shortcut={shortcuts.projection}>
                  Perspective
                </MenuRadioItem>
                <MenuRadioItem value="orthographic">Orthographic</MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            {(["front", "right", "top"] as const).map((view) => (
              <MenuItem
                key={view}
                shortcut={shortcuts[view]}
                title="Ctrl+click for the opposite side"
                onClick={(event) => onView(view, event.ctrlKey || event.metaKey)}
              >
                {view[0]!.toUpperCase() + view.slice(1)}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem shortcut={shortcuts.frameSelection} onClick={() => onFrame()}>
              Frame selection
            </MenuItem>
            <MenuItem shortcut={shortcuts.frameAll} onClick={() => onFrame(true)}>
              Frame all
            </MenuItem>
            {cameraMenu}
          </MenuContent>
        </Menu>
        <details className="viewport-help">
          <summary aria-label="Viewport controls" title="Viewport controls">
            <HelpCircle size={16} />
          </summary>
          <div>
            <strong>Viewport controls</strong>
            <dl>
              <dt>Orbit</dt>
              <dd>Middle drag</dd>
              <dt>Pan</dt>
              <dd>Shift + middle / right drag</dd>
              <dt>Zoom</dt>
              <dd>Scroll / Ctrl + middle drag</dd>
              <dt>Select</dt>
              <dd>Left click</dd>
              <dt>Gizmo tools</dt>
              <dd>G move · R rotate · S scale</dd>
              <dt>Undo / redo</dt>
              <dd>Ctrl Z / Ctrl Shift Z</dd>
              <dt>Remove selected</dt>
              <dd>Delete</dd>
              <dt>Place asset</dt>
              <dd>Drag from tray · Ctrl to snap</dd>
              <dt>Cancel drag</dt>
              <dd>Esc / right click</dd>
              <dt>Snap</dt>
              <dd>Hold Ctrl</dd>
              <dt>Frame selected / all</dt>
              <dd>F / Numpad . / double click · Home for all</dd>
              <dt>Front / right / top</dt>
              <dd>Numpad 1 / 3 / 7</dd>
              <dt>Opposite view</dt>
              <dd>Ctrl + view shortcut</dd>
              <dt>Projection</dt>
              <dd>Numpad 5</dd>
              <dt>Step a clip frame</dt>
              <dd>← / → in the Model view</dd>
            </dl>
          </div>
        </details>
      </div>
    </>
  );
}

/**
 * A clickable axis widget, as in Blender, Godot and Substance Stager: each end looks
 * down its axis. It redraws when the camera moves, so an idle viewport stays idle.
 */
function AxisGizmo({
  camera,
  onCameraChange,
  onView,
}: {
  camera(): PlaygroundCamera | null;
  onCameraChange(listener: () => void): () => void;
  onView(view: StandardView, opposite: boolean): void;
}) {
  const [axes, setAxes] = useState<GizmoAxis[] | null>(null);
  useEffect(() => {
    let last = "";
    const update = () => {
      const pose = camera();
      if (!pose) return;
      const key = [...pose.position, ...pose.target].map((value) => value.toFixed(3)).join();
      if (key === last) return;
      last = key;
      setAxes(gizmoAxes(pose.position, pose.target));
    };
    update();
    // The viewport may still be starting; one retry once it has drawn its first frame.
    const retry = setTimeout(update, 1000);
    const unsubscribe = onCameraChange(update);
    return () => {
      clearTimeout(retry);
      unsubscribe();
    };
  }, [camera, onCameraChange]);
  if (!axes) return null;
  const radius = 24;
  return (
    <div className="viewport-gizmo" role="group" aria-label="Camera views">
      <svg viewBox="-36 -36 72 72" width="72" height="72" aria-hidden="true">
        <circle r="34" className="viewport-gizmo-backdrop" />
        {axes
          .filter((item) => item.positive)
          .map((item) => (
            <line
              key={item.axis}
              x1="0"
              y1="0"
              x2={item.x * radius}
              y2={item.y * radius}
              className={`viewport-gizmo-line axis-${item.axis}`}
            />
          ))}
      </svg>
      {axes.map((item) => {
        const { view, opposite } = axisView(item.axis, item.positive);
        const label = `${item.positive ? "" : "−"}${item.axis.toUpperCase()}`;
        return (
          <button
            key={label}
            type="button"
            className={`viewport-gizmo-end axis-${item.axis}${item.positive ? " positive" : ""}`}
            style={{ left: 36 + item.x * radius, top: 36 + item.y * radius }}
            aria-label={`Look down ${label}: ${opposite ? "opposite " : ""}${view} view`}
            title={`${view[0]!.toUpperCase() + view.slice(1)}${opposite ? " (opposite)" : ""} view`}
            onClick={() => onView(view, opposite)}
          >
            {item.positive ? item.axis.toUpperCase() : ""}
          </button>
        );
      })}
    </div>
  );
}
