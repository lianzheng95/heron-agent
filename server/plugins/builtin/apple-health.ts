/**
 * Apple Health 健康归档 local source plugin.
 *
 * Streams iOS Health `export.xml` line-by-line (memory-safe for multi-hundred-MB
 * archives), aggregates daily steps, resting heart rate, weight, and asleep hours,
 * and evaluates health threshold alerts with strict realpath containment.
 */
import fs from "node:fs";
import {randomUUID} from "node:crypto";
import path from "node:path";
import readline from "node:readline";
import type { Source, SourceItem } from "../../types.js";
import type { PluginManifest, PluginTestResult, PluginToolContext } from "../types.js";
import type {HealthRequest} from "../health-request.js";
import {calendarDate} from "../health-request.js";
import {
  clampInt,
  finiteNum,
  resolveContainedPath,
  str,
  toolFail,
  toolOk,
} from "../http-kit.js";

const DEFAULT_MIN_DAILY_STEPS = 6000;
const DEFAULT_MIN_SLEEP_HOURS = 6.5;
const DEFAULT_MAX_RESTING_HR = 85;
const HEALTH_NOT_CONFIGURED =
  "尚未配置 Apple Health 导出路径：请在插件设置里填写 iOS 健康 App 导出的 export.xml 文件或所在目录。";

const STEP_TYPE = "HKQuantityTypeIdentifierStepCount";
const RESTING_HR_TYPE = "HKQuantityTypeIdentifierRestingHeartRate";
const BODY_MASS_TYPE = "HKQuantityTypeIdentifierBodyMass";
const SLEEP_TYPE = "HKCategoryTypeIdentifierSleepAnalysis";

export interface HealthThresholds {
  minDailySteps: number;
  minSleepHours: number;
  maxRestingHr: number;
}

export interface HealthDailySummary {
  date: string;
  steps?: number;
  sleepHours?: number;
  restingHr?: number;
  weightKg?: number;
  recordCount: number;
}

export interface ParsedAppleHealth {
  filePath: string;
  days: HealthDailySummary[];
  totalRecords: number;
}

export type HealthMetricName = "steps" | "sleep" | "resting_hr" | "weight";

const recordType:Record<HealthMetricName,string>={steps:STEP_TYPE,sleep:SLEEP_TYPE,resting_hr:RESTING_HR_TYPE,weight:BODY_MASS_TYPE};
interface WeightSample {
  date:string;
  ms:number;
  value:number;
  unit:"lb"|"kg";
  kg:number;
}
interface Projection {
  metric:HealthMetricName;
  start:string;
  end:string;
  first?:string;
  last?:string;
  weights?:WeightSample[];
  weightCount:number;
}
function inWindow(p:Projection|undefined,date:string){
  if(!p)return true;
  if(!p.first||date<p.first)p.first=date;
  if(!p.last||date>p.last)p.last=date;
  return date>=p.start&&date<=p.end;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Enforce strict `realpathSync` containment inside `rootDir`.
 * Rejects `..` path traversal and escaping symlinks.
 */
export function resolveContainedHealthFile(rootDir: string, candidatePath: string): string {
  const contained = resolveContainedPath(rootDir, candidatePath);
  if (!contained) {
    throw new Error(`健康归档路径越界或符号链接逃逸，已拒绝访问：${candidatePath}`);
  }
  return contained;
}

/**
 * Resolve `export.xml` from a file path or export directory with strict
 * `realpathSync` containment against escaping symlinks and `..` traversal.
 */
export function resolveAppleHealthXmlPath(rawPath: string, rootDir?: string): string {
  const trimmed = str(rawPath);
  if (!trimmed) throw new Error(HEALTH_NOT_CONFIGURED);
  if (trimmed.includes("\0")) throw new Error("健康归档路径包含非法字符。");

  const resolvedInput = path.resolve(trimmed);
  const candidate = rootDir
    ? resolveContainedHealthFile(rootDir, resolvedInput)
    : resolvedInput;

  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(candidate);
  } catch {
    throw new Error(`找不到 Apple Health 归档路径：${resolvedInput}`);
  }

  // Block standalone symlink pointing outside its own containing directory.
  if (lstat.isSymbolicLink() && !rootDir) {
    resolveContainedHealthFile(path.dirname(candidate), candidate);
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(candidate);
  } catch {
    throw new Error(`无法读取 Apple Health 归档路径：${resolvedInput}`);
  }

  if (stat.isFile()) {
    const parentReal = fs.realpathSync(path.dirname(candidate));
    const safeFile = resolveContainedHealthFile(parentReal, candidate);
    if (!safeFile.toLowerCase().endsWith(".xml")) {
      throw new Error(`Apple Health 归档需要 XML 文件（export.xml）：${path.basename(safeFile)}`);
    }
    return safeFile;
  }

  if (stat.isDirectory()) {
    const realRoot = fs.realpathSync(candidate);
    const candidates = [
      path.join(realRoot, "export.xml"),
      path.join(realRoot, "apple_health_export", "export.xml"),
    ];
    for (const target of candidates) {
      if (!fs.existsSync(target)) continue;
      // Strictly verify the resolved XML stays inside realRoot (blocks escaping symlinks).
      const safeFile = resolveContainedHealthFile(realRoot, target);
      if (fs.statSync(safeFile).isFile()) return safeFile;
    }
    throw new Error(`目录中未找到 export.xml：${resolvedInput}`);
  }

  throw new Error(`Apple Health 路径既不是文件也不是目录：${resolvedInput}`);
}

