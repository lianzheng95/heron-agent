import { useId } from "react";

/**
 * Minimalist geometric tech Heron mark rendered as crisp inline SVG.
 * Adapts smoothly at any DPI and supports subtle live-beacon CSS states.
 */
export function HeronGlyph({ className }: { className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const tileBgId = `heronTileBg-${uid}`;
  const markGradId = `heronMarkGrad-${uid}`;
  return (
    <svg
      className={className}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Heron"
    >
      <defs>
        <linearGradient id={tileBgId} x1="4" y1="4" x2="60" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0f2530" />
          <stop offset="100%" stopColor="#081219" />
        </linearGradient>
        <linearGradient id={markGradId} x1="18" y1="12" x2="50" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#99f6e4" />
          <stop offset="50%" stopColor="#2dd4bf" />
          <stop offset="100%" stopColor="#0d9488" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="15" fill={`url(#${tileBgId})`} />
      <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="14.25" stroke="#2dd4bf" strokeOpacity="0.42" strokeWidth="1.5" />
      <ellipse cx="32" cy="49" rx="19" ry="4" stroke="#2dd4bf" strokeOpacity="0.32" strokeWidth="1.2" />
      <path d="M30 40 L28.5 49 M33 40 L35 49" stroke="#5eead4" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M20 36.5 L33 28 L42 34 L34.5 41.5 L23.5 41 Z" fill={`url(#${markGradId})`} fillOpacity="0.88" />
      <path
        d="M32 30 C30 24.5, 31.5 18, 36.5 15 C38.5 13.7, 41.5 14.2, 43 16 L51 17.8 L42 19.5 C38.5 20.5, 36 23.5, 36.5 29.5 Z"
        fill={`url(#${markGradId})`}
      />
      <path d="M36 15 L28 12 L33.5 16.5 Z" fill="#99f6e4" />
      <circle cx="40.2" cy="16.8" r="1.2" fill="#081219" />
      <circle className="heron-beacon" cx="48" cy="12" r="2.2" fill="#2dd4bf" />
    </svg>
  );
}
