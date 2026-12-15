import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, extname } from "node:path";
import { runAgy } from "./agy-bridge.mjs";
import { acceptanceFromCheckpoint } from "./mission-acceptance.mjs";

export const MISSION_SCHEMA = "pathos-mission-v1";
export const DEFAULT_STALE_MINUTES = 20;
export const DEFAULT_ERROR_GRACE_MINUTES = 5;
export const DEFAULT_WAIT_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_WAIT_INTERVAL_MS = 2000;
const AGY_PROBE_TIMEOUT_MS = 10_000;
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const MAX_FILES_TOUCHED = 500;

export function slugify(text) {
  if (typeof text !== "string") return "";
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "")
    .replace(/-+/g, "-")
    .slice(0, 96);
}

export function redactSecrets(text) {
  if (typeof text !== "string" || !text) return "";
  return text
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]")
    .replace(/\b([A-Za-z0-9_]*(?:api[-_]?key|token|secret|password|passwd|senha|cookie|rcon)|bearer)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]")
    .replace(/\b(?:sk|ghp|gho|ya29)[-_]?[0-9A-Za-z._-]{16,}/g, "[REDACTED]")
    .replace(/\b(?:csk|xox[baprs]|gh[pousr]|github_pat_|AKIA)[-_]?[0-9A-Za-z._-]{12,}/g, "[REDACTED]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]")
    .replace(/(https?:\/\/[^/\s:]+:)[^@\s]+(@)/gi, "$1[REDACTED]$2");
}