/** Parse Apple Health timestamp like `"2026-11-30 23:30:00 +0800"` -> `{ date, ms }`. */
export function parseAppleHealthTimestamp(raw: string): { date: string; ms: number } | undefined {
  const text = raw.trim();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\s*([+-]\d{2}):?(\d{2})|Z)?$/.exec(text);
  if (m) {
    const date = m[1];
    if(!calendarDate(date)||m[2].slice(0,2)>"23")return;
    const tz = m[3] && m[4] ? `${m[3]}:${m[4]}` : "Z";
    const ms = Date.parse(`${date}T${m[2]}${tz}`);
    if (Number.isFinite(ms)) return { date, ms };
  }
  const direct = Date.parse(text);
  if (Number.isFinite(direct)) {
    const d = new Date(direct);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    return { date, ms: direct };
  }
  return undefined;
}

/** Return true only for actual asleep stages (excludes InBed and Awake). */
export function isAsleepValue(rawValue: string): boolean {
  const value = rawValue.trim();
  if (!value) return false;
  if (/InBed|Awake/i.test(value)) return false;
  return /Asleep/i.test(value);
}

function extractXmlAttr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}="([^"]*)"`, "i");
  const match = re.exec(tag);
  return match ? match[1] : "";
}

interface DayAccumulator {
  steps: number;
  hasSteps: boolean;
  sleepHours: number;
  hasSleep: boolean;
  hrSum: number;
  hrCount: number;
  weightKg?: number;
  weightMs: number;
  recordCount: number;
}

function getOrCreateDay(map: Map<string, DayAccumulator>, date: string): DayAccumulator {
  let acc = map.get(date);
  if (!acc) {
    acc = {
      steps: 0,
      hasSteps: false,
      sleepHours: 0,
      hasSleep: false,
      hrSum: 0,
      hrCount: 0,
      weightKg: undefined,
      weightMs: -Infinity,
      recordCount: 0,
    };
    map.set(date, acc);
  }
  return acc;
}

/**
 * Memory-safe streaming/line-by-line parser for Apple Health `export.xml`.
 * Scans `<Record .../>` entries for StepCount, RestingHeartRate, BodyMass, and SleepAnalysis.
 */
