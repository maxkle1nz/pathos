import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const cli = join(root, "bin/pathos.mjs");
mkdirSync(join(root, ".pathos"), { recursive: true });
const temp = mkdtempSync(join(root, ".pathos/test-"));

function run(args, env = process.env) {
  return execFileSync(process.execPath, [cli, ...args], {
    windowsHide: true,
    cwd: root,
    env,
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
    windowsHide: true,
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
const excerptPath = join(temp, "excerpt.txt");
const responsePath = join(temp, "proposals.json");
const quote = "Idea: add a local preview.";
writeFileSync(excerptPath, "Synthetic notes.\n" + quote);

function propose(fixture, ...flags) {
  writeFileSync(responsePath, JSON.stringify(fixture));
  return spawnSync(process.execPath, [
    cli, "memory", "propose", "--file", excerptPath, "--response", responsePath, ...flags,
  ], { windowsHide: true, cwd: root, encoding: "utf8" });
}

for (const message of [{}, { content: null }, { content: "" }, { content: "  " }]) {
  const empty = propose({ choices: [{ finish_reason: "length", message }] }, "--max-output", "16000");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /empty content.*finish_reason="length".*Try:.*--max-output/);
}

const incomplete = propose({ choices: [{ finish_reason: "length", message: { content: '{"proposals":[' } }] });
assert.equal(incomplete.status, 1);
assert.match(incomplete.stderr, /invalid JSON.*finish_reason="length".*Try:.*--max-output/);

const idea = { kind: "idea", title: "Local preview", quote };
const mixed = propose({ proposals: [
  { kind: "test", title: "Invented result", quote: "The test passed." },
  null,
  idea,
  { ...idea, kind: "other" },
] });
assert.equal(mixed.status, 0, mixed.stderr);
assert.match(mixed.stderr, /Discarded 3 invalid proposal/);
const mixedResult = JSON.parse(mixed.stdout);
assert.deepEqual(mixedResult.proposals, [{ ...idea, line: 2, review: "pending" }]);
assert.equal(mixedResult.discarded, 3);
assert.equal(mixedResult.truncated, 0);

const many = Array.from({ length: 35 }, (_, index) => ({ ...idea, title: "Candidate " + (index + 1) }));
const bounded = propose({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ proposals: many }) } }] });
assert.equal(bounded.status, 0, bounded.stderr);
assert.match(bounded.stderr, /first 32 candidates and omitted 3 extra/);
const boundedResult = JSON.parse(bounded.stdout);
assert.deepEqual(boundedResult.proposals.map(({ title }) => title), many.slice(0, 32).map(({ title }) => title));
assert.equal(boundedResult.truncated, 3);
assert.equal(boundedResult.discarded, 0);

assert.match(run(["memory", "propose", "--help"]), /--max-output <tokens>/);
const invalidLimit = propose({ proposals: [idea] }, "--max-output");
assert.equal(invalidLimit.status, 1);
assert.match(invalidLimit.stderr, /--max-output must be a positive integer.*Try:/);
// fnd-14: a log that only quotes quota text must not mark a live mission DEAD.
const { detectQuotaErrorInLog, evaluateMission, startMission } = await import("../skill/bin/mission.mjs");
const quotaWs = join(temp, "quota-ws");
mkdirSync(quotaWs, { recursive: true });
const quoteLog = join(quotaWs, "quote.log");
writeFileSync(quoteLog, "Reading README: quota exceeded errors are retried\nerror handling for quota is documented\n");
const errorLog = join(quotaWs, "error.log");
writeFileSync(errorLog, JSON.stringify({ type: "error", message: "You've hit your usage limit" }) + "\n");
const quietAt = new Date(Date.now() - 10 * 60_000);
utimesSync(quoteLog, quietAt, quietAt);
utimesSync(errorLog, quietAt, quietAt);
if (detectQuotaErrorInLog(quoteLog) !== null) throw new Error("quoted quota text was read as an error");
if (!/usage limit/.test(detectQuotaErrorInLog(errorLog) ?? "")) throw new Error("structured quota error was missed");
const quotaEnv = { ...process.env, PATHOS_MEMORY_HOME: join(temp, "state") };
const quoteMission = startMission({ id: "quote-live", workspace: quotaWs, agent: "codex:" + process.pid, log: quoteLog, report: "REPORT.md" }, { cwd: quotaWs, env: quotaEnv });
const liveEval = await evaluateMission(quoteMission, { isPidAliveFn: () => true });
if (liveEval.state === "DEAD") throw new Error("live mission with quoted quota text was marked DEAD");
const errorMission = startMission({ id: "error-live", workspace: quotaWs, agent: "codex:" + process.pid, log: errorLog, report: "REPORT.md" }, { cwd: quotaWs, env: quotaEnv });
const errorLive = await evaluateMission(errorMission, { isPidAliveFn: () => true });
if (errorLive.state === "DEAD") throw new Error("live mission was marked DEAD by a quota error");

