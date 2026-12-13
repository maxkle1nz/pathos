import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));

test("CLI vincula prova ao arquivo arquivado e planeja pelo custo aceito", () => {
  // Keep the test's isolated files for inspection; no recursive cleanup or junction traversal.
  const root = mkdtempSync(join(tmpdir(), "pathos-acceptance-"));
  const cwd = join(root, "project"), home = join(root, "claude");
  mkdirSync(cwd); mkdirSync(home);
  const env = { ...process.env, HOME: root, USERPROFILE: root, LOCALAPPDATA: root,
    PATHOS_MEMORY_HOME: join(root, "memory"), PATHOS_POOL_CONFIG: join(root, "pool.json"),
    PATHOS_POOL_STATE: join(root, "pool-state.json"), CLAUDE_CONFIG_DIR: home,
    CODEX_HOME: join(root, "codex"), PATHOS_AGY_SCRIPT: join(root, "absent-agy.py") };
  const run = (args, input) => spawnSync(process.execPath, [cli, ...args], {
    cwd, env, input: input === undefined ? undefined : JSON.stringify(input), encoding: "utf8", windowsHide: true,
  });
  const json = (args, input) => {
    const r = run([...args, "--json"], input);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    return JSON.parse(r.stdout);
  };
  json(["memory", "init", "acceptance-fixture"]);
  writeFileSync(join(cwd, "proof.log"), "passing evidence");
  const proof = json(["memory", "record", "--file", "-"], {
    id: "smoke", kind: "test", state: "pass", scope: "delivery/fixture", origin: "cli",
    title: "Smoke", environment: "offline", build: "abc1234", detail: "observed pass",
    evidence: { label: "log", path: "proof.log" },
  });
  json(["memory", "checkpoint", "--file", "-"], {
    id: "stage", scope: "delivery/fixture", origin: "cli", title: "Checkpoint", next: "review",
    run: "fixture", ifUnavailable: "repeat", build: "abc1234", environment: "offline", proof: proof.revision,
  });
  writeFileSync(join(home, ".credentials.json"), "");
  writeFileSync(env.PATHOS_POOL_CONFIG, JSON.stringify({ codex: [], claude: [{ name: "a", home,
    models: ["claude-opus-5-5", "claude-fable-5-2"] }] }));
  const archive = join(env.PATHOS_MEMORY_HOME, "missions", "archive");
  mkdirSync(archive, { recursive: true });
  for (const [id, model, costUsd] of [["expensive", "claude-opus-5-5", 9], ["cheap", "claude-fable-5-2", 2]]) {
    writeFileSync(join(archive, id + ".json"), JSON.stringify({ id, registrationId: id, workspace: cwd,
      endCommit: "abc1234", task: "code", risk: "high", quotaEnd: { client: "claude", account: "a" },
      usage: { model, models: [model], totalTokens: 1000, costUsd, costStatus: "complete" }, finalState: "DONE" }));
    json(["mission", "verify", id, "--project", "acceptance-fixture", "--mission", "delivery/fixture", "--stage", "stage"]);
  }
  const plan = json(["mission", "plan", "fixture", "--task", "code", "--risk", "high"]);
  const rows = plan.options.filter((row) => row.client === "claude" && row.account === "a");
  assert.equal(rows[0].model, "claude-fable-5-2");
  assert.equal(rows.find((row) => row.model === "claude-fable-5-2").costUntilAcceptance.usd, 2);
  assert.equal(rows.find((row) => row.model === "claude-opus-5-5").costUntilAcceptance.usd, 9);
  writeFileSync(join(cwd, "proof.log"), "changed evidence");
  const changed = json(["mission", "plan", "fixture", "--task", "code", "--risk", "high"]);
  assert.equal(changed.options.find((row) => row.model === "claude-fable-5-2").costUntilAcceptance.usd, null);
});