export function sanitizeErrorSummary(text, maxLen = 160) {
  if (typeof text !== "string" || !text.trim()) return "";
  return redactSecrets(text)
    .replace(/\r?\n|\r/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function unwrapErrorCandidate(candidate) {
  if (candidate === null || candidate === undefined) return "";
  if (typeof candidate === "string") return candidate.trim();
  if (typeof candidate === "object") {
    for (const key of ["message", "detail", "error", "errorMessage", "error_message"]) {
      const nested = candidate[key];
      if (typeof nested === "string" && nested.trim()) return nested.trim();
    }
    const serialized = JSON.stringify(candidate);
    return serialized && serialized !== "{}" ? serialized : "";
  }
  return String(candidate).trim();
}

function extractAgyErrorText(lastTranscript, show, lastStep, lastTail) {
  const convMeta = show?.metadata?.conversationMetadata?.metadata ?? show?.metadata?.conversationMetadata ?? null;
  const innerMeta = show?.metadata?.metadata ?? null;
  const candidates = [
    lastTranscript?.error,
    lastTranscript?.error_message,
    lastTranscript?.errorMessage,
    lastTranscript?.message,
    lastTranscript?.detail,
    lastTranscript?.content,
    show?.daemon_error?.detail,
    show?.daemon_error?.message,
    typeof show?.daemon_error === "string" ? show.daemon_error : null,
    show?.metadata?.error,
    show?.metadata?.errorMessage,
    show?.metadata?.detail,
    innerMeta?.error,
    innerMeta?.errorMessage,
    convMeta?.error,
    convMeta?.errorMessage,
    lastStep?.error,
    lastStep?.detail,
    lastTail?.error,
    lastTail?.detail,
    lastTail?.content,
  ];
  for (const c of candidates) {
    const text = unwrapErrorCandidate(c);
    if (text && text !== "{}" && text !== '""') {
      return text;
    }
  }
  return "";
}

const IDLE_OR_FINISHED_STATUSES = new Set([
  "IDLE",
  "CASCADE_RUN_STATUS_IDLE",
  "STOPPED",
  "CASCADE_RUN_STATUS_STOPPED",
  "FINISHED",
  "CASCADE_RUN_STATUS_FINISHED",
  "CLOSED",
  "COMPLETED",
  "TERMINATED",
  "DEAD",
  "CANCELLED",
  "CANCELED",
  "CASCADE_RUN_STATUS_CANCELLED",
  "CASCADE_RUN_STATUS_CANCELED",
  "ERROR",
  "FAILED",
]);

function isConversationIdleOrFinished(show, ledgerEntry) {
  const metaLayers = [
    show,
    show?.metadata,
    show?.metadata?.metadata,
    show?.metadata?.conversationMetadata,
    show?.metadata?.conversationMetadata?.metadata,
  ];
  for (const meta of metaLayers) {
    if (!meta || typeof meta !== "object") continue;
    if (meta.idle === true || meta.finished === true || meta.closed === true) return true;
    if (meta.running === false || meta.is_running === false) return true;
    const st = String(meta.status ?? meta.state ?? meta.executionState ?? meta.runStatus ?? meta.cascadeRunStatus ?? "").toUpperCase();
    if (IDLE_OR_FINISHED_STATUSES.has(st)) {
      return true;
    }
  }
  if (ledgerEntry) {
    if (ledgerEntry.deleted) return true;
    const lst = String(ledgerEntry.status ?? "").toUpperCase();
    if (IDLE_OR_FINISHED_STATUSES.has(lst) || lst === "DELETED") {
      return true;
    }
  }
  return false;
}

export const MISSION_HELP = `Usage:
  pathos mission <start|status|wait|done|verify|handoff> [options]
  pathos mission plan <brief-or-file> [--task code|review|summary] [--risk low|med|high] [--allow-windows-uac] [--json]

Commands:
  start    Register an external agent mission and capture report/git baselines
  status   Show current state (RUNNING, DONE, STALE, DEAD) and new commits
  wait     Block until any watched mission changes state
  done     Archive a mission
  verify   Link the archived build to a passing checkpoint and its evidence
  handoff  Write a concise handoff package (<missions>/<id>.handoff.md)
  plan     Compare account headroom, projected cost, and prior forecast accuracy

Example:
  pathos mission start --id feat-x --workspace . --agent codex:1234 --report REPORT.md`;

const SUBCOMMAND_HELP = {
  plan: `Usage:
  pathos mission plan <brief-or-file> [--task code|review|summary] [--risk low|med|high] [--allow-windows-uac] [--json]
  pathos mission plan --history [--json]
  pathos mission plan <read-list> --light [--verify-plan <id>] [--json]
  pathos mission plan --light --line "Count lines in a.cfg" --line "Explain b.md" [--verify-plan <id>] [--json]

Repeat --line 2 to 12 times in place of the positional brief. Each value must be
one nonempty request without a bullet or embedded CR/LF. The CLI adds "- " to each.
--light prints compact L1GHT/1.0 JSON for supported reads. Repeat the same request
in the same folder with --light --verify-plan <id> to recheck every local receipt.

Saves a plan ID for mission start or agent new --plan <id>. Paid accounts require owner approval.
On Windows, Codex accounts stay out of the plan (UAC prompt or sandbox error); --allow-windows-uac includes them.
JSON schema: pathos-mission-plan-v1

Example:
  pathos mission plan ./BRIEF.md --task review --json`,
  start: `Usage:
  pathos mission start --id <slug> --workspace <dir> --agent <codex:<pid|log>|claude:<pid|log>|agy:<conversationId>> --report <file> [--log <file>] [--account <name>] [--session <id>] [--model <id>] [--plan <id>] [--task <text>] [--risk low|med|high] [--rework-of <id>] [--json]

Registers an external agent mission and records the initial report hash/mtime (or "ausente"), git HEAD, and agent target.

  --id <slug>         Mission identifier (lowercase letters, digits, ., _, -)
  --workspace <dir>   Worktree or repository directory for the mission
  --agent <spec>      codex:<pid|log>, claude:<pid|log> or agy:<conversationId>
  --report <file>     Report path (relative paths resolve from --workspace)
  --log <file>        Optional agent log file path
  --account <name>    Pool account used by the mission (defaults to the current client home)
  --session <id>      Exact telemetry session ID if the log name does not identify it
  --model <id>        Model for the recorded plan option and failure history
  --plan <id>         Link a saved plan to this mission
  --task <text>       Task class for the mission ledger (defaults to the plan task)
  --risk <level>      low, med or high
  --rework-of <id>    Mission this one redoes; the earlier delivery counts as rework
The archived mission carries verification.status = "unverified": the agent finishing is not an approval.
  --json              Machine-readable output (schema: "${MISSION_SCHEMA}")

Example:
  pathos mission start --id feat-x --workspace . --agent codex:4242 --report .agent/REPORT.md`,

  status: `Usage:
  pathos mission status [<id>...] [--stale-minutes <N>] [--error-grace-minutes <N>] [--all] [--json]

Evaluates active missions (or specific IDs):
  RUNNING  Agent active or workspace/log updated recently
  DONE     Report is newer than start and its SHA-256 hash changed
  STALE    Report, log, and worktree git have not changed for N minutes (default ${DEFAULT_STALE_MINUTES})
  DEAD     codex PID exited or log ends in quota error; agy conversation ended or failed in ERROR_MESSAGE without a new report

  --stale-minutes <N>       Inactivity threshold in minutes (default: ${DEFAULT_STALE_MINUTES}; alias: --stale)
  --error-grace-minutes <N> Inactivity threshold for error retry in minutes (default: ${DEFAULT_ERROR_GRACE_MINUTES}; alias: --error-grace)
  --all                     Include archived missions
  --json                    Machine-readable output (schema: "${MISSION_SCHEMA}")

Example:
  pathos mission status --json`,

  wait: `Usage:
  pathos mission wait <id>... [--timeout 30m] [--interval 2s] [--stale-minutes <N>] [--error-grace-minutes <N>] [--json]

Blocks until at least one watched mission changes state (or is already DONE/DEAD), then prints the change.

  --timeout <dur>           Max wait time (e.g. 30m, 90s, 1h, 500ms; default: 30m)
  --interval <dur>          Poll interval (default: 2s; alias: --poll)
  --stale-minutes <N>       Inactivity threshold in minutes (default: ${DEFAULT_STALE_MINUTES}; alias: --stale)
  --error-grace-minutes <N> Inactivity threshold for error retry in minutes (default: ${DEFAULT_ERROR_GRACE_MINUTES}; alias: --error-grace)
  --all                     Watch all active missions when no <id> is passed
  --json                    Machine-readable output (schema: "${MISSION_SCHEMA}")

Example:
  pathos mission wait feat-x --timeout 30m`,

  done: `Usage:
  pathos mission done <id> [--session <id>] [--failures <n>] [--force] [--json]

Archives an active mission so it no longer appears in default status checks.
Refuses (exit 1) while the mission is RUNNING: wait with 'pathos mission wait', or use --force.
A STALE mission is archived with a one-line warning.

  --force            Archive even if RUNNING; records forcedWhileAlive in the mission file
  --session <id>     Exact telemetry session ID, if not known at start
  --failures <n>     Number of agent/model drops, including recovered failures
  --json              Machine-readable output (schema: "${MISSION_SCHEMA}")

Example:
  pathos mission done feat-x`,

  handoff: `Usage:
  pathos mission handoff <id> [--to <cliente:conta>] [--json]

Writes a compact handoff package (<missions>/<id>.handoff.md) with mission, workspace, branch, new commits, report, status, and first action, then prints its path.

  --to <dest>         Optional target client/account (e.g. codex:b, claude:b)
  --json              Machine-readable output (schema: "${MISSION_SCHEMA}")

Example:
  pathos mission handoff feat-x --to codex:b`,
  verify: `Usage:
  pathos mission verify <id> --project <slug> --mission <scope> --stage <id> [--json]

Links a completed mission to a passing checkpoint for the exact archived commit.

Example:
  pathos mission verify feat-x --project demo --mission release/x --stage smoke`,
};

export function missionHelp(subcommand) {
  if (subcommand && Object.hasOwn(SUBCOMMAND_HELP, subcommand)) {
    return SUBCOMMAND_HELP[subcommand];
  }
  return MISSION_HELP;
}

export function missionDataHome(env = process.env) {
  return resolve(env.PATHOS_MEMORY_HOME || join(env.LOCALAPPDATA || homedir(), ".pathos", "memory"));
}

function missionsDir(env = process.env) {
  return join(missionDataHome(env), "missions");
}

function archiveDir(env = process.env) {
  return join(missionsDir(env), "archive");
}

function activeMissionPath(id, env = process.env) {
  return join(missionsDir(env), `${id}.json`);
}

export function assertSlug(id, label = "id") {
  if (typeof id !== "string" || !SLUG_RE.test(id)) {
    throw new Error(`Invalid mission ${label}: "${id ?? ""}". Use lowercase letters, digits, '.', '_' or '-'.`);
  }
  return id;
}

function assertKnownFlags(args, allowed, usage) {
  const allowedSet = new Set(["_", ...allowed]);
  const unknown = Object.keys(args).filter((k) => !allowedSet.has(k));
  if (unknown.length > 0) {
    throw new Error(`Unknown flag(s): ${unknown.map((k) => `--${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`).join(", ")}\n\n${usage}`);
  }
}

function writeJsonAtomic(targetPath, data) {
  const dir = resolve(targetPath, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, targetPath);
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function sha256Buffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function inspectFileSnapshot(filePath) {
  if (!filePath) {
    return { status: "ausente", present: false, sha256: null, mtimeMs: null, mtime: null, size: null };
  }
  const st = statSync(filePath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) {
    return { status: "ausente", present: false, sha256: null, mtimeMs: null, mtime: null, size: null };
  }
  const content = readFileSync(filePath);
  return {
    status: "present",
    present: true,
    sha256: sha256Buffer(content),
    mtimeMs: st.mtimeMs,
    mtime: new Date(st.mtimeMs).toISOString(),
    size: st.size,
  };
}

function inspectStatSnapshot(filePath) {
  if (!filePath) {
    return { present: false, mtimeMs: null, mtime: null, size: null };
  }
  const st = statSync(filePath, { throwIfNoEntry: false });
  if (!st || !st.isFile()) {
    return { present: false, mtimeMs: null, mtime: null, size: null };
  }
  return {
    present: true,
    mtimeMs: st.mtimeMs,
    mtime: new Date(st.mtimeMs).toISOString(),
    size: st.size,
  };
}

function gitCmd(cwd, args, maxBuffer = 1024 * 1024) {
  try {
    return execFileSync("git", args, { windowsHide: true,
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer,
    });
  } catch {
    return null;
  }
}

function captureGitState(workspace) {
  const insideRaw = gitCmd(workspace, ["rev-parse", "--is-inside-work-tree"]);
  if (insideRaw === null || insideRaw.trim() !== "true") {
    return {
      inside: false,
      gitDir: null,
      head: null,
      headCommitAtMs: null,
      branch: null,
      statusHash: null,
      dirtyMaxMtimeMs: 0,
      indexMtimeMs: null,
      headRefMtimeMs: null,
    };
  }

  let gitDir = gitCmd(workspace, ["rev-parse", "--path-format=absolute", "--git-dir"])?.trim() || "";
  if (!gitDir) {
    const relDir = gitCmd(workspace, ["rev-parse", "--git-dir"])?.trim() || "";
    if (relDir) gitDir = resolve(workspace, relDir);
  }
  const head = gitCmd(workspace, ["rev-parse", "--verify", "HEAD"])?.trim() || null;
  const headCtRaw = head ? gitCmd(workspace, ["log", "-1", "--format=%ct", "HEAD"])?.trim() : "";
  const headCommitAtMs = headCtRaw && /^\d+$/.test(headCtRaw) ? Number(headCtRaw) * 1000 : null;
  const branch = gitCmd(workspace, ["branch", "--show-current"])?.trim() || "detached";

  const statusZ = gitCmd(workspace, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z"]) ?? "";
  const statusHash = sha256Buffer(Buffer.from(statusZ, "utf8"));
  let dirtyMaxMtimeMs = 0;
  if (statusZ) {
    const entries = statusZ.split("\0").filter(Boolean);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const code = entry.slice(0, 2);
      const relPath = entry.slice(3);
      if (relPath) {
        const st = statSync(join(workspace, relPath), { throwIfNoEntry: false });
        if (st && Number.isFinite(st.mtimeMs) && st.mtimeMs > dirtyMaxMtimeMs) {
          dirtyMaxMtimeMs = st.mtimeMs;
        }
      }
      if (code.includes("R") || code.includes("C")) {
        i += 1; // Skip old path in -z output.
      }
    }
  }

  const headLogMtimeMs = gitDir ? (statSync(join(gitDir, "logs", "HEAD"), { throwIfNoEntry: false })?.mtimeMs ?? null) : null;
  const headRefMtimeMs = gitDir ? (statSync(join(gitDir, "HEAD"), { throwIfNoEntry: false })?.mtimeMs ?? null) : null;

  return {
    inside: true,
    gitDir: gitDir || null,
    head,
    headCommitAtMs,
    branch,
    statusHash,
    dirtyMaxMtimeMs,
    headLogMtimeMs,
    headRefMtimeMs,
  };
}

function missionGitFields(mission) {
  return {
    startCommit: mission.startCommit ?? null,
    branch: mission.branch ?? null,
    endCommit: mission.endCommit ?? null,
    filesTouched: mission.filesTouched ?? null,
    filesTouchedTotal: mission.filesTouchedTotal ?? null,
    gitReason: mission.gitReason ?? null,
  };
}

function completedMissionGit(mission) {
  const fields = missionGitFields(mission);
  if (Object.hasOwn(mission, "endCommit") || !Object.hasOwn(mission, "startCommit")) return fields;

  const workspace = mission.workspace;
  const endCommit = gitCmd(workspace, ["rev-parse", "--verify", "HEAD"])?.trim() || null;
  if (!fields.startCommit) return { ...fields, endCommit };
  if (!endCommit) return { ...fields, gitReason: "end-commit-unavailable" };

  const maxBuffer = 64 * 1024 * 1024;
  // NUL delimiters preserve whitespace in paths.
  const committed = gitCmd(workspace, [
    "diff", "--name-only", "-z", "--no-relative", "--no-ext-diff", "--no-textconv",
    `${fields.startCommit}..${endCommit}`, "--",
  ], maxBuffer);
  // Treat dirty renames as a deletion and an addition so both paths can be counted.
  const dirty = gitCmd(workspace, [
    "--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z",
    "--no-renames", "--untracked-files=all",
  ], maxBuffer);
  if (committed === null || dirty === null) {
    return { ...fields, endCommit, gitReason: "changed-paths-unavailable" };
  }

  const paths = new Set(committed.split("\0").filter(Boolean));
  for (const entry of dirty.split("\0")) {
    if (entry) paths.add(entry.slice(3));
  }
  return {
    ...fields,
    endCommit,
    filesTouched: [...paths].sort().slice(0, MAX_FILES_TOUCHED),
    filesTouchedTotal: paths.size,
  };
}

function listNewCommits(workspace, baselineHead, currentHead) {
  if (!currentHead || (baselineHead && baselineHead === currentHead)) {
    return [];
  }
  const range = baselineHead ? `${baselineHead}..HEAD` : "HEAD";
  let raw = gitCmd(workspace, ["log", "--format=%H%x09%h%x09%s%x09%cI", range]);
  if (raw === null && baselineHead) {
    // Baseline commit may have been rebased/amended; fall back to recent commits.
    raw = gitCmd(workspace, ["log", "-n", "10", "--format=%H%x09%h%x09%s%x09%cI", "HEAD"]);
  }
  if (!raw || !raw.trim()) return [];
  return raw
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, shortSha, subject, committedAt] = line.split("\t");
      return { sha, shortSha, subject, committedAt };
    });
}

// Git Bash passes /d/Games/x through untouched (the shim sets MSYS2_ARG_CONV_EXCL), and Node on
// Windows would read it as \d\Games\x on the current drive. Map the MSYS drive form back to D:/Games/x.
export function fromMsysDrivePath(rawPath, platform = process.platform) {
  if (platform !== "win32" || typeof rawPath !== "string") return rawPath;
  const match = rawPath.match(/^\/(?:cygdrive\/)?([a-zA-Z])(?=\/|$)(.*)$/);
  return match ? `${match[1].toUpperCase()}:${match[2] || "/"}` : rawPath;
}

function resolveTargetPath(rawPath, workspace, cwd, preferCwd = false) {
  rawPath = fromMsysDrivePath(rawPath);
  if (isAbsolute(rawPath)) return resolve(rawPath);
  if (preferCwd) {
    const cwdCandidate = resolve(cwd, rawPath);
    if (existsSync(cwdCandidate)) return cwdCandidate;
  }
  return resolve(workspace, rawPath);
}

function parseAgentSpec(agentSpec, explicitLog, workspace, cwd) {
  const supported = "codex:<pid|log>, claude:<pid|log> or agy:<conversationId>";
  if (typeof agentSpec !== "string" || !agentSpec.trim()) {
    throw new Error(`Missing --agent. Expected ${supported}.`);
  }
  const colon = agentSpec.indexOf(":");
  if (colon <= 0) {
    throw new Error(`Invalid --agent "${agentSpec}". Expected ${supported}.`);
  }
  const client = agentSpec.slice(0, colon).trim().toLowerCase();
  const target = agentSpec.slice(colon + 1).trim();
  if (!target) {
    throw new Error(`Invalid --agent "${agentSpec}": missing target after "${client}:".`);
  }

  let logPath = explicitLog ? resolveTargetPath(explicitLog, workspace, cwd, true) : null;

  if (client === "codex" || client === "claude") {
    if (/^\d+$/.test(target)) {
      const pid = Number(target);
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        throw new Error(`Invalid ${client} PID "${target}".`);
      }
      return { raw: agentSpec, client, pid, conversationId: null, log: logPath };
    }
    const agentLog = resolveTargetPath(target, workspace, cwd, true);
    if (logPath && logPath !== agentLog) {
      throw new Error(`Conflicting log paths between --agent (${agentLog}) and --log (${logPath}).`);
    }
    return { raw: agentSpec, client, pid: null, conversationId: null, log: agentLog };
  }

  if (client === "agy") {
    if (/\s/.test(target) || target.length < 4) {
      throw new Error(`Invalid agy conversationId "${target}".`);
    }
    return { raw: agentSpec, client: "agy", pid: null, conversationId: target, log: logPath };
  }

  throw new Error(`Unsupported agent client "${client}". Expected ${supported}.`);
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

const QUOTA_ERROR_PATTERNS = [
  /\b(?:insufficient_quota|usage_limit_reached|quota_exceeded)\b/i,
  /you(?:'ve| have) hit your usage limit/i,
  /exceeded your (?:current )?quota/i,
  /\b(?:error|fatal|exception|429|failed)\b[^\n]{0,120}\b(?:quota|usage limit|rate_limit_exceeded)\b/i,
  /\b(?:quota|usage limit)\b[^\n]{0,80}\b(?:exceeded|exhausted|reached|depleted)\b/i,
  /\b(?:sem cota|cota esgotada|erro de cota)\b/i,
];

function readTailText(filePath, maxBytes = 16 * 1024) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const st = fstatSync(fd);
    const len = Math.min(st.size, maxBytes);
    const offset = Math.max(0, st.size - len);
    const buf = Buffer.alloc(len);
    if (len > 0) readSync(fd, buf, 0, len, offset);
    return { text: buf.toString("utf8"), mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

// A quota error only ends a mission when the log has also gone quiet: agents
// often quote quota text (READMEs, briefs) while they keep working.
export const QUOTA_LOG_IDLE_MS = 120_000;

export function detectQuotaErrorInLog(logPath, { now = Date.now(), idleMs = QUOTA_LOG_IDLE_MS } = {}) {
  const tail = readTailText(logPath);
  if (!tail || !tail.text) return null;
  if (now - tail.mtimeMs < idleMs) return null;
  const lines = tail.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tailLines = lines.slice(-10);
  for (let i = tailLines.length - 1; i >= 0; i -= 1) {
    const message = structuredErrorMessage(tailLines[i]);
    if (message && QUOTA_ERROR_PATTERNS.some((pattern) => pattern.test(message))) return message.slice(0, 200);
  }
  return null;
}

// Only structured error signals count: a JSON stream error event, or a line the CLI itself prints
// as "error:" / "fatal:". Free text that merely mentions quota (READMEs, briefs, tool output) does not.
function structuredErrorMessage(line) {
  if (line.startsWith("{")) {
    try {
      const event = JSON.parse(line);
      const type = String(event?.type ?? event?.event ?? "");
      if (!/(^|[._-])(error|failed|failure)$/i.test(type) && !event?.error) return null;
      const detail = event.error;
      const text = typeof detail === "string" ? detail : detail?.message ?? detail?.code ?? event.message ?? "";
      return String(text);
    } catch {
      return null;
    }
  }
  const m = line.match(/^\[?(?:error|fatal)\]?\s*[:\]-]\s*(.+)$/i);
  return m ? m[1] : null;
}

function readTranscriptTailEntries(transcriptPath) {
  const tail = readTailText(transcriptPath, 32 * 1024);
  if (!tail) return { entries: [], mtimeMs: null };
  const lines = tail.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const entries = [];
  for (const line of lines) {
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Partial leading chunk or malformed line; ignore.
    }
  }
  return { entries, mtimeMs: tail.mtimeMs };
}

function parseAgyTailLines(stdout) {
  if (typeof stdout !== "string" || !stdout.trim()) return [];
  const out = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const m = rawLine.match(/^\[\s*(\d+)\]\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/);
    if (m) {
      out.push({
        stepIndex: Number(m[1]),
        type: m[2],
        status: m[3],
        source: m[4],
        content: m[5]?.trim() ?? "",
      });
    }
  }
  return out;
}

