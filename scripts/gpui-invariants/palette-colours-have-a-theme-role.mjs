import assert from "node:assert/strict";
import { test } from "node:test";
import { production, read } from "../lib/gpui-source.mjs";

test("a palette colour never comes straight from a Dia token, so a theme file can recolour it (#8974)", () => {
  const code = production(read("crates/ardia-ui/src/look.rs"));
  const fallback = /themed\(\s*\|r\| r\.\w+,\s*dia\.\w+\s*\)/g;
  assert.ok(code.match(fallback), "no themed() fallback was found in look.rs");
  assert.deepEqual(
    code.replace(fallback, "").match(/\bdia\.\w+/g) ?? [],
    [],
    "add a role to ColorRoles that defaults to this token and read the role, or make the token the fallback of themed()",
  );
});
