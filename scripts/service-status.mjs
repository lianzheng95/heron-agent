/** Print the local service state: health, version, and a clean-data summary. */
const url = process.env.APP_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;

async function main() {
  try {
    const health = await (await fetch(`${url}/api/health`)).json();
    const bootstrap = await (await fetch(`${url}/api/bootstrap`)).json();
    const state = bootstrap.state;
    console.log(`service:  ${url}`);
    console.log(`version:  ${health.version}`);
    console.log(`monitors: ${state.monitors.length}  results: ${state.tasks.length}  inbox: --  chat: ${state.chat.length}`);
    console.log(`sources:  ${state.sources.length}  daemon-supervisor: ${bootstrap.server?.version ? "n/a" : "n/a"}`);
    console.log(`status:   ok`);
  } catch (error) {
    console.error(`service:  ${url}`);
    console.error(`status:   down (${error instanceof Error ? error.message : String(error)})`);
    console.error("start it with:  npm run service:install   (or run scripts\\run-server.cmd)");
    process.exitCode = 1;
  }
}

main();
