// Memory drift engine: read-only comparison of a project's catalog against a private pinned baseline.
// Never executes commands, never writes the catalog, never stores text (only ids, revisions and hashes).
import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bucket, heads, loadProjectChecksContext, memoryDataHome, openMemoryDb } from "./memory.mjs";

export const DRIFT_SCHEMA = "pathos-memory-drift-v1";
export const DRIFT_LIMITS = Object.freeze({
  maxFileBytes: 8 * 1024 * 1024, // larger files are skipped, never partially hashed
  maxFiles: 512, // evidence files hashed per run
  maxTotalBytes: 64 * 1024 * 1024, // total bytes read per run
});
const BASELINE_VERSION = 1;
const PROMISE_SCOPE = "falado";
const URL_RE = /^[a-z][a-z0-9+.-]{1,}:(\/\/|[^\\/])/i; // scheme:// or scheme:x, but not a drive letter like C:\ or C:/

function sha(text) {
  return createHash("sha256").update(text).digest("hex");
}

// Resolve an evidence path to a regular file inside the project root, or say why not.
function inspectEvidencePath(raw, roots) {
  if (typeof raw !== "string" || !raw.trim()) return { skip: "empty" };
  const text = raw.trim();
  if (URL_RE.test(text) || /[\\/]https?:[\\/]/i.test(text)) return { skip: "url" };
  if (text.includes("\0")) return { skip: "invalid" };
  if (/^[\\/]{2}/.test(text)) return { skip: "network" };
  const abs = resolve(roots[0], text);
  for (const root of roots) {
    const rel = relative(root, abs);
    if (!rel || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) continue;
    try {
      let path = root;
      for (const part of rel.split(sep)) {
        path = join(path, part);
        if (lstatSync(path).isSymbolicLink()) return { skip: "link" };
      }
      const stat = lstatSync(abs);
      if (!stat.isFile()) return { skip: "special" };
      const real = relative(realpathSync(root), realpathSync(abs));
      if (real === ".." || real.startsWith(".." + sep) || isAbsolute(real)) return { skip: "outside-root" };
      return { abs, rel: isAbsolute(text) ? abs : rel.split(sep).join("/") };
    } catch (error) {
      return error.code === "ENOENT" ? { missing: true } : { skip: "unreadable" };
    }
  }
  return { skip: "outside-root" };
}

function hashFile(abs, budget) {
  let fd;
  try {
    fd = openSync(abs, "r");
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { skip: "special" };
    if (stat.size > DRIFT_LIMITS.maxFileBytes) return { skip: "too-large" };
    if (budget.left < stat.size) return { skip: "budget" };
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (!read) break;
      total += read;
      if (total > DRIFT_LIMITS.maxFileBytes) return { skip: "too-large" };
      hash.update(buffer.subarray(0, read));
    }
    budget.left -= total;
    return { hash: hash.digest("hex") };
  } catch {
    return { skip: "unreadable" };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function baselineFile(slug) {
  return join(memoryDataHome(), "drift", sha("pathos-drift:" + slug).slice(0, 24) + ".json");
}

function loadBaseline(slug) {
  try {
    const data = JSON.parse(readFileSync(baselineFile(slug), "utf8"));
    if (data?.version !== BASELINE_VERSION || data.project !== slug || !data.decisions || !data.evidence ||
        ![data.decisions, data.evidence].every(map => typeof map === "object" && !Array.isArray(map))) {
      throw new Error("Invalid drift baseline");
    }
    return { decisions: data.decisions ?? {}, evidence: data.evidence ?? {} };
  } catch (error) {
    if (error.code !== "ENOENT") throw new Error("Cannot read drift baseline for " + slug);
    return null;
  }
}

function saveBaseline(slug, decisions, evidence) {
  const file = baselineFile(slug);
  mkdirSync(join(memoryDataHome(), "drift"), { recursive: true, mode: 0o700 });
  const temp = file + "." + process.pid + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify({ version: BASELINE_VERSION, project: slug, at: new Date().toISOString(), decisions, evidence }), { mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* temp may not exist */ }
    throw error;
  }
}

function readEvents(slug) {
  const db = openMemoryDb(false);
  if (!db) throw new Error("Missing memory catalog");
  try {
    const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'").get()
      ? db.prepare("SELECT locator FROM workspaces WHERE project=? ORDER BY rowid").all(slug) : [];
    const roots = [db.prepare("SELECT locator FROM projects WHERE slug=?").get(slug), ...aliases]
      .map(({ locator }) => basename(locator).toLowerCase() === ".git" ? dirname(locator) : locator)
      .filter(root => isAbsolute(root) && !/^[\\/]{2}/.test(root));
    const events = db.prepare("SELECT payload FROM events WHERE project=? ORDER BY rowid").all(slug).map((row) => JSON.parse(row.payload));
    return { events, roots };
  } finally {
    db.close();
  }
}

