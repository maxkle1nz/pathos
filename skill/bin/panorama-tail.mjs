import { readSync } from "node:fs";
import { win32 } from "node:path";

export const TAIL_BYTES = 16 * 1024;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const RECENT_MS = 2 * 60 * 1000;

export function readRange(fd, size, offset) {
  const bytes = Buffer.alloc(size);
  let count = 0;
  while (count < size) {
    const read = readSync(fd, bytes, count, size - count, offset + count);
    if (!read) break;
    count += read;
  }
  return bytes.subarray(0, count);
}

export function parseLine(line) {
  try { return JSON.parse(line); } catch { return null; }
}

export function readTailLines(fd, size, tailBytes = TAIL_BYTES) {
  const start = Math.max(0, size - tailBytes);
  const tail = readRange(fd, size - start, start);
  // When the slice lands mid-line, never pass the partial leading fragment to the parser.
  const cutLine = start > 0 && readRange(fd, 1, start - 1)[0] !== 10;
  const splitAt = cutLine ? tail.indexOf(10) + 1 : 0;
  if (cutLine && splitAt === 0) throw new Error("Cauda da sessão indisponível");
  return tail.subarray(splitAt).toString("utf8").split("\n");
}

export function classifySessionState({ turnOpen, lastAt, now, recentMs = RECENT_MS }) {
  return turnOpen || now - lastAt < recentMs ? "working" : "idle";
}

export function projectFromCwd(cwd) {
  if (typeof cwd !== "string") return "";
  const trimmed = cwd.trim();
  if (!trimmed) return "";
  return win32.basename(trimmed) || trimmed.replace(/[\\/]+$/, "");
}

const WRAPPER_TAG_RE = /^<(local-command-caveat|command-name|command-message|local-command-stdout|system-reminder|task-notification|bash-input|bash-stdout)\b/i;

export function truncateTitle(raw, maxLen = 60) {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed || collapsed === "..." || collapsed === "…") return "";
  if (collapsed.length <= maxLen) return collapsed;
  const hard = collapsed.slice(0, maxLen - 1);
  const lastSpace = hard.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor((maxLen - 1) * 0.6) ? hard.slice(0, lastSpace) : hard;
  return `${cut.replace(/[\s.,;:!?-]+$/, "") || hard.trimEnd()}…`;
}

export function extractTextFromClaudeContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const block of content) {
    if (block && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join(" ");
}

export function normalizeClaudeTitleCandidate(raw) {
  const text = extractTextFromClaudeContent(raw);
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  if (!trimmed || WRAPPER_TAG_RE.test(trimmed)) return "";
  const unwrapped = trimmed.replace(/<\/?pasted_content\b[^>]*>/gi, " ");
  return truncateTitle(unwrapped, 60);
}
