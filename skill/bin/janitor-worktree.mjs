// Discover local Git registrations only. A shared remote, branch name, copied
// .git file or matching manifest is never evidence of membership on its own.
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

const windows = process.platform === "win32";
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const unsafe = () => { throw Error("Unsafe Git worktree registration"); };

function local(path) {
  if (!path || /^[\\/]{2}/.test(path) || /[\0\r\n\uFFFD]/.test(path)) unsafe();
  if (windows && (/^[\\/]/.test(path) || /:/.test(path.replace(/^[a-z]:[\\/]/i, "")) ||
      path.split(/[\\/]/).some(p => p !== ".." && (/[. ]$/.test(p) ||
        /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p))))) unsafe();
  // Only leading ../ segments are meaningful in a relative Git pointer.
  // Resolving an embedded traversal first could hide a symlink component.
  const tail = isAbsolute(path) ? path : path.replace(/^(?:\.\.[\\/])+/, "");
  if (tail.split(/[\\/]/).includes("..") && tail !== "..") unsafe();
}

function directory(path) {
  local(path);
  if (!isAbsolute(path)) unsafe();
  path = resolve(path);
  let cursor = parse(path).root;
  for (const component of path.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, component);
    if (!stat(cursor)?.isDirectory()) unsafe();
  }
  const actual = realpathSync.native(path);
  if (relative(path, actual) || actual === dirname(actual)) unsafe();
  return actual;
}

function text(path, limit = 4096) {
  const s = stat(path);
  if (!s?.isFile() || s.nlink !== 1 || s.size > limit) unsafe();
  return readFileSync(path, "utf8").replace(/\r?\n$/, "");
}

function pointer(base, file, prefix = "") {
  const value = text(join(base, file));
  if (!value.startsWith(prefix)) unsafe();
  const target = value.slice(prefix.length);
  local(target);
  return resolve(base, target);
}

function checkHead(dir) {
  if (!/^(?:ref: refs\/[^\s\0]+|[a-f0-9]{40}|[a-f0-9]{64})$/.test(text(join(dir, "HEAD")))) unsafe();
}

function member(common, admin) {
  admin = directory(admin);
  if (directory(pointer(admin, "commondir")) !== common) unsafe();
  checkHead(admin);
  const link = pointer(admin, "gitdir");
  if (basename(link) !== ".git") unsafe();
  const root = directory(dirname(link));
  if (directory(pointer(root, ".git", "gitdir: ")) !== admin) unsafe();
  return root;
}

export function worktreeFamily(root) {
  try {
    if (["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"]
      .some(key => process.env[key] !== undefined)) return null;
    root = directory(root);
    const marker = join(root, ".git");
    const linked = stat(marker)?.isFile();
    const admin = linked ? directory(pointer(root, ".git", "gitdir: ")) : directory(marker);
    const common = linked ? directory(pointer(admin, "commondir")) : admin;
    if (basename(common) !== ".git" || stat(join(common, "commondir"))) return null;
    const main = directory(dirname(common));
    checkHead(common);
    directory(join(common, "objects"));
    directory(join(common, "refs"));
    const config = text(join(common, "config"), 1024 * 1024);
    if (!/^\s*\[core\]/im.test(config) || /^\s*(?:worktree\s*=|bare\s*=\s*(?:true|yes|on|1)\b)/im.test(config)) return null;

    const registry = join(common, "worktrees");
    const members = [main];
    if (stat(registry)) {
      directory(registry);
      if (linked && dirname(admin) !== registry) return null;
      for (const id of readdirSync(registry)) {
        try { members.push(member(common, join(registry, id))); }
        catch { /* An absent or stale sibling cannot confer authority. */ }
      }
    }
    return members.includes(root) ? { common, main, members } : null;
  } catch {
    return null;
  }
}
