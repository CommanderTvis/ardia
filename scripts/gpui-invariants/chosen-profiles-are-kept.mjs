import assert from "node:assert/strict";
import { test } from "node:test";
import { block, files, matches, production, read, state, ui } from "../lib/gpui-source.mjs";

const routes = `${ui}/tests/command_routes.rs`;
const named = Object.fromEntries([...read(`${state}/commands.rs`).matchAll(/^\s+(\w+) = "(\w+)",$/gm)].map(([, name, id]) => [id, name]));

test("every command a menu or shortcut sends with a profile is tested to open or act in that profile (#18526)", () => {
  const menus = files("crates/ardia-engine/src/macos", (path) => /(?:dock_menu|\/menu)(?:\/|\.rs$)/.test(path));
  const inMenus = menus.flatMap((path) => {
    const code = read(path).split(/^#\[cfg\(test\)\]\s*\nmod /m)[0];
    return [...matches(code, /\bprofiles::entries\([^,]+,\s*"(\w+)"/g), ...matches(code, /\b(?:p|entry)\.command\("(\w+)"\)/g)];
  }).map((id) => named[id] ?? id);
  const bySource = [`${state}/shortcuts.rs`, `${ui}/keybindings.rs`].flatMap((path) => matches(read(path), /format!\("\{\}:\{profile\}",\s*Command::(\w+)\.id\(\)\)/g));
  const sent = [...new Set([...inMenus, ...bySource])].sort();
  for (const known of ["MoveTabToProfile", "NewLittleArdia", "NewWindow", "SwitchProfile"]) assert.ok(sent.includes(known), `this check no longer finds ${known}`);
  const tested = matches(block(read(routes), /const COMMANDS_WITH_A_PROFILE: \[Command; \d+\] = \[([^\]]*)\]/, "COMMANDS_WITH_A_PROFILE"), /Command::(\w+)/g).sort();
  assert.deepEqual(tested, sent, `add the command to COMMANDS_WITH_A_PROFILE in ${routes}, and read its argument where the window runs it`);
  const arms = production(read(`${ui}/window/commands.rs`));
  for (const name of ["NewWindow", "NewLittleArdia"]) assert.match(arms, new RegExp(`Command::${name} => [^;]*?self\\.chosen_profile\\(arg\\)`), `${name} reads the chosen profile`);
});
