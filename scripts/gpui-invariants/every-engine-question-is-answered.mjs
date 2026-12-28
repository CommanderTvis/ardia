import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { functionBody, matches, production, read, root } from "../lib/gpui-source.mjs";

const asked = (text) => matches(text, /"question",\s*"(\w+)"/g);

function unanswered(questions, { desktop, policy }) {
  const own = functionBody(desktop, "answer") ?? "";
  const shared = `${functionBody(policy, "decide") ?? ""}\n${functionBody(policy, "answer_json") ?? ""}`;
  return questions.filter((name) => {
    const arm = new RegExp(`"${name}"[^=]*=>([\\s\\S]*?)(?=\\n\\s*(?:Some\\("|_ =>))`).exec(own)?.[1] ?? "";
    if (/\bNone\b/.test(arm)) return true;
    return ![own, shared].some((code) => new RegExp(`"${name}"\\)?(?:\\s*\\|[^=]*)?\\s*=>`).test(code));
  });
}

const code = { desktop: production(read("crates/ardia-engine/src/desktop/host_questions.rs")), policy: production(read("crates/ardia-engine/src/policy.rs")) };

test("the app answers every question the Linux and Windows engines ask, since no answer counts as a no (#18597)", () => {
  const sources = execFileSync("git", ["-C", root, "grep", "-lE", "\"question\", *\"", "--", "engine/ardiacore-linux/src", "engine/ardiacore-desktop/src", "engine/chromium/src"], { encoding: "utf8" }).trim().split("\n");
  const questions = [...new Set(sources.flatMap((path) => asked(read(path))))].sort();
  assert.ok(questions.includes("holdsTerminate") && questions.length >= 5, questions.join(", "));
  assert.deepEqual(unanswered(questions, code), []);
});

test("the question check notices one that is refused or unknown", () => {
  assert.deepEqual(asked('question.Set("question", "holdsTerminate");'), ["holdsTerminate"]);
  for (const refusal of ["return None,", "{\n                let policy = self.policy.read().clone();\n                return None;\n            }"]) {
    const desktop = code.desktop.replace(/Some\("holdsTerminate"\) => \{[^}]*\}/, `Some("holdsTerminate") => ${refusal}`);
    assert.notEqual(desktop, code.desktop);
    assert.deepEqual(unanswered(["dialogParent", "holdsTerminate"], { ...code, desktop }), ["holdsTerminate"], refusal);
  }
  assert.deepEqual(unanswered(["dialogParent", "somethingNew"], code), ["somethingNew"]);
});
