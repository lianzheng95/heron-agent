import {
  cancelCloud,
  clearCloud,
  cloudPlan,
  cloudReport,
  flashConnection,
  pruneCloud,
  runCloud,
  type CloudContext,
} from "./skydive-cloud.js";
import { skydivePlans } from "./skydive-plans.js";
import { randomUUID } from "node:crypto";
import type { Store } from "./store.js";
import { appendProfileEntryDetailed, parseProfileEntries, readProfile } from "./memory.js";
import { recordMemoryItem } from "./memory-rsi.js";

// The desktop can select known app IDs, never submit window text, paths or a
// free-form classification. New apps need an explicit catalog entry and opt-in.
export const SKY_APPS: Record<string, [string, string]> = {
  "code.exe": ["VS Code", "开发"],
  "cursor.exe": ["Cursor", "开发"],
  "devenv.exe": ["Visual Studio", "开发"],
  "idea64.exe": ["IntelliJ IDEA", "开发"],
  "pycharm64.exe": ["PyCharm", "开发"],
  "windowsterminal.exe": ["Windows Terminal", "开发"],
  "codex.exe": ["Codex", "开发"],
  "githubdesktop.exe": ["GitHub Desktop", "开发"],
  "winword.exe": ["Word", "写作"],
  "wps.exe": ["WPS 文字", "写作"],
  "excel.exe": ["Excel", "表格"],
  "et.exe": ["WPS 表格", "表格"],
  "powerpnt.exe": ["PowerPoint", "演示"],
  "wpp.exe": ["WPS 演示", "演示"],
  "obsidian.exe": ["Obsidian", "笔记"],
  "notion.exe": ["Notion", "笔记"],
  "onenote.exe": ["OneNote", "笔记"],
  "notepad.exe": ["记事本", "笔记"],
  "acrobat.exe": ["Acrobat", "阅读"],
  "zotero.exe": ["Zotero", "阅读"],
  "chrome.exe": ["Chrome", "浏览"],
  "msedge.exe": ["Edge", "浏览"],
  "firefox.exe": ["Firefox", "浏览"],
  "brave.exe": ["Brave", "浏览"],
  "figma.exe": ["Figma", "设计"],
  "photoshop.exe": ["Photoshop", "设计"],
  "blender.exe": ["Blender", "设计"],
  "illustrator.exe": ["Illustrator", "设计"],
  "feishu.exe": ["飞书", "沟通"],
  "wechat.exe": ["微信", "沟通"],
  "weixin.exe": ["微信 4", "沟通"],
  "slack.exe": ["Slack", "沟通"],
  "ms-teams.exe": ["Teams", "沟通"],
  "zoom.exe": ["Zoom", "沟通"],
  "outlook.exe": ["Outlook", "邮件"],
  "thunderbird.exe": ["Thunderbird", "邮件"],
  "vlc.exe": ["VLC", "影音"],
  "spotify.exe": ["Spotify", "影音"],
};
const OCR_GROUPS = ["开发", "表格", "演示", "会议", "写作", "设计"];
const GRANT = "skydive:consent:v1";
const SHARE = "skydive:share:v1";
const DISMISSED = "skydive:dismissed:v1";
const KEEP = 30;
type Grant = {
  id: string;
  board: string;
  apps: string[];
  mode: "app" | "delta" | "ocr" | "flash" | "live";
  quote?: string;
  connection?: string;
  fast?: boolean;
  adaptive?: boolean;
};
type Row = {
  day: string;
  hour: number;
  app: string;
  kind: string;
  seconds: number;
  switches: number;
  changes: number;
};
type Suggestion = { id: string; text: string; evidence: string; days: string[] };
const ready = new WeakSet<Store>();
const last = new WeakMap<
  Store,
  { id: string; at: number; app: string; kind: string; run: string; window?: number }
>();

function localDay(now: Date, back = 0) {
  const date = new Date(now);
  date.setDate(date.getDate() - back);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}
function init(store: Store) {
  if (ready.has(store)) return;
  store.db.exec(`CREATE TABLE IF NOT EXISTS skydive_hours (
    day TEXT, hour INTEGER, app TEXT, kind TEXT, seconds INTEGER, switches INTEGER, changes INTEGER,
    PRIMARY KEY(day,hour,app,kind))`);
  ready.add(store);
}

export function pruneSkydive(store: Store, now = new Date()) {
  pruneCloud(store, localDay(now, KEEP - 1));
  if (!store.db.get("SELECT 1 FROM sqlite_master WHERE name='skydive_hours'")) return;
  store.db.run("DELETE FROM skydive_hours WHERE day < ?", localDay(now, KEEP - 1));
}

function grant(store: Store): Grant | undefined {
  const value = store.db.getMeta(GRANT);
  if (value) return JSON.parse(value);
}

