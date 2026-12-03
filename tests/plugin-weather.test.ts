import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import http from "node:http";
import { Store } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { buildUserApp } from "../server/user-app.js";
import { PluginService } from "../server/plugins/service.js";
import { BUILTIN_PLUGINS, pluginForSourceType } from "../server/plugins/registry.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  WeatherApiError,
  describeWmoCode,
  evaluateWeatherAlerts,
  fetchWeatherSourceItems,
  formatWeatherReport,
  geocodeLocation,
  isSevereWmoCode,
  normalizeWeatherReport,
  parseCoordinates,
  testWeatherConnection,
  weatherRequestJson,
} from "../server/plugins/builtin/weather.js";

function tempStore(prefix = "heron-weather-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string, runtime?: Runtime): void {
  runtime?.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("weather plugin: parseCoordinates validates WGS84 bounds and WMO codes describe weather & severity", () => {
  assert.deepEqual(parseCoordinates("39.9042, 116.4074"), { latitude: 39.9042, longitude: 116.4074 });
  assert.equal(parseCoordinates("Beijing"), undefined);
  assert.throws(() => parseCoordinates("95.0, 116.4"), WeatherApiError);
  assert.throws(() => parseCoordinates("39.9, 190.0"), WeatherApiError);

  assert.equal(describeWmoCode(0), "晴");
  assert.equal(describeWmoCode(65), "大雨");
  assert.equal(describeWmoCode(95), "雷暴");
  assert.equal(isSevereWmoCode(0), false);
  assert.equal(isSevereWmoCode(65), true);
  assert.equal(isSevereWmoCode(95), true);
});

test("weather plugin: normalizeWeatherReport and evaluateWeatherAlerts detect extreme temp, rain, wind, and storm warnings", () => {
  const report = normalizeWeatherReport(
    { name: "北京 · 中国", latitude: 39.9, longitude: 116.4 },
    {
      timezone: "Asia/Shanghai",
      current: {
        temperature_2m: 28.4,
        apparent_temperature: 30.1,
        relative_humidity_2m: 72,
        wind_speed_10m: 18.5,
        weather_code: 95,
      },
      daily: {
        time: ["2026-12-01", "2026-12-02"],
        weather_code: [95, 0],
        temperature_2m_max: [37.5, 18.0],
        temperature_2m_min: [21.0, -3.5],
        precipitation_sum: [24.2, 0.0],
        precipitation_probability_max: [90, 5],
        wind_speed_10m_max: [52.0, 12.0],
      },
    },
  );

  const alerts = evaluateWeatherAlerts(report, { highTempC: 35, lowTempC: 0, rainMm: 10, windKmh: 45 });
  assert.ok(alerts.some((a) => a.includes("恶劣天气预警") && a.includes("雷暴")));
  assert.ok(alerts.some((a) => a.includes("高温提醒")));
  assert.ok(alerts.some((a) => a.includes("低温提醒")));
  assert.ok(alerts.some((a) => a.includes("降水提醒")));
  assert.ok(alerts.some((a) => a.includes("大风提醒")));

  const formatted = formatWeatherReport(report, alerts);
  assert.match(formatted, /北京 · 中国 当前：雷暴 · 28\.4°C/);
  assert.match(formatted, /气象提醒：/);
  assert.match(formatted, /2026-12-01/);
});

test("weather plugin: weatherRequestJson retries transient 503/429, handles unknown city & non-JSON, and blocks SSRF", async () => {
  let attempts = 0;
  const ok = await weatherRequestJson<{ ok: boolean }>("https://api.open-meteo.com/v1/forecast", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("slow", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ ok: true });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(ok.ok, true);

  await assert.rejects(
    () =>
      geocodeLocation("NoSuchCityXYZ999", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => jsonResp({ results: [] })) as typeof fetch,
      }),
    (err: unknown) => err instanceof WeatherApiError && /找不到城市/.test(err.message),
  );

  await assert.rejects(
    () =>
      weatherRequestJson("https://api.open-meteo.com/v1/forecast", {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("<html>bad</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof WeatherApiError && /无法解析的 JSON/.test(err.message),
  );

  await assert.rejects(
    () =>
      weatherRequestJson("http://127.0.0.1:8080/v1/forecast", {
        fetchImpl: (async () => {
          throw new Error("fetch must not execute for loopback url");
        }) as typeof fetch,
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("weather plugin: fetchWeatherSourceItems respects alertOnly mode, stable daily dedupe keys, and connection test", async () => {
  const { store, dir } = tempStore();
  try {
    let calm = true;
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("geocoding-api")) {
        return jsonResp({
          results: [{ name: "上海", admin1: "上海市", country: "中国", latitude: 31.23, longitude: 121.47 }],
        });
      }
      return jsonResp({
        timezone: "Asia/Shanghai",
        current: { temperature_2m: calm ? 20.0 : 12.0, weather_code: calm ? 1 : 65, wind_speed_10m: 10 },
        daily: {
          time: ["2026-12-01"],
          weather_code: [calm ? 1 : 65],
          temperature_2m_max: [22.0],
          temperature_2m_min: [11.0],
          precipitation_sum: [calm ? 0 : 28.5],
          precipitation_probability_max: [calm ? 10 : 95],
          wind_speed_10m_max: [15],
        },
      });
    }) as typeof fetch;
    const opts = { fetchImpl: mockFetch, sleepImpl: async () => undefined, skipPublicUrlCheck: true };

    // Calm day with alertOnly=true -> returns [] (stays silent).
    const quiet = await fetchWeatherSourceItems({ config: { location: "上海", alertOnly: true } }, {}, opts);
    assert.equal(quiet.length, 0);

    // Calm day with alertOnly=false -> 1 deterministic daily forecast item.
    const daily = await fetchWeatherSourceItems({ config: { location: "上海", alertOnly: false } }, {}, opts);
    assert.equal(daily.length, 1);
    assert.match(daily[0].externalId, /^weather:[0-9a-f]{10}:2026-12-01$/);
    assert.match(daily[0].title, /\[天气预报\] 上海/);

    // Stormy day with alertOnly=true -> emits alert item with distinct `:alert:` key.
    calm = false;
    const alertItems = await fetchWeatherSourceItems({ config: { location: "上海", alertOnly: true, rainMm: 10 } }, {}, opts);
    assert.equal(alertItems.length, 1);
    assert.match(alertItems[0].externalId, /:alert:[0-9a-f]{8}$/);
    assert.match(alertItems[0].title, /\[气象提醒\] 上海/);

    const conn = await testWeatherConnection({ store, config: { defaultLocation: "上海" } }, opts);
    assert.equal(conn.ok, true);
    assert.match(conn.message, /上海/);
  } finally {
    cleanup(store, dir);
  }
});

test("weather plugin: registry, weekly label, prompt isolation, hot-disable gating, and monitor-config parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.equal(pluginForSourceType("weather")?.id, "weather");
    assert.equal(sourceLabel("weather", "Weather"), "天气预报");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    const weatherPrompts = plugins.workerInstructionsFor("weather", plugins.availableToolNames()).join("\n");
    assert.match(weatherPrompts, /天气与气象提醒插件/);
    assert.doesNotMatch(weatherPrompts, /本地邮件归档插件|Notion 页面与数据库插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /天气与气象提醒插件/);

    // Missing location with no defaultLocation/source returns clean error.
    const missingLoc = await executeTool(store, { allowedTools: ["weather_forecast"] }, "weather_forecast", {});
    assert.equal(missingLoc.isError, true);
    assert.match(missingLoc.content[0].text, /城市名/);

    const src = store.addSource({ name: "北京天气", type: "weather", config: { location: "北京" } });
    plugins.update("weather", { enabled: false });
    await assert.rejects(plugins.fetchSource(src), /停用/);
    const blocked = await executeTool(store, { allowedTools: ["weather_forecast"] }, "weather_forecast", { location: "北京" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    const monitor = store.addMonitor({ name: "通勤天气", intent: "下雨提醒我", sourceIds: [src.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [src.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: monitor.volume,
        tools: ["weather_forecast"],
      }),
      monitor as any,
      [src as any],
    );
    assert.equal(parsed.ok, true);
  } finally {
    cleanup(store, dir);
  }
});

test("weather plugin: POST /api/plugins/weather/sources and POST /api/sources validate required location and clamp options", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const missing = await fetch(`${base}/api/plugins/weather/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "No City" }),
    });
    assert.equal(missing.status, 400);

    const okPlugin = await fetch(`${base}/api/plugins/weather/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "北京", location: "北京", alertOnly: "true", days: 20, rainMm: 15 }),
    });
    assert.equal(okPlugin.status, 200);
    const body1 = (await okPlugin.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "weather");
    assert.equal(body1.source.config.alertOnly, true);
    assert.equal(body1.source.config.days, 7);
    assert.equal(body1.source.config.rainMm, 15);

    const okGeneric = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "上海天气", type: "weather", location: "31.23,121.47", lowTempC: 2 }),
    });
    assert.equal(okGeneric.status, 200);
    const body2 = (await okGeneric.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "weather");
    assert.equal(body2.source.config.lowTempC, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
