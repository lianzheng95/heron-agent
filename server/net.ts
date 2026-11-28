import { lookup } from "node:dns/promises";
import net from "node:net";

const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 512 * 1024;

/** Reject loopback, link-local, private, CGNAT, multicast and metadata ranges. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const normalized = ip.toLowerCase();
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("fe80:") || normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  if (normalized.startsWith("::ffff:")) return isPrivateIp(normalized.slice(7));
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "metadata.google.internal" || host.endsWith(".internal")) return true;
  return false;
}

export class SafeFetchError extends Error {}

/**
 * Validate a URL for outbound fetches. Checks the protocol, the literal host
 * and the resolved addresses, so a DNS name pointing at 127.0.0.1 or a cloud
 * metadata endpoint is rejected as well.
 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError("URL 无法解析");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeFetchError("只允许 http/https URL");
  }
  if (isBlockedHostname(url.hostname)) throw new SafeFetchError("拒绝访问本地/内部地址");

  if (net.isIP(url.hostname)) {
    if (isPrivateIp(url.hostname)) throw new SafeFetchError("拒绝访问本地/私网地址");
    return url;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw new SafeFetchError(`域名解析失败：${url.hostname}`);
  }
  if (!addresses.length) throw new SafeFetchError(`域名解析失败：${url.hostname}`);
  if (addresses.some((entry) => isPrivateIp(entry.address))) {
    throw new SafeFetchError("拒绝访问本地/私网地址");
  }
  return url;
}

export async function safeFetchText(raw: string): Promise<{ text: string; finalUrl: string; status: number }> {  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        "user-agent": "AlwaysOn/0.0.3 (+local personal agent)",
        accept: "text/html,application/xhtml+xml,application/xml,text/plain;q=0.9,*/*;q=0.5",
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new SafeFetchError(`重定向缺少 Location（HTTP ${response.status}）`);
      url = await assertPublicUrl(new URL(location, url).toString());
      continue;
    }
    if (!response.ok) throw new SafeFetchError(`HTTP ${response.status}`);

    const reader = response.body?.getReader();
    if (!reader) return { text: "", finalUrl: url.toString(), status: response.status };
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        size += value.byteLength;
      }
    }
    await reader.cancel().catch(() => undefined);
    const text = new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
    return { text, finalUrl: url.toString(), status: response.status };
  }
  throw new SafeFetchError("重定向次数过多");
}

/**
 * POST JSON to a user-supplied URL (Slack / Feishu / DingTalk incoming webhooks).
 *
 * The same SSRF rules as `safeFetchText` apply, and redirects are followed
 * manually with every hop revalidated: a monitor's delivery URL is user data and
 * can be pointed at the local network by a prompt injection.
 */
export async function safePostJson(raw: string, body: unknown): Promise<void> {
  let url = await assertPublicUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "content-type": "application/json", "user-agent": "AlwaysOn/0.0.3" },
      body: JSON.stringify(body),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new SafeFetchError(`重定向缺少 Location（HTTP ${response.status}）`);
      url = await assertPublicUrl(new URL(location, url).toString());
      continue;
    }
    if (!response.ok) throw new SafeFetchError(`webhook HTTP ${response.status}`);
    return;
  }
  throw new SafeFetchError("重定向次数过多");
}

const HTML_ENTITIES: Record<string, string> = {  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

export function stripHtml(input: string): string {
  let out = input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  for (const [entity, char] of Object.entries(HTML_ENTITIES)) out = out.replaceAll(entity, char);
  return out.replace(/\s+/g, " ").trim();
}
