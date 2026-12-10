import { createContext, useContext, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import usePopover from "../../hooks/usePopover";

interface DropdownMenuProps {
  /** The button that opens the menu. */
  trigger: ReactNode;
  children: ReactNode;
  align?: "left" | "right";
  /** Extra classes for the menu surface (width, for one). */
  className?: string;
}

/** A menu of actions opening from its trigger. */
export default function DropdownMenu({ trigger, children, align = "left", className = "" }: DropdownMenuProps) {
  const { open, setOpen, placement, triggerRef, surfaceRef, onSurfaceKeyDown } = usePopover(align === "right" ? "end" : "start");

  // Focus the first item once the menu is open, so the keyboard can take over.
  useEffect(() => {
    if (open && placement) surfaceRef.current?.querySelector<HTMLElement>("[data-item]:not([disabled])")?.focus({ preventScroll: true });
  }, [open, placement, surfaceRef]);

  return (
    <>
      {/* A wrapper holds the trigger, so any button (or component) can open the menu. */}
      <span
        ref={triggerRef as React.Ref<HTMLSpanElement>}
        className="inline-flex"
        data-open={open ? "" : undefined}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        {trigger}
      </span>
      {open &&
        createPortal(
          <div
            ref={surfaceRef}
            role="menu"
            onKeyDown={onSurfaceKeyDown}
            onClick={(event) => event.stopPropagation()}
            className={`fp-menu fixed z-[1300] min-w-[200px] max-w-[320px] p-1.5 ${placement?.above ? "fp-menu-up" : ""} ${className}`}
            style={{ top: placement?.top ?? -9999, left: placement?.left ?? -9999, visibility: placement ? "visible" : "hidden" }}
          >
            <CloseMenu.Provider value={() => setOpen(false)}>{children}</CloseMenu.Provider>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Lets an item close the menu it sits in. */
const CloseMenu = createContext<() => void>(() => {});

interface DropdownItemProps {
  onClick: () => void;
  icon?: ReactNode;
  label: string;
  danger?: boolean;
  /** Second, dimmer line (e.g. a folder path). */
  description?: string;
  /** Shows a check mark for the current choice. */
  checked?: boolean;
  disabled?: boolean;
}

export function DropdownItem({ onClick, icon, label, danger, description, checked, disabled }: DropdownItemProps) {
  const close = useContext(CloseMenu);
  return (
    <button
      type="button"
      role="menuitem"
      data-item=""
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        close();
        onClick();
      }}
      className={`fp-menu-item ${danger ? "text-[#ff6b61]" : "text-white/88"}`}
    >
      {icon && <span className={`flex w-4 shrink-0 items-center justify-center ${danger ? "" : "text-white/55"}`}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {description && <span className="block truncate font-mono text-[10.5px] text-white/40">{description}</span>}
      </span>
      {checked && <span className="shrink-0 text-[12px] text-[#0a84ff]">✓</span>}
    </button>
  );
}

export function DropdownSeparator() {
  return <div role="separator" className="mx-2 my-1 h-px bg-white/[0.08]" />;
}

/** A small heading over a group of items. */
export function DropdownLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold text-white/40">{children}</div>;
}
