import { createHash } from "node:crypto";
import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { listProjects } from "./memory.mjs";

const legacyLimit = 8;
const perHour = 2;
const perDay = 24 * perHour;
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

function slots(base, key, day, hour) {
  if (!slug(key) && !(typeof key === "string" && /^root:[a-f0-9]{64}$/.test(key))) {
    throw Error("Invalid JANITOR budget key");
  }
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
    throw Error("Invalid JANITOR budget day");
  }
  if (hour !== undefined && (typeof hour !== "string" || !hour.startsWith(day + "T") ||
      !/^.{10}T(?:[01]\d|2[0-3])$/.test(hour))) throw Error("Invalid JANITOR budget hour");
  const dir = directory(base);
  if (dir === parse(dir).root) throw Error("JANITOR budget requires a private directory");
  return join(dir, "cerebras-" + hash(key) + "-" + day + "-");
}

function used(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 0 || relative(path, realpathSync.native(path)) !== "") {
    throw Error("Unsafe JANITOR budget slot");
  }
  return stat;
}

// The previous eight daily claim files are empty. Count them in their UTC
// modification hour as well as in the daily total. Never rename or erase them.
function ledger(prefix, day) {
  const hourly = Array(24).fill(0);
  let total = 0;
  for (let i = 0; i < legacyLimit; i++) {
    const old = used(prefix + i + ".slot");
    if (!old) continue;
    total++;
    const at = old.mtime.toISOString();
    if (at.startsWith(day + "T")) hourly[Number(at.slice(11, 13))]++;
  }
  for (let h = 0; h < 24; h++) {
    for (let i = 0; i < perHour; i++) {
      if (!used(prefix + "h" + h + "-" + i + ".slot")) continue;
      total++;
      hourly[h]++;
    }
  }
  return { total, hourly };
}

export function callsUsed(base, key, day, hour) {
  const { total, hourly } = ledger(slots(base, key, day, hour), day);
  return hour === undefined ? total : hourly[Number(hour.slice(-2))];
}

// Exclusive creation is the reservation. Failures, timeouts and crashes never
// give a slot back, even when another process performs the next check.
export function reserveCall(base, key, day, hour = day + "T" + new Date().toISOString().slice(11, 13)) {
  const prefix = slots(base, key, day, hour);
  const h = Number(hour.slice(-2));
  for (let i = 0; i < perHour; i++) {
    const path = prefix + "h" + h + "-" + i + ".slot";
    if (used(path)) continue;
    // Workers must contest the same remaining slot when an old reservation
    // already consumed part of this hour or day.
    const current = ledger(prefix, day);
    if (current.total >= perDay || current.hourly[h] >= perHour) return false;
    let fd;
    try {
      fd = openSync(path, "wx", 0o600);
    } catch (error) {
      if (error.code === "EEXIST" && used(path)) continue;
      throw Error("Cannot reserve JANITOR budget slot");
    }
    closeSync(fd);
    // Fail closed if callers on opposite sides of an hour boundary race for
    // the last daily call during migration.
    const after = ledger(prefix, day);
    return after.total <= perDay && after.hourly[h] <= perHour;
  }
  return false;
}
