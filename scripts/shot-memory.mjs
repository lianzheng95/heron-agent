import fs from "node:fs";
import { chromium } from "playwright-core";

const candidates = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].filter(Boolean);
const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
if (!executablePath) process.exit(2);

const browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(process.env.APP_URL || "http://127.0.0.1:8787", { waitUntil: "networkidle" });
await page.waitForSelector(".app-shell");
await page.locator('.topbar-actions button[aria-label="运行台"]').click();
await page.waitForSelector(".modal");
await page.locator(".tabs button, .ops-tabs button, .modal button", { hasText: "记忆" }).first().click();
await page.waitForSelector(".memory-card");
await page.waitForTimeout(600);
if (process.env.CLICK_EDIT) {
  await page.locator(".memory-list .text-btn", { hasText: "编辑" }).first().click();
  await page.waitForTimeout(400);
}
await page.screenshot({ path: process.env.OUT || "screenshots/ui-memory.png" });
await browser.close();
console.log("shot saved");
