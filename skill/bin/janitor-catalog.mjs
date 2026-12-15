// A snapshot of exact (slug, real directory) pairs. Enrolling a project or
// adding a workspace alias cannot grant the running watcher new permissions.
import { randomUUID } from "node:crypto";
import {
  lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import timers from "node:timers/promises";
import { listProjects } from "./memory.mjs";
import { indexRoot } from "./janitor-index.mjs";

const limit = 1024 * 1024;
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const local = path => typeof path === "string" && isAbsolute(path) && !/^[\\/]{2}/.test(path) &&
  (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path));
const key = ({ slug, root }) => JSON.stringify([slug, root]);
const same = (a, b) => relative(a, b) === "";
function contains(parent, child) {
  const rel = relative(parent, child);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function directory(path, create = false) {
  let part = parse(path).root;
  for (const name of path.slice(part.length).split(sep).filter(Boolean)) {
    part = join(part, name);
    if (!stat(part)) {
      if (!create) return false;
      mkdirSync(part, { mode: 0o700 });
    }
    if (!stat(part)?.isDirectory() || !same(part, realpathSync.native(part))) {
      throw Error("Unsafe Janitor catalog directory");
    }
  }
  return true;
}

function readCatalog(home) {
  const path = join(home, "catalog.json");
  if (!directory(home)) return null;
  const s = stat(path);
  if (!s) return null;
  if (!s.isFile() || s.nlink !== 1 || s.size > limit || !same(path, realpathSync.native(path))) {
    throw Error("Unsafe Janitor catalog file");
  }
  const data = readFileSync(path, "utf8");
  const state = JSON.parse(data);
  if (state?.version !== 1 || typeof state.enabled !== "boolean" || !Array.isArray(state.roots) ||
      state.roots.some(pair => !pair || typeof pair.slug !== "string" || !local(pair.root))) {
    throw Error("Invalid Janitor catalog");
  }
  return { state, data };
}

function saveCatalog(home, state, before) {
  const data = JSON.stringify(state);
  if (Buffer.byteLength(data) > limit) throw Error("Oversized Janitor catalog");
  directory(home, true);
  const path = join(home, "catalog.json");
  const temp = path + "." + randomUUID() + ".tmp";
  writeFileSync(temp, data, { flag: "wx", mode: 0o600, flush: true });
  if (readCatalog(home)?.data !== before?.data) throw Error("Janitor catalog changed during authorization");
  renameSync(temp, path);
}

function eligibleRoots(home, authorized, skipped) {
  const candidates = [];
  const enrolled = new Set();
  for (const { slug, roots } of listProjects()) {
    for (const root of roots) {
      if (!local(root)) {
        skipped.push({ slug, root, reason: "non-local" });
        continue;
      }
      const path = resolve(root);
      // An inaccessible or temporarily missing child must not expand scope
      // by making its parent suddenly appear to be a leaf.
      enrolled.add(path);
      if (same(path, parse(path).root) || same(path, homedir()) || contains(path, homedir())) {
        skipped.push({ slug, root, reason: "broad" });
        continue;
      }
      try {
        if (!directory(path)) {
          skipped.push({ slug, root, reason: "missing" });
          continue;
        }
        candidates.push({ slug, root: realpathSync(path) });
      } catch {
        skipped.push({ slug, root, reason: "unsafe-or-inaccessible" });
      }
    }
  }
  const all = [...enrolled];
  const selected = [];
  for (const pair of candidates) {
    const { root } = pair;
    let reason;
    if (same(root, home) || contains(root, home) || contains(home, root)) {
      throw Error("Janitor catalog home overlaps a project");
    }
    if (all.some(other => contains(root, other))) reason = "parent";
    else if (authorized && !authorized.has(key(pair))) reason = "not-authorized";
    else if (selected.some(other => same(root, other.root))) reason = "duplicate";
    if (reason) skipped.push({ ...pair, reason });
    else selected.push(pair);
  }
  return selected;
}

function run(action, result) {
  if (!["enable", "disable", "refresh", "watch", "status"].includes(action)) {
    throw Error("Usage: pathos janitor catalog enable|status|refresh|watch|disable");
  }
  const base = process.env.PATHOS_JANITOR_HOME || join(homedir(), ".pathos", "janitor");
  if (!local(base)) throw Error("Janitor catalog needs an absolute local home");
  const home = resolve(base);
  const before = readCatalog(home);
  if (action === "disable") {
    if (before?.state.enabled) saveCatalog(home, { ...before.state, enabled: false }, before);
    return;
  }
  if (action !== "enable" && !before?.state.enabled) return;
  const allowed = action === "enable" ? null : new Set(before.state.roots.map(key));
  const roots = eligibleRoots(home, allowed, result.skipped);
  if (allowed) {
    const current = new Set(roots.map(key));
    for (const { slug, root } of before.state.roots) {
      if (!current.has(key({ slug, root })) && !result.skipped.some(s => s.slug === slug && s.root === root)) {
        result.skipped.push({ slug, root, reason: "no-longer-enrolled" });
      }
    }
  } else {
    saveCatalog(home, { version: 1, enabled: true, roots }, before);
  }
  result.enabled = true;
  for (const { slug, root } of roots) {
    try {
      result.indexes.push({ slug, ...indexRoot(root, { apply: action !== "status" }) });
    } catch (error) {
      result.errors.push({ slug, root, error: error.message });
    }
  }
}

export async function catalogCommand(action) {
  let last;
  for (;;) {
    const result = { enabled: false, indexes: [], skipped: [], errors: [] };
    try {
      run(action, result);
    } catch (error) {
      result.errors.push({ slug: null, root: null, error: error.message });
    }
    const line = JSON.stringify(result);
    if (line !== last) console.log(line);
    if (action !== "watch" || !result.enabled) return result.errors.length ? 2 : 0;
    last = line;
    await timers.setTimeout(60_000);
  }
}
