"use client";

import {
  Drawer as UiDrawer,
  DrawerBackdrop as UiDrawerBackdrop,
  DrawerContent as UiDrawerContent,
  DrawerTitle as UiDrawerTitle,
  DrawerTrigger as UiDrawerTrigger,
} from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export { createDrawerController } from "@ui-sdk/react/drawer";

export const Drawer = UiDrawer;
export const DrawerTrigger = UiDrawerTrigger;
export const DrawerTitle = UiDrawerTitle;

// What connects a drawer to a trigger rendered somewhere else.
export type DrawerController = NonNullable<
  ComponentProps<typeof UiDrawer>["controller"]
>;

// The drawer fades its backdrop in and out itself.
export function DrawerBackdrop({
  className,
  ...props
}: ComponentProps<typeof UiDrawerBackdrop>) {
  return (
    <UiDrawerBackdrop
      className={cn("fixed inset-0 z-50 bg-ink/20", className)}
      {...props}
    />
  );
}

/**
 * A sheet that slides up from the bottom of the screen. The drawer places
 * and moves it; what's here is its size and its looks. The `after` element
 * covers the gap that dragging it past its resting place would open.
 */
export function DrawerContent({
  className,
  ...props
}: ComponentProps<typeof UiDrawerContent>) {
  return (
    <UiDrawerContent
      className={cn(
        "relative flex max-h-[85dvh] w-full flex-col rounded-t-xl border border-b-0 border-line bg-canvas text-ink shadow-xl outline-none after:absolute after:inset-x-0 after:top-full after:h-24 after:bg-inherit",
        className
      )}
      {...props}
    />
  );
}
