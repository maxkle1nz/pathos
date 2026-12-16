import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { allMetrics, readMetrics, recordMetric } from "../bin/n1nd-metrics.mjs";

function direct(dir, id, extra = {}, client = "codex", origin = "work") {
  assert.ok(recordMetric(dir, "advice", {
    query: id.repeat(32), channel: "manual", status: "direct", elapsed: 1,
    detected: false, suggested: false, reason: "inspection", ...extra,
  }, { PATHOS_N1ND_CLIENT: client, PATHOS_N1ND_ORIGIN: origin }));
}

test("work totals separate direct items by channel without changing local groups", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-direct-"));
  const dir = join(root, "a".repeat(64));
  direct(dir, "1");
  for (const index of [0, 1]) {
    const adviceBatch = { id: "a".repeat(32), index, size: 2 };
    direct(dir, String(2 + index), { channel: "manual", adviceBatch });
    direct(dir, String(4 + index), {
      channel: "prompt", adviceBatch: { ...adviceBatch, id: "b".repeat(32) },
    }, "claude");
  }
  direct(dir, "6", { channel: "prompt", reason: "analysis" }, "claude");
  const local = readMetrics(dir).directReasons;
  assert.equal(local.length, 3);
  assert.equal(local.find(row => row.channel === "manual").n, 3);
  assert.ok(local.every(row => ["manual", "prompt"].includes(row.channel)));
  direct(join(root, "b".repeat(64)), "1"); // No advice_batches in this catalog.
  direct(join(root, "c".repeat(64)), "1", {}, "codex", "lab");
  direct(join(root, "d".repeat(64)), "1", {}, "codex", "proof");
  direct(join(root, "e".repeat(64)), "1");
  const total = allMetrics(root, new Set(["e".repeat(64)]));
  assert.equal(total.excludedNonWork, 3);
  assert.equal(total.unavailable, 0);
  assert.deepEqual(total.directReasons, [
    { client: "claude", channel: "prompt", reason: "analysis", n: 1 },
    { client: "claude", channel: "promptBatch", reason: "inspection", n: 2 },
    { client: "codex", channel: "batch", reason: "inspection", n: 2 },
    { client: "codex", channel: "manual", reason: "inspection", n: 2 },
  ]);
});

test("work totals ignore unknown labels and stale reasons in existing databases", () => {
  const root = mkdtempSync(join(tmpdir(), "n1nd-direct-labels-"));
  const dir = join(root, "a".repeat(64));
  for (const id of ["1", "2", "3", "4", "5"]) direct(dir, id, {}, "hermes");
  const db = new DatabaseSync(join(dir, "metrics.sqlite"));
  try {
    db.prepare("UPDATE direct_reasons SET reason=? WHERE id=?").run("invalid' OR 1=1 --", "1".repeat(32));
    db.prepare("UPDATE consultations SET client='unknown' WHERE id=?").run("2".repeat(32));
    db.prepare("UPDATE consultations SET channel='invalid' WHERE id=?").run("3".repeat(32));
    db.prepare("UPDATE consultations SET state='completed' WHERE id=?").run("4".repeat(32));
  } finally {
    db.close();
  }
  const total = allMetrics(root);
  assert.equal(total.unavailable, 0);
  assert.deepEqual(total.directReasons, [
    { client: "hermes", channel: "manual", reason: "inspection", n: 1 },
  ]);
});
