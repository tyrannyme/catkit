import {
  Children,
  isValidElement,
  useMemo,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { Check, ChevronDown } from "@/icons.tsx";
import { cn } from "@/lib/utils";
import { useOverlayRoot } from "@/overlay-root.ts";
import { itemsSignature } from "./select-items.ts";

type ItemProps = Omit<ComponentProps<typeof SelectPrimitive.Item>, "value"> & {
  value: string;
  /** A muted line under the label, shown in the list but not in the trigger. */
  detail?: ReactNode;
};

/**
 * shadcn's Select on Base UI. Base UI shows the selected label only when it is given
 * the items, so the root reads them from its `SelectItem` children: call sites keep
 * Radix's shape (`value`, `onValueChange`, items written as JSX).
 */
function Select({
  value,
  onValueChange,
  disabled,
  children,
}: {
  value: string;
  onValueChange(value: string): void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const items = selectItems(children);
  // Base UI copies items into its store in an effect whenever the array changes. A new
  // array on every render, as when a chat streams, keeps rewriting it, and a burst of
  // renders goes past React's update limit and blanks the window. Same items, same array.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stableItems = useMemo(() => items, [itemsSignature(items)]);
  return (
    <SelectPrimitive.Root
      value={value}
      disabled={disabled}
      items={stableItems}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
    >
      {children}
    </SelectPrimitive.Root>
  );
}

function selectItems(node: ReactNode, items: { value: string; label: ReactNode }[] = []) {
  Children.forEach(node, (child) => {
    if (!isValidElement(child)) return;
    const props = child.props as { value?: string; children?: ReactNode };
    if (child.type === SelectItem) items.push({ value: props.value!, label: props.children });
    else selectItems(props.children, items);
  });
  return items;
}

function SelectTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn("ck-select", className)}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon className="ck-select-icon">
        <ChevronDown size={14} />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

function SelectValue({ children }: { children?: ReactNode }) {
  return <SelectPrimitive.Value className="ck-select-value">{children}</SelectPrimitive.Value>;
}

function SelectContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <SelectPrimitive.Portal container={useOverlayRoot()}>
      <SelectPrimitive.Positioner
        className="ck-select-positioner"
        sideOffset={4}
        alignItemWithTrigger={false}
      >
        <SelectPrimitive.Popup className={cn("ck-popup ck-select-popup", className)}>
          <SelectPrimitive.List className="ck-select-list">{children}</SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({ className, children, detail, ...props }: ItemProps): ReactElement {
  const text = <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>;
  return (
    <SelectPrimitive.Item className={cn("ck-menu-item", className)} {...props}>
      <SelectPrimitive.ItemIndicator className="ck-menu-check">
        <Check size={14} />
      </SelectPrimitive.ItemIndicator>
      {detail ? (
        <span className="ck-select-item-body">
          {text}
          <span className="ck-select-item-detail">{detail}</span>
        </span>
      ) : (
        text
      )}
    </SelectPrimitive.Item>
  );
}

export { Select, SelectValue, SelectTrigger, SelectContent, SelectItem };
