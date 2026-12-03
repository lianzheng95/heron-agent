import { useState } from "react";
import type { Monitor, MonitorOutput, Source, VolumePolicy } from "./types";

const TOOLS: Array<{ id: string; label: string; hint: string }> = [
  { id: "web_fetch", label: "打开网页", hint: "读取原文页面补充细节" },
  { id: "citations_lookup", label: "查引用数", hint: "通过 Semantic Scholar 查论文引用" },
  { id: "github_search_code", label: "搜 GitHub 代码", hint: "找论文对应的开源项目（需配置 token）" },
  { id: "github_repo_releases", label: "查 GitHub 版本", hint: "查看仓库最新 Releases 与更新日志" },
  { id: "github_repo_issues", label: "查 GitHub Issues / PR", hint: "检索仓库的 Issues 或 Pull Requests" },
  { id: "hn_top_stories", label: "查 HN 热门", hint: "查看 Hacker News 首页、Show HN 或 Ask HN" },
  { id: "hn_search", label: "搜 Hacker News", hint: "按关键词检索 Hacker News 技术讨论" },
  { id: "hf_daily_papers", label: "查 HF 每日论文", hint: "查看 Hugging Face 每日精选论文与点赞数" },
  { id: "hf_search_models", label: "搜 HF 模型/数据集", hint: "按关键词、组织或任务类型检索开源模型与数据集" },
  { id: "notes_recent", label: "最近更新笔记", hint: "查看本地 Obsidian 知识库最近修改的笔记" },
  { id: "notes_search", label: "搜索本地笔记", hint: "按关键词、标签或双链检索本地 Markdown 笔记" },
  { id: "notes_read", label: "阅读本地笔记", hint: "读取知识库中指定路径或双链对应的笔记正文" },
  { id: "youtube_channel_videos", label: "查 YouTube 视频", hint: "查看 YouTube 频道或播放列表最新视频" },
  { id: "reddit_subreddit", label: "查 Reddit 社区", hint: "浏览指定 Subreddit 热门/最新帖子" },
  { id: "reddit_search", label: "搜 Reddit 讨论", hint: "按关键词检索 Reddit 全站或社区讨论" },
  { id: "notion_search", label: "搜索 Notion", hint: "检索已授权的 Notion 页面与数据库" },
  { id: "notion_read_page", label: "阅读 Notion 页面", hint: "读取 Notion 页面属性与正文内容" },
  { id: "notion_query_database", label: "查 Notion 数据库", hint: "查询 Notion 数据库记录与字段" },
  { id: "mail_recent", label: "查最近邮件归档", hint: "列出本地 .eml/.mbox 归档中的最近邮件" },
  { id: "mail_search", label: "搜索本地邮件", hint: "按关键词或发件人检索本地邮件归档" },
  { id: "weather_forecast", label: "查城市天气预报", hint: "通过 Open-Meteo 查询天气、多日预报与预警" },
  { id: "v2ex_topics", label: "查 V2EX 主题", hint: "浏览 V2EX 热门、最新或指定节点讨论" },
  { id: "todoist_tasks", label: "查 Todoist 待办", hint: "查看 Todoist 到期/逾期或指定项目任务" },
  { id: "todoist_add_task", label: "新建 Todoist 待办", hint: "在 Todoist 中创建新任务（写入操作）" },
  { id: "fx_rates", label: "查法币汇率与换算", hint: "查询 Frankfurter 实时/历史汇率并换算金额" },
  { id: "crypto_quote", label: "查加密资产行情", hint: "查询 CoinGecko 实时币价与 24h 涨跌幅" },
  { id: "amap_route", label: "高德路线与通勤耗时", hint: "查询高德驾车、公交或步行路线及实时耗时" },
  { id: "amap_search_poi", label: "高德搜周边 POI", hint: "按关键词与城市检索高德地点与商家" },
  { id: "amap_geocode", label: "高德地理编码", hint: "地址转经纬度或经纬度逆解析地址" },
  { id: "imap_recent", label: "查 IMAP 最新邮件", hint: "通过 IMAP 拉取网易/QQ/Gmail 等实时邮箱新邮件" },
  { id: "imap_search", label: "搜索 IMAP 邮件", hint: "按发件人或主题关键词检索 IMAP 邮箱" },
  { id: "dingtalk_send", label: "发钉钉机器人消息", hint: "通过加签群机器人发送文本或 Markdown（对外副作用）" },
  { id: "dingtalk_todos", label: "查钉钉待办", hint: "查询钉钉未完成或全部待办任务" },
  { id: "dingtalk_create_todo", label: "新建钉钉待办", hint: "在钉钉创建一条新的待办事项（写入操作）" },
  { id: "wecom_send_message", label: "发企业微信应用消息", hint: "通过企业微信自建应用向成员发送消息（对外副作用）" },
  { id: "wecom_schedules", label: "查企业微信日程", hint: "读取企业微信指定日历下的近期日程" },
  { id: "wecom_robot_send", label: "发企业微信群机器人", hint: "通过企业微信群机器人 Webhook 发送消息（对外副作用）" },
  { id: "telegram_updates", label: "拉取 Telegram 消息", hint: "获取 Telegram Bot 收到的最新私聊/群组/频道消息" },
  { id: "telegram_send_message", label: "发 Telegram 消息", hint: "向指定 Telegram 会话或频道发送消息（对外副作用）" },
  { id: "slack_history", label: "读 Slack 频道消息", hint: "拉取指定 Slack 频道最近消息历史" },
  { id: "slack_search", label: "搜索 Slack 消息", hint: "按关键词检索 Slack 工作区消息" },
  { id: "slack_post_message", label: "发 Slack 消息", hint: "向指定 Slack 频道或线程发送消息（对外副作用）" },
  { id: "ticktick_tasks", label: "查滴答清单任务", hint: "查看滴答清单/TickTick 到期、逾期或项目待办" },
  { id: "ticktick_add_task", label: "新建滴答清单任务", hint: "在滴答清单中创建新任务（写入操作）" },
  { id: "yuque_search", label: "搜索语雀文档", hint: "按关键词搜索语雀文档与知识库内容" },
  { id: "yuque_read_doc", label: "阅读语雀文档", hint: "读取指定语雀知识库文档的 Markdown 正文" },
  { id: "yuque_repo_docs", label: "列语雀知识库文档", hint: "列出指定语雀知识库最近更新的文档" },
  { id: "linear_issues", label: "查 Linear Issues", hint: "查看指派给自己或团队的 Linear Issue" },
  { id: "linear_create_issue", label: "新建 Linear Issue", hint: "在指定 Linear 团队中新建 Issue（写入操作）" },
  { id: "raindrop_bookmarks", label: "查 Raindrop 书签", hint: "检索或浏览 Raindrop.io 收藏的网页书签" },
  { id: "raindrop_add_bookmark", label: "收藏到 Raindrop", hint: "把网页链接和标签保存到 Raindrop.io（写入操作）" },
  { id: "readwise_highlights", label: "查 Readwise 划线", hint: "查看或检索 Readwise 阅读高亮与笔记" },
  { id: "readwise_reader_list", label: "查 Readwise Reader", hint: "查看 Reader 收件箱或稍后阅读文章列表" },
  { id: "caldav_events", label: "查 CalDAV 日程", hint: "通过 CalDAV 协议查询 iCloud/Nextcloud 近期日程" },
  { id: "caldav_create_event", label: "新建 CalDAV 日程", hint: "通过 CalDAV 向日历写入新日程（写入操作）" },
  { id: "package_info", label: "查开源包最新版本", hint: "查询 npm 或 PyPI 开源包的最新版本号与信息" },
  { id: "package_vulns", label: "查开源包安全漏洞", hint: "通过 OSV.dev 检索 npm/PyPI 包的已知 CVE/GHSA 漏洞" },
  { id: "uptime_check", label: "检测站点与 SSL 证书", hint: "即时探测公开网页存活状态、响应延迟与 HTTPS 证书剩余天数" },
  { id: "gitlab_merge_requests", label: "查 GitLab MR", hint: "查看 GitLab 项目的合并请求状态" },
  { id: "gitlab_issues", label: "查 GitLab Issues", hint: "查看 GitLab 项目的 Issue 列表" },
  { id: "gitlab_pipelines", label: "查 GitLab 流水线", hint: "查看 GitLab CI/CD Pipeline 执行状态" },
  { id: "sentry_issues", label: "查 Sentry 异常", hint: "查询 Sentry 项目未解决的线上报错与事件数" },
  { id: "sentry_issue_detail", label: "查 Sentry 异常详情", hint: "读取单条 Sentry Issue 详情与最近事件信息" },
  { id: "jira_search", label: "搜索 Jira 工单", hint: "按 JQL 或关键词搜索 Jira Issues" },
  { id: "jira_issue", label: "查 Jira 工单详情", hint: "读取指定 Key 的 Jira 工单字段与正文" },
  { id: "podcast_search", label: "搜索播客节目", hint: "通过 Apple Podcasts API 搜索播客及 RSS 订阅地址" },
  { id: "podcast_episodes", label: "查播客最新单集", hint: "解析播客 RSS Feed 获取最新单集与 Shownotes" },
  { id: "openreview_papers", label: "查 OpenReview 论文", hint: "检索 ICLR/NeurIPS/ICML 等顶会 OpenReview 论文" },
  { id: "pubmed_search", label: "搜 PubMed 文献", hint: "通过 NCBI PubMed 检索生物医学文献与摘要" },
  { id: "finance_transactions", label: "查微信/Beancount 账单", hint: "按月份或关键词查询本地微信支付 CSV 与 Beancount 记录" },
  { id: "finance_summary", label: "个人收支月度汇总", hint: "汇总本地微信支付/Beancount 账单的收支分类与商户" },
  { id: "health_summary", label: "Apple 健康周期小结", hint: "汇总本地 export.xml 近 N 天步数、睡眠、心率与体重趋势" },
  { id: "health_metrics", label: "查 Apple 健康指标", hint: "按指标类型查询每日步数、睡眠、静息心率或体重" },
  { id: "steam_app_details", label: "查 Steam 游戏价格折扣", hint: "查询 Steam 商店游戏当前售价与折扣比例" },
  { id: "steam_news", label: "查 Steam 游戏更新公告", hint: "获取 Steam 游戏最新官方补丁与活动公告" },
  { id: "steam_recent_games", label: "查 Steam 近期游玩", hint: "查询最近两周 Steam 游玩记录与时长（需配置 Key）" },
  { id: "webpage_snapshot", label: "抓网页正文与指纹", hint: "抓取公开网页纯净正文并计算 SHA-256 变更指纹" },
  { id: "arxiv_search", label: "搜 arXiv", hint: "按主题补查最新论文，不需要新建来源" },
  { id: "web_search", label: "上网搜索", hint: "需要 Tavily 或 Brave 的 key" },
  { id: "read_file", label: "读本地文件", hint: "读取允许目录里的 md / txt / csv" },
  { id: "list_files", label: "列出本地目录", hint: "先看允许目录里有什么" },
  { id: "remember", label: "记入画像", hint: "把稳定的事实写进长期记忆" },
  { id: "notify_user", label: "立即通知", hint: "任务没结束也能先发一条消息" },
  { id: "calendar_upcoming", label: "查看日程", hint: "查看近期 ICS 日历安排" },
  { id: "calendar_search", label: "搜索日历", hint: "按关键词查找会议或日程" },
  { id: "wechat_recent", label: "最近微信归档", hint: "查看本地微信聊天归档" },
  { id: "wechat_search", label: "搜索微信归档", hint: "按关键词搜索微信聊天记录" },
  { id: "alipay_transactions", label: "查支付宝交易", hint: "按日期或关键词检索账单明细" },
  { id: "alipay_summary", label: "支付宝月度汇总", hint: "按月汇总消费分类与交易对方" },
  { id: "feishu_list_chats", label: "列飞书会话", hint: "查看机器人所在的群与私聊" },
  { id: "feishu_read_messages", label: "读飞书消息", hint: "读取群聊或私聊最近消息" },
  { id: "feishu_send_message", label: "发飞书消息", hint: "以机器人身份发送消息（对外副作用）" },
  { id: "feishu_doc", label: "飞书文档", hint: "读取或追加飞书云文档" },
  { id: "feishu_bitable", label: "飞书多维表格", hint: "查询或写入多维表格记录" },
  { id: "feishu_sheet", label: "飞书电子表格", hint: "读取或写入电子表格区域" },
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
    tools?: string[];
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
  const [channel, setChannel] = useState<"local" | "webhook" | "feishu">(outputOf(monitor).channel);
  const [feishuChatId, setFeishuChatId] = useState(outputOf(monitor).chatId ?? "");
  const [webhookUrl, setWebhookUrl] = useState(outputOf(monitor).webhookUrl ?? "");
  const [approval, setApproval] = useState(outputOf(monitor).notify === "approval");
  const [toolQuery, setToolQuery] = useState("");
  const [onlySelectedTools, setOnlySelectedTools] = useState(false);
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
    if (channel === "feishu" && !feishuChatId.trim()) {
      return setError("飞书通道需要一个会话 chatId（oc_...），可以在「设置 → 飞书」里先读取会话。");
    }
    const clampInt = (value: number, fallback: number, min: number, max: number) => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    const sanitize = (policy: VolumePolicy): VolumePolicy => ({
      mode: policy.mode,
      minIntervalMinutes: clampInt(policy.minIntervalMinutes, PRESETS.continuous.minIntervalMinutes, 1, 10_080),
      topK: clampInt(policy.topK, PRESETS.continuous.topK, 1, 50),
      maxTasksPerDay: clampInt(policy.maxTasksPerDay, PRESETS.continuous.maxTasksPerDay, 1, 200),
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
    if (tools.length === 0) {
      return setError("至少选择一个工具；全部勾选表示不限制工具。");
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
        tools: tools.length === TOOLS.length ? [] : tools,
        output:
          channel === "webhook"
            ? { channel, notify: approval ? "approval" : "always", webhookUrl: webhookUrl.trim() }
            : channel === "feishu"
              ? { channel, notify: approval ? "approval" : "always", chatId: feishuChatId.trim() }
              : { channel: "local", notify: approval ? "approval" : "always" },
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
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={custom.mode === "continuous" ? custom.topK : 5}
                  onChange={(event) =>
                    setCustom((current) => ({
                      ...(current.mode === "continuous" ? current : PRESETS.continuous),
                      topK: Number(event.target.value),
                    }))
                  }
                />
              </label>
              <label>
                每天上限
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={custom.mode === "continuous" ? custom.maxTasksPerDay : 50}
                  onChange={(event) =>
                    setCustom((current) => ({
                      ...(current.mode === "continuous" ? current : PRESETS.continuous),
                      maxTasksPerDay: Number(event.target.value),
                    }))
                  }
                />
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
          <div className="editor-tools-head">
            <span>能用哪些工具（已选 {tools.length}/{TOOLS.length}）</span>
            <button
              type="button"
              className={`filter-chip ${onlySelectedTools ? "active" : ""}`}
              onClick={() => setOnlySelectedTools((v) => !v)}
            >
              仅看已选
            </button>
          </div>
          <input
            className="editor-tools-search"
            value={toolQuery}
            onChange={(event) => setToolQuery(event.target.value)}
            placeholder="搜索工具（如 高德 / 汇率 / IMAP / Todoist）…"
            aria-label="搜索可用工具"
          />
          <div className="editor-checks column editor-tools-scroll">
            {TOOLS.filter((tool) => {
              if (onlySelectedTools && !tools.includes(tool.id)) return false;
              const q = toolQuery.trim().toLowerCase();
              if (!q) return true;
              return `${tool.id} ${tool.label} ${tool.hint}`.toLowerCase().includes(q);
            }).map((tool) => (
              <label key={tool.id} className="editor-check">
                <input type="checkbox" checked={tools.includes(tool.id)} onChange={() => toggleTool(tool.id)} />
                {tool.label}
                <em>{tool.hint}</em>
              </label>
            ))}
          </div>
          <small>全选（默认）表示不限制工具并仅注入来源对应说明；只勾选部分可将 worker 权限收窄到选定工具。</small>
        </div>

        <div className="editor-field">
          <span>结果发到哪</span>
          <div className="editor-radios">
            <label><input type="radio" checked={channel === "local"} onChange={() => setChannel("local")} /> 应用内结果列表</label>
            <label><input type="radio" checked={channel === "webhook"} onChange={() => setChannel("webhook")} /> Webhook（Slack 等）</label>
            <label><input type="radio" checked={channel === "feishu"} onChange={() => setChannel("feishu")} /> 飞书会话</label>
          </div>
          {channel === "webhook" && (
            <input
              className="editor-full"
              value={webhookUrl}
              onChange={(event) => setWebhookUrl(event.target.value)}
              placeholder="https://hooks.slack.com/services/…"
            />
          )}
          {channel === "feishu" && (
            <input
              className="editor-full"
              value={feishuChatId}
              onChange={(event) => setFeishuChatId(event.target.value)}
              placeholder="oc_xxx（飞书会话 id，可先在设置里读取）"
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
