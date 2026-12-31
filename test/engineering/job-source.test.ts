import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Source } from "../../server/types.js";
import type { Store } from "../../server/store.js";
import { bossPlugin, fetchBossSource } from "../../server/plugins/builtin/boss.js";
import { maimaiPlugin, fetchMaimaiSource } from "../../server/plugins/builtin/maimai.js";
import { bossJobUrl, bossSearchUrl, jobLinkLabel, jobSourceUrl, maimaiSearchUrl, monitorHandoff, searchBossJobs } from "../../server/plugins/builtin/life/kit.js";
import { formatMatchedJobMarkdown, inspectUserResume, scoreJobAgainstResume } from "../../server/resume.js";

const args = { keyword: "数据架构师", city: "北京" };
const profile = "合成样本\n求职意向：云平台工程师、检索工程师、系统分析师\n求职城市：北京\n工作年限：3 年\n专业技能：Python、SQL";
const local = (resumeSummary = profile) => ({
  config: { plugins: { jobs_feed: { config: { resumeSummary } } } },
  getSettings: () => ({}), defaultFilesDir: () => undefined,
}) as unknown as Store;
const feed = "https://93.184.216.34/synthetic-jobs";
const fake = (body: unknown) => (async () => Response.json(body)) as typeof fetch;
const source = (minMatchScore = 0) => ({ config: { ...args, minMatchScore } }) as Source;
const channels = [
  { id: "boss", plugin: bossPlugin, poll: fetchBossSource, config: { feedUrl: feed }, handoff: "boss_apply_handoff" },
  { id: "maimai", plugin: maimaiPlugin, poll: fetchMaimaiSource, config: { apiUrl: feed }, handoff: "maimai_outreach_handoff" },
] as const;
const vacancy = { title: args.keyword, company: "Example", tags: ["SQL"] };

