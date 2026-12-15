import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { listProjects } from "./memory.mjs";

const limit = 8;
const hash = value => createHash("sha256").update(value).digest("hex");
const slug = value => typeof value === "string" && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value);
const local = path => typeof path === "string" && isAbsolute(path) && !/^[\\/]{2}/.test(path) &&
  (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path));

function directory(path) {
  if (!local(path)) throw Error("JANITOR requires an absolute local directory");
  const normalized = resolve(path);
  let part = parse(normalized).root;
  for (const name of normalized.slice(part.length).split(sep).filter(Boolean)) {
    part = join(part, name);
    if (!lstatSync(part, { throwIfNoEntry: false })?.isDirectory() || relative(part, realpathSync.native(part)) !== "") {
      throw Error("Unsafe JANITOR directory");
    }
  }
  return realpathSync.native(normalized);
}

// Resolve only on explicit authorization. Never let a later catalog change silently
// split one project's allowance across independent worktrees.
export function projectKey(root, requested) {
  const path = directory(root);
  const projects = listProjects();
  if (requested !== undefined && (!slug(requested) || !projects.some(p => p.slug === requested))) {
    throw Error("Unknown JANITOR project");
  }
  let depth = Infinity;
  const matches = new Set();
  for (const project of projects) {
    for (const candidate of project.roots) {
      if (!local(candidate)) continue;
      const delta = relative(candidate, path);
      if (isAbsolute(delta) || delta === ".." || delta.startsWith(".." + sep)) continue;
      const distance = delta === "" ? 0 : delta.split(sep).length;
      if (distance > depth) continue;
      if (distance < depth) matches.clear();
      depth = distance;
      matches.add(project.slug);
    }
  }
  const [enrolled] = matches;
  if (matches.size && (matches.size !== 1 || !slug(enrolled) ||
      (requested !== undefined && requested !== enrolled))) {
    throw Error("Ambiguous or conflicting JANITOR project");
  }
  return enrolled ?? requested ?? ("root:" + hash(process.platform === "win32" ? path.toLowerCase() : path));
}

function slots(base, key, day) {
  if (!slug(key) && !(typeof key === "string" && /^root:[a-f0-9]{64}$/.test(key))) {
    throw Error("Invalid JANITOR budget key");
  }
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw Error("Invalid JANITOR budget day");
  }
  const dir = directory(base);
  if (dir === parse(dir).root) throw Error("JANITOR budget requires a private directory");
  const prefix = "cerebras-" + hash(key) + "-" + day + "-";
  return Array.from({ length: limit }, (_, i) => join(dir, prefix + i + ".slot"));
}

function used(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0 || relative(path, realpathSync.native(path)) !== "") {
    throw Error("Unsafe JANITOR budget slot");
  }
  return true;
}

export function callsUsed(base, key, day) {
  return slots(base, key, day).filter(used).length;
}

// Exclusive creation is the reservation. Failures, timeouts and crashes never
// give a slot back, even when another process performs the next check.
export function reserveCall(base, key, day) {
  for (const path of slots(base, key, day)) {
    let fd;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (error) {
      if (error.code === "EEXIST" && used(path)) continue;
      throw Error("Cannot reserve JANITOR budget slot");
    }
    closeSync(fd);
    return true;
  }
  return false;
}
