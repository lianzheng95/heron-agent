import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const source = "data/alwayson.db";
const targetDir = "data-autotest";
const target = path.join(targetDir, "alwayson.db");
fs.mkdirSync(targetDir, { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) {
  const file = target + suffix;
  if (fs.existsSync(file)) fs.rmSync(file);
}
const db = new DatabaseSync(source, { readOnly: true });
db.exec(`VACUUM INTO '${path.resolve(target).replace(/\\/g, "/")}'`);
db.close();
console.log("cloned", target, fs.statSync(target).size);
