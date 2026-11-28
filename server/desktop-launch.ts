import fs from "node:fs";

export interface LaunchPlan {
  executable: string;
  args: string[];
}

export const BROWSER_CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter((value): value is string => Boolean(value));

/** First existing browser from the candidate list. */
export function findBrowser(
  candidates: string[] = BROWSER_CANDIDATES,
  exists: (file: string) => boolean = fs.existsSync,
): string | undefined {
  return candidates.find((candidate) => exists(candidate));
}

/**
 * Chromium app mode gives a window without tabs or address bar, using a
 * dedicated profile so it looks and behaves like a desktop app. This avoids a
 * 100MB+ Electron download for a local-only tool.
 */
export function buildLaunchPlan(url: string, profileDir: string, executable: string): LaunchPlan {
  return {
    executable,
    args: [
      `--app=${url}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=1280,860",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=Translate",
    ],
  };
}
