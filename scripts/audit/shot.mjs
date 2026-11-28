/**
 * Screenshot helper used by the audit rounds.
 *
 *   node scripts/audit/shot.mjs --url http://127.0.0.1:5173 --out screenshots/x.png
 *   node scripts/audit/shot.mjs --url http://127.0.0.1:64983 --out screenshots/dsh-home.png
 *
 * Flags:
 *   --user <name>     seed localStorage "alwayson:user" before the app boots
 *   --full            full-page screenshot
 *   --wait <ms>       extra settle time (default 900)
 *   --click <sel>     click a selector before shooting
 *   --width/--height  viewport (default 1440x900)
 */
import fs from "node:fs";
import { chromium } from "playwright-core";

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
if (!executablePath) {
  console.error("No Chrome/Edge executable found. Set CHROME_PATH.");
  process.exit(2);
}

const args = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const url = flag("url", "http://127.0.0.1:5173");
const out = flag("out", "screenshots/audit.png");
const user = flag("user");
const wait = Number(flag("wait", "900"));
const width = Number(flag("width", "1440"));
const height = Number(flag("height", "900"));
const click = flag("click");

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (error) => consoleErrors.push(`pageerror: ${error.message}`));

if (user) {
  await page.addInitScript((name) => {
    localStorage.setItem("alwayson:user", name);
  }, user);
}

try {
  await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
  if (click) {
    await page.waitForSelector(click, { timeout: 10_000 });
    await page.click(click);
  }
  await page.waitForTimeout(wait);
  fs.mkdirSync(out.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
  await page.screenshot({ path: out, fullPage: has("full") });
  console.log(JSON.stringify({ ok: consoleErrors.length === 0, out, consoleErrors }, null, 2));
} finally {
  await browser.close();
}
