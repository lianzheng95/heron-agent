import { createProvider } from "@earendil-works/pi-ai";
import { stream, streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type { ApiKeyAuth, Model, MutableModels } from "@earendil-works/pi-ai";
import type { CustomProviderConfig } from "./types.js";
import { metered, testLedger } from "./test-spend.js";

export interface ProviderInfo {
  id: string;
  label: string;
  env: string;
  models: string[];
  baseUrl?: string;
  keyless?: boolean;
  allowCustomModel?: boolean;
  isCustom?: boolean;
}

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    env: "DEEPSEEK_API_KEY",
    baseUrl: "https://api.deepseek.com",
    // Only IDs the DeepSeek API actually serves. The old first entry
    // `deepseek-chat` never existed (every default turn 404'd); it is gone for
    // good and persisted copies are rewritten by Store.migrateLegacyModelIds().
    models: ["deepseek-flash", "deepseek-v4-pro"],
    allowCustomModel: true,
  },
  {
    id: "anthropic",
    label: "Anthropic (Claude)",
    env: "ANTHROPIC_API_KEY",
    models: ["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5", "claude-sonnet-4-5", "claude-sonnet-5-5"],
    allowCustomModel: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    env: "OPENAI_API_KEY",
    models: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.2", "gpt-4.1", "gpt-4.1-mini", "o3", "o4-mini", "gpt-4o"],
    allowCustomModel: true,
  },
  {
    id: "google",
    label: "Google Gemini",
    env: "GEMINI_API_KEY",
    models: ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-pro-preview"],
    allowCustomModel: true,
  },
  {
    id: "qwen",
    label: "通义千问 (阿里云 DashScope)",
    env: "DASHSCOPE_API_KEY",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen3-max", "qwen-max", "qwen-plus", "qwen3-coder-plus", "qwq-plus", "qwen-turbo"],
    allowCustomModel: true,
  },
  {
    id: "moonshot",
    label: "月之暗面 (Kimi / Moonshot)",
    env: "MOONSHOT_API_KEY",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-k2-0905-preview", "kimi-k2-thinking", "kimi-k2-turbo-preview", "moonshot-v1-128k"],
    allowCustomModel: true,
  },
  {
    id: "zhipu",
    label: "智谱清言 (GLM)",
    env: "ZHIPU_API_KEY",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4.7", "glm-4.5", "glm-4.5-air", "glm-z1-air", "glm-4-plus"],
    allowCustomModel: true,
  },
  {
    id: "doubao",
    label: "火山方舟（豆包 / Seedance）",
    env: "ARK_API_KEY",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    models: ["doubao-seed-1-6-250615", "doubao-seed-1-6-thinking-250615", "doubao-1-5-pro-32k-250115", "deepseek-r1-250528"],
    allowCustomModel: true,
  },
  {
    id: "minimax",
    label: "MiniMax",
    env: "MINIMAX_API_KEY",
    baseUrl: "https://api.minimaxi.com/v1",
    models: ["MiniMax-M2", "MiniMax-M1", "MiniMax-Text-01"],
    allowCustomModel: true,
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    env: "XAI_API_KEY",
    baseUrl: "https://api.x.ai/v1",
    models: ["grok-4", "grok-3", "grok-3-mini"],
    allowCustomModel: true,
  },
  {
    id: "siliconflow",
    label: "硅基流动 (SiliconFlow)",
    env: "SILICONFLOW_API_KEY",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["deepseek-ai/DeepSeek-V3", "deepseek-ai/DeepSeek-R1", "Qwen/Qwen3-235B-A22B", "Pro/deepseek-ai/DeepSeek-V3"],
    allowCustomModel: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter (聚合网关)",
    env: "OPENROUTER_API_KEY",
    baseUrl: "https://openrouter.ai/api/v1",
    models: [
      "anthropic/claude-sonnet-4-6",
      "openai/gpt-5.4",
      "google/gemini-2.5-pro",
      "deepseek/deepseek-r1",
      "deepseek/deepseek-chat-v3-0324",
    ],
    allowCustomModel: true,
  },
  {
    id: "ollama",
    label: "Ollama (本地免 Key)",
    env: "OLLAMA_API_KEY",
    baseUrl: DEFAULT_OLLAMA_BASE_URL,
    models: ["qwen3:14b", "qwen2.5:14b", "deepseek-r1:14b", "llama3.3:latest", "gemma3:12b"],
    keyless: true,
    allowCustomModel: true,
  },
];

