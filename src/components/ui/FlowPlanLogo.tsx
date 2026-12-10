import { useId } from "react";

/**
 * The FlowPlan mark: a gradient tile with one flow card on it, "FP" on the
 * card and a connection point on each side. SVG, so it stays crisp small.
 */
export default function FlowPlanLogo({ size = 20, className = "" }: { size?: number; className?: string }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={`shrink-0 select-none ${className}`}>
      <defs>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7c5cff" />
          <stop offset="0.55" stopColor="#ff4f9a" />
          <stop offset="1" stopColor="#ffa23a" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${id}-bg)`} />
      {/* The card */}
      <rect x="10" y="18" width="44" height="28" rx="7" fill="#121216" />
      <rect x="10.5" y="18.5" width="43" height="27" rx="6.5" fill="none" stroke="#fff" strokeOpacity="0.14" />
      {/* Connection points */}
      <circle cx="10" cy="32" r="3.4" fill="#fff" stroke="#121216" strokeWidth="1.6" />
      <circle cx="54" cy="32" r="3.4" fill="#fff" stroke="#121216" strokeWidth="1.6" />
      {/* FP */}
      <g transform="translate(32 32) scale(0.62) translate(-32.75 -27.3)" fill="#fff">
        <path d="M17 16.5h12.5v4.6H22v4.1h6.6v4.5H22v8.3h-5z" />
        <path
          fillRule="evenodd"
          d="M33 16.5h7.6c4.8 0 7.9 2.7 7.9 6.9s-3.1 6.9-7.9 6.9H38v7.7h-5zm5 4.4v5h2.3c1.8 0 2.9-.9 2.9-2.5s-1.1-2.5-2.9-2.5z"
        />
      </g>
    </svg>
  );
}
