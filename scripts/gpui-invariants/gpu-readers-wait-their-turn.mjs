import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { read, root, withoutComments } from "../lib/gpui-source.mjs";

const runner = "scripts/ci/gpui-tests.py";
const readsBack = /\bcurrent_headless_renderer\b|\bMetalRenderer::new_headless\b|\bcapture_screenshot\s*\(/;
const rustFiles = readdirSync(join(root, "crates"), { recursive: true }).filter((path) => path.endsWith(".rs")).map((path) => `crates/${path}`).sort();
const sharesTheHarnessLane = "crates/ardia-app/tests/macos_harnesses/password_popover.rs";
const listed = (source, name) => {
  const block = source.match(new RegExp(`^${name} = (?:frozenset\\()?[({]([\\s\\S]*?)[)}]\\)?\\n`, "m"));
  assert.ok(block, `${runner} has no ${name}`);
  return [...block[1].matchAll(/"([^"]+)"/g)].map(([, text]) => text);
};

const tests = [
  [/^crates\/([^/]+)\/tests\/integration\/(?:macos_integration\/)?(.+)\.rs$/, ([, crate, path]) => `${crate}/integration/platform::${path.replaceAll("/", "::")}::`],
  [/^crates\/([^/]+)\/tests\/macos_harnesses\/(.+)\.rs$/, ([, crate, name]) => `harness ${crate}/${name}`],
  [/^crates\/([^/]+)\/tests\/([^/]+)\/.+\.rs$/, ([, crate, name]) => `harness ${crate}/${name}`],
  [/^crates\/([^/]+)\/src\/(.+)\.rs$/, ([, crate, path]) => `${crate}/${crate.replaceAll("-", "_")}/platform::${path.replace(/\/mod$/, "").replaceAll("/", "::")}::`],
];
const identity = (path) => {
  for (const [pattern, name] of tests) {
    const match = path.match(pattern);
    if (match) return name(match);
  }
  return path;
};

const outside = (paths, source, runnerSource) => {
  const names = listed(runnerSource, "MACOS_READS_GPU_PIXELS");
  const harnesses = listed(runnerSource, "MACOS_READS_GPU_PIXELS_HARNESSES");
  const pairs = harnesses.filter((_, at) => at % 2 === 0).map((crate, at) => `harness ${crate}/${harnesses[at * 2 + 1]}`);
  return paths
    .filter((path) => readsBack.test(withoutComments(source(path))))
    .filter((path) => path !== sharesTheHarnessLane)
    .map(identity)
    .filter((name) => !pairs.includes(name) && !names.some((prefix) => name.startsWith(prefix)));
};

test("every macOS test that reads pixels back from the GPU takes turns with the harness that ends WebKit (#7980)", () => {
  assert.deepEqual(outside(rustFiles, read, read(runner)), [], `add it to MACOS_READS_GPU_PIXELS in ${runner}, or a WebKit process that ends beside it can fail its frame`);
});

test("a pixel test outside the group is noticed", () => {
  const file = "crates/ardia-app/tests/integration/macos_integration/new_pixels.rs";
  const source = (text) => () => text;
  assert.deepEqual(outside([file], source("gpui_platform::current_headless_renderer,"), read(runner)), ["ardia-app/integration/platform::new_pixels::"]);
  assert.deepEqual(outside([file], source("stage.cx.capture_screenshot(handle)"), read(runner)), ["ardia-app/integration/platform::new_pixels::"]);
  assert.deepEqual(outside([file], source("assert!(true)"), read(runner)), []);
  const without = read(runner).replace('    "ardia-app/integration/platform::toast_icons::",\n', "");
  assert.deepEqual(outside(rustFiles, read, without), ["ardia-app/integration/platform::toast_icons::"]);
});
