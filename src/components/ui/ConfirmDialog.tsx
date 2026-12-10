import { useRef, type ReactNode } from "react";
import {
  GlassDialog,
  GlassDialogClose,
  GlassDialogContent,
  GlassDialogDescription,
  GlassDialogFooter,
  GlassDialogIcon,
  GlassDialogTitle,
} from "../liquid-glass/glass-dialog";

export interface ConfirmAction {
  label: string;
  variant?: "glassy" | "ghost" | "danger" | "accent";
  onClick: () => void;
}

interface ConfirmDialogProps {
  title: string;
  children?: ReactNode;
  /** First action is the main one. The dialog always offers Cancel. */
  actions: ConfirmAction[];
  cancelLabel?: string;
  onCancel: () => void;
  icon?: ReactNode;
}

/**
 * A small modal for decisions: one question, a few clear choices.
 * Drawn as a liquid glass alert; Cancel, Escape and Command-Period close it.
 */
export default function ConfirmDialog({ title, children, actions, cancelLabel = "Cancel", onCancel, icon }: ConfirmDialogProps) {
  // An action closes the dialog too; only a close without one is a cancel.
  const acted = useRef(false);
  return (
    <GlassDialog
      alert
      open
      onOpenChange={(open) => {
        if (!open && !acted.current) onCancel();
      }}
    >
      <GlassDialogContent className="w-[min(22rem,calc(100%-2rem))]">
        {icon && <GlassDialogIcon>{icon}</GlassDialogIcon>}
        <GlassDialogTitle>{title}</GlassDialogTitle>
        {children && <GlassDialogDescription>{children}</GlassDialogDescription>}
        <GlassDialogFooter stack={actions.length > 1 ? true : undefined}>
          <GlassDialogClose>{cancelLabel}</GlassDialogClose>
          {actions
            .slice()
            .reverse()
            .map((action, index, list) => {
              const main = index === list.length - 1;
              return (
                <GlassDialogClose
                  key={action.label}
                  variant={action.variant === "danger" && !main ? "destructive" : main ? "solid" : "quiet"}
                  className={action.variant === "danger" && main ? "!bg-[#ff453a] !text-white" : undefined}
                  onClick={() => {
                    acted.current = true;
                    action.onClick();
                  }}
                >
                  {action.label}
                </GlassDialogClose>
              );
            })}
        </GlassDialogFooter>
      </GlassDialogContent>
    </GlassDialog>
  );
}
