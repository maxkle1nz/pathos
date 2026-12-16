#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { handleClosedPipes } from "./cli-stdio.mjs";
import { isReadOnlyCatalog, READ_ONLY_CATALOG } from "./usage-pending.mjs";

handleClosedPipes();

const ROOT = realpathSync(process.cwd());
const DEFAULT_BACKUP_ROOT = ".pathos/backups";
const DEFAULT_TRASH_ROOT = ".pathos/trash";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  lime: "\x1b[92m",
  gold: "\x1b[93m",
  red: "\x1b[91m",
  gray: "\x1b[90m",
};

function color(text, tone) {
  if (process.env.NO_COLOR || !process.stdout.isTTY) return text;
  return `${ANSI[tone] ?? ""}${text}${ANSI.reset}`;
}

function run(command, args, options = {}) {
  try {
    return execFileSync(command, args, {
      windowsHide: true,
      cwd: options.cwd ?? ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return options.fallback ?? "";
  }
}

const BOOLEAN_FLAGS = new Set([
  "light",
  "active", "all", "allowWindowsUac", "apply", "attach", "blocks", "breakdown", "byAgent", "clipboard", "compact", "daily", "dryRun", "help", "history", "html", "json", "monthly", "noCost", "once", "offline", "raw", "recent", "reviewed", "serve", "sinceCard", "stdin", "trilho", "urgent", "user", "weekly", "yes",
]);
const REPEATABLE_FLAGS = new Set(["closes", "fichaLine", "line", "next", "nonClaim"]);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === "-h") {
      out.help = true;
      continue;
    }
    if (!item.startsWith("--")) {
      out._.push(item);
      continue;
    }
    const equals = item.indexOf("=");
    const rawKey = item.slice(2, equals === -1 ? undefined : equals);
    const rawValue = equals === -1 ? undefined : item.slice(equals + 1);
    const key = rawKey.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    let value;
    if (rawValue !== undefined) {
      value = rawValue;
    } else if (!BOOLEAN_FLAGS.has(key) && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) {
      value = argv[i + 1];
      i += 1;
    } else {
      value = true;
    }
    if (REPEATABLE_FLAGS.has(key) && out[key] !== undefined) {
      out[key] = Array.isArray(out[key]) ? [...out[key], value] : [out[key], value];
    } else {
      out[key] = value;
    }
  }
  return out;
}

function rel(path) {
  const value = relative(ROOT, path);
  return value || ".";
}

function isInsideRoot(path) {
  return isWithin(ROOT, path);
}

function isWithin(parent, path) {
  const value = relative(parent, path);
  return value === "" || (value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value));
}

function assertProjectPath(path) {
  if (path === ROOT || !isInsideRoot(path)) {
    throw new Error("Archive and source paths must be strict descendants of the project root.");
  }
  let current = ROOT;
  for (const part of relative(ROOT, path).split(sep)) {
    if (part === ".git") throw new Error("Refusing to archive into Git metadata.");
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) {
      throw new Error("Refusing a custodian path containing a symlink.");
    }
    if (stat?.isDirectory() && lstatSync(join(current, ".git"), { throwIfNoEntry: false })) {
      throw new Error("Refusing to cross a nested repository boundary.");
    }
  }
}