export async function runDrift({ cwd = process.cwd(), project, pin = false } = {}) {
  const ctx = loadProjectChecksContext(cwd, project === undefined ? {} : { project });
  return scanProject(ctx.project, pin);
}

// A passive SessionStart refresh already has a project. Never reopen its working
// directory with Git, run decision commands or change the baseline in this path.
export function readProjectDrift(project) {
  return scanProject(project, false);
}

function scanProject(project, pin) {
  const { events: all, roots } = readEvents(project);
  const groups = heads(all);
  // Match resumeStage. A historical or conflicted revision cannot validate a handoff.
  const byRevision = new Map(groups.filter(group => group.length === 1)
    .map(([event]) => [event.revision, event]));
  const issues = [];
  const review = [];
  const skipped = [];

  if (!roots.length) throw new Error("No registered local workspace");
  // Active decisions: id -> revision.
  const decisions = Object.create(null);

  // Structure: conflicts, broken proof references, open promises, local evidence.
  const evidenceRefs = new Map(); // key -> { id, abs, rel }
  for (const group of groups) {
    const head = group[0];
    if (group.length > 1) {
      issues.push({ kind: "head-conflict", id: head.id });
      continue;
    }
    if (head.kind === "decision" && head.state === "approved") decisions[head.id] = head.revision;
    if (head.kind === "pending" && head.scope === PROMISE_SCOPE) {
      if (head.state === "open") review.push({ kind: "promise-open", id: head.id });
      continue;
    }
    if (head.checkpoint?.proof) {
      const proof = byRevision.get(head.checkpoint.proof);
      if (!proof || proof.kind !== "test" || proof.state === "pending" || proof.scope !== head.scope ||
          proof.build !== head.build || proof.environment !== head.environment) issues.push({ kind: "checkpoint-proof-broken", id: head.id });
    }
    const raw = head.evidence?.path;
    if (!raw) continue;
    const found = inspectEvidencePath(raw, roots);
    if (found.skip) {
      skipped.push({ kind: "evidence-" + found.skip, id: head.id });
    } else if (found.missing) {
      issues.push({ kind: "proof-file-missing", id: head.id });
    } else {
      evidenceRefs.set(head.id + "#" + sha(bucket(head) + "\0" + found.rel).slice(0, 24), { id: head.id, abs: found.abs });
    }
  }

  const budget = { left: DRIFT_LIMITS.maxTotalBytes };
  const evidence = {};
  let count = 0;
  for (const [key, ref] of [...evidenceRefs].sort(([a], [b]) => a.localeCompare(b))) {
    if (++count > DRIFT_LIMITS.maxFiles) {
      skipped.push({ kind: "evidence-limit", id: ref.id });
      continue;
    }
    const result = hashFile(ref.abs, budget);
    if (result.skip) skipped.push({ kind: "evidence-" + result.skip, id: ref.id });
    else evidence[key] = { id: ref.id, sha256: result.hash };
  }

  const stored = {}; // evidence key -> hash, for the baseline file
  for (const [key, entry] of Object.entries(evidence)) stored[key] = entry.sha256;

  let pinned = false;
  const base = loadBaseline(project);
  // A re-pin must not hide previously tracked evidence that can no longer be read.
  const inaccessible = new Set(skipped.map(item => item.id));
  const blocked = base && Object.keys(base.evidence).some(key => !(key in stored) && inaccessible.has(key.split("#")[0]));
  if (pin && !issues.length && !blocked) {
    saveBaseline(project, decisions, stored);
    pinned = true;
  } else {
    if (base) {
      pinned = true;
      for (const [id, rev] of Object.entries(base.decisions)) {
        if (!(id in decisions)) issues.push({ kind: "decision-removed", id });
        else if (decisions[id] !== rev) issues.push({ kind: "decision-changed", id });
      }
      for (const id of Object.keys(decisions)) {
        if (!Object.hasOwn(base.decisions, id)) review.push({ kind: "decision-new", id });
      }
      for (const [key, hash] of Object.entries(base.evidence)) {
        const id = key.split("#")[0];
        if (!(key in stored)) {
          // Absent now: already reported as missing/skipped when the reference still exists; otherwise the proof is gone.
          if (skipped.some(s => s.id === id)) {
            issues.push({ kind: "evidence-unverifiable", id });
            continue;
          }
          const still = issues.some((i) => i.kind === "proof-file-missing" && i.id === id);
          if (!still) issues.push({ kind: "evidence-removed", id });
        } else if (stored[key] !== hash) {
          issues.push({ kind: "evidence-changed", id });
        }
      }
      for (const key of Object.keys(stored)) {
        if (!(key in base.evidence)) review.push({ kind: "evidence-new", id: key.split("#")[0] });
      }
    }
  }

  return {
    schema: DRIFT_SCHEMA,
    project,
    pinned,
    issues,
    review,
    tracked: Object.keys(decisions).length + Object.keys(stored).length,
    skipped,
  };
}
