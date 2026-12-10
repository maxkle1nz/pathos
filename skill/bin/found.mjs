import { statSync } from "node:fs";
import { resolve } from "node:path";
import {
  assertKnownFlags,
  atomicMemory,
  detectMemoryClient,
  detectMemoryProject,
  openMemoryDb,
  ROLE_TTL_MS,
  validateMemoryKey,
  validateMemoryText,
} from "./memory.mjs";
import { addInboxItem, doneInboxItem, dropInboxItem } from "./inbox.mjs";

// Roles say who delegates in each project right now; findings are out-of-scope discoveries an
// agent hands back to the delegator. Both live in the local catalog (state.sqlite). A finding is
// always data: its text and file are stored and shown, never opened or executed.

export const ROLE_SCHEMA = "pathos-role-v1";
export const FOUND_SCHEMA = "pathos-found-v1";
export const ROLE_NAMES = ["delegador"];
export { ROLE_TTL_MS };
export const ROLE_CLIENTS = ["claude", "codex", "agy"];
export const FOUND_SEVERITIES = ["baixa", "media", "alta"];
export const FOUND_TRIAGE = { missao: "missao", issue: "issue", descartar: "descartado", resolvido: "resolvido" };
export const FOUND_MISSION_CAP = 5;
export const FOUND_NOTICE_LINES = 5;

const MAX_TEXT = 300;
const MAX_FILE = 400;
const MAX_FROM = 64;
const SESSION_RE = /^[A-Za-z0-9._-]{1,128}$/;
const SEVERITY_RANK = { alta: 0, media: 1, baixa: 2 };

export const ROLE_HELP = `Usage:
  pathos role set delegador [--project <slug>] [--session <id>] [--client claude|codex|agy] [--json]
  pathos role list [--project <slug>] [--all] [--json]
  pathos role clear [delegador] [--project <slug>] [--json]

Records who delegates in each project now. A role expires 24 h after its last renewal;
SessionStart of the same session (or client, when no session was given) renews it.`;

export const FOUND_HELP = `Usage:
  pathos found "<text>" --severity baixa|media|alta [--project <slug>] [--file <path[:line]>] [--mission <id>] [--from <agent>] [--json]
  pathos found list [--project <slug>] [--mission <id>] [--open] [--json]
  pathos found triage <id> missao|issue|descartar [--json]
  pathos found triage <id> resolvido --ref <commit|PR> [--json]

Records something found outside the mission and returns to it. Text and file are data only:
nothing is ever opened or executed. Up to ${FOUND_MISSION_CAP} findings per mission; the same open text is not repeated.
Severity alta also opens a review item in pathos inbox of the target project.

Example:
  pathos found "build breaks without VITE_BASE" --severity alta --project mindblower --file vite.config.ts:12`;

function requireString(value, flag, usage) {
  if (value === true || (typeof value === "string" && !value.trim())) {
    throw new Error(`Missing value for ${flag}. ${usage}`);
  }
  return value;
}

function slugFlag(value, flag) {
  try {
    return validateMemoryKey(String(value).trim(), flag.replace(/^--/, ""));
  } catch {
    throw new Error(`Invalid ${flag} "${value}". Use lowercase letters, digits, ., _, -.`);
  }
}

