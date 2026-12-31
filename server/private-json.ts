import fs from "node:fs";
import { randomUUID } from "node:crypto";

/** Stage next to the destination so rename stays on one filesystem. Never
 * truncate another writer's file. Windows inherits the directory's ACL. */
export function writePrivateJson(file: string, value: unknown): void {
  const body = JSON.stringify(value, null, 2) + "\n";
  const temp = file + "." + randomUUID() + ".tmp";
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    try {
      fs.writeFileSync(fd, body, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch { /* preserve the original error */ }
    throw error;
  }
}