// agy shims and the PATH warning.
const { agyPathWarning, agyShimBodies, writeAgyShims } = await import("../skill/bin/pathos-shims.mjs");
const shimDir = join(temp, "shims");
const agyPy = join(root, "skill/agy/agy.py");
writeAgyShims(shimDir, agyPy);
for (const name of ["agy", "agy.cmd"]) if (!existsSync(join(shimDir, name))) throw new Error("missing shim " + name);
const bodies = agyShimBodies(agyPy);
if (!bodies["agy.cmd"].includes("py -3") || !bodies.agy.includes("python3")) throw new Error("agy shim does not look for python");
const sep = process.platform === "win32" ? ";" : ":";
if (!agyPathWarning({ env: { PATH: "" } })?.includes("--shim-dir")) throw new Error("doctor did not warn about agy off PATH");
if (agyPathWarning({ env: { PATH: shimDir + sep } }) !== null) throw new Error("doctor warned although agy is on PATH");
const memoryHome = join(temp, "pool-memory");
const fixtureBin = join(temp, "child.mjs");
const poolConfig = join(temp, "pool.json");
const workspace = join(temp, "workspace");
mkdirSync(workspace);
const env = {
  ...process.env,
  PATHOS_MEMORY_HOME: memoryHome,
  PATHOS_POOL_CONFIG: poolConfig,
  PATHOS_POOL_STATE: join(temp, "pool-state.json"),
  PATHOS_POOL_CODEX_BIN: fixtureBin,
  PATHOS_POOL_CLAUDE_BIN: fixtureBin,
  PATHOS_MISSION: "inherited-mission",
  LOCALAPPDATA: join(temp, "localappdata"),
  CEREBRAS_API_KEY: "",
  PATHOS_CEREBRAS_MOCK: "",
  PATHOS_USAGE_RATES: join(temp, "no-rates-override.json"),
  POOL_CONTA: "",
};
const future = Math.floor(Date.now() / 1000) + 3600;
function codexAccount(name, used, flags = {}) {
  const { expired = false, ...accountFlags } = flags;
  const home = join(temp, "codex-" + name);
  mkdirSync(join(home, "sessions"), { recursive: true });
  writeFileSync(join(home, "auth.json"), "{}");
  writeFileSync(join(home, "sessions", "rollout-quota.jsonl"), JSON.stringify({
    type: "event_msg", payload: { type: "token_count", rate_limits: {
      primary: { used_percent: used, window_minutes: 300, resets_at: expired ? 1 : future },
    } },
  }) + "\n");
  return { name, home, ...accountFlags };
}
const model = "gpt-6.2-sol";
const codex = [
  codexAccount("a", 59),
  codexAccount("b", 12, { models: [model] }),
  codexAccount("stale", 1, { expired: true }),
  codexAccount("reserve", 2, { reserve: true }),
  codexAccount("manual", 3, { manual: true }),
];
const claudeHome = join(temp, "claude-fixture");
mkdirSync(claudeHome);
writeFileSync(join(claudeHome, ".credentials.json"), "{}");
writeFileSync(poolConfig, JSON.stringify({ codex, claude: [{ name: "fixture", home: claudeHome }] }));
const sessionId = "00000000-0000-4000-8000-000000000001";
const missions = join(memoryHome, "missions");
const archive = join(missions, "archive");
writeFileSync(fixtureBin, `
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
// The pool appends the guard block to the prompt, so match prompts by their first line.
const args = process.argv.slice(2).map((arg) => arg.split(String.fromCharCode(10))[0]);
if (args.includes("--version")) {
  console.log("fixture 1.0");
  process.exit(0);
}
const mission = process.env.PATHOS_MISSION ?? null;
const activePath = mission && join(${JSON.stringify(missions)}, mission + ".json");
for (let i = 0; activePath && !existsSync(activePath) && i < 100; i++) await setTimeout(10);
const active = activePath && existsSync(activePath) ? JSON.parse(readFileSync(activePath, "utf8")) : null;
const session = ${JSON.stringify(sessionId)};
console.log(JSON.stringify({ pid: process.pid, activePid: active?.agent.pid ?? null, mission }));
if (args.includes("claude-fixture")) {
  console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
  process.stdout.write(JSON.stringify({
    type: "result", session_id: session, total_cost_usd: 0.01,
    usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 10 },
    modelUsage: { "claude-sonnet-4-6": {} },
  }));
} else {
  const quotaPath = join(process.env.CODEX_HOME, "sessions", "rollout-quota.jsonl");
  const quota = JSON.parse(readFileSync(quotaPath, "utf8").trim().split("\\n").at(-1));
  quota.payload.rate_limits.primary.used_percent += 3;
  appendFileSync(quotaPath, JSON.stringify(quota) + "\\n");
  console.log(JSON.stringify({ type: "thread.started", thread_id: session }));
  if (args.includes("guard-fixture")) {
    // A destructive command the agent "ran": the pool must file it in the inbox (nothing is executed here).
    console.log(JSON.stringify({ type: "item.started", item: { id: "item_1", type: "command_execution", command: ${JSON.stringify(`git worktree remove --force ${JSON.stringify(join(parse(root).root, "pathos-guard-fixture-elsewhere"))}`)} } }));
  }
  const usage = { input_tokens: 1000, cached_input_tokens: 500, output_tokens: 200 };
  if (args.includes("native-fixture")) {
    const tokenCount = {
      type: "event_msg", timestamp: new Date().toISOString(),
      payload: { type: "token_count", info: {
        last_token_usage: { ...usage, reasoning_output_tokens: 30, total_tokens: 1200 },
        total_token_usage: { ...usage, input_tokens: 6000, output_tokens: 700, reasoning_output_tokens: 30, total_tokens: 6700 },
      } },
    };
    appendFileSync(join(process.env.CODEX_HOME, "sessions", "rollout-" + session + ".jsonl"), JSON.stringify(tokenCount) + "\\n");
  } else {
    process.stdout.write(JSON.stringify({ type: "turn.completed", usage }));
  }
}
if (args.includes("fail-fixture")) process.exitCode = 7;
`);

