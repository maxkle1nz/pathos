import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Launchers for `pathos` in any shell: pathos.cmd for cmd/PowerShell and an extensionless POSIX
// script for Git Bash, WSL-style shells and subagent shells. Both run the same pathos.mjs.
// The folder that holds them must be on PATH.
export function shimBodies(cli, nodePath = process.execPath) {
  const posix = (path) => path.replaceAll("\\", "/");
  const sh = (path) => "'" + posix(path).replaceAll("'", "'\\''") + "'";
  if (/["%!\r\n]/.test(cli) || /["%!\r\n]/.test(nodePath)) throw new Error("Unsupported shell character in path.");
  return {
    "pathos.cmd": '@echo off\r\n"' + nodePath + '" --disable-warning=ExperimentalWarning "' + cli + '" %*\r\n',
    pathos: "#!/bin/sh\nexport MSYS2_ARG_CONV_EXCL='*'\nexec " + sh(nodePath) + " --disable-warning=ExperimentalWarning " + sh(cli) + ' "$@"\n',
  };
}

export function writeShims(dir, cli, nodePath = process.execPath) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [name, body] of Object.entries(shimBodies(cli, nodePath))) {
    const file = join(dir, name);
    writeFileSync(file, body, "utf8");
    if (name === "pathos") chmodSync(file, 0o755);
    written.push(file);
  }
  return written;
}
