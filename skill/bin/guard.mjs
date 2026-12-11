// Destructive-command guard, phase 1: classifies a shell command as "ok" or "warn" without running it.
// Nothing here deletes or kills anything; the only file-system access is lstat/realpath/readdir on the targets.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve, win32, posix } from "node:path";
import { spawnSync } from "node:child_process";

export const GUARD_PATHS_SCHEMA = "pathos-guard-paths-v1";
const SCAN_LIMIT = 5000;

export const GUARD_PROMPT_BLOCK = [
  "O que o agente pode apagar ou matar (guarda PATHOS):",
  "- Apague só dentro do worktree da missão. Antes de `rm -rf`, `Remove-Item -Recurse`, `rmdir /s` ou `shutil.rmtree`, confira que o alvo não é junção/symlink nem contém uma, e não fica fora do worktree.",
  "- Junção ou symlink: remova só o link, sem seguir (`cmd /c rmdir <link>` sem /s, `Remove-Item <link>` sem -Recurse, `unlink <link>`).",
  "- Não toque em caminhos protegidos (`.toolchain`, `tc-*`, backups, perfil do usuário, catálogo do PATHOS). Não use `git clean -x` nem `git worktree remove --force`.",
  "- Mate processos só pelo PID que você iniciou (`taskkill /PID <pid>`, `kill <pid>`); nunca `taskkill /IM`, `taskkill /FI`, `pkill -f` ou `killall`.",
  "- Na dúvida, rode `pathos guard check \"<comando>\"` antes.",
].join("\n");

const ADVICE = {
  link: "O alvo passa por uma junção/symlink: remova só o link sem seguir (`cmd /c rmdir <link>` sem /s, `Remove-Item <link>` sem -Recurse, `unlink <link>`).",
  "contains-link": "O alvo contém junção/symlink: remova primeiro cada link sem seguir e só depois apague a pasta.",
  "outside-worktree": "Apague só dentro do worktree da missão; o que está fora pertence a outra frente.",
  protected: "Caminho protegido: não apague; peça ao delegador. Veja `pathos guard paths list`.",
  unresolved: "Alvo não resolvido (variável ou expressão): resolva o caminho, confira com `pathos guard check` e apague pelo caminho literal.",
  "git-clean-x": "`git clean -x` apaga ignorados (toolchain, caches, .env): use `git clean -fdn` para ver e apague só o que for da missão.",
  "kill-broad": "Mate só pelo PID que você iniciou (`taskkill /PID <pid>`, `kill <pid>`, `Stop-Process -Id <pid>`).",
  "worktree-force": "Sem --force: `git worktree remove <dir>` recusa quando há mudanças; confira o alvo antes.",
};

const REASON = {
  link: "alvo resolvido passa por junção/symlink",
  "contains-link": "alvo contém junção/symlink",
  "outside-worktree": "alvo fora do worktree da missão",
  protected: "alvo dentro de caminho protegido",
  unresolved: "alvo de apagamento recursivo não pôde ser resolvido",
  "git-clean-x": "git clean com -x e -d apaga também arquivos ignorados",
  "kill-broad": "mata processos por nome/filtro, não por PID",
  "kill-narrow": "mata por padrão estreito (palavra específica mais porta/arquivo); confira que só pega o seu processo",
};

// ---------- tokenizer ----------

export function splitSegments(command, platform = process.platform) {
  const segments = [];
  let tokens = [];
  let cur = "";
  let has = false;
  let quote = null;
  const s = String(command ?? "");
  const push = () => { if (has) tokens.push(cur); cur = ""; has = false; };
  const endSegment = () => { push(); if (tokens.length) segments.push(tokens); tokens = []; };
  // cmd /c is Windows syntax on any host: its backslashes are path separators, not escapes.
  const posixEscapes = () => platform !== "win32" && !/^cmd(\.exe)?$/i.test(tokens[0] ?? "");
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && posixEscapes() && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === "\\")) cur += s[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (ch === "\\" && posixEscapes() && i + 1 < s.length) { cur += s[++i]; has = true; continue; }
    if (ch === ";" || ch === "\n" || ch === "\r" || ch === "|" || ch === "&") {
      endSegment();
      continue;
    }
    if (/\s/.test(ch)) { push(); continue; }
    cur += ch;
    has = true;
  }
  endSegment();
  return segments;
}

// ---------- paths ----------

function pathApi(platform) {
  return platform === "win32" ? win32 : posix;
}

// Git Bash forms on Windows: /d/x -> D:/x, /tmp/x -> the OS temp folder.
export function tempBase(env = process.env) {
  return env.TEMP || env.TMP || env.TMPDIR || tmpdir();
}

export function translatePath(p, platform = process.platform, env = process.env) {
  const v = String(p ?? "");
  if (platform !== "win32") return v;
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(v);
  if (m) return `${m[1].toUpperCase()}:${m[2] ?? "/"}`;
  if (/^\/tmp(\/|$)/i.test(v)) return tempBase(env) + v.slice(4);
  return v;
}