function ensureTables(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS roles (project TEXT NOT NULL, role TEXT NOT NULL, session TEXT NOT NULL DEFAULT ''," +
      " client TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY(project, role));" +
    "CREATE TABLE IF NOT EXISTS findings (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE," +
      " project TEXT NOT NULL, text TEXT NOT NULL, text_key TEXT NOT NULL, severity TEXT NOT NULL," +
      " file TEXT NOT NULL DEFAULT '', line INTEGER, file_exists INTEGER NOT NULL DEFAULT 0," +
      " mission TEXT NOT NULL DEFAULT '', from_agent TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open'," +
      " inbox_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);" +
    "CREATE INDEX IF NOT EXISTS idx_findings_project ON findings(project, status, seq);" +
    "CREATE INDEX IF NOT EXISTS idx_findings_mission ON findings(mission, seq);"
  );
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function currentProject(db, cwd) {
  try {
    return detectMemoryProject(db, cwd) || null;
  } catch {
    return null;
  }
}

function nowIso(now) {
  return new Date(now ?? Date.now()).toISOString();
}

// ---------- roles ----------

function roleRow(row, nowMs) {
  const renewedMs = Date.parse(row.at);
  const expiresMs = renewedMs + ROLE_TTL_MS;
  return {
    project: row.project,
    role: row.role,
    session: row.session || null,
    client: row.client || null,
    at: row.at,
    setAt: row.set_at,
    expiresAt: new Date(expiresMs).toISOString(),
    expired: !(nowMs < expiresMs),
  };
}

function normalizeClient(raw) {
  if (raw === undefined) {
    const detected = detectMemoryClient();
    return detected === "antigravity" ? "agy" : ROLE_CLIENTS.includes(detected) ? detected : "";
  }
  const value = String(raw).trim().toLowerCase();
  const client = value === "antigravity" ? "agy" : value;
  if (!ROLE_CLIENTS.includes(client)) throw new Error(`Invalid --client "${raw}". Use one of: ${ROLE_CLIENTS.join(", ")}.`);
  return client;
}

function sessionFromEnv(env = process.env) {
  const value = env.CLAUDE_SESSION_ID || env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || env.ANTIGRAVITY_CONVERSATION_ID || "";
  return SESSION_RE.test(value) ? value : "";
}

function assertRole(raw) {
  const role = raw === undefined ? "delegador" : String(raw).trim();
  if (!ROLE_NAMES.includes(role)) throw new Error(`Unknown role "${raw}". Use: ${ROLE_NAMES.join(", ")}.`);
  return role;
}

export function setRole(options = {}) {
  const role = assertRole(options.role);
  const cwd = resolve(options.cwd ?? process.cwd());
  const at = nowIso(options.now);
  const client = normalizeClient(options.client);
  let session = options.session === undefined ? sessionFromEnv(options.env) : String(options.session).trim();
  if (session && !SESSION_RE.test(session)) throw new Error(`Invalid --session "${options.session}".`);
  const db = openMemoryDb(true);
  try {
    const project = options.project !== undefined ? slugFlag(options.project, "--project") : currentProject(db, cwd);
    if (!project) throw new Error("This folder is not an enrolled PATHOS project. Pass --project <slug>.");
    const row = atomicMemory(db, () => {
      ensureTables(db);
      db.prepare(
        "INSERT INTO roles (project, role, session, client, at, set_at) VALUES (?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(project, role) DO UPDATE SET session=excluded.session, client=excluded.client, at=excluded.at, set_at=excluded.set_at"
      ).run(project, role, session, client, at, at);
      return db.prepare("SELECT * FROM roles WHERE project=? AND role=?").get(project, role);
    });
    return { schema: ROLE_SCHEMA, command: "set", role: roleRow(row, Date.parse(at)) };
  } finally {
    db.close();
  }
}

export function listRoles(options = {}) {
  const nowMs = options.now ?? Date.now();
  const project = options.project !== undefined ? slugFlag(options.project, "--project") : null;
  const db = openMemoryDb(false);
  if (!db) return { schema: ROLE_SCHEMA, command: "list", roles: [] };
  try {
    if (!hasTable(db, "roles")) return { schema: ROLE_SCHEMA, command: "list", roles: [] };
    const rows = project
      ? db.prepare("SELECT * FROM roles WHERE project=? ORDER BY project, role").all(project)
      : db.prepare("SELECT * FROM roles ORDER BY project, role").all();
    const roles = rows.map((row) => roleRow(row, nowMs)).filter((role) => options.all || !role.expired);
    return { schema: ROLE_SCHEMA, command: "list", roles };
  } finally {
    db.close();
  }
}

export function clearRole(options = {}) {
  const role = assertRole(options.role);
  const cwd = resolve(options.cwd ?? process.cwd());
  const db = openMemoryDb(false);
  if (!db) return { schema: ROLE_SCHEMA, command: "clear", cleared: 0 };
  try {
    const project = options.project !== undefined ? slugFlag(options.project, "--project") : currentProject(db, cwd);
    if (!project) throw new Error("This folder is not an enrolled PATHOS project. Pass --project <slug>.");
    if (!hasTable(db, "roles")) return { schema: ROLE_SCHEMA, command: "clear", project, cleared: 0 };
    const cleared = atomicMemory(db, () => db.prepare("DELETE FROM roles WHERE project=? AND role=?").run(project, role).changes);
    return { schema: ROLE_SCHEMA, command: "clear", project, role, cleared: Number(cleared) };
  } finally {
    db.close();
  }
}

// SessionStart: renews a live role held by this session (or by this client when the role has no
// session). An expired role is not revived; it has to be set again.
export function renewRoleForSession({ cwd, client, session, now } = {}) {
  if (!cwd) return null;
  const db = openMemoryDb(false);
  if (!db) return null;
  try {
    if (!hasTable(db, "roles")) return null;
    const project = currentProject(db, cwd);
    if (!project) return null;
    const nowMs = now ?? Date.now();
    const roleClient = client === "antigravity" ? "agy" : client;
    const renewed = [];
    atomicMemory(db, () => {
      for (const row of db.prepare("SELECT * FROM roles WHERE project=?").all(project)) {
        if (roleRow(row, nowMs).expired) continue;
        const mine = row.session ? Boolean(session) && row.session === session : Boolean(roleClient) && row.client === roleClient;
        if (!mine) continue;
        db.prepare("UPDATE roles SET at=? WHERE project=? AND role=?").run(nowIso(nowMs), project, row.role);
        renewed.push(row.role);
      }
    });
    return renewed.length ? { project, roles: renewed } : null;
  } finally {
    db.close();
  }
}

// ---------- findings ----------

function textKey(text) {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

// `path[:line]` is kept as text. A real file is stored resolved so the delegator can find it; a
// missing one stays as plain text. Neither is ever classified as something to open.
export function parseFoundFile(raw, cwd = process.cwd()) {
  if (raw === undefined || raw === "") return { file: "", line: null, fileExists: false };
  const value = validateMemoryText(String(raw), "file", MAX_FILE);
  const match = value.match(/^(.*?):(\d{1,7})$/);
  const path = match && match[1] ? match[1] : value;
  const line = match && match[1] ? Number(match[2]) : null;
  let stat = null;
  try {
    stat = statSync(resolve(cwd, path), { throwIfNoEntry: false });
  } catch {
    stat = null;
  }
  if (stat?.isFile()) return { file: resolve(cwd, path), line, fileExists: true };
  return { file: value, line: null, fileExists: false };
}

function findingRow(row) {
  return {
    id: row.id,
    project: row.project,
    text: row.text,
    severity: row.severity,
    file: row.file || null,
    line: row.line ?? null,
    fileExists: Boolean(row.file_exists),
    mission: row.mission || null,
    from: row.from_agent || null,
    status: row.status,
    ref: row.resolution_ref || null,
    inbox: row.inbox_id || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function fileLabel(finding) {
  if (!finding.file) return "";
  return finding.line ? `${finding.file}:${finding.line}` : finding.file;
}

export function addFinding(options = {}) {
  const usage = FOUND_HELP.split("\n")[1].trim();
  const cwd = resolve(options.cwd ?? process.cwd());
  const at = nowIso(options.now);
  if (options.text === undefined || options.text === true || !String(options.text).trim()) {
    throw new Error(`Missing finding text. Usage: ${usage}`);
  }
  const text = validateMemoryText(String(options.text), "text", MAX_TEXT);
  const severity = options.severity === undefined ? "" : String(options.severity).trim().toLowerCase();
  if (!FOUND_SEVERITIES.includes(severity)) {
    throw new Error(`Missing or invalid --severity. Use one of: ${FOUND_SEVERITIES.join(", ")}.`);
  }
  const envMission = (options.env ?? process.env).PATHOS_MISSION;
  const missionRaw = options.mission ?? (envMission ? envMission : undefined);
  const mission = missionRaw === undefined ? "" : slugFlag(missionRaw, "--mission");
  const from = options.from !== undefined ? validateMemoryText(String(options.from), "from", MAX_FROM) : detectMemoryClient();
  const { file, line, fileExists } = parseFoundFile(options.file, cwd);

  const db = openMemoryDb(true);
  let result;
  try {
    const project = options.project !== undefined ? slugFlag(options.project, "--project") : currentProject(db, cwd);
    if (!project) throw new Error("This folder is not an enrolled PATHOS project. Pass --project <slug>.");
    const key = textKey(text);
    result = atomicMemory(db, () => {
      ensureTables(db);
      const duplicate = db.prepare("SELECT * FROM findings WHERE project=? AND text_key=? AND status='open'").get(project, key);
      if (duplicate) return { duplicate: true, row: duplicate };
      if (mission) {
        const count = db.prepare("SELECT COUNT(*) AS n FROM findings WHERE mission=?").get(mission).n;
        if (count >= FOUND_MISSION_CAP) {
          throw new Error(`Mission '${mission}' already has ${FOUND_MISSION_CAP} findings (the cap). Note the rest in the mission report and return to the mission.`);
        }
      }
      const temp = `pending-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
      const insert = db.prepare(
        "INSERT INTO findings (id, project, text, text_key, severity, file, line, file_exists, mission, from_agent, status, inbox_id, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?)"
      ).run(temp, project, text, key, severity, file, line, fileExists ? 1 : 0, mission, from, at, at);
      const seq = Number(insert.lastInsertRowid);
      db.prepare("UPDATE findings SET id=? WHERE seq=?").run(`fnd-${seq}`, seq);
      return { duplicate: false, row: db.prepare("SELECT * FROM findings WHERE seq=?").get(seq) };
    });
  } finally {
    db.close();
  }

  const finding = findingRow(result.row);
  if (!result.duplicate && severity === "alta") {
    finding.inbox = linkHighToInbox(finding, { cwd, now: options.now });
  }
  return { schema: FOUND_SCHEMA, command: "add", duplicate: result.duplicate, finding };
}

// High findings also wait for the human in the inbox. The item carries no open target: the
// finding's file is part of the title text and can never be launched from the inbox.
function linkHighToInbox(finding, { cwd, now }) {
  const where = fileLabel(finding);
  let title = `[achado alta] ${finding.text}${where ? ` (${where})` : ""}`;
  if (title.length > 200) title = title.slice(0, 199) + "…";
  try {
    const item = addInboxItem({ title, project: finding.project, kind: "review", from: finding.from ?? "found", cwd, now });
    const id = item?.item?.id ?? "";
    if (id) {
      const db = openMemoryDb(true);
      try {
        db.prepare("UPDATE findings SET inbox_id=? WHERE id=?").run(id, finding.id);
      } finally {
        db.close();
      }
    }
    return id || null;
  } catch {
    return null;
  }
}

export function listFindings(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const mission = options.mission !== undefined ? slugFlag(options.mission, "--mission") : null;
  const db = openMemoryDb(false);
  if (!db) return { schema: FOUND_SCHEMA, command: "list", project: null, mission, total: 0, findings: [] };
  try {
    let project = options.project !== undefined ? slugFlag(options.project, "--project") : null;
    if (!project && !mission && !options.allProjects) project = currentProject(db, cwd);
    if (!hasTable(db, "findings")) return { schema: FOUND_SCHEMA, command: "list", project, mission, total: 0, findings: [] };
    const clauses = [];
    const params = [];
    if (project) { clauses.push("project=?"); params.push(project); }
    if (mission) { clauses.push("mission=?"); params.push(mission); }
    if (options.open) clauses.push("status='open'");
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const findings = db.prepare(`SELECT * FROM findings ${where} ORDER BY seq ASC`).all(...params).map(findingRow);
    return { schema: FOUND_SCHEMA, command: "list", project, mission, total: findings.length, findings };
  } finally {
    db.close();
  }
}

export function triageFinding(rawId, rawAction, options = {}) {
  const usage = FOUND_HELP.split("\n")[3].trim();
  if (rawId === undefined || rawId === true || !String(rawId).trim()) throw new Error(`Missing finding <id>. Usage: ${usage}`);
  const trimmed = String(rawId).trim();
  const id = /^\d+$/.test(trimmed) ? `fnd-${trimmed}` : trimmed;
  const status = FOUND_TRIAGE[String(rawAction ?? "").trim()];
  if (!status) throw new Error(`Missing or invalid triage. Usage: ${usage}`);
  const refUsage = "pathos found triage <id> resolvido --ref <commit|PR>";
  let ref = null;
  if (status === "resolvido") {
    if (typeof options.ref !== "string" || !options.ref.trim()) throw new Error(`Missing --ref. Usage: ${refUsage}`);
    ref = options.ref.trim();
    if (!/^(?:[a-fA-F0-9]{7,40}|#[1-9][0-9]*|https?:\/\/[^\s/?#]+\/[^\s?#]+\/pull\/[1-9][0-9]*\/?(?:[?#][^\s]*)?)$/.test(ref)) {
      throw new Error(`Invalid --ref. Use a commit SHA (7-40 hex), #PR number, or PR URL. Usage: ${refUsage}`);
    }
  } else if (options.ref !== undefined) {
    throw new Error(`--ref is only valid for resolvido. Usage: ${refUsage}`);
  }
  const at = nowIso(options.now);
  const db = openMemoryDb(false);
  if (!db || !hasTable(db, "findings")) {
    db?.close();
    throw new Error(`Finding not found: ${id}. Run 'pathos found list'.`);
  }
  let row;
  try {
    row = atomicMemory(db, () => {
      const current = db.prepare("SELECT * FROM findings WHERE id=?").get(id);
      if (!current) throw new Error(`Finding not found: ${id}. Run 'pathos found list'.`);
      // A finding already sent to a mission or an issue can still be fixed later; a discarded or resolved one cannot.
      const canResolve = status === "resolvido" && ["open", "missao", "issue"].includes(current.status);
      if (current.status !== "open" && !canResolve) {
        const hint = current.status === "missao" || current.status === "issue"
          ? ` Only resolvido (with --ref) can follow it: ${refUsage}`
          : "";
        throw new Error(`Finding ${id} was already triaged as ${current.status}.${hint}`);
      }
      if (ref && !db.prepare("PRAGMA table_info(findings)").all().some((column) => column.name === "resolution_ref")) {
        db.exec("ALTER TABLE findings ADD COLUMN resolution_ref TEXT NOT NULL DEFAULT ''");
      }
      if (ref) db.prepare("UPDATE findings SET status=?, updated_at=?, resolution_ref=? WHERE id=?").run(status, at, ref, id);
      else db.prepare("UPDATE findings SET status=?, updated_at=? WHERE id=?").run(status, at, id);
      return db.prepare("SELECT * FROM findings WHERE id=?").get(id);
    });
  } finally {
    db.close();
  }
  const finding = findingRow(row);
  if (finding.inbox) {
    try {
      const close = status === "descartado" ? dropInboxItem : doneInboxItem;
      close(finding.inbox, { note: `achado triado: ${status}` });
    } catch {
      // The inbox item may already be closed by hand.
    }
  }
  return { schema: FOUND_SCHEMA, command: "triage", finding };
}

function sortBySeverity(findings) {
  return [...findings].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.createdAt.localeCompare(a.createdAt));
}

// mission done: how many findings the mission produced, with the high ones spelled out.
export function missionFindings(mission) {
  const res = listFindings({ mission });
  return {
    count: res.total,
    high: res.findings.filter((finding) => finding.severity === "alta"),
    findings: res.findings,
  };
}

export function formatFinding(finding) {
  const where = fileLabel(finding);
  const file = where ? ` · ${finding.fileExists ? "arquivo" : "texto"}: ${where}` : "";
  const mission = finding.mission ? ` · missão ${finding.mission}` : "";
  const status = finding.status !== "open" ? ` · ${finding.status}${finding.ref ? ` (${finding.ref})` : ""}` : "";
  return `[${finding.id}] ${finding.severity} · ${finding.project} · ${finding.text}${file}${mission}${status}`;
}

export function formatMissionFindings(summary) {
  const lines = [`achados: ${summary.count}`];
  for (const finding of summary.high) lines.push(`  ${formatFinding(finding)}`);
  return lines.join("\n");
}

// Resume and SessionStart: the open findings of a project, highest severity first, at most 5 lines.
export function foundNotice(project) {
  if (!project) return "";
  const res = listFindings({ project, open: true });
  if (!res.total) return "";
  const sorted = sortBySeverity(res.findings);
  const shown = sorted.slice(0, FOUND_NOTICE_LINES - 1);
  const lines = [`# PATHOS · Achados abertos (${res.total})`];
  for (const finding of shown) {
    const line = `· ${finding.severity} [${finding.id}] ${finding.text}${fileLabel(finding) ? ` (${fileLabel(finding)})` : ""}`;
    lines.push(line.length > 160 ? line.slice(0, 159) + "…" : line);
  }
  if (res.total > shown.length) lines[lines.length - 1] += ` · +${res.total - shown.length}: pathos found list --open`;
  return lines.join("\n");
}

export function foundNoticeForCwd(cwd) {
  if (!cwd) return "";
  const db = openMemoryDb(false);
  if (!db) return "";
  let project;
  try {
    project = currentProject(db, cwd);
  } finally {
    db.close();
  }
  return project ? foundNotice(project) : "";
}

// ---------- CLI ----------

function formatRole(role) {
  const who = [role.client, role.session].filter(Boolean).join(" ") || "sem sessão";
  const state = role.expired ? "expirado" : `expira ${role.expiresAt}`;
  return `${role.project} · ${role.role} · ${who} · renovado ${role.at} · ${state}`;
}

export async function runRoleCli(args, subcommand, cwd = process.cwd(), out = console.log) {
  if (!subcommand || subcommand === "help" || args.help) {
    out(ROLE_HELP);
    return 0;
  }
  if (subcommand === "set") {
    assertKnownFlags(args, ["project", "session", "client", "json"], ROLE_HELP);
    for (const flag of ["project", "session", "client"]) if (args[flag] !== undefined) requireString(args[flag], `--${flag}`, ROLE_HELP);
    if (args._.length > 3) throw new Error(`Too many arguments.\n\n${ROLE_HELP}`);
    const res = setRole({ role: args._[2], project: args.project, session: args.session, client: args.client, cwd });
    out(args.json ? JSON.stringify(res, null, 2) : `papel gravado: ${formatRole(res.role)}`);
    return 0;
  }
  if (subcommand === "list") {
    assertKnownFlags(args, ["project", "all", "json"], ROLE_HELP);
    if (args.project !== undefined) requireString(args.project, "--project", ROLE_HELP);
    const res = listRoles({ project: args.project, all: Boolean(args.all) });
    out(args.json ? JSON.stringify(res, null, 2) : res.roles.length ? res.roles.map(formatRole).join("\n") : "Nenhum papel ativo.");
    return 0;
  }
  if (subcommand === "clear") {
    assertKnownFlags(args, ["project", "json"], ROLE_HELP);
    if (args.project !== undefined) requireString(args.project, "--project", ROLE_HELP);
    if (args._.length > 3) throw new Error(`Too many arguments.\n\n${ROLE_HELP}`);
    const res = clearRole({ role: args._[2], project: args.project, cwd });
    out(args.json ? JSON.stringify(res, null, 2) : res.cleared ? `papel removido: ${res.project} · ${res.role}` : "Nenhum papel para remover.");
    return 0;
  }
  throw new Error(`Unknown role subcommand "${subcommand}".\n\n${ROLE_HELP}`);
}

export async function runFoundCli(args, cwd = process.cwd(), out = console.log) {
  const first = args._[1];
  if (first === "help" || args.help || first === undefined) {
    out(FOUND_HELP);
    return first === undefined && !args.help ? 1 : 0;
  }
  if (first === "list" && args._.length === 2) {
    assertKnownFlags(args, ["project", "mission", "open", "json"], FOUND_HELP);
    if (args.project !== undefined) requireString(args.project, "--project", FOUND_HELP);
    if (args.mission !== undefined) requireString(args.mission, "--mission", FOUND_HELP);
    // `--open` takes no value; a stray word after it is a mistake, not a filter.
    if (args.open !== undefined && args.open !== true) throw new Error(`--open takes no value.\n\n${FOUND_HELP}`);
    const res = listFindings({ project: args.project, mission: args.mission, open: Boolean(args.open), cwd });
    out(args.json ? JSON.stringify(res, null, 2) : res.total ? res.findings.map(formatFinding).join("\n") : "Nenhum achado.");
    return 0;
  }
  if (first === "triage" && args._.length >= 3) {
    assertKnownFlags(args, ["json", "ref"], FOUND_HELP);
    if (args._.length > 4) throw new Error(`Too many arguments.\n\n${FOUND_HELP}`);
    const res = triageFinding(args._[2], args._[3], { ref: args.ref });
    out(args.json ? JSON.stringify(res, null, 2) : `triado: ${formatFinding(res.finding)}`);
    return 0;
  }
  assertKnownFlags(args, ["severity", "project", "file", "mission", "from", "json"], FOUND_HELP);
  for (const flag of ["severity", "project", "file", "mission", "from"]) {
    if (args[flag] !== undefined) requireString(args[flag], `--${flag}`, FOUND_HELP);
  }
  if (args._.length > 2) {
    throw new Error(`Pass the finding as one quoted text: pathos found "<text>" --severity ...\n\n${FOUND_HELP}`);
  }
  const res = addFinding({
    text: first, severity: args.severity, project: args.project, file: args.file,
    mission: args.mission, from: args.from, cwd,
  });
  if (args.json) {
    out(JSON.stringify(res, null, 2));
  } else if (res.duplicate) {
    out(`já registrado: ${formatFinding(res.finding)}`);
  } else {
    const inbox = res.finding.inbox ? `\n  inbox: ${res.finding.inbox} (review)` : "";
    out(`achado gravado: ${formatFinding(res.finding)}${inbox}\nVolte à missão.`);
  }
  return 0;
}
