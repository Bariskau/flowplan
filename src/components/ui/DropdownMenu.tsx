import { type ReactNode } from "react";
import {
  GlassDropdownMenu,
  GlassDropdownMenuContent,
  GlassDropdownMenuItem,
  GlassDropdownMenuTrigger,
} from "../liquid-glass/glass-dropdown-menu";

interface DropdownMenuProps {
  trigger: ReactNode;
  children: ReactNode;
  align?: "left" | "right";
}

/** A menu of actions, drawn with the liquid glass kit: it stretches out of its trigger. */
export default function DropdownMenu({ trigger, children, align = "left" }: DropdownMenuProps) {
  return (
    <GlassDropdownMenu>
      <GlassDropdownMenuTrigger asChild>
        <span className="inline-flex" onClick={(event) => event.stopPropagation()}>
          {trigger}
        </span>
      </GlassDropdownMenuTrigger>
      <GlassDropdownMenuContent align={align === "right" ? "end" : "start"} className="z-[1300] max-w-[320px] overflow-hidden">
        {children}
      </GlassDropdownMenuContent>
    </GlassDropdownMenu>
  );
}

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
  return (
    <GlassDropdownMenuItem
      onClick={(event) => event.stopPropagation()}
      onSelect={onClick}
      destructive={danger}
      disabled={disabled}
      className={description ? "!h-auto py-2" : ""}
    >
      {icon && <span className={`flex w-4 shrink-0 items-center justify-center ${danger ? "" : "opacity-70"}`}>{icon}</span>}
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        {description && <span className="block max-w-[240px] truncate font-mono text-[10.5px] font-normal opacity-50">{description}</span>}
      </span>
      {checked && <span className="shrink-0 text-[12px] text-fp-accent">✓</span>}
    </GlassDropdownMenuItem>
  );
}
