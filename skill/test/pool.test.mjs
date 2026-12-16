import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readClaudeAccountQuota, saveQuota } from "../bin/usage-quota.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const poolModUrl = pathToFileURL(fileURLToPath(new URL("../bin/pool.mjs", import.meta.url))).href;
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];

// The pool refuses Codex on Windows without the UAC flag; these tests use a fake CLI, so pass it there.
const withUac = (args) => process.platform === "win32" && args[0] === "pool" && args[1] === "run" && args[2] === "codex"
  ? [...args.slice(0, 3), "--allow-windows-uac", ...args.slice(3)] : args;

function createSandbox(t, prefix = "pathos-pool-") {
  const base = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const memoryHome = join(base, "memory");
  const configPath = join(base, "pool", "accounts.json");
  const statePath = join(base, "pool", "state.json");
  const binDir = join(base, "fake-bin");
  const userHome = join(base, "home");
  const workDir = join(base, "work");
  mkdirSync(memoryHome, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(userHome, { recursive: true });
  mkdirSync(workDir, { recursive: true });

  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memoryHome,
    PATHOS_POOL_CONFIG: configPath,
    PATHOS_POOL_STATE: statePath,
    LOCALAPPDATA: join(base, "appdata"),
    HOME: userHome,
    USERPROFILE: userHome,
    PATH: `${binDir}${process.platform === "win32" ? ";" : ":"}${process.env.PATH || ""}`,
  };
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "POOL_CONTA", "PATHOS_POOL_CODEX_BIN", "PATHOS_POOL_CLAUDE_BIN"]) {
    delete env[key];
  }

  const runCli = (args, opts = {}) =>
    spawnSync(node, [...nodeArgs, cli, ...withUac(args)], {
      windowsHide: true,
      cwd: opts.cwd ?? workDir,
      env: { ...env, ...(opts.env ?? {}) },
      encoding: opts.encoding ?? "utf8",
    });

  return { base, memoryHome, configPath, statePath, binDir, userHome, workDir, env, runCli };
}

function writeCodexRollout(codexHome, relSubdir, filename, {
  sessionId,
  primaryUsed = 10,
  secondaryUsed = 20,
  resetsAt = Math.floor(Date.now() / 1000) + 3600,
  planType = "plus",
} = {}) {
  const dir = join(codexHome, "sessions", relSubdir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, filename);
  const lines = [
    JSON.stringify({ timestamp: new Date().toISOString(), type: "session_meta", payload: { id: sessionId, cwd: "." } }),
    JSON.stringify({
      timestamp: new Date().toISOString(),
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20, reasoning_output_tokens: 0, total_tokens: 120 },
          last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20, reasoning_output_tokens: 0, total_tokens: 120 },
        },
        rate_limits: {
          limit_id: "codex",
          plan_type: planType,
          primary: { used_percent: primaryUsed, window_minutes: 300, resets_at: resetsAt },
          secondary: { used_percent: secondaryUsed, window_minutes: 10080, resets_at: resetsAt + 86400 },
        },
      },
    }),
  ];
  writeFileSync(file, lines.join("\n") + "\n", "utf8");
  return file;
}

function installFakeCli(binDir, tool, scriptBody) {
  const jsPath = join(binDir, `fake-${tool}.mjs`);
  writeFileSync(jsPath, `import { writeFileSync as fakeReportWrite } from "node:fs";\nconst fakeOutputIndex = process.argv.indexOf("--output-last-message");\nif (fakeOutputIndex >= 0) fakeReportWrite(process.argv[fakeOutputIndex + 1], "relatorio falso\\n");\n` + scriptBody, "utf8");
  if (process.platform === "win32") {
    // Mimic npm's exact .cmd shim format so unwrapWindowsCmd is exercised without shell.
    const cmdPath = join(binDir, `${tool}.cmd`);
    writeFileSync(
      cmdPath,
      `@ECHO off\r\n"%_prog%"  "%dp0%\\fake-${tool}.mjs" %*\r\n`,
      "utf8",
    );
    return cmdPath;
  }
  const shPath = join(binDir, tool);
  writeFileSync(shPath, `#!/usr/bin/env node\nimport ${JSON.stringify(pathToFileURL(jsPath).href)};\n`, { mode: 0o755 });
  return shPath;
}

test("failed provider refuses automatic selection until an explicit successful run", (t) => {
  const box = createSandbox(t);
  const home = join(box.base, "claude-refusal");
  mkdirSync(home);
  writeFileSync(join(home, ".credentials.json"), "{}");
  assert.equal(box.runCli(["pool", "add", "claude", "a", "--home", home]).status, 0);
  const line = "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at example.invalid";
  installFakeCli(box.binDir, "claude", "console.log(" + JSON.stringify(line) + "); process.exitCode = 1;");
  const attempt = (...options) => box.runCli(["pool", "run", "claude", "--no-mission", ...options, "--", "-p", "fixture", "--model", "sonnet"]);
  const failed = attempt();
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /assinatura indisponível/);
  const state = () => JSON.parse(readFileSync(box.statePath, "utf8")).claude.a;
  assert.ok(state().providerRefusal);
  assert.ok(!JSON.stringify(state()).includes("example.invalid"));
  installFakeCli(box.binDir, "claude", 'console.log("ok from fixture")');
  assert.notEqual(attempt().status, 0);
  const retry = attempt("--account", "a");
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(state().providerRefusal, undefined);
  assert.equal(attempt().status, 0);
});

test("pool help and subcommand --help respond cleanly", (t) => {
  const box = createSandbox(t);
  for (const args of [
    ["pool", "--help"],
    ["pool", "status", "--help"],
    ["pool", "add", "--help"],
    ["pool", "import", "--help"],
    ["pool", "setup", "--help"],
    ["pool", "login", "--help"],
    ["pool", "env", "--help"],
    ["pool", "run", "--help"],
    ["pool", "rules", "--help"],
    ["mission", "handoff", "--help"],
  ]) {
    const res = box.runCli(args);
    assert.equal(res.status, 0, `${args.join(" ")} failed: ${res.stderr}`);
    assert.match(res.stdout, /Usage:/);
  }
});

test("Codex checks repository, identity, status and captures read-only report", (t) => {
  const box = createSandbox(t);
  const home = join(box.base, "codex-a");
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "auth.json"), "a");
  box.runCli(["pool", "add", "codex", "a", "--home", home]);
  const calls = join(box.base, "calls.jsonl");
  installFakeCli(box.binDir, "codex", `
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
`);
  const outside = box.runCli(["pool", "run", "codex", "--no-mission", "--report", "report.md", "--", "exec", "review"]);
  assert.equal(outside.status, 0, outside.stderr);
  assert.match(outside.stderr, /--skip-git-repo-check/);
  assert.equal(readFileSync(join(box.workDir, "report.md"), "utf8"), "relatorio falso\n");
  assert.ok(JSON.parse(readFileSync(calls, "utf8").trim()).includes("--skip-git-repo-check"));
  rmSync(calls);
  const repo = join(box.base, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init"], { cwd: repo, stdio: "ignore" });
  const inside = box.runCli(["pool", "run", "codex", "--no-mission", "--", "exec", "-C", repo, "-s", "workspace-write", "work"], { env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(box.base, "missing") } });
  assert.equal(inside.status, 0, inside.stderr);
  assert.match(inside.stderr, /user\.name.*ausente/);
  assert.match(inside.stderr, /user\.email.*ausente/);
  assert.match(inside.stderr, /delegador faz o commit/);
  assert.match(inside.stderr, /git status --short/);
  assert.ok(!JSON.parse(readFileSync(calls, "utf8").trim()).includes("--skip-git-repo-check"));
});

