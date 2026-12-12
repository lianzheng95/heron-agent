import {
  HERON_BIRD,
  HERON_FEATHER_BLUE,
  HERON_FEATHER_GREEN,
  HERON_FEATHER_RED,
} from "./heronMark";
import { HERON_WORD_LOWER } from "./heronWordmark";

/**
 * Mark + wordmark, locked up. One SVG, so the optical alignment is fixed by
 * geometry instead of CSS: the bird sits 1.88× the word's ascender height, the
 * gap is a quarter of the bird's height.
 *
 * Units: the word is 100 tall, the bird 188, the lockup 591.6 × 188.
 * The mark alone (no wordmark) is `HeronGlyph`; that is what the app icon uses.
 */

const WORD_SCALE = 100 / 735;
const MARK_SIZE = 188;
const MARK_SCALE = MARK_SIZE / 1024;
const GAP = 47;
const WORD_X = MARK_SIZE + GAP + HERON_WORD_LOWER.dx * WORD_SCALE;
const WORD_Y = MARK_SIZE / 2 - 50 + HERON_WORD_LOWER.dy * WORD_SCALE;
const WIDTH = MARK_SIZE + GAP + HERON_WORD_LOWER.width * WORD_SCALE;
const HEIGHT = MARK_SIZE;

export function HeronLockup({
  className,
  height = 30,
  title = "heron",
}: {
  className?: string;
  /** Rendered height in px; width follows the lockup. */
  height?: number;
  title?: string;
}) {
  return (
    <svg
      className={className}
      height={height}
      width={(WIDTH / HEIGHT) * height}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label={title}
    >
      <g transform={`scale(${MARK_SCALE})`}>
        <path d={HERON_FEATHER_BLUE} fill="var(--accent)" fillRule="evenodd" />
        <path d={HERON_FEATHER_GREEN} fill="var(--success)" fillRule="evenodd" />
        <path d={HERON_FEATHER_RED} fill="var(--danger)" fillRule="evenodd" />
        <path d={HERON_BIRD} fill="var(--ink)" fillRule="evenodd" />
      </g>
      <g transform={`translate(${WORD_X} ${WORD_Y}) scale(${WORD_SCALE})`}>
        <path d={HERON_WORD_LOWER.d} fill="var(--ink)" />
      </g>
    </svg>
  );
}
