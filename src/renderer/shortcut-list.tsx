import { shortcutGroups, shortcuts } from "./shortcuts.ts";

/** Every shortcut by group, for Help ▸ Keyboard shortcuts and Settings. */
export function ShortcutList() {
  return (
    <div className="shortcut-list">
      {shortcutGroups.map((group) => (
        <section key={group.title}>
          <h3>{group.title}</h3>
          <dl>
            {group.items.map(([id, label]) => (
              <div key={id}>
                <dt>{label}</dt>
                <dd>
                  {shortcuts[id].split(" ").map((key) => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