test("paid accounts require explicit opt-in", async (t) => {
  const box = createSandbox(t), home = join(box.base, "paid");
  mkdirSync(home, { recursive: true }); writeFileSync(join(home, "auth.json"), "sentinel");
  const pool = await import(poolModUrl);
  const config = { codex: [{ name: "api", home, paid: true }], claude: [] };
  assert.deepEqual(pool.selectAccountOrder("codex", [], { config, state: {}, env: box.env }).order, []);
  assert.equal(pool.selectAccountOrder("codex", [], { config, state: {}, env: box.env, allowPaid: true }).order[0].name, "api");
});

test("exhausted client reports another free client and paid opt-in", (t) => {
  const box = createSandbox(t), ch = join(box.base, "claude-b"), cx = join(box.base, "codex-c");
  mkdirSync(ch, { recursive: true }); mkdirSync(cx, { recursive: true });
  writeFileSync(join(ch, ".credentials.json"), ""); writeFileSync(join(cx, "auth.json"), "sentinel");
  writeCodexRollout(cx, "2026/12/08", "rollout.jsonl", { sessionId: "11111111-1111-4111-8111-111111111111", primaryUsed: 8, secondaryUsed: 8 });
  assert.equal(box.runCli(["pool", "add", "claude", "b", "--home", ch]).status, 0);
  assert.equal(box.runCli(["pool", "add", "codex", "c", "--home", cx]).status, 0);
  mkdirSync(join(box.base, "pool"), { recursive: true });
  writeFileSync(box.statePath, JSON.stringify({ claude: { b: Math.floor(Date.now()/1000)+3600 }, codex: {} }));
  const result = box.runCli(["pool", "run", "claude", "--no-mission", "--", "-p", "hello"]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /codex\/c/); assert.match(result.stderr, /--allow-paid/);
});

test("ranking order, manual-only, models, teto, and paid-last rules", async (t) => {
  const box = createSandbox(t);
  const homes = {
    a: join(box.base, "codex-a"),
    b: join(box.base, "codex-b"),
    c: join(box.base, "codex-c"),
    d: join(box.base, "codex-d"),
    api: join(box.base, "codex-api"),
  };
  for (const h of Object.values(homes)) {
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, "auth.json"), "sentinel", "utf8");
  }

  // a: 60% used, b: 15% used (should win!), c: 40% used, d: manual + models + teto 50, api: paid.
  writeCodexRollout(homes.a, "2026/12/08", "rollout-a.jsonl", { sessionId: "11111111-1111-4111-8111-111111111111", primaryUsed: 60, secondaryUsed: 30 });
  writeCodexRollout(homes.b, "2026/12/08", "rollout-b.jsonl", { sessionId: "22222222-2222-4222-8222-222222222222", primaryUsed: 15, secondaryUsed: 10 });
  writeCodexRollout(homes.c, "2026/12/08", "rollout-c.jsonl", { sessionId: "33333333-3333-4333-8333-333333333333", primaryUsed: 40, secondaryUsed: 20 });
  writeCodexRollout(homes.d, "2026/12/08", "rollout-d.jsonl", { sessionId: "44444444-4444-4444-8444-444444444444", primaryUsed: 10, secondaryUsed: 5, planType: "free" });

  assert.equal(box.runCli(["pool", "add", "codex", "a", "--home", homes.a]).status, 0);
  assert.equal(box.runCli(["pool", "add", "codex", "b", "--home", homes.b]).status, 0);
  assert.equal(box.runCli(["pool", "add", "codex", "c", "--home", homes.c]).status, 0);
  assert.equal(box.runCli(["pool", "add", "codex", "d", "--home", homes.d, "--manual", "--models", "gpt-6-luna", "--teto", "50"]).status, 0);
  assert.equal(box.runCli(["pool", "add", "codex", "api", "--home", homes.api, "--paid", "--key", "openai-api-key"]).status, 0);

  const pool = await import(poolModUrl);
  const config = pool.loadPoolConfig(box.env);
  const state = pool.loadPoolState(box.env);

  // Automatic selection picks b (15%), excludes manual d, puts paid api last.
  const auto = pool.selectAccountOrder("codex", ["exec", "hello"], { config, state, env: box.env, allowPaid: true });
  assert.deepEqual(auto.order.map((x) => x.name), ["b", "c", "a", "api"]);

  // Requesting d without model injects gpt-6-luna and selects ONLY d.
  const manualNoModel = pool.selectAccountOrder("codex", ["exec", "hello"], { config, state, wantAccount: "d", env: box.env });
  assert.deepEqual(manualNoModel.order.map((x) => x.name), ["d"]);
  assert.deepEqual(manualNoModel.childArgs, ["exec", "-m", "gpt-6-luna", "hello"]);

  // Requesting d with disallowed model returns empty order.
  const manualBadModel = pool.selectAccountOrder("codex", ["exec", "-m", "gpt-6-sol", "hello"], { config, state, wantAccount: "d", env: box.env });
  assert.deepEqual(manualBadModel.order, []);

  // When d hits teto (50%), it is refused even when requested by name.
  writeCodexRollout(homes.d, "2026/12/08", "rollout-d-high.jsonl", { sessionId: "44444444-4444-4444-8444-444444444445", primaryUsed: 55, secondaryUsed: 10 });
  let errOut = "";
  const atTeto = pool.selectAccountOrder("codex", ["exec", "hello"], {
    config,
    state,
    wantAccount: "d",
    env: box.env,
    stderr: { write: (s) => { errOut += s; } },
  });
  assert.deepEqual(atTeto.order, []);
  assert.match(errOut, /teto de 50%/);

  // When all non-paid accounts are marked exhausted, paid account is still before blocked accounts.
  const future = Math.floor(Date.now() / 1000) + 1800;
  const blockedState = { codex: { a: future, b: future, c: future }, claude: {} };
  const paidOrder = pool.selectAccountOrder("codex", ["exec", "hello"], { config, state: blockedState, env: box.env, allowPaid: true });
  assert.equal(paidOrder.order[0].name, "api");
  assert.deepEqual(paidOrder.order.map((x) => x.name), ["api"]);

  // POOL_CONTA prefers a non-manual account while keeping the rest as fallback.
  const preferredOrder = pool.selectAccountOrder("codex", ["exec", "hello"], { config, state, wantAccount: "c", env: box.env, allowPaid: true });
  assert.deepEqual(preferredOrder.order.map((x) => x.name), ["c", "b", "a", "api"]);
});

test("reserve flags keep account settings and put the automatic fallback before paid accounts", (t) => {
  const box = createSandbox(t);
  const add = (name, ...flags) => {
    const result = box.runCli(["pool", "add", "claude", name, ...flags, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).account;
  };
  const reserveHome = join(box.base, "custom-claude-home");
  const original = add("a", "--home", reserveHome, "--teto", "80");
  const reserved = add("a", "--reserve");
  assert.deepEqual(reserved, { ...original, reserve: true });
  const regular = add("b");
  const paid = add("api", "--paid");
  for (const account of [reserved, regular, paid]) {
    mkdirSync(account.home, { recursive: true });
    writeFileSync(join(account.home, ".credentials.json"), "");
  }

  const status = box.runCli(["pool", "status"]);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /claude\/a:.*\[reservada\]/);

  // Each fake CLI attempt reports exhaustion so pool run exercises the whole fallback order.
  const stub = installFakeCli(box.binDir, "claude", `console.error("usage limit"); process.exit(1);`);
  const result = box.runCli(["pool", "run", "claude", "--allow-paid", "--", "-p", "hello"], {
    env: { PATHOS_POOL_CLAUDE_BIN: stub },
  });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual([...result.stderr.matchAll(/\[pool\] claude na conta (\S+)/g)].map((match) => match[1]), ["b", "a", "api"]);
  assert.deepEqual(add("a", "--no-reserve"), original);
  assert.doesNotMatch(box.runCli(["pool", "status"]).stdout, /\[reservada\]/);
});

