import type { SessionTool } from "../../types";

/** The agents' own marks, drawn small enough for tabs, menus and buttons. */
export default function ProviderLogo({ tool, size = 14 }: { tool: SessionTool; size?: number }) {
  switch (tool) {
    case "claude":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
          <path d="M12.69 1.24 L13.93 1.39 L13.03 9.45 L17.25 4.13 L18.12 4.79 L14.17 10.31 L21.37 7.37 L21.84 8.48 L14.72 11.62 L20.78 12.56 L20.66 13.58 L14.55 13.03 L20.88 17.92 L20.13 18.90 L13.69 14.17 L16.10 20.28 L15.11 20.70 L12.38 14.72 L11.34 22.21 L10.17 22.06 L10.97 14.55 L6.63 20.06 L5.74 19.38 L9.83 13.69 L2.24 16.83 L1.75 15.67 L9.28 12.38 L3.00 11.42 L3.13 10.38 L9.45 10.97 L3.40 6.27 L4.12 5.31 L10.31 9.83 L7.76 3.42 L8.78 2.99 L11.62 9.28Z" fill="#D97757" stroke="#D97757" strokeWidth="1.1" strokeLinejoin="round" />
        </svg>
      );
    case "codex":
      // Six rounded links turned around the centre: OpenAI's knot, in white.
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
          <g fill="none" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round">
            {[0, 60, 120, 180, 240, 300].map((angle) => (
              <rect key={angle} x="8.4" y="2.8" width="7.2" height="10.4" rx="3.6" transform={`rotate(${angle} 12 12)`} />
            ))}
          </g>
        </svg>
      );
    case "agy":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="shrink-0">
          <defs>
            <radialGradient id="fp-agy-top" cx="0.6" cy="0.1" r="0.42">
              <stop offset="0" stopColor="#f6a01a" />
              <stop offset="0.45" stopColor="#ea4335" stopOpacity="0.9" />
              <stop offset="1" stopColor="#ea4335" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="fp-agy-side" x1="0.1" y1="0.25" x2="0.55" y2="0.8">
              <stop offset="0" stopColor="#8bc34a" />
              <stop offset="0.35" stopColor="#4caf7a" />
              <stop offset="0.6" stopColor="#3b87f5" />
              <stop offset="1" stopColor="#2f80ff" />
            </linearGradient>
          </defs>
          <path
            d="M12 3.2c2.4 0 3.3 2.4 4.1 5.2.9 3.2 1.8 7 3.9 9.5.9 1 1.5 1.5 1.1 2.1-.5.6-1.9.4-3-.5-1.6-1.3-2.9-3.6-3.9-5.2-.8-1.3-1.4-1.8-2.2-1.8s-1.4.5-2.2 1.8c-1 1.6-2.3 3.9-3.9 5.2-1.1.9-2.5 1.1-3 .5-.4-.6.2-1.1 1.1-2.1 2.1-2.5 3-6.3 3.9-9.5.8-2.8 1.7-5.2 4.1-5.2Z"
            fill="url(#fp-agy-side)"
          />
          <path
            d="M12 3.2c2.4 0 3.3 2.4 4.1 5.2.9 3.2 1.8 7 3.9 9.5.9 1 1.5 1.5 1.1 2.1-.5.6-1.9.4-3-.5-1.6-1.3-2.9-3.6-3.9-5.2-.8-1.3-1.4-1.8-2.2-1.8s-1.4.5-2.2 1.8c-1 1.6-2.3 3.9-3.9 5.2-1.1.9-2.5 1.1-3 .5-.4-.6.2-1.1 1.1-2.1 2.1-2.5 3-6.3 3.9-9.5.8-2.8 1.7-5.2 4.1-5.2Z"
            fill="url(#fp-agy-top)"
          />
        </svg>
      );
    default:
      return null;
  }
}
