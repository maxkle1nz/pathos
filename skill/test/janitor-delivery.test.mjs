import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

test("mission done refreshes only successful deliveries from the recorded workspace", () => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "janitor-delivery-"));
  const workspace = join(home, "workspace");
  const coordinator = join(home, "coordinator");
  mkdirSync(coordinator);
  mkdirSync(join(workspace, ".pathos"), { recursive: true });
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, LOCALAPPDATA: home, APPDATA: home,
    TMP: home, TEMP: home, TMPDIR: home, CODEX_HOME: join(home, ".codex"),
    PATHOS_HOME: join(home, "private"), PATHOS_MEMORY_HOME: join(home, "memory"),
    PATHOS_JANITOR_HOME: join(home, "janitor"), PATHOS_N1ND_ORIGIN: "lab",
    PATHOS_HEADLIGHT_SWEEP: "0", PATHOS_USAGE_LINE: "0", GIT_CONFIG_NOSYSTEM: "1",
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot;
  const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
  function run(cwd, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
      cwd, env, windowsHide: true, encoding: "utf8", timeout: 20_000, input: "",
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || result.error?.message);
    return { ...JSON.parse(result.stdout), stderr: result.stderr };
  }
  const source = join(workspace, "usage.txt");
  const readme = join(workspace, "README.md");
  const doc = text => ["Manual", "<!-- janitor:usage -->", text, "<!-- /janitor:usage -->", ""].join("\n");
  writeFileSync(join(workspace, ".pathos", "janitor.json"), JSON.stringify({
    version: 1, blocks: [{ target: "README.md", id: "usage", source: "usage.txt", kind: "copy" }],
  }));
  writeFileSync(readme, doc("old"));
  writeFileSync(source, "initial\n");
  run(workspace, "janitor", "enable");
  assert.equal(readFileSync(readme, "utf8"), doc("initial"));

  function archive(id, state) {
    const log = join(workspace, id + ".log");
    const report = join(workspace, id + ".md");
    run(coordinator, "mission", "start", "--id", id, "--workspace", workspace,
      "--agent", "codex:" + log, "--report", report);
    writeFileSync(source, id + "\n");
    if (state === "DONE") writeFileSync(report, "Delivered\n");
    if (state === "DEAD") {
      writeFileSync(log, "error: usage_limit_reached\n");
      const idle = new Date(Date.now() - 300_000);
      utimesSync(log, idle, idle);
    }
    const result = run(coordinator, "mission", "done", id, ...(state === "RUNNING" ? ["--force"] : []));
    assert.equal(result.archived, true);
    const archived = JSON.parse(readFileSync(result.archivePath, "utf8"));
    assert.equal(archived.finalState, state);
    assert.equal(Boolean(archived.forcedWhileAlive), state === "RUNNING");
    assert.equal(archived.verification.status, "unverified");
    return result;
  }

  archive("failed", "DEAD");
  assert.equal(readFileSync(readme, "utf8"), doc("initial"));
  archive("forced", "RUNNING");
  assert.equal(readFileSync(readme, "utf8"), doc("initial"));
  const receipts = () => run(workspace, "janitor", "status").hooks;
  assert.deepEqual(receipts(), []);
  archive("delivered", "DONE");
  assert.equal(readFileSync(readme, "utf8"), doc("delivered"));
  const delivered = receipts();
  assert.deepEqual(delivered.map(r => [r.client, r.event, r.changed, r.lab]),
    [["pathos", "MissionDone", 1, true]]);
  writeFileSync(readme, doc("manual edit"));
  const conflict = archive("conflict", "DONE");
  assert.match(conflict.stderr, /JANITOR delivery review incomplete/);
  assert.equal(readFileSync(readme, "utf8"), doc("manual edit"));
  assert.deepEqual(receipts(), delivered);
});
