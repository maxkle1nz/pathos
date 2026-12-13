import test from "node:test";
import assert from "node:assert/strict";
import { acceptanceCosts, acceptanceFromCheckpoint } from "../bin/mission-acceptance.mjs";

test("aceite exige prova atual, pass e arquivo intacto", () => {
  const checkpoint = { project: "p", mission: "m", stage: "s", status: "ready", revision: "c", build: "b", environment: "e",
    proofCoverage: { status: "no-baseline", hash: "a".repeat(64) },
    proof: { status: "present", result: "pass", revision: "r" } };
  const accepted = acceptanceFromCheckpoint(checkpoint);
  assert.equal(accepted.status, "passed");
  assert.ok(acceptanceFromCheckpoint(checkpoint, accepted));
  assert.equal(acceptanceFromCheckpoint({ ...checkpoint, proof: { ...checkpoint.proof, result: "fail" } }), null);
  assert.equal(acceptanceFromCheckpoint({ ...checkpoint, status: "conflict" }), null);
  assert.equal(acceptanceFromCheckpoint({ ...checkpoint, proof: { ...checkpoint.proof, status: "superseded" } }), null);
  assert.equal(acceptanceFromCheckpoint(checkpoint, { ...accepted, proofHash: "alterado" }), null);
  assert.equal(acceptanceFromCheckpoint(checkpoint, { ...accepted, checkpointRevision: "reaberto" }), null);
  assert.equal(acceptanceFromCheckpoint({ ...checkpoint, proofCoverage: { status: "changed", hash: "a".repeat(64) } }), null);
  assert.equal(acceptanceFromCheckpoint({ ...checkpoint, proofCoverage: { status: "verified", hash: "bad" } }), null);
  assert.equal(acceptanceFromCheckpoint(checkpoint, { ...accepted, project: "outro" }), null);
});

test("custo até aceite inclui cadeia de retrabalho e exclui legado ou medição incompleta", () => {
  const passed = { status: "passed", proofCurrent: true };
  const history = [
    { id: "a", task: "code", risk: "high", usage: { costUsd: 2, costStatus: "complete" }, verification: passed },
    { id: "b", task: "code", risk: "high", reworkOf: "a", usage: { costUsd: 3, costStatus: "complete" }, verification: passed },
    { id: "c", task: "code", risk: "high", reworkOf: "missing", usage: { costUsd: 1, costStatus: "complete" }, verification: passed },
    { id: "d", task: "code", risk: "high", usage: { costUsd: 1 }, finalState: "DONE" },
    { id: "e", task: "code", risk: "high", usage: { costUsd: 1 }, verification: { status: "passed", proofCurrent: false } },
  ];
  assert.deepEqual(acceptanceCosts(history, "code", "high"), [5]);
  assert.deepEqual(acceptanceCosts(history, "code", "low"), []);
  assert.deepEqual(acceptanceCosts([...history, { ...history[1], id: "fork" }], "code", "high"), []);
  assert.deepEqual(acceptanceCosts([...history, history[1]], "code", "high"), []);
  assert.deepEqual(acceptanceCosts([...history, history[0]], "code", "high"), []);
  assert.deepEqual(acceptanceCosts(history.map((r) => r.id === "a" ? { ...r, usage: { costUsd: 2, costStatus: "partial" } } : r), "code", "high"), []);
});
