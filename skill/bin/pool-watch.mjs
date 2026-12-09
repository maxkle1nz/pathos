// Vigia do pool: lê o stream do agente filho linha por linha e devolve sinais, sem chamar modelo.
// Formatos: Claude `-p --output-format stream-json` e Codex `exec --json`.

export const WATCH_DEFAULT_SILENCE_SEC = 600;
export const WATCH_INITIAL_READ_LIMIT = 40;
export const WATCH_NO_WRITE_LIMIT = 15;
export const WATCH_WARN_INTERVAL = 30;
export const WATCH_LOOP_REPEAT = 3;
export const WATCH_LOOP_WINDOW = 12;
export const WATCH_PERMISSION_STOP = 3;
export const WATCH_BLIND_LINES = 50;
export const BLIND_MESSAGE = "vigia cego; o CLI pode ter mudado o formato";

// Event types the watcher knows. A stream with none of them means the CLI changed its format.
const KNOWN_CLAUDE_EVENTS = new Set([
  "system", "assistant", "user", "result", "rate_limit_event", "stream_event", "control_request", "control_response",
]);
const KNOWN_CODEX_EVENTS = new Set(["thread.started", "turn.started", "turn.completed", "turn.failed", "error"]);

export function isKnownStreamEvent(event) {
  const type = event?.type;
  if (typeof type !== "string") return false;
  return KNOWN_CLAUDE_EVENTS.has(type) || KNOWN_CODEX_EVENTS.has(type) || type.startsWith("item.");
}

// True when the child was asked for the JSON stream the watcher reads.
export function expectsJsonStream(tool, args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") return false;
    if (tool === "codex" && (arg === "--json" || arg === "--experimental-json")) return true;
    if (tool === "claude" && arg === "--output-format") return args[i + 1] === "stream-json";
    if (tool === "claude" && arg.startsWith("--output-format=")) return arg.endsWith("=stream-json");
  }
  return false;
}

// Read-only children (review, scan, askgod) never write, so the no-write warning would be a false alarm.
// Codex: -s/--sandbox read-only, or no sandbox at all (codex exec defaults to read-only); --full-auto,
// the bypass flag, -c sandbox_mode=... or a --profile (which may set the sandbox) count as writes.
// Claude: only --permission-mode plan is read-only. Flags after "--" belong to the prompt.
export function childExpectsWrites(tool, args) {
  let sandbox = null;
  let claudeMode = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = String(args[i]);
    if (arg === "--") break;
    if (tool === "codex") {
      if ((arg === "-s" || arg === "--sandbox") && i + 1 < args.length) sandbox = String(args[++i]);
      else if (arg.startsWith("--sandbox=")) sandbox = arg.slice("--sandbox=".length);
      else if (arg === "--full-auto" || arg === "--dangerously-bypass-approvals-and-sandbox") sandbox = "workspace-write";
      else if ((arg === "-p" || arg === "--profile") && i + 1 < args.length) { i += 1; sandbox ??= "profile"; }
      else if (arg.startsWith("--profile=")) sandbox ??= "profile";
      else if ((arg === "-c" || arg === "--config") && i + 1 < args.length) {
        const match = /^sandbox_mode\s*=\s*["']?([\w-]+)["']?\s*$/.exec(String(args[++i]));
        if (match) sandbox = match[1];
      }
    } else if (tool === "claude") {
      if (arg === "--permission-mode" && i + 1 < args.length) claudeMode = String(args[++i]);
      else if (arg.startsWith("--permission-mode=")) claudeMode = arg.slice("--permission-mode=".length);
    }
  }
  if (tool === "codex") return sandbox !== null && sandbox !== "read-only";
  if (tool === "claude") return claudeMode !== "plan";
  return true;
}

// Frases de erro de verdade, nao palavras soltas: um diff ou um log que so cite "sandbox" nao e bloqueio.
export const PERMISSION_RE = /permission denied|access (to .{1,200} )?is denied|access denied|operation not permitted|read-only file system|\bEACCES\b|\bEPERM\b|blocked by (the )?sandbox|sandbox (denied|blocked)|not allowed by (the )?sandbox|requires? approval|approval (was )?(denied|required|rejected)|user (denied|rejected)|haven.t granted/i;
const CLAUDE_WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
const CODEX_TOOL_ITEMS = new Set(["command_execution", "file_change", "mcp_tool_call", "web_search"]);

function snippet(text, max = 140) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function resultText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("\n");
  }
  if (content && typeof content === "object") return content.text ?? JSON.stringify(content);
  return "";
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Cria um vigia. `line(text, nowMs)` e `tick(nowMs)` devolvem listas de sinais
 * `{ level: "warn"|"stop", reason: "permissao"|"sem-escrita"|"loop"|"silencio", message }`.
 */
