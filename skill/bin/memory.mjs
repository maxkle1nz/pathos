import { execFileSync } from "node:child_process";
import { defaultSessionStage } from "./session-defaults.mjs";
import { randomUUID, createHash } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, basename, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { nativeUsage } from "./usage-native.mjs";
import { antigravityQuota, quotaLine, saveQuota } from "./usage-quota.mjs";
import { unknownSubcommand } from "./cli-diagnostics.mjs";
import { isReadOnlyCatalog, mergePendingUsage, queueUsage, QUEUED_USAGE, removeFile } from "./usage-pending.mjs";
import { northText, projectNorth, userNorth } from "./memory-north.mjs";
import { tellRecipient, tellRows, unreadTellNotice, urgentOverdue } from "./tell-state.mjs";
import { promiseEvidence } from "./promise-evidence.mjs";
import { promiseAsksHuman } from "./promise-priority.mjs";
import { proofDrift, evidenceRoots } from "./memory-drift-evidence.mjs";

const VERSION = 1;
const CHECKPOINT_BUNDLE_VERSION = 2;
// Highest PRAGMA user_version this code understands (1 = optional sync-pilot tables beside the CLI tables).
const SCHEMA = 1;
const KINDS = ["decision", "test", "pending", "next", "reference", "idea"];
const STATES = {
  decision: ["approved", "proposed", "superseded"], test: ["pass", "fail", "pending"],
  pending: ["open", "closed"], next: ["open", "closed"], reference: ["unverified"],
  idea: ["open", "closed"],
};
const KEY = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const REV = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SECRET = /(?:\b(?:csk|gsk|sk|xox[baprs]|gh[pousr])[-_][a-z0-9_-]{12,}|\b(?:github_pat_|AKIA|AIza)[a-z0-9_-]{15,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer|basic)\s+[a-z0-9._+/=-]{8,}|\b(?:password|passwd|senha|secret|token|cookie|api[-_ ]?key|rcon)\s*["']?\s*[:=]\s*["']?\S+|\bkey\s*["']?\s*[:=]\s*["']?(?![a-z]:[/\\])\S+|https?:\/\/[^/\s]+:[^@\s]+@|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b)/i;
const PRIVATE_PATH = /(?:[a-z]:[/\\][^\s"'<>]+|\\\\[^\\\s]+\\[^\s]+|(?:file:\/\/|~\/)[^\s]+|(?:^|[\s("'=])\/(?:[a-z_.-][a-z0-9_.-]*\/)+[^\s"'<>)]*)/gi;
const ANSI = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const SCOPE = /^[A-Za-z0-9][A-Za-z0-9/._-]{0,109}$/;
const USER_SLUG = "_user";
const USER_LOCATOR = "pathos:user";
const PROMISE_SCOPE = "falado";
const PROMISE_BYTES = 600;
const DAY_MS = 24 * 60 * 60 * 1000;
const SINTONIA_ID = "sintonia";
export const SINTONIA_BYTES = 1400;
const CARD_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;

function fail(message) {
  throw new Error(message);
}

function text(value, name, max, optional = false) {
  if (optional && (value === "" || value === undefined)) return "";
  const hint = " Rewrite the field and retry the command (for example, pathos memory promise \"short description\" or pathos found \"description\" --severity media).";
  if (typeof value !== "string" || !value.trim()) fail("Invalid or sensitive field: " + name + ": expected non-empty text." + hint);
  const secret = value.match(SECRET);
  if (secret) {
    const match = secret[0];
    const type = /@/.test(match) ? "email or URL credentials" : /^(?:password|passwd|senha|secret|token|cookie|(?:api[-_ ]?)?key|rcon)\b/i.test(match) ? "credential assignment" : "credential";
    fail("Invalid or sensitive field: " + name + ": " + type + " at character " + (secret.index + 1) + " ([masked " + match.length + " characters]). Remove or rephrase it." + hint);
  }
  if (ANSI.test(value)) fail("Invalid or sensitive field: " + name + ": control character at character " + (value.search(ANSI) + 1) + "." + hint);
  if (value.length > max) fail("Invalid or sensitive field: " + name + ": " + value.length + " characters exceeds the limit of " + max + ". Shorten it." + hint);
  return value.trim();
}

// A sintonia card is multi-line text: newlines and tabs are allowed, other controls and secrets are not.
function cardText(value) {
  if (typeof value !== "string") fail("Invalid sintonia card.");
  const card = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!card) fail("Sintonia card is empty.");
  const size = Buffer.byteLength(card, "utf8");
  if (size > SINTONIA_BYTES) fail("Sintonia card is " + size + " bytes; the limit is " + SINTONIA_BYTES + ". Trim it and keep the full letter as --source.");
  if (CARD_CONTROL.test(card) || SECRET.test(card)) fail("Invalid or sensitive field: sintonia card");
  return card;
}

const isCard = (value) => value?.kind === "reference" && value?.id === SINTONIA_ID;
const FICHA_SCHEMA = "pathos-ficha-v1";
const FICHA_SOFT_MAX = 3;
const FICHA_HARD_MAX = 5;
const FICHA_VERDICTS = ["right", "wrong", ""];
const isFicha = (value) => value?.kind === "reference" && value?.ficha !== undefined;

const CHECK_CMD_MAX = 500;

function checkCommand(value) {
  if (typeof value !== "string") fail("Invalid --check command: expected a non-empty command up to " + CHECK_CMD_MAX + " characters.");
  const trimmed = value.trim();
  if (!trimmed) fail("Invalid --check command: command cannot be empty.");
  if (trimmed.length > CHECK_CMD_MAX) fail("Invalid --check command: exceeds " + CHECK_CMD_MAX + " characters.");
  if (ANSI.test(trimmed) || SECRET.test(trimmed)) fail("Invalid or sensitive field: check");
  return trimmed;
}

function formatDecisionCheck(check) {
  if (!check) return "";
  return check.cwd ? check.cmd + " (cwd: " + check.cwd + ")" : check.cmd;
}

function key(value, name) {
  if (typeof value !== "string" || !KEY.test(value)) {
    const display = typeof value === "string"
      ? JSON.stringify(SECRET.test(value) || ANSI.test(value) ? "[redacted]" : value.slice(0, 120))
      : value === undefined ? "<missing>" : "<non-string>";
    fail("Invalid identifier: " + name + "=" + display +
      " (allowed: lowercase letters, digits, '.', '_', '-'; start with a letter or digit; 1-96 characters; e.g. claude-2417).");
  }
  return value;
}

let gitSpawns = 0;
// Test hook: how many git processes this process has started.
export function gitSpawnCount() {
  return gitSpawns;
}

function git(cwd, args) {
  gitSpawns += 1;
  try {
    return execFileSync("git", args, { windowsHide: true, cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

// One process asks for the same folder many times (next-prompt shows every eligible
// record). Each ask costs two git spawns, so a few hundred records took over 10 s.
// Only repository results are kept: a folder that is not a repository yet may become one.
const locationCache = new Map();

function location(cwd) {
  const cached = locationCache.get(cwd);
  if (cached) return cached;
  const found = locateUncached(cwd);
  if (found.common) locationCache.set(cwd, found);
  return found;
}

function locateUncached(cwd) {
  let common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!common) {
    const relCommon = git(cwd, ["rev-parse", "--git-common-dir"]);
    if (relCommon) common = resolve(cwd, relCommon);
  }
  const root = git(cwd, ["rev-parse", "--show-toplevel"]) || cwd;
  const rootLocator = canonicalLocator(root);
  const locator = common ? canonicalLocator(common) : rootLocator;
  return { root, rootLocator, locator, common };
}

function canonicalLocator(path) {
  // A stale worktree record can name a folder that no longer exists.
  let real;
  try { real = realpathSync.native(path); } catch { real = resolve(path); }
  return process.platform === "win32" ? real.toLowerCase() : real;
}

// A repository can live in a separate Git directory. The first worktree record
// supplies the primary checkout's path, even when that directory isn't named .git.
function mainWorktree({ root, rootLocator, locator, common }) {
  if (!common || locator === join(rootLocator, ".git")) return null;
  const listing = git(root, ["worktree", "list", "--porcelain", "-z"]);
  if (!listing) {
    // Older Git lacks -z. Verify the candidate checkout and common directory
    // instead of parsing a potentially quoted, newline-delimited path.
    const configured = git(root, ["config", "--path", "--get", "core.worktree"]);
    if (!configured && basename(locator) !== ".git") return null;
    const main = configured ? resolve(common, configured) : dirname(locator);
    if (!statSync(main, { throwIfNoEntry: false })?.isDirectory()) return null;
    const fallbackLocator = canonicalLocator(main);
    if (fallbackLocator === rootLocator) return null;
    const primary = locateUncached(main);
    if (!primary.common || primary.rootLocator !== fallbackLocator || primary.locator !== locator) return null;
    return { root: main, fallbackLocator };
  }
  const [first, ...fields] = listing.split("\0");
  if (!first.startsWith("worktree ") || fields[0] === "bare") return null;
  const listed = first.slice("worktree ".length);
  // With --separate-git-dir, Git can list the metadata directory in place of
  // the checkout. A configured core.worktree supplies the missing location.
  const isMetadata = statSync(listed, { throwIfNoEntry: false })?.isDirectory() && canonicalLocator(listed) === locator;
  const configured = isMetadata
    ? git(root, ["config", "--path", "--get", "core.worktree"]) : "";
  const main = configured ? resolve(common, configured) : listed;
  if (isMetadata && !configured) return null;
  if (!statSync(main, { throwIfNoEntry: false })?.isDirectory()) return null;
  const fallbackLocator = canonicalLocator(main);
  return fallbackLocator === rootLocator ? null : { root: main, fallbackLocator };
}

function dataHome() {
  return resolve(process.env.PATHOS_MEMORY_HOME || join(process.env.LOCALAPPDATA || homedir(), ".pathos", "memory"));
}

function open(create, home = dataHome()) {
  const filename = join(home, "state.sqlite");
  if (!create && !existsSync(filename)) return null;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
  if (db.prepare("PRAGMA user_version").get().user_version > SCHEMA) {
    db.close();
    fail("This memory store uses a newer schema. Upgrade PATHOS before using it.");
  }
  if (create) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS projects (slug TEXT PRIMARY KEY, locator TEXT NOT NULL UNIQUE);" +
      "CREATE TABLE IF NOT EXISTS workspaces (locator TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects(slug));" +
      "CREATE TABLE IF NOT EXISTS events (project TEXT NOT NULL REFERENCES projects(slug), revision TEXT NOT NULL," +
      " payload TEXT NOT NULL, PRIMARY KEY(project, revision));" +
      "CREATE TABLE IF NOT EXISTS usage (project TEXT NOT NULL REFERENCES projects(slug), mark TEXT NOT NULL," +
      " seq INTEGER PRIMARY KEY, payload TEXT NOT NULL);",
    );
  }
  return db;
}

function atomic(db, operation) {
  db.exec("BEGIN IMMEDIATE");
  let result, merged;
  try {
    merged = mergePendingUsage(db, dataHome());
    result = operation();
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  for (const path of merged) removeFile(path);
  return result;
}

function findProjectByLocator(db, loc) {
  if (!db || !loc) return null;
  const primary = db.prepare("SELECT slug FROM projects WHERE locator=?").get(loc)?.slug;
  if (primary) return primary;
  const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'").get();
  return aliases ? db.prepare("SELECT project FROM workspaces WHERE locator=?").get(loc)?.project ?? null : null;
}

function project(db, cwd) {
  if (!db) return null;
  const workspace = location(cwd);
  return findProjectByLocator(db, workspace.locator) ??
    findProjectByLocator(db, workspace.rootLocator) ??
    findProjectByLocator(db, mainWorktree(workspace)?.fallbackLocator);
}

function resolveProjectByCwd(db, ...cwds) {
  if (!db) return null;
  const format = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
  for (const candidate of cwds) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    try {
      const slug = project(db, candidate);
      if (slug) return slug;
    } catch {
      const direct = findProjectByLocator(db, format(resolve(candidate)));
      if (direct) return direct;
    }
  }
  return null;
}

function enrolledProjects(db) {
  if (!db) return [];
  return db.prepare("SELECT slug FROM projects WHERE slug != ? ORDER BY slug").all(USER_SLUG).map((row) => row.slug);
}

function notEnrolled(db, cwd) {
  const slugs = enrolledProjects(db);
  const list = slugs.length
    ? " Enrolled projects: " + slugs.slice(0, 5).join(", ") + (slugs.length > 5 ? " (+" + (slugs.length - 5) + " more)" : "") + "."
    : " No project is enrolled yet.";
  const workspace = location(cwd);
  const main = mainWorktree(workspace);
  const candidate = slugStem(basename(main?.root ?? workspace.root), "project");
  let suggested = candidate;
  for (let suffix = 2; slugs.includes(suggested); suffix++) suggested = candidate + "-" + suffix;
  return "Project is not enrolled for this folder. Pass --project <slug> to work on an enrolled project from anywhere." +
    list + " Try: pathos memory init " + suggested;
}

function ensureUserProject(db) {
  db.prepare("INSERT OR IGNORE INTO projects VALUES (?, ?)").run(USER_SLUG, USER_LOCATOR);
}

function projectWorkspace(db, slug, cwd) {
  if (project(db, cwd) === slug) return location(cwd).root;
  const row = db.prepare("SELECT locator FROM projects WHERE slug=?").get(slug);
  const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'").get()
    ? db.prepare("SELECT locator FROM workspaces WHERE project=? ORDER BY rowid").all(slug).map((r) => r.locator)
    : [];
  for (const loc of [...(row ? [row.locator] : []), ...aliases]) {
    if (!loc || loc === USER_LOCATOR) continue;
    const candidate = basename(loc).toLowerCase() === ".git" ? dirname(loc) : loc;
    if (statSync(candidate, { throwIfNoEntry: false })?.isDirectory()) {
      return git(candidate, ["rev-parse", "--show-toplevel"]) || candidate;
    }
  }
  return "";
}

function resolveProject(db, cwd, args) {
  if (args.project !== undefined) {
    const slug = key(args.project, "project");
    if (!db || !db.prepare("SELECT slug FROM projects WHERE slug=?").get(slug)) {
      const slugs = enrolledProjects(db);
      fail("Unknown project: " + slug + "." + (slugs.length ? " Enrolled projects: " + slugs.slice(0, 5).join(", ") + "." : ""));
    }
    return slug;
  }
  return project(db, cwd);
}

function input(file) {
  if (typeof file !== "string") fail("Specify a JSON input with --file <path> or --file -.");
  const raw = readFileSync(file === "-" ? 0 : file, "utf8").replace(/^\uFEFF/, "");
  try {
    return JSON.parse(raw);
  } catch (error) {
    fail("Invalid JSON input: " + error.message);
  }
}

function revision(value) {
  if (typeof value !== "string" || !REV.test(value)) fail("Invalid revision UUID.");
  return value;
}

function validateRecordFields(batch) {
  const absent = (value) => value == null || (typeof value === "string" && !value.trim());
  const errors = [];
  for (const [index, entry] of batch.entries()) {
    const label = "Event " + (index + 1);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(label + ": expected an event object.");
      continue;
    }
    const required = ["id", "kind", "state", "origin", "title"];
    if (entry.kind === "test") {
      required.push("scope", "environment");
      if (["pass", "fail"].includes(entry.state)) required.push("build", "detail");
    }
    const missing = required.filter((field) => absent(entry[field]) || (field === "scope" && entry.scope === "project"));
    if ((entry.kind === "test" && ["pass", "fail"].includes(entry.state) || !absent(entry.evidence?.path)) &&
        absent(entry.evidence?.label)) {
      missing.push("evidence.label");
    }
    if (missing.length) errors.push(label + ": " + missing.join(", ") + ".");
  }
  if (errors.length) {
    fail("Missing required fields or invalid events in memory record:\n" + errors.join("\n") +
      "\nTry: pathos memory record --file test-result.json (see skill/PATHOS.md for a complete example).");
  }
}

function normalize(value, imported = false) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Expected an event object.");
  const { kind, state } = value;
  if (!KINDS.includes(kind) || !STATES[kind].includes(state)) fail("Invalid event kind or state.");
  const evidence = value.evidence ?? {};
  const event = {
    id: key(value.id, "id"),
    kind, state,
    scope: text(value.scope ?? "project", "scope", 110),
    origin: key(value.origin, "origin"),
    title: text(value.title, "title", value.kind === "pending" && value.scope === PROMISE_SCOPE ? 600 : 170),
    detail: isCard(value) ? cardText(value.detail) : text(value.detail, "detail", 600, true),
    build: text(value.build, "build", 100, true),
    environment: text(value.environment, "environment", 100, true),
    evidence: {
      label: text(evidence.label, "evidence.label", 170, true),
      path: imported ? "" : text(evidence.path, "evidence.path", 900, true),
    },
    parents: [],
  };
  if (!SCOPE.test(event.scope) || event.scope.split("/").some((part) => ["", ".", ".."].includes(part))) fail("Invalid scope.");
  if (event.environment) key(event.environment, "environment");
  if (value.parents !== undefined) {
    if (!Array.isArray(value.parents) || value.parents.length > 128) fail("Invalid parents.");
    event.parents = [...new Set(value.parents.map(revision))].sort();
  }
  if (kind === "test" && (!event.environment || event.scope === "project")) {
    fail("Tests require a named scope and environment.");
  }
  if (kind === "test" && state !== "pending" && (!event.build || !event.detail || !event.evidence.label)) {
    fail("Completed tests require a build, observed result and evidence label.");
  }
  if (event.evidence.path && !event.evidence.label) fail("Evidence path requires a label.");
  if (kind === "decision" && event.id === "norte" && value.quote !== undefined) {
    text(value.quote, "quote", 770);
    event.quote = value.quote;
  }
  if (isPromise(event)) {
    if (value.by !== undefined) {
      if (!["user", "agent"].includes(value.by)) fail("Invalid --by. Use user or agent.");
      event.by = value.by;
    }
    if (value.quote !== undefined) event.quote = text(value.quote, "quote", 600);
    if (value.originAt !== undefined) {
      if (typeof value.originAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.originAt) || !Number.isFinite(Date.parse(value.originAt))) {
        fail("Invalid event origin timestamp.");
      }
      event.originAt = value.originAt;
    }
  }
  if (value.checkpoint !== undefined) {
    const checkpoint = value.checkpoint;
    if (kind !== "next" || state !== "open" || event.scope === "project" || !checkpoint ||
        checkpoint.version !== 1 || typeof checkpoint !== "object" || Array.isArray(checkpoint)) {
      fail("Invalid checkpoint or missing mission scope.");
    }
    event.checkpoint = {
      version: 1,
      run: key(checkpoint.run, "run"),
      next: text(checkpoint.next, "next", 400),
    };
    if (checkpoint.proof !== undefined) {
      if (typeof checkpoint.proof !== "string" || !REV.test(checkpoint.proof)) {
        fail("Invalid checkpoint field 'proof': expected the revision UUID of a recorded test result.\n" +
          "Try: pathos memory record --file test-result.json and put its returned revision in proof. " +
          "For a local file, use evidence.label, evidence.path and ifUnavailable instead.");
      }
      if (!event.environment || !event.build) fail("A checkpoint with proof requires its build and environment.");
      event.checkpoint.proof = checkpoint.proof;
    }
    if (checkpoint.proof !== undefined || (event.evidence.label && checkpoint.ifUnavailable !== undefined)) {
      event.checkpoint.ifUnavailable = text(checkpoint.ifUnavailable, "ifUnavailable", 400);
    }
  }
  if (value.ficha !== undefined) {
    const ficha = value.ficha;
    if (kind !== "reference" || state !== "unverified" || !ficha || typeof ficha !== "object" || Array.isArray(ficha) ||
        ficha.version !== 1 || !Array.isArray(ficha.lines) || ficha.lines.length < 1 || ficha.lines.length > FICHA_HARD_MAX) {
      fail("Invalid ficha record.");
    }
    event.ficha = {
      version: 1,
      mission: text(ficha.mission, "mission", 110, true),
      stage: ficha.stage ? key(ficha.stage, "stage") : "",
      lines: ficha.lines.map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) fail("Invalid ficha line.");
        const verdict = entry.verdict ?? "";
        if (!FICHA_VERDICTS.includes(verdict)) fail("Invalid ficha verdict.");
        return { text: text(entry.text, "ficha.line", 600), verdict };
      }),
    };
  }
  if (value.check !== undefined) {
    const chk = value.check;
    if (kind !== "decision" || !chk || typeof chk !== "object" || Array.isArray(chk)) {
      fail("Invalid check record.");
    }
    const cmd = checkCommand(chk.cmd);
    const checkCwd = chk.cwd !== undefined && chk.cwd !== "" ? text(chk.cwd, "check.cwd", 400) : "";
    event.check = checkCwd ? { cmd, cwd: checkCwd } : { cmd };
  }
  const date = value.at ?? new Date().toISOString();
  if (typeof date !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(date) || !Number.isFinite(Date.parse(date))) {
    fail("Invalid event timestamp.");
  }
  return { ...event, revision: value.revision ? revision(value.revision) : randomUUID(), at: date };
}

