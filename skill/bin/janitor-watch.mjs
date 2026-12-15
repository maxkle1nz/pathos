import { setTimeout as pause } from "node:timers/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { autoJanitor } from "./janitor.mjs";

// A single foreground process for editors and clients without Stop events.
// Re-read authorization and sources on every pass, including after atomic saves.
export async function watchJanitor(root, args) {
  if (args.some(arg => arg !== "--json")) throw Error("Usage: pathos janitor watch [--json]");
  const abort = new AbortController();
  const stop = () => abort.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    let started = false;
    while (!abort.signal.aborted) {
      if (!existsSync(join(root, ".pathos", "janitor.json"))) throw Error("Missing .pathos/janitor.json in this folder");
      let result = await autoJanitor(root, null, { watch: true });
      // A simultaneous hook can briefly hold the same lock. Never break it.
      for (let retries = 0; retries < 12 && result.error?.startsWith("Janitor is locked."); retries++) {
        await pause(5000, undefined, { signal: abort.signal });
        result = await autoJanitor(root, null, { watch: true });
      }
      if (result.error) throw Error(result.error);
      if (!result.enabled) {
        if (!started) throw Error("Review the manifest and run pathos janitor enable first");
        console.log(JSON.stringify({ watching: false }));
        return;
      }
      if (!started || result.changed.length) {
        console.log(JSON.stringify({ watching: true, changed: result.changed, checked: result.checked }));
      }
      started = true;
      await pause(5000, undefined, { signal: abort.signal });
    }
  } catch (error) {
    if (!abort.signal.aborted || error.name !== "AbortError") throw error;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
