import { useEffect, useRef, useState } from "react";
import {
  approveOutboxMessage,
  getNotifications,
  markNotificationsRead,
  rejectOutboxMessage,
} from "./api";
import { IconBell } from "./LineIcons";
import { channelLabel, timeLabel } from "./shared/format";
import type { OutboxMessage } from "./types";

export interface NotificationBellProps {
  unreadHint?: number;
  pendingApprovalHint?: number;
  onOpenTask: (taskId: string) => void;
  onOpenApprovals: () => void;
  onChanged: () => void;
}

export function NotificationBell({
  unreadHint = 0,
  pendingApprovalHint = 0,
  onOpenTask,
  onOpenApprovals,
  onChanged,
}: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<OutboxMessage[]>([]);
  const [unread, setUnread] = useState(unreadHint);
  const [pending, setPending] = useState(pendingApprovalHint);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setUnread(unreadHint);
    setPending(pendingApprovalHint);
  }, [unreadHint, pendingApprovalHint]);

  const load = async () => {
    try {
      const res = await getNotifications(30);
      setItems(res.notifications);
      setUnread(res.unread);
      setPending(res.pendingApproval);
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    if (!open) return;
    void load();
    const onDoc = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const badgeCount = unread + pending;

  const handleMarkAllRead = async () => {
    await markNotificationsRead();
    setUnread(0);
    setItems((prev) => prev.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })));
    onChanged();
  };

  return (
    <div className="notif-bell-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`topbar-cmdk notif-bell-btn ${badgeCount > 0 ? "has-unread" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="主动投递通知与待审批消息"
        aria-label="通知中心"
      >
        <IconBell size={16} />
        {badgeCount > 0 && <em className="notif-badge">{badgeCount}</em>}
      </button>

      {open && (
        <div className="notif-popover" role="dialog" aria-label="通知中心">
          <div className="notif-head">
            <strong>通知与主动投递</strong>
            <div className="evo-head-btns">
              {pending > 0 && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => {
                    setOpen(false);
                    onOpenApprovals();
                  }}
                >
                  审批台 ({pending})
                </button>
              )}
              {unread > 0 && (
                <button type="button" className="text-btn" onClick={() => void handleMarkAllRead()}>
                  全部标为已读
                </button>
              )}
            </div>
          </div>

          <div className="notif-list">
            {items.length === 0 ? (
              <div className="view-muted" style={{ padding: "18px 14px", textAlign: "center" }}>
                暂无主动投递通知。当自动化任务产出重要结论时会第一时间推送到这里。
              </div>
            ) : (
              items.map((msg) => {
                const isUnread = msg.status === "sent" && msg.channel === "local" && !msg.readAt;
                return (
                  <div key={msg.id} className={`notif-item ${isUnread ? "unread" : ""}`}>
                    <div
                      className="notif-item-main"
                      role={msg.taskId ? "button" : undefined}
                      tabIndex={msg.taskId ? 0 : undefined}
                      onClick={() => {
                        if (isUnread) void markNotificationsRead([msg.id]).then(() => onChanged());
                        if (msg.taskId) {
                          setOpen(false);
                          onOpenTask(msg.taskId);
                        }
                      }}
                    >
                      <div className="notif-item-top">
                        <span className="prov-chip">{channelLabel(msg.channel)}</span>
                        <span>{timeLabel(msg.sentAt ?? msg.createdAt)}</span>
                      </div>
                      <strong>{msg.title}</strong>
                      <p>{msg.body.replace(/\s+/g, " ").slice(0, 110)}</p>
                    </div>
                    {msg.status === "pending_approval" && (
                      <div className="notif-item-actions">
                        <button
                          type="button"
                          className="primary-btn small"
                          onClick={async () => {
                            await approveOutboxMessage(msg.id);
                            await load();
                            onChanged();
                          }}
                        >
                          批准外发
                        </button>
                        <button
                          type="button"
                          className="ghost-btn small"
                          onClick={async () => {
                            await rejectOutboxMessage(msg.id);
                            await load();
                            onChanged();
                          }}
                        >
                          拒绝
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
