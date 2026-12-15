import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Box, ClipboardCheck, Minus, MoveUpRight, Settings, Square, X } from "@/icons.tsx";
import markIcon from "@/assets/mark.svg";
import type { PackSummary } from "@shared/pack.ts";
import { keyProviders } from "@shared/providers.ts";
import type { ProviderStatus } from "./settings-dialog.tsx";
import { AppMenus, type AppMenuActions } from "./app-menus.tsx";
import { PackSwitcher, type PackSwitcherActions } from "./pack-switcher.tsx";
import { useCaptureAsset } from "./capture-preview.tsx";
import { UpdateButton } from "./update-button.tsx";
import "./app-bar.css";

const dragStyle = { WebkitAppRegion: "drag" } as CSSProperties;
const noDragStyle = { WebkitAppRegion: "no-drag" } as CSSProperties;

/** How many of the open pack's models sit in each status. */
type PackProgress = { ready: number; "in-progress": number; planned: number };

export function packProgress(pack: PackSummary): PackProgress {
  return {
    ready: pack.readyCount,
    "in-progress": pack.deliverableCount - pack.readyCount - pack.plannedCount,
    planned: pack.plannedCount,
  };
}

/**
 * The app bar: CatKit's menus, the open pack and how ready it is on the left; the
 * connections and the pack-wide actions on the right (DESIGN.md "Pack status sits in
 * the title bar"). It is also the window's drag region.
 */
export function AppBar({
  packs,
  activePack,
  providers,
  eveReady,
  menus,
  switcher,
  onReadiness,
  onCheck,
  onReleases,
  onSettings,
  onConnections,
}: {
  packs: PackSummary[];
  activePack: PackSummary | undefined;
  providers: ProviderStatus;
  eveReady: boolean;
  menus: AppMenuActions;
  switcher: PackSwitcherActions;
  /** Shows the ready models in the Assets panel. */
  onReadiness: (() => void) | undefined;
  onCheck: (() => void) | undefined;
  onReleases: (() => void) | undefined;
  onSettings(): void;
  onConnections(): void;
}) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let mounted = true;
    void window.catkit.windowState().then((state) => {
      if (mounted) setMaximized(state.maximized);
    });
    const unsubscribe = window.catkit.onWindowStateChanged((state) =>
      setMaximized(state.maximized),
    );
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  return (
    <header
      className="app-bar"
      style={dragStyle}
      data-panel-region="app-bar"
      tabIndex={-1}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) window.catkit.windowAction("toggle-maximize");
      }}
    >
      <span className="app-bar-brand">
        <span
          className="app-bar-mark"
          aria-hidden="true"
          style={{ maskImage: `url("${markIcon}")` }}
        />
        CatKit
      </span>
      <div style={noDragStyle} className="app-bar-group">
        <AppMenus actions={menus} />
      </div>
      <div style={noDragStyle} className="app-bar-group">
        <PackSwitcher packs={packs} active={activePack} actions={switcher} />
      </div>
      {activePack && (
        <ReadinessMeter
          progress={packProgress(activePack)}
          onClick={onReadiness}
          style={noDragStyle}
        />
      )}
      <span className="app-bar-spacer" />
      <div style={noDragStyle} className="app-bar-group">
        <Connections providers={providers} eveReady={eveReady} onOpen={onConnections} />
      </div>
      <div style={noDragStyle} className="app-bar-group app-bar-actions">
        <UpdateButton />
        {onCheck && (
          <button type="button" className="app-bar-action" onClick={onCheck}>
            <ClipboardCheck size={16} />
            Check pack
          </button>
        )}
        {onReleases && (
          <button type="button" className="app-bar-action" onClick={onReleases}>
            <MoveUpRight size={16} />
            Releases
          </button>
        )}
        <AppBarIcon label="Settings (Ctrl ,)" onClick={onSettings}>
          <Settings size={16} />
        </AppBarIcon>
      </div>
      <div style={noDragStyle} className="app-bar-group app-bar-window">
        <AppBarIcon label="Minimize" onClick={() => window.catkit.windowAction("minimize")}>
          <Minus size={16} />
        </AppBarIcon>
        <AppBarIcon
          label={maximized ? "Restore" : "Maximize"}
          onClick={() => window.catkit.windowAction("toggle-maximize")}
        >
          <Square size={14} />
        </AppBarIcon>
        <AppBarIcon
          label="Close"
          className="app-bar-close"
          onClick={() => window.catkit.windowAction("close")}
        >
          <X size={16} />
        </AppBarIcon>
      </div>
    </header>
  );
}

