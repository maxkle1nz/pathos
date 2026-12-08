import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  archiveMission,
  detectQuotaErrorInLog,
  evaluateMission,
  getMissionStatus,
  MISSION_SCHEMA,
  startMission,
  waitForMissions,
} from "../bin/mission.mjs";

const execFileAsync = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;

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
    [["mission", "--help"], "pathos mission <start|status|wait|done>"],
    [["mission", "start", "--help"], "pathos mission start --id <slug>"],
    [["mission", "status", "-h"], "pathos mission status [<id>...]"],
    [["mission", "wait", "--help"], "pathos mission wait <id>..."],
    [["mission", "done", "-h"], "pathos mission done <id>"],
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

  // Archive via mission done.
  const doneRes = runJson(["mission", "done", "wait-target", "--json"]);
  assert.equal(doneRes.schema, MISSION_SCHEMA);
  assert.equal(doneRes.archived, true);
  assert.equal(doneRes.mission.finalState, "DONE");

  const activeAfter = await getMissionStatus({ env });
  assert.equal(activeAfter.missions.length, 0);

  const allAfter = await getMissionStatus({ includeArchived: true, env });
  assert.equal(allAfter.missions.length, 1);
  assert.equal(allAfter.missions[0].state, "ARCHIVED");
});
