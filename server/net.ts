import { lookup } from "node:dns/promises";
import net from "node:net";
import { USER_AGENT } from "./version.js";

const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 512 * 1024;

function unwrapIp(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
}

/** Expand a compressed IPv6 address into 8 numeric 16-bit groups, or undefined if invalid. */
function expandIpv6(ip: string): number[] | undefined {
  const clean = ip.toLowerCase().split("%")[0] ?? "";
  if (!clean.includes(":")) return undefined;
  const halves = clean.split("::");
  if (halves.length > 2) return undefined;

  const parsePart = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.includes(".")) {
        // Dotted-quad IPv4 tail only allowed at the end.
        if (index !== tokens.length - 1 || !net.isIPv4(token)) return undefined;
        const octets = token.split(".").map(Number);
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return undefined;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return undefined;
  if (halves.length === 1) return left.length === 8 ? left : undefined;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return undefined;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/** Reject loopback, link-local, private, CGNAT, multicast and metadata ranges. */
export function isPrivateIp(rawIp: string): boolean {
  const ip = unwrapIp(rawIp);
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
  const groups = expandIpv6(ip);
  if (!groups) return false;
  const isZeroPrefix = groups.slice(0, 6).every((g) => g === 0);
  // :: (unspecified) and ::1 (loopback)
  if (isZeroPrefix && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
  // ::ffff:0:0/96 (IPv4-mapped IPv6, both dotted and hex forms like ::ffff:7f00:1 or ::ffff:a9fe:a9fe)
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const ipv4 = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
    return isPrivateIp(ipv4);
  }
  const first = groups[0];
  // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xffc0) === 0xfec0) return true;
  if ((first & 0xff00) === 0xff00) return true;
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "metadata.google.internal" || host.endsWith(".internal")) return true;
  if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home") || host.endsWith(".corp")) return true;
  return false;
}

/**
 * RFC 2544 benchmark block (`198.18.0.0/15`), used by Clash / Mihomo / Surge TUN
 * mode as virtual Fake-IP DNS responses for public domains.
 */
function isBenchmarkFakeIp(rawIp: string): boolean {
  const ip = unwrapIp(rawIp);
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 198 && (b === 18 || b === 19);
  }
  const groups = expandIpv6(ip);
  if (!groups) return false;
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const a = groups[6] >> 8;
    const b = groups[6] & 0xff;
    return a === 198 && (b === 18 || b === 19);
  }
  return false;
}

/** True only for multi-label public domain names (never IP literals or internal/special suffixes). */
function isRegistrablePublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || net.isIP(unwrapIp(host)) || isBlockedHostname(host)) return false;
  const labels = host.split(".");
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1] ?? "";
  if (["arpa", "test", "invalid", "onion", "localhost", "local", "internal"].includes(tld)) return false;
  return /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(tld);
}

export class SafeFetchError extends Error {}

/**
 * Synchronous URL safety check: validates http/https protocol, rejects blocked
 * internal hostnames (localhost, *.internal) and literal private/loopback/metadata IPs.
 * Does not perform DNS lookup — safe for synchronous config/import validation.
 */
export function assertPublicUrlSyntax(raw: string): URL {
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

  const literalHost = unwrapIp(url.hostname);
  if (net.isIP(literalHost) && isPrivateIp(literalHost)) {
    throw new SafeFetchError("拒绝访问本地/私网地址");
  }
  return url;
}

/**
 * Validate a URL for outbound fetches. Checks the protocol, the literal host
 * and the resolved addresses, so a DNS name pointing at 127.0.0.1 or a cloud
 * metadata endpoint is rejected as well. When Clash/Surge TUN Fake-IP DNS is
 * active on the host machine, `198.18.0.0/15` is permitted solely for valid
 * multi-label public domain names while literal `198.18.x.x` and all loopback,
 * RFC1918 LAN, CGNAT, and `169.254/16` metadata ranges remain strictly blocked.
 */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const url = assertPublicUrlSyntax(raw);
  const literalHost = unwrapIp(url.hostname);
  if (net.isIP(literalHost)) return url;

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw new SafeFetchError(`域名解析失败：${url.hostname}`);
  }
  if (!addresses.length) throw new SafeFetchError(`域名解析失败：${url.hostname}`);
  const allowTunFakeIp = isRegistrablePublicHostname(url.hostname);
  if (addresses.some((entry) => isPrivateIp(entry.address) && !(allowTunFakeIp && isBenchmarkFakeIp(entry.address)))) {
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
        "user-agent": `${USER_AGENT} (+local personal agent)`,
        accept: "text/html,application/xhtml+xml,application/xml,text/plain;q=0.9,*/*;q=0.5",
      },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel?.().catch(() => undefined);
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
      headers: { "content-type": "application/json", "user-agent": USER_AGENT },
      body: JSON.stringify(body),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel?.().catch(() => undefined);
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
