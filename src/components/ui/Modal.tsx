import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { X } from "@phosphor-icons/react";
import { Sheet } from "./Sheet";

interface ModalProps {
  title: string;
  subtitle?: ReactNode;
  onClose: () => void;
  /** Buttons for the footer, Cancel first and the main action last. */
  footer?: ReactNode;
  width?: number;
  children: ReactNode;
}

/** A centred modal: a header with its title and close button, a body that scrolls, and a footer row. */
export default function Modal({ title, subtitle, onClose, footer, width = 440, children }: ModalProps) {
  // Portalled: an ancestor with backdrop-filter would trap a fixed overlay
  // inside it and keep its own blur from working.
  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-center justify-center fp-scrim animate-modal-overlay" onClick={onClose}>
      <Sheet
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[min(720px,calc(100vh-64px))] flex-col overflow-hidden rounded-[24px] animate-modal-in"
        style={{ width: `min(${width}px, calc(100vw - 48px))` }}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start gap-3 px-6 pb-3 pt-5">
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-white">{title}</h2>
            {subtitle && <p className="mt-1 text-[12.5px] leading-relaxed text-white/50">{subtitle}</p>}
          </div>
          <button type="button" className="fp-icon-btn -mr-2 -mt-1" onClick={onClose} aria-label="Close">
            <X size={15} />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-1 [scrollbar-width:thin]">{children}</div>
        {footer && (
          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[rgba(218,220,224,0.08)] bg-black/[0.08] px-6 py-3.5">{footer}</footer>
        )}
      </Sheet>
    </div>,
    document.body,
  );
}

/** A labelled form field. */
export function Field({ label, hint, action, children }: { label: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-[22px] items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-white/75">{label}</span>
        {action}
      </div>
      {children}
      {hint && <p className="text-[11.5px] leading-relaxed text-white/40">{hint}</p>}
    </div>
  );
}