test("Claude pool ranking and status use independent account readings and reset only the expired window", async (t) => {
  const box = createSandbox(t);
  const pool = await import(poolModUrl);
  const nowSec = Math.floor(Date.now() / 1000);
  const nowMs = nowSec * 1000;
  const homes = ["a", "b", "c"].map((name) => join(box.base, `Claude-${name}`));
  for (const [index, name] of ["a", "b", "c"].entries()) {
    const dir = homes[index];
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".credentials.json"), "");
    const result = box.runCli(["pool", "add", "claude", name, "--home", dir]);
    assert.equal(result.status, 0, result.stderr);
  }

  for (const [dir, usedPercent, resetsAt] of [[homes[0], 95, nowSec + 3600], [homes[1], 30, nowSec + 7200]]) {
    saveQuota("claude", {
      five_hour: { usedPercent, windowMinutes: 300, resetsAt },
      seven_day: { usedPercent: 20, windowMinutes: 10080, resetsAt: nowSec + 86400 },
    }, { ...box.env, CLAUDE_CONFIG_DIR: dir });
  }

  const order = (time) => pool.selectAccountOrder("claude", ["-p", "hello"], {
    config: pool.loadPoolConfig(box.env), state: pool.loadPoolState(box.env), env: box.env, nowMs: time,
  }).order.map((account) => account.name);
  assert.deepEqual(order(nowMs), ["b", "c", "a"]);
  assert.deepEqual(order(nowMs + 3600 * 1000), ["a", "b", "c"]);

  const report = pool.collectPoolStatus({ env: box.env, nowMs: nowMs + 3600 * 1000 });
  const [a, b, c] = report.accounts;
  assert.deepEqual([a.quota.primary.usedPercent, a.quota.secondary.usedPercent, b.quota.primary.usedPercent], [0, 20, 30]);
  assert.equal(c.quotaStatus, "sem leitura");
  assert.match(pool.formatPoolStatus(report), /claude\/a:.*5h=0% {2}semana=20% \(vira /);
  saveQuota("claude", { five_hour: { usedPercent: 100, windowMinutes: 300, resetsAt: nowSec + 3600 } }, { ...box.env, CLAUDE_CONFIG_DIR: homes[1] });
  assert.deepEqual(order(nowMs), ["c", "a"]);
});

