import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { read, root, withoutComments } from "../lib/gpui-source.mjs";

const withoutAView = /\bpopUpMenuPositioningItem_atLocation_inView\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*,\s*None\s*,?\s*\)/;

test("a native menu opens from a window's view, so it shows over another app's full screen (#10802)", () => {
  const sources = execFileSync("git", ["-C", root, "grep", "-l", "--untracked", "popUpMenuPositioningItem_atLocation_inView", "--", "crates/*.rs", "third_party/gpui/*.rs"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.deepEqual(sources.filter((path) => withoutAView.test(withoutComments(read(path)))), [],
    "macOS doesn't know which window a menu without a view belongs to and doesn't show it over another app's full screen: open it with gpui_macos::present_popup_at_pointer");
});
