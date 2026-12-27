import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "../lib/scratch-git.mjs";
import { cargoTest, chanceByLuck, notTheSame, ranNoTest, reason, shellQuoted, summary, testsIn, verdict } from "./repeat-check.mjs";

const script = fileURLToPath(new URL("./repeat-check.mjs", import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "repeat-check-")));
test.after(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }));

const FLAKY = `import { mkdirSync } from "node:fs";
import { state } from "./state.mjs";
let run = 0;
for (;; run++) try { mkdirSync(process.env.RUNS + "/" + run); break; } catch {}
if (state === "racy" && run % 4 === 1) throw new RangeError("lost the race in run " + run);
if (state === "hangs" && run % 4 === 1) setInterval(() => {}, 1000);
`;

function checkout(before, after, files = {}) {
  const repo = mkdtempSync(join(scratch, "repo-"));
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...args], { encoding: "utf8" });
  const state = (value) => writeFileSync(join(repo, "state.mjs"), `export const state = "${value}";\n`);
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  for (const [name, text] of Object.entries({ "flaky.mjs": FLAKY, ...files })) writeFileSync(join(repo, name), text);
  mkdirSync(join(repo, "kept"));
  cpSync(script, join(repo, "kept", "check.mjs"));
  state(before);
  git("add", ".");
  git("commit", "-qm", "before");
  if (after) {
    state(after);
    const patch = execFileSync("git", ["-C", repo, "diff", "-R", "--binary", "--full-index"]);
    writeFileSync(join(repo, "kept", "patch"), patch);
    git("add", ".");
    git("commit", "-qm", "after");
  }
  return repo;
}

function check(repo, [runs, atOnce, busy], command, env = {}) {
  const folder = join(mkdtempSync(join(scratch, "tmp-")), "linked");
  const real = mkdtempSync(join(scratch, "real-"));
  symlinkSync(real, folder, "junction");
  const seen = join(folder, "runs");
  mkdirSync(seen);
  const { NODE_TEST_CONTEXT: _, ...inherited } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, ["kept/check.mjs", "kept", String(runs), String(atOnce), String(busy), ...command], {
    cwd: repo,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...inherited, TMPDIR: folder, TMP: folder, TEMP: folder, RUNS: seen, ...env },
  });
  assert.deepEqual(readdirSync(folder).filter((name) => name.startsWith("agent-repeat")), [], "nothing is left in the temp folder");
  return { status, said: stdout + stderr, tried: readdirSync(seen).length };
}

test("a race is counted on both sides, with its messages grouped, and proven when only the old code loses it", () => {
  const { status, said, tried } = check(checkout("racy", "fixed"), [20, 4, 1], ["node", "flaky.mjs"]);
  assert.equal(status, 0, said);
  assert.match(said, /repeat before: Without the change\nrepeat before: .* CPUs, 4 at once beside 1 busy loops\n/);
  assert.match(said, /repeat before: 5 of 20 runs failed\nrepeat before: {3}5x RangeError: lost the race in run \d+\nrepeat before: a run took [\d.]+ s \(middle\), [\d.]+ s \(slowest\)\n/);
  assert.match(said, /repeat after: 0 of 20 runs failed\n/);
  assert.match(said, /repeat: PROVEN: 5 of 20 runs failed without the change, 0 of 20 with it/);
  assert.equal(tried, 40);
  assert.equal(said.split("the first run that failed ended with").length, 2, "only one failing run's output is shown for a side");
});

test("a change that doesn't end the failures, or a test that never failed, proves nothing", () => {
  assert.match(check(checkout("racy", "racy2"), [8, 2, 0], ["node", "-e", "process.exit(3)"]).said, /repeat after: 8 of 8 runs failed\nrepeat after: {3}8x exit 3\n[\s\S]*NOT PROVEN: it still fails with the change: 8 of 8/);
  const calm = check(checkout("fine", "fixed"), [6, 2, 0], ["node", "flaky.mjs"]);
  assert.equal(calm.status, 1);
  assert.match(calm.said, /NOT PROVEN: it never failed without the change in 6 runs\. Try more runs/);
});

test("a run that hangs is stopped, counted and named", () => {
  const { status, said } = check(checkout("hangs"), [4, 4, 0], ["node", "flaky.mjs"], { AGENT_TEST_SECONDS: "3" });
  assert.equal(status, 1, said);
  assert.match(said, /repeat now: 1 of 4 runs failed\nrepeat now: {3}1x ran out of time \(\d+ s\)\n/);
});

