import assert from "node:assert/strict";
import { test } from "node:test";
import { functionBody, maskLiterals, production, read, rust, ui } from "../lib/gpui-source.mjs";
import { closingBrace } from "../lib/rust-structure.mjs";

const STILL_DEAF = [
  `${ui}/import/mod.rs`,
  `${ui}/little_search.rs`,
  `${ui}/onboarding/mod.rs`,
];
const REFRESH = /\blook\s*\.\s*refresh\s*\(/;
const LINK = /\bHostLink::new\s*\(((?:[^()]|\([^()]*\))*)\)/g;

const TOPIC_TEST = /^[\s(]*(!)?\s*\w+\s*\.\s*(contains|intersects)\s*\(([^()]*HostTopics::[^()]*)\)[\s)]*$/;

const holds = (term) => {
  const [, not, method, list] = TOPIC_TEST.exec(term) ?? [];
  if (!method) return null;
  const topics = [...list.matchAll(/HostTopics::(\w+)/g)].map(([, topic]) => topic);
  const held = method === "contains" ? topics.every((topic) => topic === "PLUGINS") : topics.includes("PLUGINS");
  return held !== Boolean(not);
};

const returns = (block) => {
  let top = block.slice(1, -1);
  for (let inner = ""; inner !== top;) [inner, top] = [top, top.replace(/\{[^{}]*\}/g, ";")];
  return /(?:^|;)\s*return\b/.test(top);
};

const forThemeFiles = (code) => {
  const found = /\bif\b([^{}]*)\{/.exec(code);
  if (!found) return code;
  const open = found.index + found[0].length - 1;
  const end = closingBrace(code, open) + 1;
  const alternatives = found[1].split("||").map((all) => all.split("&&").map(holds));
  const can = alternatives.some((terms) => !terms.includes(false));
  const must = alternatives.some((terms) => terms.every((term) => term === true));
  const then = code.slice(open, end);
  const before = code.slice(0, found.index);
  const taken = can ? `${found[1]}${forThemeFiles(then)}` : "";
  if (must && returns(then)) return `${before}${taken}`;
  let rest = code.slice(end);
  const other = /^\s*else\b/.exec(rest);
  if (must && other) rest = rest.slice(closingBrace(rest, rest.indexOf("{")) + 1);
  return `${before}${taken}${forThemeFiles(rest)}`;
};

const reachesRefresh = (code, name, seen = new Set()) => {
  if (seen.has(name)) return false;
  seen.add(name);
  return [...code.matchAll(new RegExp(`\\bfn ${name}\\b`, "g"))].some(({ index }) => {
    const body = forThemeFiles(functionBody(code.slice(index), name) ?? "");
    return REFRESH.test(body) || [...body.matchAll(/\bself\s*\.\s*(\w+)\s*\(/g)].some((call) => reachesRefresh(code, call[1], seen));
  });
};

const hearsThemeFiles = (code) => [...code.matchAll(LINK)].some(([, link]) =>
  /\bHostTopics::PLUGINS\b/.test(link) && [...link.matchAll(/\bSelf::(\w+)/g)].some(([, handler]) => reachesRefresh(code, handler)));

test("a refresh counts only where a PLUGINS-only notice can run it", () => {
  const hears = (body) => hearsThemeFiles(
    `HostLink::new(signal, HostTopics::PLUGINS, window, cx, Self::on_host) fn on_host(&mut self, topics: HostTopics) { ${body} }`,
  );
  const refresh = "self.look.refresh();";
  for (const body of [
    refresh,
    `if topics.contains(HostTopics::PLUGINS) && self.dirty { ${refresh} }`,
    `if topics.intersects(HostTopics::SITE | HostTopics::PLUGINS) { ${refresh} }`,
    `if !topics.contains(HostTopics::PLUGINS) { return; } ${refresh}`,
    `if !topics.contains(HostTopics::SITE) { (|| { return; })(); } ${refresh}`,
  ]) assert.equal(hears(body), true, body);
  for (const body of [
    `if topics.contains(HostTopics::PAGE) { ${refresh} }`,
    `if topics.contains(HostTopics::ALL) { ${refresh} }`,
    `if !topics.contains(HostTopics::PLUGINS) { ${refresh} }`,
    `if topics.contains(HostTopics::PLUGINS) { return; } ${refresh}`,
    `if !topics.contains(HostTopics::SITE) { return; } ${refresh}`,
    `if topics.contains(HostTopics::PLUGINS) { self.other(); } else { ${refresh} }`,
  ]) assert.equal(hears(body), false, body);
});

test("a view that keeps a Look hears theme file edits, which arrive only as HostTopics::PLUGINS", () => {
  const sources = new Map(rust(ui).map((path) => [path, maskLiterals(production(read(path)))]));
  const viewOf = (path) => {
    const steps = path.slice(ui.length + 1).replace(/(?:\/mod)?\.rs$/, "").split("/");
    const modules = steps.map((_, above) => steps.slice(0, steps.length - above).join("/"));
    return modules.flatMap((module) => [`${ui}/${module}.rs`, `${ui}/${module}/mod.rs`])
      .find((file) => sources.get(file)?.includes("HostLink::new(")) ?? path;
  };
  const views = new Map();
  for (const [path, code] of sources) views.set(viewOf(path), `${views.get(viewOf(path)) ?? ""}\n${code}`);
  const deaf = [...views].filter(([, code]) => REFRESH.test(code) && !hearsThemeFiles(code)).map(([view]) => view);
  assert.deepEqual(
    deaf.sort(),
    STILL_DEAF,
    "add HostTopics::PLUGINS to the view's HostLink and refresh its look in that handler, or take a fixed view off STILL_DEAF",
  );
});
