import { useRef, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useOverlayRoot } from "@/overlay-root.ts";

const focusable =
  'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/**
 * Where focus starts when no control has `autoFocus`: the open section's tab, or
 * else the first control, passing over a close button when there is anything else.
 */
function firstControl(popup: HTMLElement): HTMLElement | null {
  const controls = Array.from(popup.querySelectorAll<HTMLElement>(focusable)).filter(
    (element) =>
      element.tabIndex >= 0 && !element.matches(":disabled") && element.getClientRects().length > 0,
  );
  const useful = controls.filter(
    (element) => !element.getAttribute("aria-label")?.startsWith("Close"),
  );
  return (
    useful.find((element) => element.hasAttribute("aria-current")) ??
    useful[0] ??
    controls[0] ??
    null
  );
}

/**
 * A centred dialog on Base UI's Dialog: it takes focus, keeps Tab inside, closes on
 * Escape or a click on the backdrop, and gives focus back to what opened it.
 */
export function Modal({
  label,
  className,
  onClose,
  children,
}: {
  label: string;
  /** Replaces the default narrow dialog styling. */
  className?: string;
  onClose(): void;
  children: ReactNode;
}) {
  // Callers mount the dialog to open it, so what has focus now is what opened it.
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root
      open
      onOpenChange={(open, details) => {
        if (open) return;
        // The Escape is the dialog's, so a native dialog under it (the capture viewer)
        // doesn't close too.
        if (details.reason === "escape-key") details.event.preventDefault();
        onClose();
      }}
    >
      <Dialog.Portal container={useOverlayRoot()}>
        <Dialog.Viewport className="modal-backdrop">
          <Dialog.Popup
            ref={popup}
            className={className ?? "create-modal"}
            aria-label={label}
            aria-modal="true"
            initialFocus={() => (popup.current && firstControl(popup.current)) ?? true}
            finalFocus={() => (opener?.isConnected && opener !== document.body ? opener : true)}
          >
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