test("a side that runs out of time says how many runs it did", () => {
  const { said } = check(checkout("fine"), [400, 2, 0], ["node", "-e", "setTimeout(() => {}, 300)"], { AGENT_REPEAT_SECONDS: "2" });
  assert.match(said, /repeat now: time ran out after \d+ of 400 runs/);
});

test("arguments with spaces, quotes and dollars arrive unchanged", () => {
  const args = ["two words", "it's $HOME", 'say "hi"', "*"];
  const { status, said } = check(checkout("fine", undefined, { "args.mjs": `if (JSON.stringify(process.argv.slice(2)) !== ${JSON.stringify(JSON.stringify(args))}) throw new Error(JSON.stringify(process.argv))` }), [2, 1, 0], ["node", "args.mjs", ...args]);
  assert.equal(status, 0, said);
  assert.equal(shellQuoted(["it's"]), `'it'\\''s'`);
});

test("a command that can't start or runs no test proves nothing", () => {
  const missing = check(checkout("racy", "fixed"), [5, 2, 0], ["no-such-program-here"]);
  assert.equal(missing.status, 1);
  assert.match(missing.said, /NOT PROVEN: with the change, the command couldn't start/);
  const none = check(checkout("fine", undefined, { "a.test.mjs": 'import test from "node:test"; test("one", () => {});' }), [5, 2, 0], ["node", "--test", "--test-name-pattern=nothing-like-it", "a.test.mjs"]);
  assert.equal(none.status, 1, none.said);
  assert.match(none.said, /NOT PROVEN: this code, the command ran no test/);
  assert.equal(check(checkout("fine", undefined, { "a.test.mjs": 'import test from "node:test"; test("one", () => {});' }), [2, 2, 0], ["node", "--test", "--test-name-pattern=one", "a.test.mjs"]).status, 0);
  assert.ok(ranNoTest("running 0 tests\n\ntest result: ok. 0 passed"));
  assert.ok(ranNoTest("Ran 0 tests in 0.000s\n\nOK"));
  assert.ok(!ranNoTest("running 0 tests\n\nrunning 3 tests\n"));
  assert.ok(!ranNoTest("ran 10 tests, running 0 tests later"));
});

test("cargo test builds once for each side, and only its test programs repeat", { skip: process.platform === "win32" && "stands in for cargo with a bash script" }, () => {
  const bin = mkdtempSync(join(scratch, "bin-"));
  const calls = join(bin, "calls");
  const cargo = (builds) => {
    rmSync(calls, { force: true });
    writeFileSync(
      join(bin, "cargo"),
      `#!/bin/bash
if [ "$1" = -vV ]; then echo "host: x86_64-test-os.1"; exit 0; fi
echo "$*" >> "${calls}"
${builds ? "" : 'grep -q fixed state.mjs || { echo "error[E0425]"; exit 101; }'}
printf '#!/bin/bash\\necho "running 0 tests"\\n' > "${bin}/empty"
printf '#!/bin/bash\\necho "running 1 test"; echo "$*" >> "${bin}/args"; exec node "%s/flaky.mjs"\\n' "$PWD" > "${bin}/real"
chmod +x "${bin}/empty" "${bin}/real"
$CARGO_TARGET_X86_64_TEST_OS_1_RUNNER "${bin}/empty" --exact && $CARGO_TARGET_X86_64_TEST_OS_1_RUNNER "${bin}/real" --exact
`,
    );
    chmodSync(join(bin, "cargo"), 0o755);
  };
  const env = { PATH: `${bin}${delimiter}${process.env.PATH}` };
  cargo(true);
  const built = check(checkout("racy", "fixed"), [20, 4, 0], ["cargo", "test", "-p", "demo", "--lib", "race", "--", "--exact"], env);
  assert.equal(built.status, 0, built.said);
  assert.match(built.said, /repeat: PROVEN: 5 of 20/);
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), Array(2).fill("test -p demo --lib race -- --exact"));
  assert.equal(readFileSync(join(bin, "args"), "utf8").trim().split("\n").length, 40);
  cargo(false);
  const broken = check(checkout("racy", "fixed"), [4, 2, 0], ["cargo", "test", "--lib"], env);
  assert.equal(broken.status, 1);
  assert.match(broken.said, /NOT PROVEN: without the change, cargo test didn't build or start it \(exit 101\)/);
  rmSync(calls);
  assert.match(check(checkout("fine"), [4, 2, 0], ["cargo", "test", "race"], env).said, /NOT PROVEN: this cargo test also runs doctests/);
  assert.ok(!existsSync(calls));
});

