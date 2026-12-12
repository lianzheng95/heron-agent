import {
  HERON_BIRD,
  HERON_FEATHER_BLUE,
  HERON_FEATHER_GREEN,
  HERON_FEATHER_RED,
} from "./heronMark";

/**
 * The Heron mark on its own — the app icon, the login screen, message avatars.
 *
 * Four theme-token fills, so light and dark share one artwork. Pair it with
 * `HeronLockup` when the wordmark should sit next to it.
 */
export function HeronGlyph({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 1024 1024"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Heron"
    >
      <path d={HERON_FEATHER_BLUE} fill="var(--accent)" fillRule="evenodd" />
      <path d={HERON_FEATHER_GREEN} fill="var(--success)" fillRule="evenodd" />
      <path d={HERON_FEATHER_RED} fill="var(--danger)" fillRule="evenodd" />
      <path d={HERON_BIRD} fill="var(--ink)" fillRule="evenodd" />
    </svg>
  );
}
