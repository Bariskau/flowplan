import { useId } from "react";

/**
 * The FlowPlan mark, drawn as SVG so it stays crisp at title-bar sizes:
 * a gradient frame, a dark tile, "FP", and a short arrow under it.
 */
export default function FlowPlanLogo({ size = 20, className = "" }: { size?: number; className?: string }) {
  const id = useId();
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={`shrink-0 select-none ${className}`}>
      <defs>
        <linearGradient id={`${id}-frame`} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#7c5cff" />
          <stop offset="0.55" stopColor="#ff4f9a" />
          <stop offset="1" stopColor="#ffa23a" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${id}-frame)`} />
      <rect x="6.5" y="6.5" width="51" height="51" rx="10" fill="#0e0e11" />
      {/* F */}
      <path d="M17 16.5h12.5v4.6H22v4.1h6.6v4.5H22v8.3h-5z" fill="#fff" />
      {/* P */}
      <path
        fillRule="evenodd"
        d="M33 16.5h7.6c4.8 0 7.9 2.7 7.9 6.9s-3.1 6.9-7.9 6.9H38v7.7h-5zm5 4.4v5h2.3c1.8 0 2.9-.9 2.9-2.5s-1.1-2.5-2.9-2.5z"
        fill="#fff"
      />
      {/* A short arrow: where the plan goes */}
      <circle cx="25.5" cy="46" r="1.9" fill="#fff" />
      <path d="M25.5 46h14.5m-3.6-3.4L40 46l-3.6 3.4" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
