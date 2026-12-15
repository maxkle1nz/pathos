import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allMetrics, readMetrics, recordMetric } from "../bin/n1nd-metrics.mjs";

test("inventory reports match, empty and mismatch counts by command and client", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-inventory-"));
  const first = join(root, "a".repeat(64));
  const second = join(root, "b".repeat(64));
  const legacy = join(root, "c".repeat(64));
  const excluded = join(root, "d".repeat(64));
  const privateData = "private raw inventory path hash and request";
  const record = (dir, client, action, outcome) => recordMetric(dir, "inventory", {
    action, outcome, request: privateData, hash: privateData, path: privateData,
  }, { PATHOS_N1ND_CLIENT: client });

  assert.ok(record(first, "codex", "preflight", "matched"));
  assert.ok(record(first, "claude", "find", "empty"));
  assert.ok(record(first, "hermes", "verify", "matched"));
  assert.ok(record(first, "hermes", "verify", "matched"));
  assert.ok(record(first, "hermes", "verify", "mismatch"));
  assert.ok(record(second, "hermes", "verify", "matched"));
  assert.ok(record(excluded, "hermes", "verify", "matched"));
  assert.ok(recordMetric(legacy, "compare", {}));
  assert.equal(record(first, "codex", privateData, "empty"), false);
  assert.equal(record(first, "codex", "find", privateData), false);

  const local = readMetrics(first);
  assert.deepEqual(local.inventory, {
    preflight: { matched: 1, empty: 0, mismatch: 0 },
    find: { matched: 0, empty: 1, mismatch: 0 },
    verify: { matched: 2, empty: 0, mismatch: 1 },
  });
  assert.deepEqual(local.inventoryByClient, [
    { client: "claude", action: "find", outcome: "empty", n: 1 },
    { client: "codex", action: "preflight", outcome: "matched", n: 1 },
    { client: "hermes", action: "verify", outcome: "matched", n: 2 },
    { client: "hermes", action: "verify", outcome: "mismatch", n: 1 },
  ]);
  const global = allMetrics(root, new Set(["d".repeat(64)]));
  assert.equal(global.catalogs, 3);
  assert.equal(global.excludedNonWork, 1);
  assert.equal(global.comparisons, 1);
  assert.deepEqual(global.inventory, { ...local.inventory, verify: { matched: 3, empty: 0, mismatch: 1 } });
  assert.deepEqual(global.inventoryByClient, local.inventoryByClient.map(row =>
    row.action === "verify" && row.outcome === "matched" ? { ...row, n: 3 } : row));
  assert.deepEqual(readMetrics(legacy).inventoryByClient, []);
  assert.equal(readFileSync(join(first, "metrics.sqlite")).includes(privateData), false);
});

test("lab, proof and disabled inventory events do not create a metrics catalog", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-inventory-origin-"));
  const dir = join(root, "a".repeat(64));
  const result = { action: "verify", outcome: "matched" };
  for (const env of [{ PATHOS_N1ND_ORIGIN: "lab" }, { PATHOS_N1ND_ORIGIN: "proof" }, { PATHOS_N1ND_METRICS: "0" }]) {
    assert.equal(recordMetric(dir, "inventory", result, env), false);
  }
  assert.equal(existsSync(dir), false);
  assert.deepEqual(readMetrics(dir).inventoryByClient, []);
  assert.deepEqual(allMetrics(root).inventoryByClient, []);
});

test("completed symbol locations count as local answers and link evidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "n1nd-symbol-metrics-"));
  assert.ok(recordMetric(dir, "advice", {
    channel: "manual", detected: true, suggested: false, status: "completed", elapsed: 0,
    query: "a".repeat(32), answerKey: "b".repeat(64), localOperation: "symbol-location/v1",
  }, { PATHOS_N1ND_CLIENT: "codex" }));
  const report = readMetrics(dir);
  assert.equal(report.completedLocal, 1);
  assert.equal(report.catalogReceipts, 1);
  assert.equal(report.answerEvidence.linked, 1);
  assert.deepEqual(report.localByOperation.map(row => ({ ...row })), [{ operation: "symbol-location/v1", n: 1 }]);
});
