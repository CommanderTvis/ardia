import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { read, root } from "../lib/gpui-source.mjs";

const loadsPages = (type) => /\.(?:loadsPages|clearsWebsiteData)\b/.test(type);
const made = /(\bwindow\.show\(\s*(?:try\s+)?)?(?:\b(WKWebView(?:\.init)?)\(|(?:\b(\w+)\s*=\s*)?\b(?!window\b|Self\b)\w+\.show\(|\b(\w+)\.makeLive\(\))/g;
const unhosted = (code) => code.split(/^\}\s*$/m).flatMap((type) => {
  const pages = loadsPages(type);
  if (!pages && !/\.startDownload\(/.test(type)) return [];
  return [...type.matchAll(made)].flatMap(({ 0: call, 1: shown, 2: view, 3: assigned, 4: live, index }) => {
    if (shown || (!view && !pages)) return [];
    const next = type.slice(index + call.length).split(/\bawait\b|^ {2}\}/m, 1)[0];
    const tab = assigned ?? live;
    return tab && new RegExp(`\\bwindow\\.show\\(${tab}\\)`).test(next) ? [] : [call.trim()];
  });
});

test("every page an iPhone runtime test loads is in a window, so WebKit doesn't suspend it (#18473)", () => {
  const files = execFileSync("git", ["-C", root, "ls-files", "-z", "--", "apps/iphone/ArdiaRuntime/Tests/*.swift"], { encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(files.filter((path) => loadsPages(read(path))).length >= 8);
  const found = files.flatMap((path) => unhosted(read(path)).map((call) => `${path}: ${call}`));
  assert.deepEqual(found, [], "show it in a PageWindow named window before the next await: WebKit may suspend a page outside a window on a busy Mac, and its load then never ends");
});

test("the window check tells a page in a window from one outside it", () => {
  const suite = (...lines) => `@Suite("a", .serialized, .loadsPages)\nstruct A {\n  @Test func b() async throws {\n${lines.map((line) => `    ${line}\n`).join("")}  }\n}\n`;
  for (const lines of [
    ["let view = WKWebView(frame: .zero, configuration: configuration)"],
    ["let view = WKWebView()", "try window.show(other)"],
    ["web.show(opened)"],
    ["let tab = web.show(opened)", "try await load(tab)", "try window.show(tab)"],
    ["tab.makeLive()", "tab.load(page)"],
    ["tab.makeLive()", "try window.show(tab)", "try await load(tab)", "tab.unload()", "tab.makeLive()"],
  ]) assert.equal(unhosted(suite(...lines)).length, 1, lines.join("\n"));
  for (const lines of [
    ["let view = try window.show(WKWebView(frame: .zero, configuration: configuration))"],
    ["let tab = try window.show(web.show(opened))"],
    ["let opened = try #require(model.selectedTab), tab = web.show(opened)", "let window = try PageWindow()", "try window.show(tab)"],
    ["tab.makeLive()", "let window = try PageWindow()", "try window.show(tab)", "try await load(tab)"],
    ["try Self.show(address, html, in: view)"],
  ]) assert.deepEqual(unhosted(suite(...lines)), [], lines.join("\n"));
  const plain = (line) => suite(line).replace(", .loadsPages", "");
  assert.deepEqual(unhosted(plain("let view = WKWebView()")), [], "a view that loads nothing needs no window");
  assert.equal(unhosted(plain("let download = await WKWebView().startDownload(using: request)")).length, 1);
});
