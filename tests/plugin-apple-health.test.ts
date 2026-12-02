import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import {
  appleHealthPlugin,
  evaluateHealthAlerts,
  fetchAppleHealthSourceItems,
  isAsleepValue,
  parseAppleHealthTimestamp,
  parseAppleHealthXmlFile,
  resolveAppleHealthXmlPath,
  resolveContainedHealthFile,
  testAppleHealthConnection,
} from "../server/plugins/builtin/apple-health.js";

const SAMPLE_HEALTH_XML = `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="zh_CN">
  <ExportDate value="2026-12-01 09:00:00 +0800"/>
  <!-- Day 1: Healthy day -->
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count" startDate="2026-11-30 09:00:00 +0800" endDate="2026-11-30 09:30:00 +0800" value="4200"/>
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count" startDate="2026-11-30 18:00:00 +0800" endDate="2026-11-30 18:45:00 +0800" value="3900"/>
  <Record type="HKQuantityTypeIdentifierRestingHeartRate" unit="count/min" startDate="2026-11-30 08:00:00 +0800" endDate="2026-11-30 08:01:00 +0800" value="62"/>
  <Record type="HKQuantityTypeIdentifierRestingHeartRate" unit="count/min" startDate="2026-11-30 20:00:00 +0800" endDate="2026-11-30 20:01:00 +0800" value="66"/>
  <Record type="HKQuantityTypeIdentifierBodyMass" unit="kg" startDate="2026-11-30 07:30:00 +0800" endDate="2026-11-30 07:30:00 +0800" value="70.5"/>
  <Record type="HKQuantityTypeIdentifierBodyMass" unit="kg" startDate="2026-11-30 21:00:00 +0800" endDate="2026-11-30 21:00:00 +0800" value="70.2"/>
  <!-- Sleep: InBed & Awake must be excluded; Asleep stages summed on wake-up day -->
  <Record type="HKCategoryTypeIdentifierSleepAnalysis" startDate="2026-11-29 23:00:00 +0800" endDate="2026-11-30 07:30:00 +0800" value="HKCategoryValueSleepAnalysisInBed"/>
  <Record type="HKCategoryTypeIdentifierSleepAnalysis" startDate="2026-11-29 23:30:00 +0800" endDate="2026-11-30 03:30:00 +0800" value="HKCategoryValueSleepAnalysisAsleepCore"/>
  <Record type="HKCategoryTypeIdentifierSleepAnalysis" startDate="2026-11-30 03:30:00 +0800" endDate="2026-11-30 04:00:00 +0800" value="HKCategoryValueSleepAnalysisAwake"/>
  <Record type="HKCategoryTypeIdentifierSleepAnalysis" startDate="2026-11-30 04:00:00 +0800" endDate="2026-11-30 07:30:00 +0800" value="HKCategoryValueSleepAnalysisAsleepDeep"/>

  <!-- Day 2: Alert day (low steps, short sleep, high resting HR) -->
  <Record type="HKQuantityTypeIdentifierStepCount" unit="count" startDate="2026-12-01 10:00:00 +0800" endDate="2026-12-01 10:20:00 +0800" value="2800"/>
  <Record type="HKQuantityTypeIdentifierRestingHeartRate" unit="count/min" startDate="2026-12-01 08:00:00 +0800" endDate="2026-12-01 08:01:00 +0800" value="92"/>
  <Record type="HKQuantityTypeIdentifierBodyMass" unit="lb" startDate="2026-12-01 08:00:00 +0800" endDate="2026-12-01 08:00:00 +0800" value="154.32"/>
  <Record type="HKCategoryTypeIdentifierSleepAnalysis" startDate="2026-12-01 01:00:00 +0800" endDate="2026-12-01 06:00:00 +0800" value="HKCategoryValueSleepAnalysisAsleepREM"/>
</HealthData>
`;

