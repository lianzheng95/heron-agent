import { useEffect, useRef, useState } from "react";
import { answerOnboarding, getOnboarding, skipOnboarding, type OnboardingView } from "./api";
import { HeronGlyph } from "./HeronGlyph";
import { Markdown } from "./Markdown";

/**
 * First-run interview that introduces Heron and seeds the owner's USER.md
 * profile. Everything recorded is editable afterwards in Settings → 我的资料.
 */
export function OnboardingChat({ onDone }: { onDone: () => void }) {
  const [view, setView] = useState<OnboardingView | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    getOnboarding()
      .then((next) => {
        if (alive) setView(next);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [view]);

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    setBusy(true);
    setError("");
    setInput("");
    try {
      const next = await answerOnboarding(text);
      setView(next);
    } catch (err) {
      setInput(text);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const skipAll = async () => {
    setBusy(true);
    try {
      await skipOnboarding();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const history = view?.history ?? [];

  return (
    <main className="main-single">
      <div className="chat-panel">
        <div className="chat-scroll" ref={listRef}>
          <div className="chat-inner">
            <div className="chat-day">第一次见面</div>
            {history.map((message, index) => (
              <div key={index} className={`message ${message.role === "user" ? "message-user" : "message-agent"}`}>
                {message.role === "agent" && <div className="message-mark" aria-label="Heron"><HeronGlyph /></div>}
                <div className="message-body">
                  {message.role === "agent" ? <Markdown text={message.text} /> : <p>{message.text}</p>}
                </div>
              </div>
            ))}
            {busy && <div className="stream-caret" aria-hidden />}
          </div>
        </div>
        {error && <div className="banner error">{error}</div>}
        <div className="composer-wrap">
          {view?.done ? (
            <div className="composer-hint" style={{ pointerEvents: "auto", textAlign: "center" }}>
              <button className="primary-btn" onClick={onDone} disabled={busy}>
                开始使用
              </button>
            </div>
          ) : (
            <>
              <div className="composer">
                <textarea
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={view?.question?.optional ? "回答，或者回「跳过」" : "回答后按 Enter"}
                  rows={1}
                  disabled={busy}
                />
                <button className="send-btn" onClick={() => void send()} disabled={busy || !input.trim()} aria-label="发送">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 19V5" />
                    <path d="M5 12l7-7 7 7" />
                  </svg>
                </button>
              </div>
              <button className="text-btn" style={{ pointerEvents: "auto" }} onClick={() => void skipAll()} disabled={busy}>
                整个先跳过
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