export async function parseAppleHealthXmlFile(
  filePath: string,
  options: { rootDir?: string; projection?:Projection;projections?:ReadonlyMap<string,Projection> } = {},
): Promise<ParsedAppleHealth> {
  const safePath = resolveAppleHealthXmlPath(filePath, options.rootDir);
  const byDay = new Map<string, DayAccumulator>();
  let totalRecords = 0;

  const stream = fs.createReadStream(safePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  const recordTagRegex = /<Record\b[^>]*>/g;

  try {
    for await (const line of rl) {
      if (!line.includes("<Record")) continue;
      recordTagRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = recordTagRegex.exec(line)) !== null) {
        const tag = match[0];
        const type = extractXmlAttr(tag, "type");
        const p=options.projections?.get(type)??options.projection;
        if((options.projections&&!p)||(p&&type!==recordType[p.metric]))continue;
        if (
          type !== STEP_TYPE &&
          type !== RESTING_HR_TYPE &&
          type !== BODY_MASS_TYPE &&
          type !== SLEEP_TYPE
        ) {
          continue;
        }

        const startRaw = extractXmlAttr(tag, "startDate");
        const endRaw = extractXmlAttr(tag, "endDate");
        const valueRaw = extractXmlAttr(tag, "value").trim();
        const unitRaw = extractXmlAttr(tag, "unit").trim().toLowerCase();

        const start = parseAppleHealthTimestamp(startRaw);
        if (!start) continue;

        if (type === STEP_TYPE) {
          const steps = finiteNum(valueRaw);
          if (steps === undefined || steps < 0 || !inWindow(p,start.date)) continue;
          const acc = getOrCreateDay(byDay, start.date);
          acc.steps += steps;
          acc.hasSteps = true;
          acc.recordCount += 1;
          totalRecords += 1;
        } else if (type === RESTING_HR_TYPE) {
          const hr = finiteNum(valueRaw);
          if (hr === undefined || hr <= 0 || !inWindow(p,start.date)) continue;
          const acc = getOrCreateDay(byDay, start.date);
          acc.hrSum += hr;
          acc.hrCount += 1;
          acc.recordCount += 1;
          totalRecords += 1;
        } else if (type === BODY_MASS_TYPE) {
          const mass = finiteNum(valueRaw);
          if (mass === undefined || mass <= 0 || !["kg","lb","lbs"].includes(unitRaw)|| !inWindow(p,start.date)) continue;
          const kg = unitRaw === "lb" || unitRaw === "lbs" ? mass * 0.45359237 : mass;
          if(p?.weights){
            p.weightCount++;
            if(p.weights.length<100)p.weights.push({date:start.date,ms:start.ms,value:mass,unit:unitRaw==="kg"?"kg":"lb",kg:round2(kg)});
          }
          const acc = getOrCreateDay(byDay, start.date);
          if (start.ms >= acc.weightMs) {
            acc.weightKg = round2(kg);
            acc.weightMs = start.ms;
          }
          acc.recordCount += 1;
          totalRecords += 1;
        } else if (type === SLEEP_TYPE) {
          if (!isAsleepValue(valueRaw)) continue;
          const end = parseAppleHealthTimestamp(endRaw);
          if (!end || end.ms <= start.ms) continue;
          const hours = (end.ms - start.ms) / 3_600_000;
          if (hours <= 0 || hours > 24 || !inWindow(p,end.date)) continue;
          // Credit overnight sleep to the wake-up day (`end.date`).
          const acc = getOrCreateDay(byDay, end.date);
          acc.sleepHours += hours;
          acc.hasSleep = true;
          acc.recordCount += 1;
          totalRecords += 1;
        }
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }

  const days: HealthDailySummary[] = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, acc]) => ({
      date,
      steps: acc.hasSteps ? Math.round(acc.steps) : undefined,
      sleepHours: acc.hasSleep ? round2(acc.sleepHours) : undefined,
      restingHr: acc.hrCount > 0 ? round1(acc.hrSum / acc.hrCount) : undefined,
      weightKg: acc.weightKg,
      recordCount: acc.recordCount,
    }));

  return { filePath: safePath, days, totalRecords };
}