export function customProviderEnvVar(id: string): string {
  const safe = id.replace(/[^a-zA-Z0-9_]/g, "_").toUpperCase();
  return `HERON_CUSTOM_KEY_${safe}`;
}

export function allProviders(customProviders?: readonly CustomProviderConfig[], ollamaBaseUrl?: string): ProviderInfo[] {
  const builtins = PROVIDERS.map((p) =>
    p.id === "ollama" && ollamaBaseUrl?.trim() ? { ...p, baseUrl: ollamaBaseUrl.trim() } : p,
  );
  const customs: ProviderInfo[] = (customProviders ?? []).map((cp) => ({
    id: cp.id,
    label: cp.label || cp.id,
    env: customProviderEnvVar(cp.id),
    baseUrl: cp.baseUrl,
    models: cp.models.length ? cp.models : ["gpt-4o-mini"],
    keyless: cp.requiresKey === false,
    allowCustomModel: true,
    isCustom: true,
  }));
  return [...builtins, ...customs];
}

export function getProvider(
  id: string | undefined,
  customProviders?: readonly CustomProviderConfig[],
  ollamaBaseUrl?: string,
): ProviderInfo {
  const list = allProviders(customProviders, ollamaBaseUrl);
  return list.find((provider) => provider.id === id) ?? list[0]!;
}

/** Like getProvider, but distinguishes "unknown provider" from the default fallback. */
export function findProvider(
  id: string | undefined,
  customProviders?: readonly CustomProviderConfig[],
  ollamaBaseUrl?: string,
): ProviderInfo | undefined {
  if (!id) return undefined;
  return allProviders(customProviders, ollamaBaseUrl).find((provider) => provider.id === id);
}

export function providerEnvVar(id: string, customProviders?: readonly CustomProviderConfig[]): string {
  return getProvider(id, customProviders).env;
}

export function providerModels(id: string, customProviders?: readonly CustomProviderConfig[]): string[] {
  return getProvider(id, customProviders).models;
}

export function defaultProvider(): string {
  if (process.env.PI_PROVIDER) return getProvider(process.env.PI_PROVIDER).id;
  if (process.env.DEEPSEEK_API_KEY) return "deepseek";
  if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) return "anthropic";
  if (process.env.OPENAI_API_KEY) return "openai";
  if (process.env.GEMINI_API_KEY) return "google";
  if (process.env.OPENROUTER_API_KEY) return "openrouter";
  return "deepseek";
}

export function defaultModel(providerId: string, customProviders?: readonly CustomProviderConfig[]): string {
  const models = providerModels(providerId, customProviders);
  return process.env.PI_MODEL && models.includes(process.env.PI_MODEL) ? process.env.PI_MODEL : (models[0] ?? "deepseek-flash");
}

export function setProviderEnv(providerId: string, key: string, customProviders?: readonly CustomProviderConfig[]): void {
  process.env[providerEnvVar(providerId, customProviders)] = key;
}

export function hasProviderEnv(providerId: string, customProviders?: readonly CustomProviderConfig[]): boolean {
  const provider = getProvider(providerId, customProviders);
  if (provider.keyless) return true;
  if (provider.id === "anthropic") {
    return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_OAUTH_TOKEN);
  }
  return Boolean(process.env[provider.env]);
}

function buildOpenAICompatModel(input: {
  id: string;
  name?: string;
  provider: string;
  baseUrl: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  costInput?: number;
  costOutput?: number;
  deepseekThinking?: boolean;
}): Model<"openai-completions"> {
  const reasoning = input.reasoning ?? /reasoner|r1|qwq|o1|o3|o4|thinking/i.test(input.id);
  return {
    type: "chat",
    id: input.id,
    name: input.name ?? input.id,
    api: "openai-completions",
    provider: input.provider,
    baseUrl: input.baseUrl,
    reasoning,
    input: ["text"],
    cost: {
      input: input.costInput ?? 0.27,
      output: input.costOutput ?? 1.1,
      cacheRead: 0.07,
      cacheWrite: 0,
    },
    contextWindow: input.contextWindow ?? 128_000,
    maxTokens: input.maxTokens ?? 16_384,
    compat: {
      supportsStore: false,
      maxTokensField: "max_tokens",
      ...(input.deepseekThinking
        ? {
            requiresReasoningContentOnAssistantMessages: true,
            thinkingFormat: "deepseek" as const,
          }
        : {}),
    },
  };
}