function trackedPaths() {
  try {
    const output = execFileSync("git", ["ls-files", "-z", "--cached", "--", "."], { windowsHide: true,
      cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { verified: true, reason: "Git tracking verified.", files: output.split("\0").filter(Boolean).map((file) => resolve(ROOT, file)) };
  } catch {
    return { verified: false, reason: "Git tracking unavailable; scan/report-only until tracking can be verified.", files: [] };
  }
}

function readJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function gitInfo() {
  const inside = run("git", ["rev-parse", "--is-inside-work-tree"]) === "true";
  if (!inside) {
    return {
      inside: false,
      branch: null,
      status: "not a git repo",
      latestCommit: null,
      remote: null,
      dirty: null,
      changedFiles: [],
    };
  }
  const branch = run("git", ["branch", "--show-current"], { fallback: "detached" }) || "detached";
  const shortStatus = run("git", ["status", "-sb"], { fallback: "" });
  const changedFiles = run("git", ["status", "--porcelain"], { fallback: "" })
    .split("\n")
    .filter(Boolean)
    .map((line) => line.trim());
  const latestCommit = run("git", ["log", "--oneline", "-1"], { fallback: "" });
  const remote = run("git", ["remote", "get-url", "origin"], { fallback: "" });
  return {
    inside: true,
    branch,
    status: shortStatus,
    latestCommit,
    remote,
    dirty: changedFiles.length > 0,
    changedFiles,
  };
}

function packageInfo() {
  const pkg = readJson(join(ROOT, "package.json"));
  if (!pkg) return null;
  return {
    name: pkg.name ?? null,
    version: pkg.version ?? null,
    scripts: Object.keys(pkg.scripts ?? {}),
    bin: pkg.bin ?? null,
  };
}

function sizeOf(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return 0;
  if (!stat.isDirectory()) return stat.size;
  if (lstatSync(join(path, ".git"), { throwIfNoEntry: false })) return 0;
  let total = 0;
  for (const entry of readdirSync(path)) {
    if (entry === ".git" || entry === ".pathos") continue;
    total += sizeOf(join(path, entry));
  }
  return total;
}

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)}${units[unit]}`;
}

function ageOf(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return "--";
  const ms = Date.now() - stat.mtimeMs;
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function walkFiles(dir, maxDepth = 3, depth = 0, out = []) {
  if (!existsSync(dir) || depth > maxDepth) return out;
  if (dir !== ROOT && lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === ".git" || entry === ".pathos" || entry === "node_modules" || entry === "dist") continue;
    const path = join(dir, entry);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      walkFiles(path, maxDepth, depth + 1, out);
    } else {
      out.push(path);
    }
  }
  return out;
}

function containsProtectedTree(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  const entries = readdirSync(path);
  if (entries.includes(".git") || entries.includes(".pathos")) return true;
  return entries.some((entry) => containsProtectedTree(join(path, entry)));
}

function candidate(path, kind, risk, action, cleanable = false) {
  const bytes = sizeOf(path);
  return {
    path: rel(path),
    kind,
    age: ageOf(path),
    size: formatBytes(bytes),
    bytes,
    risk,
    action,
    cleanable,
  };
}

function scanCandidates() {
  const candidates = [];
  const tracking = trackedPaths();
  const knownDirs = [
    ["dist", "build output", "low", "archive or regenerate", true],
    ["coverage", "test coverage", "low", "archive or regenerate", true],
    [".vite", "vite cache", "low", "archive or regenerate", true],
    [".turbo", "tool cache", "low", "archive or regenerate", true],
    [".next", "framework output", "low", "archive or regenerate", true],
    [".cache", "tool cache", "medium", "review first", false],
    ["node_modules", "dependency install", "medium", "keep unless disk pressure is explicit", false],
  ];
  for (const [name, kind, risk, action, cleanable] of knownDirs) {
    const path = join(ROOT, name);
    if (lstatSync(path, { throwIfNoEntry: false })) candidates.push(candidate(path, kind, risk, action, cleanable));
  }

  for (const file of walkFiles(ROOT, 4)) {
    const name = basename(file);
    const relFile = rel(file);
    const pathosSessionArtifact =
      name.startsWith("pathos-") && !relFile.startsWith(join("skill", "references") + sep);
    if (
      name.endsWith(".log") ||
      name.endsWith(".tsbuildinfo") ||
      name.startsWith("proof-") ||
      name.startsWith("screenshot") ||
      pathosSessionArtifact ||
      name === "ingest_roots.json"
    ) {
      const kind = name === "ingest_roots.json" ? "local m1nd artifact" : "session artifact";
      candidates.push(candidate(file, kind, "low", "archive or remove after backup", true));
    }
  }

  for (const item of candidates) {
    const path = resolve(ROOT, item.path);
    const reason = lstatSync(path).isSymbolicLink() ? "symlink; review only"
      : !tracking.verified ? tracking.reason
      : tracking.files.some((file) => isWithin(path, file) || isWithin(file, path)) ? "tracked content; review only"
      : item.cleanable && containsProtectedTree(path) ? "nested repository or PATHOS archive; review only"
      : null;
    if (reason) {
      item.cleanable = false;
      item.risk = "protected";
      item.action = reason;
    }
  }
  return {
    candidates: candidates.sort((a, b) => b.bytes - a.bytes),
    tracking: { verified: tracking.verified, reason: tracking.reason },
  };
}

function collectStatus() {
  const git = gitInfo();
  const pkg = packageInfo();
  const { candidates, tracking } = scanCandidates();
  return {
    schema: "pathos-session-status-v0",
    generated_at: new Date().toISOString(),
    cwd: ROOT,
    project: pkg?.name ?? basename(ROOT),
    package: pkg,
    git,
    custodian: {
      tracking,
      candidates: candidates.length,
      cleanable_candidates: candidates.filter((item) => item.cleanable).length,
      total_candidate_bytes: candidates.reduce((sum, item) => sum + item.bytes, 0),
    },
  };
}

function printStatus(status) {
  console.log(color("✦ PATHOS SESSION STATE", "lime"));
  console.log();
  console.log(`${color("PROJECT", "cyan").padEnd(24)}${status.project}`);
  console.log(`${color("LOCAL REPO", "cyan").padEnd(24)}${status.cwd}`);
  console.log(`${color("BRANCH", "cyan").padEnd(24)}${status.git.branch ?? "--"}`);
  console.log(`${color("GIT STATE", "cyan").padEnd(24)}${status.git.dirty ? "dirty" : "clean"}`);
  console.log(`${color("LATEST COMMIT", "cyan").padEnd(24)}${status.git.latestCommit || "--"}`);
  console.log(`${color("REMOTE", "cyan").padEnd(24)}${status.git.remote || "--"}`);
  console.log(`${color("CUSTODIAN", "cyan").padEnd(24)}${status.custodian.cleanable_candidates} cleanable / ${status.custodian.candidates} candidates`);
  if (status.git.changedFiles.length > 0) {
    console.log();
    console.log(color("Changed files", "gold"));
    for (const file of status.git.changedFiles.slice(0, 12)) console.log(`  ${file}`);
    if (status.git.changedFiles.length > 12) console.log(`  ... ${status.git.changedFiles.length - 12} more`);
  }
}

function proofCommands(pkg) {
  const scripts = new Set(pkg?.scripts ?? []);
  const commands = [];
  if (scripts.has("lint:docs")) commands.push("npm run lint:docs");
  if (scripts.has("test:cli")) commands.push("npm run test:cli");
  if (scripts.has("build")) commands.push("npm run build");
  commands.push("git diff --check");
  return commands;
}

function handoffMarkdown(status) {
  const proof = proofCommands(status.package);
  return `# PATHOS Handoff

Generated: ${status.generated_at}

## North Star

Continue this project without losing the human/agent operating cadence, proof discipline, access map, or known limits.

## Current State

- Repo: ${status.cwd}
- Project: ${status.project}
- Branch: ${status.git.branch ?? "--"}
- Git state: ${status.git.dirty ? "dirty" : "clean"}
- Latest commit: ${status.git.latestCommit || "--"}
- Remote: ${status.git.remote || "--"}
- Custodian candidates: ${status.custodian.cleanable_candidates} cleanable / ${status.custodian.candidates} total

## Human/Agent Pathos

- Keep the vision high and the next proof small.
- Be warm, direct, and honest.
- Celebrate artifacts, not unsupported narrative.
- Push back when a claim outruns evidence.

## Operating Doctrine

- Capture baseline before changes.
- Prefer contracts and artifacts over prose-only confidence.
- Preserve user work and never revert unknown changes.
- Use dry-run and backup before cleanup.

## Access Map

