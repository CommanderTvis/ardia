import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { maskLiterals, read, root, withoutComments } from "../lib/gpui-source.mjs";

const call = /\bpopUpMenuPositioningItem_atLocation_inView\s*\(/g;

function lastArgument(code, from) {
  const found = [""];
  for (let at = from, depth = 0, generics = 0; at < code.length && !(depth === 0 && code[at] === ")"); at++) {
    if ("([{".includes(code[at])) depth++;
    else if (")]}".includes(code[at])) depth--;
    else if (code[at] === "<" && (generics || /::\s*$/.test(found.at(-1)))) generics++;
    else if (code[at] === ">" && generics && code[at - 1] !== "-") generics--;
    if (depth === 0 && generics === 0 && code[at] === ",") found.push("");
    else found[found.length - 1] += code[at];
  }
  return found.map((argument) => argument.trim()).filter(Boolean).at(-1);
}

const opensWithoutAView = (code) => [...code.matchAll(call)].some((match) => /^None(::<.*>)?$/s.test(lastArgument(code, match.index + match[0].length)));

test("the menu check reads the whole call, however its view is written", () => {
  const opens = (view) => opensWithoutAView(`menu.popUpMenuPositioningItem_atLocation_inView(\n    None,\n    NSPoint::new(f64::from(f32::from(x)), 20.0),\n    ${view},\n);`);
  for (const view of ["None", "None::<&NSView>", "None::<\n        &NSView\n    >", "None::<&NSView,>", "None::<Option<fn(u8) -> u8>,>"]) assert.equal(opens(view), true, view);
  for (const view of ["Some(&view)", "view.as_deref()"]) assert.equal(opens(view), false, view);
});

test("a native menu opens from a window's view, so it shows over another app's full screen (#10802)", () => {
  const sources = execFileSync("git", ["-C", root, "grep", "-l", "--untracked", "popUpMenuPositioningItem_atLocation_inView", "--", "crates/*.rs", "third_party/gpui/*.rs"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.deepEqual(sources.filter((path) => opensWithoutAView(maskLiterals(withoutComments(read(path))))), [],
    "macOS doesn't know which window a menu without a view belongs to and doesn't show it over another app's full screen: open it with gpui_macos::present_popup_at_pointer");
});
