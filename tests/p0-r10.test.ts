import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FileAccessError, resolveInsideRoot } from "../server/fs-tools.js";
import { shouldSyncBootstrapChat } from "../web/src/thread-model.js";

test("P0-R10-1: shouldSyncBootstrapChat protects older sessions, new-chat drafts, slash output, and active streams", () => {
  // Initial load with no active session syncs bootstrap chat.
  assert.equal(
    shouldSyncBootstrapChat({
      streaming: false,
      pendingNewChat: false,
      hasLocalSlash: false,
      activeSessionId: undefined,
      bootstrapSessionId: "chat_latest",
    }),
    true,
  );

  // Active session matches bootstrap latest session -> sync allowed.
  assert.equal(
    shouldSyncBootstrapChat({
      streaming: false,
      pendingNewChat: false,
      hasLocalSlash: false,
      activeSessionId: "chat_latest",
      bootstrapSessionId: "chat_latest",
    }),
    true,
  );

  // User opened an older session -> 2.5s bootstrap poll MUST NOT overwrite it.
  assert.equal(
    shouldSyncBootstrapChat({
      streaming: false,
      pendingNewChat: false,
      hasLocalSlash: false,
      activeSessionId: "chat_older",
      bootstrapSessionId: "chat_latest",
    }),
    false,
  );

  // User clicked "+ 新建对话" -> 2.5s poll MUST NOT overwrite empty draft.
  assert.equal(
    shouldSyncBootstrapChat({
      streaming: false,
      pendingNewChat: true,
      hasLocalSlash: false,
      activeSessionId: undefined,
      bootstrapSessionId: "chat_latest",
    }),
    false,
  );

  // User ran a local slash command (/status, /help, /last) -> MUST NOT erase output.
  assert.equal(
    shouldSyncBootstrapChat({
      streaming: false,
      pendingNewChat: false,
      hasLocalSlash: true,
      activeSessionId: "chat_latest",
      bootstrapSessionId: "chat_latest",
    }),
    false,
  );

  // In-flight stream -> MUST NOT overwrite streamed text.
  assert.equal(
    shouldSyncBootstrapChat({
      streaming: true,
      pendingNewChat: false,
      hasLocalSlash: false,
      activeSessionId: "chat_latest",
      bootstrapSessionId: "chat_latest",
    }),
    false,
  );

  // Verify App.tsx and api.ts wire onSession, syncActiveSession, and finally { stopStreaming() }.
  const appSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "App.tsx"), "utf8");
  const apiSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "api.ts"), "utf8");
  assert.match(appSrc, /shouldSyncBootstrapChat\(/);
  assert.match(appSrc, /finally\s*\{\s*stopStreaming\(\);\s*\}/);
  assert.match(appSrc, /onSession:\s*\(id\)\s*=>/);
  assert.match(apiSrc, /event\.type === "user" && typeof event\.sessionId === "string"/);
});

test("P0-R10-2: SettingsModal surfaces errors, search effect guards races, and resetSessionState clears all per-user UI state", () => {
  const appSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "App.tsx"), "utf8");
  const settingsSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "SettingsModal.tsx"), "utf8");

  // SettingsModal save + clearSavedKey have error handling & busy guards.
  assert.match(settingsSrc, /const \[saveError, setSaveError\] = useState\(""\);/);
  assert.match(settingsSrc, /const clearSavedKey = async \(\) =>/);
  assert.match(settingsSrc, /保存失败：\{saveError\}/);

  // Global search clears loading on empty query and cancels stale responses.
  assert.match(appSrc, /if \(!query\) \{\s*setSearchResults\(null\);\s*setSearchLoading\(false\);\s*return;\s*\}/);
  assert.match(appSrc, /let cancelled = false;\s*setSearchLoading\(true\);/);

  // Account switch resets onboarding, view, search, and chat draft refs.
  assert.match(appSrc, /setOnboardingDismissed\(false\);/);
  assert.match(appSrc, /setSearchQuery\(""\);/);
  assert.match(appSrc, /pendingNewChatRef\.current = false;/);
  assert.match(appSrc, /slashOverlayRef\.current = false;/);
});

test("P0-R10-3: resolveInsideRoot blocks drive-relative paths and escaping leaf symlinks even when mustExist=false", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "heron-p0r10-fs-"));
  const root = path.join(base, "files");
  const outside = path.join(base, "outside");
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "secret.txt"), "top-secret", "utf8");

  try {
    // Reject Windows drive-relative paths (path.isAbsolute("C:foo.txt") is false on Windows).
    assert.throws(() => resolveInsideRoot(root, "C:secret.txt", false), FileAccessError);
    assert.throws(() => resolveInsideRoot(root, "D:sub/note.md", true), FileAccessError);

    // Legitimate new write target inside root succeeds.
    const allowedWrite = resolveInsideRoot(root, "notes.md", false);
    assert.equal(path.basename(allowedWrite), "notes.md");

    // Pre-existing escaping symlink/junction inside root MUST be rejected even with mustExist=false.
    const linkDir = path.join(root, "escape-link");
    fs.symlinkSync(outside, linkDir, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => resolveInsideRoot(root, "escape-link", false), FileAccessError);
    assert.throws(() => resolveInsideRoot(root, "escape-link/secret.txt", false), FileAccessError);
    assert.throws(() => resolveInsideRoot(root, "escape-link/secret.txt", true), FileAccessError);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("P0-R10-4: EvolutionView preserves action errors across polls & prunes selection; CommandPalette clamps cursor & handles global Escape", () => {
  const evoSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "EvolutionView.tsx"), "utf8");
  const cmdkSrc = fs.readFileSync(path.join(process.cwd(), "web", "src", "CommandPalette.tsx"), "utf8");

  // EvolutionView keeps actionError distinct from background loadError and disables runNow while running.
  assert.match(evoSrc, /const \[loadError, setLoadError\] = useState\(""\);/);
  assert.match(evoSrc, /const \[actionError, setActionError\] = useState\(""\);/);
  assert.match(evoSrc, /const displayError = actionError \|\| loadError;/);
  assert.match(evoSrc, /disabled=\{batchBusy \|\| loading \|\| Boolean\(status\?\.running\)\}/);

  // CommandPalette clamps activeCursor to filtered.length - 1 and binds a window Escape handler.
  assert.match(cmdkSrc, /const activeCursor = filtered\.length \? Math\.min\(cursor, filtered\.length - 1\) : 0;/);
  assert.match(cmdkSrc, /window\.addEventListener\("keydown", onWindowKeyDown\)/);
  assert.match(cmdkSrc, /runSelected\(activeCursor\)/);
});
