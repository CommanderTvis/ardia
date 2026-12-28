import assert from "node:assert/strict";
import { test } from "node:test";
import { production, read, rust, rustFns } from "../lib/gpui-source.mjs";

const submit = "third_party/gpui/gpui_apple/src/metal_renderer/frames_at_exit.rs";
const folders = ["third_party/gpui/gpui_apple/src", "third_party/gpui/gpui_macos/src", "crates"];

const leftBehind = (code) => rustFns(code).flatMap(({ name, body }) => [...body.matchAll(/\b(\w+)\s*\.commit\(\)/g)]
  .filter(([, frame]) => !new RegExp(String.raw`\b${frame}\s*\.waitUntilCompleted\(\)|\bwait_until_rendered\(&${frame}\)|\bwait_for_gpu\(\s*\|\|\s*${frame}\s*\.status\(\)`).test(body))
  .map(([, frame]) => `${name}: ${frame}`));

test("no process leaves a frame on the GPU when it ends (#19004)", () => {
  const drawing = folders.flatMap(rust).filter((path) => /\bMTLCommandBuffer\b/.test(read(path)));
  assert.ok(drawing.includes(submit));
  for (const path of drawing) {
    const found = leftBehind(production(read(path)));
    assert.deepEqual(found, path === submit ? ["submit: frame"] : [], `${path}: commit through frames_at_exit::submit, or wait for the frame in the same function; a test process that ends first makes the CI Macs fail another test's frame`);
  }
  assert.match(production(read(submit)), /running::watch\(frame\);\s*frame\.commit\(\);/);
});

test("the check knows a frame that is waited for from one that is left behind", () => {
  for (const code of ["fn a() { frame.commit(); }", "fn a() { first.commit(); second.commit(); second.waitUntilCompleted(); }", "fn a() { frame.commit(); }\nfn b() { frame.waitUntilCompleted(); }"]) assert.equal(leftBehind(code).length, 1, code);
  for (const code of ["fn a() { submit(&frame); }", "fn a() { frame.commit(); frame.waitUntilCompleted(); }", "fn a() { frame.commit(); wait_until_rendered(&frame)?; }", "fn a() { frame.commit(); wait_for_gpu(|| frame.status(), || frame.error(), now)?; }", "fn a() { CATransaction::commit(); }"]) assert.deepEqual(leftBehind(code), [], code);
});
