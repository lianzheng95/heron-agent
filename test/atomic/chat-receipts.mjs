import {createHash} from 'node:crypto';

// pi.ts exposes web_fetch as fetch_url. It also has a no-gateway fallback,
// so the public name alone cannot prove that the registered plugin ran.
// Gateway IDs and provider IDs are different. Join only a unique pair with
// the same URL, exact content, turn, and observation inside the call.
export function webFetchProofs(events){
  const calls=new Map(),operations=[];
  for(const {kind,data:d,seq,at} of events){
    if(kind==='harness'&&d?.toolCallId&&d.harnessTurnId&&
      ['tool_execution_start','tool_execution_end'].includes(d.type)){
      const key=JSON.stringify([d.harnessTurnId,d.toolCallId]);
      if(!calls.has(key))calls.set(key,[]);
      calls.get(key).push({d,seq,time:Date.parse(at)});
    }
    if(kind==='control'&&d?.kind==='operation'&&d.payload?.tool==='web_fetch'&&
      d.payload.status==='ok'&&d.payload.call&&d.contract_id)
      operations.push({seq,...d.payload,time:Date.parse(d.payload.observedAt)});
  }
  const matches=[];
  for(const pair of calls.values()){
    if(pair.length!==2)continue;
    const [start,end]=pair,a=start.d,b=end.d;
    if(a.type!=='tool_execution_start'||b.type!=='tool_execution_end'||a.toolName!=='fetch_url'||b.toolName!=='fetch_url'||
        b.isError!==false||b.result?.isError!==false||start.seq>=end.seq)continue;
    const url=a.args?.url?.trim?.(),content=b.result.content;
    if(!/^https?:\/\/[^\s]+$/i.test(url)||!Array.isArray(content)||!content.length||
       !content.every(x=>x.type==='text'&&typeof x.text==='string'))continue;
    const text=content.map(x=>x.text).join('\n');
    if(!text.startsWith('URL: '+url+'\n')||!text.slice(text.indexOf('\n')).trim())continue;
    const hash=createHash('sha256').update(text).digest('hex');
    const candidates=operations.filter(x=>x.outputHash===hash&&x.time>=start.time&&x.time<=end.time&&
        end.time-x.time<=1000&&x.excerpt?.startsWith('URL: '+url+'\n'));
    for(const op of candidates)matches.push({start:start.seq,end:end.seq,operation:op.seq,call:op.call,hash});
  }
  return matches.filter(x=>matches.filter(y=>y.end===x.end||y.call===x.call).length===1&&
    operations.filter(y=>y.call===x.call).length===1).map(({call,...proof})=>proof);
}