function tempDir(prefix = "heron-health-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir: string, store?: Store): void {
  store?.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

test("apple_health plugin: timestamp/sleep helpers, streaming XML parsing, and threshold alert evaluation", async () => {
  assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAsleepCore"), true);
  assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAsleepDeep"), true);
  assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAsleepREM"), true);
  assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisInBed"), false);
  assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAwake"), false);

  const ts = parseAppleHealthTimestamp("2026-11-30 23:30:00 +0800");
  assert.ok(ts);
  assert.equal(ts.date, "2026-11-30");

  const dir = tempDir("heron-health-parse-");
  try {
    const xmlPath = path.join(dir, "export.xml");
    fs.writeFileSync(xmlPath, SAMPLE_HEALTH_XML, "utf8");

    const parsed = await parseAppleHealthXmlFile(dir);
    assert.equal(parsed.days.length, 2);

    const day1 = parsed.days[0];
    assert.equal(day1.date, "2026-11-30");
    assert.equal(day1.steps, 8100);
    assert.equal(day1.restingHr, 64);
    assert.equal(day1.weightKg, 70.2);
    assert.equal(day1.sleepHours, 7.5, "InBed (8.5h) and Awake (0.5h) must be excluded; 4h + 3.5h = 7.5h");

    const day2 = parsed.days[1];
    assert.equal(day2.date, "2026-12-01");
    assert.equal(day2.steps, 2800);
    assert.equal(day2.restingHr, 92);
    assert.equal(day2.sleepHours, 5);
    assert.ok(day2.weightKg !== undefined && Math.abs(day2.weightKg - 70) < 0.2, "lb should convert to kg");

    const thresholds = { minDailySteps: 6000, minSleepHours: 6.5, maxRestingHr: 85 };
    assert.deepEqual(evaluateHealthAlerts(day1, thresholds), []);
    const alerts = evaluateHealthAlerts(day2, thresholds);
    assert.equal(alerts.length, 3);
    assert.match(alerts.join("\n"), /步数偏低/);
    assert.match(alerts.join("\n"), /睡眠不足/);
    assert.match(alerts.join("\n"), /静息心率偏高/);
  } finally {
    cleanupDir(dir);
  }
});

test("apple_health plugin: strict realpathSync containment blocks .. traversal and escaping symlinks", () => {
  const baseDir = tempDir("heron-health-sec-");
  const safeRoot = path.join(baseDir, "health-export");
  const outsideDir = path.join(baseDir, "outside");
  fs.mkdirSync(safeRoot, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const outsideXml = path.join(outsideDir, "export.xml");
  fs.writeFileSync(outsideXml, SAMPLE_HEALTH_XML, "utf8");

  try {
    // Traversal via .. must be rejected
    assert.throws(
      () => resolveContainedHealthFile(safeRoot, path.join(safeRoot, "..", "outside", "export.xml")),
      /越界|逃逸/,
    );
    assert.throws(
      () => resolveAppleHealthXmlPath(path.join(safeRoot, "..", "outside", "export.xml"), safeRoot),
      /越界|逃逸/,
    );

    // Escaping directory symlink (`apple_health_export` -> outsideDir) must be blocked by realpathSync
    const escapingSubdir = path.join(safeRoot, "apple_health_export");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(outsideDir, escapingSubdir, linkType);

    assert.throws(
      () => resolveAppleHealthXmlPath(safeRoot),
      /越界|逃逸/,
    );
  } finally {
    cleanupDir(baseDir);
  }
});

test("apple_health plugin: fetchAppleHealthSourceItems (alert vs daily), tools execute, testAppleHealthConnection, and hot-toggle", async () => {
  const dir = tempDir("heron-health-e2e-");
  const xmlPath = path.join(dir, "export.xml");
  fs.writeFileSync(xmlPath, SAMPLE_HEALTH_XML, "utf8");
  const store = new Store(path.join(dir, "state"));

  try {
    // Latest day triggers alerts -> externalId = health:2026-12-01:alert
    const alertItems = await fetchAppleHealthSourceItems({
      config: { path: xmlPath, minDailySteps: 6000, minSleepHours: 6.5, maxRestingHr: 85, alertOnly: true },
    });
    assert.equal(alertItems.length, 1);
    assert.equal(alertItems[0].externalId, "health:2026-12-01:alert");
    assert.match(alertItems[0].title, /^\[健康预警\] 2026-12-01/);

    // Relaxed thresholds + alertOnly=true -> returns empty
    const noAlerts = await fetchAppleHealthSourceItems({
      config: { path: xmlPath, minDailySteps: 1000, minSleepHours: 4, maxRestingHr: 120, alertOnly: true },
    });
    assert.equal(noAlerts.length, 0);

    // Relaxed thresholds + alertOnly=false -> emits daily summary `health:2026-12-01:daily`
    const dailyItems = await fetchAppleHealthSourceItems({
      config: { path: xmlPath, minDailySteps: 1000, minSleepHours: 4, maxRestingHr: 120, alertOnly: false },
    });
    assert.equal(dailyItems.length, 1);
    assert.equal(dailyItems[0].externalId, "health:2026-12-01:daily");
    assert.match(dailyItems[0].title, /^\[健康日报\] 2026-12-01/);

    // testAppleHealthConnection
    const emptyTest = await testAppleHealthConnection({ config: {}, store });
    assert.equal(emptyTest.ok, false);
    assert.match(emptyTest.message, /尚未配置/);

    const okTest = await testAppleHealthConnection({ config: { exportPath: xmlPath }, store });
    assert.equal(okTest.ok, true);
    assert.match(okTest.message, /共解析 2 天数据/);

    // PluginService: default disabled, enable & run tools, then hot-disable
    const plugins = new PluginService(store, [appleHealthPlugin]);
    assert.equal(plugins.view("apple_health")?.enabled, false);
    const blockedBefore = await plugins.executeTool(
      "health_summary",
      { store, pluginId: "apple_health", config: plugins.config("apple_health") },
      {},
    );
    assert.equal(blockedBefore.isError, true);
    assert.match(blockedBefore.content[0].text, /停用/);

    plugins.update("apple_health", {
      enabled: true,
      config: { exportPath: xmlPath, minDailySteps: 6000, minSleepHours: 6.5, maxRestingHr: 85 },
    });

    const summaryRes = await plugins.executeTool(
      "health_summary",
      { store, pluginId: "apple_health", config: plugins.config("apple_health") },
      { days: 7 },
    );
    assert.equal(summaryRes.isError, false);
    assert.match(summaryRes.content[0].text, /2026-11-30/);
    assert.match(summaryRes.content[0].text, /2026-12-01/);
    assert.match(summaryRes.content[0].text, /静息心率偏高/);

    const metricRes = await plugins.executeTool(
      "health_metrics",
      { store, pluginId: "apple_health", config: plugins.config("apple_health") },
      { metric: "sleep", days: 7 },
    );
    assert.equal(metricRes.isError, false);
    assert.match(metricRes.content[0].text, /睡眠时长/);
    assert.match(metricRes.content[0].text, /7\.5 小时/);

    const badMetric = await plugins.executeTool(
      "health_metrics",
      { store, pluginId: "apple_health", config: plugins.config("apple_health") },
      { metric: "calories" },
    );
    assert.equal(badMetric.isError, true);

    plugins.update("apple_health", { enabled: false });
    assert.equal(plugins.isToolAvailable("health_summary"), false);
    assert.equal(plugins.isToolAvailable("health_metrics"), false);
  } finally {
    cleanupDir(dir, store);
  }
});