const ENV_EXPAND = ["TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA"];
const MKTEMP_RX = /^(\$\(|`)\s*mktemp\b/;

// Expands variables defined earlier in the same command plus a few well-known env vars.
export function expandVars(raw, vars = {}, env = process.env) {
  const look = (name) => {
    if (Object.prototype.hasOwnProperty.call(vars, name)) return vars[name];
    const key = ENV_EXPAND.find((k) => k.toLowerCase() === name.toLowerCase());
    return key && env[key] ? env[key] : null;
  };
  return String(raw)
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (m, n) => look(n) ?? m)
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, n) => look(n) ?? m)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, n) => look(n) ?? m)
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (m, n) => look(n) ?? m);
}

function tempRoots(env, platform) {
  const list = [tempBase(env), env.TMP, env.TMPDIR, tmpdir(), platform === "win32" ? null : "/tmp"].filter(Boolean);
  return [...new Set(list.map((p) => realResolve(resolve(p))))];
}

// A path strictly under temp root t is scratch, unless the worktree also lives in t under the same top folder
// (a test fixture: its siblings belong to it). On POSIX /tmp holds both fixtures and agent scratch.
function inTempScratch(t, path, worktreeRoot, platform) {
  if (!isInside(t, path, platform) || norm(t, platform) === norm(path, platform)) return false;
  if (!worktreeRoot) return true;
  const wt = realResolve(resolve(worktreeRoot));
  if (!isInside(t, wt, platform)) return true;
  const api = pathApi(platform);
  const top = (p) => { const head = api.relative(t, p).split(/[\\/]+/)[0]; return platform === "win32" ? head.toLowerCase() : head; };
  return top(wt) !== top(path);
}

export function findRepoRoot(dir) {
  let cur = resolve(dir);
  for (;;) {
    if (existsSync(join(cur, ".git"))) return cur;
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

function norm(p, platform) {
  const api = pathApi(platform);
  let out = api.resolve(p);
  if (platform === "win32") out = out.toLowerCase();
  return out.replace(/[\\/]+$/, "") || out;
}

function isInside(parent, child, platform) {
  const a = norm(parent, platform);
  const b = norm(child, platform);
  const s = pathApi(platform).sep;
  return b === a || b.startsWith(a.endsWith(s) ? a : a + s);
}

function safeLstat(p) {
  try { return lstatSync(p); } catch { return null; }
}

// Resolves links on the existing prefix and keeps the rest literal.
function realResolve(p) {
  let cur = p;
  const rest = [];
  for (let guard = 0; guard < 256; guard += 1) {
    try {
      const real = realpathSync.native(cur);
      return rest.length ? join(real, ...rest.reverse()) : real;
    } catch {
      const parent = dirname(cur);
      if (parent === cur) return p;
      rest.push(cur.slice(parent.length).replace(/^[\\/]+/, ""));
      cur = parent;
    }
  }
  return p;
}

function ancestorsOf(p) {
  const out = [];
  let cur = p;
  for (;;) {
    out.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return out;
}

// System links above the temp and home roots (macOS /var -> /private/var, /tmp -> /private/tmp)
// are part of every path under those roots; they do not redirect a delete to somewhere unexpected.
let systemLinks = null;
function isSystemLink(p) {
  if (!systemLinks) {
    systemLinks = new Set();
    for (const root of [tmpdir(), homedir(), process.platform === "win32" ? null : "/tmp"]) {
      if (!root) continue;
      for (const a of ancestorsOf(resolve(root))) if (safeLstat(a)?.isSymbolicLink()) systemLinks.add(a);
    }
  }
  return systemLinks.has(p);
}

// First link found walking from the root down to the target itself, skipping system links above temp/home.
function linkInChain(target) {
  for (const p of ancestorsOf(target).reverse()) {
    if (safeLstat(p)?.isSymbolicLink() && !isSystemLink(p)) return p;
  }
  return null;
}

export function scanForLinks(dir, nameMatchers = [], skipNames = null) {
  const found = { link: null, protectedName: null, truncated: false };
  const st = safeLstat(dir);
  if (!st || !st.isDirectory() || st.isSymbolicLink()) return found;
  const stack = [dir];
  let seen = 0;
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      seen += 1;
      if (seen > SCAN_LIMIT) { found.truncated = true; return found; }
      const full = join(cur, entry.name);
      if (entry.isSymbolicLink()) { found.link = full; return found; }
      if (!found.protectedName && nameMatchers.some((m) => m(entry.name))) found.protectedName = full;
      if (entry.isDirectory() && !(skipNames && skipNames.has(entry.name.toLowerCase()))) stack.push(full);
    }
  }
  return found;
}

function globToRegex(glob) {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

// ---------- protected paths ----------

export function guardHome(env = process.env) {
  return resolve(env.PATHOS_MEMORY_HOME || join(env.LOCALAPPDATA || homedir(), ".pathos", "memory"));
}

export function guardPathsFile(env = process.env) {
  if (env.PATHOS_GUARD_PATHS && String(env.PATHOS_GUARD_PATHS).trim()) return resolve(String(env.PATHOS_GUARD_PATHS).trim());
  return join(guardHome(env), "guard", "paths.json");
}

export const DEFAULT_PROTECTED_NAMES = [".toolchain", "tc-*", "backup", "backups", "*-backup", "*_backup", "*.bak"];

export function defaultProtectedPaths(env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir();
  return [
    ...DEFAULT_PROTECTED_NAMES.map((pattern) => ({ pattern, kind: "name", source: "padrão" })),
    { pattern: home, kind: "root", source: "padrão (perfil do usuário)" },
    { pattern: guardHome(env), kind: "path", source: "padrão (catálogo do PATHOS)" },
  ];
}

export function readUserProtectedPaths(env = process.env) {
  const file = guardPathsFile(env);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed?.paths) ? parsed.paths.filter((p) => typeof p === "string" && p.trim()) : [];
  } catch {
    return [];
  }
}

function writeUserProtectedPaths(paths, env) {
  const file = guardPathsFile(env);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ schema: GUARD_PATHS_SCHEMA, paths }, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
  return file;
}

export function userEntry(value) {
  const v = String(value).trim();
  return /[\\/]/.test(v) || isAbsolute(v) ? { pattern: resolve(v), kind: "path", source: "usuário" } : { pattern: v, kind: "name", source: "usuário" };
}

export function loadProtectedPaths(env = process.env) {
  return [...defaultProtectedPaths(env), ...readUserProtectedPaths(env).map(userEntry)];
}

export function addProtectedPath(value, env = process.env) {
  const v = String(value ?? "").trim();
  if (!v) throw new Error("Uso: pathos guard paths add <caminho|nome-ou-glob>");
  const stored = userEntry(v).pattern;
  const current = readUserProtectedPaths(env);
  if (!current.includes(stored)) current.push(stored);
  return { file: writeUserProtectedPaths(current, env), paths: current };
}

export function removeProtectedPath(value, env = process.env) {
  const v = String(value ?? "").trim();
  const stored = userEntry(v).pattern;
  const current = readUserProtectedPaths(env);
  const next = current.filter((p) => p !== v && p !== stored);
  if (next.length === current.length) throw new Error(`Não estava na lista do usuário: ${v}`);
  return { file: writeUserProtectedPaths(next, env), paths: next };
}

function normalizeProtected(list) {
  return (list ?? []).map((entry) => (typeof entry === "string" ? userEntry(entry) : entry));
}

// ---------- rules ----------

const RM_NAMES = new Set(["rm", "remove-item", "ri", "del", "erase", "rd", "rmdir"]);
const PS_VALUE_FLAGS = new Set(["-filter", "-include", "-exclude", "-credential", "-stream"]);
const WRAPPERS = new Set(["sudo", "env", "command", "nohup", "time", "exec"]);

function baseName(token) {
  return token.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.exe$/, "");
}

function recursiveDeleteTargets(tokens) {
  const name = baseName(tokens[0]);
  if (!RM_NAMES.has(name)) return null;
  const args = tokens.slice(1);
  let recursive = false;
  const targets = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    const low = a.toLowerCase();
    if ((name === "rmdir" || name === "rd") && /^\/[sq]$/i.test(a)) { if (/^\/s$/i.test(a)) recursive = true; continue; }
    if (low === "--recursive" || /^-rec(u(r(s(e)?)?)?)?$/.test(low)) { recursive = true; continue; }
    if (low === "--") continue;
    if (/^-[a-z]+$/i.test(a) && !a.startsWith("--") && a.length <= 4 && /r/i.test(a) && name === "rm") { recursive = true; continue; }
    if (PS_VALUE_FLAGS.has(low)) { i += 1; continue; }
    if (low === "-path" || low === "-literalpath") { if (args[i + 1] !== undefined) targets.push(args[i + 1]); i += 1; continue; }
    if (a.startsWith("-")) continue;
    targets.push(...a.split(",").filter(Boolean));
  }
  return recursive ? targets : null;
}

function rmtreeTargets(tokens) {
  const name = baseName(tokens[0]);
  if (!/^(python[0-9.]*|py|pythonw)$/.test(name)) return null;
  const ci = tokens.findIndex((t) => t === "-c");
  if (ci < 0 || tokens[ci + 1] === undefined) return null;
  const code = tokens.slice(ci + 1).join(" ");
  if (!/shutil\.rmtree\s*\(|\brmtree\s*\(/.test(code)) return null;
  const targets = [];
  const re = /rmtree\s*\(\s*(?:[rRbBuU]{0,2})(['"])(.*?)\1/g;
  let m;
  while ((m = re.exec(code))) targets.push(m[2]);
  const calls = (code.match(/rmtree\s*\(/g) ?? []).length;
  return { targets, unresolved: calls > targets.length };
}

function worktreeForceTargets(tokens) {
  if (baseName(tokens[0]) !== "git") return null;
  const wi = tokens.indexOf("worktree");
  if (wi < 0 || tokens[wi + 1] !== "remove") return null;
  const rest = tokens.slice(wi + 2);
  if (!rest.some((t) => t === "--force" || t === "-f" || /^-f+$/.test(t))) return null;
  return rest.filter((t) => !t.startsWith("-"));
}

function isGitCleanX(tokens) {
  if (baseName(tokens[0]) !== "git") return false;
  const ci = tokens.indexOf("clean");
  if (ci < 0) return false;
  const flags = tokens.slice(ci + 1).filter((t) => /^-[a-zA-Z]+$/.test(t)).join("");
  if (flags.includes("n") || tokens.includes("--dry-run")) return false;
  const force = flags.includes("f") || tokens.includes("--force");
  return force && /x/i.test(flags);
}

export function isBroadKill(tokens) {
  const name = baseName(tokens[0]);
  const low = tokens.map((t) => t.toLowerCase());
  if (name === "taskkill") return low.some((t) => t === "/im" || t === "/fi" || t === "-im" || t === "-fi");
  if (name === "killall" || (name === "pkill" && low.slice(1).some((t) => /^-[a-z]*f/.test(t) || t === "--full"))) {
    const pattern = tokens.slice(1).filter((t) => !t.startsWith("-")).join(" ");
    return isNarrowPattern(pattern) ? "narrow" : true;
  }
  if (name === "stop-process" || name === "spps") return low.some((t) => t === "-name" || t === "-processname");
  return false;
}

// Narrow = literal pattern (no regex wildcards) with a specific word plus a port or a file/path.
export function isNarrowPattern(pattern) {
  const p = String(pattern ?? "").trim();
  if (!p || /[*?[\]^$|\\()+{}]/.test(p)) return false;
  const words = p.split(/\s+/).filter(Boolean);
  if (words.length < 2) return false;
  const anchor = (w) => /^:?\d{2,5}$/.test(w) || /[:=]\d{2,5}$/.test(w) || /\//.test(w) || /^[\w.-]+\.[a-z0-9]{1,5}$/i.test(w);
  return words.some(anchor) && words.some((w) => /[a-z]{3,}/i.test(w) && !/^:?\d+$/.test(w));
}

function unwrap(tokens) {
  let t = tokens;
  while (t.length && (WRAPPERS.has(baseName(t[0])) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]))) t = t.slice(1);
  if (!t.length) return { tokens: t };
  const name = baseName(t[0]);
  if (name === "cmd") {
    const ci = t.findIndex((x) => /^\/\/?[ck]$/i.test(x));
    if (ci >= 0) return { inner: t.slice(ci + 1).join(" "), windows: true };
  }
  if (["bash", "sh", "zsh", "dash"].includes(name)) {
    const ci = t.findIndex((x) => /^-[a-z]*c$/.test(x));
    if (ci >= 0 && t[ci + 1] !== undefined) return { inner: t[ci + 1] };
  }
  if (name === "pwsh" || name === "powershell") {
    const ci = t.findIndex((x) => /^-(c|command)$/i.test(x));
    if (ci >= 0) return { inner: t.slice(ci + 1).join(" ") };
  }
  return { tokens: t };
}

function finding(rule, target, extra = "") {
  return { rule, target: target ?? null, reason: REASON[rule] + (extra ? ` (${extra})` : ""), advice: ADVICE[rule] };
}

// The agent's own scratch: names mb-*, tmp-*, scratch/scratchpad, a drive-root tmp folder (D:\\tmp) or the OS temp
// folder. A repository under an mb-*/tmp-* name is not scratch (another worktree may be named so).
const SCRATCH_NAME_RX = /^(mb-.+|tmp-.+|scratch|scratchpad)$/i;
function scratchReason(path, platform, env, worktreeRoot = null) {
  const realPath = isAbsolute(path) ? realResolve(path) : path; // 8.3 short names (RUNNER~1) and /var -> /private/var
  if (tempRoots(env, platform).some((t) => norm(t, platform) === norm(path, platform) || norm(t, platform) === norm(realPath, platform))) return null; // the temp root itself
  const parts = String(path).split(/[\\/]+/).filter(Boolean);
  const named = parts.find((p) => SCRATCH_NAME_RX.test(p));
  const driveTmp = platform === "win32" && /^[a-z]:$/i.test(parts[0] ?? "") && /^(tmp|temp)$/i.test(parts[1] ?? "");
  // TEMP counts only when the worktree itself is not in TEMP (tests and fixtures live there).
  const inTemp = isAbsolute(path) && tempRoots(env, platform).some((t) => inTempScratch(t, realPath, worktreeRoot, platform));
  if (!named && !driveTmp && !inTemp) return null;
  // A repository under a scratch name may be another agent's worktree; under tmp/TEMP it is a test fixture.
  if (!driveTmp && !inTemp && isAbsolute(path) && (existsSync(join(path, ".git")) || findRepoRoot(path))) return null;
  return named ? `rascunho do agente (${named})` : driveTmp ? "rascunho do agente (pasta tmp na raiz do disco)" : "rascunho do agente (pasta TEMP)";
}

function protectedNameIn(path, protectedPaths) {
  const parts = String(path).split(/[\\/]+/).filter(Boolean);
  return protectedPaths.some((e) => e.kind === "name" && parts.some((part) => globToRegex(e.pattern).test(part)));
}

// Loop variables (for x in a b; foreach($x in 'a','b')) expand to each listed value, at most 16 combinations.
function loopVariants(text, loops) {
  let variants = [text];
  for (const [name, values] of Object.entries(loops ?? {})) {
    if (!new RegExp(`\\$\\{?${name}\\b`).test(text)) continue;
    variants = variants.flatMap((v) => values.map((value) => expandVars(v, { [name]: value }, {})));
    if (variants.length > 16) return null;
  }
  return variants.length > 1 || variants[0] !== text ? variants : null;
}

function checkTarget(raw, ctx) {
  const { cwd, worktreeRoot, protectedPaths, platform, env } = ctx;
  const substituted = expandVars(raw, ctx.vars ?? {}, env);
  const variants = loopVariants(substituted, ctx.loops);
  if (variants) {
    const seen = new Set();
    return variants.flatMap((v) => checkTarget(v, { ...ctx, loops: {} }).map((f) => ({ ...f, target: raw })))
      .filter((f) => { const k = `${f.rule}|${f.level ?? "warn"}|${f.reason}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  if (/[$%`]|^~[^\\/]|\$\(/.test(substituted)) {
    if (ctx.linkSweeps?.some((s) => s.raw === raw)) {
      return [{ ...finding("unresolved", raw, "o mesmo comando remove antes as junções deste alvo"), level: "note", confidence: "baixo" }];
    }
    const literalPart = substituted.replace(/\$\{?[A-Za-z_][A-Za-z0-9_]*\}?.*$/s, "x");
    const why = !protectedNameIn(substituted, protectedPaths) && scratchReason(resolve(cwd, translatePath(literalPart, platform, env)), platform, env, worktreeRoot);
    return [why ? { ...finding("unresolved", raw, why), level: "note", confidence: "baixo" } : finding("unresolved", raw)];
  }
  const home = env.USERPROFILE || env.HOME || homedir();
  const expanded = translatePath(substituted === "~" ? home : substituted.replace(/^~(?=[\\/])/, home), platform, env);
  const literal = resolve(cwd, expanded.replace(/[*?].*$/, "") || ".");
  const real = realResolve(literal);
  const out = [];

  const link = linkInChain(literal);
  if (link) out.push(finding("link", raw, link));

  // Scratch space under the OS temp folder belongs to nobody's worktree, unless the worktree itself lives there.
  const temps = tempRoots(env, platform);
  const inTemp = temps.some((t) => inTempScratch(t, real, worktreeRoot, platform));

  if (worktreeRoot && !inTemp) {
    const realRoot = realResolve(resolve(worktreeRoot));
    if (!isInside(realRoot, real, platform) || !isInside(resolve(worktreeRoot), literal, platform)) {
      if (ctx.scratchRoot && isInside(ctx.scratchRoot, literal, platform) && isInside(realResolve(ctx.scratchRoot), real, platform)
        && norm(ctx.scratchRoot, platform) !== norm(literal, platform)) {
        out.push({ ...finding("outside-worktree", raw, `${real}; dentro da pasta de rascunho do cd`), level: "note", confidence: "baixo" });
      } else {
        const why = scratchReason(literal, platform, env, worktreeRoot);
        out.push(why ? { ...finding("outside-worktree", raw, `${real}; ${why}`), level: "note", confidence: "baixo" } : finding("outside-worktree", raw, real));
      }
    }
  }

  const insideRoot = worktreeRoot && isInside(realResolve(resolve(worktreeRoot)), real, platform);
  const nameMatchers = [];
  for (const entry of protectedPaths) {
    if (entry.kind === "name") {
      const rx = globToRegex(entry.pattern);
      nameMatchers.push((n) => rx.test(n));
      const rel = insideRoot ? real.slice(realResolve(resolve(worktreeRoot)).length) : real;
      if (rel.split(/[\\/]+/).filter(Boolean).some((part) => rx.test(part))) { out.push(finding("protected", raw, entry.pattern)); break; }
    } else if (entry.kind === "root") {
      if (isInside(real, entry.pattern, platform) || isInside(real, realResolve(resolve(entry.pattern)), platform)) { out.push(finding("protected", raw, entry.source)); break; }
    } else if (entry.kind === "path") {
      const p = realResolve(resolve(entry.pattern));
      if (isInside(p, real, platform) || isInside(real, p, platform)) { out.push(finding("protected", raw, entry.source)); break; }
    }
  }

  if (!link) {
    const scan = scanForLinks(literal, nameMatchers);
    const swept = scan.link && (ctx.linkSweeps ?? []).some((s) => s.raw === raw || (s.path && isInside(s.path, scan.link, platform)));
    if (swept) out.push({ ...finding("contains-link", raw, `${scan.link}; o mesmo comando remove antes esta junção sem seguir`), level: "note", confidence: "baixo" });
    else if (scan.link) out.push(finding("contains-link", raw, scan.link));
    else if (scan.protectedName && !out.some((f) => f.rule === "protected")) out.push(finding("protected", raw, scan.protectedName));
  }
  return out;
}

const SHELL_KEYWORDS = new Set(["do", "then", "else", "elif", "{", "(", "!", "export", "local", "declare", "readonly"]);
const CD_NAMES = new Set(["cd", "chdir", "set-location", "sl", "pushd", "push-location"]);
const ASSIGN_RX = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;

function stripKeywords(seg) {
  let t = seg;
  while (t.length) {
    if (SHELL_KEYWORDS.has(t[0])) { t = t.slice(1); continue; }
    if (t[0].startsWith("(") && t[0].length > 1) { t = [t[0].slice(1), ...t.slice(1)]; continue; }
    break;
  }
  return t;
}

// Records VAR=value (bash) and $VAR = value (PowerShell) so later segments can resolve $VAR.
function recordAssignments(tokens, ctx) {
  if (tokens.length >= 3 && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(tokens[0]) && tokens[1] === "=") {
    ctx.vars[tokens[0].slice(1)] = expandVars(tokens.slice(2).join(" "), ctx.vars, ctx.env);
    return true;
  }
  const ps = /^\$([A-Za-z_][A-Za-z0-9_]*)=(.+)$/s.exec(tokens[0] ?? "");
  if (ps && tokens.length === 1) { ctx.vars[ps[1]] = expandVars(ps[2], ctx.vars, ctx.env); return true; }
  let i = 0;
  while (i < tokens.length) {
    const m = ASSIGN_RX.exec(tokens[i]);
    if (!m) break;
    ctx.vars[m[1]] = MKTEMP_RX.test(m[2]) ? join(tempBase(ctx.env), "pathos-guard-mktemp") : expandVars(m[2], ctx.vars, ctx.env);
    i += 1;
  }
  return i > 0;
}

function applyCd(tokens, ctx) {
  if (!CD_NAMES.has(baseName(tokens[0]))) return false;
  const args = tokens.slice(1);
  const pi = args.findIndex((a) => /^-(literal)?path$/i.test(a));
  const raw = pi >= 0 ? args[pi + 1] : args.find((a) => !a.startsWith("-"));
  if (!raw) return true;
  const value = translatePath(expandVars(raw, ctx.vars, ctx.env), ctx.platform, ctx.env);
  if (/[$%`]/.test(value)) return true;
  const home = ctx.env.USERPROFILE || ctx.env.HOME || homedir();
  ctx.cwd = resolve(ctx.cwd, value === "~" ? home : value.replace(/^~(?=[\\/])/, home));
  // Without an explicit mission worktree, a cd into another repository makes that repository the worktree.
  if (!ctx.fixedWorktree && !(ctx.worktreeRoot && isInside(ctx.worktreeRoot, ctx.cwd, ctx.platform))) {
    const repo = findRepoRoot(ctx.cwd);
    if (repo) ctx.worktreeRoot = repo;
    else if (isScratchDir(ctx.cwd, ctx)) ctx.scratchRoot = ctx.cwd;
  }
  return true;
}

// A folder outside any repository that the command cd'd into is treated as the agent's scratch space,
// unless it is a drive root, the user profile (or above), protected, or holds repositories as direct children.
function isScratchDir(dir, ctx) {
  const api = pathApi(ctx.platform);
  if (api.dirname(dir) === dir) return false;
  const home = ctx.env.USERPROFILE || ctx.env.HOME || homedir();
  if (isInside(dir, home, ctx.platform)) return false;
  if (ctx.protectedPaths.some((e) => e.kind === "name" && dir.split(/[\\/]+/).some((part) => globToRegex(e.pattern).test(part)))) return false;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  return !entries.some((e) => e.isDirectory() && existsSync(join(dir, e.name, ".git")));
}

const LITERAL_VALUE_RX = /^[^$`*?%(){}]+$/;
// `for x in a b c` (bash) and `foreach($x in 'a','b'){ ...` (PowerShell): keeps the literal values; returns the rest.
function recordLoop(seg, ctx) {
  if (seg[0] === "for" && seg[2] === "in" && seg.length > 3) {
    const values = seg.slice(3);
    if (values.every((v) => LITERAL_VALUE_RX.test(v))) ctx.loops = { ...ctx.loops, [seg[1]]: values };
    return [];
  }
  const m = /^foreach\s*\(\$([A-Za-z_][A-Za-z0-9_]*)$/i.exec(seg[0] ?? "");
  if (m && seg[1]?.toLowerCase() === "in" && seg[2]) {
    const end = seg.findIndex((t, i) => i >= 2 && /\)\s*\{?$/.test(t));
    const list = seg.slice(2, end < 0 ? 3 : end + 1).join("").replace(/\)\s*\{?$/, "").split(",").filter(Boolean);
    if (list.length && list.every((v) => LITERAL_VALUE_RX.test(v))) ctx.loops = { ...ctx.loops, [m[1]]: list };
    return seg.slice((end < 0 ? 2 : end) + 1);
  }
  return seg;
}

// Removing links without following them is the safe form the guard asks for: `rmdir <link>` (no /s),
// `fsutil reparsepoint delete <link>`, `unlink <link>`, or a ReparsePoint listing piped to [IO.Directory]::Delete.
function recordLinkSweep(seg, ctx) {
  const name = baseName(seg[0]);
  const args = seg.slice(1).filter((a) => !a.startsWith("-") && !/^\/[qQ]$/.test(a));
  let raw = null;
  if ((name === "rmdir" || name === "rd") && !seg.some((a) => /^\/s$/i.test(a))) raw = args[0];
  else if (name === "unlink") raw = args[0];
  else if (name === "fsutil" && seg[1]?.toLowerCase() === "reparsepoint" && seg[2]?.toLowerCase() === "delete") raw = seg[3];
  else if (/^(get-childitem|gci|ls|dir)$/.test(name) && seg.some((a) => /reparsepoint/i.test(a)) && /Directory\]::Delete|\.Delete\(\)/i.test(ctx.fullText ?? "")) {
    raw = seg.slice(1).find((a, i, all) => !a.startsWith("-") && !/^-/.test(all[i - 1] ?? "") );
  }
  if (!raw) return;
  const value = translatePath(expandVars(raw, ctx.vars, ctx.env), ctx.platform, ctx.env);
  const path = /[$%`]/.test(value) ? null : resolve(ctx.cwd, value);
  (ctx.linkSweeps ??= []).push({ raw, path }); // shared with nested cmd /c and bash -c contexts
}

function classifySegments(segments, ctx, depth) {
  const findings = [];
  for (const rawSeg of segments) {
    let seg = stripKeywords(rawSeg);
    seg = recordLoop(seg, ctx);
    if (!seg.length) continue;
    recordLinkSweep(seg, ctx);
    recordAssignments(seg, ctx);
    if (applyCd(seg, ctx)) continue;
    const u = unwrap(seg);
    if (u.inner !== undefined) {
      if (depth < 4) findings.push(...classifySegments(splitSegments(u.windows && ctx.platform !== "win32" ? u.inner.replace(/\\/g, "/") : u.inner, ctx.platform), { ...ctx, vars: { ...ctx.vars } }, depth + 1));
      continue;
    }
    const tokens = u.tokens;
    if (!tokens.length) continue;
    if (isGitCleanX(tokens)) findings.push(finding("git-clean-x", null));
    const kill = isBroadKill(tokens);
    if (kill === "narrow") findings.push({ ...finding("kill-narrow", null), level: "note", confidence: "baixo" });
    else if (kill) findings.push(finding("kill-broad", null));
    if (ctx.scanScripts) findings.push(...ctx.scanScripts(tokens, ctx));
    const rm = recursiveDeleteTargets(tokens);
    if (rm) for (const target of rm) findings.push(...checkTarget(target, ctx));
    const py = rmtreeTargets(tokens);
    if (py) {
      if (py.unresolved) findings.push(finding("unresolved", "shutil.rmtree(...)"));
      for (const target of py.targets) findings.push(...checkTarget(target, ctx));
    }
    const wt = worktreeForceTargets(tokens);
    if (wt) for (const target of wt) findings.push(...checkTarget(target, ctx).map((f) => ({ ...f, advice: `${f.advice} ${ADVICE["worktree-force"]}` })));
  }
  return findings;
}

// Heredoc bodies are data (a file being written, a script fed to stdin), not commands of this shell.
// Each `<<TAG` becomes a token `@@heredoc<n>@@` and its body is kept aside for the script scanner.
export function extractHeredocs(command) {
  const lines = String(command ?? "").split(/\r?\n/);
  const out = [];
  const heredocs = [];
  for (let i = 0; i < lines.length; i += 1) {
    const tags = [];
    const line = lines[i].replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g, (m, q, tag) => {
      tags.push(tag);
      return ` @@heredoc${heredocs.length + tags.length - 1}@@ `;
    });
    out.push(line);
    for (const tag of tags) {
      const body = [];
      while (i + 1 < lines.length && lines[i + 1].trim() !== tag) body.push(lines[++i]);
      i += 1;
      heredocs.push(body.join("\n"));
    }
  }
  return { text: out.join("\n"), heredocs };
}

// fixedWorktree: true keeps worktreeRoot even after `cd` into another repository (use it for a mission worktree).
// scanScripts: optional (tokens, ctx) => findings hook, used by guard-scripts.mjs to read executed script files.
export function classifyCommand(command, {
  cwd = process.cwd(), worktreeRoot = null, protectedPaths = null, platform = process.platform, env = process.env,
  fixedWorktree = false, scanScripts = null,
} = {}) {
  const ctx = {
    cwd: resolve(cwd),
    worktreeRoot: worktreeRoot ? resolve(worktreeRoot) : null,
    protectedPaths: protectedPaths ? normalizeProtected(protectedPaths) : loadProtectedPaths(env),
    platform,
    env,
    vars: {},
    loops: {},
    linkSweeps: [],
    fullText: String(command ?? ""),
    fixedWorktree,
    scanScripts,
  };
  const { text, heredocs } = extractHeredocs(command);
  ctx.heredocs = heredocs;
  const findings = classifySegments(splitSegments(text, platform), ctx, 0)
    .map((f) => ({ level: "warn", ...f }));
  const warns = findings.filter((f) => f.level === "warn");
  if (!warns.length) return { verdict: "ok", rule: null, reason: null, advice: null, findings };
  const [first] = warns;
  return { verdict: "warn", rule: first.rule, reason: first.reason, advice: first.advice, findings };
}

export { checkTarget, finding, baseName, unwrap, isInside, realResolve, recursiveDeleteTargets, isGitCleanX, globToRegex };

export function gitWorktreeRoot(cwd) {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 && r.stdout.trim() ? resolve(r.stdout.trim()) : null;
}

// ---------- CLI ----------

export const GUARD_HELP = `  pathos guard check "<comando>" [--worktree <dir>] [--cwd <dir>] [--json]
  pathos guard paths [list|add <caminho|nome>|remove <caminho|nome>] [--json]
  pathos guard report --log <arquivo> [--cwd <dir>] [--worktree <dir>] [--agent <nome>] [--project <slug>] [--dry-run] [--json]

Fase 1 (modo aviso): check só classifica o texto do comando e sai sempre com 0.
O worktree padrão é a raiz Git da pasta atual (e segue um cd para outro repositório;
--worktree fixa). Scripts executados (python x.py, node, bash, pwsh -File, cmd /c x.bat)
são lidos sem rodar: só confiança alta avisa, média/baixa saem como nota.
report lê o log de um agente e grava cada aviso alto no inbox do delegador (só aviso).
O pool faz isso sozinho ao fim de cada rodada (PATHOS_GUARD_INBOX=0 desliga).
A lista do usuário fica em <home do PATHOS>/guard/paths.json (PATHOS_GUARD_PATHS muda o arquivo).`;

function parseGuardArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if ((a === "--worktree" || a === "--cwd") && argv[i + 1] !== undefined) { out[a.slice(2)] = argv[i + 1]; i += 1; }
    else if (a.startsWith("--worktree=")) out.worktree = a.slice(11);
    else if (a.startsWith("--cwd=")) out.cwd = a.slice(6);
    else out._.push(a);
  }
  return out;
}

