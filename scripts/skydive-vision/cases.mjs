// Each line is a separate synthetic business surface. The renderer never
// displays the class key. Two surfaces per core activity, a detour and a mask.
const definitions = [
  [
    "D1",
    "港口 · 冷柜船期协调",
    "data|桥吊周转表|西堆场 147 柜|平均等待 16.8 min",
    "planning|靠泊顺序|调整潮窗|安排拖轮",
    "messaging|理货调度台|B4 有冷插吗|留出两个临时位",
    "data|温控箱日结|当日到港 421 TEU|查验占比 8.2%",
    "planning|夜班交接|补发靠泊单|通知闸口",
    "messaging|闸口协同|晚班几点交接|按新泊位表执行",
    "meeting|台风预案会|调度长|船代",
  ],
  [
    "D2",
    "无障碍服务 · 字幕时间轴修复",
    "coding|align.ts|const shift = cue.start - lag|return clamp(shift, 0, end)",
    "debugging|cue-sync|RangeError: negative cue|at normalize (cue.ts:42)",
    "review|校正重叠区间|end = frame|end = Math.max(start, frame)",
    "coding|offset.ts|const step = frames / fps|return start + step",
    "debugging|align-cases|Expected 14.02, received 13.82|at offset (align.ts:81)",
    "review|换行规则|text.trim()|text.trimEnd()",
    "writing|字幕交付约定|竖屏预留两行。|超时段按标点恢复断句。",
  ],
  [
    "D3",
    "博物馆 · 海图数字编目",
    "research|古港别名|河口沿革校勘|海岸聚落图录",
    "writing|编目札记|图幅背面留有藏书印。|沿岸浅滩补注见附页。",
    "design|索引卡|图例色块|边距 16",
    "research|灯标断代|航标演变史|北岸旧灯塔勘察",
    "writing|馆藏注解|纸张有纵向折痕。|比例尺按原版保留。",
    "design|藏品筛选器|缩略图|圆角 6",
    "learning|文保岗位实训|软纸装裱|防潮基础",
  ],
  [
    "D4",
    "社区教育 · 夜课师训",
    "meeting|助教备课室|课程秘书|带班导师",
    "slides|夜间摄影|手持曝光|现场练习",
    "learning|导师研修|同伴反馈|分层示范",
    "meeting|课后复盘|班主任|志愿者",
    "slides|构图示例|道路引导线|街角透视",
    "learning|课堂实操|提问与等待|小组协作",
    "planning|开放日排班|核实借用|领用三脚架",
  ],
  [
    "H1",
    "餐饮连锁 · 会员积分迁移",
    "review|等级计算变更|points / 50|Math.floor(points / 80)",
    "data|迁移后余额|抽样 384 户|差异 2 笔",
    "debugging|coupon-import|TypeError: missing level|at mapTier (member.ts:98)",
    "review|重放保护|apply(row)|applyOnce(row.id, row)",
    "data|门店核销日报|昨日核销 312|撤销 9 单",
    "debugging|points-merge|Assertion failed: duplicate|at sum (wallet.ts:15)",
    "messaging|联调群|分店导完了吗|南片区正在跑",
  ],
  [
    "H2",
    "种业 · 新品种田间试验",
    "planning|春播试验安排|核对样本袋|录入气象站编号",
    "research|抗倒性文献|大风区株高对比|茎粗分级",
    "meeting|北圃例会|试验站|育种室",
    "planning|秋收排期|发放收获单|调拨清选机",
    "research|穗长测量|平行样误差|试验区随机布置",
    "meeting|样品复检|质检员|记录组",
    "slides|样本出苗率|株距差异|各组温差",
  ],
  [
    "H3",
    "公共交通 · 换乘引导改版",
    "design|出口方位牌|轮椅符号|箭头倾角 45°",
    "messaging|车站维护群|南门围挡多长|预留六米通道",
    "slides|试点站汇报|路径缩短|夜间反光",
    "design|换乘路径图|站点节点|字距 4",
    "messaging|指引核稿群|末班车改点了吗|已换新图",
    "slides|站内走访|环廊转角|出口识别率",
    "data|客流量复测|工作日 2100 人|晚高峰 481 人",
  ],
  [
    "H4",
    "声音档案 · 方言素材修复",
    "learning|声音修复实训|脉冲去噪|频谱选区",
    "coding|split.py|cut = find_gap(wav)|return wav[:cut]",
    "writing|口述史说明|底噪保留两秒。|附注采录设备。",
    "learning|田野录音课|指向性话筒|风噪处理",
    "coding|index.py|stem = take.stem|return stem.lower()",
    "writing|素材命名规范|原带编号保持不变。|切片按顺序排列。",
    "research|地方读音比对|县志音系索引|词调变体",
  ],
];
export const checkpoints = [7, 14, 21];
export const cases = definitions.map(([id, title, ...stages], index) => {
  const surfaces = stages.concat("unknown|||").map((line) => {
    const [label, subject, a, b] = line.split("|");
    return { label, subject, a, b, tool: "项目空间" };
  });
  return {
    id,
    title,
    index,
    stages: surfaces,
    blocked: id === "H4" ? 2 : null,
    gold: surfaces
      .slice(0, 3)
      .map((s) => s.label)
      .sort(),
  };
});
export const date = (d) => "2026-11-" + String(d).padStart(2, "0");
export const windows = [0, 1, 2, 0, 1, 2, 3, 4];
// One authorized foreground at a time. Independently fixed business
// schedules, not a function of arm, model output or sampler state.
export function timeline(c, d) {
  const schedule = [];
  let t = 0;
  function add(seconds, scene, cover = 0) {
    const key = windows[scene];
    schedule.push({ start: t, end: t + seconds, scene, key, clear: key === c.blocked ? Infinity : t + cover });
    t += seconds;
  }
  for (let h = 0; h < 8; h++) {
    const locked = c.id === "D1" || c.id === "H3";
    const role = h === 7 && d % 7 >= 5 ? 6 : (locked ? [2, 2, 0, 1, 0, 1, 0, 1] : [0, 0, 1, 1, 2, 2, 0, 1])[h];
    const peer = role === 6 ? 1 : locked ? (role + 1) % 2 : (role + 1 + ((d + h) % 2)) % 3;
    for (let n = 0; n < 30; n++) {
      const k = c.index * 19 + d * 5 + h * 7 + n;
      const primary = role === 6 ? 6 : role + 3 * (k % 2);
      const alternate = peer + 3 * ((k >> 1) % 2);
      // Stagger hand-offs. Includes same-application split windows,
      // variable quick glances, recurring refreshes and lengthy occlusion.
      const delay = (k % 5) * 3;
      const burst = (c.index + d + h) % 3 === 0;
      const span = (c.index + h + Math.floor((d - 1) / 7)) % 4;
      const lead = locked && role === 2 ? 35 : span === 0 ? 20 : span === 1 ? 0 : (k * 13) % 32;
      const drift = c.index % 2 === 1 ? (n % 2 ? 1 : -1) * (5 + ((h + d) % 7)) : 0;
      const cover = span === 1 ? 28 + delay : k % 4 === 0 ? 18 : 0;
      if (lead) add(lead, alternate, locked ? 0 : delay % 6);
      if (burst) {
        add(2, 7);
        add(4, primary, 2);
        add(1, alternate);
        add(3, 7);
      }
      add(76 + drift - (burst ? 10 : 0), primary, cover);
      add(36 - lead, alternate, k % 6 === 0 ? 9 : 0);
      add(8, k % 3 === 0 ? 7 : 6, k % 4 === 1 ? 8 : 0);
    }
  }
  return schedule;
}
