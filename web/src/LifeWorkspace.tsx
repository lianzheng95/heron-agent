import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  addPluginSource,
  deleteSource,
  getPlugins,
  listSources,
  pollSource,
  updatePlugin,
} from "./api";
import { timeLabel } from "./shared/format";
import type { PluginView, Source, SourceType, Task } from "./types";

type LifeTab = "travel" | "food" | "shopping" | "jobs";

interface LifeTabDef {
  id: LifeTab;
  icon: string;
  label: string;
  kicker: string;
  description: string;
  pluginIds: string[];
  sourceTypes: SourceType[];
  apiNote: string;
}

const TABS: LifeTabDef[] = [
  {
    id: "travel",
    icon: "✈️",
    label: "机酒订阅",
    kicker: "TRAVEL",
    description: "机票、酒店与火车票：有票/到价提醒，直达携程、Trip.com 与 12306。",
    pluginIds: ["travel", "rail12306"],
    sourceTypes: ["flight_hotel", "rail12306"],
    apiNote: "12306 为公开余票查询；机票/酒店无个人实时价格 API，默认每日查价提醒，可选自建价格接口。",
  },
  {
    id: "food",
    icon: "🥡",
    label: "外卖订阅",
    kicker: "FOOD",
    description: "午餐/晚餐/夜宵到点提醒，带美团外卖与大众点评搜索入口。",
    pluginIds: ["meituan", "dianping"],
    sourceTypes: ["meituan", "dianping"],
    apiNote: "美团/点评点餐与评价 API 不对个人开放：只做到点提醒和官方接力，可选自建优惠接口。",
  },
  {
    id: "shopping",
    icon: "🛒",
    label: "商品购买",
    kicker: "SHOPPING",
    description: "淘宝/京东按关键词与预算订阅降价；搜索、比价、加购都走官方入口。",
    pluginIds: ["taobao", "jd"],
    sourceTypes: ["taobao", "jd"],
    apiNote: "淘宝客 TOP 与京东联盟开放平台可做商品搜索/券后价；下单始终由你在官方 App 确认。",
  },
  {
    id: "jobs",
    icon: "💼",
    label: "求职订阅",
    kicker: "CAREER",
    description: "BOSS/脉脉搜索提醒 + Remotive/Arbeitnow 公开职位自动订阅。",
    pluginIds: ["boss", "maimai", "jobs_feed"],
    sourceTypes: ["boss", "maimai", "jobs_feed"],
    apiNote: "BOSS/脉脉无开放个人 API：默认搜索接力，可选会话或自建接口；公开职位源免 Key。",
  },
];

const SOURCE_TYPE_LABEL: Record<string, string> = {
  rail12306: "12306 余票",
  flight_hotel: "机票/酒店",
  meituan: "美团外卖",
  dianping: "大众点评",
  jd: "京东",
  taobao: "淘宝",
  boss: "BOSS直聘",
  maimai: "脉脉",
  jobs_feed: "公开职位源",
};

