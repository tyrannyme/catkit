import { useMemo, useRef, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Search } from "@/icons.tsx";
import { useOverlayRoot } from "@/overlay-root.ts";
import { searchCommands, type Command, type CommandGroup } from "./command-index.ts";
import { ConversationBadge } from "./conversation-status.tsx";
import { ModelThumbnail } from "./model-thumbnail.tsx";
import "./command-search.css";

/**
 * Ctrl K (board 14): find any action, conversation, model, scene, pack or setting by name, with its
 * shortcut beside it so next time needs no search. Arrow keys move, Enter runs.
 */
export function CommandSearch({
  open,
  onOpenChange,
  commands,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Read when the search opens, so it always lists the current pack. */
  commands(): Command[];
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={useOverlayRoot()}>
        <Dialog.Backdrop className="command-search-backdrop" />
        <Dialog.Popup className="command-search" aria-label="Command search" aria-modal="true">
          {open && <CommandSearchBody commands={commands()} onClose={() => onOpenChange(false)} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CommandSearchBody({ commands, onClose }: { commands: Command[]; onClose(): void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<CommandGroup>>(new Set());
  const list = useRef<HTMLDivElement>(null);
  const groups = useMemo(
    () => searchCommands(commands, query, undefined, expanded),
    [commands, query, expanded],
  );
  // The rows the arrows move through: every command, and a group's "+N more" after it.
  const flat = groups.flatMap((group): Array<Command | CommandGroup> =>
    group.more ? [...group.commands, group.group] : group.commands,
  );
  const current = Math.min(active, Math.max(0, flat.length - 1));

  function run(row: Command | CommandGroup | undefined): void {
    if (!row) return;
    // "+N more" opens its group in place; the cursor stays on that row, now its next match.
    if (typeof row === "string") {
      setExpanded((groups) => new Set(groups).add(row));
      return;
    }
    onClose();
    // After the dialog closes, so focus and menus land where the command sends them.
    requestAnimationFrame(() => row.run());
  }

  function move(step: number): void {
    if (!flat.length) return;
    const next = (current + step + flat.length) % flat.length;
    setActive(next);
    list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  }

  let index = -1;
  return (
    <>
      <div className="command-search-field">
        <Search size={18} />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="command-search-list"
          aria-activedescendant={flat.length ? `command-${current}` : undefined}
          aria-label="Search commands, conversations, models, scenes and settings"
          placeholder="Search actions, conversations, models, scenes and settings"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setExpanded(new Set());
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") move(1);
            else if (event.key === "ArrowUp") move(-1);
            else if (event.key === "Enter") run(flat[current]);
            else return;
            event.preventDefault();
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="command-search-list" id="command-search-list" role="listbox" ref={list}>
        {groups.map((group) => {
          const rows = group.commands.map((command) => {
            index += 1;
            const position = index;
            return (
              <div
                key={command.id}
                id={`command-${position}`}
                role="option"
                aria-selected={position === current}
                data-index={position}
                className="command-search-item"
                onPointerMove={() => setActive(position)}
                onClick={() => run(command)}
              >
                {command.thumbnail && (
                  <ModelThumbnail
                    packId={command.thumbnail.packId}
                    model={command.thumbnail.model}
                    className="command-search-thumb"
                  />
                )}
                <span className="command-search-label">
                  {command.label}
                  {command.detail && <small>{command.detail}</small>}
                </span>
                {command.status && <ConversationBadge status={command.status} />}
                {command.shortcut && <kbd>{command.shortcut}</kbd>}
              </div>
            );
          });
          const more = group.more ? (index += 1) : -1;
          return (
            <div key={group.group} role="group" aria-label={group.group}>
              <div className="command-search-group">{group.group}</div>
              {rows}
              {group.more > 0 && (
                <div
                  id={`command-${more}`}
                  role="option"
                  aria-selected={more === current}
                  data-index={more}
                  className="command-search-item command-search-more"
                  onPointerMove={() => setActive(more)}
                  // Focus stays in the search field, so typing goes on after a click.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => run(group.group)}
                >
                  +{group.more} more
                </div>
              )}
            </div>
          );
        })}
        {!flat.length && <p className="command-search-empty">Nothing matches “{query}”.</p>}
      </div>
      <div className="command-search-footer" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> move
        </span>
        <span>
          <kbd>Enter</kbd> run
        </span>
        <span>
          <kbd>Ctrl K</kbd> open anywhere
        </span>
        <span>
          <kbd>F6</kbd> next panel
        </span>
      </div>
    </>
  );
}
