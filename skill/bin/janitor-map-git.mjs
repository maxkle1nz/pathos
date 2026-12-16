// Inventory only. Git supplies index names and modes. No file contents, object
// lookup, status, checkout, external diff, network access or shell invocation.
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
// Git for Windows understands /dev/null but rejects Node's Windows device path.
const devNull = "/dev/null";

const maxUnits = 1500;
const maxBytes = 8 * 1024 * 1024;
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const local = path => isAbsolute(path) && !/^[\\/]{2}/.test(path);
const same = (a, b) => relative(a, b) === "";
const reserved = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const sensitive = /(?:^|[._-])(?:env|credentials?|secrets?|passwords?|passwd|tokens?|api[._-]?key|private[._-]?key|senhas?|segredos?|ssh|aws|gnupg|kube|netrc|npmrc|pypirc|htpasswd|id_(?:rsa|dsa|ed25519|ecdsa)|pem|key|p12|pfx|jks|kdbx|keystore)(?:[._-]|$)/i;
const scalar = /^(?:null|true|false|yes|no|on|off|y|n|\.nan|\.inf|\d[\d._-]*|0x[0-9a-f]+|\d+e\d+)$/i;

function safePath(path) {
  if (typeof path !== "string" || !path || path.length > 350) return false;
  const parts = path.split("/");
  if (scalar.test(parts[0])) return false;
  return parts.every(name => /^[\p{L}\p{N}_.][\p{L}\p{N}_.-]*$/u.test(name) &&
    !name.endsWith(".") && !/^\.git$/i.test(name) && !reserved.test(name) && !sensitive.test(name));
}

export function directory(path) {
  let cursor = parse(path).root;
  for (const name of path.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, name);
    if (!stat(cursor)?.isDirectory()) return false;
  }
  return same(path, realpathSync.native(path));
}

export function git(root, args) {
  // Strip injected index/worktree/config entries, tracing and inherited Git
  // process settings. Both subcommands are builtins, not user aliases.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull, GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0",
    GIT_ALLOW_PROTOCOL: "", LC_ALL: "C",
  });
  const result = spawnSync("git", [
    "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
    "-c", "core.hooksPath=" + devNull, "-C", root, ...args,
  ], {
    env, timeout: 5000, maxBuffer: maxBytes, windowsHide: true,
    shell: false, stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.status !== 0) throw Error("Janitor Git inventory failed: " + (result.error?.code ?? args[0]));
  return new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(result.stdout);
}

// A copied .git pointer alone can make Git report the caller's directory
// as the top level of an unrelated checkout. Require the reciprocal pointer
// for linked worktrees. Both are Git control records, never tracked content.
function pointer(base, name, prefix = "") {
  const file = join(base, name);
  const s = stat(file);
  if (!s?.isFile() || s.nlink !== 1 || s.size > 4096) throw Error("Unsafe Git worktree pointer");
  const text = readFileSync(file, "utf8").replace(/\r?\n$/, "");
  const target = text.slice(prefix.length);
  if (!text.startsWith(prefix) || !target || /[\r\n\0\uFFFD]/.test(target) || /^[\\/]{2}/.test(target)) {
    throw Error("Invalid Git worktree pointer");
  }
  return resolve(base, target);
}

export function indexPath(root) {
  const markerPath = join(root, ".git");
  const marker = stat(markerPath);
  if (!marker || !(marker.isDirectory() || marker.isFile() && marker.nlink === 1)) {
    throw Error("Janitor needs an exact Git worktree root");
  }
  const expected = marker.isDirectory() ? markerPath : pointer(root, ".git", "gitdir: ");
  if (!directory(expected) || (marker.isFile() && !same(pointer(expected, "gitdir"), markerPath))) {
    throw Error("Unrelated Git worktree");
  }
  const [top, dir, extra] = git(root, ["rev-parse", "--show-toplevel", "--absolute-git-dir"]).split(/\r?\n/);
  if (extra !== "" || !local(top) || !same(root, top) || !local(dir) || !same(dir, expected)) {
    throw Error("Unsafe Git worktree");
  }
  const path = join(dir, "index");
  const s = stat(path);
  if (!s?.isFile() || s.nlink !== 1 || s.size > maxBytes || stat(path + ".lock")) {
    throw Error("Missing, unsafe, oversized or locked Git index");
  }
  return path;
}

export function trackedUnits(root, include = []) {
  if (typeof root !== "string" || !local(root) || !directory(resolve(root))) throw Error("Unsafe Git root");
  if (!Array.isArray(include) || include.length > maxUnits || !include.every(safePath)) {
    throw Error("Invalid Janitor map include");
  }
  root = resolve(root);
  const index = indexPath(root);
  const before = stat(index);
  const output = git(root, ["ls-files", "--stage", "-z", "--"]);
  if (!output || !output.endsWith("\0")) throw Error("Empty or incomplete Git index");
  const included = new Set(include);
  const units = new Set();
  const folders = new Map();
  let foundFile = false;
  for (const line of output.slice(0, -1).split("\0")) {
    const entry = /^([0-7]{6}) (?:[0-9a-f]{40}|[0-9a-f]{64}) ([0-3])\t([\s\S]+)$/.exec(line);
    if (!entry || entry[2] !== "0") throw Error("Malformed or conflicted Git index");
    const [, mode, , path] = entry;
    if (mode === "120000" || mode === "160000") continue;
    if (mode !== "100644" && mode !== "100755") throw Error("Unsupported Git index mode");
    if (!safePath(path)) continue;
    const parts = path.split("/");
    let prefix = "";
    let expand = false;
    let present = true;
    for (const part of parts.slice(0, -1)) {
      prefix = prefix ? prefix + "/" + part : part;
      if (!folders.has(prefix)) {
        const dir = join(root, prefix);
        folders.set(prefix, stat(dir)?.isDirectory() && same(dir, realpathSync.native(dir)));
      }
      if (!folders.get(prefix)) { present = false; break; }
      if (included.has(prefix)) expand = true;
    }
    if (!present) continue;
    const file = join(root, path);
    const s = stat(file);
    if (!s?.isFile() || s.nlink !== 1 || !same(file, realpathSync.native(file))) continue;
    foundFile = true;
    if (parts.length === 1) continue;
    units.add(parts[0]);
    if (expand) units.add(path);
    if (units.size > maxUnits) throw Error("Janitor map exceeds 1500 units");
  }
  const after = stat(index);
  if (!after || before.ino !== after.ino || before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs || stat(index + ".lock")) throw Error("Git index changed during inventory");
  if (!foundFile) throw Error("No eligible tracked files in this Git worktree");
  return [...units].sort();
}
