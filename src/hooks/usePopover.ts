import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface PopoverPlacement {
  top: number;
  left: number;
  minWidth: number;
  /** Opens upwards when there is no room below. */
  above: boolean;
}

/**
 * Open state and placement for a menu or list that opens from a trigger.
 * The surface is placed `fixed` against the trigger, so no scrolling
 * container clips it; it closes on a press outside, Escape, scroll or resize.
 */
export default function usePopover(align: "start" | "end" = "start", estimatedHeight = 260) {
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);

  const place = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const height = surfaceRef.current?.offsetHeight ?? estimatedHeight;
    const width = surfaceRef.current?.offsetWidth ?? rect.width;
    const above = window.innerHeight - rect.bottom < height + 12 && rect.top > height + 12;
    let left = align === "end" ? rect.right - width : rect.left;
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
    setPlacement({ top: above ? rect.top - 6 - height : rect.bottom + 6, left, minWidth: rect.width, above });
  }, [align, estimatedHeight]);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (surfaceRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    // Only a scroll that moves the trigger closes it: a terminal redrawing
    // or a list scrolling elsewhere must not shut the menu under the pointer.
    const onScroll = (event: Event) => {
      const target = event.target;
      const trigger = triggerRef.current;
      if (!trigger) return;
      if (target === document || target === window || (target instanceof Node && target.contains(trigger))) setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  /** Moves focus between the surface's items with the arrow keys, Home and End. */
  const onSurfaceKeyDown = useCallback((event: React.KeyboardEvent) => {
    const items = Array.from(surfaceRef.current?.querySelectorAll<HTMLElement>("[data-item]:not([disabled])") ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    const go = (next: number) => {
      event.preventDefault();
      items[(next + items.length) % items.length]?.focus();
    };
    if (event.key === "ArrowDown") go(index + 1);
    else if (event.key === "ArrowUp") go(index < 0 ? items.length - 1 : index - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(items.length - 1);
  }, []);

  return { open, setOpen, placement, triggerRef, surfaceRef, onSurfaceKeyDown };
}
