import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildBridgeEnv,
  resetPythonCache,
  resolvePython,
  runAgy,
} from "../bin/agy-bridge.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));

function fakeSpawnFromMap(handler) {
  const calls = [];
  const spawnImpl = (command, argv, options) => {
    calls.push({ command, argv, options });
    assert.equal(options.shell, false, "shell:false must always be enforced");
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.killed = false;
    child.kill = () => { child.killed = true; };
    queueMicrotask(() => {
      const outcome = handler(command, argv, options);
      if (outcome.error) {
        child.emit("error", outcome.error);
        return;
      }
      if (outcome.stdout) child.stdout.emit("data", outcome.stdout);
      if (outcome.stderr) child.stderr.emit("data", outcome.stderr);
      child.exitCode = outcome.code ?? 0;
      child.emit("close", child.exitCode, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

function makeFakeAgyScript(t) {
  const dir = mkdtempSync(join(tmpdir(), "pathos-agy-bridge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, "fake_agy.py");
  writeFileSync(script, [
    "import json, os, sys, time",
    "cmd = sys.argv[1]",
    "rest = sys.argv[2:]",
    "if '--sleep' in rest:",
    "    time.sleep(5)",
    "    sys.exit(0)",
    "for arg in rest:",
    "    if arg.startswith('--exit='):",
    "        sys.stderr.write(f'fake exit {arg}\\n')",
    "        sys.exit(int(arg.split('=', 1)[1]))",
    "if '--bad-json' in rest:",
    "    sys.stdout.write('{not valid json')",
    "    sys.exit(0)",
    "if '--json' in rest or '--raw' in rest:",
    "    sys.stderr.write('agy: synthetic warning\\n')",
    "    sys.stdout.write(json.dumps({'cmd': cmd, 'args': rest, 'envKeys': sorted(os.environ.keys()), 'env': dict(os.environ)}))",
    "    sys.exit(0)",
    "sys.stdout.write(json.dumps({'cmd': cmd, 'args': rest}))",
    "sys.exit(0)",
  ].join("\n") + "\n", "utf8");
  return script;
}

test("resolvePython checks PATHOS_PYTHON, python3, python, py -3 in order with shell:false and 3.9+ gate", async () => {
  resetPythonCache();

  // 1. PATHOS_PYTHON wins and does not fall back if too old.
  const oldExplicit = fakeSpawnFromMap(() => ({ code: 0, stdout: "3.8\n" }));
  await assert.rejects(
    resolvePython({ env: { PATHOS_PYTHON: "/custom/py38", PATH: "/bin" }, spawnImpl: oldExplicit.spawnImpl }),
    /PATHOS_PYTHON.*3\.8 < 3\.9/,
  );
  assert.equal(oldExplicit.calls.length, 1);
  assert.equal(oldExplicit.calls[0].command, "/custom/py38");

  // 2. Fallback order: python3 (missing) -> python (3.8) -> py -3 (3.11)
  const fallback = fakeSpawnFromMap((cmd, argv) => {
    if (cmd === "python3") return { error: Object.assign(new Error("not found"), { code: "ENOENT" }) };
    if (cmd === "python") return { code: 0, stdout: "3.8\n" };
    if (cmd === "py" && argv[0] === "-3") return { code: 0, stdout: "3.11\n" };
    return { code: 1 };
  });
  const resolved = await resolvePython({ env: { PATH: "/bin" }, spawnImpl: fallback.spawnImpl });
  assert.deepEqual(resolved, { command: "py", prefixArgs: ["-3"], version: "3.11" });
  assert.deepEqual(
    fallback.calls.map((c) => [c.command, c.argv[0]]),
    [["python3", "-c"], ["python", "-c"], ["py", "-3"]],
  );
  assert.equal(fallback.calls[2].argv[1], "-c");

  // 3. Failure when none meet 3.9+
  const none = fakeSpawnFromMap(() => ({ code: 0, stdout: "3.8\n" }));
  await assert.rejects(resolvePython({ env: { PATH: "/bin" }, spawnImpl: none.spawnImpl }), /Python 3\.9\+ not found/);
});

test("runAgy passes exit codes 0-5 through unchanged and parses --json output", async (t) => {
  const scriptPath = makeFakeAgyScript(t);
  for (const code of [0, 1, 2, 3, 4, 5]) {
    const res = await runAgy("status", [`--exit=${code}`], { scriptPath });
    assert.equal(res.exitCode, code);
    assert.match(res.stderr, new RegExp(`fake exit --exit=${code}`));
  }

  const parsed = await runAgy("models", ["--json", "--all"], { scriptPath });
  assert.equal(parsed.exitCode, 0);
  assert.equal(parsed.json.cmd, "models");
  assert.deepEqual(parsed.json.args, ["--json", "--all"]);
  assert.match(parsed.stderr, /synthetic warning/);

  await assert.rejects(
    runAgy("ledger", ["--json", "--bad-json"], { scriptPath }),
    /Invalid JSON output from agy ledger/,
  );
});

test("runAgy enforces timeout on hung child process", async (t) => {
  const scriptPath = makeFakeAgyScript(t);
  const started = Date.now();
  await assert.rejects(
    runAgy("status", ["--sleep"], { scriptPath, timeoutMs: 120 }),
    (err) => err.code === "ETIMEDOUT" && /timed out/.test(err.message),
  );
  assert.ok(Date.now() - started < 3000, "timeout should kill child well before 5s sleep");
});

test("runAgy and buildBridgeEnv strip secrets including GEMINI_API_KEY from child env", async (t) => {
  const scriptPath = makeFakeAgyScript(t);
  const dirtyEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME || process.env.USERPROFILE,
    USERPROFILE: process.env.USERPROFILE || process.env.HOME,
    LOCALAPPDATA: process.env.LOCALAPPDATA || "",
    APPDATA: process.env.APPDATA || "",
    SYSTEMROOT: process.env.SYSTEMROOT || "",
    TEMP: process.env.TEMP || "/tmp",
    TMP: process.env.TMP || "/tmp",
    GEMINI_API_KEY: "AIzaSyFakeSecretKey000000000000000",
    ANTIGRAVITY_CSRF_TOKEN: "secret-csrf",
    AWS_SECRET_ACCESS_KEY: "secret-aws",
    OPENAI_API_KEY: "sk-secret",
  };

  const res = await runAgy("show", ["11111111-2222-3333-4444-555555555555", "--json"], {
    scriptPath,
    env: dirtyEnv,
  });
  assert.equal(res.exitCode, 0);
  const childEnv = res.json.env;
  assert.equal(childEnv.GEMINI_API_KEY, undefined);
  assert.equal(childEnv.ANTIGRAVITY_CSRF_TOKEN, undefined);
  assert.equal(childEnv.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(childEnv.OPENAI_API_KEY, undefined);
  assert.equal(childEnv.PYTHONUTF8, "1");

  for (const [sub, args] of [["show", []], ["ask", []], ["models", ["--api"]]]) {
    const built = buildBridgeEnv(sub, dirtyEnv, args);
    assert.equal(built.GEMINI_API_KEY, undefined);
    assert.equal(built.ANTIGRAVITY_CSRF_TOKEN, undefined);
    assert.equal(built.AWS_SECRET_ACCESS_KEY, undefined);
    assert.equal(built.OPENAI_API_KEY, undefined);
  }
});

test("runAgy refuses setup, grants, ledger adopt, Lane 2 commands, and secrets in argv before spawning", async () => {
  const neverSpawn = () => {
    throw new Error("spawn must not be called for refused commands");
  };
  for (const [sub, args] of [
    ["setup", []],
    ["setup", ["--apply"]],
    ["grants", ["status"]],
    ["grants", ["enable"]],
    ["ledger", ["adopt", "12345678"]],
    ["ask", ["hello"]],
    ["img", ["-o", "out.png", "cat"]],
    ["tts", ["-o", "out.wav", "hi"]],
    ["embed", ["hello"]],
    ["video", ["--yes", "clip"]],
    ["models", ["--api"]],
    ["unknown", []],
  ]) {
    await assert.rejects(
      runAgy(sub, args, { spawnImpl: neverSpawn }),
      /Refused agy|Unsupported agy subcommand/,
    );
  }

  for (const badArgs of [
    ["--api-key", "secret"],
    ["--csrf-token=tok"],
    ["--token", "abc"],
    ["AIzaSyFakeSecretKey000000000000000"],
  ]) {
    await assert.rejects(
      runAgy("new", ["--yes", ...badArgs, "hi"], { spawnImpl: neverSpawn }),
      /Refusing .* in agy arguments/,
    );
  }
});

test("pathos agent CLI exposes help and refuses setup, grants, ledger adopt, and video", () => {
  const help = spawnSync(process.execPath, [CLI, "agent", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /pathos agent status/);
  assert.match(help.stdout, /gc without --yes is a dry run/);

  for (const args of [
    ["agent", "setup"],
    ["agent", "grants", "enable"],
    ["agent", "ledger", "adopt", "12345678"],
    ["agent", "video", "--yes", "clip"],
  ]) {
    const res = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Refused agy subcommand/);
  }
});
