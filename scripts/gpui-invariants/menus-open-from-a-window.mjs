import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { maskLiterals, read, root, withoutComments } from "../lib/gpui-source.mjs";

const call = /\bpopUpMenuPositioningItem_atLocation_inView\s*\(/g;

function lastArgument(code, from) {
  const found = [""];
  for (let at = from, depth = 0; at < code.length && !(depth === 0 && code[at] === ")"); at++) {
    if ("([{".includes(code[at])) depth++;
    else if (")]}".includes(code[at])) depth--;
    if (depth === 0 && code[at] === ",") found.push("");
    else found[found.length - 1] += code[at];
  }
  return found.map((argument) => argument.trim()).filter(Boolean).at(-1);
}

const opensWithoutAView = (code) => [...code.matchAll(call)].some((match) => /^None(::<.*>)?$/.test(lastArgument(code, match.index + match[0].length)));

test("a native menu opens from a window's view, so it shows over another app's full screen (#10802)", () => {
  const sources = execFileSync("git", ["-C", root, "grep", "-l", "--untracked", "popUpMenuPositioningItem_atLocation_inView", "--", "crates/*.rs", "third_party/gpui/*.rs"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.deepEqual(sources.filter((path) => opensWithoutAView(maskLiterals(withoutComments(read(path))))), [],
    "macOS doesn't know which window a menu without a view belongs to and doesn't show it over another app's full screen: open it with gpui_macos::present_popup_at_pointer");
});