const bucket = (e) => JSON.stringify(e.checkpoint ? [e.id, "checkpoint", e.scope] : [e.id, e.kind, e.scope, e.environment]);
const content = (e) => JSON.stringify([e.id, e.kind, e.state, e.scope, e.title, e.detail, e.build, e.environment, e.evidence, e.parents, e.by, e.quote, e.originAt, e.ficha, e.check]);
const events = (db, slug) => db.prepare("SELECT payload FROM events WHERE project=? ORDER BY rowid").all(slug).map((row) => JSON.parse(row.payload));

function portableValue(value) {
  return value.replace(PRIVATE_PATH, " [local path]").trim();
}

function portable(event) {
  return {
    ...event, scope: portableValue(event.scope), title: portableValue(event.title), detail: portableValue(event.detail),
    build: portableValue(event.build), environment: portableValue(event.environment),
    evidence: { label: portableValue(event.evidence.label).trim(), path: "" },
    ...(event.quote ? { quote: portableValue(event.quote) } : {}),
    ...(event.checkpoint ? {
      checkpoint: {
        ...event.checkpoint,
        next: portableValue(event.checkpoint.next),
        ...(event.checkpoint.ifUnavailable ? { ifUnavailable: portableValue(event.checkpoint.ifUnavailable) } : {}),
      },
    } : {}),
    ...(event.ficha ? {
      ficha: {
        ...event.ficha,
        lines: event.ficha.lines.map((line) => ({ ...line, text: portableValue(line.text) })),
        ...(event.ficha.mission ? { mission: portableValue(event.ficha.mission) } : {}),
      },
    } : {}),
    ...(event.check ? {
      check: {
        cmd: portableValue(event.check.cmd),
        ...(event.check.cwd && !isAbsolute(event.check.cwd) ? { cwd: portableValue(event.check.cwd) } : {}),
      },
    } : {}),
  };
}

function add(db, slug, event, existing, imported = false, specialist = false) {
  if (!specialist && event.scope.startsWith("specialist/area/")) fail("Reserved Specialist namespace. Use pathos specialist.");
  const sameId = existing.find((old) => old.revision === event.revision);
  if (sameId) {
    if (JSON.stringify(portable(sameId)) !== JSON.stringify(portable(event))) fail("Revision UUID already has different data.");
    return sameId;
  }
  for (const id of event.parents) {
    const old = existing.find((candidate) => candidate.revision === id);
    if (!old || bucket(old) !== bucket(event)) fail("Parent revision missing or belongs to another record scope.");
  }
  if (event.checkpoint?.proof) {
    const proof = existing.find((candidate) => candidate.revision === event.checkpoint.proof);
    if (!proof || proof.kind !== "test" || proof.state === "pending" || proof.scope !== event.scope ||
        proof.build !== event.build || proof.environment !== event.environment) {
      fail("Checkpoint proof must be a recorded test result for this mission, build and environment.");
    }
  }
  if (!imported && !event.checkpoint) {
    // Only a current head of the same record can absorb an identical write; a superseded match must not.
    const superseded = new Set(existing.flatMap((old) => old.parents));
    const matching = existing.find((old) => !superseded.has(old.revision) && bucket(old) === bucket(event) &&
      content(old) === content(event));
    if (matching) return matching;
  }
  db.prepare("INSERT INTO events VALUES (?, ?, ?)").run(slug, event.revision, JSON.stringify(event));
  existing.push(event);
  return event;
}

// Shared validation for the isolated sync pilot (pilot/sync). The CLI behaviour does not depend on these exports.
export { normalize, add, heads, bucket, portable, portableValue, SCHEMA, dataHome };

// Headlights: secret check shared with the memory store, so captured moments obey the same filter.
export const isSensitive = (value) => typeof value === "string" && SECRET.test(value);

const HEADLIGHT_ID = /^headlight-[a-z0-9]{1,8}-\d+$/;

// One headlight per run in the user store; kind reference/unverified, like the sintonia card it feeds.
export function storeHeadlight({ session8, title, detail, evidencePath, origin, cwd, commitments = [] }) {
  const db = open(true);
  try {
    return atomic(db, () => {
      ensureUserProject(db);
      const all = events(db, USER_SLUG);
      const prefix = "headlight-" + key(session8, "session") + "-";
      const n = new Set(all.filter((event) => event.id.startsWith(prefix)).map((event) => event.id)).size + 1;
      const saved = add(db, USER_SLUG, normalize({
        id: prefix + n, kind: "reference", state: "unverified", origin: key(origin, "origin"),
        title, detail, evidence: evidencePath ? { label: basename(evidencePath), path: evidencePath } : {},
      }), all);
      if (commitments.length) {
        const eventsBySlug = new Map([[USER_SLUG, all]]);
        const eventsFor = (slug) => {
          let list = eventsBySlug.get(slug);
          if (!list) {
            list = events(db, slug);
            eventsBySlug.set(slug, list);
          }
          return list;
        };
        const open = [...openPromises(all), ...enrolledProjects(db).flatMap((slug) => openPromises(eventsFor(slug)))];
        const titles = new Set(open.map((event) => promiseTextKey(event.title)));
        for (const { observation, by, quote, originAt, cwd: itemCwd } of commitments) {
          const normalized = promiseTextKey(observation);
          if (titles.has(normalized)) continue;
          const targetSlug = resolveProjectByCwd(db, itemCwd, cwd) ?? USER_SLUG;
          savePromise(db, targetSlug, eventsFor(targetSlug), {
            title: observation, detail: "capturado pelo headlight " + saved.id, by, quote, origin,
            ...(originAt ? { originAt } : {}),
          });
          titles.add(normalized);
        }
      }
      return saved;
    });
  } finally {
    db.close();
  }
}

// Read-only timeline facts for headlights: decisions (any project, incl. _user) and checkpoint titles, with timestamps.
export function storeFacts() {
  const filename = join(dataHome(), "state.sqlite");
  if (!existsSync(filename)) return [];
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=2000;");
    const facts = [];
    for (const row of db.prepare("SELECT project, payload FROM events ORDER BY rowid").all()) {
      let event;
      try {
        event = JSON.parse(row.payload);
      } catch {
        continue;
      }
      if (typeof event?.at !== "string") continue;
      const where = row.project === USER_SLUG ? "user" : row.project;
      if (event.kind === "decision") {
        facts.push({ at: event.at, text: "decision " + event.id + " [" + where + "]: " + clipBytes(event.title, 200) });
      } else if (event.checkpoint) {
        facts.push({ at: event.at, text: "checkpoint " + event.scope + " [" + where + "]: " + clipBytes(event.title, 160) });
      }
    }
    return facts.filter((fact) => !SECRET.test(fact.text));
  } finally {
    db.close();
  }
}

// One git resolution per distinct cwd: a hit is kept for the life of the process (a folder does not change project),
// a miss only briefly, because `pathos memory init` can enroll it at any moment from another process.
const PROJECT_MISS_TTL_MS = 30_000;
const projectCwdCache = new Map();

export function clearProjectForCwdCache() {
  projectCwdCache.clear();
}

export function projectForCwd(...cwds) {
  return projectForHome(dataHome(), ...cwds);
}

// Explicit home for callers with a private PATHOS_MEMORY_HOME.
export function projectForHome(home, ...cwds) {
  const now = Date.now();
  const pending = [];
  for (const cwd of cwds) {
    if (typeof cwd !== "string" || !cwd.trim()) continue;
    const hit = projectCwdCache.get(home + " " + cwd);
    if (hit?.slug) return hit.slug;
    if (!hit || now - hit.at >= PROJECT_MISS_TTL_MS) pending.push(cwd);
  }
  if (!pending.length) return null;
  const db = open(false, home);
  if (!db) return null;
  try {
    for (const cwd of pending) {
      const slug = resolveProjectByCwd(db, cwd);
      projectCwdCache.set(home + " " + cwd, { slug, at: now });
      if (slug) return slug;
    }
    return null;
  } finally {
    db.close();
  }
}

// Read-only listing of the catalog for `pathos projects list`: one row per enrolled project (the user scope is not a
// project). Opened readOnly so a status screen can poll it without ever writing to state.sqlite.
export function listProjects() {
  const filename = join(dataHome(), "state.sqlite");
  if (!existsSync(filename)) return [];
  const db = new DatabaseSync(filename, { readOnly: true });
  db.exec("PRAGMA busy_timeout=5000;");
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    if (!tables.has("projects")) return [];
    const aliases = tables.has("workspaces") ? db.prepare("SELECT locator, project FROM workspaces ORDER BY rowid").all() : [];
    const rootOf = (locator) => (basename(locator).toLowerCase() === ".git" ? dirname(locator) : locator);
    return db.prepare("SELECT slug, locator FROM projects WHERE slug != ? ORDER BY slug").all(USER_SLUG).map(({ slug, locator }) => {
      const roots = [...new Set([locator, ...aliases.filter((row) => row.project === slug).map((row) => row.locator)]
        .filter((value) => value && value !== USER_LOCATOR).map(rootOf))];
      let all = [];
      if (tables.has("events")) all = db.prepare("SELECT payload FROM events WHERE project=? ORDER BY rowid").all(slug).map((row) => JSON.parse(row.payload));
      const stamps = all.map((event) => Date.parse(event.at)).filter(Number.isFinite);
      return {
        slug, roots, enrolled: true,
        lastEventAt: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
        records: heads(all).length,
      };
    });
  } finally {
    db.close();
  }
}

// The live rotation binding of one session, read-only. Lets `pathos session close` work from a folder outside the
// project (the delegator's chat at C:\): the handoff goes to the bound project, stage and worktree.
export function boundSession(client, rawSession) {
  const session = sessionHash(client, rawSession);
  const db = session ? open(false) : null;
  if (!db) return null;
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='autoclear'").get()) return null;
    const row = allRows(db, "binding").filter((r) => r.client === client && r.active !== false && r.session === session).at(-1);
    return row && worktreeOk(row.worktree)
      ? { project: row.project, mission: row.mission, stage: row.stage, worktree: row.worktree } : null;
  } finally {
    db.close();
  }
}

// Read-only snapshot of open promises across all projects and headlight events, for headlight repair.
export function promiseRepairSnapshot() {
  const db = open(false);
  if (!db) return { promises: [], headlights: {} };
  try {
    const slugs = [USER_SLUG, ...enrolledProjects(db)];
    const promises = [];
    for (const slug of slugs) {
      for (const event of openPromises(events(db, slug))) {
        promises.push({ ...event, project: slug });
      }
    }
    promises.sort((a, b) => (a.originAt ?? a.at).localeCompare(b.originAt ?? b.at) || a.id.localeCompare(b.id));
    const headlights = {};
    for (const event of events(db, USER_SLUG)) {
      if (HEADLIGHT_ID.test(event.id)) {
        headlights[event.id] = { id: event.id, origin: event.origin, at: event.at, evidence: event.evidence };
      }
    }
    return { promises, headlights };
  } finally {
    db.close();
  }
}

// Applies explicit promise scope/originAt repairs using append-only revisions while preserving recording timestamps.
export function applyPromiseRepairs(repairs) {
  if (!Array.isArray(repairs) || !repairs.length) return [];
  const db = open(false);
  if (!db) return [];
  try {
    return atomic(db, () => {
      const eventsBySlug = new Map();
      const eventsFor = (slug) => {
        let list = eventsBySlug.get(slug);
        if (!list) {
          list = events(db, slug);
          eventsBySlug.set(slug, list);
        }
        return list;
      };
      const results = [];
      for (const item of repairs) {
        const { id, fromProject, fromRevision, toProject, originAt } = item;
        const sourceEvents = eventsFor(fromProject);
        const currentGroup = heads(sourceEvents).find((group) => isPromise(group[0]) && group[0].id === id &&
          group.some((event) => event.state === "open"));
        if (!currentGroup || currentGroup.length !== 1 || currentGroup[0].revision !== fromRevision) {
          results.push({ id, action: "skipped", reason: "stale-head" });
          continue;
        }
        const head = currentGroup[0];
        const nextOriginAt = originAt ?? head.originAt;
        const projectChanged = toProject !== fromProject;
        const originAtChanged = Boolean(nextOriginAt && nextOriginAt !== head.originAt);
        if (!projectChanged && !originAtChanged) {
          results.push({ id, action: "unchanged" });
          continue;
        }
        if (!projectChanged) {
          const updated = add(db, fromProject, normalize({
            ...head,
            originAt: nextOriginAt,
            revision: undefined,
            parents: [head.revision],
          }), sourceEvents);
          results.push({ id, action: "updated-origin-at", fromProject, toProject, revision: updated.revision, originAt: updated.originAt ?? null });
          continue;
        }
        if (toProject === USER_SLUG) {
          ensureUserProject(db);
        } else if (!db.prepare("SELECT slug FROM projects WHERE slug=?").get(toProject)) {
          results.push({ id, action: "skipped", reason: "unknown-project" });
          continue;
        }
        const targetEvents = eventsFor(toProject);
        const existingOpen = openPromises(targetEvents).find((event) =>
          event.id === head.id || promiseTextKey(event.title) === promiseTextKey(head.title));
        let targetRev;
        if (existingOpen) {
          if (nextOriginAt && nextOriginAt !== existingOpen.originAt) {
            const targetGroup = heads(targetEvents).find((group) => isPromise(group[0]) && group[0].id === existingOpen.id);
            if (targetGroup?.length === 1 && targetGroup[0].revision === existingOpen.revision) {
              const updatedTarget = add(db, toProject, normalize({
                ...existingOpen,
                originAt: nextOriginAt,
                revision: undefined,
                parents: [existingOpen.revision],
              }), targetEvents);
              targetRev = updatedTarget.revision;
            } else {
              targetRev = existingOpen.revision;
            }
          } else {
            targetRev = existingOpen.revision;
          }
        } else {
          const created = savePromise(db, toProject, targetEvents, {
            id: head.id,
            title: head.title,
            detail: head.detail,
            by: head.by,
            quote: head.quote,
            origin: head.origin,
            originAt: nextOriginAt,
            at: head.at,
          });
          targetRev = created.revision;
        }
        add(db, fromProject, normalize({
          ...head,
          state: "closed",
          revision: undefined,
          at: undefined,
          parents: [head.revision],
          detail: "Movido para projeto " + toProject,
        }), sourceEvents);
        results.push({ id, action: "moved", fromProject, toProject, revision: targetRev, originAt: nextOriginAt ?? null });
      }
      return results;
    });
  } finally {
    db.close();
  }
}

// Headlights and the current user card, for sintonia draft.
export function headlightSources() {
  const db = open(false);
  if (!db) return { card: null, headlights: [] };
  try {
    const all = events(db, USER_SLUG);
    const card = sintoniaHead(db, USER_SLUG);
    return { card: card ? { detail: card.detail, at: card.at } : null, headlights: all.filter((event) => HEADLIGHT_ID.test(event.id)) };
  } finally {
    db.close();
  }
}

function heads(all) {
  const superseded = new Set(all.flatMap((event) => event.parents));
  const groups = new Map();
  for (const event of all) {
    if (superseded.has(event.revision)) continue;
    const name = bucket(event);
    const group = groups.get(name) ?? [];
    group.push(event);
    groups.set(name, group);
  }
  return [...groups.values()];
}

// Specialist uses ordinary project events. Conditional writes share the catalog transaction.
export function specialistCatalog(cwd, expected, update) {
  const db = open(false);
  if (!db) fail("Run pathos memory init first.");
  try {
    const slug = project(db,cwd);
    const { root } = location(cwd);
    if (!slug || (expected !== undefined && slug !== expected) || canonicalLocator(root) !== canonicalLocator(cwd))
      fail("Specialist requires the enrolled project root.");
    function read() {
      const all = events(db,slug);
      const groups = heads(all).filter(([e]) => e.scope.startsWith("specialist/area/") ||
        (e.kind === "decision" && e.scope === "project"));
      return { project:slug, root:resolve(root), groups, all };
    }
    if (!update) {
      const {all,...view} = read();
      return view;
    }
    return atomic(db,()=>{
      const {all,...view} = read();
      const change = update(view);
      if (Array.isArray(change)) {
        if (!change.length) return [];
        if (change.length !== 2) fail("Expected one new identity and checkpoint.");
        const [owner, task] = change.map(item => normalize(item));
        if (owner.kind !== "reference" || task.kind !== "next" || !task.checkpoint ||
            !owner.scope.startsWith("specialist/area/") || task.scope !== owner.scope ||
            all.some(e => e.scope === owner.scope)) fail("Specialist scope already used or invalid.");
        return [add(db,slug,owner,all,false,true),add(db,slug,task,all,false,true)];
      }
      const record = normalize(change);
      if (!record.scope.startsWith("specialist/area/") || !["reference","next"].includes(record.kind))
        fail("Invalid specialist record.");
      return add(db,slug,record,all,false,true);
    });
  } finally { db.close(); }
}

function resolveEvidencePath(path, cwd) {
  if (!path) return "";
  if (isAbsolute(path)) return path;
  return cwd ? resolve(cwd, path) : "";
}

function evidenceStatus(e, cwd) {
  const path = resolveEvidencePath(e.evidence.path, cwd);
  if (!path || !existsSync(path)) return { status: "unavailable" };
  return { status: "available", path };
}

function proofFile(path) {
  try {
    return path && statSync(path, { throwIfNoEntry: false })?.isFile();
  } catch {
    return false;
  }
}

function resumeStage(groups, all, cwd, slug, scope, stage) {
  const mission = text(scope, "mission", 110);
  const id = key(stage, "stage");
  const group = groups.find(([event]) => event.checkpoint && event.scope === mission && event.id === id);
  const identity = { project: slug, mission, stage: id };
  if (!group) return { ...identity, status: "missing" };
  if (group.length > 1) {
    return { ...identity, status: "conflict", revisions: group.map(({ revision }) => revision) };
  }
  const [event] = group;
  const { checkpoint, revision, title, detail, build, environment, origin } = event;
  const result = { ...identity, status: "ready", revision, run: checkpoint.run, origin, title, detail, build, environment };
  if (!checkpoint.proof && checkpoint.ifUnavailable) {
    const path = resolveEvidencePath(event.evidence.path, cwd);
    const present = proofFile(path);
    return {
      ...result, status: present ? "ready" : "check-proof",
      proof: { label: event.evidence.label, status: present ? "present" : "unavailable", ...(present ? { path } : {}) },
      next: present ? checkpoint.next : checkpoint.ifUnavailable,
    };
  }
  if (!checkpoint.proof) return { ...result, next: checkpoint.next };

  const proof = all.find((candidate) => candidate.revision === checkpoint.proof);
  const proofHeads = groups.find(([candidate]) => bucket(candidate) === bucket(proof));
  const location = resolveEvidencePath(proof.evidence.path, cwd);
  const status = proofHeads?.length > 1 ? "conflict"
    : proofHeads?.[0]?.revision !== proof.revision ? "superseded"
    : proofFile(location) ? "present" : "unavailable";
  return {
    ...result, status: status === "present" ? "ready" : "check-proof",
    proof: { id: proof.id, revision: proof.revision, result: proof.state, label: proof.evidence.label, status,
      ...(status === "present" ? { path: location } : {}) },
    next: status === "present" ? checkpoint.next : checkpoint.ifUnavailable,
  };
}

function priority(event, branch, mission) {
  const state = event.state;
  const missionMatch = mission && [event.title, event.detail, event.id].some((value) => value.toLowerCase().includes(mission.toLowerCase()));
  return (missionMatch ? 20 : 0) + (event.scope === branch || event.scope === "project" ? 10 : 0) +
    (state === "fail" || state === "pending" || state === "open" ? 5 : 0) + (event.kind === "decision" ? 4 : 0);
}

