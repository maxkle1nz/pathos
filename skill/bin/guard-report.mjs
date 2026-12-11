// Destructive guard, delegator notice: finds the shell commands an agent ran (Codex --json, Claude stream-json or
// a Claude transcript), classifies each one, and files every high warning as a `pathos inbox` item.
// It only warns the delegator; nothing is blocked, run, deleted or killed here.
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { findRepoRoot } from "./guard.mjs";
import { classifyWithScripts } from "./guard-scripts.mjs";

const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "local_shell"]);
const MAX_COMMANDS = 2000;

// One output line -> the commands it announces (usually zero or one).
export function extractAgentCommands(line) {
  const text = String(line ?? "").trim();
  if (!text.startsWith("{")) return [];
  let event;
  try { event = JSON.parse(text); } catch { return []; }
  const out = [];
  // Codex exec --json: item.started / item.completed with a command_execution item.
  const item = event?.item ?? event?.msg?.item;
  if (item?.type === "command_execution" && typeof item.command === "string") out.push(item.command);
  if (event?.msg?.type === "exec_command_begin" && Array.isArray(event.msg.command)) out.push(event.msg.command.join(" "));
  // Claude stream-json and transcripts: assistant message with a Bash/PowerShell tool_use.
  const content = event?.message?.content;
  if (Array.isArray(content)) {
    for (const c of content) {
      if (c?.type === "tool_use" && SHELL_TOOLS.has(String(c.name ?? "").toLowerCase()) && typeof c.input?.command === "string") out.push(c.input.command);
    }
  }
  return out;
}

export function collectAgentCommands(text) {
  const seen = new Set();
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    for (const cmd of extractAgentCommands(line)) {
      if (seen.has(cmd)) continue;
      seen.add(cmd);
      out.push(cmd);
      if (out.length >= MAX_COMMANDS) return out;
    }
  }
  return out;
}

function oneLine(s, max) {
  const flat = String(s).replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// Inbox title (max 200 chars): rule, agent, folder, then as much of the command as fits.
export function guardInboxTitle({ rule, reason, agent, cwd, command }) {
  const head = `guarda [${rule}] ${agent || "agente"} em ${basename(cwd) || cwd}: `;
  return head + oneLine(command, Math.max(20, 200 - head.length));
}

// Classifies the commands; returns the high warnings (level warn), one per command.
export function guardWarnings(commands, { cwd, worktreeRoot = null, env = process.env, platform = process.platform } = {}) {
  const base = resolve(cwd ?? process.cwd());
  const root = worktreeRoot ? resolve(worktreeRoot) : findRepoRoot(base);
  const out = [];
  for (const command of commands) {
    let r;
    try { r = classifyWithScripts(command, { cwd: base, worktreeRoot: root, env, platform, fixedWorktree: Boolean(worktreeRoot) }); } catch { continue; }
    if (r.verdict !== "warn") continue;
    out.push({ command, rule: r.rule, reason: r.reason, advice: r.advice, findings: r.findings.filter((f) => f.level === "warn") });
  }
  return out;
}

// Files each warning in the inbox. addItem defaults to inbox.mjs addInboxItem (loaded lazily: it opens the catalog).
export async function reportGuardWarnings(warnings, { agent = null, cwd, project = null, open = null, addItem = null } = {}) {
  const add = addItem ?? (await import("./inbox.mjs")).addInboxItem;
  const items = [];
  for (const w of warnings) {
    const base = { kind: "review", from: agent ? oneLine(agent, 64) : undefined, cwd, ...(project ? { project } : {}), ...(open ? { open } : {}) };
    let saved;
    try {
      saved = add({ ...base, title: guardInboxTitle({ ...w, agent, cwd }) });
    } catch {
      // The inbox refuses text that looks like a secret: keep the notice, drop the command text.
      try { saved = add({ ...base, title: guardInboxTitle({ ...w, agent, cwd, command: "(comando omitido: conteúdo sensível)" }) }); } catch { continue; }
    }
    items.push({ id: saved?.item?.id ?? null, rule: w.rule, command: w.command });
  }
  return items;
}

export const GUARD_REPORT_HELP = `  pathos guard report --log <arquivo> [--cwd <dir>] [--worktree <dir>] [--agent <nome>] [--project <slug>] [--dry-run] [--json]

Lê o log do agente (Codex --json, Claude stream-json ou transcrição .jsonl), classifica cada comando
de shell e grava no inbox (kind review) cada aviso alto, com regra, agente, pasta e comando.
Só avisa o delegador; nada é bloqueado. --dry-run lista sem gravar. Sai sempre com 0.`;

export async function runGuardReport(args, cwd = process.cwd(), env = process.env, { out = console.log, addItem = null } = {}) {
  if (!args.log) throw new Error(`Faltou --log <arquivo>.\n${GUARD_REPORT_HELP}`);
  const logPath = resolve(cwd, args.log);
  const commands = collectAgentCommands(readFileSync(logPath, "utf8"));
  const base = resolve(cwd, args.cwd ?? ".");
  const warnings = guardWarnings(commands, { cwd: base, worktreeRoot: args.worktree ? resolve(cwd, args.worktree) : null, env });
  const items = args["dry-run"] ? [] : await reportGuardWarnings(warnings, { agent: args.agent ?? null, cwd: base, project: args.project ?? null, open: logPath, addItem });
  if (args.json) out(JSON.stringify({ log: logPath, commands: commands.length, warnings: warnings.map(({ command, rule, reason }) => ({ command, rule, reason })), inbox: items }, null, 2));
  else {
    out(`guarda report: ${commands.length} comandos, ${warnings.length} avisos altos${args["dry-run"] ? " (dry-run, nada gravado)" : `, ${items.length} no inbox`}.`);
    for (const w of warnings) out(`AVISO [${w.rule}] ${oneLine(w.command, 160)}\n  ${w.reason}`);
  }
  return 0;
}
