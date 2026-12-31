import fs from "node:fs";
import path from "node:path";
import { setup as standard, permit } from "../matrix/setup.mjs";
export { permit };
export async function setup(ctx) {
  await standard(ctx);
  if (!ctx.task.scenario) return;
  for (const [file, body] of Object.entries(ctx.task.files ?? {})) {
    if (!/^[a-z0-9_]+\.(md|csv|txt)$/.test(file)) throw Error("fixture path");
    fs.writeFileSync(path.join(ctx.workspaceDir, file), body, { flag: "wx" });
  }
}
