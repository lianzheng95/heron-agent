// Describe what a read actually establishes. Match only enabled tool names
// at planning time and successful receipts at review time.
const limits:Readonly<Record<string,string>>={
  github_repo_releases:"从发行说明中区分修复事实、推测的旧行为和建议的测试。回归步骤要实际触发选定故障并给出可观察结果，正常路径通过不能证明异常已修复。",
  webpage_snapshot:"按原文相邻字段核对标签与值。引用中找不到的日期、状态或关系不能自行补齐。",
  steam_news:"区分发布和生效时间。时间接近或标题相似不能证明转载，短期公告样本不足以判断长期规律。",
  github_search_code:"给出命中文件路径和可核对的仓库链接。关键词出现只能定位候选文件，实际运行顺序需要实现或测试证据。",
  hn_top_stories:"分数和评论量不能证明参与人数、态度、采纳或解决情况。",
  hn_search:"分数和评论量不能证明参与人数、态度、采纳或解决情况。",
  package_info:"注册表发布信息不能证明本地安装、兼容性或测试历史。依赖声明和锁定版本也不等于安装结果。",
  resume_status:"档案摘要仅含自述和代表经历，不能断言项目已全部列出。未披露的性能效果、评价标准或独立证明需标明缺失。",
  pubmed_search:"题名、年份和索引字段只能证明题录披露的信息。未提及某方法不能推断未使用，相关性存疑时需具体说明或继续同源查找。",
  finance_transactions:"检索结果受筛选条件及覆盖范围限制。举例若未取自账本，明确标注假设，勿把示例科目归到真实交易。",
  alipay_summary:"分类与总体对照时核对期间、收支方向及退款口径。给出可比的分母、占比和局限。",
  health_metrics:"极差描述样本中最高与最低之差。单点对指标的影响需要移除该点后复算，不能代替诊断。",
  steam_app_details:"用同区同币种显示价核算差额和比例。区分显示折扣与未披露的定价、取整规则。",
  feishu_read_messages:"从授权范围内引用消息时间和内容。区分原话与判断，用户只要草稿时不要另加说明或发送。",
  openreview_papers:"会议、投稿组、展示标签与明确决定分别核对。更换查询后说明覆盖差异。",
};
export const readLimit=(name:string)=>Object.hasOwn(limits,name)?limits[name]:undefined;
export function reviewLimits(rows:readonly {tool:string;status:string}[]){
  const active=new Set(rows.flatMap(r=>r.status==="ok"&&readLimit(r.tool)?[readLimit(r.tool)]:[]));
  if(rows.some(r=>r.tool==="web_fetch"&&r.status==="ok"))
    active.add("对话工具 fetch_url 的网页读取在网关记为 web_fetch。只核对同一网址实际返回的内容，网页快照不能替代正文。");
  return active.size?"\n核对已给出的断言，以下只限定证据范围，不新增用户未要求的交付项。"+[...active].join(""):"";
}
