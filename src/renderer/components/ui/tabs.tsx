import type { ComponentProps } from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "@/lib/utils";

/** shadcn's Tabs on Base UI: Spectrum panel tabs with an indicator under the open one. */
function Tabs({ className, ...props }: ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root className={cn("ck-tabs", className)} {...props} />;
}

function TabsList({ className, children, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List className={cn("ck-tabs-list", className)} {...props}>
      {children}
      <TabsPrimitive.Indicator className="ck-tabs-indicator" />
    </TabsPrimitive.List>
  );
}

function TabsTrigger({ className, ...props }: ComponentProps<typeof TabsPrimitive.Tab>) {
  return <TabsPrimitive.Tab className={cn("ck-tab", className)} {...props} />;
}

function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Panel>) {
  return <TabsPrimitive.Panel className={cn("ck-tabs-panel", className)} {...props} />;
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
