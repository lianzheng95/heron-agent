import {randomUUID} from "node:crypto";
import {appendEvidence,digest,openContract} from "./quality.js";
import type {Store} from "./store.js";

export type CartCheck=(item:{platform:string;sku:string;title:string;price?:number;quantity:number})=>undefined|((ok:boolean)=>void);
export function cartCheck(store:Store|undefined):CartCheck{
 return item=>{
   if(!store || !item.sku || item.price==null || !(item.price>0) || !Number.isInteger(item.quantity) || item.quantity<1)return;
   // The approval binds one exact product, observed price, quantity and user-local store.
   const key=digest(JSON.stringify([item.platform,item.sku,item.price,item.quantity,item.title]));
   const c=openContract(store,{id:"cart-"+key,goal:[item.platform,item.title.slice(0,100),"SKU "+item.sku.slice(0,44),"单价 ¥"+item.price,"数量 "+item.quantity,"仅加入购物车"].join(" · ")});
   const allowed=store.db.transaction(()=>{
     const row=store.db.get<{id:string;state:string;resolved_at:string}>("SELECT * FROM interaction_requests WHERE contract_id=? AND revision=? ORDER BY rowid DESC LIMIT 1",c.id,c.revision);
     if(row?.state==="pending"||row?.state==="declined"||row?.state==="used")return false;
     if(!row || row.state!=="verified" || Date.parse(row.resolved_at)<Date.now()-86400000){
       store.db.run("INSERT INTO interaction_requests VALUES(?,?,?,'approval','cart','pending',?,NULL)",randomUUID(),c.id,c.revision,new Date().toISOString());
       appendEvidence(store,c,"interaction",{status:"pending",subject:"cart"});
       return false;
     }
     if(!store.db.run("UPDATE interaction_requests SET state='used' WHERE id=? AND state='verified'",row.id).changes)return false;
     if(!store.db.run("INSERT OR IGNORE INTO action_receipts VALUES(?,?,?,'pending',?)",key,c.id,c.revision,new Date().toISOString()).changes)return false;
     appendEvidence(store,c,"action",{status:"pending",key});
     return true;
   });
   if(!allowed)return;
   return ok=>{
     const status=ok?"confirmed":"unknown";
     if(store.db.run("UPDATE action_receipts SET state=?,updated_at=? WHERE action_id=? AND state='pending'",status,new Date().toISOString(),key).changes)
       appendEvidence(store,c,"action",{status,key});
   };
 };
}