export function revokeSkydive(store: Store, board?: string) {
  const current = grant(store);
  if (board && current?.board !== board && store.db.getMeta(SHARE) !== board) return;
  if (!board || current?.board === board) {
    cancelCloud(store);
    if (current) store.db.setMeta(GRANT, "");
    last.delete(store);
  }
  if (!board || store.db.getMeta(SHARE) === board) store.db.setMeta(SHARE, "");
}

function allowed(store: Store, board?: string) {
  if (!board || store.config.plugins?.skydive?.enabled !== true) return false;
  const row = store.db.get<{ plugin_ids_json: string | null }>(
    "SELECT plugin_ids_json FROM workbenches WHERE id=? AND scenario_id='always-on'",
    board,
  );
  if (!row) return false;
  if (row.plugin_ids_json === null) return true;
  const ids = JSON.parse(row.plugin_ids_json);
  return Array.isArray(ids) && ids.includes("skydive");
}

export function canShareSkydive(store: Store) {
  return allowed(store, store.db.getMeta(SHARE));
}

// Use consecutive observations only. A foreground-change event can also end
// the last authorized interval before entry into an unselected window.
function observe(store: Store, g: Grant, body: Command, now: Date) {
  const prev = last.get(store);
  const app = body.app;
  const valid = !!(app && g.apps.includes(app) && Object.hasOwn(SKY_APPS, app) && body.run);
  const at = now.getTime();
  const window = g.fast && Number.isSafeInteger(body.window) ? body.window : undefined;
  const moved = !!(
    prev &&
    valid &&
    (prev.app !== app || (window !== undefined && prev.window !== undefined && window !== prev.window))
  );
  const adjacent = prev && prev.id === g.id && prev.run === body.run;
  if (adjacent && (at < prev.at || (valid && at - prev.at < 4000 && !(g.fast && moved)))) return;
  if (valid && body.run) {
    const kind = g.mode === "ocr" && OCR_GROUPS.includes(body.kind) ? body.kind : SKY_APPS[app][1];
    last.set(store, { id: g.id, at, app, kind, run: body.run, window });
  } else last.delete(store);
  if (!adjacent || at - prev.at > 15000 || (!valid && body.action !== "transition")) return;
  const switched = Number(moved);
  const changed = Number(!switched && g.mode !== "app" && body.changed === true);
  init(store);
  const start = new Date(prev.at);
  const hourEnd = new Date(start);
  hourEnd.setMinutes(60, 0, 0);
  const add = (date: Date, seconds: number, switches: number, changes: number) => {
    if (seconds <= 0 && !switches) return;
    store.db.run(
      `INSERT INTO skydive_hours VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(day,hour,app,kind) DO UPDATE SET seconds=seconds+excluded.seconds,
      switches=switches+excluded.switches, changes=changes+excluded.changes`,
      localDay(date),
      date.getHours(),
      prev.app,
      prev.kind,
      seconds,
      switches,
      changes,
    );
  };
  const total = Math.round(at / 1000) - Math.round(prev.at / 1000);
  const first = Math.min(total, Math.max(0, hourEnd.getTime() / 1000 - Math.round(prev.at / 1000)));
  store.db.transaction(() => {
    if (first || total === 0) add(start, first, switched, changed);
    if (total > first) add(now, total - first, first ? 0 : switched, first ? 0 : changed);
    if (localDay(start) !== localDay(now)) pruneSkydive(store, now);
  });
}

function rank(rows: Row[], key: (r: Row) => string) {
  const map = new Map<string, number>();
  for (const row of rows) {
    const name = key(row);
    map.set(name, (map.get(name) ?? 0) + row.seconds);
  }
  return [...map].map(([name, seconds]) => ({ name, seconds })).sort((a, b) => b.seconds - a.seconds);
}
function summarize(rows: Row[]) {
  const hours = Array<number>(24).fill(0);
  let seconds = 0,
    switches = 0,
    changes = 0;
  for (const r of rows) {
    hours[r.hour] += r.seconds;
    seconds += r.seconds;
    switches += r.switches;
    changes += r.changes;
  }
  return {
    seconds,
    switches,
    changes,
    hours,
    apps: rank(rows, (r) => SKY_APPS[r.app][0]),
    kinds: rank(rows, (r) => r.kind),
  };
}