function sourceConfig(source: Source): Record<string, unknown> {
  return source.config as unknown as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="life-field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

function PluginStatus({
  plugin,
  onConfigure,
}: {
  plugin?: PluginView;
  onConfigure: () => void;
}) {
  if (!plugin) return null;
  return (
    <div className="life-plugin-chip">
      <span className="life-plugin-icon" aria-hidden>
        {plugin.icon}
      </span>
      <span className="life-plugin-name">{plugin.name}</span>
      <span className={`life-badge ${plugin.enabled ? (plugin.configured ? "ok" : "warn") : "muted"}`}>
        {!plugin.enabled ? "已停用" : plugin.configured ? "已就绪" : "需配置"}
      </span>
      <button type="button" className="text-btn" onClick={onConfigure}>
        配置
      </button>
    </div>
  );
}

function SourceRow({
  source,
  busy,
  onPoll,
  onDelete,
}: {
  source: Source;
  busy: boolean;
  onPoll: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="life-sub-row">
      <div className="life-sub-main">
        <strong>{source.name}</strong>
        <div className="life-sub-meta">
          <span className="life-type">{SOURCE_TYPE_LABEL[source.type] ?? source.type}</span>
          {source.lastChecked ? <span>上次检查 {timeLabel(source.lastChecked)}</span> : <span>尚未检查</span>}
          {source.nextPollAt ? <span>下次 {timeLabel(source.nextPollAt)}</span> : null}
        </div>
        {source.lastError ? <p className="life-sub-error">{source.lastError}</p> : null}
      </div>
      <div className="life-sub-actions">
        <button type="button" className="ghost-btn small" disabled={busy} onClick={onPoll}>
          {busy ? "检查中…" : "立即检查"}
        </button>
        <button type="button" className="text-btn danger" disabled={busy} onClick={onDelete}>
          删除
        </button>
      </div>
    </div>
  );
}

function TravelForm({ onCreate, busy }: { onCreate: (pluginId: string, body: Record<string, unknown>) => Promise<void>; busy: boolean }) {
  const [kind, setKind] = useState("flight");
  const [from, setFrom] = useState("北京");
  const [to, setTo] = useState("上海");
  const [departDate, setDepartDate] = useState("");
  const [city, setCity] = useState("上海");
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [budget, setBudget] = useState("0");
  const [remindTime, setRemindTime] = useState("09:00");
  const [priceApiUrl, setPriceApiUrl] = useState("");
  const [trainFrom, setTrainFrom] = useState("北京南");
  const [trainTo, setTrainTo] = useState("上海虹桥");
  const [travelDate, setTravelDate] = useState("");
  const [seatType, setSeatType] = useState("二等座");
  const [minRemaining, setMinRemaining] = useState("1");

  const submitFlightHotel = async () => {
    const name = kind === "hotel" ? `酒店 · ${city} ${checkIn || "默认日期"}` : `机票 · ${from}→${to}`;
    await onCreate("travel", {
      type: "flight_hotel",
      name,
      kind,
      from,
      to,
      departDate,
      city,
      checkIn,
      checkOut,
      budget: Number(budget) || 0,
      remindTime,
      priceApiUrl,
    });
  };
  const submitRail = async () => {
    await onCreate("rail12306", {
      type: "rail12306",
      name: `火车票 · ${trainFrom}→${trainTo}`,
      from: trainFrom,
      to: trainTo,
      travelDate,
      seatType,
      minRemaining: Number(minRemaining) || 1,
    });
  };

  return (
    <div className="life-forms">
      <section className="life-card">
        <header>
          <div>
            <span className="life-card-kicker">FLIGHT & HOTEL</span>
            <h3>机票 / 酒店查价提醒</h3>
          </div>
          <span className="life-badge warn">每日提醒</span>
        </header>
        <div className="life-form-grid">
          <Field label="类型">
            <select value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="flight">机票</option>
              <option value="hotel">酒店</option>
            </select>
          </Field>
          {kind === "flight" ? (
            <>
              <Field label="出发城市">
                <input value={from} onChange={(event) => setFrom(event.target.value)} />
              </Field>
              <Field label="到达城市">
                <input value={to} onChange={(event) => setTo(event.target.value)} />
              </Field>
              <Field label="出发日期" hint="留空=3 天后">
                <input value={departDate} placeholder="YYYY-MM-DD" onChange={(event) => setDepartDate(event.target.value)} />
              </Field>
            </>
          ) : (
            <>
              <Field label="酒店城市">
                <input value={city} onChange={(event) => setCity(event.target.value)} />
              </Field>
              <Field label="入住日期" hint="留空=3 天后">
                <input value={checkIn} placeholder="YYYY-MM-DD" onChange={(event) => setCheckIn(event.target.value)} />
              </Field>
              <Field label="离店日期" hint="留空=入住后 2 天">
                <input value={checkOut} placeholder="YYYY-MM-DD" onChange={(event) => setCheckOut(event.target.value)} />
              </Field>
            </>
          )}
          <Field label="预算上限（0=只看提醒）">
            <input type="number" min={0} value={budget} onChange={(event) => setBudget(event.target.value)} />
          </Field>
          <Field label="每日提醒时间">
            <input value={remindTime} placeholder="09:00" onChange={(event) => setRemindTime(event.target.value)} />
          </Field>
          <Field label="自建价格接口（可选）" hint="返回 {price,title,url} 的 JSON">
            <input value={priceApiUrl} placeholder="https://..." onChange={(event) => setPriceApiUrl(event.target.value)} />
          </Field>
        </div>
        <div className="life-form-actions">
          <button type="button" className="primary-btn" disabled={busy} onClick={() => void submitFlightHotel()}>
            创建查价订阅
          </button>
          <a className="text-btn" href="https://www.trip.com" target="_blank" rel="noreferrer">
            打开 Trip.com
          </a>
        </div>
      </section>

      <section className="life-card">
        <header>
          <div>
            <span className="life-card-kicker">RAIL 12306</span>
            <h3>火车票余票订阅</h3>
          </div>
          <span className="life-badge ok">实时查询</span>
        </header>
        <div className="life-form-grid">
          <Field label="出发站">
            <input value={trainFrom} onChange={(event) => setTrainFrom(event.target.value)} />
          </Field>
          <Field label="到达站">
            <input value={trainTo} onChange={(event) => setTrainTo(event.target.value)} />
          </Field>
          <Field label="乘车日期" hint="留空=明天">
            <input value={travelDate} placeholder="YYYY-MM-DD" onChange={(event) => setTravelDate(event.target.value)} />
          </Field>
          <Field label="席别">
            <select value={seatType} onChange={(event) => setSeatType(event.target.value)}>
              {["二等座", "一等座", "商务座", "硬卧", "软卧", "硬座", "无座", "动卧"].map((seat) => (
                <option key={seat} value={seat}>
                  {seat}
                </option>
              ))}
            </select>
          </Field>
          <Field label="最少余票">
            <input type="number" min={1} max={99} value={minRemaining} onChange={(event) => setMinRemaining(event.target.value)} />
          </Field>
        </div>
        <div className="life-form-actions">
          <button type="button" className="primary-btn" disabled={busy} onClick={() => void submitRail()}>
            创建余票订阅
          </button>
          <a className="text-btn" href="https://www.12306.cn/index/" target="_blank" rel="noreferrer">
            打开 12306
          </a>
        </div>
      </section>
    </div>
  );
}

function FoodForm({ onCreate, busy }: { onCreate: (pluginId: string, body: Record<string, unknown>) => Promise<void>; busy: boolean }) {
  const [platform, setPlatform] = useState("meituan");
  const [city, setCity] = useState("上海");
  const [keyword, setKeyword] = useState("轻食");
  const [meal, setMeal] = useState("lunch");
  const [remindTime, setRemindTime] = useState("11:20");
  const [budget, setBudget] = useState("0");

  const submit = async () => {
    const common = {
      type: platform,
      name: platform === "meituan" ? `外卖 · ${city} ${keyword}` : `探店 · ${city} ${keyword}`,
      city,
      remindTime,
      budget: Number(budget) || 0,
    };
    await onCreate(platform, {
      ...common,
      ...(platform === "meituan" ? { cuisines: keyword, meal } : { keyword }),
    });
  };

  return (
    <section className="life-card">
      <header>
        <div>
          <span className="life-card-kicker">MEAL REMINDER</span>
          <h3>到点吃饭提醒</h3>
        </div>
        <span className="life-badge warn">官方接力</span>
      </header>
      <div className="life-form-grid">
        <Field label="平台">
          <select value={platform} onChange={(event) => setPlatform(event.target.value)}>
            <option value="meituan">美团外卖</option>
            <option value="dianping">大众点评</option>
          </select>
        </Field>
        <Field label="城市">
          <input value={city} onChange={(event) => setCity(event.target.value)} />
        </Field>
        <Field label={platform === "meituan" ? "口味/常点关键词" : "探店关键词"}>
          <input value={keyword} onChange={(event) => setKeyword(event.target.value)} />
        </Field>
        {platform === "meituan" ? (
          <Field label="餐次">
            <select value={meal} onChange={(event) => setMeal(event.target.value)}>
              <option value="breakfast">早餐</option>
              <option value="lunch">午餐</option>
              <option value="dinner">晚餐</option>
              <option value="night">夜宵</option>
            </select>
          </Field>
        ) : null}
        <Field label="提醒时间">
          <input value={remindTime} onChange={(event) => setRemindTime(event.target.value)} />
        </Field>
        <Field label="预算参考（0=不限）">
          <input type="number" min={0} value={budget} onChange={(event) => setBudget(event.target.value)} />
        </Field>
      </div>
      <div className="life-form-actions">
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void submit()}>
          创建用餐订阅
        </button>
        <a className="text-btn" href="https://www.meituan.com/waimai/" target="_blank" rel="noreferrer">
          打开美团外卖
        </a>
      </div>
    </section>
  );
}

