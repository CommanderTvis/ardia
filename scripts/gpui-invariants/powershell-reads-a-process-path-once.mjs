import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { read, root } from "../lib/gpui-source.mjs";

const OWN_FILE = "scripts/gpui-invariants/powershell-reads-a-process-path-once.mjs";
const READ = /\$(?:\w+:)?(\w+)\.(Path|MainModule|Company|Description|FileVersion|Product|ProductVersion)\b(?!\s*=)/gi;
const QUOTED = /@"\r?\n[\s\S]*?\n"@|@'\r?\n[\s\S]*?\n'@|"(?:`.|[^"`\n])*"|'[^'\n]*'/g;
const LISTS = /\b(?:Get-Process|gps)\b/i;

const withoutQuotedMarks = (code) => code.replace(QUOTED, (string) => string.replace(/[{}();|]/g, " "));

const pipelineFrom = (marks, start) => {
  let depth = 0;
  for (let at = start; at < marks.length; at++) {
    const mark = marks[at];
    const rest = () => marks.slice(at + 1, at + 200);
    if (mark === "{" || mark === "(") depth++;
    else if (mark === "}" || mark === ")") {
      if (depth) depth--;
      else if (mark === "}" || !/^\s*\|/.test(rest())) return at;
    } else if (depth) continue;
    else if (mark === ";" || (mark === "|" && /^\s*select(?:-object)?\b/i.test(rest()))) return at;
    else if (mark === "\n" && !/[|`]\s*$/.test(marks.slice(start, at)) && !/^\s*\|/.test(rest())) return at;
  }
  return marks.length;
};

const sources = (live) => `(?:\\b(?:Get-Process|gps)|${[...live].map((name) => `\\$(?:\\w+:)?${name}`).join("|") || "(?!)"})\\b(?![.]|\\s*=)`;

const processVariables = (marks) => {
  const live = new Set();
  for (let known = -1; known < live.size;) {
    known = live.size;
    const given = new RegExp(`\\$(?:\\w+:)?(\\w+)(?:\\s*=|\\s+in\\s)\\s*(?:\\[[\\w.[\\]]+\\])?\\s*@?\\(?\\s*(?=${sources(live)})`, "gi");
    for (const found of marks.matchAll(given)) {
      const start = found.index + found[0].length;
      const end = pipelineFrom(marks, start);
      const copied = marks[end] === "|" || /\|\s*(?:foreach(?:-object)?\b|%)/i.test(marks.slice(start, end));
      if (!copied) live.add(found[1].toLowerCase());
    }
  }
  return live;
};

const staysInBlock = (between) => {
  let depth = 0;
  for (const [brace] of between.matchAll(/[{}]/g)) {
    depth += brace === "{" ? 1 : -1;
    if (depth < 0) return false;
  }
  return true;
};

const repeated = (code, marks, from, to, counts) => {
  const reads = [...code.slice(from, to).matchAll(READ)].map((found) => {
    const name = found[1].toLowerCase();
    return { text: found[0], name: name === "psitem" ? "_" : name, property: found[2].toLowerCase(), at: from + found.index };
  }).filter(({ name }) => counts(name));
  return reads.filter((first, index) => reads.slice(index + 1).some((next) => {
    const between = marks.slice(first.at, next.at);
    return next.name === first.name && next.property === first.property && staysInBlock(between) && !new RegExp(`\\$(?:\\w+:)?${first.name}\\s*=`, "i").test(between);
  }));
};

const readTwice = (path, text) => {
  if (!LISTS.test(text)) return [];
  const found = new Map();
  const note = (reads, offset = 0) => reads.forEach((one) => found.set(offset + one.at, one.text));
  const piped = (name) => name === "_";
  if (/\.psm?1$/i.test(path)) {
    const marks = withoutQuotedMarks(text);
    const live = processVariables(marks);
    for (const { index } of text.matchAll(new RegExp(sources(live), "gi"))) note(repeated(text, marks, index, pipelineFrom(marks, index), piped));
    note(repeated(text, marks, 0, text.length, (name) => live.has(name)));
  } else {
    for (const { index } of text.matchAll(new RegExp(LISTS, "gi"))) {
      const code = text.slice(index);
      const marks = withoutQuotedMarks(code);
      note(repeated(code, marks, 0, pipelineFrom(marks, 0), piped), index);
    }
  }
  return [...found].sort(([a], [b]) => a - b).map(([at, read]) => `${path}:${text.slice(0, at).split("\n").length} ${read}`);
};

