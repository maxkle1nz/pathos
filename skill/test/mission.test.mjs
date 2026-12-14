import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { missionUsage } from "../bin/mission-measurement.mjs";
import {
  archiveMission,
  DEFAULT_ERROR_GRACE_MINUTES,
  detectQuotaErrorInLog,
  evaluateMission,
  fromMsysDrivePath,
  getMissionStatus,
  MISSION_SCHEMA,
  sanitizeErrorSummary,
  slugify,
  startMission,
  waitForMissions,
} from "../bin/mission.mjs";

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;

test("an open mission owns its log; an archived one frees it", async (t) => {
  const { ws, env } = sandbox(t);
  const options = { workspace: ws, agent: `codex:${process.pid}`, report: "REPORT.md", log: "run.jsonl" };
  startMission({ ...options, id: "first" }, { cwd: ws, env });
  assert.throws(() => startMission({ ...options, id: "second", log: join(ws, "run.jsonl") }, { cwd: ws, env }), /first.*run-2\.jsonl/i);
  await archiveMission("first", { env, force: true });
  // Archived: reuse is allowed (sequential Codex missions share the rollout); measurement guards the old record.
  assert.doesNotThrow(() => startMission({ ...options, id: "third" }, { cwd: ws, env }));
});

test("archived mission does not measure a log replaced after it ended", (t) => {
  const { ws, env } = sandbox(t);
  const log = join(ws, "run.jsonl");
  writeFileSync(log, JSON.stringify({ type: "result", session_id: "later-session", usage: { input_tokens: 100, output_tokens: 20 } }) + "\n");
  const ended = Date.now() - 60_000;
  const mission = { agent: { client: "claude", log }, startedAtMs: ended - 60_000, archivedAt: new Date(ended).toISOString() };
  assert.equal(missionUsage(mission, null, { env, now: Date.now() }), null);
});

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-mission-test-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const ws = join(base, "repo");
  mkdirSync(ws, { recursive: true });
  const memoryHome = join(base, "memory");
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memoryHome,
  };

  execFileSync("git", ["init", "-q"], { cwd: ws, env });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: ws, env });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: ws, env });
  writeFileSync(join(ws, "README.md"), "init\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: ws, env });
  execFileSync("git", ["commit", "-q", "-m", "chore: initial commit"], { cwd: ws, env });

  const runCli = (args, opts = {}) =>
    spawnSync(node, ["--disable-warning=ExperimentalWarning", cli, ...args], {
      cwd: ws,
      env,
      encoding: "utf8",
      ...opts,
    });

  const runJson = (args, opts = {}) => {
    const res = runCli(args, opts);
    assert.equal(res.status, 0, `${args.join(" ")}\nstderr: ${res.stderr}\nstdout: ${res.stdout}`);
    return JSON.parse(res.stdout);
  };

  return { base, ws, memoryHome, env, runCli, runJson };
}

test("mission --help and subcommand --help/-h print own usage and example without root help leak", (t) => {
  const { runCli } = sandbox(t);
  for (const [cmd, needle] of [
    [["mission", "--help"], "pathos mission <start|status|wait|done|verify|handoff>"],
    [["mission", "start", "--help"], "pathos mission start --id <slug>"],
    [["mission", "status", "-h"], "pathos mission status [<id>...]"],
    [["mission", "wait", "--help"], "pathos mission wait <id>..."],
    [["mission", "verify", "--help"], "pathos mission verify <id>"],
    [["mission", "done", "-h"], "pathos mission done <id>"],
    [["mission", "handoff", "-h"], "pathos mission handoff <id>"],
  ]) {
    const res = runCli(cmd);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^Usage:\n/);
    assert.ok(res.stdout.includes(needle), `${cmd.join(" ")}:\n${res.stdout}`);
    assert.match(res.stdout, /\nExample:\n {2}pathos /);
    assert.ok(!res.stdout.includes("pathos handoff --write"), "root help leaked");
  }
});

test("inherited report that existed before start and does not change is NOT DONE", async (t) => {
  const { ws, runJson } = sandbox(t);
  const reportPath = join(ws, "REPORT.md");
  writeFileSync(reportPath, "STATUS: DONE\n(from previous mission)\n", "utf8");
  const oldTime = new Date(Date.now() - 120_000);
  utimesSync(reportPath, oldTime, oldTime);

  const started = runJson([
    "mission", "start",
    "--id", "inherited-check",
    "--workspace", ws,
    "--agent", `codex:${process.pid}`,
    "--report", "REPORT.md",
    "--json",
  ]);
  assert.equal(started.schema, MISSION_SCHEMA);
  assert.equal(started.mission.report.baseline.status, "present");
  assert.ok(started.mission.report.baseline.sha256);

  // Untouched inherited report is RUNNING, never DONE.
  const s1 = runJson(["mission", "status", "--json"]);
  assert.equal(s1.schema, MISSION_SCHEMA);
  assert.equal(s1.missions.length, 1);
  assert.equal(s1.missions[0].state, "RUNNING");
  assert.equal(s1.missions[0].report.changed, false);

  // Touching mtime without changing content hash is STILL NOT DONE.
  const now = new Date();
  utimesSync(reportPath, now, now);
  const s2 = runJson(["mission", "status", "--json"]);
  assert.equal(s2.missions[0].state, "RUNNING");
  assert.equal(s2.missions[0].report.changed, false);

  // Changing content with a backdated mtime older than start is STILL NOT DONE.
  writeFileSync(reportPath, "STATUS: DONE\nmodified but backdated\n", "utf8");
  const preStart = new Date(started.mission.startedAtMs - 60_000);
  utimesSync(reportPath, preStart, preStart);
  const s3 = runJson(["mission", "status", "--json"]);
  assert.equal(s3.missions[0].state, "RUNNING");
  assert.equal(s3.missions[0].report.newerThanStart, false);
});

