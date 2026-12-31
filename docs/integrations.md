# 生活服务接入调研与实现（v0.33）

> 调研日期：2026-12-10。结论先行：**没有一家消费级平台向个人开发者开放“自动下单/自动投递”的完整 API。**
> Heron 按接入方式区分三类能力。
>
> 1. **公开查询**包括 12306 余票、Remotive 和 Arbeitnow 职位。
> 2. **授权会话和自建接口**包括京东、淘宝、BOSS 直聘和脉脉网页会话，以及可选的机酒和优惠数据接口。
> 3. **官方接力（handoff）**：没有消费者 API 的平台，只生成官方搜索/下单/投递链接，由用户本人在官方 App 完成。
>
> 任何一层都不会声称“已替你下单 / 已投递 / 已支付”，不会编造价格、库存、评分或职位。

## 1. 可行性矩阵

| 平台 | 消费者 API 现状 | 个人可用性 | Heron 实现 | 不能做什么 |
|---|---|---|---|---|
| 淘宝 / 天猫 | 本机商城网页 | 手机扫码登录 | 搜商品、查库存、按用户授权加购和提醒 |
| 京东 | 本机商城网页 | 手机扫码登录 | 搜商品、查库存、按用户授权加购和提醒 |
| 美团外卖 | 开放平台主要面向商家/ISV；订单消息需业务授权，没有消费者点餐 API | 个人基本不可用 | `meituan` 插件：按餐次到点提醒 + 美团外卖/搜索直达；可选自建优惠接口 | 代下单、查配送、伪造满减/配送费 |
| 大众点评 | 无面向个人的消费者 API；点评内容/商户接口在美团商家体系内 | 个人不可用 | `dianping` 插件：探店提醒 + 点评/美团搜索直达；可选自建优惠接口 | 抓取点评正文、伪造评分/人均、代订座 |
| 铁路 12306 | 无正式公开开发者 API；官网 `leftTicket` 余票查询为公开只读接口 | 免登录可查，可能限流 | `rail12306` 插件：站名解析、余票查询、按席别订阅有票提醒 | 自动锁票/占座/支付；官方 SLA |
| BOSS 直聘 | 无开放消费者 API；网页 `/wapi/` 为内部接口，需要登录态并受风控 | 仅浏览器会话；不稳定 | `boss` 插件：默认搜索接力；可选粘贴 Cookie 读取职位列表 | 自动投递、冒充沟通、稳定抓取 |
| 脉脉 | 无公开 API；浏览器登录态限制 | 个人不可用 | `maimai` 插件：搜索接力；可选自建 JSON 接口/Bearer Token | 自动加好友/发消息、抓取人脉图谱 |
| 携程 / Trip.com | 面向分销商/联盟的商务合作；没有个人自助实时价格 API | 需签约/申请 | `travel` 插件：每日查价提醒 + 携程/Trip.com/美团酒店直达；可选自建价格接口 | 伪造票价、自动占座/预订 |
| Remotive / Arbeitnow | 公开、免 Key 的 JSON 职位源 | 可直接使用 | `jobs_feed` 插件：关键词/地点/远程筛选、职位订阅 | 代投递、保证职位有效性 |

调研依据（外部资料，仅作事实参考）：