/** Evaluate health threshold alerts on a single day's summary. */
export function evaluateHealthAlerts(day: HealthDailySummary, thresholds: HealthThresholds): string[] {
  const alerts: string[] = [];
  if (thresholds.minDailySteps > 0 && day.steps !== undefined && day.steps < thresholds.minDailySteps) {
    alerts.push(`步数偏低：${day.steps} 步（阈值 ${thresholds.minDailySteps} 步）`);
  }
  if (thresholds.minSleepHours > 0 && day.sleepHours !== undefined && day.sleepHours < thresholds.minSleepHours) {
    alerts.push(`睡眠不足：${day.sleepHours.toFixed(1)} 小时（阈值 ${thresholds.minSleepHours} 小时）`);
  }
  if (thresholds.maxRestingHr > 0 && day.restingHr !== undefined && day.restingHr > thresholds.maxRestingHr) {
    alerts.push(`静息心率偏高：${day.restingHr.toFixed(1)} bpm（阈值 ${thresholds.maxRestingHr} bpm）`);
  }
  return alerts;
}

// Use calendar days ending on the last day of the archive. Filter before
// selecting a metric so missing readings cannot pull older data into range.
export function healthWindow(days:HealthDailySummary[],count:number,end=days.at(-1)?.date) {
  if(!end)return;
  const ms=Date.parse(end+"T00:00:00Z");
  if(!Number.isFinite(ms)||!Number.isInteger(count)||count<1||count>90)throw Error("无效的归档日期或查询天数");
  const start=new Date(ms-(count-1)*86400000).toISOString().slice(0,10);
  return {start,end,items:days.filter(d=>d.date>=start&&d.date<=end)};
}

// instructionLimits makes a distinct HealthRequest for each turn. Never key
// this by account or filename. A shorter tool query gets its own projection,
// including its own 100-sample cap. Never promote it to a full-window receipt.
type Scan = {
  id:string;
  projections:Map<string,Projection>;
  parsed:Promise<ParsedAppleHealth>;
};
const turns=new WeakMap<HealthRequest,{version:string;full?:Scan}>();
function archiveVersion(rawPath:string,q:HealthRequest){
  const file=resolveAppleHealthXmlPath(rawPath);
  const s=fs.statSync(file,{bigint:true});
  return JSON.stringify([file,q.directory,q.start,q.end,q.days,q.metrics,q.includeMeasurements,
    ...[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String)]);
}
async function scopedMetric(rawPath:string,q:HealthRequest,metric:HealthMetricName,days:number){
  const version=archiveVersion(rawPath,q);
  const state=turns.get(q)??{version};
  const changed=()=>new Error("本次查询的健康归档已变化，请重新查询，避免合并不同版本的读数。");
  if(state.version!==version)throw changed();
  turns.set(q,state);
  const full=days===q.days;
  let scan=full?state.full:undefined;
  if(!scan){
    const projections=new Map<string,Projection>();
    for(const field of full?q.metrics:[metric]){
      projections.set(recordType[field],{metric:field,start:dateOffset(q.end,1-days),end:q.end,
        weightCount:0,weights:field==="weight"&&q.includeMeasurements?[]:undefined});
    }
    scan={id:randomUUID(),projections,parsed:parseAppleHealthXmlFile(rawPath,{projections})};
    if(full)state.full=scan;
  }
  try{
    const parsed=await scan.parsed;
    if(archiveVersion(rawPath,q)!==version)throw changed();
    return {parsed,projection:scan.projections.get(recordType[metric])!,snapshot:scan.id};
  }catch(error){
    if(state.full===scan)delete state.full;
    throw error;
  }
}

export const healthMethods:Record<HealthMetricName,string>={
  steps:"按记录起始日累加步数。",
  sleep:"仅累计 Asleep 睡眠阶段，按结束日（醒来日）归属，排除 InBed 和 Awake。",
  resting_hr:"同日静息心率先取日均值，再按记录日等权计算。",
  weight:"同日取最后一次称重，未记录日不插值。",
};

function dateOffset(end:string,offset:number){
  return new Date(Date.parse(end)+offset*86400000).toISOString().slice(0,10);
}

