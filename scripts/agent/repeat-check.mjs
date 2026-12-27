import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { Worker } from "node:worker_threads";

const WINDOWS = process.platform === "win32";
const SYSTEMS = { darwin: "macOS", linux: "Linux", win32: "Windows" };
const LONGEST_REASON = 160;
const REASONS_SHOWN = 5;
const OUTPUT_READ = 1 << 22;
const LUCK_ALLOWED = 0.05;

export function cargoTest(command) {
  let at = command[0] === "env" ? 1 : 0;
  while (command[at] === "--" || /^[A-Za-z_]\w*=/.test(command[at] ?? "")) at++;
  if (!/(^|\/)cargo$/.test(command[at] ?? "")) return null;
  const cargo = command.slice(0, at + 1);
  if (command[at + 1]?.startsWith("+")) cargo.push(command[++at]);
  if (!["test", "t"].includes(command[at + 1])) return null;
  const end = command.indexOf("--", at);
  const options = command.slice(at + 2, end < 0 ? undefined : end);
  const named = options.some((word) => /^--(lib|bins|tests|examples|benches|all-targets|(bin|test|example|bench)(=.*)?)$/.test(word));
  const target = options.flatMap((word, i) => (word === "--target" ? [options[i + 1]] : word.startsWith("--target=") ? [word.slice(9)] : []))[0];
  return { cargo, named, target };
}

