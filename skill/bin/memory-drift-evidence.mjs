import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const DRIFT_LIMITS = Object.freeze({
  maxFileBytes: 8 * 1024 * 1024, // larger files are skipped, never partially hashed
  maxFiles: 512, // evidence files hashed per run
  maxTotalBytes: 64 * 1024 * 1024, // total bytes read per run
});
const BASELINE_VERSION = 1;
const URL_RE = /^[a-z][a-z0-9+.-]{1,}:(\/\/|[^\\/])/i; // scheme:// or scheme:x, but not a drive letter like C:\ or C:/

export function sha(text) {
  return createHash("sha256").update(text).digest("hex");
}

// Resolve an evidence path to a regular file inside the project root, or say why not.
export function inspectEvidencePath(raw, roots) {
  if (typeof raw !== "string" || !raw.trim()) return { skip: "empty" };
  const text = raw.trim();
  if (URL_RE.test(text) || /[\\/]https?:[\\/]/i.test(text)) return { skip: "url" };
  if (text.includes("\0")) return { skip: "invalid" };
  if (/^[\\/]{2}/.test(text)) return { skip: "network" };
  if (!roots?.length) return { skip: "unavailable" };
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

export function hashFile(abs, budget) {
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

export function baselineFile(home, slug) {
  return join(home, "drift", sha("pathos-drift:" + slug).slice(0, 24) + ".json");
}

export function loadBaseline(home, slug) {
  try {
    const data = JSON.parse(readFileSync(baselineFile(home, slug), "utf8"));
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

export function evidenceRoots(db, slug) {
  const aliases = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspaces'").get()
    ? db.prepare("SELECT locator FROM workspaces WHERE project=? ORDER BY rowid").all(slug) : [];
  return [db.prepare("SELECT locator FROM projects WHERE slug=?").get(slug), ...aliases]
    .filter(Boolean).map(({ locator }) => basename(locator).toLowerCase() === ".git" ? dirname(locator) : locator)
    .filter(root => isAbsolute(root) && !/^[\\/]{2}/.test(root));
}

export function proofDrift({ event, bucket, roots, path, home, project }) {
  if (!event?.evidence?.path) return { status: "unavailable", guidance: "Registre uma prova local." };
  const found = inspectEvidencePath(event.evidence.path, roots);
  if (found.missing) return { status: "missing", guidance: "Recupere ou repita a prova." };
  if (found.skip) return { status: found.skip, guidance: "Confira a prova e suas raízes registradas." };
  if (path && relative(found.abs, path)) return { status: "ambiguous", guidance: "Confira a raiz do projeto e a prova desta etapa." };
  let baseline;
  try { baseline = loadBaseline(home, project); }
  catch { return { status: "unavailable", guidance: "Confira a referência de drift." }; }
  const key = event.id + "#" + sha(bucket + "\0" + found.rel).slice(0, 24);
  const result = hashFile(found.abs, { left: DRIFT_LIMITS.maxTotalBytes });
  if (result.skip) return { status: result.skip, guidance: "Confira a prova manualmente." };
  if (!baseline) return { status: "no-baseline", hash: result.hash, guidance: "Confira a prova e fixe uma referência de drift." };
  if (!Object.hasOwn(baseline.evidence, key)) return { status: "untracked", hash: result.hash, guidance: "Confira a prova e atualize a referência." };
  return result.hash === baseline.evidence[key] ? { status: "verified", hash: result.hash } :
    { status: "changed", hash: result.hash, guidance: "Confira a alteração e repita a prova se necessário." };
}