function tryParseJson(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function inspectAgyConversation(conversationId, {
  runAgyFn = runAgy,
  now = Date.now(),
  cwd,
  errorGraceMinutes = DEFAULT_ERROR_GRACE_MINUTES,
} = {}) {
  const graceMs = (Number.isFinite(errorGraceMinutes) && errorGraceMinutes > 0
    ? errorGraceMinutes
    : DEFAULT_ERROR_GRACE_MINUTES) * 60 * 1000;
  const [ledgerRes, showRes] = await Promise.allSettled([
    runAgyFn("ledger", ["--json"], { cwd, timeoutMs: AGY_PROBE_TIMEOUT_MS, json: true }),
    runAgyFn("show", [conversationId, "--steps", "10", "--json"], { cwd, timeoutMs: AGY_PROBE_TIMEOUT_MS, json: true }),
  ]);

  let ledgerEntry = null;
  if (ledgerRes.status === "fulfilled" && ledgerRes.value) {
    const parsed = ledgerRes.value.json ?? tryParseJson(ledgerRes.value.stdout);
    const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    const low = conversationId.toLowerCase();
    const matches = entries.filter((e) => {
      const cid = String(e?.conversationId ?? "").toLowerCase();
      return cid === low || cid.startsWith(low);
    });
    if (matches.length > 0) {
      ledgerEntry = matches.at(-1);
    }
  }

  let show = null;
  if (showRes.status === "fulfilled" && showRes.value) {
    show = showRes.value.json ?? tryParseJson(showRes.value.stdout);
  }

  if (ledgerEntry?.deleted && !show) {
    return {
      available: true,
      finished: true,
      active: false,
      lastActivityMs: null,
      reason: "conversa removida no ledger agy",
      ledgerStatus: ledgerEntry.status ?? "deleted",
    };
  }

  let transcriptEntries = [];
  let transcriptMtimeMs = null;
  if (typeof show?.transcript === "string" && show.transcript) {
    const t = readTranscriptTailEntries(show.transcript);
    transcriptEntries = t.entries;
    transcriptMtimeMs = t.mtimeMs;
  }

  let tailLines = [];
  if (transcriptEntries.length === 0) {
    try {
      const tailRes = await runAgyFn("tail", [conversationId, "-n", "10"], { cwd, timeoutMs: AGY_PROBE_TIMEOUT_MS });
      if (tailRes?.stdout) {
        tailLines = parseAgyTailLines(tailRes.stdout);
      }
    } catch {
      // Tail unavailable; continue with show/ledger data.
    }
  }

  const steps = Array.isArray(show?.steps) ? show.steps : [];
  const lastStep = steps.at(-1) ?? null;
  const lastTranscript = transcriptEntries.at(-1) ?? null;
  const lastTail = tailLines.at(-1) ?? null;
  const errorEntries = transcriptEntries.length ? transcriptEntries : tailLines;
  const failures = errorEntries.length ? errorEntries.filter((entry) => entry.type === "ERROR_MESSAGE").length : null;

  const tCreatedMs = typeof lastTranscript?.created_at === "string" ? Date.parse(lastTranscript.created_at) : NaN;
  let lastActivityMs = Number.isFinite(tCreatedMs) ? tCreatedMs : transcriptMtimeMs;
  const finishedAtMs = typeof show?.finishedAt === "string" ? Date.parse(show.finishedAt) : NaN;
  if (Number.isFinite(finishedAtMs)) {
    lastActivityMs = lastActivityMs ? Math.max(lastActivityMs, finishedAtMs) : finishedAtMs;
  }

  // Check if ledger marks deleted after show confirmed no running steps.
  if (ledgerEntry?.deleted) {
    return {
      available: true,
      finished: true,
      active: false,
      lastActivityMs,
      failures,
      reason: "conversa removida no ledger agy",
      ledgerStatus: ledgerEntry.status ?? "deleted",
    };
  }

  const isInProgressStep = (st) => {
    const up = typeof st === "string" ? st.toUpperCase() : "";
    return st === 1 || st === 2 || st === 8 ||
      up === "RUNNING" || up === "PENDING" || up === "BUSY" || up === "WAITING" || up === "STREAMING";
  };

  // If SQLite steps show active progress (e.g. a retry step started after a transcript ERROR_MESSAGE), keep RUNNING.
  if (steps.some((s) => isInProgressStep(s?.status))) {
    return {
      available: true,
      finished: false,
      active: true,
      lastActivityMs,
      failures,
      reason: "passo agy em andamento",
      ledgerStatus: ledgerEntry?.status ?? null,
    };
  }

  // Check explicit ERROR_MESSAGE in transcript / tail (only if no newer SQLite step superseded it).
  const transcriptIdx = Number.isFinite(lastTranscript?.step_index) ? lastTranscript.step_index : null;
  const tailIdx = Number.isFinite(lastTail?.stepIndex) ? lastTail.stepIndex : null;
  const lastStepIdx = Number.isFinite(lastStep?.idx) ? lastStep.idx : null;
  const hasNewerSqliteStep =
    lastStepIdx !== null &&
    ((transcriptIdx !== null && lastStepIdx > transcriptIdx) ||
      (lastTranscript === null && tailIdx !== null && lastStepIdx > tailIdx));

  if (!hasNewerSqliteStep && (lastTranscript?.type === "ERROR_MESSAGE" || lastTail?.type === "ERROR_MESSAGE")) {
    const ageMs = Number.isFinite(lastActivityMs) ? now - lastActivityMs : Infinity;
    const daemonFinished = isConversationIdleOrFinished(show, ledgerEntry);
    if (daemonFinished || ageMs >= graceMs) {
      const rawErr = extractAgyErrorText(lastTranscript, show, lastStep, lastTail);
      const cleanErr = sanitizeErrorSummary(rawErr, 160);
      return {
        available: true,
        finished: true,
        active: false,
        lastActivityMs,
        failures,
        reason: cleanErr ? `conversa agy parou em erro: ${cleanErr}` : "conversa agy parou em erro: erro sem texto no daemon",
        ledgerStatus: ledgerEntry?.status ?? null,
      };
    }
    return {
      available: true,
      finished: false,
      active: true,
      lastActivityMs,
      failures,
      reason: "conversa agy em retry após ERROR_MESSAGE recente",
      ledgerStatus: ledgerEntry?.status ?? null,
    };
  }

  // Check for any in-progress step in transcript / tail.
  if (isInProgressStep(lastTranscript?.status) ||
      isInProgressStep(lastTail?.status)) {
    return {
      available: true,
      finished: false,
      active: true,
      lastActivityMs,
      failures,
      reason: "passo agy em andamento",
      ledgerStatus: ledgerEntry?.status ?? null,
    };
  }

  // Check explicit error/cancelled step status in SQLite steps.
  // Note: status 7 is a tool execution failure (e.g. step_type 132), NOT conversation termination.
  // Tool steps (132) also never terminate a conversation on their own.
  const isFailedStatus = (st) => {
    const up = typeof st === "string" ? st.toUpperCase() : "";
    return st === 4 || st === 6 || up === "ERROR" || up === "CANCELLED" || up === "CANCELED";
  };
  if (lastStep && lastStep.step_type !== 132 && isFailedStatus(lastStep.status)) {
    return {
      available: true,
      finished: true,
      active: false,
      lastActivityMs,
      failures: Math.max(failures ?? 0, 1),
      reason: `conversa agy terminou com status ${lastStep.status}`,
      ledgerStatus: ledgerEntry?.status ?? null,
    };
  }

  // Check transcript terminal response (PLANNER_RESPONSE DONE without pending tool_calls).
  if (lastTranscript) {
    const hasTools = Array.isArray(lastTranscript.tool_calls) && lastTranscript.tool_calls.length > 0;
    if (lastTranscript.type === "PLANNER_RESPONSE" && lastTranscript.status === "DONE" && !hasTools) {
      return {
        available: true,
        finished: true,
        active: false,
        lastActivityMs,
        failures,
        reason: "conversa agy terminou (PLANNER_RESPONSE sem tool_calls) sem relatório novo",
        ledgerStatus: ledgerEntry?.status ?? null,
      };
    }
  }

  // Check rendered tail fallback when transcript file was not readable directly.
  if (lastTail) {
    if (lastTail.type === "PLANNER_RESPONSE" && lastTail.status === "DONE" && lastTail.content) {
      return {
        available: true,
        finished: true,
        active: false,
        lastActivityMs,
        failures,
        reason: "conversa agy terminou (tail PLANNER_RESPONSE) sem relatório novo",
        ledgerStatus: ledgerEntry?.status ?? null,
      };
    }
  }

  // Check SQLite step_type 15 (PLANNER_RESPONSE) DONE when no transcript/tail detail contradicts.
  if (lastStep && (lastStep.status === 3 || String(lastStep.status).toUpperCase() === "DONE") && lastStep.step_type === 15) {
    const ageMs = Number.isFinite(lastActivityMs) ? now - lastActivityMs : Infinity;
    if (!lastTranscript && ageMs >= graceMs) {
      return {
        available: true,
        finished: true,
        active: false,
        lastActivityMs,
        failures,
        reason: "conversa agy terminou (step 15 DONE) sem relatório novo",
        ledgerStatus: ledgerEntry?.status ?? null,
      };
    }
  }

  if (!show && !ledgerEntry && tailLines.length === 0) {
    return {
      available: false,
      finished: false,
      active: false,
      lastActivityMs: null,
      reason: "sonda agy indisponível",
      ledgerStatus: null,
    };
  }

  if (isConversationIdleOrFinished(show, ledgerEntry)) {
    return {
      available: true,
      finished: true,
      active: false,
      lastActivityMs,
      failures,
      reason: "conversa agy ociosa ou encerrada no daemon sem relatório novo",
      ledgerStatus: ledgerEntry?.status ?? null,
    };
  }

  return {
    available: true,
    finished: false,
    active: Boolean(lastActivityMs && now - lastActivityMs < graceMs),
    lastActivityMs,
    failures,
    reason: "conversa agy sem sinal de término",
    ledgerStatus: ledgerEntry?.status ?? null,
  };
}

export function isMissionActive(id, env = process.env) {
  const slug = assertSlug(id, "id");
  return existsSync(activeMissionPath(slug, env));
}

export const MISSION_RISKS = ["low", "med", "high"];
export const VERIFICATION_STATUSES = ["unverified", "passed", "edited", "rejected"];

// The agent finishing is never an approval: every mission starts and is archived as "unverified"
// until an independent check or the owner says otherwise.
export function unverifiedVerification() {
  return { status: "unverified", checkExit: null, proofRevision: null, ownerVerdict: null };
}

function missionLedgerFields(options) {
  const task = options.task === undefined || options.task === null ? null : String(options.task).trim();
  if (options.task !== undefined && options.task !== null && (!task || task.length > 200)) {
    throw new Error("--task precisa de um texto curto (até 200 caracteres).");
  }
  const risk = options.risk ?? null;
  if (risk !== null && !MISSION_RISKS.includes(risk)) throw new Error("--risk precisa ser low, med ou high.");
  const reworkOf = options.reworkOf ?? null;
  if (reworkOf !== null) assertSlug(reworkOf, "rework-of");
  return { task: task || null, risk, reworkOf, verification: unverifiedVerification() };
}

function prepareMissionRecord(options, { cwd, env }) {
  const id = assertSlug(options.id, "id");
  if (!options.workspace || typeof options.workspace !== "string") {
    throw new Error("Missing --workspace <dir>.");
  }
  const workspace = resolve(cwd, fromMsysDrivePath(options.workspace));
  const wsStat = statSync(workspace, { throwIfNoEntry: false });
  if (!wsStat || !wsStat.isDirectory()) {
    throw new Error(`Workspace directory not found: ${workspace}`);
  }

  if ((!options.automaticPool || options.report != null) && (!options.report || typeof options.report !== "string")) {
    throw new Error("Missing --report <file>.");
  }

  if (isMissionActive(id, env)) {
    throw new Error(`Mission '${id}' is already active. Archive it with 'pathos mission done ${id}' or choose another --id.`);
  }

  const agent = parseAgentSpec(options.agent, options.log, workspace, cwd);
  assertLogAvailable(agent.log, env);
  const reportPath = options.report ? resolveTargetPath(options.report, workspace, cwd, false) : null;
  const reportBaseline = inspectFileSnapshot(reportPath);
  const logBaseline = agent.log ? inspectStatSnapshot(agent.log) : null;
  const gitState = captureGitState(workspace);
  const nowMs = Date.now();

  return {
    schema: MISSION_SCHEMA,
    id,
    ...(options.automaticPool ? { automaticPool: true } : {}),
    registrationId: randomUUID(),
    workspace,
    startCommit: gitState.head,
    branch: gitState.branch,
    gitReason: !gitState.inside ? "not-a-git-worktree" : gitState.head ? null : "no-start-commit",
    agent,
    report: {
      path: reportPath,
      baseline: reportBaseline,
    },
    log: {
      path: agent.log,
      baseline: logBaseline,
    },
    git: {
      inside: gitState.inside,
      gitDir: gitState.gitDir,
      baselineHead: gitState.head,
      baselineBranch: gitState.branch,
      baselineStatusHash: gitState.statusHash,
      baselineDirtyMaxMtimeMs: gitState.dirtyMaxMtimeMs,
      baselineHeadLogMtimeMs: gitState.headLogMtimeMs,
      baselineHeadRefMtimeMs: gitState.headRefMtimeMs,
    },
    startedAt: new Date(nowMs).toISOString(),
    startedAtMs: nowMs,
    ...missionLedgerFields(options),
    lastKnownState: "RUNNING",
    archivedAt: null,
  };

}

export function startMission(options, { cwd = process.cwd(), env = process.env } = {}) {
  const record = prepareMissionRecord(options, { cwd, env });
  writeJsonAtomic(activeMissionPath(record.id, env), record);
  return record;
}

export async function prepareMeasuredMission(options, { cwd = process.cwd(), env = process.env, runAgyFn } = {}) {
  const record = prepareMissionRecord(options, { cwd, env });
  const { captureMissionQuota, missionAccount, missionClient, missionModel, missionSession } = await import("./mission-measurement.mjs");
  const { missionPrediction } = await import("./mission-plan.mjs");
  const client = missionClient(record.agent);
  const account = missionAccount(client, options.account, env);
  if (options.model !== undefined && (typeof options.model !== "string" || !options.model.trim())) {
    throw new Error("Missing --model <id>.");
  }
  const model = options.model && missionModel(client, options.model);
  const prediction = missionPrediction(missionDataHome(env), options.plan, client, account.name, model);
  const sessionId = missionSession(record.agent, options.session);
  const quotaStart = await captureMissionQuota(client, account, { env, cwd: record.workspace, runAgyFn });
  return {
    ...record, task: record.task ?? prediction?.task ?? null,
    account, model: model ?? prediction?.model ?? null, sessionId, quotaStart, prediction,
  };
}

export async function registerMeasuredMission(record, { env = process.env, conversationId } = {}) {
  const { withStateLock } = await import("./pool.mjs");
  if (conversationId) {
    const agent = parseAgentSpec(`agy:${conversationId}`, undefined, record.workspace, record.workspace);
    record = { ...record, agent, sessionId: conversationId };
  }
  const path = activeMissionPath(record.id, env);
  return withStateLock(join(missionsDir(env), "log-registration"), () => {
    if (existsSync(path)) throw new Error(`Mission '${record.id}' is already active.`);
    assertLogAvailable(record.agent?.log, env);
    writeJsonAtomic(path, record);
    return record;
  });
}

function assertLogAvailable(log, env) {
  if (!log) return;
  const key = (p) => process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  // Only open missions: an archived one is protected at measurement time (log modified after archivedAt is not reread),
  // and sequential Codex missions legitimately share the native rollout file.
  const missions = loadActiveMissions(env);
  const used = new Set(missions.map((m) => m.log?.path ?? m.agent?.log).filter(Boolean).map(key));
  const owner = missions.find((m) => {
    const path = m.log?.path ?? m.agent?.log;
    return path && key(path) === key(log);
  });
  if (!owner) return;
  const ext = extname(log);
  const base = ext ? log.slice(0, -ext.length) : log;
  let n = 2;
  let suggestion = `${base}-${n}${ext}`;
  while (used.has(key(suggestion)) || existsSync(suggestion)) suggestion = `${base}-${++n}${ext}`;
  throw new Error(`Log already belongs to mission '${owner.id}'. Choose a free --log, for example: ${suggestion}`);
}

// Stores the pool profile on an active mission so mission plan --history can compare lean and full runs.
export async function recordMissionProfile(id, profile, { env = process.env } = {}) {
  const path = activeMissionPath(assertSlug(id, "mission"), env);
  if (!existsSync(path)) return false;
  const { withStateLock } = await import("./pool.mjs");
  return withStateLock(path, () => {
    const record = readJsonFile(path);
    if (!record) return false;
    writeJsonAtomic(path, { ...record, profile });
    return true;
  });
}

// Stores which pool account ran the mission and the session it announced, so mission done reads the
// telemetry in that account's home. On the first attempt, a quota baseline taken on another account is
// retaken on the account that runs, so the quota delta compares the same account.
export async function recordMissionRun(id, {
  client, account, sessionId, pid,
}, { env = process.env, now = Date.now() } = {}) {
  const path = activeMissionPath(assertSlug(id, "mission"), env);
  if (!existsSync(path) || !account?.name) return false;
  const current = readJsonFile(path);
  if (!current) return false;
  const { captureMissionQuota, missionClient } = await import("./mission-measurement.mjs");
  const sameClient = missionClient(current.agent) === client;
  const runAccount = { name: account.name, home: account.home, paid: Boolean(account.paid) };
  const firstAttempt = !current.poolRun;
  const rebase = sameClient && firstAttempt && current.account?.name !== account.name;
  const quotaStart = rebase ? await captureMissionQuota(client, runAccount, { env, now }) : null;
  const { withStateLock } = await import("./pool.mjs");
  return withStateLock(path, () => {
    const record = readJsonFile(path);
    if (!record) return false;
    if(record.localDelivery)throw Object.assign(new Error("Missão já entregue pelo N1ND."),{code:"N1ND_DELIVERED"});
    const previous = record.poolRun ?? {};
    const accounts = [...new Set([...(previous.accounts ?? []), account.name])];
    const next = {
      ...record,
      ...(pid ? { agent: { ...record.agent, raw: `${client}:${pid}`, pid } } : {}),
      poolRun: {
        client, account: runAccount, accounts,
        sessionId: sessionId === undefined ? previous.sessionId ?? null : sessionId,
        updatedAt: new Date(now).toISOString(),
      },
    };
    if (rebase) {
      next.registeredAccount = record.account ?? null;
      next.account = runAccount;
      next.quotaStart = quotaStart;
    }
    writeJsonAtomic(path, next);
    return true;
  });
}

// A local N1ND delivery may only touch an open mission that no model run owns: same client and workspace,
// no pool run, session or log, and no other live agent process.
export function assertLocalDeliveryEligible(record, { client, workspace, registrationId, pidAliveFn = isPidAlive }) {
  if (!record) throw new Error("Missão não encontrada para a entrega local.");
  if (registrationId !== undefined && record.registrationId !== registrationId) throw new Error("A missão mudou durante a entrega local.");
  const key = (p) => process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
  if (!record.workspace || key(record.workspace) !== key(workspace)) throw new Error("O workspace da missão difere da pasta atual.");
  const recorded = record.agent?.client ?? String(record.agent?.raw ?? "").split(":")[0];
  if (recorded !== client) throw new Error(`A missão pertence ao cliente ${recorded || "desconhecido"}, não a ${client}.`);
  if (record.poolRun || record.sessionId || record.agent?.log || record.log?.path) {
    throw new Error("A missão já tem execução, sessão ou log de modelo; a entrega local não a assume.");
  }
  if (record.localDelivery) throw new Error("A missão já tem entrega local registrada.");
  const pid = record.agent?.pid;
  if (Number.isInteger(pid) && pid !== process.pid && pidAliveFn(pid)) {
    throw new Error(`O processo ${pid} da missão segue vivo; a entrega local não corre em paralelo.`);
  }
}

// Persists the receipt (registration + report hash) that mission done checks. Nothing is deleted.
export async function recordLocalDelivery(id, {
  client, workspace, registrationId, reportPath, text, request, operation, origin, write,
}, { env = process.env, now = Date.now(), pidAliveFn = isPidAlive } = {}) {
  const path = activeMissionPath(assertSlug(id, "mission"), env);
  const { withStateLock } = await import("./pool.mjs");
  return withStateLock(path, () => {
    const record = existsSync(path) ? readJsonFile(path) : null;
    assertLocalDeliveryEligible(record, { client, workspace, registrationId, pidAliveFn });
    if (!registrationId || record.report?.path !== reportPath) throw new Error("Destino da missão mudou.");
    const localDelivery = {
      requestSha256:createHash("sha256").update(request).digest("hex"), operation, origin,
      registrationId, client, workspace: resolve(workspace), reportPath,
      reportSha256: createHash("sha256").update(text).digest("hex"), bytes: Buffer.byteLength(text),
      deliveredAt: new Date(now).toISOString(),
    };
    write(reportPath,text);
    try { writeJsonAtomic(path, { ...record, localDelivery }); }
    catch (err) { throw new Error("Relatório preservado, falha ao registrar recibo: "+err.message); }
    return localDelivery;
  });
}

function checkLocalReceipt(mission) {
  const receipt = mission.localDelivery;
  const base = { ...receipt, checkedAt: new Date().toISOString() };
  if (receipt.registrationId !== mission.registrationId) return { ...base, verified: false, reason: "registration-mismatch" };
  let current = null;
  try {
    const st = lstatSync(receipt.reportPath, { throwIfNoEntry: false });
    if (!st) return { ...base, verified: false, reason: "report-missing", currentSha256: null };
    if (!st.isFile()) return { ...base, verified: false, reason: "report-not-regular", currentSha256: null };
    current = createHash("sha256").update(readFileSync(receipt.reportPath)).digest("hex");
  } catch {
    return { ...base, verified: false, reason: "report-unreadable", currentSha256: null };
  }
  return current === receipt.reportSha256
    ? { ...base, verified: true, reason: null, currentSha256: current }
    : { ...base, verified: false, reason: "report-changed", currentSha256: current };
}

function loadActiveMissions(env = process.env) {
  const dir = missionsDir(env);
  if (!existsSync(dir)) return [];
  const items = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const data = readJsonFile(join(dir, name));
    if (data && typeof data.id === "string") {
      items.push(data);
    }
  }
  return items.sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0) || a.id.localeCompare(b.id));
}