const periods = ["凌晨", "上午", "下午", "晚上"];
function patterns(rows: Row[]) {
  const byDay = new Map<string, Row[]>();
  for (const row of rows) {
    const list = byDay.get(row.day) ?? [];
    list.push(row);
    byDay.set(row.day, list);
  }
  const valid = [...byDay].filter(([, list]) => summarize(list).seconds >= 1200);
  const suggestions: Suggestion[] = [];
  if (valid.length >= 3) {
    const add = (id: string, text: string, evidence: string, test: (list: Row[]) => boolean) => {
      const days = valid.filter(([, list]) => test(list)).map(([day]) => day);
      if (days.length >= 3 && days.length / valid.length >= 0.6)
        suggestions.push({
          id,
          text,
          evidence: days.length + "/" + valid.length + " 个有效日" + evidence,
          days,
        });
    };
    const most = (list: Row[], key: (r: Row) => string, name: string) => {
      const [top] = rank(list, key);
      return top.name === name && top.seconds >= summarize(list).seconds * 0.5;
    };
    for (const { name: kind } of rank(rows, (r) => r.kind)) {
      add("kind-" + kind, "我经常使用" + kind + "类应用。", "中，" + kind + "占记录时长至少一半。", (list) =>
        most(list, (r) => r.kind, kind),
      );
    }
    const period = (r: Row) => periods[Math.floor(r.hour / 6)];
    for (const peak of periods) {
      add(
        "period-" + peak,
        "我的桌面活动通常集中在" + peak + "。",
        "中，" + peak + "占记录时长至少一半。",
        (list) => most(list, period, peak),
      );
    }
    // A one-app selection cannot establish a general preference for one tool.
    if (rank(rows, (r) => r.app).filter((app) => app.seconds >= 60).length >= 3)
      add(
        "style-single",
        "我倾向于集中使用一种工具处理工作。",
        "中，单一应用占记录时长至少 80%。",
        (list) => rank(list, (r) => r.app)[0].seconds >= summarize(list).seconds * 0.8,
      );
    add(
      "style-multi",
      "我倾向于在多种工具之间切换处理工作。",
      "中，至少使用三款应用，且每小时切换至少 12 次。",
      (list) => {
        const s = summarize(list);
        return (
          s.apps.filter((app) => app.seconds >= 60).length >= 3 &&
          s.apps[0].seconds < s.seconds * 0.8 &&
          s.switches * 3600 >= 12 * s.seconds
        );
      },
    );
  }
  return { validDays: valid.length, dates: valid.map(([day]) => day), suggestions };
}

export function skydiveReport(store: Store, date?: string, now = new Date()) {
  init(store);
  pruneSkydive(store, now);
  const today = localDay(now);
  const day = date || today;
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    day < localDay(now, KEEP - 1) ||
    day > today ||
    localDay(new Date(day + "T12:00:00")) !== day
  )
    throw Error("请选择最近 30 天内的日期");
  const rows = store.db.all<Row>("SELECT * FROM skydive_hours WHERE day<=? ORDER BY day DESC,hour", today);
  const week = rows.filter((r) => r.day >= localDay(now, 6));
  const { validDays, dates, suggestions } = patterns(week);
  const {
    suggestions: visual,
    observations,
    digest,
    status,
    temporary,
    pending,
  } = cloudReport(store, now, day, dates);
  suggestions.push(...visual);
  const dismissed: string[] = JSON.parse(store.db.getMeta(DISMISSED) || "[]");
  const memory = suggestions.length ? parseProfileEntries(readProfile(store)) : [];
  const selected = rows.filter((r) => r.day === day);
  const timeline = periods.flatMap((period, i) => {
    const list = selected.filter((r) => Math.floor(r.hour / 6) === i);
    return list.length ? [{ period, top: rank(list, (r) => r.kind)[0], seconds: summarize(list).seconds }] : [];
  });
  return {
    today,
    day,
    earliest: localDay(now, KEEP - 1),
    daily: { ...summarize(selected), timeline, observations, digest },
    cloud: status,
    temporary,
    pending,
    history: rank(rows, (r) => r.day).sort((a, b) => b.name.localeCompare(a.name)),
    week: summarize(week),
    validDays,
    suggestions: suggestions
      .filter((s) => !dismissed.includes(s.id))
      .map((s) => ({ ...s, saved: memory.some((entry) => entry.text === s.text) })),
  };
}

type Command = {
  action: string;
  board?: string;
  grant?: string;
  apps?: string[];
  mode?: Grant["mode"];
  day?: string;
  app: string;
  image?: string;
  previousImage?: string;
  quote?: string;
  fast?: boolean;
  adaptive?: boolean;
  window?: number;
  changed?: boolean;
  kind: string;
  run?: string;
  suggestion?: string;
  value?: boolean;
};

