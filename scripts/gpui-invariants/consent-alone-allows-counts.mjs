import assert from "node:assert/strict";
import { test } from "node:test";
import { maskLiterals, production, read, rust } from "../lib/gpui-source.mjs";

const TALLY = /\bstatic\s+\w+\s*:\s*Mutex<\s*(?:\w+::)*PeriodTally</;
const SWITCH = /\bstatic\s+(\w+)\s*:\s*(?:(?:\w+::)*Mutex<\s*bool\s*>|(?:\w+::)*RwLock<\s*bool\s*>|(?:\w+::)*AtomicBool\b)/g;

const switches = (source) => TALLY.test(source) ? [...source.matchAll(SWITCH)].map((found) => found[1]) : [];

test("a tally kept per consent has no switch of its own (#18772)", () => {
  const tally = "static TALLY: Mutex<ardia_telemetry::PeriodTally<Counts>> = Mutex::new(EMPTY);\n";
  for (const flag of ["AtomicBool = AtomicBool::new(false)", "std::sync::atomic::AtomicBool = OFF", "Mutex<bool> = Mutex::new(false)"]) {
    assert.deepEqual(switches(`${tally}static ALLOWED: ${flag};`), ["ALLOWED"]);
    assert.deepEqual(switches(`static ALLOWED: ${flag};`), [], "a switch beside no tally is fine");
  }
  const files = ["ardia-app", "ardia-telemetry", "ardia-ui", "ardia-webkit"]
    .flatMap((crate) => rust(`crates/${crate}/src`))
    .map((path) => [path, maskLiterals(production(read(path)))]);
  assert.ok(files.filter(([, source]) => TALLY.test(source)).length >= 4, "the tallies are found");
  const found = files.flatMap(([path, source]) => switches(source).map((name) => `${path}: ${name}`));
  assert.deepEqual(found, [], "one switch for the whole process lets any app stop another one's counts: the consent already decides");
});
