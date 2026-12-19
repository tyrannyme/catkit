import { backupHelp, restoreHelp } from "@shared/backup-help.ts";
import {
  Menu,
  Menubar,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
} from "@/components/ui/menu.tsx";
import { AlignLeft, LayoutGrid } from "@/icons.tsx";
import { alignCommands, distributeCommands } from "./arrange-commands.ts";
import type { PackSwitcherActions } from "./pack-switcher.tsx";
import type { StudioCommands } from "./studio-commands.ts";
import { shortcuts } from "./shortcuts.ts";
import type { Theme } from "./theme.ts";

export type AppMenuActions = {
  pack: PackSwitcherActions;
  onCheck: (() => void) | undefined;
  onReleases: (() => void) | undefined;
  onSettings(): void;
  onShortcuts(): void;
  onAbout(): void;
  onSearch(): void;
  /** The open studio's commands, read when a menu opens; null without a pack. */
  studio(): StudioCommands | null;
  theme: Theme;
  onTheme(theme: Theme): void;
};

/**
 * Pack, Edit, View, Window and Help: the rarely used actions, so the toolbars never
 * need a second row. Menus list the shortcut beside each item, as Adobe apps do.
 */
export function AppMenus({ actions }: { actions: AppMenuActions }) {
  return (
    <Menubar className="app-menus">
      <Menu>
        <MenuTrigger className="app-menu-trigger">Pack</MenuTrigger>
        <MenuContent>
          <PackMenu actions={actions} />
        </MenuContent>
      </Menu>
      <Menu>
        <MenuTrigger className="app-menu-trigger">Edit</MenuTrigger>
        <MenuContent>
          <EditMenu actions={actions} />
        </MenuContent>
      </Menu>
      <Menu>
        <MenuTrigger className="app-menu-trigger">View</MenuTrigger>
        <MenuContent>
          <ViewMenu actions={actions} />
        </MenuContent>
      </Menu>
      <Menu>
        <MenuTrigger className="app-menu-trigger">Window</MenuTrigger>
        <MenuContent>
          <WindowMenu actions={actions} />
        </MenuContent>
      </Menu>
      <Menu>
        <MenuTrigger className="app-menu-trigger">Help</MenuTrigger>
        <MenuContent>
          <MenuItem onClick={actions.onShortcuts}>Keyboard shortcuts…</MenuItem>
          <MenuSeparator />
          <MenuItem onClick={actions.onAbout}>About CatKit</MenuItem>
        </MenuContent>
      </Menu>
    </Menubar>
  );
}

function PackMenu({ actions }: { actions: AppMenuActions }) {
  const { pack } = actions;
  return (
    <>
      <MenuItem shortcut={shortcuts.newPack} onClick={pack.onCreate}>
        New pack…
      </MenuItem>
      <MenuItem shortcut={shortcuts.allPacks} onClick={pack.onAllPacks}>
        All packs…
      </MenuItem>
      <MenuSeparator />
      <MenuItem disabled={!actions.onCheck} onClick={actions.onCheck}>
        Check pack
      </MenuItem>
      <MenuItem disabled={!actions.onReleases} onClick={actions.onReleases}>
        Releases…
      </MenuItem>
      <MenuSeparator />
      <MenuItem title={backupHelp} disabled={!pack.onBackup} onClick={pack.onBackup}>
        Back up…
      </MenuItem>
      <MenuItem title={restoreHelp} onClick={pack.onRestore}>
        Restore from backup…
      </MenuItem>
      <MenuSeparator />
      <MenuItem disabled={!pack.onDelete} onClick={pack.onDelete}>
        Delete pack…
      </MenuItem>
    </>
  );
}