export function createWatch({
  silenceSec = WATCH_DEFAULT_SILENCE_SEC,
  nowMs = Date.now(),
  blindLines = WATCH_BLIND_LINES,
  // false for read-only missions: "sem-escrita" never fires; permission, loop and silence stay the same.
  expectWrites = true,
} = {}) {
  const silenceMs = Math.max(0, Number(silenceSec) || 0) * 1000;
  const state = {
    lastActivityMs: nowMs,
    sessionId: null,
    permissionStreak: 0,
    toolCalls: 0,
    trackingWrites: false,
    toolsSinceWrite: 0,
    lastNoWriteWarning: -Infinity,
    recentKeys: [],
    lastLoopWarning: -Infinity,
    seenItems: new Set(),
    silenceFired: false,
    linesSinceKnown: 0,
    blindWarned: false,
    stopped: null,
  };

  const signals = [];
  const emit = (level, reason, message) => {
    if (state.stopped) return;
    const signal = { level, reason, message };
    signals.push(signal);
    if (level === "stop") state.stopped = signal;
  };

  const onToolUse = (key, isWrite, label) => {
    state.toolCalls += 1;
    if (isWrite) {
      state.trackingWrites = true;
      state.toolsSinceWrite = 0;
      state.recentKeys = [];
      return;
    }
    if (expectWrites && (state.trackingWrites || state.toolCalls > WATCH_INITIAL_READ_LIMIT)) {
      state.toolsSinceWrite += 1;
      if (state.toolsSinceWrite >= WATCH_NO_WRITE_LIMIT && state.toolCalls - state.lastNoWriteWarning >= WATCH_WARN_INTERVAL) {
        state.lastNoWriteWarning = state.toolCalls;
        emit("warn", "sem-escrita", `${state.toolsSinceWrite} chamadas de ferramenta seguidas sem Edit, Write ou apply_patch`);
      }
    }
    state.recentKeys.push(key);
    if (state.recentKeys.length > WATCH_LOOP_WINDOW) state.recentKeys.shift();
    const repeats = state.recentKeys.filter((k) => k === key).length;
    if (repeats >= WATCH_LOOP_REPEAT && state.toolCalls - state.lastLoopWarning >= WATCH_WARN_INTERVAL) {
      state.lastLoopWarning = state.toolCalls;
      emit("warn", "loop", `mesma chamada repetida ${repeats} vezes: ${snippet(label, 100)}`);
    }
  };

  const onToolOutcome = (isPermission, text) => {
    if (!isPermission) {
      state.permissionStreak = 0;
      return;
    }
    state.permissionStreak += 1;
    const n = state.permissionStreak;
    if (n === 1) {
      emit("warn", "permissao", `bloqueio de permissão (1/${WATCH_PERMISSION_STOP}): ${snippet(text)}`);
    } else if (n >= WATCH_PERMISSION_STOP) {
      emit("stop", "permissao", `bloqueio de permissão ${n} vezes seguidas: ${snippet(text)}`);
    }
  };

  const handleClaude = (event) => {
    const content = Array.isArray(event.message?.content) ? event.message.content : [];
    if (event.type === "assistant") {
      for (const part of content) {
        if (part?.type !== "tool_use") continue;
        const name = String(part.name ?? "");
        const key = `claude:${name}:${stableJson(part.input)}`;
        onToolUse(key, CLAUDE_WRITE_TOOLS.has(name), `${name} ${stableJson(part.input)}`);
      }
    } else if (event.type === "user") {
      for (const part of content) {
        if (part?.type !== "tool_result") continue;
        const text = resultText(part.content);
        onToolOutcome(Boolean(part.is_error) && PERMISSION_RE.test(text), text);
      }
    }
  };

  const handleCodex = (event) => {
    const item = event.item;
    if (!item || !CODEX_TOOL_ITEMS.has(item.type)) return;
    const id = item.id ?? null;
    if (!id || !state.seenItems.has(id)) {
      if (id) state.seenItems.add(id);
      const label = item.type === "command_execution"
        ? String(item.command ?? "")
        : item.type === "mcp_tool_call"
          ? `${item.server ?? ""}.${item.tool ?? ""} ${stableJson(item.arguments)}`
          : item.type === "web_search" ? `web_search ${item.query ?? ""}` : "file_change";
      const isWrite = item.type === "file_change" || /\bapply_patch\b/.test(label);
      const key = item.type === "file_change" ? `codex:file_change:${id}` : `codex:${item.type}:${label}`;
      onToolUse(key, isWrite, label);
    }
    if (event.type !== "item.completed") return;
    if (item.type === "command_execution") {
      const failed = item.status === "declined" || item.status === "failed" ||
        (typeof item.exit_code === "number" && item.exit_code !== 0);
      const text = `${item.command ?? ""}\n${item.aggregated_output ?? ""}`;
      onToolOutcome(item.status === "declined" || (failed && PERMISSION_RE.test(text)), item.aggregated_output || item.command);
    } else if (item.type === "file_change") {
      // Num sandbox read-only o apply_patch é recusado sem texto: a falha conta como bloqueio.
      onToolOutcome(item.status === "failed" || item.status === "declined", "apply_patch recusado");
    } else if (item.type === "mcp_tool_call") {
      const text = resultText(item.error?.message ?? item.result?.content ?? "");
      onToolOutcome(item.status === "failed" && PERMISSION_RE.test(text), text);
    }
  };

  return {
    silenceMs,
    get sessionId() { return state.sessionId; },
    get stopped() { return state.stopped; },
    line(text, now = Date.now()) {
      state.lastActivityMs = now;
      signals.length = 0;
      const raw = String(text ?? "").trim();
      if (!raw) return [];
      let event = null;
      if (raw.startsWith("{")) {
        try {
          event = JSON.parse(raw);
        } catch {
          event = null;
        }
      }
      if (event && typeof event === "object" && isKnownStreamEvent(event)) {
        state.linesSinceKnown = 0;
      } else if (blindLines > 0 && !state.blindWarned && ++state.linesSinceKnown >= blindLines) {
        state.blindWarned = true;
        emit("warn", "formato-desconhecido", BLIND_MESSAGE);
      }
      if (!event || typeof event !== "object") return [...signals];
      if (!state.sessionId) {
        const sid = event.session_id ?? (event.type === "thread.started" ? event.thread_id : null);
        if (typeof sid === "string" && sid) state.sessionId = sid;
      }
      if (typeof event.type === "string" && event.type.startsWith("item.")) handleCodex(event);
      else handleClaude(event);
      return [...signals];
    },
    activity(now = Date.now()) {
      state.lastActivityMs = now;
    },
    tick(now = Date.now()) {
      signals.length = 0;
      if (silenceMs > 0 && !state.silenceFired && now - state.lastActivityMs >= silenceMs) {
        state.silenceFired = true;
        emit("stop", "silencio", `nenhuma linha em ${Math.round((now - state.lastActivityMs) / 1000)} s`);
      }
      return [...signals];
    },
  };
}

