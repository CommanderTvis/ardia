import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import "../lib/scratch-git.mjs";
import { touches, withoutMainsFailures } from "./main-already-fails.mjs";
import { runTestFile } from "./select-root-tests.mjs";

delete process.env.NODE_TEST_CONTEXT;
const root = fileURLToPath(new URL("../../", import.meta.url));
const RULES = JSON.parse(readFileSync(join(root, "scripts/ci/main-already-fails.json"), "utf8"));

test("a rule main may fail for everyone compares its whole list of findings last, so no finding can hide another", () => {
  assert.ok(Object.keys(RULES).length > 0);
  for (const [file, names] of Object.entries(RULES)) {
    const source = readFileSync(join(root, file), "utf8");
    for (const name of names) {
      const starts = [...source.matchAll(/^test\("((?:[^"\\]|\\.)*)"/gm)].filter(([, title]) => JSON.parse(`"${title}"`) === name);
      assert.equal(starts.length, 1, `${file} has one test "${name}"`);
      const body = source.slice(starts[0].index, source.indexOf("\n});", starts[0].index));
      const asserts = [...body.matchAll(/\bassert(?:\.(\w+))?\(/g)].map(([, method]) => method);
      assert.equal(asserts.at(-1), "deepEqual", `${file}: "${name}" must end with the comparison of its whole list`);
      assert.equal(asserts.filter((method) => method === "deepEqual").length, 1, `${file}: "${name}" must compare one list`);
    }
  }
});

test("a change to the file a finding is about is seen in the way each listed rule names it", () => {
  const samples = {
    "scripts/ci/select-root-tests.test.mjs": ["scripts/lib/new.mjs", "scripts/lib/new.mjs leaves scripts/lib/new.test.mjs out of the scoped run"],
    "scripts/ci/workflow-paths.test.mjs": [".github/workflows/linux.yml", "linux.yml on.pull_request.paths names scripts/linux/release.sh without scripts/lib/cargo-path.sh"],
    "scripts/lib/cargo-path.test.mjs": ["scripts/new.sh", 'scripts/new.sh: PATH="$HOME/.cargo/bin:$PATH"'],
    "scripts/lib/control-start.test.mjs": ["scripts/linux/new.mjs", "linux/new.mjs"],
    "scripts/lib/entry-guards.test.mjs": ["scripts/new.mjs", "scripts/new.mjs:unresolved: 3: if (process.argv[1] === fileURLToPath(import.meta.url)) {"],
    "scripts/lib/packages.test.mjs": ["scripts/ci/kani.test.mjs", "scripts/ci/kani.test.mjs: yaml"],
    "scripts/lint-pipefail-readers.test.mjs": [".github/workflows/linux.yml", ".github/workflows/linux.yml:12: head under pipefail: head -1"],
  };
  assert.deepEqual(Object.keys(samples), Object.keys(RULES), "give each listed rule a real finding and the file it is about");
  for (const [file, [path, finding]] of Object.entries(samples)) {
    const seen = (changed) => touches([changed], { file, failures: [{ actual: [finding], expected: [] }] });
    assert.ok(seen(path), `${file}: ${finding}`);
    assert.ok(seen(file), `${file}: the rule itself`);
    for (const other of ["docs/new.md", `${path}.md`, path.replace("/new", "/renew").replace("linux.yml", "gnu-linux.yml").replace("kani", "nakani")]) assert.ok(!seen(other), `${file}: ${other}`);
  }
});

test("the jobs that only plan the tests check out every file the runner loads at its start", () => {
  const imports = [...readFileSync(join(root, "scripts/ci/select-root-tests.mjs"), "utf8").matchAll(/^import .* from "(\.[^"]+)";$/gm)].map(([, path]) => posix.join("/scripts/ci", path));
  assert.ok(imports.length > 0);
  for (const workflow of ["checks", "macos-scripts"]) {
    const text = readFileSync(join(root, `.github/workflows/${workflow}.yml`), "utf8");
    assert.deepEqual(imports.filter((path) => !text.includes(`\n            ${path}\n`)), [], `${workflow}.yml: check the file out, or import it only when a test runs`);
  }
});

test("a rule main already breaks fails main and every change to its findings, not an unrelated pull request (#18436)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "main-already-fails-"));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const file = "rules.test.mjs";
  const rule = (list = "found", more = "") => `import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
const found = readdirSync("src").sort().filter((name) => readFileSync("src/" + name, "utf8").includes(readFileSync("forbidden", "utf8").trim())).map((name) => (name.endsWith(".yml") ? "" : "src/") + name + " is bad");
test("no source is bad (yet)", () => { assert.deepEqual(${list}, []); });
test("the first source is good", () => { assert.ok(!found.length, "one is bad"); });
test("the sources can be read", () => { assert.ok(!readFileSync("src/c", "utf8").includes("broken")); });
${more}`;
  const put = (path, text) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const onlyList = (text) => text.replace(/^test\("the first.*\n/m, "");
  const judge = async (event, rules = { [file]: ["no source is bad (yet)"] }) => {
    const said = [];
    const outcome = await runTestFile(file, { cwd: folder });
    assert.equal(outcome.code, 1, outcome.output);
    const left = await withoutMainsFailures([outcome], { cwd: folder, event, rules, run: runTestFile, log: (line) => said.push(line) });
    assert.equal(git("worktree", "list").split("\n").length, 1);
    assert.equal(said.length, left.length ? 0 : 1);
    return left.length ? "fails" : "passes";
  };
  const pull = (edit, rules) => {
    git("checkout", "-q", "-B", "change", "main");
    edit();
    git("add", "-A");
    git("commit", "-qm", "change");
    git("checkout", "-q", "--detach", "main");
    git("merge", "-q", "--no-ff", "--no-edit", "change");
    return judge("pull_request", rules);
  };
  try {
    git("init", "-q", "-b", "main");
    for (const name of ["b", "c"]) put(`src/${name}`, "good\n");
    put("src/a", "bad\n");
    put("src/b", "good but odd\n");
    put("forbidden", "bad\n");
    put("src/w.yml", "bad\n");
    put(file, onlyList(rule()));
    git("add", "-A");
    git("commit", "-qm", "a rule and a change that breaks it");
    assert.equal(await judge("push"), "fails", "main stays strict");

    assert.equal(await pull(() => put("docs/note", "new\n")), "passes");
    assert.equal(await pull(() => put("docs/note", "new\n"), {}), "fails", "only rules on the list");
    assert.equal(await pull(() => put("src/d", "bad\n")), "fails", "one more finding");
    assert.equal(await pull(() => put("src/a", "bad\nbad\n")), "fails", "more of it in a file already found");
    assert.equal(await pull(() => put("src/w.yml", "bad, still\n")), "fails", "the same in a file found by its name alone");
    assert.equal(await pull(() => { put("src/a", "good\n"); put("src/b", "bad\n"); }), "fails", "another finding instead");
    assert.equal(await pull(() => put("forbidden", "odd\n")), "fails", "a file it doesn't touch, found through another");
    assert.equal(await pull(() => put("src/c", "broken\n")), "fails", "another test fails too");
    assert.equal(await pull(() => put(file, `${onlyList(rule())}\n`)), "fails", "a change to the rule itself");
    assert.equal(await pull(() => put(file, onlyList(rule("found.concat(1)")))), "fails", "not a list of findings");

    git("checkout", "-q", "main");
    put(file, rule());
    git("commit", "-qam", "a test that stops at its first finding");
    assert.equal(await pull(() => put("docs/note", "new\n"), { [file]: ["no source is bad (yet)", "the first source is good"] }), "fails", "it can't show a second one");

    git("checkout", "-q", "-f", "main");
    for (const name of ["a", "w.yml"]) put(`src/${name}`, "good\n");
    git("commit", "-qam", "main is fixed");
    assert.equal(await pull(() => put("src/b", "bad\n"), { [file]: ["no source is bad (yet)"] }), "fails", "main passes it");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
