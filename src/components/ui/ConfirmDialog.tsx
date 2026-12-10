import { createPortal } from "react-dom";
import { useEffect, useRef, type ReactNode } from "react";
import Button from "./Button";

export interface ConfirmAction {
  label: string;
  variant?: "secondary" | "ghost" | "danger" | "accent";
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

/** A small modal for decisions: one question, a few clear choices. Escape cancels. */
export default function ConfirmDialog({ title, children, actions, cancelLabel = "Cancel", onCancel, icon }: ConfirmDialogProps) {
  const footerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    footerRef.current?.querySelector<HTMLButtonElement>("[data-main]")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const [main, ...others] = actions;

  // Portalled: an ancestor with backdrop-filter would trap a fixed overlay
  // inside it and keep its own blur from working.
  return createPortal(
    <div className="fixed inset-0 z-[1100] flex items-center justify-center fp-scrim animate-modal-overlay" onClick={onCancel} role="presentation">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
        className="fp-sheet w-[360px] max-w-[calc(100vw-48px)] rounded-[20px] p-5 animate-modal-in"
      >
        <div className="flex items-start gap-3">
          {icon && <div className="mt-0.5 shrink-0">{icon}</div>}
          <div className="min-w-0 flex-1">
            <h2 className="text-[14px] font-semibold leading-snug text-white">{title}</h2>
            {children && <div className="mt-1.5 text-[12.5px] leading-relaxed text-white/60">{children}</div>}
          </div>
        </div>
        <div ref={footerRef} className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" size="md" onClick={onCancel}>
            {cancelLabel}
          </Button>
          {others
            .slice()
            .reverse()
            .map((action) => (
              <Button key={action.label} variant={action.variant === "danger" ? "danger" : "secondary"} size="md" onClick={action.onClick}>
                {action.label}
              </Button>
            ))}
          {main && (
            <Button data-main="" variant={main.variant === "danger" ? "danger" : "accent"} size="md" onClick={main.onClick}>
              {main.label}
            </Button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
