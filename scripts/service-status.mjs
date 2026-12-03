import "dotenv/config";

/**
 * Print the local service state: health, version, and a per-user data summary.
 *
 *   npm run service:status
 *   HERON_USER=alice npm run service:status
 *
 * The data endpoints are scoped to a local user, so a name is required before
 * they are queried; without one this prints the public health summary only.
 */
const url = process.env.APP_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
const user = process.env.HERON_USER || process.argv[2] || "";

async function main() {
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    console.log(`service:  ${url}`);
    console.log(`version:  ${health.version}${health.degraded ? " (degraded)" : ""}`);
    if (!user) {
      console.log("user:     (none) — set HERON_USER=<name> to show monitors/tasks/inbox");
      console.log("status:   ok");
      return;
    }
    const headers = { "x-user": encodeURIComponent(user) };
    const bootstrap = await (await fetch(`${url}/api/bootstrap`, { headers })).json();
    const state = bootstrap.state;
    const system = bootstrap.system;
    const supervisor = system?.supervisor;
    console.log(`user:     ${user}`);
    console.log(
      `monitors: ${state.monitors.length}  results: ${state.tasks.length}  inbox: ${system?.events?.pending ?? "?"}  chat: ${state.chat.length}`,
    );
    console.log(
      `sources:  ${state.sources.length}  daemon-supervisor: ${supervisor?.running ? `running (pid ${supervisor.pid})` : "not running"}`,
    );
    console.log("status:   ok");
  } catch (error) {
    console.error(`service:  ${url}`);
    console.error(`status:   down (${error instanceof Error ? error.message : String(error)})`);
    console.error("start it with:  npm run daemon   (or npm run autostart:install)");
    process.exitCode = 1;
  }
}

main();
