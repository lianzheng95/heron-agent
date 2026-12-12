/**
 * Scaffolding list/editor used until an office app's real surface lands.
 *
 * Keeping it generic means a brand-new app appears in the suite shell (list,
 * create, open, rename, star, trash/restore, delete) with zero frontend work,
 * while docs/sheets/slides replace it with their full editors.
 */
import { useCallback, useEffect, useState } from "react";
import {
  createOfficeItem,
  deleteOfficeItem,
  listOfficeItems,
  patchOfficeItem,
  restoreOfficeItem,
  trashOfficeItem,
} from "./api";
import type { OfficeHomeProps, OfficeEditorProps } from "./surface";
import type { OfficeAppId, OfficeItemSummary } from "./types";

const LABELS: Record<OfficeAppId, { label: string; noun: string; icon: string }> = {
  docs: { label: "在线文档", noun: "文档", icon: "📄" },
  sheets: { label: "在线表格", noun: "表格", icon: "📊" },
  slides: { label: "在线演示", noun: "演示", icon: "🖼️" },
};

function relative(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diff = Date.now() - time;
  const minute = 60_000;
  if (diff < minute) return "刚刚";
  if (diff < 60 * minute) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < 24 * 60 * minute) return `${Math.floor(diff / (60 * minute))} 小时前`;
  return new Date(time).toLocaleDateString("zh-CN");
}

export function makeStubSurface(app: OfficeAppId) {
  const { label, noun, icon } = LABELS[app];

  function OfficeHome({ onOpen, notify }: OfficeHomeProps) {
    const [items, setItems] = useState<OfficeItemSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [creating, setCreating] = useState(false);

    const load = useCallback(() => {
      setLoading(true);
      listOfficeItems(app)
        .then(setItems)
        .catch(() => notify("加载失败", "error"))
        .finally(() => setLoading(false));
    }, [notify]);

    useEffect(() => {
      load();
    }, [load]);

    const create = async () => {
      setCreating(true);
      try {
        const created = await createOfficeItem(app, { title: `未命名${noun}` });
        if (created.id) onOpen(created.id);
        load();
      } catch (error) {
        notify(error instanceof Error ? error.message : "创建失败", "error");
      } finally {
        setCreating(false);
      }
    };

    return (
      <div className="office-page">
        <div className="office-page-head">
          <div className="office-page-title">
            <h1>{label}</h1>
            <small>{items.length} 个{noun}</small>
          </div>
          <div className="office-page-actions">
            <button type="button" className="office-btn primary" onClick={() => void create()} disabled={creating}>
              ＋ 新建{noun}
            </button>
          </div>
        </div>
        <div className="office-page-body">
          {loading ? (
            <div className="office-loading">
              <span className="office-spinner" aria-hidden />
              正在加载…
            </div>
          ) : items.length === 0 ? (
            <div className="office-empty">
              <span className="office-empty-icon">{icon}</span>
              <strong>还没有{noun}</strong>
              <p>点击右上角新建一个{noun}，或让 Heron Agent 帮你创建。</p>
            </div>
          ) : (
            <div className="office-list">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="office-list-row"
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpen(item.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") onOpen(item.id);
                  }}
                >
                  <span className="office-list-icon" aria-hidden>
                    {item.icon ?? icon}
                  </span>
                  <span className="office-list-main">
                    <span className="office-list-title">{item.title}</span>
                    <span className="office-list-preview">{item.preview || "空白"}</span>
                  </span>
                  <span className="office-list-meta">{relative(item.updatedAt)}</span>
                  <span className="office-list-ops">
                    <button
                      type="button"
                      className="office-op-btn"
                      title={item.starred ? "取消收藏" : "收藏"}
                      onClick={(event) => {
                        event.stopPropagation();
                        void patchOfficeItem(app, item.id, { starred: !item.starred }).then(load);
                      }}
                    >
                      {item.starred ? "★" : "☆"}
                    </button>
                    <button
                      type="button"
                      className="office-op-btn danger"
                      title="移入回收站"
                      onClick={(event) => {
                        event.stopPropagation();
                        void trashOfficeItem(app, item.id).then(load);
                      }}
                    >
                      ✕
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  function OfficeEditor({ id, onClose, notify }: OfficeEditorProps) {
    const [title, setTitle] = useState("");
    const [starred, setStarred] = useState(false);
    const [trashed, setTrashed] = useState(false);

    useEffect(() => {
      fetch(`/api/office/${app}/${encodeURIComponent(id)}`, {
        headers: { "x-user": encodeURIComponent(localStorage.getItem("alwayson:user") ?? "") },
      })
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
        .then((body: { item?: { title?: string; starred?: boolean; trashed?: boolean } }) => {
          setTitle(body.item?.title ?? "");
          setStarred(Boolean(body.item?.starred));
          setTrashed(Boolean(body.item?.trashed));
        })
        .catch(() => notify("无法打开内容", "error"));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [app, id]);

    const saveTitle = async () => {
      try {
        await patchOfficeItem(app, id, { title });
        notify("已保存");
      } catch {
        notify("保存失败", "error");
      }
    };

    return (
      <div className="office-editor">
        <div className="office-editor-head">
          <button type="button" className="office-btn ghost" onClick={onClose}>
            ← 返回
          </button>
          <div className="office-editor-title">
            <input value={title} onChange={(event) => setTitle(event.target.value)} onBlur={() => void saveTitle()} />
          </div>
          <div className="office-editor-actions">
            <button
              type="button"
              className="office-btn ghost"
              onClick={() => {
                void patchOfficeItem(app, id, { starred: !starred }).then(() => setStarred((value) => !value));
              }}
            >
              {starred ? "★ 已收藏" : "☆ 收藏"}
            </button>
            <button
              type="button"
              className="office-btn ghost danger"
              onClick={() => {
                void trashOfficeItem(app, id).then(() => {
                  notify(`已移入回收站`);
                  onClose();
                });
              }}
            >
              移入回收站
            </button>
          </div>
        </div>
        <div className="office-editor-body">
          <div className="office-empty">
            <span className="office-empty-icon">{icon}</span>
            <strong>{label}编辑器</strong>
            <p>该应用正在搭建完整编辑器。</p>
            {trashed && <p>当前条目已在回收站。</p>}
          </div>
        </div>
      </div>
    );
  }

  return { OfficeHome, OfficeEditor };
}
