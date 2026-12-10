import type { CSSProperties, ReactNode } from "react";
import { Select as Root, SelectContent, SelectItem, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { GlassPopupAnchor, GlassPopupSurface, useGlassPopup } from "../liquid-glass/glass-popup";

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

// The kit's select treats "" as no value, so the empty choice travels under its own key.
const EMPTY = "\u0000empty";

/**
 * A compact select on the liquid glass kit (GlassSelect's motion and material),
 * sized for forms and drawers.
 */
export default function Select({ value, onChange, options, className = "", disabled, ...rest }: SelectProps) {
  const popup = useGlassPopup({ matchWidth: true });
  const encode = (v: string) => (v === "" ? EMPTY : v);
  return (
    <Root
      value={encode(value)}
      onValueChange={(next: unknown) => onChange(next === EMPTY || next == null ? "" : String(next))}
      disabled={disabled}
    >
      <SelectTrigger
        data-glass-host=""
        aria-label={rest["aria-label"]}
        className={`flex h-10 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-full border border-white/12 bg-white/[0.08] pl-4 pr-3 text-[13px] font-medium text-white outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF] disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
      >
        <GlassPopupAnchor popup={popup} />
        <span className="min-w-0 truncate">
          <SelectValue />
        </span>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 opacity-60">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </SelectTrigger>
      <SelectContent
        data-glass-popup=""
        data-glass-skip=""
        sideOffset={12}
        className="z-[1300] rounded-3xl p-1.5 text-[14px] text-white outline-none"
      >
        <GlassPopupSurface popup={popup} />
        <SelectList className="max-h-72 overflow-y-auto overflow-x-hidden rounded-[18px] outline-none [scrollbar-width:none]">
          {options.map((option, index) => (
            <SelectItem
              key={option.value || EMPTY}
              value={encode(option.value)}
              disabled={option.disabled}
              style={{ "--glass-i": index } as CSSProperties}
              className="relative flex min-h-10 cursor-pointer flex-col justify-center rounded-2xl px-3.5 py-1.5 font-medium outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[highlighted]:bg-white/12 data-[selected]:font-semibold"
            >
              <span className="truncate">{option.label}</span>
              {option.description && <span className="truncate font-mono text-[10.5px] font-normal opacity-50">{option.description}</span>}
            </SelectItem>
          ))}
        </SelectList>
      </SelectContent>
    </Root>
  );
}
