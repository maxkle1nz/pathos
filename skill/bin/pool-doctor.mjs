// pathos pool doctor: checks that the pool still works end to end, and says so when it does not.
// Without --live it only reads files and asks each CLI for its version. With --live it runs the
// smallest possible task on every eligible account and checks the stream still carries what PATHOS reads.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { readClaudeAccountQuota } from "./usage-quota.mjs";
import { lookupRate } from "./usage-prices.mjs";
import {
  agentRulesPath,
  captureClaudeQuotaLine,
  envForAccount,
  EXHAUSTED_RE,
  isAccountLoggedIn,
  listCodexRollouts,
  loadPoolConfig,
  loadPoolState,
  POOL_SCHEMA,
  probeCliVersion,
  readAccountQuota,
  readCliVersions,
  readCodexAccountQuota,
  resolveCliBinary,
  resolveConfigPath,
  saveCliVersion,
  sendPoolInbox,
  TOOLS,
  activeBlockUntil,
  providerRefusal,
  refusalRecovery,
  setAccountRefusal,
} from "./pool.mjs";

export const DOCTOR_PROMPT = "responda so: ok";
export const DOCTOR_CLAUDE_MODEL = "haiku";
export const DOCTOR_CODEX_DEFAULT_MODEL = "gpt-6-luna";
export const DOCTOR_TIMEOUT_MS = 180_000;

function line(scope, target, status, reason) {
  return { scope, target, status, reason };
}

// Cheapest model the account allows, by the bundled price table; unpriced names go last.
export function cheapestCodexModel(acc, env = process.env) {
  const candidates = acc?.models?.length
    ? acc.models
    : [String(env.PATHOS_POOL_DOCTOR_CODEX_MODEL || "").trim() || DOCTOR_CODEX_DEFAULT_MODEL];
  const price = (model) => {
    const rates = lookupRate("codex", model)?.rates;
    if (!rates) return Infinity;
    return (rates.inputTokens ?? 0) + (rates.outputTokens ?? 0);
  };
  return [...candidates].sort((a, b) => price(a) - price(b))[0];
}

export function doctorArgs(tool, acc, env = process.env) {
  return tool === "claude"
    ? ["-p", DOCTOR_PROMPT, "--model", DOCTOR_CLAUDE_MODEL, "--output-format", "stream-json", "--verbose"]
    : ["exec", "-m", cheapestCodexModel(acc, env), "--json", "--skip-git-repo-check", DOCTOR_PROMPT];
}

function maxUsed(quota) {
  const values = Object.values(quota ?? {}).map((w) => w?.usedPercent).filter(Number.isFinite);
  return values.length ? Math.max(...values) : null;
}

function exhaustedReason(tool, acc, state, env, nowMs) {
  const until = activeBlockUntil(state?.[tool]?.[acc.name], tool, acc, env);
  if (Number.isFinite(until) && until > nowMs / 1000) return "esgotada (bloqueio do pool)";
  const used = maxUsed(readAccountQuota(tool, acc.home, nowMs, env)?.quota);
  return used !== null && used >= 100 ? `esgotada (cota em ${Math.round(used)}%)` : null;
}

