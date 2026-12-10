import type { HTMLAttributes, ReactNode } from "react";

interface SheetProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  children?: ReactNode;
  className?: string;
}

/** The surface of a modal, a context menu or a toast: a plain, solid card. */
export function Sheet({ children, className = "", ...rest }: SheetProps) {
  return (
    <div className={`fp-sheet text-white ${className}`} {...rest}>
      {children}
    </div>
  );
}