function loadArchivedMissions(env = process.env) {
  const dir = archiveDir(env);
  if (!existsSync(dir)) return [];
  const items = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".json")) continue;
    const data = readJsonFile(join(dir, name));
    if (data && typeof data.id === "string") {
      items.push(data);
    }
  }
  return items.sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0) || a.id.localeCompare(b.id));
}

export function loadCompletedMissions(env = process.env) {
  return [...loadArchivedMissions(env), ...loadActiveMissions(env).filter(({ completedAt }) => completedAt)];
}

export async function evaluateMission(mission, {
  staleMinutes = DEFAULT_STALE_MINUTES,
  errorGraceMinutes = DEFAULT_ERROR_GRACE_MINUTES,
  now = Date.now(),
  isPidAliveFn = isPidAlive,
  runAgyFn = runAgy,
} = {}) {
  const startedAtMs = Number.isFinite(mission.startedAtMs) ? mission.startedAtMs : Date.parse(mission.startedAt);
  const reportBaseline = mission.report?.baseline ?? { status: "ausente", present: false, sha256: null, mtimeMs: null };
  const currentReport = inspectFileSnapshot(mission.report?.path);

  const hashChanged = currentReport.present && currentReport.sha256 !== reportBaseline.sha256;
  const newerThanStart =
    currentReport.present &&
    Number.isFinite(currentReport.mtimeMs) &&
    currentReport.mtimeMs >= startedAtMs - 5 &&
    (!reportBaseline.present || !Number.isFinite(reportBaseline.mtimeMs) || currentReport.mtimeMs >= reportBaseline.mtimeMs);
  const reportDone = Boolean(hashChanged && newerThanStart);

  // Check log activity and quota error.
  const logPath = mission.log?.path ?? mission.agent?.log ?? null;
  const logBaseline = mission.log?.baseline ?? null;
  const currentLog = logPath ? inspectStatSnapshot(logPath) : null;
  const logChanged = Boolean(
    currentLog?.present &&
    (!logBaseline?.present ||
      currentLog.mtimeMs > (logBaseline.mtimeMs ?? -Infinity) ||
      currentLog.size !== logBaseline.size)
  );
  const logActivityMs = logChanged && Number.isFinite(currentLog.mtimeMs) ? currentLog.mtimeMs : null;
  const reportActivityMs =
    currentReport.present &&
    (!reportBaseline.present || currentReport.mtimeMs > (reportBaseline.mtimeMs ?? -Infinity))
      ? currentReport.mtimeMs
      : null;

  // Check git worktree activity and new commits since start.
  const wsExists = Boolean(mission.workspace && statSync(mission.workspace, { throwIfNoEntry: false })?.isDirectory());
  const currentGit = wsExists ? captureGitState(mission.workspace) : { inside: false, head: null };
  const newCommits =
    currentGit.inside ? listNewCommits(mission.workspace, mission.git?.baselineHead ?? null, currentGit.head) : [];

  let gitActivityMs = null;
  if (currentGit.inside) {
    const headChanged = currentGit.head !== (mission.git?.baselineHead ?? null);
    if (headChanged) {
      gitActivityMs = Math.max(
        gitActivityMs ?? 0,
        currentGit.headCommitAtMs ?? 0,
        currentGit.headLogMtimeMs ?? 0,
        currentGit.headRefMtimeMs ?? 0
      );
    }
    if (
      Number.isFinite(currentGit.headLogMtimeMs) &&
      (!Number.isFinite(mission.git?.baselineHeadLogMtimeMs) || currentGit.headLogMtimeMs > mission.git.baselineHeadLogMtimeMs)
    ) {
      gitActivityMs = Math.max(gitActivityMs ?? 0, currentGit.headLogMtimeMs);
    }
    if (currentGit.dirtyMaxMtimeMs > (mission.git?.baselineDirtyMaxMtimeMs ?? 0)) {
      gitActivityMs = Math.max(gitActivityMs ?? 0, currentGit.dirtyMaxMtimeMs);
    }
    if (currentGit.statusHash !== (mission.git?.baselineStatusHash ?? null)) {
      gitActivityMs = Math.max(gitActivityMs ?? 0, currentGit.dirtyMaxMtimeMs || now);
    }
  }

  // Inspect agent-specific liveness.
  let deadReason = null;
  let agentState = {};
  let agyActivityMs = null;

  if (["codex", "claude"].includes(mission.agent?.client)) {
    const { client } = mission.agent;
    const pid = mission.agent.pid ?? null;
    const pidAlive = pid !== null ? isPidAliveFn(pid) : null;
    // Never call a live process dead for quota: the error only counts once the PID is gone or unknown.
    const quotaError = logPath && pidAlive !== true ? detectQuotaErrorInLog(logPath) : null;
    if (pid !== null && !pidAlive) {
      deadReason = `PID ${client} ${pid} não existe mais` + (quotaError ? `; log termina em erro de cota: ${quotaError}` : "");
    } else if (quotaError) {
      deadReason = `log termina em erro de cota: ${quotaError}`;
    }
    agentState = { client, pid, pidAlive, quotaError };
  } else if (mission.agent?.client === "agy") {
    const agyInfo = await inspectAgyConversation(mission.agent.conversationId, {
      runAgyFn,
      now,
      cwd: mission.workspace,
      errorGraceMinutes,
    });
    if (Number.isFinite(agyInfo.lastActivityMs)) {
      agyActivityMs = agyInfo.lastActivityMs;
    }
    if (agyInfo.finished) {
      deadReason = agyInfo.reason;
    }
    agentState = {
      client: "agy",
      conversationId: mission.agent.conversationId,
      ...agyInfo,
    };
  }

  const activityCandidates = [startedAtMs, reportActivityMs, logActivityMs, gitActivityMs, agyActivityMs].filter((v) =>
    Number.isFinite(v)
  );
  const lastActivityMs = Math.max(...activityCandidates);
  const inactiveMs = Math.max(0, now - lastActivityMs);
  const inactiveMinutes = Math.round((inactiveMs / 60_000) * 100) / 100;
  const staleThresholdMs = staleMinutes * 60_000;

  let state;
  let reason;
  if (mission.archivedAt) {
    state = "ARCHIVED";
    reason = `arquivada em ${mission.archivedAt}`;
  } else if (reportDone) {
    state = "DONE";
    reason = "relatório novo gravado com hash alterado";
  } else if (deadReason) {
    state = "DEAD";
    reason = deadReason;
  } else if (inactiveMs >= staleThresholdMs) {
    state = "STALE";
    reason = `sem atividade em relatório, log ou git há ${inactiveMinutes} min (limite ${staleMinutes} min)`;
  } else {
    state = "RUNNING";
    reason = newCommits.length
      ? `ativa (${newCommits.length} commit(s) novo(s))`
      : agentState.reason || "em execução";
  }

  return {
    id: mission.id,
    state,
    reason,
    ...missionGitFields(mission),
    agent: mission.agent,
    workspace: mission.workspace,
    startedAt: mission.startedAt,
    lastActivityAt: new Date(lastActivityMs).toISOString(),
    inactiveMinutes,
    staleMinutes,
    errorGraceMinutes,
    archivedAt: mission.archivedAt ?? null,
    report: {
      path: mission.report?.path ?? null,
      baselineStatus: reportBaseline.status ?? (reportBaseline.present ? "present" : "ausente"),
      baselineHash: reportBaseline.sha256 ?? null,
      baselineMtime: reportBaseline.mtime ?? null,
      currentStatus: currentReport.status,
      currentHash: currentReport.sha256,
      currentMtime: currentReport.mtime,
      changed: hashChanged,
      newerThanStart,
    },
    log: logPath
      ? {
          path: logPath,
          present: Boolean(currentLog?.present),
          mtime: currentLog?.mtime ?? null,
          changed: logChanged,
        }
      : null,
    git: {
      inside: Boolean(currentGit.inside),
      baselineHead: mission.git?.baselineHead ?? null,
      currentHead: currentGit.head ?? null,
      newCommitsCount: newCommits.length,
      newCommits,
    },
    agentState,
  };
}

