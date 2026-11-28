export interface ProviderInfo {
  id: "deepseek" | "anthropic";
  label: string;
  env: string;
  models: string[];
}

export const PROVIDERS: ProviderInfo[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    env: "DEEPSEEK_API_KEY",
    models: ["deepseek-flash"],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    env: "ANTHROPIC_API_KEY",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  },
];

export function getProvider(id: string | undefined): ProviderInfo {
  return PROVIDERS.find((provider) => provider.id === id) ?? PROVIDERS[0];
}

export function providerEnvVar(id: string): string {
  return getProvider(id).env;
}

export function providerModels(id: string): string[] {
  return getProvider(id).models;
}

export function defaultProvider(): string {
  if (process.env.PI_PROVIDER) return getProvider(process.env.PI_PROVIDER).id;
  return process.env.DEEPSEEK_API_KEY ? "deepseek" : "anthropic";
}

export function defaultModel(providerId: string): string {
  const models = providerModels(providerId);
  return process.env.PI_MODEL && models.includes(process.env.PI_MODEL) ? process.env.PI_MODEL : models[0];
}

export function setProviderEnv(providerId: string, key: string): void {
  process.env[providerEnvVar(providerId)] = key;
}

export function hasProviderEnv(providerId: string): boolean {
  const provider = getProvider(providerId);
  if (provider.id === "anthropic") {
    return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_OAUTH_TOKEN);
  }
  return Boolean(process.env[provider.env]);
}
