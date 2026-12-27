import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path/posix";
import { test } from "node:test";
import { maskLiterals, production, read, root, withoutComments } from "../lib/gpui-source.mjs";

const field = "crates/ardia-ui/src/primitives/text_input.rs";
const answers = "crates/ardia-ui/src/primitives/text_input/assistive.rs";
const textRoles = /\bRole::(?:TextInput|MultilineTextInput|SearchInput|PasswordInput|EmailInput|NumberInput|PhoneNumberInput|UrlInput|DateInput|DateTimeInput|WeekInput|MonthInput|TimeInput|EditableComboBox)\b/;
const code = (source) => maskLiterals(withoutComments(production(source)));
const files = readdirSync(join(root, "crates"), { recursive: true }).filter((path) => path.endsWith(".rs") && !/(^|\/)tests?(\/|\.rs$)/.test(path)).map((path) => `crates/${path}`).sort();
const makersOfFields = (paths, source) => paths.filter((path) => textRoles.test(code(source(path))));

test("every text field is a TextInput, which answers when assistive technology sets its text or selection (#18598)", () => {
  assert.deepEqual(makersOfFields(files, read), [field], "AccessKit offers to set the text of any element with a text field's role, so use TextInput instead of a field of its own");
  assert.match(code(read(field)), /=\s*Self::answering_assistive_tech\(field, cx\)/);
  for (const action of ["SetValue", "SetTextSelection"]) assert.match(code(read(answers)), new RegExp(`\\.on_a11y_action\\(Action::${action},`));
});

test("a text field made without TextInput is noticed", () => {
  const source = (path) => (path === "own.rs" ? 'div().id("x").a11y(Role::SearchInput, "Find")' : 'div().a11y(Role::Button, "Role::TextInput")');
  assert.deepEqual(makersOfFields(["button.rs", "own.rs"], source), ["own.rs"]);
});
