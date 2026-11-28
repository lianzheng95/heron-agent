import { useState } from "react";
import type { Monitor, MonitorOutput, Source, VolumePolicy } from "./types";

const TOOLS: Array<{ id: string; label: string; hint: string }> = [
  { id: "web_fetch", label: "打开网页", hint: "读取原文页面补充细节" },
  { id: "citations_lookup", label: "查引用数", hint: "通过 Semantic Scholar 查论文引用" },
  { id: "github_search_code", label: "搜 GitHub 代码", hint: "找论文对应的开源项目（需配置 token）" },
  { id: "arxiv_search", label: "搜 arXiv", hint: "按主题补查最新论文，不需要新建来源" },
  { id: "web_search", label: "上网搜索", hint: "需要 Tavily 或 Brave 的 key" },
  { id: "read_file", label: "读本地文件", hint: "读取允许目录里的 md / txt / csv" },
  { id: "list_files", label: "列出本地目录", hint: "先看允许目录里有什么" },
  { id: "remember", label: "记入画像", hint: "把稳定的事实写进长期记忆" },
  { id: "notify_user", label: "立即通知", hint: "任务没结束也能先发一条消息" },
];

type Preset = "continuous" | "every" | "custom";

const PRESETS: Record<Exclude<Preset, "custom">, VolumePolicy> = {
  continuous: { mode: "continuous", minIntervalMinutes: 60, topK: 5, maxTasksPerDay: 50 },
  every: { mode: "immediate", minIntervalMinutes: 5, topK: 50, maxTasksPerDay: 50 },
};

function detectPreset(volume: VolumePolicy): Preset {
  if (volume.mode === "continuous") return "continuous";
  if (volume.mode === "immediate") return "every";
  return "custom";
}

function outputOf(monitor: Monitor): MonitorOutput {
  return monitor.output ?? { channel: "local", notify: "always" };
}

