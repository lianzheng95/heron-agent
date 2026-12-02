import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  amapPlugin,
  amapRequestJson,
  buildAmapCommuteDedupeKey,
  fetchAmapSourceItems,
  formatAmapMode,
  geocodeAmap,
  normalizeAmapMode,
  normalizeAmapPois,
  normalizeAmapRoutePayload,
  parseAmapCoords,
  queryAmapRoute,
  searchAmapPoi,
  testAmapConnection,
} from "../server/plugins/builtin/amap.js";

function tempStore(prefix = "heron-amap-"): { store: Store; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { store: new Store(dir), dir };
}

function cleanup(store: Store, dir: string): void {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

function jsonResp(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("amap plugin: mode helpers, coordinate validation, and required input checks", async () => {
  assert.equal(normalizeAmapMode("driving"), "driving");
  assert.equal(normalizeAmapMode(" TRANSIT "), "transit");
  assert.equal(normalizeAmapMode("Walking"), "walking");
  assert.equal(normalizeAmapMode("cycling"), "driving");
  assert.equal(normalizeAmapMode(undefined), "driving");

  assert.equal(formatAmapMode("driving"), "驾车");
  assert.equal(formatAmapMode("transit"), "公共交通");
  assert.equal(formatAmapMode("walking"), "步行");

  assert.equal(parseAmapCoords("116.480881,39.989410"), "116.480881,39.98941");
  assert.equal(parseAmapCoords(" -180 , -90 "), "-180,-90");
  assert.equal(parseAmapCoords("180,90"), "180,90");
  assert.equal(parseAmapCoords("0,0"), "0,0");

  assert.equal(parseAmapCoords("180.1,39.9"), undefined);
  assert.equal(parseAmapCoords("-181,0"), undefined);
  assert.equal(parseAmapCoords("116.4,90.5"), undefined);
  assert.equal(parseAmapCoords("116.4,-91"), undefined);
  assert.equal(parseAmapCoords("北京市朝阳区"), undefined);
  assert.equal(parseAmapCoords(""), undefined);
  assert.equal(parseAmapCoords("116.4,39.9,10"), undefined);

  await assert.rejects(
    () => geocodeAmap("   ", {}, { apiKey: "k", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /非空地址/.test(err.message),
  );
  await assert.rejects(
    () => queryAmapRoute({ origin: "", destination: "北京西站" }, { apiKey: "k", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /起点/.test(err.message),
  );
  await assert.rejects(
    () =>
      queryAmapRoute(
        { origin: "116.480881,39.989410", destination: "116.321283,39.894910", mode: "transit" },
        { apiKey: "k", skipPublicUrlCheck: true },
      ),
    (err: unknown) => err instanceof PluginHttpError && /城市/.test(err.message),
  );
  await assert.rejects(
    () => searchAmapPoi({ keywords: "  " }, { apiKey: "k", skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /关键词/.test(err.message),
  );
});

test("amap plugin: payload normalization (driving/transit/walking/POIs) and commute dedupe keys", () => {
  const driving = normalizeAmapRoutePayload(
    {
      route: {
        paths: [
          {
            duration: "2700",
            distance: "18450",
            strategy: "速度最快",
            tolls: "10",
            traffic_lights: "14",
            steps: [
              { instruction: "沿阜通西大街向南" },
              { instruction: "进入京密路" },
              { instruction: "进入东三环" },
              { instruction: "进入长安街" },
              { instruction: "沿莲花池东路直行" },
              { instruction: "第六段应被截断" },
            ],
          },
        ],
      },
    },
    {
      mode: "driving",
      originInput: "望京SOHO",
      destinationInput: "北京西站",
      originCoords: "116.480881,39.98941",
      destinationCoords: "116.321283,39.89491",
    },
  );
  assert.equal(driving.durationSeconds, 2700);
  assert.equal(driving.durationMinutes, 45);
  assert.equal(driving.distanceMeters, 18450);
  assert.equal(driving.distanceKm, 18.5);
  assert.equal(driving.strategy, "速度最快");
  assert.equal(driving.tolls, 10);
  assert.equal(driving.trafficLights, 14);
  assert.equal(driving.stepsSummary.length, 5);
  assert.equal(driving.stepsSummary[0], "沿阜通西大街向南");

  const transit = normalizeAmapRoutePayload(
    {
      route: {
        distance: "15200",
        transits: [
          {
            duration: "3120",
            distance: "15200",
            walking_distance: "640",
            cost: "5.0",
            segments: [
              {
                bus: {
                  buslines: [
                    {
                      name: "地铁14号线",
                      departure_stop: { name: "望京南" },
                      arrival_stop: { name: "金台路" },
                    },
                  ],
                },
              },
              {
                bus: {
                  buslines: [{ name: "地铁6号线" }],
                },
              },
            ],
          },
        ],
      },
    },
    {
      mode: "transit",
      originInput: "望京SOHO",
      destinationInput: "国贸",
      originCoords: "116.480881,39.98941",
      destinationCoords: "116.4618,39.9091",
    },
  );
  assert.equal(transit.durationMinutes, 52);
  assert.equal(transit.distanceKm, 15.2);
  assert.equal(transit.walkingMeters, 640);
  assert.equal(transit.transitCost, 5);
  assert.deepEqual(transit.stepsSummary, ["地铁14号线（望京南 → 金台路）", "地铁6号线"]);

  const walking = normalizeAmapRoutePayload(
    { route: { paths: [{ duration: "20", distance: "150", steps: [{ instruction: "直行150米" }] }] } },
    {
      mode: "walking",
      originInput: "A",
      destinationInput: "B",
      originCoords: "116.4,39.9",
      destinationCoords: "116.401,39.901",
    },
  );
  assert.equal(walking.durationMinutes, 1, "sub-minute durations clamp to at least 1 minute");
  assert.equal(walking.distanceKm, 0.2);

  assert.throws(
    () =>
      normalizeAmapRoutePayload(
        {},
        { mode: "driving", originInput: "A", destinationInput: "B", originCoords: "0,0", destinationCoords: "1,1" },
      ),
    PluginHttpError,
  );
  assert.throws(
    () =>
      normalizeAmapRoutePayload(
        { route: { transits: [] } },
        { mode: "transit", originInput: "A", destinationInput: "B", originCoords: "0,0", destinationCoords: "1,1" },
      ),
    PluginHttpError,
  );

  const pois = normalizeAmapPois(
    {
      pois: [
        {
          id: "B0001",
          name: "星巴克(望京SOHO店)",
          type: "餐饮服务;咖啡厅",
          address: "阜通东大街1号",
          location: "116.480881,39.989410",
          tel: [],
          cityname: "北京市",
          adname: "朝阳区",
        },
        {
          id: "B0001",
          name: "重复ID应去重",
          type: "餐饮服务",
          address: "重复",
        },
        {
          id: "B0002",
          name: "瑞幸咖啡",
          type: ["餐饮服务"],
          address: [],
          location: "invalid-loc",
          tel: "010-12345678",
        },
        { id: "B0003", name: "" },
      ],
    },
    10,
  );
  assert.equal(pois.length, 2);
  assert.equal(pois[0].id, "B0001");
  assert.equal(pois[0].tel, undefined, "Amap empty array [] maps to undefined");
  assert.equal(pois[0].location, "116.480881,39.98941");
  assert.equal(pois[1].id, "B0002");
  assert.equal(pois[1].type, "餐饮服务");
  assert.equal(pois[1].address, "");
  assert.equal(pois[1].location, undefined);

  const k1 = buildAmapCommuteDedupeKey("望京SOHO", "北京西站", "driving", "2026-12-01", false);
  const k2 = buildAmapCommuteDedupeKey(" 望京SOHO ", " 北京西站 ", "driving", "2026-12-01", false);
  const kAlert = buildAmapCommuteDedupeKey("望京SOHO", "北京西站", "driving", "2026-12-01", true);
  const kTransit = buildAmapCommuteDedupeKey("望京SOHO", "北京西站", "transit", "2026-12-01", false);
  assert.equal(k1, k2);
  assert.match(k1, /^amap:commute:[0-9a-f]{12}:2026-12-01:daily$/);
  assert.match(kAlert, /^amap:commute:[0-9a-f]{12}:2026-12-01:alert$/);
  assert.notEqual(k1, kAlert);
  assert.notEqual(k1, kTransit);
});

test("amap plugin: 503/429 retry, HTTP/non-JSON/business errors, key redaction, and SSRF loopback rejection", async () => {
  await assert.rejects(
    () => amapRequestJson("/v3/geocode/geo", { address: "天安门" }, { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError && /API Key/.test(err.message),
  );

  let attempts = 0;
  const ok = await amapRequestJson<{ status: string; info: string }>(
    "/v3/geocode/geo",
    { address: "天安门", city: "北京", ignored: undefined },
    {
      apiKey: "amap_key_secret_999",
      skipPublicUrlCheck: true,
      sleepImpl: async () => undefined,
      fetchImpl: (async (input: RequestInfo | URL) => {
        attempts += 1;
        const url = new URL(String(input));
        assert.equal(url.searchParams.get("key"), "amap_key_secret_999");
        assert.equal(url.searchParams.get("address"), "天安门");
        assert.equal(url.searchParams.get("city"), "北京");
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
        return jsonResp({ status: "1", info: "OK" });
      }) as typeof fetch,
    },
  );
  assert.equal(attempts, 3);
  assert.equal(ok.status, "1");

  for (const status of [401, 403, 404]) {
    await assert.rejects(
      () =>
        amapRequestJson(
          "/v3/geocode/geo",
          { address: "天安门" },
          {
            apiKey: "amap_key_secret_999",
            skipPublicUrlCheck: true,
            fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
          },
        ),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  // Secret key echoed in HTTP 400 error body is redacted from error message
  await assert.rejects(
    () =>
      amapRequestJson(
        "/v3/geocode/geo",
        { address: "天安门" },
        {
          apiKey: "amap_key_secret_999",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("bad key amap_key_secret_999", { status: 400 })) as typeof fetch,
        },
      ),
    (err: unknown) =>
      err instanceof PluginHttpError &&
      !err.message.includes("amap_key_secret_999") &&
      err.message.includes("[REDACTED]"),
  );

  // Non-JSON response
  await assert.rejects(
    () =>
      amapRequestJson(
        "/v3/geocode/geo",
        { address: "天安门" },
        {
          apiKey: "amap_key_1",
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("<html>not json</html>", { status: 200 })) as typeof fetch,
        },
      ),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // Business error codes (status !== "1")
  const bizCases: Array<[string, RegExp]> = [
    ["10001", /API Key 无效/],
    ["10003", /当日调用量已超限/],
    ["10004", /请求过于频繁/],
    ["10009", /Key 类型不匹配/],
    ["20003", /高德地图 API 返回错误/],
  ];
  for (const [infocode, pattern] of bizCases) {
    await assert.rejects(
      () =>
        amapRequestJson(
          "/v3/geocode/geo",
          { address: "天安门" },
          {
            apiKey: "amap_key_1",
            skipPublicUrlCheck: true,
            fetchImpl: (async () => jsonResp({ status: "0", info: "ERR", infocode })) as typeof fetch,
          },
        ),
      (err: unknown) => err instanceof PluginHttpError && pattern.test(err.message),
    );
  }

  // SSRF loopback rejection
  await assert.rejects(
    () =>
      amapRequestJson(
        "/v3/geocode/geo",
        { address: "天安门" },
        {
          apiKey: "amap_key_1",
          apiBaseUrl: "http://127.0.0.1:9999",
          fetchImpl: (async () => {
            throw new Error("fetch must not execute for loopback URL");
          }) as typeof fetch,
        },
      ),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("amap plugin: geocodeAmap, queryAmapRoute, fetchAmapSourceItems (daily vs alertOnly), and testAmapConnection", async () => {
  let drivingDurationSec = 1800; // 30 min
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/v3/geocode/geo") {
      const addr = url.searchParams.get("address") ?? "";
      if (addr.includes("天安门")) {
        return jsonResp({
          status: "1",
          geocodes: [
            {
              location: "116.397477,39.908692",
              formatted_address: "北京市东城区天安门",
              province: "北京市",
              city: [],
              district: "东城区",
              level: "兴趣点",
            },
          ],
        });
      }
      if (addr.includes("望京")) {
        return jsonResp({
          status: "1",
          geocodes: [
            {
              location: "116.480881,39.989410",
              formatted_address: "北京市朝阳区望京SOHO",
              province: "北京市",
              city: "北京市",
              district: "朝阳区",
            },
          ],
        });
      }
      return jsonResp({
        status: "1",
        geocodes: [
          {
            location: "116.321283,39.894910",
            formatted_address: "北京市丰台区北京西站",
            province: "北京市",
            city: "北京市",
            district: "丰台区",
          },
        ],
      });
    }
    if (url.pathname === "/v3/geocode/regeo") {
      return jsonResp({
        status: "1",
        regeocode: {
          formatted_address: "北京市东城区东华门街道天安门",
          addressComponent: { province: "北京市", city: [], district: "东城区" },
        },
      });
    }
    if (url.pathname === "/v3/direction/driving") {
      return jsonResp({
        status: "1",
        route: {
          paths: [
            {
              duration: String(drivingDurationSec),
              distance: "21300",
              strategy: "躲避拥堵",
              tolls: "0",
              traffic_lights: "18",
              steps: [{ instruction: "沿北四环西行" }],
            },
          ],
        },
      });
    }
    if (url.pathname === "/v3/direction/transit/integrated") {
      assert.equal(url.searchParams.get("city"), "北京市");
      return jsonResp({
        status: "1",
        route: {
          distance: "19800",
          transits: [
            {
              duration: "3300",
              distance: "19800",
              walking_distance: "500",
              cost: "6",
              segments: [
                {
                  bus: {
                    buslines: [
                      {
                        name: "地铁14号线",
                        departure_stop: { name: "望京" },
                        arrival_stop: { name: "北京南站" },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      });
    }
    return jsonResp({ status: "1", pois: [] });
  }) as typeof fetch;

  const opts = { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: new Date(2026, 11, 1, 8, 30, 0) };

  const fwd = await geocodeAmap("天安门", { city: "北京" }, { ...opts, apiKey: "k1" });
  assert.equal(fwd.kind, "geo");
  assert.equal(fwd.location, "116.397477,39.908692");
  assert.equal(fwd.city, "北京市", "empty city array falls back to province");

  const rev = await geocodeAmap("116.397477,39.908692", {}, { ...opts, apiKey: "k1" });
  assert.equal(rev.kind, "regeo");
  assert.match(rev.formattedAddress, /天安门/);

  // Transit inherits geocoded city automatically when not specified
  const transitRoute = await queryAmapRoute(
    { origin: "望京SOHO", destination: "北京西站", mode: "transit" },
    { ...opts, apiKey: "k1" },
  );
  assert.equal(transitRoute.mode, "transit");
  assert.equal(transitRoute.durationMinutes, 55);
  assert.equal(transitRoute.transitCost, 6);

  // Missing origin/destination rejected
  await assert.rejects(
    () => fetchAmapSourceItems({ config: { origin: "望京SOHO" } }, { apiKey: "k1" }, opts),
    (err: unknown) => err instanceof PluginHttpError && /起点/.test(err.message),
  );

  // alertOnly=true and below threshold (30 < 45) -> stays silent
  const silent = await fetchAmapSourceItems(
    { config: { origin: "望京SOHO", destination: "北京西站", mode: "driving", maxMinutes: 45, alertOnly: true } },
    { apiKey: "k1" },
    opts,
  );
  assert.equal(silent.length, 0);

  // alertOnly=false -> emits daily report
  const daily = await fetchAmapSourceItems(
    { config: { origin: "望京SOHO", destination: "北京西站", mode: "driving", maxMinutes: 45, alertOnly: false } },
    { apiKey: "k1" },
    opts,
  );
  assert.equal(daily.length, 1);
  assert.match(daily[0].externalId, /^amap:commute:[0-9a-f]{12}:2026-12-01:daily$/);
  assert.match(daily[0].title, /^\[通勤播报\] 望京SOHO → 北京西站/);
  assert.match(daily[0].url, /^https:\/\/uri\.amap\.com\/navigation\?.*mode=car$/);

  // Above threshold (55 >= 45) with alertOnly=true -> emits alert
  drivingDurationSec = 3300;
  const alerted = await fetchAmapSourceItems(
    { config: { origin: "望京SOHO", destination: "北京西站", mode: "driving", maxMinutes: 45, alertOnly: true } },
    { apiKey: "k1" },
    opts,
  );
  assert.equal(alerted.length, 1);
  assert.match(alerted[0].externalId, /^amap:commute:[0-9a-f]{12}:2026-12-01:alert$/);
  assert.match(alerted[0].title, /^\[通勤预警\]/);
  assert.match(alerted[0].abstract ?? "", /已超阈值/);

  const { store, dir } = tempStore();
  const prevEnvKey = process.env.AMAP_API_KEY;
  delete process.env.AMAP_API_KEY;
  try {
    const noKey = await testAmapConnection({ config: {}, store }, opts);
    assert.equal(noKey.ok, false);
    assert.match(noKey.message, /API Key/);

    const okConn = await testAmapConnection({ config: { apiKey: "k1" }, store }, opts);
    assert.equal(okConn.ok, true);
    assert.match(okConn.message, /天安门/);
    assert.equal((okConn.detail as Record<string, unknown>)?.location, "116.397477,39.908692");
  } finally {
    if (prevEnvKey !== undefined) process.env.AMAP_API_KEY = prevEnvKey;
    cleanup(store, dir);
  }
});

test("amap plugin: secret masking, hot-toggle disable gating, and all 3 tool execute paths", async () => {
  const { store, dir } = tempStore();
  const origFetch = globalThis.fetch;
  try {
    const plugins = new PluginService(store, [amapPlugin]);
    assert.equal(plugins.view("amap")?.enabled, false);
    assert.deepEqual(plugins.availableToolNames(), []);

    const blocked = await plugins.executeTool(
      "amap_route",
      { store, pluginId: "amap", config: {} },
      { origin: "116.48,39.99", destination: "116.32,39.89" },
    );
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用/);

    const secretKey = "amap_super_secret_web_key_xyz";
    plugins.update("amap", {
      enabled: true,
      config: {
        apiKey: secretKey,
        defaultCity: "北京",
        apiBaseUrl: "https://93.184.216.34",
      },
    });

    const view = plugins.view("amap");
    assert.ok(view);
    const keyField = view.fields.find((f) => f.key === "apiKey");
    assert.equal(keyField?.hasValue, true);
    assert.equal(keyField?.value, undefined);
    assert.equal(JSON.stringify(view).includes(secretKey), false);
    assert.deepEqual(plugins.availableToolNames(), ["amap_route", "amap_search_poi", "amap_geocode"]);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === "/v3/direction/driving") {
        return jsonResp({
          status: "1",
          route: {
            paths: [
              {
                duration: "1500",
                distance: "12400",
                strategy: "速度最快",
                tolls: "5",
                steps: [{ instruction: "沿机场高速行驶" }],
              },
            ],
          },
        });
      }
      if (url.pathname === "/v3/place/text") {
        if (url.searchParams.get("keywords") === "nothing_found") {
          return jsonResp({ status: "1", pois: [] });
        }
        return jsonResp({
          status: "1",
          pois: [
            {
              id: "P1",
              name: "首都国际机场T3",
              type: "交通设施服务;机场",
              address: "机场高速",
              location: "116.6145,40.0566",
              tel: "010-96158",
              cityname: "北京市",
              adname: "顺义区",
            },
          ],
        });
      }
      if (url.pathname === "/v3/geocode/geo") {
        return jsonResp({
          status: "1",
          geocodes: [
            {
              location: "116.397477,39.908692",
              formatted_address: "北京市东城区天安门",
              province: "北京市",
              city: "北京市",
              district: "东城区",
            },
          ],
        });
      }
      if (url.pathname === "/v3/geocode/regeo") {
        return jsonResp({
          status: "1",
          regeocode: {
            formatted_address: "北京市东城区天安门广场",
            addressComponent: { province: "北京市", city: [], district: "东城区" },
          },
        });
      }
      return jsonResp({ status: "0", info: "UNKNOWN", infocode: "20000" });
    }) as typeof fetch;

    const rRoute = await plugins.executeTool(
      "amap_route",
      { store, pluginId: "amap", config: {} },
      { origin: "116.480881,39.989410", destination: "116.6145,40.0566", mode: "driving" },
    );
    assert.equal(rRoute.isError, false);
    assert.match(rRoute.content[0].text, /25 分钟/);
    assert.match(rRoute.content[0].text, /12\.4 km/);
    assert.match(rRoute.content[0].text, /沿机场高速行驶/);

    const rPoi = await plugins.executeTool(
      "amap_search_poi",
      { store, pluginId: "amap", config: {} },
      { keywords: "机场", limit: 5 },
    );
    assert.equal(rPoi.isError, false);
    assert.match(rPoi.content[0].text, /首都国际机场T3/);
    assert.match(rPoi.content[0].text, /010-96158/);

    const rPoiEmpty = await plugins.executeTool(
      "amap_search_poi",
      { store, pluginId: "amap", config: {} },
      { keywords: "nothing_found" },
    );
    assert.equal(rPoiEmpty.isError, false);
    assert.match(rPoiEmpty.content[0].text, /未找到/);

    const rGeo = await plugins.executeTool(
      "amap_geocode",
      { store, pluginId: "amap", config: {} },
      { input: "天安门" },
    );
    assert.equal(rGeo.isError, false);
    assert.match(rGeo.content[0].text, /地理编码结果/);
    assert.match(rGeo.content[0].text, /116\.397477,39\.908692/);

    const rRegeo = await plugins.executeTool(
      "amap_geocode",
      { store, pluginId: "amap", config: {} },
      { input: "116.397477,39.908692" },
    );
    assert.equal(rRegeo.isError, false);
    assert.match(rRegeo.content[0].text, /逆地理编码结果/);
    assert.match(rRegeo.content[0].text, /天安门广场/);

    const rBad = await plugins.executeTool("amap_route", { store, pluginId: "amap", config: {} }, { origin: "" });
    assert.equal(rBad.isError, true);

    plugins.update("amap", { enabled: false });
    assert.deepEqual(plugins.availableToolNames(), []);
    const blockedAfter = await plugins.executeTool(
      "amap_geocode",
      { store, pluginId: "amap", config: {} },
      { input: "天安门" },
    );
    assert.equal(blockedAfter.isError, true);
    assert.match(blockedAfter.content[0].text, /停用/);
  } finally {
    globalThis.fetch = origFetch;
    cleanup(store, dir);
  }
});
