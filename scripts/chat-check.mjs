/**
 * Ask a running AlwaysOn server one chat message and print the reply + tools.
 *
 *   node scripts/chat-check.mjs "列出我现在的 Monitor"
 *   APP_URL=http://127.0.0.1:8787 MESSAGE="你好" node scripts/chat-check.mjs
 *
 * Useful as a smoke test for the real-model chat path without opening the UI.
 */
const baseUrl = (process.env.APP_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const message = process.argv[2] || process.env.MESSAGE || "你好，简要介绍一下你能做什么";

const response = await fetch(`${baseUrl}/api/chat`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ message }),
});

if (!response.ok || !response.body) {
  console.error(`HTTP ${response.status}: ${await response.text()}`);
  process.exit(1);
}

const decoder = new TextDecoder();
let buffer = "";
let text = "";
const tools = [];
const errors = [];

for await (const chunk of response.body) {
  buffer += decoder.decode(chunk, { stream: true });
  let index = buffer.indexOf("\n\n");
  while (index >= 0) {
    const block = buffer.slice(0, index);
    buffer = buffer.slice(index + 2);
    const dataLine = block.split("\n").find((line) => line.startsWith("data: "));
    if (dataLine) {
      try {
        const event = JSON.parse(dataLine.slice(6));
        if (event.type === "delta") text += event.text;
        else if (event.type === "tool" && event.phase === "start") tools.push(String(event.name));
        else if (event.type === "error") errors.push(String(event.message));
      } catch {
        // ignore malformed frame
      }
    }
    index = buffer.indexOf("\n\n");
  }
}

console.log(JSON.stringify({ tools, errors, reply: text.trim() }, null, 2));
if (errors.length) process.exitCode = 1;
