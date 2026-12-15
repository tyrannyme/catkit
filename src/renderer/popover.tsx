import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import "./popover.css";

type Placement = { top?: number; bottom?: number; left?: number; right?: number };

export type PopoverTrigger = {
  ref: Ref<HTMLButtonElement>;
  open: boolean;
  id: string;
  toggle(): void;
};

/**
 * A panel anchored to a trigger button. It renders above every panel, opens
 * upward when there is no room below, and closes on outside clicks, Escape,
 * resize, or when its content calls `close`.
 */
export function Popover({
  trigger,
  align = "end",
  className,
  role = "dialog",
  label,
  children,
}: {
  trigger(props: PopoverTrigger): ReactNode;
  align?: "start" | "end";
  className?: string;
  role?: "dialog" | "menu";
  label?: string;
  children(close: () => void): ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({});
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const anchor = button.current.getBoundingClientRect();
    const height = panel.current?.offsetHeight ?? 0;
    const below = window.innerHeight - anchor.bottom - 8;
    const vertical: Placement =
      height + 4 <= below || anchor.top < below
        ? { top: anchor.bottom + 4 }
        : { bottom: window.innerHeight - anchor.top + 4 };
    const horizontal: Placement =
      align === "end" ? { right: window.innerWidth - anchor.right } : { left: anchor.left };
    setPlacement({ ...vertical, ...horizontal });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!button.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    const onAway = () => setOpen(false);
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onAway);
    window.addEventListener("blur", onAway);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onAway);
      window.removeEventListener("blur", onAway);
    };
  }, [open]);

  return (
    <>
      {trigger({ ref: button, open, id, toggle: () => setOpen((value) => !value) })}
      {open &&
        createPortal(
          <div
            className={className ? `popover-panel ${className}` : "popover-panel"}
            role={role}
            aria-label={label}
            id={id}
            ref={panel}
            style={placement}
            // Grows out of its trigger: below and toward the aligned edge, or above it.
            data-side={placement.bottom !== undefined ? "top" : "bottom"}
            data-align={align}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </>
  );
}
