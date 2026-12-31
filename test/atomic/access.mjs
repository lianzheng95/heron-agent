// Single-source test connections. Only map explicit test credentials and fixed fields.
// Do not accept arbitrary origins, tool names or a personal profile as configuration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {root,json} from '../lib/business-plan.mjs';
import {feishuFileToken} from '../../server/feishu.ts';

export const privateFile=path.join(root,'test/.private/credentials/atomic.json');
export function loadAccess(){
  if(!fs.existsSync(privateFile))return {};
  assert(fs.lstatSync(privateFile).isFile()&&fs.realpathSync(privateFile)===privateFile);
  try{return json(privateFile)}catch{throw Error('atomic.json 格式错误，请在本机检查。')}
}
export const requirements={
 '18B':['feishu','appId appSecret documentId'],
 '18C':['feishu','appId appSecret appToken tableId'],
 '18D':['feishu','appId appSecret spreadsheetToken sheetId'],
 '19A':['dingtalk_app','appKey appSecret unionId'],
 '26B':['ashare',''],'26C':['ashare',''],
 '35A':['jd','cookieHeader'],
 '36A':['taobao','cookieHeader'],
 '38A':['boss','sessionCookie'],'39A':['maimai','sessionCookie'],
 '40B':['jobs_feed',''],'40C':['jobs_feed',''],
};
export const isResource=id=>['18B','18C','18D'].includes(id);
export function blankAccess(){
 const out={};
 for(const [key,names] of Object.values(requirements)){
  for(const n of names.split(' ').filter(Boolean))(out[key]??={})[n]='';
 }
 delete out.feishu.appId;
 delete out.feishu.appSecret;
 out.feishu.fileUrl='';
 return out;
}
const valid={
 fileUrl:v=>!!feishuFileToken(v),
 cookieHeader:v=>v.includes('='),
 sessionCookie:v=>v.includes('='),
};
export function accessFor(id,global,local=loadAccess()){
 if(!Object.hasOwn(requirements,id))throw Error('unsupported source');
 const [key,names]=requirements[id];
 const fields=names.split(' ').filter(Boolean);
 const input={...local[key]};
 if(isResource(id)&&!input.appId&&!input.appSecret){
  input.appId=global.feishu?.appId;input.appSecret=global.feishu?.appSecret;
 }
 const config={},missing=[],invalid=[];
 if(['35A','36A','38A','39A'].includes(id)&&input.heronSession){
  if(input[names]||typeof input.heronSession!=='string'||!/^[a-f0-9]{64}$/.test(input.heronSession))
   invalid.push(key+'.heronSession');
  return {key,config,missing,invalid,browserSession:input.heronSession};
 }
 if(id==='18B'&&input.fileUrl){
  if(input.documentId)invalid.push('feishu.documentId');
  fields[fields.indexOf('documentId')]='fileUrl';
 }
 for(const name of fields){
  const value=typeof input[name]==='string'?input[name].trim():'';
  if(!value){missing.push(key+'.'+name);continue}
  if(/[\r\n\0]/.test(value)||valid[name]&&!valid[name](value)||
    ['documentId','appToken','tableId','sheetId','spreadsheetToken','unionId'].includes(name)&&!/^[a-zA-Z0-9_@-]+$/.test(value)){
    invalid.push(key+'.'+name);continue;
  }
  config[name]=value;
 }
 switch(id){
  case '26B':config.quoteProvider='eastmoney';break;
  case '26C':config.quoteProvider='sina';break;
  case '40B':config.publicJobProvider='remotive';break;
  case '40C':config.publicJobProvider='arbeitnow';break;
 }
 if(isResource(id))Object.assign(config,{watchEnabled:false,mode:'poll'});
 return {key,config,missing,invalid};
}

// Restrict read operations exposed via APIs that also accept writes or acknowledgements.
export function readPayload(id,c,body){
 // All remaining POST routes are scoped by permitted() to authentication or read-only lookups.
 return isResource(id)||id==='19A';
}

// Fail closed on unbound resources, mismatched read routes and all write verbs.
export function permitted(id,c,url,method){
 if(url.protocol!=='https:'||url.username||url.password)return false;
 const p=url.pathname,q=url.searchParams;
 const at=(host,verb)=>url.host===host&&method===verb;
 const get=h=>at(h,'GET'),post=h=>at(h,'POST');
 if(isResource(id)){
  if(post('open.feishu.cn')&&p==='/open-apis/auth/v3/tenant_access_token/internal')return true;
  const base='/open-apis/bitable/v1/apps/'+c.appToken+'/tables';
  if(id==='18B'){
   if(!get('open.feishu.cn'))return false;
   if(c.fileUrl){
    const token=feishuFileToken(c.fileUrl);
    return !c.documentId&&!!token&&!url.search&&p==='/open-apis/drive/v1/files/'+token+'/download';
   }
   return !!c.documentId&&['raw_content','blocks'].some(k=>p==='/open-apis/docx/v1/documents/'+c.documentId+'/'+k);
  }
  if(id==='18C')return get('open.feishu.cn')&&(p===base||p===base+'/'+c.tableId+'/fields')||
    post('open.feishu.cn')&&p===base+'/'+c.tableId+'/records/search';
  const sheet='/open-apis/sheets/';
  return get('open.feishu.cn')&&(p===sheet+'v3/spreadsheets/'+c.spreadsheetToken+'/sheets/query'||
    p.startsWith(sheet+'v2/spreadsheets/'+c.spreadsheetToken+'/values/'+c.sheetId+'!'));
 }
 switch(id){
  case '19A':return post('api.dingtalk.com')&&(p==='/v1.0/oauth2/accessToken'||p==='/v1.0/todo/users/'+encodeURIComponent(c.unionId)+'/org/tasks/query');
  case '26B':return get('push2.eastmoney.com')&&p==='/api/qt/ulist.np/get';
  case '26C':return get('quotes.sina.cn')&&p==='/cn/api/json_v2.php/CN_MarketDataService.getKLineData';
  case '38A':return get('www.zhipin.com')&&p==='/wapi/zpgeek/search/joblist.json';
  case '39A':return get('maimai.cn')&&p==='/sdk/web/search/v2'&&q.get('type')==='job';
  case '40B':return get('remotive.com')&&p==='/api/remote-jobs';
  case '40C':return get('www.arbeitnow.com')&&p==='/api/job-board-api';
  default:return false;
 }
}
