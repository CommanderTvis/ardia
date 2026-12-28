import assert from "node:assert/strict";
import { test } from "node:test";
import { app, production, read } from "../lib/gpui-source.mjs";

test("the app watches at launch for Mac key presses behind an open question (#17966)", () => {
  const launch = production(read(`${app}/coordinator/launch.rs`));
  assert.match(launch, /^\s*crate::question_keys::install\(self\.weak\(\)\);$/m, "launch installs the monitor; its Mac harness installs one of its own, so only this sees it go missing");
});