- Main repo: ${status.cwd}
- Package scripts: ${(status.package?.scripts ?? []).join(", ") || "--"}
- Public remote: ${status.git.remote || "--"}
- CLI: \`pathos\` or \`npx pathos\` when installed.

## Known Problems

- PATHOS transfers observable continuity, not hidden model memory.
- Custodian cleanup is confirmation-gated and reversible-first.
- The next agent must verify current state with real commands.

## Proof Standard

Run:

${proof.map((command) => `- \`${command}\``).join("\n")}

## Next Agent Prompt

\`\`\`text
You are continuing from a PATHOS handoff.

First read this handoff, then run:
- git status -sb
- pathos status

Preserve the working relationship: high ambition, small proof, honest limits,
no secret values, and no destructive cleanup without explicit approval.
\`\`\`

## First Commands

\`\`\`bash
git status -sb
pathos status
pathos custodian scan --dry-run
\`\`\`

## Do Not Do

- Do not record secret values.
- Do not delete or move files without explicit approval.
- Do not claim capability without proof.
- Do not overwrite existing user work.

## Open Questions

- Which artifacts should be archived after review?
- Should PATHOS Custodian become a published package command?
`;
}

function writeHandoff(args) {
  const status = collectStatus();
  const output = args.write || args.out || "PATHOS.md";
  const target = resolve(ROOT, output);
  if (!isInsideRoot(target)) {
    throw new Error("Refusing to write outside the current repo.");
  }
  mkdirSync(dirname(target), { recursive: true });
  try {
    writeFileSync(target, handoffMarkdown(status), { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") {
      throw new Error("Refusing to overwrite existing handoff. Read and update it manually, or choose a new output path.");
    }
    throw error;
  }
  if (args.json) {
    console.log(JSON.stringify({ schema: "pathos-handoff-write-v0", wrote: rel(target), status }, null, 2));
  } else {
    console.log(`${color("✦ PATHOS", "lime")} wrote ${color(rel(target), "cyan")}`);
  }
}

function printScan({ candidates, tracking }, args) {
  if (args.json) {
    console.log(JSON.stringify({ schema: "pathos-custodian-scan-v0", dry_run: true, candidates, tracking }, null, 2));
    return;
  }
  console.log(color("✦ PATHOS CUSTODIAN", "lime"));
  console.log(color("dry-run inventory; nothing changed", "dim"));
  console.log(tracking.reason);
  console.log();
  console.log("SESSION / ARTIFACT".padEnd(34), "AGE".padEnd(7), "SIZE".padEnd(9), "STATUS");
  for (const item of candidates) {
    const marker = item.cleanable ? "🧼" : "🛡️";
    const status = item.cleanable ? item.action : `review: ${item.action}`;
    console.log(`${marker} ${item.path}`.padEnd(34), item.age.padEnd(7), item.size.padEnd(9), status);
  }
  console.log();
  console.log("[1] write handoff   [2] backup sanitized");
  console.log("[3] dry-run clean   [4] apply only with --apply --yes");
}

function backup(args) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = resolve(ROOT, args.out || join(DEFAULT_BACKUP_ROOT, stamp));
  if (!isInsideRoot(out)) throw new Error("Refusing to write backup outside the current repo.");
  mkdirSync(out, { recursive: true });
  const status = collectStatus();
  const { candidates } = scanCandidates();
  writeFileSync(join(out, "manifest.json"), JSON.stringify({
    schema: "pathos-custodian-backup-v0",
    generated_at: new Date().toISOString(),
    status,
    candidates,
  }, null, 2));
  writeFileSync(join(out, "PATHOS.md"), handoffMarkdown(status));
  if (existsSync(join(ROOT, "README.md"))) cpSync(join(ROOT, "README.md"), join(out, "README.snapshot.md"));
  if (args.json) {
    console.log(JSON.stringify({ schema: "pathos-custodian-backup-v0", out: rel(out), files: ["manifest.json", "PATHOS.md", "README.snapshot.md"] }, null, 2));
  } else {
    console.log(`${color("✦ PATHOS", "lime")} backup manifest written to ${color(rel(out), "cyan")}`);
  }
}

function clean(args) {
  const scan = scanCandidates();
  if (args.dryRun || !args.apply || !args.yes) {
    printScan(scan, args);
    if (!args.json) console.log(color("No files moved. Use --apply --yes after backup to archive cleanable artifacts.", "gold"));
    return;
  }
  if (!scan.tracking.verified) throw new Error(scan.tracking.reason);
  const eligible = scan.candidates.filter((item) => item.cleanable);
  const candidates = eligible.filter((item) => !eligible.some((other) =>
    other !== item && isWithin(resolve(ROOT, other.path), resolve(ROOT, item.path))));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const trashRoot = resolve(ROOT, args.trash || join(DEFAULT_TRASH_ROOT, stamp));
  assertProjectPath(trashRoot);
  if (lstatSync(trashRoot, { throwIfNoEntry: false })) {
    throw new Error("Refusing an existing archive destination; choose a fresh directory.");
  }
  for (const item of candidates) {
    const from = resolve(ROOT, item.path);
    assertProjectPath(from);
    if (isWithin(from, trashRoot) || isWithin(trashRoot, from)) {
      throw new Error("Archive destination overlaps a cleanup candidate.");
    }
  }
  mkdirSync(dirname(trashRoot), { recursive: true });
  assertProjectPath(trashRoot);
  mkdirSync(trashRoot); // Exclusive reservation: never reuse a prior archive.
  const moved = [];
  for (const item of candidates) {
    const from = resolve(ROOT, item.path);
    assertProjectPath(from);
    const to = join(trashRoot, item.path);
    assertProjectPath(to);
    mkdirSync(dirname(to), { recursive: true });
    assertProjectPath(to);
    if (lstatSync(to, { throwIfNoEntry: false })) throw new Error("Refusing to replace an archive entry.");
    renameSync(from, to);
    moved.push({ from: item.path, to: rel(to) });
  }
  const manifest = join(trashRoot, "manifest.json");
  assertProjectPath(manifest);
  writeFileSync(manifest, JSON.stringify({ schema: "pathos-custodian-trash-v0", moved }, null, 2), { flag: "wx" });
  if (args.json) {
    console.log(JSON.stringify({ schema: "pathos-custodian-clean-v0", moved }, null, 2));
  } else {
    console.log(`${color("✦ PATHOS", "lime")} moved ${moved.length} cleanable artifacts to ${color(rel(trashRoot), "cyan")}`);
  }
}

