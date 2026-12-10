import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Variant = "secondary" | "success" | "info" | "warning" | "danger" | "ghost" | "accent";
type Size = "sm" | "md" | "lg";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  iconRight?: ReactNode;
  loading?: boolean;
}

// Plain, solid buttons in the macOS manner: one blue main action, neutral
// secondary ones. Glass stays on the kit's own controls.
const variantClasses: Record<Variant, string> = {
  secondary: "bg-white/[0.08] text-white/85 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)] hover:bg-white/[0.12] hover:text-white active:bg-white/[0.16]",
  accent: "bg-[#0a84ff] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_rgba(0,0,0,0.3)] hover:bg-[#1a8dff] active:bg-[#0071e3]",
  success: "bg-[#30d158]/15 text-[#5fe08a] hover:bg-[#30d158]/22 active:bg-[#30d158]/28",
  info: "bg-[#0a84ff]/15 text-[#6cb4ff] hover:bg-[#0a84ff]/22 active:bg-[#0a84ff]/28",
  warning: "bg-[#ffd60a]/12 text-[#ffd60a] hover:bg-[#ffd60a]/18 active:bg-[#ffd60a]/24",
  danger: "bg-[#ff453a] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_1px_2px_rgba(0,0,0,0.3)] hover:bg-[#ff5a50] active:bg-[#e63b31]",
  ghost: "bg-transparent text-white/70 hover:bg-white/[0.08] hover:text-white active:bg-white/[0.12]",
};

const sizeClasses: Record<Size, string> = {
  sm: "h-7 px-3 text-[12px] gap-1.5 rounded-full",
  md: "h-8 px-4 text-[13px] gap-1.5 rounded-full",
  lg: "h-10 px-5 text-[14px] gap-2 rounded-full",
};

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    { variant = "secondary", size = "md", icon, iconRight, loading, children, className = "", disabled, ...props },
    ref,
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || loading}
        className={`
          inline-flex items-center justify-center font-medium
          transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0a84ff]
          cursor-pointer select-none
          disabled:opacity-35 disabled:cursor-not-allowed disabled:pointer-events-none
          ${variantClasses[variant]}
          ${sizeClasses[size]}
          ${className}
        `
          .trim()
          .replace(/\s+/g, " ")}
        {...props}
      >
        {loading && (
          <svg className="animate-spin h-3.5 w-3.5 shrink-0" viewBox="0 0 16 16" fill="none">
            <circle
              cx="8"
              cy="8"
              r="6"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray="28"
              strokeDashoffset="8"
            />
          </svg>
        )}
        {!loading && icon && <span className="shrink-0 flex items-center">{icon}</span>}
        {children && <span>{children}</span>}
        {iconRight && <span className="shrink-0 flex items-center">{iconRight}</span>}
      </button>
    );
  },
);

Button.displayName = "Button";
export default Button;
export type { Variant, Size, ButtonProps };