export function formatWatchSignal(signal) {
  return `[vigia] ${signal.level === "stop" ? "parada" : "aviso"} ${signal.reason}: ${signal.message}`;
}

function quoteArg(arg) {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '\\"')}"`;
}

/** Monta os argumentos do filho com a permissão de escrita certa. */
export function suggestPermissionArgs(tool, args) {
  const out = [];
  if (tool === "codex") {
    let current = null;
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if ((arg === "-s" || arg === "--sandbox") && i + 1 < args.length) {
        current = args[i + 1];
        i += 1;
        continue;
      }
      if (arg.startsWith("--sandbox=")) {
        current = arg.slice("--sandbox=".length);
        continue;
      }
      if (arg === "--full-auto") {
        current = "workspace-write";
        continue;
      }
      out.push(arg);
    }
    const at = out[0] === "exec" ? 1 : 0;
    out.splice(at, 0, "-s", "workspace-write");
    return { args: out, already: current === "workspace-write" };
  }
  let current = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--permission-mode" && i + 1 < args.length) {
      current = args[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith("--permission-mode=")) {
      current = arg.slice("--permission-mode=".length);
      continue;
    }
    out.push(arg);
  }
  const at = out[0] === "-p" || out[0] === "--print" ? 1 : 0;
  out.splice(at, 0, "--permission-mode", "acceptEdits");
  return { args: out, already: current === "acceptEdits" || current === "bypassPermissions" };
}

export function permissionHint(tool, args, { mission = null, noMission = false, account = null } = {}) {
  const { args: fixed, already } = suggestPermissionArgs(tool, args);
  const head = ["pathos", "pool", "run", tool];
  if (account) head.push("--account", account);
  if (mission) head.push("--mission", mission);
  if (noMission) head.push("--no-mission");
  const command = [...head, "--", ...fixed].map(quoteArg).join(" ");
  const flag = tool === "codex" ? "-s workspace-write" : "--permission-mode acceptEdits";
  const note = already
    ? ` O filho já tinha ${flag}: o bloqueio pode ser fora do workspace (${tool === "codex" ? "--add-dir <dir>" : "--add-dir <dir> ou --allowedTools"}).`
    : "";
  return `[vigia] o agente ficou sem permissão de escrita; relance com ${flag}:\n  ${command}\n${note ? `[vigia]${note}\n` : ""}`;
}
