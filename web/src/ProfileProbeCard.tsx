import { useState } from "react";
import { answerProfileProbe } from "./api";
import type { ProfileProbeAction, ProfileProbeQuestion } from "./types";

const NOTICE_TEXT =
  "这些询问有助于构建更好的用户画像，让 Heron 更了解你、回复更符合你的习惯；可以随时关闭，之后在设置里重新打开。";

/**
 * One "定时询问" question inside the conversation.
 *
 * The question is attached to the assistant message that produced it, so it
 * scrolls away naturally with the history. Answering writes one line to the
 * profile on the server; skipping and dismissing are always available, and
 * dismissing switches the whole feature off until it is re-enabled in Settings.
 */
export function ProfileProbeCard({
  question,
  sessionId,
  onResolved,
}: {
  question: ProfileProbeQuestion;
  sessionId?: string;
  onResolved: (question: ProfileProbeQuestion, action: ProfileProbeAction) => void;
}) {
  const [busy, setBusy] = useState<ProfileProbeAction | null>(null);
  const [error, setError] = useState("");

  const submit = async (action: ProfileProbeAction, answerId?: string) => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      await answerProfileProbe({ questionId: question.id, sessionId, action, answerId });
      onResolved(question, action);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(null);
    }
  };

  return (
    <section className="probe-card" aria-label="画像询问">
      {question.notice && <p className="probe-notice">{NOTICE_TEXT}</p>}
      <div className="probe-kicker">画像询问</div>
      <p className="probe-prompt">{question.prompt}</p>
      <div className="probe-options">
        {question.options.map((option) => (
          <button
            key={option.id}
            className="probe-option"
            disabled={busy !== null}
            onClick={() => void submit("answer", option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="probe-actions">
        <button className="text-btn" disabled={busy !== null} onClick={() => void submit("skip")}>
          {busy === "skip" ? "正在跳过…" : "跳过"}
        </button>
        <button
          className="text-btn danger"
          disabled={busy !== null}
          title="关闭后不再出现这类询问，之后可在设置里重新开启"
          onClick={() => void submit("dismiss")}
        >
          {busy === "dismiss" ? "正在关闭…" : "关闭询问"}
        </button>
      </div>
      {error && (
        <div className="config-error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

/** Tiny one-line confirmation shown in place of a question the user resolved. */
export function ProfileProbeResolved({ action }: { action: ProfileProbeAction }) {
  const text =
    action === "answer"
      ? "已记入画像。"
      : action === "skip"
        ? "已跳过这次询问。"
        : "已关闭画像询问，可随时在设置里重新开启。";
  return <p className="probe-resolved">{text}</p>;
}
