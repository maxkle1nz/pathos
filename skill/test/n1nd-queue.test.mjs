import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { queueBatches } from "../bin/n1nd.mjs";

const cli = fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url));
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "pathos queue ")));
  const cwd = join(home, "work"); mkdirSync(cwd);
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATHOS_MEMORY_HOME: join(home, "memory"),
    CODEX_HOME: join(home, "codex"), CLAUDE_CONFIG_DIR: join(home, "claude"),
    PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0" };
  const write = (name, value) => writeFileSync(join(cwd, name), JSON.stringify(value));
  const batch = (name, jobs) => write(name, { schema: "pathos-jobs-v1", jobs });
  const run = (...args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", cli, ...args],
    { cwd, env, windowsHide: true, encoding: "utf8", timeout: 30000 });
  const ok = (...args) => { const r = run(...args); assert.equal(r.status, 0, String(r.error || r.stderr)); return JSON.parse(r.stdout); };
  return { cwd, env, batch, write, run, ok };
}
const job = (id, value) => ({ id, request: `Atualize ticket ${value}` });

test("queue maps repeated IDs, groups at eight, and preserves accept by original batch", () => {
  const w = fixture();
  w.batch("a.jobs.json", Array.from({ length: 8 }, (_, i) => job(`id${i}`, 410 + i)));
  w.batch("b.jobs.json", [job("id0", 500)]);
  const result = w.ok("n1nd", "queue", "a.jobs.json", "b.jobs.json");
  assert.equal(result.schema, "pathos-queue-v1");
  assert.deepEqual(result.groups.map(g => g.jobs.length), [8, 1]);
  assert.equal(new Set(result.groups.flatMap(g => g.jobs.map(j => j.key))).size, 9);
  for (const group of result.groups) {
    assert.ok(Buffer.byteLength(group.prompt, "utf8") <= 24000);
    assert.equal(JSON.parse(group.prompt.split("\n").at(-1)).length, group.jobs.length);
  }
  const mapping = result.groups[1].jobs[0];
  assert.equal(mapping.id, "id0"); assert.equal(mapping.batch, result.batches[1].batch);
  w.write("proof.json", { batch: mapping.batch, answers: { [mapping.id]: "ticket 500" } });
  assert.ok(w.ok("n1nd", "accept", "b.jobs.json", "proof.json").learned.id0);
  assert.deepEqual(queueBatches(["a.jobs.json", "b.jobs.json"], w.cwd, w.env), w.ok("n1nd", "queue", "a.jobs.json", "b.jobs.json"));
});

test("queue omits local proposals and refuses duplicate and invalid files without output", () => {
  const w = fixture();
  w.batch("a.jobs.json", [job("local", 410)]);
  let route = w.ok("n1nd", "route", "a.jobs.json");
  w.write("proof.json", { batch: route.batch, answers: { local: "ticket 410" } });
  w.ok("n1nd", "accept", "a.jobs.json", "proof.json");
  w.batch("a.jobs.json", [job("local", 411), { id: "pending", request: "Outra tarefa 991" }]);
  const q = w.ok("n1nd", "queue", "a.jobs.json");
  assert.equal(q.batches[0].local.length, 1); assert.equal(q.groups[0].jobs.length, 1);
  assert.doesNotMatch(q.groups[0].prompt, /411|local/);
  for (const args of [["a.jobs.json", "./a.jobs.json"], ["a.jobs.json", "missing.jobs.json"], []]) {
    const r = w.run("n1nd", "queue", ...args); assert.notEqual(r.status, 0); assert.equal(r.stdout.trim(), "");
  }
  assert.notEqual(w.run("n1nd", "queue", ...Array(33).fill("a.jobs.json")).status, 0);
});

test("queue counts UTF-8 bytes including header and rejects an oversized single job", () => {
  const w = fixture();
  w.batch("a.jobs.json", Array.from({ length: 8 }, (_, i) => ({ id: 'u' + i, request: "á".repeat(1900) })));
  const q = w.ok("n1nd", "queue", "a.jobs.json");
  assert.deepEqual(q.groups.map(g => g.jobs.length), [6, 2]);
  assert.ok(q.groups.every(g => Buffer.byteLength(g.prompt, "utf8") <= 24000));
  const fields = Object.fromEntries(Array.from({ length: 24 }, (_, i) => ["v" + i, "á".repeat(510)]));
  w.batch("a.jobs.json", [{ id: "a", request: "copy", fields }]);
  const r = w.run("n1nd", "queue", "a.jobs.json");
  assert.notEqual(r.status, 0); assert.equal(r.stdout.trim(), "");
  assert.match(r.stderr, /exceeds the prompt size limit/);
});
