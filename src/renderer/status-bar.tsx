import { useEffect, useState, type ReactNode } from "react";
import "./status-bar.css";

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });

/**
 * The window's last row: what is open, how much of it, what is selected, and whether
 * it is saved. Quiet text, read at a glance.
 */
export function StatusBar({
  title,
  facts,
  selection,
  saving,
  savedAt,
  conversations,
}: {
  /** The scene, or the model with its version. */
  title: string;
  facts: string[];
  selection: string | null;
  saving: boolean;
  savedAt: string | undefined;
  /** Conversations at work, in any pack. */
  conversations?: ReactNode;
}) {
  // Re-render each minute so "Saved" doesn't age silently. The time itself is the save's.
  const [, tick] = useState(0);
  useEffect(() => {
    const interval = setInterval(() => tick((value) => value + 1), 60_000);
    return () => clearInterval(interval);
  }, []);
  return (
    <footer className="status-bar" aria-label="Status">
      <strong>{title}</strong>
      {facts.map((fact) => (
        <span key={fact}>{fact}</span>
      ))}
      {selection && (
        <span>
          Selected <strong>{selection}</strong>
        </span>
      )}
      <span className="status-bar-spacer" />
      {conversations}
      <span role="status">
        {saving
          ? "Saving…"
          : savedAt
            ? `All changes saved · ${clock.format(new Date(savedAt))}`
            : "All changes saved"}
      </span>
    </footer>
  );
}
