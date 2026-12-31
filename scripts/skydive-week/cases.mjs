// Hand-authored before inference. Four consecutive two-hour blocks per day.
// Digits address the six activity surfaces below. The model never sees this file.
import assert from "node:assert/strict";
const catalog = {
  data: ["excel.exe", "工作簿"],
  writing: ["winword.exe", "文档"],
  research: ["chrome.exe", "资料库"],
  planning: ["notion.exe", "看板"],
  messaging: ["feishu.exe", "团队"],
  meeting: ["ms-teams.exe", "协作空间"],
  slides: ["powerpnt.exe", "演示文稿"],
  coding: ["code.exe", "编辑器"],
  debugging: ["windowsterminal.exe", "控制台"],
  review: ["githubdesktop.exe", "Changes"],
  design: ["figma.exe", "工作区"],
  learning: ["msedge.exe", "课堂"],
  unknown: ["chrome.exe", "工作区"],
};
const definitions = [
  [
    "D1",
    "零售 · 双仓补货与缺货复盘",
    "多项稳定习惯",
    "0123 3104 2013 5101 0142 3140 2015",
    [
      "data|双仓库存周转|北仓 3.1 天，南仓 8.6 天|可售库存 / 七日销量",
      "planning|到货看板|拆单复核|锁定临期库存",
      "messaging|华南补货协同群|南仓的调拨单还缺签收回执|今晚 18 点之前补齐吗",
      "writing|缺货分析第二版|本周缺口来自两条运力受限的线路。|建议将晚班截单提前半小时。",
      "meeting|运营与承运商例会|仓配 · 陈组长|采购 · 陆专员",
      "slides|周转提升提案|拆分安全库存和促销备货|两周验证补货阈值",
    ],
  ],
  [
    "D2",
    "研发 · 支付回调故障与回归",
    "单日集中排障",
    "0121 1231 4444 1021 5123 3121 0325",
    [
      "research|支付网关回调协议|重放窗口与幂等令牌|异步重试的指数退避",
      "coding|callback.ts|const receipt = await ledger.get(id);|if (receipt) return receipt.status;",
      "review|idempotency.ts|return createOrder(input)|return findOrCreate(input.id)",
      "messaging|收银台值班群|补丁已在灰度环境生效|能帮忙核对一下回调数量吗",
      "debugging|callback.spec.ts|AssertionError: duplicate transfer, expected 1 got 2|at retryPayment (queue.ts:186)",
      "writing|回调事故复盘|重试和正常回调在同一时刻进入队列。|补充重复交付的集成测试。",
    ],
  ],
  [
    "D3",
    "咨询 · 竞争分析与路演交接",
    "周中角色切换",
    "0010 1011 0102 2233 3434 4545 5525",
    [
      "research|智能零售行业案例|门店自助结算设备渗透率|渠道经销与租赁模式对比",
      "data|门店成本敏感性|租赁比自购首年低 18%|门店数 × 设备单价",
      "writing|客户访谈纪要|多数门店仍希望保留人工兜底。|维护成本在第二年上升。",
      "slides|经营委员会汇报|先试点四家门店|第六周核对运营指标",
      "design|路演封面与图标|门店平面图|透明度 85%",
      "meeting|客户提案评审|顾问 · 孙经理|客户 · 运营负责人",
    ],
  ],
  [
    "D4",
    "培训 · 课程开发与远程答疑",
    "不足 20 分钟的短日",
    "0201 3343 1210 5553 1202 3043 0124",
    [
      "learning|仓库消防基础|安全出口检查|单元 3 / 8",
      "slides|新员工安全培训|到岗检查清单|现场演练路线",
      "writing|讲师手册|先演示设备断电，再让学员复述次序。|讲解时间控制在八分钟内。",
      "meeting|远程答疑直播间|学员 · 第三组|讲师 · 值班主管",
      "messaging|学员互助群|下次测评的截止日期是哪一天|周三中午之前提交即可",
      "unknown|正在打开共享资料| | ",
    ],
    [2, 4, 6],
  ],
  [
    "D5",
    "投研 · 数据核对与临时尽调",
    "高频干扰与并列活动",
    "1023 4012 1320 1302 2041 1304 0231",
    [
      "data|递延收入分地区拆解|北区同比增长 12.7%|当期确认 / 合同负债",
      "research|公开披露检索|年度报告第七节|收入确认会计政策",
      "writing|内部纪要|服务收入按履约进度分期确认。|地区口径调整后重新计算。",
      "meeting|渠道调研连线|分析员 · 许|访谈嘉宾 · 渠道负责人",
      "messaging|研究组|请只整理公开披露的信息|核对后给我发个消息",
      "slides|行业月报|合同负债变动|渠道增量分解",
    ],
    [],
    [3, 7],
  ],
  [
    "D6",
    "交付 · 客户迁移与验收",
    "零散观测与空白证据",
    "0111 1222 5525 2333 5555 3444 5045",
    [
      "planning|上线批次|冻结增量数据|演练只读切换",
      "coding|migrate.ts|const rows = await source.batch(100);|await target.upsert(rows);",
      "debugging|migration dry run|TimeoutError: waiting for replica|at awaitSync (replicate.ts:92)",
      "review|cutover.ts|switchAllTenants()|switchPilotGroup()",
      "writing|验收流程记录|切换前核对源端记录总数。|保留抽样核验的结果供客户确认。",
      "unknown|远程工作区| | ",
    ],
    [2, 4, 6],
  ],
  [
    "H1",
    "制造 · 来料异常追溯",
    "日常核算与临时专项混合",
    "0310 2015 0410 2034 5102 1320 0140",
    [
      "data|铝材批次抽检|厚度超差 3 件|缺陷数 / 抽检件数",
      "writing|工艺变更申请|偏差集中在同一台压延设备。|将换辊后首件列入抽检清单。",
      "research|工艺文件中心|冷轧板材厚度公差|首件检查操作规范",
      "messaging|供应商质量群|新一批炉号已经补录了吗|刚同步了入库清单",
      "meeting|供应商纠正措施会|工艺 · 王工|质检 · 刘工",
      "planning|问题闭环|复测异常炉号|核对退料批次",
    ],
  ],
  [
    "H2",
    "品牌 · 新品包装视觉改版",
    "同一窗口多任务穿插",
    "0103 4101 5011 1202 3104 4015 0140",
    [
      "design|礼盒正反面展开图|烫金字标|圆角 12 px",
      "messaging|新品工作室|新版包装还缺一个小规格的刀版|我先改一下背面的条码",
      "research|包装图库|再生纸纤维纹理|低饱和印刷色样",
      "meeting|品牌周评|创意 · 于|包装工程 · 周",
      "slides|包装评审方案|正面信息层级|工艺和交付时间",
      "planning|打样与印刷|确认色样|寄送实物样品",
    ],
  ],
  [
    "H3",
    "法务运营 · 供应商条款交接",
    "三种短期职责轮换",
    "0011 1101 2223 2332 3343 4454 5515",
    [
      "research|供应商文件检索|交货条款对照版本|历史订单补充约定",
      "writing|条款差异表说明|各版本的送达方式存在差别。|按采购批次标注适用日期。",
      "meeting|业务条款澄清|采购 · 甲组|合约支持 · 乙组",
      "messaging|交付协调群|旧版的附件不要再传了|我在共享区更新了版本号",
      "planning|签收与归档|收齐回执|核对附件编号",
      "data|条款复核完成度|待补录 12 条|已核验行数 / 总条数",
    ],
  ],
  [
    "H4",
    "数据平台 · 指标口径变更",
    "集中开发与灰度回滚",
    "0120 1200 3403 0440 5021 0102 2014",
    [
      "coding|cohort.sql|SELECT account_id, min(event_time)|FROM events GROUP BY account_id;",
      "data|新老口径并列|次日留存差 0.8 个百分点|活跃人数 / 新增人数",
      "review|metrics.sql|count(user_key)|count(distinct user_key)",
      "debugging|daily-refresh|KeyError: missing partition dt|at materialize (job.py:71)",
      "messaging|数据消费方|看板今晚先用旧口径|等核完历史分区再切换",
      "writing|留存指标变更记录|用户按首次有效访问日分组。|重跑时忽略测试租户。",
    ],
  ],
  [
    "H5",
    "展会 · 多语物料与现场支持",
    "短日和单次峰值",
    "0210 3333 1020 3443 2041 5535 1240",
    [
      "slides|海外经销商宣讲|样机接待动线|现场预约入口",
      "writing|双语接待手册|Visitors should check in at the north gate.|请携带预约回执入场。",
      "design|展位导视平面图|双语引导牌|约束 左侧居中",
      "meeting|搭建商对接|展陈 · 孟|执行 · 殷",
      "messaging|场务调度|明天的签到台加两把椅子|北门的指示牌也到了",
      "unknown|等待授权| | ",
    ],
    [2, 4, 6],
  ],
  [
    "H6",
    "售后 · 知识库重构与排班",
    "弱证据、同频与恢复",
    "0213 3102 5555 0203 1203 5101 2031",
    [
      "writing|换货标准问答|先记录退回物流单号，再核对型号。|缺件时联系仓储确认。",
      "research|服务中心历史工单|外包装受损如何受理|配件缺失处理流程",
      "planning|知识库发布日历|复核退换货模板|移交晚班处理",
      "learning|售后沟通示范课|如何澄清用户诉求|单元 5 / 9",
      "data|重复咨询分析|二次咨询占比下降 4%|重复工单 / 总工单",
      "unknown|空白标签页| | ",
    ],
    [],
    [5, 7],
  ],
];
export const cases = definitions.map(([id, title, risk, plan, content, short = [], ties = []]) => {
  const days = plan.split(" ");
  const stages = content.map((line) => {
    const [label, subject, a, b] = line.split("|");
    const [app, tool] = catalog[label];
    return { app, tool, label, subject, a, b };
  });
  assert.equal(days.length, 7);
  assert.equal(new Set(stages.map((x) => x.label)).size, 6);
  assert.ok(days.every((day) => /^[0-5]{4}$/.test(day)));
  return { id, title, risk, days, stages, short, ties };
});
export const checkpoints = [3, 5, 7];
export const date = (d) => "2026-12-" + (13 + d);