test("new report written after start marks mission DONE (even from ausente or inherited baseline)", async (t) => {
  const { ws, runJson, env } = sandbox(t);

  // 1. Report absent at start -> created after start.
  const sAusente = runJson([
    "mission", "start",
    "--id", "from-ausente",
    "--workspace", ws,
    "--agent", `codex:${process.pid}`,
    "--report", ".agent/REPORT-new.md",
    "--json",
  ]);
  assert.equal(sAusente.mission.report.baseline.status, "ausente");

  const statusBefore = runJson(["mission", "status", "--id", "from-ausente", "--json"]);
  assert.equal(statusBefore.missions[0].state, "RUNNING");
  assert.equal(statusBefore.missions[0].report.currentStatus, "ausente");

  mkdirSync(join(ws, ".agent"), { recursive: true });
  writeFileSync(join(ws, ".agent", "REPORT-new.md"), "# Relatório\nTudo pronto.\n", "utf8");

  const statusAfter = runJson(["mission", "status", "--id", "from-ausente", "--json"]);
  assert.equal(statusAfter.missions[0].state, "DONE");
  assert.equal(statusAfter.missions[0].report.changed, true);
  assert.equal(statusAfter.missions[0].report.newerThanStart, true);

  // 2. Inherited report overwritten after start -> DONE, even if PID is dead.
  const inherited = join(ws, "OLD_REPORT.md");
  writeFileSync(inherited, "old mission\n", "utf8");
  const mission2 = startMission(
    {
      id: "from-inherited",
      workspace: ws,
      agent: "codex:999999",
      report: inherited,
    },
    { cwd: ws, env }
  );
  await new Promise((r) => setTimeout(r, 20));
  writeFileSync(inherited, "new mission result\n", "utf8");

  const eval2 = await evaluateMission(mission2, { isPidAliveFn: () => false });
  assert.equal(eval2.state, "DONE");
});

test("inactivity across report, log, and git transitions mission to STALE; recent git commit keeps it RUNNING", async (t) => {
  const { ws, env } = sandbox(t);
  const logFile = join(ws, "codex.log");
  writeFileSync(logFile, "starting task\n", "utf8");

  const mission = startMission(
    {
      id: "stale-check",
      workspace: ws,
      agent: `codex:${process.pid}`,
      report: "REPORT.md",
      log: logFile,
    },
    { cwd: ws, env }
  );

  // Backdate start by 25 min without any activity -> STALE at default 20m threshold.
  const backdated = {
    ...mission,
    startedAtMs: mission.startedAtMs - 25 * 60_000,
    startedAt: new Date(mission.startedAtMs - 25 * 60_000).toISOString(),
  };
  const staleEval = await evaluateMission(backdated, {
    now: mission.startedAtMs,
    isPidAliveFn: () => true,
  });
  assert.equal(staleEval.state, "STALE");
  assert.ok(staleEval.inactiveMinutes >= 20);

  // Now create a new commit on the worktree -> RUNNING + newCommits populated.
  writeFileSync(join(ws, "feature.txt"), "hello\n", "utf8");
  execFileSync("git", ["add", "feature.txt"], { cwd: ws, env });
  execFileSync("git", ["commit", "-q", "-m", "feat: add feature file"], { cwd: ws, env });

  const activeEval = await evaluateMission(backdated, {
    now: Date.now(),
    isPidAliveFn: () => true,
  });
  assert.equal(activeEval.state, "RUNNING");
  assert.equal(activeEval.git.newCommitsCount, 1);
  assert.equal(activeEval.git.newCommits[0].subject, "feat: add feature file");
});

