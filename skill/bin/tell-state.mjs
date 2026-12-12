import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function tellRecipient(row, client) {
  return row.to ? row.to === client : (row.senderClient ?? row.from) !== client;
}

export function urgentOverdue(row, now, env = process.env) {
  const configured = Number(env.PATHOS_TELL_URGENT_HOURS);
  const hours = configured > 0 && Number.isFinite(configured) ? configured : 4;
  return row.state === "novo" && row.urgent === true && now - Date.parse(row.at) > hours * 3_600_000;
}

export function tellRows(db, slug) {
  if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='autoclear'").get()) return [];
  const entries = db.prepare("SELECT seq, kind, payload FROM autoclear WHERE project=? AND kind IN ('tell','tell-read','tell-done') ORDER BY seq").all(slug);
  const tells = new Map();
  for (const { seq, kind, payload } of entries) {
    const event = JSON.parse(payload);
    if (kind === "tell") {
      const id = "tell-" + seq;
      tells.set(id, { ...event, seq, id, state: "novo" });
      continue;
    }
    const row = tells.get(event.id);
    if (!row || row.state === "resolvido") continue;
    if (row.state === "novo") Object.assign(row, { state: "lido", readAt: event.at, readBy: event.by ?? null });
    if (kind === "tell-done") Object.assign(row, { state: "resolvido", resolvedAt: event.at,
      resolvedBy: event.by ?? null, ...(event.note === undefined ? {} : { note: event.note }) });
  }
  return [...tells.values()];
}

function locate(db, cwd) {
  let folder = realpathSync.native(cwd);
  const primary = db.prepare("SELECT slug FROM projects WHERE locator=?");
  const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'").get()
    ? db.prepare("SELECT project AS slug FROM workspaces WHERE locator=?") : null;
  const lookup = (path) => {
    const key = process.platform === "win32" ? path.toLowerCase() : path;
    return primary.get(key)?.slug ?? aliases?.get(key)?.slug;
  };
  const original = folder;
  // Follow Git's on-disk worktree pointers, without starting Git on each repaint.
  for (;;) {
    const marker = join(folder, ".git");
    const stat = statSync(marker, { throwIfNoEntry: false });
    if (stat) {
      const target = stat.isDirectory() ? marker : /^gitdir: (.+)/m.exec(readFileSync(marker, "utf8"))?.[1]?.trim();
      if (!target) return null;
      const gitDir = realpathSync.native(resolve(folder, target));
      const commonFile = join(gitDir, "commondir");
      const common = statSync(commonFile, { throwIfNoEntry: false })
        ? realpathSync.native(resolve(gitDir, readFileSync(commonFile, "utf8").trim())) : gitDir;
      return lookup(common) ?? lookup(folder) ?? (dirname(common) !== folder ? lookup(dirname(common)) : null);
    }
    const parent = dirname(folder);
    if (parent === folder) return lookup(original);
    folder = parent;
  }
}

export function unreadTells({ cwd, project, client, now = Date.now(), env = process.env }) {
  const result = { count: 0, overdue: 0, newestIds: [] };
  if ((!cwd && !project) || !client) return result;
  let db;
  try {
    const home = env.PATHOS_MEMORY_HOME || join(env.LOCALAPPDATA || homedir(), ".pathos", "memory");
    db = new DatabaseSync(resolve(home, "state.sqlite"), { readOnly: true });
    const slug = project ?? locate(db, cwd);
    if (!slug) return result;
    // Project only metadata of unacknowledged tells; closed history and message
    // bodies never cross into JS on every status-line invocation.
    const candidates = db.prepare(`
      SELECT 'tell-' || seq AS id, json_extract(payload,'$.at') AS at,
        json_extract(payload,'$.from') AS "from", json_extract(payload,'$.to') AS "to",
        json_extract(payload,'$.senderClient') AS senderClient, json_extract(payload,'$.urgent') AS urgent
      FROM autoclear WHERE project=? AND kind='tell' AND 'tell-' || seq NOT IN (
        SELECT json_extract(payload,'$.id') FROM autoclear
        WHERE project=? AND kind IN ('tell-read','tell-done') AND json_extract(payload,'$.id') IS NOT NULL
      ) ORDER BY seq DESC`).iterate(slug, slug);
    for (const row of candidates) {
      if (!tellRecipient(row, client)) continue;
      result.count++;
      if (urgentOverdue({ at: row.at, state: "novo", urgent: row.urgent === 1 }, now, env)) result.overdue++;
      if (result.newestIds.length < 5) result.newestIds.push(row.id);
    }
  } catch {
    // Advisory only: no retry, write or subprocess (including on a locked catalog).
  } finally {
    db?.close();
  }
  return result;
}

export function unreadTellNotice(options) {
  const { count, newestIds } = unreadTells(options);
  return count ? `PATHOS · Recados não lidos: ${count} · ${newestIds.join(", ")}` : "";
}