function metricEvidence(p:Projection,rows:{date:string;value:number}[],unit:string,pair?:number){
  const lines=[
    p.first?"本指标在 export.xml 中的首末记录为 "+p.first+" 至 "+p.last+"。":"本指标在 export.xml 中无有效记录。",
    healthMethods[p.metric]+" 区间均值按有记录的日期等权计算，缺失日不计为零。",
  ];
  const days=(Date.parse(p.end)-Date.parse(p.start))/86400000+1;
  const recorded=new Set(rows.map(r=>r.date));
  const missing=Array.from({length:days},(_,i)=>dateOffset(p.start,i)).filter(d=>!recorded.has(d));
  lines.push("缺失 "+missing.length+"/"+days+" 天"+(missing.length>0&&missing.length<=14?"（"+missing.join("、")+"）":"")+"。");
  if(pair&&days>=pair*2){
    for(const offset of [-pair,0]){
      const end=dateOffset(p.end,offset),start=dateOffset(end,1-pair);
      const part=rows.filter(r=>r.date>=start&&r.date<=end);
      lines.push(start+" ~ "+end+"，"+part.length+"/"+pair+" 天有记录，"+
        (part.length?"均值 "+round2(part.reduce((sum,r)=>sum+r.value,0)/part.length)+" "+unit:"无均值"));
    }
  }
  if(p.weights){
    lines.push("本次称重 "+p.weightCount+" 条，分布于 "+rows.length+" 天。"+
      (p.weightCount>p.weights.length?"仅展示文件中前 100 条，请缩短查询区间以核对明细。":""));
    for(const w of p.weights.slice().sort((a,b)=>a.date.localeCompare(b.date)||a.ms-b.ms))
      lines.push("称重 "+w.date+" "+w.value+" "+w.unit+(w.unit==="lb"?" = "+w.kg+" kg":""));
  }
  return lines;
}

function formatDayLine(day: HealthDailySummary): string {
  const parts = [
    day.steps !== undefined ? `步数 ${day.steps.toLocaleString("en-US")}` : "",
    day.sleepHours !== undefined ? `睡眠 ${day.sleepHours.toFixed(1)}h` : "",
    day.restingHr !== undefined ? `静息心率 ${day.restingHr.toFixed(1)} bpm` : "",
    day.weightKg !== undefined ? `体重 ${day.weightKg.toFixed(1)} kg` : "",
  ].filter(Boolean);
  return `- ${day.date}：${parts.join(" · ") || "无记录"}`;
}

function resolveThresholds(
  sourceConfig: Record<string, unknown>,
  pluginConfig: Record<string, unknown>,
): HealthThresholds {
  const minDailySteps = Math.max(
    0,
    finiteNum(sourceConfig.minDailySteps) ?? finiteNum(pluginConfig.minDailySteps) ?? DEFAULT_MIN_DAILY_STEPS,
  );
  const minSleepHours = Math.max(
    0,
    finiteNum(sourceConfig.minSleepHours) ?? finiteNum(pluginConfig.minSleepHours) ?? DEFAULT_MIN_SLEEP_HOURS,
  );
  const maxRestingHr = Math.max(
    0,
    finiteNum(sourceConfig.maxRestingHr) ?? finiteNum(pluginConfig.maxRestingHr) ?? DEFAULT_MAX_RESTING_HR,
  );
  return { minDailySteps, minSleepHours, maxRestingHr };
}