- [美团订单消息需要业务授权](https://developer.meituan.com/docs/msg/msg_wmoperng_e166a543-49a3-4ce2-8663-35f41ea8b415)
- [大众点评浏览器 API 的现状说明](https://github.com/cv-cat/DianpingApis)
- [12306 余票查询的公开实现](https://pypi.org/project/mcp-server-12306/)
- [BOSS 直聘网页接口需要浏览器会话](https://github.com/browser-use/browser-harness/blob/6d0ac1634325b8b042a1431ba0bf3b75b4fbb460/agent-workspace/domain-skills/BOSS-zhipin/job-search.md)
- [脉脉需要登录浏览器会话](https://github.com/jackwener/opencli/blob/aae6e823b4342f35115a6c86825d323dfc2ed83d/docs/adapters/browser/maimai.md)
- [Trip.com 联盟计划（面向内容/推广方，非下单 API）](https://sg.trip.com/ask/questions/trip.com-affiliate-program.html)

## 2. 四类功能与订阅模型

Heron 的“订阅”不是新造一套定时任务，而是复用既有 **Source → Event Box → Monitor → Task** 控制面：

| 功能 | 插件 / 来源类型 | 轮询产出 | 触发条件 |
|---|---|---|---|
| 机酒订阅 | `travel` / `flight_hotel`；`rail12306` / `rail12306` | 每日查价提醒、12306 有票班次、自建价格接口命中 | 到达提醒时间；指定席别余票 ≥ 阈值；价格 ≤ 预算 |
| 外卖订阅 | `meituan` / `meituan`；`dianping` / `dianping` | 餐次提醒、探店提醒、自建优惠接口命中 | 到达餐次时间；优惠 ≤ 预算 |
| 商品购买 | `taobao` / `taobao`、`jd` / `jd` | 登录后的商品网页 | 每日比价链接或补货监控，核对店铺和型号后按授权加购 |
| 求职订阅 | `boss` / `boss`；`maimai` / `maimai`；`jobs_feed` / `jobs_feed` | BOSS/脉脉搜索结果、公开职位源新职位 | 关键词/地点/远程/薪资过滤；发布时间在新鲜度窗口内 |

每条 Source 都带 `observe: "poll"`，由 scheduler 按既有节奏轮询；产出进入 Event Box 后按 active Monitor 路由成任务，失败不会影响历史任务。默认提醒时间是本地时区（产品主时区 Asia/Shanghai），同一天用 `externalId` 去重避免重复提醒。

### 2.1 使用路径

1. 左侧「生活订阅」或「插件」页启用对应插件。
2. 按所选来源配置访问方式。
   - 京东和淘宝分别在本机浏览器扫码登录。每日比价链接无需登录。
   - BOSS：可选粘贴浏览器 Cookie（内部接口，可能失效）；
   - 脉脉/机酒/优惠：可选自建 JSON 接口。
3. 在「生活订阅」创建订阅（路线/日期/席别、餐次、关键词/预算、职位关键词）。
4. 点「立即检查」验证一次；之后由后台轮询，命中后进入任务中心/通知中心。
5. 需要下单/投递时，Heron 只给出官方链接与清单，由用户本人完成。

### 2.2 自建 JSON 接口契约

机酒价格、外卖/点评优惠、脉脉职位支持“自带接口”（BYO），最小契约：

```json
{ "price": 399, "currency": "CNY", "title": "北京→上海 12-20", "url": "https://…", "note": "可选" }
```

也接受：

```json
{ "items": [ { "price": 399, "title": "…", "url": "https://…" } ] }
```

脉脉职位接口接受 `{ "jobs": [ { "title", "company", "location", "salary", "url" } ] }` 或 `{ "items": [...] }`。

## 3. 安全与边界

- **凭据只在插件配置里**：写入 `config.json`，`secret: true` 的字段不会通过 API 返回；worker 只经 Tool Gateway 调用。
- **网络层统一走 `pluginRequestText` / `pluginRequestJson`**：SSRF 校验、重定向逐跳校验、超时、限流与错误脱敏。
- **不自动下单/投递**：这是产品边界，不是权限开关。`risk: "external"` 的工具只生成官方链接。
- **不抓取点评正文、不绕过验证码**：无法接入就明确说明，不用假数据补齐。
- 只使用自己获授权的会话。BOSS 和脉脉的网页接口可能变化，读取失败时请核对登录状态。
- **价格/库存/职位是外部数据**：一律标注来源与“以官方页面为准”，避免模型把查询结果说成承诺。

## 4. 代码地图

| 文件 | 作用 |
|---|---|
| `server/plugins/builtin/life/kit.ts` | 时间、链接、12306 解析、职位源和价格接口 |
| `server/plugins/builtin/rail12306.ts` | 12306 余票查询与车票订阅 |
| `server/plugins/builtin/travel.ts` | 机票/酒店提醒与自建价格接口 |
| `server/plugins/builtin/meituan.ts` / `dianping.ts` | 外卖/探店提醒与官方接力 |
| `server/plugins/builtin/jd.ts` / `taobao.ts` | 网页商品搜索、每日提醒、补货与授权加购 |
| `server/plugins/builtin/boss.ts` / `maimai.ts` | 求职搜索接力和可选会话/自建接口 |
| `server/plugins/builtin/jobs-feed.ts` | Remotive/Arbeitnow 公开职位源 |
| `web/src/LifeWorkspace.tsx` | 四类订阅的创建、检查、删除与结果入口 |
| `tests/life-plugins.test.ts` | 官方链接、12306 解析、职位源与插件注册回归 |

## 5. 验证

```bash
node --import tsx --test tests/life-plugins.test.ts
npm run typecheck
npm run build
```

回归覆盖：淘宝/京东签名稳定性与响应归一化、12306 站名/余票解析、官方链接、公开职位源合并过滤、全部新增 source type 均已注册插件。
