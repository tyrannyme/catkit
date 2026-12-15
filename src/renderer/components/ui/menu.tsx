import type { ComponentProps, ReactNode } from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { Menubar as MenubarPrimitive } from "@base-ui/react/menubar";
import { Check, ChevronRight } from "@/icons.tsx";
import { cn } from "@/lib/utils";
import { useOverlayRoot } from "@/overlay-root.ts";

/** shadcn's Menu (dropdown menu) and Menubar on Base UI, styled in controls.css. */
const Menu = MenuPrimitive.Root;
const MenuGroup = MenuPrimitive.Group;
const MenuRadioGroup = MenuPrimitive.RadioGroup;
const MenuSubmenu = MenuPrimitive.SubmenuRoot;

function Menubar({ className, ...props }: ComponentProps<typeof MenubarPrimitive>) {
  return <MenubarPrimitive className={cn("ck-menubar", className)} {...props} />;
}

function MenuTrigger({ className, ...props }: ComponentProps<typeof MenuPrimitive.Trigger>) {
  return <MenuPrimitive.Trigger className={className} {...props} />;
}

function MenuContent({
  className,
  children,
  side = "bottom",
  align = "start",
  sideOffset = 4,
  alignOffset = 0,
}: {
  className?: string;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right" | "inline-end";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  alignOffset?: number;
}) {
  return (
    <MenuPrimitive.Portal container={useOverlayRoot()}>
      <MenuPrimitive.Positioner
        className="ck-positioner"
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
      >
        <MenuPrimitive.Popup className={cn("ck-popup ck-menu", className)}>
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

/**
 * A menu row: an optional icon, the label, and the shortcut that runs it, as Adobe
 * menus teach. `rich` rows lay out their own children (covers, meters).
 */
function MenuItem({
  className,
  icon,
  shortcut,
  rich,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.Item> & {
  icon?: ReactNode;
  shortcut?: string;
  rich?: boolean;
}) {
  return (
    <MenuPrimitive.Item className={cn("ck-menu-item", className)} {...props}>
      {icon && <span className="ck-menu-icon">{icon}</span>}
      {rich ? (
        (children as ReactNode)
      ) : (
        <span className="ck-menu-text">{children as ReactNode}</span>
      )}
      {shortcut && <span className="ck-shortcut">{shortcut}</span>}
    </MenuPrimitive.Item>
  );
}

function MenuCheckboxItem({
  className,
  shortcut,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.CheckboxItem> & { shortcut?: string }) {
  return (
    <MenuPrimitive.CheckboxItem className={cn("ck-menu-item", className)} {...props}>
      <MenuPrimitive.CheckboxItemIndicator className="ck-menu-check">
        <Check size={14} />
      </MenuPrimitive.CheckboxItemIndicator>
      <span className="ck-menu-text">{children as ReactNode}</span>
      {shortcut && <span className="ck-shortcut">{shortcut}</span>}
    </MenuPrimitive.CheckboxItem>
  );
}

function MenuRadioItem({
  className,
  shortcut,
  children,
  ...props
}: ComponentProps<typeof MenuPrimitive.RadioItem> & { shortcut?: string }) {
  return (
    <MenuPrimitive.RadioItem className={cn("ck-menu-item", className)} {...props}>
      <MenuPrimitive.RadioItemIndicator className="ck-menu-check">
        <Check size={14} />
      </MenuPrimitive.RadioItemIndicator>
      <span className="ck-menu-text">{children as ReactNode}</span>
      {shortcut && <span className="ck-shortcut">{shortcut}</span>}
    </MenuPrimitive.RadioItem>
  );
}

function MenuSubmenuTrigger({
  className,
  children,
  icon,
  ...props
}: ComponentProps<typeof MenuPrimitive.SubmenuTrigger> & { icon?: ReactNode }) {
  return (
    <MenuPrimitive.SubmenuTrigger className={cn("ck-menu-item", className)} {...props}>
      {icon && <span className="ck-menu-icon">{icon}</span>}
      <span className="ck-menu-text">{children as ReactNode}</span>
      <ChevronRight size={14} className="ck-menu-chevron" />
    </MenuPrimitive.SubmenuTrigger>
  );
}

function MenuLabel({ className, ...props }: ComponentProps<typeof MenuPrimitive.GroupLabel>) {
  return <MenuPrimitive.GroupLabel className={cn("ck-menu-label", className)} {...props} />;
}

function MenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={cn("ck-menu-separator", className)} {...props} />;
}

export {
  Menu,
  Menubar,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSubmenu,
  MenuSubmenuTrigger,
  MenuTrigger,
};
