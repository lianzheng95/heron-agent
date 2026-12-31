# 6 个平台的只读测试接入

共 8 个来源，每个来源 4 道单次题和 1 道常驻题。先完成一项，只读预检通过后再继续下一项。当前 4 个公开来源不需要在这里填写任何信息。

## 当前进度

12 月 29 日已完成飞书三项只读预检。18B 的云盘文件正文与样本一致，内容定位使用行号。18C 的 7 个字段和 7 条记录与 CSV 一致，保留重复编号与空负责人。18D 的工作表名和 A1 至 E12 的 60 个单元格全部匹配，包括空行和汇总行。预检仅验证访问和样本，正式任务另行评分。

下一步为钉钉待办 19A。用专用应用授权查询测试用户待办，在本机向导填写 AppKey、AppSecret 和该用户的 UnionId。请根据实际测试日调整样本的截止日期。

## 飞书文档导入步骤

1. 将[《北岸发布单》样本](../test/atomic/v1/staging/北岸发布单.md)原样上传飞书云盘，已有文件可以直接使用。也可[导入为在线文档](https://www.feishu.cn/hc/zh-CN/articles/360033241654)。
2. 云盘文件需为现有 Heron 应用开通 `drive:file:download` 并授权访问该文件。若返回 `99991672`，请在[应用权限管理](https://open.feishu.cn/document/faq/trouble-shooting/how-to-fix-the-99991672-error?lang=zh-CN)中申请权限并按提示发布。在线文档则需要[添加文档应用并授予阅读权限](https://open.feishu.cn/document/server-docs/docs/docs-overview?lang=zh-CN)。
3. 用 Edge 或 Chrome 打开[配置向导](connection-guide.html)，选择 `test/.private/credentials/atomic.json`。在 18B 粘贴 `/file/` 或 `/docx/` 直链并保存。两种配置二选一。云盘文件预检按完整样本核对正文，忽略换行格式及首尾空白。文件定位使用提取文本的行号，只有在线文档才有飞书原生块 ID。
4. 完成后回复“18B 已填好”。先按绑定的文档核对读取权限和样本，验证后再继续 18C。请勿在聊天、截图或提交记录中放入密钥或 Cookie。

## 逐项准备

| 顺序 | 平台 | 测试范围 | 本机配置字段 |
|---|---|---|---|
| 18B | 飞书文档 | 《北岸发布单》正文及行号或原生内容块 | `feishu.fileUrl` 或 `feishu.documentId` |
| 18C | 飞书多维表格 | 导入[北岸缺陷表](../test/atomic/v1/staging/北岸缺陷表.csv)，保留列名，授予字段和记录的读取权限 | `feishu.appToken`、`tableId` |
| 18D | 飞书电子表格 | 将[北岸排期](../test/atomic/v1/staging/北岸排期.csv)从“里程碑”工作表 A1 开始导入，保留汇总行，授予读取权限 | `feishu.spreadsheetToken`、`sheetId` |
| 19A | 钉钉待办 | 测试组织的指定用户，按[企业待办样本指引](dingtalk-sample-guide.md)准备 8 条工作待办。验收仅需读取权限，手工个人待办不会出现在企业待办列表 | `dingtalk_app.appKey`、`appSecret`、`unionId` |
| 35A | 京东网页 | 在 Heron 京东插件扫码后运行 `node --no-warnings --import tsx test/atomic/jd-session.mjs --bind`。重新扫码后需再次绑定。用 `node --no-warnings --import tsx test/atomic/probe.mjs 35A` 核对“罗技 M650”的商品链接和 SKU。 | `jd.heronSession` 仅保存绑定标识，与 `jd.cookieHeader` 二选一 |
| 36A | 淘宝网页 | 在 Heron 淘宝扫码并等待窗口自动关闭后运行 `node --no-warnings --import tsx test/atomic/shopping-session.mjs --bind taobao`。重新扫码后需再次绑定。用 `node --no-warnings --import tsx test/atomic/probe.mjs 36A` 核对“小米手环”的商品标题、编号及链接。 | `taobao.heronSession` 仅保存绑定标识，与 `taobao.cookieHeader` 二选一 |
| 38A | BOSS 直聘 | 运行 `node --no-warnings --import tsx test/atomic/boss-session.mjs --login`，在官方职位页完成安全验证和扫码，等待窗口关闭。运行 `node --no-warnings --import tsx test/atomic/probe.mjs 38A` 核对北京后端开发职位和岗位详情链接。需要本人完成网页验证时在命令末尾加 `--interactive`。自动读取失败时用 `node --no-warnings --import tsx test/atomic/boss-session.mjs --open` 打开同一专用会话人工复核。人工复核不计入自动通过率。 | `boss.heronSession` 仅保存绑定标识，与 `boss.sessionCookie` 二选一 |
| 39A | 脉脉 | 运行 `node --no-warnings --import tsx test/atomic/maimai-session.mjs --login`，在专用窗口登录并等窗口自动关闭。用 `node --no-warnings --import tsx test/atomic/probe.mjs 39A` 验证会话，按标题筛选北京职位列表前至多三页的“数据分析”岗位。 | `maimai.heronSession` 仅保存绑定标识，与 `maimai.sessionCookie` 二选一 |

网页测试仅用获授权的独立账号。会话信息仅在本机填写。测试不会加购、下单、发送消息、投递简历或写入业务数据。

## 本机校验

```powershell
node --no-warnings --import tsx test/atomic/check-access.mjs --init
node --no-warnings --import tsx test/atomic/probe.mjs 18B
```

第一条命令只检查本地字段及工具绑定，文件不存在时才创建空白配置。第二条仅对已指定的来源进行只读预检。两条命令都不调用模型，预检不计入正式通过率。使用 `check-access.mjs --all` 可同时核对东方财富、新浪财经、Remotive 和 Arbeitnow 的工具绑定。
