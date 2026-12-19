import { backupHelp, restoreHelp } from "@shared/backup-help.ts";
import type { PackSummary } from "@shared/pack.ts";
import { Archive, Check, ChevronDown, LayoutGrid, Plus, Trash2, Upload } from "@/icons.tsx";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu.tsx";
import { PackCover, ReadinessBar, packProgress } from "./app-bar.tsx";
import { ConversationBadge } from "./conversation-status.tsx";
import { useConversationStatuses } from "./conversations.ts";

export type PackSwitcherActions = {
  onSelect(id: string): void;
  onAllPacks(): void;
  onCreate(): void;
  /** Absent when no pack is open. */
  onBackup: (() => void) | undefined;
  onDelete: (() => void) | undefined;
  onRestore(): void;
};

/** How many packs the menu lists; All packs shows the rest. */
const recentCount = 6;

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/**
 * The open pack, where Adobe apps put the open document. Its menu lists recent packs
 * with their covers and readiness, then the pack actions. Each pack shows what its
 * conversations are doing; the trigger shows what the other packs' need.
 */
export function PackSwitcher({
  packs,
  active,
  actions,
}: {
  packs: PackSummary[];
  active: PackSummary | undefined;
  actions: PackSwitcherActions;
}) {
  const statuses = useConversationStatuses();
  const working = new Set(statuses.map((status) => status.packId));
  const recent = [...packs]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, recentCount);
  // Packs with conversations at work stay in reach, even when not recent.
  for (const pack of packs)
    if (working.has(pack.id) && !recent.some((item) => item.id === pack.id)) recent.push(pack);
  if (active && !recent.some((pack) => pack.id === active.id)) recent.splice(-1, 1, active);
  return (
    <Menu>
      <MenuTrigger
        className="pack-switcher"
        aria-label={`Packs${active ? `, current pack ${active.name}` : ""}`}
        title="Switch pack"
      >
        {active && <PackCover packId={active.id} cover={active.cover} />}
        <span className="pack-switcher-name">{active?.name ?? "Packs"}</span>
        <ConversationBadge
          status={statuses.filter((status) => status.packId !== active?.id)}
          summary
        />
        <ChevronDown size={14} />
      </MenuTrigger>
      <MenuContent className="pack-switcher-menu">
        {recent.length > 0 && (
          <MenuGroup>
            <MenuLabel>Recent packs</MenuLabel>
            {recent.map((pack) => (
              <MenuItem
                key={pack.id}
                rich
                className="pack-switcher-item"
                onClick={() => actions.onSelect(pack.id)}
              >
                <PackCover packId={pack.id} cover={pack.cover} className="pack-cover-large" />
                <span className="pack-switcher-item-text">
                  <strong>{pack.name}</strong>
                  <span>
                    <ReadinessBar progress={packProgress(pack)} />
                    {pack.readyCount} of {pack.deliverableCount} ready ·{" "}
                    {shortDate.format(new Date(pack.updatedAt))}
                  </span>
                </span>
                <ConversationBadge
                  status={statuses.filter((status) => status.packId === pack.id)}
                />
                {pack.id === active?.id && <Check size={14} className="pack-switcher-check" />}
              </MenuItem>
            ))}
          </MenuGroup>
        )}
        <MenuSeparator />
        <MenuItem icon={<LayoutGrid size={16} />} shortcut="Ctrl O" onClick={actions.onAllPacks}>
          All packs…
        </MenuItem>
        <MenuItem icon={<Plus size={16} />} shortcut="Ctrl N" onClick={actions.onCreate}>
          New pack…
        </MenuItem>
        <MenuSeparator />
        {actions.onBackup && active && (
          <MenuItem icon={<Archive size={16} />} title={backupHelp} onClick={actions.onBackup}>
            Back up {active.name}…
          </MenuItem>
        )}
        <MenuItem icon={<Upload size={16} />} title={restoreHelp} onClick={actions.onRestore}>
          Restore from backup…
        </MenuItem>
        {actions.onDelete && active && (
          <MenuItem icon={<Trash2 size={16} />} onClick={actions.onDelete}>
            Delete {active.name}…
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );
}