test("Codex pool uses the account-wide reset and clears the expired window in status and ranking", async (t) => {
  const box = createSandbox(t);
  const pool = await import(poolModUrl);
  const nowMs = Math.floor(Date.now() / 1000) * 1000;
  const home = join(box.base, "codex-a");
  const filename = writeCodexRollout(home, "2026/12/08", "rollout-codex-reset.jsonl", {
    primaryUsed: 95, secondaryUsed: 21, resetsAt: nowMs / 1000,
  });
  const original = JSON.parse(readFileSync(filename, "utf8").trim().split("\n").at(-1));
  const scoped = structuredClone(original);
  scoped.payload.rate_limits.limit_id = "codex-model";
  scoped.payload.rate_limits.primary.resets_at += 3600;
  writeFileSync(filename, readFileSync(filename, "utf8") + JSON.stringify(scoped) + "\n");
  writeFileSync(join(home, "auth.json"), "");
  const otherHome = join(box.base, "codex-b");
  mkdirSync(otherHome);
  writeFileSync(join(otherHome, "auth.json"), "");
  pool.savePoolConfig({ codex: [{ name: "a", home }, { name: "b", home: otherHome }] }, box.env);

  const config = pool.loadPoolConfig(box.env);
  const order = (time) => pool.rankAccounts("codex", config, {}, { nowMs: time, env: box.env }).map((account) => account.name);
  assert.deepEqual(order(nowMs - 1000), ["b", "a"]);
  assert.deepEqual(order(nowMs), ["a", "b"]);
  const report = pool.collectPoolStatus({ env: box.env, nowMs });
  const quota = report.accounts[0].quota;
  assert.equal(quota.primary.usedPercent, 0);
  assert.equal(quota.secondary.usedPercent, 21);
  assert.match(pool.formatPoolStatus(report), /codex\/a:.*5h=0% {2}semana=21% \(vira /);
});

test("POOL_CONTA works via CLI, non-quota errors do not switch, and --mission enriches resume continuation", (t) => {
  const box = createSandbox(t);
  const repoDir = join(box.base, "repo-res");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init"], { cwd: repoDir, stdio: "ignore" });
  box.runCli(["mission", "start", "--id", "m-resume", "--workspace", repoDir, "--agent", "codex:100", "--report", "REPORT.md"]);

  const homeA = join(box.base, "codex-a");
  const homeB = join(box.base, "codex-b");
  mkdirSync(homeA, { recursive: true });
  mkdirSync(homeB, { recursive: true });
  writeFileSync(join(homeA, "auth.json"), "a", "utf8");
  writeFileSync(join(homeB, "auth.json"), "b", "utf8");

  box.runCli(["pool", "add", "codex", "a", "--home", homeA]);
  box.runCli(["pool", "add", "codex", "b", "--home", homeB]);

  const callsLog = join(box.base, "extra-calls.jsonl");
  const sessionId = "eeeeeeee-1111-4222-8333-ffffffffffff";
  installFakeCli(box.binDir, "codex", `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.CODEX_HOME;
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ home, argv }) + "\\n");

if (argv.some((a) => a.startsWith("fail-non-quota"))) {
  process.stderr.write("syntax error in prompt\\n");
  process.exit(2);
}

if (home === ${JSON.stringify(homeB)} && !argv.includes("resume")) {
  const sessDir = join(home, "sessions", "2026", "12", "08");
  mkdirSync(sessDir, { recursive: true });
  writeFileSync(
    join(sessDir, "rollout-2026-12-08T19-55-00-" + ${JSON.stringify(sessionId)} + ".jsonl"),
    JSON.stringify({ type: "session_meta", payload: { id: ${JSON.stringify(sessionId)} } }) + "\\n",
    "utf8",
  );
  process.stderr.write("ERROR: limit reached\\n");
  process.exit(1);
}
process.stdout.write("done\\n");
`);

  // Non-quota failure must NOT switch accounts.
  const nonQuota = box.runCli(["pool", "run", "codex", "--", "exec", "fail-non-quota"]);
  assert.equal(nonQuota.status, 2);
  let calls = readFileSync(callsLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(calls.length, 1);

  // POOL_CONTA=b runs b first, exhausts, copies session to a, resumes with mission firstAction.
  const res = box.runCli(
    ["pool", "run", "codex", "--mission", "m-resume", "--no-watch", "--", "exec", "normal task"],
    { env: { POOL_CONTA: "b" } },
  );
  assert.equal(res.status, 0, res.stderr);
  calls = readFileSync(callsLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(calls.length, 3);
  assert.equal(calls[1].home, homeB);
  assert.equal(calls[2].home, homeA);
  assert.equal(calls[2].argv[0], "exec");
  assert.equal(calls[2].argv[1], "resume");
  assert.ok(calls[2].argv.includes(sessionId));
  assert.match(calls[2].argv.join(" "), /A conta anterior esgotou a cota\. Continue exatamente de onde parou\./);
  assert.match(calls[2].argv.join(" "), /Primeira ação \(m-resume\):/);
});

test("codex exhaustion switches account, copies rollout, preserves raw bytes, and resumes with exact id", (t) => {
  const box = createSandbox(t);
  const homeA = join(box.base, "codex-a");
  const homeB = join(box.base, "codex-b");
  mkdirSync(homeA, { recursive: true });
  mkdirSync(homeB, { recursive: true });
  writeFileSync(join(homeA, "auth.json"), "a-cred", "utf8");
  writeFileSync(join(homeB, "auth.json"), "b-cred", "utf8");

  // Give a lower usage so a is tried first, b second.
  const pastReset = Math.floor(Date.now() / 1000) - 60;
  writeCodexRollout(homeA, "2026/12/07", "rollout-old-a.jsonl", { sessionId: "00000000-0000-4000-8000-000000000001", primaryUsed: 80, resetsAt: pastReset });
  writeCodexRollout(homeB, "2026/12/07", "rollout-old-b.jsonl", { sessionId: "00000000-0000-4000-8000-000000000002", primaryUsed: 25 });

  box.runCli(["pool", "add", "codex", "a", "--home", homeA]);
  box.runCli(["pool", "add", "codex", "b", "--home", homeB]);

  const callsLog = join(box.base, "codex-calls.jsonl");
  const sessionId = "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb";
  installFakeCli(box.binDir, "codex", `
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.CODEX_HOME;
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ home, argv, cwd: process.cwd() }) + "\\n");

if (home === ${JSON.stringify(homeA)}) {
  const sessDir = join(home, "sessions", "2026", "12", "08");
  mkdirSync(sessDir, { recursive: true });
  writeFileSync(
    join(sessDir, "rollout-2026-12-08T19-50-00-" + ${JSON.stringify(sessionId)} + ".jsonl"),
    JSON.stringify({ type: "session_meta", payload: { id: ${JSON.stringify(sessionId)}, cwd: process.cwd() } }) + "\\n",
    "utf8",
  );
  process.stdout.write(Buffer.from("progresso → metade\\n", "utf8"));
  process.stderr.write("ERROR: You've hit your usage limit. Try again later.\\n");
  process.exit(1);
}

const expectedCopied = join(home, "sessions", "2026", "12", "08", "rollout-2026-12-08T19-50-00-" + ${JSON.stringify(sessionId)} + ".jsonl");
if (!existsSync(expectedCopied)) {
  process.stderr.write("missing copied rollout\\n");
  process.exit(2);
}
process.stdout.write(Buffer.from("concluido → ok\\n", "utf8"));
process.exit(0);
`);

  const res = box.runCli(
    ["pool", "run", "codex", "--", "exec", "-m", "gpt-6", "-C", box.workDir, "-s", "workspace-write", "--skip-git-repo-check", "fazer tarefa"],
    { encoding: null },
  );
  assert.equal(res.status, 0, res.stderr.toString("utf8"));
  // Raw UTF-8 arrow bytes passed through without cp1252 corruption.
  const stdoutBuf = res.stdout;
  assert.ok(stdoutBuf.includes(Buffer.from("progresso → metade", "utf8")));
  assert.ok(stdoutBuf.includes(Buffer.from("concluido → ok", "utf8")));

  const calls = readFileSync(callsLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].home, homeA);
  assert.equal(calls[1].home, homeB);
  assert.deepEqual(calls[1].argv, [
    "exec",
    "resume",
    "-m",
    "gpt-6",
    "-c",
    'sandbox_mode="workspace-write"',
    "--skip-git-repo-check",
    sessionId,
    "A conta anterior esgotou a cota. Continue exatamente de onde parou.",
  ]);
  assert.ok(existsSync(join(homeB, "sessions", "2026", "12", "08", `rollout-2026-12-08T19-50-00-${sessionId}.jsonl`)));
});

test("claude exhaustion copies project session jsonl and runs claude -p --resume <id>", (t) => {
  const box = createSandbox(t);
  const homeA = join(box.base, "claude-a");
  const homeB = join(box.base, "claude-b");
  mkdirSync(homeA, { recursive: true });
  mkdirSync(homeB, { recursive: true });
  writeFileSync(join(homeA, ".credentials.json"), "not-json-cred-a", "utf8");
  writeFileSync(join(homeB, ".credentials.json"), "not-json-cred-b", "utf8");

  box.runCli(["pool", "add", "claude", "a", "--home", homeA]);
  box.runCli(["pool", "add", "claude", "b", "--home", homeB]);

  const callsLog = join(box.base, "claude-calls.jsonl");
  const sessionId = "cccccccc-2222-4333-8444-dddddddddddd";
  installFakeCli(box.binDir, "claude", `
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const home = process.env.CLAUDE_CONFIG_DIR;
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ home, argv }) + "\\n");

if (home === ${JSON.stringify(homeA)}) {
  const projDir = join(home, "projects", "demo-proj");
  mkdirSync(projDir, { recursive: true });
  writeFileSync(
    join(projDir, ${JSON.stringify(sessionId)} + ".jsonl"),
    JSON.stringify({ type: "assistant", sessionId: ${JSON.stringify(sessionId)}, message: { model: "claude-sonnet" } }) + "\\n",
    "utf8",
  );
  process.stderr.write("Error: rate_limit_exceeded\\n");
  process.exit(1);
}

const copied = join(home, "projects", "demo-proj", ${JSON.stringify(sessionId)} + ".jsonl");
if (!existsSync(copied)) {
  process.stderr.write("missing claude transcript\\n");
  process.exit(3);
}
process.stdout.write("ok claude resumed\\n");
`);

  const res = box.runCli(["pool", "run", "claude", "--", "-p", "fazer algo", "--model", "sonnet"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /ok claude resumed/);

  const calls = readFileSync(callsLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].argv, [
    "-p",
    "--resume",
    sessionId,
    "--model",
    "sonnet",
    "A conta anterior esgotou a cota. Continue exatamente de onde parou.",
  ]);
  assert.ok(existsSync(join(homeB, "projects", "demo-proj", `${sessionId}.jsonl`)));
});

test("missing session restarts from scratch with stderr warning, and --mission injects handoff", (t) => {
  const box = createSandbox(t);
  const repoDir = join(box.base, "repo");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "init"], { cwd: repoDir, stdio: "ignore" });
  const reportFile = join(repoDir, "REPORT.md");

  assert.equal(
    box.runCli(["mission", "start", "--id", "m-pool", "--workspace", repoDir, "--agent", "codex:99999", "--report", "REPORT.md"]).status,
    0,
  );
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "step one"], { cwd: repoDir, stdio: "ignore" });

  const homeA = join(box.base, "codex-a");
  const homeB = join(box.base, "codex-b");
  mkdirSync(homeA, { recursive: true });
  mkdirSync(homeB, { recursive: true });
  writeFileSync(join(homeA, "auth.json"), "a", "utf8");
  writeFileSync(join(homeB, "auth.json"), "b", "utf8");
  // Pre-existing untouched rollout in A must NOT be falsely treated as created during this run.
  writeCodexRollout(homeA, "2026/12/08", "rollout-old.jsonl", { sessionId: "99999999-9999-4999-8999-999999999999", primaryUsed: 10 });
  writeCodexRollout(homeB, "2026/12/08", "rollout-b.jsonl", { sessionId: "88888888-8888-4888-8888-888888888888", primaryUsed: 20 });

  box.runCli(["pool", "add", "codex", "a", "--home", homeA]);
  box.runCli(["pool", "add", "codex", "b", "--home", homeB]);

  const callsLog = join(box.base, "restart-calls.jsonl");
  installFakeCli(box.binDir, "codex", `
import { appendFileSync } from "node:fs";
const home = process.env.CODEX_HOME;
const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ home, argv }) + "\\n");
if (home === ${JSON.stringify(homeA)}) {
  process.stderr.write("quota exceeded\\n");
  process.exit(1);
}
process.stdout.write("restarted ok\\n");
`);

  const res = box.runCli(["pool", "run", "codex", "--mission", "m-pool", "--", "exec", "implement feature"], { cwd: repoDir });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /sem sessão para retomar; recomeçando/);

  const calls = readFileSync(callsLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].argv[0], "exec");
  assert.notEqual(calls[1].argv[1], "resume");
  assert.match(calls[1].argv.join(" "), /Handoff de Missão: m-pool/);
  assert.match(calls[1].argv.join(" "), /step one/);
  assert.ok(existsSync(join(box.memoryHome, "missions", "m-pool.handoff.md")));
  assert.equal(readFileSync(reportFile, "utf8"), "relatorio falso\n");
});