async function persistCompletedMissionGit(mission, env) {
  if (!Object.hasOwn(mission, "startCommit") || Object.hasOwn(mission, "endCommit")) {
    return missionGitFields(mission);
  }
  const path = activeMissionPath(mission.id, env);
  const { withStateLock } = await import("./pool.mjs");
  return withStateLock(path, () => {
    const current = readJsonFile(path);
    if (current?.registrationId !== mission.registrationId || current?.startedAtMs !== mission.startedAtMs) {
      return missionGitFields(mission);
    }
    const fields = completedMissionGit(current);
    if (!Object.hasOwn(current, "endCommit")) {
      writeJsonAtomic(path, { ...current, ...fields, completedAt: new Date().toISOString() });
    }
    return fields;
  });
}

export async function getMissionStatus({
  ids = [],
  staleMinutes = DEFAULT_STALE_MINUTES,
  errorGraceMinutes = DEFAULT_ERROR_GRACE_MINUTES,
  includeArchived = false,
  captureDone = false,
  now = Date.now(),
  env = process.env,
  isPidAliveFn = isPidAlive,
  runAgyFn = runAgy,
} = {}) {
  if (!Number.isFinite(staleMinutes) || staleMinutes <= 0) {
    throw new Error(`Invalid --stale-minutes "${staleMinutes}". Must be a positive number.`);
  }
  if (!Number.isFinite(errorGraceMinutes) || errorGraceMinutes <= 0) {
    throw new Error(`Invalid --error-grace-minutes "${errorGraceMinutes}". Must be a positive number.`);
  }
  let missions = loadActiveMissions(env);
  if (includeArchived) {
    missions = [...missions, ...loadArchivedMissions(env)];
  }
  if (ids.length > 0) {
    const wanted = new Set(ids.map((id) => assertSlug(id, "id")));
    const byId = new Map(missions.map((m) => [m.id, m]));
    for (const id of wanted) {
      if (!byId.has(id)) {
        throw new Error(`Mission '${id}' not found.`);
      }
    }
    missions = missions.filter((m) => wanted.has(m.id));
  }

  const evaluated = await Promise.all(
    missions.map(async (mission) => {
      const result = await evaluateMission(mission, { staleMinutes, errorGraceMinutes, now, isPidAliveFn, runAgyFn });
      if (captureDone && result.state === "DONE") {
        return { ...result, ...(await persistCompletedMissionGit(mission, env)) };
      }
      return result;
    })
  );
  return {
    schema: MISSION_SCHEMA,
    command: "status",
    generatedAt: new Date(now).toISOString(),
    staleMinutes,
    errorGraceMinutes,
    missions: evaluated,
  };
}