test("PowerShell reads a process's path once, since it turns null when the process ends between two reads (#19146)", () => {
  for (const line of [
    'Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$folder\\") }',
    "Get-Process | ? { $PSItem.path -and $PSItem.Path.StartsWith($folder) }",
    "Get-Process | Where-Object { $_.Path -and $PSItem.Path.StartsWith($folder) }",
    "Get-Process | Where-Object { $psitem.Path -and $_.Path.StartsWith($folder) }",
    "Get-Process | Where-Object {\n  $_.Path -and\n  $_.Path.StartsWith($folder)\n}",
    "Get-Process |\n  Where-Object Id |\n  Where-Object { $_.Path -and $_.Path.StartsWith($folder) }",
    "@(Get-Process) | Where-Object { $_.Path -and $_.Path.StartsWith($folder) }",
    "Get-Process | ForEach-Object { if ($_.Path) { $_.Path.ToLower() } }",
    "Get-Process | Where-Object { $_.MainModule -and $_.MainModule.FileName.StartsWith($folder) }",
    'Get-Process | Where-Object { $_.Path.StartsWith("C:\\Apps\\}") -and $_.Path.EndsWith("exe") }',
    "Get-Process | Where-Object { $_.Path.StartsWith('it''s }') -and $_.Path.EndsWith('exe') }",
    'Get-Process | Where-Object { $_.Path.StartsWith("a`"}") -and $_.Path.EndsWith("exe") }',
  ]) {
    assert.equal(readTwice("a.ps1", line).length, 1, line);
    assert.equal(readTwice("a.mjs", `it's(\`${line}\`)`).length, 1, line);
  }
  for (const line of [
    "foreach ($proc in Get-Process) { if ($proc.Path) { $proc.Path.ToLower() } }",
    "$proc = Get-Process -Id $id; if ($proc.Path) { $Proc.Path.ToLower() }",
    "$all = @(Get-Process | Where-Object Id); foreach ($proc in $all) { if ($proc.Path) { $proc.Path.ToLower() } }",
    "$all = Get-Process; $all | Where-Object { $_.Path -and $_.Path.StartsWith($folder) }",
  ]) assert.equal(readTwice("a.ps1", line).length, 1, line);
  assert.deepEqual(readTwice("a.ps1", "$x = @\"\nit's {\n\"@\nGet-Process | ? { $_.Path -and $_.Path.Length }"), ["a.ps1:4 $_.Path"]);
  for (const line of [
    "Get-Process | Where-Object { $p = $_.Path; $p -and $p.StartsWith($folder) }",
    'Get-Process | Where-Object { $p = $_.Path; $p -and $p.StartsWith("C:\\Apps\\{") } | Where-Object { $p = $_.Path; $p -and $p.EndsWith("exe") }',
    "Get-Process | Where-Object { $_.Path }; $b | Where-Object { $_.Path }",
    "Get-Process | Where-Object { $_.Path -and $_.Id }",
    "$proc = Get-Process -Id 1; $proc.Path; $proc = Get-Process -Id 2; $proc.Path",
    "Get-Process\nforeach ($file in @(Get-PeFiles $root)) { if ($file.Path -and (Test-Path -LiteralPath $file.Path)) { $file } }",
    "Get-Process\nGet-PeFiles $root | Where-Object { $_.Path -and (Test-Path -LiteralPath $_.Path) }",
    "Get-Process | Select-Object Path | Where-Object { $_.Path -and $_.Path.StartsWith($folder) }",
    "Get-Process; $link.Path = $a; $link.Path = $b",
    "Get-Process; Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($dir) }",
  ]) assert.deepEqual(readTwice("a.ps1", line), [], line);
  const files = execFileSync("git", ["ls-files", "-z", "--", "*.ps1", "*.psm1", "scripts/*.mjs", "scripts/*.py", "scripts/*.sh", ".github/*.yml", "crates/*.rs", "third_party/gpui/*.rs"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\0").filter((path) => path && path !== OWN_FILE);
  for (const path of ["scripts/windows/installer-check.ps1", "scripts/windows/keep-in-front.ps1", "scripts/agent/film-flow-windows.mjs"]) assert.ok(files.includes(path), path);
  assert.deepEqual(files.flatMap((path) => readTwice(path, read(path))), [], "read it once: { $p = $_.Path; $p -and $p.StartsWith(...) }");
});
