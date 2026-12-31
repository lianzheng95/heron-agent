// electron-builder may omit peers present in npm's development tree. Check the
// shipped app itself, including mandatory DSH peers used only on later turns.
const fs = require("node:fs");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const { registerHooks } = require("node:module");

function inside(root, file) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}

function verifyHarness(appDir) {
  const root = fs.realpathSync(appDir);
  const seen = new Set();
  function visit(file) {
    if (seen.has(file)) return;
    seen.add(file);
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      if (!name.startsWith("@deepseek-ai/") || pkg.optionalDependencies?.[name] ||
          pkg.peerDependenciesMeta?.[name]?.optional) continue;
      // Respect nested npm installs, but never walk above resources/app.
      let found;
      for (let dir = path.dirname(file); inside(root, dir); dir = path.dirname(dir)) {
        const candidate = path.join(dir, "node_modules", name, "package.json");
        if (fs.existsSync(candidate)) {
          found = fs.realpathSync(candidate);
          break;
        }
        if (dir === root) break;
      }
      if (!found || !inside(root, found)) throw new Error(`Missing packaged dependency: ${pkg.name} -> ${name}`);
      visit(found);
    }
  }
  visit(path.join(root, "package.json"));
}

// Preload only in the packaging smoke test. A different cwd or an empty
// NODE_PATH alone cannot stop normal resolution through ancestor directories.
function isolateSmokeTest(appDir) {
  const root = fs.realpathSync(appDir);
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context);
      if (result.url.startsWith("file:") && !inside(root, fileURLToPath(result.url))) {
        throw new Error("Packaged server resolved a file outside resources/app");
      }
      return result;
    },
  });
}

if (process.env.HERON_PACK_SMOKE === "1") isolateSmokeTest(process.cwd());
module.exports = { verifyHarness, isolateSmokeTest };