function helpText() {
  return `PATHOS

Usage:
  pathos status [--json]
  pathos handoff --write docs/PATHOS.md [--json]
  pathos session close [--project <slug>] [--next <action>] [--dry-run]
  pathos map <build|show|context|impact|since> [--help]
  pathos tell <project> "<text>" | tell list | tell read <id> | tell done <id>   (recado de um delegador para outro)
  pathos memory <init|decide|decisions|checks|idea|ideas|promise|promises|record|checkpoint|resume|show|status|resolve|export|import|propose|assist|headlight|sintonia|ficha|rotate>
  pathos panorama [serve [--port 4317]] [--json | --html --out <file>]
  pathos credentials status <provider>
  pathos credentials set <provider> --clipboard|--stdin
  pathos usage <sample|mark|quota|report|dashboard|models|rates|pace>
  pathos usage pace [--client claude|codex|antigravity] [--json]
  pathos usage models [--client claude|codex|antigravity] [--task <word>] [--all] [--json]
  pathos usage rates update [--dry-run] [--json] [--source <url|file>]
  pathos usage report [--daily|--weekly|--monthly|--session|--blocks] [--since AAAAMMDD] [--until AAAAMMDD] [--client claude|codex|antigravity] [--json]
  pathos next-prompt --file <json|-> [--mission <scope> --memory-ids <id,id>] [--send-reviewed <hash>]
  pathos next-prompt prepare --client claude|codex [--transcript <path>] [--mission <scope>] [--limit <n>]
  pathos n1nd <assemble|stats|advise|observe|route|queue|dispatch|accept|retire> | --root <dir> <action> [json]
  pathos agent <status|quota|models|new|send|show|tail|ledger|gc|doctor|route>
  pathos specialist <assign|create|edit|activate|sleep|disable|retire|checkpoint|close|plan|status|dashboard|budget|reserve|cancel|ledger|reconcile|recover|read|expect|verify-read|quarantine|finish-local|propose|draft|accept-draft|stage-draft|show-draft|undo-draft|seats|bind|send|inbox|ack|team|dismiss|prioritize|claim|renew|release|resolve-claim> [--help]
  pathos mission <start|status|wait|done|verify|handoff>
  pathos mission plan <brief-or-file> [--task code|review|summary] [--risk low|med|high] [--json]
  pathos pool <status|add|import|setup|login|env|run|doctor>
  pathos inbox <add|list|open|done|drop>
  pathos guard check "<command>" [--worktree <dir>] [--json] | guard paths [list|add|remove] <path|name> | guard report --log <file>
  pathos projects list [--json]
  pathos role <set|list|clear> [delegador] [--project <slug>] [--session <id>] [--client claude|codex|agy]
  pathos found "<text>" --severity baixa|media|alta [--project <slug>] [--file <path[:line]>] [--mission <id>] [--from <agent>]
  pathos found list [--project <slug>] [--mission <id>] [--open] | found triage <id> missao|issue|descartar|resolvido [--ref <commit|PR>]
  pathos statusline                (Claude Code statusLine: reads the session JSON on stdin)
  pathos janitor <check|enable [--allow-cerebras [--project SLUG]]|status|apply|auto|watch|restore|disable|index|catalog [enable|status|refresh|watch|disable]> [--json]
  pathos custodian scan --dry-run [--json]
  pathos custodian backup [--out .pathos/backups/name] [--json]
  pathos custodian clean --dry-run [--json]
  pathos custodian clean --apply --yes

Safety:
  Cleanup is dry-run by default. --apply --yes moves cleanable artifacts to
  .pathos/trash/<timestamp>; it does not permanently delete them.
`;
}

function help(group) {
  const text = helpText();
  if (!group) return console.log(text);
  // Only the usage lines of one command group: its own lines plus their indented continuations.
  const picked = [];
  let inside = false;
  for (const line of text.split("\n")) {
    if (/^  pathos \S/.test(line)) inside = new RegExp("^  pathos " + group + "(?![a-z0-9-])").test(line);
    else if (!/^\s{3,}\S/.test(line)) inside = false;
    if (inside) picked.push(line);
  }
  if (!picked.length) return console.log(text);
  console.log(["PATHOS", "", "Usage:", ...picked, "", "Full list: pathos --help"].join("\n"));
}

const AGENT_EXAMPLES = {
  status: "pathos agent status",
  quota: "pathos agent quota",
  models: "pathos agent models --filter gemini",
  new: "pathos agent new --yes --model <id> --here \"Read the repo and report\"",
  send: "pathos agent send --yes <id> \"Continue\"",
  show: "pathos agent show <id> --steps 5",
  tail: "pathos agent tail <id> -n 50",
  ledger: "pathos agent ledger --json",
  gc: "pathos agent gc --older-than 3d",
  doctor: "pathos agent doctor",
};

function agentSubHelp(sub) {
  const line = AGENT_HELP.split("\n").map((item) => item.trim())
    .find((item) => item.startsWith("pathos agent " + sub + " ") || item === "pathos agent " + sub);
  if (!line) return null;
  return "Usage:\n  " + line + "\n\nExample:\n  " + AGENT_EXAMPLES[sub];
}

function agentHelp() {
  console.log(AGENT_HELP);
}

const AGENT_HELP = `PATHOS agent (Antigravity bridge)

Usage:
  pathos agent route <batch.jobs.json>
  pathos agent status
  pathos agent quota [--raw]
  pathos agent models [--filter <text>] [--all] [--json]
  pathos agent new --yes --model <id> [--workspace <path>|--here] [--keep] [--max-invocations <n>] [--title <text>] [--mission <id>] [--report <arquivo>] [--plan <id>] [--json] <prompt>
  pathos agent send --yes <id> <content>
  pathos agent show <id> [--steps <n>] [--json]
  pathos agent tail <id> [-n <lines>] [-f] [--full]
  pathos agent ledger [reconcile|keep|unkeep] [--json]
  pathos agent gc [--older-than 3d] [--yes]
  pathos agent doctor [--json]

Safety:
  gc without --yes is a dry run. setup, grants, ledger adopt, and direct Gemini API commands are not exposed.
`;

