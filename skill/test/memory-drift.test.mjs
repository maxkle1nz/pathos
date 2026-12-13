import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const base = mkdtempSync(join(tmpdir(), "pathos-drift-"));
const env = {
  ...process.env, HOME: base, USERPROFILE: base, LOCALAPPDATA: join(base, "appdata"),
  PATHOS_MEMORY_HOME: join(base, "memory"), CODEX_HOME: join(base, "codex"),
  CLAUDE_CONFIG_DIR: join(base, "claude"),
};
const a = "drift-alpha";
const b = "drift-beta";

function memory(project, args, input, expected = 0) {
  const result = spawnSync(process.execPath, [cli, "memory", ...args], {
    windowsHide: true, cwd: join(base, project), env, encoding: "utf8", input: JSON.stringify(input),
  });
  assert.ifError(result.error);
  assert.equal(result.status, expected, [project, ...args, result.stderr, result.stdout].join(" "));
  return JSON.parse(result.stdout);
}

function drift(project, { pin = false, expected = 0, from = project } = {}) {
  const args = ["drift", "--json", ...(pin ? ["--pin"] : [])];
  if (from !== project) args.push("--project", project);
  const report = memory(from, args, undefined, expected);
  assert.equal(report.schema, "pathos-memory-drift-v1");
  assert.equal(report.project, project);
  assert.equal(typeof report.pinned, "boolean");
  assert.ok(Number.isInteger(report.tracked) && report.tracked >= 0);
  assert.ok(Array.isArray(report.issues) && Array.isArray(report.review));
  assert.equal(report.issues.length > 0, expected === 1);
  assert.doesNotMatch(JSON.stringify(report), /private-fixture/);
  for (const row of [...report.issues, ...report.review]) {
    assert.ok(typeof row.kind === "string" && row.kind && typeof row.id === "string" && row.id);
  }
  return report;
}

function contains(rows, id) {
  assert.ok(rows.some(row => row.id === id), JSON.stringify({ id, rows }));
}

