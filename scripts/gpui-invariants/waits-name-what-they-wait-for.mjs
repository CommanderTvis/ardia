import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { read, root, withoutComments } from "../lib/gpui-source.mjs";

const neverDone = /\bwait_\w+\(([^;|{}]*)\|[^|;]*\|\s*(?:\{\s*)?false\b([^;]*)/g;
const shortLimit = /\bDuration::from_millis\(\s*\d{1,3}\s*\)/;
const offenders = (source) => {
  const code = withoutComments(source);
  return [...code.matchAll(neverDone)]
    .filter(([, before, after]) => !shortLimit.test(before + after))
    .map((found) => code.slice(0, found.index).split("\n").length);
};

test("no Rust test waits for a condition that is never true, which always burns the whole time limit (#19014)", () => {
  const files = execFileSync("git", ["-C", root, "ls-files", "-z", "--", "crates/*.rs"], { encoding: "utf8" }).split("\0").filter((path) => path && existsSync(join(root, path)));
  assert.ok(files.includes("crates/ardia-app/src/control_events.rs"));
  const found = files.filter((path) => /\bwait_\w+\(/.test(read(path)))
    .flatMap((path) => offenders(read(path)).map((line) => `${path}:${line}`));
  assert.deepEqual(found, [], "wait for the state the test needs; to show that nothing was sent, send one more event through the same queue and check what came before it");
});

test("the never-true wait rule rejects long waits in any shape and allows real conditions and short limits", () => {
  for (const bad of [
    "let _ = wait_for(&buffer, &app, |_| false);",
    "let lines = wait_for(&buffer, &app, |_lines| { false });",
    "let _ = wait_for(\n    &buffer,\n    &app,\n    |_: &[Value]| false,\n);",
    "let _ = f.wait_for(Duration::from_secs(5), |_| false);",
    "let _ = f.wait_for(Duration::from_millis(5000), |_| false);",
    "wait_until_settled(&buffer, &app, || false);",
    "let _ = wait_pumping(r, || false, Duration::from_secs(3));",
  ]) assert.deepEqual(offenders(`\n${bad}`), [2], bad);
  for (const good of [
    "wait_until_settled(&buffer, &app, || !app.links_wait_on_hooks());",
    "let _ = wait_for(&buffer, &app, |_| waiting() == 0);",
    "let _ = f.wait_for(Duration::from_millis(300), |_| false);",
    "let _ = wait_pumping(r, || false, Duration::from_millis(300));",
    "fn wait_for(app: &AppCoordinator, found: impl Fn(&[Value]) -> bool) -> Vec<Value> {",
    "wait_for(&buffer, &app, found);\nlet none = list(|_| false);",
  ]) assert.deepEqual(offenders(good), [], good);
});
