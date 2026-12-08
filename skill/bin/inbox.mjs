import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  assertKnownFlags,
  atomicMemory,
  detectMemoryClient,
  detectMemoryProject,
  MEMORY_ANSI_RE,
  MEMORY_SECRET_RE,
  openMemoryDb,
  validateMemoryKey,
  validateMemoryText,
} from "./memory.mjs";

export const INBOX_SCHEMA = "pathos-inbox-v1";
export const INBOX_KINDS = ["test", "decide", "review"];
export const DEFAULT_INBOX_KIND = "review";
export const DEFAULT_INBOX_PROJECT = "geral";

const MAX_TITLE_LEN = 200;
const MAX_OPEN_LEN = 900;
const MAX_NOTE_LEN = 600;
const MAX_FROM_LEN = 64;

const EXECUTABLE_EXT_RE = /\.(?:exe|bat|cmd|com|ps1|psm1|sh|bash|zsh|vbs|wsf|msi|app|command)$/i;
const FILE_EXT_RE = /\.(?:md|markdown|txt|html|htm|json|jsonl|pdf|png|jpg|jpeg|gif|webp|svg|log|csv|tsv|yml|yaml|xml|toml|ini|cfg|conf|py|pyw|mjs|cjs|js|ts|tsx|jsx|css|scss|sql|rs|go|c|h|cpp|hpp)$/i;
const SHELL_META_RE = /[|&;<>`$\r\n]/;
const WIN_DRIVE_RE = /^[a-zA-Z]:[\\/]/;

export const INBOX_HELP = `Usage:
  pathos inbox [list] [--project <slug>] [--all] [--json]
  pathos inbox add --title <text> [--project <slug>] [--open <file|url|cmd>] [--kind test|decide|review] [--from <agent>] [--json]
  pathos inbox open <id> [--json]
  pathos inbox done <id> [--note <text>] [--json]
  pathos inbox drop <id> [--note <text>] [--json]

Commands:
  add   Add an item to the human review/decision/test queue
  list  List open items (oldest first); default when subcommand is omitted
  open  Open a file/URL with the OS opener, or print a command without running it
  done  Mark an item as done
  drop  Drop an item without doing it

Example:
  pathos inbox add --title "Review build" --project mindblower --kind test --open build.log`;

const SUBCOMMAND_HELP = {
  add: `Usage:
  pathos inbox add --title <text> [--project <slug>] [--open <file|url|cmd>] [--kind test|decide|review] [--from <agent>] [--json]

Add an item waiting on human decision, test, or review.

  --title <text>             Required short title (up to ${MAX_TITLE_LEN} chars, no secrets)
  --project <slug>           Project slug (defaults to enrolled project or "${DEFAULT_INBOX_PROJECT}")
  --open <file|url|cmd>      File path, http(s) URL, or command (commands are shown, never executed)
  --kind test|decide|review  Item category (default: ${DEFAULT_INBOX_KIND})
  --from <agent>             Originating agent/client (defaults to detected client)
  --json                     Machine-readable output (schema: "${INBOX_SCHEMA}")

Example:
  pathos inbox add --title "Check new build" --project mindblower --kind test --open build.log`,

  list: `Usage:
  pathos inbox [list] [--project <slug>] [--all] [--json]

List inbox items, oldest first, with age and project.

  --project <slug>  Filter by project slug
  --all             Include done and dropped items (default: open only)
  --json            Machine-readable output (schema: "${INBOX_SCHEMA}")

Example:
  pathos inbox list --project mindblower --json`,

  open: `Usage:
  pathos inbox open <id> [--json]

Open an item's target: files and URLs launch with the OS opener (start/open/xdg-open);
commands are printed only and never executed.

  <id>    Inbox item id (e.g. inb-1)
  --json  Machine-readable output (schema: "${INBOX_SCHEMA}")

Example:
  pathos inbox open inb-1`,

  done: `Usage:
  pathos inbox done <id> [--note <text>] [--json]

Mark an open inbox item as done.

  <id>           Inbox item id (e.g. inb-1)
  --note <text>  Optional closing note
  --json         Machine-readable output (schema: "${INBOX_SCHEMA}")

Example:
  pathos inbox done inb-1 --note "Verified locally"`,

  drop: `Usage:
  pathos inbox drop <id> [--note <text>] [--json]

Close an open inbox item as dropped.

  <id>           Inbox item id (e.g. inb-1)
  --note <text>  Optional reason for dropping
  --json         Machine-readable output (schema: "${INBOX_SCHEMA}")

Example:
  pathos inbox drop inb-1 --note "Superseded by newer PR"`,
};

export function inboxHelp(subcommand) {
  if (subcommand && SUBCOMMAND_HELP[subcommand]) {
    return SUBCOMMAND_HELP[subcommand];
  }
  return INBOX_HELP;
}

function hasInboxTable(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inbox'").get());
}

function ensureInboxTable(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS inbox (" +
      "seq INTEGER PRIMARY KEY AUTOINCREMENT," +
      "id TEXT NOT NULL UNIQUE," +
      "project TEXT NOT NULL," +
      "title TEXT NOT NULL," +
      "kind TEXT NOT NULL," +
      "target TEXT NOT NULL DEFAULT ''," +
      "target_kind TEXT NOT NULL DEFAULT ''," +
      "from_agent TEXT NOT NULL DEFAULT ''," +
      "status TEXT NOT NULL DEFAULT 'open'," +
      "note TEXT NOT NULL DEFAULT ''," +
      "created_at TEXT NOT NULL," +
      "updated_at TEXT NOT NULL," +
      "closed_at TEXT" +
    ");" +
    "CREATE INDEX IF NOT EXISTS idx_inbox_status_seq ON inbox(status, seq);" +
    "CREATE INDEX IF NOT EXISTS idx_inbox_project_status ON inbox(project, status, seq);"
  );
}

function requireFlagString(value, flagName, usage) {
  if (value === true) {
    throw new Error(`Missing value for ${flagName}. Usage: ${usage}`);
  }
  return value;
}

function validateInboxId(rawId, command) {
  const usage = SUBCOMMAND_HELP[command].split("\n")[1].trim();
  if (rawId === undefined || rawId === true || String(rawId).trim() === "") {
    throw new Error(`Missing inbox <id>. Usage: ${usage}`);
  }
  const trimmed = String(rawId).trim();
  // The list shows [inb-N]; accept the bare number too.
  const str = /^\d+$/.test(trimmed) ? `inb-${trimmed}` : trimmed;
  try {
    return validateMemoryKey(str, "id");
  } catch {
    throw new Error(`Invalid inbox id "${str}". Use an id from 'pathos inbox list' (e.g. inb-1).`);
  }
}

export function classifyOpenTarget(rawTarget, cwd = process.cwd()) {
  if (rawTarget === undefined || rawTarget === "") {
    return { open: "", openKind: "" };
  }
  const clean = validateMemoryText(rawTarget, "open", MAX_OPEN_LEN);
  if (/^https?:\/\/\S+$/i.test(clean) && !/[`\r\n]/.test(clean)) {
    try {
      const parsed = new URL(clean);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return { open: clean, openKind: "url" };
      }
    } catch {
      // Fall through to path/command classification.
    }
  }
  if (SHELL_META_RE.test(clean)) {
    return { open: clean, openKind: "command" };
  }
  if (EXECUTABLE_EXT_RE.test(clean)) {
    return { open: clean, openKind: "command" };
  }

  const resolved = resolve(cwd, clean);
  const stat = statSync(resolved, { throwIfNoEntry: false });
  if (stat && (stat.isFile() || stat.isDirectory()) && !EXECUTABLE_EXT_RE.test(resolved)) {
    return { open: resolved, openKind: "file" };
  }

  const hasSpace = /\s/.test(clean);
  if (hasSpace) {
    if (WIN_DRIVE_RE.test(clean) && FILE_EXT_RE.test(clean) && !/\s(?:--|-|\/)/.test(clean)) {
      return { open: clean, openKind: "file" };
    }
    return { open: clean, openKind: "command" };
  }

  const looksLikePath =
    clean.startsWith("./") ||
    clean.startsWith(".\\") ||
    clean.startsWith("../") ||
    clean.startsWith("..\\") ||
    clean.startsWith("/") ||
    WIN_DRIVE_RE.test(clean) ||
    clean.includes("/") ||
    clean.includes("\\") ||
    FILE_EXT_RE.test(clean);

  if (looksLikePath) {
    return { open: isAbsolute(clean) ? clean : resolved, openKind: "file" };
  }

  return { open: clean, openKind: "command" };
}

