import { isValidElement, type ReactNode } from "react";

/** What the items show: values and labels, with the props of any element in a label. */
export function itemsSignature(items: { value: string; label: ReactNode }[]): string {
  const describe = (node: ReactNode): unknown => {
    if (Array.isArray(node)) return node.map(describe);
    if (!isValidElement(node)) return typeof node === "object" ? null : node;
    const { children, ...props } = node.props as { children?: ReactNode };
    const type = typeof node.type === "string" ? node.type : (node.type as { name?: string }).name;
    return [type, props, describe(children)];
  };
  return JSON.stringify(items.map((item) => [item.value, describe(item.label)]));
}