function runPool(tool, flags, args, status = 0) {
  // The fake Codex here is not the real sandbox; the pool refuses Codex on Windows without this flag.
  const uac = tool === "codex" && process.platform === "win32" ? ["--allow-windows-uac"] : [];
  const result = spawnSync(process.execPath, [cli, "pool", "run", tool, ...uac, "--account", tool === "codex" ? "b" : "fixture", ...flags, "--", ...args], {
    windowsHide: true,
    cwd: root, env, encoding: "utf8", timeout: 20_000,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, result.stderr);
  const announced = [...result.stderr.matchAll(/^\[missao\] (\S+) registrada automaticamente$/gm)].map((match) => match[1]);
  const child = JSON.parse(result.stdout.split("\n")[0]);
  return { announced, child };
}

const args = ["exec", "--json", "-m", model, "-C", workspace];
const auto = runPool("codex", [], [...args, "auto-fixture"]);
assert.deepEqual(auto.announced, [auto.child.mission]);
const archived = JSON.parse(readFileSync(join(archive, auto.child.mission + ".json"), "utf8"));
assert.equal(archived.finalState, "DONE");
assert.equal(archived.exitCode, 0);
assert.equal(archived.workspace, workspace);
assert.equal(archived.agent.pid, auto.child.pid);
assert.equal(auto.child.activePid, auto.child.pid);
assert.equal(archived.account.name, "b");
assert.equal(archived.model, model);
assert.equal(archived.sessionId, sessionId);
assert.equal(archived.usage.totalTokens, 1200);
assert.equal(archived.usage.costUsd, 0.00305);
assert.equal(archived.quotaDelta.primary, 3);
assert.ok(!existsSync(join(missions, archived.id + ".json")));
const history = JSON.parse(run(["mission", "plan", "--history", "--json"], env));
assert.equal(history.observed.find((entry) => entry.id === archived.id)?.tokens, 1200);

const countBeforeOptOut = readdirSync(archive).length;
const optedOut = runPool("codex", ["--no-mission"], [...args, "opt-out-fixture"]);
assert.deepEqual(optedOut.announced, []);
assert.equal(optedOut.child.mission, null);
assert.equal(readdirSync(archive).length, countBeforeOptOut);

const failed = runPool("codex", [], [...args, "fail-fixture"], 7);
assert.deepEqual(failed.announced, [failed.child.mission]);
assert.notEqual(failed.child.mission, archived.id);
const dead = JSON.parse(readFileSync(join(archive, failed.child.mission + ".json"), "utf8"));
assert.equal(dead.finalState, "DEAD");
assert.equal(dead.exitCode, 7);

run(["mission", "start", "--id", "explicit", "--workspace", workspace, "--report", join(workspace, "report.md"),
  "--agent", "codex:" + process.pid, "--account", "b", "--model", model], env);
const explicit = runPool("codex", ["--mission", "explicit", "--no-watch"], [...args, "explicit-fixture"]);
assert.deepEqual(explicit.announced, []);
assert.equal(explicit.child.mission, "explicit");
const active = JSON.parse(readFileSync(join(missions, "explicit.json"), "utf8"));
assert.equal(active.poolRun.account.name, "b");
assert.equal(active.poolRun.sessionId, sessionId);
assert.ok(!existsSync(join(archive, "explicit.json")));

const claude = runPool("claude", [], ["-p", "--output-format", "stream-json", "--verbose", "claude-fixture"]);
assert.deepEqual(claude.announced, [claude.child.mission]);
const claudeMission = JSON.parse(readFileSync(join(archive, claude.child.mission + ".json"), "utf8"));
assert.equal(claudeMission.workspace, root);
assert.equal(claudeMission.usage.totalTokens, 135);
assert.equal(claudeMission.usage.costUsd, 0.01);
assert.equal(claudeMission.model, "claude-sonnet-4-6");

run(["memory", "init", "pool-fixture"], env);
run(["role", "set", "delegador", "--session", sessionId, "--client", "codex"], env);
function sessionStart(session, hookEnv = env) {
  const hook = join(root, "skill/bin/memory-hook.mjs");
  const output = execFileSync(process.execPath, [hook, "codex"], {
    windowsHide: true,
    cwd: root, env: hookEnv, encoding: "utf8", timeout: 10_000, stdio: ["pipe", "pipe", "pipe"],
    input: JSON.stringify({ hook_event_name: "SessionStart", cwd: root, session_id: session }),
  }).trim();
  return output ? JSON.parse(output).hookSpecificOutput?.additionalContext ?? "" : "";
}
const card = sessionStart(sessionId).split("\n").filter((line) => /^(PATHOS · Despache|pathos pool run|Cota do pool)/.test(line));
if (process.platform === "win32") {
  // No Codex suggestion on Windows: the card falls to the Claude account.
  assert.equal(card[0], "PATHOS · Despache por pathos pool run");
  assert.match(card[1], /^pathos pool run claude --account /);
  assert.ok(!card.some((line) => line.includes("codex")));
} else assert.deepEqual(card, [
  "PATHOS · Despache por pathos pool run",
  'pathos pool run codex --account b -- exec --json -m gpt-6.2-sol "Descreva a tarefa"',
  "Cota do pool · codex/b · 76% livres na janela mais apertada (leitura local)",
]);
const guarded = spawnSync(process.execPath, [cli, "pool", "run", "codex", ...(process.platform === "win32" ? ["--allow-windows-uac"] : []), "--account", "b", "--no-mission", "--", ...args, "guard-fixture"], {
  windowsHide: true,
  cwd: root, env, encoding: "utf8", timeout: 20_000,
});
assert.equal(guarded.status, 0, guarded.stderr);
assert.match(guarded.stderr, /\[guarda\] 1 aviso\(s\) alto\(s\)/);
const guardItems = JSON.parse(run(["inbox", "list", "--all", "--json"], env)).items.filter((item) => /^guarda \[outside-worktree\]/.test(item.title));
assert.equal(guardItems.length, 1, JSON.stringify(guardItems));
assert.match(guardItems[0].title, /worktree remove --force/);
assert.equal(guardItems[0].kind, "review");

assert.doesNotMatch(sessionStart("another-session"), /Cota do pool/);
assert.doesNotMatch(sessionStart(sessionId, { ...env, PATHOS_POOL_CONFIG: join(temp, "unconfigured.json") }), /Cota do pool/);

const previousUsage = { input_tokens: 5000, output_tokens: 500, total_tokens: 5500 };
const previousTimestamp = new Date(Date.now() - 60_000).toISOString();
const previousEvents = [
  { type: "session_meta", timestamp: previousTimestamp, payload: { id: sessionId, cwd: workspace } },
  { type: "turn_context", timestamp: previousTimestamp, payload: { model } },
  { type: "event_msg", timestamp: previousTimestamp, payload: { type: "token_count", info: {
    last_token_usage: previousUsage, total_token_usage: previousUsage,
  } } },
];
writeFileSync(join(codex[1].home, "sessions", "rollout-" + sessionId + ".jsonl"), previousEvents.map((event) => JSON.stringify(event)).join("\n") + "\n");
const native = runPool("codex", [], [...args, "native-fixture"]);
const nativeMission = JSON.parse(readFileSync(join(archive, native.child.mission + ".json"), "utf8"));
assert.equal(nativeMission.usage.source, "telemetry");
assert.equal(nativeMission.usage.totalTokens, 1200);
assert.equal(nativeMission.usage.reasoningOutputTokens, 30);

rmSync(temp, { recursive: true, force: true });
console.log("PATHOS CLI ok (including memory record and checkpoint diagnostics)");
execFileSync(process.execPath, ["--test", "skill/test/session-close.test.mjs"], { windowsHide: true, cwd: root, stdio: "inherit" });
