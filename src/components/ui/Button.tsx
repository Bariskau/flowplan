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
// Stitch's buttons: pills of glass grey; the one main action is the light
// "inverse" fill. Hover lifts a grey one tone.
const variantClasses: Record<Variant, string> = {
  secondary: "bg-[rgba(39,41,42,0.9)] text-[#f1f3f4] shadow-[inset_0_0_0_1px_rgba(218,220,224,0.08)] hover:bg-[rgba(66,69,71,0.85)] active:bg-[rgba(95,99,104,0.85)]",
  accent: "bg-[#f1f3f4] text-[#202124] hover:bg-[#dadce0] active:bg-[#bdc1c6]",
  success: "bg-[#0bd972]/14 text-[#5fe7a2] hover:bg-[#0bd972]/22 active:bg-[#0bd972]/28",
  info: "bg-[#5e9bff]/15 text-[#9cc2ff] hover:bg-[#5e9bff]/22 active:bg-[#5e9bff]/28",
  warning: "bg-[#ffd60a]/12 text-[#ffd60a] hover:bg-[#ffd60a]/18 active:bg-[#ffd60a]/24",
  danger: "bg-[#e63008] text-white hover:bg-[#f2461f] active:bg-[#c92a06]",
  ghost: "bg-transparent text-[#f1f3f4] hover:bg-[rgba(218,220,224,0.08)] active:bg-[rgba(218,220,224,0.15)]",
};

const sizeClasses: Record<Size, string> = {
  sm: "h-7 px-3 text-[12.5px] gap-1.5 rounded-full",
  md: "h-8 px-3.5 text-[13.5px] gap-2 rounded-full",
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
          transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#f1f3f4]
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
