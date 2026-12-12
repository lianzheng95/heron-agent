/**
 * 在线文档 frontend UI primitives: modal, prompt, confirm, emoji picker, cover
 * picker. All built from the shared design tokens (`--surface`, `--line`, ...)
 * so they follow the app's light/dark theme automatically.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { OfficeNotify } from "../types";
import { uploadImage } from "./api";
import type { DocIconPosition, DocIconSize } from "./types";

/**
 * Emoji 图标分类（Batch 4）：6 类 × 24 = 144 个常用 emoji（≥120），
 * 编辑器图标选择器按分类展示并支持搜索。
 */
export interface DocEmojiCategory {
  id: string;
  label: string;
  emojis: string[];
}

export const DOC_EMOJI_CATEGORIES: DocEmojiCategory[] = [
  {
    id: "common",
    label: "常用",
    emojis: ["😀", "😄", "😁", "😂", "🤣", "😊", "😍", "🤔", "😮", "😴", "😎", "🥳", "😭", "😅", "🙂", "😉", "🙃", "😐", "😬", "🤗", "🤩", "😇", "🤠", "🥺"],
  },
  {
    id: "work",
    label: "工作",
    emojis: ["💼", "📄", "📝", "📌", "📋", "📊", "📈", "📉", "🧠", "💡", "✅", "⭐", "🚀", "🎯", "🔥", "🧩", "🔧", "🛠️", "📦", "🗂️", "📚", "✍️", "🎨", "📅"],
  },
  {
    id: "status",
    label: "状态",
    emojis: ["⏰", "🔔", "💬", "🤝", "🏆", "🧭", "🔍", "📎", "🧾", "💎", "🌍", "🍀", "🌱", "🌈", "☀️", "🌙", "⚡", "💪", "👍", "👏", "🙌", "✨", "🎉", "❤️"],
  },
  {
    id: "nature",
    label: "自然",
    emojis: ["🌸", "🌻", "🌵", "🌴", "🍁", "🍄", "🌊", "🐳", "🐬", "🦊", "🐼", "🦉", "🐢", "🦋", "🌟", "☁️", "🌧️", "❄️", "🐝", "🐞", "🌲", "🌾", "🪴", "🪐"],
  },
  {
    id: "life",
    label: "生活",
    emojis: ["☕", "🍵", "🍎", "🍊", "🍰", "🍕", "🍜", "🏠", "🛋️", "🚗", "✈️", "🚲", "🏖️", "🎵", "🎮", "📷", "🎬", "⚽", "🏀", "🎾", "🏃", "🧘", "🛒", "🎁"],
  },
  {
    id: "symbols",
    label: "符号",
    emojis: ["💙", "💚", "💛", "💜", "🖤", "🤍", "💯", "✔️", "❌", "❓", "❗", "➕", "➖", "⬆️", "⬇️", "⬅️", "➡️", "🔒", "🔓", "🔑", "🏷️", "📍", "🔖", "♻️"],
  },
];

/** 兼容旧导出：全部 emoji 的扁平列表。 */
export const DOC_EMOJIS: string[] = DOC_EMOJI_CATEGORIES.flatMap((category) => category.emojis);

/** 内置封面预设（Batch 4）：9 个渐变 / 纯色（≥8）。 */
export const COVER_PRESETS: Array<{ label: string; value: string }> = [
  { label: "雾蓝", value: "linear-gradient(120deg, #dfe9f5, #c9d9ee)" },
  { label: "暖沙", value: "linear-gradient(120deg, #f6e7d3, #efd3b4)" },
  { label: "青竹", value: "linear-gradient(120deg, #dcefe2, #c3e2cf)" },
  { label: "暮紫", value: "linear-gradient(120deg, #e8e0f4, #d4c6ec)" },
  { label: "珊瑚", value: "linear-gradient(120deg, #fbe3df, #f3c9c2)" },
  { label: "石墨", value: "linear-gradient(120deg, #3a4756, #202a35)" },
  { label: "晴空", value: "#dbeafe" },
  { label: "麦田", value: "#fef3c7" },
  { label: "樱粉", value: "#fce7f3" },
];

/** 兼容旧导出：含「无封面」的选项列表。 */
export const COVER_OPTIONS: Array<{ label: string; value: string | null }> = [
  { label: "无封面", value: null },
  ...COVER_PRESETS,
];

/** 封面样式：图片 URL（含本地上传读取地址）用 background-image 铺满，渐变 / 纯色直接作为 background。 */
export function coverBackgroundStyle(cover: string | undefined | null): CSSProperties | undefined {
  const value = cover?.trim();
  if (!value) return undefined;
  if (/^https?:\/\//i.test(value) || value.startsWith("/api/office/files/")) {
    return { backgroundImage: `url(${JSON.stringify(value)})`, backgroundSize: "cover", backgroundPosition: "center" };
  }
  return { background: value };
}

