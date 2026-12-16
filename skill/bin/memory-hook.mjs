import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { handleClosedPipes } from "./cli-stdio.mjs";
import { unreadTellNotice } from "./tell-state.mjs";
import { checksNotice } from "./memory-checks-notice.mjs";
import { activeDecisionsNotice, markDelivered, promisesNotice, sintoniaNotice, rotationHook, rotationHookOutput, rotationPendingNotice, runMemory } from "./memory.mjs";
import { responseLine } from "./usage-quota.mjs";
import { foundNoticeForCwd, renewRoleForSession } from "./found.mjs";
import { n1ndNotice, policyHint, trackStop } from "./n1nd.mjs";
import { poolDispatchNotice } from "./pool.mjs";
import { headlightErrorNotice, shouldRollHeadlight, spawnHeadlight, spawnSweep } from "./memory-headlight.mjs";

handleClosedPipes();

const EVENTS = ["PreCompact", "SessionStart", "SessionEnd", "Stop", "SubagentStop", "UserPromptSubmit"];
const client = process.argv[2];
try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const event = payload.hook_event_name ?? payload.hookEventName;
  if (!EVENTS.includes(event)) process.exit(0);
  const raw = payload.cwd || (payload.workspacePaths?.length === 1 ? payload.workspacePaths[0] : "");
  const cwd = typeof raw === "string" && isAbsolute(raw) ? raw : "";
// JANITOR-BEGIN
  if (cwd && (event === "Stop" || (event === "SubagentStop" && client !== "antigravity") || (client === "codex" && event === "UserPromptSubmit")) &&
      ["claude", "codex", "antigravity"].includes(client) &&
      !/^[\\/]{2}/.test(cwd)) {
    try {
      const { autoJanitor } = await import("./janitor.mjs");
      await autoJanitor(cwd, { client, event });
    } catch { /* Never interfere with Stop, usage or handoff. */ }
  }
