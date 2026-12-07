import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const [client, mode, customFile] = process.argv.slice(2);
const home = homedir();
const profiles = {
  codex: { file: join(process.env.CODEX_HOME || join(home, ".codex"), "hooks.json"), events: ["SessionStart", "PreCompact", "Stop", "SubagentStop"] },
  claude: { file: join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json"), events: ["SessionStart", "PreCompact", "SessionEnd", "Stop", "SubagentStop", "UserPromptSubmit"] },
  antigravity: { file: join(home, ".gemini", "config", "hooks.json"), events: ["SessionStart", "PreCompact", "Stop"] },
};
const profile = profiles[client];
if (!profile || !["--preview", "--apply"].includes(mode)) {
  console.error("Usage: node memory-install.mjs codex|claude|antigravity --preview|--apply [config-file]");
  process.exit(2);
}

function quote(path) {
  if (process.platform === "win32") {
    if (/["%!\r\n]/.test(path)) throw new Error("Unsupported shell character in path.");
    return '"' + path + '"';
  }
  return "'" + path.replaceAll("'", "'\\''") + "'";
}

const file = resolve(customFile || profile.file);
const script = fileURLToPath(new URL("./memory-hook.mjs", import.meta.url));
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
const old = existsSync(file) ? readFileSync(file, "utf8") : null;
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
const changed = Object.keys(added).length > 0;
if (mode === "--apply" && changed) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const suffix = ".pathos-" + randomUUID();
  if (old !== null) writeFileSync(file + suffix + ".bak", old, { flag: "wx", mode: 0o600 });
  const next = file + suffix + ".tmp";
  writeFileSync(next, JSON.stringify(config, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  const current = existsSync(file) ? readFileSync(file, "utf8") : null;
  if (current !== old) throw new Error("Configuration changed concurrently. Review and retry.");
  renameSync(next, file);
}
console.log(JSON.stringify({ client, file, changed, applied: changed && mode === "--apply", added }, null, 2));