function ShoppingForm({ onCreate, busy }: { onCreate: (pluginId: string, body: Record<string, unknown>) => Promise<void>; busy: boolean }) {
  const [platform, setPlatform] = useState("jd");
  const [keyword, setKeyword] = useState("机械键盘");
  const [mode, setMode] = useState("handoff");
  const [maxPrice, setMaxPrice] = useState("500");
  const [remindTime, setRemindTime] = useState("09:00");

  const submit = async () => {
    await onCreate(platform, {
      type: platform,
      name: `${platform === "jd" ? "京东" : "淘宝"} · ${keyword}`,
      keyword,
      mode,
      maxPrice: Number(maxPrice) || 0,
      remindTime,
    });
  };

  return (
    <section className="life-card">
      <header>
        <div>
          <span className="life-card-kicker">PRICE WATCH</span>
          <h3>商品降价订阅</h3>
        </div>
        <span className="life-badge ok">API / 接力</span>
      </header>
      <div className="life-form-grid">
        <Field label="平台">
          <select value={platform} onChange={(event) => setPlatform(event.target.value)}>
            <option value="jd">京东（京东联盟）</option>
            <option value="taobao">淘宝（淘宝客）</option>
          </select>
        </Field>
        <Field label="搜索关键词">
          <input value={keyword} onChange={(event) => setKeyword(event.target.value)} />
        </Field>
        <Field label="模式">
          <select value={mode} onChange={(event) => setMode(event.target.value)}>
            <option value="handoff">接力提醒（免凭据）</option>
            <option value="api">联盟 API（需凭据）</option>
          </select>
        </Field>
        <Field label="预算上限（0=不限）">
          <input type="number" min={0} value={maxPrice} onChange={(event) => setMaxPrice(event.target.value)} />
        </Field>
        <Field label="提醒时间">
          <input value={remindTime} onChange={(event) => setRemindTime(event.target.value)} />
        </Field>
      </div>
      <div className="life-form-actions">
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void submit()}>
          创建降价订阅
        </button>
        <span className="life-form-note">API 模式需先在「插件」里填 appKey / appSecret。</span>
      </div>
    </section>
  );
}

