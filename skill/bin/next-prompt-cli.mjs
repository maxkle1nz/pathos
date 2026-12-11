import { closeSync, openSync, readSync } from "node:fs";
import { generateNextPrompt, previewNextPrompt } from "./next-prompt.mjs";
import { prepareNextPromptSession } from "./next-prompt-session.mjs";
import { runMemory } from "./memory.mjs";

const maxFileBytes = 16 * 1024;
const supportedFlags = new Set(["_", "file", "mission", "memoryIds", "sendReviewed", "json"]);
const prepareFlags = new Set(["_", "client", "transcript", "mission", "limit", "json"]);
const recordId = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const scopeId = /^[A-Za-z0-9][A-Za-z0-9/._-]{0,109}$/;

function readInput(file) {
  const stdin = file === "-";
  const fd = stdin ? 0 : openSync(file, "r");
  const buffer = Buffer.alloc(maxFileBytes + 1);
  let offset = 0;
  try {
    while (offset < buffer.length) {
      const length = readSync(fd, buffer, offset, buffer.length - offset);
      if (!length) break;
      offset += length;
    }
  } finally {
    if (!stdin) closeSync(fd);
  }
  if (offset > maxFileBytes) throw Error("Next Prompt input exceeds 16 KB.");
  try {
    return JSON.parse(buffer.subarray(0, offset).toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    throw Error("Next Prompt requires a valid JSON input.");
  }
}

function withProjectMemory(input, { mission, memoryIds }, cwd) {
  if (mission === undefined && memoryIds === undefined) return input;
  if (typeof mission !== "string" || !scopeId.test(mission) || typeof memoryIds !== "string" ||
      !input || typeof input !== "object" || Array.isArray(input) || "memory" in input) {
    throw Error("Use --mission with --memory-ids and omit the input memory field.");
  }
  const ids = memoryIds.split(",");
  if (ids.length > 3 || ids.some(id => !recordId.test(id)) || new Set(ids).size !== ids.length) {
    throw Error("Select one to three distinct PATHOS record IDs.");
  }
  const status = runMemory({ _: ["memory", "status"] }, cwd);
  const memory = ids.map(id => {
    // The project north may come from the project scope when the mission scope has none.
    let matches = status.records?.filter(record => record.id === id && record.scope === mission);
    if (!matches?.length && id === "norte") matches = status.records?.filter(record => record.id === id && record.scope === "project");
    if (matches?.length !== 1 || matches[0].conflict) {
      throw Error("A selected record is missing or conflicted in this project scope.");
    }
    const [head] = matches[0].revisions;
    if (!["approved", "open", "pending", "fail", "pass"].includes(head.state)) {
      throw Error("A selected record is closed or unverified.");
    }
    const event = runMemory({ _: ["memory", "show", id] }, cwd).find(row => row.revision === head.revision);
    if (!event) throw Error("A selected revision changed. Review the context again.");
    const text = [`[${event.kind} / ${event.state}]`, event.title, event.detail,
      event.evidence.label ? `Evidence: ${event.evidence.status}.` : ""].filter(Boolean).join(" ");
    return { id, text };
  });
  return { ...input, memory };
}

export async function runNextPrompt(args, cwd) {
  if (args._[1] === "prepare") {
    if (args._.length !== 2 || Object.keys(args).some(flag => !prepareFlags.has(flag)) ||
        typeof args.client !== "string" || !["claude", "codex"].includes(args.client)) {
      throw Error("Usage: pathos next-prompt prepare --client claude|codex [--transcript <path>] [--mission <scope>] [--limit <n>]");
    }
    return prepareNextPromptSession({
      client: args.client,
      transcript: typeof args.transcript === "string" ? args.transcript : undefined,
      cwd,
      mission: typeof args.mission === "string" ? args.mission : undefined,
      limit: args.limit,
    });
  }
  if (args._.length !== 1 || Object.keys(args).some(flag => !supportedFlags.has(flag)) ||
      typeof args.file !== "string" || !args.file.length) {
    throw Error("Usage: pathos next-prompt --file <json|-> [--mission <scope> --memory-ids <id,id>] [--send-reviewed <hash>]");
  }
  const input = withProjectMemory(readInput(args.file), args, cwd);
  const preview = previewNextPrompt(input);
  if (args.sendReviewed === undefined) return { hash: preview.sha256, payload: preview.providerContext };
  return generateNextPrompt(input, { reviewedHash: args.sendReviewed });
}
