import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function vault(provider) {
  if (typeof provider !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(provider) ||
      /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(provider)) {
    throw new Error("Invalid credential name.");
  }
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA || !process.env.SystemRoot) return null;
  const directory = join(process.env.LOCALAPPDATA, ".pathos", "credentials");
  return { directory, file: join(directory, provider + ".dpapi") };
}

const encoding = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::InputEncoding = [Console]::OutputEncoding; ";

function powershell(script, input = "") {
  const exe = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script64 = Buffer.from("$ErrorActionPreference = 'Stop'; " + encoding + script, "utf16le").toString("base64");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PSMODULEPATH"));
  const result = spawnSync(exe, ["-NoProfile", "-NonInteractive", "-EncodedCommand", script64], {
    env, input, encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 32768,
  });
  if (result.status !== 0) throw new Error("Windows could not process the credential.");
  return result.stdout.trim();
}

export function readCredential(provider) {
  const location = vault(provider);
  if (!location || !existsSync(location.file)) return "";
  const encrypted = readFileSync(location.file, "utf8");
  return powershell(
    "$secret = ConvertTo-SecureString ([Console]::In.ReadToEnd()); " +
    "$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret); " +
    "try { [Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)) } " +
    "finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }",
    encrypted,
  );
}

export function credentialCommand(args) {
  const [, command, provider] = args._;
  const location = vault(provider);
  if (command === "status") return { provider, backend: location ? "windows-dpapi" : null,
    configured: Boolean(location && existsSync(location.file)) };
  if (command !== "set" || Boolean(args.clipboard) === Boolean(args.stdin)) {
    throw new Error("Use credentials status <provider> or credentials set <provider> --clipboard|--stdin.");
  }
  if (!location) throw new Error("This local credential store is available on Windows. Use the provider environment variable on other systems.");
  const source = args.clipboard ? "(Get-Clipboard -Raw)" : "[Console]::In.ReadToEnd()";
  const pattern = provider === "cerebras" ? "^csk-[A-Za-z0-9_-]{20,}$" : "^[!-~]{16,4096}$";
  const encrypted = powershell(
    "$value = " + source + ".Trim(); " +
    "if ($value -cnotmatch '" + pattern + "') { throw 'Invalid credential format.' }; " +
    "[Console]::Write((ConvertFrom-SecureString (ConvertTo-SecureString $value -AsPlainText -Force)))",
    args.stdin ? readFileSync(0, "utf8") : "",
  );
  mkdirSync(location.directory, { recursive: true, mode: 0o700 });
  const temp = join(location.directory, randomUUID() + ".tmp");
  writeFileSync(temp, encrypted, { flag: "wx", mode: 0o600 });
  try {
    renameSync(temp, location.file);
  } finally {
    rmSync(temp, { force: true });
  }
  return { provider, backend: "windows-dpapi", configured: true };
}
