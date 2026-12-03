import { getProvider } from "./providers.js";

/**
 * The worker is a child process, so by default it inherits the entire
 * environment — including unrelated secrets such as GITHUB_TOKEN or webhook
 * tokens. Only the model key the worker actually needs is forwarded, plus the
 * OS essentials required for Node to start and resolve DNS.
 */
const BASE_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "TZ",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
];

/** Provider-specific variables the Pi SDK may read for authentication. */
function providerKeys(providerId: string): string[] {
  const provider = getProvider(providerId);
  const keys = [provider.env, "PI_MODEL", "PI_PROVIDER"];
  if (provider.id === "anthropic") keys.push("ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN");
  return keys;
}

export function workerEnv(
  providerId: string,
  base: NodeJS.ProcessEnv = process.env,
  overrideKey?: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...BASE_KEYS, ...providerKeys(providerId)]) {
    const value = base[key];
    if (value !== undefined) env[key] = value;
  }
  if (overrideKey?.trim()) {
    const provider = getProvider(providerId);
    if (provider.id === "anthropic") {
      delete env.ANTHROPIC_AUTH_TOKEN;
      delete env.ANTHROPIC_OAUTH_TOKEN;
    }
    env[provider.env] = overrideKey.trim();
  }
  return env;
}

/** Keys that must never reach a task worker (used for documentation + tests). */
export const FORBIDDEN_WORKER_ENV = [
  "GITHUB_TOKEN",
  "ALWAYSON_ADMIN_TOKEN",
  "WEBHOOK_SECRET",
  "SLACK_SIGNING_SECRET",
  "FEISHU_ENCRYPT_KEY",
];
