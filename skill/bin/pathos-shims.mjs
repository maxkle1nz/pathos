import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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

// `agy` launchers: the vendored agy.py only runs through an explicit python, so these find one
// (py -3, python3, python) and hand over every argument.
export function agyShimBodies(agyPy) {
  if (/["%!\r\n]/.test(agyPy)) throw new Error("Unsupported shell character in path.");
  const posix = agyPy.replaceAll("\\", "/");
  const sh = "'" + posix.replaceAll("'", "'\\''") + "'";
  return {
    "agy.cmd": [
      "@echo off",
      "where py >nul 2>nul",
      "if not errorlevel 1 goto usepy",
      "where python3 >nul 2>nul",
      "if not errorlevel 1 goto usepython3",
      "where python >nul 2>nul",
      "if not errorlevel 1 goto usepython",
      "echo agy: python 3 not found on PATH 1>&2",
      "exit /b 127",
      ":usepy",
      "py -3 \"" + agyPy + "\" %*",
      "exit /b %errorlevel%",
      ":usepython3",
      "python3 \"" + agyPy + "\" %*",
      "exit /b %errorlevel%",
      ":usepython",
      "python \"" + agyPy + "\" %*",
      "exit /b %errorlevel%",
      "",
    ].join("\r\n"),
    agy: "#!/bin/sh\nexport MSYS2_ARG_CONV_EXCL='*'\nif command -v py >/dev/null 2>&1 && py -3 -c '' >/dev/null 2>&1; then exec py -3 " + sh +
      ' "$@"; fi\nfor py in python3 python; do\n  if command -v "$py" >/dev/null 2>&1; then exec "$py" ' + sh +
      ' "$@"; fi\ndone\necho "agy: python 3 not found on PATH" >&2\nexit 127\n',
  };
}

export function writeAgyShims(dir, agyPy) {
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [name, body] of Object.entries(agyShimBodies(agyPy))) {
    const file = join(dir, name);
    writeFileSync(file, body, "utf8");
    if (name === "agy") chmodSync(file, 0o755);
    written.push(file);
  }
  return written;
}

// Warning for `pathos agent doctor`: null when `agy` already resolves on PATH.
export function agyPathWarning({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const win = platform === "win32";
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path");
  const dirs = String(key ? env[key] : "").split(win ? ";" : ":").filter(Boolean);
  const names = win ? ["agy.cmd", "agy.exe", "agy.bat"] : ["agy"];
  if (dirs.some((dir) => names.some((name) => exists(join(dir, name))))) return null;
  return "agy is not on PATH. Fix: node " + fileURLToPath(new URL("./memory-install.mjs", import.meta.url)) +
    " claude --apply --shim-dir <folder-on-PATH>  (writes pathos and agy shims there)";
}