function JobsForm({ onCreate, busy }: { onCreate: (pluginId: string, body: Record<string, unknown>) => Promise<void>; busy: boolean }) {
  const [platform, setPlatform] = useState("jobs_feed");
  const [keyword, setKeyword] = useState("product manager");
  const [city, setCity] = useState("北京");
  const [mode, setMode] = useState("handoff");
  const [location, setLocation] = useState("");
  const [remoteOnly, setRemoteOnly] = useState(true);
  const [remindTime, setRemindTime] = useState("10:00");

  const submit = async () => {
    const body =
      platform === "jobs_feed"
        ? {
            type: platform,
            name: `职位 · ${keyword}`,
            keyword,
            location,
            remoteOnly,
            maxAgeDays: 30,
            limit: 15,
          }
        : {
            type: platform,
            name: `${platform === "boss" ? "BOSS" : "脉脉"} · ${keyword}`,
            keyword,
            city,
            mode,
            remindTime,
          };
    await onCreate(platform, body);
  };

  return (
    <section className="life-card">
      <header>
        <div>
          <span className="life-card-kicker">JOB WATCH</span>
          <h3>职位订阅</h3>
        </div>
        <span className="life-badge ok">公开源 / 接力</span>
      </header>
      <div className="life-form-grid">
        <Field label="平台">
          <select value={platform} onChange={(event) => setPlatform(event.target.value)}>
            <option value="jobs_feed">Remotive / Arbeitnow（免 Key）</option>
            <option value="boss">BOSS直聘</option>
            <option value="maimai">脉脉</option>
          </select>
        </Field>
        <Field label="职位关键词">
          <input value={keyword} onChange={(event) => setKeyword(event.target.value)} />
        </Field>
        {platform === "jobs_feed" ? (
          <>
            <Field label="地点过滤（可选）">
              <input value={location} placeholder="Europe / Asia" onChange={(event) => setLocation(event.target.value)} />
            </Field>
            <Field label="只要远程">
              <label className="life-checkbox">
                <input type="checkbox" checked={remoteOnly} onChange={(event) => setRemoteOnly(event.target.checked)} />
                <span>只看远程职位</span>
              </label>
            </Field>
          </>
        ) : (
          <>
            <Field label="城市">
              <input value={city} onChange={(event) => setCity(event.target.value)} />
            </Field>
            <Field label="模式">
              <select value={mode} onChange={(event) => setMode(event.target.value)}>
                <option value="handoff">搜索接力（免配置）</option>
                <option value="api">会话/自建接口（需配置）</option>
              </select>
            </Field>
            <Field label="提醒时间">
              <input value={remindTime} onChange={(event) => setRemindTime(event.target.value)} />
            </Field>
          </>
        )}
      </div>
      <div className="life-form-actions">
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void submit()}>
          创建职位订阅
        </button>
        <span className="life-form-note">BOSS/脉脉不自动投递；公开源投递跳原文。</span>
      </div>
    </section>
  );
}

