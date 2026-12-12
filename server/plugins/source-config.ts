import { assertPublicUrlSyntax } from "../net.js";
import type { PluginField } from "./types.js";

/**
 * Normalise an array or line/comma separated string form value into trimmed,
 * de-duplicated, non-empty strings. Shared with the RSS plugin so a config read
 * from the database and a config submitted through a form agree.
 */
export function normalizeStringList(value: unknown, limit = 50): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/\r?\n|,/) : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const text = item.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
    if (out.length >= Math.max(1, limit)) break;
  }
  return out;
}

/**
 * Entries that look like URLs are validated with the same SSRF rules as a
 * single `url` field, so a mirror list cannot point a poll at loopback/LAN.
 */
function validateListUrls(
  label: string,
  entries: readonly string[],
): { ok: true } | { ok: false; code: string; error: string } {
  for (const entry of entries) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(entry) && !entry.startsWith("//")) continue;
    try {
      assertPublicUrlSyntax(entry);
    } catch (error) {
      return {
        ok: false,
        code: "bad_url",
        error: `「${label}」${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
  return { ok: true };
}

/**
 * Validate and normalize a plugin source configuration payload against its
 * declared `sourceFields`. Preserves decimal numeric thresholds (e.g. FX rate
 * `7.15` or sleep hours `6.5`) while clamping to `[min, max]`, coerces string
 * booleans (`"false"` / `"0"` -> `false`), validates `http(s)` URLs and select
 * options, and rejects missing required fields.
 */
export function buildPluginSourceConfig(
  fields: ReadonlyArray<
    Pick<PluginField, "key" | "label" | "type" | "required" | "default" | "min" | "max" | "options">
  >,
  body: Record<string, unknown>,
): { ok: true; config: Record<string, unknown> } | { ok: false; code: string; error: string } {
  const config: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = body[field.key];
    if (field.type === "number") {
      if (raw !== undefined && raw !== null && raw !== "") {
        if (typeof raw === "boolean" || typeof raw === "object") {
          return { ok: false, code: "bad_field", error: `${field.label} 必须是数字` };
        }
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          return { ok: false, code: "bad_field", error: `${field.label} 必须是数字` };
        }
        const clamped = Math.min(
          field.max ?? Number.MAX_SAFE_INTEGER,
          Math.max(field.min ?? Number.MIN_SAFE_INTEGER, num),
        );
        config[field.key] = clamped;
      } else if (field.default !== undefined) {
        config[field.key] = field.default;
      } else if (field.required) {
        return { ok: false, code: "missing_field", error: `需要填写「${field.label}」` };
      }
      continue;
    }
    if (field.type === "boolean") {
      if (raw !== undefined) {
        if (typeof raw === "string") {
          const norm = raw.trim().toLowerCase();
          config[field.key] = !(norm === "false" || norm === "0" || norm === "no" || norm === "");
        } else {
          config[field.key] = Boolean(raw);
        }
      } else if (field.default !== undefined) {
        config[field.key] = field.default;
      }
      continue;
    }
    if (field.type === "string-list") {
      const list = normalizeStringList(raw ?? field.default);
      if (field.required && !list.length) {
        return { ok: false, code: "missing_field", error: `需要填写「${field.label}」` };
      }
      if (list.length) {
        const valid = validateListUrls(field.label, list);
        if (!valid.ok) return { ok: false, code: valid.code, error: valid.error };
        config[field.key] = list;
      }
      continue;
    }
    const text =
      typeof raw === "string"
        ? raw.trim()
        : raw === undefined || raw === null
          ? ""
          : String(raw).trim();
    const resolved = text || (typeof field.default === "string" ? field.default : "");
    if (field.required && !resolved) {
      return { ok: false, code: "missing_field", error: `需要填写「${field.label}」` };
    }
    if (resolved && field.type === "url") {
      if (!/^https?:\/\//i.test(resolved)) {
        return { ok: false, code: "bad_url", error: `「${field.label}」必须是 http(s) 链接` };
      }
      try {
        assertPublicUrlSyntax(resolved);
      } catch (error) {
        return {
          ok: false,
          code: "bad_url",
          error: `「${field.label}」${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    if (resolved && field.type === "select" && field.options?.length) {
      const allowed = field.options.map((opt) => opt.value);
      if (!allowed.includes(resolved)) {
        return { ok: false, code: "bad_field", error: `「${field.label}」可选值：${allowed.join(" / ")}` };
      }
    }
    if (resolved) config[field.key] = resolved;
  }
  // Defensive: a caller (template, chat tool, older plugin manifest) may pass
  // RSS fallback mirrors without a declared form field; never silently drop
  // them, but validate them like any other URL.
  if (!fields.some((field) => field.key === "mirrors")) {
    const mirrors = normalizeStringList(body.mirrors, 8);
    if (mirrors.length) {
      const valid = validateListUrls("备用 Feed 地址", mirrors);
      if (!valid.ok) return { ok: false, code: valid.code, error: valid.error };
      config.mirrors = mirrors;
    }
  }
  return { ok: true, config };
}
