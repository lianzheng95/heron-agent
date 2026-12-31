// A projection of a pre-authorized list, never an authorization source.
export interface ToolStage {
  deferred: ReadonlySet<string>;
  available(name:string): boolean;
  active?: () => boolean;
  live?: (name:string) => boolean;
  order?: (name:string) => number;
  denial?: string;
  discovery?: boolean;
  /** The prompt trace already carries the initial definitions. */
  traceInitial?: boolean;
}

// Keep the entire first request's tool prefix stable after creation.
// Neither the callback nor IPC can introduce names outside this turn's grant.
export function visibleTools<T extends {name:string}>(definitions:T[],stage?:ToolStage):T[]{
  if(!stage)return definitions;
  if(stage.active&&!stage.active())return [];
  const initial:T[]=[],later:T[]=[];
  for(const tool of definitions){
    if(stage.live&&!stage.live(tool.name))continue;
    if(!stage.deferred.has(tool.name))initial.push(tool);
    else if(stage.available(tool.name))later.push(tool);
  }
  const order=stage.order;
  if(order)later.sort((a,b)=>order(a.name)-order(b.name));
  return initial.concat(later);
}
