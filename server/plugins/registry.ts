/**
 * The built-in plugin catalog.
 *
 * Plugins are ordinary TypeScript modules compiled into the server: that keeps
 * installation dependency-free while still giving every capability its own
 * manifest, config schema, tools and prompt fragment. The registry is the only
 * place that knows the full list, so adding a plugin means adding one import.
 */
import type { SourceType } from "../types.js";
import type { PluginManifest } from "./types.js";
import { arxivPlugin } from "./builtin/arxiv.js";
import { alipayPlugin } from "./builtin/alipay.js";
import { amapPlugin } from "./builtin/amap.js";
import { appleHealthPlugin } from "./builtin/apple-health.js";
import { caldavPlugin } from "./builtin/caldav.js";
import { calendarPlugin } from "./builtin/calendar.js";
import { corePlugin } from "./builtin/core.js";
import { dingtalkAppPlugin } from "./builtin/dingtalk-app.js";
import { evolutionPlugin } from "./builtin/evolution.js";
import { feishuPlugin } from "./builtin/feishu.js";
import { financeFxPlugin } from "./builtin/finance-fx.js";
import { asharePlugin } from "./builtin/ashare.js";
import { githubPlugin } from "./builtin/github.js";
import { gitlabPlugin } from "./builtin/gitlab.js";
import { hackernewsPlugin } from "./builtin/hackernews.js";
import { huggingfacePlugin } from "./builtin/huggingface.js";
import { imapMailPlugin } from "./builtin/imap-mail.js";
import { jiraPlugin } from "./builtin/jira.js";
import { linearPlugin } from "./builtin/linear.js";
import { mailArchivePlugin } from "./builtin/mail-archive.js";
import { notionPlugin } from "./builtin/notion.js";
import { npmPypiPlugin } from "./builtin/npm-pypi.js";
import { obsidianPlugin } from "./builtin/obsidian.js";
import { personalFinancePlugin } from "./builtin/personal-finance.js";
import { podcastPlugin } from "./builtin/podcast.js";
import { raindropPlugin } from "./builtin/raindrop.js";
import { readwisePlugin } from "./builtin/readwise.js";
import { redditPlugin } from "./builtin/reddit.js";
import { researchPlugin } from "./builtin/research.js";
import { rssPlugin } from "./builtin/rss.js";
import { scholarFeedsPlugin } from "./builtin/scholar-feeds.js";
import { sentryPlugin } from "./builtin/sentry.js";
import { slackAppPlugin } from "./builtin/slack-app.js";
import { steamPlugin } from "./builtin/steam.js";
import { telegramPlugin } from "./builtin/telegram.js";
import { ticktickPlugin } from "./builtin/ticktick.js";
import { todoistPlugin } from "./builtin/todoist.js";
import { uptimePlugin } from "./builtin/uptime.js";
import { v2exPlugin } from "./builtin/v2ex.js";
import { webPlugin } from "./builtin/web.js";
import { weatherPlugin } from "./builtin/weather.js";
import { webhookPlugin } from "./builtin/webhook.js";
import { webpageDiffPlugin } from "./builtin/webpage-diff.js";
import { wechatPlugin } from "./builtin/wechat.js";
import { wecomAppPlugin } from "./builtin/wecom-app.js";
import { youtubePlugin } from "./builtin/youtube.js";
import { yuquePlugin } from "./builtin/yuque.js";
import { rail12306Plugin } from "./builtin/rail12306.js";
import { travelPlugin } from "./builtin/travel.js";
import { meituanPlugin } from "./builtin/meituan.js";
import { dianpingPlugin } from "./builtin/dianping.js";
import { jdPlugin } from "./builtin/jd.js";
import { taobaoPlugin } from "./builtin/taobao.js";
import { bossPlugin } from "./builtin/boss.js";
import { maimaiPlugin } from "./builtin/maimai.js";
import { jobsFeedPlugin } from "./builtin/jobs-feed.js";
import { OFFICE_APP_PLUGINS } from "../apps/registry.js";

export const BUILTIN_PLUGINS: PluginManifest[] = [
  corePlugin,
  arxivPlugin,
  rssPlugin,
  calendarPlugin,
  githubPlugin,
  hackernewsPlugin,
  huggingfacePlugin,
  obsidianPlugin,
  youtubePlugin,
  redditPlugin,
  notionPlugin,
  mailArchivePlugin,
  weatherPlugin,
  v2exPlugin,
  todoistPlugin,
  financeFxPlugin,
  asharePlugin,
  amapPlugin,
  imapMailPlugin,
  ticktickPlugin,
  yuquePlugin,
  linearPlugin,
  raindropPlugin,
  readwisePlugin,
  caldavPlugin,
  npmPypiPlugin,
  uptimePlugin,
  gitlabPlugin,
  sentryPlugin,
  jiraPlugin,
  podcastPlugin,
  scholarFeedsPlugin,
  personalFinancePlugin,
  appleHealthPlugin,
  steamPlugin,
  webpageDiffPlugin,
  wechatPlugin,
  alipayPlugin,
  webhookPlugin,
  feishuPlugin,
  dingtalkAppPlugin,
  wecomAppPlugin,
  telegramPlugin,
  slackAppPlugin,
  webPlugin,
  researchPlugin,
  evolutionPlugin,
  // Life services: travel, food, shopping and jobs. Each plugin is honest
  // about whether it has a real API or only an official-link handoff.
  rail12306Plugin,
  travelPlugin,
  meituanPlugin,
  dianpingPlugin,
  jdPlugin,
  taobaoPlugin,
  bossPlugin,
  maimaiPlugin,
  jobsFeedPlugin,
  // First-party productivity apps (online docs / sheets / slides). Their tools
  // are the Agent-facing API for the office suite and are hot-toggleable here.
  ...OFFICE_APP_PLUGINS,
];

const sourceIndex = new Map<SourceType, PluginManifest>();
for (const plugin of BUILTIN_PLUGINS) {
  for (const type of plugin.source?.types ?? []) sourceIndex.set(type, plugin);
}

export function pluginForSourceType(type: string): PluginManifest | undefined {
  return sourceIndex.get(type as SourceType);
}

export function pluginById(id: string): PluginManifest | undefined {
  return BUILTIN_PLUGINS.find((plugin) => plugin.id === id);
}

/** Source types a plugin can create, flattened for the UI. */
export function pluginSourceTypes(): SourceType[] {
  return [...sourceIndex.keys()];
}
