// Parent-resolved resources shared by chat, workbenches and plugin adapters.
// These bindings are never accepted as arguments from the model.
export type OfficeApp="docs"|"sheets"|"slides";
export type MailPeriod={from:string;to:string};
export type ArchiveRequest={plugin:"wechat"|"mail_archive";filename?:string;period?:MailPeriod};
export type ArchiveBinding=ArchiveRequest & {root:string};
export interface ShowRequest {
  title:string;
  count:number;
  allowLabel?:boolean;
  lessonLimit?:number;
}
export interface BoundShow extends ShowRequest {
  sourceId:string;
  feed:string;
}

export function feedAddress(raw:unknown){
  if(typeof raw!=="string"||!/^https?:\/\//i.test(raw))return;
  try{
    const u=new URL(raw);
    if(u.username||u.password||u.hash)return;
    return u.href;
  }catch{return;}
}
