import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { USER_AGENT, VERSION } from "../server/version.js";

test("VERSION matches package.json", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  assert.equal(VERSION, pkg.version);
});

test("USER_AGENT is derived from VERSION", () => {
  assert.equal(USER_AGENT, `Heron/${VERSION}`);
});
