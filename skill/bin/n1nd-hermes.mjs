import { policyHint } from "./n1nd.mjs";
import { isAbsolute, resolve } from "node:path";

// Hermes includes conversation history in the envelope. Never forward or log it.
let response = {};
try {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes <= 8 * 1024 * 1024) chunks.push(chunk);
  }
  if (bytes <= 8 * 1024 * 1024) {
    const { hook_event_name, cwd, extra, session_id } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (hook_event_name === "pre_llm_call" && typeof cwd === "string" && isAbsolute(cwd) &&
        resolve(cwd) === process.cwd() && !cwd.startsWith("\\\\") && !cwd.startsWith("//")) {
// JANITOR-BEGIN
      try {
        const { autoJanitor } = await import("./janitor.mjs");
        await autoJanitor(cwd, { client: "hermes", event: hook_event_name });
      } catch { /* Preserve Hermes' normal response even if a document conflicts. */ }
// JANITOR-END
      const context = policyHint(cwd, { ...process.env, PATHOS_N1ND_CLIENT: "hermes" }, extra?.user_message);
      let continuity="";
      try{continuity=await (await import("./specialist-notice.mjs")).specialistNotice(cwd,process.env,session_id || "parent-"+process.ppid);}
      catch{ /* Keep the existing local advice. */ }
      if (context || continuity) response = { context:[context,continuity].filter(Boolean).join("\n") };
    }
  }
} catch { /* Never interrupt the agent or print private payloads. */ }
process.stdout.write(JSON.stringify(response) + "\n");
