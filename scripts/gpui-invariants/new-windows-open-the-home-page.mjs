import assert from "node:assert/strict";
import { test } from "node:test";
import { app, matches, production, read, rust, ui } from "../lib/gpui-source.mjs";

const EMPTY = /\bAction::(OpenWindow) \{\s*kind: (?:[\w:]*::)?WindowKind::Main,(?:(?!\burl:|\burl,)[^}])*\burl: None,/g;
const onlyInTests = /\/(?:regressions|cases|conformance)\.rs$/;
const tabsMoveIn = {
  [`${ui}/bookmarks_bar/groups.rs`]: 1,
  [`${ui}/window/commands.rs`]: 1,
  [`${app}/menu_bridge/commands.rs`]: 1,
  [`${app}/import_run/session_tabs.rs`]: 2,
};

test("a new window opens the New tab page address, unless tabs move into it (#18545)", () => {
  assert.equal(matches("Action::OpenWindow { kind: ardia_state::windows::WindowKind::Main, profile: Some(work.clone()), url: None, frame: None }", EMPTY).length, 1);
  for (const other of ["Action::OpenWindow { kind: WindowKind::Main, profile, url: Some(url), frame: None }", "Action::OpenWindow { kind: WindowKind::Main, profile, url, frame: None }", "Action::OpenWindow { kind: WindowKind::LittleArdia, profile, url: None, frame: None }"]) assert.deepEqual(matches(other, EMPTY), [], other);
  const found = [ui, app].flatMap(rust).filter((path) => !onlyInTests.test(path)).map((path) => [path, matches(production(read(path)), EMPTY).length]).filter(([, count]) => count > 0);
  assert.deepEqual(Object.fromEntries(found), tabsMoveIn, "open it with open_home_window, which picks the address or an extension's New Tab page");
});
