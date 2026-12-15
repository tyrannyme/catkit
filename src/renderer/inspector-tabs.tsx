import { useState, type ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";

export type InspectorTab = { id: string; label: string; content: ReactNode };

function storedTab(key: string, tabs: InspectorTab[]): string {
  try {
    const saved = localStorage.getItem(`catkit.inspector-tab:${key}`);
    if (saved && tabs.some((tab) => tab.id === saved)) return saved;
  } catch {
    /* Without browser storage each view opens on its first tab. */
  }
  return tabs[0]!.id;
}

/**
 * One Spectrum panel with tabs instead of one long scroll: the inspector's Scene,
 * Lighting and World; Model, Brief and Details; Style, Palettes and References. The
 * open tab is remembered per view. Only the open tab's content is mounted.
 */
export function InspectorTabs({
  storageKey,
  tabs,
  actions,
}: {
  storageKey: string;
  tabs: InspectorTab[];
  /** Controls at the right of the tab row, such as a "…" menu. */
  actions?: ReactNode;
}) {
  const [value, setValue] = useState(() => storedTab(storageKey, tabs));
  const open = tabs.some((tab) => tab.id === value) ? value : tabs[0]!.id;
  return (
    <Tabs
      className="inspector-tabs"
      value={open}
      onValueChange={(next) => {
        setValue(String(next));
        try {
          localStorage.setItem(`catkit.inspector-tab:${storageKey}`, String(next));
        } catch {
          /* The tab lasts for this session only. */
        }
      }}
    >
      <div className="inspector-tabs-header">
        <TabsList aria-label="Inspector sections">
          {tabs.map((tab) => (
            <TabsTrigger key={tab.id} value={tab.id}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {actions}
      </div>
      {tabs.map((tab) => (
        <TabsContent key={tab.id} value={tab.id} className="inspector-tab-panel">
          {tab.content}
        </TabsContent>
      ))}
    </Tabs>
  );
}
