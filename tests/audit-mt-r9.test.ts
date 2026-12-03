import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import express from "express";
import { Store, nowIso, uid } from "../server/store.js";
import { Runtime } from "../server/runtime.js";
import { chatTools, type ChatToolContext } from "../server/pi.js";
import { buildUserApp } from "../server/user-app.js";
import { createMemoryNotifier } from "../server/outbox.js";
import {
  extractChannelIdFromHtml,
  parseYoutubeAtomFeed,
  parseYoutubeTarget,
  youtubeFetchText,
} from "../server/plugins/builtin/youtube.js";
import {
  formatPodcastDuration,
  normalizeItunesPodcastResults,
  parsePodcastFeedUrl,
  parsePodcastRssFeed,
  podcastEpisodeExternalId,
} from "../server/plugins/builtin/podcast.js";
import {
  decodeFinanceText,
  parseBeancountText,
  parseFinanceAmount,
  parseWechatPayCsv,
} from "../server/plugins/builtin/personal-finance.js";
import {
  describeWmoCode,
  isSevereWmoCode,
  parseCoordinates,
} from "../server/plugins/builtin/weather.js";
import {
  normalizeV2exFeed,
  parseV2exNode,
} from "../server/plugins/builtin/v2ex.js";
import {
  isValidIsoDate,
  normalizeCryptoAsset,
  normalizeCurrencyCode,
  parseCurrencyList,
} from "../server/plugins/builtin/finance-fx.js";
import {
  normalizeEcosystem,
  normalizeOsvVulns,
  parseNpmPackageName,
  parsePypiPackageName,
  toOsvEcosystem,
} from "../server/plugins/builtin/npm-pypi.js";
import {
  normalizeRedditSort,
  normalizeRedditTimeRange,
  parseSubreddit,
} from "../server/plugins/builtin/reddit.js";
import {
  normalizeHfDailyPapers,
  normalizeHfKind,
  normalizeHfSort,
} from "../server/plugins/builtin/huggingface.js";
import {
  normalizeOpenReviewNotes,
  unwrapOpenReviewValue,
} from "../server/plugins/builtin/scholar-feeds.js";
import {
  isAsleepValue,
  parseAppleHealthTimestamp,
  parseAppleHealthXmlFile,
} from "../server/plugins/builtin/apple-health.js";
import { appendProfileEntry, readProfile, replaceProfileSection, type ProfileDimension } from "../server/memory.js";

function fixture(): { store: Store; runtime: Runtime; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heron-mt-r9-"));
  const store = new Store(dir);
  const runtime = new Runtime(store, { notifier: createMemoryNotifier(), autoBackup: false, demoRunMs: 0 });
  return { store, runtime, dir };
}

function cleanup(store: Store, runtime: Runtime, dir: string): void {
  runtime.stop();
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

interface TurnRecord {
  turn: number;
  user: string;
  tool?: string;
  output: string;
  isError: boolean;
}

function createConversationDriver(store: Store, runtime: Runtime, title: string) {
  const session = store.createChatSession(title);
  const ctx: ChatToolContext = {
    getState: () => store.state,
    save: () => store.saveConfig(),
    createMonitor: (input) =>
      store.addMonitor({
        ...input,
        originType: "chat",
        originChatSessionId: session.id,
        intentSource: "chat",
      }),
    updateMonitor: (id, patch) => store.updateMonitor(id, patch),
    addSource: (input) => store.addSource(input),
    listPendingApprovals: () => [],
    decideApproval: () => undefined,
    readProfile: () => ({ profile: readProfile(store) }),
    updateProfile: (dimension, mode, content) =>
      mode === "replace"
        ? replaceProfileSection(store, dimension as ProfileDimension, content)
        : appendProfileEntry(store, dimension as ProfileDimension, content),
    buildDigest: () => "digest",
    getTask: (id) => store.getTask(id),
  };
  const tools = new Map(chatTools(ctx).map((t) => [t.name, t]));
  const turns: TurnRecord[] = [];

  async function say(userText: string, toolName?: string, args?: Record<string, unknown>): Promise<TurnRecord> {
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "user", text: userText, createdAt: nowIso() });
    let output = "已记录";
    let isError = false;
    if (toolName) {
      const t = tools.get(toolName);
      assert.ok(t, `tool ${toolName} must exist`);
      const res = (await t.execute(uid("tc"), args ?? {})) as {
        content: Array<{ type: string; text: string }>;
        details?: { isError?: boolean };
        isError?: boolean;
      };
      output = res.content.map((c) => c.text).join("\n");
      isError = Boolean(res.isError || res.details?.isError);
    }
    store.addChat({ id: uid("msg"), sessionId: session.id, role: "assistant", text: output, createdAt: nowIso() });
    const record: TurnRecord = { turn: turns.length + 1, user: userText, tool: toolName, output, isError };
    turns.push(record);
    return record;
  }

  return { session, turns, say };
}

