import assert from "node:assert/strict";
import { test } from "node:test";
import { files, production, read } from "../lib/gpui-source.mjs";

const readers = {
  "third_party/gpui/gpui_macos/src/window/external_drop.rs": {
    decodes: /stringForType/g,
    measured: /if data\.is_some_and\(\|data\| !ExternalItems::fits\(data\.length\(\)\)\) \{\s*return None;\s*\}\s*unsafe \{ msg_send!\[source, stringForType: kind\] \}/,
  },
  "third_party/gpui/gpui_windows/src/external_drop.rs": {
    decodes: /\bdecode\(/g,
    measured: /ExternalItems::fits\(bytes\.len\(\)\)\.then\(\|\| decode\(bytes\)\)/,
  },
};

const problem = (code, { decodes, measured }) =>
  !measured.test(code) ? "measures nothing before it decodes" : (code.match(decodes) ?? []).length !== 1 ? "decodes in a second place" : null;

test("a system measures what another program drags in before it decodes it (#18756)", () => {
  const found = files("third_party/gpui", (path) => path.endsWith(".rs") && !path.endsWith("/tests.rs"))
    .filter((path) => !path.startsWith("third_party/gpui/gpui/"))
    .filter((path) => /ExternalItems::from_drag\(|ExternalItems\s*\{/.test(production(read(path))));
  assert.deepEqual(found, Object.keys(readers), "a new reader of dragged text asks ExternalItems::fits about the raw size, then decodes in that one place, and is listed here");
  for (const [path, rule] of Object.entries(readers)) assert.equal(problem(production(read(path)), rule), null, path);
});

test("decoding first and measuring after doesn't pass", () => {
  const [mac, windows] = Object.entries(readers).map(([path, rule]) => [production(read(path)), rule]);
  const early = (code, from, to) => {
    assert.ok(code.includes(from), from);
    return code.replace(from, to);
  };
  const eager = "{ let text = decode(bytes); ExternalItems::fits(bytes.len()).then_some(text) }";
  assert.ok(problem(early(windows[0], "ExternalItems::fits(bytes.len()).then(|| decode(bytes))", eager), windows[1]));
  assert.ok(problem(early(mac[0], "let data: Option<Retained<NSData>>", "let _: *mut NSString = unsafe { msg_send![source, stringForType: kind] };\n    let data: Option<Retained<NSData>>"), mac[1]));
});
