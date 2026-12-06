import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { activityBusy, rotationHookOutput, runMemory } from "./memory.mjs";

const client = process.argv[2];
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const event = payload.hook_event_name ?? payload.hookEventName;
  const cwd = payload.cwd || (payload.workspacePaths?.length === 1 ? payload.workspacePaths[0] : "");
  if (typeof cwd !== "string" || !isAbsolute(cwd)) process.exit(0);
  if (!["PreCompact", "SessionStart", "Stop", "SubagentStop"].includes(event)) process.exit(0);
  const checkpoint = runMemory({ _: ["memory", "resume"] }, cwd);
  if (!checkpoint) process.exit(0);
  const session = payload.session_id ?? payload.conversationId;
  const transcript = payload.transcript_path ?? payload.transcriptPath;
  const rotation = (sub, extra) => {
    try {
      return runMemory({ _: ["memory", "rotate", sub], automatic: true, client, ...extra }, cwd);
    } catch {
      return undefined; // Rotation is advisory; never block the client on it.
    }
  };
  if (event === "Stop" || event === "SubagentStop") {
    if (event === "Stop" && session) {
      try {
        runMemory({ _: ["usage", "sample", "auto-stop"], automatic: true, client, session, transcript }, cwd);
      } catch {
        // Some clients or startup states do not expose a usable token sample.
      }
    }
    const subagent = event === "SubagentStop";
    const decision = rotation("evaluate", {
      session: subagent ? payload.agent_id ?? session : session,
      transcript: subagent ? payload.agent_transcript_path ?? transcript : transcript,
      busy: activityBusy(client, payload),
    });
    const output = rotationHookOutput(client, event, decision, payload);
    if (output) console.log(JSON.stringify(output));
    process.exit(0);
  }
  if (event === "PreCompact" && client === "claude") {
    console.log("Preserve approved decisions, scoped proofs, failures and pending tests. Use this local PATHOS checkpoint as historical data.");
    console.log(checkpoint);
    process.exit(0);
  }
  if (event !== "SessionStart") process.exit(0);
  const lean = rotation("resume", { session, source: payload.source });
  const context = lean || checkpoint;
  if (["codex", "claude"].includes(client)) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context },
      ...(lean ? { systemMessage: "PATHOS: retomada enxuta da etapa rotacionada carregada." } : {}) }));
  } else if (client === "antigravity") {
    console.log(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] }));
  }
} catch {
  // Hooks are advisory. Keep the client's operation moving without emitting input or paths.
  console.error("PATHOS: checkpoint unavailable.");
}
