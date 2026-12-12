import { useEffect } from "react";
import { HeronLockup } from "./HeronLockup";

function platformLabel(platform?: string): string {
  switch (platform) {
    case "win32":
      return "桌面端 · Windows";
    case "darwin":
      return "桌面端 · macOS";
    case "linux":
      return "桌面端 · Linux";
    default:
      return "Web 浏览器模式";
  }
}

/**
 * The small "关于 Heron-Agent" window. Deliberately minimal: the lockup, the
 * version, and where it is running. Everything else belongs in 检查更新.
 */
export function AboutModal({
  open,
  onClose,
  version,
  platform,
}: {
  open: boolean;
  onClose: () => void;
  version?: string;
  platform?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const release = version ? `v${version}` : "开发版";

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="modal about-modal" role="dialog" aria-modal="true" aria-labelledby="about-title">
        <div className="about-hero">
          <HeronLockup height={34} title="Heron-Agent" />
          <p id="about-title" className="about-tagline">
            一个本地优先、常驻观察的个人 Agent
          </p>
        </div>

        <dl className="about-meta">
          <div>
            <dt>版本</dt>
            <dd>{release}</dd>
          </div>
          <div>
            <dt>运行环境</dt>
            <dd>{platformLabel(platform)}</dd>
          </div>
        </dl>

        <footer className="about-foot">
          <button type="button" className="about-close" onClick={onClose} autoFocus>
            关闭
          </button>
        </footer>
      </div>
    </div>
  );
}
