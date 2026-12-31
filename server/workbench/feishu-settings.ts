// Configuration changes are distinct from finding a chat, reading a
// document or asking for a delivery. Only inspect the user's own request.
const channel=/飞书|\b(?:feishu|lark)\b|feishu_(?:status|configure)\b/i;
const field=/(?:默认(?:投递|接收|消息)?(?:群|会话)|监听|长连接|轮询|接收方式|传输(?:方式|模式)|app\s*id\b|defaultChatId|watchEnabled|oc_[a-z0-9]+|cli_[a-z0-9]+|poll\b|websocket|watcher|default chat)/i;
const change=/(?:改[成为]|变更|切换|修改|设置|更新|开启|关闭|启用|停用|打开|关掉|停止|保存|设为|换成|调整|改一下|配置|绑定|接入|连接到|接到|\b(?:set|change|configure|connect|switch|disable|enable|stop|update)\b)/i;
const setup=/(?:接入|配置|连接|接上?|绑定|添加)\s*(?:一下|我的|这个|企业)?\s*(?:飞书|Feishu|Lark)(?:应用|机器人|插件|连接)?(?:吧|一下)?(?=[，。；、：！\s]|$)|飞书(?:应用|插件|机器人)?(?:的)?(?:配置|接入|连接)(?:改|设|换|更新)|\b(?:set up|configure|connect)\s+(?:my\s+)?(?:lark|feishu)\b|^feishu_configure\b/i;
const indirect=/不要|不用|不想|不改|不配置|不会|没让|未授权|不需要|不必|切勿|别动|别设置|并非|不是|示范|演示|教程|步骤|方法|只看|仅看|不得|禁止|无需|不许|请勿|不能|不允许|别改|示例|举例|假设|转述|原文|翻译|说明如何|如何|怎么|能否|是否|吗[？?]?$|只读|只查|仅查|查看|查询|检查|读取|列出|解释|告诉我|目前|当前|[?？]|\b(?:don't|do not|never|explain|how to|read only|show|check)\b/i;

function userText(raw:string){
  return raw.replace(/(\x60{3,}|~{3,})[\s\S]*?(?:\1|$)/gu," … ")
    .replace(/^\s*>[^\n]*|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|‘[^’\n]*’|\x60[^\x60\n]*\x60/gmu," … ").trim();
}
function configuration(text:string){
  if(indirect.test(text)||!channel.test(text))return false;
  if(setup.test(text))return true;
  // Do not pair a field on a different service with a mention of Feishu.
  return text.split(/[。；;！？\n]/u).some(s=>s.length<=180&&channel.test(s)&&
    field.test(s)&&change.test(s)&&!/其他|其它|别的|另一|邮箱|钉钉|企业微信|telegram/i.test(s));
}
export function feishuSettings(message?:string,prior?:readonly {role:string;text:string}[]){
  // Preserve a context-free catalog for setup screens and tool discovery.
  if(!message?.trim())return {status:true,configure:true};
  const direct=userText(message);
  const mentioned=channel.test(direct);
  if(mentioned)return {status:true,configure:configuration(direct)};
  // A short field-specific answer can follow a setup request. Never
  // borrow the subject from an assistant, quoted text or an older task.
  const previous=prior?.slice().reverse().find(m=>m.role==="user");
  const continued=!!previous&&direct.length<=120&&field.test(direct)&&!/(?:其他|其它|别的|另一|邮箱|钉钉|企业微信|telegram)/i.test(direct)&&configuration(userText(previous.text));
  return {status:continued,configure:continued&&!indirect.test(direct)&&
    (change.test(direct)||/^(?:cli_|oc_|app\s*id|默认群|默认会话)/i.test(direct))};
}
