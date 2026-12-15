// Pure check of read-only CLI argument shapes. Returns the index of the request
// (prompt) in args, or -1 when the shape is not one of the listed variants.
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/;

function isPrompt(a) {
  if (typeof a !== "string" || a.trim() === "") return false;
  if (!a.startsWith("-")) return true;
  return a.startsWith("- "); // list of requests; "* " never starts with "-"
}

export function readPromptIndex(tool, args) {
  if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) return -1;
  if (args.length !== 4 && args.length !== 6) return -1;
  let i = 0;
  const seen = new Set();
  let prompt = -1;
  let model = false;
  if (tool === "codex") {
    if (args[0] !== "exec") return -1;
    if (!["-m","--model","-s","--sandbox"].includes(args[1])) return -1;
    i = 1;
  } else if (tool !== "claude" || !["-p","--print","--model","--permission-mode"].includes(args[0])) {
    return -1;
  }
  while (i < args.length) {
    const a = args[i];
    if (a === "resume" || a === "review") return -1;
    if (isPrompt(a)) {
      if (prompt !== -1) return -1;
      prompt = i;
      i += 1;
      continue;
    }
    if (a === "-m" || a === "--model") {
      if (tool === "claude" && a === "-m") return -1;
      if (model || i + 1 >= args.length || !MODEL_ID.test(args[i + 1])) return -1;
      model = true;
      i += 2;
      continue;
    }
    if (tool === "codex" && (a === "-s" || a === "--sandbox")) {
      if (seen.has("s") || args[i + 1] !== "read-only") return -1;
      seen.add("s");
      i += 2;
      continue;
    }
    if (tool === "claude" && (a === "-p" || a === "--print")) {
      if (seen.has("p")) return -1;
      seen.add("p");
      i += 1;
      continue;
    }
    if (tool === "claude" && a === "--permission-mode") {
      if (seen.has("pm") || args[i + 1] !== "plan") return -1;
      seen.add("pm");
      i += 2;
      continue;
    }
    return -1;
  }
  if (!model || prompt === -1) return -1;
  if (tool === "claude" && !seen.has("p")) return -1;
  return prompt;
}
