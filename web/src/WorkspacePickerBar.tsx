import { useEffect, useRef, useState } from "react";
import { getWorkspaces, validateWorkspace } from "./api";
import { folderBasename } from "./shared/format";
import type { DirectoryBrowseResult } from "./types";

export interface WorkspacePickerBarProps {
  value: string;
  defaultWorkspace: string;
  recentWorkspaces?: string[];
  onChange: (nextPath: string) => Promise<void> | void;
}

/** Minimal single-stroke folder glyph so the selector reads as a quiet control. */
function FolderGlyph() {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round" aria-hidden>
      <path d="M1.8 4.2c0-.5.4-.9.9-.9h3l1.3 1.4h5.3c.5 0 .9.4.9.9v6.2c0 .5-.4.9-.9.9H2.7c-.5 0-.9-.4-.9-.9z" />
    </svg>
  );
}

export function WorkspacePickerBar({
  value,
  defaultWorkspace,
  recentWorkspaces = [],
  onChange,
}: WorkspacePickerBarProps) {
  const effectivePath = value || defaultWorkspace || "";
  const [menuOpen, setMenuOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browseData, setBrowseData] = useState<DirectoryBrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [customPath, setCustomPath] = useState(effectivePath);
  const [newSubdir, setNewSubdir] = useState("");
  const [error, setError] = useState("");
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
    <div className="ws-picker-bar is-compact" ref={wrapRef}>
          {/* Compact workspace switch: one quiet chip above the composer. */}
          <button
            type="button"
            className={`ws-inline-trigger ${menuOpen ? "is-open" : ""}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={effectivePath || "默认工作区"}
          >
            <span className="ws-inline-ico" aria-hidden>
              <FolderGlyph />
            </span>
            <span className="ws-inline-name">{folderBasename(effectivePath) || "默认工作区"}</span>
            <span className="ws-inline-caret" aria-hidden>
              ▾
            </span>
          </button>

          {menuOpen && (
            <div className="ws-inline-popover" role="menu" aria-label="选择工作区目录">
              {effectivePath && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked="true"
                  className="ws-inline-item is-active"
                  title={effectivePath}
                  onClick={() => setMenuOpen(false)}
                >
                  <span className="ws-inline-item-name">{folderBasename(effectivePath)}</span>
                  <span className="ws-inline-check" aria-hidden>
                    ✓
                  </span>
                </button>
              )}
              {defaultWorkspace && effectivePath !== defaultWorkspace && (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked="false"
                  className="ws-inline-item"
                  title={defaultWorkspace}
                  onClick={() => void applyPath(defaultWorkspace, true)}
                >
                  <span className="ws-inline-item-name">默认工作区</span>
                </button>
              )}
              {uniqueRecents.map((dir) => (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked="false"
                  key={dir}
                  className="ws-inline-item"
                  title={dir}
                  onClick={() => void applyPath(dir, true)}
                >
                  <span className="ws-inline-item-name">{folderBasename(dir)}</span>
                </button>
              ))}
              <div className="ws-inline-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="ws-inline-add"
                onClick={() => void handleBrowseNativeOrModal()}
              >
                ＋ 添加工作区…
              </button>
              {error && <div className="ws-popover-error">{error}</div>}
            </div>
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
                                <h2>选择会话工作区文件夹</h2>
                <p className="modal-sub">
                  文件读写将限定在此目录。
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