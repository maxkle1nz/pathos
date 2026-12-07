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