function extractConversationId(output) {
  if (!output) return null;
  if (typeof output === "object") {
    if (typeof output.conversationId === "string" && output.conversationId) return output.conversationId;
    if (typeof output.cascadeId === "string" && output.cascadeId) return output.cascadeId;
  }
  const str = typeof output === "string" ? output : JSON.stringify(output);
  const match = str.match(/"(?:conversationId|cascadeId)"\s*:\s*"([a-f0-9-]{36})"/i);
  if (match) return match[1];
  const uuidMatch = str.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i);
  return uuidMatch ? uuidMatch[0] : null;
}

function parseAgentNewArgs(argv) {
  let mission = null;
  let report = null;
  let plan;
  let model;
  let workspace = null;
  let project = null;
  let here = false;
  let title = null;
  let json = false;
  let prompt = null;
  const restForAgy = [];
  const agyValueFlags = new Set(["--verify-timeout", "--max-invocations"]);
  let afterDoubleDash = false;

  const takeValue = (idx, flagName) => {
    const next = argv[idx + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Missing value for ${flagName}.`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (afterDoubleDash) {
      if (prompt === null) prompt = arg;
      restForAgy.push(arg);
      continue;
    }
    if (arg === "--") {
      afterDoubleDash = true;
      restForAgy.push(arg);
      continue;
    }
    if (arg === "--mission") {
      mission = takeValue(i, "--mission");
      i += 1;
    } else if (arg.startsWith("--mission=")) {
      mission = arg.slice("--mission=".length);
    } else if (arg === "--report") {
      report = takeValue(i, "--report");
      i += 1;
    } else if (arg.startsWith("--report=")) {
      report = arg.slice("--report=".length);
    } else if (arg === "--plan") {
      plan = takeValue(i, "--plan");
      i += 1;
    } else if (arg.startsWith("--plan=")) {
      plan = arg.slice("--plan=".length);
    } else if (arg === "--model") {
      model = takeValue(i, "--model");
      restForAgy.push(arg, model);
      i += 1;
    } else if (arg.startsWith("--model=")) {
      model = arg.slice("--model=".length);
      restForAgy.push(arg);
    } else if (arg === "--workspace") {
      workspace = takeValue(i, "--workspace");
      restForAgy.push(arg, workspace);
      i += 1;
    } else if (arg.startsWith("--workspace=")) {
      workspace = arg.slice("--workspace=".length);
      restForAgy.push(arg);
    } else if (arg === "--project") {
      project = takeValue(i, "--project");
      restForAgy.push(arg, project);
      i += 1;
    } else if (arg.startsWith("--project=")) {
      project = arg.slice("--project=".length);
      restForAgy.push(arg);
    } else if (arg === "--here") {
      here = true;
      restForAgy.push(arg);
    } else if (arg === "--title") {
      title = takeValue(i, "--title");
      restForAgy.push(arg, title);
      i += 1;
    } else if (arg.startsWith("--title=")) {
      title = arg.slice("--title=".length);
      restForAgy.push(arg);
    } else if (arg === "--json") {
      json = true;
    } else if (agyValueFlags.has(arg)) {
      restForAgy.push(arg);
      if (i + 1 < argv.length) {
        restForAgy.push(argv[++i]);
      }
    } else {
      if (!arg.startsWith("-") && prompt === null) {
        prompt = arg;
      }
      restForAgy.push(arg);
    }
  }

  const hasMission = mission !== null || report !== null || plan !== undefined;
  return {
    mission,
    report,
    plan,
    model,
    workspace,
    project,
    here,
    title,
    json,
    prompt,
    hasMission,
    restForAgy,
  };
}

async function handleAgentNew(rawArgs, { cwd = process.cwd(), env = process.env } = {}) {
  const parsed = parseAgentNewArgs(rawArgs);
  const wantsJson = parsed.json;
  const { jobsFile, dispatchJobs } = await import("./n1nd.mjs");
  if (rawArgs.some(arg => arg.startsWith("@jobs:"))) {
    const batch = jobsFile(parsed.prompt);
    const seen = new Set();
    const usage = "Use agent new --yes (--here | --workspace dir) --model id [--json] @jobs:<file.jobs.json> without mission/report.";
    for (let i = 0; i < rawArgs.length - 1; i++) {
      const arg = rawArgs[i];
      if (!["--yes", "--here", "--workspace", "--model", "--json"].includes(arg) || seen.has(arg))
        throw new Error(usage);
      seen.add(arg);
      if (arg === "--workspace" || arg === "--model") {
        const value = rawArgs[++i];
        if (!value?.trim() || /^(?:-|@jobs:)/.test(value)) throw new Error(usage);
      }
    }
    if (!batch || !seen.has("--yes") || !parsed.model || parsed.here === Boolean(parsed.workspace)
        || parsed.prompt !== rawArgs.at(-1)) throw new Error(usage);
    const prompt = dispatchJobs(batch, resolve(cwd, parsed.workspace ?? "."), env, process.stdout, process.stderr);
    if (!prompt) return;
    parsed.restForAgy[parsed.restForAgy.length - 1] = prompt;
  }

  let pendingMission = null;

  if (parsed.hasMission) {
    let effectiveTitle = parsed.title;
    if (!effectiveTitle && parsed.prompt) {
      effectiveTitle = parsed.prompt.split("\n")[0].slice(0, 60);
    }
    const { assertSlug, isMissionActive, prepareMeasuredMission, slugify } = await import("./mission.mjs");
    const missionId = parsed.mission !== null ? parsed.mission : slugify(effectiveTitle || "");
    if (!missionId) {
      throw new Error("Missing --title or --mission to derive mission id.");
    }
    assertSlug(missionId, "id");

    if (!parsed.report) {
      throw new Error("Missing --report <file>.");
    }
    if (parsed.plan !== undefined && !parsed.model) throw new Error("Use --model <id> with --plan.");

    if (isMissionActive(missionId, env)) {
      throw new Error(`Mission '${missionId}' is already active. Archive it with 'pathos mission done ${missionId}' or choose another --mission id.`);
    }

    const { homedir } = await import("node:os");
    const effectiveProject = parsed.project || env.ANTIGRAVITY_PROJECT_ID;
    const workspace = parsed.workspace
      ? resolve(cwd, parsed.workspace)
      : (parsed.here || effectiveProject)
        ? cwd
        : resolve(env.AGY_SANDBOX_WORKSPACE || join(homedir(), "agy-sandbox"));

    pendingMission = await prepareMeasuredMission({
      id: missionId, workspace, agent: "agy:pending-dispatch", report: parsed.report,
      plan: parsed.plan, model: parsed.model,
    }, { cwd, env });
  }

  const { runAgy } = await import("./agy-bridge.mjs");
  const result = await runAgy("new", parsed.restForAgy, {
    cwd,
    env,
    json: wantsJson,
    stream: !wantsJson,
    onStdout: wantsJson ? undefined : (chunk) => process.stdout.write(chunk),
    onStderr: (chunk) => process.stderr.write(chunk),
  });

  if (result.exitCode !== 0) {
    if (wantsJson && result.stdout) {
      process.stdout.write(result.stdout);
    }
    process.exitCode = result.exitCode;
    return;
  }

  if (!parsed.hasMission) {
    if (wantsJson && result.stdout) {
      process.stdout.write(result.stdout);
    }
    process.exitCode = result.exitCode;
    return;
  }

  const convId = extractConversationId(result.json || result.stdout);
  if (!convId) {
    throw new Error("Could not extract conversationId from agy dispatch output.");
  }

  const { registerMeasuredMission } = await import("./mission.mjs");
  const missionRecord = await registerMeasuredMission(pendingMission, { env, conversationId: convId });

  if (wantsJson) {
    let out = result.json;
    if (!out && result.stdout) {
      try {
        out = JSON.parse(result.stdout);
      } catch {}
    }
    if (!out || typeof out !== "object") out = {};
    out.mission = missionRecord;
    process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  } else {
    console.log("mission: " + missionRecord.id);
  }

  process.exitCode = 0;
}

async function main() {
// JANITOR-BEGIN
  if (process.argv[2] === "janitor") {
    try {
      const args = process.argv.slice(3);
      if (args[0] === "watch" && !args.includes("--help")) {
        const { watchJanitor } = await import("./janitor-watch.mjs");
        await watchJanitor(ROOT, args.slice(1));
      } else {
        const { handleJanitor } = await import("./janitor.mjs");
        process.exitCode = await handleJanitor(args);
      }
    } catch (error) {
      console.error(JSON.stringify({ error: error.message }));
      process.exitCode = 2;
    }
    return;
  }
  const operation = process.argv.slice(2, 4).join(" ");
  if (["session close", "memory checkpoint", "map build"].includes(operation) &&
      !process.argv.slice(4).some(arg => ["--dry-run", "--help", "-h", "--project", "--root"].includes(arg) ||
        arg.startsWith("--project=") || arg.startsWith("--root="))) {
    try {
      const { autoJanitor } = await import("./janitor.mjs");
      await autoJanitor(ROOT);
    } catch { /* Optional automation cannot break an existing command. */ }
  }
// JANITOR-END
  const args = parseArgs(process.argv.slice(2));
  const [command, subcommand] = args._;
  try {
    if (!args.help && args.project !== undefined && (command === "memory" || command === "usage")) {
      const { assertProjectFlag } = await import("./memory.mjs");
      assertProjectFlag(args, { cli: true });
    }
    if (command === "n1nd") {
      const { runN1nd } = await import("./n1nd.mjs");
      process.exitCode = await runN1nd(process.argv.slice(3));
      return;
    }
    if (command === "agent") {
      const raw = process.argv.slice(3);
      const agentSub = raw[0];
      if (!agentSub || agentSub === "--help" || agentSub === "-h" || agentSub === "help") {
        agentHelp();
        return;
      }
      const rest = raw.slice(1);
      if (agentSub === "route") {
        const { prepareJobs, runN1nd } = await import("./n1nd.mjs");
        if (rest.includes("--help") || rest.includes("-h")) return runN1nd([]);
        if (rest.length !== 1) throw new Error("Usage: pathos agent route <batch.jobs.json>");
        console.log(JSON.stringify(prepareJobs(rest[0], ROOT, process.env)));
        return;
      }
      if (rest.includes("--help") || rest.includes("-h")) {
        const text = agentSubHelp(agentSub);
        if (text) console.log(text);
        else agentHelp();
        return;
      }
      const { runAgy } = await import("./agy-bridge.mjs");
      if (agentSub === "new") {
        await handleAgentNew(rest, { cwd: process.cwd() });
        return;
      }
      if (agentSub === "doctor") {
        const { agyPathWarning } = await import("./pathos-shims.mjs");
        const warning = agyPathWarning();
        if (warning) process.stderr.write("warning: " + warning + "\n");
      }
      const wantsJson = rest.includes("--json") || (agentSub === "quota" && rest.includes("--raw"));
      const result = await runAgy(agentSub, rest, {
        // --here and relative --workspace resolve against the caller's directory, not the install.
        cwd: process.cwd(),
        stream: true,
        onStdout: (chunk) => process.stdout.write(chunk),
        onStderr: (chunk) => process.stderr.write(chunk),
      });
      if (wantsJson && result.stdout) {
        process.stdout.write(result.stdout);
      }
      process.exitCode = result.exitCode;
      return;
    }
    if (command === "usage" && subcommand === "models") {
      const { runUsageModelsCli } = await import("./usage-models.mjs");
      await runUsageModelsCli(args);
      return;
    }
    if (command === "usage" && subcommand === "rates") {
      const { runUsageRatesCli } = await import("./usage-rates.mjs");
      await runUsageRatesCli(args);
      return;
    }
    if (command === "usage" && subcommand === "pace") {
      const { runUsagePaceCli } = await import("./usage-pace-cli.mjs");
      await runUsagePaceCli(args);
      return;
    }
    if ((command === "memory" || command === "usage") && args.help) {
      const { subcommandHelp, runMemory } = await import("./memory.mjs");
      const specific = subcommand && subcommandHelp(command, subcommand, args._[2]);
      if (specific) console.log(specific);
      else if (command === "usage") help("usage");
      else console.log(runMemory({ _: [command] }, ROOT));
      return;
    }
    if (command === "specialist" || (command === "mission" && subcommand === "plan" && args.area !== undefined)) {
      const { runSpecialist } = await import("./specialist.mjs");
      const result = await runSpecialist(process.argv.slice(2),process.cwd());
      console.log(typeof result === "string" ? result : JSON.stringify(result,null,2));
      return;
    }
    if (command === "mission") {
      const { runMissionCli } = await import("./mission.mjs");
      process.exitCode = await runMissionCli(args, subcommand, process.cwd());
      return;
    }
    if (command === "session") {
      const { runSessionCli } = await import("./session-close.mjs");
      process.exitCode = runSessionCli(args, ROOT);
      return;
    }
    if (command === "map") {
      const { runMapCli } = await import("./map.mjs");
      process.exitCode = runMapCli(args, ROOT);
      return;
    }
    if (command === "pool") {
      const { runPoolCli } = await import("./pool.mjs");
      process.exitCode = await runPoolCli(process.argv.slice(3), process.cwd(), process.env);
      return;
    }
    if (command === "guard") {
      const guardArgv = process.argv.slice(3);
      if (guardArgv[0] === "report") {
        const { runGuardReport, GUARD_REPORT_HELP } = await import("./guard-report.mjs");
        const opts = {};
        for (let i = 1; i < guardArgv.length; i += 1) {
          const a = guardArgv[i];
          if (a === "--help" || a === "-h") { console.log(GUARD_REPORT_HELP); return; }
          if (a === "--json" || a === "--dry-run") opts[a.slice(2)] = true;
          else if (/^--(log|cwd|worktree|agent|project)$/.test(a) && guardArgv[i + 1] !== undefined) { opts[a.slice(2)] = guardArgv[i + 1]; i += 1; }
          else if (/^--(log|cwd|worktree|agent|project)=/.test(a)) { const [k, ...v] = a.slice(2).split("="); opts[k] = v.join("="); }
          else throw new Error(`Opção desconhecida: ${a}
${GUARD_REPORT_HELP}`);
        }
        process.exitCode = await runGuardReport(opts, process.cwd(), process.env);
        return;
      }
      const { runGuardCli } = await import("./guard.mjs");
      const { scriptScanner } = await import("./guard-scripts.mjs");
      process.exitCode = runGuardCli(process.argv.slice(3), process.cwd(), process.env, { scanScripts: scriptScanner });
      return;
    }
    if (command === "role") {
      const { runRoleCli } = await import("./found.mjs");
      process.exitCode = await runRoleCli(args, subcommand, process.cwd());
      return;
    }
    if (command === "tell") {
      const { runMemory } = await import("./memory.mjs");
      const result = runMemory({ ...args, _: ["memory", "tell", ...args._.slice(1)] }, ROOT);
      console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
      return;
    }
    if (command === "found") {
      const { runFoundCli } = await import("./found.mjs");
      process.exitCode = await runFoundCli(args, process.cwd());
      return;
    }
    if (command === "projects") {
      const { runProjectsCli } = await import("./projects.mjs");
      process.exitCode = runProjectsCli(args, subcommand);
      return;
    }
    if (command === "inbox") {
      const { runInboxCli } = await import("./inbox.mjs");
      process.exitCode = runInboxCli(args, subcommand, process.cwd());
      return;
    }
    if (command === "panorama") {
      const { runPanoramaCli } = await import("./panorama.mjs");
      await runPanoramaCli(args, subcommand, ROOT);
      return;
    }
    if (!command || command === "help") return help();
    if (args.help) return help(command);
    if (command === "next-prompt") {
      const { runNextPrompt } = await import("./next-prompt-cli.mjs");
      console.log(JSON.stringify(await runNextPrompt(args, ROOT), null, 2));
      return;
    }
    if (command === "status") {
      const status = collectStatus();
      if (args.json) console.log(JSON.stringify(status, null, 2));
      else printStatus(status);
      return;
    }
    if (command === "memory" && subcommand === "drift") {
      try {
        const { runDriftCli } = await import("./memory-drift-cli.mjs");
        process.exitCode = await runDriftCli(args, ROOT);
      } catch (error) {
        console.error("PATHOS drift: " + error.message);
        process.exitCode = 2;
      }
      return;
    }
    if (command === "memory" && subcommand === "checks") {
      const { runMemoryChecksCli } = await import("./memory-checks.mjs");
      process.exitCode = await runMemoryChecksCli(args, ROOT);
      return;
    }
    if (command === "memory" && subcommand === "propose") {
      const { assertKnownFlags, PROPOSE_USAGE } = await import("./memory.mjs");
      assertKnownFlags(args, ["file", "response", "sendReviewed", "model", "inputUsdPerMillion", "outputUsdPerMillion", "maxUsd", "maxOutput"], PROPOSE_USAGE);
      const { extract, MAX_PROPOSALS } = await import("./memory-extract.mjs");
      const result = await extract(args);
      if (result.discarded) console.error(`PATHOS warning: Discarded ${result.discarded} invalid proposal(s).`);
      if (result.truncated) console.error(`PATHOS warning: Kept only the first ${MAX_PROPOSALS} candidates and omitted ${result.truncated} extra proposal(s).`);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (command === "memory" && (subcommand === "headlight" || (subcommand === "sintonia" && args._[2] === "draft"))) {
      const { assertKnownFlags } = await import("./memory.mjs");
      if (subcommand === "sintonia") {
        assertKnownFlags(args, ["user", "sinceCard", "card", "moments", "json", "client", "trigger"],
          "pathos memory sintonia draft [--user] [--since-card] [--card <card.md>] [--moments <headlights.json>] [--json]");
        const hl = await import("./memory-headlight.mjs");
        const result = await hl.sintoniaDraft(args);
        if (args.json) console.log(JSON.stringify(result, null, 2));
        else console.log(hl.formatDraft(result));
        return;
      }
      const action = args._[2];
      const headlightSpecs = {
        undefined: [["transcript", "client", "session", "dryRun", "maxTokens", "card", "out", "json", "trigger"],
          "pathos memory headlight --transcript <path> --client claude|codex [--session <id>] [--dry-run] [--max-tokens N] [--card <md>] [--out <json>] [--json]"],
        sweep: [["dryRun", "minIdle", "json", "activeSession", "session", "activeTranscript", "trigger"],
          "pathos memory headlight sweep [--dry-run] [--min-idle <min>] [--json]"],
        repair: [["dryRun", "json"], "pathos memory headlight repair [--dry-run] [--json]"],
        cost: [["since", "json"], "pathos memory headlight cost [--since <date>] [--json]"],
        budget: [["set", "at", "json"], "pathos memory headlight budget --set <USD> [--at <date>] [--json]"],
      };
      if (headlightSpecs[action]) assertKnownFlags(args, ...headlightSpecs[action]);
      const hl = await import("./memory-headlight.mjs");
      let result, text;
      if (!action) {
        result = await hl.headlight(args);
        text = hl.formatHeadlight(result);
      } else if (action === "sweep") {
        result = await hl.headlightSweep(args);
        text = hl.formatSweep(result);
      } else if (action === "repair") {
        result = hl.headlightRepair(args);
        text = hl.formatRepair(result);
      } else if (action === "cost") {
        result = hl.headlightCost(args);
        text = hl.formatCostReport(result);
      } else if (action === "budget") {
        result = hl.headlightBudget(args);
        text = hl.formatBudget(result);
      } else {
        throw new Error("Unknown headlight command. Use: pathos memory headlight [--transcript ...] | sweep | repair | cost | budget.");
      }
      if (args.json) console.log(JSON.stringify(result, null, 2));
      else console.log(text);
      return;
    }
    if (command === "memory" && subcommand === "promises" && args._[2] === "verify") {
      const { runPromisesVerify } = await import("./promise-verify.mjs");
      const result = await runPromisesVerify(args, ROOT);
      console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
      return;
    }
    if (command === "memory" && subcommand === "assist") {
      const { assertKnownFlags } = await import("./memory.mjs");
      assertKnownFlags(args, ["file", "sendReviewed"], "pathos memory assist --file <notes.json> [--send-reviewed <sha256>]");
      const { assist } = await import("./memory-assist.mjs");
      console.log(JSON.stringify(await assist(args, ROOT), null, 2));
      return;
    }
    if (command === "credentials") {
      const { credentialCommand } = await import("./credentials.mjs");
      console.log(JSON.stringify(credentialCommand(args), null, 2));
      return;
    }
    if (command === "statusline") {
      const { runStatusline } = await import("./statusline.mjs");
      await runStatusline();
      return;
    }
    if (command === "usage" && subcommand === "dashboard") {
      const { usageDashboard } = await import("./usage-dashboard.mjs");
      usageDashboard(args, ROOT);
      return;
    }
    if (command === "usage" && subcommand === "report") {
      const { runUsageReportCli } = await import("./usage-report.mjs");
      if (runUsageReportCli(args)) return;
    }
    if (command === "memory" || command === "usage") {
      const { runMemory } = await import("./memory.mjs");
      const result = runMemory(args, ROOT);
      if (result?.milestoneDefaulted && !args.automatic) {
        console.error(color(`PATHOS warning: No milestone supplied; using ${result.mark}.`, "gold"));
      }
      if (result?.warning) console.error(color(`PATHOS warning: ${result.warning}`, "gold"));
      // Explicit manual sample with --session: optional extra boundary for delegation windows. Output unchanged.
      if (command === "usage" && subcommand === "sample" && !args.automatic && typeof args.session === "string" &&
          args.session && result?.metric && !result.queued && process.env.PATHOS_N1ND_METRICS !== "0") {
        try {
          const { markScope } = await import("./n1nd.mjs");
          const { linkMark } = await import("./n1nd-results.mjs");
          const { missionDataHome } = await import("./mission.mjs");
          const m = result.metric, client = String(m.source ?? "").replace(/^native-/, "");
          linkMark(missionDataHome(process.env), markScope(ROOT, process.env), { ...m, client }, args.session, result.mark);
        } catch { /* best effort; unverified origin stores nothing */ }
      }
      let found = "";
      if (command === "memory" && subcommand === "resume" && args.stage === undefined && typeof result === "string") {
        // Open findings of the project ride along with the resume, highest first, at most 5 lines.
        try {
          const { foundNotice, foundNoticeForCwd } = await import("./found.mjs");
          found = typeof args.project === "string" ? foundNotice(args.project) : foundNoticeForCwd(ROOT);
        } catch {
          found = "";
        }
      }
      const shown = typeof result === "string" ? [result, found].filter(Boolean).join("\n\n") : result;
      if (shown) console.log(typeof shown === "string" ? shown : JSON.stringify(shown, null, 2));
      return;
    }
    if (command === "handoff") return writeHandoff(args);
    if (command === "custodian" && subcommand === "scan") return printScan(scanCandidates(), { ...args, dryRun: true });
    if (command === "custodian" && subcommand === "backup") return backup(args);
    if (command === "custodian" && subcommand === "clean") return clean(args);
    help();
    process.exitCode = 1;
  } catch (error) {
    const message = isReadOnlyCatalog(error) ? READ_ONLY_CATALOG : error.message;
    console.error(color(`PATHOS error: ${message}`, "red"));
    process.exitCode = 1;
  }
}

main();
