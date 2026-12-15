import { type RefObject, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { ChevronUp } from "@/icons.tsx";
import { dialogOpen, typingTarget } from "./shortcuts.ts";
import { Group, Panel, Separator, useDefaultLayout, usePanelRef } from "react-resizable-panels";
import "./studio-panel-layout.css";

const trayCollapsedKey = "catkit-tray-collapsed";
const inspectorOpenKey = "catkit-inspector-open";
/** Below this window width the inspector starts folded, unless the user opened it before. */
const inspectorAutoOpenWidth = 1440;

export type InspectorControls = {
  open: boolean;
  show(): void;
  toggle(): void;
};

/** The folds, for menus outside the layout; rewritten on every render. */
export type LayoutControls = {
  inspectorOpen: boolean;
  toggleInspector(): void;
  trayOpen: boolean;
  toggleTray(): void;
};

type StudioPanelLayoutProps = {
  /** The icon rail; always visible at the left edge. */
  rail: (controls: InspectorControls) => ReactNode;
  left: ReactNode;
  stage: ReactNode;
  /** Stays mounted while collapsed, so its selection and scroll survive a fold. */
  tray: (controls: { collapse(): void; collapsed: boolean }) => ReactNode;
  trayLabel: string;
  right: ReactNode;
  className?: string;
  controls?: RefObject<LayoutControls | null>;
};

function storedInspectorOpen(): boolean {
  try {
    const stored = window.localStorage.getItem(inspectorOpenKey);
    if (stored === "1" || stored === "0") return stored === "1";
  } catch {
    /* Without browser storage the window width decides. */
  }
  return window.innerWidth >= inspectorAutoOpenWidth;
}

function rememberInspectorOpen(open: boolean): void {
  try {
    window.localStorage.setItem(inspectorOpenKey, open ? "1" : "0");
  } catch {
    /* The choice lasts for this session only. */
  }
}

/**
 * The studio's rail, three columns and stage/tray split. The inspector folds to
 * the rail; panel sizes are restored after a user resize, and every region stays
 * usable at smaller window sizes.
 */
export function StudioPanelLayout({
  rail,
  left,
  stage,
  tray,
  trayLabel,
  right,
  className,
  controls,
}: StudioPanelLayoutProps) {
  const trayPanel = usePanelRef();
  const inspectorPanel = usePanelRef();
  const [trayCollapsed, setTrayCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(storedInspectorOpen);
  const inspectorOpenRef = useRef(inspectorOpen);
  inspectorOpenRef.current = inspectorOpen;
  // The width to reopen at; a fold starting from launch has none, so it gets the default.
  const inspectorWidth = useRef(300);
  const frame = useRef<HTMLDivElement>(null);
  const foldTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Folding animates the panels' flex sizes; dragging a separator never does.
  const animateFold = () => {
    const element = frame.current;
    if (!element) return;
    element.dataset.folding = "";
    clearTimeout(foldTimer.current);
    foldTimer.current = setTimeout(() => delete element.dataset.folding, 260);
  };
  useEffect(() => () => clearTimeout(foldTimer.current), []);
  useEffect(() => {
    if (window.localStorage.getItem(trayCollapsedKey) === "1") trayPanel.current?.collapse();
    setTrayCollapsed(trayPanel.current?.isCollapsed() ?? false);
  }, [trayPanel]);
  const setInspector = useCallback((open: boolean) => {
    animateFold();
    setInspectorOpen(open);
    rememberInspectorOpen(open);
  }, []);
  // The panel follows the state once it has rendered, so the separator it resizes
  // against is back on screen. A restored layout can hold the inspector at zero width
  // without counting it as collapsed, so the size decides.
  useEffect(() => {
    const panel = inspectorPanel.current;
    if (!panel) return;
    const shown = panel.getSize().inPixels >= 1;
    if (inspectorOpen && !shown) panel.resize(inspectorWidth.current);
    else if (!inspectorOpen && shown) panel.collapse();
  }, [inspectorOpen, inspectorPanel]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "[" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.defaultPrevented || typingTarget(event.target) || dialogOpen()) return;
      event.preventDefault();
      setInspector(!inspectorOpenRef.current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setInspector]);
  const collapseTray = () => {
    animateFold();
    trayPanel.current?.collapse();
    setTrayCollapsed(true);
    window.localStorage.setItem(trayCollapsedKey, "1");
  };
  const expandTray = () => {
    animateFold();
    trayPanel.current?.expand();
    setTrayCollapsed(false);
    window.localStorage.removeItem(trayCollapsedKey);
  };
  if (controls)
    controls.current = {
      inspectorOpen,
      toggleInspector: () => setInspector(!inspectorOpenRef.current),
      trayOpen: !trayCollapsed,
      toggleTray: () => (trayCollapsed ? expandTray() : collapseTray()),
    };
  const columns = useDefaultLayout({
    id: "catkit-studio-columns-v3",
    panelIds: ["library", "center", "conversation"],
    storage: window.localStorage,
    onlySaveAfterUserInteractions: true,
  });
  const center = useDefaultLayout({
    id: "catkit-studio-center-v2",
    panelIds: ["stage", "tray"],
    storage: window.localStorage,
    onlySaveAfterUserInteractions: true,
  });

  return (
    <div
      ref={frame}
      className={`studio-frame${inspectorOpen ? "" : " inspector-closed"}${className ? ` ${className}` : ""}`}
    >
      {rail({
        open: inspectorOpen,
        show: () => setInspector(true),
        toggle: () => setInspector(!inspectorOpen),
      })}
      <Group
        id="catkit-studio-columns"
        orientation="horizontal"
        className="studio-panels"
        defaultLayout={columns.defaultLayout}
        onLayoutChanged={columns.onLayoutChanged}
      >
        <Panel
          id="library"
          className="studio-panel-left"
          defaultSize="300px"
          minSize="260px"
          maxSize="420px"
          collapsible
          collapsedSize="0px"
          panelRef={inspectorPanel}
          groupResizeBehavior="preserve-pixel-size"
          onResize={({ inPixels }, _id, previous) => {
            // A fold animates from or to zero; only a drag's final size counts.
            if (frame.current?.dataset.folding !== undefined) return;
            const open = inPixels > 1;
            if (open) inspectorWidth.current = inPixels;
            // Dragging the separator past the minimum folds the inspector too.
            if (previous && open !== inspectorOpenRef.current) {
              setInspectorOpen(open);
              rememberInspectorOpen(open);
            }
          }}
        >
          <div
            className="studio-inspector"
            id="studio-inspector"
            inert={!inspectorOpen}
            data-panel-region={inspectorOpen ? "inspector" : undefined}
            tabIndex={-1}
          >
            {left}
          </div>
        </Panel>
        <Separator
          className="studio-resize-handle studio-resize-handle-columns studio-inspector-handle"
          aria-label="Resize inspector and stage"
        />
        <Panel id="center" className="studio-panel-center" minSize="400px">
          <Group
            id="catkit-studio-center"
            orientation="vertical"
            className="studio-center-split"
            defaultLayout={center.defaultLayout}
            onLayoutChanged={center.onLayoutChanged}
          >
            <Panel id="stage" className="studio-panel-stage" defaultSize="67%" minSize="280px">
              {stage}
            </Panel>
            <Separator
              className="studio-resize-handle studio-resize-handle-rows"
              aria-label="Resize stage and tray"
            />
            <Panel
              id="tray"
              className="studio-panel-tray"
              defaultSize="33%"
              minSize="145px"
              collapsedSize="34px"
              collapsible
              panelRef={trayPanel}
              onResize={({ inPixels }, _id, previous) => {
                const collapsed = inPixels <= 40;
                setTrayCollapsed(collapsed);
                if (previous) {
                  if (collapsed) window.localStorage.setItem(trayCollapsedKey, "1");
                  else window.localStorage.removeItem(trayCollapsedKey);
                }
              }}
            >
              {trayCollapsed && (
                <button className="tray-collapsed-bar" onClick={expandTray}>
                  <ChevronUp size={15} aria-hidden="true" />
                  {trayLabel}
                </button>
              )}
              <div className="studio-tray-body" hidden={trayCollapsed} inert={trayCollapsed}>
                {tray({ collapse: collapseTray, collapsed: trayCollapsed })}
              </div>
            </Panel>
          </Group>
        </Panel>
        <Separator
          className="studio-resize-handle studio-resize-handle-columns"
          aria-label="Resize stage and conversation"
        />
        <Panel
          id="conversation"
          className="studio-panel-right"
          defaultSize="25%"
          minSize="320px"
          maxSize="55%"
        >
          {right}
        </Panel>
      </Group>
    </div>
  );
}
