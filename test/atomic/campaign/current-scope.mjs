// Recount the sealed campaign without modifying its evidence, verdicts or costs.
import assert from 'node:assert/strict';
import path from 'node:path';
import {json,root} from '../../lib/business-plan.mjs';
import {compile,main} from '../suite.mjs';
import {digest} from '../audit.mjs';

export const selected=['01','02','03A','03B','04','05A','05B','05C','06','07','08','10','11','15','17','18A','22','25A','25B','26A','27A','27B','28','29','30','31','37','40A','42A','42B','43A','43B'];

export function activeResults(portfolio,suite=compile('v1.0.2')){
  const tasks=suite.tasks.filter(t=>t.scope==='atomic'&&selected.includes(t.plugin));
  const byId=new Map(portfolio.rows.map(row=>[row.id,row]));
  assert.equal(byId.size,portfolio.rows.length);
  assert.equal(tasks.length,selected.length*5);
  return tasks.map(t=>{
    const row=byId.get(t.id);
    assert.equal(row?.plugin,t.plugin,t.id);
    const submitted=row.attempts.filter(a=>a.submitted);
    assert.equal(submitted[0]?.verdict,row.first,t.id);
    assert.equal(submitted.at(-1)?.verdict,row.latest,t.id);
    // The first interrupted runs predate task hashes. They remain failures.
    for(const a of submitted){
      if(a.verdict==='INTERRUPTED'&&!a.taskHash)continue;
      assert.equal(a.taskHash,t.taskHash,t.id);
    }
    assert.equal(submitted.at(-1)?.taskHash,t.taskHash,t.id);
    assert(['PASS','FAIL','BLOCKED'].includes(row.latest),t.id);
    return row;
  });
}

if(main(import.meta.url)){
  const id='20261228T123509603Z';
  const dir=path.join(root,'test/reports/atomic/compare',id);
  const file=path.join(dir,'evidence.json');
  assert.equal(digest(file),json(path.join(dir,'sha256.json'))['evidence.json']);
  const portfolio=json(file), rows=activeResults(portfolio);
  const removed=portfolio.rows.filter(r=>!selected.includes(r.plugin));
  assert.deepEqual([...new Set(removed.map(r=>r.plugin))].sort(),['09','41','47B','48A']);
  assert.equal(removed.length,20);
  const count=(items,key)=>items.filter(r=>r[key]==='PASS').length;
  const rate=(items,key)=>{
    const ok=count(items,key);
    return ok+'/'+items.length+'（'+(100*ok/items.length).toFixed(2)+'%）';
  };
  const line=(title,items)=>'| '+title+' | '+rate(items,'first')+' | '+rate(items,'latest')+' |';
  const labels=['基础查询','筛选与计算','多轮追问','复杂论述','常驻任务（3 小时）'];
  console.log([
    '# 保留的 32 个来源 · 2026 年 12 月 28 日',
    '',
    '按[20:35 的完整评审](compare/'+id+'/RESULTS.md)重算，每题只取一次结果。未重新调用模型。首测中断仍算未通过。1 小时试点沿用[独立报告](hour/)，不替换 3 小时常驻成绩。',
    '',
    '| 范围 | 首次提交 | 最近一次提交 |','|---|---:|---:|',
    ...labels.map((title,i)=>line(title,rows.filter(r=>r.id.endsWith('-0'+(i+1))))),
    line('一次性任务小计',rows.filter(r=>!r.id.endsWith('-05'))),
    line('保留范围合计',rows),line('原范围合计',portfolio.rows),
    '',
    '退出范围的 20 题中，最近一次通过 '+count(removed,'latest')+' 题。成功率变化来自调整统计范围。未测来源不进入分母。',
    '',
    '## 按来源核对','',
    '| 来源 | 首次提交 | 最近一次提交 |','|---|---:|---:|',
    ...[...selected,...new Set(removed.map(r=>r.plugin))].map(plugin=>{
      const group=portfolio.rows.filter(r=>r.plugin===plugin);
      assert.equal(group.length,5);
      return line(plugin+' · '+group[0].title+(selected.includes(plugin)?'':'（移出）'),group);
    }),
    '',
    '运行 `node --no-warnings --import tsx test/atomic/campaign/current-scope.mjs` 可用[原始评审记录](compare/'+id+'/evidence.json)和当前题目指纹复算。'
  ].join('\n'));
}
