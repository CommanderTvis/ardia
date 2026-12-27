import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { testFolder } from "../lib/test-folder.mjs";

const scripts = fileURLToPath(new URL("../../.agents/skills/release/scripts/", import.meta.url));
const { commandLineProblem, judgeLogin, loginOf, loginSteps, madeUpLogin, preparing, resultLine, scrubbed, signatureProblem, tryLogin } = await import(join(scripts, "lib/saved-login.mjs"));
const saved = { url: "http://127.0.0.1:9/page1.html", username: "carry-1", password: "made-up-1" };

test("only the saved password itself passes, and every other outcome says plainly what is wrong", () => {
  assert.equal(judgeLogin({ stored: true, filled: { username: "carry-1", password: "made-up-1" } }, saved), null);
  for (const [seen, problem] of [
    [{ stored: true, filled: { username: "carry-1", password: "other" } }, /there, but it gave back a different password/],
    [{ stored: true, filled: { username: "someone", password: "made-up-1" } }, /another username/],
    [{ stored: true, filled: null, listed: false }, /there, but its password can't be read/],
    [{ stored: true, filled: null, listed: true }, /stayed empty, so its password isn't proven readable/],
    [{ stored: true, filled: null, seen: { filled: 300 }, listed: true }, /was filled, but its page was never painted.*isn't proven readable/],
    [{ stored: true, filled: null, seen: { filled: 300, painted: 700 }, listed: true }, /was filled, but the click .* never arrived/],
    [{ stored: true, filled: null, seen: { filled: 300, painted: 700, clicked: 720 } }, /was filled and clicked, but the page couldn't read it, so its password wasn't read/],
    [{ stored: true, filled: null }, /its password wasn't read/],
    [{ stored: false, filled: null }, /is gone/],
    [{ stored: true, untested: "NOT TESTED: the login page isn't open" }, /^NOT TESTED/],
  ]) assert.match(judgeLogin(seen, saved), problem);
  assert.match(judgeLogin({ stored: true, filled: null }, null), /^NOT TESTED/);
});

test("nothing starts without an ad hoc signature, and nothing is saved or read without the mock keychain", () => {
  assert.equal(signatureProblem("Identifier=x\nSignature=adhoc\n"), null);
  for (const signature of ["", "Signature size=9012\nAuthority=Developer ID Application: Ardia\n"]) assert.match(signatureProblem(signature), /real keychain/);
  assert.equal(commandLineProblem("/x/ardia --user-data-dir=/x --use-mock-keychain --ardia-background"), null);
  assert.match(commandLineProblem("/x/ardia --user-data-dir=/x"), /doesn't run on the mock keychain/);
  assert.match(commandLineProblem(""), /didn't say how it was started/);
  for (const name of ["gpui-carryover.mjs", "gpui-update-carryover.mjs"]) {
    const source = readFileSync(join(scripts, name), "utf8");
    const steps = ["signatureProblem(signatureOf(app))", "await launch(app", "await keychainProblem(instance)", "await tryLogin(instance"].map((step) => source.indexOf(step));
    assert.ok(steps.every((at, n) => at > (steps[n - 1] ?? 0)), `${name}: ${steps}`);
  }
});

test("the login is tried before a new tab hides its page, where no click could reach the form", () => {
  const source = readFileSync(join(scripts, "gpui-carryover.mjs"), "utf8");
  const [login, newTab] = ["await tryLogin(instance", "Target.createTarget"].map((step) => source.indexOf(step));
  assert.ok(login > 0 && newTab > login, `login step at ${login}, new tab at ${newTab}`);
  assert.equal(source.split("Target.createTarget").length, 2);
  assert.match(source, /const loginPages = \{ Work: [^,]+, Personal: [^,]+ \};/, "Personal is tried last, because a new tab opens in the window used last");
});

test("both scripts refuse an app that isn't signed ad hoc before they start it", { skip: process.platform !== "darwin" && "needs a Mac" }, () => {
  const dir = testFolder("saved-login-");
  const app = join(dir, "Ardia.app");
  mkdirSync(join(app, "Contents"), { recursive: true });
  writeFileSync(join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.ardia.browser.unsigned</string></dict></plist>`);
  mkdirSync(join(dir, "home/Library/Application Support/com.ardia.browser.unsigned"), { recursive: true });
  writeFileSync(join(dir, "created.json"), JSON.stringify({ read: {} }));
  const files = [join(dir, "created.json"), join(dir, "out.json")];
  for (const args of [
    ["gpui-update-carryover.mjs", "create", app, join(dir, "home"), "1", "http://127.0.0.1:9", "-", files[1]],
    ["gpui-carryover.mjs", app, join(dir, "home"), "1", "http://127.0.0.1:9", ...files, join(dir, "used.json")],
  ]) {
    const run = spawnSync(process.execPath, [join(scripts, args[0]), ...args.slice(1)], { encoding: "utf8", timeout: 30_000 });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /FAIL {2}.*uses the mock keychain {2}\(the app isn't signed ad hoc/);
    assert.doesNotMatch(run.stdout, /starts on the installed copy's folder/);
  }
});

test("a password never reaches a printed line", () => {
  const { username, password } = madeUpLogin();
  assert.notEqual(madeUpLogin().password, password);
  assert.equal(scrubbed(`x ${password} ${username}`, [password, undefined]), `x [hidden] ${username}`);
  const cutThrough = resultLine(false, "a check", `${"x".repeat(210)}${password}`, [password]);
  assert.ok(!cutThrough.includes(password.slice(0, 4)), cutThrough);
  assert.deepEqual(loginOf("alice pw-personal-123"), { username: "alice", password: "pw-personal-123" });
  for (const unread of ["alice undefined", "alice", "", undefined]) assert.equal(loginOf(unread), null);
});

function virtualTime() {
  let now = 0, turning = false;
  const due = [];
  const turn = () => {
    if (turning) return;
    turning = true;
    setImmediate(() => {
      turning = false;
      const next = due.sort((a, b) => a.at - b.at).shift();
      if (!next) return;
      now = Math.max(now, next.at);
      next.done();
      if (due.length) turn();
    });
  };
  const later = (ms, value) => new Promise((done) => {
    if (ms === Infinity) return;
    due.push({ at: now + ms, done: () => done(value) });
    turn();
  });
  const within = (work, ms, late) => Promise.race([work, later(ms).then(() => { throw new Error(late); })]);
  return { now: () => now, later, within, pause: (ms) => later(ms) };
}

function pretendBuild({ keeps = (password) => password, readable = true, open = true, blankLooks = 0, time = virtualTime(), answersAfter = () => 1, browserAfter = () => 1 }) {
  let entry = { username: saved.username, password: keeps(saved.password) };
  let at = saved.url;
  let stale = false;
  let looksLeft = 0;
  let watched = false;
  let clicked = false;
  const seen = [];
  const page = {
    close() {},
    async send(method, params, { timeout = 10_000 } = {}) { seen.push(method); await time.within(time.later(answersAfter(method, params)), timeout, `${method}: "cdp timeout"`); if (method === "Page.navigate") at = params.url; if (method === "Page.reload") { time.later(150).then(() => (stale = false)); looksLeft = blankLooks; clicked = false; } if (method === "Input.dispatchMouseEvent" && !stale && looksLeft <= 0) clicked = true; },
    async eval(expression) {
      await time.later(1);
      if (expression.includes("addPassword(")) { entry = { username: saved.username, password: keeps(saved.password) }; return true; }
      if (expression.includes("getCredentialGroups")) return readable;
      if (expression.includes("typeof globalThis.chrome")) return at.startsWith("chrome:");
      if (expression.includes("location.href")) return at === saved.url;
      if (expression === "globalThis.beforeReload = true") return (stale = true);
      if (expression.includes(":autofill")) return readable && !stale;
      if (expression.includes("first-contentful-paint")) return looksLeft-- <= 0;
      if (expression.includes("addEventListener(\"mousedown\"")) return void (watched = true);
      if (expression === "globalThis.clickArrived === true") return watched && clicked;
      if (expression.includes("visibilityState")) return "complete, visible, with the login form";
      return clicked && !stale ? entry : null;
    },
  };
  const browser = { close() {}, send: async () => { const ms = browserAfter(time.now()); if (ms === "gone") throw new Error("the target closed before replying"); await time.later(ms); } };
  return { seen, time, address: () => at, options: { pause: time.pause }, instance: { browser: async () => browser, page: async (match) => { if (open && match({ url: at })) return page; throw new Error("no page"); } } };
}

test("a build that saves and fills the login passes, and leaves the tab on its page", async () => {
  const build = pretendBuild({});
  const tried = await tryLogin(build.instance, saved, { save: true, ...build.options });
  assert.equal(judgeLogin({ stored: true, ...tried }, saved), null);
  assert.match(loginSteps(tried), /^filled after \d+ ms, painted after \d+ ms, clicked after \d+ ms, read after \d+ ms$/);
  assert.equal(build.address(), saved.url);
});

test("a page that is painted late is clicked only once it can take a click (#14955)", async () => {
  const build = pretendBuild({ blankLooks: 3 });
  const tried = await tryLogin(build.instance, saved, build.options);
  assert.equal(judgeLogin({ stored: true, ...tried }, saved), null, loginSteps(tried));
  assert.equal(build.seen.filter((method) => method === "Input.dispatchMouseEvent").length, 2, "one click");
});

test("a filled form that can't be read isn't called empty, and the steps say where it stopped", async () => {
  const attempt = (given, more) => { const build = pretendBuild(given); return tryLogin(build.instance, saved, { ...build.options, ...more }); };
  const unpainted = await attempt({ blankLooks: Infinity }, { answers: 12 });
  assert.match(judgeLogin({ stored: true, ...unpainted }, saved), /was filled, but its page was never painted/);
  assert.match(loginSteps(unpainted), /^filled after \d+ ms, not painted, not clicked, not read; the page: complete, visible, with the login form$/);
  const empty = await attempt({ readable: false }, { answers: 3 });
  assert.match(loginSteps(empty), /^not filled, not painted, not clicked, not read; the page: /);
  assert.equal(loginSteps({ untested: "NOT TESTED: x" }), "no step was reached");
  assert.equal(loginSteps(undefined), "no step was reached");
});

test("a build that gives back another password fails, and one whose login page isn't open is not tested", async () => {
  const attempt = (given) => { const build = pretendBuild(given); return tryLogin(build.instance, saved, build.options); };
  const other = await attempt({ keeps: () => "other" });
  assert.match(judgeLogin({ stored: true, ...other }, saved), /different password/);
  const closed = await attempt({ open: false });
  assert.match(judgeLogin({ stored: true, ...closed }, saved), /^NOT TESTED: the login page isn't open$/);
});

test("a build that can't read the password fails and says so", async () => {
  const build = pretendBuild({ readable: false });
  const tried = await tryLogin(build.instance, saved, { answers: 3, ...build.options });
  assert.match(judgeLogin({ stored: true, ...tried }, saved), /can't be read/);
  assert.equal(build.address(), saved.url);
});

const goingBack = (method, params) => method === "Page.navigate" && params.url === saved.url;

test("a Mac too busy to answer anyone for a minute doesn't count against the page (#17336)", async () => {
  const time = virtualTime();
  const build = pretendBuild({ time, answersAfter: (...asked) => (goingBack(...asked) ? 48_000 : 1), browserAfter: () => 4_000 });
  const tried = await tryLogin(build.instance, saved, { save: true, ...build.options });
  assert.equal(judgeLogin({ stored: true, ...tried }, saved), null, tried.untested);
  assert.ok(time.now() > 48_000, `${time.now()} ms`);
});

test("a page that hangs while the browser answers fails in about the old ten seconds, and the step is named", async () => {
  for (const [hangs, step] of [
    [goingBack, "going back to the login page"],
    [(method, params) => method === "Page.navigate" && !goingBack(method, params), "opening the password page"],
    [(method) => method === "Page.reload", "reloading the login page"],
  ]) {
    const build = pretendBuild({ answersAfter: (...asked) => (hangs(...asked) ? Infinity : 1) });
    const steps = [];
    const { untested } = await tryLogin(build.instance, saved, { save: true, onStep: (name) => steps.push(name), ...build.options });
    assert.equal(untested, `NOT TESTED: ${step}: the page gave no answer while the browser answered 100 times`);
    assert.ok(steps.includes(step));
    assert.ok(build.time.now() > 9_000 && build.time.now() < 25_000, `${step}: ${build.time.now()} ms`);
  }
});

test("a browser that is gone ends the check at once", async () => {
  const build = pretendBuild({ answersAfter: (...asked) => (goingBack(...asked) ? Infinity : 1), browserAfter: (now) => (now > 1_000 ? "gone" : 1) });
  const { untested } = await tryLogin(build.instance, saved, { save: true, ...build.options });
  assert.match(untested, /^NOT TESTED: .*the target closed before replying$/);
  assert.ok(build.time.now() < 2_000, `${build.time.now()} ms`);
});

test("trouble while the previous build prepares the login is told apart from a fault in the new build", () => {
  assert.match(preparing("NOT TESTED: going back to the login page: x"), /^preparing with the previous build failed, which says nothing about the new one; NOT TESTED: going back/);
  for (const result of [null, "the saved login is gone"]) assert.equal(preparing(result), result);
  const source = readFileSync(join(scripts, "gpui-update-carryover.mjs"), "utf8");
  assert.match(source, /phase === "create" \? preparing\(judged\) : judged/);
  for (const name of ["gpui-update-carryover.mjs", "gpui-carryover.mjs"]) assert.match(readFileSync(join(scripts, name), "utf8"), /the last step was \$\{doing\}/, name);
});
