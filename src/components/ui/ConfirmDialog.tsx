import { useEffect, useRef, type ReactNode } from "react";
import Button from "./Button";

export interface ConfirmAction {
  label: string;
  variant?: "glassy" | "ghost" | "danger" | "accent";
  onClick: () => void;
}

interface ConfirmDialogProps {
  title: string;
  children?: ReactNode;
  /** First action is the default (Enter). The dialog always offers Cancel. */
  actions: ConfirmAction[];
  cancelLabel?: string;
  onCancel: () => void;
  icon?: ReactNode;
}

/** A small modal for decisions: one question, a few clear choices. */
export default function ConfirmDialog({ title, children, actions, cancelLabel = "Cancel", onCancel, icon }: ConfirmDialogProps) {
  const primaryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    primaryRef.current?.querySelector("button")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/35 backdrop-blur-sm animate-modal-overlay"
      onClick={onCancel}
      role="presentation"
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        className="w-[380px] max-w-[calc(100vw-48px)] rounded-2xl border border-white/[0.08] bg-[rgba(30,31,34,0.97)] p-5 shadow-[0_24px_64px_rgba(0,0,0,0.45)] animate-modal-in"
      >
        <div className="flex items-start gap-3">
          {icon && <div className="mt-0.5 shrink-0">{icon}</div>}
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-white/92">{title}</h2>
            {children && <div className="mt-2 text-[12.5px] leading-relaxed text-white/58">{children}</div>}
          </div>
        </div>
        <div ref={primaryRef} className="mt-5 flex flex-col gap-2">
          {actions.map((action) => (
            <Button
              key={action.label}
              variant={action.variant ?? "glassy"}
              size="md"
              onClick={action.onClick}
              className="w-full"
            >
              {action.label}
            </Button>
          ))}
          <Button variant="ghost" size="md" onClick={onCancel} className="w-full">
            {cancelLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