export function LifeWorkspace({
  sources: initialSources,
  tasks,
  onOpenTask,
  onOpenPlugins,
  onChanged,
}: {
  sources: Source[];
  tasks: Task[];
  onOpenTask: (taskId: string) => void;
  onOpenPlugins: () => void;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<LifeTab>("travel");
  const [plugins, setPlugins] = useState<PluginView[]>([]);
  const [sources, setSources] = useState<Source[]>(initialSources);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => setSources(initialSources), [initialSources]);

  const loadPlugins = useCallback(async () => {
    try {
      setPlugins(await getPlugins());
    } catch {
      // plugin catalog is optional for the empty state
    }
  }, []);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const current = TABS.find((entry) => entry.id === tab) ?? TABS[0]!;
  const currentSources = useMemo(
    () => sources.filter((source) => current.sourceTypes.includes(source.type)),
    [sources, current],
  );
  const sourceIds = useMemo(() => new Set(currentSources.map((source) => source.id)), [currentSources]);
  const recentTasks = useMemo(
    () => tasks.filter((task) => sourceIds.has(task.sourceId)).slice(0, 5),
    [tasks, sourceIds],
  );
  const pluginMap = useMemo(() => new Map(plugins.map((plugin) => [plugin.id, plugin])), [plugins]);

  const refreshSources = async () => {
    try {
      setSources(await listSources());
    } catch {
      // onChanged() still refreshes the bootstrap copy
    }
  };

  const handleCreate = async (pluginId: string, body: Record<string, unknown>) => {
    setBusy(pluginId);
    setNotice(null);
    try {
      const plugin = pluginMap.get(pluginId);
      if (plugin && !plugin.enabled) {
        await updatePlugin(pluginId, { enabled: true });
        await loadPlugins();
      }
      await addPluginSource(pluginId, body);
      setNotice({ text: "订阅已创建，后台会按来源轮询并在有结果时进入任务中心。", error: false });
      await refreshSources();
      onChanged();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "创建订阅失败", error: true });
    } finally {
      setBusy("");
    }
  };

  const handlePoll = async (source: Source) => {
    setBusy(source.id);
    setNotice(null);
    try {
      const result = await pollSource(source.id);
      setNotice({
        text: `已检查「${source.name}」：抓取 ${result.fetched} 条，新增 ${result.newEvents} 条。`,
        error: false,
      });
      await refreshSources();
      onChanged();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "检查失败", error: true });
    } finally {
      setBusy("");
    }
  };

  const handleDelete = async (source: Source) => {
    setBusy(source.id);
    setNotice(null);
    try {
      await deleteSource(source.id);
      setSources((prev) => prev.filter((entry) => entry.id !== source.id));
      onChanged();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "删除失败", error: true });
    } finally {
      setBusy("");
    }
  };

  const configurablePlugins = current.pluginIds.map((id) => pluginMap.get(id)).filter((plugin): plugin is PluginView => Boolean(plugin));

  return (
    <section className="life-workspace" aria-label="生活订阅">
      <header className="life-head">
        <div>
          <span className="life-kicker">LIFE OS</span>
          <h2>生活订阅</h2>
          <p>把机酒、外卖、购物和求职变成可解释的订阅：能接 API 的走 API，不能接的走官方接力，绝不编造。</p>
        </div>
        <button type="button" className="ghost-btn" onClick={onOpenPlugins}>
          管理插件与凭据
        </button>
      </header>

      <nav className="life-tabs" aria-label="生活订阅分类">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`life-tab ${tab === entry.id ? "active" : ""}`}
            onClick={() => setTab(entry.id)}
          >
            <span aria-hidden>{entry.icon}</span>
            <span>
              <small>{entry.kicker}</small>
              {entry.label}
            </span>
            <em>{sources.filter((source) => entry.sourceTypes.includes(source.type)).length}</em>
          </button>
        ))}
      </nav>

      <div className="life-summary">
        <div>
          <strong>{current.description}</strong>
          <p>{current.apiNote}</p>
        </div>
        <div className="life-plugin-row">
          {configurablePlugins.map((plugin) => (
            <PluginStatus key={plugin.id} plugin={plugin} onConfigure={onOpenPlugins} />
          ))}
        </div>
      </div>

      {notice ? <div className={`banner ${notice.error ? "error" : "info"}`}>{notice.text}</div> : null}

      {tab === "travel" ? <TravelForm onCreate={handleCreate} busy={busy !== ""} /> : null}
      {tab === "food" ? <FoodForm onCreate={handleCreate} busy={busy !== ""} /> : null}
      {tab === "shopping" ? <ShoppingForm onCreate={handleCreate} busy={busy !== ""} /> : null}
      {tab === "jobs" ? <JobsForm onCreate={handleCreate} busy={busy !== ""} /> : null}

      <div className="life-grid">
        <section className="life-panel">
          <header>
            <h3>我的订阅</h3>
            <span>{currentSources.length} 个</span>
          </header>
          {currentSources.length === 0 ? (
            <p className="life-empty">还没有这类订阅。用上面的表单创建一个，后台会按来源轮询。</p>
          ) : (
            <div className="life-sub-list">
              {currentSources.map((source) => (
                <SourceRow
                  key={source.id}
                  source={source}
                  busy={busy === source.id}
                  onPoll={() => void handlePoll(source)}
                  onDelete={() => void handleDelete(source)}
                />
              ))}
            </div>
          )}
        </section>

        <section className="life-panel">
          <header>
            <h3>最近结果</h3>
            <span>{recentTasks.length} 条</span>
          </header>
          {recentTasks.length === 0 ? (
            <p className="life-empty">订阅有命中后，结果会出现在这里和任务中心。</p>
          ) : (
            <div className="life-task-list">
              {recentTasks.map((task) => (
                <button key={task.id} type="button" className="life-task" onClick={() => onOpenTask(task.id)}>
                  <span className={`status-dot status-${task.status}`} />
                  <span className="life-task-title">{task.title}</span>
                  <span className="life-task-time">{timeLabel(task.finishedAt ?? task.createdAt)}</span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </section>
  );
}
