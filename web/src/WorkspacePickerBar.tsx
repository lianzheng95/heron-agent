import { useEffect, useRef, useState } from "react";
import { getWorkspaces, validateWorkspace } from "./api";
import { folderBasename } from "./shared/format";
import type { DirectoryBrowseResult } from "./types";

export interface WorkspacePickerBarProps {
  value: string;
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  inheritedLabel?: string;
  compact?: boolean;
  onChange: (nextPath: string) => Promise<void> | void;
}

export function WorkspacePickerBar({
  value,
  defaultWorkspace,
  recentWorkspaces = [],
  inheritedLabel,
  compact = false,
  onChange,
}: WorkspacePickerBarProps) {
  const effectivePath = value || defaultWorkspace || "";
  const isDefault = Boolean(defaultWorkspace && effectivePath === defaultWorkspace);
  const [menuOpen, setMenuOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browseData, setBrowseData] = useState<DirectoryBrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [customPath, setCustomPath] = useState(effectivePath);
  const [newSubdir, setNewSubdir] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setCustomPath(effectivePath);
  }, [effectivePath]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [menuOpen]);

  const loadBrowse = async (dir?: string) => {
    setBrowseLoading(true);
    setError("");
    try {
      const res = await getWorkspaces(dir ?? (effectivePath || undefined));
      if (res.browse) {
        setBrowseData(res.browse);
        setCustomPath(res.browse.current);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "读取目录失败");
    } finally {
      setBrowseLoading(false);
    }
  };

  const applyPath = async (rawPath: string, createIfMissing = true) => {
    setError("");
    try {
      const validated = await validateWorkspace(rawPath, createIfMissing);
      await onChange(validated.path);
      setMenuOpen(false);
      setBrowserOpen(false);
      setNewSubdir("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "工作区路径无效");
    }
  };

  const handleBrowseNativeOrModal = async () => {
    setMenuOpen(false);
    if (window.heronDesktop?.pickDirectory) {
      try {
        const picked = await window.heronDesktop.pickDirectory(effectivePath || undefined);
        if (picked) {
          await applyPath(picked, true);
        }
        return;
      } catch {
        // fall through to web modal if native dialog unavailable
      }
    }
    setBrowserOpen(true);
    void loadBrowse(effectivePath || undefined);
  };

  const handleOpenInExplorer = async () => {
    if (!effectivePath) return;
    if (window.heronDesktop?.openPath) {
      try {
        await window.heronDesktop.openPath(effectivePath);
        return;
      } catch {
        // fall through to clipboard copy
      }
    }
    try {
      await navigator.clipboard.writeText(effectivePath);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard error
    }
  };

  const createSubfolderAndSelect = async () => {
    const clean = newSubdir.trim().replace(/[<>:"|?*]/g, "");
    if (!clean || !browseData?.current) return;
    const sep = browseData.current.includes("\\") ? "\\" : "/";
    const joined = `${browseData.current.replace(/[\\/]+$/, "")}${sep}${clean}`;
    await applyPath(joined, true);
  };

  const uniqueRecents = Array.from(
    new Set(recentWorkspaces.filter((item) => item && item !== defaultWorkspace && item !== effectivePath)),
  ).slice(0, 6);

  return (
    <div className={`ws-picker-bar ${compact ? "is-compact" : ""}`} ref={wrapRef}>
      {compact ? (
        <>
          {/* Compact inline chip: the composer's top-left context selector. No outer box. */}
          <button
            type="button"
            className={`ws-inline-trigger ${menuOpen ? "is-open" : ""}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            title={`当前会话工作区：${effectivePath || "默认工作区"}（点击切换）`}
          >
            <span className="ws-inline-ico" aria-hidden>
              📁
            </span>
            <span className="ws-inline-name">{folderBasename(effectivePath) || "默认工作区"}</span>
            {isDefault && <span className="ws-inline-tag">默认</span>}
            {!isDefault && inheritedLabel && <span className="ws-inline-tag accent">{inheritedLabel}</span>}
            <span className="ws-inline-caret" aria-hidden>
              ▾
            </span>
          </button>

          {menuOpen && (
            <div className="ws-inline-popover" role="dialog" aria-label="切换会话工作区">
              <div className="ws-inline-current" title={effectivePath}>
                {effectivePath || "默认工作区"}
              </div>
              {defaultWorkspace && (
                <button
                  type="button"
                  className={`ws-popover-item ${effectivePath === defaultWorkspace ? "active" : ""}`}
                  onClick={() => void applyPath(defaultWorkspace, true)}
                >
                  <span className="ws-popover-ico">🏠</span>
                  <span className="ws-popover-main">
                    <strong>默认工作区（{folderBasename(defaultWorkspace)}）</strong>
                    <small>{defaultWorkspace}</small>
                  </span>
                  {effectivePath === defaultWorkspace && <span className="ws-check">✓</span>}
                </button>
              )}
              {uniqueRecents.length > 0 && (
                <>
                  <div className="ws-popover-subhead">最近使用</div>
                  {uniqueRecents.map((dir) => (
                    <button
                      type="button"
                      key={dir}
                      className="ws-popover-item"
                      onClick={() => void applyPath(dir, true)}
                    >
                      <span className="ws-popover-ico">📁</span>
                      <span className="ws-popover-main">
                        <strong>{folderBasename(dir)}</strong>
                        <small>{dir}</small>
                      </span>
                    </button>
                  ))}
                </>
              )}
              <div className="ws-inline-divider" role="separator" />
              <button type="button" className="ws-inline-action" onClick={() => void handleBrowseNativeOrModal()}>
                <span aria-hidden>📂</span> 浏览并切换本地文件夹…
              </button>
              {effectivePath && (
                <button type="button" className="ws-inline-action" onClick={() => void handleOpenInExplorer()}>
                  <span aria-hidden>{window.heronDesktop?.openPath ? "↗" : "⧉"}</span>{" "}
                  {copied ? "已复制路径" : window.heronDesktop?.openPath ? "在资源管理器中打开" : "复制完整路径"}
                </button>
              )}
              {error && <div className="ws-popover-error">{error}</div>}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="ws-picker-left">
            <button
              type="button"
              className="ws-picker-trigger"
              onClick={() => setMenuOpen((prev) => !prev)}
              title={`当前会话工作区：${effectivePath || "默认工作区"}\n点击切换或浏览本地文件夹`}
            >
              <span className="ws-picker-ico" aria-hidden>📁</span>
              <span className="ws-picker-label">工作区：</span>
              <strong className="ws-picker-name">{folderBasename(effectivePath)}</strong>
              {isDefault && <span className="ws-picker-tag">默认</span>}
              {!isDefault && inheritedLabel && <span className="ws-picker-tag accent">{inheritedLabel}</span>}
              <span className="ws-picker-caret" aria-hidden>▾</span>
            </button>
            <span className="ws-picker-path" title={effectivePath}>
              {effectivePath}
            </span>
          </div>

          <div className="ws-picker-right">
            <button
              type="button"
              className="ws-picker-action"
              onClick={() => void handleBrowseNativeOrModal()}
              title="选择本地工作区文件夹"
            >
              切换目录
            </button>
            {effectivePath && (
              <button
                type="button"
                className="ws-picker-action muted"
                onClick={() => void handleOpenInExplorer()}
                title={window.heronDesktop?.openPath ? "在系统资源管理器中打开" : "复制完整工作区路径"}
              >
                {copied ? "已复制路径" : window.heronDesktop?.openPath ? "打开文件夹" : "复制路径"}
              </button>
            )}
          </div>

          {menuOpen && (
            <div className="ws-picker-popover" role="dialog" aria-label="选择会话工作区">
              <div className="ws-popover-head">切换当前会话工作区</div>
              {defaultWorkspace && (
                <button
                  type="button"
                  className={`ws-popover-item ${effectivePath === defaultWorkspace ? "active" : ""}`}
                  onClick={() => void applyPath(defaultWorkspace, true)}
                >
                  <span className="ws-popover-ico">🏠</span>
                  <span className="ws-popover-main">
                    <strong>默认工作区（{folderBasename(defaultWorkspace)}）</strong>
                    <small>{defaultWorkspace}</small>
                  </span>
                  {effectivePath === defaultWorkspace && <span className="ws-check">✓</span>}
                </button>
              )}
              {uniqueRecents.length > 0 && (
                <>
                  <div className="ws-popover-subhead">最近使用</div>
                  {uniqueRecents.map((dir) => (
                    <button
                      type="button"
                      key={dir}
                      className="ws-popover-item"
                      onClick={() => void applyPath(dir, true)}
                    >
                      <span className="ws-popover-ico">📁</span>
                      <span className="ws-popover-main">
                        <strong>{folderBasename(dir)}</strong>
                        <small>{dir}</small>
                      </span>
                    </button>
                  ))}
                </>
              )}
              <div className="ws-popover-foot">
                <button
                  type="button"
                  className="primary-btn small"
                  onClick={() => void handleBrowseNativeOrModal()}
                >
                  浏览本地文件夹…
                </button>
              </div>
              {error && <div className="ws-popover-error">{error}</div>}
            </div>
          )}
        </>
      )}

      {browserOpen && (
        <div className="modal-backdrop" onClick={() => setBrowserOpen(false)} role="presentation">
          <div
            className="modal ws-browser-modal"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label="选择本地工作区目录"
          >
            <div className="modal-head">
              <div>
                <div className="modal-kicker">WORKSPACE DIRECTORY</div>
                <h2>选择会话工作区文件夹</h2>
                <p className="modal-sub">
                  Agent 的文件读写工具（list_files / read_file / write_file）将严格限定在所选工作区内。
                </p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setBrowserOpen(false)} aria-label="关闭">
                ✕
              </button>
            </div>
            <div className="modal-body">
              {error && <div className="banner error">{error}</div>}
              <div className="ws-browser-path-row">
                <input
                  value={customPath}
                  onChange={(event) => setCustomPath(event.target.value)}
                  placeholder="输入本地文件夹绝对路径，例如 E:\Projects\my-notes"
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && customPath.trim()) {
                      void loadBrowse(customPath.trim());
                    }
                  }}
                />
                <button
                  type="button"
                  className="secondary-btn small"
                  onClick={() => customPath.trim() && void loadBrowse(customPath.trim())}
                >
                  跳转
                </button>
                <button
                  type="button"
                  className="primary-btn small"
                  onClick={() => customPath.trim() && void applyPath(customPath.trim(), true)}
                >
                  选定此路径
                </button>
              </div>

              {browseData && (
                <div className="ws-browser-shortcuts">
                  {browseData.roots.map((sc) => (
                    <button
                      type="button"
                      key={sc.path}
                      className="filter-chip"
                      onClick={() => void loadBrowse(sc.path)}
                    >
                      📁 {sc.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="ws-browser-list">
                {browseLoading && <div className="view-muted" style={{ padding: "12px" }}>正在读取目录…</div>}
                {!browseLoading && browseData?.parent && (
                  <button
                    type="button"
                    className="ws-browser-entry parent"
                    onClick={() => void loadBrowse(browseData.parent!)}
                  >
                    <span>⬆</span>
                    <strong>返回上一级</strong>
                    <small>{browseData.parent}</small>
                  </button>
                )}
                {!browseLoading &&
                  (browseData?.entries ?? []).map((entry) => (
                    <div key={entry.path} className="ws-browser-entry">
                      <button
                        type="button"
                        className="ws-browser-entry-open"
                        onClick={() => void loadBrowse(entry.path)}
                      >
                        <span>📁</span>
                        <strong>{entry.name}</strong>
                      </button>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={() => void applyPath(entry.path, false)}
                      >
                        选择
                      </button>
                    </div>
                  ))}
                {!browseLoading && browseData && browseData.entries.length === 0 && (
                  <div className="view-muted" style={{ padding: "12px" }}>当前目录下暂无子文件夹，可直接选定当前目录或新建子文件夹。</div>
                )}
              </div>

              <div className="ws-browser-new-row">
                <input
                  value={newSubdir}
                  onChange={(event) => setNewSubdir(event.target.value)}
                  placeholder="在当前目录下新建子文件夹名称…"
                />
                <button
                  type="button"
                  className="secondary-btn small"
                  disabled={!newSubdir.trim() || !browseData?.current}
                  onClick={() => void createSubfolderAndSelect()}
                >
                  ＋ 新建并选定
                </button>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="secondary-btn" onClick={() => setBrowserOpen(false)}>
                取消
              </button>
              <button
                type="button"
                className="primary-btn"
                disabled={!browseData?.current && !customPath.trim()}
                onClick={() => void applyPath((browseData?.current || customPath).trim(), true)}
              >
                选定「{folderBasename(browseData?.current || customPath)}」
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
