import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { STUCK } from "./stuck.mjs";

const helper = new URL("./end-soon.mjs", import.meta.url).href;
const run = (body) => {
  const { status, signal, stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", `import { endSoon } from ${JSON.stringify(helper)};\nconst exit = process.exit;\nprocess.exit = (code) => { console.log("process.exit"); exit(code); };\n${body}`], { encoding: "utf8", timeout: STUCK });
  return { status, signal, said: stdout.trim(), stderr };
};

test("a script with nothing left to do ends by itself, without process.exit (#19083)", () => {
  assert.deepEqual(run("endSoon(3, 100_000);"), { status: 3, signal: null, said: "", stderr: "" });
  assert.deepEqual(run('endSoon(3, 100_000);\nsetTimeout(() => console.log("last words"), 50);'), { status: 3, signal: null, said: "last words", stderr: "" });
});

test("a script that something keeps alive ends with its code once the time is up", () => {
  assert.deepEqual(run("setInterval(() => {}, 1000);\nendSoon(143, 50);"), { status: 143, signal: null, said: "process.exit", stderr: "" });
});

test("the first code stays, whatever the interrupted work still reports", () => {
  assert.deepEqual(run("console.log(endSoon(143, 100_000), endSoon(1, 100_000));\nprocess.exitCode = 1;"), { status: 143, signal: null, said: "true false", stderr: "" });
  assert.deepEqual(run("endSoon(0, 100_000);\nprocess.exitCode = 1;"), { status: 0, signal: null, said: "", stderr: "" });
});
