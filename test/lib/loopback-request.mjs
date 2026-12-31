// The evaluation client only talks to its own ephemeral loopback server.
// A busy synchronous provider or SQLite step can outlast Node's idle timeout.
// Do not reuse sockets. Retry a failed safe read once, never a write or chat.
const transient=new Set(["ECONNRESET","EPIPE","ETIMEDOUT","UND_ERR_SOCKET","ECONNREFUSED"]);
export async function loopbackRequest(origin,route,init,auth,record,request=fetch){
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)||!/^\/api\//.test(route))throw Error("invalid local endpoint");
  const method=(init.method??"GET").toUpperCase();
  const endpoint=route.split("?")[0];
  const signal=AbortSignal.timeout(endpoint==="/api/chat"?1800000:90000);
  const headers=new Headers(init.headers);
  headers.set("connection","close");
  headers.set("x-round",auth);
  if(!headers.has("content-type"))headers.set("content-type","application/json");
  for(let attempt=1;attempt<=2;attempt++){
    try{
      return await request(origin+route,{...init,method,signal,headers,redirect:"error"});
    }catch(error){
      const reason=error?.cause?.code??error?.code??error?.name;
      const code=typeof reason==="string"&&/^[A-Za-z0-9_]{1,48}$/.test(reason)?reason:"unknown";
      const retry=attempt===1&&method==="GET"&&!init.body&&!signal.aborted&&transient.has(code);
      record("runner",{type:"loopback_failure",endpoint,method,attempt,code,retry});
      if(!retry)throw error;
    }
  }
}