export function parseDurationMs(spec, defaultMs = DEFAULT_WAIT_TIMEOUT_MS) {
  if (spec === undefined || spec === null || spec === "") return defaultMs;
  if (typeof spec === "number" && Number.isFinite(spec) && spec > 0) return spec * 1000;
  const m = String(spec).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i);
  if (!m) {
    throw new Error(`Invalid duration "${spec}". Use e.g. 30m, 90s, 1h, or 500ms.`);
  }
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Duration "${spec}" must be greater than 0.`);
  }
  const unit = (m[2] ?? "s").toLowerCase();
  if (unit === "ms") return Math.round(value);
  if (unit === "s") return Math.round(value * 1000);
  if (unit === "m") return Math.round(value * 60_000);
  if (unit === "h") return Math.round(value * 3_600_000);
  throw new Error(`Unsupported duration unit "${unit}".`);
}

function sleepMs(ms, signal) {
  return new Promise((resolvePromise) => {
    if (signal?.aborted) return resolvePromise();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolvePromise();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function waitForMissions({
  ids = [],
  all = false,
  timeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
  intervalMs = DEFAULT_WAIT_INTERVAL_MS,
  staleMinutes = DEFAULT_STALE_MINUTES,
  errorGraceMinutes = DEFAULT_ERROR_GRACE_MINUTES,
  env = process.env,
  isPidAliveFn = isPidAlive,
  runAgyFn = runAgy,
  signal,
} = {}) {
  let targetIds = ids.map((id) => assertSlug(id, "id"));
  if (targetIds.length === 0) {
    if (all) {
      targetIds = loadActiveMissions(env).map((m) => m.id);
    } else {
      throw new Error("Specify at least one mission <id> (or pass --all).");
    }
  }
  if (targetIds.length === 0) {
    throw new Error("No active missions to wait on.");
  }

  const startMs = Date.now();
  const initialStatus = await getMissionStatus({
    ids: targetIds,
    captureDone: true,
    staleMinutes,
    errorGraceMinutes,
    now: startMs,
    env,
    isPidAliveFn,
    runAgyFn,
  });

  const initialById = new Map();
  const immediateChanges = [];
  for (const item of initialStatus.missions) {
    initialById.set(item.id, item.state);
    if (item.state === "DONE" || item.state === "DEAD") {
      immediateChanges.push({
        id: item.id,
        from: "RUNNING",
        to: item.state,
        reason: item.reason,
        mission: item,
      });
    }
  }

  if (immediateChanges.length > 0) {
    return {
      schema: MISSION_SCHEMA,
      command: "wait",
      timedOut: false,
      elapsedMs: Date.now() - startMs,
      changed: immediateChanges,
      missions: initialStatus.missions,
    };
  }

  const deadline = startMs + timeoutMs;
  while (Date.now() < deadline && !signal?.aborted) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleepMs(Math.min(intervalMs, remaining), signal);
    if (signal?.aborted) break;

    const current = await getMissionStatus({
      ids: targetIds,
      captureDone: true,
      staleMinutes,
      errorGraceMinutes,
      now: Date.now(),
      env,
      isPidAliveFn,
      runAgyFn,
    });

    const changed = [];
    for (const item of current.missions) {
      const prev = initialById.get(item.id);
      if (item.state !== prev) {
        changed.push({
          id: item.id,
          from: prev,
          to: item.state,
          reason: item.reason,
          mission: item,
        });
      }
    }
    if (changed.length > 0) {
      return {
        schema: MISSION_SCHEMA,
        command: "wait",
        timedOut: false,
        elapsedMs: Date.now() - startMs,
        changed,
        missions: current.missions,
      };
    }
  }

  const finalStatus = await getMissionStatus({
    ids: targetIds,
    captureDone: true,
    staleMinutes,
    errorGraceMinutes,
    now: Date.now(),
    env,
    isPidAliveFn,
    runAgyFn,
  });
  return {
    schema: MISSION_SCHEMA,
    command: "wait",
    timedOut: true,
    elapsedMs: Date.now() - startMs,
    changed: [],
    missions: finalStatus.missions,
  };
}

function writeTextAtomic(targetPath, text) {
  const dir = resolve(targetPath, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, targetPath);
}

function findMissionById(slug, env = process.env) {
  const activePath = activeMissionPath(slug, env);
  if (existsSync(activePath)) {
    const data = readJsonFile(activePath);
    if (data) return data;
  }
  const archDir = archiveDir(env);
  const directArchive = join(archDir, `${slug}.json`);
  if (existsSync(directArchive)) {
    const data = readJsonFile(directArchive);
    if (data) return data;
  }
  if (existsSync(archDir)) {
    const matches = readdirSync(archDir)
      .filter((n) => n.startsWith(`${slug}--`) && n.endsWith(".json"))
      .sort();
    if (matches.length > 0) {
      const data = readJsonFile(join(archDir, matches.at(-1)));
      if (data) return data;
    }
  }
  return null;
}

function extractFirstActionFromReport(reportPath) {
  if (!reportPath || !existsSync(reportPath)) return null;
  try {
    const raw = readFileSync(reportPath, "utf8").slice(0, 8192);
    const match = raw.match(/^#{1,3}\s+(?:Primeira a[cç][aã]o|Pr[oó]xima a[cç][aã]o|Next action|Next)\s*\r?\n([\s\S]*?)(?=\r?\n#{1,3}\s|$)/im);
    if (!match) return null;
    for (const line of match[1].split(/\r?\n/)) {
      const clean = line.replace(/^\s*[-*]\s*/, "").trim();
      if (clean) return clean.slice(0, 240);
    }
  } catch {
    return null;
  }
  return null;
}

export async function createMissionHandoff(id, {
  to = null,
  env = process.env,
  now = Date.now(),
  isPidAliveFn = isPidAlive,
  runAgyFn = runAgy,
} = {}) {
  const slug = assertSlug(id, "id");
  const mission = findMissionById(slug, env);
  if (!mission) {
    throw new Error(`Mission '${slug}' not found.`);
  }
  const evaluated = await evaluateMission(mission, { now, isPidAliveFn, runAgyFn });
  const wsExists = Boolean(mission.workspace && statSync(mission.workspace, { throwIfNoEntry: false })?.isDirectory());
  const gitNow = wsExists ? captureGitState(mission.workspace) : { branch: null };
  const branch = gitNow.branch ?? mission.git?.baselineBranch ?? "--";
  const reportPath = evaluated.report?.path ?? mission.report?.path ?? "--";
  const reportStatus = evaluated.report?.currentStatus ?? "ausente";
  const reportChanged = Boolean(evaluated.report?.changed);
  const newCommits = evaluated.git?.newCommits ?? [];
  const reportAction = mission.report?.path ? ` até gravar ${reportPath}` : "";

  const firstAction = extractFirstActionFromReport(evaluated.report?.path) ?? (
    evaluated.state === "DONE"
      ? `Revisar ${reportPath} e arquivar com pathos mission done ${slug}.`
      : newCommits.length > 0
        ? `Conferir git status e os ${newCommits.length} commit(s) novo(s) em ${mission.workspace} e continuar${reportAction}.`
        : `Inspecionar ${mission.workspace} (${evaluated.reason}) e continuar a missão ${slug}${reportAction}.`
  );

  const lines = [
    `# Handoff de Missão: ${slug}`,
    "",
    `- **Missão:** \`${slug}\` (agente \`${mission.agent?.raw ?? "--"}\`, início \`${mission.startedAt ?? "--"}\`)`,
  ];
  if (to) lines.push(`- **Destino:** \`${to}\``);
  lines.push(
    `- **Workspace:** \`${mission.workspace}\``,
    `- **Branch:** \`${branch}\``,
    `- **Status:** \`${evaluated.state}\` — ${evaluated.reason}`,
    `- **Relatório:** \`${reportPath}\` (${reportStatus}, ${reportChanged ? "alterado" : "inalterado"})`,
  );
  if (newCommits.length > 0) {
    lines.push(`- **Commits novos (${newCommits.length}):**`);
    for (const c of newCommits.slice(0, 10)) {
      lines.push(`  - \`${c.shortSha}\` ${c.subject}`);
    }
  } else {
    lines.push("- **Commits novos:** nenhum");
  }
  lines.push(`- **Primeira ação:** ${firstAction}`, "");

  const markdown = lines.join("\n");
  const handoffPath = join(missionsDir(env), `${slug}.handoff.md`);
  writeTextAtomic(handoffPath, markdown);

  return {
    schema: MISSION_SCHEMA,
    command: "handoff",
    missionId: slug,
    to: to ?? null,
    handoffPath,
    workspace: mission.workspace,
    branch,
    status: evaluated.state,
    reason: evaluated.reason,
    newCommits,
    report: {
      path: reportPath,
      status: reportStatus,
      changed: reportChanged,
    },
    firstAction,
    markdown,
  };
}

