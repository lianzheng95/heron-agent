import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store } from "../server/store.js";
import { PluginService } from "../server/plugins/service.js";
import { PluginHttpError } from "../server/plugins/http-kit.js";
import {
  fetchNpmPackage,
  fetchNpmPypiSourceItems,
  fetchPypiPackage,
  normalizeNpmPackagePayload,
  normalizeOsvVulns,
  normalizePypiPackagePayload,
  npmPypiPlugin,
  parseNpmPackageName,
  parsePackageList,
  parsePypiPackageName,
  queryOsvVulns,
  testNpmPypiConnection,
} from "../server/plugins/builtin/npm-pypi.js";

function tempStore(prefix = "heron-npm-pypi-"): { store: Store; dir: string } {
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

test("npm-pypi plugin: package name parsers and list validation", () => {
  assert.equal(parseNpmPackageName("typescript"), "typescript");
  assert.equal(parseNpmPackageName("@types/node"), "@types/node");
  assert.equal(parseNpmPackageName("@babel/core-7.1"), "@babel/core-7.1");
  assert.equal(parseNpmPackageName("../etc/passwd"), undefined);
  assert.equal(parseNpmPackageName("@scope/../evil"), undefined);
  assert.equal(parseNpmPackageName("bad pkg"), undefined);
  assert.equal(parseNpmPackageName("scope/missing-at"), undefined);
  assert.equal(parseNpmPackageName(".hidden"), undefined);
  assert.equal(parseNpmPackageName(""), undefined);

  assert.equal(parsePypiPackageName("fastapi"), "fastapi");
  assert.equal(parsePypiPackageName("pydantic_core-2.0"), "pydantic_core-2.0");
  assert.equal(parsePypiPackageName(".."), undefined);
  assert.equal(parsePypiPackageName("foo/../bar"), undefined);
  assert.equal(parsePypiPackageName("foo/bar"), undefined);
  assert.equal(parsePypiPackageName("bad pkg!"), undefined);

  // Deduplicates and caps at 10 packages
  const many = Array.from({ length: 15 }, (_, i) => `pkg-${i}`).join(", ");
  assert.equal(parsePackageList(many, "npm").length, 10);
  assert.deepEqual(parsePackageList("typescript, TypeScript, ../evil, @types/node", "npm"), [
    "typescript",
    "@types/node",
  ]);
});

test("npm-pypi plugin: payload normalization for npm, PyPI, and OSV vulnerabilities", () => {
  const npmLatest = normalizeNpmPackagePayload(
    {
      name: "typescript",
      version: "5.7.2",
      description: "TypeScript is a language for application scale JavaScript development",
      repository: { type: "git", url: "git+https://github.com/microsoft/TypeScript.git" },
      license: { type: "Apache-2.0" },
      date: "2026-11-20T12:00:00Z",
    },
    "typescript",
  );
  assert.equal(npmLatest.version, "5.7.2");
  assert.equal(npmLatest.homepage, "https://github.com/microsoft/TypeScript");
  assert.equal(npmLatest.license, "Apache-2.0");
  assert.equal(npmLatest.publishedAt, "2026-11-20T12:00:00.000Z");

  // Full packument fallback
  const npmFull = normalizeNpmPackagePayload(
    {
      name: "@types/node",
      "dist-tags": { latest: "22.10.0" },
      versions: {
        "22.10.0": {
          name: "@types/node",
          version: "22.10.0",
          description: "TypeScript definitions for node",
          homepage: "javascript:alert(1)",
          license: "MIT",
        },
      },
      time: { "22.10.0": "2026-11-25T08:00:00Z" },
    },
    "@types/node",
  );
  assert.equal(npmFull.version, "22.10.0");
  assert.equal(npmFull.homepage, "https://www.npmjs.com/package/@types/node");
  assert.equal(npmFull.publishedAt, "2026-11-25T08:00:00.000Z");

  const pypi = normalizePypiPackagePayload(
    {
      info: {
        name: "fastapi",
        version: "0.115.5",
        summary: "FastAPI framework",
        home_page: "",
        project_urls: { Homepage: "https://fastapi.tiangolo.com/" },
        license: "MIT",
      },
      urls: [
        { upload_time_iso_8601: "2026-11-10T01:00:00Z" },
        { upload_time_iso_8601: "2026-11-10T02:30:00Z" },
      ],
    },
    "fastapi",
  );
  assert.equal(pypi.version, "0.115.5");
  assert.equal(pypi.homepage, "https://fastapi.tiangolo.com/");
  assert.equal(pypi.publishedAt, "2026-11-10T02:30:00.000Z");

  const vulns = normalizeOsvVulns({
    vulns: [
      {
        id: "GHSA-1111-2222-3333",
        aliases: ["CVE-2026-99999"],
        summary: "Prototype pollution in parser",
        database_specific: { severity: "HIGH" },
        affected: [
          {
            ranges: [{ events: [{ introduced: "0" }, { fixed: "5.7.3" }, { fixed: "5.8.0" }] }],
          },
        ],
        references: [{ type: "ADVISORY", url: "https://github.com/advisories/GHSA-1111-2222-3333" }],
        published: "2026-11-28T00:00:00Z",
      },
      // Duplicate ID must be deduplicated
      {
        id: "GHSA-1111-2222-3333",
        summary: "Duplicate",
      },
    ],
  });
  assert.equal(vulns.length, 1);
  assert.deepEqual(vulns[0].aliases, ["CVE-2026-99999"]);
  assert.equal(vulns[0].severity, "HIGH");
  assert.deepEqual(vulns[0].fixedVersions, ["5.7.3", "5.8.0"]);
  assert.equal(vulns[0].url, "https://github.com/advisories/GHSA-1111-2222-3333");
});

test("npm-pypi plugin: 503/429 retry, 401/403/404/non-JSON handling, and SSRF loopback rejection", async () => {
  let attempts = 0;
  const meta = await fetchNpmPackage("typescript", {
    skipPublicUrlCheck: true,
    sleepImpl: async () => undefined,
    fetchImpl: (async () => {
      attempts += 1;
      if (attempts === 1) return new Response("unavailable", { status: 503 });
      if (attempts === 2) return new Response("rate limited", { status: 429, headers: { "retry-after": "1" } });
      return jsonResp({ name: "typescript", version: "5.8.0", description: "TS" });
    }) as typeof fetch,
  });
  assert.equal(attempts, 3);
  assert.equal(meta.version, "5.8.0");

  for (const status of [401, 403, 404] as const) {
    await assert.rejects(
      () =>
        fetchPypiPackage("fastapi", {
          skipPublicUrlCheck: true,
          fetchImpl: (async () => new Response("err", { status })) as typeof fetch,
        }),
      (err: unknown) => err instanceof PluginHttpError && err.status === status,
    );
  }

  await assert.rejects(
    () =>
      queryOsvVulns("npm", "typescript", "5.7.0", {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => new Response("<html>not json</html>", { status: 200 })) as typeof fetch,
      }),
    (err: unknown) => err instanceof PluginHttpError && /无法解析的 JSON/.test(err.message),
  );

  // SSRF loopback rejection
  await assert.rejects(
    () => fetchNpmPackage("typescript", { npmRegistryBase: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
  await assert.rejects(
    () => queryOsvVulns("PyPI", "fastapi", "0.115.0", { osvApiBase: "http://127.0.0.1:9999" }),
    /私网|内网|本地|回环|private|loopback/i,
  );
});

test("npm-pypi plugin: fetchNpmPypiSourceItems emits release and vulnerability items with expected dedupe keys", async () => {
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/@types/node/latest")) {
      return jsonResp({
        name: "@types/node",
        version: "22.10.1",
        description: "Node types",
        license: "MIT",
      });
    }
    if (url.includes("/pypi/fastapi/json")) {
      return jsonResp({
        info: { name: "fastapi", version: "0.115.5", summary: "FastAPI", license: "MIT" },
        urls: [{ upload_time_iso_8601: "2026-11-29T10:00:00Z" }],
      });
    }
    if (url.endsWith("/v1/query") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { package: { name: string; ecosystem: string }; version?: string };
      if (body.package.name === "fastapi") {
        return jsonResp({
          vulns: [
            {
              id: "PYSEC-2026-42",
              aliases: ["CVE-2026-4242"],
              summary: "Header parsing issue",
              database_specific: { severity: "MODERATE" },
              affected: [{ ranges: [{ events: [{ fixed: "0.115.6" }] }] }],
            },
          ],
        });
      }
      return jsonResp({});
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  // npm mode: release only (no vulns returned)
  const npmItems = await fetchNpmPypiSourceItems(
    { config: { ecosystem: "npm", packages: "@types/node", checkVulns: true, vulnsOnly: false } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(npmItems.length, 1);
  assert.equal(npmItems[0].externalId, "pkg:npm:@types/node@22.10.1");

  // pypi mode with vulns: emits release + vuln alert
  const pypiItems = await fetchNpmPypiSourceItems(
    { config: { ecosystem: "pypi", packages: "fastapi", checkVulns: true, vulnsOnly: false } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(pypiItems.length, 2);
  assert.equal(pypiItems[0].externalId, "pkg:pypi:fastapi@0.115.5");
  assert.equal(pypiItems[1].externalId, "pkg:vuln:pypi:fastapi:PYSEC-2026-42");
  assert.match(pypiItems[1].title, /漏洞预警/);

  // vulnsOnly: true omits release item and emits only vuln
  const vulnOnlyItems = await fetchNpmPypiSourceItems(
    { config: { ecosystem: "pypi", packages: "fastapi", checkVulns: true, vulnsOnly: true } },
    {},
    { fetchImpl: mockFetch, skipPublicUrlCheck: true },
  );
  assert.equal(vulnOnlyItems.length, 1);
  assert.equal(vulnOnlyItems[0].externalId, "pkg:vuln:pypi:fastapi:PYSEC-2026-42");

  // Invalid package list rejected
  await assert.rejects(
    () => fetchNpmPypiSourceItems({ config: { ecosystem: "npm", packages: "../bad" } }, {}, { skipPublicUrlCheck: true }),
    (err: unknown) => err instanceof PluginHttpError,
  );
});

test("npm-pypi plugin: testNpmPypiConnection, tool executions, PluginService view and hot-toggle disable gating", async () => {
  const { store, dir } = tempStore();
  const originalFetch = globalThis.fetch;
  try {
    const connOk = await testNpmPypiConnection(
      { config: {}, store },
      {
        skipPublicUrlCheck: true,
        fetchImpl: (async () => jsonResp({ name: "typescript", version: "5.7.3" })) as typeof fetch,
      },
    );
    assert.equal(connOk.ok, true);
    assert.match(connOk.message, /5\.7\.3/);

    const connFail = await testNpmPypiConnection(
      { config: {}, store },
      {
        skipPublicUrlCheck: true,
        sleepImpl: async () => undefined,
        fetchImpl: (async () => new Response("boom", { status: 404 })) as typeof fetch,
      },
    );
    assert.equal(connFail.ok, false);

    const plugins = new PluginService(store, [npmPypiPlugin]);
    const initialView = plugins.view("npm_pypi");
    assert.ok(initialView);
    assert.equal(initialView.enabled, true, "npm_pypi is defaultEnabled: true");
    assert.equal(initialView.fields.some((f) => f.secret), false);

    // Configure public IP bases to bypass DNS while keeping assertPublicUrl active, stubbing globalThis.fetch
    plugins.update("npm_pypi", {
      config: {
        npmRegistryBase: "https://93.184.216.34",
        pypiApiBase: "https://93.184.216.34",
        osvApiBase: "https://93.184.216.34",
      },
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/typescript/latest")) {
        return jsonResp({ name: "typescript", version: "5.7.3", description: "TS compiler", license: "Apache-2.0" });
      }
      if (url.endsWith("/v1/query")) {
        return jsonResp({
          vulns: [
            {
              id: "GHSA-test-0001",
              aliases: ["CVE-2026-1000"],
              summary: "Test advisory",
              database_specific: { severity: "HIGH" },
              affected: [{ ranges: [{ events: [{ fixed: "5.7.4" }] }] }],
            },
          ],
        });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const infoRes = await plugins.executeTool("package_info", plugins.toolContext("npm_pypi"), {
      ecosystem: "npm",
      name: "typescript",
      checkVulns: true,
    });
    assert.equal(infoRes.isError, false);
    assert.match(infoRes.content[0].text, /5\.7\.3/);
    assert.match(infoRes.content[0].text, /GHSA-test-0001/);

    const vulnRes = await plugins.executeTool("package_vulns", plugins.toolContext("npm_pypi"), {
      ecosystem: "npm",
      name: "typescript",
      version: "5.7.3",
    });
    assert.equal(vulnRes.isError, false);
    assert.match(vulnRes.content[0].text, /CVE-2026-1000/);

    const badArg = await plugins.executeTool("package_info", plugins.toolContext("npm_pypi"), {
      ecosystem: "npm",
      name: "../evil",
    });
    assert.equal(badArg.isError, true);

    // Hot-toggle disable gating
    plugins.update("npm_pypi", { enabled: false });
    assert.equal(plugins.isToolAvailable("package_info"), false);
    assert.equal(plugins.isToolAvailable("package_vulns"), false);
    const blocked = await plugins.executeTool("package_info", plugins.toolContext("npm_pypi"), { name: "typescript" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /停用|禁用/);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup(store, dir);
  }
});
