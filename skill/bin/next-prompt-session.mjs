import { execFileSync } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { runMemory } from "./memory.mjs";
import { checkExcerpt } from "./memory-extract.mjs";
import { askedTail, createMessageParser, sliceSafe } from "./memory-headlight.mjs";
import { parseLine, readRange, readTailLines } from "./panorama-tail.mjs";
import { lines, sessionRoots } from "./usage-native.mjs";

const MAX_HEADER_BYTES = 256 * 1024;
const ELIGIBLE_STATES = new Set(["approved", "open", "pending", "fail", "pass"]);
const STATE_PRIORITY = { fail: 4, open: 3, pending: 2, pass: 1, approved: 0 };
const MAX_MEMORY_CHARS = 700;
const NORTH_ID = "norte";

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

const LOCAL = "[local path]";
const VERSION_CONTEXT = /(?:\bv|\b(?:vers[aã]o|version|release|build|rc|tag)\s*)$/i;
const UNIX_ROOTS = "Users|home|var|etc|mnt|srv|tmp|opt|usr|root|private|Volumes|proc|dev";

// A URL keeps host and path. The scheme separator, credentials, query and fragment are dropped:
// the excerpt filter rejects "s:/", and a query string can carry a token.
function maskUrl(_match, scheme, rest) {
  if (/^file$/i.test(scheme)) return LOCAL;
  const trail = rest.match(/[.,;:!?)\]]+$/)?.[0] ?? "";
  const body = rest.slice(0, rest.length - trail.length).replace(/^[^/@]*@/, "").replace(/[?#].*$/, "");
  return (body || scheme) + trail;
}

// Only a real IPv4 address is masked: four parts up to 255, not glued to other digits or dots,
// not a version (first part 0, or written after "v", "versão", "version", "release"...).
// A four-part version is written "v0.16.5.1", which the excerpt filter accepts as it is.
function maskDotted(text) {
  return text.replace(/(?<![\w.])\d+(?:\.\d+){3,}(?![\w]|\.\d)/g, (match, offset) => {
    const parts = match.split(".");
    if (parts.length !== 4) return parts.some((p) => p.length <= 3) ? "[ip]" : match;
    const versionLike = parts[0] === "0" || VERSION_CONTEXT.test(text.slice(Math.max(0, offset - 12), offset));
    if (!versionLike && parts.every((p) => p.length <= 3 && Number(p) <= 255)) return "[ip]";
    if (parts.every((p) => p.length > 3)) return match;
    return /v$/i.test(text.slice(0, offset)) ? match : "v" + match;
  });
}

export function scrubForPrompt(value) {
  return String(value ?? "")
    .replace(/\b([a-z][a-z0-9+.-]{1,15}):\/\/([^\s"'<>]*)/gi, maskUrl)
    .replace(/(?<![\w])[a-z]:[\\/][^\s"'<>]*/gi, LOCAL)
    .replace(/\\\\[^\\\s]+\\[^\s]*/g, LOCAL)
    .replace(/(?<![\w])~[\\/][^\s"'<>]*/g, LOCAL)
    .replace(new RegExp(`(^|[\\s("'=])\\/(?:${UNIX_ROOTS})\\/[^\\s"'<>)]*`, "g"), "$1" + LOCAL)
    // "feat:/api" is not a path, but the filter would reject the whole excerpt for "t:/".
    .replace(/([a-z]):([\\/])/gi, "$1: $2")
    .replace(/ +\[local path\]/g, " " + LOCAL)
    .replace(/\n{3,}/g, "\n\n")
    .split("\n").map(maskDotted).join("\n")
    .trim();
}

const FOOTER_MARK = /^\s*(?:[-*]\s*)?(?:🔄|⏭️?|💡|❓)/u;
const DECISION = /❓/u;

// The end of an assistant reply holds what the user answers: keep the footer (🔄/⏭️/💡/❓)
// and the decision line whole, and fill the rest of the budget with the start of the reply.
function clipAssistant(clean, maxChars) {
  const lines = clean.split("\n");
  let start = -1;
  // The footer is the contiguous block of marked lines (blank lines allowed) at the very end.
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
    if (FOOTER_MARK.test(lines[i])) start = i;
    else if (lines[i].trim()) break;
  }
  if (start > 0 && lines[start - 1].trim() === "---") start -= 1;
  let footer = start >= 0 ? lines.slice(start).join("\n").trim() : "";
  const decisionIndex = lines.findLastIndex((line) => DECISION.test(line));
  const decision = decisionIndex >= 0 && (start < 0 || decisionIndex < start) ? lines[decisionIndex].trim() : "";
  const keep = [decision, footer].filter(Boolean).join("\n");
  if (!keep) return "…" + sliceSafe(clean, -(maxChars - 1));
  const room = maxChars - keep.length - 3;
  if (room < Math.min(200, maxChars / 4)) {
    // Footer too long: keep its tail, always with the decision line.
    const tail = askedTail(keep, Math.max(0, maxChars - 2));
    return tail.length < maxChars ? tail : "…" + sliceSafe(tail, -(maxChars - 1));
  }
  const body = (start >= 0 ? lines.slice(0, start) : lines).filter((_, i) => i !== decisionIndex || !decision).join("\n").trim();
  return sliceSafe(body, 0, room).trimEnd() + "\n…\n" + keep;
}

function clipText(value, maxChars, fromTail = false) {
  const clean = scrubForPrompt(value);
  if (!clean) return "";
  if (clean.length <= maxChars) return clean;
  if (fromTail) return clipAssistant(clean, maxChars);
  return sliceSafe(clean, 0, maxChars - 1) + "…";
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
    return execFileSync("git", ["branch", "--show-current"], { windowsHide: true,
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

export function resolveMissionRecords(cwd, { client, mission, context = [] } = {}) {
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

  const load = (record) => {
    const head = record.revisions[0];
    try {
      const event = runMemory({ _: ["memory", "show", record.id] }, cwd).find((row) => row.revision === head.revision);
      if (!event) return null;
      // Same text the CLI rebuilds in withProjectMemory; the engine refuses more than 700 characters.
      const text = [
        `[${event.kind} / ${event.state}]`,
        event.title,
        event.detail,
        event.evidence?.label ? `Evidence: ${event.evidence.status}.` : "",
      ].filter(Boolean).join(" ");
      if (text.length > MAX_MEMORY_CHARS) return null;
      checkExcerpt(text);
      return { id: record.id, text, at: typeof event.at === "string" ? event.at : "", state: head.state, checkpoint: Boolean(record.checkpoint) };
    } catch {
      return null;
    }
  };

  // The project north is pinned: it comes from the mission scope, or from the project scope.
  const northRecord = eligibleIn(targetMission).find((record) => record.id === NORTH_ID) ??
    eligibleIn("project").find((record) => record.id === NORTH_ID);
  const north = northRecord ? load(northRecord) : null;
  const candidates = eligibleIn(targetMission).filter((record) => record.id !== NORTH_ID).map(load).filter(Boolean);
  const ranked = rankMemory(candidates, context);
  const picked = [...(north ? [north] : []), ...ranked].slice(0, 3);
  const memoryIds = picked.map((item) => item.id);
  const memoryBytes = picked.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item.text), "utf8") + item.id.length + 16, 0);
  return { mission: memoryIds.length ? targetMission : undefined, memoryIds, memoryBytes };
}

const STOPWORDS = new Set(("that this with from have will what when your para como mais pelo pela isso esta este essa esse " +
  "sobre entre ainda agora depois antes também tambem quando onde porque fazer feito pode deve cada todo toda todos " +
  "only into then than there their they them were been does done should would could about after before").split(" "));

export function topicTokens(text) {
  return String(text ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .split(/[^a-z0-9]+/).filter((word) => word.length >= 4 && !STOPWORDS.has(word) && !/^\d+$/.test(word));
}

// Deterministic ranking: overlap with the subject of the latest messages (the last one weighs most),
// a small bonus for open work, and recency relative to the newest candidate. Ties: newer, then id.
export function rankMemory(candidates, context = []) {
  const weights = new Map();
  const recent = context.slice(-3);
  recent.forEach((text, index) => {
    const weight = index + 1 + (3 - recent.length);
    for (const word of topicTokens(text)) weights.set(word, Math.max(weights.get(word) ?? 0, weight));
  });
  const newest = candidates.reduce((max, item) => Math.max(max, Date.parse(item.at) || 0), 0);
  const scored = candidates.map((item) => {
    const words = new Set(topicTokens(item.text.replace(/^\[[^\]]*\]/, "")));
    let overlap = 0;
    for (const word of words) overlap += weights.get(word) ?? 0;
    const relevance = words.size ? overlap / Math.sqrt(words.size) : 0;
    const ageDays = newest && Date.parse(item.at) ? (newest - Date.parse(item.at)) / 86400000 : 30;
    const score = relevance * 4 + (STATE_PRIORITY[item.state] ?? 0) * 0.5 + (item.checkpoint ? 2 : 0) + 2 * Math.exp(-ageDays / 14);
    return { ...item, score: Math.round(score * 1e6) / 1e6 };
  });
  return scored.sort((a, b) => b.score - a.score || (b.at > a.at ? 1 : b.at < a.at ? -1 : 0) || a.id.localeCompare(b.id));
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
  const context = rawMessages.slice(-3).map((msg) => msg.content);
  const resolved = resolveMissionRecords(cwd, { client, mission, context });
  // The engine refuses more than 8192 bytes for messages plus memory together.
  const maxBytes = resolved.memoryIds.length ? Math.min(5600, 8000 - resolved.memoryBytes) : 7800;
  const messages = boundMessages(rawMessages, { limit, maxBytes });

  return {
    client,
    transcript: transcriptPath,
    ...(resolved.mission ? { mission: resolved.mission } : {}),
    memoryIds: resolved.memoryIds,
    input: { messages },
  };
}
