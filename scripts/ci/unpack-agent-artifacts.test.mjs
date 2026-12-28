import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { requirePackage } from "../lib/packages.cjs";

const YAML = requirePackage("yaml");
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const { steps } = YAML.parse(readFileSync(join(ROOT, ".github/workflows/agent-check.yml"), "utf8"), { merge: true }).jobs.run;
const at = (name) => steps.findIndex((step) => step.name === name);
const unpack = steps[at("Unpack artifacts of other agent checks")];
const windows = process.platform === "win32";
const filters = spawnSync(windows ? "python" : "python3", ["-I", "-c", "import tarfile; tarfile.data_filter"]).status === 0;
const real = { skip: !filters && !process.env.CI && "this Python is older than tarfile's safe filter" };

const temp = mkdtempSync(join(tmpdir(), "unpack-agent-artifacts-"));
test.after(() => rmSync(temp, { recursive: true, force: true }));
symlinkSync(ROOT, join(temp, ".agent-check-tools"), "junction");

const write = (path, text, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
};
const runner = (t) => {
  const dir = mkdtempSync(join(temp, "runner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const downloaded = (dir, name) => join(dir, "agent-downloads", name);
function run(dir) {
  const ran = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", unpack.run], { cwd: temp, encoding: "utf8", env: { ...process.env, RUNNER_TEMP: dir, RUNNER_OS: windows ? "Windows" : "Linux" } });
  return { status: ran.status, said: ran.stdout + ran.stderr };
}
function pack(dir, name, files) {
  const made = join(dir, "made");
  for (const [path, text] of Object.entries(files)) write(join(made, path), text, path.endsWith(".sh") ? 0o755 : 0o644);
  mkdirSync(downloaded(dir, name), { recursive: true });
  execFileSync("tar", ["-czf", join(downloaded(dir, name), "artifact.tgz"), "-C", made, "."]);
}
function craft(dir, name, members) {
  mkdirSync(downloaded(dir, name), { recursive: true });
  const python = `import io, json, sys, tarfile
with tarfile.open(sys.argv[1], "w:gz") as made:
    for name, kind, value in json.loads(sys.argv[2]):
        member = tarfile.TarInfo(name)
        member.type = getattr(tarfile, kind)
        text = value.encode() if kind == "REGTYPE" else b""
        member.linkname = "" if kind == "REGTYPE" else value
        member.size = len(text)
        made.addfile(member, io.BytesIO(text))`;
  execFileSync(windows ? "python" : "python3", ["-I", "-c", python, join(downloaded(dir, name), "artifact.tgz"), JSON.stringify(members)]);
}

test("the unpack step runs the workflow's own script before the command, only when something was downloaded", () => {
  assert.ok(unpack, "agent-check.yml unpacks what other agent checks packed");
  assert.equal(unpack.if, "inputs.downloads != ''");
  assert.match(unpack.run, / -I \.agent-check-tools\/scripts\/ci\/unpack-agent-artifacts\.py "\$RUNNER_TEMP\/agent-downloads"$/m);
  const python = steps.findIndex((step) => step.uses?.startsWith("actions/setup-python@"));
  for (const earlier of [at("Download artifacts of other runs"), at("The workflow's own CI scripts, from main"), python]) assert.ok(earlier >= 0 && earlier < steps.indexOf(unpack));
  assert.ok(steps.indexOf(unpack) < at("Run"));
});

test("an agent check's files are there directly, and its archive stays for commands that unpack it", real, (t) => {
  const dir = runner(t);
  pack(dir, "11/agent-check-a", { "before.so.zst": "app", "deep/run.sh": "go" });
  const { status, said } = run(dir);
  assert.equal(status, 0, said);
  const folder = downloaded(dir, "11/agent-check-a");
  assert.deepEqual(readdirSync(folder).toSorted(), ["artifact.tgz", "before.so.zst", "deep"]);
  assert.equal(readFileSync(join(folder, "before.so.zst"), "utf8"), "app");
  if (!windows) assert.equal(lstatSync(join(folder, "deep/run.sh")).mode & 0o777, 0o755);
  const again = join(dir, "by-hand");
  mkdirSync(again);
  execFileSync("tar", ["-xzf", join(folder, "artifact.tgz"), "-C", again]);
  assert.equal(readFileSync(join(again, "before.so.zst"), "utf8"), "app");
  assert.deepEqual(readdirSync(dirname(folder)), ["agent-check-a"], "nothing is left beside it");
});

test("files that are already unpacked, and artifacts of other workflows, stay as they are", real, (t) => {
  const dir = runner(t);
  pack(dir, "12/agent-check-b", { "a.txt": "packed" });
  write(join(downloaded(dir, "12/agent-check-b"), "a.txt"), "already here");
  write(join(downloaded(dir, "13/agent-check-c"), "b.txt"), "no archive");
  pack(dir, "14/linux-bins", { "a.txt": "packed" });
  const { status, said } = run(dir);
  assert.equal(status, 0, said);
  assert.equal(readFileSync(join(downloaded(dir, "12/agent-check-b"), "a.txt"), "utf8"), "already here");
  assert.deepEqual(readdirSync(downloaded(dir, "13/agent-check-c")), ["b.txt"]);
  assert.deepEqual(readdirSync(downloaded(dir, "14/linux-bins")), ["artifact.tgz"]);
  assert.equal(run(runner(t)).status, 0, "a kept app that is gone leaves nothing to unpack");
});

test("the metadata a Mac's tar packs beside each file isn't left as a file, and a real ._ file is", real, (t) => {
  const dir = runner(t);
  const metadata = "\u0000\u0005\u0016\u0007more";
  craft(dir, "19/agent-check-mac", [["._.", "REGTYPE", metadata], ["deep/._a.txt", "REGTYPE", metadata], ["deep/a.txt", "REGTYPE", "a"], ["deep/._mine", "REGTYPE", "mine"]]);
  const { status, said } = run(dir);
  assert.equal(status, 0, said);
  const folder = downloaded(dir, "19/agent-check-mac");
  assert.deepEqual(readdirSync(folder).toSorted(), ["artifact.tgz", "deep"]);
  assert.deepEqual(readdirSync(join(folder, "deep")).toSorted(), ["._mine", "a.txt"]);
});

test("links inside an artifact work, as in a macOS app", { skip: real.skip || (windows && "links need a privilege") }, (t) => {
  const dir = runner(t);
  craft(dir, "15/agent-check-d", [["app/A/core", "REGTYPE", "core"], ["app/Current", "SYMTYPE", "A"], ["app/same", "LNKTYPE", "app/A/core"]]);
  const { status, said } = run(dir);
  assert.equal(status, 0, said);
  const app = join(downloaded(dir, "15/agent-check-d"), "app");
  assert.equal(readlinkSync(join(app, "Current")), "A");
  assert.equal(readFileSync(join(app, "Current/core"), "utf8") + readFileSync(join(app, "same"), "utf8"), "corecore");
});

test("an archive that reaches outside its folder fails the step, writes nothing, and the others still unpack", real, (t) => {
  const dir = runner(t);
  const outside = join(dir, "outside");
  mkdirSync(outside);
  const unsafe = {
    absolute: [[join(outside, "new").replaceAll("\\", "/"), "REGTYPE", "x"]],
    "absolute-inside": [["/new", "REGTYPE", "x"]],
    parent: [["../../../outside/new", "REGTYPE", "x"]],
    "parent-later": [["fine/../../../../outside/new", "REGTYPE", "x"]],
    "link-absolute": [["way", "SYMTYPE", outside], ["way/new", "REGTYPE", "x"]],
    "link-parent": [["way", "SYMTYPE", "../../../outside"], ["way/new", "REGTYPE", "x"]],
    "hard-link": [["way", "LNKTYPE", "../../../outside/secret"]],
    pipe: [["pipe", "FIFOTYPE", ""]],
  };
  write(join(outside, "secret"), "secret");
  for (const [name, members] of Object.entries(unsafe)) craft(dir, `16/agent-check-${name}`, [["good.txt", "REGTYPE", "good"], ...members]);
  craft(dir, "17/agent-check-good", [["good.txt", "REGTYPE", "good"]]);
  const { status, said } = run(dir);
  assert.equal(status, 1, said);
  assert.doesNotMatch(said, /Traceback/);
  for (const name of Object.keys(unsafe)) {
    assert.ok(said.includes(`::error::couldn't unpack 16/agent-check-${name}: `), `${name}: ${said}`);
    assert.deepEqual(readdirSync(downloaded(dir, `16/agent-check-${name}`)), ["artifact.tgz"], name);
  }
  assert.deepEqual(readdirSync(outside), ["secret"]);
  assert.deepEqual(readdirSync(downloaded(dir, "16")).filter((name) => name.startsWith(".")), []);
  assert.ok(existsSync(join(downloaded(dir, "17/agent-check-good"), "good.txt")));
});

test("a cut-off archive fails the step and says which one", real, (t) => {
  const dir = runner(t);
  pack(dir, "18/agent-check-cut", { "a.txt": "a".repeat(5000) });
  const packed = join(downloaded(dir, "18/agent-check-cut"), "artifact.tgz");
  writeFileSync(packed, readFileSync(packed).subarray(0, 60));
  const { status, said } = run(dir);
  assert.equal(status, 1, said);
  assert.match(said, /::error::couldn't unpack 18\/agent-check-cut: /);
  assert.doesNotMatch(said, /Traceback/);
  assert.deepEqual(readdirSync(dirname(packed)), ["artifact.tgz"]);
});