// JANITOR-END
  const session = payload.session_id ?? payload.conversationId;
  const transcript = payload.transcript_path ?? payload.transcriptPath;
  // Rotation is advisory; it never blocks the client. It follows the session, not the folder.
  const rotation = () => {
    try {
      return rotationHook(client, event, payload);
    } catch {
      return undefined;
    }
  };
  const decisions = () => {
    try {
      return activeDecisionsNotice(cwd);
    } catch {
      return { text: "", shownRevisions: [] };
    }
  };
  const checkpoint = (excludeRevisions = []) => {
    try {
      return cwd ? runMemory({ _: ["memory", "resume"], excludeRevisions, excludePromises: true }, cwd) : "";
    } catch {
      return "";
    }
  };
  const promises = () => {
    try {
      return promisesNotice(cwd);
    } catch {
      return "";
    }
  };

  if (event === "SessionEnd") {
    if (client === "claude") {
      try {
        spawnHeadlight(client, transcript, session, process.env, "SessionEnd");
      } catch {
        // Headlights never block SessionEnd.
      }
    }
    process.exit(0);
  }
  if (event === "Stop" || event === "SubagentStop") {
    if (event === "Stop" && ["claude", "codex"].includes(client)) {
      try {
        if (shouldRollHeadlight(client, transcript, session)) spawnHeadlight(client, transcript, session, process.env, "Stop");
      } catch {
        // Headlights never delay or break Stop.
      }
    }
    let line = "";
    if (event === "Stop" && session && cwd) {
      try {
        const sample = runMemory({ _: ["usage", "sample", "auto-stop"], automatic: true, client, session, transcript }, cwd);
        trackStop(cwd,process.env,sample,session);
        const usageLine = ["claude", "codex"].includes(client)
          ? process.env.PATHOS_USAGE_LINE !== "0"
          : client === "antigravity" && process.env.PATHOS_USAGE_LINE === "1";
        if (usageLine) line = responseLine(sample);
      } catch {
        // Some clients or startup states do not expose a usable token sample.
      }
    }
    let output = rotationHookOutput(client, event, rotation(), payload);
    // The usage line is shown to the user only; the model never receives it as an instruction.
    if (line) output = { ...(output ?? {}), systemMessage: [output?.systemMessage, line].filter(Boolean).join("\n") };
    if (output) console.log(JSON.stringify(output));
    process.exit(0);
  }
  if (event === "PreCompact") {
    const promisesText = promises();
    if (client === "antigravity") {
      if (promisesText) console.log(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: promisesText } }] }));
      process.exit(0);
    }
    if (!["claude", "codex"].includes(client)) process.exit(0);
    try {
      // Capture attunement moments from the raw transcript before it is compressed; detached, best effort.
      spawnHeadlight(client, transcript, session, process.env, event);
    } catch {
      // Headlights never block the checkpoint below.
    }
    const { text: decisionsText, shownRevisions } = decisions();
    const resumeText = checkpoint(shownRevisions);
    const text = [decisionsText, promisesText, resumeText].filter(Boolean).join("\n\n");
    if (text) {
      console.log("Preserve approved decisions, scoped proofs, failures and pending tests. Use this local PATHOS checkpoint as historical data.");
      console.log(text);
    }
    process.exit(0);
  }

  // SessionStart and UserPromptSubmit: the lean resume reaches only the direct successor of a /clear.
  // PATHOS_HEADLIGHT_SWEEP=0 skips the sweep, e.g. for a lab with a fresh PATHOS_MEMORY_HOME, where every session of
  // the account would look pending and be paid for again.
  if (event === "SessionStart" && ["claude", "codex"].includes(client) && process.env.PATHOS_HEADLIGHT_SWEEP !== "0") {
    try {
      spawnSweep(client, session, transcript, process.env);
    } catch {
      // Headlight sweeps never block SessionStart.
    }
  }
  const lean = rotation();
  const notice = "PATHOS: retomada enxuta da etapa rotacionada carregada" + (lean?.gate === "pass" ? "." : " (gate: " + lean?.gate + ").");
  const promisesText = event === "SessionStart" ? promises() : "";
  const tellsText = event === "SessionStart" ? unreadTellNotice({ cwd, client }) : "";
  let checksText = "";
  if (event === "SessionStart") {
    try { checksText = checksNotice(cwd); } catch { checksText = ""; }
  }
  let poolText = "";
  if (event === "SessionStart") {
    try {
      const role = renewRoleForSession({ cwd, client, session: typeof session === "string" ? session : "" });
      if (role?.roles.includes("delegador")) poolText = poolDispatchNotice();
    } catch {
      // Roles and the pool are advisory and never block SessionStart.
    }
  }
  let sinceText = "";
  if (event === "SessionStart" && cwd) {
    try {
      const script = fileURLToPath(new URL("./map-since-notice.mjs", import.meta.url));
      sinceText = execFileSync(process.execPath, [script, cwd], {
        timeout: 275, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      // Skip the optional Git summary when it cannot fit in SessionStart.
    }
  }
  let continuity="";
  if(event==="SessionStart" && ["codex","claude"].includes(client) && !lean?.text && payload.source!=="clear"){
    try{continuity=await (await import("./specialist-notice.mjs")).specialistNotice(cwd);}
    catch{ /* Optional in older installations. */ }
  }
  const toolsText = event === "SessionStart" ? [n1ndNotice(cwd),continuity].filter(Boolean).join("\n")
    : event === "UserPromptSubmit" && ["codex", "claude"].includes(client) ? policyHint(cwd, { ...process.env, PATHOS_N1ND_CLIENT: client }, payload.prompt) : "";
  if (!lean?.text && toolsText && event === "UserPromptSubmit") {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: toolsText } }));
    process.exit(0);
  }
  if (lean?.text) {
    const context = [lean.text, poolText, toolsText, checksText, promisesText, tellsText, sinceText].filter(Boolean).join("\n\n");
    if (client === "antigravity") console.log(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] }));
    else console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context }, systemMessage: notice }));
    markDelivered(lean.delivery);
    process.exit(0);
  }
  if (event !== "SessionStart") process.exit(0);
  let pending = "";
  try {
    pending = rotationPendingNotice(client, payload);
  } catch {
    pending = "";
  }
  if (["claude", "codex"].includes(client)) {
    try {
      const headlightErr = headlightErrorNotice();
      if (headlightErr) pending = [pending, headlightErr].filter(Boolean).join("\n");
    } catch {
      // Headlight errors are advisory and must never break SessionStart.
    }
  }
  let foundText = "";
  try {
    foundText = foundNoticeForCwd(cwd);
  } catch {
    foundText = "";
  }
  const { text: decisionsText, shownRevisions } = decisions();
  // A /clear without a matching request starts clean: no general checkpoint that could belong to another agent.
  const resumeText = payload.source === "clear" ? "" : checkpoint(shownRevisions);
  // Antigravity is an executor, not a conversation partner: it gets decisions and resume, never the Sintonia card.
  let sintoniaText = "";
  try {
    if (client !== "antigravity") sintoniaText = sintoniaNotice(cwd);
  } catch {
    sintoniaText = "";
  }
  const context = [sintoniaText, poolText, toolsText, decisionsText, checksText, promisesText, tellsText, resumeText, sinceText, foundText, pending].filter(Boolean).join("\n\n");
  if (!context) process.exit(0);
  if (["codex", "claude"].includes(client)) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }));
  } else if (client === "antigravity") {
    console.log(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: context } }] }));
  }
} catch {
  // Hooks are advisory. Keep the client's operation moving without emitting input or paths.
  console.error("PATHOS: checkpoint unavailable.");
}
