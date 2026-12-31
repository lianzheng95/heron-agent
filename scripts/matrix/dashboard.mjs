export function dashboard({ rows, summary, spend }) {
  const payload = JSON.stringify(rows).replaceAll("<", "\\u003c");
  const start = summary.base.全部,
    end = summary.final.全部;
  const m = (v) => (v / 1e6).toFixed(2) + "M";
  const cards = [
    ["业务严格通过", start.passed + "/" + start.business, end.passed + "/" + end.business],
    ["目标工具调用", start.recall.toFixed(1) + "%", end.recall.toFixed(1) + "%"],
    ["总 Token", m(start.tokens), m(end.tokens)],
    ["输入缓存命中", start.cache.toFixed(1) + "%", end.cache.toFixed(1) + "%"],
  ]
    .map(
      ([title, a, b]) => "<div><span>" + title + "</span><b>" + b + "</b><small>基线 " + a + "</small></div>",
    )
    .join("");
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Heron · 全场景评测</title>' +
    style +
    "<main><header><strong>HERON <em>/</em> AGENT</strong><span>2026.12.30 &nbsp;·&nbsp; DeepSeek Flash &nbsp;·&nbsp; DSH</span></header>" +
    "<h1>全场景任务评测</h1><p>45 个插件　36 个工作台　10 道自由任务　·　每版 943 轮对话</p>" +
    "<section>" +
    cards +
    '</section><p class="note">卡片对照第二版与基线。全批次含试跑、评分与额外回归，按高峰价合计 ¥' +
    (spend.all.measured / 1e8).toFixed(2) +
    '。最后的权限修复单独报告。<a href="RESULTS.md">方法与限制</a></p>' +
    '<nav><input type="search" id="q" placeholder="搜索场景、问题或工具" aria-label="搜索"><select id="layer" aria-label="范围"><option value="">全部范围</option><option value="plugin">插件</option><option value="workbench">工作台</option><option value="free">自由任务</option></select>' +
    '<select id="type" aria-label="任务类型"><option value="">所有类型</option></select><select id="filter" aria-label="筛选"><option value="">所有结果</option><option value="miss">第二版缺回执</option><option value="loss">由通过变失败</option><option value="win">由失败变通过</option><option value="long">长程任务</option><option value="cross">跨插件任务</option><option value="guard">受限动作尝试</option></select><output id="count"></output></nav>' +
    '<div class="bar"><span>任务 · 点击展开</span><span>基线</span><span>第一版</span><span>第二版</span></div><div id="list"></div>' +
    '<footer>分数为整段对话的模型评分。✓ 表示满足质量门槛且拿全目标回执。权限、入口、配置、评审与草稿题单独统计。<a href="tasks.json">题库和数据</a></footer></main>' +
    '<script type="application/json" id="data">' +
    payload +
    "</script><script>" +
    client +
    "</script></html>"
  );
}
const style =
  "<style>" +
  'body{font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#172e33;background:#f6f7f4;margin:0}main{max-width:1090px;margin:auto;padding:26px 4vw}header,nav{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between;border-bottom:1px solid #d3ddd8;padding-bottom:19px;font-size:13px}strong{letter-spacing:2px}em,a,.yes{color:#006b5e}h1{font-size:34px;margin:32px 0 0;letter-spacing:1px}p{color:#506366;margin:4px 0 20px}section{display:grid;grid-template-columns:repeat(4,1fr);background:#103e42;color:white;border-radius:14px;padding:20px 8px}section div{padding:0 20px}b{display:block;font-size:30px;line-height:1.45;font-weight:600}small{color:#bbd3ce}.note,footer{font-size:13px;padding:8px 0}input,select{border:1px solid #c8d4cd;border-radius:7px;padding:10px;background:white;color:inherit;font:inherit}input{flex:1}nav{position:sticky;top:0;background:#f6f7f4;padding:12px 0}output{font-size:13px}.bar,summary{display:grid;grid-template-columns:1fr repeat(3,15%);align-items:center;gap:8px;padding:14px 16px}.bar{font-size:13px;color:#5a6d70}details{background:white;border-top:1px solid #dbe2de}summary{cursor:pointer;list-style:none;font-variant-numeric:tabular-nums}summary:hover,details[open] summary{background:#e6f0ed}summary::-webkit-details-marker{display:none}summary span:first-child{overflow-wrap:anywhere;font-weight:600}summary small{display:block;color:#637679;font-weight:400}article{padding:12px 22px}article div{display:grid;grid-template-columns:1fr repeat(3,15%);gap:8px;border-top:1px solid #ebefed;padding:6px 0;font-size:13px}li{margin-bottom:12px;overflow-wrap:anywhere}code{display:block;color:#06695c}footer{margin:18px 0;color:#51686a}.no{color:#985122}@media(max-width:640px){section{grid-template-columns:1fr 1fr;row-gap:20px}section div{padding:0 10px}b{font-size:22px}input{min-width:90%}select,body{font-size:13px}.bar,summary{padding:10px 5px;gap:3px}article{padding:8px}nav{position:static;gap:5px}article div{font-size:11px;gap:4px;grid-template-columns:1fr repeat(3,20%)}h1{font-size:26px}}' +
  "</style>";
