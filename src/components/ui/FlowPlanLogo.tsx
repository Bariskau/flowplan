import { useId } from "react";

/**
 * The FlowPlan mark: three steps joined by one path, on a dark tile. The
 * path runs in the brand gradient from the first step to the last.
 */
export default function FlowPlanLogo({ size = 20, className = "" }: { size?: number; className?: string }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={`shrink-0 select-none ${className}`}>
      <defs>
        <linearGradient id={`${id}-path`} x1="17" y1="18" x2="50" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7c5cff" />
          <stop offset="0.55" stopColor="#ff4f9a" />
          <stop offset="1" stopColor="#ffa23a" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="#15161b" />
      <rect x=".5" y=".5" width="63" height="63" rx="14.5" fill="none" stroke="#fff" strokeOpacity=".08" />
      <path
        d="M17 18h18a8 8 0 0 1 0 16H29a8 8 0 0 0 0 16h18"
        fill="none"
        stroke={`url(#${id}-path)`}
        strokeWidth="5"
        strokeLinecap="round"
      />
      <circle cx="17" cy="18" r="5.5" fill="#15161b" stroke="#7c5cff" strokeWidth="4" />
      <circle cx="47" cy="50" r="6.5" fill={`url(#${id}-path)`} />
    </svg>
  );
}