export async function archiveMission(id, {
  env = process.env,
  now = Date.now(),
  isPidAliveFn = isPidAlive,
  runAgyFn = runAgy,
  session,
  failures,
  exitCode,
  stream,
  force = false,
  local = false,
  stderr = process.stderr,
} = {}) {
  // A local N1ND delivery has no model session: only the pool, with an exit code, may declare it.
  if (local && exitCode === undefined) throw new Error("local usage requires a pool exit code.");
  const slug = assertSlug(id, "id");
  const activePath = activeMissionPath(slug, env);
  if (!existsSync(activePath)) {
    throw new Error(`Active mission '${slug}' not found.`);
  }
  const mission = readJsonFile(activePath);
  if (!mission) {
    throw new Error(`Failed to read mission '${slug}'.`);
  }
  const {
    captureMissionQuota, incompleteMeasurement, missionAccount, missionClient, missionQuotaDelta, missionRunAccount,
    missionSession, missionUsage,
  } = await import("./mission-measurement.mjs");
  const { missionCalibration } = await import("./mission-plan.mjs");
  const { sendPoolInbox, withStateLock } = await import("./pool.mjs");
  if (failures !== undefined && !/^\d+$/.test(String(failures))) throw new Error("--failures precisa de um inteiro não negativo.");
  if (failures !== undefined && !Number.isSafeInteger(Number(failures))) throw new Error("--failures fora do intervalo.");
  const client = missionClient(mission.agent);
  const explicitSession = missionSession(mission.agent, session ?? mission.sessionId ?? undefined);
  if (mission.sessionId && mission.sessionId !== explicitSession) throw new Error("--session differs from the registered session ID.");
  // A mission with a local receipt and no later model run stays local: no default account, no telemetry.
  const localReceipt = Boolean(mission.localDelivery) && !mission.poolRun && !mission.sessionId && session === undefined;
  const localMode = local || localReceipt;
  const account = localMode
    ? null
    : missionRunAccount(client, mission, env) ?? missionAccount(client, undefined, env);
  const receiptCheck = mission.localDelivery ? checkLocalReceipt(mission) : null;
  if (receiptCheck && !receiptCheck.verified) {
    stderr?.write?.(`PATHOS warning: relatório local da missão ${slug} não confere com o recibo (${receiptCheck.reason}).\n`);
  }
  const scopedAgy = (command, args, options) => runAgyFn(command, args, { ...options, env });
  // Same classification as `mission status`. Evaluate first: a refusal must not touch quota or state.
  const evaluated = await evaluateMission(mission, { now, isPidAliveFn, runAgyFn: scopedAgy }).catch(() => null);
  // Only the manual `mission done` is gated; the pool archives with an exit code, so its process is gone.
  const gated = exitCode === undefined;
  if (gated && evaluated?.state === "RUNNING" && !force) {
    return {
      schema: MISSION_SCHEMA,
      command: "done",
      archived: false,
      id: slug,
      state: evaluated.state,
      reason: evaluated.reason,
    };
  }
  const forcedWhileAlive = gated && force && evaluated?.state === "RUNNING";
  if (gated && evaluated?.state === "STALE") {
    stderr?.write?.(`PATHOS warning: mission ${slug} estava parada há ${Math.round(evaluated.inactiveMinutes)} min (STALE); arquivada mesmo assim.\n`);
  }
  const quotaEnd = localMode
    ? { client, account: account?.name ?? null, capturedAt: new Date(now).toISOString(), windows: {} }
    : await captureMissionQuota(client, account, { env, cwd: mission.workspace, now, runAgyFn });
  let usage = null;
  let sessionId = localMode ? null : explicitSession ?? mission.poolRun?.sessionId ?? null;
  let usageStatus = sessionId ? "unavailable" : "missing-session";
  if (localMode) {
    // Answered by the N1ND catalog: no model, no session, no tokens. Say so instead of leaving a gap.
    usage = {
      source: "n1nd-local", local: true, sessionId: null, model: null, models: [], totalTokens: 0,
      inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningOutputTokens: 0,
      costUsd: 0, coveredUsd: 0, costStatus: "local",
    };
    usageStatus = "local";
  } else {
    try {
      usage = missionUsage({ ...mission, account }, explicitSession, { now, env, stream });
      sessionId ??= usage?.sessionId ?? null;
      if (usage) usageStatus = "measured";
      else if (sessionId) usageStatus = "no-telemetry";
    } catch {
      // A missing or unreadable telemetry backend still allows archival.
    }
  }
  const quotaDelta = missionQuotaDelta(mission.quotaStart, quotaEnd);
  const incomplete = localMode ? [] : incompleteMeasurement({ usage, quotaDelta, account });

  const archivedAt = new Date(now).toISOString();
  const archivedRecord = {
    ...mission,
    archivedAt,
    finalState: exitCode === undefined ? evaluated?.state ?? null : exitCode === 0 ? "DONE" : "DEAD",
    finalReason: exitCode === undefined ? evaluated?.reason ?? null : `pool encerrou com código ${exitCode}`,
    ...(exitCode === undefined ? {} : { exitCode }),
    ...(mission.automaticPool && usage?.model ? { model: usage.model } : {}),
    ...(forcedWhileAlive ? { forcedWhileAlive: true, forcedState: evaluated.state, forcedReason: evaluated.reason } : {}),
    newCommitsCount: evaluated?.git?.newCommitsCount ?? 0,
    account, sessionId, quotaStart: mission.quotaStart ?? null, quotaEnd, quotaDelta, usage, usageStatus,
    ...(receiptCheck ? { localDelivery: receiptCheck } : {}),
    failures: failures === undefined ? evaluated?.agentState?.failures ?? null : Number(failures),
    calibration: missionCalibration(mission.prediction, usage, quotaDelta),
    task: mission.task ?? mission.prediction?.task ?? null,
    risk: mission.risk ?? null,
    reworkOf: mission.reworkOf ?? null,
    // Archiving records that the agent stopped, not that the work passed: a pool exit is always unverified.
    verification: exitCode !== undefined || !mission.verification ? unverifiedVerification() : mission.verification,
    ...(incomplete.length ? { measurementIncomplete: incomplete } : {}),
  };

  const dest = await withStateLock(activePath, () => {
    const current = readJsonFile(activePath);
    if (!current || current.registrationId !== mission.registrationId || current.startedAtMs !== mission.startedAtMs) {
      throw new Error(`Mission '${slug}' changed while it was being archived.`);
    }
    if (Boolean(current.localDelivery)!==Boolean(mission.localDelivery)) throw new Error("Delivery changed during archive.");
    if (localReceipt && (current.poolRun || current.sessionId || current.localDelivery?.reportSha256 !== mission.localDelivery.reportSha256)) {
      throw new Error(`Mission '${slug}' changed while it was being archived.`);
    }
    Object.assign(archivedRecord, completedMissionGit(current));
    const dir = archiveDir(env);
    let path = join(dir, `${slug}.json`);
    const previous = readJsonFile(path);
    if (previous && (previous.registrationId !== mission.registrationId || previous.startedAtMs !== mission.startedAtMs)) {
      path = join(dir, `${slug}--${mission.registrationId ?? archivedAt.replace(/[:.]/g, "-")}.json`);
    }
    writeJsonAtomic(path, archivedRecord);
    rmSync(activePath, { force: true });
    return path;
  });

// JANITOR-BEGIN
  // A delivery belongs to its recorded workspace, not the coordinator's cwd.
  // The archive is already durable and its verification status must not change.
  if (archivedRecord.finalState === "DONE" && receiptCheck?.verified !== false && !archivedRecord.forcedWhileAlive &&
      typeof mission.workspace === "string" && isAbsolute(mission.workspace) &&
      !/^[\\/]{2}/.test(mission.workspace)) {
    try {
      const { realpathSync } = await import("node:fs");
      const { relative, parse } = await import("node:path");
      const ws = mission.workspace;
      if (ws !== parse(ws).root && statSync(ws, { throwIfNoEntry: false })?.isDirectory() &&
          relative(ws, realpathSync.native(ws)) === "") {
        const { autoJanitor } = await import("./janitor.mjs");
        const result = await autoJanitor(ws, { client: "pathos", event: "MissionDone" }, { delivery: true });
        if (result?.error) throw Error();
      }
    } catch {
      stderr?.write?.("PATHOS warning: JANITOR delivery review incomplete.\n");
    }
  }
// JANITOR-END
  if (incomplete.length) {
    // An empty measurement must be seen: a silent null hides a reader that looked in the wrong place.
    const fields = incomplete.join(", ");
    stderr?.write?.(`PATHOS warning: medicao incompleta (${fields})
`);
    const where = account?.name ? ` conta ${client}/${account.name}` : "";
    await sendPoolInbox(`[medicao] ${slug}: medicao incompleta (${fields})${where}`, "review", {
      env, cwd: existsSync(mission.workspace ?? "") ? mission.workspace : process.cwd(), from: "mission-done",
    });
  }

  return {
    schema: MISSION_SCHEMA,
    command: "done",
    archived: true,
    archivePath: dest,
    mission: archivedRecord,
  };
}

function formatMissionStart(record) {
  const rep = record.report.baseline.present
    ? `${record.report.path} (sha256:${record.report.baseline.sha256.slice(0, 12)} mtime:${record.report.baseline.mtime})`
    : `${record.report.path} (ausente)`;
  const head = record.git.baselineHead ? record.git.baselineHead.slice(0, 8) : "none";
  return [
    `mission ${record.id} started`,
    `  agent:     ${record.agent.raw}`,
    `  workspace: ${record.workspace} (HEAD ${head})`,
    `  report:    ${rep}`,
    `  startedAt: ${record.startedAt}`,
  ].join("\n");
}

function formatMissionStatus(report) {
  if (report.missions.length === 0) {
    return "No active missions.";
  }
  const lines = [];
  for (const m of report.missions) {
    const commits = m.git.newCommitsCount > 0
      ? `${m.git.newCommitsCount} new commit(s)`
      : "0 new commits";
    lines.push(`${m.state.padEnd(7)} ${m.id}  [${m.agent.raw}]  ${commits}  (inactive ${m.inactiveMinutes}m)`);
    lines.push(`        reason: ${m.reason}`);
    if (m.filesTouchedTotal !== null) lines.push(`        ${m.filesTouchedTotal} arquivos`);
    if (m.git.newCommits.length > 0) {
      for (const c of m.git.newCommits.slice(0, 5)) {
        lines.push(`        + ${c.shortSha} ${c.subject}`);
      }
      if (m.git.newCommits.length > 5) {
        lines.push(`        ... +${m.git.newCommits.length - 5} more`);
      }
    }
  }
  return lines.join("\n");
}

function formatMissionWait(result) {
  if (result.timedOut) {
    return `TIMEOUT after ${Math.round(result.elapsedMs / 1000)}s (no state change)`;
  }
  return result.changed
    .map((c) => `${c.id}: ${c.from} -> ${c.to} (${c.reason})`)
    .join("\n");
}