export function reason(output, ended) {
  const text = stripVTControlCharacters(output).replaceAll("\r\n", "\n");
  const found =
    text.match(/panicked at [^\n]*:\n([^\n]+)/)?.[1] ??
    text.match(/^\s*(?:error: ['"]?)?((?:\w+\.)*\w*(?:Error|Exception)\b[^\n]*)/m)?.[1] ??
    text.trimEnd().split("\n").at(-1);
  return found?.trim() || ended;
}

export function ranNoTest(output, command = []) {
  const text = stripVTControlCharacters(output);
  if (command.some((word) => word.startsWith("--test-name-pattern"))) {
    const results = text.match(/^[✔✖] .*$/gm) ?? [];
    if (results.length && results.every((line) => /^✔ .*\.[cm]?[jt]s \([\d.]+ms\)\r?$/.test(line))) return true;
  }
  return /^running 0 tests\r?$|^(ℹ|#) tests 0\r?$|^Ran 0 tests\b/m.test(text) && !/^running [1-9]/m.test(text);
}

export function chanceByLuck(before, after) {
  if (after.failed || !before.failed) return 1;
  let chance = 1;
  for (let i = 0; i < before.failed; i++) chance *= (before.runs - i) / (before.runs + after.runs - i);
  return chance;
}

const seconds = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 0)} s`;

export function summary(title, results, wanted) {
  const failed = results.filter(({ why }) => why);
  const times = results.map(({ ms }) => ms).sort((a, b) => a - b);
  const reasons = new Map();
  for (const { why } of failed) {
    const alike = why.replace(/0x[0-9a-f]+|\d+(\.\d+)?/gi, "#");
    reasons.set(alike, { why: reasons.get(alike)?.why ?? why, count: (reasons.get(alike)?.count ?? 0) + 1 });
  }
  const sorted = [...reasons.values()].sort((a, b) => b.count - a.count);
  const lines = [title, `${failed.length} of ${results.length} runs failed`];
  for (const { why, count } of sorted.slice(0, REASONS_SHOWN)) lines.push(`  ${count}x ${why.length > LONGEST_REASON ? `${why.slice(0, LONGEST_REASON)}…` : why}`);
  if (sorted.length > REASONS_SHOWN) lines.push(`  and ${sorted.length - REASONS_SHOWN} other messages`);
  lines.push(`a run took ${seconds(times[Math.floor(times.length / 2)])} (middle), ${seconds(times.at(-1))} (slowest)`);
  if (results.length < wanted) lines.push(`time ran out after ${results.length} of ${wanted} runs`);
  return { lines, failed: failed.length, runs: results.length };
}

export function verdict(before, after) {
  if (after.failed) return { proven: false, text: `it still fails with the change: ${after.failed} of ${after.runs}` };
  if (!before.failed) return { proven: false, text: `it never failed without the change in ${before.runs} runs. Try more runs, or more load with --at-once and --busy` };
  const chance = chanceByLuck(before, after);
  const odds = `If the change did nothing, luck alone would split the failures like this ${chance < 0.001 ? "less than 0.1" : (chance * 100).toFixed(1)}% of the time`;
  if (chance > LUCK_ALLOWED) return { proven: false, text: `too few failures without the change to tell. ${odds}. Try more runs or more load` };
  return { proven: true, text: `${before.failed} of ${before.runs} runs failed without the change, 0 of ${after.runs} with it. ${odds}` };
}

export const shellQuoted = (words) => words.map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(" ");

function remove(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5 });
  } catch (error) {
    console.log(`repeat: left ${path} behind (${error.code})`);
  }
}

function stopTree(pid) {
  if (WINDOWS) return void spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
}

function once(command, file, limit) {
  return new Promise((done) => {
    const out = openSync(file, "w");
    const began = performance.now();
    const child = spawn(command[0], command.slice(1), { stdio: ["ignore", out, out], detached: !WINDOWS, windowsHide: true });
    closeSync(out);
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stopTree(child.pid);
    }, limit * 1000);
    const finish = (status, ended) => {
      clearTimeout(timer);
      const ms = performance.now() - began;
      if (!WINDOWS && child.pid) stopTree(child.pid);
      const output = readFileSync(file, "utf8").slice(0, OUTPUT_READ);
      const why = late ? `ran out of time (${limit} s)` : status === 0 ? "" : reason(output, ended);
      done({ ms, status, why, output });
    };
    child.on("error", (error) => finish(127, error.message));
    child.on("exit", (code, signal) => finish(code, signal ? `stopped by ${signal}` : `exit ${code}`));
  });
}

async function repeat(plan, command) {
  const folder = mkdtempSync(join(tmpdir(), "agent-repeat-runs-"));
  const note = (result) => appendFileSync(plan.results, `${JSON.stringify(result)}\n`);
  try {
    const first = await once(command, join(folder, "try"), plan.limit);
    if (ranNoTest(first.output, plan.command)) return note({ empty: true });
    if ([126, 127].includes(first.status)) return note({ broken: first.why });
    const limit = Math.max(plan.limit, Math.ceil((first.ms * 10) / 1000));
    const loops = Array.from({ length: plan.busy }, () => new Worker("for (;;);", { eval: true }));
    const until = Date.now() + plan.budget * 1000;
    let next = 0;
    let shown = false;
    const lane = async () => {
      while (next < plan.runs && Date.now() < until) {
        const file = join(folder, String(++next));
        const { ms, why, output } = await once(command, file, limit);
        note({ ms, why, program: command[0] });
        if (!why || shown) continue;
        shown = true;
        console.log(`repeat: the first run that failed ended with:\n${output.trimEnd().split("\n").slice(-60).join("\n")}\n`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(plan.atOnce, plan.runs) }, lane));
    await Promise.all(loops.map((loop) => loop.terminate()));
  } finally {
    remove(folder);
  }
}

const hostOf = (cargo) => spawnSync(cargo[0], [...cargo.slice(1), "-vV"], { encoding: "utf8" }).stdout?.match(/^host: (\S+)/m)?.[1];

async function side(kept, name, plan, command, cargo) {
  const file = join(kept, `${name}.json`);
  const full = { ...plan, command, results: join(kept, `${name}.jsonl`) };
  writeFileSync(file, JSON.stringify(full));
  writeFileSync(full.results, "");
  if (cargo) {
    const variable = `CARGO_TARGET_${cargo.target.toUpperCase().replaceAll(/[-.]/g, "_")}_RUNNER`;
    const env = { ...process.env, [variable]: `node ${join(kept, "check.mjs")} --each ${file}` };
    const { status } = spawnSync(command[0], command.slice(1), { stdio: "inherit", env });
    if (status !== 0) return { problem: `cargo test didn't build or start it (exit ${status})` };
  } else {
    const script = join(kept, "command.sh");
    writeFileSync(script, `exec ${shellQuoted(command)}\n`);
    await repeat(full, ["bash", script]);
  }
  const said = readFileSync(full.results, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (!said.length) return { problem: "cargo test started no test program" };
  const broken = said.find((result) => result.broken);
  if (broken) return { problem: `the command couldn't start: ${broken.broken}` };
  const results = said.filter((result) => !result.empty);
  if (!results.length) return { problem: "the command ran no test. Check the test's name and the target" };
  return { results };
}

async function main([folder, runs, atOnce, busy, ...command]) {
  const kept = mkdtempSync(join(tmpdir(), "agent-repeat-"));
  for (const file of readdirSync(folder)) copyFileSync(join(folder, file), join(kept, file));
  const git = (...args) => spawnSync("git", args, { stdio: ["ignore", "inherit", "inherit"] }).status === 0;
  const stop = (problem, status = 1) => {
    console.log(`repeat: NOT PROVEN: ${problem}`);
    return status;
  };
  try {
    if (!git("rm", "-rqf", "--", folder)) return stop("its own files couldn't be taken out of the checkout", 70);
    const cargo = cargoTest(command);
    if (cargo && !cargo.named) return stop("this cargo test also runs doctests, which can't be repeated. Name what to test, such as --lib or --test NAME");
    if (cargo) cargo.target ??= hostOf(cargo.cargo);
    if (cargo && !cargo.target) return stop("cargo didn't say which system it builds for", 70);
    const lanes = Number(atOnce) || availableParallelism();
    const plan = { runs: Number(runs), atOnce: lanes, busy: Number(busy), limit: Number(process.env.AGENT_TEST_SECONDS) || 120, budget: Number(process.env.AGENT_REPEAT_SECONDS) || 1200 };
    const machine = `${SYSTEMS[process.platform] ?? process.platform} ${process.arch}, ${availableParallelism()} CPUs, ${lanes} at once${plan.busy ? ` beside ${plan.busy} busy loops` : ""}`;
    const patch = join(kept, "patch");
    const both = existsSync(patch);
    const sides = {};
    for (const [name, title] of both ? [["after", "With the change"], ["before", "Without the change"]] : [["now", "This code"]]) {
      if (name === "before") {
        if (!git("apply", "--whitespace=nowarn", patch)) return stop("the change couldn't be reverted; did the command change these files?", 70);
        console.log("repeat: reverted (lines added, lines removed, file):");
        git("apply", "--numstat", patch);
      }
      console.log(`repeat: ${title.toLowerCase()}: ${runs} runs, ${machine}`);
      const made = await side(kept, name, plan, command, cargo);
      if (made.problem) return stop(`${title.toLowerCase()}, ${made.problem}`);
      sides[name] = summary(title, made.results, plan.runs * Math.max(1, new Set(made.results.map(({ program }) => program)).size));
    }
    for (const name of ["before", "after", "now"]) {
      if (!sides[name]) continue;
      const [title, ...rest] = sides[name].lines;
      for (const line of [title, machine, "", ...rest]) console.log(`repeat ${name}: ${line}`);
      console.log("");
    }
    if (!both) {
      console.log(`repeat: ${sides.now.failed} of ${sides.now.runs} runs failed`);
      return sides.now.failed ? 1 : 0;
    }
    const { proven, text } = verdict(sides.before, sides.after);
    if (!proven) return stop(text);
    console.log(`repeat: PROVEN: ${text}`);
    return 0;
  } finally {
    remove(kept);
  }
}

function cards(log, prefix) {
  const text = readFileSync(log, "utf8");
  const made = ["before", "after", "now"].flatMap((name) => {
    const lines = [...text.matchAll(new RegExp(`^repeat ${name}: ?(.*)$`, "gm"))].map(([, line]) => line.trimEnd());
    if (!lines.length) return [];
    writeFileSync(`${prefix}.${name}.txt`, `${lines.join("\n")}\n`);
    return [`${prefix}.${name}.txt`];
  });
  if (made.length) console.log(made.join(" "));
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === "--each") await repeat(JSON.parse(readFileSync(rest[0], "utf8")), rest.slice(1));
  else if (mode === "--cards") cards(...rest);
  else process.exitCode = await main(process.argv.slice(2));
}
