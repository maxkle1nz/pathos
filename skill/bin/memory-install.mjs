import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { planHooks, profiles, quote } from "./hook-config.mjs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { agyShimBodies, shimBodies, writeAgyShims, writeShims } from "./pathos-shims.mjs";
import { handleClosedPipes } from "./cli-stdio.mjs";

handleClosedPipes();

const rawArgs = process.argv.slice(2);
const withProximo = rawArgs.includes("--with-proximo");
const shimIndex = rawArgs.indexOf("--shim-dir");
const shimDir = shimIndex === -1 ? null : rawArgs[shimIndex + 1];
if (shimIndex !== -1 && (!shimDir || shimDir.startsWith("--"))) {
  console.error("--shim-dir needs a folder, for example --shim-dir D:/Tools/pathos/bin");
  process.exit(2);
}
const positional = rawArgs.filter((arg, index) => arg !== "--with-proximo" && (shimIndex === -1 || (index !== shimIndex && index !== shimIndex + 1)));
const [client, mode, customFile] = positional;
const profile = profiles[client];
if (!profile || !["--preview", "--apply"].includes(mode) || positional.length > 3) {
  console.error("Usage: node memory-install.mjs codex|claude|antigravity --preview|--apply [config-file] [--with-proximo] [--shim-dir <folder-on-PATH>]");
  process.exit(2);
}
if (withProximo && !["claude", "codex"].includes(client)) {
  console.error("--with-proximo is supported only for claude and codex.");
  process.exit(2);
}

const file = resolve(customFile || profile.file);
const script = fileURLToPath(new URL("./memory-hook.mjs", import.meta.url));
const old = existsSync(file) ? readFileSync(file, "utf8") : null;
const { added, config } = planHooks(client, script, old);
let proximoReport;
let proximoChanged = false;
if (withProximo) {
  const pathosCli = resolve(fileURLToPath(new URL("../../bin/pathos.mjs", import.meta.url)));
  if (client === "claude") {
    const sourceDir = resolve(fileURLToPath(new URL("../../integrations/claude-code/pathos-proximo", import.meta.url)));
    const targetDir = join(dirname(file), "skills", "pathos-proximo");
    const env = config.env && typeof config.env === "object" && !Array.isArray(config.env) ? config.env : (config.env = {});
    if (env.PATHOS_CLI !== pathosCli) {
      env.PATHOS_CLI = pathosCli;
      proximoChanged = true;
    }
    proximoReport = { enabled: true, source: sourceDir, target: targetDir, pathosCli, applied: false };
    if (mode === "--apply") {
      mkdirSync(join(targetDir, ".claude-plugin"), { recursive: true, mode: 0o700 });
      mkdirSync(join(targetDir, "hooks"), { recursive: true, mode: 0o700 });
      cpSync(join(sourceDir, ".claude-plugin", "plugin.json"), join(targetDir, ".claude-plugin", "plugin.json"));
      cpSync(join(sourceDir, "hooks", "hooks.json"), join(targetDir, "hooks", "hooks.json"));
      cpSync(join(sourceDir, "hooks", "register.js"), join(targetDir, "hooks", "register.js"));
      proximoReport.applied = true;
    }
  } else if (client === "codex") {
    const wrapperScript = resolve(fileURLToPath(new URL("../../integrations/codex/pathos-proximo-editor.mjs", import.meta.url)));
    const shimDir = join(dirname(file), "bin");
    const isWin = process.platform === "win32";
    const shimFile = join(shimDir, isWin ? "pathos-proximo-editor.cmd" : "pathos-proximo-editor");
    const shimBody = isWin
      ? `@echo off\r\nset "PATHOS_CLI=${pathosCli}"\r\n"${process.execPath}" --disable-warning=ExperimentalWarning "${wrapperScript}" %*\r\n`
      : `#!/bin/sh\nPATHOS_CLI=${quote(pathosCli)} exec ${quote(process.execPath)} --disable-warning=ExperimentalWarning ${quote(wrapperScript)} "$@"\n`;
    proximoReport = {
      enabled: true,
      target: shimFile,
      visual: shimFile,
      pathosCli,
      gitSafety: 'Set git config --global core.editor before setting VISUAL, or set VISUAL only when launching Codex.',
      applied: false,
    };
    if (mode === "--apply") {
      mkdirSync(shimDir, { recursive: true, mode: 0o700 });
      writeFileSync(shimFile, shimBody, { encoding: "utf8", mode: isWin ? 0o600 : 0o755 });
      if (!isWin) chmodSync(shimFile, 0o755);
      proximoReport.applied = true;
    }
  }
}

// --shim-dir writes pathos.cmd and an extensionless POSIX `pathos` so cmd, PowerShell and Git Bash all find it.
let shimReport;
if (shimDir) {
  const cli = resolve(fileURLToPath(new URL("./pathos.mjs", import.meta.url)));
  const dir = resolve(shimDir);
  const agyPy = resolve(fileURLToPath(new URL("../agy/agy.py", import.meta.url)));
  shimReport = { dir, files: [...Object.keys(shimBodies(cli)), ...Object.keys(agyShimBodies(agyPy))].map((name) => join(dir, name)), cli, agy: agyPy,
    path: "Add " + dir + " to PATH (Windows user PATH; Git Bash inherits it).", applied: false };
  if (mode === "--apply") {
    writeShims(dir, cli);
    writeAgyShims(dir, agyPy);
    shimReport.applied = true;
  }
}

const changed = Object.keys(added).length > 0 || proximoChanged;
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
console.log(JSON.stringify({
  client,
  file,
  changed,
  applied: changed && mode === "--apply",
  added,
  ...(proximoReport ? { proximo: proximoReport } : {}),
  ...(shimReport ? { shims: shimReport } : {}),
}, null, 2));