function AppBarIcon({
  label,
  className,
  onClick,
  children,
}: {
  label: string;
  className?: string;
  onClick(): void;
  children: ReactNode;
}) {
  const name = label.replace(/ \(.*\)$/, "");
  return (
    <button
      type="button"
      className={`app-bar-icon${className ? ` ${className}` : ""}`}
      aria-label={name === "Minimize" || name === "Close" ? `${name} window` : name}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** The ready count as a segmented bar and a number, the fact the user checks most often. */
export function ReadinessMeter({
  progress,
  onClick,
  style,
}: {
  progress: PackProgress;
  onClick?: (() => void) | undefined;
  style?: CSSProperties;
}) {
  const total = progress.ready + progress["in-progress"] + progress.planned;
  if (!total) return null;
  const parts = [
    ["ready", progress.ready, "ready"],
    ["in-progress", progress["in-progress"], "in progress"],
    ["planned", progress.planned, "planned"],
  ] as const;
  const summary = parts
    .filter(([, count]) => count)
    .map(([, count, label]) => `${count} ${label}`)
    .join(", ");
  return (
    <button
      type="button"
      className="readiness-meter"
      style={style}
      onClick={onClick}
      disabled={!onClick}
      aria-label={`${progress.ready} of ${total} models ready: ${summary}. Show ready models.`}
      title={`${summary}\nShow the ready models in Assets`}
    >
      <ReadinessBar progress={progress} />
      <strong>{progress.ready}</strong>
      <span>of {total} ready</span>
    </button>
  );
}

export function ReadinessBar({ progress }: { progress: PackProgress }) {
  return (
    <span className="readiness-bar" aria-hidden="true">
      {(["ready", "in-progress", "planned"] as const).map(
        (status) =>
          progress[status] > 0 && (
            <span key={status} className={status} style={{ flexGrow: progress[status] }} />
          ),
      )}
    </span>
  );
}

/** Spectrum status lights: a dot and a word, so colour is never the only signal. */
function Connections({
  providers,
  eveReady,
  onOpen,
}: {
  providers: ProviderStatus;
  eveReady: boolean;
  onOpen(): void;
}) {
  const connections = [
    { name: "Eve", connected: eveReady },
    { name: "Blender", connected: providers.blender },
    { name: "Codex", connected: providers.codex },
    ...Object.entries(keyProviders).map(([id, { name }]) => ({
      name,
      connected: providers[id as keyof typeof keyProviders],
    })),
  ];
  // Key providers are optional; only the ones with a saved key are listed.
  const shown = connections.filter((item, index) => index < 3 || item.connected);
  const connected = connections.filter((item) => item.connected).length;
  const offline = shown.filter((item) => !item.connected).length;
  return (
    <button
      type="button"
      className="app-bar-connections"
      onClick={onOpen}
      title={connections
        .map(({ name, connected }) => `${name}: ${connected ? "connected" : "not connected"}`)
        .join("\n")}
      aria-label={`Connections, ${connected} of ${connections.length} connected`}
    >
      <span className="app-bar-connections-full">
        {shown.map(({ name, connected }) => (
          <span key={name} className="status-light" data-status={connected ? "ready" : "idle"}>
            {name}
          </span>
        ))}
      </span>
      <span
        className="app-bar-connections-short status-light"
        data-status={offline ? "warn" : "ready"}
      >
        {offline ? `${offline} offline` : "Connected"}
      </span>
    </button>
  );
}

/** A pack's cover: its chosen or latest capture, else a 3D placeholder. */
export function PackCover({
  packId,
  cover,
  className,
}: {
  packId: string;
  cover: string | null;
  className?: string;
}) {
  const image = useCaptureAsset(packId, cover ?? "");
  return (
    <span className={`pack-cover${className ? ` ${className}` : ""}`} aria-hidden="true">
      {cover && !image.error ? (
        <img src={image.url} alt="" decoding="async" draggable={false} onError={image.onError} />
      ) : (
        <Box size={16} />
      )}
    </span>
  );
}
