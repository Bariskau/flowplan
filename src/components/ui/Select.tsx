import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CaretUpDown, Check } from "@phosphor-icons/react";
import usePopover from "../../hooks/usePopover";

export interface SelectOption {
  value: string;
  label: ReactNode;
  /** Dimmer second line, e.g. a folder path. */
  description?: string;
  disabled?: boolean;
}

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  "aria-label"?: string;
  className?: string;
  disabled?: boolean;
}

/** A pop-up button: shows the chosen option, opens a list of the others. */
export default function Select({ value, onChange, options, className = "", disabled, ...rest }: SelectProps) {
  const { open, setOpen, placement, triggerRef, surfaceRef, onSurfaceKeyDown } = usePopover("start", Math.min(320, options.length * 40 + 12));
  const chosen = options.find((option) => option.value === value);

  // Opening puts focus on the chosen option.
  useEffect(() => {
    if (!open || !placement) return;
    const list = surfaceRef.current;
    (list?.querySelector<HTMLElement>('[aria-selected="true"]') ?? list?.querySelector<HTMLElement>("[data-item]"))?.focus({ preventScroll: true });
  }, [open, placement, surfaceRef]);

  return (
    <>
      <button
        ref={triggerRef as React.Ref<HTMLButtonElement>}
        type="button"
        disabled={disabled}
        aria-label={rest["aria-label"]}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`fp-input flex w-full min-w-0 items-center justify-between gap-2 text-left disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
      >
        <span className="min-w-0 truncate">{chosen?.label ?? ""}</span>
        <CaretUpDown size={13} className="shrink-0 text-white/45" />
      </button>
      {open &&
        createPortal(
          <div
            ref={surfaceRef}
            role="listbox"
            aria-label={rest["aria-label"]}
            onKeyDown={onSurfaceKeyDown}
            className={`fp-menu fixed z-[1300] max-h-80 overflow-y-auto p-1.5 ${placement?.above ? "fp-menu-up" : ""}`}
            style={{
              top: placement?.top ?? -9999,
              left: placement?.left ?? -9999,
              minWidth: placement?.minWidth,
              maxWidth: Math.max(placement?.minWidth ?? 0, 360),
              visibility: placement ? "visible" : "hidden",
            }}
          >
            {options.map((option) => {
              const selected = option.value === value;
              return (
                <button
                  key={option.value || "\u0000"}
                  type="button"
                  role="option"
                  data-item=""
                  aria-selected={selected}
                  disabled={option.disabled}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                    triggerRef.current?.focus();
                  }}
                  className="fp-menu-item text-white/88"
                >
                  <span className="flex w-4 shrink-0 justify-center">{selected && <Check size={12} weight="bold" />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{option.label}</span>
                    {option.description && <span className="block truncate font-mono text-[10.5px] text-white/40">{option.description}</span>}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
