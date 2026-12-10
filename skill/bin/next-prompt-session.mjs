import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { runMemory, portableValue } from "./memory.mjs";
import { checkExcerpt } from "./memory-extract.mjs";
import { createMessageParser } from "./memory-headlight.mjs";
import { parseLine, readRange, readTailLines } from "./panorama-tail.mjs";
import { lines, sessionRoots } from "./usage-native.mjs";

const MAX_HEADER_BYTES = 256 * 1024;
const ELIGIBLE_STATES = new Set(["approved", "open", "pending", "fail", "pass"]);
const STATE_PRIORITY = { fail: 4, open: 3, pending: 2, pass: 1, approved: 0 };

function normalizePath(dir) {
  if (typeof dir !== "string" || !dir.trim()) return "";
  let resolved;
  try {
    resolved = realpathSync(dir);
  } catch {
    resolved = resolve(dir);
  }
  const clean = resolved.replace(/[\\/]+$/, "");
  return process.platform === "win32" ? clean.toLowerCase() : clean;
}

function readCodexRolloutMeta(file) {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    let header = Buffer.alloc(0);
    let sessionId = "";
    let cwd = "";
    while (header.length < Math.min(size, MAX_HEADER_BYTES)) {
      const limit = Math.min(size, MAX_HEADER_BYTES) - header.length;
      const chunk = readRange(fd, Math.min(8192, limit), header.length);
      const end = chunk.indexOf(10);
      if (end >= 0) {
        const entry = parseLine(Buffer.concat([header, chunk.subarray(0, end)]).toString("utf8"));
        if (entry?.type === "session_meta" && entry.payload) {
          sessionId = entry.payload.session_id ?? entry.payload.id ?? "";
          cwd = typeof entry.payload.cwd === "string" ? entry.payload.cwd : "";
        }
        break;
      }
      if (!chunk.length) break;
      header = Buffer.concat([header, chunk]);
    }
    for (const line of readTailLines(fd, size)) {
      const entry = parseLine(line);
      if (entry?.type === "turn_context" && typeof entry.payload?.cwd === "string" && entry.payload.cwd) {
        cwd = entry.payload.cwd;
      }
    }
    return { sessionId, cwd };
  } finally {
    closeSync(fd);
  }
}

function collectRollouts(dir, out = []) {
  if (!existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectRollouts(full, out);
    } else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
      try {
        out.push({ path: full, name: entry.name, mtimeMs: statSync(full).mtimeMs });
      } catch {
        // Skip disappearing files.
      }
    }
  }
  return out;
}

export function findLatestCodexRollout(cwd, { env = process.env, root } = {}) {
  const roots = root ? [root] : sessionRoots("codex");
  const files = roots.flatMap((dir) => collectRollouts(dir));
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path));

  const threadId = typeof env.CODEX_THREAD_ID === "string" && /^[a-zA-Z0-9._-]{1,120}$/.test(env.CODEX_THREAD_ID)
    ? env.CODEX_THREAD_ID
    : "";
  if (threadId) {
    const match = files.find((item) => item.name === `${threadId}.jsonl` || item.name.endsWith(`-${threadId}.jsonl`));
    if (match) return match.path;
  }

  const targetCwd = normalizePath(cwd);
  if (!targetCwd) return null;
  for (const item of files) {
    try {
      const meta = readCodexRolloutMeta(item.path);
      if (meta.cwd && normalizePath(meta.cwd) === targetCwd) return item.path;
    } catch {
      // Skip unreadable rollouts.
    }
  }
  return null;
}

export function readTranscriptMessages(file, client) {
  if (typeof file !== "string" || !file || !existsSync(file)) {
    throw new Error("Session transcript file not found.");
  }
  const parser = createMessageParser(client);
  for (const line of lines(file)) parser.push(line);
  return parser.finish();
}

function clipText(value, maxChars, fromTail = false) {
  const clean = portableValue(String(value ?? ""))
    .replace(/ +\[local path\]/g, " [local path]")
    // The excerpt filter rejects IP addresses, so mask them instead of failing the whole preview.
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  if (fromTail) return "…" + clean.slice(-(maxChars - 1));
  return clean.slice(0, maxChars - 1) + "…";
}

