import assert from "node:assert/strict";
import { test } from "node:test";
import { files, production, read } from "../lib/gpui-source.mjs";

test("a system measures what another program drags in before it decodes it (#18756)", () => {
  const readers = files("third_party/gpui", (path) => path.endsWith(".rs") && !path.endsWith("/tests.rs"))
    .filter((path) => !path.startsWith("third_party/gpui/gpui/"))
    .map((path) => [path, production(read(path))])
    .filter(([, code]) => /ExternalItems::from_drag\(|ExternalItems\s*\{/.test(code));
  assert.ok(readers.length > 0);
  for (const [path, code] of readers) {
    assert.match(code, /ExternalItems::fits\(/, `${path}: ask ExternalItems::fits about the raw size first`);
    assert.doesNotMatch(code, /\.stringForType\(/, `${path}: string_that_fits measures the data before it makes a string`);
  }
});