export function useClickOutside<T extends HTMLElement>(onOutside: () => void) {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    const handle = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onOutside();
    };
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [onOutside]);
  return ref;
}

interface ModalProps {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  className?: string;
}

export function Modal({ title, onClose, children, footer, width, className }: ModalProps) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="office-modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className={`office-modal doc-modal ${className ?? ""}`}
        role="dialog"
        aria-modal="true"
        style={width ? ({ width: `min(${width}px, 100%)` } as CSSProperties) : undefined}
      >
        <div className="office-modal-head">
          <strong>{title}</strong>
          <button type="button" className="office-btn ghost icon" onClick={onClose} aria-label="关闭" title="关闭（Esc）">
            ✕
          </button>
        </div>
        <div className="office-modal-body">{children}</div>
        {footer ? <div className="office-modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

interface PromptDialogProps {
  title: string;
  label?: string;
  initialValue?: string;
  placeholder?: string;
  confirmText?: string;
  multiline?: boolean;
  onClose: () => void;
  onSubmit: (value: string) => void | Promise<void>;
}

export function PromptDialog({
  title,
  label,
  initialValue = "",
  placeholder,
  confirmText = "确定",
  multiline,
  onClose,
  onSubmit,
}: PromptDialogProps) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, []);
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSubmit(value);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="office-btn ghost" onClick={onClose}>
            取消
          </button>
          <button type="button" className="office-btn primary" onClick={() => void submit()} disabled={busy}>
            {confirmText}
          </button>
        </>
      }
    >
      {label ? (
        <div className="office-field">
          <label>{label}</label>
        </div>
      ) : null}
      {multiline ? (
        <textarea
          ref={(element) => {
            inputRef.current = element;
          }}
          className="office-input doc-textarea"
          rows={4}
          value={value}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void submit();
          }}
        />
      ) : (
        <input
          ref={(element) => {
            inputRef.current = element;
          }}
          className="office-input"
          value={value}
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      )}
    </Modal>
  );
}

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  confirmText?: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  title,
  message,
  confirmText = "确定",
  danger,
  onClose,
  onConfirm,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="office-btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={`office-btn ${danger ? "danger" : "primary"}`}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmText}
          </button>
        </>
      }
    >
      <p className="doc-dialog-text">{message}</p>
    </Modal>
  );
}

export interface EmojiPickerProps {
  active?: string;
  onPick: (emoji: string) => void;
  /** 移除图标（可选）。 */
  onRemove?: () => void;
  /** 图标尺寸 / 位置偏好（可选；默认中号 + 标题左侧）。 */
  size?: DocIconSize;
  onSizeChange?: (size: DocIconSize) => void;
  position?: DocIconPosition;
  onPositionChange?: (position: DocIconPosition) => void;
}

/**
 * Emoji 图标选择器（Batch 4）：分类展示 ≥120 个常用 emoji、搜索、移除图标，
 * 以及图标大小 / 位置（默认标题左侧）。
 */
export function EmojiPicker({
  active,
  onPick,
  onRemove,
  size = "md",
  onSizeChange,
  position = "left",
  onPositionChange,
}: EmojiPickerProps) {
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState(DOC_EMOJI_CATEGORIES[0].id);
  const trimmed = query.trim().toLowerCase();
  const category = DOC_EMOJI_CATEGORIES.find((entry) => entry.id === categoryId) ?? DOC_EMOJI_CATEGORIES[0];
  const emojis = trimmed ? DOC_EMOJIS.filter((emoji) => emoji.includes(trimmed)) : category.emojis;
  return (
    <div className="doc-icon-picker" data-testid="doc-icon-picker">
      <input
        className="office-input doc-icon-search"
        data-testid="doc-icon-search"
        value={query}
        placeholder="搜索 emoji（如 文档 / ✅）"
        aria-label="搜索图标"
        onChange={(event) => setQuery(event.target.value)}
      />
      {trimmed ? null : (
        <div className="doc-icon-categories" data-testid="doc-icon-categories">
          {DOC_EMOJI_CATEGORIES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`doc-icon-category ${entry.id === category.id ? "active" : ""}`}
              data-testid={`doc-icon-category-${entry.id}`}
              onClick={() => setCategoryId(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )}
      <div className="doc-emoji-grid" data-testid="doc-icon-grid" role="group" aria-label="选择图标">
        {emojis.length ? (
          emojis.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className={`doc-emoji-btn ${active === emoji ? "active" : ""}`}
              data-testid="doc-icon-emoji"
              onClick={() => onPick(emoji)}
              title={emoji}
              aria-label={`图标 ${emoji}`}
            >
              {emoji}
            </button>
          ))
        ) : (
          <div className="doc-icon-empty" data-testid="doc-icon-empty">
            没有匹配的图标
          </div>
        )}
      </div>
      <div className="doc-icon-options">
        {onSizeChange ? (
          <div className="doc-icon-option-group">
            <span className="doc-icon-option-label">大小</span>
            {(["sm", "md", "lg"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={`doc-mini-btn ${size === value ? "active" : ""}`}
                data-testid={`doc-icon-size-${value}`}
                onClick={() => onSizeChange(value)}
              >
                {value === "sm" ? "小" : value === "md" ? "中" : "大"}
              </button>
            ))}
          </div>
        ) : null}
        {onPositionChange ? (
          <div className="doc-icon-option-group">
            <span className="doc-icon-option-label">位置</span>
            {(["left", "top"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={`doc-mini-btn ${position === value ? "active" : ""}`}
                data-testid={`doc-icon-position-${value}`}
                onClick={() => onPositionChange(value)}
              >
                {value === "left" ? "标题左侧" : "标题上方"}
              </button>
            ))}
          </div>
        ) : null}
        {onRemove ? (
          <button
            type="button"
            className="doc-mini-btn danger doc-icon-remove"
            data-testid="doc-icon-remove"
            onClick={onRemove}
          >
            移除图标
          </button>
        ) : null}
      </div>
    </div>
  );
}