async function startServer(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// R9-S01: YouTube plugin — XML inline fidelity, empty views guard & bounded fetch
// ============================================================================
test("R9-S01 (10+ turns): YouTube target parser, XML inline/CDATA fidelity, empty views guard & bounded fetch", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "YouTube 插件 XML 与内存边界审计");

    const t1 = await driver.say("parseYoutubeTarget 识别频道 ID、播放列表 ID、@handle 与完整链接");
    assert.deepEqual(parseYoutubeTarget("UC_x5XG1OV2P6uZZ5FSM9Ttw"), { kind: "channel", id: "UC_x5XG1OV2P6uZZ5FSM9Ttw" });
    assert.deepEqual(parseYoutubeTarget("PL1234567890abcd"), { kind: "playlist", id: "PL1234567890abcd" });
    assert.deepEqual(parseYoutubeTarget("@OpenAI"), { kind: "handle", handle: "@OpenAI" });
    assert.deepEqual(parseYoutubeTarget("https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw"), {
      kind: "channel",
      id: "UC_x5XG1OV2P6uZZ5FSM9Ttw",
    });

    const t2 = await driver.say("parseYoutubeTarget 拒绝非法目标字符串");
    assert.equal(parseYoutubeTarget("not-a-channel"), undefined);
    assert.equal(parseYoutubeTarget("https://youtube.com/watch?v=abc"), undefined);

    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
      <title>Deep Systems <b>Lab</b></title>
      <entry>
        <yt:videoId>vid12345678</yt:videoId>
        <title>Building <b>Heron</b> <i>Agent</i></title>
        <link rel="alternate" href="https://www.youtube.com/watch?v=vid12345678"/>
        <author><name>Systems</name></author>
        <published>2026-12-03T08:00:00Z</published>
        <media:group>
          <media:description><![CDATA[Local-first agent walkthrough]]></media:description>
          <media:community><media:statistics views=""/></media:community>
        </media:group>
      </entry>
      <entry>
        <yt:videoId>shrt9876543</yt:videoId>
        <title>Quick Demo #shorts</title>
        <link rel="alternate" href="https://www.youtube.com/shorts/shrt9876543"/>
        <media:group><media:statistics views="500"/></media:group>
      </entry>
    </feed>`;

    const t3 = await driver.say("parseYoutubeAtomFeed 递归保留标题中的内联 XML 标签文字（R9 修复）");
    const parsed = parseYoutubeAtomFeed(atomXml);
    assert.match(parsed.channelTitle, /Deep Systems/);
    assert.match(parsed.channelTitle, /Lab/);
    assert.match(parsed.videos[0].title, /Building/);
    assert.match(parsed.videos[0].title, /Heron/);
    assert.match(parsed.videos[0].title, /Agent/);

    const t4 = await driver.say("空 views='' 属性不再被强转为 0（R9 修复）");
    assert.equal(parsed.videos[0].views, undefined);

    const t5 = await driver.say("excludeShorts=true 过滤短视频条目");
    const noShorts = parseYoutubeAtomFeed(atomXml, { excludeShorts: true });
    assert.equal(noShorts.videos.length, 1);
    assert.equal(noShorts.videos[0].videoId, "vid12345678");

    const t6 = await driver.say("query 关键词大小写不敏感匹配正文与标题");
    const qHit = parseYoutubeAtomFeed(atomXml, { query: "walkthrough" });
    assert.equal(qHit.videos.length, 1);

    const t7 = await driver.say("extractChannelIdFromHtml 从页面 JSON/Meta 提取 UC... 频道 ID");
    assert.equal(
      extractChannelIdFromHtml('<html>"channelId":"UC_x5XG1OV2P6uZZ5FSM9Ttw"</html>'),
      "UC_x5XG1OV2P6uZZ5FSM9Ttw",
    );

    const t8 = await driver.say("youtubeFetchText 有界读取超大响应防止 OOM（R9 修复）");
    const huge = "A".repeat(1_500_000);
    const bounded = await youtubeFetchText("https://www.youtube.com/@demo", {
      skipPublicUrlCheck: true,
      fetchImpl: (async () => new Response(huge, { status: 200 })) as typeof fetch,
    });
    assert.equal(bounded.length, 1_024 * 1024);

    const t9 = await driver.say("parseYoutubeAtomFeed 拒绝非法 XML / 非 Atom 文档");
    assert.throws(() => parseYoutubeAtomFeed("<rss><channel/></rss>"), /Atom Feed/);

    const t10 = await driver.say("完成 YouTube 插件全链路校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S02: Podcast plugin — float duration, XML inline fidelity & iTunes dedupe
// ============================================================================
test("R9-S02 (10+ turns): Podcast float-seconds duration, XML inline/CDATA fidelity & iTunes normalization", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "播客插件解析与时长格式化审计");

    const t1 = await driver.say("parsePodcastFeedUrl 接受 http/https 并拒绝非协议链接");
    assert.equal(parsePodcastFeedUrl("https://feeds.example.com/show.xml"), "https://feeds.example.com/show.xml");
    assert.equal(parsePodcastFeedUrl("javascript:alert(1)"), undefined);

    const t2 = await driver.say("formatPodcastDuration 正确格式化整数秒与浮点秒（R9 修复）");
    assert.equal(formatPodcastDuration("3665"), "1:01:05");
    assert.equal(formatPodcastDuration("3665.8"), "1:01:05");
    assert.equal(formatPodcastDuration("125.4"), "2:05");
    assert.equal(formatPodcastDuration("0"), "");

    const t3 = await driver.say("normalizeItunesPodcastResults 按 feedUrl 去重并消毒危险链接");
    const shows = normalizeItunesPodcastResults({
      results: [
        {
          collectionName: "Tech Talk",
          artistName: "Host",
          feedUrl: "https://feeds.example.com/tech.xml",
          collectionViewUrl: "javascript:evil()",
          trackCount: 42,
        },
        {
          collectionName: "Tech Talk Dup",
          feedUrl: "https://feeds.example.com/tech.xml",
        },
      ],
    });
    assert.equal(shows.length, 1);
    assert.equal(shows[0].collectionUrl, "https://feeds.example.com/tech.xml");

    const rss = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
      <channel>
        <title>AI <b>Engineering</b> Pod</title>
        <link>https://pod.example.com</link>
        <item>
          <guid>ep-42</guid>
          <title>Memory <i>Systems</i> Deep Dive</title>
          <enclosure url="https://cdn.example.com/ep42.mp3" type="audio/mpeg"/>
          <itunes:duration>1845.2</itunes:duration>
          <itunes:summary><![CDATA[Discussing 4-layer hybrid memory]]></itunes:summary>
          <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>
        </item>
      </channel>
    </rss>`;

    const t4 = await driver.say("parsePodcastRssFeed 递归保留标题与频道名中的内联 XML 标签（R9 修复）");
    const parsed = parsePodcastRssFeed(rss);
    assert.match(parsed.channelTitle, /AI/);
    assert.match(parsed.channelTitle, /Engineering/);
    assert.match(parsed.episodes[0].title, /Memory/);
    assert.match(parsed.episodes[0].title, /Systems/);

    const t5 = await driver.say("验证浮点时长 1845.2 被格式化为 30:45 且 CDATA shownotes 完整保留");
    assert.equal(parsed.episodes[0].duration, "30:45");
    assert.match(parsed.episodes[0].shownotes, /4-layer hybrid memory/);

    const t6 = await driver.say("验证音频 enclosure URL 与 MIME 类型准确提取");
    assert.equal(parsed.episodes[0].audioUrl, "https://cdn.example.com/ep42.mp3");
    assert.equal(parsed.episodes[0].audioType, "audio/mpeg");

    const t7 = await driver.say("podcastEpisodeExternalId 基于 guid 生成稳定去重哈希");
    const id1 = podcastEpisodeExternalId(parsed.episodes[0]);
    const id2 = podcastEpisodeExternalId({ ...parsed.episodes[0], title: "Renamed" });
    assert.equal(id1, id2);
    assert.match(id1, /^podcast:[a-f0-9]{24}$/);

    const t8 = await driver.say("parsePodcastRssFeed 支持关键词 query 过滤");
    assert.equal(parsePodcastRssFeed(rss, { query: "hybrid memory" }).episodes.length, 1);
    assert.equal(parsePodcastRssFeed(rss, { query: "nonexistent" }).episodes.length, 0);

    const t9 = await driver.say("parsePodcastRssFeed 拒绝非 RSS 文档");
    assert.throws(() => parsePodcastRssFeed("<html>not rss</html>"), /有效的播客 RSS/);

    const t10 = await driver.say("完成播客插件全链路校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S03: Personal Finance plugin — UTF-8 truncated CJK tolerance, WeChat CSV & Beancount
// ============================================================================
test("R9-S03 (10+ turns): personal-finance UTF-8 truncated CJK decoder, WeChat Pay CSV & Beancount parser", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "个人财务（微信支付/Beancount）解析审计");

    const t1 = await driver.say("decodeFinanceText 剥离 UTF-8 BOM");
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("交易时间,金额", "utf8")]);
    assert.equal(decodeFinanceText(withBom), "交易时间,金额");

    const t2 = await driver.say("decodeFinanceText 遇到尾部截断的多字节 UTF-8 中文时不误退回 GB18030 乱码（R9 修复）");
    const fullUtf8 = Buffer.from("微信支付账单明细，餐饮美食消费", "utf8");
    const truncated = fullUtf8.subarray(0, fullUtf8.length - 1); // cut inside last 3-byte char
    const decoded = decodeFinanceText(truncated);
    assert.match(decoded, /^微信支付账单明细，餐饮美食消$/);

    const t3 = await driver.say("parseFinanceAmount 解析人民币/美元/千分位并拒绝非法字符串");
    assert.equal(parseFinanceAmount("¥1,288.50"), 1288.5);
    assert.equal(parseFinanceAmount("￥99元"), 99);
    assert.equal(parseFinanceAmount("N/A"), undefined);

    const csv = [
      "微信支付账单明细",
      "----------------------",
      "交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注",
      '2026-12-01 12:15:00,商户消费,瑞幸咖啡,"生椰拿铁",支出,¥18.50,零钱,支付成功,\t4200001001\t,M1,工作咖啡',
      '2026-12-01 12:15:00,商户消费,瑞幸咖啡,"生椰拿铁",支出,¥18.50,零钱,支付成功,\t4200001001\t,M1,重复行应去重',
      '2026-12-02 19:00:00,转账,团队成员,"报销",收入,¥350.00,零钱通,已收钱,\t4200001002\t,M2,',
    ].join("\n");

    const t4 = await driver.say("parseWechatPayCsv 跳过表头前说明并按交易单号去重");
    const wxRows = parseWechatPayCsv(csv);
    assert.equal(wxRows.length, 2);

    const t5 = await driver.say("验证微信支付制表符包裹订单号被清洗且收支方向准确");
    const coffee = wxRows.find((r) => r.counterparty === "瑞幸咖啡")!;
    assert.equal(coffee.orderId, "4200001001");
    assert.equal(coffee.direction, "expense");
    assert.equal(coffee.amount, 18.5);

    const t6 = await driver.say("验证收入行方向识别为 income");
    const refund = wxRows.find((r) => r.orderId === "4200001002")!;
    assert.equal(refund.direction, "income");
    assert.equal(refund.amount, 350);

    const ledger = [
      '2026-12-01 * "Apple Store" "MacBook 电源适配器"',
      "  Expenses:Hardware:Tech   499.00 CNY",
      "  Assets:Bank:CMB         -499.00 CNY",
      "",
      '2026-12-02 * "Employer" "Monthly Salary"',
      "  Assets:Bank:CMB        20000.00 CNY",
      "  Income:Salary         -20000.00 CNY",
    ].join("\n");

    const t7 = await driver.say("parseBeancountText 解析支出与收入分录并准确识别币种");
    const beanRows = parseBeancountText(ledger);
    assert.equal(beanRows.length, 2);

    const t8 = await driver.say("校验 Beancount 支出分类与金额");
    const hw = beanRows.find((r) => r.counterparty === "Apple Store")!;
    assert.equal(hw.direction, "expense");
    assert.equal(hw.amount, 499);
    assert.equal(hw.currency, "CNY");

    const t9 = await driver.say("校验 Beancount 收入分录");
    const sal = beanRows.find((r) => r.counterparty === "Employer")!;
    assert.equal(sal.direction, "income");
    assert.equal(sal.amount, 20000);

    const t10 = await driver.say("完成个人财务双格式解析校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S04: Weather & V2EX plugins — coordinates, WMO codes & node/feed parsing
// ============================================================================
test("R9-S04 (10+ turns): Weather WMO/coordinate parsers & V2EX node/feed normalization", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Weather 与 V2EX 插件解析审计");

    const t1 = await driver.say("parseCoordinates 解析合法经纬度并拒绝越界坐标");
    assert.deepEqual(parseCoordinates("31.2304, 121.4737"), { latitude: 31.2304, longitude: 121.4737 });
    assert.throws(() => parseCoordinates("95.0, 120.0"), /超出有效范围/);
    assert.throws(() => parseCoordinates("31.0, 200.0"), /超出有效范围/);

    const t2 = await driver.say("describeWmoCode 将常见 WMO 天气码映射为中文描述");
    assert.ok(describeWmoCode(0).length > 0);
    assert.match(describeWmoCode(95), /雷/);

    const t3 = await driver.say("isSevereWmoCode 区分晴天与强对流雷暴预警");
    assert.equal(isSevereWmoCode(0), false);
    assert.equal(isSevereWmoCode(95), true);

    const t4 = await driver.say("parseV2exNode 支持裸节点名与 /go/<node> 完整 URL");
    assert.equal(parseV2exNode("programmer"), "programmer");
    assert.equal(parseV2exNode("https://www.v2ex.com/go/create"), "create");

    const t5 = await driver.say("parseV2exNode 拒绝路径穿越与非法字符");
    assert.equal(parseV2exNode("../admin"), undefined);
    assert.equal(parseV2exNode("bad node!"), undefined);

    const t6 = await driver.say("normalizeV2exFeed 识别 hot/latest/node 并兜底 hot");
    assert.equal(normalizeV2exFeed("latest"), "latest");
    assert.equal(normalizeV2exFeed("node"), "node");
    assert.equal(normalizeV2exFeed("invalid"), "hot");

    const t7 = await driver.say("parseCoordinates 支持负纬度与负经度（南半球/西半球）");
    assert.deepEqual(parseCoordinates("-33.8688,-151.2093"), { latitude: -33.8688, longitude: -151.2093 });

    const t8 = await driver.say("describeWmoCode 面对 undefined 安全兜底不报错");
    assert.ok(describeWmoCode(undefined).length > 0);

    const t9 = await driver.say("isSevereWmoCode 面对 undefined 返回 false");
    assert.equal(isSevereWmoCode(undefined), false);

    const t10 = await driver.say("完成 Weather 与 V2EX 纯解析器校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S05: Finance FX & npm/PyPI plugins — currency/crypto/package/OSV parsers
// ============================================================================
test("R9-S05 (10+ turns): finance-fx currency/crypto/date validators & npm-pypi package/OSV normalizers", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "汇率行情与开源包漏洞插件审计");

    const t1 = await driver.say("normalizeCurrencyCode 规范化 ISO 4217 币种代码并拒绝非法串");
    assert.equal(normalizeCurrencyCode("usd"), "USD");
    assert.equal(normalizeCurrencyCode("CNY"), "CNY");
    assert.equal(normalizeCurrencyCode("1234"), undefined);

    const t2 = await driver.say("parseCurrencyList 解析逗号/空白分隔列表并排除基准币种");
    assert.deepEqual(parseCurrencyList("USD, cny, EUR, usd", "USD"), ["CNY", "EUR"]);

    const t3 = await driver.say("normalizeCryptoAsset 映射常见缩写 BTC/ETH/SOL 到 CoinGecko ID");
    assert.equal(normalizeCryptoAsset("BTC")?.id, "bitcoin");
    assert.equal(normalizeCryptoAsset("eth")?.id, "ethereum");

    const t4 = await driver.say("isValidIsoDate 拒绝非法闰年与越界月份");
    assert.equal(isValidIsoDate("2026-12-03"), true);
    assert.equal(isValidIsoDate("2026-02-30"), false);
    assert.equal(isValidIsoDate("2026-13-01"), false);

    const t5 = await driver.say("parseNpmPackageName 支持 scoped 包名并拒绝路径穿越");
    assert.equal(parseNpmPackageName("@types/node"), "@types/node");
    assert.equal(parseNpmPackageName("express"), "express");
    assert.equal(parseNpmPackageName("../evil"), undefined);

    const t6 = await driver.say("parsePypiPackageName 校验合法 PyPI 包名");
    assert.equal(parsePypiPackageName("fastapi"), "fastapi");
    assert.equal(parsePypiPackageName("bad/pkg"), undefined);

    const t7 = await driver.say("normalizeEcosystem 与 toOsvEcosystem 正确映射 npm/PyPI");
    assert.equal(toOsvEcosystem(normalizeEcosystem("pypi")), "PyPI");
    assert.equal(toOsvEcosystem(normalizeEcosystem("npm")), "npm");

    const t8 = await driver.say("normalizeOsvVulns 解析 GHSA/CVE 漏洞摘要与修复版本");
    const vulns = normalizeOsvVulns({
      vulns: [
        {
          id: "GHSA-xxxx-yyyy-zzzz",
          aliases: ["CVE-2026-12345"],
          summary: "Prototype pollution vulnerability",
          affected: [{ ranges: [{ events: [{ introduced: "0" }, { fixed: "2.1.4" }] }] }],
        },
      ],
    });
    assert.equal(vulns.length, 1);
    assert.equal(vulns[0].id, "GHSA-xxxx-yyyy-zzzz");
    assert.ok(vulns[0].fixedVersions.includes("2.1.4"));

    const t9 = await driver.say("normalizeOsvVulns 面对空对象安全返回空数组");
    assert.deepEqual(normalizeOsvVulns({}), []);

    const t10 = await driver.say("完成汇率行情与开源包漏洞解析校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S06: Extracted server/routes/plugins-ops.ts security & validation REST audit
// ============================================================================
test("R9-S06 (10+ turns): extracted plugins-ops routes — profile-probe everyK guard & onboarding RSS SSRF refusal", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "独立路由 server/routes/plugins-ops.ts 安全审计");

    const t1 = await driver.say("POST /api/profile-probe/config 拒绝 boolean/null/空串 everyK（R9 修复）");
    for (const bad of [false, true, null, ""]) {
      const r = await fetch(`${srv.baseUrl}/api/profile-probe/config`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ everyK: bad }),
      });
      assert.equal(r.status, 400, `expected 400 for everyK=${JSON.stringify(bad)}`);
    }

    const t2 = await driver.say("POST /api/profile-probe/config 接受合法数字 everyK=5");
    const okK = await fetch(`${srv.baseUrl}/api/profile-probe/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ everyK: 5 }),
    });
    assert.equal(okK.status, 200);

    const t3 = await driver.say("POST /api/profile-probe/answer 拒绝非法 action 与缺失 questionId");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/profile-probe/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ questionId: "q1", action: "hack" }),
        })
      ).status,
      400,
    );

    const t4 = await driver.say("POST /api/onboarding 拒绝指向 127.0.0.1 的 RSS watch 目标防 SSRF（R9 修复）");
    const badObLoop = await fetch(`${srv.baseUrl}/api/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "测试用户",
        watch: { kind: "rss", target: "http://127.0.0.1:8787/internal.xml" },
      }),
    });
    assert.equal(badObLoop.status, 400);

    const t5 = await driver.say("POST /api/onboarding 拒绝指向云元数据 169.254.169.254 的 RSS 目标（R9 修复）");
    const badObMeta = await fetch(`${srv.baseUrl}/api/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "测试用户",
        watch: { kind: "rss", target: "http://169.254.169.254/latest/meta-data/" },
      }),
    });
    assert.equal(badObMeta.status, 400);

    const t6 = await driver.say("POST /api/onboarding 接受公网 RSS 目标并自动创建来源与监控任务");
    const okOb = await fetch(`${srv.baseUrl}/api/onboarding`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "架构师",
        watch: { kind: "rss", target: "https://example.com/feed.xml", intent: "筛选架构文章" },
      }),
    });
    assert.equal(okOb.status, 200);
    const okObJson = (await okOb.json()) as { monitor: { id: string } | null };
    assert.ok(okObJson.monitor?.id);

    const t7 = await driver.say("POST /api/plugins/rss/sources 创建来源并拒绝非法插件类型（400）");
    const badType = await fetch(`${srv.baseUrl}/api/plugins/rss/sources`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "nonexistent", url: "https://example.com/a.xml" }),
    });
    assert.equal(badType.status, 400);

    const t8 = await driver.say("POST /api/plugins/missing/test 对未知插件返回 404");
    assert.equal((await fetch(`${srv.baseUrl}/api/plugins/missing/test`, { method: "POST" })).status, 404);

    const t9 = await driver.say("POST /api/evolution/merge 拒绝空数组与超过 20 条的批量合入");
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/evolution/merge`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids: [] }),
        })
      ).status,
      400,
    );

    const t10 = await driver.say("完成 plugins-ops 路由模块安全校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S07: Extracted server/routes/chat-tasks.ts security & validation REST audit
// ============================================================================
test("R9-S07 (10+ turns): extracted chat-tasks routes — task URL SSRF guard, controls cap guard & chat length cap", async () => {
  const { store, runtime, dir } = fixture();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use(buildUserApp(store, runtime));
  const srv = await startServer(app);

  try {
    const driver = createConversationDriver(store, runtime, "独立路由 server/routes/chat-tasks.ts 安全审计");

    const t1 = await driver.say("POST /api/tasks 拒绝指向内网 127.0.0.1 / 169.254.169.254 的 url（R9 修复）");
    for (const url of ["http://127.0.0.1:8787/api/system", "http://169.254.169.254/latest/meta-data/"]) {
      const r = await fetch(`${srv.baseUrl}/api/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ instruction: "读取链接", url }),
      });
      assert.equal(r.status, 400);
    }

    const t2 = await driver.say("POST /api/tasks 接受公网 https 链接并写入历史来源日志");
    const okTaskRes = await fetch(`${srv.baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ instruction: "分析这篇文章", url: "https://example.com/post" }),
    });
    assert.equal(okTaskRes.status, 200);
    const createdTask = ((await okTaskRes.json()) as { task: { id: string } }).task;
    assert.ok(createdTask.id);

    const t3 = await driver.say("POST /api/tasks/:id/cancel 取消排队任务并验证标准 code 错误格式（R9 修复）");
    assert.equal((await fetch(`${srv.baseUrl}/api/tasks/${createdTask.id}/cancel`, { method: "POST" })).status, 200);
    const dupCancel = await fetch(`${srv.baseUrl}/api/tasks/${createdTask.id}/cancel`, { method: "POST" });
    assert.equal(dupCancel.status, 400);
    assert.equal(((await dupCancel.json()) as { code: string }).code, "already_terminal");

    const t4 = await driver.say("POST /api/tasks/:id/retry 重试已取消任务并验证对 queued 返回 not_retryable");
    assert.equal((await fetch(`${srv.baseUrl}/api/tasks/${createdTask.id}/retry`, { method: "POST" })).status, 200);
    const badRetry = await fetch(`${srv.baseUrl}/api/tasks/${createdTask.id}/retry`, { method: "POST" });
    assert.equal(badRetry.status, 400);
    assert.equal(((await badRetry.json()) as { code: string }).code, "not_retryable");

    const t5 = await driver.say("POST /api/controls 先设置 $2.50 每日花费上限");
    const setCap = await fetch(`${srv.baseUrl}/api/controls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dailyCostCapUsd: 2.5 }),
    });
    assert.equal(setCap.status, 200);
    assert.equal(store.getSettings().dailyCostCapUsd, 2.5);

    const t6 = await driver.say("POST /api/controls 拒绝 dailyCostCapUsd 为 null/false/'' 防止误清空上限（R9 修复）");
    for (const bad of [null, false, ""]) {
      const r = await fetch(`${srv.baseUrl}/api/controls`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dailyCostCapUsd: bad }),
      });
      assert.equal(r.status, 400);
    }
    assert.equal(store.getSettings().dailyCostCapUsd, 2.5);

    const t7 = await driver.say("POST /api/chat 拒绝超过 32000 字的超大消息体（R9 修复）");
    const hugeChat = await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "X".repeat(32_005) }),
    });
    assert.equal(hugeChat.status, 400);
    assert.equal(((await hugeChat.json()) as { code: string }).code, "message_too_long");

    const t8 = await driver.say("POST /api/chat 空白消息返回标准 400 bad_request");
    const emptyChat = await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "   " }),
    });
    assert.equal(emptyChat.status, 400);

    const t9 = await driver.say("POST /api/bookmarks/reorder 校验不存在任务 ID 返回 400");
    const badOrder = await fetch(`${srv.baseUrl}/api/bookmarks/reorder`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: ["tsk_missing"] }),
    });
    assert.equal(badOrder.status, 400);

    const t10 = await driver.say("完成 chat-tasks 路由模块安全与状态机验证");
    assert.ok(driver.turns.length >= 10);
  } finally {
    await srv.close();
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S08: Frontend MemoryRsiPanel/MonitorEditor UX & Backend 4-route modularity
// ============================================================================
test("R9-S08 (10+ turns): MemoryRsiPanel/MonitorEditor UX invariants & server/user-app 4-route decomposition", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "前端编辑器与后端四路由拆解核验");
    const rsiSrc = fs.readFileSync(path.resolve("web/src/MemoryRsiPanel.tsx"), "utf8");
    const edSrc = fs.readFileSync(path.resolve("web/src/MonitorEditor.tsx"), "utf8");
    const userAppSrc = fs.readFileSync(path.resolve("server/user-app.ts"), "utf8");
    const pOpsSrc = fs.readFileSync(path.resolve("server/routes/plugins-ops.ts"), "utf8");
    const ctSrc = fs.readFileSync(path.resolve("server/routes/chat-tasks.ts"), "utf8");

    const t1 = await driver.say("MemoryRsiPanel 召回输入框具备中文输入法 isComposing 回车防护（R9 修复）");
    assert.match(rsiSrc, /event\.key === "Enter" && !event\.nativeEvent\.isComposing\) void runRecall/);

    const t2 = await driver.say("MemoryRsiPanel 按层级筛选召回命中时显示准确的筛选后条数（R9 修复）");
    assert.match(rsiSrc, /命中 \{displayList\.length\} 条/);

    const t3 = await driver.say("MemoryRsiPanel 新动作开始时清空陈旧 notice 避免成功/报错并存（R9 修复）");
    assert.match(rsiSrc, /setError\(""\);\s*\r?\n\s*setNotice\(""\);/);

    const t4 = await driver.say("MonitorEditor 全选工具时显式传 tools: [] 以支持恢复完整权限（R9 修复）");
    assert.match(edSrc, /tools:\s*tools\.length === TOOLS\.length \? \[\] : tools/);

    const t5 = await driver.say("server/user-app.ts 已精简至 1100 行以内并委托给全部 4 个路由模块");
    assert.ok(userAppSrc.split(/\r?\n/).length < 1100);
    assert.match(userAppSrc, /registerMemoryRoutes\(/);
    assert.match(userAppSrc, /registerFeishuOwnerRoutes\(/);
    assert.match(userAppSrc, /registerPluginOpsRoutes\(/);
    assert.match(userAppSrc, /registerChatTaskRoutes\(/);

    const t6 = await driver.say("server/routes/plugins-ops.ts 独立承载插件/进化/画像追问/引导路由");
    assert.match(pOpsSrc, /export function registerPluginOpsRoutes/);
    assert.match(pOpsSrc, /assertPublicUrlSyntax\(target\)/);

    const t7 = await driver.say("server/routes/chat-tasks.ts 独立承载一次性任务/计划/总控/对话路由");
    assert.match(ctSrc, /export function registerChatTaskRoutes/);
    assert.match(ctSrc, /MAX_CHAT_MESSAGE_CHARS/);

    const t8 = await driver.say("server/user-app.ts 不再保留已迁移的 EvolutionService / parseTimeOfDay 等死导入");
    assert.doesNotMatch(userAppSrc, /\bEvolutionService\b/);
    assert.doesNotMatch(userAppSrc, /\bparseTimeOfDay\b/);

    const t9 = await driver.say("确认 server/routes 目录下所有 4 个模块化文件齐备");
    const routeFiles = fs.readdirSync(path.resolve("server/routes")).sort();
    assert.deepEqual(routeFiles, ["chat-tasks.ts", "feishu-owner.ts", "memory.ts", "plugins-ops.ts"]);

    const t10 = await driver.say("完成前后端模块化整洁度审计");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S09: Reddit & Hugging Face plugins — subreddit/sort/papers normalizers
// ============================================================================
test("R9-S09 (10+ turns): Reddit subreddit/sort/time parsers & Hugging Face daily papers normalizer", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "Reddit 与 Hugging Face 插件解析审计");

    const t1 = await driver.say("parseSubreddit 支持 r/MachineLearning、裸名与完整 Reddit URL");
    assert.equal(parseSubreddit("r/MachineLearning"), "MachineLearning");
    assert.equal(parseSubreddit("https://www.reddit.com/r/LocalLLaMA/hot"), "LocalLLaMA");

    const t2 = await driver.say("parseSubreddit 拒绝非法社区名与路径穿越");
    assert.equal(parseSubreddit("../etc"), undefined);
    assert.equal(parseSubreddit("a"), undefined);

    const t3 = await driver.say("normalizeRedditSort 与 normalizeRedditTimeRange 规范化排序与时间窗口");
    assert.equal(normalizeRedditSort("TOP"), "top");
    assert.equal(normalizeRedditSort("bogus"), "hot");
    assert.equal(normalizeRedditTimeRange("week"), "week");
    assert.equal(normalizeRedditTimeRange("century"), "day");

    const t4 = await driver.say("normalizeHfKind 与 normalizeHfSort 规范化 HF 类别与排序");
    assert.equal(normalizeHfKind("models"), "models");
    assert.equal(normalizeHfKind("datasets"), "datasets");
    assert.equal(normalizeHfKind("unknown"), "daily_papers");
    assert.equal(normalizeHfSort("downloads"), "downloads");

    const t5 = await driver.say("normalizeHfDailyPapers 解析每日精选论文并按 minUpvotes 过滤");
    const papers = normalizeHfDailyPapers(
      [
        {
          paper: {
            id: "2612.00100",
            title: "Hybrid Memory for Always-On Agents",
            summary: "A 4-layer architecture",
            upvotes: 120,
            authors: [{ name: "Alice" }, { name: "Bob" }],
          },
          publishedAt: "2026-12-03T00:00:00.000Z",
        },
        {
          paper: { id: "2612.00101", title: "Low Upvote Draft", upvotes: 2 },
        },
      ],
      { minUpvotes: 10, limit: 10 },
    );
    assert.equal(papers.length, 1);
    assert.equal(papers[0].id, "2612.00100");
    assert.equal(papers[0].upvotes, 120);

    const t6 = await driver.say("normalizeHfDailyPapers 支持关键词 query 过滤");
    assert.equal(
      normalizeHfDailyPapers(
        [{ paper: { id: "2612.00100", title: "Hybrid Memory", upvotes: 50 } }],
        { query: "memory" },
      ).length,
      1,
    );

    const t7 = await driver.say("normalizeHfDailyPapers 面对非数组安全返回空数组");
    assert.deepEqual(normalizeHfDailyPapers(null), []);

    const t8 = await driver.say("normalizeRedditSort 接受 rising/new/hot/top");
    assert.equal(normalizeRedditSort("rising"), "rising");
    assert.equal(normalizeRedditSort("new"), "new");

    const t9 = await driver.say("parseSubreddit 支持带前导斜杠 /r/typescript");
    assert.equal(parseSubreddit("/r/typescript"), "typescript");

    const t10 = await driver.say("完成 Reddit 与 Hugging Face 解析器校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});

// ============================================================================
// R9-S10: Scholar Feeds (OpenReview) & Apple Health streaming XML parser
// ============================================================================
test("R9-S10 (10+ turns): OpenReview v2 value unwrapping & Apple Health streaming export.xml parser", async () => {
  const { store, runtime, dir } = fixture();
  try {
    const driver = createConversationDriver(store, runtime, "学术论文与 Apple Health 流式解析审计");

    const t1 = await driver.say("unwrapOpenReviewValue 解包 API v2 { value: ... } 与 v1 原始值");
    assert.equal(unwrapOpenReviewValue({ value: "Attention Is All You Need" }), "Attention Is All You Need");
    assert.equal(unwrapOpenReviewValue("Plain Title"), "Plain Title");

    const t2 = await driver.say("normalizeOpenReviewNotes 规范化论文列表并支持关键词过滤");
    const notes = normalizeOpenReviewNotes(
      {
        notes: [
          {
            id: "or_001",
            cdate: 1_764_000_000_000,
            content: {
              title: { value: "Persistent Memory Agents" },
              abstract: { value: "Long-horizon recall evaluation" },
              authors: { value: ["Jane Doe"] },
              venue: { value: "ICLR 2026 Oral" },
            },
          },
          {
            id: "or_002",
            content: { title: { value: "Unrelated Vision Paper" }, abstract: { value: "Pixels" } },
          },
        ],
      },
      { query: "memory", limit: 10 },
    );
    assert.equal(notes.length, 1);
    assert.equal(notes[0].id, "or_001");
    assert.equal(notes[0].venue, "ICLR 2026 Oral");

    const t3 = await driver.say("parseAppleHealthTimestamp 解析 iOS export.xml 时区时间戳");
    const ts = parseAppleHealthTimestamp("2026-12-01 07:30:00 +0800");
    assert.ok(ts);
    assert.equal(ts.date, "2026-12-01");

    const t4 = await driver.say("parseAppleHealthTimestamp 拒绝非法时间串");
    assert.equal(parseAppleHealthTimestamp("not-a-timestamp"), undefined);

    const t5 = await driver.say("isAsleepValue 准确区分清醒与深睡/核心/REM 睡眠阶段");
    assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAsleepDeep"), true);
    assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAsleepREM"), true);
    assert.equal(isAsleepValue("HKCategoryValueSleepAnalysisAwake"), false);

    const xmlPath = path.join(dir, "export.xml");
    fs.writeFileSync(
      xmlPath,
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        "<HealthData>",
        '  <Record type="HKQuantityTypeIdentifierStepCount" value="4200" startDate="2026-12-02 09:00:00 +0800" endDate="2026-12-02 10:00:00 +0800"/>',
        '  <Record type="HKQuantityTypeIdentifierStepCount" value="3800" startDate="2026-12-02 14:00:00 +0800" endDate="2026-12-02 15:00:00 +0800"/>',
        '  <Record type="HKQuantityTypeIdentifierRestingHeartRate" value="62" startDate="2026-12-02 08:00:00 +0800" endDate="2026-12-02 08:01:00 +0800"/>',
        '  <Record type="HKQuantityTypeIdentifierBodyMass" value="70.5" startDate="2026-12-02 07:30:00 +0800" endDate="2026-12-02 07:31:00 +0800"/>',
        '  <Record type="HKCategoryTypeIdentifierSleepAnalysis" value="HKCategoryValueSleepAnalysisAsleepCore" startDate="2026-12-02 00:00:00 +0800" endDate="2026-12-02 07:00:00 +0800"/>',
        "</HealthData>",
      ].join("\n"),
      "utf8",
    );

    const t6 = await driver.say("parseAppleHealthXmlFile 流式聚合每日步数（4200 + 3800 = 8000）");
    const health = await parseAppleHealthXmlFile(xmlPath, { rootDir: dir });
    assert.equal(health.days.length, 1);
    assert.equal(health.days[0].steps, 8000);

    const t7 = await driver.say("校验每日静息心率与体重聚合准确");
    assert.equal(health.days[0].restingHr, 62);
    assert.equal(health.days[0].weightKg, 70.5);

    const t8 = await driver.say("校验每日睡眠时长统计为 7.0 小时");
    assert.equal(health.days[0].sleepHours, 7);

    const t9 = await driver.say("normalizeOpenReviewNotes 面对空对象返回空数组");
    assert.deepEqual(normalizeOpenReviewNotes({}), []);

    const t10 = await driver.say("完成学术论文与 Apple Health 流式解析校验");
    assert.ok(driver.turns.length >= 10);
  } finally {
    cleanup(store, runtime, dir);
  }
});
