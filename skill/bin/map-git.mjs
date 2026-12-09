import { execFileSync } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

const REPO_TIMEOUT_MS = 30_000;
const GIT_MAX_BYTES = 32 * 1024 * 1024;
const DAY_MS = 86_400_000;
const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
};
for (const key of [
  "GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]) delete GIT_ENV[key];

function git(path, args, timeout) {
  try {
    if (timeout <= 0) throw Object.assign(new Error(), { code: "ETIMEDOUT" });
    return execFileSync("git", [
      "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
      "-c", "log.showSignature=false", "-C", path, ...args,
    ], { timeout, maxBuffer: GIT_MAX_BYTES, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true, env: GIT_ENV });
  } catch (error) {
    const stderr = String(error.stderr ?? "");
    let reason = "falha do Git";
    if (error.code === "ETIMEDOUT") reason = "tempo limite do repositório";
    else if (error.code === "ENOBUFS") reason = "saída do Git acima do limite";
    else if (error.code === "ENOENT") reason = "Git indisponível";
    else if (/not a git repository:/i.test(stderr)) reason = "metadados Git inválidos";
    else if (/not a git repository/i.test(stderr)) reason = "sem repositório Git";
    else if (/dubious ownership/i.test(stderr)) reason = "propriedade do repositório não confiável para o Git";
    else if (/cannot change to/i.test(stderr)) reason = "pasta inacessível";
    else if (/bad object|missing|unable to read tree|not a valid object|could not read|failed to traverse parents/i.test(stderr)) reason = "objeto Git indisponível";
    else if (!stderr && error.status === 1) reason = "ref local ausente";
    throw Object.assign(new Error(reason), { command: args[0], reason });
  }
}

export function mapGitRepo(timeout = REPO_TIMEOUT_MS) {
  // One cumulative wall-clock budget for every invocation on the same common Git directory.
  let remaining = timeout;
  return (path, ...args) => {
    const started = performance.now();
    try {
      return git(path, args, Math.ceil(remaining));
    } finally {
      remaining -= performance.now() - started;
    }
  };
}

export function pathKey(path) {
  const slash = path.replaceAll("\\", "/");
  return /^(?:[a-z]:|\/\/)/i.test(slash) ? slash.toLowerCase() : slash;
}

export function lineHead(path) {
  return git(path, ["rev-parse", "--verify", "HEAD"], 2000).trim();
}

function readWorktrees(output) {
  return output.split("\0\0").map((entry) => {
    const fields = entry.split("\0");
    if (!fields[0].startsWith("worktree ")) return null;
    return {
      path: fields[0].slice(9),
      bare: fields.includes("bare"),
      prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
    };
  }).filter(Boolean);
}

function lineAt(path, repo, root, now) {
  const run = repo.run.bind(null, path);
  const [commit, date, subject] = run("log", "-1", "--format=%H%x00%cI%x00%s", "HEAD", "--").trimEnd().split("\0");
  if (!commit) throw new Error("HEAD sem commit");
  const branch = run("rev-parse", "--abbrev-ref", "HEAD").trim();
  if (!repo.roots.has(commit)) repo.roots.set(commit, run("rev-list", "--max-parents=0", commit, "--").trim().split(/\s+/).sort());
  repo.shallow ??= run("rev-parse", "--is-shallow-repository").trim() === "true";
  if (repo.main === undefined) {
    const refs = run("for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/main").trim().split("\n");
    repo.main = refs.find((ref) => ref.endsWith(" refs/heads/main"))?.split(" ")[0] ?? null;
  }
  if (repo.main && !repo.mainDistances.has(commit)) repo.mainDistances.set(commit, divergence(run, repo.main, commit));
  const main = repo.mainDistances.get(commit) ?? null;
  const dirty = Boolean(run("status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=dirty"));
  return {
    path, folder: basename(path), insideRoot: [pathKey(realPath(dirname(path))), pathKey(realPath(path))].includes(pathKey(realPath(root))),
    repo: repo.path, roots: repo.roots.get(commit), shallow: repo.shallow, branch: branch === "HEAD" ? null : branch, head: commit,
    date, subject: subject ?? "", main, dirty, origin: "git",
    state: { value: now - Date.parse(date) <= 7 * DAY_MS ? "viva" : "parada", origin: "inferido" },
  };
}

export function divergence(run, base, head) {
  const [behind, ahead] = run("rev-list", "--left-right", "--count", `${base}...${head}`, "--")
    .trim().split(/\s+/).map(Number);
  return { ahead, behind };
}

// Git reports real paths; resolve ours the same way (symlinked /var, 8.3 RUNNER~1, junctions).
// A missing tail keeps its spelling under the nearest existing real ancestor.
export function realPath(path) {
  // A path foreign to this platform (D:/... on POSIX) is data, not a place to resolve.
  if (!isAbsolute(path)) return path;
  try { return realpathSync.native(path); } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

export function discoverGit(root, now, cwd) {
  const dirs = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== ".git")
    .map((entry) => resolve(root, entry.name)).sort();
  const repos = new Map();
  const candidates = new Map();
  const blind = new Map();
  const nonGit = [];
  const top = [root, ...dirs];
  for (const path of top) {
    const key = pathKey(realPath(path));
    if (candidates.has(key) || blind.has(key)) continue;
    const run = mapGitRepo();
    try {
      const [topLevel, common] = run(path, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir")
        .trimEnd().split("\n");
      // Compare real paths: temp dirs differ by symlink (/var vs /private/var) or 8.3 names (RUNNER~1).
      if (pathKey(realPath(resolve(topLevel))) !== key) {
        if (path !== root) nonGit.push({ path, folder: basename(path), origin: "inferido" });
        continue;
      }
      const repoKey = pathKey(common);
      let repo = repos.get(repoKey);
      if (!repo) {
        repo = { path: common, run, roots: new Map(), mainDistances: new Map() };
        repos.set(repoKey, repo);
        try {
          for (const tree of readWorktrees(run(path, "worktree", "list", "--porcelain", "-z"))) {
            if (tree.bare) continue;
            const worktree = realPath(resolve(tree.path));
            const treeKey = pathKey(realPath(worktree));
            if (tree.prunable) blind.set(treeKey, { path: worktree, reason: "worktree marcada prunable", origin: "git" });
            else candidates.set(treeKey, { path: worktree, repo });
          }
        } catch (error) {
          blind.set(key, { path, reason: `worktrees: ${error.message}`, origin: "git" });
        }
      }
      candidates.set(key, { path: realPath(path), repo });
    } catch (error) {
      if (error.reason === "sem repositório Git") {
        if (path !== root) nonGit.push({ path, folder: basename(path), origin: "inferido" });
      } else {
        blind.set(key, { path, reason: error.message, origin: "git" });
      }
    }
  }

  const lines = [];
  // Prefer visible rows when a common repo exhausts its time budget.
  const priority = ({ path }) => pathKey(path) === pathKey(cwd) || top.some((item) => pathKey(item) === pathKey(path)) ? 0 : 1;
  const ordered = [...candidates.values()].sort((a, b) => priority(a) - priority(b) || a.path.localeCompare(b.path));
  for (const { path, repo } of ordered) {
    try {
      lines.push(lineAt(path, repo, root, now));
    } catch (error) {
      blind.set(pathKey(path), { path, reason: `${error.command ?? "HEAD"}: ${error.message}`, origin: "git" });
    }
  }
  return { dirs, repos, lines, nonGit, blind: [...blind.values()] };
}

export function readStats(output) {
  const commits = [];
  let rows = [];
  for (const entry of output.split("\0")) {
    if (/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(entry)) {
      rows = [];
      commits.push(rows);
      continue;
    }
    if (!entry) continue;
    const hit = /^\n?(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(entry);
    if (!hit) throw new Error("numstat em formato inesperado");
    rows.push({ path: hit[3], added: Number(hit[1]) || 0, deleted: Number(hit[2]) || 0, binary: hit[1] === "-" });
  }
  return { commits, rows };
}

export function unitInputs(line, run, now, upstreamRef, problems) {
  const out = { tracked: null, history: null, base: null };
  const record = (field, operation) => {
    try {
      out[field] = operation();
    } catch (error) {
      problems.push(error.message);
    }
  };
  const paths = (output) => [...new Set(output.split("\0").filter(Boolean))];
  record("tracked", () => paths(run("ls-files", "-z", "--cached")));
  const flags = ["--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"];
  const since = new Date(now - 30 * DAY_MS).toISOString();
  record("history", () => readStats(run("log", `--since-as-filter=${since}`, "--no-merges", "--format=%x00%H", ...flags, line.head, "--")).commits);
  if (upstreamRef) record("base", () => {
    let ref;
    try {
      ref = run("rev-parse", "--verify", "--end-of-options", `${upstreamRef}^{commit}`).trim();
    } catch (error) {
      if (!/^(objeto Git indisponível|ref local ausente|falha do Git)$/.test(error.reason)) throw error;
      throw new Error(`upstream.ref ${upstreamRef}: ref não resolve no tronco`);
    }
    return {
      ref,
      delta: readStats(run("diff", ...flags, `${ref}..${line.head}`, "--")).rows,
      paths: new Set(paths(run("ls-tree", "-r", "-z", "--name-only", ref, "--"))),
      headPaths: paths(run("ls-tree", "-r", "-z", "--name-only", line.head, "--")),
    };
  });
  return out;
}
