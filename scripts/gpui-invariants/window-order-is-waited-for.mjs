import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { functionBody, matches, read, root, withoutComments } from "../lib/gpui-source.mjs";

const HOME = "crates/ardia-app/tests/common/window_server.rs";
const isTestFile = (path) => /\/tests?(?:\/|\.rs$)|_tests?\.\w+$/.test(path);
const readsOrder = (code) => /\bordered(?:Windows|Index)\b/.test(withoutComments(code));
const readsItself = (path, code) => isTestFile(path) && path !== HOME && readsOrder(code);

function judgesTooEarly(home) {
  const body = functionBody(home, "once_stacked") ?? "";
  const problems = [];
  if (!/\bpump_until\(LISTED_WITHIN, \|\| \{\s*places = places_now\(windows\);\s*front_to_back\(&places\)\s*\}\)/.test(body)) problems.push("it doesn't look again until the windows stand as expected");
  if (matches(body, /\bplaces\s*=\s*([^=][^;]*);/g).some((value) => value !== "places_now(windows)") || (body.match(/\bplaces\s*=(?!=)/g) ?? []).length !== 2) problems.push("its places aren't only what it saw last");
  if (/\breturn\b/.test(body) || !/\bif front_to_back\(&places\) \{\s*Ok\(\(\)\)\s*\} else \{\s*Err\(/.test(body) || (body.match(/\bOk\(/g) ?? []).length !== 1) problems.push("it passes without the windows standing as expected");
  return problems;
}

test("macOS tests wait for the order of windows, since AppKit's answer can lag behind the window server (#18422)", () => {
  const readers = execFileSync("git", ["-C", root, "grep", "-lE", "--untracked", "ordered(Windows|Index)", "--", "crates/*.rs", "crates/*.m", "crates/*.mm", "third_party/gpui/*.rs"], { encoding: "utf8" }).trim().split("\n");
  assert.ok(readers.includes(HOME));
  assert.deepEqual(readers.filter((path) => readsItself(path, read(path))), [], `use once_stacked from ${HOME}`);
  assert.deepEqual(judgesTooEarly(withoutComments(read(HOME))), []);
});

test("the window order check finds a test that reads the order once and a helper that doesn't wait", () => {
  const once = "let index: isize = unsafe { msg_send![window, orderedIndex] };";
  assert.ok(readsItself("crates/a/tests/b.rs", once));
  assert.ok(readsItself("crates/a/src/b_tests.rs", "msg_send![app, orderedWindows]"));
  assert.ok(!readsItself("crates/a/src/b.rs", once), "the app may read the order");
  assert.ok(!readsItself("crates/a/tests/b.rs", `// ${once}\n`));
  const home = withoutComments(read(HOME));
  for (const [what, from, to] of [
    ["it looks once", "            places = places_now(windows);\n", ""],
    ["it returns before the wait", "    if !front_to_back(&places) {", "    if places.is_empty() { return Ok(()); }\n    if !front_to_back(&places) {"],
    ["it forgets what it saw", "    if front_to_back(&places) {", "    places = Vec::new();\n    if front_to_back(&places) {"],
    ["it always passes", "    if front_to_back(&places) {", "    if true {"],
  ]) {
    assert.equal(home.split(from).length, 2, what);
    assert.notDeepEqual(judgesTooEarly(home.replace(from, to)), [], what);
  }
});
