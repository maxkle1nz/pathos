import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allMetrics, readMetrics, recordMetric } from "../bin/n1nd-metrics.mjs";

function advice(dir, id, extra = {}, client = "codex", origin = "work") {
  assert.ok(recordMetric(dir, "advice", {
    query: id.repeat(32), channel: "manual", status: "completed", elapsed: 1,
    detected: true, suggested: false, localOperation: "janitor-status/v1",
    cwd: "PRIVATE_PATH", ...extra,
  }, { PATHOS_N1ND_CLIENT: client, PATHOS_N1ND_ORIGIN: origin }));
}

test("janitorUsage counts completed queries once per client and channel across work catalogs", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-janitor-"));
  const dir = join(root, "a".repeat(64));
  advice(dir, "1");
  advice(dir, "1");
  advice(dir, "2", { status: "partial" });
  advice(dir, "3", { localOperation: "lines/v1" });
  advice(dir, "4", { channel: "prompt" }, "claude");
  const adviceBatch = { id: "f".repeat(32), index: 0, size: 2 };
  advice(dir, "5", { channel: "prompt", adviceBatch }, "claude");
  advice(dir, "6", { channel: "prompt", adviceBatch: { ...adviceBatch, index: 1 } }, "claude");
  const rows = [
    { client: "claude", channel: "prompt", n: 1 },
    { client: "claude", channel: "promptBatch", n: 2 },
    { client: "codex", channel: "manual", n: 1 },
  ];
  const local = readMetrics(dir);
  assert.deepEqual(local.janitorUsage, rows);
  assert.equal(local.localByOperation.find(r => r.operation === "janitor-status/v1").n, 4);
  assert.ok(!JSON.stringify(local).includes("PRIVATE_PATH"));
  advice(join(root, "b".repeat(64)), "1");
  advice(join(root, "c".repeat(64)), "1", {}, "codex", "lab");
  advice(join(root, "d".repeat(64)), "1", {}, "codex", "proof");
  advice(join(root, "e".repeat(64)), "1");
  const total = allMetrics(root, new Set(["e".repeat(64)]));
  assert.equal(total.excludedNonWork, 3);
  assert.equal(total.unavailable, 0);
  assert.deepEqual(total.janitorUsage, [rows[0], rows[1], { ...rows[2], n: 2 }]);
});

test("older catalogs without local_answers or advice_batches remain readable", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-legacy-"));
  const dir = join(root, "a".repeat(64));
  assert.deepEqual(readMetrics(dir).janitorUsage, []);
  advice(dir, "1", { status: "direct" });
  assert.deepEqual(readMetrics(dir).janitorUsage, []);
  assert.deepEqual(allMetrics(root).janitorUsage, []);
  assert.equal(allMetrics(root).unavailable, 0);
  advice(dir, "2");
  assert.deepEqual(readMetrics(dir).janitorUsage, [{ client: "codex", channel: "manual", n: 1 }]);
});
