// Select only a dedicated Heron shopping login. Never inspect a personal browser
// profile, export its contents or persist a profile path in an atomic store.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {loadAccess,privateFile} from './access.mjs';
import {resolveShoppingBrowserProfileDir} from '../../server/plugins/builtin/life/shopping-rush.ts';

function desktopRoot(){
 const home=process.env.APPDATA;
 if(!home||!path.isAbsolute(home))return;
 const dir=path.join(home,'Heron'),pin=path.join(dir,'data-root.json');
 const root=fs.existsSync(pin)?JSON.parse(fs.readFileSync(pin,'utf8')).workspaceRoot:path.join(dir,'workspace');
 if(typeof root==='string'&&path.isAbsolute(root)&&!root.startsWith('\\\\'))return root;
}

const platforms={jd:['35A','京东'],taobao:['36A','淘宝']};
export function connectedShoppingSessions(root,platform){
 if(!Object.hasOwn(platforms,platform))throw Error('不支持此平台。');
 if(!root)return [];
 const base=fs.realpathSync.native(root);
 const profiles=[];
 for(const entry of fs.readdirSync(base,{withFileTypes:true})){
  if(!entry.isDirectory()||entry.isSymbolicLink())continue;
  const dir=resolveShoppingBrowserProfileDir(path.join(base,entry.name),platform);
  const file=path.join(dir,'heron-session.json');
  try{
   if(!fs.lstatSync(file).isFile()||fs.realpathSync.native(file)!==file)continue;
   const meta=JSON.parse(fs.readFileSync(file,'utf8'));
   if(meta.platform!==platform||meta.connected!==true||!Number.isFinite(Date.parse(meta.verifiedAt)))continue;
   // A new QR login requires an explicit rebind, even under the same user.
   const ref=createHash('sha256').update(JSON.stringify([dir,meta.verifiedAt])).digest('hex');
   profiles.push({dir,ref});
  }catch{ /* No accessible login metadata for this user. */ }
 }
 return profiles;
}

export function shoppingSessionDir(platform,ref){
 try{return connectedShoppingSessions(desktopRoot(),platform).find(p=>p.ref===ref)?.dir}
 catch{return undefined}
}

export function bindShoppingSession(platform){
 const sessions=connectedShoppingSessions(desktopRoot(),platform);
 const [id,name]=platforms[platform];
 if(sessions.length!==1)throw Error('需要且只能有一个已扫码的 Heron '+name+'会话，未修改配置。');
 const before=fs.readFileSync(privateFile,'utf8'),data=loadAccess(),app=data[platform];
 if(!app||app.cookieHeader)throw Error('请先检查 '+name+' 配置，不能混用两种登录方式。');
 const {ref}=sessions[0];
 if(app.heronSession!==ref){
  if(fs.readFileSync(privateFile,'utf8')!==before)throw Error('配置文件已被其他程序修改。');
  app.heronSession=ref;
  fs.writeFileSync(privateFile,(JSON.stringify(data,null,2)+'\n').replaceAll('\n',before.includes('\r\n')?'\r\n':'\n'));
 }
 if(JSON.stringify(loadAccess())!==JSON.stringify(data)||!shoppingSessionDir(platform,ref))throw Error(name+'会话绑定复核失败。');
 console.log(id+' 已关联 Heron '+name+'扫码会话，仅用于商品搜索。');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==4||process.argv[2]!=='--bind')throw Error('请使用 --bind jd 或 --bind taobao。');
 bindShoppingSession(process.argv[3]);
}
