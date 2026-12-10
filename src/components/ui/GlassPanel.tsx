import type { HTMLAttributes, ReactNode } from "react";
import { GlassCard } from "../liquid-glass/glass-card";

interface GlassPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  children?: ReactNode;
  className?: string;
}

/**
 * A panel of liquid glass floating over the canvas: the sidebar, the card
 * inspector, history, the agent panel. Tinted more than a widget so long text
 * stays readable, and live so the canvas can pan underneath.
 */
export default function GlassPanel({ children, className = "", ...rest }: GlassPanelProps) {
  return (
    <GlassCard live tint={0.8} blur={14} className={`flex min-h-0 flex-col overflow-hidden rounded-[24px] text-white ${className}`} {...rest}>
      {children}
    </GlassCard>
  );
}

interface GlassSurfaceProps extends GlassPanelProps {
  /** Repaint every frame, for things over the moving canvas. */
  live?: boolean;
  /** How much dark tint covers the backdrop (0–1). */
  tint?: number;
}

/** Liquid glass for dialogs, menus, toasts and floating pills. */
export function GlassSurface({ children, className = "", live = false, tint = 0.72, ...rest }: GlassSurfaceProps) {
  return (
    <GlassCard live={live} tint={tint} blur={10} className={`text-white ${className}`} {...rest}>
      {children}
    </GlassCard>
  );
}