export interface CoverPickerProps {
  active?: string;
  onPick: (cover: string | null) => void;
  notify: OfficeNotify;
  onClose: () => void;
}

function readCoverFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

/**
 * 封面选择器（Batch 4）：≥8 个内置渐变 / 纯色预设 + 图片 URL + 上传图片（复用
 * `POST /api/office/uploads`）+ 移除封面。
 */
export function CoverPicker({ active, onPick, notify, onClose }: CoverPickerProps) {
  const [url, setUrl] = useState(active && /^https?:\/\//i.test(active) ? active : "");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const applyUrl = () => {
    const value = url.trim();
    if (!value) {
      notify("请填写图片 URL 或选择预设封面", "error");
      return;
    }
    if (!/^https?:\/\//i.test(value)) {
      notify("封面图片 URL 必须是 http(s) 地址", "error");
      return;
    }
    onPick(value);
  };
  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
      notify("封面只支持 png / jpeg / webp / gif 图片", "error");
      return;
    }
    setUploading(true);
    try {
      const dataUrl = await readCoverFile(file);
      const uploaded = await uploadImage(file.name, dataUrl);
      onPick(uploaded.url);
      notify("封面图片已上传");
    } catch (error) {
      notify(error instanceof Error ? error.message : "封面图片上传失败", "error");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };
  return (
    <div className="doc-cover-picker" data-testid="doc-cover-picker">
      <div className="doc-cover-presets" data-testid="doc-cover-presets" role="group" aria-label="内置封面">
        {COVER_PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            className={`doc-cover-swatch ${active === preset.value ? "active" : ""}`}
            data-testid="doc-cover-preset"
            data-value={preset.value}
            style={{ background: preset.value }}
            title={preset.label}
            aria-label={`封面 ${preset.label}`}
            onClick={() => onPick(preset.value)}
          />
        ))}
      </div>
      <div className="office-field doc-cover-url-field">
        <label>图片封面（URL 或上传）</label>
        <div className="doc-cover-url-row">
          <input
            className="office-input"
            data-testid="doc-cover-url"
            value={url}
            placeholder="https://example.com/cover.jpg"
            aria-label="封面图片地址"
            onChange={(event) => setUrl(event.target.value)}
          />
          <button type="button" className="office-btn" data-testid="doc-cover-apply" onClick={applyUrl}>
            应用
          </button>
          <button
            type="button"
            className="office-btn ghost"
            data-testid="doc-cover-upload-btn"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? "上传中…" : "上传图片"}
          </button>
          <input
            ref={fileRef}
            className="doc-hidden-file"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            data-testid="doc-cover-upload"
            aria-label="上传封面图片"
            onChange={(event) => void handleFile(event.target.files?.[0])}
          />
        </div>
      </div>
      <div className="doc-cover-actions">
        <button
          type="button"
          className="office-btn ghost"
          data-testid="doc-cover-remove"
          onClick={() => onPick(null)}
        >
          移除封面
        </button>
        <button type="button" className="office-btn" onClick={onClose}>
          关闭
        </button>
      </div>
    </div>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <div className="office-loading" role="status">
      <span className="office-spinner" aria-hidden />
      {label}
    </div>
  );
}