function resume(groups, slug, cwd, mission, excludeRevisions, excludePromises) {
  const branch = cwd ? git(cwd, ["branch", "--show-current"]) : "";
  const exclude = excludeRevisions ? new Set(excludeRevisions) : null;
  const approved = groups.filter(([event, conflict]) =>
    !conflict && event.kind === "decision" && event.state === "approved"
  ).map(([event]) => event).reverse().sort((a, b) => b.at.localeCompare(a.at));
  const north = projectNorth(approved);
  const visible = groups.filter((group) => {
    if (!mission && group[0].scope.startsWith("specialist/area/")) return false;
    if (excludePromises && isPromise(group[0])) return false;
    if (group.length !== 1) return true;
    const [event] = group;
    if ((event.kind === "pending" || event.kind === "next") && event.state === "closed") return false;
    if (event.kind === "decision" && event.state === "superseded") return false;
    if (event === north || exclude?.has(event.revision)) return false;
    if (isCard(event) || isFicha(event) || event.kind === "idea") return false;
    return true;
  });
  if (excludeRevisions !== undefined && !visible.length && !north) return "";
  visible.sort((a, b) => priority(b[0], branch, mission) - priority(a[0], branch, mission) || b[0].at.localeCompare(a[0].at));
  const lines = [
    "# PATHOS · Norte\n" + (north ? northWithOrigin(north) : missingNorth(slug)) + "\n",
    "# PATHOS · " + slug,
    "Dados históricos do projeto. Confirme o escopo e siga o pedido atual.",
    mission ? "Missão: " + mission : "",
    "",
  ];
  let used = 0;
  for (const group of visible) {
    const [event] = group;
    const tag = event.scope + (event.environment ? "/" + event.environment : "");
    const build = event.build ? " · build " + event.build : "";
    const evidence = event.evidence.label
      ? " · prova: " + event.evidence.label + " (" + evidenceStatus(event, cwd).status + ")" : "";
    const detail = event.detail ? " · " + event.detail : "";
    const stage = event.checkpoint ? " · etapa: memory resume --mission " + event.scope + " --stage " + event.id : "";
    const line = group.length > 1
      ? "- " + event.id + " [" + tag + "] conflito entre " + group.length + " revisões. Consulte o índice."
      : "- " + event.id + " [" + tag + "] " + event.state + " · " + event.title + detail + build + evidence + stage;
    if (Buffer.byteLength([...lines, line].join("\n")) > 7800) break;
    lines.push(line);
    used++;
  }
  if (used < visible.length) lines.push("", "+ " + (visible.length - used) + " registros. Use pathos memory status e pathos memory show <id>.");
  return lines.filter(Boolean).join("\n");
}

// Current sintonia card of a scope: the single head of the reference "sintonia"; a conflict shows nothing.
function sintoniaHead(db, slug) {
  const group = heads(events(db, slug)).find((items) => isCard(items[0]));
  return group?.length === 1 ? group[0] : null;
}

function clipBytes(value, max) {
  if (Buffer.byteLength(value, "utf8") <= max) return value;
  let out = "";
  for (const char of value) {
    if (Buffer.byteLength(out + char + "…", "utf8") > max) break;
    out += char;
  }
  return out + "…";
}

function isPromise(event) {
  return event.kind === "pending" && event.scope === PROMISE_SCOPE;
}

function promiseTextKey(value) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function openPromises(all) {
  return heads(all).flatMap((group) => isPromise(group[0]) ? group.find((event) => event.state === "open") ?? [] : []);
}

function promiseRows(db, targets) {
  const now = Date.now();
  return (db ? targets.flatMap((slug) => openPromises(events(db, slug)).map((event) => {
    const refAt = event.originAt ?? event.at;
    return {
      ...event, project: slug, ageDays: Math.max(0, Math.floor((now - Date.parse(refAt)) / DAY_MS)),
    };
  })) : []).sort((a, b) => (a.originAt ?? a.at).localeCompare(b.originAt ?? b.at) || a.id.localeCompare(b.id));
}

// Messages one delegator leaves for another. They are data from a peer, never instructions.
const TELL_MAX = 600;
export function promisesNotice(cwd) {
  const db = open(false);
  if (!db) return "";
  try {
    const slug = cwd ? project(db, cwd) : null;
    const items = promiseRows(db, [USER_SLUG, slug].filter(Boolean));
    if (!items.length) return "";
    const lines = ["# PATHOS · Falado e não feito (" + items.length + " abertos)" + (slug ? "" : " · projeto indefinido. Apenas gerais")];
    const prioritized = items.sort((a, b) =>
      Number(b.project === slug && Boolean(slug)) - Number(a.project === slug && Boolean(slug)) ||
      Number(promiseAsksHuman(b)) - Number(promiseAsksHuman(a)) ||
      (a.originAt ?? a.at).localeCompare(b.originAt ?? b.at) || a.id.localeCompare(b.id)).slice(0, 3);
    const context = verifyContext(db, cwd);
    const suffixes = prioritized.map((item) => " (há " + item.ageDays + " d · " + item.id + ")" + conferSuffix(item, context));
    let remaining = PROMISE_BYTES - Buffer.byteLength(lines[0] + suffixes.map((suffix) => "\n· " + suffix).join(""));
    for (const [index, { title }] of prioritized.entries()) {
      const clipped = clipBytes(title, Math.floor(remaining / (prioritized.length - index)));
      remaining -= Buffer.byteLength(clipped);
      lines.push("· " + clipped + suffixes[index]);
    }
    return lines.join("\n");
  } finally {
    db.close();
  }
}

// Statuses of every finding in the catalog, for promise verification. Empty before the first finding.
function findingStatuses(db) {
  if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='findings'").get()) return new Map();
  return new Map(db.prepare("SELECT id, status FROM findings").all().map((row) => [row.id, row.status]));
}

function verifyContext(db, cwd) {
  const repos = new Map();
  return {
    findings: findingStatuses(db),
    repoFor(slug) {
      if (slug === USER_SLUG) return cwd ? git(cwd, ["rev-parse", "--show-toplevel"]) || null : null;
      if (!repos.has(slug)) repos.set(slug, projectWorkspace(db, slug, cwd ?? process.cwd()) || null);
      return repos.get(slug);
    },
  };
}

const CONFER_BYTES = 60;

// " (conferir: <evidence>)" for a promise with a local candidate; empty otherwise or on any error.
function conferSuffix(item, context) {
  try {
    const candidate = promiseEvidence(item, { findings: context.findings, repo: context.repoFor(item.project) });
    return candidate ? " (conferir: " + clipBytes(candidate.evidence.map((e) => e.short).join("; "), CONFER_BYTES) + ")" : "";
  } catch {
    return "";
  }
}

// Open promises with the evidence each one needs for `promises verify`: findings and the project's repository.
export function promiseVerifySnapshot(cwd, { project: slugArg, all = false, repo, user = false } = {}) {
  const db = open(false);
  if (!db) return { items: [], targets: [] };
  try {
    if (all && slugArg !== undefined) fail("Cannot combine --all with --project.");
    const slug = resolveProject(db, cwd, { project: slugArg });
    if (!slug && !all && !user) fail(notEnrolled(db, cwd));
    const targets = all ? [...enrolledProjects(db), USER_SLUG] : [slug, user ? USER_SLUG : null].filter(Boolean);
    const context = verifyContext(db, cwd);
    const items = promiseRows(db, targets).map((item) => ({
      ...item, repo: repo ?? context.repoFor(item.project),
    }));
    return { items, targets, findings: context.findings };
  } finally {
    db.close();
  }
}

const VERDICT_KIND = "promise-verdict";

// Append-only score rows: proposals from the judge and the owner's outcome for any candidate.
export function recordPromiseVerdict(slug, payload) {
  const db = open(false);
  if (!db) fail("Catalog not found.");
  try {
    return atomic(db, () => {
      rotationTable(db);
      return insertRow(db, slug, VERDICT_KIND, { ...payload, at: payload.at ?? new Date().toISOString() });
    });
  } finally {
    db.close();
  }
}

export function promiseVerdicts(slugs) {
  const db = open(false);
  if (!db) return [];
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='autoclear'").get()) return [];
    return slugs.flatMap((slug) => rows(db, slug, VERDICT_KIND).map((row) => ({ ...row, project: slug })));
  } finally {
    db.close();
  }
}

function sintoniaSection(event, label) {
  const head = "## Sintonia · " + label + " · " + event.at.slice(0, 10);
  const source = event.evidence.path ? "Fonte completa: " + event.evidence.path : "";
  const body = clipBytes(event.detail, SINTONIA_BYTES);
  return [head, body, source].filter(Boolean).join("\n");
}

// SessionStart block: the user card first, then the current project's card; only the card body is bounded by SINTONIA_BYTES.
export function sintoniaNotice(cwd) {
  const db = open(false);
  if (!db) return "";
  try {
    const cards = [];
    const user = sintoniaHead(db, USER_SLUG);
    if (user) cards.push(sintoniaSection(user, "usuário"));
    let slug = null;
    if (cwd) {
      try {
        slug = project(db, cwd);
      } catch {
        slug = null;
      }
    }
    const own = slug ? sintoniaHead(db, slug) : null;
    if (own) cards.push(sintoniaSection(own, slug));
    if (!cards.length) return "";
    return ["# PATHOS · Sintonia", "Como trabalhar com este usuário. Contexto histórico; o pedido atual prevalece.", ...cards].join("\n\n");
  } finally {
    db.close();
  }
}

export function activeDecisionsNotice(cwd) {
  const db = open(false);
  if (!db) return { text: "", shownRevisions: [] };
  try {
    const sortNewest = (items) => items.sort((a, b) => b.event.at.localeCompare(a.event.at) || b.rowid - a.rowid);
    const userItems = sortNewest(activeDecisions(db, USER_SLUG));
    let slug = null;
    if (cwd) {
      try {
        slug = project(db, cwd);
      } catch {
        slug = null;
      }
    }
    const projectItems = slug ? sortNewest(activeDecisions(db, slug)) : [];
    const total = userItems.length + projectItems.length;
    if (!total) return { text: "", shownRevisions: [] };
    const formatLine = (event, label) => {
      const line = "- [" + event.id + "] (" + label + ") " + event.title;
      return line.length > 120 ? line.slice(0, 117) + "..." : line;
    };
    const pool = [
      ...userItems.slice(0, 5).map(({ event }) => ({ event, line: formatLine(event, "user"), isProject: false })),
      ...projectItems.slice(0, 7).map(({ event }) => ({ event, line: formatLine(event, slug), isProject: true })),
    ];
    const lines = ["# PATHOS · Active Decisions"];
    const shown = [];
    for (const candidate of pool) {
      const remainingAfter = total - (shown.length + 1);
      const footer = remainingAfter > 0 ? "(+" + remainingAfter + " more: pathos memory decisions --all)" : "";
      const trial = [...lines, candidate.line, ...(footer ? [footer] : [])].join("\n");
      if (Buffer.byteLength(trial, "utf8") > 1500) break;
      lines.push(candidate.line);
      shown.push(candidate);
    }
    const omitted = total - shown.length;
    if (omitted > 0) lines.push("(+" + omitted + " more: pathos memory decisions --all)");
    const textOutput = shown.length ? lines.join("\n") : "";
    const shownRevisions = shown.filter((entry) => entry.isProject).map((entry) => entry.event.revision);
    return { text: textOutput, shownRevisions };
  } finally {
    db.close();
  }
}

// Plan quota spent between two readings, in percentage points of each window. Clients report whole
// points, so a single answer usually moves 0 or 1; `estimate` spreads the points this session already
// moved in the same window over its tokens. Other sessions on the account share the window, so it is
// an upper bound, not a meter.
export function quotaDelta(history, previous, metric, tokens) {
  const sameWindow = (a, b) => Number.isFinite(a?.usedPercent) && Number.isFinite(b?.usedPercent) &&
    (!Number.isFinite(a.resetsAt) || !Number.isFinite(b.resetsAt) || Math.abs(a.resetsAt - b.resetsAt) <= 120);
  const result = {};
  for (const [name, now] of Object.entries(metric.quota)) {
    const before = previous.quota?.[name];
    if (!sameWindow(before, now)) continue;
    const entry = { points: Math.max(0, now.usedPercent - before.usedPercent) };
    // History is newest first; the last match is this session's oldest reading in the window.
    const anchor = history.filter((item) => item.session === metric.session && item.source === metric.source &&
      sameWindow(item.quota?.[name], now)).at(-1);
    const points = anchor ? now.usedPercent - anchor.quota[name].usedPercent : 0;
    const spent = anchor ? metric.totalTokens - anchor.totalTokens : 0;
    if (points > 0 && spent > 0 && Number.isFinite(tokens)) entry.estimate = Math.round(tokens * points / spent * 100) / 100;
    result[name] = entry;
  }
  return Object.keys(result).length ? result : undefined;
}

// Claude Code sessions: the env id when a client exposes one, else the newest transcript of this folder's project dir.
export function inferClaudeSession(cwd, env = process.env) {
  for (const name of ["CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID"]) {
    if (typeof env[name] === "string" && /^[a-zA-Z0-9._-]{1,120}$/.test(env[name])) return { id: env[name], via: "env:" + name };
  }
  const projects = join(env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  // Claude Code may key the project by the logical path (macOS /var -> /private/var symlink): try PWD and the real path too.
  const real = (path) => { try { return realpathSync.native(path); } catch { return ""; } };
  const logical = typeof env.PWD === "string" && env.PWD && real(env.PWD) === real(cwd) ? env.PWD : "";
  const folders = [...new Set([cwd, logical, real(cwd), location(cwd).root].filter(Boolean).map((path) => resolve(path).replace(/[^a-zA-Z0-9]/g, "-")))];
  for (const folder of folders) {
    const dir = join(projects, folder);
    let newest = null;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
        const mtime = statSync(join(dir, entry.name)).mtimeMs;
        if (!newest || mtime > newest.mtime) newest = { name: entry.name, mtime };
      }
    } catch {
      continue;
    }
    if (newest) return { id: newest.name.slice(0, -".jsonl".length), via: "latest-transcript", transcript: join(dir, newest.name) };
  }
  return null;
}

function defaultMilestone(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return "sample-" + pad(now.getHours()) + pad(now.getMinutes());
}

function usageSession(client, session) {
  const id = session.split(/[\\/]/).at(-1).replace(/^rollout-.*?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/, "$1");
  return createHash("sha256").update(client + ":" + id).digest("hex");
}

function savedUsageSample(db, slug, mark, client, session) {
  const hash = usageSession(client, session);
  const metric = db.prepare("SELECT payload FROM usage WHERE project=? AND mark=? ORDER BY seq").all(slug, mark)
    .map(({ payload }) => JSON.parse(payload))
    .find((sample) => sample.session === hash && sample.source === "native-" + client);
  return metric && { mark, metric, delta: null, counterReset: false, unchanged: true };
}

function markUsage(db, slug, mark, value, live = false, once = false) {
  const counts = ["totalTokens", "inputTokens", "cacheReadTokens", "cacheCreationTokens", "outputTokens", "reasoningOutputTokens"];
  const model = (entry) => Object.fromEntries(counts.filter((field) => Number.isSafeInteger(entry[field]) && entry[field] >= 0).map((field) => [field, entry[field]]));
  const client = key(value.client ?? "codex", "client");
  const session = text(value.sessionId ?? value.session, "session", 240);
  const metric = { session: usageSession(client, session),
    client, source: live ? "native-" + client : "historical-import", ...model(value) };
  if (live && value.currentModel) metric.currentModel = text(value.currentModel, "model", 160);
  if (live && value.context) metric.context = value.context;
  if (live && value.quota) metric.quota = value.quota;
  if (typeof value.totalCost === "number" && Number.isFinite(value.totalCost) && value.totalCost >= 0) metric.estimatedUsd = value.totalCost;
  if (live && value.pricing) metric.pricing = value.pricing;
  if (!Number.isSafeInteger(metric.totalTokens)) fail("Expected totalTokens from local usage telemetry.");
  const models = Array.isArray(value.modelBreakdowns)
    ? value.modelBreakdowns.map((entry) => [entry.modelName, entry]) : Object.entries(value.models ?? {});
  metric.models = Object.fromEntries(models.map(([name, entry]) => [text(name, "model", 160), {
    ...model(entry), fallbackRate: entry.isFallback === true,
    ...(live && entry.tiers ? { tiers: entry.tiers, compactionTokens: entry.compactionTokens,
      estimatedUsd: entry.estimatedUsd } : {}),
  }]));
  const breakdown = Object.values(metric.models);
  for (const field of counts) {
    if (metric[field] === undefined && breakdown.length && breakdown.every((entry) => Number.isSafeInteger(entry[field]))) {
      metric[field] = breakdown.reduce((sum, entry) => sum + entry[field], 0);
    }
  }
  function store() {
    const saved = once && savedUsageSample(db, slug, mark, client, session);
    if (saved) return saved;
    const history = db.prepare("SELECT payload FROM usage WHERE project=? ORDER BY seq DESC").all(slug).map((row) => JSON.parse(row.payload));
    const previous = history.find((entry) => entry.session === metric.session && entry.source === metric.source);
    const lastMark = db.prepare("SELECT payload FROM usage WHERE project=? AND mark=? ORDER BY seq DESC LIMIT 1").get(slug, mark);
    const { measuredAt: _, ...lastReading } = lastMark ? JSON.parse(lastMark.payload) : {};
    const same = JSON.stringify(lastReading) === JSON.stringify(metric);
    metric.measuredAt = same ? _ : new Date().toISOString();
    if (!same) db.prepare("INSERT INTO usage(project, mark, payload) VALUES (?, ?, ?)").run(slug, mark, JSON.stringify(metric));
    const counterReset = !!previous && metric.totalTokens < previous.totalTokens;
    const delta = {};
    for (const field of [...counts, "estimatedUsd"]) {
      if (field === "estimatedUsd" && (previous?.pricing?.catalog !== metric.pricing?.catalog ||
          previous?.pricing?.method !== metric.pricing?.method)) continue;
      if (previous && Number.isFinite(previous[field]) && Number.isFinite(metric[field]) && metric[field] >= previous[field]) {
        delta[field] = metric[field] - previous[field];
      }
    }
    if (previous && !counterReset && metric.quota) delta.quota = quotaDelta(history, previous, metric, delta.totalTokens);
    if (!delta.quota) delete delta.quota;
    return { mark, metric, delta: previous && !counterReset ? delta : null, counterReset, unchanged: !!same };
  }
  try {
    return atomic(db, store);
  } catch (error) {
    if (!live || !isReadOnlyCatalog(error)) throw error;
    metric.measuredAt ??= new Date().toISOString();
    if (!queueUsage(dataHome(), slug, mark, metric, { once })) throw error;
    return { mark, metric, delta: null, counterReset: false, unchanged: false, queued: true, warning: QUEUED_USAGE };
  }
}

// ---- Autoclear: advisory session rotation. Local table only; never an external action. ----
const ROTATION_VERSION = 2;
const ROTATION_CLIENTS = ["claude", "codex", "antigravity"];
const ROTATION_REASONS = ["stage-closed", "context-threshold", "context-ceiling"];
const LEAN_BYTES = 12000;
const POLICY_DEFAULTS = { thresholdRatio: 0.6, hardRatio: 0.85, handoffMaxAgeMinutes: 30, requestTtlHours: 12, autoBind: false };
const FALLBACK_CEILING = 200000;

function hasRotationTable(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='autoclear'").get());
}

function rotationTable(db) {
  db.exec("CREATE TABLE IF NOT EXISTS autoclear (project TEXT NOT NULL, seq INTEGER PRIMARY KEY," +
    " kind TEXT NOT NULL, payload TEXT NOT NULL)");
}

function rows(db, slug, kind) {
  return db.prepare("SELECT seq, payload FROM autoclear WHERE project=? AND kind=? ORDER BY seq").all(slug, kind)
    .map(({ seq, payload }) => ({ seq, ...JSON.parse(payload) }));
}

function insertRow(db, slug, kind, payload) {
  const { lastInsertRowid } = db.prepare("INSERT INTO autoclear (project, kind, payload) VALUES (?, ?, ?)")
    .run(slug, kind, JSON.stringify(payload));
  return Number(lastInsertRowid);
}

function rotationClient(value) {
  if (!ROTATION_CLIENTS.includes(value)) fail("Invalid client. Use claude, codex or antigravity.");
  return value;
}

export function sessionHash(client, session) {
  if (typeof session !== "string" || !session || session.length > 300) return "";
  return createHash("sha256").update(client + ":" + session).digest("hex").slice(0, 24);
}

function ratioValue(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number >= 1) fail("Invalid ratio: " + name);
  return number;
}

function positive(value, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) fail("Invalid number: " + name);
  return number;
}

export function rotationPolicy(stored = {}) {
  const policy = { ...POLICY_DEFAULTS, ...stored };
  if (policy.hardRatio < policy.thresholdRatio) policy.hardRatio = policy.thresholdRatio;
  return policy;
}

// Fixed event format: same keys, same order, for rotate-requested and rotated.
export function rotationEvent(type, fields) {
  if (!["rotate-requested", "rotated"].includes(type)) fail("Invalid rotation event.");
  if (!ROTATION_REASONS.includes(fields.reason)) fail("Invalid rotation reason.");
  const context = fields.context ?? {};
  return {
    type, version: ROTATION_VERSION, project: fields.project, client: fields.client, session: fields.session,
    previousSession: fields.previousSession ?? null, role: fields.role ?? "main", worktree: fields.worktree ?? null, mission: fields.mission, stage: fields.stage,
    revision: fields.revision, reason: fields.reason,
    context: { inputTokens: context.inputTokens ?? null, ceilingTokens: context.ceilingTokens ?? null,
      ratio: context.ratio ?? null },
    gate: fields.gate ?? null, at: fields.at ?? new Date().toISOString(), advisory: true, externalAction: false,
  };
}

