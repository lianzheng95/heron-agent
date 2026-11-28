import fs from "node:fs";
import { chromium } from "playwright-core";

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);

const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
if (!executablePath) {
  console.error("No Chrome/Edge executable found. Set CHROME_PATH.");
  process.exit(2);
}

const baseUrl = process.env.APP_URL || "http://127.0.0.1:8789";
const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const consoleErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

const metrics = () =>
  page.locator(".chat-scroll").evaluate((element) => ({
    scrollTop: element.scrollTop,
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));

try {
  await page.goto(baseUrl, { waitUntil: "networkidle", timeout: 20_000 });
  await page.waitForSelector(".app-shell", { timeout: 15_000 });
  await page.waitForSelector(".message", { timeout: 15_000 });
  await page.waitForTimeout(800);

  const initial = await metrics();
  const initialAtBottom = initial.scrollTop + initial.clientHeight >= initial.scrollHeight - 10;

  await page.locator(".chat-scroll").evaluate((element) => {
    element.scrollTo({ top: 0, behavior: "instant" });
  });
  await page.waitForTimeout(300);
  const before = await metrics();

  // The app polls bootstrap every 2.5s; wait past several refreshes.
  await page.waitForTimeout(6500);
  const after = await metrics();
  const jumpVisible = await page.locator(".scroll-bottom").isVisible().catch(() => false);

  let bottomAfterJump = false;
  let jumpedTop = -1;
  if (jumpVisible) {
    await page.locator(".scroll-bottom").click();
    await page.waitForTimeout(2500);
    const jumped = await metrics();
    jumpedTop = Math.round(jumped.scrollTop);
    bottomAfterJump = jumped.scrollTop + jumped.clientHeight >= jumped.scrollHeight - 10;
  }

  const stayed = after.scrollTop < 100;
  const ok = initialAtBottom && before.scrollTop < 100 && stayed && jumpVisible && bottomAfterJump;
  console.log(
    JSON.stringify(
      {
        ok,
        initialAtBottom,
        scrollTopBefore: Math.round(before.scrollTop),
        scrollTopAfterWait: Math.round(after.scrollTop),
        stayed,
        jumpVisible,
        jumpedTop,
        bottomAfterJump,
        consoleErrors,
      },
      null,
      2,
    ),
  );
  if (!ok || consoleErrors.length > 0) process.exitCode = 1;
} finally {
  await browser.close();
}
