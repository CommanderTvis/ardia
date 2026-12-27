import assert from "node:assert/strict";
import { test } from "node:test";
import { app, functionBody, production, read } from "../lib/gpui-source.mjs";

test("both Unix platform roots expose the package launcher to program discovery", () => {
  for (const root of ["mod", "macos"]) {
    assert.match(read(`${app}/platform/${root}.rs`), /\bmod ardia_launcher;/, root);
  }
});

for (const [file, name] of [
  ["system_probe/linux_browser.rs", "installed"],
  ["system_probe/linux.rs", "resolved_executable"],
  ["plugins/programs/os/platform/unix.rs", "browser_launcher"],
  ["updater/desktop/linux.rs", "start_backend"],
]) {
  test(`${name} uses the original install path across a package swap (#18112)`, () => {
    const body = functionBody(production(read(`${app}/${file}`)), name);
    assert.match(body, /\b(?:own|remembered)_executable\(\)/);
    assert.doesNotMatch(body, /\bcurrent_exe\(/);
  });
}
