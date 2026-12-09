import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PENDING_FILE = /^usage-[a-f0-9-]{36}\.jsonl$/;
const KEY = /^[a-z0-9][a-z0-9._-]{0,95}$/;

export const READ_ONLY_CATALOG = "Catalog is read-only for this user (sandbox?). Set PATHOS_MEMORY_HOME to a writable dir or run outside the sandbox.";
export const QUEUED_USAGE = "queued (catalog read-only for this user); merges on next write";

export function isReadOnlyCatalog(error) {
  return error?.code === "ERR_SQLITE_ERROR" && ((error.errcode & 0xff) === 8 ||
    /read.?only database/i.test(error.message));
}

function pendingDirs(home) {
  const catalog = process.platform === "win32" ? home.toLowerCase() : home;
  const digest = createHash("sha256").update(catalog).digest("hex");
  return [join(home, "pending"), join(tmpdir(), "pathos-usage-" + digest)];
}

export function queueUsage(home, project, mark, metric, { once = false } = {}) {
  const id = once
    ? createHash("sha256").update(JSON.stringify([project, mark, metric.session, metric.source])).digest("hex").slice(0, 36)
    : randomUUID();
  const filename = "usage-" + id + ".jsonl";
  for (const dir of pendingDirs(home)) {
    const path = join(dir, filename);
    const staging = path + "." + randomUUID() + ".tmp";
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(staging, JSON.stringify({ project, mark, metric, ...(once ? { once } : {}) }) + "\n",
        { flag: "wx", mode: 0o600 });
      if (once) linkSync(staging, path);
      else renameSync(staging, path);
      return true;
    } catch (error) {
      if (once && error.code === "EEXIST") return true;
    } finally {
      removeFile(staging);
    }
  }
  return false;
}

function readPending(dir, entry) {
  if (!entry.isFile() || !PENDING_FILE.test(entry.name)) return null;
  const path = join(dir, entry.name);
  try {
    const { project, mark, metric, once } = JSON.parse(readFileSync(path, "utf8"));
    if (typeof project !== "string" || !KEY.test(project) || typeof mark !== "string" || !KEY.test(mark) ||
        !metric || !/^[a-f0-9]{64}$/.test(metric.session) || !KEY.test(metric.client) ||
        metric.source !== "native-" + metric.client || !Number.isFinite(Date.parse(metric.measuredAt)) ||
        !Number.isSafeInteger(metric.totalTokens) || metric.totalTokens < 0) return null;
    return { path, project, mark, metric, once: once === true };
  } catch {
    return null;
  }
}

// The caller holds the write transaction. Keep files for projects that do not
// exist yet, and deduplicate a replay if a process committed before unlinking.
export function mergePendingUsage(db, home) {
  const pending = [];
  for (const dir of pendingDirs(home)) {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const sample = readPending(dir, entry);
      if (sample) pending.push(sample);
    }
  }
  if (!pending.length) return [];
  pending.sort((a, b) => a.metric.measuredAt.localeCompare(b.metric.measuredAt));
  const hasProject = db.prepare("SELECT 1 FROM projects WHERE slug=?");
  const insert = db.prepare("INSERT INTO usage(project, mark, payload) SELECT ?, ?, ? " +
    "WHERE NOT EXISTS (SELECT 1 FROM usage WHERE project=? AND mark=? AND payload=?)");
  const selectMark = db.prepare("SELECT payload FROM usage WHERE project=? AND mark=?");
  const merged = [];
  for (const { path, project, mark, metric, once } of pending) {
    if (!hasProject.get(project)) continue;
    const payload = JSON.stringify(metric);
    const alreadySampled = once && selectMark.all(project, mark).some((row) => {
      const saved = JSON.parse(row.payload);
      return saved.session === metric.session && saved.source === metric.source;
    });
    if (!alreadySampled) insert.run(project, mark, payload, project, mark, payload);
    merged.push(path);
  }
  return merged;
}

export function removeFile(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    // A committed entry can be replayed safely if the file remains.
  }
}
