import test from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectKey, runN1nd } from "../bin/n1nd.mjs";
import { readMetrics } from "../bin/n1nd-metrics.mjs";
import { netReport } from "../bin/n1nd-net.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const bodies = { "a.cfg": "alpha\nbeta\n", "b.cfg": "gamma\ndelta\nepsilon\n", "c.cfg": "zeta\n" };
const requests = [
  "Calcule o SHA256 de a.cfg e b.cfg",
  "Conte as linhas de b.cfg e c.cfg",
  "Compare bytes of a.cfg and c.cfg"
];

function setup(prefix, extraEnv = {}) {
  const cwd = mkdtempSync(join(tmpdir(), prefix));
  const env = { PATHOS_MEMORY_HOME: join(cwd, "state"), PATHOS_N1ND_REPORTS: "0", ...extraEnv };
  for (const [name, body] of Object.entries(bodies)) writeFileSync(join(cwd, name), body);
  return { cwd, env };
}

const batch = (cwd, env, items) => runN1nd(["--client", "hermes", "advise", "--brief", "--batch", ...items], cwd, env);

test("batch with explicit paths reads each source once and keeps per-item answers and receipts in order", async t => {
  const { cwd, env } = setup("n1nd-advice-snap-");
  const output = t.mock.method(console, "log", () => {});
  const spy = t.mock.method(fs, "readFileSync");
  syncBuiltinESMExports();
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports(); });

  assert.equal(await batch(cwd, env, requests), 0);
  spy.mock.restore();
  syncBuiltinESMExports();

  const reads = Object.keys(bodies).map(name =>
    spy.mock.calls.filter(call => String(call.arguments[0]).endsWith(name)).length);
  assert.deepEqual(reads, [1, 1, 1], "one read per source file across the whole batch");

  const rows = output.mock.calls.map(call => JSON.parse(call.arguments[0]));
  assert.deepEqual(rows.map(row => row.index), [0, 1, 2]);
  const results = rows.map(row => JSON.parse(row.answer));
  assert.deepEqual(results[0].answer, { "a.cfg": sha(bodies["a.cfg"]), "b.cfg": sha(bodies["b.cfg"]) });
  assert.deepEqual(results[1].answer, { "b.cfg": 3, "c.cfg": 1 });
  for (const result of results) {
    assert.equal(result.receipt.route, "local");
    assert.equal(result.receipt.answerSha256, sha(JSON.stringify(result.answer)));
  }
  assert.deepEqual(results.map(r => r.receipt.operation), ["sha256/v1","lines/v1","compare/v1"]);
  assert.equal(new Set(results.map(r => r.queryId)).size, 3);
  assert.ok(rows.every(row => !row.answer.includes("epsilon") && !row.answer.includes("alpha")));

  // Single batch id, only on the first row, linking all queries.
  assert.match(rows[0].batchId, /^[a-f0-9]{32}$/);
  assert.equal(rows[1].batchId, undefined);
  assert.equal(rows[2].batchId, undefined);
  const queries = netReport(env.PATHOS_MEMORY_HOME).projects[0].recentQueries;
  assert.equal(queries.length, 3);
  assert.ok(queries.every(q => q.batchId === rows[0].batchId && q.size === 3));
  assert.deepEqual(queries.map(q => q.position).sort(), [0, 1, 2]);
  assert.equal(new Set(queries.map(q => q.id)).size, 3);
  assert.deepEqual(new Set(queries.map(q => q.id)), new Set(results.map(r => r.queryId)));

  // Metrics count each item once; sharing reads must not inflate them.
  const stats = readMetrics(join(env.PATHOS_MEMORY_HOME, "n1nd-metrics", projectKey(cwd, env)));
  assert.equal(stats.completedLocal, 3);
  assert.equal(stats.catalogReceipts, 3);
});

test("batch item with protected content warns without leaking and valid items still answer", async t => {
  const { cwd, env } = setup("n1nd-advice-snap-secret-");
  writeFileSync(join(cwd, "c.cfg"), 'api_key = "dummyvalue198432"\n');
  const output = t.mock.method(console, "log", () => {});

  assert.equal(await batch(cwd, env, requests), 1);
  const rows = output.mock.calls.map(call => JSON.parse(call.arguments[0]));
  assert.deepEqual(rows.map(row => row.index), [0, 1, 2]);

  const first = JSON.parse(rows[0].answer);
  assert.deepEqual(first.answer, { "a.cfg": sha(bodies["a.cfg"]), "b.cfg": sha(bodies["b.cfg"]) });
  for (const row of rows.slice(1)) {
    assert.equal(row.answer, undefined);
    assert.match(row.error, /protected input/);
  }
  const text = JSON.stringify(rows);
  assert.doesNotMatch(text, /dummyvalue|198432|c\.cfg/);
  assert.equal(rows[0].batchId?.length, 32);
});

test("metrics opt-out keeps answers identical and emits no batch id or catalog rows", async t => {
  const on = setup("n1nd-advice-snap-on-");
  const off = setup("n1nd-advice-snap-off-", { PATHOS_N1ND_METRICS: "0" });
  const output = t.mock.method(console, "log", () => {});

  assert.equal(await batch(on.cwd, on.env, requests), 0);
  const withMetrics = output.mock.calls.map(call => JSON.parse(call.arguments[0]));
  output.mock.resetCalls();
  assert.equal(await batch(off.cwd, off.env, requests), 0);
  const without = output.mock.calls.map(call => JSON.parse(call.arguments[0]));

  assert.deepEqual(without.map(r => r.index), [0, 1, 2]);
  assert.ok(without.every(r => r.batchId === undefined));
  const strip = rows => rows.map(r => JSON.parse(r.answer).answer);
  assert.deepEqual(strip(without), strip(withMetrics));
  assert.ok(withMetrics[0].batchId);
  assert.equal(netReport(off.env.PATHOS_MEMORY_HOME).projects.length, 0);
});
