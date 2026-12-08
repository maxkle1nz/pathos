import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runMemory } from "../bin/memory.mjs";
import { buildModel } from "../bin/panorama-model.mjs";

const MISSION = "pathos/proven";

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-proven-"));
  const cwd = join(base, "project");
  mkdirSync(cwd);
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = join(base, "memory");
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
    rmSync(base, { recursive: true, force: true });
  });
  const mem = (command, rest = {}) => runMemory({ _: ["memory", ...command], ...rest }, cwd);
  const stdin = (value) => {
    const file = join(base, "in-" + Math.random().toString(36).slice(2) + ".json");
    writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const evidence = join(cwd, "prova.txt");
  writeFileSync(evidence, "ok\n");
  const suite = () => mem(["record"], { file: stdin({ id: "suite", kind: "test", state: "pass", scope: MISSION,
    environment: "local", build: "b1", origin: "claude", title: "Suite", detail: "verde",
    evidence: { label: "saída", path: evidence } }) });
  const checkpoint = (rest = {}) => mem(["checkpoint"], { file: stdin({
    id: "impl", scope: MISSION, run: "r1", origin: "claude", title: "Handoff impl", build: "b1", environment: "local",
    detail: "Estado da etapa", next: "Rodar a suíte", ...rest,
  }) });
  // Same path the live panel takes: memory status + memory show per record.
  const proofOf = (id = "impl") => {
    const status = mem(["status"]);
    const showsById = {};
    for (const rec of status.records) showsById[rec.id] = mem(["show", rec.id]);
    return buildModel({ status, showsById }).changes.find((c) => c.id === id)?.proofStatus;
  };
  const model = () => {
    const status = mem(["status"]);
    const showsById = {};
    for (const rec of status.records) showsById[rec.id] = mem(["show", rec.id]);
    return buildModel({ status, showsById });
  };
  mem(["init", "proven-test"]);
  return { mem, stdin, suite, checkpoint, proofOf, model };
}

test("closed checkpoint with a valid pass proof shows as proven", (t) => {
  const box = sandbox(t);
  const proof = box.suite();
  box.checkpoint({ proof: proof.revision, ifUnavailable: "Rodar a suíte de novo", stageClosed: true });
  assert.equal(box.proofOf(), "pass");
});

test("closed checkpoint without proof is neutral", (t) => {
  const box = sandbox(t);
  box.checkpoint({ stageClosed: true });
  assert.equal(box.proofOf(), "neutral");
});

test("open checkpoint with a valid proof stays open", (t) => {
  const box = sandbox(t);
  const proof = box.suite();
  box.checkpoint({ proof: proof.revision, ifUnavailable: "Rodar a suíte de novo" });
  assert.equal(box.proofOf(), "open");
});

test("a new revision after closing reopens the stage", (t) => {
  const box = sandbox(t);
  const proof = box.suite();
  const closed = box.checkpoint({ proof: proof.revision, ifUnavailable: "Rodar a suíte de novo", stageClosed: true });
  assert.equal(box.proofOf(), "pass");
  box.checkpoint({ parents: [closed.revision], proof: proof.revision, ifUnavailable: "Rodar a suíte de novo",
    next: "Reabrir a etapa" });
  assert.equal(box.proofOf(), "open");
});

// Demo format: the same id also lives as a closed pending in another scope, and the
// mission stage list (trilho, mandala) must agree with "O que mudou".
test("closed proven checkpoint is closed in the mission stages, beside a same-id record elsewhere", (t) => {
  const box = sandbox(t);
  const pending = box.mem(["record"], { file: box.stdin({ id: "impl", kind: "pending", state: "open", scope: "falado",
    origin: "claude", title: "Spoken pending", detail: "" }) });
  box.mem(["record"], { file: box.stdin({ id: "impl", kind: "pending", state: "closed", scope: "falado",
    origin: "claude", title: "Spoken pending", detail: "done", parents: [pending.revision] }) });
  const proof = box.suite();
  box.checkpoint({ proof: proof.revision, ifUnavailable: "Rodar a suíte de novo", stageClosed: true });
  const model = box.model();
  const impl = model.changes.filter((c) => c.id === "impl");
  assert.deepEqual(impl.map((c) => [c.scope, c.proofStatus]).sort(), [["falado", "neutral"], [MISSION, "pass"]]);
  assert.equal(model.mission.id, MISSION);
  const ring = model.mission.stages.find((s) => s.id === "impl");
  assert.equal(ring.closed, true);
  assert.equal(ring.proofPass, true);
});
