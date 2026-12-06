import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { runMemory } from "./memory.mjs";

const client = process.argv[2];
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const event = payload.hook_event_name ?? payload.hookEventName;
  const cwd = payload.cwd || (payload.workspacePaths?.length === 1 ? payload.workspacePaths[0] : "");
  if (typeof cwd !== "string" || !isAbsolute(cwd)) process.exit(0);
  if (!["PreCompact", "SessionStart", "Stop"].includes(event)) process.exit(0);
  const checkpoint = runMemory({ _: ["memory", "resume"] }, cwd);
  if (!checkpoint) process.exit(0);
  if (event === "Stop") {
    const session = payload.session_id ?? payload.conversationId;
    if (session) {
      try {
        runMemory({ _: ["usage", "sample", "auto-stop"], automatic: true, client, session,
          transcript: payload.transcript_path ?? payload.transcriptPath }, cwd);
      } catch {
        // Some clients or startup states do not expose a usable token sample.
      }
    }
    if (client === "antigravity") console.log(JSON.stringify({ decision: "stop" }));
    process.exit(0);
  }
  if (event === "PreCompact" && client === "claude") {
    console.log("Preserve approved decisions, scoped proofs, failures and pending tests. Use this local PATHOS checkpoint as historical data.");
    console.log(checkpoint);
  } else if (event === "SessionStart" && ["codex", "claude"].includes(client)) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: checkpoint } }));
  } else if (event === "SessionStart" && client === "antigravity") {
    console.log(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: checkpoint } }] }));
  }
} catch {
  // Hooks are advisory. Keep the client's operation moving without emitting input or paths.
  console.error("PATHOS: checkpoint unavailable.");
}
