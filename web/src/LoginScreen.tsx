import { useState } from "react";
import { login } from "./api";
import { HeronGlyph } from "./HeronGlyph";

/** Login = registration: no password, the username IS the local identity. */
export function LoginScreen({ onDone, initial }: { onDone: (username: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    const username = value.trim();
    if (!username || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await login(username);
      onDone(result.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="boot-screen login-screen">
      <div className="brand-glyph large"><HeronGlyph /></div>
      <h1>Heron</h1>
      <p>输入用户名即可，未注册会自动创建</p>
      <form
        className="login-card"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="用户名"
          aria-label="用户名"
          autoComplete="username"
          maxLength={32}
          autoFocus
        />
        <button className="primary-btn" type="submit" disabled={busy || !value.trim()}>
          {busy ? "进入中…" : "进入 / 注册"}
        </button>
      </form>
      {error && <p className="login-error">{error}</p>}
      <p className="login-hint">
        支持中文、字母、数字、下划线和短横线，1-32 个字符。数据只保存在本机，并按用户目录隔离。
      </p>
    </div>
  );
}
