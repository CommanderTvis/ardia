import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { root } from "../lib/gpui-source.mjs";

const presenter = "third_party/gpui/gpui_macos/src/fast/menu.rs";

test("a native menu opens from a window's view, so it shows over another app's full screen (#10802)", () => {
  const callers = execFileSync("git", ["-C", root, "grep", "-l", "--untracked", "popUpMenuPositioningItem_atLocation_inView", "--", "crates/*.rs", "third_party/gpui/*.rs"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.deepEqual(callers.filter((path) => path !== presenter), [],
    "macOS doesn't show a menu without a view over another app's full screen: open it with gpui_macos::present_popup_at_pointer or present_popup, which choose the view");
});
