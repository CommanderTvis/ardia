import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { maskLiterals, read, root, rustFns, withoutComments } from "../lib/gpui-source.mjs";

const QUERY = /\bCGWindowList\w+\s*\(/;
const calls = (names) => names.length ? new RegExp(`(?<!\\bfn )\\b(?:${names.join("|")})\\s*\\(`) : /(?!)/;

const insideWaits = (body) => [...body.matchAll(/\b(?:pump_until|wait_until)\s*\(/g)].map((wait) => {
  const open = wait.index + wait[0].length - 1;
  for (let at = open, depth = 0; at < body.length; at++) {
    if (body[at] === "(") depth++;
    else if (body[at] === ")" && --depth === 0) return body.slice(open, at + 1);
  }
  return body.slice(open);
}).join("\n");

const judgedAtOnce = (source) => {
  const fns = rustFns(maskLiterals(withoutComments(source))).filter(({ name }) => !/^CGWindowList/.test(name))
    .map(({ name, body }) => ({ name, body: body.slice(body.indexOf("{")) }));
  const readers = fns.filter(({ body }) => QUERY.test(body) && !QUERY.test(insideWaits(body))).map(({ name }) => name);
  const asks = calls(readers);
  const callers = fns.filter(({ body }) => asks.test(body));
  const waits = callers.filter(({ body }) => asks.test(insideWaits(body))).map(({ name }) => name);
  const early = callers.filter(({ name }) => !waits.includes(name)).map(({ name }) => name);
  const unused = readers.filter((name) => !callers.some(({ body }) => calls([name]).test(body)));
  const noWait = waits.length ? new RegExp(`(?:\\blet (\\w+) = )?\\b(?:${waits.join("|")})\\s*\\([^;]*?,\\s*0\\s*\\)([^;]*);`, "g") : /(?!)/g;
  const zero = fns.filter(({ body }) => [...body.matchAll(noWait)].some(([, kept, rest]) =>
    !kept || rest.trim() || !body.includes(`${kept}.is_err()`) || new RegExp(`\\b${kept}(?:\\s*\\?|\\s*\\.(?!is_err\\b))`).test(body))).map(({ name }) => name);
  return [...new Set([...early, ...unused, ...zero])];
};

test("a macOS test waits for the window server before it judges a window (#17588)", () => {
  const listed = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "crates", "third_party/gpui"], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\0");
  const tests = listed.filter((path) => /\/tests?(?:\/|\.rs$)|_tests?\.rs$/.test(path) && /\.(?:rs|mm?|swift)$/.test(path));
  const asking = tests.filter((path) => /\bCGWindowList\w+/.test(withoutComments(read(path))));
  assert.ok(asking.includes("crates/ardia-app/tests/macos_harnesses/hosted_input.rs"), "the check no longer finds the harness that asks the window server");
  assert.deepEqual(asking.filter((path) => !path.endsWith(".rs")), [], "ask from a Rust harness, through a helper that waits");
  assert.deepEqual(asking.flatMap((path) => judgedAtOnce(read(path)).map((name) => `${path}: ${name}`)), [],
    "AppKit shows a window before the window server lists it, by 420 ms on a busy Mac: ask again inside pump_until, as layer_once_listed does");
});

test("the window server check tells a wait from an answer taken at once", () => {
  const reader = "fn layer(w: &W) -> Result<i64, String> {\n    unsafe { CGWindowListCopyWindowInfo(1 << 3, w.id) }\n}\n";
  const waiter = "fn once_listed(w: &W, seconds: u64) -> Result<i64, String> {\n    let mut answer = layer(w);\n    pump_until(seconds, || {\n        answer = layer(w);\n        answer.is_ok()\n    });\n    answer\n}\n";
  const check = (body) => judgedAtOnce(`extern "C" {\n    fn CGWindowListCopyWindowInfo(option: u32, id: u32) -> *mut O;\n}\n${reader}${waiter}fn check() -> Result<(), String> {\n    show(&w);\n    ${body}\n}\n`);
  assert.deepEqual(check("once_listed(&w, LISTED_WITHIN).map(drop)"), []);
  assert.deepEqual(check("let early = once_listed(&w, 0);\n    ensure(early.is_err(), \"not yet\")"), []);
  assert.deepEqual(check("layer(&w).map(drop)"), ["check"], "the check that failed on CI");
  assert.deepEqual(check("pump_until(5, || visible(&w));\n    layer(&w).map(drop)"), ["check"], "waiting until AppKit calls the window visible is another event");
  assert.deepEqual(check("unsafe { CGWindowListCopyWindowInfo(1 << 3, w.id) };\n    Ok(())"), ["check"]);
  assert.deepEqual(check("once_listed(&w, 0)?;\n    Ok(())"), ["check"], "no time to wait");
  assert.deepEqual(check("let early = once_listed(&w, 0);\n    ensure(early.is_ok(), \"listed\")"), ["check"]);
});
