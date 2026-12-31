// These are read requirements only. A reference doesn't authorize creation,
// replacement, a notification or a decision that an event may be skipped.
export function dedupeLedgers(goal:string) {
  const paths=new Set<string>();
  for(const clause of goal.split(/[。！？；\n]/u)){
    const read=/(?:^|[\s：:，,】]|每次触发|每次执行|每次运行|处理前|开始前)(?:请)?先读\s*(?:工作区\s*)?[\x60"'“]?([\p{L}\d_./-]+\.(?:md|txt|csv|jsonl|log))[\x60"'”]?(?=$|[\s，,：:])/iu.exec(clause);
    if(!read)continue;
    const prefix=clause.slice(0,read.index+read[0].indexOf("先读"));
    if(/示例|例如|假设|禁止|请勿|不要|不得|不应|不必|无需|严禁|如果|若|每周|星期|仅在|可选|可不/.test(prefix))continue;
    const rest=clause.slice(read.index+read[0].length).trimStart();
    if(!/^(?:做)?去重|^[，,]\s*按\s*dedupe_key\s*去重/i.test(rest)&&
       !/【去重与追加】/.test(prefix))continue;
    const file=read[1];
    if(!file.startsWith("/")&&!file.startsWith("./")&&!file.includes("..")&&!file.includes("//"))paths.add(file);
  }
  return [...paths];
}

// This is the single-event, explicit skip branch. A high priority alert,
// per-item lists and ordinary log files have no implied one-line limit.
export function singleSkipLine(goal:string) {
  return /(?:^|[。；\n])\s*(?:不属于高优先级的|低相关(?:事件|的)?|低优先级(?:事件|的)?)只在台账(?:中)?(?:记|追加)一行[，,]\s*不(?:发(?:送)?)?(?:告警|通知|提醒)(?:[。；\n]|$)/u.test(goal);
}

export function monitorLedgerHint(goal:string,ledgerFinish=false){
  if(!dedupeLedgers(goal).length)return "";
  return "\n先核对台账全文再去重。截断不能证明没有旧记录。按指令记录本事件的变化，不提前声称已发布或已通知。"+
    (singleSkipLine(goal)?"符合静默条件时仅追加一行，勿仿写旧标题或另加处理日志。"+
      (ledgerFinish?"首次建账也用 append，勿用覆盖模式。":"用 finish_task 的 cancelled 和 reason 说明跳过原因。应告警时用 done。"):"");
}

// A bounded caution, never an alert, a priority decision, or source text
// injected into a system instruction. Check for an explicit damage rule
// and a concrete failure in an upstream cache or scheduling report.
export function cacheRiskHint(goal:string,type:unknown,title:unknown,abstract:unknown){
  if(type!=="github"||typeof title!=="string"||typeof abstract!=="string"||
     !/高优先级|P0\/P1/i.test(goal)||!/数据损坏|数据错误|正确性/.test(goal)||
     !/KV[ _-]?cache|GPU|调度/i.test(goal))return "";
  const body=abstract.slice(0,8000);
  if(!/kv[ _-]?(?:cache|connector|transfer)|GPU (?:block|page)|显存|缓存块/i.test(title.slice(0,500)+"\n"+body))return "";
  const damage=/\b(?:wrong|corrupt(?:ed)?|incorrect) (?:decoder |model |cache |recurrent )?(?:state|results?|tokens?|output)\b|错误状态|状态损坏|输出错误/i;
  const race=/\b(?:allocatable|reallocated|reused|freed) before [^.。\n]{0,100}(?:fence|synchroniz|complet)|\breuse\b[^.\n]{0,100}\bwhile\b[^.\n]{0,100}\bstill (?:in flight|accessing|running)|(?:显存|缓存|内存)块.{0,16}过早(?:释放|复用)/i;
  if(!damage.test(body)&&!race.test(body))return "";
  return "\n复核缓存正确性风险。按原始证据判断错误状态、并发读写或过早复用是否满足告警条件。区分缺陷、修复合入和本地部署，不能仅凭修复未合并或部署未知排除风险，也不能据此推定线上已受影响。";
}