try {
  let previous, checkpoint;
  for (const project of [a, b]) {
    const cwd = join(base, project);
    mkdirSync(cwd);
    memory(project, ["init", project]);
    memory(project, ["decide", "Keep private-fixture local", "--id", "local-rule",
      "--check", 'node -e "require(\'node:fs\').writeFileSync(\'ran-check\',\'1\')"', "--check-cwd", cwd]);
    writeFileSync(join(cwd, "proof.log"), "private-fixture " + project);
    const proof = memory(project, ["record", "--file", "-"], {
      id: "smoke", kind: "test", state: "pass", scope: "cli/drift", origin: "cli",
      title: "Smoke", environment: "offline", build: "abc1234", detail: "private-fixture",
      evidence: { label: "Smoke log", path: "proof.log" },
    });
    const stage = memory(project, ["checkpoint", "--file", "-"], {
      id: "stage", scope: "cli/drift", origin: "cli", title: "Smoke checkpoint",
      next: "Read log", run: "fixture", ifUnavailable: "Repeat smoke",
      build: "abc1234", environment: "offline", proof: proof.revision,
    });
    if (project === b) {
      previous = proof.revision;
      checkpoint = stage.revision;
    }
    const stageResume = () => memory(project, ["resume", "--mission", "cli/drift", "--stage", "stage"]);
    assert.equal(stageResume().proofCoverage.status, "no-baseline");
    assert.match(stageResume().proofCoverage.hash, /^[a-f0-9]{64}$/);
    assert.equal(drift(project).pinned, false);
    const pinned = drift(project, { pin: true });
    assert.equal(pinned.pinned, true);
    assert.deepEqual(pinned.skipped, []);
    assert.equal(drift(project).pinned, true);
    assert.deepEqual(drift(project).review, []);
    assert.equal(stageResume().proofCoverage.status, "verified");
  }

  const both = memory(a, ["drift", "--all", "--json"]);
  assert.deepEqual(both.reports.map(r => r.project), [a, b]);
  const invalid = spawnSync(process.execPath, [cli, "memory", "drift", "--all", "--pin"], { windowsHide: true, env, cwd: join(base, a) });
  assert.equal(invalid.status, 2);
  const log = join(base, a, "proof.log");
  writeFileSync(log, Buffer.alloc(8 * 1024 * 1024 + 1));
  const skipped = drift(a, { expected: 1, pin: true });
  contains(skipped.skipped, "smoke");
  contains(skipped.issues, "smoke");
  writeFileSync(log, "private-fixture drift-omega");
  assert.equal(memory(a, ["resume", "--mission", "cli/drift", "--stage", "stage"]).proofCoverage.status, "changed");
  contains(drift(a, { expected: 1 }).issues, "smoke");
  contains(drift(a, { expected: 1, from: b }).issues, "smoke");
  assert.deepEqual(drift(b).review, []);
  writeFileSync(log, "private-fixture " + a);
  assert.deepEqual(drift(a).review, []);

  memory(a, ["decide", "New private-fixture rule", "--id", "new-rule"]);
  memory(a, ["promise", "Review private-fixture", "--id", "review-log"]);
  const pending = drift(a);
  contains(pending.review, "new-rule");
  contains(pending.review, "review-log");
  assert.deepEqual(drift(b, { from: a }).review, []);

  renameSync(log, log + ".away");
  assert.equal(memory(a, ["resume", "--mission", "cli/drift", "--stage", "stage"]).proofCoverage.status, "missing");
  contains(drift(a, { expected: 1 }).issues, "smoke");
  renameSync(log + ".away", log);
  memory(a, ["decide", "Changed private-fixture rule", "--supersedes", "local-rule"]);
  contains(drift(a, { expected: 1 }).issues, "local-rule");
  assert.deepEqual(drift(b).review, []);
  // Same path, bytes, scope and build. Only the proof revision changes.
  const renewed = memory(b, ["record", "--file", "-"], {
    id: "smoke", kind: "test", state: "pass", scope: "cli/drift", origin: "cli",
    title: "Repeat smoke", environment: "offline", build: "abc1234", detail: "new run",
    parents: [previous], evidence: { label: "Smoke log", path: "proof.log" },
  });
  const resume = () => memory(b, ["resume", "--mission", "cli/drift", "--stage", "stage"]);
  assert.equal(resume().proof.status, "superseded");
  for (const pin of [false, true, false]) {
    const result = drift(b, { pin, expected: 1 });
    assert.deepEqual(result.issues, [{ kind: "checkpoint-proof-broken", id: "stage" }]);
  }
  memory(b, ["checkpoint", "--file", "-"], {
    id: "stage", scope: "cli/drift", origin: "cli", title: "Renewed checkpoint",
    next: "Read log", run: "fixture", ifUnavailable: "Repeat smoke", parents: [checkpoint],
    build: "abc1234", environment: "offline", proof: renewed.revision,
  });
  assert.equal(resume().proof.status, "present");
  assert.equal(resume().proofCoverage.status, "verified");
  assert.deepEqual(drift(b).issues, []);
  const external = join(base, "outside-proof.txt");
  writeFileSync(external, "private-fixture outside");
  const outsideProof = memory(b, ["record", "--file", "-"], {
    id: "outside-proof", kind: "test", state: "pass", scope: "cli/drift", origin: "cli",
    title: "External proof", environment: "offline", build: "abc1234", detail: "outside",
    evidence: { label: "External", path: external },
  });
  const outside = drift(b);
  assert.ok(outside.skipped.some(item => item.id === "outside-proof" && item.kind === "evidence-outside-root"));
  assert.ok(!outside.review.some(item => item.id === "outside-proof"));
  memory(b, ["checkpoint", "--file", "-"], {
    id: "outside-stage", scope: "cli/drift", origin: "cli", title: "External checkpoint",
    next: "Read log", run: "fixture", ifUnavailable: "Repeat smoke", build: "abc1234",
    environment: "offline", proof: outsideProof.revision,
  });
  const outsideCoverage = memory(b, ["resume", "--mission", "cli/drift", "--stage", "outside-stage"]).proofCoverage;
  assert.equal(outsideCoverage.status, "outside-root");
  assert.equal(outsideCoverage.hash, undefined);
  writeFileSync(join(base, b, "new-proof.txt"), "new evidence");
  const untrackedProof = memory(b, ["record", "--file", "-"], {
    id: "new-proof", kind: "test", state: "pass", scope: "cli/drift", origin: "cli", title: "New proof",
    environment: "offline", build: "abc1234", detail: "new", evidence: { label: "New", path: "new-proof.txt" },
  });
  memory(b, ["checkpoint", "--file", "-"], {
    id: "new-stage", scope: "cli/drift", origin: "cli", title: "New checkpoint", next: "Read log", run: "fixture",
    ifUnavailable: "Repeat smoke", build: "abc1234", environment: "offline", proof: untrackedProof.revision,
  });
  const untrackedCoverage = memory(b, ["resume", "--mission", "cli/drift", "--stage", "new-stage"]).proofCoverage;
  assert.equal(untrackedCoverage.status, "untracked");
  assert.match(untrackedCoverage.hash, /^[a-f0-9]{64}$/);
  for (const project of [a, b]) assert.ok(!existsSync(join(base, project, "ran-check")));
  console.log("PASS memory drift CLI: pins, evidence, revisions, promises, isolation and passive checks");
} finally {
  const entries = readdirSync(base, { recursive: true, withFileTypes: true });
  assert.ok(!entries.some(entry => entry.isSymbolicLink()), "Refusing to remove linked fixture");
  rmSync(base, { recursive: true });
}
