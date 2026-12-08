import { execFile, spawn } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";
import { assertKnownFlags, loadProjectChecksContext, MEMORY_FLAG_SPECS } from "./memory.mjs";
import { redactSecrets } from "./mission.mjs";

export const CHECKS_SCHEMA = "pathos-memory-checks-v1";
export const DEFAULT_CHECK_TIMEOUT_SECONDS = 30;
const MAX_CHECK_TIMEOUT_SECONDS = 3600;
const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_TAIL_LINES = 8;
const MAX_LINE_CHARS = 240;
const KILL_GRACE_MS = 1500;
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]/g;

export function parseTimeoutSeconds(raw) {
  if (raw === undefined) return DEFAULT_CHECK_TIMEOUT_SECONDS;
  if (typeof raw === "boolean" || String(raw).trim() === "") {
    throw new Error("Invalid --timeout: expected a positive number of seconds.");
  }
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_CHECK_TIMEOUT_SECONDS) {
    throw new Error(`Invalid --timeout: expected a number between 0 and ${MAX_CHECK_TIMEOUT_SECONDS} seconds.`);
  }
  return seconds;
}

export function tailRedactedLines(rawText, maxLines = MAX_TAIL_LINES, maxLineChars = MAX_LINE_CHARS) {
  if (typeof rawText !== "string" || !rawText) return [];
  const clean = redactSecrets(rawText.replace(ANSI_ESCAPE_RE, "").replace(/\r\n?/g, "\n"));
  const lines = clean
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  return lines
    .slice(-maxLines)
    .map((line) => (line.length > maxLineChars ? line.slice(0, maxLineChars - 3) + "..." : line));
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32" && Number.isInteger(child.pid)) {
    try {
      execFile("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true }, () => {});
      return;
    } catch {
      // Fall through to child.kill below.
    }
  }
  if (process.platform !== "win32" && Number.isInteger(child.pid)) {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
      // Fall through to child.kill below.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Process already exited.
  }
}

export function executeCheckCommand(command, cwd, timeoutSeconds = DEFAULT_CHECK_TIMEOUT_SECONDS) {
  const startedAt = Date.now();
  const stat = statSync(cwd, { throwIfNoEntry: false });
  if (!stat || !stat.isDirectory()) {
    return Promise.resolve({
      status: "fail",
      exitCode: null,
      durationMs: Date.now() - startedAt,
      output: tailRedactedLines(`Check working directory not found: ${cwd}`),
    });
  }

  return new Promise((done) => {
    const timeoutMs = Math.max(1, Math.round(timeoutSeconds * 1000));
    let settled = false;
    let timedOut = false;
    let outputBuf = "";
    let timer = null;
    let graceTimer = null;

    const finish = (status, exitCode, extraError = "") => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      const raw = extraError ? [outputBuf, extraError].filter(Boolean).join("\n") : outputBuf;
      done({
        status,
        exitCode,
        durationMs: Date.now() - startedAt,
        output: status === "pass" ? [] : tailRedactedLines(raw),
      });
    };

    const appendOutput = (chunk) => {
      outputBuf += String(chunk);
      if (outputBuf.length > MAX_OUTPUT_BYTES) {
        outputBuf = outputBuf.slice(-MAX_OUTPUT_BYTES);
      }
    };

    let child;
    try {
      child = spawn(command, {
        cwd,
        shell: true,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      finish("fail", null, error?.message || "Failed to spawn check command.");
      return;
    }

    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);

    timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      graceTimer = setTimeout(() => finish("timeout", null), KILL_GRACE_MS);
    }, timeoutMs);

    child.on("error", (error) => {
      finish(timedOut ? "timeout" : "fail", null, error?.message || "Check command error.");
    });

    child.on("close", (code) => {
      if (timedOut) {
        finish("timeout", null);
        return;
      }
      if (code === 0) {
        finish("pass", 0);
      } else {
        finish("fail", typeof code === "number" ? code : 1);
      }
    });
  });
}