export async function fetchAppleHealthSourceItems(
  source: Pick<Source, "config">,
  pluginConfig: Record<string, unknown> = {},
): Promise<SourceItem[]> {
  const rawPath = str(source.config.path) || str(pluginConfig.exportPath);
  if (!rawPath) throw new Error(HEALTH_NOT_CONFIGURED);

  const parsed = await parseAppleHealthXmlFile(rawPath);
  if (!parsed.days.length) return [];

  const latest = parsed.days[parsed.days.length - 1];
  const thresholds = resolveThresholds(source.config, pluginConfig);
  const alerts = evaluateHealthAlerts(latest, thresholds);
  const alertOnly = Boolean(source.config.alertOnly);

  if (alertOnly && !alerts.length) return [];

  const kind = alerts.length ? "alert" : "daily";
  const summaryLines = [
    `日期：${latest.date}`,
    latest.steps !== undefined ? `步数：${latest.steps.toLocaleString("en-US")} 步` : "",
    latest.sleepHours !== undefined ? `睡眠：${latest.sleepHours.toFixed(1)} 小时` : "",
    latest.restingHr !== undefined ? `静息心率：${latest.restingHr.toFixed(1)} bpm` : "",
    latest.weightKg !== undefined ? `体重：${latest.weightKg.toFixed(1)} kg` : "",
    alerts.length ? `预警项：\n${alerts.map((a) => `- ${a}`).join("\n")}` : "各项指标均在目标阈值内。",
  ].filter(Boolean);

  return [
    {
      externalId: `health:${latest.date}:${kind}`,
      title: alerts.length
        ? `[健康预警] ${latest.date} · ${alerts[0]}`.slice(0, 200)
        : `[健康日报] ${latest.date} · 步数 ${latest.steps ?? "-"} / 睡眠 ${latest.sleepHours !== undefined ? `${latest.sleepHours.toFixed(1)}h` : "-"}`,
      url: "",
      abstract: summaryLines.join("\n"),
      publishedAt: `${latest.date}T00:00:00.000Z`,
    },
  ];
}

export function resolveToolHealthPath(context: Pick<PluginToolContext, "config" | "store">): string {
  const fromConfig = str(context.config.exportPath);
  if (fromConfig) return fromConfig;
  for (const source of context.store.listSources()) {
    if (source.type !== "apple_health") continue;
    const candidate = str(source.config.path);
    if (candidate) return candidate;
  }
  return "";
}

// Resolve the requested file independently of the plugin preference. Verify
// again immediately before each read, including when a source supplies the path.
export function matchesHealthExport(root:string,request:HealthRequest,configured:string){
  try{
    const directory=resolveContainedHealthFile(root,path.join(root,request.directory));
    const xml=resolveAppleHealthXmlPath(path.join(directory,"export.xml"),directory);
    return xml===resolveAppleHealthXmlPath(configured);
  }catch{return false;}
}

