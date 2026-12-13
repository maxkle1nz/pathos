import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pathos dispatch ")));
  const cwd = join(home, "work"); mkdirSync(cwd);
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATHOS_MEMORY_HOME: join(home, "memory"),
    CODEX_HOME: join(home, "codex"), CLAUDE_CONFIG_DIR: join(home, "claude"),
    PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0" };
  const write = (name, value) => writeFileSync(join(cwd, name), JSON.stringify(value));
  const batch = (name, request) => write(name, { schema: "pathos-jobs-v1", jobs: [{ id: "same", request }] });
  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, ...args],
    { cwd, env, windowsHide: true, encoding: "utf8", timeout: 30000 });
  const ok = (...args) => { const r = run(...args); assert.equal(r.status, 0, String(r.error || r.stderr)); return JSON.parse(r.stdout); };
  return { write, batch, run, ok };
}
const manifest = agents => ({ schema: "pathos-dispatch-v1", agents });

test("dispatch interleaves agents and preserves origin for acceptance", () => {
  const w = fixture();
  w.batch("a1.jobs.json", "Atualize ticket 410");
  w.batch("a2.jobs.json", "Atualize ticket 411");
  w.batch("b1.jobs.json", "Outra tarefa 512");
  w.write("dispatch.json", manifest([{ agent: "a", files: ["a1.jobs.json", "a2.jobs.json"] },
    { agent: "b", files: ["b1.jobs.json"] }]));
  const result = w.ok("n1nd", "dispatch", "dispatch.json");
  assert.equal(result.schema, "pathos-dispatch-v1");
  assert.deepEqual(result.batches.map(b => b.agent), ["a", "b", "a"]);
  const jobs = result.groups.flatMap(g => g.jobs);
  assert.deepEqual(jobs.map(j => j.agent), ["a", "b", "a"]);
  assert.equal(new Set(jobs.map(j => j.key)).size, 3);
  const target = jobs[1];
  assert.equal(target.id, "same"); assert.equal(target.batch, result.batches[1].batch);
  w.write("proof.json", { batch: target.batch, answers: { [target.id]: "Outra tarefa 512" } });
  assert.ok(w.ok("n1nd", "accept", "b1.jobs.json", "proof.json").learned.same);
});

test("dispatch omits local results and refuses malformed manifests and collisions", () => {
  const w = fixture();
  w.batch("a.jobs.json", "Atualize ticket 410");
  const route = w.ok("n1nd", "route", "a.jobs.json");
  w.write("proof.json", { batch: route.batch, answers: { same: "ticket 410" } });
  w.ok("n1nd", "accept", "a.jobs.json", "proof.json");
  w.batch("a.jobs.json", "Atualize ticket 411");
  w.write("dispatch.json", manifest([{ agent: "a", files: ["a.jobs.json"] }]));
  const result = w.ok("n1nd", "dispatch", "dispatch.json");
  assert.equal(result.batches[0].local.length, 1); assert.deepEqual(result.groups, []);
  const invalid = [
    { schema: "wrong", agents: [] },
    { ...manifest([{ agent: "a", files: ["a.jobs.json"] }]), extra: true },
    manifest([{ agent: "a", files: ["a.jobs.json"], extra: true }]),
    manifest([{ agent: "a", files: ["a.jobs.json"] }, { agent: "A", files: ["a.jobs.json"] }]),
    manifest([{ agent: "a", files: ["a.jobs.json", "./a.jobs.json"] }]),
    manifest([{ agent: "a", files: ["../outside.jobs.json"] }]),
    manifest([{ agent: "a", files: [] }]),
  ];
  for (const value of invalid) {
    w.write("dispatch.json", value);
    const r = w.run("n1nd", "dispatch", "dispatch.json");
    assert.notEqual(r.status, 0); assert.equal(r.stdout.trim(), "");
  }
});