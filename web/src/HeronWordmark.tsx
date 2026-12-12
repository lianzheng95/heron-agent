import { HERON_WORD_LOWER, HERON_WORD_TITLE, HERON_WORD_UPPER } from "./heronWordmark";

const VARIANTS = {
  lower: HERON_WORD_LOWER,
  title: HERON_WORD_TITLE,
  upper: HERON_WORD_UPPER,
};

/**
 * The Heron wordmark, set in Manrope 600 with -1.8% tracking.
 *
 * Outlines are baked into the bundle, so the letterforms are identical on every
 * machine and never wait for a webfont. `lower` is the primary lockup form.
 */
export function HeronWordmark({
  className,
  variant = "lower",
  height = 16,
}: {
  className?: string;
  variant?: keyof typeof VARIANTS;
  /** Rendered height in px; width follows the letterforms. */
  height?: number;
}) {
  const word = VARIANTS[variant];
  const width = (word.width / word.height) * height;
  return (
    <svg
      className={className}
      width={width}
      height={height}
      viewBox={`0 0 ${word.width} ${word.height}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="heron"
    >
      <g transform={`translate(${word.dx} ${word.dy})`}>
        <path d={word.d} fill="currentColor" />
      </g>
    </svg>
  );
}
