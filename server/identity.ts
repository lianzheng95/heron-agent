/**
 * Identity resolution.
 *
 * Heron has three layers of "who": the local account (the Heron-bound name), the
 * owner profile that may carry per-app identities, and the app itself (Feishu
 * showing 张三 while Heron calls the same person 老王).
 *
 * The rule the product follows: inside a specific app, that app's name wins; with
 * no app-level name, the Heron name is used; with no Heron name, the local
 * username is the last resort. One function answers it so prompts, inbox labels
 * and Settings cannot drift apart.
 */
import type { AccountRecord, IdentityBinding, OwnerProfile } from "./types.js";

export const APP_LABELS: Record<IdentityBinding["kind"], string> = {
  feishu: "飞书",
  email: "邮箱",
  wecom: "企业微信",
  slack: "Slack",
};

/**
 * Bring an old `owner.feishuOpenId` forward and drop duplicates.
 *
 * Old configs stored a single open_id; new ones store bindings with a name and a
 * verification flag. Running this on read means no migration step and no
 * half-migrated state on disk.
 */
const VALID_BINDING_KINDS = new Set<IdentityBinding["kind"]>(["feishu", "email", "wecom", "slack"]);

export function normalizeOwner(owner: OwnerProfile | undefined): OwnerProfile {
  if (!owner) return {};
  const seen = new Set<string>();
  const bindings: IdentityBinding[] = [];
  for (const raw of Array.isArray(owner.bindings) ? owner.bindings : []) {
    if (!raw || typeof raw !== "object") continue;
    if (!VALID_BINDING_KINDS.has(raw.kind) || typeof raw.id !== "string" || !raw.id.trim()) continue;
    const id = raw.id.trim();
    const key = `${raw.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    bindings.push({
      kind: raw.kind,
      id,
      ...(typeof raw.displayName === "string" && raw.displayName.trim() ? { displayName: raw.displayName.trim() } : {}),
      verified: Boolean(raw.verified),
      method: raw.method === "code" ? "code" : "claim",
      at: typeof raw.at === "string" && raw.at.trim() ? raw.at : new Date(0).toISOString(),
    });
  }
  if (owner.feishuOpenId && !bindings.some((binding) => binding.kind === "feishu")) {
    bindings.push({
      kind: "feishu",
      id: owner.feishuOpenId,
      verified: false,
      method: "claim",
      at: new Date(0).toISOString(),
    });
  }
  const next: OwnerProfile = { ...owner, bindings };
  delete next.feishuOpenId;
  return next;
}

export function bindingOf(owner: OwnerProfile | undefined, kind: IdentityBinding["kind"]): IdentityBinding | undefined {
  return owner?.bindings?.find((binding) => binding.kind === kind);
}

/**
 * People answer "怎么称呼你" with a sentence: "你好，我叫小明。"
 *
 * The name is used in prompts and in the voice of every result, so reduce it to
 * the name itself instead of storing the whole greeting.
 */
export function cleanOwnerName(raw: string): string {
  let name = raw.trim().replace(/\s+/g, " ");
  name = name.replace(/^(你好|您好|hi|hello|hey)[，,、:：\s]*/i, "");
  name = name.replace(/^(我叫|我是|叫我|名字叫|名字是|称呼我)[\s]*/i, "");
  name = name.replace(/[。！!？?~～.]+$/g, "");
  name = name.replace(/^[「『"'“]+|[」』"'”]+$/g, "");
  return name.trim().slice(0, 40);
}

/**
 * The name to use in a given context.
 *
 * `context` is the app the sentence happens in ("feishu"), not the sender: the
 * Feishu name is only right inside Feishu, which is exactly the rule.
 */
export function displayNameFor(
  account: AccountRecord | undefined,
  owner: OwnerProfile | undefined,
  context?: IdentityBinding["kind"],
): string {
  const appName = context ? bindingOf(owner, context)?.displayName?.trim() : undefined;
  return appName || owner?.name?.trim() || account?.username?.trim() || "你";
}

/** How the agent should address its owner, with the app name spelled out when it differs. */
export function ownerPromptLine(
  account: AccountRecord | undefined,
  owner: OwnerProfile | undefined,
): string {
  const base = displayNameFor(account, owner);
  const feishu = bindingOf(owner, "feishu")?.displayName?.trim();
  const aliases = owner?.aliases?.filter(Boolean) ?? [];
  return [
    `你服务的人是「${base}」，这台机器上只有他一个主人，所有结果都是给他看的。`,
    feishu && feishu !== base ? `他在飞书里显示为「${feishu}」，群里提到这个名字时说的也是他。` : "",
    aliases.length ? `他也被叫做：${aliases.join("、")}。` : "",
    owner?.timezone ? `他的时区是 ${owner.timezone}。` : "",
  ]
    .filter(Boolean)
    .join("");
}
