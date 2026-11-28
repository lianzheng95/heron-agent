/**
 * Minimal ASAR reader (list / extract / grep) so audit rounds can inspect the
 * packaged DSH shell without launching Electron.
 *
 *   node scripts/audit/asar.mjs list <asar> [filterRegex]
 *   node scripts/audit/asar.mjs extract <asar> <innerPath> <outFile>
 *   node scripts/audit/asar.mjs grep <asar> <regex> [maxHits]
 */
import fs from "node:fs";

const [action, archive, ...rest] = process.argv.slice(2);
if (!action || !archive) {
  console.error("usage: asar.mjs <list|extract|grep> <archive> [...]");
  process.exit(2);
}

const fd = fs.openSync(archive, "r");

function readHeader() {
  // This build's asar uses a Chromium pickle prologue:
  // [uint32 4][uint32 total][uint32 ?][uint32 jsonLength][JSON ...]
  const prefix = Buffer.alloc(16);
  fs.readSync(fd, prefix, 0, 16, 0);
  const headerSize = prefix.readUInt32LE(12);
  if (headerSize <= 0 || headerSize > 64 * 1024 * 1024) throw new Error(`implausible asar header: ${headerSize}`);
  const jsonBuffer = Buffer.alloc(headerSize);
  fs.readSync(fd, jsonBuffer, 0, headerSize, 16);
  for (const start of [0, 8, 16]) {
    const text = jsonBuffer.toString("utf8", start);
    if (text.startsWith("{")) return { header: JSON.parse(text), base: 16 + Math.ceil(headerSize / 4) * 4 };
  }
  throw new Error("asar header did not start with JSON");
}

const { header, base } = readHeader();

function walk(node, prefix, out) {
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const full = prefix ? `${prefix}/${name}` : name;
    if (entry.files) walk(entry, full, out);
    else out.push({ path: full, size: entry.size, offset: Number(entry.offset) });
  }
}

const files = [];
walk(header, "", files);

function readFile(entry) {
  const buffer = Buffer.alloc(entry.size);
  fs.readSync(fd, buffer, 0, entry.size, base + entry.offset);
  return buffer;
}

if (action === "list") {
  const filter = rest[0] ? new RegExp(rest[0], "i") : null;
  for (const entry of files) {
    if (!filter || filter.test(entry.path)) console.log(`${entry.size}\t${entry.path}`);
  }
  console.log(`# ${files.length} files`);
} else if (action === "extract") {
  const entry = files.find((item) => item.path === rest[0]);
  if (!entry) {
    console.error("not found");
    process.exit(1);
  }
  fs.writeFileSync(rest[1], readFile(entry));
  console.log(`wrote ${rest[1]} (${entry.size})`);
} else if (action === "grep") {
  const pattern = new RegExp(rest[0], "i");
  const max = Number(rest[1] ?? 40);
  let hits = 0;
  for (const entry of files) {
    if (entry.size > 8_000_000) continue;
    const text = readFile(entry).toString("utf8");
    if (!pattern.test(text)) continue;
    for (const [index, line] of text.split("\n").entries()) {
      if (pattern.test(line)) {
        console.log(`${entry.path}:${index + 1}: ${line.slice(0, 400)}`);
        if (++hits >= max) process.exit(0);
      }
    }
  }
  console.log(`# ${hits} hits`);
}
fs.closeSync(fd);