export async function runMemoryChecks(args, cwd = process.cwd()) {
  const spec = MEMORY_FLAG_SPECS.memory.checks;
  assertKnownFlags(args, spec.allowed, spec.usage);
  if (args._.length > 2) {
    throw new Error("Unexpected argument for memory checks. Usage: " + spec.usage);
  }
  const timeoutSeconds = parseTimeoutSeconds(args.timeout);
  const dryRun = Boolean(args.dryRun);
  const { project, root, decisions } = loadProjectChecksContext(cwd, args);

  const results = [];
  let checked = 0;
  let passed = 0;
  let failed = 0;
  let timedOut = 0;
  let unchecked = 0;

  for (const decision of decisions) {
    if (!decision.check) {
      unchecked += 1;
      results.push({
        id: decision.id,
        title: decision.title,
        status: "unchecked",
        command: null,
        cwd: null,
        exitCode: null,
        durationMs: 0,
        output: [],
      });
      continue;
    }

    checked += 1;
    const checkCwd = decision.check.cwd ? resolve(root, decision.check.cwd) : root;
    if (dryRun) {
      results.push({
        id: decision.id,
        title: decision.title,
        status: "dry-run",
        command: decision.check.cmd,
        cwd: checkCwd,
        exitCode: null,
        durationMs: 0,
        output: [],
      });
      continue;
    }

    const run = await executeCheckCommand(decision.check.cmd, checkCwd, timeoutSeconds);
    if (run.status === "pass") passed += 1;
    else if (run.status === "timeout") timedOut += 1;
    else failed += 1;

    results.push({
      id: decision.id,
      title: decision.title,
      status: run.status,
      command: decision.check.cmd,
      cwd: checkCwd,
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      output: run.output,
    });
  }

  return {
    schema: CHECKS_SCHEMA,
    project,
    root,
    dryRun,
    timeoutSeconds,
    ok: failed === 0 && timedOut === 0,
    summary: {
      total: decisions.length,
      checked,
      passed,
      failed,
      timedOut,
      unchecked,
    },
    results,
  };
}

export function formatChecksReport(report) {
  const { project, dryRun, summary, results } = report;
  const header = dryRun
    ? `PATHOS checks (dry-run) · ${project} (${summary.checked} com checagem, ${summary.unchecked} sem checagem)`
    : summary.checked === 0 && summary.unchecked === 0
      ? `PATHOS checks · ${project} (0 decisões ativas)`
      : `PATHOS checks · ${project} (${summary.passed} respeitadas, ${summary.failed} violadas, ${summary.timedOut} timeout, ${summary.unchecked} sem checagem)`;
  const lines = [header];
  for (const item of results) {
    if (item.status === "unchecked") {
      lines.push(`— [${item.id}] ${item.title} (sem checagem)`);
    } else if (item.status === "dry-run") {
      lines.push(`• [${item.id}] ${item.title}`);
      lines.push(`  cmd: ${item.command}`);
      lines.push(`  cwd: ${item.cwd}`);
    } else if (item.status === "pass") {
      lines.push(`✔ [${item.id}] ${item.title} (respeitada, ${item.durationMs}ms)`);
    } else if (item.status === "timeout") {
      lines.push(`⏱ [${item.id}] ${item.title} (timeout ${report.timeoutSeconds}s)`);
      for (const outLine of item.output) lines.push(`  ${outLine}`);
    } else {
      const codeLabel = item.exitCode !== null ? `exit ${item.exitCode}` : "erro";
      lines.push(`✖ [${item.id}] ${item.title} (violada, ${codeLabel}, ${item.durationMs}ms)`);
      for (const outLine of item.output) lines.push(`  ${outLine}`);
    }
  }
  return lines.join("\n");
}

export async function runMemoryChecksCli(args, cwd = process.cwd()) {
  const report = await runMemoryChecks(args, cwd);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatChecksReport(report));
  }
  return report.ok ? 0 : 1;
}
