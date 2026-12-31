// Keep the existing JD command and imports working.
import {pathToFileURL} from 'node:url';
import {connectedShoppingSessions,shoppingSessionDir,bindShoppingSession} from './shopping-session.mjs';
export const connectedJdSessions=root=>connectedShoppingSessions(root,'jd');
export const jdSessionDir=ref=>shoppingSessionDir('jd',ref);
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==3||process.argv[2]!=='--bind')throw Error('请使用 --bind 显式关联已登录的 Heron 京东会话。');
 bindShoppingSession('jd');
}
