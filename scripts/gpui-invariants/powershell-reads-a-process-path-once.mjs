import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { read, root } from "../lib/gpui-source.mjs";

const OWN_FILE = "scripts/gpui-invariants/powershell-reads-a-process-path-once.mjs";
const LIVE = "Path|MainModule|Company|Description|FileVersion|Product|ProductVersion";
const SCRIPT = /\.psm?1$/i;

const staysInBlock = (between) => {
  let depth = 0;
  for (const [brace] of between.matchAll(/[{}]/g)) {
    depth += brace === "{" ? 1 : -1;
    if (depth < 0) return false;
  }
  return true;
};

const readTwice = (path, text) => {
  const variable = SCRIPT.test(path) ? "\\$(?:\\w+:)?\\w+" : "\\$(?:_|PSItem)\\b";
  const reads = [...text.matchAll(new RegExp(`${variable}\\.(?:${LIVE})\\b(?!\\s*=)`, "gi"))];
  return reads
    .filter((first, at) => reads.slice(at + 1).some((next) => next[0].toLowerCase() === first[0].toLowerCase() && staysInBlock(text.slice(first.index, next.index))))
    .map((first) => `${path}:${text.slice(0, first.index).split("\n").length} ${first[0]}`);
};

test("PowerShell reads a process's path once, since it turns null when the process ends between two reads (#19146)", () => {
  for (const line of [
    'Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$folder\\") }',
    "Get-Process | ? { $PSItem.path -and $PSItem.Path.StartsWith($folder) }",
    "Get-Process | Where-Object {\n  $_.Path -and\n  $_.Path.StartsWith($folder)\n}",
    "Get-Process | ForEach-Object { if ($_.Path) { $_.Path.ToLower() } }",
    "Get-Process | Where-Object { $_.MainModule -and $_.MainModule.FileName.StartsWith($folder) }",
  ]) {
    assert.equal(readTwice("a.ps1", line).length, 1, line);
    assert.equal(readTwice("a.mjs", `run(\`${line}\`)`).length, 1, line);
  }
  assert.deepEqual(readTwice("a.ps1", "\nforeach ($proc in Get-Process) { if ($proc.Path) { $proc.Path.ToLower() } }"), ["a.ps1:2 $proc.Path"]);
  for (const line of [
    "Get-Process | Where-Object { $p = $_.Path; $p -and $p.StartsWith($folder) }",
    "$a | Where-Object { $_.Path }; $b | Where-Object { $_.Path }",
    "$_.Path -and $_.Id",
    "$link.Path = $a; $link.Path = $b",
    "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($dir) }",
  ]) assert.deepEqual(readTwice("a.ps1", line), [], line);
  const files = execFileSync("git", ["ls-files", "-z", "--", "*.ps1", "*.psm1", "scripts/*.mjs", "scripts/*.py", "scripts/*.sh", ".github/*.yml", "crates/*.rs", "third_party/gpui/*.rs"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter((path) => path && path !== OWN_FILE);
  for (const path of ["scripts/windows/installer-check.ps1", "scripts/windows/keep-in-front.ps1", "scripts/agent/film-flow-windows.mjs"]) assert.ok(files.includes(path), path);
  assert.deepEqual(files.flatMap((path) => readTwice(path, read(path))), [], "read it once: { $p = $_.Path; $p -and $p.StartsWith(...) }");
});