test("state lock serializes concurrent updates and recovers from stale lock", async (t) => {
  const box = createSandbox(t);
  const runMarkScript = (tool, name, until) =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(
        node,
        [
          ...nodeArgs,
          "--input-type=module",
          "-e",
          `import { markAccountExhausted } from ${JSON.stringify(poolModUrl)}; await markAccountExhausted(${JSON.stringify(tool)}, ${JSON.stringify(name)}, ${until});`,
        ],
        { env: box.env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stderr = "";
      child.stderr.on("data", (d) => { stderr += d; });
      child.on("close", (code) => (code === 0 ? resolvePromise() : rejectPromise(new Error(stderr || `exit ${code}`))));
    });

  await Promise.all([
    runMarkScript("codex", "a", 1111111111),
    runMarkScript("codex", "b", 2222222222),
  ]);

  const saved = JSON.parse(readFileSync(box.statePath, "utf8"));
  assert.equal(saved.codex.a, 1111111111);
  assert.equal(saved.codex.b, 2222222222);
  assert.equal(existsSync(`${box.statePath}.lock`), false);

  // Stale lock recovery (even if pid is current process, old createdAt breaks the lock).
  const pool = await import(poolModUrl);
  writeFileSync(`${box.statePath}.lock`, JSON.stringify({ pid: process.pid, createdAt: Date.now() - 30_000, token: "stale" }), "utf8");
  await pool.markAccountExhausted("claude", "a", 3333333333, { env: box.env, staleMs: 100 });
  const afterStale = JSON.parse(readFileSync(box.statePath, "utf8"));
  assert.equal(afterStale.claude.a, 3333333333);
  assert.equal(existsSync(`${box.statePath}.lock`), false);
});

test("setup mirrors config files and links skills/plugins without copying credentials", (t) => {
  const box = createSandbox(t);
  const mainHome = join(box.base, "codex-main");
  const subHome = join(box.base, "codex-b");
  mkdirSync(join(mainHome, "skills", "demo-skill"), { recursive: true });
  mkdirSync(join(mainHome, "plugins", "demo-plugin"), { recursive: true });
  writeFileSync(join(mainHome, "AGENTS.md"), "# Rules\n", "utf8");
  writeFileSync(join(mainHome, "config.toml"), "model = 'gpt-6'\n", "utf8");
  writeFileSync(join(mainHome, "fast.config.toml"), "fast = true\n", "utf8");
  writeFileSync(join(mainHome, "auth.json"), "SECRET_NEVER_COPY", "utf8");

  box.runCli(["pool", "add", "codex", "a", "--home", mainHome]);
  box.runCli(["pool", "add", "codex", "b", "--home", subHome]);

  const res = box.runCli(["pool", "setup", "codex", "b", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const parsed = JSON.parse(res.stdout);
  assert.equal(parsed.loggedIn, false);
  assert.equal(readFileSync(join(subHome, "AGENTS.md"), "utf8"), "# Rules\n");
  assert.equal(readFileSync(join(subHome, "config.toml"), "utf8"), "model = 'gpt-6'\n");
  assert.equal(readFileSync(join(subHome, "fast.config.toml"), "utf8"), "fast = true\n");
  assert.equal(existsSync(join(subHome, "auth.json")), false);
  assert.ok(lstatSync(join(subHome, "skills")).isSymbolicLink());
  assert.ok(lstatSync(join(subHome, "plugins")).isSymbolicLink());
});

test("status reads codex quota, shows claude 'sem leitura', and never reads credential file contents", (t) => {
  const box = createSandbox(t);
  const codexHome = join(box.base, "codex-a");
  const claudeHome = join(box.base, "claude-a");
  mkdirSync(codexHome, { recursive: true });
  mkdirSync(claudeHome, { recursive: true });
  // Intentionally invalid JSON + secret-like marker inside credential files; status must never parse/read them.
  writeFileSync(join(codexHome, "auth.json"), "{{{NOT_JSON_DO_NOT_READ_SECRET_XYZ", "utf8");
  writeFileSync(join(claudeHome, ".credentials.json"), "{{{NOT_JSON_DO_NOT_READ_CLAUDE", "utf8");

  const futureReset = Math.floor(Date.now() / 1000) + 7200;
  writeCodexRollout(codexHome, "2026/12/08", "rollout-status.jsonl", {
    sessionId: "55555555-5555-4555-8555-555555555555",
    primaryUsed: 34,
    secondaryUsed: 62,
    resetsAt: futureReset,
    planType: "plus",
  });

  box.runCli(["pool", "add", "codex", "a", "--home", codexHome]);
  box.runCli(["pool", "add", "claude", "a", "--home", claudeHome]);

  const jsonRes = box.runCli(["pool", "status", "--json"]);
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  assert.doesNotMatch(jsonRes.stdout, /DO_NOT_READ/);
  const report = JSON.parse(jsonRes.stdout);
  const codexAcc = report.accounts.find((x) => x.tool === "codex" && x.name === "a");
  const claudeAcc = report.accounts.find((x) => x.tool === "claude" && x.name === "a");

  assert.equal(codexAcc.loggedIn, true);
  assert.equal(codexAcc.plan, "plus");
  assert.equal(codexAcc.quota.primary.usedPercent, 34);
  assert.equal(codexAcc.quota.secondary.usedPercent, 62);
  assert.equal(claudeAcc.loggedIn, true);
  assert.equal(claudeAcc.quotaStatus, "sem leitura");

  const textRes = box.runCli(["pool", "status"]);
  assert.equal(textRes.status, 0, textRes.stderr);
  assert.match(textRes.stdout, /codex\/a:.*login=sim.*plano=plus.*5h=34%.*semana=62%/);
  assert.match(textRes.stdout, /claude\/a:.*login=sim.*cota=sem leitura/);
});

test("pool import migrates pool.py config and mission handoff writes package", (t) => {
  const box = createSandbox(t);
  const legacyFile = join(box.base, "contas-legacy.json");
  const homeA = join(box.base, "c-a");
  mkdirSync(homeA, { recursive: true });
  writeFileSync(join(homeA, "auth.json"), "x", "utf8");
  writeFileSync(legacyFile, JSON.stringify({
    codex: [
      { name: "a", home: homeA },
      { name: "d", home: join(box.base, "c-d"), manual: true, reserve: true, models: ["gpt-6-luna"], teto: 50 },
    ],
    claude: [
      { name: "api", home: join(box.base, "cl-api"), paid: true, key: "anthropic-api-key" },
    ],
  }), "utf8");

  const impRes = box.runCli(["pool", "import", legacyFile, "--json"]);
  assert.equal(impRes.status, 0, impRes.stderr);
  const imp = JSON.parse(impRes.stdout);
  assert.deepEqual(imp.imported, { codex: 2, claude: 1 });
  assert.equal(JSON.parse(readFileSync(box.configPath, "utf8")).codex[1].reserve, true);

  const envRes = box.runCli(["pool", "env", "codex", "--json"]);
  assert.equal(envRes.status, 0, envRes.stderr);
  assert.equal(JSON.parse(envRes.stdout).account, "a");

  // Mission handoff test.
  const repoDir = join(box.base, "repo-handoff");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "base"], { cwd: repoDir, stdio: "ignore" });

  assert.equal(
    box.runCli(["mission", "start", "--id", "handoff-demo", "--workspace", repoDir, "--agent", "codex:12345", "--report", "REPORT.md"]).status,
    0,
  );
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "--allow-empty", "-m", "feat: add pool"], { cwd: repoDir, stdio: "ignore" });

  const hoText = box.runCli(["mission", "handoff", "handoff-demo", "--to", "codex:b"]);
  assert.equal(hoText.status, 0, hoText.stderr);
  const expectedPath = join(box.memoryHome, "missions", "handoff-demo.handoff.md");
  assert.equal(hoText.stdout.trim(), expectedPath);
  const md = readFileSync(expectedPath, "utf8");
  assert.match(md, /Handoff de Missão: handoff-demo/);
  assert.match(md, /Destino:.*codex:b/);
  assert.match(md, /feat: add pool/);
  assert.match(md, /Primeira ação:/);

  const hoJson = box.runCli(["mission", "handoff", "handoff-demo", "--json"]);
  assert.equal(hoJson.status, 0, hoJson.stderr);
  const parsed = JSON.parse(hoJson.stdout);
  assert.equal(parsed.missionId, "handoff-demo");
  assert.equal(parsed.newCommits.length, 1);
  assert.equal(parsed.newCommits[0].subject, "feat: add pool");
});

