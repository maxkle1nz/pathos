import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readAgyFastState, foldAgyLedger } from "../bin/panorama-agy.mjs";


function makeTempAgyEnv(convId, { stepStatus = 2, stepType = 132, transcriptAt = null, daemonPid = process.pid, ranModel = "gemini-4-hydrogen", title = "Teste AGY" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pathos-agy-test-"));
  const ledgerPath = join(root, "ledger.jsonl");
  const agyHome = join(root, "antigravity");
  const convDir = join(agyHome, "conversations");
  const daemonDir = join(agyHome, "daemon");
  const logsDir = join(agyHome, "brain", convId, ".system_generated", "logs");

  mkdirSync(convDir, { recursive: true });
  mkdirSync(daemonDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });

  if (daemonPid !== null) {
    writeFileSync(
      join(daemonDir, "hub_55555.json"),
      JSON.stringify({ pid: daemonPid, lsVersion: "2.38.0", csrfToken: "tok" }),
      "utf8"
    );
  }

  writeFileSync(
    ledgerPath,
    [
      JSON.stringify({
        ts: "2026-12-07T22:50:00Z",
        event: "dispatched",
        conversationId: convId,
        requested_model: ranModel,
        ran_model: null,
        title,
      }),
      JSON.stringify({
        ts: "2026-12-07T22:50:02Z",
        event: "verified",
        conversationId: convId,
        ran_model: ranModel,
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  const db = new DatabaseSync(join(convDir, `${convId}.db`));
  db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER);");
  db.prepare("INSERT INTO steps (idx, step_type, status) VALUES (?, ?, ?)").run(1, 15, 3);
  db.prepare("INSERT INTO steps (idx, step_type, status) VALUES (?, ?, ?)").run(2, stepType, stepStatus);
  db.close();

  if (transcriptAt) {
    const tp = join(logsDir, "transcript.jsonl");
    writeFileSync(
      tp,
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: transcriptAt }) + "\n",
      "utf8"
    );
    const pastSec = Math.floor(Date.parse(transcriptAt) / 1000);
    if (Number.isFinite(pastSec)) {
      utimesSync(tp, pastSec, pastSec);
    }
  }

  return { root, ledgerPath, agyHome };
}

test("readAgyFastState lê ledger, hub_*.json, SQLite e transcript sem spawnar CLI e rápido (< 2 s, folga para CI carregado)", () => {
  const convId = "90ab7d9b-f5c8-47c2-b641-d53e3cb895c3";
  const envDir = makeTempAgyEnv(convId, {
    stepStatus: 2,
    stepType: 132,
    transcriptAt: "2026-12-07T22:51:00Z",
    daemonPid: process.pid,
  });

  try {
    const t0 = performance.now();
    const fast = readAgyFastState({
      ledgerPath: envDir.ledgerPath,
      agyHome: envDir.agyHome,
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 2000, `readAgyFastState demorou ${elapsedMs.toFixed(1)} ms`);
    assert.equal(fast.status?.daemonUp, true);
    assert.equal(fast.chosen?.conversationId, convId);
    assert.equal(fast.chosen?.ran_model, "gemini-4-hydrogen");
    assert.equal(fast.chosen?.title, "Teste AGY");
    assert.equal(fast.show?.steps?.length, 2);
    assert.equal(fast.show?.steps?.at(-1)?.status, 2);
    assert.equal(fast.transcriptMeta?.at, "2026-12-07T22:51:00Z");
  } finally {
    rmSync(envDir.root, { recursive: true, force: true });
  }
});

test("readAgyFastState ignora entradas reconciliadas/deletadas no foldAgyLedger", () => {
  const folded = foldAgyLedger(
    [
      JSON.stringify({ ts: "2026-12-07T10:00:00Z", event: "dispatched", conversationId: "11111111-1111-4111-8111-111111111111", title: "Antiga" }),
      JSON.stringify({ ts: "2026-12-07T11:00:00Z", event: "reconciled", conversationId: "11111111-1111-4111-8111-111111111111" }),
      JSON.stringify({ ts: "2026-12-07T12:00:00Z", event: "dispatched", conversationId: "22222222-2222-4222-8222-222222222222", title: "Atual", ran_model: "gemini-4-neon" }),
    ].join("\n")
  );
  assert.equal(folded.length, 2);
  assert.equal(folded.find((e) => e.conversationId.startsWith("1111"))?.deleted, true);
  assert.equal(folded.find((e) => e.conversationId.startsWith("2222"))?.title, "Atual");
});