/** Form-first editor: JSON stays available but is no longer the default. */
export function MonitorEditor({
  monitor,
  sources,
  onSave,
  onCancel,
  onOpenChat,
}: {
  monitor: Monitor;
  sources: Source[];
  onSave: (config: {
    name: string;
    enabled: boolean;
    sourceIds: string[];
    intent: string;
    volume: VolumePolicy;
    maxSummaryChars?: number | null;
    tools: string[];
    output: MonitorOutput;
    group?: string;
  }) => Promise<void>;
  onCancel: () => void;
  onOpenChat: () => void;
}) {
  const [name, setName] = useState(monitor.name);
  const [group, setGroup] = useState(monitor.group ?? "");
  const [intent, setIntent] = useState(monitor.intent);
  const [maxChars, setMaxChars] = useState(monitor.maxSummaryChars ? String(monitor.maxSummaryChars) : "");
  const [enabled, setEnabled] = useState(monitor.enabled);
  const [sourceIds, setSourceIds] = useState<string[]>(monitor.sourceIds);
  const [preset, setPreset] = useState<Preset>(detectPreset(monitor.volume));
  const [custom, setCustom] = useState<VolumePolicy>(monitor.volume);
  // New monitors start with every tool enabled: the default is "full
  // permissions", and narrowing it is an explicit choice.
  const [tools, setTools] = useState<string[]>(monitor.tools?.length ? monitor.tools : TOOLS.map((tool) => tool.id));
  const [channel, setChannel] = useState<"local" | "webhook">(outputOf(monitor).channel);
  const [webhookUrl, setWebhookUrl] = useState(outputOf(monitor).webhookUrl ?? "");
  const [approval, setApproval] = useState(outputOf(monitor).notify === "approval");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const toggleSource = (id: string) => {
    setSourceIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };
  const toggleTool = (id: string) => {
    setTools((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  const save = async () => {
    if (!name.trim()) return setError("给这个关注任务起个名字。");
    if (!intent.trim()) return setError("写清楚怎么判断值不值得看。");
    if (!sourceIds.length) return setError("至少选一个来源。");
    if (channel === "webhook" && !/^https?:\/\//i.test(webhookUrl.trim())) {
      return setError("webhook 需要一个 http(s) 地址。");
    }
    const sanitize = (policy: VolumePolicy): VolumePolicy => ({
      mode: policy.mode,
      minIntervalMinutes: Math.max(1, Math.min(10_080, Math.round(policy.minIntervalMinutes))),
      topK: Math.max(1, Math.min(50, Math.round(policy.topK))),
      maxTasksPerDay: Math.max(1, Math.min(200, Math.round(policy.maxTasksPerDay))),
    });
    const volume =
      preset === "custom"
        ? sanitize(custom)
        : preset === "continuous"
          ? sanitize({
              ...PRESETS.continuous,
              topK: custom.mode === "continuous" ? custom.topK : PRESETS.continuous.topK,
              maxTasksPerDay:
                custom.mode === "continuous" ? custom.maxTasksPerDay : PRESETS.continuous.maxTasksPerDay,
            })
          : PRESETS.every;
    const trimmedMax = maxChars.trim();
    const maxSummaryChars = trimmedMax ? Math.round(Number(trimmedMax)) : null;
    if (trimmedMax && (!Number.isFinite(maxSummaryChars!) || maxSummaryChars! < 1 || maxSummaryChars! > 4_000)) {
      return setError("摘要上限填 1-4000 之间的数字，或者留空。");
    }
    setBusy(true);
    setError("");
    try {
      await onSave({
        name: name.trim(),
        enabled,
        sourceIds,
        intent: intent.trim(),
        volume,
        maxSummaryChars,
        tools,
        output: channel === "webhook" ? { channel, notify: approval ? "approval" : "always", webhookUrl: webhookUrl.trim() } : { channel: "local", notify: approval ? "approval" : "always" },
        group: group.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="monitor-editor">
      <div className="editor-grid">
        <label className="editor-field">
          <span>名字</span>
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：agent 论文速读" />
        </label>

        <label className="editor-field">
          <span>分组（可选）</span>
          <input
            value={group}
            onChange={(event) => setGroup(event.target.value)}
            placeholder="例如：论文 / 事故 / 资讯"
            maxLength={40}
          />
        </label>

        <label className="editor-field editor-wide">
          <span>怎么判断</span>
          <textarea
            rows={3}
            value={intent}
            onChange={(event) => setIntent(event.target.value)}
            placeholder="例如：只挑与办公场景智能体相关的论文；每篇讲清研究动机、方法、实验结果；不相关的跳过。"
          />
          <small>这段话会出现在每一次处理里。篇幅、结构都写在这里；系统不会自己加字数限制。</small>
        </label>

        <label className="editor-field">
          <span>摘要上限（可选）</span>
          <input
            value={maxChars}
            onChange={(event) => setMaxChars(event.target.value)}
            placeholder="例如 500；留空就不限制"
            inputMode="numeric"
          />
          <small>只影响每条结果的成稿长度，不改变判断标准。</small>
        </label>

        <div className="editor-field editor-wide">
          <span>关注哪些来源</span>
          <div className="editor-checks">
            {sources.filter((source) => source.type !== "digest").map((source) => (
              <label key={source.id} className={`editor-check ${source.lastError ? "has-error" : ""}`}>
                <input type="checkbox" checked={sourceIds.includes(source.id)} onChange={() => toggleSource(source.id)} />
                {source.name}
                {source.lastError && <em>连不上</em>}
              </label>
            ))}
          </div>
          <small>
            没有想要的来源？<button type="button" className="link-btn" onClick={onOpenChat}>在对话里说一句</button>
            （例如「关注一下这个博客 https://…」），会自动建好。
          </small>
        </div>

        <div className="editor-field">
          <span>什么时候处理</span>
          <div className="editor-radios">
            <label><input type="radio" checked={preset === "continuous"} onChange={() => setPreset("continuous")} /> 有新内容就分析</label>
            <label><input type="radio" checked={preset === "every"} onChange={() => setPreset("every")} /> 每条都处理</label>
            <label><input type="radio" checked={preset === "custom"} onChange={() => setPreset("custom")} /> 自定义</label>
          </div>
          {preset === "continuous" && (
            <div className="editor-inline">
              <label>
                每次最多
                <input type="number" min={1} max={20} value={custom.mode === "continuous" ? custom.topK : 5} onChange={(event) => setCustom({ ...PRESETS.continuous, topK: Number(event.target.value) })} />
              </label>
              <label>
                每天上限
                <input type="number" min={1} max={200} value={custom.mode === "continuous" ? custom.maxTasksPerDay : 50} onChange={(event) => setCustom({ ...PRESETS.continuous, maxTasksPerDay: Number(event.target.value) })} />
              </label>
            </div>
          )}
          {preset === "custom" && (
            <div className="editor-inline">
              <label>
                模式
                <select value={custom.mode} onChange={(event) => setCustom({ ...custom, mode: event.target.value as VolumePolicy["mode"] })}>
                  <option value="continuous">有新内容就分析</option>
                  <option value="immediate">每条即时</option>
                  <option value="rate_limited">按间隔限速</option>
                </select>
              </label>
              {custom.mode === "rate_limited" && (
                <label>
                  间隔（分钟）
                  <input type="number" min={1} value={custom.minIntervalMinutes} onChange={(event) => setCustom({ ...custom, minIntervalMinutes: Number(event.target.value) })} />
                </label>
              )}
              <label>
                每次最多
                <input type="number" min={1} value={custom.topK} onChange={(event) => setCustom({ ...custom, topK: Number(event.target.value) })} />
              </label>
              <label>
                每天上限
                <input type="number" min={1} value={custom.maxTasksPerDay} onChange={(event) => setCustom({ ...custom, maxTasksPerDay: Number(event.target.value) })} />
              </label>
            </div>
          )}
          <small>每条结果约 $0.003。每次条数就是一次连续分析最多花多少钱，随时可以改。</small>
        </div>

        <div className="editor-field">
          <span>能用哪些工具</span>
          <div className="editor-checks column">
            {TOOLS.map((tool) => (
              <label key={tool.id} className="editor-check">
                <input type="checkbox" checked={tools.includes(tool.id)} onChange={() => toggleTool(tool.id)} />
                {tool.label}
                <em>{tool.hint}</em>
              </label>
            ))}
          </div>
          <small>不勾选就是只用模型自己判断，不额外抓网页。</small>
        </div>

        <div className="editor-field">
          <span>结果发到哪</span>
          <div className="editor-radios">
            <label><input type="radio" checked={channel === "local"} onChange={() => setChannel("local")} /> 应用内结果列表</label>
            <label><input type="radio" checked={channel === "webhook"} onChange={() => setChannel("webhook")} /> Webhook（Slack / 飞书 / 钉钉）</label>
          </div>
          {channel === "webhook" && (
            <input
              className="editor-full"
              value={webhookUrl}
              onChange={(event) => setWebhookUrl(event.target.value)}
              placeholder="https://hooks.slack.com/services/…"
            />
          )}
          <label className="editor-check">
            <input type="checkbox" checked={approval} onChange={() => setApproval((value) => !value)} />
            发送前需要我审批
          </label>
        </div>

        <label className="editor-check editor-wide">
          <input type="checkbox" checked={enabled} onChange={() => setEnabled((value) => !value)} />
          启用这个关注任务
        </label>
      </div>

      {error && <div className="config-error" role="alert"><span>!</span>{error}</div>}

      <div className="config-actions">
        <div className="config-hint">保存后对新内容生效；正在处理的条目不受影响。</div>
        <button className="secondary-btn" onClick={onCancel} disabled={busy}>取消</button>
        <button className="primary-btn" onClick={() => void save()} disabled={busy}>保存</button>
      </div>
    </div>
  );
}