// Pure policy. stage = resumeStage(); closed = stage-closed signal for the current head.
// baseTokens: the context a rotated successor started with. Its base (system prompt, tools, lean resume) can already sit
// above the threshold; context then counts only after the successor grows by the policy's threshold-to-hard band
// (at least 10% of the ceiling), so a fresh successor never asks to rotate again on its first Stop.
export function rotationDecision({ policy, stage, client, closed, context, busy, newerInScope, checks = [], baseTokens,
  now = Date.now() }) {
  const rules = rotationPolicy(policy);
  const ceiling = rules.ceilingTokens ?? context?.windowTokens ?? FALLBACK_CEILING;
  const input = Number.isFinite(context?.inputTokens) ? context.inputTokens : null;
  const ratio = input === null ? null : Math.round((input / ceiling) * 1000) / 1000;
  const measured = { inputTokens: input, ceilingTokens: ceiling, ratio };
  const grace = ceiling * Math.max(rules.hardRatio - rules.thresholdRatio, 0.1);
  const grown = input === null || !Number.isFinite(baseTokens) || input - baseTokens >= grace;
  const reason = closed ? "stage-closed"
    : grown && ratio !== null && ratio >= rules.hardRatio ? "context-ceiling"
    : grown && ratio !== null && ratio >= rules.thresholdRatio ? "context-threshold" : null;
  const base = { mission: stage.mission, stage: stage.stage, revision: stage.revision ?? null, context: measured };
  if (!reason) {
    return { ...base, action: "none", reason: ratio === null ? "context-unavailable" : grown ? "below-threshold" : "successor-start" };
  }

  const problems = [...checks];
  if (stage.status !== "ready") problems.push("stage-" + stage.status);
  else {
    if (stage.origin !== client) problems.push("handoff-other-agent");
    if (now - Date.parse(stage.at) > rules.handoffMaxAgeMinutes * 60000) problems.push("handoff-stale");
    if (newerInScope) problems.push("records-after-handoff");
  }
  if (problems.length) return { ...base, action: "handoff", reason, problems };
  if (busy === true) return { ...base, action: "defer", reason, problems: ["operation-in-progress"] };
  return { ...base, action: "rotate", reason, ...(busy === undefined ? { activity: "unknown" } : {}) };
}

function stageAt(all, revisionId) {
  return all.find((event) => event.revision === revisionId)?.at;
}

function closedFor(db, slug, stage) {
  return Boolean(stage.revision) && rows(db, slug, "stage-closed")
    .some((row) => row.mission === stage.mission && row.stage === stage.stage && row.revision === stage.revision);
}

const BIND_PREFIX = "pathos-bind-";
const PROBE_FILE = "autoclear-probe.ndjson";

function allRows(db, kind) {
  return db.prepare("SELECT seq, project, payload FROM autoclear WHERE kind=? ORDER BY seq").all(kind)
    .map(({ seq, project, payload }) => ({ ...JSON.parse(payload), seq, project }));
}

function updateRow(db, row, changes) {
  const { seq, ...payload } = { ...row, ...changes };
  db.prepare("UPDATE autoclear SET payload=? WHERE seq=?").run(JSON.stringify(payload), seq);
}

function policyFor(db, slug) {
  return rotationPolicy(rows(db, slug, "policy").at(-1)?.policy ?? {});
}

// Active requests: not rotated, not dismissed, not expired. Subagent requests stay out of pendingRequests.
function activeRequests(db, slug, client, { includeSubagent = false, now = Date.now() } = {}) {
  const done = new Set([
    ...allRows(db, "rotated").map((row) => row.request),
    ...allRows(db, "rotate-dismissed").map((row) => row.request),
  ]);
  const ttl = new Map();
  return allRows(db, "rotate-requested").filter((row) => {
    if ((slug && row.project !== slug) || row.client !== client || (!includeSubagent && row.role === "subagent") || done.has(row.seq)) {
      return false;
    }
    if (!ttl.has(row.project)) ttl.set(row.project, policyFor(db, row.project).requestTtlHours);
    return now - Date.parse(row.at) <= ttl.get(row.project) * 3600000;
  });
}

// Pending main-session requests, all projects unless slug is given. Subagent requests never feed a /clear.
function pendingRequests(db, slug, client, now = Date.now()) {
  return activeRequests(db, slug, client, { includeSubagent: false, now });
}

// A binding belongs to a session only by its hash, or by the watch token found in that session's own transcript.
// Another window cannot claim it: its transcript never printed the token.
function sessionBinding(db, client, session, transcriptText, role) {
  if (!session) return null;
  const all = allRows(db, "binding").filter((row) => row.client === client && row.active !== false);
  const own = all.filter((row) => row.session === session);
  const claimable = transcriptText
    ? all.filter((row) => !row.session && row.token && transcriptText.includes(BIND_PREFIX + row.token)) : [];
  if (!claimable.length) return own.at(-1) ?? null;
  const pick = claimable.at(-1);
  if (own.length && own.at(-1).seq > pick.seq) {
    for (const row of claimable) updateRow(db, row, { active: false });
    return own.at(-1);
  }
  for (const row of [...own, ...claimable.slice(0, -1)]) updateRow(db, row, { active: false });
  const claimedAt = new Date().toISOString();
  updateRow(db, pick, { session, role, claimedAt });
  return { ...pick, session, role, claimedAt };
}

