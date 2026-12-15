import type { ReactNode, RefObject } from "react";
import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import { cn } from "@/lib/utils";
import { useOverlayRoot } from "@/overlay-root.ts";

/**
 * shadcn's AlertDialog on Base UI: a Spectrum alert, opened by its caller and closed
 * with Escape or its Cancel. `initialFocus` names the safe default, usually Cancel.
 */
export function AlertDialog({
  open,
  onOpenChange,
  initialFocus,
  className,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  initialFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}) {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal container={useOverlayRoot()}>
        <AlertDialogPrimitive.Backdrop className="ck-dialog-backdrop" />
        <AlertDialogPrimitive.Popup
          className={cn("ck-dialog ck-alert", className)}
          {...(initialFocus ? { initialFocus } : {})}
        >
          {children}
        </AlertDialogPrimitive.Popup>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}

export const AlertDialogTitle = AlertDialogPrimitive.Title;
export const AlertDialogDescription = AlertDialogPrimitive.Description;
