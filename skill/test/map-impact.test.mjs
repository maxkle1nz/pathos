import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectTracked } from "../bin/map-extract.mjs";
import { importIndex, dependencyLookup } from "../bin/map-impact.mjs";
import { mapImpact, mapContext } from "../bin/map-view.mjs";

const graph = importIndex([
  { path: "src/core.mjs", imports: ["./dep.js", "./missing.js", "../../external.js"] },
  { path: "src/dep.js", imports: [] },
  { path: "src/a.js", imports: ["./core.mjs", "./b.js"] },
  { path: "src/b.js", imports: ["./a.js"] },
  { path: "test/direct.js", imports: ["../src/core.mjs"] },
  { path: "ui.spec.mjs", imports: ["./src/b.js"] },
  { path: "secret.js" },
]);
const line = { id: "main", path: join(tmpdir(), "private", "root"), head: "aaaaaaaa" };
const branch = { id: "other", path: join(tmpdir(), "private", "other"), head: "bbbbbbbb" };
const project = { id: "demo", trunk: line, lines: [line, branch], importIndex: graph,
  units: [{ path: "src", role: "Source", neighbors: [] }], findings: [], decisions: [], catalog: {} };
const snapshot = { private: true, selected: "demo", projects: [project], builtAt: "date" };

test("tracks exact relative ESM imports, cycles, shortest paths and related tests", () => {
  assert.equal(graph.skipped, 1);
  assert.equal(graph.unresolved, 2);
  const lookup = dependencyLookup(graph);
  const result = lookup("src/core.mjs");
  assert.deepEqual(result.imports, ["src/dep.js"]);
  assert.deepEqual(result.direct, ["src/a.js"]);
  assert.deepEqual(result.indirect, [{ path: "src/b.js", via: "src/a.js", depth: 2 }]);
  assert.deepEqual(result.tests.map(t => [t.path, t.depth]), [["test/direct.js", 1], ["ui.spec.mjs", 3]]);
  assert.deepEqual(lookup("src/a.js").indirect, []);
  assert.equal(lookup("src/core.mjs.bak").status, "unknown");
  assert.equal(dependencyLookup(undefined)("a").status, "rebuild");
});

test("impact and context preserve budget, freshness, private paths and checkout boundaries", () => {
  const files = ["src/core.mjs:10", join(branch.path, "src", "core.mjs"), join(tmpdir(), "etc", "absent")];
  const result = mapImpact(snapshot, "demo", files, 500, true, () => "new");
  assert.doesNotMatch(result, /private|etc|absent/);
  const report = JSON.parse(result);
  assert.equal(report.status, "stale");
  assert.equal(report.testsExecuted, false);
  assert.deepEqual(report.targets.map(r => r.status), ["indexed", "other-line", "unknown"]);
  assert.match(mapImpact(snapshot, "demo", files, 500, false, () => "new"), /HEAD defasado/);
  assert.match(mapImpact(snapshot, "demo", files, 500, false, () => null), /HEAD indisponível/);
  assert.ok(mapImpact(snapshot, "demo", files, 25, false, () => "new").length <= 100);
  const context = mapContext(snapshot, "demo", files, 500, () => line.head);
  assert.match(context, /consumidores diretos \(1\) src\/a.js/);
  assert.doesNotMatch(context, /private|etc/);
  assert.throws(() => mapImpact({ ...snapshot, projects: [{...project, importIndex: null}] }, "demo", files), /Reconstrua/);
});

test("index ignores nontracked targets and never executes JS or stores source text", () => {
  const root = mkdtempSync(join(tmpdir(), "map-js-"));
  mkdirSync(join(root, "lib"));
  writeFileSync(join(root, "lib/a.mjs"), 'throw Error("raw value"); export * from "../file.js"; import("./old.js");');
  writeFileSync(join(root, "file.js"), "const invalid = '\uFFFD'; const key = '\0'; import 'node:fs';");
  writeFileSync(join(root, "invalid.js"), Buffer.from([0xff, 0xfd]));
  writeFileSync(join(root, "credentials.mjs"), 'import "./file.js";');
  writeFileSync(join(root, "binary.js"), Buffer.from([0, 1, 0]));
  writeFileSync(join(root, "large.mjs"), Buffer.alloc(1024 * 1024 + 1, 97));
  writeFileSync(join(root, "link-target"), 'import "./file.js";');
  linkSync(join(root, "link-target"), join(root, "link.js"));
  const index = importIndex(inspectTracked(root, ["lib/a.mjs", "file.js", "binary.js", "credentials.mjs", "link.js", "large.mjs", "invalid.js"]));
  assert.equal(index.entries.length, 2);
  assert.equal(index.edges, 1);
  assert.equal(index.skipped, 5);
  assert.equal(index.unresolved, 1);
  assert.doesNotMatch(JSON.stringify(index), /raw value|credentials|old.js|link.js/);
});

test("a worker is reachable by URL without claiming a static import or executing a process", () => {
  const graph = importIndex([{path:"worker.js", imports:[]}, {path:"reader.mjs", imports:[], urls:["./worker.js"]},
    {path:"test/reader.mjs", imports:["../reader.mjs"]}]);
  const find = dependencyLookup(graph);
  assert.deepEqual(find("reader.mjs").imports, []);
  assert.deepEqual(find("reader.mjs").urls, ["worker.js"]);
  assert.deepEqual(find("worker.js").referencedBy, ["reader.mjs"]);
  assert.deepEqual(find("worker.js").direct, ["reader.mjs"]);
  assert.equal(find("worker.js").tests[0].depth, 2);
});
