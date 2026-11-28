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
await page.waitForTimeout(1200);
await page.screenshot({ path: process.env.OUT || "screenshots/ui-chat-approval.png" });
await browser.close();
console.log("shot saved");
