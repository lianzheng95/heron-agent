// The desktop shell owns the backend until the user quits. Even code 0
// without a shutdown request leaves the running shell without its service.
function decideRestart({code,signal,stopping,attempt,ranMs}) {
  if(stopping)return {restart:false,delayMs:0,nextAttempt:0,reason:"stop_requested"};
  const previous=Number.isFinite(attempt)?Math.max(0,Math.floor(attempt)):0;
  const count=Number.isFinite(ranMs)&&ranMs>=60_000?0:previous;
  if(count>=5)return {restart:false,delayMs:0,nextAttempt:count,reason:"restart_limit"};
  return {
    restart:true,delayMs:1000*2**count,nextAttempt:count+1,
    reason:signal?"signal_"+signal:"exit_"+(code??"unknown"),
  };
}

function createBackendRecovery({
  launch, reload, onLimit, log, now=()=>performance.now(),
  timer=setTimeout, cancel=clearTimeout, delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
}){
  const lifetime=new AbortController();
  let current=null,owner=null,pending=null,wake=null,closing=null,attempt=0;
  const stopped=()=>lifetime.signal.aborted;

  function schedule(exit,ranMs){
    if(stopped()||current||wake!==null)return;
    const decision=decideRestart({...exit,stopping:false,attempt,ranMs});
    if(!decision.restart){
      log("backend restart limit reached");
      onLimit();
      return;
    }
    attempt=decision.nextAttempt;
    log("restarting backend in "+decision.delayMs+"ms (attempt "+attempt+", "+decision.reason+")");
    wake=timer(async()=>{
      wake=null;
      if(stopped()||current)return;
      let handle;
      try{handle=await start();}
      catch(error){
        if(!stopped()){
          log("restart failed");
          schedule({code:null,signal:null},0);
        }
        return;
      }
      if(stopped()||current!==handle)return;
      // A failed navigation is not evidence that the child died. Only its
      // own exit callback may give up ownership of a live server.
      for(let n=0;n<2&&!stopped()&&current===handle;n++){
        try{await reload(handle);break;}
        catch(error){
          log("backend is ready but window reload failed");
          if(n===0)await delay(600);
        }
      }
    },decision.delayMs);
  }

  async function open(){
    let failure;
    for(let n=1;n<=3&&!stopped();n++){
      const token={};
      let exited=false,readyAt;
      const onExit=exit=>{
        exited=true;
        if(stopped()||owner!==token)return;
        owner=null;
        current=null;
        const ranMs=Math.max(0,now()-readyAt);
        log("backend exited unexpectedly (code="+exit.code+", signal="+(exit.signal??"-")+", readyMs="+Math.round(ranMs)+")");
        schedule(exit,ranMs);
      };
      try{
        const handle=await launch({onExit,attempt:n,signal:lifetime.signal});
        if(stopped()){
          await handle.stop();
          throw new Error("backend stopping");
        }
        if(exited)throw new Error("backend exited before ready");
        readyAt=now();
        current=handle;
        owner=token;
        return handle;
      }catch(error){
        if(error?.code==="HERON_RUNTIME_DEPENDENCY")throw error;
        failure=error;
        if(n<3&&!stopped())await delay(600);
      }
    }
    throw failure??new Error("backend stopping");
  }

  function start(){
    if(stopped())return Promise.reject(new Error("backend stopping"));
    if(current)return Promise.resolve(current);
    if(pending)return pending;
    if(wake!==null)return Promise.reject(new Error("backend restart scheduled"));
    pending=open().finally(()=>{pending=null;});
    return pending;
  }

  function stop(){
    if(closing)return closing;
    lifetime.abort();
    if(wake!==null)cancel(wake);
    wake=null;
    const active=current;
    owner=null;
    current=null;
    closing=active?Promise.resolve().then(()=>active.stop()):Promise.resolve(pending).then(()=>{},()=>{});
    return closing;
  }
  return {start,stop,get current(){return current;}};
}

module.exports={createBackendRecovery,decideRestart};
