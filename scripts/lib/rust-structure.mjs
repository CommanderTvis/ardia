import assert from "node:assert/strict";
import { posix } from "node:path";
import splitBaselines from "../../tools/lint-rules/split-baselines.cjs";
import { changeBase, gitIn } from "./change-base.mjs";
import { attributesBefore, maskLiterals, production, read, root, withoutComments } from "./gpui-source.mjs";

const LINE_LIMIT = 600;
const BOOL_LIMIT = 3;

const productionLineCount = (text) => production(text).split("\n").filter((line) => line.trim()).length;

export function topLevelArgs(call, raw = call) {
  const args = [];
  let depth = 0;
  let from = 1;
  for (let at = 1; at < call.length - 1; at++) {
    if ("([{".includes(call[at])) depth++;
    else if (")]}".includes(call[at])) depth--;
    else if (call[at] === "," && depth === 0) {
      args.push(raw.slice(from, at).trim());
      from = at + 1;
    }
  }
  args.push(raw.slice(from, call.length - 1).trim());
  return args;
}

export function closingBrace(text, open) {
  for (let depth = 0, at = open; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}" && --depth === 0) return at;
  }
  return text.length;
}

function requiresTest(predicate, negated = false) {
  if (predicate === "test") return !negated;
  const call = /^(all|any|not)\s*(\(.*\))$/.exec(predicate);
  if (!call) return false;
  const args = topLevelArgs(call[2]).filter(Boolean);
  if (call[1] === "not") return requiresTest(args[0], !negated);
  const required = (arg) => requiresTest(arg, negated);
  return (call[1] === "all") !== negated ? args.some(required) : args.length > 0 && args.every(required);
}

export function outOfLineTestRoots(path, text, code) {
  const dir = /\/(?:lib|main|mod)\.rs$/.test(path) ? posix.dirname(path) : path.slice(0, -3);
  const roots = [];
  const parents = [];
  for (const match of code.matchAll(/\b(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:r#)?(\w+)\s*([;{])/g)) {
    while (parents.at(-1)?.end < match.index) parents.pop();
    const parent = parents.at(-1);
    const attributes = attributesBefore(text.slice(0, match.index));
    const gated = parent?.gated || attributes.some((attribute) => {
      const cfg = /^#\[\s*cfg\s*\((.*)\)\s*\]$/.exec(attribute);
      return cfg && requiresTest(maskLiterals(cfg[1]).replace(/,\s*$/, "").trim());
    });
    const file = attributes.join(" ").match(/#\[\s*path\s*=\s*"([^"]+)"\s*\]/)?.[1];
    const base = parent?.dir ?? (file ? posix.dirname(path) : dir);
    const target = posix.join(base, file ?? match[1]);
    if (match[2] === "{") {
      parents.push({ dir: target, gated, end: closingBrace(code, match.index + match[0].length - 1) });
    } else if (gated) {
      roots.push(target.replace(/(?:\/mod)?\.rs$/, ""));
    }
  }
  return roots;
}

export function structBodyStart(code, from) {
  let angle = 0;
  for (let at = from; at < code.length; at++) {
    const ch = code[at];
    if (ch === "<") angle++;
    else if (ch === ">") angle = Math.max(0, angle - 1);
    else if (angle === 0 && ch === "{") return at;
    else if (angle === 0 && ch === ";") return -1;
  }
  return -1;
}

function structBoolCounts(path, code) {
  return [...code.matchAll(/\bstruct\s+((?:r#)?\w+)/g)].map((match) => {
    const open = structBodyStart(code, match.index + match[0].length);
    const fields = open < 0 ? [] : topLevelArgs(code.slice(open, closingBrace(code, open) + 1));
    return [`${path}::${match[1]}`, fields.filter((field) => /\b\w+\s*:\s*bool$/.test(field)).length];
  });
}

export function overOnMain({ cwd = root, event } = {}) {
  const git = gitIn(cwd);
  const { base } = changeBase({ cwd, event });
  if (!base || base === git("rev-parse", "HEAD")?.trim()) return () => false;
  const show = (path) => git("show", `${base}:${path}`);
  return (key, count, allowed) => {
    const [path, struct] = key.split("::");
    const text = show(path);
    if (text === null) return false;
    const limits = JSON.parse(show(`${splitBaselines.STRUCTURE}/${path}.json`) ?? "{}");
    const [before, limit] = struct
      ? [Math.max(0, ...structBoolCounts(path, maskLiterals(withoutComments(text))).filter(([name]) => name === key).map(([, bools]) => bools)), limits.structBools?.[struct] ?? BOOL_LIMIT]
      : [productionLineCount(text), limits.productionLines ?? LINE_LIMIT];
    return count <= before && allowed >= limit;
  };
}

export function checkRustStructure(paths, ceilings, source = read, wasOver = () => false) {
  const changes = [];
  const testRoots = [];
  const already = [];
  const oversized = new Map();
  const productionLines = { ...ceilings.productionLines };
  const structBools = { ...ceilings.structBools };
  const structs = new Set();
  function check(remaining, key, count, limit) {
    if (count <= limit) return;
    const allowed = remaining[key] ?? limit;
    if (count > allowed) (wasOver(key, count, allowed) ? already : changes).push(`${key} ${count} exceeds ${allowed}`);
  }
  for (const path of paths) {
    const text = source(path);
    const uncommented = withoutComments(text);
    const code = maskLiterals(uncommented);
    if (!/\/(?:tests|race_lab|fixtures)\/|[/_]tests?\.rs$/.test(path) && !/^\s*#!\[cfg\(test\)\]/.test(text)) {
      const lines = productionLineCount(text);
      if (lines > LINE_LIMIT) oversized.set(path, lines);
      testRoots.push(...outOfLineTestRoots(path, uncommented, code));
    }
    for (const [name, bools] of structBoolCounts(path, code)) {
      structs.add(name);
      check(structBools, name, bools, BOOL_LIMIT);
    }
  }
  for (const [path, lines] of oversized) {
    if (!testRoots.some((root) => path === `${root}.rs` || path.startsWith(`${root}/`))) {
      check(productionLines, path, lines, LINE_LIMIT);
    }
  }
  assert.deepEqual(changes, [], "split growing files or structs so they stay within their file in scripts/gpui-invariants/structure-baselines");
  const gone = [...Object.keys(productionLines).filter((path) => !paths.includes(path)), ...Object.keys(structBools).filter((name) => !structs.has(name))];
  assert.deepEqual(gone, [], "delete the scripts/gpui-invariants/structure-baselines entries of files and structs that no longer exist");
  return already;
}