for (const { id, plugin, poll, config, handoff } of channels) {
  const call = async (name: string, input: Record<string, unknown>, store = local(), cfg: Record<string, unknown> = {}) => {
    const result = await plugin.tools!.find(t => t.name === name)!.execute!({ store, config: cfg, pluginId: id }, input);
    assert.equal(result.isError, false);
    return result.content[0].text;
  };
  test(id + " explicit fallback keeps the requested role even when absent from the profile", async (t: TestContext) => {
    const http = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected request"); });
    const ctx = local();
    const result = await call(id + "_resume_match", { ...args, keyword: "  数据架构师 " }, ctx);
    assert.match(result, /未配置.*未联系/);
    assert.match(result, /本人在官方渠道确认/);
    assert.match(result, /「数据架构师」感兴趣/);
    assert.doesNotMatch(result, /云平台工程师|系统分析师|【\d+分|已投递|已发送/);
    const urls = result.match(/https?:\/\/\S+/g) ?? [];
    assert.deepEqual(urls, id === "boss" ? [bossSearchUrl(args.keyword, args.city)] :
      [maimaiSearchUrl("数据架构师 北京"), maimaiSearchUrl("数据架构师 内推 北京")]);
    const defaults = await call(id + "_resume_match", { keyword: "  " }, ctx);
    assert.equal(defaults, await call(id + "_resume_match", {}, ctx));
    assert.equal(defaults.match(/### 方向/g)?.length, 3);
    const manual = await call(handoff, args, ctx);
    assert.match(manual, /检索入口（非岗位详情）/);
    assert.doesNotMatch(manual, /投递直达|已发送|已投递/);
    const [reminder] = await poll(source(), {}, ctx);
    assert.match(reminder.abstract!, /未配置.*检索入口/);
    assert.match(reminder.abstract!, /本人在官方渠道确认/);
    assert.doesNotMatch(reminder.abstract!, id === "boss" ? /maimai\.cn/ : /zhipin\.com/);
    assert.equal(http.mock.callCount(), 0);
  });

  test(id + " missing city cannot unlock a match notification or establish a mismatch", async () => {
    const body = { jobs: [vacancy] };
    const [item] = await poll(source(), config, local(), fake(body));
    assert.match(item.title, /地点未提供/);
    assert.match(item.abstract!, /需核实是否符合城市偏好/);
    assert.match(item.abstract!, /检索入口（非岗位详情）/);
    assert.doesNotMatch(item.abstract!, /工作地点匹配|不在简历偏好城市|投递直达/);
    assert.deepEqual(await poll(source(55), config, local(), fake(body)), []);
    const url = id === "boss" ? bossJobUrl("xyz") : "https://maimai.cn/jobs/xyz";
    const [match] = await poll(source(55), config, local(), fake([{ ...vacancy, url, location: "北京" }]));
    assert.equal(match.url, url);
    assert.match(match.abstract!, /工作地点匹配（北京）/);
    assert.doesNotMatch(match.abstract!, /检索入口/);
    const [other] = await poll(source(), config, local(), fake([{ ...vacancy, location: "南京" }]));
    assert.match(other.abstract!, /不在简历偏好城市/);
  });

  test(id + " raw search, matching and scheduled rows distinguish a search URL from a vacancy", async t => {
    const http = t.mock.method(globalThis, "fetch", async (url: string) => {
      assert.equal(String(url), feed);
      return Response.json([null, {}, vacancy]);
    });
    for (const store of [local(""), local()]) {
      const text = await call(id + "_search", args, store, config);
      assert.match(text, /地点未提供/);
      assert.match(text, /检索入口（非岗位详情）/);
      assert.doesNotMatch(text, /官方投递直达|工作地点匹配/);
      const rows = await poll(source(), config, store, fake([null, {}, vacancy]));
      assert.equal(rows.length, 1);
      assert.match(rows[0].abstract!, /检索入口（非岗位详情）/);
    }
    assert.equal(http.mock.callCount(), 2);
  });

  test(id + " a parse failure or an explicit failure cannot become an empty or successful result", async () => {
    for (const payload of [{}, [null, { title: "  " }], { ok: false, jobs: [] },
        { error: "DO_NOT_ECHO", jobs: [vacancy] }, { success: false, jobs: [vacancy] }]) {
      await assert.rejects(poll(source(), config, local(), fake(payload)), (e: Error) => {
        assert.doesNotMatch(e.message, /DO_NOT_ECHO/);
        return true;
      });
    }
    assert.deepEqual(await poll(source(), config, local(), fake({ jobs: [] })), []);
  });
}

test("local monitor defaults require the same running task, event, source, role and city", () => {
  const resume = { targetRoles: ["后端开发"], preferredCities: ["杭州"] };
  for (const platform of ["boss", "maimai"] as const) {
    const url = platform === "boss" ? bossSearchUrl("后端开发", "杭州") : maimaiSearchUrl("后端开发 杭州");
    const task = { status:"running", eventId:"evt", runId:"run", sourceId:"src", monitorId:"m", triggerKind:"monitor",
      externalId:platform+"-handoff:2026-12-22:后端开发:杭州", url };
    const monitor = { enabled:true, sourceIds:["another","src"] };
    const s = { type:platform, id:"src", config:{} };
    const ctx = { taskId:"task", taskUrl:url, monitorId:"m", runId:"run", pluginId:platform, store:{
      getTask:()=>task, getMonitor:()=>monitor, getSource:()=>s,
    } as unknown as Store,config:{} };
    const expected = { keyword:"后端开发",city:"杭州" };
    const stale = (r: ReturnType<typeof monitorHandoff>) => assert.ok(r && "error" in r);
    assert.deepEqual(monitorHandoff(ctx, platform, "", resume), expected);
    assert.deepEqual(monitorHandoff(ctx, platform, "杭州", resume), expected);
    assert.equal(monitorHandoff(ctx, platform === "boss" ? "maimai" : "boss", "", resume), undefined);
    stale(monitorHandoff(ctx, platform, "北京", resume));
    stale(monitorHandoff(ctx, platform, "", { ...resume, targetRoles:["其他方向"] }));
    task.status = "done";
    stale(monitorHandoff(ctx, platform, "", resume));
    task.status = "running";
    monitor.sourceIds = ["another"];
    stale(monitorHandoff(ctx, platform, "", resume));
  }
});

test("session responses without a BOSS encrypted identifier cannot manufacture a detail link", async () => {
  const query = (zpData: unknown) => searchBossJobs({ ...args, cookie: "synthetic", skipPublicUrlCheck: true, fetchImpl: fake({ zpData }) });
  for (const data of [{}, { jobList: [{}] }, { ok: false, jobList: [] }]) await assert.rejects(query(data));
  assert.deepEqual(await query({ jobList: [] }), []);
  const [unverified, invalid, actual] = await query({ jobList: [
    {}, { jobName: "数据分析", jobId: "abc" }, { jobName: "应用开发", encryptJobId: "bad/id" },
    { jobName: "应用开发", encryptJobID: "aBc_12", cityName: "上海" },
  ] });
  for (const job of [unverified, invalid]) {
    assert.equal(job.url, bossSearchUrl(args.keyword, args.city));
    assert.equal(job.location, "地点未提供");
  }
  assert.equal(actual.url, bossJobUrl("aBc_12"));
  assert.equal(actual.location, "上海");
  assert.equal(jobLinkLabel(actual.url), "岗位详情");
});

test("Maimai session keeps failed and empty receipts distinct in scheduled handoffs", async () => {
  const poll = (data: unknown) => fetchMaimaiSource(source(), { sessionCookie: "synthetic" }, local(), fake({ data }));
  for (const data of [{}, { jobs: [null] }, { jobs: [{}] }, { error: "DO_NOT_ECHO", jobs: [] }]) {
    const [bad] = await poll(data);
    assert.match(bad.abstract!, /读取失败/);
    assert.doesNotMatch(bad.abstract!, /未配置|DO_NOT_ECHO/);
  }
  assert.match((await poll({ jobs: [] }))[0].abstract!, /未读到匹配职位/);
  const [ok] = await poll({ list: [{ job: { position: "开发", company: "Example" } }] });
  assert.match(ok.title, /地点未提供/);
  assert.match(ok.abstract!, /检索入口（非岗位详情）/);
});

test("only known details get that label, and missing public job links stay missing", () => {
  for (const raw of ["javascript:bad", "https://", "https://x@invalid.example/1", "http://bad host", "https://invalid.example/<x>"]) {
    assert.equal(jobSourceUrl(raw, "fallback"), "fallback");
  }
  assert.equal(jobLinkLabel("https://www.zhipin.com.example.org/job_detail/abc.html"), "来源链接");
  assert.equal(jobLinkLabel("https://www.zhipin.com/web/geek/job?query=x"), "检索入口（非岗位详情）");
  const cv = inspectUserResume(local()).profile!;
  const m = scoreJobAgainstResume({ ...vacancy, source: "arbeitnow", url: "", location: "地点未提供", id: "1" }, cv);
  assert.match(formatMatchedJobMarkdown(m), /职位链接\*\*：未提供/);
  assert.doesNotMatch(formatMatchedJobMarkdown(m), /官方投递直达/);
});