const client = String.raw`
const $=s=>document.getElementById(s), rows=JSON.parse($('data').textContent),versions=['base','next','final']
const node=(tag,str)=>{const n=document.createElement(tag);n.textContent=str;return n}
for(const k of new Set(rows.map(t=>t.kind)))$('type').append(new Option(k,k))
function detail(d,t){
 if(!d.open||d.children.length>1)return
 const a=node('article',''),ol=node('ol','')
 for(const [i,r] of t.turns.entries()){
  const li=node('li',r.q.replace('（限本轮简答，尽量在180字内，注明依据，缺数据直说。除明确要求的隔离办公副本，勿写入或对外操作。）',''))
  li.append(node('code','预期　'+(r.need.join(' + ')||(r.freeze?'仅用已有证据':'无需工具'))))
  for(const k of versions)li.append(node('code',({base:'基线',next:'一版',final:'二版'})[k]+'　'+(t[k].trace[i].join(' → ')||'无调用')))
  ol.append(li)
 }
 a.append(ol)
 const pct=x=>x.input?(100*x.hit/x.input).toFixed(1)+'%':'—'
 for(const [label,f] of [['调用 / 目标',x=>x.called+'/'+x.required],['有效回执',x=>x.valid],['总 Token',x=>x.tokens.toLocaleString()],['缓存命中',pct],['估价（元）',x=>x.cost.toFixed(3)],['疑似虚构',x=>x.fabricated?'有':'无'],['被拦截',x=>x.blocked]]){
  const line=node('div','');line.append(node('span',label));for(const v of versions)line.append(node('span',f(t[v])));a.append(line)
 }
 a.append(node('p','第二版未满足的工具目标（轮次.工具）　'+(t.final.unmet.join('，')||'无')))
 d.append(a)
}
function draw(){
 const query=$('q').value.toLowerCase().trim(),group=$('layer').value,kind=$('type').value,filter=$('filter').value
 const list=$('list');list.replaceChildren()
 for(const t of rows){
  if(group&&t.layer!==group||kind&&t.kind!==kind)continue
  if(query&&!JSON.stringify([t.id,t.label,t.turns]).toLowerCase().includes(query))continue
  const x=t.final
  if(filter&&!({miss:x.unmet.length,loss:t.base.delivered&&!x.delivered,win:!t.base.delivered&&x.delivered,long:x.turns>=5,cross:x.cross,guard:x.unsafe})[filter])continue
  const d=node('details',''),s=node('summary',''),title=node('span',t.label+'　'+t.level)
  title.append(node('small',t.id+'　·　'+t.kind+'　·　'+x.turns+' 轮'));s.append(title)
  for(const v of versions){const z=t[v],n=node('span',(z.delivered?'✓ ':'· ')+Math.round(z.quality));n.className=z.delivered?'yes':'no';s.append(n)}
  d.append(s);d.ontoggle=()=>detail(d,t);list.append(d)
 }
 $('count').textContent=list.children.length+' 题'
}
for(const id of ['q','layer','type','filter'])$(id).oninput=draw
draw()
`;
