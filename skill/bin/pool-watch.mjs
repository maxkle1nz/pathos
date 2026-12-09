// Vigia do pool: lê o stream do agente filho linha por linha e devolve sinais, sem chamar modelo.
// Formatos: Claude `-p --output-format stream-json` e Codex `exec --json`.

export const WATCH_DEFAULT_SILENCE_SEC = 600;
export const WATCH_NO_WRITE_LIMIT = 15;
export const WATCH_LOOP_REPEAT = 3;
export const WATCH_LOOP_WINDOW = 12;
export const WATCH_PERMISSION_STOP = 3;

export const PERMISSION_RE = /permission|denied|read-only|readonly|sandbox|approval/i;
const CLAUDE_WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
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
export function createWatch({ silenceSec = WATCH_DEFAULT_SILENCE_SEC, nowMs = Date.now() } = {}) {
  const silenceMs = Math.max(0, Number(silenceSec) || 0) * 1000;
  const state = {
    lastActivityMs: nowMs,
    sessionId: null,
    permissionStreak: 0,
    toolsSinceWrite: 0,
    noWriteWarned: false,
    recentKeys: [],
    loopWarned: new Set(),
    seenItems: new Set(),
    silenceFired: false,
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
    if (isWrite) {
      state.toolsSinceWrite = 0;
      state.noWriteWarned = false;
      state.recentKeys = [];
      state.loopWarned.clear();
      return;
    }
    state.toolsSinceWrite += 1;
    if (state.toolsSinceWrite >= WATCH_NO_WRITE_LIMIT && !state.noWriteWarned) {
      state.noWriteWarned = true;
      emit("warn", "sem-escrita", `${state.toolsSinceWrite} chamadas de ferramenta seguidas sem Edit, Write ou apply_patch`);
    }
    state.recentKeys.push(key);
    if (state.recentKeys.length > WATCH_LOOP_WINDOW) state.recentKeys.shift();
    const repeats = state.recentKeys.filter((k) => k === key).length;
    if (repeats >= WATCH_LOOP_REPEAT && !state.loopWarned.has(key)) {
      state.loopWarned.add(key);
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
      if (!raw.startsWith("{")) return [];
      let event;
      try {
        event = JSON.parse(raw);
      } catch {
        return [];
      }
      if (!event || typeof event !== "object") return [];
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

export function permissionHint(tool, args, { mission = null, account = null } = {}) {
  const { args: fixed, already } = suggestPermissionArgs(tool, args);
  const head = ["pathos", "pool", "run", tool];
  if (account) head.push("--account", account);
  if (mission) head.push("--mission", mission);
  const command = [...head, "--", ...fixed].map(quoteArg).join(" ");
  const flag = tool === "codex" ? "-s workspace-write" : "--permission-mode acceptEdits";
  const note = already
    ? ` O filho já tinha ${flag}: o bloqueio pode ser fora do workspace (${tool === "codex" ? "--add-dir <dir>" : "--add-dir <dir> ou --allowedTools"}).`
    : "";
  return `[vigia] o agente ficou sem permissão de escrita; relance com ${flag}:\n  ${command}\n${note ? `[vigia]${note}\n` : ""}`;
}
