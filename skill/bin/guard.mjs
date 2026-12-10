// Destructive-command guard, phase 1: classifies a shell command as "ok" or "warn" without running it.
// Nothing here deletes or kills anything; the only file-system access is lstat/realpath/readdir on the targets.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && platform !== "win32" && i + 1 < s.length && (s[i + 1] === '"' || s[i + 1] === "\\")) cur += s[++i];
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; has = true; continue; }
    if (ch === "\\" && platform !== "win32" && i + 1 < s.length) { cur += s[++i]; has = true; continue; }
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

// First link found walking from the root down to the target itself.
function linkInChain(target) {
  const parts = [];
  let cur = target;
  for (;;) {
    parts.push(cur);
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  for (const p of parts.reverse()) {
    if (safeLstat(p)?.isSymbolicLink()) return p;
  }
  return null;
}

function scanForLinks(dir, nameMatchers) {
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
      if (entry.isDirectory()) stack.push(full);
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

function isBroadKill(tokens) {
  const name = baseName(tokens[0]);
  const low = tokens.map((t) => t.toLowerCase());
  if (name === "taskkill") return low.some((t) => t === "/im" || t === "/fi" || t === "-im" || t === "-fi");
  if (name === "killall") return true;
  if (name === "pkill") return low.slice(1).some((t) => /^-[a-z]*f/.test(t) || t === "--full");
  if (name === "stop-process" || name === "spps") return low.some((t) => t === "-name" || t === "-processname");
  return false;
}

function unwrap(tokens) {
  let t = tokens;
  while (t.length && (WRAPPERS.has(baseName(t[0])) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t[0]))) t = t.slice(1);
  if (!t.length) return { tokens: t };
  const name = baseName(t[0]);
  if (name === "cmd") {
    const ci = t.findIndex((x) => /^\/[ck]$/i.test(x));
    if (ci >= 0) return { inner: t.slice(ci + 1).join(" ") };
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

function checkTarget(raw, ctx) {
  const { cwd, worktreeRoot, protectedPaths, platform, env } = ctx;
  if (/[$%`]|^~[^\\/]|\$\(/.test(raw)) return [finding("unresolved", raw)];
  const home = env.USERPROFILE || env.HOME || homedir();
  const expanded = raw === "~" ? home : raw.replace(/^~(?=[\\/])/, home);
  const literal = resolve(cwd, expanded.replace(/[*?].*$/, "") || ".");
  const real = realResolve(literal);
  const out = [];

  const link = linkInChain(literal);
  if (link) out.push(finding("link", raw, link));

  if (worktreeRoot) {
    const realRoot = realResolve(resolve(worktreeRoot));
    if (!isInside(realRoot, real, platform) || !isInside(resolve(worktreeRoot), literal, platform)) {
      out.push(finding("outside-worktree", raw, real));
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
      if (isInside(real, entry.pattern, platform)) { out.push(finding("protected", raw, entry.source)); break; }
    } else if (entry.kind === "path") {
      const p = realResolve(resolve(entry.pattern));
      if (isInside(p, real, platform) || isInside(real, p, platform)) { out.push(finding("protected", raw, entry.source)); break; }
    }
  }

  if (!link) {
    const scan = scanForLinks(literal, nameMatchers);
    if (scan.link) out.push(finding("contains-link", raw, scan.link));
    else if (scan.protectedName && !out.some((f) => f.rule === "protected")) out.push(finding("protected", raw, scan.protectedName));
  }
  return out;
}

function classifySegments(segments, ctx, depth) {
  const findings = [];
  for (const seg of segments) {
    const u = unwrap(seg);
    if (u.inner !== undefined) {
      if (depth < 4) findings.push(...classifySegments(splitSegments(u.inner, ctx.platform), ctx, depth + 1));
      continue;
    }
    const tokens = u.tokens;
    if (!tokens.length) continue;
    if (isGitCleanX(tokens)) findings.push(finding("git-clean-x", null));
    if (isBroadKill(tokens)) findings.push(finding("kill-broad", null));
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

export function classifyCommand(command, {
  cwd = process.cwd(), worktreeRoot = null, protectedPaths = null, platform = process.platform, env = process.env,
} = {}) {
  const ctx = {
    cwd: resolve(cwd),
    worktreeRoot: worktreeRoot ? resolve(worktreeRoot) : null,
    protectedPaths: protectedPaths ? normalizeProtected(protectedPaths) : loadProtectedPaths(env),
    platform,
    env,
  };
  const findings = classifySegments(splitSegments(command, platform), ctx, 0);
  if (!findings.length) return { verdict: "ok", rule: null, reason: null, advice: null, findings: [] };
  const [first] = findings;
  return { verdict: "warn", rule: first.rule, reason: first.reason, advice: first.advice, findings };
}

export function gitWorktreeRoot(cwd) {
  const r = spawnSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", windowsHide: true });
  return r.status === 0 && r.stdout.trim() ? resolve(r.stdout.trim()) : null;
}

// ---------- CLI ----------

export const GUARD_HELP = `  pathos guard check "<comando>" [--worktree <dir>] [--cwd <dir>] [--json]
  pathos guard paths [list|add <caminho|nome>|remove <caminho|nome>] [--json]

Fase 1 (modo aviso): check só classifica o texto do comando e sai sempre com 0.
O worktree padrão é a raiz Git da pasta atual. A lista do usuário fica em
<home do PATHOS>/guard/paths.json (PATHOS_GUARD_PATHS muda o arquivo).`;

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
  if (result.verdict === "ok") return "ok: nenhuma regra da guarda disparou.";
  return result.findings.map((f) => `AVISO [${f.rule}]${f.target ? ` ${f.target}` : ""}: ${f.reason}\n  forma certa: ${f.advice}`).join("\n");
}

export function runGuardCli(rawArgv, cwd = process.cwd(), env = process.env, { out = console.log } = {}) {
  const [sub, ...rest] = rawArgv;
  const args = parseGuardArgs(rest);
  if (!sub || sub === "help" || sub === "--help" || sub === "-h" || args.help) { out(GUARD_HELP); return 0; }
  if (sub === "check") {
    const command = args._.join(" ");
    if (!command.trim()) throw new Error(`Faltou o comando.\n${GUARD_HELP}`);
    const base = resolve(cwd, args.cwd ?? ".");
    const worktreeRoot = args.worktree ? resolve(cwd, args.worktree) : gitWorktreeRoot(base);
    const result = classifyCommand(command, { cwd: base, worktreeRoot, env });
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

