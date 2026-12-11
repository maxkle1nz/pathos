import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { archiveMission, startMission } from "../bin/mission.mjs";
import { missionPrediction } from "../bin/mission-plan.mjs";

function box(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-mission-ledger-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

function missionSandbox(t) {
  const base = box(t);
  const ws = join(base, "repo");
  mkdirSync(ws, { recursive: true });
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(base, "memory"), PATHOS_POOL_CONFIG: join(base, "none.json") };
  execFileSync("git", ["init", "-q"], { cwd: ws, env });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: ws, env });
  return { base, ws, env };
}

test("mission file carries task, risk, reworkOf and an unverified verification", async (t) => {
  const { base, ws, env } = missionSandbox(t);
  const record = startMission({
    id: "fix-2", workspace: ws, agent: `codex:${process.pid}`, report: join(base, "R.md"),
    task: "code", risk: "med", reworkOf: "fix-1",
  }, { env });
  assert.equal(record.task, "code");
  assert.equal(record.risk, "med");
  assert.equal(record.reworkOf, "fix-1");
  assert.deepEqual(record.verification, { status: "unverified", checkExit: null, proofRevision: null, ownerVerdict: null });
  assert.throws(() => startMission({ id: "bad", workspace: ws, agent: `codex:${process.pid}`, report: "R.md", risk: "huge" }, { env }), /low, med ou high/);

  // A pool exit (exitCode 0) archives the mission as finished, never as approved.
  const { mission, archivePath } = await archiveMission("fix-2", { env, exitCode: 0, stderr: null });
  assert.equal(mission.finalState, "DONE");
  assert.equal(mission.verification.status, "unverified");
  const stored = JSON.parse(readFileSync(archivePath, "utf8"));
  assert.equal(stored.task, "code");
  assert.equal(stored.risk, "med");
  assert.equal(stored.reworkOf, "fix-1");
  assert.equal(stored.verification.status, "unverified");
});

test("missionPrediction keeps the plan task", (t) => {
  const { base } = missionSandbox(t);
  const home = join(base, "memory");
  const id = "11111111-2222-4333-8444-555555555555";
  mkdirSync(join(home, "missions", "plans"), { recursive: true });
  writeFileSync(join(home, "missions", "plans", `${id}.json`), JSON.stringify({
    schema: "pathos-mission-plan-v1", id, task: "review",
    options: [{ client: "codex", account: "a", model: "gpt-6.2-sol", estimate: {}, quota: {} }],
  }));
  assert.equal(missionPrediction(home, id, "codex", "a", "gpt-6.2-sol").task, "review");
});
