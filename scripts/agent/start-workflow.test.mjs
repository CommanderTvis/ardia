import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gitIn, writeLane } from "./ci-lane.mjs";
import "../lib/scratch-git.mjs";

const REPO = join(import.meta.dirname, "../..");
const STUCK = 180_000;
const RELEASES = ["release", "arch", "deploy", "ios-release"];
const plainStarts = (text) => [...text.matchAll(/gh workflow run\s+(?!-h\b|--help\b)([^\s`"')]+)/g)].map(([, name]) => name).filter((name) => /^[\w-]+\.ya?ml$/.test(name) && !RELEASES.includes(name.replace(/\.ya?ml$/, "")));

function checkout(t, lane) {
  const root = mkdtempSync(join(tmpdir(), "start-workflow-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "-q", "--bare", "origin.git");
  git("init", "-q", "work");
  const work = join(root, "work");
  for (const [name, value] of [["remote.origin.url", join(root, "origin.git")], ["user.name", "t"], ["user.email", "t@localhost"]]) git("-C", work, "config", name, value);
  const agent = join(work, "scripts/agent");
  mkdirSync(agent, { recursive: true });
  for (const name of ["start-workflow", "ci-lane", "ci-lane.mjs"]) copyFileSync(join(REPO, "scripts/agent", name), join(agent, name));
  if (lane) writeFileSync(join(agent, "ci-lane"), lane);
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), '#!/bin/bash\nprintf "gh" >> "$EVENTS"\nprintf " <%s>" "$@" >> "$EVENTS"\necho >> "$EVENTS"\necho "https://run"\nexit "${GH_EXIT:-0}"\n');
  for (const path of [join(bin, "gh"), join(agent, "start-workflow"), join(agent, "ci-lane")]) chmodSync(path, 0o755);
  const events = join(root, "events");
  const command = join(agent, "start-workflow");
  const environment = { ...process.env, ARDIA_CI_LANE: "", PATH: `${bin}:${process.env.PATH}`, EVENTS: events };
  const start = (args, env = {}, cwd = work) => spawnSync(command, args, { cwd, encoding: "utf8", timeout: STUCK, env: { ...environment, ...env } });
  return { root, work, command, environment, start, seen: () => (existsSync(events) ? readFileSync(events, "utf8") : "") };
}

const ENGINE = ["engine-ci.yml", "--ref", "my branch", "-f", "a=b c"];
const STARTED = "gh <workflow> <run> <engine-ci.yml> <--ref> <my branch> <-f> <a=b c>\n";

test("a workflow starts only after the release lane let it, with the arguments and the answer of gh", (t) => {
  const { start, seen, root } = checkout(t, '#!/bin/bash\necho "lane $*" >> "$EVENTS"\n');
  const done = start(ENGINE, { GH_EXIT: "7" }, root);
  assert.deepEqual([done.status, done.stdout], [7, "https://run\n"]);
  assert.equal(seen(), `lane wait\n${STARTED}`);
});

test("a lane that can't be checked doesn't stop a workflow", (t) => {
  const { start, seen } = checkout(t, "#!/bin/bash\nexit 1\n");
  const done = start(ENGINE);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stderr, /couldn't check whether a release holds CI; going on/);
  assert.equal(seen(), STARTED);
});

test("a held lane keeps a workflow back, and lets a release's own builds through", async (t) => {
  const { start, seen, work, command, environment } = checkout(t);
  writeLane(gitIn(work), { mode: "release", reason: "nightly 2", until: new Date(Date.now() + 3_600_000).toISOString() });
  assert.equal(start(ENGINE, { ARDIA_CI_LANE: "release" }).status, 0);
  assert.equal(seen(), STARTED, "a release doesn't wait for itself");
  const waiting = spawn(command, ENGINE, { cwd: tmpdir(), env: environment, detached: true, stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => waiting.exitCode === null && waiting.signalCode === null && process.kill(-waiting.pid, "SIGKILL"));
  let said = "";
  for await (const chunk of waiting.stderr.setEncoding("utf8")) if (/\n/.test(said += chunk)) break;
  assert.match(said, /^ci-lane: CI is held for a release until .* \(nightly 2\); waiting/);
  assert.equal(waiting.exitCode, null);
  assert.equal(seen(), STARTED, "nothing starts during the hold");
});

test("without a workflow it says how to use it and starts nothing", (t) => {
  const { start, seen } = checkout(t);
  assert.deepEqual([start([]).status, start(["--ref", "x"]).status, start(["--help"]).status], [64, 64, 0]);
  assert.match(start(["--help"]).stdout, /^Start a GitHub workflow by hand[\s\S]*four hours at most/);
  assert.equal(seen(), "");
});

test("no guide or script starts a workflow past the release lane (#18780)", () => {
  const files = execFileSync("git", ["grep", "-lIE", "gh workflow run|/dispatches", "--", ".agents", ".github", "scripts", "**/README.md", ":!scripts/agent/start-workflow*"], { cwd: REPO, encoding: "utf8" }).trim().split("\n");
  const read = (path) => readFileSync(join(REPO, path), "utf8");
  assert.deepEqual(files.flatMap((path) => plainStarts(read(path)).map((name) => `${path}: ${name}`)), [], "say scripts/agent/start-workflow instead: it waits while a release holds the CI machines");
  const callers = files.filter((path) => !/\.test\.\w+$/.test(path) && /workflows\/[^\s"'`]+\/dispatches/.test(read(path)));
  assert.deepEqual(callers, ["scripts/agent/run", "scripts/release/nightly.mjs"], "only scripts/agent/run, which waits for the lane itself, and a release may call GitHub's dispatch address");
});

test("the rule tells a plain start from a waiting one and from a release's own", () => {
  assert.deepEqual(plainStarts("run gh workflow run engine-ci.yml --ref x, then `gh workflow run  linux.yml`"), ["engine-ci.yml", "linux.yml"]);
  assert.deepEqual(plainStarts("scripts/agent/start-workflow engine-ci.yml; gh workflow run release.yml -f a=b; plain `gh workflow run` skips it"), []);
});