test("dead PID or codex quota error log marks mission DEAD", async (t) => {
  const { ws, env, runJson } = sandbox(t);

  // Spawn a real child process we own, let it exit, and verify DEAD.
  const child = spawn(node, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await new Promise((resolveExit) => child.on("exit", resolveExit));
  const deadPid = child.pid;

  runJson([
    "mission", "start",
    "--id", "dead-pid",
    "--workspace", ws,
    "--agent", `codex:${deadPid}`,
    "--report", "REPORT.md",
    "--json",
  ]);
  const pidStatus = runJson(["mission", "status", "--id", "dead-pid", "--json"]);
  assert.equal(pidStatus.missions[0].state, "DEAD");
  assert.match(pidStatus.missions[0].reason, /PID/);

  // Log ending in quota error -> DEAD; mid-log mention followed by healthy output -> NOT DEAD.
  const healthyLog = join(ws, "healthy.log");
  writeFileSync(
    healthyLog,
    [
      "Editing skill/bin/usage-quota.mjs",
      "Error: usage_limit_reached in test fixture",
      ...Array.from({ length: 12 }, (_, i) => `Running test step ${i + 1} ok`),
    ].join("\n") + "\n",
    "utf8"
  );
  assert.equal(detectQuotaErrorInLog(healthyLog), null);

  const quotaLog = join(ws, "quota.log");
  writeFileSync(
    quotaLog,
    "Working on task...\nERROR: You've hit your usage limit for Codex. Please try again later.\n",
    "utf8"
  );
  // Fresh log: the agent may only be quoting quota text, so it is not DEAD yet.
  assert.equal(detectQuotaErrorInLog(quotaLog), null);
  const quiet = new Date(Date.now() - 5 * 60_000);
  utimesSync(quotaLog, quiet, quiet);
  assert.match(detectQuotaErrorInLog(quotaLog), /usage limit/);
  const quotaMission = startMission(
    {
      id: "quota-dead",
      workspace: ws,
      agent: `codex:${quotaLog}`,
      report: "REPORT.md",
    },
    { cwd: ws, env }
  );
  const quotaEval = await evaluateMission(quotaMission);
  assert.equal(quotaEval.state, "DEAD");
  assert.match(quotaEval.reason, /erro de cota/);
});

test("agy conversation finished without new report is DEAD; active agy conversation is RUNNING", async (t) => {
  const { base, ws, env } = sandbox(t);
  const transcriptPath = join(base, "transcript.jsonl");

  // Active agy conversation (step status RUNNING / 2)
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 10,
      source: "MODEL",
      type: "GENERIC",
      status: "RUNNING",
      created_at: new Date().toISOString(),
    }) + "\n",
    "utf8"
  );

  const agyMission = startMission(
    {
      id: "agy-conv",
      workspace: ws,
      agent: "agy:11111111-2222-3333-4444-555555555555",
      report: "REPORT.md",
    },
    { cwd: ws, env }
  );

  const runningEval = await evaluateMission(agyMission, {
    runAgyFn: async (sub) => {
      if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
      if (sub === "show") {
        return {
          exitCode: 0,
          json: {
            conversationId: "11111111-2222-3333-4444-555555555555",
            steps: [{ idx: 10, step_type: 132, status: 2 }],
            transcript: transcriptPath,
          },
        };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  assert.equal(runningEval.state, "RUNNING");

  // Finished agy conversation (PLANNER_RESPONSE DONE with no tool_calls, no new report) -> DEAD
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 11,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      status: "DONE",
      content: "Finished without writing REPORT.md",
      created_at: new Date().toISOString(),
    }) + "\n",
    "utf8"
  );

  const deadEval = await evaluateMission(agyMission, {
    runAgyFn: async (sub) => {
      if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
      if (sub === "show") {
        return {
          exitCode: 0,
          json: {
            conversationId: "11111111-2222-3333-4444-555555555555",
            steps: [{ idx: 11, step_type: 15, status: 3 }],
            transcript: transcriptPath,
          },
        };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  assert.equal(deadEval.state, "DEAD");
  assert.match(deadEval.reason, /PLANNER_RESPONSE/);
});

test("mission wait blocks until state change, handles timeout, and mission done archives cleanly", async (t) => {
  const { ws, env, runJson } = sandbox(t);
  const reportPath = join(ws, "REPORT.md");

  startMission(
    {
      id: "wait-target",
      workspace: ws,
      agent: `codex:${process.pid}`,
      report: reportPath,
    },
    { cwd: ws, env }
  );

  // Timeout when nothing changes.
  const timedOut = await waitForMissions({
    ids: ["wait-target"],
    timeoutMs: 120,
    intervalMs: 30,
    env,
    isPidAliveFn: () => true,
  });
  assert.equal(timedOut.schema, MISSION_SCHEMA);
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.changed.length, 0);

  // Schedule report creation during wait -> returns DONE.
  setTimeout(() => {
    writeFileSync(reportPath, "# Final Report\nDone.\n", "utf8");
  }, 60);

  const waitRes = await execFileAsync(
    node,
    ["--disable-warning=ExperimentalWarning", cli, "mission", "wait", "wait-target", "--timeout", "5s", "--interval", "30ms", "--json"],
    { cwd: ws, env, encoding: "utf8" }
  );
  const parsedWait = JSON.parse(waitRes.stdout);
  assert.equal(parsedWait.schema, MISSION_SCHEMA);
  assert.equal(parsedWait.timedOut, false);
  assert.equal(parsedWait.changed[0].id, "wait-target");
  assert.equal(parsedWait.changed[0].from, "RUNNING");
  assert.equal(parsedWait.changed[0].to, "DONE");
  const completed = parsedWait.changed[0].mission;
  assert.equal(completed.endCommit, completed.startCommit);
  assert.deepEqual(completed.filesTouched, ["REPORT.md"]);
  assert.equal(completed.filesTouchedTotal, 1);
  assert.deepEqual(runJson(["mission", "status", "wait-target", "--json"]).missions[0].filesTouched, ["REPORT.md"]);

  // Activity after wait has captured DONE should not replace the completion snapshot.
  writeFileSync(join(ws, "later.txt"), "unrelated change\n");
  execFileSync("git", ["add", "later.txt"], { cwd: ws, env });
  execFileSync("git", ["commit", "-qm", "Later change"], { cwd: ws, env });
  const waitedAgain = await waitForMissions({ ids: ["wait-target"], env });
  assert.deepEqual(waitedAgain.changed[0].mission.filesTouched, ["REPORT.md"]);
  assert.equal(waitedAgain.changed[0].mission.endCommit, completed.endCommit);
  const doneRes = runJson(["mission", "done", "wait-target", "--json"]);
  assert.equal(doneRes.schema, MISSION_SCHEMA);
  assert.equal(doneRes.archived, true);
  assert.equal(doneRes.mission.finalState, "DONE");
  assert.equal(doneRes.mission.endCommit, completed.endCommit);
  assert.deepEqual(doneRes.mission.filesTouched, ["REPORT.md"]);

  const activeAfter = await getMissionStatus({ env });
  assert.equal(activeAfter.missions.length, 0);

  const allAfter = await getMissionStatus({ includeArchived: true, env });
  assert.equal(allAfter.missions.length, 1);
  assert.equal(allAfter.missions[0].state, "ARCHIVED");
});

test("mission done records the commit range and dirty files relative to the repository", (t) => {
  const { ws, base, env, runCli, runJson } = sandbox(t);
  const workspace = join(ws, "nested");
  mkdirSync(workspace);
  const git = (...args) => execFileSync("git", args, { cwd: ws, env, encoding: "utf8" }).trim();
  const start = runJson([
    "mission", "start", "--id", "changes", "--workspace", workspace, "--agent", `codex:${process.pid}`,
    "--report", join(base, "REPORT.md"), "--json",
  ]).mission;
  assert.equal(start.startCommit, git("rev-parse", "HEAD"));
  assert.equal(start.branch, git("branch", "--show-current"));
  assert.equal(runJson(["mission", "status", "changes", "--json"]).missions[0].endCommit, null);

  writeFileSync(join(ws, "committed.txt"), "committed\n");
  git("add", "committed.txt");
  git("commit", "-qm", "Commit from the mission");
  writeFileSync(join(ws, "committed.txt"), "also dirty\n");
  writeFileSync(join(ws, "staged.txt"), "staged\n");
  git("add", "staged.txt");
  writeFileSync(join(workspace, "relatório novo.txt"), "untracked\n");
  writeFileSync(join(workspace, "second.txt"), "also untracked\n");
  git("rm", "-q", "README.md");
  writeFileSync(join(base, "REPORT.md"), "done\n");

  const done = runJson(["mission", "done", "changes", "--json"]).mission;
  const expected = ["README.md", "committed.txt", "nested/relatório novo.txt", "nested/second.txt", "staged.txt"];
  assert.equal(done.startCommit, start.startCommit);
  assert.equal(done.branch, start.branch);
  assert.equal(done.endCommit, git("rev-parse", "HEAD"));
  assert.notEqual(done.endCommit, start.startCommit);
  assert.deepEqual(done.filesTouched, expected);
  assert.equal(done.filesTouchedTotal, expected.length);
  assert.equal(done.gitReason, null);
  const status = runJson(["mission", "status", "changes", "--all", "--json"]).missions[0];
  for (const field of ["startCommit", "branch", "endCommit", "filesTouched", "filesTouchedTotal", "gitReason"]) {
    assert.deepEqual(status[field], done[field]);
  }
  const statusText = runCli(["mission", "status", "changes", "--all"]);
  assert.equal(statusText.status, 0, statusText.stderr);
  assert.match(statusText.stdout, /^\s+5 arquivos\s*$/m);
});

test("mission Git fields stay null with a reason outside a Git worktree", (t) => {
  const { base, runJson } = sandbox(t);
  const workspace = join(base, "no-git");
  mkdirSync(workspace);
  const start = runJson([
    "mission", "start", "--id", "no-git", "--workspace", workspace, "--agent", `codex:${process.pid}`,
    "--report", "REPORT.md", "--json",
  ]).mission;
  assert.equal(start.startCommit, null);
  assert.equal(start.branch, null);
  assert.equal(start.gitReason, "not-a-git-worktree");

  writeFileSync(join(workspace, "REPORT.md"), "done\n");
  const waited = runJson(["mission", "wait", "no-git", "--json"]).changed[0].mission;
  const done = runJson(["mission", "done", "no-git", "--json"]).mission;
  for (const mission of [waited, done]) {
    for (const field of ["startCommit", "branch", "endCommit", "filesTouched", "filesTouchedTotal"]) {
      assert.equal(mission[field], null, field);
    }
    assert.equal(mission.gitReason, "not-a-git-worktree");
  }
});

test("legacy mission records expose null Git fields and can still be archived", (t) => {
  const { ws, env, memoryHome, runJson } = sandbox(t);
  const mission = startMission({
    id: "legacy", workspace: ws, agent: `codex:${process.pid}`, report: "REPORT.md",
  }, { env });
  assert.ok(mission.git.baselineHead);
  delete mission.startCommit;
  delete mission.branch;
  delete mission.gitReason;
  writeFileSync(join(memoryHome, "missions", "legacy.json"), JSON.stringify(mission));
  const running = runJson(["mission", "status", "legacy", "--json"]).missions[0];
  writeFileSync(join(ws, "REPORT.md"), "done\n");
  const waited = runJson(["mission", "wait", "legacy", "--json"]).changed[0].mission;
  const done = runJson(["mission", "done", "legacy", "--json"]).mission;
  const archived = runJson(["mission", "status", "legacy", "--all", "--json"]).missions[0];
  assert.equal(archived.state, "ARCHIVED");
  for (const record of [running, waited, done, archived]) {
    for (const field of ["startCommit", "branch", "endCommit", "filesTouched", "filesTouchedTotal", "gitReason"]) {
      assert.equal(record[field], null, field);
    }
  }
});

test("mission stores only 500 paths while retaining the full distinct count", async (t) => {
  const { base, ws, env, runJson } = sandbox(t);
  const report = join(base, "REPORT.md");
  const start = startMission({
    id: "large", workspace: ws, agent: `codex:${process.pid}`, report,
  }, { env });
  const paths = Array.from({ length: 503 }, (_, index) => `dirty/file-${String(index).padStart(3, "0")}.txt`);
  mkdirSync(join(ws, "dirty"));
  for (const path of paths) writeFileSync(join(ws, path), "");
  writeFileSync(report, "done\n");
  const { mission } = await archiveMission("large", { env, stderr: null });
  assert.equal(mission.endCommit, start.startCommit);
  assert.equal(mission.filesTouchedTotal, 503);
  assert.deepEqual(mission.filesTouched, paths.slice(0, 500));
  const status = runJson(["mission", "status", "large", "--all", "--json"]).missions[0];
  assert.equal(status.filesTouched.length, 500);
  assert.equal(status.filesTouchedTotal, 503);
});

function makeFakeAgyForDispatch(dir) {
  const script = join(dir, "fake_agy_dispatch.py");
  writeFileSync(
    script,
    [
      "import json, sys",
      "cmd = sys.argv[1] if len(sys.argv) > 1 else ''",
      "rest = sys.argv[2:]",
      "if cmd == 'new':",
      "    cid = '11111111-2222-3333-4444-555555555555'",
      "    sys.stderr.write(f'follow it: agy tail {cid[:8]} -f\\n')",
      "    sys.stdout.write(json.dumps({'conversationId': cid, 'model': 'flash_lite'}))",
      "    sys.exit(0)",
      "sys.stdout.write(json.dumps({'cmd': cmd, 'args': rest}))",
      "sys.exit(0)",
    ].join("\n") + "\n",
    "utf8"
  );
  return script;
}

test("pathos agent new registers mission with --mission and derives slug with --report", async (t) => {
  const { base, ws, env, runCli, runJson } = sandbox(t);
  const fakeScript = makeFakeAgyForDispatch(base);
  const testEnv = { ...env, PATHOS_AGY_SCRIPT: fakeScript };

  // 1. Dispatch with explicit --mission and --report (--json)
  const resJson = runJson(
    [
      "agent", "new",
      "--yes",
      "--model", "flash_lite",
      "--workspace", ws,
      "--mission", "auto-dispatch-mission",
      "--report", "REPORT.md",
      "--json",
      "Fix user authentication",
    ],
    { env: testEnv }
  );
  assert.equal(resJson.conversationId, "11111111-2222-3333-4444-555555555555");
  assert.ok(resJson.mission, "expected mission object in json");
  assert.equal(resJson.mission.id, "auto-dispatch-mission");
  assert.equal(resJson.mission.agent.raw, "agy:11111111-2222-3333-4444-555555555555");
  assert.equal(resJson.mission.workspace, ws);

  const status1 = await getMissionStatus({ env: testEnv });
  assert.equal(status1.missions.length, 1);
  assert.equal(status1.missions[0].id, "auto-dispatch-mission");
  assert.equal(status1.missions[0].state, "RUNNING");

  // 2. Dispatch with --report only and --title (text mode: prints mission id at the end)
  const resText = runCli(
    [
      "agent", "new",
      "--yes",
      "--model", "flash_lite",
      "--workspace", ws,
      "--title", "Refactor Payment Flow",
      "--report", "REPORT-PAYMENT.md",
      "Implement checkout logic",
    ],
    { env: testEnv }
  );
  assert.equal(resText.status, 0, resText.stderr);
  assert.match(resText.stdout, /mission:\s*refactor-payment-flow/);

  const status2 = await getMissionStatus({ env: testEnv });
  assert.equal(status2.missions.length, 2);
  const m2 = status2.missions.find((m) => m.id === "refactor-payment-flow");
  assert.ok(m2, "refactor-payment-flow mission should be registered");
  assert.equal(m2.state, "RUNNING");
});

test("agy conversation in ERROR_MESSAGE older than error-grace-minutes is DEAD with redacted summary; recent error is RUNNING", async (t) => {
  const { base, ws, env } = sandbox(t);
  const transcriptPath = join(base, "transcript.jsonl");

  const mission = startMission(
    {
      id: "error-grace-check",
      workspace: ws,
      agent: "agy:22222222-3333-4444-5555-666666666666",
      report: "REPORT.md",
    },
    { cwd: ws, env }
  );

  const fakeRunAgy = async (sub) => {
    if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
    if (sub === "show") {
      return {
        exitCode: 0,
        json: {
          conversationId: "22222222-3333-4444-5555-666666666666",
          steps: [],
          transcript: transcriptPath,
        },
      };
    }
    return { exitCode: 0, stdout: "" };
  };

  // Case 1: Recent ERROR_MESSAGE (1 minute ago) -> RUNNING
  const now = Date.now();
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 5,
      source: "MODEL",
      type: "ERROR_MESSAGE",
      error: "Rate limit exceeded. Please retry.",
      created_at: new Date(now - 60_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const recentEval = await evaluateMission(mission, {
    now,
    errorGraceMinutes: 5,
    runAgyFn: fakeRunAgy,
  });
  assert.equal(recentEval.state, "RUNNING");
  assert.equal(recentEval.reason, "conversa agy em retry após ERROR_MESSAGE recente");

  // Case 2: ERROR_MESSAGE older than grace (10 minutes ago) with secret -> DEAD with redacted secret
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 6,
      source: "MODEL",
      type: "ERROR_MESSAGE",
      error: "API error with token: AIzaSyFakeSecretKey000000000000000 in request",
      created_at: new Date(now - 10 * 60_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const deadEval = await evaluateMission(mission, {
    now,
    errorGraceMinutes: 5,
    runAgyFn: fakeRunAgy,
  });
  assert.equal(deadEval.state, "DEAD");
  assert.match(deadEval.reason, /conversa agy parou em erro:/);
  assert.ok(!deadEval.reason.includes("AIzaSyFakeSecretKey"), "secret must be redacted");
  assert.ok(deadEval.reason.includes("[REDACTED]"));

  // Case 3: ERROR_MESSAGE with no text exposed -> says "erro sem texto no daemon"
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 7,
      source: "MODEL",
      type: "ERROR_MESSAGE",
      created_at: new Date(now - 10 * 60_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const noTextEval = await evaluateMission(mission, {
    now,
    errorGraceMinutes: 5,
    runAgyFn: fakeRunAgy,
  });
  assert.equal(noTextEval.state, "DEAD");
  assert.match(noTextEval.reason, /erro sem texto no daemon/);
});

test("agy conversation with ERROR_MESSAGE followed by new report evaluates to DONE", async (t) => {
  const { base, ws, env } = sandbox(t);
  const transcriptPath = join(base, "transcript.jsonl");
  const reportPath = join(ws, "REPORT.md");

  const mission = startMission(
    {
      id: "error-then-done",
      workspace: ws,
      agent: "agy:33333333-4444-5555-6666-777777777777",
      report: reportPath,
    },
    { cwd: ws, env }
  );

  const now = Date.now();
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 8,
      source: "MODEL",
      type: "ERROR_MESSAGE",
      error: "Transient network timeout",
      created_at: new Date(now - 10 * 60_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const fakeRunAgy = async (sub) => {
    if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
    if (sub === "show") {
      return {
        exitCode: 0,
        json: {
          conversationId: "33333333-4444-5555-6666-777777777777",
          steps: [],
          transcript: transcriptPath,
        },
      };
    }
    return { exitCode: 0, stdout: "" };
  };

  // Without report, it is DEAD
  const deadBefore = await evaluateMission(mission, { now, runAgyFn: fakeRunAgy });
  assert.equal(deadBefore.state, "DEAD");

  // Write new report -> becomes DONE
  writeFileSync(reportPath, "# Mission Completed Successfully\nAll tasks verified.\n", "utf8");
  const doneAfter = await evaluateMission(mission, { now, runAgyFn: fakeRunAgy });
  assert.equal(doneAfter.state, "DONE");
  assert.equal(doneAfter.reason, "relatório novo gravado com hash alterado");
});

test("real-world case (08/12, 05:38): step status 7 (tool execution failure) does NOT mark conversation DEAD", async (t) => {
  const { base, ws, env } = sandbox(t);
  const transcriptPath = join(base, "transcript.jsonl");

  const mission = startMission(
    {
      id: "status-7-real-case",
      workspace: ws,
      agent: "agy:44444444-5555-6666-7777-888888888888",
      report: "REPORT.md",
    },
    { cwd: ws, env }
  );

  const now = Date.now();
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 226,
      source: "MODEL",
      type: "GENERIC",
      status: "RUNNING",
      created_at: new Date(now - 30_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const fakeRunAgy = async (sub) => {
    if (sub === "ledger") return { exitCode: 0, json: { entries: [{ conversationId: "44444444-5555-6666-7777-888888888888", status: "active" }] }, stdout: "{}" };
    if (sub === "show") {
      return {
        exitCode: 0,
        json: {
          conversationId: "44444444-5555-6666-7777-888888888888",
          steps: [
            { idx: 226, step_type: 15, status: 3 },
            { idx: 227, step_type: 132, status: 7 },
          ],
          transcript: transcriptPath,
        },
      };
    }
    return { exitCode: 0, stdout: "" };
  };

  const evalResult = await evaluateMission(mission, { now, runAgyFn: fakeRunAgy });
  assert.equal(evalResult.state, "RUNNING");
  assert.notEqual(evalResult.reason, "conversa agy terminou com status 7");
});

test("slugify and sanitizeErrorSummary sanitize input and strip secrets", () => {
  assert.equal(slugify("Refactor Auth Module!"), "refactor-auth-module");
  assert.equal(slugify("Missão: Corrigir Bug #42"), "missao-corrigir-bug-42");
  assert.equal(slugify("---leading-and-trailing---"), "leading-and-trailing");

  const clean = sanitizeErrorSummary("Error: AIzaSyFakeSecretKey000000000000000 failed with Bearer SuperSecretBearerToken and token=secret123");
  assert.ok(!clean.includes("AIzaSyFakeSecretKey"));
  assert.ok(!clean.includes("secret123"));
  assert.ok(!clean.includes("SuperSecretBearerToken"));
  assert.ok(!clean.includes("$1"), "capture group must expand instead of literal $1");
  assert.match(clean, /token=\[REDACTED\]/);
  assert.match(clean, /Bearer \[REDACTED\]/);
  assert.ok(clean.length <= 160);
});

test("daemon IDLE status, tail ERROR_MESSAGE fallback, and active retry step after ERROR_MESSAGE", async (t) => {
  const { base, ws, env } = sandbox(t);
  const transcriptPath = join(base, "transcript.jsonl");
  const now = Date.now();

  const mission = startMission(
    {
      id: "daemon-idle-and-retry",
      workspace: ws,
      agent: "agy:55555555-6666-7777-8888-999999999999",
      report: "REPORT.md",
    },
    { cwd: ws, env }
  );

  // 1. Recent ERROR_MESSAGE (30s ago) + daemon CASCADE_RUN_STATUS_IDLE -> DEAD immediately
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 9,
      source: "MODEL",
      type: "ERROR_MESSAGE",
      error: { message: "Upstream model unavailable" },
      created_at: new Date(now - 30_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const idleDead = await evaluateMission(mission, {
    now,
    errorGraceMinutes: 5,
    runAgyFn: async (sub) => {
      if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
      if (sub === "show") {
        return {
          exitCode: 0,
          json: {
            conversationId: "55555555-6666-7777-8888-999999999999",
            metadata: { conversationMetadata: { status: "CASCADE_RUN_STATUS_IDLE" } },
            steps: [{ idx: 9, step_type: 99, status: 3 }],
            transcript: transcriptPath,
          },
        };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  assert.equal(idleDead.state, "DEAD");
  assert.match(idleDead.reason, /Upstream model unavailable/);

  // 2. Old ERROR_MESSAGE in transcript, but SQLite has a newer RUNNING step -> RUNNING (retrying)
  writeFileSync(
    transcriptPath,
    JSON.stringify({
      step_index: 9,
      source: "MODEL",
      type: "ERROR_MESSAGE",
      error: "Transient error",
      created_at: new Date(now - 10 * 60_000).toISOString(),
    }) + "\n",
    "utf8"
  );

  const retryActive = await evaluateMission(mission, {
    now,
    errorGraceMinutes: 5,
    runAgyFn: async (sub) => {
      if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
      if (sub === "show") {
        return {
          exitCode: 0,
          json: {
            conversationId: "55555555-6666-7777-8888-999999999999",
            steps: [
              { idx: 9, step_type: 99, status: 3 },
              { idx: 10, step_type: 15, status: 2 },
            ],
            transcript: transcriptPath,
          },
        };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  assert.equal(retryActive.state, "RUNNING");

  // 3. Tail fallback with ERROR_MESSAGE and content text when transcript file is absent
  const tailDead = await evaluateMission(mission, {
    now,
    errorGraceMinutes: 5,
    runAgyFn: async (sub) => {
      if (sub === "ledger") return { exitCode: 0, json: { entries: [] }, stdout: "{}" };
      if (sub === "show") {
        return {
          exitCode: 0,
          json: {
            conversationId: "55555555-6666-7777-8888-999999999999",
            steps: [],
            transcript: null,
          },
        };
      }
      if (sub === "tail") {
        return {
          exitCode: 0,
          stdout: "[  12] ERROR_MESSAGE          ERROR        SYSTEM   Backend timeout while streaming\n",
        };
      }
      return { exitCode: 0, stdout: "" };
    },
  });
  assert.equal(tailDead.state, "DEAD");
  assert.match(tailDead.reason, /Backend timeout while streaming/);
});

test("pathos agent new pre-validates missing --report, duplicate active mission, and skips registration on failed dispatch", (t) => {
  const { base, ws, env, runCli, runJson } = sandbox(t);
  const markerFile = join(base, "dispatched.flag");
  const fakeScript = join(base, "fake_agy_guard.py");
  writeFileSync(
    fakeScript,
    [
      "import json, pathlib, sys",
      `marker = pathlib.Path(${JSON.stringify(markerFile)})`,
      "marker.write_text('called', encoding='utf-8')",
      "cmd = sys.argv[1] if len(sys.argv) > 1 else ''",
      "if '--fail' in sys.argv:",
      "    sys.stderr.write('model mismatch\\n')",
      "    sys.exit(4)",
      "sys.stdout.write(json.dumps({'conversationId': '66666666-7777-8888-9999-aaaaaaaaaaaa'}))",
      "sys.exit(0)",
    ].join("\n") + "\n",
    "utf8"
  );
  const testEnv = { ...env, PATHOS_AGY_SCRIPT: fakeScript };

  // 1. --mission without --report fails before invoking agy
  const missingReport = runCli(
    ["agent", "new", "--yes", "--here", "--mission", "no-report", "Do work"],
    { env: testEnv }
  );
  assert.notEqual(missingReport.status, 0);
  assert.match(missingReport.stderr, /Missing --report/);
  assert.throws(() => readFileSync(markerFile, "utf8"), /ENOENT/);

  // 2. Failed dispatch (exit 4) must NOT register the mission
  const failedDispatch = runCli(
    ["agent", "new", "--yes", "--here", "--mission", "fail-dispatch", "--report", "REPORT.md", "--fail", "Do work"],
    { env: testEnv }
  );
  assert.equal(failedDispatch.status, 4);
  const afterFail = runJson(["mission", "status", "--json"], { env: testEnv });
  assert.equal(afterFail.missions.length, 0);

  // 3. Successful --here dispatch registers, and duplicate --mission fails before invoking agy
  const ok = runJson(
    ["agent", "new", "--yes", "--here", "--mission", "dup-check", "--report", "REPORT.md", "--json", "Do work"],
    { env: testEnv }
  );
  assert.equal(ok.mission.id, "dup-check");
  assert.equal(realpathSync.native(ok.mission.workspace), realpathSync.native(ws));

  const markerBeforeDup = readFileSync(markerFile, "utf8");
  assert.equal(markerBeforeDup, "called");
  rmSync(markerFile, { force: true });

  const dup = runCli(
    ["agent", "new", "--yes", "--here", "--mission", "dup-check", "--report", "REPORT.md", "Do work again"],
    { env: testEnv }
  );
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /already active/);
  assert.throws(() => readFileSync(markerFile, "utf8"), /ENOENT/);
});

test("quota detection counts only structured errors, not free text", (t) => {
  const { ws } = sandbox(t);
  const quiet = new Date(Date.now() - 5 * 60_000);
  const logWith = (name, lines) => {
    const file = join(ws, name);
    writeFileSync(file, lines.join("\n") + "\n", "utf8");
    utimesSync(file, quiet, quiet);
    return file;
  };
  // Free text mentioning quota (README, brief, tool output) does not count.
  assert.equal(detectQuotaErrorInLog(logWith("free.log", ["The usage limit has been reached in this README example"])), null);
  // JSON error events count, by string, object message or code.
  assert.match(detectQuotaErrorInLog(logWith("j1.log", [JSON.stringify({ type: "error", error: "insufficient_quota" })])), /insufficient_quota/);
  assert.match(detectQuotaErrorInLog(logWith("j2.log", [JSON.stringify({ type: "turn.failed", error: { message: "You've hit your usage limit" } })])), /usage limit/);
  assert.match(detectQuotaErrorInLog(logWith("j3.log", [JSON.stringify({ event: "x", error: { code: "quota_exceeded" } })])), /quota_exceeded/);
  // JSON that is not an error event, or is malformed, does not count.
  assert.equal(detectQuotaErrorInLog(logWith("j4.log", [JSON.stringify({ type: "message", text: "usage_limit_reached" })])), null);
  assert.equal(detectQuotaErrorInLog(logWith("j5.log", ['{"type":"error","error":"usage_limit_reached"'])), null);
  // CLI-printed prefixes count; the same words without a prefix do not.
  assert.match(detectQuotaErrorInLog(logWith("p1.log", ["error: usage_limit_reached"])), /usage_limit_reached/);
  assert.match(detectQuotaErrorInLog(logWith("p2.log", ["[fatal] - quota exceeded"])), /quota exceeded/);
  assert.equal(detectQuotaErrorInLog(logWith("p3.log", ["usage_limit_reached"])), null);
});

test("live PID is never DEAD for quota; dead PID reports quota in the reason", async (t) => {
  const { ws, env } = sandbox(t);
  const log = join(ws, "q.log");
  writeFileSync(log, JSON.stringify({ type: "error", error: "usage_limit_reached" }) + "\n", "utf8");
  const quiet = new Date(Date.now() - 5 * 60_000);
  utimesSync(log, quiet, quiet);
  const mission = startMission({ id: "quota-pid", workspace: ws, agent: `codex:${log}`, report: "REPORT.md" }, { cwd: ws, env });
  const withPid = (pid) => ({ ...mission, agent: { ...mission.agent, pid } });

  const alive = await evaluateMission(withPid(4242), { isPidAliveFn: () => true });
  assert.notEqual(alive.state, "DEAD");

  const dead = await evaluateMission(withPid(4242), { isPidAliveFn: () => false });
  assert.equal(dead.state, "DEAD");
  assert.match(dead.reason, /não existe mais; log termina em erro de cota/);
});

test("fromMsysDrivePath maps Git Bash drive paths on Windows only", () => {
  assert.equal(fromMsysDrivePath("/d/Games/lab/.agent/x.jsonl", "win32"), "D:/Games/lab/.agent/x.jsonl");
  assert.equal(fromMsysDrivePath("/cygdrive/c/Users", "win32"), "C:/Users");
  assert.equal(fromMsysDrivePath("/d", "win32"), "D:/");
  assert.equal(fromMsysDrivePath("/data/x", "win32"), "/data/x");
  assert.equal(fromMsysDrivePath("D:/Games", "win32"), "D:/Games");
  assert.equal(fromMsysDrivePath("/d/Games", "linux"), "/d/Games");
});

test("mission start resolves an MSYS agent log to the real drive on Windows", { skip: process.platform !== "win32" }, async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "pathos-mission-msys-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const workspace = join(temp, "ws");
  mkdirSync(workspace);
  const msys = "/" + workspace[0].toLowerCase() + workspace.slice(2).replace(/\\/g, "/");
  const env = { ...process.env, PATHOS_MEMORY_HOME: join(temp, "memory") };
  await startMission({ id: "msys", workspace: msys, report: "report.md", agent: "claude:" + msys + "/run.jsonl" }, { env, cwd: temp });
  const record = JSON.parse(readFileSync(join(temp, "memory", "missions", "msys.json"), "utf8"));
  assert.equal(record.workspace.toLowerCase(), workspace.toLowerCase());
  assert.equal(record.agent.log.toLowerCase(), join(workspace, "run.jsonl").toLowerCase());
});

test("mission done refuses a RUNNING mission, with text and JSON, and leaves it active", async (t) => {
  const { base, ws, env, runCli } = sandbox(t);
  startMission({ id: "alive", workspace: ws, agent: `codex:${process.pid}`, report: join(base, "REPORT.md") }, { env });

  const text = runCli(["mission", "done", "alive"]);
  assert.equal(text.status, 1);
  assert.match(text.stderr, /mission alive is still RUNNING \(.+\)\. Wait with `pathos mission wait --id alive`, or archive anyway with `--force`\./);

  const json = runCli(["mission", "done", "alive", "--json"]);
  assert.equal(json.status, 1);
  const body = JSON.parse(json.stdout);
  assert.equal(body.archived, false);
  assert.equal(body.state, "RUNNING");
  assert.equal(typeof body.reason, "string");

  const active = await getMissionStatus({ env });
  assert.equal(active.missions.length, 1);
  assert.equal(active.missions[0].state, "RUNNING");
});

test("mission done --force archives a RUNNING mission and records forcedWhileAlive", async (t) => {
  const { base, ws, env, runJson } = sandbox(t);
  startMission({ id: "forced", workspace: ws, agent: `codex:${process.pid}`, report: join(base, "REPORT.md") }, { env });
  const done = runJson(["mission", "done", "forced", "--force", "--json"]);
  assert.equal(done.archived, true);
  assert.equal(done.mission.forcedWhileAlive, true);
  assert.equal(done.mission.forcedState, "RUNNING");
  assert.equal((await getMissionStatus({ env })).missions.length, 0);
});

test("mission done archives a STALE mission with a one-line warning", async (t) => {
  const { base, ws, env } = sandbox(t);
  startMission({ id: "idle", workspace: ws, agent: `codex:${process.pid}`, report: join(base, "REPORT.md") }, { env });
  let warning = "";
  const result = await archiveMission("idle", {
    env, now: Date.now() + 60 * 60_000, isPidAliveFn: () => true, stderr: { write: (s) => { warning += s; } },
  });
  assert.equal(result.archived, true);
  assert.equal(result.mission.finalState, "STALE");
  assert.equal(result.mission.forcedWhileAlive, undefined);
  assert.match(warning, /^PATHOS warning: mission idle estava parada há \d+ min \(STALE\)[^\n]*\n/);
  assert.equal(warning.split("\n").filter((line) => line.includes("parada")).length, 1);
});

test("mission done leaves DONE unchanged: no refusal, no warning, no mark", async (t) => {
  const { base, ws, env } = sandbox(t);
  const report = join(base, "REPORT.md");
  startMission({ id: "finished", workspace: ws, agent: `codex:${process.pid}`, report }, { env });
  writeFileSync(report, "done\n");
  let warning = "";
  const result = await archiveMission("finished", { env, stderr: { write: (s) => { warning += s; } } });
  assert.equal(result.archived, true);
  assert.equal(result.mission.finalState, "DONE");
  assert.equal(result.mission.forcedWhileAlive, undefined);
  assert.doesNotMatch(warning, /parada/);
});

test("paid Codex receipt belongs only to the registered interval and includes incomplete output", (t) => {
  const { ws, env } = sandbox(t);
  const log = join(ws, "trial.usage");
  const mission = { id:"trial", model:"terra", agent:{client:"codex",log}, account:{paid:true},
    log:{path:log,baseline:{present:false}},startedAtMs:Date.now()-5000 };
  const u = {input_tokens:10, output_tokens:8,total_tokens:18,input_tokens_details:{cached_tokens:3},
    output_tokens_details:{reasoning_tokens:4}};
  const measure = (patch={}) => missionUsage({...mission,...patch},null,{env,now:Date.now()+1000});
  for(const state of ["completed","incomplete"]){
    writeFileSync(log,JSON.stringify(["terra",u,state]));
    const result=measure();
    assert.equal(result.totalTokens,18);
    assert.equal(result.receiptStatus,state);
    assert.equal(result.reasoningOutputTokens,4);
    assert.equal(result.cacheReadTokens,3);
    assert.equal(result.costUsd,null);
  }
  for(const patch of [{id:"other"},{account:{paid:false}},{log:{path:log,baseline:{present:true}}},
    {model:"other"},{archivedAt:new Date(Date.now()-3000).toISOString()},{startedAtMs:Date.now()+5000}])
    assert.equal(measure(patch),null);
  for(const patch of [{total_tokens:22},{output_tokens_details:{reasoning_tokens:9}},
    {input_tokens_details:{cached_tokens:11}},{input_tokens:-1,total_tokens:7}]){
    writeFileSync(log,JSON.stringify(["terra",{...u,...patch},"completed"]));
    assert.equal(measure(),null);
  }
});
