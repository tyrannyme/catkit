import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Box, Layers3, LayoutGrid, PanelLeftClose, PanelLeftOpen } from "@/icons.tsx";
import type { InspectorControls } from "./studio-panel-layout.tsx";
import "./inspector-rail.css";

export type StudioView = "playground" | "model" | "pack";

export const studioViews: Array<{ id: StudioView; label: string; icon: ReactNode }> = [
  // "playground" is the stored id; the tab says Scene, since Playground is also the
  // default scene's name.
  { id: "playground", label: "Scene", icon: <Layers3 size={20} /> },
  { id: "model", label: "Model", icon: <Box size={20} /> },
  { id: "pack", label: "Pack", icon: <LayoutGrid size={20} /> },
];

export const studioTabId = (view: StudioView) => `studio-tab-${view}`;

/**
 * The inspector's icon rail. Its tabs choose the view (Playground and Model also
 * choose what the viewport shows); choosing the open view again folds the inspector.
 */
export function InspectorRail({
  view,
  onView,
  inspector,
}: {
  view: StudioView;
  onView(view: StudioView): void;
  inspector: InspectorControls;
}) {
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);

  function select(next: StudioView): void {
    if (inspector.open && next === view) {
      inspector.toggle();
      return;
    }
    onView(next);
    inspector.show();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const index = studioViews.findIndex((item) => item.id === view);
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -index, End: studioViews.length - 1 - index }[
      event.key
    ];
    if (step === undefined) return;
    event.preventDefault();
    const next = studioViews[(index + step + studioViews.length) % studioViews.length];
    onView(next.id);
    tabs.current[studioViews.indexOf(next)]?.focus();
  }

  const toggleLabel = inspector.open ? "Hide inspector" : "Show inspector";
  return (
    <nav className="inspector-rail" aria-label="Inspector">
      <div
        className="inspector-rail-tabs"
        role="tablist"
        aria-label="Studio view"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
      >
        {studioViews.map((item, index) => (
          <button
            key={item.id}
            ref={(element) => {
              tabs.current[index] = element;
            }}
            id={studioTabId(item.id)}
            type="button"
            role="tab"
            aria-selected={view === item.id}
            aria-controls="studio-inspector"
            aria-label={item.label}
            title={item.label}
            tabIndex={view === item.id ? 0 : -1}
            data-open={inspector.open || undefined}
            onClick={() => select(item.id)}
          >
            {item.icon}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="inspector-rail-toggle"
        aria-expanded={inspector.open}
        aria-controls="studio-inspector"
        aria-keyshortcuts="["
        aria-label={toggleLabel}
        title={`${toggleLabel} ([)`}
        onClick={inspector.toggle}
      >
        {inspector.open ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}
      </button>
    </nav>
  );
}
