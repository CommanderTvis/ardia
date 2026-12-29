import assert from "node:assert/strict";
import { test } from "node:test";
import { functionBody, maskLiterals, production, read, rust, ui } from "../lib/gpui-source.mjs";

const STILL_DEAF = [
  `${ui}/import/mod.rs`,
  `${ui}/little_search.rs`,
  `${ui}/onboarding/mod.rs`,
];
const REFRESH = /\blook\s*\.\s*refresh\s*\(/;
const LINK = /\bHostLink::new\s*\(((?:[^()]|\([^()]*\))*)\)/g;
const FILTERS_TOPICS = /\.\s*(?:contains|intersects)\s*\([^()]*\bHostTopics::/;
const ASKS_FOR_THEME_FILES = /\.\s*(?:contains|intersects)\s*\([^()]*\bHostTopics::PLUGINS\b/;

const bodies = (code, name) => [...code.matchAll(new RegExp(`\\bfn ${name}\\b`, "g"))]
  .map(({ index }) => functionBody(code.slice(index), name) ?? "");

const reachesRefresh = (code, name, seen = new Set()) => {
  if (seen.has(name)) return false;
  seen.add(name);
  return bodies(code, name).some((body) =>
    REFRESH.test(body) || [...body.matchAll(/\bself\s*\.\s*(\w+)\s*\(/g)].some((call) => reachesRefresh(code, call[1], seen)));
};

const hearsThemeFiles = (code) => [...code.matchAll(LINK)].some(([, link]) =>
  /\bHostTopics::PLUGINS\b/.test(link) && [...link.matchAll(/\bSelf::(\w+)/g)].some(([, handler]) =>
    bodies(code, handler).some((body) => ASKS_FOR_THEME_FILES.test(body) || !FILTERS_TOPICS.test(body)) &&
    reachesRefresh(code, handler)));

test("a theme file handler that sorts topics has to ask for PLUGINS", () => {
  const hears = (body) => hearsThemeFiles(
    `HostLink::new(signal, HostTopics::PLUGINS, window, cx, Self::on_host) fn on_host(&mut self, topics: HostTopics) { ${body} }`,
  );
  assert.equal(hears("self.look.refresh();"), true);
  assert.equal(hears("if topics.contains(HostTopics::PLUGINS) { self.look.refresh(); }"), true);
  assert.equal(hears("if topics.contains(HostTopics::PAGE) { self.look.refresh(); }"), false);
  assert.equal(hears("if topics.contains(HostTopics::PLUGINS) { self.reload(); }"), false);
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
