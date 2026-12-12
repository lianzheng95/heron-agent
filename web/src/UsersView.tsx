import { useState } from "react";
import { relativeTime } from "./shared/format";
import type { UserProfileSummary } from "./types";

/** 切换用户：list every local user, switch to one, create a new one or move one to the trash. */
export function UsersView({
  current,
  profiles,
  workspaceRoot,
  onSwitch,
  onCreate,
  onDelete,
}: {
  current: string | null;
  profiles: UserProfileSummary[];
  workspaceRoot: string;
  onSwitch: (username: string) => Promise<void> | void;
  onCreate: () => void;
  onDelete: (username: string) => Promise<void> | void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  const remove = async (username: string) => {
    const isCurrent = username === current;
    const ok = window.confirm(
      `确定删除用户「${username}」吗？\n\n该用户的全部数据（对话、任务、记忆、配置）会整体移入 workspace/.trash/ 回收站，可手动恢复。` +
        (isCurrent ? "\n\n这是当前用户，删除后将自动切换到其他用户（若没有其他用户则进入首次配置）。" : ""),
    );
    if (!ok) return;
    if (!window.confirm(`再次确认：删除「${username}」？`)) return;
    setBusy(username);
    try {
      await onDelete(username);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="workspace-view users-view">
      <header className="view-head">
        <div>
          <h1>切换用户</h1>
          <p className="view-sub">
            每个用户的全部信息都保存在独立文件夹 <code>{workspaceRoot ? `${workspaceRoot}\\<用户名>` : "workspace/<用户名>"}</code> 中，下次启动自动打开最后使用的用户。
          </p>
        </div>
        <div className="view-actions">
          <button type="button" className="primary-btn" onClick={onCreate}>
            ＋ 新建用户
          </button>
        </div>
      </header>

      <div className="users-grid">
        {profiles.map((profile) => {
          const isCurrent = profile.username === current;
          return (
            <article key={profile.username} className={`users-card ${isCurrent ? "current" : ""}`}>
              <div className="users-card-top">
                <span className="users-avatar">{profile.username.slice(0, 1).toUpperCase()}</span>
                <div>
                  <strong>{profile.username}</strong>
                  <small>
                    {isCurrent ? "当前用户" : profile.lastActiveAt ? `最近活跃 ${relativeTime(profile.lastActiveAt)}` : "本地用户"}
                  </small>
                </div>
                {isCurrent && <span className="users-current-tag">使用中</span>}
              </div>
              <div className="users-card-actions">
                {!isCurrent && (
                  <button
                    type="button"
                    className="secondary-btn small"
                    disabled={busy !== null}
                    onClick={() => void onSwitch(profile.username)}
                  >
                    切换到该用户
                  </button>
                )}
                <button
                  type="button"
                  className="text-btn danger"
                  disabled={busy !== null}
                  onClick={() => void remove(profile.username)}
                >
                  {busy === profile.username ? "删除中…" : "删除用户"}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
