import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DEFAULT_AGY_SCRIPT = fileURLToPath(new URL("../agy/agy.py", import.meta.url));
export const ALLOWED_SUBCOMMANDS = new Set([
  "status", "quota", "models", "new", "send", "show", "tail", "ledger", "gc", "doctor",
]);
export const REFUSED_SUBCOMMANDS = new Set([
  "setup", "grants", "ask", "img", "tts", "embed", "video",
]);
const API_LANE_SUBCOMMANDS = new Set(["ask", "img", "tts", "embed", "video"]);
const BASE_ENV_ALLOWLIST = [
  "PATH", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "SYSTEMROOT", "TEMP", "TMP", "TMPDIR", "NO_COLOR",
];
const SECRET_FLAG_RE = /^--?(?:api[-_]?key|csrf[-_]?token|token)(?:=|$)/i;
const API_KEY_LITERAL_RE = /AIza[0-9A-Za-z_-]{20,}/;
const DEFAULT_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 5_000;

let cachedPython = null;
let cachedKey = "";

export function resetPythonCache() {
  cachedPython = null;
  cachedKey = "";
}

function readEnvInsensitive(sourceEnv, key) {
  if (!sourceEnv || typeof sourceEnv !== "object") return undefined;
  if (sourceEnv[key] !== undefined) return sourceEnv[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function isApiLaneSubcommand(subcommand, args = []) {
  if (API_LANE_SUBCOMMANDS.has(subcommand)) return true;
  return subcommand === "models" && args.includes("--api");
}

export function buildBridgeEnv(subcommand, sourceEnv = process.env, args = []) {
  const env = { PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" };
  for (const key of BASE_ENV_ALLOWLIST) {
    const val = readEnvInsensitive(sourceEnv, key);
    if (typeof val === "string" && val.length > 0) env[key] = val;
  }
  if (isApiLaneSubcommand(subcommand, args)) {
    const apiKey = readEnvInsensitive(sourceEnv, "GEMINI_API_KEY");
    if (typeof apiKey === "string" && apiKey.trim()) env.GEMINI_API_KEY = apiKey.trim();
  }
  return env;
}

export function assertSafeAgentCommand(subcommand, args = []) {
  if (typeof subcommand !== "string" || !subcommand) {
    throw new Error("Missing agy subcommand.");
  }
  if (REFUSED_SUBCOMMANDS.has(subcommand)) {
    throw new Error(`Refused agy subcommand '${subcommand}': not exposed by pathos agent.`);
  }
  if (!ALLOWED_SUBCOMMANDS.has(subcommand)) {
    throw new Error(`Unsupported agy subcommand '${subcommand}'.`);
  }
  if (isApiLaneSubcommand(subcommand, args)) {
    throw new Error(`Refused agy '${subcommand} --api': the direct Gemini API lane is not exposed by pathos agent.`);
  }
  if (subcommand === "ledger") {
    const firstPositional = args.find((item) => typeof item === "string" && !item.startsWith("-"));
    if (firstPositional === "adopt") {
      throw new Error("Refused agy subcommand 'ledger adopt': not exposed by pathos agent.");
    }
  }
  for (const item of args) {
    if (typeof item !== "string") continue;
    if (SECRET_FLAG_RE.test(item) || API_KEY_LITERAL_RE.test(item)) {
      throw new Error("Refusing tokens or API keys in agy arguments; pass credentials via environment or vault only.");
    }
  }
}

function killChildTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === "win32" && Number.isInteger(child.pid)) {
    try {
      execFile("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true }, () => {});
      return;
    } catch {
      // Fall back to child.kill below.
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // Process already exited.
  }
}

function spawnProbe(command, prefixArgs, env, spawnImpl, timeoutMs) {
  return new Promise((resolve) => {
    const probeEnv = buildBridgeEnv("status", env);
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child;
    try {
      child = spawnImpl(
        command,
        [...prefixArgs, "-c", "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')"],
        { shell: false, windowsHide: true, env: probeEnv, stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (error) {
      finish({ ok: false, reason: error.message });
      return;
    }
    timer = setTimeout(() => {
      killChildTree(child);
      finish({ ok: false, reason: "version probe timed out" });
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => finish({ ok: false, reason: error.message }));
    child.on("close", (code) => {
      if (code !== 0) {
        finish({ ok: false, reason: stderr.trim() || `exit ${code}` });
        return;
      }
      const match = stdout.trim().match(/^(\d+)\.(\d+)/);
      if (!match) {
        finish({ ok: false, reason: `unrecognized Python version output: ${stdout.trim()}` });
        return;
      }
      const major = Number(match[1]);
      const minor = Number(match[2]);
      if (major < 3 || (major === 3 && minor < 9)) {
        finish({ ok: false, reason: `Python ${major}.${minor} < 3.9` });
        return;
      }
      finish({ ok: true, command, prefixArgs, version: `${major}.${minor}` });
    });
  });
}

export async function resolvePython(options = {}) {
  const env = options.env ?? process.env;
  const spawnImpl = options.spawnImpl ?? spawn;
  const timeoutMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
  const explicit = readEnvInsensitive(env, "PATHOS_PYTHON");
  const pathVal = readEnvInsensitive(env, "PATH") ?? "";
  const key = `${explicit ?? ""}\0${pathVal}`;
  const useCache = !options.noCache && !options.spawnImpl;

  if (useCache && cachedPython && cachedKey === key) return cachedPython;

  if (typeof explicit === "string" && explicit.trim()) {
    const candidate = explicit.trim();
    const res = await spawnProbe(candidate, [], env, spawnImpl, timeoutMs);
    if (!res.ok) {
      throw new Error(`PATHOS_PYTHON (${candidate}) is unusable or older than Python 3.9: ${res.reason}`);
    }
    const resolved = { command: res.command, prefixArgs: res.prefixArgs, version: res.version };
    if (useCache) {
      cachedPython = resolved;
      cachedKey = key;
    }
    return resolved;
  }

  const candidates = [
    ["python3", []],
    ["python", []],
    ["py", ["-3"]],
  ];
  const reasons = [];
  for (const [cmd, prefix] of candidates) {
    const res = await spawnProbe(cmd, prefix, env, spawnImpl, timeoutMs);
    if (res.ok) {
      const resolved = { command: res.command, prefixArgs: res.prefixArgs, version: res.version };
      if (useCache) {
        cachedPython = resolved;
        cachedKey = key;
      }
      return resolved;
    }
    reasons.push(`${[cmd, ...prefix].join(" ")}: ${res.reason}`);
  }
  throw new Error(`Python 3.9+ not found (${reasons.join("; ")}). Set PATHOS_PYTHON to a Python 3.9+ executable.`);
}

export async function runAgy(subcommand, args = [], options = {}) {
  assertSafeAgentCommand(subcommand, args);
  const env = options.env ?? process.env;
  const spawnImpl = options.spawnImpl ?? spawn;
  const py = await resolvePython({
    env,
    spawnImpl,
    probeTimeoutMs: options.probeTimeoutMs,
    noCache: options.noCache,
  });
  const scriptPath = options.scriptPath ?? DEFAULT_AGY_SCRIPT;
  const childEnv = buildBridgeEnv(subcommand, env, args);
  const childArgv = [...py.prefixArgs, scriptPath, subcommand, ...args];
  const defaultTimeout = subcommand === "tail" && args.includes("-f") ? 0 : DEFAULT_TIMEOUT_MS;
  const timeoutMs = options.timeoutMs ?? defaultTimeout;
  const wantsJson = options.json === true || args.includes("--json") || (subcommand === "quota" && args.includes("--raw"));

  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let timedOut = false;
    let timer;
    let child;
    const cleanup = () => {
      clearTimeout(timer);
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    };
    const onSignal = () => {
      controller.abort();
      killChildTree(child);
    };

    try {
      child = spawnImpl(py.command, childArgv, {
        shell: false,
        windowsHide: true,
        env: childEnv,
        cwd: options.cwd,
        signal: controller.signal,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(error);
      return;
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        killChildTree(child);
      }, timeoutMs);
    }
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      const text = String(chunk);
      stdout += text;
      if (options.stream && !wantsJson) options.onStdout?.(text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      if (options.stream) options.onStderr?.(text);
    });

    child.on("error", (error) => {
      if (timedOut || error?.name === "AbortError") {
        cleanup();
        const err = new Error(timedOut
          ? `agy ${subcommand} timed out after ${timeoutMs}ms`
          : `agy ${subcommand} aborted`);
        err.code = timedOut ? "ETIMEDOUT" : "ABORT_ERR";
        reject(err);
        return;
      }
      cleanup();
      reject(error);
    });

    child.on("close", (code) => {
      cleanup();
      if (timedOut) {
        const err = new Error(`agy ${subcommand} timed out after ${timeoutMs}ms`);
        err.code = "ETIMEDOUT";
        reject(err);
        return;
      }
      const exitCode = typeof code === "number" ? code : 1;
      let parsed = null;
      if (wantsJson) {
        if (stdout.trim()) {
          try {
            parsed = JSON.parse(stdout);
          } catch (error) {
            if (exitCode === 0) {
              reject(new Error(`Invalid JSON output from agy ${subcommand}: ${error.message}`));
              return;
            }
          }
        } else if (exitCode === 0 && subcommand !== "doctor") {
          reject(new Error(`Expected JSON output from agy ${subcommand}, got empty stdout.`));
          return;
        }
      }
      resolve({ exitCode, stdout, stderr, json: parsed });
    });
  });
}