export async function runMissionCli(args, subcommand, cwd = process.cwd(), out = console.log) {
  if (!subcommand || subcommand === "help") {
    out(missionHelp());
    return 0;
  }
  if (args.help) {
    out(missionHelp(subcommand));
    return 0;
  }

  if (subcommand === "verify") {
    assertKnownFlags(args, ["project", "mission", "stage", "json"], SUBCOMMAND_HELP.verify);
    const id = assertSlug(args._[2], "id");
    if (args._.length !== 3 || !args.project || !args.mission || !args.stage) throw new Error(SUBCOMMAND_HELP.verify);
    const { runMemory, projectForCwd } = await import("./memory.mjs");
    const { withStateLock } = await import("./pool.mjs");
    const dir = archiveDir();
    const matches = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json"))
      .map((name) => ({ path: join(dir, name), mission: readJsonFile(join(dir, name)) }))
      .filter((row) => row.mission?.id === id) : [];
    if (matches.length !== 1 || isMissionActive(id)) throw new Error("Missão arquivada ambígua, ausente ou reaberta.");
    const target = matches[0];
    if (target.mission.finalState !== "DONE" || target.mission.forcedWhileAlive) throw new Error("Aceite exige missão concluída (DONE).");
    if (!target.mission.workspace || projectForCwd(target.mission.workspace) !== args.project) throw new Error("Projeto da prova difere do projeto da missão.");
    const checkpoint = runMemory({ _: ["memory", "resume"], project: args.project, mission: args.mission, stage: args.stage }, cwd);
    const verification = acceptanceFromCheckpoint(checkpoint, { project: args.project, scope: args.mission, stage: args.stage });
    if (!verification) throw new Error("Aceite exige checkpoint atual sem conflito, teste pass e arquivo de prova disponível.");
    if (!target.mission.endCommit || checkpoint.build !== target.mission.endCommit) throw new Error("Build da prova deve ser o commit final registrado da missão.");
    await withStateLock(target.path, () => {
      const current = readJsonFile(target.path);
      if (!current || JSON.stringify(current) !== JSON.stringify(target.mission) || isMissionActive(id)) throw new Error("Missão mudou durante a verificação.");
      const fresh = runMemory({ _: ["memory", "resume"], project: args.project, mission: args.mission, stage: args.stage }, cwd);
      if (!acceptanceFromCheckpoint(fresh, verification)) throw new Error("A prova mudou durante a verificação.");
      writeJsonAtomic(target.path, { ...current, verification });
    });
    out(args.json ? JSON.stringify({ id, verification }, null, 2) : `mission ${id}: prova vinculada (${verification.proofRevision})`);
    return 0;
  }

  if (subcommand === "plan") {
    assertKnownFlags(args, ["task", "risk", "history", "json", "allowWindowsUac", "light", "verifyPlan", "line"], SUBCOMMAND_HELP.plan);
    const { buildMissionPlan, formatMissionPlan, formatMissionPlanHistory, missionPlanHistory, saveMissionPlan, lightMissionPlan } =
      await import("./mission-plan.mjs");
    if (args.light !== undefined || args.verifyPlan !== undefined || args.line !== undefined) {
      if (args.light !== true || args.history) throw new Error(SUBCOMMAND_HELP.plan);
      let input = args._[2];
      if (args.line !== undefined) {
        const lines = args.line;
        if (args._.length !== 2 || !Array.isArray(lines) || lines.length < 2 || lines.length > 12 ||
            lines.some(line => typeof line !== "string" || !line.trim() || /[\r\n]/.test(line))) {
          throw new Error("Use --light com 2 a 12 opções --line, cada uma com um pedido sem CR/LF, sem argumento posicional.");
        }
        input = lines.map(line => "- " + line).join("\n");
      } else if (args._.length !== 3) throw new Error(SUBCOMMAND_HELP.plan);
      const result = await lightMissionPlan(missionDataHome(), input, {
        cwd, env: process.env, task: args.task, risk: args.risk, verifyPlan: args.verifyPlan,
      });
      out(JSON.stringify(result));
      return 0;
    }
    const { runMemory, projectForCwd } = await import("./memory.mjs");
    const history = loadArchivedMissions().map((mission) => {
      if (!args.risk || args.history) return mission;
      const v = mission.verification;
      if (isMissionActive(mission.id)) return { ...mission, reopened: true };
      if (mission.finalState !== "DONE" || mission.forcedWhileAlive || mission.risk !== args.risk || mission.task !== (args.task ?? "code") ||
          v?.status !== "passed" || !v.checkpointRevision || !v.proofRevision || !v.environment || !v.build || !v.project || !v.scope || !v.stage || !v.proofHash) return { ...mission, verification: { ...v, proofCurrent: false } };
      try {
        if (!mission.workspace || projectForCwd(mission.workspace) !== v.project || mission.endCommit !== v.build) return { ...mission, verification: { ...v, proofCurrent: false } };
        const checkpoint = runMemory({ _: ["memory", "resume"], project: v.project, mission: v.scope, stage: v.stage }, cwd);
        return { ...mission, verification: { ...v, proofCurrent: Boolean(acceptanceFromCheckpoint(checkpoint, v)) } };
      } catch { return { ...mission, verification: { ...v, proofCurrent: false } }; }
    });
    if (args.history) {
      if (args._.length !== 2 || args.task !== undefined || args.risk !== undefined) throw new Error(SUBCOMMAND_HELP.plan);
      const result = missionPlanHistory(history);
      out(args.json ? JSON.stringify(result, null, 2) : formatMissionPlanHistory(result));
    } else {
      if (args._.length !== 3) throw new Error(SUBCOMMAND_HELP.plan);
      const result = await buildMissionPlan(args._[2], { task: args.task, risk: args.risk, cwd, env: process.env, history, allowWindowsUac: Boolean(args.allowWindowsUac) });
      saveMissionPlan(missionDataHome(), result);
      out(args.json ? JSON.stringify(result, null, 2) : formatMissionPlan(result));
    }
    return 0;
  }

  if (subcommand === "start") {
    assertKnownFlags(args, ["id", "workspace", "agent", "report", "log", "account", "model", "session", "plan", "task", "risk", "reworkOf", "json"], SUBCOMMAND_HELP.start);
    const id = args.id ?? args._[2];
    const record = await registerMeasuredMission(await prepareMeasuredMission({ ...args, id }, { cwd }));
    if (args.json) {
      out(JSON.stringify({ schema: MISSION_SCHEMA, command: "start", mission: record }, null, 2));
    } else {
      out(formatMissionStart(record));
    }
    return 0;
  }

  if (subcommand === "status") {
    assertKnownFlags(
      args,
      ["id", "staleMinutes", "stale", "errorGraceMinutes", "errorGrace", "all", "json"],
      SUBCOMMAND_HELP.status
    );
    const ids = [...args._.slice(2), ...(typeof args.id === "string" ? [args.id] : [])];
    const staleRaw = args.staleMinutes ?? args.stale;
    const staleMinutes = staleRaw === undefined ? DEFAULT_STALE_MINUTES : Number(staleRaw);
    const errorGraceRaw = args.errorGraceMinutes ?? args.errorGrace;
    const errorGraceMinutes = errorGraceRaw === undefined ? DEFAULT_ERROR_GRACE_MINUTES : Number(errorGraceRaw);
    const result = await getMissionStatus({
      ids,
      staleMinutes,
      errorGraceMinutes,
      includeArchived: Boolean(args.all),
    });
    out(args.json ? JSON.stringify(result, null, 2) : formatMissionStatus(result));
    return 0;
  }

  if (subcommand === "wait") {
    assertKnownFlags(
      args,
      ["id", "timeout", "interval", "poll", "staleMinutes", "stale", "errorGraceMinutes", "errorGrace", "all", "json"],
      SUBCOMMAND_HELP.wait
    );
    const ids = [...args._.slice(2), ...(typeof args.id === "string" ? [args.id] : [])];
    const timeoutMs = parseDurationMs(args.timeout, DEFAULT_WAIT_TIMEOUT_MS);
    const intervalMs = parseDurationMs(args.interval ?? args.poll, DEFAULT_WAIT_INTERVAL_MS);
    const staleRaw = args.staleMinutes ?? args.stale;
    const staleMinutes = staleRaw === undefined ? DEFAULT_STALE_MINUTES : Number(staleRaw);
    const errorGraceRaw = args.errorGraceMinutes ?? args.errorGrace;
    const errorGraceMinutes = errorGraceRaw === undefined ? DEFAULT_ERROR_GRACE_MINUTES : Number(errorGraceRaw);

    const ac = new AbortController();
    const onSig = () => ac.abort();
    process.on("SIGINT", onSig);
    process.on("SIGTERM", onSig);
    try {
      const result = await waitForMissions({
        ids,
        all: Boolean(args.all),
        timeoutMs,
        intervalMs,
        staleMinutes,
        errorGraceMinutes,
        signal: ac.signal,
      });
      out(args.json ? JSON.stringify(result, null, 2) : formatMissionWait(result));
      return result.timedOut ? 1 : 0;
    } finally {
      process.off("SIGINT", onSig);
      process.off("SIGTERM", onSig);
    }
  }

  if (subcommand === "done") {
    assertKnownFlags(args, ["id", "session", "failures", "force", "json"], SUBCOMMAND_HELP.done);
    const id = args._[2] ?? args.id;
    if (!id) throw new Error("Missing mission <id>.\n\n" + SUBCOMMAND_HELP.done);
    const result = await archiveMission(id, { session: args.session, failures: args.failures, force: Boolean(args.force) });
    if (!result.archived) {
      if (args.json) {
        out(JSON.stringify({ archived: false, state: result.state, reason: result.reason }, null, 2));
      } else {
        process.stderr.write(
          `mission ${result.id} is still ${result.state} (${result.reason}). Wait with \`pathos mission wait --id ${result.id}\`, or archive anyway with \`--force\`.\n`
        );
      }
      return 1;
    }
    let findings = null;
    try {
      const { missionFindings } = await import("./found.mjs");
      findings = missionFindings(result.mission.id);
    } catch {
      findings = null;
    }
    if (args.json) {
      out(JSON.stringify(findings ? { ...result, findings: { count: findings.count, high: findings.high } } : result, null, 2));
    } else {
      out(`mission ${result.mission.id} archived (${result.mission.finalState ?? "archived"})`);
      if (findings) {
        const { formatMissionFindings } = await import("./found.mjs");
        out(formatMissionFindings(findings));
      }
    }
    return 0;
  }

  if (subcommand === "handoff") {
    assertKnownFlags(args, ["id", "to", "json"], SUBCOMMAND_HELP.handoff);
    const id = args._[2] ?? args.id;
    if (!id) throw new Error("Missing mission <id>.\n\n" + SUBCOMMAND_HELP.handoff);
    const result = await createMissionHandoff(id, { to: typeof args.to === "string" ? args.to : null });
    if (args.json) {
      out(JSON.stringify(result, null, 2));
    } else {
      out(result.handoffPath);
    }
    return 0;
  }

  throw new Error(`Unknown mission subcommand '${subcommand}'.\n\n${MISSION_HELP}`);
}
