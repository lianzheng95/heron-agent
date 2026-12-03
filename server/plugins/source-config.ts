import { assertPublicUrlSyntax } from "../net.js";
import type { PluginField } from "./types.js";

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
  return { ok: true, config };
}
