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
import { connectorById } from "../server/connectors.js";
import { executeTool } from "../server/gateway.js";
import { sourceLabel } from "../server/weekly.js";
import { defaultVolumePolicy } from "../server/volume.js";
import { parseMonitorConfig } from "../web/src/monitor-config.js";
import {
  FinanceFxApiError,
  evaluateMarketAlerts,
  fetchCryptoQuotes,
  fetchFinanceFxSourceItems,
  fetchFxRates,
  isValidIsoDate,
  marketRequestJson,
  normalizeCryptoAsset,
  normalizeCurrencyCode,
  parseCryptoList,
  parseCurrencyList,
  testFinanceFxConnection,
} from "../server/plugins/builtin/finance-fx.js";

function tempStore(prefix = "heron-fx-"): { store: Store; dir: string } {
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

test("finance_fx plugin: currency codes, crypto aliases, and ISO dates are parsed and validated strictly", () => {
  assert.equal(normalizeCurrencyCode("usd"), "USD");
  assert.equal(normalizeCurrencyCode("CNY"), "CNY");
  assert.equal(normalizeCurrencyCode("US"), undefined);
  assert.equal(normalizeCurrencyCode("US1"), undefined);

  assert.deepEqual(parseCurrencyList("USD, cny、EUR, cny, invalid", "USD"), ["CNY", "EUR"]);

  assert.deepEqual(normalizeCryptoAsset("BTC"), { id: "bitcoin", symbol: "BTC" });
  assert.deepEqual(normalizeCryptoAsset("eth"), { id: "ethereum", symbol: "ETH" });
  assert.deepEqual(normalizeCryptoAsset("wrapped-bitcoin"), { id: "wrapped-bitcoin", symbol: "WRAPPED-BITCOIN" });
  assert.equal(normalizeCryptoAsset("../etc"), undefined);
  assert.equal(normalizeCryptoAsset("a"), undefined);
  assert.deepEqual(parseCryptoList("BTC, bitcoin, SOL、bad!"), [
    { id: "bitcoin", symbol: "BTC" },
    { id: "solana", symbol: "SOL" },
  ]);

  assert.equal(isValidIsoDate("2026-12-01"), true);
  assert.equal(isValidIsoDate("2026-02-31"), false);
  assert.equal(isValidIsoDate("2026-13-01"), false);
});

test("finance_fx plugin: evaluateMarketAlerts triggers on above/below/24h volatility and stays silent within bounds", () => {
  assert.deepEqual(evaluateMarketAlerts("USD/CNY", 7.22, { aboveThreshold: 7.3, belowThreshold: 7.1 }), []);

  const high = evaluateMarketAlerts("USD/CNY", 7.35, { aboveThreshold: 7.3, belowThreshold: 7.1 });
  assert.equal(high.length, 1);
  assert.match(high[0], /突破上限/);

  const lowAndDrop = evaluateMarketAlerts("BTC/USD", 78_000, { belowThreshold: 80_000, change24hPct: 5 }, -6.42);
  assert.equal(lowAndDrop.length, 2);
  assert.match(lowAndDrop[0], /跌破下限/);
  assert.match(lowAndDrop[1], /下跌 6\.42%/);
});

test("finance_fx plugin: marketRequestJson retries 503/429, wraps 401/404/non-JSON, and blocks SSRF", async () => {
  let attempts = 0;
  let capturedKey = "";
  const ok = await marketRequestJson<{ ok: boolean }>("https://api.coingecko.com/api/v3/simple/price", {
    providerLabel: "CoinGecko 行情接口",
    headers: { "x-cg-demo-api-key": "cg_demo_123" },
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      capturedKey = (init?.headers as Record<string, string>)["x-cg-demo-api-key"] ?? "";
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limit", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ ok: true });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(ok.ok, true);
  assert.equal(capturedKey, "cg_demo_123");

  await assert.rejects(
    () =>
      marketRequestJson("https://api.frankfurter.dev/v1/latest", {
        providerLabel: "Frankfurter 汇率接口",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("not found", { status: 404 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof FinanceFxApiError && err.status === 404,
  );

  await assert.rejects(
    () =>
      marketRequestJson("https://api.coingecko.com/api/v3/simple/price", {
        providerLabel: "CoinGecko 行情接口",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("forbidden", { status: 403 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof FinanceFxApiError && err.status === 403 && /鉴权失败/.test(err.message),
  );

  await assert.rejects(
    () =>
      marketRequestJson("https://api.frankfurter.dev/v1/latest", {
        providerLabel: "Frankfurter 汇率接口",
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>error</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof FinanceFxApiError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF check must reject loopback/private addresses.
  await assert.rejects(
    () =>
      marketRequestJson("http://127.0.0.1:9999/v1/latest", {
        providerLabel: "Frankfurter 汇率接口",
      }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("finance_fx plugin: fetchFxRates, fetchCryptoQuotes, alertOnly silence vs alert dedupe keys, and testFinanceFxConnection", async () => {
  const fixedNow = new Date(2026, 11, 1, 12, 0, 0);
  const seenUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes("/simple/price")) {
      return jsonResp({
        bitcoin: { usd: 96_500, usd_24h_change: 6.25, last_updated_at: 1764561600 },
        ethereum: { usd: 3_420, usd_24h_change: -1.1, last_updated_at: 1764561600 },
      });
    }
    return jsonResp({
      amount: 1,
      base: "USD",
      date: "2026-12-01",
      rates: { CNY: 7.265, EUR: 0.942 },
    });
  }) as typeof fetch;

  // 1. Historical FX query
  const hist = await fetchFxRates(
    { base: "USD", symbols: "CNY,EUR", amount: 100, date: "2026-11-15" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(hist.rates.CNY, 7.265);
  assert.match(seenUrls[0], /\/2026-11-15\?base=USD&symbols=CNY%2CEUR$/);

  // 2. Crypto quotes with ticker aliases
  const quotes = await fetchCryptoQuotes(
    { coins: "BTC,ETH", vsCurrency: "USD" },
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0].symbol, "BTC");
  assert.equal(quotes[0].price, 96_500);
  assert.equal(quotes[0].change24hPct, 6.25);

  // 3. Fiat source in alertOnly mode stays silent when rate is within bounds
  const silentFx = await fetchFinanceFxSourceItems(
    { config: { market: "fx", base: "USD", quote: "CNY", aboveThreshold: 7.35, belowThreshold: 7.1, alertOnly: true } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.deepEqual(silentFx, []);

  // 4. Fiat source fires alert when rate crosses aboveThreshold
  const alertFx = await fetchFinanceFxSourceItems(
    { config: { market: "fx", base: "USD", quote: "CNY", aboveThreshold: 7.25, alertOnly: true } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(alertFx.length, 1);
  assert.match(alertFx[0].externalId, /^fx:fiat:USD:CNY:2026-12-01:alert:[0-9a-f]{8}$/);
  assert.match(alertFx[0].title, /^\[汇率预警\] USD\/CNY = 7\.265/);

  // 5. Crypto source fires alert on 24h volatility threshold
  const alertCrypto = await fetchFinanceFxSourceItems(
    { config: { market: "crypto", base: "BTC", quote: "USD", change24hPct: 5, alertOnly: true } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true, now: fixedNow },
  );
  assert.equal(alertCrypto.length, 1);
  assert.match(alertCrypto[0].externalId, /^fx:crypto:bitcoin:USD:2026-12-01:alert:[0-9a-f]{8}$/);
  assert.match(alertCrypto[0].title, /^\[行情预警\] BTC\/USD/);
  assert.match(alertCrypto[0].abstract ?? "", /上涨 6\.25%/);

  // 6. Same base/quote rejected cleanly
  await assert.rejects(
    () =>
      fetchFinanceFxSourceItems(
        { config: { market: "fx", base: "USD", quote: "USD" } },
        {},
        { fetchImpl: mockFetch, skipPublicUrlCheck: true },
      ),
    (err: unknown) => err instanceof FinanceFxApiError && /不能相同/.test(err.message),
  );

  // 7. Connection test
  const { store, dir } = tempStore();
  try {
    const conn = await testFinanceFxConnection(
      { config: { defaultBase: "USD" }, store },
      { fetchImpl: mockFetch, skipPublicUrlCheck: true },
    );
    assert.equal(conn.ok, true);
    assert.match(conn.message, /1 USD = 7\.265 CNY/);
  } finally {
    cleanup(store, dir);
  }
});

test("finance_fx plugin: registry, weekly bucket, immediate volume, secret masking, isolation, hot-toggle, and Monitor JSON parity", async () => {
  const { store, dir } = tempStore();
  try {
    assert.ok(BUILTIN_PLUGINS.some((plugin) => plugin.id === "finance_fx"));
    assert.equal(pluginForSourceType("finance_fx")?.id, "finance_fx");
    assert.equal(connectorById("finance_fx")?.auth, "none");
    assert.equal(sourceLabel("finance_fx", "美元人民币"), "汇率行情");

    const source = store.addSource({
      name: "USD/CNY 汇率提醒",
      type: "finance_fx",
      config: { market: "fx", base: "USD", quote: "CNY", belowThreshold: 7.15, alertOnly: true },
    });
    const policy = defaultVolumePolicy([source.id], store.listSources());
    assert.equal(policy.mode, "immediate", "price/FX alerts should deliver immediately");

    const plugins = new PluginService(store, BUILTIN_PLUGINS);
    plugins.update("finance_fx", { config: { coingeckoApiKey: "cg_secret_key", defaultBase: "EUR" } });

    const view = plugins.view("finance_fx");
    assert.ok(view);
    const keyField = view.fields.find((f) => f.key === "coingeckoApiKey");
    assert.equal(keyField?.hasValue, true);
    assert.equal(keyField?.value, undefined);

    // workerInstructionsFor isolation
    const fxPrompts = plugins.workerInstructionsFor("finance_fx", plugins.availableToolNames()).join("\n");
    assert.match(fxPrompts, /汇率与行情插件/);
    assert.doesNotMatch(fxPrompts, /Todoist 待办插件|V2EX 社区插件|天气预报插件/);
    const arxivPrompts = plugins.workerInstructionsFor("arxiv", plugins.availableToolNames()).join("\n");
    assert.doesNotMatch(arxivPrompts, /汇率与行情插件/);

    // Invalid tool inputs fail cleanly through gateway without network
    const badDate = await executeTool(store, { allowedTools: ["fx_rates"] }, "fx_rates", {
      base: "USD",
      date: "2026-02-31",
    });
    assert.equal(badDate.isError, true);
    assert.match(badDate.content[0].text, /YYYY-MM-DD/);

    const badCoin = await executeTool(store, { allowedTools: ["crypto_quote"] }, "crypto_quote", {
      coins: "../bad",
    });
    assert.equal(badCoin.isError, true);
    assert.match(badCoin.content[0].text, /加密资产/);

    // Monitor JSON editor accepts both fx_rates and crypto_quote
    const monitor = store.addMonitor({ name: "汇率预警", intent: "监控 USD/CNY 换汇窗口", sourceIds: [source.id] });
    const parsed = parseMonitorConfig(
      JSON.stringify({
        id: monitor.id,
        name: monitor.name,
        enabled: true,
        sourceIds: [source.id],
        intent: monitor.intent,
        createdAt: monitor.createdAt,
        volume: policy,
        tools: ["fx_rates", "crypto_quote"],
      }),
      monitor as any,
      [source as any],
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.config.tools, ["fx_rates", "crypto_quote"]);
    }

    // Hot-disable blocks fetch and both tools
    plugins.update("finance_fx", { enabled: false });
    assert.doesNotMatch(plugins.workerInstructionsFor("finance_fx", plugins.availableToolNames()).join("\n"), /汇率与行情插件/);
    await assert.rejects(() => plugins.fetchSource(source), /已停用|禁用/);

    const blockedFx = await executeTool(store, { allowedTools: ["fx_rates"] }, "fx_rates", {});
    assert.equal(blockedFx.isError, true);
    assert.match(blockedFx.content[0].text, /停用|禁用/);

    const blockedCrypto = await executeTool(store, { allowedTools: ["crypto_quote"] }, "crypto_quote", { coins: "BTC" });
    assert.equal(blockedCrypto.isError, true);
    assert.match(blockedCrypto.content[0].text, /停用|禁用/);
  } finally {
    cleanup(store, dir);
  }
});

test("finance_fx plugin: HTTP endpoints POST /api/plugins/finance_fx/sources and POST /api/sources validate and coerce fields", async () => {
  const { store, dir } = tempStore();
  const runtime = new Runtime(store, { autoBackup: false });
  const app = express();
  app.use(express.json());
  app.use(buildUserApp(store, runtime));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Plugin endpoint with boolean coercion & change24hPct clamping
    const res1 = await fetch(`${base}/api/plugins/finance_fx/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "BTC 行情监控",
        market: "crypto",
        base: "BTC",
        quote: "USD",
        aboveThreshold: 100000,
        change24hPct: 999,
        alertOnly: "false",
      }),
    });
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body1.ok, true);
    assert.equal(body1.source.type, "finance_fx");
    assert.equal(body1.source.config.market, "crypto");
    assert.equal(body1.source.config.change24hPct, 500, "change24hPct must clamp to max 500");
    assert.equal(body1.source.config.alertOnly, false);

    // 2. Generic /api/sources endpoint
    const res2 = await fetch(`${base}/api/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "finance_fx",
        name: "JPY 换汇提醒",
        market: "fx",
        base: "CNY",
        quote: "JPY",
        aboveThreshold: 21.5,
        alertOnly: true,
      }),
    });
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { ok: boolean; source: { type: string; config: Record<string, unknown> } };
    assert.equal(body2.ok, true);
    assert.equal(body2.source.type, "finance_fx");
    assert.equal(body2.source.config.base, "CNY");
    assert.equal(body2.source.config.alertOnly, true);

    // 3. Invalid market select value rejected with 400
    const resBad = await fetch(`${base}/api/plugins/finance_fx/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "无效市场",
        market: "futures",
        base: "USD",
        quote: "CNY",
      }),
    });
    assert.equal(resBad.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    cleanup(store, dir, runtime);
  }
});
