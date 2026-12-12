import type express from "express";
import type { Store } from "../store.js";
import type { Runtime } from "../runtime.js";
import type { OwnerProfile } from "../types.js";
import { cleanOwnerName } from "../identity.js";
import { parseProfileEntries, readProfile, writeProfile } from "../memory.js";
import { syncProfileDiffToMemoryRsi } from "../memory-rsi.js";

export interface FeishuOwnerRouteDeps {
  store: Store;
  runtime: Runtime;
  fail: (res: express.Response, status: number, code: string, error: string) => void;
  publicSettings: () => Record<string, unknown>;
}

/** Register Feishu channel control, Owner profile/bindings, and portable Identity Card routes. */
export function registerFeishuOwnerRoutes(
  app: express.Router,
  { store, runtime, fail, publicSettings }: FeishuOwnerRouteDeps,
): void {
  // ------------------------------------------------------------------ feishu

  app.get("/api/feishu/status", (_req, res) => {
    res.json({ ok: true, status: runtime.feishu.status() });
  });

  app.post("/api/feishu/config", (req, res) => {
    const body = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (typeof body.appId === "string") patch.appId = body.appId.trim();
    if (typeof body.appSecret === "string" && body.appSecret.trim()) patch.appSecret = body.appSecret.trim();
    if (typeof body.defaultChatId === "string") patch.defaultChatId = body.defaultChatId.trim();
    if (typeof body.watchEnabled === "boolean") patch.watchEnabled = body.watchEnabled;
    if (typeof body.includeSelf === "boolean") patch.includeSelf = body.includeSelf;
    if (body.pollMs !== undefined && body.pollMs !== null && String(body.pollMs).trim() !== "") {
      const pollMs = Number(body.pollMs);
      if (Number.isFinite(pollMs)) patch.pollMs = Math.max(5_000, Math.min(600_000, Math.round(pollMs)));
    }
    if (body.mode === "auto" || body.mode === "ws" || body.mode === "poll") patch.mode = body.mode;
    if (Array.isArray(body.watchChats)) {
      patch.watchChats = body.watchChats.filter((item: unknown) => typeof item === "string");
    }
    if (!Object.keys(patch).length) {
      fail(res, 400, "bad_request", "没有可保存的字段");
      return;
    }
    try {
      runtime.applyFeishuConfig(patch);
      res.json({ ok: true, status: runtime.feishu.status() });
    } catch (error) {
      fail(res, 400, "feishu_config_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/feishu/test", async (_req, res) => {
    const result = await runtime.feishu.test();
    res.json({ ...result, ok: result.ok, status: runtime.feishu.status() });
  });

  app.post("/api/feishu/diagnose", async (_req, res) => {
    res.json({ ok: true, diagnosis: await runtime.feishu.diagnose() });
  });

  app.get("/api/feishu/chats", async (_req, res) => {
    if (!runtime.feishu.status().configured) {
      res.json({ ok: true, configured: false, chats: [] });
      return;
    }
    try {
      const chats = await runtime.feishu.listChats();
      res.json({ ok: true, configured: true, chats });
    } catch (error) {
      fail(res, 400, "feishu_chats_failed", error instanceof Error ? error.message : String(error));
    }
  });

  /** Pull the watcher forward instead of waiting for its next interval. */
  app.post("/api/feishu/poll", async (_req, res) => {
    try {
      const result = await runtime.feishu.pollOnce();
      res.json({ ok: true, ...result, status: runtime.feishu.status() });
    } catch (error) {
      fail(res, 400, "feishu_poll_failed", error instanceof Error ? error.message : String(error));
    }
  });

  app.post("/api/feishu/send", async (req, res) => {
    const text = String(req.body?.text ?? "").trim();
    const chatId = typeof req.body?.chatId === "string" ? req.body.chatId.trim() : undefined;
    const replyTo = typeof req.body?.replyToMessageId === "string" ? req.body.replyToMessageId.trim() : "";
    if (!text) {
      fail(res, 400, "bad_request", "需要 text");
      return;
    }
    try {
      if (replyTo) {
        const result = await runtime.feishu.replyToMessage(replyTo, text);
        res.json({ ok: true, messageId: result.messageId, replyTo });
        return;
      }
      const result = await runtime.feishu.sendText(chatId, text);
      res.json({ ok: true, ...result });
    } catch (error) {
      fail(res, 400, "feishu_send_failed", error instanceof Error ? error.message : String(error));
    }
  });

  // ------------------------------------------------------------------- owner

  app.get("/api/owner", (_req, res) => {
    res.json({ ok: true, owner: store.owner, account: store.account, settings: publicSettings() });
  });

  app.post("/api/owner", (req, res) => {
    const body = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (typeof body.name === "string") patch.name = cleanOwnerName(body.name);
    if (typeof body.timezone === "string") patch.timezone = body.timezone.trim().slice(0, 60);
    if (Array.isArray(body.aliases)) {
      patch.aliases = body.aliases
        .filter((item: unknown) => typeof item === "string")
        .map((item: string) => item.trim())
        .filter(Boolean)
        .slice(0, 5);
    }
    if (typeof body.feishuOpenId === "string") {
      const openId = body.feishuOpenId.trim();
      if (openId && !/^ou_[A-Za-z0-9]+$/.test(openId)) {
        fail(res, 400, "bad_request", "飞书 open_id 形如 ou_xxx，可以用设置页的「认领最近发言人」自动填入");
        return;
      }
      if (openId) {
        // A claim, not a proof: verified stays false until the code round-trip.
        const displayName = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 40) : undefined;
        store.bindIdentity({
          kind: "feishu",
          id: openId,
          ...(displayName ? { displayName } : {}),
          verified: false,
          method: "claim",
          at: new Date().toISOString(),
        });
      } else {
        store.unbindIdentity("feishu");
      }
    }
    const owner = store.setOwner(patch);
    res.json({ ok: true, owner, account: store.account, settings: publicSettings() });
  });

  app.delete("/api/owner/binding", (req, res) => {
    const kind = String(req.query.kind ?? "") as "feishu" | "email" | "wecom" | "slack";
    if (!["feishu", "email", "wecom", "slack"].includes(kind)) {
      fail(res, 400, "bad_request", "kind 必须是 feishu / email / wecom / slack");
      return;
    }
    const id = typeof req.query.id === "string" ? req.query.id : undefined;
    const owner = store.unbindIdentity(kind, id);
    res.json({ ok: true, owner, settings: publicSettings() });
  });

  /**
   * Start a Feishu identity verification.
   *
   * The code is displayed here and must be sent back from the Feishu account being
   * claimed; the inbound watcher completes the binding (see feishu-service).
   */
  app.post("/api/owner/verify", (_req, res) => {
    const pending = runtime.feishu.startVerification();
    res.json({ ok: true, pending, status: runtime.feishu.status() });
  });

  app.get("/api/owner/verify", (_req, res) => {
    res.json({ ok: true, pending: runtime.feishu.pendingVerification() ?? null, owner: store.owner });
  });

  app.delete("/api/owner/verify", (_req, res) => {
    runtime.feishu.cancelVerification();
    res.json({ ok: true });
  });

  // ----------------------------------------------------------- identity card

  /**
   * Identity card: what makes this owner *this owner*, portable to another machine.
   *
   * Deliberately excludes API keys and app secrets — those belong to the machine,
   * not the person.
   */
  app.get("/api/identity/export", (_req, res) => {
    res.json({
      ok: true,
      card: {
        version: 1,
        exportedAt: new Date().toISOString(),
        account: { userId: store.account.userId, username: store.account.username },
        owner: store.owner,
        profile: readProfile(store),
      },
    });
  });

  app.post("/api/identity/import", (req, res) => {
    const card = req.body?.card ?? req.body;
    if (!card || typeof card !== "object" || Number(card.version) !== 1) {
      fail(res, 400, "bad_request", "不是有效的身份卡（需要 version: 1）");
      return;
    }
    const shouldImportProfile =
      req.body?.includeProfile === true && typeof card.profile === "string" && Boolean(card.profile.trim());
    if (shouldImportProfile) {
      // Validate and write profile before mutating owner so an invalid card never half-applies.
      const before = parseProfileEntries(readProfile(store));
      try {
        writeProfile(store, card.profile);
      } catch (error) {
        fail(res, 400, "invalid_profile", error instanceof Error ? error.message : String(error));
        return;
      }
      const after = parseProfileEntries(readProfile(store));
      try {
        // Reconcile full diff so removed facts from the previous USER.md are archived instead of lingering as active ghosts.
        syncProfileDiffToMemoryRsi(store, before, after);
      } catch {
        // Memory RSI seeding is best-effort.
      }
    }
    const ownerPatch = typeof card.owner === "object" && card.owner ? (card.owner as Record<string, unknown>) : {};
    const owner = store.setOwner({
      ...(typeof ownerPatch.name === "string" ? { name: cleanOwnerName(ownerPatch.name) } : {}),
      ...(typeof ownerPatch.timezone === "string" ? { timezone: ownerPatch.timezone.trim().slice(0, 60) } : {}),
      ...(Array.isArray(ownerPatch.aliases)
        ? {
            aliases: ownerPatch.aliases
              .filter((item: unknown) => typeof item === "string")
              .map((item: string) => item.trim())
              .filter(Boolean)
              .slice(0, 5),
          }
        : {}),
      ...(Array.isArray(ownerPatch.bindings) ? { bindings: ownerPatch.bindings as OwnerProfile["bindings"] } : {}),
      onboardedAt: new Date().toISOString(),
    });
    res.json({ ok: true, owner, account: store.account, settings: publicSettings() });
  });
}
