#!/usr/bin/env node
/**
 * Fail the build if a secret-looking string is tracked by git.
 *
 *   npm run check:secrets
 *
 * Git history is not scanned here (rewriting it is a separate decision); this
 * guards the current tree, which is what a pull request can introduce.
 * `.env.example` is expected to contain empty values only.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const PATTERNS = [
  { name: "DeepSeek/OpenAI style key", re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: "Tavily key", re: /\btvly-[A-Za-z0-9_-]{20,}\b/ },
  { name: "GitHub token", re: /\b(gh[pousr]_[A-Za-z0-9]{30,})\b/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
];

const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|tgz|pdf|asar|db)$/i;

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean)
  .filter((file) => !BINARY.test(file));

const findings = [];
for (const file of tracked) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    for (const pattern of PATTERNS) {
      if (!pattern.re.test(lines[index])) continue;
      // Placeholders in docs and UI hints are short by construction; only a
      // real-looking value reaches here.
      findings.push({ file, line: index + 1, name: pattern.name, text: lines[index].trim().slice(0, 120) });
    }
  }
}

if (findings.length === 0) {
  console.log(`check:secrets — ${tracked.length} tracked files, no secret patterns found.`);
  process.exit(0);
}

console.error(`check:secrets — ${findings.length} suspicious line(s):\n`);
for (const finding of findings) {
  console.error(`  ${finding.file}:${finding.line}  [${finding.name}]`);
  console.error(`    ${finding.text}`);
}
console.error(
  "\nRemove the value, rotate the key if it was ever real, then re-run. " +
    "If this is a documented placeholder, make it obviously fake (sk-...).",
);
process.exit(1);