function buildApiKeyAuth(label: string, envVar: string, explicitKey?: string, keyless?: boolean): ApiKeyAuth {
  return {
    name: label,
    async resolve({ ctx, credential }) {
      const fromExplicit = explicitKey?.trim();
      const fromCred = credential?.key?.trim();
      const fromEnv = (await ctx.env(envVar))?.trim() || process.env[envVar]?.trim();
      const key = fromExplicit || fromCred || fromEnv || (keyless ? "local-no-key" : undefined);
      if (!key) return undefined;
      return {
        auth: { apiKey: key },
        source: fromExplicit ? "config" : fromEnv ? envVar : keyless ? "local" : "credential",
      };
    },
  };
}

/**
 * Overlay Heron's extended provider definitions onto a `MutableModels` catalog:
 * - Keeps the bundled pi-ai `deepseek` models and adds any id from Heron's own
 *   catalog this build is missing (never resurrects the removed `deepseek-chat`
 *   placeholder, and `deepseek-flash` is always resolvable);
 * - Registers keyless local `ollama` (`http://127.0.0.1:11434/v1`);
 * - Registers user-defined OpenAI-Compatible providers;
 * - Ensures a requested custom model ID on any OpenAI-compatible provider resolves cleanly.
 */
export function configureRuntimeModels(
  models: MutableModels,
  options?: {
    customProviders?: readonly CustomProviderConfig[];
    ollamaBaseUrl?: string;
    apiKeys?: Record<string, string | undefined>;
    ensureProviderId?: string;
    ensureModelId?: string;
  },
): MutableModels {
  const keys = options?.apiKeys ?? {};
  const existingDeepSeek = models.getModels("deepseek") as Model<"openai-completions">[];
  // pi-ai ships the real DeepSeek ids (deepseek-flash / deepseek-v4-pro); only
  // synthesize catalog entries it lacks so every Settings choice is callable.
  const deepseekDisplayNames: Record<string, string> = {
    "deepseek-flash": "DeepSeek Flash",
    "deepseek-v4-pro": "DeepSeek V4 Pro",
  };
  const extraDeepSeekModels = (PROVIDERS.find((provider) => provider.id === "deepseek")?.models ?? [])
    .filter((id) => !existingDeepSeek.some((model) => model.id === id))
    .map((id) =>
      buildOpenAICompatModel({
        id,
        name: deepseekDisplayNames[id] ?? id,
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com",
      }),
    );

  const deepseekAll = [...existingDeepSeek, ...extraDeepSeekModels];
  if (
    options?.ensureProviderId === "deepseek" &&
    options.ensureModelId &&
    !deepseekAll.some((m) => m.id === options.ensureModelId)
  ) {
    deepseekAll.push(
      buildOpenAICompatModel({
        id: options.ensureModelId,
        provider: "deepseek",
        baseUrl: "https://api.deepseek.com",
      }),
    );
  }
  const ledger=testLedger();
  const stage=process.env.HERON_TEST_CNY_STAGE ?? "main";
  models.setProvider(
    createProvider({
      id: "deepseek",
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      auth: { apiKey: buildApiKeyAuth("DeepSeek API key", "DEEPSEEK_API_KEY", keys.deepseek) },
      models: deepseekAll,
      api: ledger ? {stream:metered(stream,ledger,stage),streamSimple:metered(streamSimple,ledger,stage)} : { stream, streamSimple },
    }),
  );

  // Local Ollama provider (OpenAI-compatible /v1 endpoint)
  const ollamaUrl = (options?.ollamaBaseUrl || process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const normalizedOllamaV1 = ollamaUrl.endsWith("/v1") ? ollamaUrl : `${ollamaUrl}/v1`;
  const ollamaModelIds = new Set(PROVIDERS.find((p) => p.id === "ollama")?.models ?? []);
  if (options?.ensureProviderId === "ollama" && options.ensureModelId) {
    ollamaModelIds.add(options.ensureModelId);
  }
  models.setProvider(
    createProvider({
      id: "ollama",
      name: "Ollama",
      baseUrl: normalizedOllamaV1,
      auth: { apiKey: buildApiKeyAuth("Ollama local", "OLLAMA_API_KEY", keys.ollama, true) },
      models: [...ollamaModelIds].map((id) =>
        buildOpenAICompatModel({
          id,
          provider: "ollama",
          baseUrl: normalizedOllamaV1,
          costInput: 0,
          costOutput: 0,
        }),
      ),
      api: { stream, streamSimple },
    }),
  );

  // Built-in OpenAI-compatible cloud providers (Qwen, Moonshot/Kimi, Zhipu GLM, Doubao Ark, MiniMax, xAI, SiliconFlow, OpenRouter)
  const builtinCompatIds = new Set([
    "qwen",
    "moonshot",
    "zhipu",
    "doubao",
    "minimax",
    "xai",
    "siliconflow",
    "openrouter",
  ]);
  for (const p of PROVIDERS) {
    if (!builtinCompatIds.has(p.id) || !p.baseUrl) continue;
    const baseUrl = p.baseUrl.trim().replace(/\/+$/, "");
    const modelIds = new Set(p.models);
    if (options?.ensureProviderId === p.id && options.ensureModelId) {
      modelIds.add(options.ensureModelId);
    }
    models.setProvider(
      createProvider({
        id: p.id,
        name: p.label,
        baseUrl,
        auth: {
          apiKey: buildApiKeyAuth(`${p.label} API key`, p.env, keys[p.id], false),
        },
        models: [...modelIds].map((id) =>
          buildOpenAICompatModel({
            id,
            provider: p.id,
            baseUrl,
          }),
        ),
        api: { stream, streamSimple },
      }),
    );
  }

  // If user enters a custom/brand-new model ID for OpenAI / Anthropic / Google, synthesize a fallback definition
  if (
    options?.ensureProviderId &&
    options.ensureModelId &&
    ["openai", "anthropic", "google"].includes(options.ensureProviderId)
  ) {
    const existingList = models.getModels(options.ensureProviderId as any) as Model<any>[];
    if (existingList.length > 0 && !existingList.some((m) => m.id === options.ensureModelId)) {
      const template = existingList[0]!;
      const cloned: Model<any> = {
        ...template,
        id: options.ensureModelId,
        name: options.ensureModelId,
        reasoning: /reasoner|thinking|opus|o1|o3|o4|pro/i.test(options.ensureModelId) || template.reasoning,
      };
      const existingProvider = (models as any).getProvider?.(options.ensureProviderId);
      if (existingProvider) {
        models.setProvider({
          ...existingProvider,
          models: [...existingList, cloned],
        });
      }
    }
  }

  // User-defined OpenAI-compatible providers (SiliconFlow, vLLM, Moonshot, Qwen DashScope, OneAPI, etc.)
  for (const cp of options?.customProviders ?? []) {
    if (!cp.id || !cp.baseUrl) continue;
    const baseUrl = cp.baseUrl.trim().replace(/\/+$/, "");
    const modelIds = new Set(cp.models.length ? cp.models : ["gpt-4o-mini"]);
    if (options?.ensureProviderId === cp.id && options.ensureModelId) {
      modelIds.add(options.ensureModelId);
    }
    models.setProvider(
      createProvider({
        id: cp.id,
        name: cp.label || cp.id,
        baseUrl,
        auth: {
          apiKey: buildApiKeyAuth(
            `${cp.label || cp.id} API key`,
            customProviderEnvVar(cp.id),
            keys[cp.id],
            cp.requiresKey === false,
          ),
        },
        models: [...modelIds].map((id) =>
          buildOpenAICompatModel({
            id,
            provider: cp.id,
            baseUrl,
          }),
        ),
        api: { stream, streamSimple },
      }),
    );
  }

  return models;
}

/** Probe a local Ollama daemon (`GET /api/tags`) to list installed models. */
export async function discoverOllamaModels(rawBaseUrl?: string): Promise<{
  ok: boolean;
  baseUrl: string;
  models: string[];
  error?: string;
}> {
  const base = (rawBaseUrl || process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL)
    .trim()
    .replace(/\/v1\/?$/i, "")
    .replace(/\/+$/, "");
  const tagsUrl = `${base}/api/tags`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2_500);
  try {
    const response = await fetch(tagsUrl, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, baseUrl: `${base}/v1`, models: [], error: `Ollama HTTP ${response.status}` };
    }
    const data = (await response.json()) as { models?: Array<{ name?: string; model?: string }> };
    const found = (data.models ?? [])
      .map((entry) => (entry.name || entry.model || "").trim())
      .filter(Boolean);
    return { ok: true, baseUrl: `${base}/v1`, models: [...new Set(found)] };
  } catch (error) {
    return {
      ok: false,
      baseUrl: `${base}/v1`,
      models: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}
