// Pure check of read-only CLI argument shapes. readPromptIndex returns the index
// of the request (prompt) in args, or -1 when the shape is not one of the listed
// variants. readArgReason gives a fixed category for a rejected shape; it never
// returns values, paths or text taken from args.
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;
const AUTOCOMPACT_VALUE = "150000";
const MAX_TURNS = /^[1-9][0-9]{0,3}$/;
const MAX_TURNS_LIMIT = 1000;

const TOOLS_LIST = /^(Read|Glob|Grep)(,(Read|Glob|Grep)){0,2}$/;
const DELIMITERS = new Set(["-m", "--model", "-p", "--print", "--permission-mode",
  "--autocompact", "--max-turns", "--tools"]);

export const READ_ARG_REASONS = Object.freeze([
  "output", "workspace", "permissions", "profile", "resume",
  "tools", "model", "limits", "syntax", "other",
]);

const OUTPUT = new Set(["--json", "--output-format", "--input-format", "--output-last-message", "-o",
  "--output-schema", "--include-partial-messages", "--color", "--verbose"]);
const WORKSPACE = new Set(["-C", "--cd", "--add-dir", "--skip-git-repo-check", "--worktree", "-w"]);
const PERMISSIONS = new Set(["-s", "--sandbox", "--permission-mode", "--full-auto", "--yolo",
  "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
  "--dangerously-bypass-approvals-and-sandbox", "--permission-prompt-tool", "-a", "--ask-for-approval"]);
const PROFILE = new Set(["--profile", "--config", "--settings", "--setting-sources", "--mcp-config",
  "--strict-mcp-config", "--agents", "--system-prompt", "--append-system-prompt", "--plugin-dir"]);
const RESUME = new Set(["resume", "review", "--continue", "--resume", "-r", "--session-id",
  "--fork-session", "--from-pr"]);
const TOOLS = new Set(["--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools",
  "--tools"]);
const MODEL = new Set(["-m", "--model", "--fallback-model"]);
const LIMITS = new Set(["--autocompact", "--max-turns", "--max-budget-usd"]);

function flagCategory(tool, name) {
  if (tool === "codex") {
    if (name === "-p") return "profile";
    if (name === "-c") return "profile";
  } else if (name === "-c") {
    return "resume";
  }
  if (OUTPUT.has(name)) return "output";
  if (WORKSPACE.has(name)) return "workspace";
  if (PERMISSIONS.has(name)) return "permissions";
  if (PROFILE.has(name)) return "profile";
  if (RESUME.has(name)) return "resume";
  if (TOOLS.has(name)) return "tools";
  if (MODEL.has(name)) return "model";
  if (LIMITS.has(name)) return "limits";
  return "other";
}

function isPrompt(a) {
  if (typeof a !== "string" || a.trim() === "") return false;
  if (!a.startsWith("-")) return true;
  return a.startsWith("- "); // list of requests; "* " never starts with "-"
}

// Returns { index } for an accepted shape or { reason } for a rejected one.
function scan(tool, args, writing = false) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) return { reason: "syntax" };
  if (tool !== "codex" && tool !== "claude") return { reason: "other" };
  let i = 0;
  if (tool === "codex") {
    if (args[0] !== "exec") return { reason: RESUME.has(args[0]) ? "resume" : "syntax" };
    i = 1;
  }
  if (RESUME.has(args[i])) return { reason: "resume" };
  if (args.length <= i || isPrompt(args[i])) return { reason: "syntax" };
  const seen = new Set();
  let prompt = -1;
  while (i < args.length) {
    const a = args[i];
    if (a === "resume" || a === "review") return { reason: "resume" };
    if (isPrompt(a)) {
      if (prompt !== -1) return { reason: "syntax" };
      prompt = i;
      i += 1;
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
    if (name !== a) return { reason: flagCategory(tool, name) }; // --flag=value is never accepted
    const next = args[i + 1];
    if (a === "-m" || a === "--model") {
      if (tool === "claude" && a === "-m") return { reason: "model" };
      if (seen.has("m") || next === undefined || !MODEL_ID.test(next)) return { reason: "model" };
      seen.add("m");
      i += 2;
      continue;
    }
    if (tool === "codex" && (a === "-s" || a === "--sandbox")) {
      if (seen.has("s") || next !== (writing ? "workspace-write" : "read-only")) return { reason: "permissions" };
      seen.add("s");
      i += 2;
      continue;
    }
    if (tool === "claude" && (a === "-p" || a === "--print")) {
      if (seen.has("p")) return { reason: "syntax" };
      seen.add("p");
      i += 1;
      continue;
    }
    if (tool === "claude" && a === "--permission-mode") {
      if (seen.has("pm") || next !== (writing ? "acceptEdits" : "plan")) return { reason: "permissions" };
      seen.add("pm");
      i += 2;
      continue;
    }
    if (tool === "claude" && a === "--autocompact") {
      if (seen.has("ac") || next !== AUTOCOMPACT_VALUE) return { reason: "limits" };
      seen.add("ac");
      i += 2;
      continue;
    }
    if (tool === "claude" && a === "--max-turns") {
      if (seen.has("mt") || next === undefined || !MAX_TURNS.test(next) || Number(next) > MAX_TURNS_LIMIT) {
        return { reason: "limits" };
      }
      seen.add("mt");
      i += 2;
      continue;
    }
    if (tool === "claude" && a === "--tools") {
      // Variadic flag: accepted only as one canonical comma list, and only when the
      // token after the list is a supported flag, or the args end with the request already given.
      if (seen.has("t") || !TOOLS_LIST.test(next ?? "")) return { reason: "tools" };
      const names = next.split(",");
      if (new Set(names).size !== names.length || !names.includes("Read")) return { reason: "tools" };
      const after = args[i + 2];
      if (after === undefined ? prompt === -1 : !DELIMITERS.has(after)) return { reason: "tools" };
      seen.add("t");
      i += 2;
      continue;
    }
    return { reason: flagCategory(tool, a) };
  }
  if (seen.has("t") && !seen.has("pm")) return { reason: "permissions" };
  if (!seen.has("m") || prompt === -1) return { reason: "syntax" };
  if (tool === "claude" && !seen.has("p")) return { reason: "syntax" };
  if (writing && (!seen.has(tool === "codex" ? "s" : "pm") || seen.has("t"))) return { reason: "permissions" };
  return { index: prompt };
}

export function writePromptIndex(tool, args) {
  return scan(tool, args, true).index ?? -1;
}

export function readPromptIndex(tool, args) {
  const r = scan(tool, args);
  return r.index === undefined ? -1 : r.index;
}

// Category of the first problem in a rejected shape. Accepted shapes return
// "other" (nothing to diagnose). Output is always one of READ_ARG_REASONS.
export function readArgReason(tool, args) {
  const r = scan(tool, args);
  return r.reason !== undefined && READ_ARG_REASONS.includes(r.reason) ? r.reason : "other";
}