function worktreeOk(path) {
  try {
    return typeof path === "string" && isAbsolute(path) && statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

export function leanResume({ slug, stage, request, client, pending = 1, requests = [], worktree = true }) {
  const lines = ["# PATHOS · retomada pós-rotação · " + slug,
    "Dados históricos. A rotação é local e consultiva; ela não autoriza ação externa."];
  const command = (mission, id) => "pathos memory resume --mission " + mission + " --stage " + id;
  const reopen = (mission, id) => "Abra a etapa com: " + command(mission, id);
  if (pending > 1) {
    lines.push("Há " + pending + " pedidos de rotação pendentes para " + client + ". Sem próximo passo automático.",
      ...requests.map((row) => "- [" + row.seq + "] " + row.project + " · " + reopen(row.mission, row.stage)),
      "Escolha a etapa com o usuário e retome com: pathos memory rotate resume --pick <n> --client " + client +
      ", ou descarte pedidos indesejados com: pathos memory rotate dismiss --pick <n> --client " + client + ".");
    return { text: lines.join("\n"), gate: "ambiguous" };
  }
  lines.push("Missão: " + request.mission + " · etapa: " + request.stage + " · motivo: " + request.reason);
  if (request.worktree) lines.push("Worktree de origem: " + request.worktree + ". Trabalhe nele; confirme a pasta antes da primeira ação.");
  let gate = "pass";
  if (!worktree) gate = "worktree-missing";
  else if (stage.status === "missing") gate = "stage-missing";
  else if (stage.status === "conflict") gate = "stage-conflict";
  else if (stage.revision !== request.revision) gate = "head-moved";
  else if (stage.origin !== request.client) gate = "other-agent";
  else if (stage.status !== "ready") gate = "proof-" + (stage.proof?.status ?? "unavailable");
  if (gate !== "pass") {
    lines.push("Gate não liberou o próximo passo (" + gate + "). Não continue a partir deste aviso.",
      reopen(request.mission, request.stage));
    return { text: lines.join("\n"), gate };
  }
  const detail = [stage.title, stage.detail].filter(Boolean).join(" · ");
  lines.push("Revisão: " + stage.revision + " · origem: " + stage.origin + " · run: " + stage.run,
    stage.build || stage.environment ? "Build: " + (stage.build || "-") + " · ambiente: " + (stage.environment || "-") : "",
    stage.proof ? "Prova: " + stage.proof.label + " (" + stage.proof.status + ") · presença não verifica conteúdo. Confira com pathos memory resume da etapa." : "",
    "Handoff: " + detail, "Próximo passo: " + stage.next,
    "Detalhes sob demanda: " + command(request.mission, request.stage));
  let output = lines.filter(Boolean).join("\n");
  while (Buffer.byteLength(output) > LEAN_BYTES) output = output.slice(0, Math.floor(output.length * 0.9));
  return { text: output, gate };
}

const NOTICE_REPEATS = 3;

function evaluateBinding(db, bound, { client, session, rawSession, context, transcript, transcriptText, busy, role, quiet = false,
  notices = true }) {
  const slug = bound.project;
  const worktree = worktreeOk(bound.worktree);
  const cwd = worktree ? bound.worktree : process.cwd();
  const all = events(db, slug);
  const stage = resumeStage(heads(all), all, cwd, slug, bound.mission, bound.stage);
  const headAt = stage.revision ? stageAt(all, stage.revision) : undefined;
  const newerInScope = Boolean(headAt) && all.some((event) => event.scope === bound.mission &&
    event.revision !== stage.revision && event.at > headAt && !event.checkpoint);
  if (!context && transcript) {
    try { context = nativeUsage({ client, session: rawSession, transcript })?.context; } catch { context = undefined; }
  }
  const checks = [];
  if (!worktree) checks.push("worktree-missing");
  // The session must have written or read this head itself; a window never fixes another window's revision.
  if (transcriptText !== undefined && stage.revision && !transcriptText.includes(stage.revision)) checks.push("handoff-not-seen");
  const policy = policyFor(db, slug);
  // A closed head that already rotated once does not ask again: the successor resumed it and needs a new head first.
  const rotatedHead = Boolean(stage.revision) && rows(db, slug, "rotated").some((row) => row.mission === bound.mission &&
    row.stage === bound.stage && row.revision === stage.revision);
  // Same for context: a head that already rotated needs a newer handoff before it can rotate again.
  if (rotatedHead) checks.push("handoff-rotated");
  // A successor remembers the context of its first measured Stop; see rotationDecision.
  let baseTokens = bound.from ? bound.baseTokens : undefined;
  if (bound.from && !Number.isFinite(baseTokens) && Number.isFinite(context?.inputTokens) && bound.seq) {
    baseTokens = context.inputTokens;
    updateRow(db, bound, { baseTokens });
  }
  const decision = rotationDecision({ policy, stage: { ...stage, at: headAt }, client,
    closed: closedFor(db, slug, stage) && !rotatedHead, context, busy, newerInScope, checks, baseTokens });
  if (decision.action === "none" || decision.action === "defer") return decision;
  if (decision.action !== "rotate") {
    // The notice row is written when the hook decides, not when the client shows it, and Claude Code can drop a Stop
    // output. While the same problems persist, the next Stops repeat it, up to NOTICE_REPEATS; a Stop the hook itself
    // continued (stop_hook_active) neither shows it nor counts.
    const noticeKey = [session, decision.action, decision.revision, decision.reason, decision.problems.join(",")].join("|");
    const shown = rows(db, slug, "notice").filter((row) => row.key === noticeKey).length;
    const first = !quiet && shown < NOTICE_REPEATS;
    if (first) insertRow(db, slug, "notice", { key: noticeKey, at: new Date().toISOString() });
    return { ...decision, first };
  }
  const existing = activeRequests(db, slug, client, { includeSubagent: true }).find((row) =>
    row.session === session && row.revision === decision.revision && row.reason === decision.reason);
  // The "ready to rotate" notice can be lost too: the request is often born in a Stop the hook itself continued
  // (stop_hook_active), whose output stays quiet. Count only the Stops that really show it: the first one carries the
  // instructions (additionalContext, Codex block), up to NOTICE_REPEATS - 1 more repeat only the user line, never a block.
  // The CLI (notices: false) keeps "first" as "new request" and writes no notice.
  let first = !existing;
  let repeat = false;
  if (notices) {
    const noticeKey = [session, "rotate", decision.revision, decision.reason].join("|");
    const shown = rows(db, slug, "notice").filter((row) => row.key === noticeKey).length;
    const show = !quiet && shown < NOTICE_REPEATS;
    first = show && shown === 0;
    repeat = show && shown > 0;
    if (show) insertRow(db, slug, "notice", { key: noticeKey, at: new Date().toISOString() });
  }
  const event = existing ?? rotationEvent("rotate-requested", { project: slug, client, session, role: role ?? "main",
    worktree: bound.worktree, mission: decision.mission, stage: decision.stage, revision: decision.revision,
    reason: decision.reason, context: decision.context });
  if (!existing) {
    for (const prior of pendingRequests(db, slug, client).filter((row) =>
      row.session === session && row.mission === decision.mission && row.stage === decision.stage)) {
      insertRow(db, slug, "rotate-dismissed", { client, request: prior.seq, reason: "superseded-by-request", at: event.at });
    }
    insertRow(db, slug, "rotate-requested", event);
  }
  const { seq, ...shown } = event;
  return { ...decision, first, ...(repeat ? { repeat } : {}), event: shown };
}

// Delivers the lean resume to exactly one successor session. Idempotent per successor; never consumes on doubt.
function resumeFor(db, { client, successor, predecessor, pick, channel }) {
  const deliveries = allRows(db, "delivery").filter((row) => row.client === client && row.successor === successor);
  if (deliveries.length) {
    const last = deliveries.at(-1);
    if (channel === "prompt" && last.printed) return null;
    return { text: last.text, gate: last.gate, delivery: last.seq, repeat: true };
  }
  const pending = pendingRequests(db, null, client);
  const candidates = pick !== undefined ? pending.filter((row) => row.seq === pick)
    : predecessor ? pending.filter((row) => row.session === predecessor) : [];
  if (!candidates.length) return null;
  const stages = [...new Map(candidates.map((row) => [row.project + "\u0000" + row.mission + "\u0000" + row.stage, row])).values()];
  const request = candidates.at(-1);
  let lean;
  if (stages.length > 1) lean = leanResume({ slug: request.project, client, pending: stages.length, requests: stages });
  else {
    const worktree = worktreeOk(request.worktree);
    const all = events(db, request.project);
    const stage = resumeStage(heads(all), all, worktree ? request.worktree : process.cwd(), request.project,
      request.mission, request.stage);
    lean = leanResume({ slug: request.project, stage, request, client, worktree });
  }
  const at = new Date().toISOString();
  if (lean.gate === "pass") {
    for (const row of candidates) {
      insertRow(db, row.project, "rotated", { ...rotationEvent("rotated", { ...row, session: successor,
        previousSession: row.session, gate: lean.gate, at }), request: row.seq });
    }
    for (const row of allRows(db, "binding")) {
      if (row.client === client && row.active !== false && row.session === request.session) updateRow(db, row, { active: false });
    }
    insertRow(db, request.project, "binding", { client, session: successor, role: "main", mission: request.mission,
      stage: request.stage, worktree: request.worktree, from: request.session, at });
  }
  const delivery = insertRow(db, request.project, "delivery", { client, successor, predecessor: predecessor ?? null,
    requests: candidates.map((row) => row.seq), gate: lean.gate, channel, text: lean.text, printed: false, at });
  return { text: lean.text, gate: lean.gate, delivery };
}

// Claude: the first derived-from line names the direct predecessor of a /clear. Compaction entries come later.
export function clearPredecessor(transcriptPath, sessionId) {
  if (typeof transcriptPath !== "string" || !transcriptPath) return null;
  let head;
  try {
    const fd = openSync(transcriptPath, "r");
    try {
      const buffer = Buffer.alloc(65536);
      head = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  for (const line of head.split("\n")) {
    if (!line.includes('"derived-from"')) continue;
    try {
      const entry = JSON.parse(line);
      if (entry.type !== "derived-from" || (sessionId && entry.sessionId !== sessionId)) continue;
      // sessions carries the whole lineage, newest first: after repeated /clear it lists the direct predecessor and
      // then that session's own ancestors. The direct predecessor is the first clear entry.
      const direct = (entry.sessions ?? []).find((s) => s?.via === "clear" && typeof s.id === "string" && s.id !== sessionId);
      return direct ? direct.id : null;
    } catch {
      return null;
    }
  }
  return null;
}

function readTranscript(path) {
  try {
    const size = statSync(path, { throwIfNoEntry: false })?.size;
    return size && size < 256 * 1024 * 1024 ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

function probe(entry) {
  try {
    appendFileSync(join(dataHome(), PROBE_FILE), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    // The probe is diagnostic only.
  }
}

// Same lifetime as `pathos role set` (found.mjs re-exports it): a role not renewed within a day is expired.
export const ROLE_TTL_MS = 24 * 60 * 60 * 1000;

// Projects where this raw session holds a live delegator role. A role without a session never auto-binds:
// it would bind every main window of that client.
function delegatorProjects(db, client, rawSession, now = Date.now()) {
  if (!rawSession || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='roles'").get()) return [];
  return db.prepare("SELECT project, client, at FROM roles WHERE role='delegador' AND session=?").all(String(rawSession))
    .filter((row) => (!row.client || row.client === client) && now < Date.parse(row.at) + ROLE_TTL_MS)
    .map((row) => row.project);
}

// Where an unbound main session auto-binds: the project of its folder when that project opted in; otherwise the one
// project where this session is the live delegator (the owner's chat opened outside any project, such as C:\).
// The worktree is the project's registered root, never the outside folder.
function autoBindTarget(db, client, rawSession, cwd) {
  const own = project(db, cwd);
  if (own && policyFor(db, own).autoBind) return { slug: own, worktree: location(cwd).root };
  const roles = [...new Set(delegatorProjects(db, client, rawSession))];
  if (!roles.length) return {};
  if (roles.length > 1) return { reason: "ambiguous-role" };
  const [slug] = roles;
  if (!policyFor(db, slug).autoBind) return { reason: "role-auto-bind-off" };
  return { slug, worktree: projectWorkspace(db, slug, cwd) || location(cwd).root, via: "delegador" };
}

// Hook entry point, independent of the cwd: bindings and requests are found by session across all projects.
export function rotationHook(client, event, payload = {}) {
  rotationClient(client);
  const resuming = event === "SessionStart" || event === "UserPromptSubmit";
  // Cheap exit before touching the store: only a /clear successor of Claude can receive a lean resume.
  if (resuming && (client !== "claude" || (event === "SessionStart" && payload.source !== "clear"))) return null;
  const predecessorId = resuming ? clearPredecessor(payload.transcript_path, payload.session_id) : null;
  if (event === "UserPromptSubmit" && !predecessorId) return null;
  const db = open(false);
  if (!db) return null;
  try {
    rotationTable(db);
    const rawSession = payload.session_id ?? payload.conversationId;
    if (event === "Stop" || event === "SubagentStop") {
      const subagent = event === "SubagentStop";
      if (subagent && !payload.agent_id) return { action: "none", reason: "subagent-unidentified" };
      const raw = subagent ? "agent:" + payload.agent_id : rawSession;
      const session = sessionHash(client, raw);
      if (!session) return { action: "none", reason: "unbound" };
      const transcript = subagent ? payload.agent_transcript_path : payload.transcript_path ?? payload.transcriptPath;
      const transcriptText = transcript ? readTranscript(transcript) : undefined;
      return atomic(db, () => {
        let bound = sessionBinding(db, client, session, transcriptText, subagent ? "subagent" : "main");
        let unbound = "unbound";
        if (!bound && client === "claude" && !subagent && typeof payload.cwd === "string" && isAbsolute(payload.cwd)) {
          const auto = autoBindTarget(db, client, rawSession, payload.cwd);
          if (auto.slug) {
            const row = { client, session, role: "main", ...defaultSessionStage(auto.slug),
              worktree: auto.worktree, ...(auto.via ? { via: auto.via } : {}), at: new Date().toISOString() };
            insertRow(db, auto.slug, "binding", row);
            bound = { ...row, project: auto.slug };
          } else if (auto.reason) unbound = auto.reason;
        }
        if (!bound) return { action: "none", reason: unbound };
        return evaluateBinding(db, bound, { client, session, rawSession: subagent ? payload.agent_id : rawSession,
          transcript, transcriptText, busy: activityBusy(client, payload), role: subagent ? "subagent" : "main",
          quiet: payload.stop_hook_active === true });
      });
    }
    if (resuming) {
      // Only Claude has a proven successor link (derived-from). Other clients resume by explicit --pick.
      const channel = event === "SessionStart" ? "session-start" : "prompt";
      const successor = sessionHash(client, rawSession);
      if (!successor || !predecessorId) {
        if (channel === "session-start") probe({ client, event, source: payload.source, derivedFrom: false,
          transcript: Boolean(payload.transcript_path && existsSync(payload.transcript_path)) });
        return null;
      }
      const result = atomic(db, () => resumeFor(db, { client, successor, predecessor: sessionHash(client, predecessorId), channel }));
      if (result && !result.repeat) probe({ client, event, source: payload.source, derivedFrom: true, gate: result.gate });
      return result;
    }
    return null;
  } finally {
    db.close();
  }
}

// Clients without a proven successor link learn about pending rotations at start, but resume only by explicit --pick.
// Claude after /clear is skipped: its UserPromptSubmit delivers by derived-from.
export function rotationPendingNotice(client, payload = {}) {
  rotationClient(client);
  if (client === "claude" && payload.source === "clear") return "";
  const raw = payload.session_id ?? payload.conversationId;
  if (typeof raw !== "string" || !raw) return "";
  const db = open(false);
  if (!db) return "";
  try {
    rotationTable(db);
    const self = sessionHash(client, raw);
    if (payload.source === "compact" && self) {
      atomic(db, () => {
        const at = new Date().toISOString();
        for (const row of pendingRequests(db, null, client).filter((item) =>
          item.session === self && item.reason.startsWith("context-"))) {
          insertRow(db, row.project, "rotate-dismissed", { client, request: row.seq, reason: "compacted", at });
        }
      });
    }
    const pending = pendingRequests(db, null, client).filter((row) => row.session !== self);
    if (client !== "claude") probe({ client, event: "SessionStart", source: payload.source ?? null, pending: pending.length });
    if (!pending.length) return "";
    return ["PATHOS: " + (pending.length === 1 ? "há 1 pedido de rotação pendente" : "há " + pending.length +
      " pedidos de rotação pendentes") + " para " + client + ". Não retome sozinho: confirme com o usuário qual etapa continuar.",
    ...pending.map((row) => "- [" + row.seq + "] " + row.project + " · " + row.mission + " / " + row.stage + " · " + row.reason +
      " · retomar: pathos memory rotate resume --client " + client + " --session " + raw + " --pick " + row.seq +
      " · descartar: pathos memory rotate dismiss --client " + client + " --pick " + row.seq)].join("\n");
  } finally {
    db.close();
  }
}

export function markDelivered(delivery) {
  const db = open(false);
  if (!db) return;
  try {
    atomic(db, () => {
      const row = allRows(db, "delivery").find((item) => item.seq === delivery);
      if (row && !row.printed) updateRow(db, row, { printed: true, printedAt: new Date().toISOString() });
    });
  } finally {
    db.close();
  }
}

function rotate(db, slug, cwd, sub, args) {
  rotationTable(db);
  const stored = rows(db, slug, "policy").at(-1)?.policy ?? {};
  const policy = rotationPolicy(stored);
  if (sub === "policy") {
    const changes = {};
    if (args.threshold !== undefined) changes.thresholdRatio = ratioValue(args.threshold, "threshold");
    if (args.hard !== undefined) changes.hardRatio = ratioValue(args.hard, "hard");
    if (args.ceiling !== undefined) changes.ceilingTokens = positive(args.ceiling, "ceiling");
    const maxAge = args.maxAge ?? args["max-age"];
    if (maxAge !== undefined) changes.handoffMaxAgeMinutes = positive(maxAge, "max-age");
    if (args.ttl !== undefined) changes.requestTtlHours = positive(args.ttl, "ttl");
    if (args.autoBind !== undefined) {
      if (!["on", "off"].includes(args.autoBind)) fail("Invalid --auto-bind: expected on or off.");
      changes.autoBind = args.autoBind === "on";
    }
    if (!Object.keys(changes).length) return { project: slug, policy };
    const next = { ...stored, ...changes };
    insertRow(db, slug, "policy", { policy: next, at: new Date().toISOString() });
    return { project: slug, policy: rotationPolicy(next) };
  }
  if (sub === "status") return {
    project: slug, policy,
    bindings: rows(db, slug, "binding").filter((row) => row.active !== false)
      .map(({ client, mission, stage, session, role, via }) => ({ client, mission, stage, role: role ?? null, claimed: Boolean(session), via: via ?? null })),
    pending: ROTATION_CLIENTS.flatMap((client) => pendingRequests(db, slug, client)),
  };
  const client = rotationClient(args.client);
  const session = sessionHash(client, args.session);
  if (sub === "watch" || sub === "close") {
    const mission = text(args.mission, "mission", 110);
    const stage = key(args.stage, "stage");
    if (sub === "watch") {
      const at = new Date().toISOString();
      const worktree = location(cwd).root;
      if (session) {
        for (const row of allRows(db, "binding")) {
          if (row.client === client && row.session === session && row.active !== false) updateRow(db, row, { active: false });
        }
        insertRow(db, slug, "binding", { client, session, role: "main", mission, stage, worktree, at });
        return { project: slug, client, mission, stage, claimed: true };
      }
      // Unclaimed: only the session whose transcript shows this token can claim it at its own Stop.
      const token = randomUUID().replace(/-/g, "").slice(0, 16);
      insertRow(db, slug, "binding", { client, session: "", token, mission, stage, worktree, at });
      return { project: slug, client, mission, stage, claimed: false, bind: BIND_PREFIX + token };
    }
    const all = events(db, slug);
    const head = resumeStage(heads(all), all, cwd, slug, mission, stage);
    if (head.status === "missing" || head.status === "conflict") fail("Close requires one current checkpoint for this stage.");
    insertRow(db, slug, "stage-closed", { client, mission, stage, revision: head.revision, at: new Date().toISOString() });
    return { project: slug, mission, stage, revision: head.revision, closed: true };
  }
  fail("Unknown rotate command.");
}

export function detectClient(env = process.env) {
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return "claude";
  if (env.CODEX_THREAD_ID || env.CODEX_SANDBOX) return "codex";
  if (env.ANTIGRAVITY_AGENT || env.ANTIGRAVITY_CONVERSATION_ID) return "antigravity";
  return "cli";
}

function slugStem(raw, fallback) {
  const slug = raw
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || fallback;
}

function slugId(raw, fallback) {
  return slugStem(raw, fallback) + "-" + randomUUID().replace(/-/g, "").slice(0, 6);
}

const decisionId = (raw) => slugId(raw, "decision");
const ideaId = (raw) => slugId(raw, "idea");

function splitDecisionText(raw) {
  const body = text(raw, "text", 770);
  if (body.length <= 170) return { title: body, detail: "" };
  const minSplit = Math.max(0, body.length - 600);
  const cut = body.lastIndexOf(" ", 170);
  const splitAt = cut > 80 && cut >= minSplit ? cut : Math.max(170, minSplit);
  return { title: body.slice(0, splitAt).trim(), detail: body.slice(splitAt).trim() };
}

export function activeDecisions(db, slug) {
  const rowsWithOrder = db.prepare("SELECT rowid, payload FROM events WHERE project=? ORDER BY rowid").all(slug);
  const all = [];
  const rowidByRev = new Map();
  for (const row of rowsWithOrder) {
    const parsed = JSON.parse(row.payload);
    all.push(parsed);
    rowidByRev.set(parsed.revision, row.rowid);
  }
  const active = [];
  for (const group of heads(all)) {
    if (group.length !== 1) continue;
    const [event] = group;
    if (event.kind === "decision" && event.state === "approved") {
      active.push({ event, rowid: rowidByRev.get(event.revision) ?? 0 });
    }
  }
  return active;
}

function listDecisions(db, cwd, args) {
  if (args.user && args.project !== undefined) fail("Cannot combine --user with --project.");
  if (args.user && args.all) fail("Cannot combine --user with --all.");
  let projectSlug = null;
  let targets;
  if (args.user) {
    targets = [USER_SLUG];
  } else {
    projectSlug = resolveProject(db, cwd, args);
    if (!projectSlug) fail(notEnrolled(db, cwd));
    targets = args.all ? [projectSlug, USER_SLUG] : [projectSlug];
  }
  const collected = [];
  if (db) {
    for (const slug of targets) {
      for (const entry of activeDecisions(db, slug)) {
        collected.push({ ...entry, label: slug === USER_SLUG ? "user" : slug });
      }
    }
  }
  collected.sort((a, b) => b.event.at.localeCompare(a.event.at) || b.rowid - a.rowid);
  if (args.json) {
    return {
      scope: args.user ? "user" : args.all ? "all" : "project",
      ...(projectSlug ? { project: projectSlug } : {}),
      decisions: collected.map(({ event, label }) => ({
        id: event.id, project: label, scope: event.scope, title: event.title, detail: event.detail,
        origin: event.origin, state: event.state, at: event.at, revision: event.revision, parents: event.parents,
        ...(event.quote !== undefined ? { quote: event.quote } : {}),
        ...(event.check ? { check: event.check } : {}),
      })),
    };
  }
  return collected.map(({ event }) => {
    const header = "[" + event.id + "] " + event.title + " (" + event.at.slice(0, 10) + ", " + event.origin + ")";
    return event.check ? header + "\n  check: " + formatDecisionCheck(event.check) : header;
  }).join("\n");
}

export function loadProjectChecksContext(cwd, args = {}) {
  const db = open(false);
  try {
    const explicitProject = args.project !== undefined;
    const slug = explicitProject ? resolveProject(db, cwd, args) : project(db, cwd);
    if (!slug) fail(notEnrolled(db, cwd));
    const root = projectWorkspace(db, slug, cwd);
    if (!root) fail("Workspace directory not found for project: " + slug + ".");
    const decisions = activeDecisions(db, slug)
      .sort((a, b) => b.event.at.localeCompare(a.event.at) || b.rowid - a.rowid)
      .map(({ event }) => event);
    if (args.id !== undefined) {
      const targetId = key(args.id, "id");
      const found = decisions.find((event) => event.id === targetId);
      if (!found) {
        const otherProjects = enrolledProjects(db).filter((other) => other !== slug);
        const owner = otherProjects.find((other) => activeDecisions(db, other).some(({ event }) => event.id === targetId));
        if (owner) {
          fail("Decision '" + targetId + "' belongs to project '" + owner + "', not '" + slug + "'. Pass --project " + owner + " explicitly to run it.");
        }
        fail("Active decision not found in project '" + slug + "': " + targetId + ".");
      }
      return { project: slug, root, decisions: [found] };
    }
    return { project: slug, root, decisions };
  } finally {
    db?.close();
  }
}

function savePromise(db, slug, all, { id, title, detail, by, quote, origin, originAt, at }) {
  const normalizedTitle = text(title, "title", 600);
  const hash = createHash("sha256").update(promiseTextKey(normalizedTitle)).digest("hex").slice(0, 12);
  const candidate = normalize({
    id: id ?? "promise-" + hash, kind: "pending", state: "open", scope: PROMISE_SCOPE,
    title: normalizedTitle, detail, by, quote, origin,
    ...(originAt !== undefined ? { originAt } : {}),
    ...(at !== undefined ? { at } : {}),
  });
  const current = heads(all).find((group) => bucket(group[0]) === bucket(candidate));
  if (current?.length > 1) fail("Promise has conflicting revisions: " + candidate.id + ".");
  const [head] = current ?? [];
  if (head?.state === "open") {
    candidate.parents = head.parents;
    if (content(head) !== content(candidate)) fail("Promise is already open: " + candidate.id + ".");
  } else if (head) {
    candidate.parents = [head.revision];
  }
  return add(db, slug, candidate, all);
}

function promiseCommand(db, cwd, title, args) {
  if (args.done !== undefined && args.drop !== undefined) fail("Cannot combine --done with --drop.");
  const dropping = args.drop !== undefined;
  const closing = dropping || args.done !== undefined;
  const id = closing ? key(args.drop ?? args.done, dropping ? "drop" : "done") : args.id;
  if (closing && (title !== undefined || args.id !== undefined || args.by !== undefined || args.quote !== undefined)) {
    fail("Use --done or --drop with only an id, optional proof or reason, and --user when needed.");
  }
  if ((args.proof !== undefined && (!closing || dropping)) || (args.reason !== undefined && !dropping)) {
    fail("Use --proof with --done and --reason with --drop.");
  }
  if (args.user && args.project !== undefined) fail("Cannot combine --user with --project.");
  const slug = args.user ? USER_SLUG : resolveProject(db, cwd, args);
  if (!slug) fail(notEnrolled(db, cwd));
  if (!db) fail("No open promise found: " + id + ".");
  return atomic(db, () => {
    if (args.user && !closing) ensureUserProject(db);
    const all = events(db, slug);
    const origin = detectClient();
    if (!closing) return savePromise(db, slug, all, { id, title, by: args.by ?? "agent", quote: args.quote, origin });
    const matches = heads(all).filter((group) => isPromise(group[0]) && group[0].id === id &&
      group.some((event) => event.state === "open"));
    if (!matches.length) fail("No open promise found: " + id + ".");
    if (matches.length > 1 || matches[0].length > 1) fail("Promise has conflicting revisions: " + id + ".");
    const [head] = matches[0];
    const disposition = dropping ? "Descartado" : "Concluído";
    const note = text(dropping ? args.reason : args.proof, dropping ? "reason" : "proof", 600, true);
    return add(db, slug, normalize({
      ...head, origin, state: "closed", revision: undefined, at: undefined, parents: [head.revision],
      detail: note ? disposition + ": " + note : disposition,
    }), all);
  });
}

const TELL_USAGE = 'pathos tell <project> "<text>" [--from <agent>] [--to <client>] [--urgent] [--client <client>] | pathos tell list [--project <slug>|--all] [--history] [--client <client>] | pathos tell read <id> [--project <slug>] [--client <client>] | pathos tell done <id> [--note "<text>"] [--project <slug>] [--client <client>]';

function tellClient(value = process.env.PATHOS_TELL_CLIENT ?? detectClient()) {
  // Client labels are opaque (e.g. hermes or codex-delegator).
  return key(value, "tell client");
}

function tellCommand(db, cwd, arg, body, args) {
  const listing = arg === "list";
  const resolving = arg === "done";
  const marking = resolving || arg === "read";
  const scope = ["project", "client"];
  assertKnownFlags(args, listing ? [...scope, "all", "history"] : marking
    ? [...scope, ...(resolving ? ["note"] : [])] : ["from", "to", "urgent", "client"], TELL_USAGE);
  if (!arg || args._.length !== (listing ? 3 : 4)) fail("Usage: " + TELL_USAGE);
  const client = tellClient(args.client);
  if (listing) {
    if (args.all && args.project !== undefined) fail("Cannot combine --all with --project.");
    const slug = args.all ? null : resolveProject(db, cwd, args);
    if (!slug && !args.all) fail(notEnrolled(db, cwd));
    const now = Date.now();
    const items = db ? (args.all ? enrolledProjects(db) : [slug]).flatMap((target) =>
      tellRows(db, target).filter((row) => args.history || (row.state !== "resolvido" && tellRecipient(row, client)))
        .map((row) => ({ ...row, project: target, overdue: urgentOverdue(row, now) }))) : [];
    if (args.json) return items;
    return items.map((row) => `[${row.id}] ${row.project} ← ${row.from}${row.to ? " → " + row.to : ""}: ${row.text} [${row.state}${
      row.overdue ? " · urgente atrasado" : row.urgent ? " · urgente" : ""}]${row.note ? " · resposta: " + row.note : ""}`).join("\n");
  }
  if (marking) {
    const id = key(body, "tell id");
    const slug = resolveProject(db, cwd, args);
    if (!slug || !db) fail(notEnrolled(db, cwd));
    const note = args.note === undefined ? undefined : text(args.note, "note", 240);
    return atomic(db, () => {
      const row = tellRows(db, slug).find((item) => item.id === id);
      if (!row || row.state === "resolvido" || !tellRecipient(row, client)) fail("No open tell for this client: " + id + ".");
      const at = new Date().toISOString();
      const read = { readAt: row.readAt ?? at, readBy: row.readBy ?? client };
      if (resolving) {
        insertRow(db, slug, "tell-done", { id, at, by: client, note });
        return { id, project: slug, state: "resolvido", ...read, resolvedAt: at, resolvedBy: client, note };
      }
      if (row.state === "novo") insertRow(db, slug, "tell-read", { id, at, by: client });
      return { id, project: slug, state: "lido", ...read };
    });
  }
  if (!db) fail(notEnrolled(db, cwd));
  const slug = resolveProject(db, cwd, { project: arg });
  const message = text(body, "tell", TELL_MAX);
  const from = args.from !== undefined ? text(args.from, "from", 64) : client;
  const to = args.to === undefined ? undefined : tellClient(args.to);
  if (args.urgent !== undefined && typeof args.urgent !== "boolean") fail("--urgent is a boolean flag.");
  const urgent = args.urgent === true;
  return atomic(db, () => {
    rotationTable(db);
    db.exec("CREATE INDEX IF NOT EXISTS autoclear_project_kind ON autoclear(project, kind)");
    const at = new Date().toISOString();
    const seq = insertRow(db, slug, "tell", { from, senderClient: client, to, text: message, urgent, at });
    return { id: "tell-" + seq, project: slug, from, senderClient: client, to, urgent, at, state: "novo" };
  });
}

function listPromises(db, cwd, args) {
  if (args.user && args.all) fail("Cannot combine --user with --all.");
  if (args.user && args.project !== undefined) fail("Cannot combine --user with --project.");
  const slug = args.user ? null : resolveProject(db, cwd, args);
  if (!slug && !args.user && !args.all) fail(notEnrolled(db, cwd));
  const targets = [slug, args.user || args.all ? USER_SLUG : null].filter(Boolean);
  const items = promiseRows(db, targets);
  if (args.json) return items;
  return items.map(({ title, ageDays, project, id }) => "[" + id + "] " + title + " (há " + ageDays + " d · " + project + ")").join("\n");
}

function dismissRotationRequest(db, { pick, client, project = null, reason = null, at = new Date().toISOString() }) {
  const clients = client ? [rotationClient(client)] : ROTATION_CLIENTS;
  const request = clients.flatMap((c) => pendingRequests(db, null, c)).find((row) => row.seq === pick);
  if (!request) fail("No pending rotation request #" + pick + (client ? " for " + client : "") + ".");
  if (project && request.project !== project) {
    fail("Rotation request #" + pick + " belongs to project " + request.project + ", not " + project + ".");
  }
  insertRow(db, request.project, "rotate-dismissed", { client: request.client, request: pick, reason, at });
  return { dismissed: pick, project: request.project, mission: request.mission, stage: request.stage, client: request.client };
}

function rejectExtraPositional(command, args) {
  const positional = args._.slice(2);
  if (positional.length <= 1) return;
  const first = positional[0];
  const last = positional.at(-1);
  let textGuess;
  let idGuess;
  if (KEY.test(first) && !KEY.test(positional.slice(1).join(" "))) {
    idGuess = first;
    textGuess = positional.slice(1).join(" ");
  } else if (!KEY.test(first) && KEY.test(last)) {
    textGuess = positional.slice(0, -1).join(" ");
    idGuess = last;
  } else if (positional.length === 2 && KEY.test(first)) {
    idGuess = first;
    textGuess = positional[1];
  } else {
    textGuess = positional.join(" ");
    idGuess = args.id !== undefined && KEY.test(String(args.id)) ? String(args.id) : "<slug>";
  }
  if (SECRET.test(textGuess) || SECRET.test(String(idGuess))) {
    fail("Invalid or sensitive field: text");
  }
  fail("use pathos memory " + command + " " + JSON.stringify(textGuess) + " --id " + idGuess);
}

function parseDecisionArgs(arg, args) {
  rejectExtraPositional("decide", args);
  const supplied = [arg, args.text, args.title].filter((value) => value !== undefined);
  if (supplied.length > 1) {
    fail('Give the decision text once, as a positional argument, --text, or --title. Try: pathos memory decide "<texto>"');
  }
  if (args.user && args.project !== undefined) fail("Cannot combine --user with --project.");
  if (args.user && (args.check !== undefined || args.checkCwd !== undefined)) {
    fail("Cannot combine --user with --check or --check-cwd; decision checks are project-scoped.");
  }
  const closesRaw = args.closes === undefined ? [] : Array.isArray(args.closes) ? args.closes : [args.closes];
  const closes = closesRaw.map((item) => {
    if (typeof item !== "string" || !item.trim()) fail("Invalid --closes target.");
    return item.trim();
  });
  if (args.user && closes.some((item) => item.startsWith("rotate:"))) {
    fail("Cannot use --closes rotate:<seq> with --user.");
  }
  const { title, detail } = splitDecisionText(supplied[0]);
  const rawOrigin = args.origin ?? args.client;
  const origin = rawOrigin !== undefined ? key(rawOrigin, "origin") : detectClient();
  const explicitId = args.id !== undefined ? key(args.id, "id") : undefined;
  const supersedes = args.supersedes !== undefined ? key(args.supersedes, "supersedes") : undefined;
  if (explicitId && supersedes && explicitId !== supersedes) {
    const retry = { ...args, _: ["memory", "decide"] };
    fail("--supersedes updates the same decision id; omit --id or match --supersedes. Try: " +
      retryCommand(retry, ["id", "text", "title"], [commandArgument(supplied[0].trim(), "<texto>", true)]));
  }
  const scope = args.scope !== undefined ? text(args.scope, "scope", 110) : "project";
  const checkCmd = args.check !== undefined ? checkCommand(args.check) : undefined;
  const checkCwd = args.checkCwd !== undefined ? text(args.checkCwd, "check-cwd", 400) : undefined;
  if (checkCwd !== undefined && checkCmd === undefined && !supersedes) {
    fail("--check-cwd requires --check.");
  }
  return { closes, title, detail, origin, explicitId, supersedes, scope, checkCmd, checkCwd };
}

function decideCommand(db, cwd, parsed, args) {
  if (!db) {
    if (args.project !== undefined) fail("Unknown project: " + key(args.project, "project") + ".");
    fail(notEnrolled(db, cwd));
  }
  return atomic(db, () => {
    let targetSlug;
    if (args.user) {
      ensureUserProject(db);
      targetSlug = USER_SLUG;
    } else {
      targetSlug = resolveProject(db, cwd, args);
      if (!targetSlug) fail(notEnrolled(db, cwd));
    }
    const all = events(db, targetSlug);
    const currentHeads = heads(all);
    let id = parsed.explicitId;
    let eventScope = parsed.scope;
    let environment = "";
    let parents = [];
    let check;
    if (parsed.supersedes) {
      const matches = currentHeads.filter((group) => group[0].kind === "decision" && group[0].id === parsed.supersedes &&
        (args.scope === undefined || group[0].scope === parsed.scope));
      if (!matches.length) fail("Decision not found in target scope: " + parsed.supersedes + ".");
      if (matches.length > 1) fail("Decision exists in multiple scopes; specify --scope: " + parsed.supersedes + ".");
      const group = matches[0];
      if (group.length > 1) fail("Decision has conflicting revisions; run pathos memory resolve first: " + parsed.supersedes + ".");
      const oldHead = group[0];
      id = oldHead.id;
      eventScope = oldHead.scope;
      environment = oldHead.environment;
      parents = [oldHead.revision];
      if (parsed.checkCmd !== undefined) {
        check = parsed.checkCwd !== undefined ? { cmd: parsed.checkCmd, cwd: parsed.checkCwd } : { cmd: parsed.checkCmd };
      } else if (oldHead.check) {
        check = parsed.checkCwd !== undefined
          ? { cmd: oldHead.check.cmd, cwd: parsed.checkCwd }
          : { ...oldHead.check };
      } else if (parsed.checkCwd !== undefined) {
        fail("--check-cwd requires --check or a superseded decision with an existing check.");
      }
    } else {
      id = id ?? decisionId(parsed.title);
      if (parsed.checkCmd !== undefined) {
        check = parsed.checkCwd !== undefined ? { cmd: parsed.checkCmd, cwd: parsed.checkCwd } : { cmd: parsed.checkCmd };
      }
    }
    const candidate = normalize({
      id, kind: "decision", state: "approved", scope: eventScope, environment,
      origin: parsed.origin, title: parsed.title, detail: parsed.detail, parents,
      ...(check ? { check } : {}),
    });
    if (!parsed.supersedes) {
      const existingGroup = currentHeads.find((group) => bucket(group[0]) === bucket(candidate));
      if (existingGroup && !existingGroup.some((event) => content(event) === content(candidate))) {
        fail("Decision '" + id + "' already exists; pass --supersedes " + id + " to update it.");
      }
    }
    const closeTargets = [];
    if (parsed.closes.length) rotationTable(db);
    for (const target of [...new Set(parsed.closes)]) {
      if (target.startsWith("rotate:")) {
        closeTargets.push({ type: "rotate", seq: positive(target.slice("rotate:".length), "closes") });
      } else {
        const closeId = key(target, "closes");
        const matches = currentHeads.filter((group) => group[0].id === closeId &&
          ["pending", "next"].includes(group[0].kind) && group.some((event) => event.state === "open"));
        if (!matches.length) fail("No open pending or next record found for --closes: " + closeId + ".");
        if (matches.length > 1) fail("Multiple open pending or next records match --closes: " + closeId + ".");
        const group = matches[0];
        if (group.length > 1) fail("Record has conflicting revisions; resolve before closing: " + closeId + ".");
        const head = group[0];
        if (head.checkpoint) fail("Cannot close a stage checkpoint with --closes; use pathos memory rotate close instead: " + closeId + ".");
        closeTargets.push({ type: "event", head });
      }
    }
    const saved = add(db, targetSlug, candidate, all);
    const closed = [];
    for (const target of closeTargets) {
      if (target.type === "rotate") {
        closed.push({ type: "rotate", ...dismissRotationRequest(db, { pick: target.seq, project: targetSlug, reason: "decision:" + saved.id }) });
      } else {
        const { head } = target;
        const closedEvent = add(db, targetSlug, normalize({
          ...head, state: "closed", origin: parsed.origin, revision: undefined, at: undefined, parents: [head.revision],
        }), all);
        closed.push({ type: head.kind, id: closedEvent.id, revision: closedEvent.revision });
      }
    }
    return closed.length ? { ...saved, closed } : saved;
  });
}

const NORTE_SHOW_USAGE = "pathos memory norte [--project <slug>]";
const NORTE_SET_USAGE = 'pathos memory norte set "<frase literal>" [--project <slug>] [--vision <texto>] [--proven <texto>] [--non-claim <texto>]...';

function missingNorth(slug) {
  return 'projeto sem norte: peça a frase ao usuário · Try: pathos memory norte set "..." --project ' + slug;
}

function northWithOrigin(event) {
  return northText(event) + " (" + event.at.slice(0, 10) + ", " + event.origin + ")";
}

function norteCommand(db, cwd, action, args) {
  if (action !== undefined && action !== "set") fail(unknownSubcommand("memory norte", action, ["set"]));
  const slug = resolveProject(db, cwd, args);
  if (!slug) fail(notEnrolled(db, cwd));
  if (action === undefined) {
    assertKnownFlags(args, ["project"], NORTE_SHOW_USAGE);
    const { decisions } = listDecisions(db, cwd, { project: slug, all: true, json: true });
    const project = projectNorth(decisions.filter((event) => event.project === slug));
    const user = userNorth(decisions.filter((event) => event.project === "user"));
    return [
      "# PATHOS · Norte · " + slug,
      project ? northWithOrigin(project) : missingNorth(slug),
      "",
      "## Norte do usuário",
      user ? northWithOrigin(user) : "usuário sem norte",
    ].join("\n");
  }

  const quote = args._[3];
  if (args._.length !== 4 || typeof quote !== "string" || !quote.trim()) {
    fail("Give one literal sentence. Usage: " + NORTE_SET_USAGE);
  }
  const title = clipBytes(text(quote, "frase literal", 770), 170);
  const detail = [
    ...(args.vision !== undefined ? ["Visão · " + text(args.vision, "vision", 600)] : []),
    ...(args.proven !== undefined ? ["Comprovado · " + text(args.proven, "proven", 600)] : []),
    ...[args.nonClaim].flat().filter((claim) => claim !== undefined)
      .map((claim) => "Não afirmar · " + text(claim, "non-claim", 600)),
  ].join(" | ");
  return atomic(db, () => {
    const all = events(db, slug);
    const matches = heads(all).filter(([event]) => event.kind === "decision" && event.id === "norte");
    if (matches.length > 1 || matches[0]?.length > 1) {
      fail("Norte has multiple heads. Inspect pathos memory show norte --project " + slug +
        " and resolve them before setting the norte.");
    }
    const previous = matches[0]?.[0];
    if (previous?.state === "approved" && previous.quote === quote && previous.detail === detail) return previous;
    return add(db, slug, normalize({
      id: "norte", kind: "decision", state: "approved", origin: detectClient(), title, detail, quote,
      scope: previous?.scope ?? "project", environment: previous?.environment,
      parents: previous ? [previous.revision] : [],
      ...(previous?.check ? { check: previous.check } : {}),
    }), all);
  });
}

function parseIdeaArgs(arg, args) {
  rejectExtraPositional("idea", args);
  const fromDecision = args.fromDecision !== undefined ? key(args.fromDecision, "from-decision") : undefined;
  if (fromDecision && arg !== undefined) {
    fail("Cannot combine positional text with --from-decision.");
  }
  if (!fromDecision && arg === undefined) {
    fail("Missing idea text. Usage: " + MEMORY_FLAG_SPECS.memory.idea.usage);
  }
  const parsedText = fromDecision ? { title: "", detail: "" } : splitDecisionText(arg);
  const rawOrigin = args.origin ?? args.client;
  const origin = rawOrigin !== undefined ? key(rawOrigin, "origin") : detectClient();
  const explicitId = args.id !== undefined ? key(args.id, "id") : undefined;
  const scope = args.scope !== undefined ? text(args.scope, "scope", 110) : "project";
  return { ...parsedText, origin, explicitId, scope, fromDecision };
}

function ideaCommand(db, cwd, parsed, args) {
  if (!db) {
    if (args.project !== undefined) fail("Unknown project: " + key(args.project, "project") + ".");
    fail(notEnrolled(db, cwd));
  }
  return atomic(db, () => {
    const targetSlug = resolveProject(db, cwd, args);
    if (!targetSlug) fail(notEnrolled(db, cwd));
    const all = events(db, targetSlug);
    const currentHeads = heads(all);
    if (parsed.fromDecision) {
      const matches = currentHeads.filter((group) => group[0].kind === "decision" && group[0].id === parsed.fromDecision &&
        (args.scope === undefined || group[0].scope === parsed.scope));
      if (!matches.length) fail("Decision not found in target scope: " + parsed.fromDecision + ".");
      if (matches.length > 1) fail("Decision exists in multiple scopes; specify --scope: " + parsed.fromDecision + ".");
      const group = matches[0];
      if (group.length > 1) fail("Decision has conflicting revisions; run pathos memory resolve first: " + parsed.fromDecision + ".");
      const oldHead = group[0];
      if (oldHead.state === "superseded") fail("Decision is already superseded: " + parsed.fromDecision + ".");
      const id = parsed.explicitId ?? oldHead.id;
      const candidate = normalize({
        id, kind: "idea", state: "open", scope: oldHead.scope, environment: oldHead.environment,
        origin: parsed.origin, title: oldHead.title, detail: oldHead.detail, parents: [],
      });
      const existingIdea = currentHeads.find((item) => bucket(item[0]) === bucket(candidate));
      if (existingIdea && !existingIdea.some((event) => content(event) === content(candidate))) {
        fail("Idea '" + id + "' already exists.");
      }
      const saved = add(db, targetSlug, candidate, all);
      const superseded = add(db, targetSlug, normalize({
        ...oldHead, state: "superseded", origin: parsed.origin, revision: undefined, at: undefined, parents: [oldHead.revision],
      }), all);
      return { ...saved, fromDecision: { id: oldHead.id, revision: superseded.revision, state: superseded.state } };
    }
    const id = parsed.explicitId ?? ideaId(parsed.title);
    const candidate = normalize({
      id, kind: "idea", state: "open", scope: parsed.scope, environment: "",
      origin: parsed.origin, title: parsed.title, detail: parsed.detail, parents: [],
    });
    const existingGroup = currentHeads.find((group) => bucket(group[0]) === bucket(candidate));
    if (existingGroup && !existingGroup.some((event) => content(event) === content(candidate))) {
      fail("Idea '" + id + "' already exists.");
    }
    return add(db, targetSlug, candidate, all);
  });
}

function activeIdeas(db, slug) {
  const rowsWithOrder = db.prepare("SELECT rowid, payload FROM events WHERE project=? ORDER BY rowid").all(slug);
  const all = [];
  const rowidByRev = new Map();
  for (const row of rowsWithOrder) {
    const parsed = JSON.parse(row.payload);
    all.push(parsed);
    rowidByRev.set(parsed.revision, row.rowid);
  }
  const active = [];
  for (const group of heads(all)) {
    if (group.length !== 1) continue;
    const [event] = group;
    if (event.kind === "idea" && event.state === "open") {
      active.push({ event, rowid: rowidByRev.get(event.revision) ?? 0 });
    }
  }
  return active;
}

function listIdeas(db, cwd, args) {
  if (args.all && args.project !== undefined) fail("Cannot combine --all with --project.");
  let projectSlug = null;
  let targets;
  if (args.all) {
    targets = enrolledProjects(db);
  } else {
    projectSlug = resolveProject(db, cwd, args);
    if (!projectSlug) fail(notEnrolled(db, cwd));
    targets = [projectSlug];
  }
  const collected = [];
  if (db) {
    for (const slug of targets) {
      for (const entry of activeIdeas(db, slug)) {
        collected.push({ ...entry, project: slug });
      }
    }
  }
  collected.sort((a, b) => b.event.at.localeCompare(a.event.at) || b.rowid - a.rowid);
  const ideas = collected.map(({ event, project: proj }) => ({
    id: event.id, project: proj, scope: event.scope, title: event.title, detail: event.detail,
    origin: event.origin, state: event.state, at: event.at, revision: event.revision, parents: event.parents,
  }));
  if (args.json) {
    return {
      scope: args.all ? "all" : "project",
      ...(projectSlug ? { project: projectSlug } : {}),
      ideas,
    };
  }
  return ideas.map((entry) => {
    const meta = [entry.at.slice(0, 10), args.all ? entry.project : null, entry.origin].filter(Boolean).join(", ");
    return "[" + entry.id + "] " + entry.title + " (" + meta + ")";
  }).join("\n");
}

function sintoniaCommand(db, cwd, sub, args) {
  if (!["set", "show"].includes(sub)) fail("Usage: pathos memory sintonia set --file <card.md|-> [--source <path>] | show [--history] [--user | --project <slug>]");
  if (args.user && args.project !== undefined) fail("Cannot combine --user with --project.");
  let card = "";
  let origin = "";
  let source = "";
  if (sub === "set") {
    if (typeof args.file !== "string") fail("Specify the card with --file <path> or --file -.");
    card = cardText(readFileSync(args.file === "-" ? 0 : args.file, "utf8"));
    const rawOrigin = args.origin ?? args.client;
    origin = rawOrigin !== undefined ? key(rawOrigin, "origin") : detectClient();
    if (args.source !== undefined) source = resolve(cwd, text(args.source, "source", 900));
  }
  if (!db) {
    if (args.project !== undefined) fail("Unknown project: " + key(args.project, "project") + ".");
    if (args.user) return "No sintonia card yet.";
    fail(notEnrolled(db, cwd));
  }
  let slug;
  if (args.user) {
    slug = USER_SLUG;
  } else {
    slug = resolveProject(db, cwd, args);
    if (!slug) fail(notEnrolled(db, cwd));
  }
  const label = slug === USER_SLUG ? "usuário" : slug;
  if (sub === "show") {
    const history = events(db, slug).filter(isCard);
    if (!history.length) return "No sintonia card yet.";
    if (args.history === true) {
      return history.slice().reverse().map((event) => sintoniaSection(event, label) +
        "\n(revisão " + event.revision + ", " + event.origin + ")").join("\n\n---\n\n");
    }
    const current = sintoniaHead(db, slug);
    if (!current) fail("Sintonia card has conflicting revisions; run pathos memory resolve sintonia --keep <revision> --origin <client>.");
    return sintoniaSection(current, label);
  }
  return atomic(db, () => {
    if (slug === USER_SLUG) ensureUserProject(db);
    const all = events(db, slug);
    const current = heads(all).find((items) => isCard(items[0])) ?? [];
    return add(db, slug, normalize({
      id: SINTONIA_ID, kind: "reference", state: "unverified", origin,
      title: "Sintonia · " + label, detail: card, parents: current.map((event) => event.revision),
      evidence: source ? { label: basename(source), path: source } : {},
    }), all);
  });
}

function parseFichaVerdict(rawLine) {
  const raw = text(rawLine, "ficha.line", 600);
  if (/^(right|wrong)\s*:\s*$/i.test(raw)) fail("Ficha line cannot be empty after verdict prefix.");
  const prefix = raw.match(/^(right|wrong)\s*:\s*(.+)$/i);
  if (prefix) return { text: text(prefix[2], "ficha.line", 600), verdict: prefix[1].toLowerCase() };
  const mapVerdict = (word) => (["certo", "right"].includes(word.toLowerCase()) ? "right" : "wrong");
  const colonMarker = raw.match(/(?:^|[.·|;]\s*)(certo|errado|right|wrong)\s*:/i);
  if (colonMarker) return { text: raw, verdict: mapVerdict(colonMarker[1]) };
  const sepMarker = raw.match(/(?:·|\|)\s*(certo|errado|right|wrong)\s*(?:·|\||$)/i);
  if (sepMarker) return { text: raw, verdict: mapVerdict(sepMarker[1]) };
  const hasRight = /\b(?:certo|right)\b/i.test(raw);
  const hasWrong = /\b(?:errado|wrong)\b/i.test(raw);
  if (hasRight && !hasWrong) return { text: raw, verdict: "right" };
  if (hasWrong && !hasRight) return { text: raw, verdict: "wrong" };
  return { text: raw, verdict: "" };
}

function parseFichaMarkdown(rawContent, overrideTitle) {
  if (typeof rawContent !== "string") fail("Invalid ficha file.");
  const nonEmpty = rawContent.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n")
    .map((line) => line.trim()).filter(Boolean);
  if (!nonEmpty.length) fail("Ficha file is empty.");
  const startsWithBullet = /^[-*]\s+/.test(nonEmpty[0]);
  if (startsWithBullet && overrideTitle === undefined) {
    fail("Ficha file must start with a title line before '- ' entries.");
  }
  const title = text(overrideTitle !== undefined ? overrideTitle : nonEmpty[0].replace(/^#+\s*/, "").trim(), "title", 170);
  const bulletLines = startsWithBullet ? nonEmpty : nonEmpty.slice(1);
  if (!bulletLines.length) fail("Ficha requires at least 1 line.");
  const lines = bulletLines.map((line) => {
    const match = line.match(/^[-*]\s+(.+)$/);
    if (!match) fail("Invalid ficha line (expected '- <text>').");
    return parseFichaVerdict(match[1]);
  });
  return { title, lines };
}

function fichaCommand(db, cwd, sub, fileArg, args) {
  if (sub === "list") {
    if (args.all && args.project !== undefined) fail("Cannot combine --all with --project.");
    const limit = args.limit !== undefined ? positive(args.limit, "limit") : null;
    let projectSlug = null;
    let targets;
    if (args.all) {
      targets = enrolledProjects(db);
    } else {
      projectSlug = resolveProject(db, cwd, args);
      if (!projectSlug) fail(notEnrolled(db, cwd));
      targets = [projectSlug];
    }
    const collected = [];
    if (db) {
      for (const slug of targets) {
        const rowsWithOrder = db.prepare("SELECT rowid, payload FROM events WHERE project=? ORDER BY rowid").all(slug);
        const all = [];
        const rowidByRev = new Map();
        for (const row of rowsWithOrder) {
          const parsed = JSON.parse(row.payload);
          all.push(parsed);
          rowidByRev.set(parsed.revision, row.rowid);
        }
        for (const group of heads(all)) {
          if (group.length !== 1) continue;
          const [event] = group;
          if (!isFicha(event)) continue;
          collected.push({ event, project: slug, rowid: rowidByRev.get(event.revision) ?? 0 });
        }
      }
    }
    collected.sort((a, b) => b.event.at.localeCompare(a.event.at) || b.rowid - a.rowid);
    const limited = limit !== null ? collected.slice(0, limit) : collected;
    const fichas = limited.map(({ event, project: proj }) => ({
      id: event.id,
      project: proj,
      title: event.title,
      mission: event.ficha.mission || (event.scope !== "project" ? event.scope : ""),
      stage: event.ficha.stage || "",
      origin: event.origin,
      at: event.at,
      revision: event.revision,
      lines: event.ficha.lines.map(({ text: lineText, verdict }) => ({ text: lineText, verdict })),
    }));
    if (args.json) {
      return {
        schema: FICHA_SCHEMA,
        scope: args.all ? "all" : "project",
        ...(projectSlug ? { project: projectSlug } : {}),
        fichas,
      };
    }
    return fichas.map((entry) => {
      const meta = [entry.at.slice(0, 10), entry.project, entry.mission || null, entry.stage || null, entry.origin]
        .filter(Boolean).join(", ");
      const header = "[" + entry.id + "] " + entry.title + " (" + meta + ")";
      const body = entry.lines.map((line) => "  - " + (line.verdict ? "[" + line.verdict + "] " : "") + line.text);
      return [header, ...body].join("\n");
    }).join("\n");
  }
  if (!["add", "import"].includes(sub)) {
    fail("Usage: pathos memory ficha add [--project <slug>] [--mission <m>] [--stage <id>] --title <t> --line <text>... | --file <ficha.md> | list [--project <slug>|--all] [--limit N] [--json] | import <file.md> [--project <slug>]");
  }
  const sourceFile = sub === "import" ? (fileArg ?? args.file) : args.file;
  if (sub === "import" && (typeof sourceFile !== "string" || !sourceFile.trim())) {
    fail("Usage: pathos memory ficha import <file.md> [--project <slug>]");
  }
  if (sourceFile !== undefined && args.line !== undefined) {
    fail("Cannot combine --file with --line.");
  }
  let title;
  let lines;
  if (sourceFile !== undefined) {
    if (typeof sourceFile !== "string") fail("Specify the ficha file with --file <path> or --file -.");
    const raw = readFileSync(sourceFile === "-" ? 0 : resolve(cwd, sourceFile), "utf8");
    const overrideTitle = args.title !== undefined ? text(args.title, "title", 170) : undefined;
    ({ title, lines } = parseFichaMarkdown(raw, overrideTitle));
  } else {
    title = text(args.title, "title", 170);
    const rawLines = args.line === undefined ? [] : Array.isArray(args.line) ? args.line : [args.line];
    if (!rawLines.length) fail("Ficha requires at least 1 line (--line or --file).");
    lines = rawLines.map(parseFichaVerdict);
  }
  if (lines.length > FICHA_HARD_MAX) {
    fail("Ficha accepts at most " + FICHA_HARD_MAX + " lines (got " + lines.length + "; target is up to " + FICHA_SOFT_MAX + ").");
  }
  const mission = text(args.mission, "mission", 110, true);
  const stage = args.stage !== undefined ? key(args.stage, "stage") : "";
  const rawOrigin = args.origin ?? args.client;
  const origin = rawOrigin !== undefined ? key(rawOrigin, "origin") : detectClient();
  const explicitId = args.id !== undefined ? key(args.id, "id") : undefined;
  const slug = resolveProject(db, cwd, args);
  if (!slug) fail(notEnrolled(db, cwd));
  const scope = mission && SCOPE.test(mission) ? mission : "project";
  const id = explicitId ?? ("ficha-" + createHash("sha256").update(JSON.stringify([title, mission, stage, lines])).digest("hex").slice(0, 12));
  const warning = lines.length > FICHA_SOFT_MAX
    ? "Ficha has " + lines.length + " lines; target is up to " + FICHA_SOFT_MAX + " per mission."
    : undefined;
  return atomic(db, () => {
    const all = events(db, slug);
    const saved = add(db, slug, normalize({
      id, kind: "reference", state: "unverified", scope, origin, title, detail: "",
      ficha: { version: 1, mission, stage, lines },
    }), all);
    return warning ? { ...saved, warning } : saved;
  });
}

// Session-scoped rotate commands work from any folder: the session, not the cwd, names the project.
function rotateSession(db, sub, args, cwd) {
  if (sub === "status") {
    if (!db) {
      if (args.project !== undefined) fail("Unknown project: " + key(args.project, "project") + ".");
      return { project: null, projects: [], bindings: [], pending: [] };
    }
    if (!hasRotationTable(db)) {
      const slug = resolveProject(db, cwd, args);
      if (slug) return { project: slug, policy: rotationPolicy(), bindings: [], pending: [] };
      const slugs = enrolledProjects(db);
      return {
        project: null,
        projects: slugs.map((s) => ({ project: s, policy: rotationPolicy(), bindings: [], pending: [] })),
        bindings: [],
        pending: [],
      };
    }
    rotationTable(db);
    const slug = resolveProject(db, cwd, args);
    if (slug) {
      return {
        project: slug, policy: policyFor(db, slug),
        bindings: rows(db, slug, "binding").filter((row) => row.active !== false)
          .map(({ client, mission, stage, session, role, via }) => ({ client, mission, stage, role: role ?? null, claimed: Boolean(session), via: via ?? null })),
        pending: ROTATION_CLIENTS.flatMap((client) => pendingRequests(db, slug, client)),
      };
    }
    const slugs = enrolledProjects(db);
    return {
      project: null,
      projects: slugs.map((s) => ({
        project: s, policy: policyFor(db, s),
        bindings: rows(db, s, "binding").filter((row) => row.active !== false)
          .map(({ client, mission, stage, session, role, via }) => ({ client, mission, stage, role: role ?? null, claimed: Boolean(session), via: via ?? null })),
        pending: ROTATION_CLIENTS.flatMap((client) => pendingRequests(db, s, client)),
      })),
      bindings: allRows(db, "binding").filter((row) => row.active !== false)
        .map(({ project: proj, client, mission, stage, session, role, via }) => ({ project: proj, client, mission, stage, role: role ?? null, claimed: Boolean(session), via: via ?? null })),
      pending: ROTATION_CLIENTS.flatMap((client) => pendingRequests(db, null, client)),
    };
  }
  rotationTable(db);
  const client = rotationClient(args.client);
  const session = sessionHash(client, args.session);
  if (sub === "evaluate") return atomic(db, () => {
    const bound = sessionBinding(db, client, session, args.transcriptText, "main");
    if (!bound) return { action: "none", reason: "unbound" };
    return evaluateBinding(db, bound, { client, session, rawSession: args.session, context: args.context,
      transcript: args.transcript, busy: args.busy, notices: false });
  });
  if (sub === "resume") {
    if (!session) fail("Resume requires --session for the new session.");
    const pick = args.pick === undefined ? undefined : positive(args.pick, "pick");
    const predecessor = args.predecessor === undefined ? undefined : sessionHash(client, args.predecessor);
    if (pick === undefined && !predecessor) fail("Resume requires --pick <n> or --predecessor <session>.");
    return atomic(db, () => resumeFor(db, { client, successor: session, predecessor, pick, channel: "cli" }))?.text ?? "";
  }
  if (sub === "dismiss") {
    if (args.pick === undefined || typeof args.pick === "boolean") fail("Dismiss requires --pick <n>.");
    const pick = positive(args.pick, "pick");
    const reason = text(args.reason, "reason", 200, true) || null;
    return atomic(db, () => dismissRotationRequest(db, { pick, client, reason }));
  }
  fail("Unknown rotate command.");
}

export const MEMORY_FLAG_SPECS = {
  memory: {
    init: { allowed: ["attach"], usage: "pathos memory init <project> [--attach]" },
    decide: {
      allowed: ["user", "id", "supersedes", "closes", "project", "client", "origin", "scope", "check", "checkCwd", "text", "title"],
      usage: "pathos memory decide '<texto>' --id <slug> [--user] [--supersedes <id>] [--closes <rotate:seq|id>] [--check '<cmd>' [--check-cwd <dir>]] [--project <slug>] [--client <c>]",
    },
    decisions: {
      allowed: ["user", "all", "project", "json"],
      usage: "pathos memory decisions [--user | --all] [--project <slug>] [--json]",
    },
    norte: {
      allowed: ["project", "vision", "proven", "nonClaim"],
      usage: NORTE_SHOW_USAGE + "\n  " + NORTE_SET_USAGE,
    },
    checks: {
      allowed: ["project", "id", "timeout", "dryRun", "json"],
      usage: "pathos memory checks [--project <slug>] [--id <slug>] [--timeout <s>] [--dry-run] [--json]",
    },
    drift: {
      allowed: ["project", "all", "pin", "json"],
      usage: "pathos memory drift [--project <slug> | --all] [--pin] [--json]",
    },
    idea: {
      allowed: ["id", "project", "client", "origin", "scope", "fromDecision"],
      usage: 'pathos memory idea "<text>" [--id <slug>] [--project <slug>] | --from-decision <id> [--id <slug>] [--project <slug>]',
    },
    ideas: {
      allowed: ["project", "all", "json"],
      usage: "pathos memory ideas [--project <slug>|--all] [--json]",
    },
    promise: {
      allowed: ["id", "user", "by", "quote", "done", "drop", "proof", "reason", "project"],
      usage: 'pathos memory promise "<text>" [--id <id>] [--user | --project <slug>] [--by user|agent] [--quote "<literal quote>"] | --done <id> [--proof "<proof>"] [--user] | --drop <id> [--reason "<reason>"] [--user]',
    },
    tell: {
      allowed: ["from", "all", "project", "json", "client", "history", "to", "urgent", "note"],
      usage: TELL_USAGE,
    },
    promises: {
      allowed: ["user", "all", "json", "project"],
      usage: "pathos memory promises [--user | --all] [--project <slug>] [--json]\n" +
        "  pathos memory promises verify [--project <slug>|--all] [--repo <dir>] [--json] | --apply <id> | --reject <id> | --judge <id> [--send-reviewed <sha256> | --response <file.json>] | --score",
    },
    sintonia: {
      set: {
        allowed: ["file", "source", "user", "project", "client", "origin"],
        usage: "pathos memory sintonia set --file <card.md|-> [--source <path>] [--user | --project <slug>]",
      },
      show: {
        allowed: ["history", "user", "project"],
        usage: "pathos memory sintonia show [--history] [--user | --project <slug>]",
      },
    },
    ficha: {
      list: {
        allowed: ["project", "all", "limit", "json"],
        usage: "pathos memory ficha list [--project <slug>|--all] [--limit N] [--json]",
      },
      add: {
        allowed: ["project", "mission", "stage", "title", "line", "file", "id", "origin", "client"],
        usage: "pathos memory ficha add [--project <slug>] [--mission <m>] [--stage <id>] --title <t> --line <text>... | --file <ficha.md>",
      },
      import: {
        allowed: ["project", "mission", "stage", "title", "file", "id", "origin", "client"],
        usage: "pathos memory ficha import <file.md> [--project <slug>]",
      },
    },
    record: { allowed: ["file", "project"], usage: "pathos memory record --file <json|-> [--project <slug>]" },
    checkpoint: { allowed: ["file", "project"], usage: "pathos memory checkpoint --file <json|-> [--project <slug>]" },
    resume: {
      allowed: ["mission", "stage", "project", "excludeRevisions", "excludePromises"],
      usage: "pathos memory resume [--mission <text> [--stage <id>]] [--project <slug>]",
    },
    status: { allowed: ["project"], usage: "pathos memory status [--project <slug>]" },
    show: { allowed: ["project"], usage: "pathos memory show <id> [--project <slug>]" },
    resolve: { allowed: ["keep", "origin", "project"], usage: "pathos memory resolve <id> --keep <revision> --origin <client> [--project <slug>]" },
    export: { allowed: ["out", "reviewed", "project"], usage: "pathos memory export [--out <json> --reviewed] [--project <slug>]" },
    import: { allowed: ["file", "project"], usage: "pathos memory import --file <json> [--project <slug>]" },
    rotate: {
      policy: {
        allowed: ["threshold", "hard", "ceiling", "maxAge", "max-age", "ttl", "autoBind", "project"],
        usage: "pathos memory rotate policy [--threshold 0.6 --hard 0.85 --ceiling <tokens> --max-age <min> --ttl <h> --auto-bind on|off] [--project <slug>]",
      },
      status: { allowed: ["project"], usage: "pathos memory rotate status [--project <slug>]" },
      watch: {
        allowed: ["client", "mission", "stage", "session"],
        usage: "pathos memory rotate watch --client <c> --mission <text> --stage <id> [--session <id>]",
      },
      close: {
        allowed: ["client", "mission", "stage", "session"],
        usage: "pathos memory rotate close --client <c> --mission <text> --stage <id> [--session <id>]",
      },
      evaluate: {
        allowed: ["client", "session", "transcriptText", "context", "transcript", "busy", "automatic"],
        usage: "pathos memory rotate evaluate --client <c> [--session <id>]",
      },
      resume: {
        allowed: ["client", "session", "pick", "predecessor", "automatic"],
        usage: "pathos memory rotate resume --client <c> --session <new> (--pick <n> | --predecessor <old>)",
      },
      dismiss: {
        allowed: ["client", "pick", "reason", "session"],
        usage: "pathos memory rotate dismiss --client <c> --pick <n> [--reason <text>]",
      },
    },
  },
  usage: {
    sample: {
      allowed: ["client", "session", "transcript", "automatic", "project", "label", "milestone"],
      usage: "pathos usage sample [<milestone> | --label <milestone>] [--client codex|claude|antigravity] [--session <id>] [--project <slug>]",
    },
    mark: { allowed: ["file", "project", "label", "milestone"], usage: "pathos usage mark <milestone> --file <json|-> [--project <slug>]" },
    quota: { allowed: ["file"], usage: "pathos usage quota antigravity --file <json|->" },
    report: { allowed: ["project"], usage: "pathos usage report" },
  },
};

export const PROPOSE_USAGE = "pathos memory propose --file <excerpt.txt> [--response <proposals.json>] [--send-reviewed <sha256> --model <m> --input-usd-per-million <r> --output-usd-per-million <r> --max-usd <limit> [--max-output <tokens>]]";

// Usage for commands routed outside runMemory; help reads them with the flag specs.
const EXTRA_USAGE = {
  memory: {
    propose: PROPOSE_USAGE,
    assist: "pathos memory assist --file <notes.json> [--send-reviewed <sha256>]",
    headlight: "pathos memory headlight --transcript <path> --client claude|codex [--session <id>] [--dry-run] | sweep | repair | cost | budget",
  },
  usage: {
    dashboard: "pathos usage dashboard [--out <path>]",
    models: "pathos usage models [--client claude|codex|antigravity] [--task <word>] [--all] [--json]",
    rates: "pathos usage rates update [--dry-run] [--json] [--source <url|file>]",
    pace: "pathos usage pace [--client claude|codex|antigravity] [--json]",
  },
};

function commandArgument(value, placeholder = "<value>", quoted = false) {
  if (typeof value !== "string" || SECRET.test(value)) return '"' + placeholder + '"';
  if (!quoted && /^[a-zA-Z0-9_.:/-]+$/.test(value)) return value;
  // These characters are literal inside double quotes in PowerShell, cmd and sh.
  return '"' + (/^[\p{L}\p{N} .,:_?/()-]+$/u.test(value) ? value : placeholder) + '"';
}

function flagName(name) {
  return name.startsWith("-") ? name : "--" + name.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
}

function retryCommand(args, omit, trailingPositionals = []) {
  const flags = Object.entries(args).flatMap(([name, values]) =>
    !/^(?:[a-z][a-z0-9-]*|-[a-z])$/i.test(name) || omit.includes(name) ? [] : [values].flat().flatMap((value) =>
      value === true ? [flagName(name)] : [flagName(name), commandArgument(value)]));
  return ["pathos", ...args._.map((value) => commandArgument(value)), ...trailingPositionals, ...flags].join(" ");
}

export function assertProjectFlag(args, { cli = false } = {}) {
  if (args.project === undefined) return;
  const [group, command, sub] = args._;
  const spec = MEMORY_FLAG_SPECS[group]?.[command];
  const extra = EXTRA_USAGE[group]?.[command];
  const allowed = spec?.allowed ?? spec?.[sub]?.allowed;
  const reportCli = cli && group === "usage" && command === "report";
  const sintoniaDraft = group === "memory" && command === "sintonia" && sub === "draft";
  if (!reportCli && !sintoniaDraft && (allowed?.includes("project") || (!allowed && !extra))) return;
  const commands = Object.entries(MEMORY_FLAG_SPECS).flatMap(([section, specs]) =>
    Object.entries(specs).flatMap(([name, entry]) => {
      if (section === "usage" && name === "report" && cli) return [];
      if (entry.allowed) return entry.allowed.includes("project") ? [section + " " + name] : [];
      return Object.entries(entry).filter(([, action]) => action.allowed.includes("project"))
        .map(([action]) => [section, name, action].join(" "));
    }));
  const label = args._.slice(0, spec && !spec.allowed ? 3 : 2).join(" ");
  fail("--project is not supported for " + label + ". Commands that accept --project: " +
    commands.join(", ") + ". Try: " + retryCommand(args, ["project"]));
}

function validateSubcommand(group, command, arg) {
  const specs = MEMORY_FLAG_SPECS[group];
  if (!Object.hasOwn(specs, command) && !Object.hasOwn(EXTRA_USAGE[group], command)) {
    fail(unknownSubcommand(group, command, [...Object.keys(specs), ...Object.keys(EXTRA_USAGE[group])]));
  }
  if (group === "memory" && command === "rotate" && arg !== undefined && !Object.hasOwn(specs.rotate, arg)) {
    fail(unknownSubcommand("memory rotate", arg, Object.keys(specs.rotate), { list: "status", ls: "status" }));
  }
}

const HELP_EXAMPLES = {
  "memory init": "pathos memory init my-project --attach",
  "memory decide": 'pathos memory decide "Use SQLite for the catalog" --id catalog-store --project my-project',
  "memory decisions": "pathos memory decisions --all --project my-project",
  "memory norte": 'pathos memory norte set "Keep every approved handoff recoverable" --project my-project',
  "memory drift": "pathos memory drift --project my-project --json",
  "memory checks": "pathos memory checks --project my-project --dry-run",
  "memory idea": 'pathos memory idea "Add dark mode toggle later" --id dark-mode --project my-project',
  "memory ideas": "pathos memory ideas --project my-project",
  "memory promise": 'pathos memory promise "Write the release notes" --id release-notes --project my-project',
  "memory promises": "pathos memory promises --all --project my-project",
  "memory sintonia show": "pathos memory sintonia show --user",
  "memory ficha list": "pathos memory ficha list --project my-project",
  "memory record": "pathos memory record --file proof.json --project my-project",
  "memory checkpoint": "pathos memory checkpoint --file checkpoint.json --project my-project",
  "memory resume": "pathos memory resume --mission my-mission --stage stage-1 --project my-project",
  "memory status": "pathos memory status --project my-project",
  "memory show": "pathos memory show stage-1 --project my-project",
  "memory resolve": "pathos memory resolve stage-1 --keep <revision> --origin claude",
  "memory export": "pathos memory export --project my-project",
  "memory import": "pathos memory import --file bundle.json --project my-project",
  "memory rotate status": "pathos memory rotate status --project my-project",
  "memory rotate policy": "pathos memory rotate policy --threshold 0.6 --project my-project",
  "memory rotate watch": "pathos memory rotate watch --client claude --mission my-mission --stage stage-1",
  "memory rotate close": "pathos memory rotate close --client claude --mission my-mission --stage stage-1",
  "memory rotate evaluate": "pathos memory rotate evaluate --client claude --session <id>",
  "memory rotate resume": "pathos memory rotate resume --client claude --session <new> --pick 3",
  "memory rotate dismiss": "pathos memory rotate dismiss --client claude --pick 3 --reason done",
  "memory sintonia set": "pathos memory sintonia set --file card.md --user",
  "memory ficha add": 'pathos memory ficha add --project my-project --title "Setup" --line "Run npm ci"',
  "memory ficha import": "pathos memory ficha import ficha.md --project my-project",
  "memory tell": 'pathos tell mindblower "o cliente vigente e o 0.16, nao o 0.15"',
  "memory propose": "pathos memory propose --file excerpt.txt",
  "memory assist": "pathos memory assist --file notes.json",
  "memory headlight": "pathos memory headlight --transcript session.jsonl --client claude --dry-run",
  "usage sample": "pathos usage sample stage-1 --client claude",
  "usage mark": "pathos usage mark stage-1 --file usage.json",
  "usage quota": "pathos usage quota antigravity --file quota.json",
  "usage report": "pathos usage report",
  "usage dashboard": "pathos usage dashboard --out usage.html",
  "usage models": "pathos usage models --task code",
  "usage rates": "pathos usage rates update --dry-run",
};

// Help for one subcommand: its usage line plus one example. Null when the subcommand is unknown.
export function subcommandHelp(group, command, sub) {
  const spec = MEMORY_FLAG_SPECS[group]?.[command];
  const extra = EXTRA_USAGE[group]?.[command];
  if (!spec && !extra) return null;
  let usage;
  if (extra) usage = [extra];
  else if (Array.isArray(spec.allowed)) usage = [spec.usage];
  else if (spec[sub]) usage = [spec[sub].usage];
  else usage = Object.values(spec).map((item) => item.usage);
  const base = group + " " + command;
  const example = HELP_EXAMPLES[base + " " + sub] ?? HELP_EXAMPLES[base] ??
    (usage.length > 1 ? Object.entries(HELP_EXAMPLES).find(([name]) => name.startsWith(base + " "))?.[1] : undefined);
  return "Usage:\n  " + usage.join("\n  ") + (example ? "\n\nExample:\n  " + example : "");
}

export function assertKnownFlags(args, allowed, usage) {
  // --json is accepted everywhere: memory commands already print JSON, and agents pass it by habit.
  const allowedSet = new Set(["_", "help", "json", ...allowed]);
  const unknown = Object.keys(args).filter((name) => args[name] !== undefined && !allowedSet.has(name));
  if (!unknown.length) return;
  const formatted = unknown.map(flagName);
  fail("Unknown flag" + (formatted.length > 1 ? "s" : "") + ": " + formatted.join(", ") + ". Usage: " + usage);
}

function validateMemoryFlags(args) {
  const [group, command, sub] = args._;
  const spec = MEMORY_FLAG_SPECS[group]?.[command];
  if (!spec) return;
  if (Array.isArray(spec.allowed)) {
    assertKnownFlags(args, spec.allowed, spec.usage);
    return;
  }
  const subSpec = spec[sub];
  if (subSpec) assertKnownFlags(args, subSpec.allowed, subSpec.usage);
}

export function runMemory(args, cwd = process.cwd(), { recordInput, checkpointFromHead, sampleOnce, showIds } = {}) {
  const [, command, arg] = args._;
  if (command === "tell" && args.help) return subcommandHelp("memory", "tell");
  if (!command || args.help) return (
    "pathos memory init <project> [--attach] | record --file <json|-> | checkpoint --file <json|->\n" +
    "pathos memory decide \"<text>\" [--user] [--id <key>] [--supersedes <id>] [--closes <rotate:seq|id>] [--check \"<cmd>\" [--check-cwd <dir>]] [--project <slug>] [--client <c>]\n" +
    "pathos memory decisions [--user | --all] [--project <slug>] [--json]\n" +
    NORTE_SHOW_USAGE + "\n" + NORTE_SET_USAGE + "\n" +
    "pathos memory drift [--project <slug> | --all] [--pin] [--json]\n" +
    "pathos memory checks [--project <slug>] [--id <slug>] [--timeout <s>] [--dry-run] [--json]\n" +
    "pathos memory idea \"<text>\" [--id <slug>] [--project <slug>] | --from-decision <id> [--id <slug>] [--project <slug>]\n" +
    "pathos memory ideas [--project <slug>|--all] [--json]\n" +
    "pathos memory promise \"<text>\" [--id <id>] [--user] [--by user|agent] [--quote \"<literal quote>\"]\n" +
    "pathos memory promise --done <id> [--proof \"<proof>\"] [--user] | --drop <id> [--reason \"<reason>\"] [--user]\n" +
    "pathos memory promises [--user | --all] [--json]\n" +
    "pathos memory promises verify [--project <slug>|--all] [--json] | --apply <id> | --reject <id> | --judge <id> [--send-reviewed <sha256> | --response <file.json>] | --score\n" +
    "pathos memory sintonia set --file <card.md|-> [--source <path>] [--user | --project <slug>] | show [--history] [--user | --project <slug>] | draft [--user] [--since-card] [--card <md>] [--moments <json>]\n" +
    "pathos memory ficha add [--project <slug>] [--mission <m>] [--stage <id>] --title <t> --line <text>... | --file <ficha.md>\n" +
    "pathos memory ficha list [--project <slug>|--all] [--limit N] [--json] | import <file.md> [--project <slug>]\n" +
    "pathos memory headlight --transcript <path> --client claude|codex [--session <id>] [--dry-run] [--max-tokens N] [--card <md>] [--out <json>] | sweep [--dry-run] [--min-idle <min>] [--json] | repair [--dry-run] [--json] | cost [--since <date>] [--json] | budget [--set <USD> [--at <date>]] [--json]\n" +
    "pathos memory resume [--mission <text> [--stage <id>]] [--project <slug>] | status [--project <slug>] | show <id>\n" +
    "pathos memory rotate policy [--threshold 0.6 --hard 0.85 --ceiling <tokens> --max-age <min> --ttl <h> --auto-bind on|off] [--project <slug>] | status [--project <slug>]\n" +
    "pathos memory rotate watch|close --client <c> --mission <text> --stage <id> [--session <id>]\n" +
    "pathos memory rotate resume --client <c> --session <new> (--pick <n> | --predecessor <old>)\n" +
    "pathos memory rotate dismiss --client <c> --pick <n> [--reason <text>]\n" +
    "pathos memory resolve <id> --keep <revision> --origin <client> | export [--out <json> --reviewed] | import --file <json>\n" +
    "pathos usage sample [<milestone> | --label <m>] [--client codex|claude|antigravity] [--session <id>] [--project <slug>] | mark <milestone> --file <json|-> | quota antigravity --file <json|-> | report | dashboard | models | rates update"
  );
  validateSubcommand(args._[0], command, arg);
  assertProjectFlag(args);
  validateMemoryFlags(args);
  if (args._[0] === "usage" && command === "quota") {
    if (arg !== "antigravity") fail("Unsupported quota client. Usage: pathos usage quota antigravity --file <json|->");
    const quota = antigravityQuota(input(args.file));
    if (!quota) fail("No valid Antigravity quota buckets in input.");
    saveQuota("antigravity", quota);
    return quotaLine(quota);
  }
  const initSlug = args._[0] === "memory" && command === "init" ? key(arg, "project") : null;
  const parsedDecision = args._[0] === "memory" && command === "decide" ? parseDecisionArgs(arg, args) : null;
  const parsedIdea = args._[0] === "memory" && command === "idea" ? parseIdeaArgs(arg, args) : null;
  const db = open(args._[0] === "memory" && (command === "init" ||
    (Boolean(args.user) && (command === "decide" || (command === "sintonia" && arg === "set") ||
      (command === "promise" && args.done === undefined && args.drop === undefined)))));
  try {
    if (args._[0] === "memory" && command === "init") {
      const slug = initSlug;
      const { root, locator } = location(cwd);
      return atomic(db, () => {
        const current = project(db, cwd);
        const existing = db.prepare("SELECT slug FROM projects WHERE slug=?").get(slug);
        if (current === slug) return { project: slug, existing: true };
        if (!current && existing && args.attach === true) {
          db.prepare("INSERT INTO workspaces VALUES (?, ?)").run(locator, slug);
          clearProjectForCwdCache();
          return { project: slug, attached: true };
        }
        if (current || existing || args.attach) {
          fail("This project ID or workspace is already registered.");
        }
        db.prepare("INSERT INTO projects VALUES (?, ?)").run(slug, locator);
        clearProjectForCwdCache();
        const docs = ["PATHOS.md", "docs/PATHOS.md", "docs/internal/PATHOS.md"];
        const original = docs.map((name) => join(root, name)).find((path) => existsSync(path) && statSync(path).isFile());
        if (original) add(db, slug, normalize({
          id: "existing-pathos", kind: "reference", state: "unverified", origin: "pathos",
          title: "Handoff anterior", detail: "Consulte as decisões antigas e confirme o estado atual.",
          evidence: { label: "PATHOS.md existente", path: original },
        }), []);
        return { project: slug, existing: false };
      });
    }
    if (args._[0] === "memory" && command === "decide") return decideCommand(db, cwd, parsedDecision, args);
    if (args._[0] === "memory" && command === "decisions") return listDecisions(db, cwd, args);
    if (args._[0] === "memory" && command === "norte") return norteCommand(db, cwd, arg, args);
    if (args._[0] === "memory" && command === "idea") return ideaCommand(db, cwd, parsedIdea, args);
    if (args._[0] === "memory" && command === "ideas") return listIdeas(db, cwd, args);
    if (args._[0] === "memory" && command === "promise") return promiseCommand(db, cwd, arg, args);
    if (args._[0] === "memory" && command === "promises") return listPromises(db, cwd, args);
    if (args._[0] === "memory" && command === "tell") return tellCommand(db, cwd, arg, args._[3], args);
    if (args._[0] === "memory" && command === "sintonia") return sintoniaCommand(db, cwd, arg, args);
    if (args._[0] === "memory" && command === "ficha") return fichaCommand(db, cwd, arg, args._[3], args);
    if (args._[0] === "memory" && command === "rotate" && ["status", "evaluate", "resume", "dismiss"].includes(arg)) {
      if (arg !== "status" && !db) return args.automatic ? "" : fail(notEnrolled(db, cwd));
      return rotateSession(db, arg, args, cwd);
    }
    const projectScoped = args._[0] === "memory" && (["status", "resume"].includes(command) || (command === "rotate" && arg === "policy"));
    const slug = projectScoped || args.project !== undefined ? resolveProject(db, cwd, args) : project(db, cwd);
    if (!slug) {
      if (command === "status" && args._[0] === "memory") {
        return { enrolled: false, locator: location(cwd).locator, projects: enrolledProjects(db) };
      }
      return command === "resume" || (command === "rotate" && args.automatic) || (args._[0] === "usage" && command === "sample" && args.automatic) ? "" :
        fail(notEnrolled(db, cwd));
    }
    if (args._[0] === "usage") {
      // The milestone is positional; --label and --milestone are accepted synonyms.
      const named = [arg, args.label, args.milestone].filter((value) => value !== undefined && value !== true);
      if (new Set(named).size > 1) fail("Give the milestone once: positional, --label or --milestone.");
      if (command === "mark" && !named.length) fail("Missing milestone. Usage: pathos usage mark <milestone> --file <json|->");
      if (command === "sample") {
        const milestone = named[0] ?? defaultMilestone();
        // Without --client, a Claude Code shell samples Claude; everything else keeps the codex default.
        const detected = args.client === undefined && args.session === undefined && detectClient() === "claude";
        let sampleArgs = detected ? { ...args, client: "claude" } : args;
        let inferred;
        if ((sampleArgs.client ?? "codex") === "claude" && args.session === undefined) {
          inferred = inferClaudeSession(cwd);
          if (!inferred) fail("No Claude Code session found for this folder. Pass --session <id> (the transcript file name without .jsonl).");
          sampleArgs = { ...sampleArgs, session: inferred.id, ...(inferred.transcript && args.transcript === undefined ? { transcript: inferred.transcript } : {}) };
        }
        const mark = key(milestone, "milestone");
        const client = sampleArgs.client ?? "codex";
        const session = sampleArgs.session ?? (client === "codex" ? process.env.CODEX_THREAD_ID : undefined);
        const existing = sampleOnce && typeof session === "string" && savedUsageSample(db, slug, mark, client, session);
        const saved = existing || markUsage(db, slug, mark, nativeUsage(sampleArgs), true, sampleOnce);
        const notes = {
          ...(named.length ? {} : { milestoneDefaulted: true }),
          ...(detected ? { clientInferred: "claude" } : {}),
          ...(inferred ? { sessionInferred: { id: inferred.id, via: inferred.via } } : {}),
        };
        return Object.keys(notes).length && saved && typeof saved === "object" ? { ...saved, ...notes } : saved;
      }
      if (command === "mark") return markUsage(db, slug, key(named[0], "milestone"), input(args.file));
      if (command === "report") return db.prepare("SELECT mark,payload FROM usage WHERE project=? ORDER BY seq").all(slug)
        .map(({ mark, payload }) => ({ mark, ...JSON.parse(payload) }));
      fail("Unknown usage command.");
    }
    if (command === "record" || command === "checkpoint") {
      const value = recordInput === undefined ? input(args.file) : recordInput;
      if (command === "checkpoint" && (!value || typeof value !== "object" || Array.isArray(value))) {
        fail("Provide one checkpoint object.");
      }
      const batch = Array.isArray(value) ? value : [value];
      if (!batch.length || batch.length > 200) fail("Record 1 to 200 events per batch.");
      if (command === "record") validateRecordFields(batch);
      const records = batch.map((entry) => {
        const record = normalize(command === "checkpoint" ? {
          ...entry, kind: "next", state: "open",
          checkpoint: { version: 1, run: entry.run, next: entry.next, proof: entry.proof, ifUnavailable: entry.ifUnavailable },
        } : entry);
        if (record.evidence.path) {
          // Windows can supply an 8.3 working directory while the catalog uses its long name.
          // Expand only the working directory. Drift must still inspect links in the evidence path.
          const base = process.platform === "win32" && !isAbsolute(record.evidence.path)
            ? realpathSync.native(cwd) : cwd;
          record.evidence.path = resolve(base, record.evidence.path);
        }
        return record;
      });
      return atomic(db, () => {
        const all = events(db, slug);
        if (command === "checkpoint" && checkpointFromHead) {
          const [record] = records;
          const current = heads(all).find(([head]) => bucket(head) === bucket(record)) ?? [];
          if (current.length > 1) fail("Checkpoint has conflicting revisions. Try: pathos memory status --project " + slug);
          const [parent] = current;
          if (parent) {
            record.parents = parent.parents;
            if (content(record) === content(parent) &&
                JSON.stringify(record.checkpoint) === JSON.stringify(parent.checkpoint)) return parent;
            record.parents = [parent.revision];
          }
        }
        const saved = records.map((record) => add(db, slug, record, all));
        if (command === "checkpoint" && value.stageClosed === true) {
          // Completed-stage signal: ties closure to this exact head revision.
          rotationTable(db);
          insertRow(db, slug, "stage-closed", { client: saved[0].origin, mission: saved[0].scope, stage: saved[0].id,
            revision: saved[0].revision, at: saved[0].at });
          return { ...saved[0], stageClosed: true };
        }
        return Array.isArray(value) ? saved : saved[0];
      });
    }
    if (command === "resolve") return atomic(db, () => {
      const all = events(db, slug);
      const group = heads(all).find((items) => items.some((event) => event.id === arg && event.revision === args.keep));
      if (!group || group.length < 2) fail("Select a current revision of a conflicting record.");
      const selected = group.find((event) => event.revision === args.keep);
      return add(db, slug, normalize({
        ...selected, revision: undefined, at: undefined, origin: args.origin, parents: group.map((event) => event.revision),
      }), all);
    });
    if (command === "import") {
      const bundle = input(args.file);
      if (![VERSION, CHECKPOINT_BUNDLE_VERSION].includes(bundle?.version) || bundle.project !== slug ||
          !Array.isArray(bundle.events) || bundle.events.length > 10000) {
        fail("Bundle schema or project does not match.");
      }
      const incoming = bundle.events.map((event) => {
        if (!event?.revision || !event.at) fail("Bundle events require a revision and timestamp.");
        if (event.checkpoint !== undefined && bundle.version !== CHECKPOINT_BUNDLE_VERSION) {
          fail("A checkpoint requires a version 2 bundle.");
        }
        return normalize(event, true);
      });
      return atomic(db, () => {
        const all = events(db, slug);
        const initial = all.length;
        for (const event of incoming) add(db, slug, event, all, true);
        return { project: slug, added: all.length - initial };
      });
    }

    if (command === "rotate") return atomic(db, () => rotate(db, slug, cwd, arg, args));
    const all = events(db, slug);
    const groups = heads(all);
    if (command === "resume") {
      const resumeCwd = args.project !== undefined ? projectWorkspace(db, slug, cwd) : cwd;
      if (args.stage !== undefined) {
        const stage = resumeStage(groups, all, resumeCwd, slug, args.mission, args.stage);
        if (!stage.revision || !stage.proof) return stage;
        const checkpoint = all.find(item => item.revision === stage.revision);
        const evidence = checkpoint?.checkpoint?.proof
          ? all.find(item => item.revision === checkpoint.checkpoint.proof) : checkpoint;
        if (stage.proof?.status === "conflict" || stage.proof?.status === "superseded") {
          stage.proofCoverage = { status: stage.proof.status, guidance: "Confira a revisão atual da prova." };
        } else {
          const roots = evidenceRoots(db, slug);
          stage.proofCoverage = proofDrift({ event: evidence, bucket: evidence ? bucket(evidence) : "", roots,
            path: stage.proof.path, home: dataHome(), project: slug });
        }
        return stage;
      }
      const resumed = resume(groups, slug, resumeCwd, text(args.mission, "mission", 200, true), args.excludeRevisions, args.excludePromises);
      if (args.excludePromises) return resumed; // SessionStart adds its client-specific advisory separately.
      return [resumed, unreadTellNotice({ project: slug, client: tellClient() })].filter(Boolean).join("\n\n");
    }
    const shown = (event) => ({ ...event, evidence: { label: event.evidence.label, ...evidenceStatus(event, cwd) } });
    // In-process batch (panorama): showIds lists record ids and the answer maps each id to
    // what `memory show <id>` returns, reading the events once. The CLI never passes it.
    if (command === "show" && Array.isArray(showIds)) {
      const wanted = new Set(showIds);
      const byId = Object.fromEntries(showIds.map((id) => [id, []]));
      for (const event of all) if (wanted.has(event.id)) byId[event.id].push(shown(event));
      return byId;
    }
    if (command === "show") return all.filter((event) => event.id === arg).map(shown);
    // Read-only: the rotation table exists only after the first stage-closed or rotation write.
    const hasRotation = command === "status"
      && Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='autoclear'").get());
    if (command === "status") return {
      project: slug, records: groups.map((group) => ({
        id: group[0].id, scope: group[0].scope, environment: group[0].environment,
        ...(group[0].checkpoint ? { checkpoint: true } : {}),
        ...(hasRotation && group[0].checkpoint && group.length === 1
          && closedFor(db, slug, { mission: group[0].scope, stage: group[0].id, revision: group[0].revision }) ? { stageClosed: true } : {}),
        conflict: group.length > 1, revisions: group.map(({ revision, state, title }) => ({ revision, state, title })),
      })),
    };
    if (command === "export") {
      const version = all.some((event) => event.checkpoint) ? CHECKPOINT_BUNDLE_VERSION : VERSION;
      const bundle = { version, project: slug, events: all.map(portable) };
      if (args.out) {
        if (args.reviewed !== true || typeof args.out !== "string") fail("Review the export preview before using --out <path> --reviewed.");
        writeFileSync(args.out, JSON.stringify(bundle, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        return { project: slug, exported: bundle.events.length };
      }
      return bundle;
    }
    fail("Unknown memory command.");
  } finally {
    db?.close();
  }
}

// Per-client translation of a rotation decision for Stop/SubagentStop (inventory: autoclear/inventario-hooks.md).
export function rotationHookOutput(client, event, decision, payload = {}) {
  const idle = client === "antigravity" ? { decision: "stop" } : null;
  if (!decision || !["rotate", "handoff"].includes(decision.action)) return idle;
  const where = decision.mission + " / " + decision.stage;
  const percent = decision.context?.ratio == null ? "" : ", contexto " + Math.round(decision.context.ratio * 100) + "%";
  const subagent = event === "SubagentStop";
  const user = decision.action === "rotate"
    ? "PATHOS: a etapa " + where + " pode ser rotacionada (" + decision.reason + percent + "). Handoff gravado em " +
      decision.revision + ". Rode /clear ou abra uma nova conversa; a retomada enxuta entra no início."
    : "PATHOS: rotação pedida (" + decision.reason + percent + "), mas o handoff de " + where +
      " não está pronto (" + decision.problems.join(", ") + ").";
  const agent = subagent
    ? (decision.action === "rotate"
      ? "PATHOS: termine com o relatório final contendo a linha 'rotacionar " + decision.mission + " " + decision.stage +
        " " + decision.revision + "'. O agente pai reabre com pathos memory resume --mission " + decision.mission +
        " --stage " + decision.stage + "."
      : "PATHOS: antes de entregar, grave o checkpoint da etapa " + where + " (pathos memory checkpoint) e inclua no relatório 'rotacionar " +
        decision.mission + " " + decision.stage + "'.")
    : (decision.action === "rotate"
      ? "PATHOS: o handoff de " + where + " está gravado. Não comece trabalho novo; avise o usuário que a sessão pode ser limpa (/clear) e encerre."
      : "PATHOS: execute pathos session close --client " + client + " --session " +
        (/^[a-zA-Z0-9._:-]+$/.test(payload.session_id ?? "") ? payload.session_id : "<id>") +
        " --mission " + decision.mission + " --stage " + decision.stage +
        ' --next "<próxima ação>" e encerre o turno. Problemas: ' +
        decision.problems.join(", ") + ".");
  if (decision.repeat === true && decision.first === false) {
    // A repeated "ready to rotate" notice is for the user only: no block, no continuation, nothing for a subagent.
    if (payload.stop_hook_active === true || subagent) return client === "antigravity" ? idle : null;
    return ["claude", "codex"].includes(client) ? { systemMessage: user } : idle;
  }
  const nudge = decision.first !== false && payload.stop_hook_active !== true;
  if (client === "claude") {
    if (subagent) return nudge ? { decision: "block", reason: agent } : null;
    return nudge ? { systemMessage: user, hookSpecificOutput: { hookEventName: event, additionalContext: agent } }
      : null;
  }
  if (client === "codex") {
    return nudge ? { systemMessage: user, decision: "block", reason: agent } : null;
  }
  return nudge && payload.continuationActive !== true ? { decision: "continue", reason: user + "\n" + agent } : idle;
}

export function activityBusy(client, payload = {}) {
  if (client === "claude") return Array.isArray(payload.background_tasks) ? payload.background_tasks.length > 0 : undefined;
  if (client === "antigravity") {
    if (payload.continuationActive === true || payload.fullyIdle === false) return true;
    return payload.fullyIdle === true ? false : undefined;
  }
  return undefined;
}

export {
  open as openMemoryDb,
  atomic as atomicMemory,
  project as detectMemoryProject,
  detectClient as detectMemoryClient,
  key as validateMemoryKey,
  text as validateMemoryText,
  SECRET as MEMORY_SECRET_RE,
  ANSI as MEMORY_ANSI_RE,
};

export { dataHome as memoryDataHome };