export function formatInboxAge(createdAt, now = Date.now()) {
  const ms = typeof createdAt === "number" ? createdAt : Date.parse(createdAt);
  if (!Number.isFinite(ms)) return "0m";
  const diffMs = Math.max(0, now - ms);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function rowToItem(row, now = Date.now()) {
  const createdMs = Date.parse(row.created_at);
  const diffMs = Number.isFinite(createdMs) ? Math.max(0, now - createdMs) : 0;
  return {
    id: row.id,
    project: row.project,
    title: row.title,
    kind: row.kind,
    open: row.target,
    openKind: row.target_kind,
    from: row.from_agent,
    status: row.status,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at ?? null,
    age: formatInboxAge(createdMs, now),
    ageMinutes: Math.floor(diffMs / 60000),
    ageDays: Math.floor(diffMs / 86400000),
  };
}

export function openTargetSpec(target, platform = process.platform) {
  if (platform === "win32") {
    // No cmd.exe: `start` would parse & | ^ in URLs as shell syntax.
    return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", target] };
  }
  if (platform === "darwin") {
    return { command: "open", args: [target] };
  }
  return { command: "xdg-open", args: [target] };
}

export function launchOsOpener(target, { platform = process.platform, spawnFn = spawn } = {}) {
  const spec = openTargetSpec(target, platform);
  const child = spawnFn(spec.command, spec.args, {
    detached: true,
    stdio: "ignore",
    shell: false,
    windowsHide: true,
  });
  if (typeof child?.unref === "function") child.unref();
  return spec;
}

function validateOptionalText(raw, name, max) {
  if (raw === undefined || raw === "") return "";
  if (typeof raw !== "string" || raw.length > max || MEMORY_ANSI_RE.test(raw) || MEMORY_SECRET_RE.test(raw)) {
    throw new Error(`Invalid or sensitive field: ${name}`);
  }
  return raw.trim();
}

export function addInboxItem(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());
  const nowIso = options.now ? new Date(options.now).toISOString() : new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  const titleUsage = SUBCOMMAND_HELP.add.split("\n")[1].trim();
  if (options.title === undefined || options.title === true || (typeof options.title === "string" && !options.title.trim())) {
    throw new Error(`Missing --title <text>. Usage: ${titleUsage}`);
  }
  const title = validateMemoryText(options.title, "title", MAX_TITLE_LEN);

  const kind = options.kind === undefined ? DEFAULT_INBOX_KIND : String(options.kind).trim();
  if (!INBOX_KINDS.includes(kind)) {
    throw new Error(`Invalid --kind "${kind}". Use one of: ${INBOX_KINDS.join(", ")}.`);
  }

  let explicitProject = null;
  if (options.project !== undefined) {
    if (options.project === true || String(options.project).trim() === "") {
      throw new Error(`Missing value for --project <slug>. Usage: ${titleUsage}`);
    }
    try {
      explicitProject = validateMemoryKey(String(options.project).trim(), "project");
    } catch {
      throw new Error(`Invalid --project slug "${options.project}". Use lowercase letters, digits, ., _, -.`);
    }
  }

  const fromAgent = options.from !== undefined
    ? validateMemoryText(options.from, "from", MAX_FROM_LEN)
    : detectMemoryClient();

  const { open, openKind } = options.open !== undefined
    ? classifyOpenTarget(options.open, cwd)
    : { open: "", openKind: "" };

  const db = openMemoryDb(true);
  try {
    const projectSlug = explicitProject ?? (detectMemoryProject(db, cwd) || DEFAULT_INBOX_PROJECT);
    const saved = atomicMemory(db, () => {
      ensureInboxTable(db);
      const tempId = `pending-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
      const insert = db.prepare(
        "INSERT INTO inbox (id, project, title, kind, target, target_kind, from_agent, status, note, created_at, updated_at, closed_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 'open', '', ?, ?, NULL)"
      ).run(tempId, projectSlug, title, kind, open, openKind, fromAgent, nowIso, nowIso);
      const seq = Number(insert.lastInsertRowid);
      const id = `inb-${seq}`;
      db.prepare("UPDATE inbox SET id=? WHERE seq=?").run(id, seq);
      return db.prepare("SELECT * FROM inbox WHERE seq=?").get(seq);
    });
    return {
      schema: INBOX_SCHEMA,
      command: "add",
      item: rowToItem(saved, nowMs),
    };
  } finally {
    db.close();
  }
}

export function listInbox(options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const all = Boolean(options.all);
  let projectFilter = null;
  if (options.project !== undefined && options.project !== null) {
    if (options.project === true || String(options.project).trim() === "") {
      throw new Error(`Missing value for --project <slug>. Usage: pathos inbox list [--project <slug>] [--all] [--json]`);
    }
    try {
      projectFilter = validateMemoryKey(String(options.project).trim(), "project");
    } catch {
      throw new Error(`Invalid --project slug "${options.project}". Use lowercase letters, digits, ., _, -.`);
    }
  }

  const db = openMemoryDb(false);
  if (!db) {
    return { schema: INBOX_SCHEMA, command: "list", project: projectFilter, all, total: 0, items: [] };
  }
  try {
    if (!hasInboxTable(db)) {
      return { schema: INBOX_SCHEMA, command: "list", project: projectFilter, all, total: 0, items: [] };
    }
    const clauses = [];
    const params = [];
    if (!all) clauses.push("status = 'open'");
    if (projectFilter) {
      clauses.push("project = ?");
      params.push(projectFilter);
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = db.prepare(`SELECT * FROM inbox ${where} ORDER BY created_at ASC, seq ASC`).all(...params);
    const items = rows.map((row) => rowToItem(row, nowMs));
    return {
      schema: INBOX_SCHEMA,
      command: "list",
      project: projectFilter,
      all,
      total: items.length,
      items,
    };
  } finally {
    db.close();
  }
}

export function openInboxItem(rawId, options = {}) {
  const id = validateInboxId(rawId, "open");
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const db = openMemoryDb(false);
  if (!db || !hasInboxTable(db)) {
    db?.close();
    throw new Error(`Inbox item not found: ${id}. Run 'pathos inbox list' to see open items.`);
  }
  let row;
  try {
    row = db.prepare("SELECT * FROM inbox WHERE id=?").get(id);
  } finally {
    db.close();
  }
  if (!row) {
    throw new Error(`Inbox item not found: ${id}. Run 'pathos inbox list' to see open items.`);
  }
  const item = rowToItem(row, nowMs);
  if (!item.open) {
    throw new Error(`Inbox item ${id} has no --open target. Close it with: pathos inbox done ${id}`);
  }
  if (item.openKind === "command") {
    return {
      schema: INBOX_SCHEMA,
      command: "open",
      id: item.id,
      action: "show-command",
      executed: false,
      open: item.open,
      openKind: "command",
      item,
    };
  }
  const spec = launchOsOpener(item.open, {
    platform: options.platform ?? process.platform,
    spawnFn: options.spawnFn ?? spawn,
  });
  return {
    schema: INBOX_SCHEMA,
    command: "open",
    id: item.id,
    action: "opened",
    executed: false,
    openedWith: spec.command,
    open: item.open,
    openKind: item.openKind,
    item,
  };
}

function closeInboxItem(rawId, nextStatus, options = {}) {
  const command = nextStatus === "done" ? "done" : "drop";
  const id = validateInboxId(rawId, command);
  const note = validateOptionalText(options.note, "note", MAX_NOTE_LEN);
  const nowIso = options.now ? new Date(options.now).toISOString() : new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  const db = openMemoryDb(false);
  if (!db || !hasInboxTable(db)) {
    db?.close();
    throw new Error(`Inbox item not found: ${id}. Run 'pathos inbox list' to see open items.`);
  }
  try {
    const updated = atomicMemory(db, () => {
      const existing = db.prepare("SELECT * FROM inbox WHERE id=?").get(id);
      if (!existing) {
        throw new Error(`Inbox item not found: ${id}. Run 'pathos inbox list' to see open items.`);
      }
      if (existing.status !== "open") {
        throw new Error(`Inbox item ${id} is already ${existing.status}. Run 'pathos inbox list --all' to inspect closed items.`);
      }
      db.prepare("UPDATE inbox SET status=?, note=?, updated_at=?, closed_at=? WHERE id=?")
        .run(nextStatus, note, nowIso, nowIso, id);
      return db.prepare("SELECT * FROM inbox WHERE id=?").get(id);
    });
    return {
      schema: INBOX_SCHEMA,
      command,
      item: rowToItem(updated, nowMs),
    };
  } finally {
    db.close();
  }
}

export function doneInboxItem(rawId, options = {}) {
  return closeInboxItem(rawId, "done", options);
}

export function dropInboxItem(rawId, options = {}) {
  return closeInboxItem(rawId, "dropped", options);
}

function formatAddText(res) {
  const { item } = res;
  const lines = [`[${item.id}] Added (${item.project} · ${item.kind}): ${item.title}`];
  if (item.open) {
    lines.push(`  ${item.openKind === "command" ? "command" : "open"}: ${item.open}`);
  }
  return lines.join("\n");
}

function formatListText(res) {
  if (!res.items.length) {
    return res.all ? "Inbox empty." : "Inbox empty (no open items).";
  }
  return res.items
    .map((item) => {
      const statusTag = res.all && item.status !== "open" ? ` · ${item.status}` : "";
      const fromTag = item.from ? ` · de ${item.from}` : "";
      const head = `[${item.id}] ${item.title} (${item.project} · ${item.kind} · há ${item.age}${fromTag}${statusTag})`;
      const lines = [head];
      if (item.open) {
        const prefix = item.openKind === "command" ? "command (não executado)" : `open (${item.openKind || "target"})`;
        lines.push(`  ${prefix}: ${item.open}`);
      }
      if (item.note) {
        lines.push(`  note: ${item.note}`);
      }
      return lines.join("\n");
    })
    .join("\n");
}

function formatOpenText(res) {
  if (res.action === "show-command") {
    return `[${res.id}] Command target (não executado — rode manualmente se quiser):\n  ${res.open}`;
  }
  return `[${res.id}] Opened (${res.openKind}) via ${res.openedWith}: ${res.open}`;
}

function formatCloseText(res) {
  const label = res.command === "done" ? "Done" : "Dropped";
  const notePart = res.item.note ? ` (${res.item.note})` : "";
  return `[${res.item.id}] ${label}: ${res.item.title}${notePart}`;
}

export function runInboxCli(args, subcommand, cwd = process.cwd(), out = console.log) {
  const sub = subcommand;
  if (sub === "help") {
    out(inboxHelp());
    return 0;
  }

  const effectiveSub = sub ?? "list";
  if (!["add", "list", "open", "done", "drop"].includes(effectiveSub)) {
    throw new Error(`Unknown inbox subcommand "${effectiveSub}". Use add, list, open, done, or drop.\n\n${INBOX_HELP}`);
  }

  if (args.help) {
    out(sub ? inboxHelp(sub) : inboxHelp());
    return 0;
  }

  if (effectiveSub === "add") {
    const usage = SUBCOMMAND_HELP.add.split("\n")[1].trim();
    if (args._.length > 2) {
      const extra = args._.slice(2).join(" ");
      throw new Error(`Unexpected positional argument ${JSON.stringify(extra)}. Pass it with --title: pathos inbox add --title ${JSON.stringify(extra)}`);
    }
    assertKnownFlags(args, ["title", "project", "open", "kind", "from", "json"], usage);
    requireFlagString(args.title, "--title", usage);
    if (args.project !== undefined) requireFlagString(args.project, "--project", usage);
    if (args.open !== undefined) requireFlagString(args.open, "--open", usage);
    if (args.kind !== undefined) requireFlagString(args.kind, "--kind", usage);
    if (args.from !== undefined) requireFlagString(args.from, "--from", usage);

    const res = addInboxItem({
      cwd,
      title: args.title,
      project: args.project,
      open: args.open,
      kind: args.kind,
      from: args.from,
    });
    out(args.json ? JSON.stringify(res, null, 2) : formatAddText(res));
    return 0;
  }

  if (effectiveSub === "list") {
    const usage = SUBCOMMAND_HELP.list.split("\n")[1].trim();
    const minExtraIndex = sub === "list" ? 2 : 1;
    if (args._.length > minExtraIndex) {
      const extra = args._.slice(minExtraIndex).join(" ");
      throw new Error(`Unexpected argument ${JSON.stringify(extra)}. Usage: ${usage}`);
    }
    assertKnownFlags(args, ["project", "all", "json"], usage);
    if (args.project !== undefined) requireFlagString(args.project, "--project", usage);

    const res = listInbox({ project: args.project, all: Boolean(args.all) });
    out(args.json ? JSON.stringify(res, null, 2) : formatListText(res));
    return 0;
  }

  if (effectiveSub === "open") {
    const usage = SUBCOMMAND_HELP.open.split("\n")[1].trim();
    if (args._.length > 3) {
      throw new Error(`Too many arguments. Usage: ${usage}`);
    }
    assertKnownFlags(args, ["id", "json"], usage);
    if (args.id !== undefined) requireFlagString(args.id, "--id", usage);
    const id = args._[2] ?? args.id;
    const res = openInboxItem(id);
    out(args.json ? JSON.stringify(res, null, 2) : formatOpenText(res));
    return 0;
  }

  if (effectiveSub === "done" || effectiveSub === "drop") {
    const usage = SUBCOMMAND_HELP[effectiveSub].split("\n")[1].trim();
    if (args._.length > 3) {
      throw new Error(`Too many arguments. Usage: ${usage}`);
    }
    assertKnownFlags(args, ["id", "note", "json"], usage);
    if (args.id !== undefined) requireFlagString(args.id, "--id", usage);
    if (args.note !== undefined) requireFlagString(args.note, "--note", usage);
    const id = args._[2] ?? args.id;
    const res = effectiveSub === "done"
      ? doneInboxItem(id, { note: args.note })
      : dropInboxItem(id, { note: args.note });
    out(args.json ? JSON.stringify(res, null, 2) : formatCloseText(res));
    return 0;
  }

  return 0;
}