export async function testAppleHealthConnection(
  context: Pick<PluginToolContext, "config" | "store">,
): Promise<PluginTestResult> {
  const rawPath = resolveToolHealthPath(context);
  if (!rawPath) {
    return { ok: false, message: HEALTH_NOT_CONFIGURED };
  }
  try {
    const parsed = await parseAppleHealthXmlFile(rawPath);
    const latestDate = parsed.days.length ? parsed.days[parsed.days.length - 1].date : "无";
    return {
      ok: true,
      message: `Apple Health 归档可读：共解析 ${parsed.days.length} 天数据（${parsed.totalRecords} 条记录），最新日期 ${latestDate}。`,
      detail: {
        filePath: parsed.filePath,
        daysCount: parsed.days.length,
        totalRecords: parsed.totalRecords,
        latestDate,
      },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export const appleHealthPlugin: PluginManifest = {
  id: "apple_health",
  name: "Apple Health 健康归档",
  description:
    "流式解析 iOS 健康 App 导出的 export.xml，按日汇总步数、睡眠时长、静息心率与体重，并支持异常阈值预警与趋势查询。",
  icon: "❤️",
  category: "source",
  version: "1.0.0",
  defaultEnabled: false,
  value: "纯本地流式读取 Apple Health 导出文件，持续关注睡眠不足、活动量偏低与心率异常。",
  setupHint:
    "iPhone 健康 App → 点击右上角头像 → 导出所有健康数据 → 解压得到 export.xml，在设置里填入该文件或目录路径。",
  fields: [
    {
      key: "exportPath",
      label: "export.xml 路径",
      type: "path",
      placeholder: "D:\\Health\\apple_health_export\\export.xml",
      hint: "iOS 健康 App 导出的 export.xml 文件或所在目录。",
    },
    {
      key: "minDailySteps",
      label: "最低每日步数阈值",
      type: "number",
      default: DEFAULT_MIN_DAILY_STEPS,
      min: 0,
      max: 100_000,
    },
    {
      key: "minSleepHours",
      label: "最低睡眠时长（小时）",
      type: "number",
      default: DEFAULT_MIN_SLEEP_HOURS,
      min: 0,
      max: 24,
    },
    {
      key: "maxRestingHr",
      label: "静息心率上限（bpm）",
      type: "number",
      default: DEFAULT_MAX_RESTING_HR,
      min: 30,
      max: 200,
    },
  ],
  source: {
    types: ["apple_health"],
    label: "Apple Health 导出归档",
    description: "定期扫描本地 export.xml 最新一日健康指标，输出日报或异常阈值预警。",
    observe: "poll",
    sourceFields: [
      {
        key: "path",
        label: "export.xml 文件或目录",
        type: "path",
        required: true,
        placeholder: "D:\\Health\\apple_health_export",
      },
      {
        key: "minDailySteps",
        label: "最低每日步数",
        type: "number",
        default: DEFAULT_MIN_DAILY_STEPS,
        min: 0,
        max: 100_000,
      },
      {
        key: "minSleepHours",
        label: "最低睡眠时长（小时）",
        type: "number",
        default: DEFAULT_MIN_SLEEP_HOURS,
        min: 0,
        max: 24,
      },
      {
        key: "maxRestingHr",
        label: "静息心率上限（bpm）",
        type: "number",
        default: DEFAULT_MAX_RESTING_HR,
        min: 30,
        max: 200,
      },
      {
        key: "alertOnly",
        label: "仅在触发阈值预警时推送",
        type: "boolean",
        default: false,
      },
    ],
    fetch: ({ source, config }) => fetchAppleHealthSourceItems(source, config),
  },
  tools: [
    {
      name: "health_summary",
      label: "健康趋势汇总",
      description: "Summarize the last N days of Apple Health trends (steps, sleep hours, resting heart rate, weight) and threshold alerts.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          days: { type: "number", description: "Number of recent days to summarize (1-90, default 7)" },
        },
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const rawPath = resolveToolHealthPath(context);
        if (!rawPath) return toolFail(HEALTH_NOT_CONFIGURED);
        const daysCount = clampInt(args.days, 7, 1, 90);
        try {
          const parsed = await parseAppleHealthXmlFile(rawPath);
          if (!parsed.days.length) return toolOk("export.xml 中暂无可识别的健康指标记录。");

          const range=healthWindow(parsed.days,daysCount)!;
          const slice=range.items;
          const avg = (values: number[]): number | undefined =>
            values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;

          const avgSteps = avg(slice.map((d) => d.steps).filter((v): v is number => v !== undefined));
          const avgSleep = avg(slice.map((d) => d.sleepHours).filter((v): v is number => v !== undefined));
          const avgHr = avg(slice.map((d) => d.restingHr).filter((v): v is number => v !== undefined));
          const latest = slice[slice.length - 1];
          const thresholds = resolveThresholds({}, context.config);
          const alerts = evaluateHealthAlerts(latest, thresholds);

          const lines = [
            `Apple Health 归档最近 ${daysCount} 天趋势（${range.start} ~ ${range.end}，有数据 ${slice.length} 天，各项均值仅按有记录的日期计算）：`,
            avgSteps !== undefined ? `- 日均步数：${Math.round(avgSteps).toLocaleString("en-US")} 步` : "",
            avgSleep !== undefined ? `- 日均睡眠：${avgSleep.toFixed(1)} 小时` : "",
            avgHr !== undefined ? `- 平均静息心率：${avgHr.toFixed(1)} bpm` : "",
            alerts.length ? `- 最新一日（${latest.date}）预警：${alerts.join("；")}` : "",
            "",
            ...slice.map(formatDayLine),
          ].filter((line, i) => line !== "" || i > 0);
          return toolOk(lines.join("\n").trim());
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
    {
      name: "health_metrics",
      label: "查单项健康指标",
      description: "Query a specific Apple Health metric series: steps, sleep, resting_hr, or weight.",
      risk: "read",
      parameters: {
        type: "object",
        properties: {
          metric: {
            type: "string",
            enum: ["steps", "sleep", "resting_hr", "weight"],
            description: "Metric to inspect: steps | sleep | resting_hr | weight",
          },
          days: { type: "number", description: "Number of recent days (1-90, default 14)" },
        },
        required: ["metric"],
        additionalProperties: false,
      },
      execute: async (context, args) => {
        const rawPath = resolveToolHealthPath(context);
        if (!rawPath) return toolFail(HEALTH_NOT_CONFIGURED);

        const metric = str(args.metric) as HealthMetricName;
        const labels: Record<HealthMetricName, { name: string; unit: string; pick: (d: HealthDailySummary) => number | undefined }> = {
          steps: { name: "每日步数", unit: "步", pick: (d) => d.steps },
          sleep: { name: "睡眠时长", unit: "小时", pick: (d) => d.sleepHours },
          resting_hr: { name: "静息心率", unit: "bpm", pick: (d) => d.restingHr },
          weight: { name: "体重", unit: "kg", pick: (d) => d.weightKg },
        };
        const spec = labels[metric];
        const request=context.healthRequest;
        if (!Object.hasOwn(labels,metric)||request&&!request.metrics.includes(metric)) {
          return toolFail("不支持的 metric 参数：请使用 steps、sleep、resting_hr 或 weight。");
        }

        const daysCount = clampInt(args.days,request?.days??14,1,request?.days??90);
        try {
          const scope=request?await scopedMetric(rawPath,request,metric,daysCount):undefined;
          const projection=scope?.projection;
          const parsed=scope?.parsed??await parseAppleHealthXmlFile(rawPath);
          const range=healthWindow(parsed.days,daysCount,request?.end);
          if(!range)return toolOk("export.xml 中暂无可识别的健康指标记录。");
          const rows = range.items
            .map((d) => ({ date: d.date, value: spec.pick(d) }))
            .filter((r): r is { date: string; value: number } => r.value !== undefined);

          const evidence=projection?metricEvidence(projection,rows,spec.unit,request?.compareDays):[];
          if (!rows.length) return toolOk([`归档 ${range.start} ~ ${range.end} 内暂无「${spec.name}」记录。`,...evidence].join("\n"));
          const values = rows.map((r) => r.value);
          if(request&&scope&&projection?.first&&projection.last&&
              range.start===request.start&&range.end===request.end&&daysCount===request.days&&
              (!projection.weights||projection.weights.length===projection.weightCount))
            context.onHealthRead?.({snapshot:scope.snapshot,requested:[...request.metrics],metric,
              first:projection.first,last:projection.last,start:range.start,end:range.end,recorded:rows.length});
          const avg = values.reduce((a, b) => a + b, 0) / values.length;
          const min = Math.min(...values);
          const max = Math.max(...values);

          const lines = [
            `Apple Health「${spec.name}」${request?"指定区间":"归档最近"} ${daysCount} 天（${range.start} ~ ${range.end}，${rows.length} 天有记录，记录均值 ${request?round2(avg):round1(avg)} ${spec.unit}，范围 ${min} ~ ${max} ${spec.unit}）：`,
            ...evidence,
            ...rows.map((r) => `- ${r.date}：${r.value} ${spec.unit}`),
          ];
          return toolOk(lines.join("\n"));
        } catch (error) {
          return toolFail(error instanceof Error ? error.message : String(error));
        }
      },
    },
  ],
  workerInstructions:
    "【Apple Health 健康归档插件】\n" +
    "- 解读步数、睡眠时长与静息心率波动时结合连续多日趋势，避免仅凭单日数据下医学诊断结论。\n" +
    "- 可调用 health_summary 或 health_metrics 对比近一周至近两周基线，提供务实的作息与运动建议。",
  chatHint: "可读取本地 Apple Health export.xml 归档，查询步数、睡眠、静息心率与体重趋势并预警异常。",
  test: (context) => testAppleHealthConnection(context),
};
