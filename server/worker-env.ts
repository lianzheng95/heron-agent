import type { CustomProviderConfig } from "./types.js";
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
function providerKeys(providerId: string, customProviders?: readonly CustomProviderConfig[]): string[] {
  const provider = getProvider(providerId, customProviders);
  const keys = [provider.env, "PI_MODEL", "PI_PROVIDER", "OLLAMA_BASE_URL"];
  if (provider.id === "anthropic") keys.push("ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_OAUTH_TOKEN");
  return keys;
}

export function workerEnv(
  providerId: string,
  base: NodeJS.ProcessEnv = process.env,
  overrideKey?: string,
  customProviders?: readonly CustomProviderConfig[],
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of [...BASE_KEYS, ...providerKeys(providerId, customProviders)]) {
    const value = base[key];
    if (value !== undefined) env[key] = value;
  }
  const provider = getProvider(providerId, customProviders);
  if (provider.id==="deepseek" && base.HERON_TEST_MODEL_QUEUE==="1") env.HERON_TEST_MODEL_QUEUE="1";
  if(provider.id==="deepseek" && base.HERON_TEST_CNY_LEDGER!==undefined){
    env.HERON_TEST_CNY_LEDGER=base.HERON_TEST_CNY_LEDGER;
    if(base.HERON_TEST_OUTPUT_LIMIT!==undefined)env.HERON_TEST_OUTPUT_LIMIT=base.HERON_TEST_OUTPUT_LIMIT;
    env.HERON_TEST_CNY_STAGE=(base.HERON_TEST_CNY_STAGE??"main")+"-worker";
  }
  if (overrideKey?.trim()) {
    if (provider.id === "anthropic") {
      delete env.ANTHROPIC_AUTH_TOKEN;
      delete env.ANTHROPIC_OAUTH_TOKEN;
    }
    env[provider.env] = overrideKey.trim();
  } else if (provider.keyless && !env[provider.env]) {
    env[provider.env] = "local-no-key";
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
