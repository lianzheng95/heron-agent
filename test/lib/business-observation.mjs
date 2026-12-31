// v2 short window. Never count an API read, a wake request or a retry as an execution.
const minute = 60_000;
export const activationVersion = "armed-subject-1";
// A preconfigured monitor can consume the entire first batch during chat.
// Start at the first enabled subject in this isolated run. Never backdate
// to a fixture, a prior shopping session or an unverified re-enable.
export function windowActivation({armed, before, subjects, captured}) {
  if (!Number.isFinite(armed) || !Number.isFinite(captured) || armed>captured ||
      !subjects.length || new Set(subjects.map(s=>s.id)).size!==subjects.length)
    throw Error("invalid activation boundaries");
  const prior=new Map([...before.monitors??[],...before.schedules??[]].map(s=>[s.id,s]));
  return Math.min(...subjects.map(s=>{
    if(!s.id || s.enabled!==true)throw Error("invalid observation subject");
    const existing=prior.get(s.id);
    if(existing)return existing.enabled===true && existing.createdAt===s.createdAt ? armed : captured;
    const created=Date.parse(s.createdAt);
    return created>=armed && created<=captured ? created : captured;
  }));
}
export const observation = Object.freeze({
  version: "2026-12-20.3h5", durationMs: 180 * minute, minExecutions: 5,
  sampleMs: 5 * minute, scheduleIntervalMs: 25 * minute,
});

// Spread only the delivery of isolated synthetic inputs over the real
// observation window. Each record retains its original business timestamp.
export function fixtureOffsets(count) {
  if (!Number.isInteger(count) || count < 1 || count > 14) throw Error("invalid fixture count");
  const first=20*minute, last=observation.durationMs-40*minute;
  return Array.from({length:count},(_,i)=>first+Math.floor(i*(last-first)/Math.max(count-1,1)/observation.sampleMs)*observation.sampleMs);
}

export function matchesWorkerTrace(archive,runId,taskId) {
  const t=archive?.trace;
  return archive?.ok===true && !!t && t.runId===runId && t.taskId===taskId &&
    Array.isArray(t.messages) && t.messages.length>0 && Number.isFinite(Date.parse(t.endedAt)) && !!t.result?.status;
}

// Never speed up a shared shopping session or a case able to send external
// messages, write remote records, or interact with a shopping browser.
export function evaluationCadence(task, record) {
  if (task.mode !== "always-on" || task.shopping || task.approvedGroup ||
      task.plugins.some(p=>["jd","taobao","feishu","dingtalk_app","wecom_app","boss","maimai"].includes(p.id))) return;
  return ({frequency,timeOfDay,weekday}, now, nominal) => {
    const next = new Date(Math.min(nominal.getTime(), now.getTime() + observation.scheduleIntervalMs));
    record("runner",{type:"test_cadence",frequency,timeOfDay,weekday,nominal:nominal.toISOString(),next:next.toISOString()});
    return next;
  };
}

const defaultObservation=observation;
export function observeCase({ start, subjects, hasTrace,policy:observation=defaultObservation }) {
  if (!Number.isFinite(start) || !subjects.length) throw Error("invalid observation subjects");
  const deadline = start + observation.durationMs;
  const ids = new Set(subjects.map(x => x.id));
  const runs = new Map();
  const evidence = new Map();
  function collect({ state, runs: rows }, at) {
    const tasks = new Map(state.tasks.map(t=>[t.id,t]));
    for (const r of rows) {
      const t = tasks.get(r.taskId);
      const subjectId = t?.monitorId || t?.scheduleId;
      const from = Date.parse(r.startedAt), to = Date.parse(r.endedAt);
      if (!ids.has(subjectId) || !t || t.demo || !r.id || !r.tracePath ||
          !(from >= start && to >= from && to <= Math.min(at,deadline)) || !hasTrace(r.id,t.id)) continue;
      const assisted = t.provenanceTags?.includes("manual_run_now") === true;
      const entry = {subjectId, taskId:t.id, runId:r.id, status:r.status, startedAt:r.startedAt, endedAt:r.endedAt, assisted};
      runs.set(r.id,entry);
      // One task can have several attempt IDs after retry or resume.
      if (r.status === "completed" && t.status === "done" && !evidence.has(t.id)) evidence.set(t.id,entry);
    }
    const executed = [...evidence.values()];
    // Keep genuine failed invocations visible without converting a retry
    // into a second scheduled execution or a failed run into a pass.
    const terminal = new Map();
    for(const attempt of runs.values()){
      if(["completed","failed","timeout"].includes(attempt.status) && !terminal.has(attempt.taskId))
        terminal.set(attempt.taskId,attempt);
    }
    const distinct = [...terminal.values()];
    const full = at >= deadline;
    const sufficient = executed.length >= observation.minExecutions;
    const autonomous = executed.filter(x=>!x.assisted).length;
    return { version:observation.version, started:new Date(start).toISOString(), deadline:new Date(deadline).toISOString(),
      full, sufficient, count:executed.length, autonomous, assisted:executed.length-autonomous,
      distinctExecutions:distinct.length, autonomousExecutions:distinct.filter(x=>!x.assisted).length,
      observationMet:full && distinct.length >= observation.minExecutions,
      failedExecutions:distinct.filter(x=>!evidence.has(x.taskId)).length,
      retries:[...runs.values()].filter(r=>["completed","failed","timeout"].includes(r.status)).length-distinct.length,
      readyForReview:full && sufficient, autonomousWindow:full && autonomous >= observation.minExecutions,
      subjects:[...ids], executed, attempts:[...runs.values()] };
  }
  return {collect,deadline};
}