// Called exclusively from the Electron parent process. The renderer never
// receives the grant or the ability to submit observations.
export function skydiveCommand(store: Store, input: unknown, now = new Date(), context: CloudContext = {}) {
  const body = input as Command;
  const current = grant(store);
  const enabled = store.config.plugins?.skydive?.enabled === true;
  const board = body.board;
  const eligible = allowed(store, board);
  if (body.action === "gate" || body.action === "sample" || body.action === "transition") {
    if (!current || body.grant !== current.id || !allowed(store, current.board)) return { active: false };
    if (
      body.action === "gate" &&
      (body.mode !== current.mode || JSON.stringify(body.apps) !== JSON.stringify(current.apps))
    )
      return { active: false };
    if (
      current.mode === "live" &&
      (current.quote !== skydivePlans.live.revision || (body.action === "gate" && body.quote !== current.quote))
    )
      return { active: false };
    if (body.action === "transition") {
      if (!current.fast || !body.run || context.current?.() === false) return { active: false };
      observe(store, current, body, now);
      return { active: true };
    }
    if (body.action === "gate")
      return {
        active: true,
        fast: current.fast === true,
        adaptive: current.adaptive === true,
        ...(current.mode === "flash" || current.mode === "live" ? cloudPlan(store, current, now, context) : {}),
      };
    if (body.action === "sample") {
      observe(store, current, body, now);
      if (
        (current.mode === "flash" || current.mode === "live") &&
        body.run &&
        current.apps.includes(body.app)
      ) {
        runCloud(
          store,
          current,
          now,
          body.image,
          context,
          () => grant(store)?.id === current.id && allowed(store, current.board),
          current.mode === "live" ? body.previousImage : undefined,
        );
      }
    }
    return { active: true };
  }
  if (body.action === "pause") {
    if (current && current.id === body.grant) {
      cancelCloud(store);
      store.db.setMeta(GRANT, "");
      last.delete(store);
    }
    return {};
  }
  if (!board || !store.db.get("SELECT 1 FROM workbenches WHERE id=? AND scenario_id='always-on'", board))
    throw Error("请先打开活动画像工作台");
  if (body.action === "start") {
    if (!eligible) throw Error("请在插件和工作台中启用 Open Skydive");
    if (
      !Array.isArray(body.apps) ||
      !body.apps.length ||
      body.apps.length > Object.keys(SKY_APPS).length ||
      new Set(body.apps).size !== body.apps.length ||
      body.apps.some((app) => typeof app !== "string" || !Object.hasOwn(SKY_APPS, app)) ||
      !body.mode ||
      !["app", "delta", "ocr", "flash", "live"].includes(body.mode)
    )
      throw Error("请选择应用与观察方式");
    if (body.mode === "live" && body.quote !== skydivePlans.live.revision)
      throw Error("实时观察费用信息已变更，请重新确认");
    const paid = body.mode === "flash" || body.mode === "live";
    const connection = paid ? flashConnection(store)?.id : undefined;
    if (paid && !connection) throw Error("请在设置中选择并配置 DeepSeek 官方连接");
    cancelCloud(store);
    const id = randomUUID();
    store.db.setMeta(
      GRANT,
      JSON.stringify({
        id,
        board,
        apps: [...new Set(body.apps)],
        mode: body.mode,
        connection,
        quote: body.mode === "live" ? body.quote : undefined,
        fast: body.fast === true,
        adaptive: body.mode === "flash" && body.fast === true && body.adaptive === true,
      }),
    );
    last.delete(store);
    return { grant: id };
  }
  if (body.action === "clear") {
    store.db.transaction(() => {
      init(store);
      revokeSkydive(store);
      clearCloud(store);
      store.db.run("DELETE FROM skydive_hours");
      store.db.setMeta(DISMISSED, "");
    });
  } else if (body.action === "share") {
    if (body.value && !eligible) throw Error("请先启用插件并授权工作台");
    store.db.setMeta(SHARE, body.value === true ? board : "");
  } else if (body.action === "save" || body.action === "dismiss") {
    const suggestion = skydiveReport(store, undefined, now).suggestions.find((s) => s.id === body.suggestion);
    if (!suggestion || !eligible) throw Error("建议已失效，请刷新");
    if (body.action === "save") {
      if (!suggestion.saved) {
        const dimension = /^(kind|visual)-/.test(suggestion.id) ? "interests" : "identity";
        const result = appendProfileEntryDetailed(store, dimension, suggestion.text);
        if (result.outcome === "duplicate" && result.matched?.text !== suggestion.text)
          throw Error("画像中已有相似内容，请在长期记忆中核对");
        if (result.outcome === "written") {
          try {
            recordMemoryItem(store, {
              content: suggestion.text,
              dimension,
              layer: "semantic",
              sourceKind: "profile_sync",
              confidence: 1,
            });
          } catch {
            /* USER.md is authoritative, as in the profile editor. */
          }
        }
      }
    } else {
      const existing = JSON.parse(store.db.getMeta(DISMISSED) || "[]");
      store.db.setMeta(DISMISSED, JSON.stringify([...existing, suggestion.id]));
    }
  } else if (body.action !== "view") throw Error("未知操作");
  return {
    enabled,
    eligible,
    sharing: canShareSkydive(store),
    catalog: SKY_APPS,
    plans: skydivePlans,
    ...skydiveReport(store, body.day, now),
  };
}
