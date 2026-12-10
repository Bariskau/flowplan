import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";

type Variant = "secondary" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon: ReactNode;
  label?: string;
}

const variantClasses: Record<Variant, string> = {
  secondary:
    "bg-[rgba(39,41,42,0.9)] text-[#f1f3f4] shadow-[inset_0_0_0_1px_rgba(218,220,224,0.08)] hover:bg-[rgba(66,69,71,0.85)] active:bg-[rgba(95,99,104,0.85)]",
  ghost: "bg-transparent text-[#bdc1c6] hover:bg-[rgba(218,220,224,0.08)] hover:text-[#f1f3f4] active:bg-[rgba(218,220,224,0.15)]",
  danger: "bg-transparent text-[#bdc1c6] hover:bg-[#f84563]/12 hover:text-[#ff8a9b] active:bg-[#f84563]/20",
};

const sizeClasses: Record<Size, string> = {
  sm: "w-6 h-6 min-w-6 min-h-6 aspect-square rounded-full",
  md: "w-7 h-7 min-w-7 min-h-7 aspect-square rounded-full",
  lg: "w-8 h-8 min-w-8 min-h-8 aspect-square rounded-full",
};

const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ variant = "ghost", size = "md", icon, label, className = "", ...props }, ref) => {
    return (
      <button
        ref={ref}
        aria-label={label}
        title={label}
        className={`
          inline-flex items-center justify-center
          transition-colors duration-150 ease-[cubic-bezier(0.2,0,0,1)]
          cursor-pointer select-none shrink-0
          disabled:opacity-40 disabled:cursor-not-allowed
          ${variantClasses[variant]}
          ${sizeClasses[size]}
          ${className}
        `
          .trim()
          .replace(/\s+/g, " ")}
        {...props}
      >
        {icon}
      </button>
    );
  },
);

IconButton.displayName = "IconButton";
export default IconButton;