// Each menu reads the studio when it opens, so its items match the current state.
function EditMenu({ actions }: { actions: AppMenuActions }) {
  const studio = actions.studio();
  return (
    <>
      <MenuItem
        shortcut={shortcuts.undo}
        disabled={!studio?.canUndo}
        onClick={() => studio?.undo()}
      >
        {studio?.undoLabel ? `Undo ${studio.undoLabel}` : "Undo scene edit"}
      </MenuItem>
      <MenuItem
        shortcut={shortcuts.redo}
        disabled={!studio?.canRedo}
        onClick={() => studio?.redo()}
      >
        {studio?.redoLabel ? `Redo ${studio.redoLabel}` : "Redo scene edit"}
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        shortcut={shortcuts.group}
        disabled={studio?.view !== "playground" || !studio.group}
        onClick={() => studio?.group?.()}
      >
        Group objects
      </MenuItem>
      <MenuItem
        shortcut={shortcuts.ungroup}
        disabled={studio?.view !== "playground" || !studio.ungroup}
        onClick={() => studio?.ungroup?.()}
      >
        Ungroup objects
      </MenuItem>
      <MenuSubmenu>
        <MenuSubmenuTrigger
          icon={<AlignLeft size={16} />}
          disabled={studio?.view !== "playground" || !studio.align}
        >
          Align and distribute
        </MenuSubmenuTrigger>
        <MenuContent side="inline-end" align="start" sideOffset={0}>
          {alignCommands.map(({ axis, to, label, icon: Icon }) => (
            <MenuItem
              key={`${axis}-${to}`}
              icon={<Icon size={16} />}
              onClick={() => studio?.align?.(axis, to)}
            >
              {label}
            </MenuItem>
          ))}
          <MenuSeparator />
          {distributeCommands.map(({ axis, label, icon: Icon }) => (
            <MenuItem
              key={axis}
              icon={<Icon size={16} />}
              disabled={!studio?.distribute}
              onClick={() => studio?.distribute?.(axis)}
            >
              {label}
            </MenuItem>
          ))}
        </MenuContent>
      </MenuSubmenu>
      <MenuItem
        icon={<LayoutGrid size={16} />}
        disabled={studio?.view !== "playground" || !studio.array}
        onClick={() => studio?.array?.()}
      >
        Array…
      </MenuItem>
      <MenuSeparator />
      <MenuItem shortcut={shortcuts.settings} onClick={actions.onSettings}>
        Settings…
      </MenuItem>
    </>
  );
}

function ViewMenu({ actions }: { actions: AppMenuActions }) {
  const studio = actions.studio();
  return (
    <>
      <MenuItem shortcut={shortcuts.search} onClick={actions.onSearch}>
        Search commands…
      </MenuItem>
      <MenuSeparator />
      <MenuRadioGroup
        value={studio?.view ?? ""}
        onValueChange={(view) => studio?.showView(view as StudioCommands["view"])}
      >
        <MenuRadioItem value="playground" disabled={!studio}>
          Scene
        </MenuRadioItem>
        <MenuRadioItem value="model" disabled={!studio}>
          Model
        </MenuRadioItem>
        <MenuRadioItem value="pack" disabled={!studio}>
          Pack
        </MenuRadioItem>
      </MenuRadioGroup>
      <MenuSeparator />
      <MenuRadioGroup
        value={actions.theme}
        onValueChange={(theme) => actions.onTheme(theme as Theme)}
      >
        <MenuRadioItem value="dark">Dark theme</MenuRadioItem>
        <MenuRadioItem value="light">Light theme</MenuRadioItem>
      </MenuRadioGroup>
    </>
  );
}

function WindowMenu({ actions }: { actions: AppMenuActions }) {
  const studio = actions.studio();
  return (
    <>
      <MenuCheckboxItem
        shortcut={shortcuts.inspector}
        disabled={!studio}
        checked={studio?.inspectorOpen ?? false}
        onCheckedChange={() => studio?.toggleInspector()}
      >
        Inspector
      </MenuCheckboxItem>
      <MenuCheckboxItem
        disabled={!studio}
        checked={studio?.assetsOpen ?? false}
        onCheckedChange={() => studio?.toggleAssets()}
      >
        Assets
      </MenuCheckboxItem>
      <MenuSeparator />
      <MenuItem onClick={() => window.catkit.windowAction("minimize")}>Minimize</MenuItem>
      <MenuItem onClick={() => window.catkit.windowAction("toggle-maximize")}>
        Maximize or restore
      </MenuItem>
    </>
  );
}