export function boundMessages(rawMessages, { limit = 6, maxBytes = 7800 } = {}) {
  const count = Math.max(1, Math.min(30, Number.isFinite(Number(limit)) ? Math.trunc(Number(limit)) : 6));
  const sanitized = [];
  for (const msg of rawMessages) {
    if (!msg || !["user", "assistant"].includes(msg.role)) continue;
    const content = clipText(msg.content, 2000, msg.role === "assistant");
    if (!content) continue;
    const prev = sanitized[sanitized.length - 1];
    if (prev && prev.role === msg.role) {
      prev.content = clipText(prev.content + "\n" + content, 2000, msg.role === "assistant");
    } else {
      sanitized.push({ role: msg.role, content });
    }
  }
  if (!sanitized.length) throw new Error("No conversation messages found in the session transcript.");
  if (sanitized.at(-1).role !== "assistant") {
    throw new Error("The session transcript must end with a completed assistant reply.");
  }
  const selected = sanitized.slice(-count);
  while (selected.length > 1 && Buffer.byteLength(JSON.stringify({ messages: selected }), "utf8") > maxBytes) {
    selected.shift();
  }
  if (Buffer.byteLength(JSON.stringify({ messages: selected }), "utf8") > maxBytes) {
    const budget = Math.max(120, maxBytes - 128);
    selected[0] = {
      role: selected[0].role,
      content: clipText(selected[0].content, budget, selected[0].role === "assistant"),
    };
  }
  return selected;
}

function gitBranch(cwd) {
  try {
    return execFileSync("git", ["branch", "--show-current"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function resolveMissionRecords(cwd, { client, mission } = {}) {
  let status;
  try {
    status = runMemory({ _: ["memory", "status"] }, cwd);
  } catch {
    return { mission: undefined, memoryIds: [] };
  }
  if (!status || status.enrolled === false || !Array.isArray(status.records) || !status.records.length) {
    return { mission: undefined, memoryIds: [] };
  }

  const eligibleIn = (scope) => status.records.filter((record) =>
    record.scope === scope &&
    !record.conflict &&
    Array.isArray(record.revisions) &&
    record.revisions.length === 1 &&
    ELIGIBLE_STATES.has(record.revisions[0].state));

  let targetMission = typeof mission === "string" && mission.trim() ? mission.trim() : undefined;
  if (!targetMission) {
    try {
      const rotate = runMemory({ _: ["memory", "rotate", "status"] }, cwd);
      const bindings = Array.isArray(rotate?.bindings) ? rotate.bindings : [];
      const preferred = bindings.find((b) => b.client === client && b.mission) ?? bindings.find((b) => b.mission);
      if (preferred?.mission) targetMission = preferred.mission;
    } catch {
      // Ignore rotate lookup failures; branch and project scopes remain available.
    }
  }
  if (!targetMission) {
    const branch = gitBranch(cwd);
    if (branch && eligibleIn(branch).length) targetMission = branch;
    else if (eligibleIn("project").length) targetMission = "project";
  }
  if (!targetMission) return { mission: undefined, memoryIds: [] };

  const candidates = eligibleIn(targetMission).map((record) => {
    const head = record.revisions[0];
    let text = "";
    try {
      const event = runMemory({ _: ["memory", "show", record.id] }, cwd).find((row) => row.revision === head.revision);
      if (!event) return null;
      text = [
        `[${event.kind} / ${event.state}]`,
        event.title,
        event.detail,
        event.evidence?.label ? `Evidence: ${event.evidence.status}.` : "",
      ].filter(Boolean).join(" ");
      checkExcerpt(text);
    } catch {
      return null;
    }
    const score = (record.checkpoint ? 10 : 0) + (STATE_PRIORITY[head.state] ?? 0);
    return { id: record.id, score };
  }).filter(Boolean);

  candidates.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const memoryIds = candidates.slice(0, 3).map((item) => item.id);
  return { mission: memoryIds.length ? targetMission : undefined, memoryIds };
}

export function prepareNextPromptSession({
  client,
  transcript,
  cwd = process.cwd(),
  mission,
  limit = 6,
  env = process.env,
  codexRoot,
} = {}) {
  if (!["claude", "codex"].includes(client)) {
    throw new Error("Use --client claude or --client codex.");
  }
  const transcriptPath = client === "claude"
    ? (typeof transcript === "string" && transcript.trim() ? resolve(cwd, transcript) : "")
    : (typeof transcript === "string" && transcript.trim()
      ? resolve(cwd, transcript)
      : findLatestCodexRollout(cwd, { env, root: codexRoot }));

  if (!transcriptPath || !existsSync(transcriptPath)) {
    throw new Error(client === "codex"
      ? `No Codex rollout found for ${basename(cwd) || cwd}.`
      : "Claude session transcript not found.");
  }

  const rawMessages = readTranscriptMessages(transcriptPath, client);
  const resolved = resolveMissionRecords(cwd, { client, mission });
  const maxBytes = resolved.memoryIds.length ? 5600 : 7800;
  const messages = boundMessages(rawMessages, { limit, maxBytes });

  return {
    client,
    transcript: transcriptPath,
    ...(resolved.mission ? { mission: resolved.mission } : {}),
    memoryIds: resolved.memoryIds,
    input: { messages },
  };
}
