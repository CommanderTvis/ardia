import assert from "node:assert/strict";
import { test } from "node:test";
import { functionBody, production, read } from "../lib/gpui-source.mjs";

const safety = "crates/ardia-webkit/src/page_safety.rs";
const lists = "crates/ardia-webkit/src/page_safety/saved_lists.rs";
const steps = [
  [safety, "history_snapshot", /\bsaved: std::time::SystemTime::now\(\),/],
  [lists, "queue_save", /unwritten\.keep\([^;]*\bsave\.saved,/],
  [safety, "write_history", /saved_lists::write_dated\(&partial, &data, saved\)[^]*std::fs::rename\(&partial, file\)/],
  [lists, "write_dated", /\.write_all\(data\)[^]*\.set_modified\(saved\)/],
];
const missing = (source) => steps.filter(([path, name, step]) => !step.test(functionBody(production(source(path)), name) ?? "")).map(([, name]) => name);

test("a tab history file has the time its list was saved, so clearing recent data keeps what was saved before it (#17502)", () => {
  assert.deepEqual(missing(read), []);
});

test("a tab history file dated by its write is noticed at every step (#17502)", () => {
  const faults = [
    [safety, "        saved: std::time::SystemTime::now(),\n    })\n", "    })\n"],
    [lists, "save.saved,", "SystemTime::now(),"],
    [safety, "saved_lists::write_dated(&partial, &data, saved)", "std::fs::write(&partial, data)"],
    [lists, "file.set_modified(saved)", "file.sync_all()"],
  ];
  assert.equal(faults.length, steps.length);
  faults.forEach(([path, from, to], at) => {
    assert.ok(read(path).includes(from), `${path} has ${from}`);
    assert.deepEqual(missing((asked) => (asked === path ? read(path).replace(from, to) : read(asked))), [steps[at][1]]);
  });
});

test("a tab history list that couldn't be written is tried again after a write that works and at quit (#17502)", () => {
  assert.match(functionBody(production(read(lists)), "write_and_settle") ?? "", /matches!\(written, Ok\(true\)\)[^]*retry_failed\(1\)/);
  assert.match(functionBody(production(read(safety)), "run_history_job") ?? "", /HistoryJob::Flush\(done\) => \{\s*saved_lists::retry_failed\(usize::MAX\);\s*let _ = done\.send/);
});