test("old mtime sync skips overwriting newer destination file", (t) => {
  const box = createSandbox(t);
  const mainHome = join(box.base, "codex-main");
  const subHome = join(box.base, "codex-sub");
  mkdirSync(mainHome, { recursive: true });
  mkdirSync(subHome, { recursive: true });
  const src = join(mainHome, "AGENTS.md");
  const dst = join(subHome, "AGENTS.md");
  writeFileSync(src, "old main", "utf8");
  writeFileSync(dst, "newer sub", "utf8");
  const oldTime = new Date(Date.now() - 60_000);
  utimesSync(src, oldTime, oldTime);

  box.runCli(["pool", "add", "codex", "a", "--home", mainHome]);
  box.runCli(["pool", "add", "codex", "b", "--home", subHome]);
  const res = box.runCli(["pool", "setup", "codex", "b", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(dst, "utf8"), "newer sub");
});

test("envForAccount injects the API key only for key accounts and only when asked", async () => {
  const { envForAccount } = await import("../bin/pool.mjs");
  const base = { USERPROFILE: "C:/u", HOME: "C:/u", ANTHROPIC_API_KEY: "left-in-shell" };
  const readKey = (name) => (name === "anthropic-api-key" ? "sk-ant-test-0000000000" : "");
  const paid = { name: "api", home: "C:/u/.claude-api", key: "anthropic-api-key", paid: true };
  const sub = { name: "b", home: "C:/u/.claude-b" };
  assert.equal(envForAccount("claude", paid, base, { withKey: true, readKey }).ANTHROPIC_API_KEY, "sk-ant-test-0000000000");
  assert.equal(envForAccount("claude", sub, base, { withKey: true, readKey }).ANTHROPIC_API_KEY, undefined);
  assert.equal(envForAccount("claude", paid, base).ANTHROPIC_API_KEY, "left-in-shell"); // env/login paths never read the vault
  assert.throws(() => envForAccount("claude", { ...paid, key: "missing" }, base, { withKey: true, readKey }),
    /ausente no cofre.*pathos credentials set missing --clipboard/);
});

test("codex resume keeps the sandbox mode, since exec resume has no -s", async () => {
  const pool = await import(poolModUrl);
  const { args, cwdOverride } = pool.buildResumeArgs("codex",
    ["exec", "-m", "gpt-x", "-s", "workspace-write", "-c", 'approval_policy="never"', "-C", "D:/wt", "do it"], "sid-1", "continue");
  assert.equal(cwdOverride, "D:/wt");
  assert.ok(args.includes('sandbox_mode="workspace-write"'), args.join(" "));
  assert.ok(!args.includes("-s"));
  assert.ok(args.includes('approval_policy="never"'));
  assert.deepEqual(args.slice(-2), ["sid-1", "continue"]);
  const auto = pool.buildResumeArgs("codex", ["exec", "--full-auto", "x"], "sid-2", "c").args;
  assert.ok(auto.includes('sandbox_mode="workspace-write"'));
});

test("headless claude stream-json rate_limit_event becomes the account's quota reading", async (t) => {
  const box = createSandbox(t);
  const pool = await import(poolModUrl);
  const home = join(box.base, "claude-b");
  const line = JSON.stringify({ type: "rate_limit_event", rate_limit_info: { unifiedWindows: {
    five_hour: { utilization: 0.08, resetsAt: 1796793600 }, seven_day: { utilization: 0.13, resetsAt: 1797350400 } } } });
  assert.equal(pool.captureClaudeQuotaLine('{"type":"assistant"}', { home }, box.env), false);
  assert.equal(pool.captureClaudeQuotaLine(line, { home }, box.env, () => 1796790000000), true);
  const reading = readClaudeAccountQuota(home, box.env);
  assert.equal(reading.five_hour.usedPercent, 8);
  assert.equal(reading.seven_day.usedPercent, 13);
  assert.equal(reading.five_hour.resetsAt, 1796793600);
});

test("lean profile injects Claude flags once, keeps caller choices, and leaves Codex untouched", async () => {
  const { applyProfileArgs, LEAN_CLAUDE_TOOLS } = await import(poolModUrl);
  const lean = applyProfileArgs("claude", ["-p", "ok"], "enxuto");
  for (const flag of ["--strict-mcp-config", "--mcp-config", "--disable-slash-commands", "--tools", "--output-format", "--verbose"]) {
    assert.equal(lean.filter((a) => a === flag).length, 1, flag);
  }
  assert.equal(lean[lean.indexOf("--tools") + 1], LEAN_CLAUDE_TOOLS);
  assert.equal(lean[lean.indexOf("--output-format") + 1], "stream-json");
  assert.deepEqual(JSON.parse(readFileSync(lean[lean.indexOf("--mcp-config") + 1], "utf8")), { mcpServers: {} });
  assert.deepEqual(lean.slice(-2), ["-p", "ok"]);
  assert.ok(lean[lean.length - 3].startsWith("--"), "injected block ends on a flag, not on a variadic value");

  const caller = ["-p", "ok", "--tools", "Read", "--output-format=json", "--mcp-config", "x.json", "--strict-mcp-config"];
  const kept = applyProfileArgs("claude", caller, "enxuto");
  assert.deepEqual(kept, ["--disable-slash-commands", ...caller]);
  assert.equal(kept.includes("--verbose"), false);
  assert.deepEqual(applyProfileArgs("claude", ["-p", "ok"], "completo"), ["-p", "ok"]);
  assert.deepEqual(applyProfileArgs("codex", ["exec", "ok"], "enxuto"), ["exec", "ok"]);
});

test("pool run --profile lean reaches the CLI, survives resume, uses defaultProfile, and lands on the mission", async (t) => {
  const box = createSandbox(t);
  const homeA = join(box.base, "claude-a");
  const homeB = join(box.base, "claude-b");
  for (const h of [homeA, homeB]) {
    mkdirSync(h, { recursive: true });
    writeFileSync(join(h, ".credentials.json"), "x", "utf8");
  }
  box.runCli(["pool", "add", "claude", "a", "--home", homeA]);
  box.runCli(["pool", "add", "claude", "b", "--home", homeB]);
  const callsLog = join(box.base, "calls.jsonl");
  const sessionId = "eeeeeeee-2222-4333-8444-ffffffffffff";
  installFakeCli(box.binDir, "claude", `
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const home = process.env.CLAUDE_CONFIG_DIR;
appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify({ home, argv: process.argv.slice(2) }) + "\\n");
if (home === ${JSON.stringify(homeA)} && !process.env.NO_EXHAUST) {
  const dir = join(home, "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ${JSON.stringify(sessionId)} + ".jsonl"), JSON.stringify({ type: "assistant", sessionId: ${JSON.stringify(sessionId)} }) + "\\n");
  process.stderr.write("Error: rate_limit_exceeded\\n");
  process.exit(1);
}
process.stdout.write("ok\\n");
`);
  const { startMission } = await import(new URL("../bin/mission.mjs", import.meta.url).href);
  startMission({ id: "lean-run", workspace: box.workDir, agent: `codex:${process.pid}`, report: "r.md" }, { cwd: box.workDir, env: box.env });
  const missionPath = join(box.memoryHome, "missions", "lean-run.json");

  const res = box.runCli(["pool", "run", "claude", "--profile", "lean", "--mission", "lean-run", "--no-watch", "--", "-p", "ok"]);
  const calls = readFileSync(callsLog, "utf8").trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.ok(calls.length >= 1, res.stderr);
  assert.ok(calls[0].argv.includes("--disable-slash-commands"));
  assert.match(res.stderr, /perfil enxuto/);
  assert.equal(JSON.parse(readFileSync(missionPath, "utf8")).profile, "enxuto");
  assert.equal(calls.length, 2, `account a exhausts and the run resumes on b: ${res.stderr}`);
  assert.equal(calls[1].argv[1], "--resume");
  for (const flag of ["--strict-mcp-config", "--disable-slash-commands", "--tools", "--output-format", "--verbose", "--mcp-config"]) {
    assert.equal(calls[1].argv.filter((a) => a === flag).length, 1, `resume keeps ${flag}`);
  }

  const cfg = JSON.parse(readFileSync(box.configPath, "utf8"));
  writeFileSync(box.configPath, JSON.stringify({ ...cfg, defaultProfile: "lean" }), "utf8");
  rmSync(callsLog);
  rmSync(box.statePath, { force: true });
  const viaDefault = box.runCli(["pool", "run", "claude", "--account", "b", "--", "-p", "ok"], { env: { NO_EXHAUST: "1" } });
  assert.equal(viaDefault.status, 0, viaDefault.stderr);
  assert.ok(JSON.parse(readFileSync(callsLog, "utf8").trim()).argv.includes("--strict-mcp-config"));
  box.runCli(["pool", "add", "claude", "c", "--home", join(box.base, "claude-c")]);
  assert.equal(JSON.parse(readFileSync(box.configPath, "utf8")).defaultProfile, "enxuto", "add keeps defaultProfile");

  rmSync(callsLog);
  const full = box.runCli(["pool", "run", "claude", "--profile", "full", "--account", "b", "--", "-p", "ok"], { env: { NO_EXHAUST: "1" } });
  assert.equal(full.status, 0, full.stderr);
  const fullArgv = JSON.parse(readFileSync(callsLog, "utf8").trim()).argv;
  assert.equal(fullArgv.length, 2);
  assert.equal(fullArgv[0], "-p");
  assert.match(fullArgv[1], /^ok\n\n---\nO que o agente pode apagar ou matar/, "full profile adds only the guard block to the prompt");
  assert.notEqual(box.runCli(["pool", "run", "claude", "--profile", "turbo", "--", "-p", "ok"]).status, 0);
});

test("agent-only accounts get the agent rules instead of the global instructions, with a warned fallback", (t) => {
  const box = createSandbox(t);
  const main = join(box.base, "codex-main");
  const sub = join(box.base, "codex-b");
  const cMain = join(box.base, "claude-main");
  const cSub = join(box.base, "claude-b");
  for (const h of [main, sub, cMain, cSub]) mkdirSync(h, { recursive: true });
  writeFileSync(join(main, "AGENTS.md"), "# GLOBAL do dono\n", "utf8");
  writeFileSync(join(main, "config.toml"), "model = 'x'\n", "utf8");
  writeFileSync(join(cMain, "CLAUDE.md"), "# GLOBAL claude\n", "utf8");
  box.runCli(["pool", "add", "codex", "a", "--home", main]);
  box.runCli(["pool", "add", "codex", "b", "--home", sub, "--agent-only"]);
  box.runCli(["pool", "add", "claude", "a", "--home", cMain]);
  box.runCli(["pool", "add", "claude", "b", "--home", cSub]);
  const flagged = box.runCli(["pool", "add", "claude", "b", "--agent-only"]);
  assert.equal(flagged.status, 0, flagged.stderr);
  const saved = JSON.parse(readFileSync(box.configPath, "utf8"));
  assert.equal(saved.claude.find((a) => a.name === "b").home, cSub, "toggle keeps the home");
  assert.equal(saved.claude.find((a) => a.name === "b").agentOnly, true);

  const fallback = box.runCli(["pool", "setup", "codex", "b"]);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.match(fallback.stderr, /regras de agente ausentes/);
  assert.equal(readFileSync(join(sub, "AGENTS.md"), "utf8"), "# GLOBAL do dono\n");

  const init = box.runCli(["pool", "rules", "init"]);
  assert.equal(init.status, 0, init.stderr);
  const rulesPath = join(box.memoryHome, "pool", "agent-rules.md");
  assert.equal(box.runCli(["pool", "rules", "path"]).stdout.trim(), rulesPath);
  const rules = readFileSync(rulesPath, "utf8");
  const lines = rules.trim().split(/\r?\n/).length;
  assert.ok(lines >= 15 && lines <= 25, `template has ${lines} lines`);
  assert.match(rules, /n1nd --client codex advise --brief --batch/);
  assert.doesNotMatch(rules, /rassa|maxkle|gmail|D:\//i);
  assert.match(box.runCli(["pool", "rules", "init"]).stdout, /já existe/);
  assert.match(box.runCli(["pool", "rules", "show"]).stdout, /Regras para agentes/);

  const managed = "# Policy\n<!-- pathos-guidance -->\nOLD\n<!-- /pathos-guidance -->\n# Keep";
  writeFileSync(rulesPath, managed);
  assert.equal(box.runCli(["pool", "setup", "codex", "b"]).status, 0);
  const delivered = readFileSync(join(sub, "AGENTS.md"), "utf8");
  assert.match(delivered, /^# Policy\n<!-- pathos-guidance -->/);
  assert.match(delivered, /janitorUsage/);
  assert.match(delivered, /# Keep$/);
  assert.doesNotMatch(delivered, /OLD|GLOBAL do dono/);
  assert.equal(readFileSync(rulesPath, "utf8"), managed);
  writeFileSync(rulesPath, managed + "\n<!-- pathos-guidance -->");
  assert.notEqual(box.runCli(["pool", "setup", "codex", "b"]).status, 0);
  assert.equal(readFileSync(join(sub, "AGENTS.md"), "utf8"), delivered);
  writeFileSync(rulesPath, "# regras teste\n", "utf8");
  const synced = box.runCli(["pool", "setup", "codex", "b"]);
  assert.doesNotMatch(synced.stderr, /ausentes/);
  assert.equal(readFileSync(join(sub, "AGENTS.md"), "utf8"), "# regras teste\n");
  assert.equal(readFileSync(join(sub, "config.toml"), "utf8"), "model = 'x'\n");
  box.runCli(["pool", "setup", "claude", "b"]);
  assert.equal(readFileSync(join(cSub, "CLAUDE.md"), "utf8"), "# regras teste\n");
  assert.equal(readFileSync(join(main, "AGENTS.md"), "utf8"), "# GLOBAL do dono\n", "main home untouched");

  box.runCli(["pool", "add", "codex", "b", "--no-agent-only"]);
  writeFileSync(join(main, "AGENTS.md"), "# GLOBAL novo\n", "utf8");
  box.runCli(["pool", "setup", "codex", "b"]);
  assert.equal(readFileSync(join(sub, "AGENTS.md"), "utf8"), "# GLOBAL novo\n");

  const status = box.runCli(["pool", "status"]);
  assert.match(status.stdout, /claude\/b:.*\[agentes\]/);
  assert.doesNotMatch(status.stdout, /codex\/b:.*\[agentes\]/);
  assert.equal(JSON.parse(box.runCli(["pool", "status", "--json"]).stdout).agentRules.exists, true);
});

test("default lean profile warns the launching agent; an explicit profile stays quiet", async (t) => {
  const pool = await import(poolModUrl);
  assert.match(pool.PROFILE_DEFAULT_NOTICE, /--profile completo/);
  assert.match(pool.PROFILE_DEFAULT_NOTICE, /sem MCP/);
});

test("pool add --teto 0 removes the ceiling instead of blocking the account (fnd-36)", (t) => {
  const box = createSandbox(t);
  const add = (...flags) => {
    const result = box.runCli(["pool", "add", "codex", "a", ...flags, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout).account;
  };
  assert.equal(add("--teto", "80").teto, 80);
  assert.equal(add("--teto", "0").teto, undefined);
  assert.equal(add("--teto", "80").teto, 80);
  assert.equal(add("--teto", "none").teto, undefined);
  assert.equal(box.runCli(["pool", "add", "codex", "a", "--teto", "101"]).status === 0, false);
});

test("an exhausted block follows the login, not the account name (fnd-37)", async (t) => {
  const box = createSandbox(t);
  const pool = await import(poolModUrl);
  const home = join(box.base, "claude-a");
  mkdirSync(home, { recursive: true });
  const cred = join(home, ".credentials.json");
  writeFileSync(cred, "");
  const acc = { name: "a", home };
  const config = { codex: [], claude: [acc] };
  const far = Math.floor(Date.now() / 1000) + 3600;

  await pool.markAccountExhausted("claude", "a", far, { env: box.env, login: pool.accountLoginStamp("claude", acc, box.env) });
  const state = pool.loadPoolState(box.env);
  assert.equal(pool.rankAccounts("claude", config, state, { env: box.env }).length, 0, "same login stays blocked");

  // Another account logs in on the same folder: the credential file changes, the old block must not apply.
  const later = new Date(Date.now() + 5000);
  writeFileSync(cred, "x");
  utimesSync(cred, later, later);
  assert.equal(pool.rankAccounts("claude", config, state, { env: box.env }).length, 1, "new login clears the block");

  // Legacy numeric blocks keep working.
  await pool.markAccountExhausted("claude", "a", far, { env: box.env });
  assert.equal(pool.rankAccounts("claude", config, pool.loadPoolState(box.env), { env: box.env }).length, 0);
});

test("pool refuses Codex on win32 with a message that teaches, and the explicit flag lifts it", async (t) => {
  const box = createSandbox(t);
  const { runPool, codexBlockedByPlatform, WINDOWS_UAC_FLAG, poolDispatchNotice } = await import("../bin/pool.mjs");
  assert.equal(WINDOWS_UAC_FLAG, "--allow-windows-uac");
  assert.equal(codexBlockedByPlatform("codex", { platform: "win32" }), true);
  assert.equal(codexBlockedByPlatform("codex", { platform: "win32", allowWindowsUac: true }), false);
  assert.equal(codexBlockedByPlatform("codex", { platform: "linux" }), false);
  assert.equal(codexBlockedByPlatform("claude", { platform: "win32" }), false);

  await assert.rejects(
    runPool("codex", ["exec", "x"], { platform: "win32", env: box.env, cwd: box.workDir }),
    (error) => /UAC/.test(error.message) && /pool run claude/.test(error.message) && error.message.includes("--allow-windows-uac"),
  );
  // With the flag the run proceeds past the platform gate; no account is configured, so it stops before spawning anything.
  await assert.rejects(
    runPool("codex", ["exec", "x"], { platform: "win32", allowWindowsUac: true, env: box.env, cwd: box.workDir }),
    /nenhuma conta codex disponivel/,
  );
  await assert.rejects(
    runPool("claude", ["-p", "x"], { platform: "win32", env: box.env, cwd: box.workDir }),
    /nenhuma conta claude disponivel/,
  );

  // The dispatch hint never recommends a Codex account on win32.
  for (const [tool, name] of [["codex", "a"], ["claude", "b"]]) {
    const home = join(box.base, `${tool}-${name}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, tool === "codex" ? "auth.json" : ".credentials.json"), "x", "utf8");
    assert.equal(box.runCli(["pool", "add", tool, name, "--home", home]).status, 0);
  }
  assert.match(poolDispatchNotice({ env: box.env, platform: "win32" }), /pool run claude --account b/);
  assert.doesNotMatch(poolDispatchNotice({ env: box.env, platform: "win32" }), /codex/);
});

test("pool status warns per account when config.toml has windows sandbox elevated, reading only", async (t) => {
  const box = createSandbox(t);
  const { readWindowsSandbox, collectPoolStatus, formatPoolStatus } = await import("../bin/pool.mjs");
  const make = (name, toml) => {
    const home = join(box.base, `codex-${name}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "auth.json"), "x", "utf8");
    if (toml !== null) writeFileSync(join(home, "config.toml"), toml, "utf8");
    assert.equal(box.runCli(["pool", "add", "codex", name, "--home", home]).status, 0);
    return home;
  };
  const homeA = make("a", 'model = "x"\n[windows]\nsandbox = "elevated"  # UAC\n');
  make("b", '[windows]\nsandbox = "unelevated"\n');
  make("c", 'sandbox = "elevated"\n[other]\nsandbox = "elevated"\n');
  make("d", null);
  assert.equal(readWindowsSandbox(homeA), "elevated");
  const before = readFileSync(join(homeA, "config.toml"), "utf8");
  const report = collectPoolStatus({ env: box.env });
  const by = Object.fromEntries(report.accounts.map((a) => [a.name, a.windowsSandbox]));
  assert.deepEqual(by, { a: "elevated", b: "unelevated", c: null, d: null });
  const lines = formatPoolStatus(report).split("\n");
  assert.match(lines.find((l) => l.startsWith("codex/a:")), /AVISO: sandbox="elevated"/);
  for (const name of ["b", "c", "d"]) assert.doesNotMatch(lines.find((l) => l.startsWith(`codex/${name}:`)), /AVISO/);
  assert.equal(readFileSync(join(homeA, "config.toml"), "utf8"), before);
});