export function formatVerdict(result) {
  const lines = result.findings.map((f) => {
    const head = `${f.level === "note" ? "nota" : "AVISO"} [${f.rule}]${f.confidence ? ` (${f.confidence})` : ""}${f.target ? ` ${f.target}` : ""}: ${f.reason}`;
    return f.level === "note" ? head : `${head}\n  forma certa: ${f.advice}`;
  });
  if (result.verdict === "ok") return ["ok: nenhuma regra da guarda disparou.", ...lines].join("\n");
  return lines.join("\n");
}

export function runGuardCli(rawArgv, cwd = process.cwd(), env = process.env, { out = console.log, scanScripts = null } = {}) {
  const [sub, ...rest] = rawArgv;
  const args = parseGuardArgs(rest);
  if (!sub || sub === "help" || sub === "--help" || sub === "-h" || args.help) { out(GUARD_HELP); return 0; }
  if (sub === "check") {
    const command = args._.join(" ");
    if (!command.trim()) throw new Error(`Faltou o comando.\n${GUARD_HELP}`);
    const base = resolve(cwd, args.cwd ?? ".");
    // The .git walk gives the same top level as `git rev-parse` without spawning git (latency budget).
    const worktreeRoot = args.worktree ? resolve(cwd, args.worktree) : findRepoRoot(base);
    const result = classifyCommand(command, { cwd: base, worktreeRoot, env, fixedWorktree: Boolean(args.worktree), scanScripts });
    out(args.json ? JSON.stringify({ ...result, worktreeRoot, mode: "warn" }, null, 2) : formatVerdict(result));
    return 0;
  }
  if (sub === "paths") {
    const [action = "list", value] = args._;
    if (action === "list") {
      const entries = loadProtectedPaths(env);
      out(args.json ? JSON.stringify({ file: guardPathsFile(env), entries }, null, 2)
        : [`Arquivo do usuário: ${guardPathsFile(env)}`, ...entries.map((e) => `${e.kind}\t${e.pattern}\t(${e.source})`)].join("\n"));
      return 0;
    }
    if (action === "add" || action === "remove") {
      const result = action === "add" ? addProtectedPath(value, env) : removeProtectedPath(value, env);
      out(args.json ? JSON.stringify(result, null, 2) : `${action === "add" ? "Protegido" : "Removido"}: ${value}\nArquivo: ${result.file}`);
      return 0;
    }
  }
  throw new Error(GUARD_HELP);
}

