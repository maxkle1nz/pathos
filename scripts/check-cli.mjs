import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const cli = join(root, "bin/pathos.mjs");
mkdirSync(join(root, ".pathos"), { recursive: true });
const temp = mkdtempSync(join(root, ".pathos/test-"));

function run(args) {
  return execFileSync("node", [cli, ...args], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const status = JSON.parse(run(["status", "--json"]));
if (status.schema !== "pathos-session-status-v0") throw new Error("status schema mismatch");
if (!status.project) throw new Error("status missing project");

const handoffPath = join(temp, "PATHOS.md");
const handoff = JSON.parse(run(["handoff", "--write", handoffPath, "--json"]));
if (handoff.schema !== "pathos-handoff-write-v0") throw new Error("handoff schema mismatch");
if (!existsSync(handoffPath)) throw new Error("handoff file was not written");
if (!readFileSync(handoffPath, "utf8").includes("PATHOS Handoff")) throw new Error("handoff missing title");

let refusedOutsideWrite = false;
try {
  run(["handoff", "--write", "../pathos-outside.md", "--json"]);
} catch {
  refusedOutsideWrite = true;
}
if (!refusedOutsideWrite) throw new Error("handoff must refuse writes outside repo");

const scan = JSON.parse(run(["custodian", "scan", "--dry-run", "--json"]));
if (scan.schema !== "pathos-custodian-scan-v0") throw new Error("scan schema mismatch");
if (scan.dry_run !== true) throw new Error("scan must be dry-run");

const backupDir = join(temp, "backup");
const backup = JSON.parse(run(["custodian", "backup", "--out", backupDir, "--json"]));
if (backup.schema !== "pathos-custodian-backup-v0") throw new Error("backup schema mismatch");
if (!existsSync(join(backupDir, "manifest.json"))) throw new Error("backup manifest missing");

const memoryEnv = { ...process.env, PATHOS_MEMORY_HOME: join(temp, "memory") };
function memory(args, input) {
  return spawnSync(process.execPath, [cli, "memory", ...args], {
    cwd: root, env: memoryEnv, encoding: "utf8", input: JSON.stringify(input),
  });
}
assert.equal(memory(["init", "cli-fixture"]).status, 0);
const testResult = {
  id: "smoke", kind: "test", state: "pass", scope: "cli/check", origin: "cli", title: "Smoke",
  environment: "offline", build: "abc1234", detail: "Smoke passed", evidence: { label: "smoke" },
};
const missing = memory(["record", "--file", "-"], [
  testResult, {}, { kind: "test", state: "pass", evidence: { path: "proof.log" } },
  { kind: "test", state: "pending" },
]);
assert.equal(missing.status, 1);
assert.match(missing.stderr, /Event 2: id, kind, state, origin, title\./);
assert.match(missing.stderr, /Event 3: id, origin, title, scope, environment, build, detail, evidence\.label\./);
assert.match(missing.stderr, /Event 4: id, origin, title, scope, environment\./);
assert.deepEqual(JSON.parse(memory(["show", "smoke"]).stdout), []);
const recorded = memory(["record", "--file", "-"], testResult);
assert.equal(recorded.status, 0, recorded.stderr);
const checkpoint = {
  id: "checkpoint", scope: testResult.scope, origin: "cli", title: "Smoke checkpoint",
  next: "Read the evidence", run: "fixture", ifUnavailable: "Rerun the check",
  build: testResult.build, environment: testResult.environment,
};
const badProof = memory(["checkpoint", "--file", "-"], { ...checkpoint, proof: "proof.log" });
assert.equal(badProof.status, 1);
assert.match(badProof.stderr, /field 'proof': expected the revision UUID/);
assert.match(badProof.stderr, /Try: pathos memory record --file .*evidence\.label, evidence\.path and ifUnavailable/);
const checkpointResult = memory(["checkpoint", "--file", "-"], { ...checkpoint, proof: JSON.parse(recorded.stdout).revision });
assert.equal(checkpointResult.status, 0, checkpointResult.stderr);

rmSync(temp, { recursive: true, force: true });
console.log("PATHOS CLI ok (including memory record and checkpoint diagnostics)");
execFileSync(process.execPath, ["--test", "skill/test/session-close.test.mjs"], { cwd: root, stdio: "inherit" });
