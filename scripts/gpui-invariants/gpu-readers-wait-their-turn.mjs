import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path/posix";
import { test } from "node:test";
import { maskLiterals, read, root, withoutComments } from "../lib/gpui-source.mjs";

const runner = "scripts/ci/gpui-tests.py";
const readsBack = /\bcurrent_headless_renderer\b|\bMetalRenderer::new_headless\b|\bcapture_screenshot\s*\(/;
const rustFiles = readdirSync(join(root, "crates"), { recursive: true }).filter((path) => path.endsWith(".rs")).map((path) => `crates/${path}`).sort();
const sharesTheHarnessLane = "crates/ardia-app/tests/macos_harnesses/password_popover.rs";

const listed = (source, name) => {
  const block = source.match(new RegExp(`^${name} = (?:frozenset\\()?[({]([\\s\\S]*?)[)}]\\)?\\n`, "m"));
  assert.ok(block, `${runner} has no ${name}`);
  return [...block[1].matchAll(/"([^"]+)"/g)].map(([, text]) => text);
};

const step = /((?:#\[[^\]]*\]\s*)*)(?:pub(?:\([^)]*\))?\s+)?\bmod\s+(\w+)\s*([;{])|\binclude!\(\s*"[^"]*"\s*\)|[{}]/g;
const pathsIn = (text) => [...text.matchAll(/\bpath\s*=\s*"([^"]+)"/g)].map(([, path]) => path);

const modulesOf = (start, target, files) => {
  const found = new Map();
  const visit = (file, module, home) => {
    if (!files.has(file) || found.get(file)?.includes(module)) return;
    found.set(file, [...(found.get(file) ?? []), module]);
    const code = withoutComments(files.get(file)());
    const open = [{ module, home, own: dirname(file) }];
    for (const match of maskLiterals(code).matchAll(step)) {
      const text = code.slice(match.index, match.index + match[0].length);
      const at = open.at(-1);
      if (match[0] === "{") open.push(at);
      else if (match[0] === "}") open.pop();
      else if (match[2] === undefined) visit(join(dirname(file), text.match(/"([^"]*)"/)[1]), at.module, dirname(join(dirname(file), text.match(/"([^"]*)"/)[1])));
      else {
        const name = `${at.module}${match[2]}::`;
        const paths = pathsIn(text);
        if (match[3] === "{") {
          const inside = paths.length ? join(at.own, paths[0]) : join(at.home, match[2]);
          open.push({ module: name, home: inside, own: inside });
        } else {
          for (const path of paths) visit(join(at.own, path), name, dirname(join(at.own, path)));
          visit(join(at.home, `${match[2]}.rs`), name, join(at.home, match[2]));
          visit(join(at.home, match[2], "mod.rs"), name, join(at.home, match[2]));
        }
      }
      if (!open.length) return;
    }
  };
  visit(start, target, dirname(start));
  return found;
};

const sources = new Map(rustFiles.map((path) => [path, () => read(path)]));
const identities = (files) => {
  const all = new Map();
  for (const start of files.keys()) {
    const [, crate, where] = start.match(/^crates\/([^/]+)\/(src\/lib|tests\/integration\/main)\.rs$/) ?? [];
    if (!crate) continue;
    const target = where === "src/lib" ? crate.replaceAll("-", "_") : "integration";
    for (const [file, modules] of modulesOf(start, `${crate}/${target}/`, files)) all.set(file, [...(all.get(file) ?? []), ...modules]);
  }
  return all;
};
const named = identities(sources);

const harnessOf = (path) => {
  const [, crate, folder, name] = path.match(/^crates\/([^/]+)\/tests\/(?!integration\/)([^/]+)\/(.+)\.rs$/) ?? [];
  return crate && `${crate}/${folder === "macos_harnesses" ? basename(name) : folder}`;
};

const outside = (paths, source, runnerSource, modules = named) => {
  const prefixes = listed(runnerSource, "MACOS_READS_GPU_PIXELS");
  const pairs = listed(runnerSource, "MACOS_READS_GPU_PIXELS_HARNESSES");
  const harnesses = pairs.filter((_, at) => at % 2 === 0).map((crate, at) => `${crate}/${pairs[at * 2 + 1]}`);
  const problems = new Set();
  for (const path of paths) {
    if (path === sharesTheHarnessLane || !readsBack.test(withoutComments(source(path)))) continue;
    const harness = harnessOf(path);
    if (harness) {
      if (!harnesses.includes(harness)) problems.add(`harness ${harness} isn't in MACOS_READS_GPU_PIXELS_HARNESSES`);
      continue;
    }
    for (const name of modules.get(path) ?? [path]) {
      if (!prefixes.some((prefix) => name.startsWith(prefix))) problems.add(`${name} isn't in MACOS_READS_GPU_PIXELS`);
    }
  }
  return [...problems].sort();
};

const toast = "crates/ardia-app/tests/integration/macos_integration/toast_icons.rs";
const glow = "crates/ardia-app/src/power_up/tests/glow_pixels.rs";
const glowName = "ardia-app/ardia_app/platform::power_up::platform::glow_pixels::";

test("every macOS test that reads pixels back from the GPU takes turns with the harness that ends WebKit (#7980)", () => {
  assert.deepEqual(outside(rustFiles, read, read(runner)), [], `add it to that list in ${runner}, or a WebKit process that ends beside it can fail its frame`);
});

test("the check knows the names the test runner sees", () => {
  assert.ok(existsSync(join(root, glow)));
  assert.deepEqual(named.get(glow), [glowName]);
  assert.deepEqual(named.get(toast).map((name) => name.split("::").at(-2)), ["toast_icons"]);
  const narrow = (name) => read(runner).replace('"ardia-app/ardia_app/platform::power_up::"', `"${name}"`);
  assert.deepEqual(outside([glow], read, narrow(glowName)), []);
  assert.deepEqual(outside([glow], read, narrow("ardia-app/ardia_app/platform::power_up::tests::")), [`${glowName} isn't in MACOS_READS_GPU_PIXELS`]);
});

test("a pixel test outside its list is noticed", () => {
  const source = (text) => () => text;
  for (const text of ["gpui_platform::current_headless_renderer,", "stage.cx.capture_screenshot(handle)"]) {
    assert.deepEqual(outside(["new.rs"], source(text), read(runner), new Map([["new.rs", ["ardia-app/integration/new::"]]])), ["ardia-app/integration/new:: isn't in MACOS_READS_GPU_PIXELS"]);
    assert.deepEqual(outside(["unreached.rs"], source(text), read(runner), new Map()), ["unreached.rs isn't in MACOS_READS_GPU_PIXELS"]);
  }
  assert.deepEqual(outside(["new.rs"], source("assert!(true)"), read(runner), new Map()), []);
  const withoutToast = read(runner).replace('    "ardia-app/integration/platform::toast_icons::",\n', "");
  assert.deepEqual(outside(rustFiles, read, withoutToast), ["ardia-app/integration/platform::toast_icons:: isn't in MACOS_READS_GPU_PIXELS"]);
});

test("a harness counts only in the harness list", () => {
  const shots = 'frozenset({("ardia-ui", "shots")})';
  const missing = read(runner).replace(`MACOS_READS_GPU_PIXELS_HARNESSES = ${shots}`, 'MACOS_READS_GPU_PIXELS_HARNESSES = frozenset({("ardia-ui", "other")})')
    .replace('MACOS_READS_GPU_PIXELS = (\n', 'MACOS_READS_GPU_PIXELS = (\n    "harness ardia-ui/shots",\n    "ardia-ui/shots",\n');
  assert.deepEqual(outside(rustFiles, read, missing), ["harness ardia-ui/shots isn't in MACOS_READS_GPU_PIXELS_HARNESSES"]);
});