test("cargo test is found behind env, a path and a toolchain", () => {
  assert.deepEqual(cargoTest(["env", "A=b", "/x/cargo", "+nightly", "t", "--test=race", "--target", "a-b"]), { cargo: ["env", "A=b", "/x/cargo", "+nightly"], named: true, target: "a-b" });
  assert.equal(cargoTest(["cargo", "test", "race", "--", "--lib"]).named, false);
  assert.equal(cargoTest(["cargo", "build"]), null);
  assert.equal(cargoTest(["bash", "-c", "cargo test"]), null);
});

test("the reason is the failing line of a Rust, Node or Python test, and otherwise the last line", () => {
  const reasons = [
    ["thread 'main' panicked at src/a.rs:3:9:\nthe fade shows its layer\nnote: run with", "the fade shows its layer"],
    ["✖ race (3ms)\n  AssertionError [ERR_ASSERTION]: 1 == 2\n      at x", "AssertionError [ERR_ASSERTION]: 1 == 2"],
    ['Traceback (most recent call last):\n  File "a.py", line 1\n    raise ValueError("x")\njson.decoder.JSONDecodeError: no value\r\n', "json.decoder.JSONDecodeError: no value"],
    ["\u001b[31mbuilding\u001b[0m\nport in use\n\n", "port in use"],
    ["", "exit 4"],
  ];
  for (const [output, expected] of reasons) assert.equal(reason(output, "exit 4"), expected);
});

test("a few failures before and none after are called luck until there are enough", () => {
  const side = (failed, runs) => ({ failed, runs });
  assert.equal(chanceByLuck(side(1, 50), side(0, 50)), 0.5);
  assert.equal(verdict(side(4, 100), side(0, 100)).proven, false);
  assert.match(verdict(side(4, 100), side(0, 100)).text, /too few failures without the change to tell.* 6\.1% of the time/);
  assert.equal(verdict(side(5, 100), side(0, 100)).proven, true);
  assert.equal(verdict(side(100, 100), side(1, 100)).proven, false);
  assert.match(verdict(side(173, 288), side(0, 288)).text, /less than 0\.1% of the time/);
});

test("a summary shows the five most common messages and how many more there were", () => {
  const results = "abcdefg".split("").flatMap((letter, i) => Array.from({ length: 8 - i }, (_, n) => ({ ms: 1000 * n, why: `${letter} broke at 0x${n}f after ${n}.5 ms` })));
  const { lines, failed, runs } = summary("Title", [...results, { ms: 20_000, why: "" }], 36);
  assert.deepEqual([failed, runs], [35, 36]);
  assert.deepEqual(lines.slice(1, 4), ["35 of 36 runs failed", "  8x a broke at 0x0f after 0.5 ms", "  7x b broke at 0x0f after 0.5 ms"]);
  assert.equal(lines.at(-2), "  and 2 other messages");
  assert.match(lines.at(-1), /, 20 s \(slowest\)$/);
});

test("the two results in a CI log become one text file each", () => {
  const log = join(scratch, "ci.log");
  writeFileSync(log, "repeat: with the change: 9 runs\nrepeat before: Without the change\nrepeat before: \nrepeat before:   3x lost\nrepeat after: With the change\nrepeat: PROVEN: x\n");
  const { stdout } = spawnSync(process.execPath, [script, "--cards", log, join(scratch, "77")], { encoding: "utf8" });
  assert.equal(stdout, ["before", "after"].map((side) => `run: result as text in ${join(scratch, `77.${side}.txt`)}\n`).join(""));
  assert.equal(readFileSync(join(scratch, "77.before.txt"), "utf8"), "Without the change\n\n  3x lost\n");
  assert.equal(readFileSync(join(scratch, "77.after.txt"), "utf8"), "With the change\n");
});

