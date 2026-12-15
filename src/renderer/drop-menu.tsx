import type { ReactNode } from "react";
import { ChevronDown } from "@/icons.tsx";
import { Popover } from "./popover.tsx";
import "./drop-menu.css";

/** A button that opens a small menu beside it; see Popover for placement and dismissal. */
export function DropMenu({
  label,
  icon,
  className,
  align = "end",
  children,
}: {
  label: string;
  icon?: ReactNode;
  className?: string;
  align?: "start" | "end";
  children: (close: () => void) => ReactNode;
}) {
  return (
    <Popover
      role="menu"
      align={align}
      className="drop-menu-list"
      trigger={({ ref, open, id, toggle }) => (
        <button
          ref={ref}
          type="button"
          className={`${className ?? "small-button"} drop-menu-button`}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
        >
          {icon}
          {label}
          <ChevronDown size={14} aria-hidden="true" className="drop-menu-chevron" />
        </button>
      )}
    >
      {children}
    </Popover>
  );
}

export function DropMenuItem({
  icon,
  children,
  onSelect,
  disabled,
  danger,
  title,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onSelect(): void;
  disabled?: boolean;
  danger?: boolean;
  title?: string | undefined;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={danger ? "drop-menu-danger" : undefined}
      disabled={disabled}
      title={title}
      onClick={onSelect}
    >
      {icon}
      <span>{children}</span>
    </button>
  );
}

export function DropMenuHeading({ children }: { children: ReactNode }) {
  return <div className="drop-menu-heading">{children}</div>;
}

export function DropMenuSeparator() {
  return <div className="drop-menu-separator" role="separator" />;
}
