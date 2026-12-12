import { useCallback, useEffect, useRef, useState } from "react";
import { backupBeforeUpdate, checkForUpdates, getUpdatePreflight, getUpdateSnapshot } from "./api";
import { Markdown } from "./Markdown";
import type { UpdateSnapshot } from "./types";

function desktopUpdates(): DesktopUpdates | undefined {
  return typeof window === "undefined" ? undefined : window.heronDesktop?.updates;
}

function formatTime(value?: string): string {
  if (!value) return "尚未检查";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

type Busy = "" | "check" | "download" | "prepare" | "install";

interface Downloaded {
  version: string;
  path: string;
  bytes?: number;
  sha256?: string;
}

interface Confirm {
  running: number;
  queued: number;
  users: number;
  /** Backup failed: the user may still choose to install. */
  backupFailed?: string;
}

export function UpdateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [snapshot, setSnapshot] = useState<UpdateSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Busy>("");
  const [progress, setProgress] = useState<DesktopUpdateProgress | null>(null);
  const [downloaded, setDownloaded] = useState<Downloaded | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [backupNote, setBackupNote] = useState("");
  const busyRef = useRef<Busy>("");
  busyRef.current = busy;

  const load = useCallback(async () => {
    try {
      setError("");
      const next = await getUpdateSnapshot();
      setSnapshot(next);
      // A verified installer from earlier in this session is reused, never
      // re-downloaded — but only if it is still the build the feed publishes.
      const info = await desktopUpdates()?.info().catch(() => null);
      if (
        info?.downloaded &&
        next.latest &&
        info.downloaded.version === next.latest.version &&
        (!next.latest.sha256 || info.downloaded.sha256 === next.latest.sha256)
      ) {
        setDownloaded({ version: info.downloaded.version, path: info.downloaded.path, sha256: info.downloaded.sha256 });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取更新状态失败");
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setDownloaded(null);
    setConfirm(null);
    setBackupNote("");
    setProgress(null);
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const unsubscribe = desktopUpdates()?.onProgress((next) => setProgress(next));
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busyRef.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      unsubscribe?.();
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const release = snapshot?.latest;
  const hasUpdate = Boolean(snapshot?.available && release);
  const desktop = desktopUpdates();

  const check = async () => {
    setBusy("check");
    setError("");
    try {
      const next = await checkForUpdates();
      setSnapshot(next);
      if (
        downloaded &&
        (next.latest?.version !== downloaded.version ||
          (next.latest?.sha256 && downloaded.sha256 && next.latest.sha256 !== downloaded.sha256))
      ) {
        setDownloaded(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "检查更新失败");
    } finally {
      setBusy("");
    }
  };

  const openRelease = async () => {
    if (!release) return;
    if (desktop) {
      await desktop.openRelease(release.releaseUrl).catch(() => window.open(release.releaseUrl, "_blank", "noopener"));
    } else {
      window.open(release.releaseUrl, "_blank", "noopener");
    }
  };

  const download = async () => {
    if (!release) return;
    if (!release.downloadUrl) {
      setError("这个版本没有适合本机系统的安装包，请打开发布页手动下载。");
      return;
    }
    if (!desktop) {
      window.open(release.downloadUrl, "_blank", "noopener");
      return;
    }
    setBusy("download");
    setError("");
    setProgress({ received: 0, total: release.assetSize ?? 0 });
    try {
      const result = await desktop.download({ version: release.version });
      setDownloaded({ version: result.version, path: result.path, bytes: result.bytes, sha256: result.sha256 });
    } catch (err) {
      const message = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "下载安装包失败";
      setError(message);
    } finally {
      setBusy("");
      setProgress(null);
    }
  };

  const cancelDownload = () => {
    void desktop?.cancel();
  };

  /** Step 1: tell the user what installing interrupts, before anything happens. */
  const askInstall = async () => {
    setBusy("prepare");
    setError("");
    try {
      const preflight = await getUpdatePreflight();
      setConfirm({ running: preflight.running, queued: preflight.queued, users: preflight.users });
    } catch {
      setConfirm({ running: 0, queued: 0, users: 0 });
    } finally {
      setBusy("");
    }
  };

  /** Step 2: back up every profile, then hand over to the installer. */
  const backupAndInstall = async (skipBackup = false) => {
    if (!desktop || !downloaded) return;
    setBusy("install");
    setError("");
    try {
      if (!skipBackup) {
        const result = await backupBeforeUpdate();
        if (result.failures.length > 0) {
          setConfirm((current) => ({
            ...(current ?? { running: 0, queued: 0, users: 0 }),
            backupFailed: result.failures.map((item) => `${item.username}：${item.error}`).join("；"),
          }));
          setBusy("");
          return;
        }
        setBackupNote(`已为 ${result.backups.length} 个本地用户备份数据库，正在启动安装程序…`);
      }
      await desktop.install();
    } catch (err) {
      const message = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "启动安装程序失败";
      setError(message);
      setBusy("");
    }
  };

  const percent =
    progress && progress.total > 0 ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : undefined;

  const latestLabel = release
    ? `v${release.version}`
    : snapshot?.noRelease
      ? "暂无发布"
      : snapshot?.checkedAt
        ? "已是最新"
        : "待检查";

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}
    >
      <div className="modal update-modal" role="dialog" aria-modal="true" aria-label="检查更新">
        <header className="modal-head">
          <div>
            <span className="modal-kicker">RELEASE CHANNEL</span>
            <h2>版本更新</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭" disabled={busy === "install"}>
            ✕
          </button>
        </header>

        <div className="update-body">
          <div className="update-version-row">
            <div>
              <span className="update-label">当前版本</span>
              <strong>v{snapshot?.currentVersion ?? "…"}</strong>
            </div>
            <div>
              <span className="update-label">最新版本</span>
              <strong>{latestLabel}</strong>
            </div>
            <div>
              <span className="update-label">每日检查</span>
              <strong>{snapshot?.dailyAt ?? "09:00"}</strong>
            </div>
          </div>

          <p className="update-meta">
            上次检查：{formatTime(snapshot?.checkedAt)}
            {snapshot?.nextCheckAt ? ` · 下次：${formatTime(snapshot.nextCheckAt)}` : ""}
          </p>

          {snapshot?.error ? <div className="banner error">更新检查失败：{snapshot.error}</div> : null}
          {error ? <div className="banner error">{error}</div> : null}
          {backupNote ? <div className="banner info">{backupNote}</div> : null}

          {hasUpdate && release ? (
            <section className="update-release">
              <header>
                <div>
                  <h3>{release.name || `Heron ${release.version}`}</h3>
                  <span>
                    {release.publishedAt ? new Date(release.publishedAt).toLocaleDateString() : "新版本"}
                    {release.assetSize ? ` · 安装包 ${formatBytes(release.assetSize)}` : ""}
                    {release.mandatory ? " · 重要更新，建议尽快安装" : ""}
                  </span>
                </div>
                <button type="button" className="text-btn" onClick={() => void openRelease()}>
                  查看发布页 ↗
                </button>
              </header>
              {snapshot?.requiresManualInstall ? (
                <div className="banner warn">
                  这个版本要求先安装 v{release.minSupportedVersion} 或更新的版本。请从发布页下载完整安装包。
                </div>
              ) : null}
              <div className="update-notes">
                <Markdown text={release.notes} />
              </div>
              <p className="update-safety">
                更新只替换程序文件，不会删除 workspace 中的对话、任务、文档与记忆。安装前会自动备份数据库；正在运行的任务会暂停，
                新版本启动后从断点继续。
              </p>

              {busy === "download" ? (
                <div className="update-progress" role="status" aria-live="polite">
                  <div className="update-progress-bar">
                    <span style={{ width: percent === undefined ? "35%" : `${percent}%` }} className={percent === undefined ? "is-indeterminate" : ""} />
                  </div>
                  <div className="update-progress-meta">
                    <span>
                      {progress ? formatBytes(progress.received) : "0 B"}
                      {progress && progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ""}
                      {percent !== undefined ? ` · ${percent}%` : ""}
                    </span>
                    <button type="button" className="text-btn" onClick={cancelDownload}>
                      取消下载
                    </button>
                  </div>
                </div>
              ) : null}

              {confirm && downloaded ? (
                <div className="update-confirm">
                  <strong>确认安装 v{release.version}？</strong>
                  <ul>
                    <li>Heron 会退出并启动安装程序，安装完成后在最后一页勾选「运行 Heron」即可回来。</li>
                    <li>安装前会自动备份 {confirm.users || "所有"} 个本地用户的数据库。</li>
                    {confirm.running > 0 ? (
                      <li className="is-warn">
                        当前有 {confirm.running} 个任务正在运行：它们会暂停，新版本启动后从断点继续，不会丢失进度。
                      </li>
                    ) : null}
                    {confirm.queued > 0 ? <li>{confirm.queued} 个排队中的任务会在新版本里继续执行。</li> : null}
                  </ul>
                  {confirm.backupFailed ? (
                    <div className="banner warn">备份失败：{confirm.backupFailed}。可以取消后排查，或不备份直接安装。</div>
                  ) : null}
                  <div className="update-actions">
                    <button type="button" className="ghost-btn" disabled={busy !== ""} onClick={() => setConfirm(null)}>
                      取消
                    </button>
                    {confirm.backupFailed ? (
                      <button type="button" className="ghost-btn" disabled={busy !== ""} onClick={() => void backupAndInstall(true)}>
                        不备份，直接安装
                      </button>
                    ) : null}
                    <button type="button" className="primary-btn" disabled={busy !== ""} onClick={() => void backupAndInstall()}>
                      {busy === "install" ? "正在备份并启动安装…" : "备份并安装"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="update-actions">
                  {snapshot?.requiresManualInstall || !release.downloadUrl ? (
                    <button type="button" className="primary-btn" onClick={() => void openRelease()}>
                      打开发布页下载
                    </button>
                  ) : downloaded ? (
                    <button type="button" className="primary-btn" disabled={busy !== ""} onClick={() => void askInstall()}>
                      {busy === "prepare" ? "准备中…" : `安装 v${release.version}`}
                    </button>
                  ) : busy === "download" ? null : (
                    <button type="button" className="primary-btn" disabled={busy !== ""} onClick={() => void download()}>
                      {desktop ? `下载 v${release.version}` : `在浏览器中下载 v${release.version}`}
                    </button>
                  )}
                </div>
              )}

              {downloaded ? (
                <p className="update-downloaded">
                  安装包已下载并通过 SHA-256 校验
                  {downloaded.bytes ? ` · ${formatBytes(downloaded.bytes)}` : ""}
                  {downloaded.sha256 ? ` · ${downloaded.sha256.slice(0, 16)}…` : ""} · {downloaded.path}
                </p>
              ) : null}
            </section>
          ) : (
            <section className="update-empty">
              <strong>
                {snapshot?.noRelease
                  ? "还没有发布过正式版本"
                  : snapshot?.checkedAt
                    ? "当前已是最新版本"
                    : "还没有检查过更新"}
              </strong>
              <p>每次打开 Heron 都会自动检查一次，之后每天 {snapshot?.dailyAt ?? "09:00"} 再检查一次。也可以立即手动检查。</p>
            </section>
          )}
        </div>

        <footer className="modal-foot update-foot">
          <span className="update-channel" title={snapshot?.feedUrl}>
            更新源：{snapshot?.feedUrl ?? "—"}
          </span>
          <div className="modal-actions">
            <button type="button" className="ghost-btn" onClick={onClose} disabled={busy === "install"}>
              关闭
            </button>
            <button type="button" className="primary-btn" disabled={busy !== ""} onClick={() => void check()}>
              {busy === "check" ? "检查中…" : "立即检查"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
