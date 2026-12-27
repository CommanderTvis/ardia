import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { functionBody, matches, read, root, withoutComments } from "../lib/gpui-source.mjs";

const HOME = "crates/ardia-app/tests/common/window_server.rs";
const APP_ASKS = {
  "crates/ardia-app/src/link_activation/mac/mod.rs": 1,
  "crates/ardia-app/src/link_activation/mac/window_list.rs": 2,
  "crates/ardia-app/src/recorder/macos.rs": 1,
  "crates/ardia-app/src/sidebar_edge/macos.rs": 4,
  "crates/ardia-engine/src/macos/pip/ArdiaPiPZoom+Routing.mm": 1,
};
const asks = (code) => (withoutComments(code).match(/\bCGWindowList\w+/g) ?? []).length;
const asksBy = (sources) => Object.fromEntries(sources.map(([path, text]) => [path, asks(text)]).filter(([path, count]) => count > 0 && path !== HOME));

function judgedTooEarly(home) {
  const body = functionBody(home, "layer_once_listed") ?? "";
  const problems = [];
  if (!/\bpump_until\(LISTED_WITHIN, \|\| \{\s*answer = listed_layer\(window\);\s*answer\.is_ok\(\)\s*\}\)/.test(body)) problems.push("it doesn't ask again until the window is listed");
  if (matches(body, /\banswer\s*=\s*([^=][^;]*);/g).some((value) => value !== "listed_layer(window)") || (body.match(/\banswer\s*=(?!=)/g) ?? []).length !== 2 || /&mut answer\b/.test(body)) problems.push("its answer isn't only what the window server said last");
  if (/\breturn\b/.test(body) || !/;?\s*\}?\s*answer\s*\.map_err\([^;]*\)\s*\}?\s*$/.test(body)) problems.push("it returns something else than the answer after the wait");
  return problems;
}

function missingIsNotKnown(home) {
  const body = functionBody(home, "not_listed_yet") ?? "";
  return /\bmatch layer_now\(window\) \{/.test(body) && /\bOk\(None\) => Ok\(\(\)\),/.test(body) && matches(body, /=>\s*(Ok\(\(\)\))/g).length === 1 ? [] : ["it passes without the window server saying that the window is missing"];
}

test("macOS tests ask the window server only through helpers that can't judge too early (#17588)", () => {
  const sources = execFileSync("git", ["-C", root, "grep", "-lE", "--untracked", "CGWindowList", "--", "crates/*.rs", "crates/*.m", "crates/*.mm", "third_party/gpui/*.rs"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.ok(sources.includes(HOME));
  assert.deepEqual(asksBy(sources.map((path) => [path, read(path)])), APP_ASKS,
    `AppKit shows a window before the window server lists it, by 2 s on a busy Mac: a test uses layer_once_listed from ${HOME}. Change a number here only for a query of the app itself`);
  const home = withoutComments(read(HOME));
  assert.deepEqual(matches(home, /^\s*pub(?:\([^)]*\))? (?:unsafe )?(\w+ \w+)/gm), ["fn layer_once_listed", "fn not_listed_yet"],
    "every other way to ask could judge an answer that came too early");
  assert.deepEqual(judgedTooEarly(home), [], "layer_once_listed");
  assert.deepEqual(missingIsNotKnown(home), [], "not_listed_yet");
  assert.ok(Number(/\bconst LISTED_WITHIN: u64 = (\d+);/.exec(home)?.[1]) >= 10, "a busy Mac needs seconds to list a window");
});

test("the window server check counts every query, wherever a test stands (#18556)", () => {
  const query = "unsafe { CGWindowListCopyWindowInfo(8, id) };";
  const app = `fn hit() { ${query} }\n`;
  const counted = (path, text) => asksBy([[path, text]])[path] ?? 0;
  assert.equal(counted("crates/a/src/b.rs", app), 1);
  for (const [where, added] of [
    ["a test module", `#[cfg(test)]\nmod tests {\n    fn check() { ${query} }\n}\n`],
    ["a test module with another attribute", `#[cfg(test)]\n#[allow(unused)]\nmod tests {\n    fn check() { ${query} }\n}\n`],
    ["a test outside a module", `#[test]\nfn check() { ${query} }\n`],
    ["a function only tests have", `#[cfg(test)]\nfn check() { ${query} }\n`],
  ]) assert.equal(counted("crates/a/src/b.rs", app + added), 2, where);
  assert.equal(counted("crates/a/tests/b.rs", `fn check() { ${query} }`), 1);
  assert.equal(counted("crates/a/tests/b.rs", "// CGWindowListCopyWindowInfo\n"), 0);
  assert.equal(counted(HOME, app), 0);
});

test("the window server check rejects a helper that judges its first answer or takes a failed lookup for a missing window (#18556)", () => {
  const home = withoutComments(read(HOME));
  const edit = (from, to) => {
    assert.equal(home.split(from).length, 2, from);
    return home.replace(from, to);
  };
  const first = "let mut answer = listed_layer(window);";
  const last = "answer.map_err(";
  for (const [what, edited] of [
    ["the first answer is returned", edit(first, `${first}\n    let first = answer.clone();`).replace(last, "first.map_err(")],
    ["the first answer is put back", edit(first, `${first}\n    let first = answer.clone();`).replace(last, `answer = first;\n    ${last}`)],
    ["the first answer is swapped back", edit(first, `${first}\n    let mut first = answer.clone();`).replace(last, `std::mem::swap(&mut answer, &mut first);\n    ${last}`)],
    ["it returns before the wait", edit(first, `${first}\n    if answer.is_err() { return answer; }`)],
    ["a new answer hides the last one", edit(last, `let answer = Ok(0);\n    ${last}`)],
    ["it asks only once", edit("            answer = listed_layer(window);\n", "")],
  ]) assert.notDeepEqual(judgedTooEarly(edited), [], what);
  assert.notDeepEqual(missingIsNotKnown(edit("Ok(None) => Ok(()),", "Ok(None) | Err(_) => Ok(()),")), []);
  assert.notDeepEqual(missingIsNotKnown(home.replace(/Err\(problem\) => Err\([^;]*?\)\),/, "Err(_) => Ok(()),")), []);
});