test("long messages that differ only in their numbers stay one group, shown cut short", () => {
  const results = [1.5, 22.75, 333.125].map((at) => ({ ms: 10, why: `${"x".repeat(140)} started at ${at}, ended at ${at + 1}` }));
  const { lines } = summary("Title", results, 3);
  assert.deepEqual(lines.slice(2, -1), [`  3x ${results[0].why.slice(0, 160)}…`]);
});

test("the very first run counts, so a failure in it is never lost", () => {
  const files = { "once.mjs": 'import { mkdirSync } from "node:fs"; try { mkdirSync(process.env.RUNS + "/0"); } catch { process.exit(0); } throw new Error("only the first");' };
  const { status, said } = check(checkout("fine", undefined, files), [5, 2, 0], ["node", "once.mjs"]);
  assert.equal(status, 1, said);
  assert.match(said, /repeat now: 1 of 5 runs failed\nrepeat now: {3}1x Error: only the first/);
});

test("code that doesn't load without the change is no failing test", () => {
  const imports = 'import { state } from "./state.mjs";\nimport test from "node:test";\ntest("fixed", () => { if (state !== "fixed") throw new Error("no"); });\n';
  const broken = checkout('fine"; const = "', "fixed", { "a.test.mjs": imports, "plain.mjs": 'import { state } from "./state.mjs"; if (state !== "fixed") throw new Error("no");' });
  const tested = check(broken, [6, 3, 0], ["node", "--test", "a.test.mjs"]);
  assert.equal(tested.status, 1, tested.said);
  assert.match(tested.said, /repeat before: 6 of 6 runs failed[\s\S]*NOT PROVEN: without the change this didn't run: fixed\. A failure to load/);
  const again = checkout('fine"; const = "', "fixed", { "plain.mjs": 'import { state } from "./state.mjs"; if (state !== "fixed") throw new Error("no");' });
  assert.match(check(again, [6, 3, 0], ["node", "plain.mjs"]).said, /NOT PROVEN: without the change the code doesn't load: SyntaxError/);
  const works = checkout("fine", "fixed", { "a.test.mjs": imports });
  assert.match(check(works, [6, 3, 0], ["node", "--test", "a.test.mjs"]).said, /PROVEN: 6 of 6 runs failed without the change, 0 of 6 with it/);
});

test("only the same tests from one test program are compared", () => {
  const ran = (program, tests, why = "") => [{ ms: 1, why: "stopped by SIGABRT", program }, { ms: 1, why, tests, program }];
  const lib = "/t/deps/demo-0123456789abcdef";
  assert.equal(notTheSame(ran(lib, ["race"]), ran("/u/demo-fedcba9876543210", ["race"])), "");
  assert.equal(notTheSame(ran("C:/t/demo-0123456789abcdef.exe", []), ran("C:/t/demo-fedcba9876543210.exe", [])), "");
  assert.match(notTheSame(ran(lib, ["calm", "race"]), ran(lib, ["calm"])), /^with the change this didn't run: race$/);
  assert.match(notTheSame(ran(lib, ["calm"]), ran(lib, ["calm", "race"])), /^without the change this didn't run: race\./);
  assert.match(notTheSame(ran(lib, ["race"]), [...ran(lib, ["race"]), ...ran("/t/other-0123456789abcdef", ["race"])]), /^more than one test program ran \(demo, other\)/);
  assert.equal(notTheSame([{ ms: 1, why: "ran out of time (120 s)", program: lib }], ran(lib, ["race"])), "", "a test that always hangs never lists its tests");
});

test("the tests that ran are read from Rust, Node and Python output", () => {
  assert.deepEqual(testsIn("running 3 tests\ntest a::two ... FAILED\ntest a::one ... ok\ntest b - should panic ... ok\n"), ["a::one", "a::two", "b"]);
  assert.deepEqual(testsIn("✖ race: it's late (3.5ms)\n  ✔ inner (1ms)\nℹ tests 2\n✖ failing tests:\n✖ race: it's late (3.5ms)\n"), ["inner", "race: it's late"]);
  assert.deepEqual(testsIn("..F\nRan 3 tests in 0.1s\n"), ["Ran 3 tests"]);
  assert.deepEqual(testsIn("ERROR: test_x (unittest.loader._FailedTest.test_x)\nRan 1 test in 0.0s\n"), ["a module that didn't load"]);
});
