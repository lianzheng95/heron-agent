/**
 * Ask the running supervisor to stop gracefully.
 *
 *   npm run daemon:stop
 */
import fs from "node:fs";
import path from "node:path";

const file = path.join(process.cwd(), "logs", "daemon.stop");
const pidFile = path.join(process.cwd(), "logs", "daemon.pid");

if (!fs.existsSync(pidFile)) {
  console.log("没有正在运行的 daemon（logs/daemon.pid 不存在）");
  process.exit(0);
}

fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, new Date().toISOString());
console.log(`已请求停止（pid ${fs.readFileSync(pidFile, "utf8").trim()}）；最多 5 秒后退出。`);
