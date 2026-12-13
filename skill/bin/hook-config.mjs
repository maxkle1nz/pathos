import { homedir } from "node:os";
import { join } from "node:path";

const home = homedir();
export const profiles = {
  codex: { file: join(process.env.CODEX_HOME || join(home, ".codex"), "hooks.json"), events: ["SessionStart", "PreCompact", "Stop", "SubagentStop", "UserPromptSubmit"] },
  claude: { file: join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json"), events: ["SessionStart", "PreCompact", "SessionEnd", "Stop", "SubagentStop", "UserPromptSubmit"] },
  antigravity: { file: join(home, ".gemini", "config", "hooks.json"), events: ["SessionStart", "PreCompact", "Stop"] },
};

export function quote(path) {
  if (process.platform === "win32") {
    if (/["%!\r\n]/.test(path)) throw new Error("Unsupported shell character in path.");
    return '"' + path + '"';
  }
  return "'" + path.replaceAll("'", "'\\''") + "'";
}

export function planHooks(client, script, old) {
  const profile = profiles[client];
  const command = quote(process.execPath) + " --disable-warning=ExperimentalWarning " + quote(script) + " " + client;
  const handler = { type: "command", command, timeout: 8 };
  if (["claude", "codex"].includes(client) && process.platform === "win32") {
    const powershell = "& '" + process.execPath.replaceAll("'", "''") + "' --disable-warning=ExperimentalWarning '" +
      script.replaceAll("'", "''") + "' " + client;
    if (client === "claude") {
      handler.shell = "powershell";
      handler.command = powershell;
    } else {
      handler.commandWindows = powershell;
    }
  }
  if (client === "antigravity" && process.platform === "win32") {
    handler.command = "node --disable-warning=ExperimentalWarning " + quote(script.replaceAll("\\", "/")) + " antigravity";
  }
  const config = old ? JSON.parse(old.replace(/^\uFEFF/, "")) : {};
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Expected config object.");
  const destination = client === "antigravity"
    ? (config["pathos-continuous"] ??= {}) : (config.hooks ??= {});
  if (typeof destination !== "object" || Array.isArray(destination)) throw new Error("Expected hooks map.");
  const added = {};
  for (const event of profile.events) {
    const handlers = destination[event] ??= [];
    if (!Array.isArray(handlers)) throw new Error("Existing hook config format is unsupported.");
    if (client === "antigravity") {
      const prior = config.hooks?.[event];
      if (Array.isArray(prior)) {
        const remaining = prior.filter((group) => !(Array.isArray(group?.hooks) && group.hooks.length === 1 &&
          [command, handler.command].includes(group.hooks[0]?.command)));
        if (remaining.length !== prior.length) {
          if (remaining.length) config.hooks[event] = remaining;
          else delete config.hooks[event];
          if (!Object.keys(config.hooks).length) delete config.hooks;
          added[event] = handler;
        }
      }
      if (!handlers.some((hook) => hook?.command === handler.command)) {
        handlers.push(handler);
        added[event] = handler;
      }
      continue;
    }
    const oldHook = handlers.flatMap((group) => group?.hooks ?? []).find((item) => item?.command === handler.command ||
      (client === "antigravity" && item?.command === command));
    if (oldHook) {
      if (oldHook.command !== handler.command) {
        oldHook.command = handler.command;
        added[event] = { hooks: [oldHook] };
      }
      if (handler.commandWindows && oldHook.commandWindows !== handler.commandWindows) {
        oldHook.commandWindows = handler.commandWindows;
        added[event] = { hooks: [oldHook] };
      }
      continue;
    }
    const entry = { hooks: [handler] };
    handlers.push(entry);
    added[event] = entry;
  }
  return { added, config };
}