// Reads the stream line by line, the same way pool run does, and reports which expected events appeared.
function runProbe(tool, acc, { env, cwd, timeoutMs, nowFn }) {
  return new Promise((resolvePromise) => {
    let childEnv;
    let bin;
    try {
      childEnv = envForAccount(tool, acc, env, { withKey: true });
      bin = resolveCliBinary(tool, childEnv);
    } catch (err) {
      resolvePromise({ error: err.message });
      return;
    }
    const seen = { rateLimit: false, resultUsage: false, turnUsage: false, lines: 0, known: 0 };
    const tail = [];
    const stdoutLines = [];
    const stderrChunks = [];
    let child;
    try {
      child = spawn(bin.command, [...bin.prefixArgs, ...doctorArgs(tool, acc, env)], {
        cwd, env: childEnv, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolvePromise({ error: err.message });
      return;
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Only the child the doctor opened.
      try { child.kill(); } catch { /* already gone */ }
    }, timeoutMs);
    timer.unref?.();
    const decoder = new StringDecoder("utf8");
    let partial = "";
    const onLine = (text) => {
      const raw = text.trim();
      if (!raw) return;
      if (stdoutLines.length < 2) stdoutLines.push(raw);
      seen.lines += 1;
      tail.push(raw);
      if (tail.length > 20) tail.shift();
      if (tool === "claude") captureClaudeQuotaLine(raw, acc, env, nowFn);
      if (!raw.startsWith("{")) return;
      let event;
      try { event = JSON.parse(raw); } catch { return; }
      const type = event?.type;
      if (typeof type !== "string") return;
      seen.known += 1;
      if (type === "rate_limit_event") seen.rateLimit = true;
      if (type === "result" && event.usage && typeof event.usage === "object") seen.resultUsage = true;
      if (type === "turn.completed" && event.usage && typeof event.usage === "object") seen.turnUsage = true;
    };
    child.stdout.on("data", (chunk) => {
      const parts = (partial + decoder.write(chunk)).split(/\r?\n/);
      partial = parts.pop() ?? "";
      parts.forEach(onLine);
    });
    child.stderr.on("data", (chunk) => {
      stderrChunks.push(String(chunk));
      if (stderrChunks.length > 20) stderrChunks.shift();
      tail.push(String(chunk).trim());
      if (tail.length > 20) tail.shift();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolvePromise({ error: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      onLine(partial + decoder.end());
      resolvePromise({ exitCode: typeof code === "number" ? code : 1, timedOut, seen, tail: tail.join("\n"), stdoutText: stdoutLines.join("\n"), stderrText: stderrChunks.join("") });
    });
  });
}

function quotaRecorded(tool, acc, env, startMs, nowMs) {
  if (tool === "claude") {
    const windows = Object.values(readClaudeAccountQuota(acc.home, env) ?? {});
    return windows.some((w) => Number.isFinite(w?.observedAt) && w.observedAt * 1000 >= startMs - 1000);
  }
  const newest = listCodexRollouts(acc.home)[0];
  return Boolean(newest && newest.mtimeMs >= startMs - 1000 && readCodexAccountQuota(acc.home, nowMs));
}

export async function probeAccountLive(tool, acc, { env = process.env, cwd = process.cwd(), timeoutMs = DOCTOR_TIMEOUT_MS, nowFn = () => Date.now() } = {}) {
  const startMs = nowFn();
  const res = await runProbe(tool, acc, { env, cwd, timeoutMs, nowFn });
  if (res.error) return { ok: false, reason: `não rodou: ${res.error}` };
  if (res.timedOut) return { ok: false, reason: `sem resposta em ${Math.round(timeoutMs / 1000)} s` };
  if (res.exitCode !== 0) {
    const refusal = providerRefusal(res.stderrText, tool === "claude" ? res.stdoutText : "");
    if (refusal) {
      await setAccountRefusal(tool, acc.name, refusal, { env, nowMs: nowFn() });
      return { ok: false, reason: refusalRecovery(tool, acc.name, refusal) };
    }
    if (EXHAUSTED_RE.test(res.tail)) return { ok: false, skipped: true, reason: "esgotada (a conta recusou por cota)" };
    const why = EXHAUSTED_RE.test(res.tail) ? "cota esgotada" : res.tail.split("\n").filter(Boolean).at(-1)?.slice(0, 160) ?? "";
    return { ok: false, reason: `saiu com código ${res.exitCode}${why ? `: ${why}` : ""}` };
  }
  const missing = tool === "claude"
    ? [!res.seen.rateLimit && "rate_limit_event", !res.seen.resultUsage && "result com usage"].filter(Boolean)
    : [!res.seen.turnUsage && "turn.completed com usage"].filter(Boolean);
  if (missing.length) {
    return { ok: false, reason: `formato mudou: faltou ${missing.join(" e ")} (${res.seen.lines} linhas, ${res.seen.known} eventos com type)` };
  }
  if (!quotaRecorded(tool, acc, env, startMs, nowFn())) return { ok: false, reason: "stream ok, mas a cota não foi gravada" };
  await setAccountRefusal(tool, acc.name, null, { env, nowMs: nowFn(), startedAtMs: startMs });
  return { ok: true, reason: tool === "claude" ? "stream ok (rate_limit_event, result com usage), cota gravada" : "stream ok (turn.completed com usage), cota gravada" };
}

export async function runPoolDoctor({
  env = process.env,
  cwd = process.cwd(),
  live = false,
  includePaid = false,
  timeoutMs = DOCTOR_TIMEOUT_MS,
  nowFn = () => Date.now(),
  inbox = true,
} = {}) {
  const checks = [];
  const configPath = resolveConfigPath(env);
  let config = null;
  if (!existsSync(configPath)) {
    checks.push(line("config", "config", "falha", `config ausente em ${configPath} (pathos pool add ou import)`));
  } else {
    try {
      config = loadPoolConfig(env);
      const counts = TOOLS.map((tool) => `${config[tool].length} ${tool}`).join(", ");
      checks.push(line("config", "config", "ok", `${configPath} (${counts})`));
    } catch (err) {
      checks.push(line("config", "config", "falha", err.message));
    }
  }

  const versions = {};
  if (config) {
    const agentOnly = TOOLS.some((tool) => config[tool].some((acc) => acc.agentOnly));
    const rulesPath = agentRulesPath(env);
    if (existsSync(rulesPath)) checks.push(line("regras", "regras", "ok", rulesPath));
    else if (agentOnly) checks.push(line("regras", "regras", "falha", `regras de agente ausentes em ${rulesPath} (pathos pool rules init)`));
    else checks.push(line("regras", "regras", "ok", "sem contas --agent-only"));

    const recorded = readCliVersions(env);
    for (const tool of TOOLS) {
      if (!config[tool].length) continue;
      const version = probeCliVersion(tool, env);
      const previous = recorded[tool]?.version ?? null;
      if (!version) {
        checks.push(line("cli", tool, "falha", `${tool} --version não respondeu (CLI ausente ou quebrado)`));
        continue;
      }
      saveCliVersion(tool, version, env, nowFn());
      versions[tool] = { version, previous, changed: Boolean(previous && previous !== version) };
      const note = previous && previous !== version ? ` (antes ${previous}; rode com --live)` : "";
      checks.push(line("cli", tool, "ok", `${version}${note}`));
    }

    const state = loadPoolState(env);
    for (const tool of TOOLS) {
      for (const acc of config[tool]) {
        const target = `${tool}/${acc.name}`;
        if (acc.manual) {
          checks.push(line("conta", target, "pulada", "manual (fica de fora do doctor)"));
          continue;
        }
        if (acc.paid && (!live || !includePaid)) {
          checks.push(line("conta", target, "pulada", "paga (use --include-paid)"));
          continue;
        }
        if (!isAccountLoggedIn(tool, acc, env)) {
          checks.push(line("conta", target, "falha", `sem login (pathos pool login ${tool} ${acc.name})`));
          continue;
        }
        if (!live) {
          checks.push(line("conta", target, "ok", "login ok"));
          continue;
        }
        const exhausted = exhaustedReason(tool, acc, state, env, nowFn());
        if (exhausted) {
          checks.push(line("conta", target, "pulada", exhausted));
          continue;
        }
        if (!versions[tool]) {
          checks.push(line("conta", target, "falha", `${tool} indisponível; teste ao vivo não rodou`));
          continue;
        }
        const probe = await probeAccountLive(tool, acc, { env, cwd, timeoutMs, nowFn });
        checks.push(line("conta", target, probe.ok ? "ok" : probe.skipped ? "pulada" : "falha", probe.reason));
      }
    }
  }

  const failures = checks.filter((item) => item.status === "falha");
  if (inbox) {
    for (const item of failures) {
      await sendPoolInbox(`[doctor] ${item.target}: ${item.reason}`, "review", { env, cwd, from: "pool-doctor" });
    }
  }
  return {
    schema: POOL_SCHEMA,
    command: "doctor",
    live,
    includePaid,
    ok: failures.length === 0,
    versions,
    checks,
    summary: {
      ok: checks.filter((item) => item.status === "ok").length,
      falha: failures.length,
      pulada: checks.filter((item) => item.status === "pulada").length,
    },
  };
}

export function formatPoolDoctor(report) {
  const width = Math.max(6, ...report.checks.map((item) => item.target.length));
  const lines = report.checks.map((item) => `${item.status.padEnd(6)}  ${item.target.padEnd(width)}  ${item.reason}`);
  const { ok, falha, pulada } = report.summary;
  lines.push(`doctor${report.live ? " --live" : ""}: ${ok} ok, ${falha} falha, ${pulada} pulada${falha ? " (falhas no pathos inbox)" : ""}`);
  return lines.join("\n");
}
