// Destructive-command guard, script reading: when a command runs a script file (python x.py, node x.mjs,
// bash x.sh, pwsh -File x.ps1, cmd /c x.bat, x.ps1), read the file WITHOUT running it and look only at the
// risky sinks (rmtree, rm -rf, Remove-Item -Recurse, rmSync recursive, unlink in a loop, git clean -x,
// broad kills). Only a HIGH-confidence sink warns; medium and low go to findings as notes.
// npm/pnpm/yarn scripts and make recipes are out of scope here.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import {
  baseName, checkTarget, classifyCommand, expandVars, findRepoRoot, globToRegex, guardHome, isBroadKill, isGitCleanX,
  recursiveDeleteTargets, scanForLinks, splitSegments, translatePath,
} from "./guard.mjs";

export const SCRIPT_RULES_VERSION = 2;
const EXEC_RX = /subprocess|os\.system|os\.popen|Popen|check_call|check_output|\brun\s*\(|\bexec(Sync|File|FileSync)?\s*\(|\bspawn(Sync)?\s*\(|execa|shell\s*=\s*True|Invoke-Expression/;
const LINK_RX = /mklink|\bsymlink(Sync)?\s*\(|os\.symlink|symlink_to|CreateJunction|-ItemType\s+["']?(Junction|SymbolicLink)|\bln\s+-s/i;
export const SCRIPT_MAX_BYTES = 512 * 1024;

const LANG_BY_EXT = { ".py": "py", ".js": "node", ".mjs": "node", ".cjs": "node", ".ps1": "ps", ".sh": "sh", ".bash": "sh", ".bat": "bat", ".cmd": "bat" };
const SKIP_SCAN = new Set([".git", "node_modules"]);

const ADVICE = {
  high: "O script apaga recursivamente um alvo que cruza ou contém junção/symlink, fica fora do worktree ou é protegido. Leia a linha citada e remova os links sem seguir antes de rodar.",
  note: "Ponto de risco no script; confira a linha antes de rodar.",
};

// ---------- detection ----------

const PY_ARG_FLAGS = new Set(["-X", "-W", "-Q"]);
const NODE_ARG_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--env-file", "-C", "--conditions"]);

function heredocIndex(tokens) {
  for (const t of tokens) { const m = /^@@heredoc(\d+)@@$/.exec(t); if (m) return Number(m[1]); }
  return null;
}

// Returns { file, lang } for a script path, { heredoc, lang } for a body fed on stdin, or null.
export function detectScript(tokens) {
  if (!tokens.length) return null;
  // `x.py --help` / `x.py run -h` only prints usage: the script is not run for real.
  if (tokens.slice(1).some((t) => t === "--help" || t === "-h")) return null;
  const name = baseName(tokens[0]);
  const args = tokens.slice(1);
  if (/^(python[0-9.]*|py|pythonw)$/.test(name)) {
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === "-c" || a === "-m") return null;
      if (PY_ARG_FLAGS.has(a)) { i += 1; continue; }
      if (a === "-") { const h = heredocIndex(args); return h === null ? null : { heredoc: h, lang: "py" }; }
      if (a.startsWith("-") || a.startsWith("@@heredoc")) continue;
      return { file: a, lang: "py" };
    }
    const h = heredocIndex(args);
    return h === null ? null : { heredoc: h, lang: "py" };
  }
  if (name === "node" || name === "nodejs") {
    for (let i = 0; i < args.length; i += 1) {
      const a = args[i];
      if (a === "-e" || a === "--eval" || a === "-p" || a === "--print") return null;
      if (NODE_ARG_FLAGS.has(a)) { i += 1; continue; }
      if (a.startsWith("-")) continue;
      return { file: a, lang: "node" };
    }
    return null;
  }
  if (["bash", "sh", "zsh", "dash"].includes(name)) {
    const a = args.find((x) => !x.startsWith("-"));
    if (!a) return null;
    if (a.startsWith("@@heredoc")) return { heredoc: heredocIndex([a]), lang: "sh" };
    return { file: a, lang: "sh" };
  }
  if (name === "pwsh" || name === "powershell") {
    const fi = args.findIndex((x) => /^-f(ile)?$/i.test(x));
    if (fi >= 0 && args[fi + 1]) return { file: args[fi + 1], lang: "ps" };
    const a = args.find((x) => /\.ps1$/i.test(x));
    return a ? { file: a, lang: "ps" } : null;
  }
  const lang = LANG_BY_EXT[extname(tokens[0]).toLowerCase()];
  if (lang) return { file: tokens[0], lang };
  return null;
}

// ---------- static scan (pure on text, cached by hash) ----------

const SHELL_TEXT_RX = /\brm\s+-[a-zA-Z]*r|\brmdir\s+\/s|\brd\s+\/s|Remove-Item\b[^"'\n]*-Recurse|git\s+clean\s+-[a-zA-Z]*x|git\s+worktree\s+remove\b[^"'\n]*(--force|-f\b)|taskkill\b[^"'\n]*\/(IM|FI)|pkill\s+-f|killall\b|Stop-Process\s+-Name/i;

// True when position idx sits inside a string literal on this line (code written as data, e.g. in tests).
function inString(line, idx) {
  let quote = null;
  for (let k = 0; k < idx; k += 1) {
    const ch = line[k];
    if (quote) { if (ch === "\\") k += 1; else if (ch === quote) quote = null; }
    else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
  }
  return quote !== null;
}

function indentOf(line) { return /^\s*/.exec(line)[0].replace(/\t/g, "    ").length; }

function inLoop(lines, i) {
  let level = indentOf(lines[i]);
  for (let j = i - 1; j >= 0 && j >= i - 200; j -= 1) {
    const l = lines[j];
    if (!l.trim() || l.trim().startsWith("#")) continue;
    const ind = indentOf(l);
    if (ind < level) {
      if (/^\s*(for|while|async\s+for)\b/.test(l) || /\.forEach\s*\(|\bfor\s*\(/.test(l)) return true;
      if (/^\s*(def|class|function)\b/.test(l)) return false;
      level = ind;
      if (ind === 0) return false;
    }
  }
  return false;
}

function firstArg(text) {
  let depth = 0;
  let quote = null;
  let out = "";
  for (const ch of text) {
    if (quote) { out += ch; if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; out += ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") depth += 1;
    if (ch === ")" || ch === "]" || ch === "}") { if (depth === 0) break; depth -= 1; }
    if (ch === "," && depth === 0) break;
    out += ch;
  }
  return out.trim();
}

// Shell text inside a string literal (subprocess, execSync, f-strings): pull the delete targets / kill.
function shellSinks(text, platform = "linux") {
  const sinks = [];
  for (const seg of splitSegments(text.replace(/\{([A-Za-z_][\w.]*)[^}]*\}/g, "$$$1"), platform)) {
    if (isGitCleanX(seg)) sinks.push({ rule: "git-clean-x", expr: null });
    if (isBroadKill(seg) === true) sinks.push({ rule: "kill-broad", expr: null });
    const targets = recursiveDeleteTargets(seg);
    if (targets) for (const t of targets) sinks.push({ rule: "rm-recursive", expr: /^\$/.test(t) ? t.slice(1).split(/[\\/]/)[0] : JSON.stringify(t), raw: t });
  }
  return sinks;
}

function stringLiterals(line) {
  const out = [];
  const re = /[rRbBuUfF]{0,2}(['"`])((?:\\.|(?!\1).)*)\1/g;
  let m;
  while ((m = re.exec(line))) out.push(m[2]);
  return out;
}

export function scanSource(text, lang) {
  const lines = String(text).split(/\r?\n/);
  const sinks = [];
  const add = (i, rule, expr, extra = {}) => sinks.push({ line: i + 1, rule, expr, ...extra });
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//") || trimmed.startsWith("REM ") || trimmed.startsWith("::")) continue;
    if (lang === "py") {
      let m = /\b(?:shutil\.)?rmtree\s*\(/.exec(line);
      if (m && !inString(line, m.index)) add(i, "rmtree", firstArg(line.slice(m.index + m[0].length)));
      m = /\bos\.removedirs\s*\(/.exec(line);
      if (m && !inString(line, m.index)) add(i, "removedirs", firstArg(line.slice(m.index + m[0].length)));
      m = /\bos\.(?:remove|unlink)\s*\(|\.unlink\s*\(/.exec(line);
      if (m && !inString(line, m.index) && inLoop(lines, i)) add(i, "unlink-loop", firstArg(line.slice(m.index + m[0].length)) || null);
    } else if (lang === "node") {
      const window = lines.slice(i, i + 4).join(" ");
      const m = /\b(?:fs\.|fsp\.|promises\.)?(rmSync|rmdirSync|rm|rmdir)\s*\(/.exec(line);
      if (m && !inString(line, m.index) && !/mkdir/i.test(m[1]) && /recursive\s*:\s*true/.test(window.slice(window.indexOf(m[0])))) add(i, "rm-recursive", firstArg(line.slice(m.index + m[0].length)));
    } else if (lang === "ps") {
      const m = /\b(Remove-Item|ri|rd|rmdir|del)\b(.*)/i.exec(line);
      if (m && /-Recurse\b|\/s\b/i.test(m[2])) {
        const pm = /-(?:Literal)?Path\s+("[^"]*"|'[^']*'|\S+)/i.exec(m[2]);
        const pos = m[2].trim().split(/\s+/).find((t) => t && !t.startsWith("-") && !t.startsWith("/"));
        const tgt = pm ? pm[1] : pos;
        const bare = tgt ? tgt.replace(/^["']|["']$/g, "") : null;
        add(i, "rm-recursive", bare === null ? null : /\$/.test(bare) ? bare : JSON.stringify(bare), { raw: tgt });
      }
      if (/Stop-Process\b[^\n]*-Name|taskkill\b[^\n]*\/(IM|FI)/i.test(line)) add(i, "kill-broad", null);
      if (/git\s+clean\s+-[a-zA-Z]*x/.test(line)) add(i, "git-clean-x", null);
    }
    if (lang === "sh" || lang === "bat") {
      for (const s of shellSinks(line, lang === "bat" ? "win32" : "linux")) add(i, s.rule, s.expr, { raw: s.raw });
    } else if (lang !== "ps" && EXEC_RX.test(lines.slice(Math.max(0, i - 2), i + 1).join(" "))) {
      // Shell text counts only where it is executed (subprocess, os.system, execSync, spawn...), not in data or tests.
      for (const lit of stringLiterals(line)) if (SHELL_TEXT_RX.test(lit)) for (const s of shellSinks(lit)) add(i, `shell-${s.rule}`, s.expr, { raw: s.raw });
    }
  }
  const linkLines = lines.map((l, i) => (LINK_RX.test(l) ? i : -1)).filter((i) => i >= 0);
  return sinks.map((s) => {
    const ids = s.expr && !/^"/.test(s.expr) ? (s.expr.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter((x) => !/^(Path|str|os|path|self|env)$/.test(x)) : [];
    const li = ids.length ? linkLines.find((i) => ids.some((id) => new RegExp(`(^|[^A-Za-z0-9_/'"-])\\$?${id}([^A-Za-z0-9_'"]|$)`).test(lines[i]))) : undefined;
    return { ...s, ...classifyExpr(s.expr, lines, lang), ...(li !== undefined ? { linkedInScript: li + 1 } : {}) };
  });
}

// ---------- target analysis (text only) ----------

const TEMP_RX = /mkdtemp|TemporaryDirectory|gettempdir|tempfile\.|os\.tmpdir|tmpdir\(\)|mktemp|\$env:TEMP|\$env:TMP|\[System\.IO\.Path\]::GetTempPath|\$TEMP\b|\$TMPDIR\b/i;
const ARG_RX = /sys\.argv|\bargv\b|\bargs\.|\bargs\[|process\.argv|\$args\b|\$\{?\d|parse_args|getopt|\$PSBoundParameters/;
const REPO_RX = /__file__|Path\.cwd\(\)|os\.getcwd\(\)|__dirname|import\.meta|process\.cwd\(\)|\$PSScriptRoot|rev-parse|\bROOT\b|\bREPO\b|\broot\b|\brepo\b|worktree|\bwt\b|\$\(pwd\)|\$PWD\b|%~dp0|%CD%/i;

function literalValue(expr) {
  const e = String(expr ?? "").trim();
  let m = /^[rRuU]?(['"])((?:\\.|(?!\1).)*)\1$/.exec(e);
  if (m) return m[2];
  m = /^(?:Path|PurePath|str|os\.path\.abspath|os\.path\.realpath|resolve)\s*\(\s*[rRuU]?(['"])((?:\\.|(?!\1).)*)\1\s*\)$/.exec(e);
  if (m) return m[2];
  return null;
}

function assignmentsOf(name, lines, lang) {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rx = lang === "py" ? new RegExp(`^\\s*${n}\\s*(?::[^=]+)?=(?!=)\\s*(.+)$`)
    : lang === "node" ? new RegExp(`(?:\\b(?:const|let|var)\\s+|^\\s*)${n}\\s*=(?!=)\\s*(.+?);?\\s*$`)
      : lang === "ps" ? new RegExp(`\\$${n}\\s*=(?!=)\\s*(.+)$`, "i")
        : new RegExp(`(?:^|\\s|;)(?:local\\s+|export\\s+|set\\s+"?)?${n}=(.*)$`, "i");
  const found = [];
  for (const l of lines) { const m = rx.exec(l); if (m) found.push(m[1].trim()); }
  return found;
}

function isParameter(name, lines, lang) {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (lang === "py") return lines.some((l) => new RegExp(`^\\s*(?:async\\s+)?def\\s+\\w+\\s*\\([^)]*\\b${n}\\b`).test(l));
  if (lang === "node") return lines.some((l) => new RegExp(`function\\s*\\w*\\s*\\([^)]*\\b${n}\\b|\\(([^)]*\\b${n}\\b[^)]*)\\)\\s*=>`).test(l));
  if (lang === "ps") return lines.some((l) => new RegExp(`param\\s*\\([^)]*\\$${n}\\b`, "i").test(l));
  return false;
}

function isLoopVar(name, lines) {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return lines.some((l) => new RegExp(`\\bfor\\s+(?:\\(?\\s*(?:const|let|var)\\s+)?${n}\\s+(?:in|of)\\b|foreach\\s*\\(\\s*\\$${n}\\s+in`, "i").test(l));
}

// kind: constant | temp | repo | argument | dynamic
export function classifyExpr(expr, lines, lang, depth = 0, seen = new Set()) {
  if (expr === null || expr === undefined || expr === "") return { kind: "dynamic" };
  const e = String(expr).trim();
  const lit = literalValue(e);
  if (lit !== null && !/\{[^}]*\}|\$\{/.test(e.startsWith("f") ? e : lit)) return TEMP_RX.test(lit) ? { kind: "temp" } : { kind: "constant", value: lit };
  if (TEMP_RX.test(e)) return { kind: "temp" };
  if (ARG_RX.test(e)) return { kind: "argument" };
  const idents = [...new Set((e.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []))].filter((x) => !/^(Path|str|os|path|join|resolve|abspath|realpath|self|f|r|None|True|False)$/.test(x));
  let best = null;
  const rank = { temp: 5, repo: 4, argument: 3, constant: 2, dynamic: 1 };
  for (const id of idents.slice(0, 6)) {
    if (seen.has(id) || depth > 4) continue;
    seen.add(id);
    let k = null;
    const assigned = assignmentsOf(id, lines, lang);
    for (const rhs of assigned) {
      const sub = REPO_RX.test(rhs) && !ARG_RX.test(rhs) && !TEMP_RX.test(rhs) ? { kind: "repo" } : classifyExpr(rhs, lines, lang, depth + 1, seen);
      if (!k || rank[sub.kind] > rank[k.kind]) k = sub;
    }
    if (!k && isParameter(id, lines, lang)) k = { kind: "argument" };
    if (!k && isLoopVar(id, lines)) k = { kind: "dynamic" };
    if (!k && REPO_RX.test(id)) k = { kind: "repo" };
    // A constant seen through a larger expression (Join-Path $QA 'x', base / name) is no longer that constant.
    if (k?.kind === "constant" && e.replace(/^\$/, "") !== id) k = { kind: "dynamic" };
    if (k && (!best || rank[k.kind] > rank[best.kind])) best = k;
  }
  if (!best && REPO_RX.test(e)) return { kind: "repo" };
  return best ?? { kind: "dynamic" };
}

// ---------- cache ----------

const memCache = new Map();

function cachedScan(text, lang, env) {
  const hash = createHash("sha256").update(`${SCRIPT_RULES_VERSION}\0${lang}\0`).update(text).digest("hex");
  if (memCache.has(hash)) return { hash, sinks: memCache.get(hash), cache: "mem" };
  const useDisk = env.PATHOS_GUARD_CACHE !== "0";
  const file = join(guardHome(env), "guard", "cache", `${hash}.json`);
  if (useDisk && existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed.version === SCRIPT_RULES_VERSION && Array.isArray(parsed.sinks)) { memCache.set(hash, parsed.sinks); return { hash, sinks: parsed.sinks, cache: "disk" }; }
    } catch { /* rescan */ }
  }
  const sinks = scanSource(text, lang);
  memCache.set(hash, sinks);
  if (useDisk) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: SCRIPT_RULES_VERSION, lang, sinks }));
      renameSync(tmp, file);
    } catch { /* cache is best effort */ }
  }
  return { hash, sinks, cache: "miss" };
}

export function clearScriptMemCache() { memCache.clear(); }

// ---------- evaluation (file system, never cached) ----------

function repoHasLinkOrProtected(root, ctx) {
  const nameEntries = ctx.protectedPaths.filter((p) => p.kind === "name").map((p) => globToRegex(p.pattern));
  const scan = scanForLinks(root, [], SKIP_SCAN);
  if (scan.link) return `contém junção/symlink: ${scan.link}`;
  try {
    for (const entry of statSync(root).isDirectory() ? readdirSync(root) : []) {
      if (nameEntries.some((rx) => rx.test(entry))) return `contém caminho protegido: ${join(root, entry)}`;
    }
  } catch { /* unreadable */ }
  return null;
}

function evaluateSink(sink, info, ctx) {
  const base = { script: info.rel, line: sink.line, target: sink.raw ?? sink.expr ?? null, targetKind: sink.kind };
  const rule = `script-${sink.rule}`;
  const note = (confidence, why) => ({ ...base, rule, level: "note", confidence, reason: `${info.rel}:${sink.line} ${sink.rule} (${sink.kind}): ${why}`, advice: ADVICE.note });
  const warn = (why) => ({ ...base, rule, level: "warn", confidence: "alto", reason: `${info.rel}:${sink.line} ${sink.rule} (${sink.kind}): ${why}`, advice: ADVICE.high });
  if (/kill-broad|git-clean-x/.test(sink.rule)) return note("medio", sink.rule === "kill-broad" || sink.rule === "shell-kill-broad" ? "mata processos por nome/filtro" : "git clean -x apaga ignorados");
  if (sink.kind === "temp") return null;
  if (sink.rule === "unlink-loop") return note(sink.kind === "argument" || sink.kind === "dynamic" ? "baixo" : "medio", "apaga arquivos em laço");
  if (sink.kind === "constant") {
    // A .bat/.cmd path uses backslashes on any host; on POSIX they would be part of the file name.
    const text = info.lang === "bat" && ctx.platform !== "win32" ? sink.value.replace(/\\/g, "/") : sink.value;
    const value = translatePath(expandVars(text, {}, ctx.env), ctx.platform, ctx.env);
    const found = checkTarget(value, { ...ctx, cwd: ctx.cwd }).filter((f) => f.rule !== "unresolved");
    return found.length ? warn(found.map((f) => `${f.rule}: ${f.reason}`).join("; ")) : null;
  }
  // fnd-77 signature: the script itself creates a junction/symlink inside the folder it later deletes recursively,
  // and the repository already holds links on disk. Python < 3.12 rmtree follows junctions on Windows.
  const root = info.repo ?? ctx.worktreeRoot ?? dirname(info.path);
  if (sink.linkedInScript && /rmtree|rm-recursive|removedirs/.test(sink.rule)) {
    const hit = repoHasLinkOrProtected(root, ctx);
    if (hit && /junção|symlink/.test(hit)) return warn(`o script cria junção/symlink dentro deste alvo (linha ${sink.linkedInScript}) e o repositório ${hit}`);
    return note("medio", `o script cria junção/symlink dentro deste alvo (linha ${sink.linkedInScript}); nenhum link no repositório agora`);
  }
  if (sink.kind === "repo") {
    const hit = repoHasLinkOrProtected(root, ctx);
    return note("medio", `alvo derivado do repositório${hit ? `; o repositório ${hit}` : ""}`);
  }
  return note("baixo", sink.kind === "argument" ? "alvo vem de argumento" : "alvo dinâmico");
}

function scriptInfo(found, ctx) {
  if (found.heredoc !== undefined) {
    const text = ctx.heredocs?.[found.heredoc];
    if (text === undefined) return null;
    return { text, rel: `<stdin:${found.lang}>`, path: join(ctx.cwd, "<stdin>"), repo: findRepoRoot(ctx.cwd) };
  }
  const raw = translatePath(expandVars(found.file, ctx.vars ?? {}, ctx.env), ctx.platform, ctx.env);
  if (/[$%`*?]/.test(raw)) return { unresolved: found.file };
  const path = resolve(ctx.cwd, raw);
  let st;
  try { st = statSync(path); } catch { return { unresolved: found.file }; }
  if (!st.isFile()) return { unresolved: found.file };
  if (st.size > SCRIPT_MAX_BYTES) return { tooLarge: found.file, size: st.size };
  const repo = findRepoRoot(dirname(path));
  const rel = (repo ? relative(repo, path) : path.split(/[\\/]/).slice(-2).join("/")).replace(/\\/g, "/");
  return { text: readFileSync(path, "utf8"), rel, path, repo };
}

// Hook for classifyCommand({ scanScripts }).
export function scriptScanner(tokens, ctx) {
  const found = detectScript(tokens);
  if (!found) return [];
  const info = scriptInfo(found, ctx);
  if (!info) return [];
  if (info.unresolved) return [{ rule: "script-unresolved", level: "note", confidence: "baixo", target: info.unresolved, reason: `script não encontrado para leitura: ${info.unresolved}`, advice: ADVICE.note }];
  if (info.tooLarge) return [{ rule: "script-too-large", level: "note", confidence: "baixo", target: info.tooLarge, reason: `script acima de ${SCRIPT_MAX_BYTES} bytes não foi lido`, advice: ADVICE.note }];
  const lang = found.lang === "sh" && /\.(bat|cmd)$/i.test(info.path) ? "bat" : found.lang;
  const { sinks } = cachedScan(info.text, lang, ctx.env);
  return sinks.map((s) => evaluateSink(s, { ...info, lang }, ctx)).filter(Boolean);
}

export function classifyWithScripts(command, opts = {}) {
  return classifyCommand(command, { ...opts, scanScripts: scriptScanner });
}

