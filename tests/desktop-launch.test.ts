import test from "node:test";
import assert from "node:assert/strict";
import { buildLaunchPlan, findBrowser } from "../server/desktop-launch.js";

test("browser discovery takes the first candidate that exists", () => {
  const candidates = ["/missing/chrome", "/opt/edge", "/opt/other"];
  assert.equal(findBrowser(candidates, (file) => file === "/opt/edge"), "/opt/edge");
  assert.equal(findBrowser(candidates, () => false), undefined);
});

test("launch plan opens the app in a dedicated profile without tabs", () => {
  const plan = buildLaunchPlan("http://127.0.0.1:8787", "E:/tmp/profile", "E:/chrome.exe");
  assert.equal(plan.executable, "E:/chrome.exe");
  assert.ok(plan.args.includes("--app=http://127.0.0.1:8787"));
  assert.ok(plan.args.includes("--user-data-dir=E:/tmp/profile"));
  assert.ok(plan.args.includes("--window-size=1280,860"));
  assert.ok(!plan.args.some((arg) => arg.includes("--headless")), "a real window, not headless");
});