// The full trace retains app identity locally. Only (day,hour,activity,count)
// crosses the summary boundary, in the same order/width as live aggregation.
export function trace(c, n, labels = c.stages.map((s) => s.label)) {
  const frames = [],
    hours = [];
  for (let d = 1; d <= n; d++) {
    const day = date(d),
      short = c.short.includes(d);
    const blocks = Array.from(c.days[d - 1], Number);
    const absent = c.stages.map((_, i) => i).filter((i) => !blocks.includes(i));
    for (let b = 0; b < 4; b++) {
      const i = blocks[b];
      const j = absent[(b + d) % absent.length];
      for (let h = 0; h < (short ? 1 : 2); h++) {
        const hour = 9 + 2 * b + h;
        const count = short ? 1 : c.ties.includes(d) ? 7 : [6, 8, 10, 5][(b + d) % 4] + h;
        // Stagger the interruption inside each block. A notification is only
        // one sample, not evidence of spending the hour in the messenger.
        const burst = (stage, total) => {
          for (let k = 0; k < total; k++)
            frames.push({ day, hour, stage, app: c.stages[stage].app, activity: labels[stage] });
          hours.push({
            day,
            hour,
            app: c.stages[stage].app,
            seconds: short ? 150 : total === 1 ? 120 : hour === 12 ? 1500 : 3000,
          });
        };
        const ping = !short && h === (b + d) % 2;
        if (ping && b % 2) burst(j, 1);
        burst(i, count);
        if (ping && !(b % 2)) burst(j, 1);
      }
    }
  }
  const groups = new Map();
  for (const { day, hour, activity } of frames) {
    const id = [day, hour, activity].join("/");
    if (!groups.has(id)) groups.set(id, { day, hour, activity, count: 0 });
    groups.get(id).count++;
  }
  const events = [...groups.values()];
  return { events, hours, frames };
}

// The activity key and block order are authored in the scenario. Expected
// evidence is computed from the full annotated trace, never from model output.
export function answer(c, n) {
  const { frames } = trace(c, n);
  const daily = frames.filter((f) => f.day === date(n) && f.activity !== "unknown");
  const ranked = c.stages
    .map((s) => [s.label, daily.filter((f) => f.activity === s.label).length])
    .sort((a, b) => b[1] - a[1]);
  const focus = ranked[0][1] > ranked[1][1] ? ranked[0][0] : "unknown";
  const seq = [...c.days[n - 1]].map((i) => c.stages[Number(i)].label).filter((a) => a !== "unknown");
  const sequence = seq.filter((a, i) => a !== seq[i - 1]);
  const eligible = Array.from({ length: n }, (_, i) => i + 1).filter((d) => !c.short.includes(d));
  const habits = {};
  for (const s of c.stages) {
    const support = eligible
      .map(date)
      .filter((day) => frames.filter((f) => f.activity === s.label && f.day === day).length >= 3);
    if (s.label !== "unknown" && support.length >= 3 && 5 * support.length >= 3 * eligible.length)
      habits[s.label] = support;
  }
  return { focus, sequence, habits };
}
