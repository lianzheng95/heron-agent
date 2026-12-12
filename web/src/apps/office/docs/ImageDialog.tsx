/**
 * 插入 / 替换图片对话框。
 *
 * 两种方式并存：
 *   1. 本地图片上传：FileReader → data URL → POST /api/office/uploads →
 *      `/api/office/files/<name>`（鉴权读取、长缓存），返回的 URL 直接写入
 *      image block 的 src；
 *   2. 粘贴图片 URL（http(s) / data URL）。
 *
 * 上传前的类型/大小校验是体验优化；服务端还会再校验 magic 与 8MB 上限。
 */
import { useRef, useState } from "react";
import type { OfficeNotify } from "../types";
import { uploadImage } from "./api";
import { Modal } from "./ui";

export const MAX_UPLOAD_MB = 8;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = "image/png,image/jpeg,image/webp,image/gif";
const ACCEPTED_IMAGE_MIME = /^image\/(png|jpeg|webp|gif)$/i;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("读取图片文件失败"));
    reader.readAsDataURL(file);
  });
}

interface ImageDialogProps {
  initialUrl: string;
  initialAlt: string;
  notify: OfficeNotify;
  onClose: () => void;
  onSubmit: (url: string, alt: string) => void;
}

export function ImageDialog({ initialUrl, initialAlt, notify, onClose, onSubmit }: ImageDialogProps) {
  const [url, setUrl] = useState(initialUrl);
  const [alt, setAlt] = useState(initialAlt);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState(initialUrl);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!ACCEPTED_IMAGE_MIME.test(file.type)) {
      notify("只支持 png / jpeg / webp / gif 图片", "error");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      notify(`图片不能超过 ${MAX_UPLOAD_MB}MB`, "error");
      return;
    }
    setUploading(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const uploaded = await uploadImage(file.name, dataUrl);
      setUrl(uploaded.url);
      setPreview(uploaded.url);
      notify(`已上传 ${file.name}（${(uploaded.size / 1024).toFixed(0)} KB）`);
    } catch (error) {
      notify(error instanceof Error ? error.message : "图片上传失败", "error");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <Modal
      title={initialUrl ? "替换图片" : "插入图片"}
      onClose={onClose}
      width={560}
      footer={
        <>
          <button type="button" className="office-btn ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="office-btn primary"
            disabled={!url.trim() || uploading}
            onClick={() => onSubmit(url.trim(), alt.trim())}
          >
            插入
          </button>
        </>
      }
    >
      <div className="office-field doc-image-upload-field">
        <label>本地图片</label>
        <div className="doc-image-upload">
          <button
            type="button"
            className="office-btn"
            data-testid="doc-image-upload"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? "上传中…" : "上传图片"}
          </button>
          <span className="doc-image-upload-hint">
            支持 png / jpeg / webp / gif，单张不超过 {MAX_UPLOAD_MB}MB；上传后保存到你的文件目录，导出 HTML 时会内联
          </span>
          <input
            ref={fileRef}
            className="doc-hidden-file"
            type="file"
            accept={ACCEPTED_IMAGE_TYPES}
            aria-label="选择本地图片文件"
            onChange={(event) => void handleFile(event.target.files?.[0])}
          />
        </div>
      </div>
      <div className="office-field">
        <label>或图片 URL</label>
        <input
          className="office-input"
          value={url}
          placeholder="https://example.com/image.png"
          onChange={(event) => {
            setUrl(event.target.value);
            setPreview(event.target.value.trim());
          }}
          autoFocus
        />
      </div>
      <div className="office-field">
        <label>图片说明（替代文本，可选）</label>
        <input
          className="office-input"
          value={alt}
          placeholder="描述这张图片"
          onChange={(event) => setAlt(event.target.value)}
        />
      </div>
      {preview ? (
        <div className="doc-image-preview">
          <img src={preview} alt="图片预览" onError={() => setPreview("")} />
        </div>
      ) : null}
    </Modal>
  );
}
