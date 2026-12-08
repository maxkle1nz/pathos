import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const wrapper = fileURLToPath(new URL("../../integrations/codex/pathos-proximo-editor.mjs", import.meta.url));
const wrapperCmd = fileURLToPath(new URL("../../integrations/codex/pathos-proximo-editor.cmd", import.meta.url));
const sessionMod = pathToFileURL(fileURLToPath(new URL("../bin/next-prompt-session.mjs", import.meta.url))).href;
const npMod = pathToFileURL(fileURLToPath(new URL("../bin/next-prompt.mjs", import.meta.url))).href;
const line = (obj) => JSON.stringify(obj) + "\n";

function sandbox(t, opts = {}) {
  const base = mkdtempSync(join(tmpdir(), "pathos-codex-editor-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  const codexHome = join(base, "codex-home");
  const memoryHome = join(base, "memory");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(codexHome, "sessions", "2026", "12", "07"), { recursive: true });

  if (!opts.skipRollout) {
    const rollout = join(codexHome, "sessions", "2026", "12", "07", "rollout-2026-12-07T12-00-00-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jsonl");
    const msg = (role, text) => line({
      timestamp: "2026-12-07T12:01:00.000Z",
      type: "response_item",
      payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] },
    });
    writeFileSync(rollout, [
      line({ type: "session_meta", payload: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", cwd } }),
      msg("user", "Run the wrapper unit test."),
      msg("assistant", "The wrapper unit test passed. Want me to check the Windows shim next?"),
    ].join(""), "utf8");
  }

  const fakeCli = join(base, "fake-pathos-cli.mjs");
  const logFile = join(base, "cli-calls.log");
  writeFileSync(fakeCli, `
import { appendFileSync, readFileSync } from "node:fs";
import { prepareNextPromptSession } from ${JSON.stringify(sessionMod)};
import { generateNextPrompt, previewNextPrompt } from ${JSON.stringify(npMod)};

const argv = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(argv) + "\\n");

if (argv[0] === "next-prompt" && argv[1] === "prepare") {
  const prepared = prepareNextPromptSession({ client: "codex", cwd: process.cwd() });
  console.log(JSON.stringify(prepared));
  process.exit(0);
}
if (argv[0] === "next-prompt") {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const sendIdx = argv.indexOf("--send-reviewed");
  if (sendIdx === -1) {
    const preview = previewNextPrompt(input);
    console.log(JSON.stringify({ hash: preview.sha256, payload: preview.providerContext }));
    process.exit(0);
  }
  const reviewedHash = argv[sendIdx + 1];
  const mode = process.env.FAKE_ENGINE_MODE || "draft";
  if (mode === "error") {
    console.error("Simulated provider failure");
    process.exit(1);
  }
  const result = await generateNextPrompt(input, {
    reviewedHash,
    provider: async () => ({
      choices: [{
        finish_reason: "stop",
        message: { content: JSON.stringify({ draft: mode === "abstain" ? null : "Check the Windows shim next." }) },
      }],
      usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
    }),
  });
  console.log(JSON.stringify(result));
}
`, "utf8");

  const realEditor = join(base, "real-editor.mjs");
  writeFileSync(realEditor, `
import { readFileSync, writeFileSync } from "node:fs";
const p = process.argv[2];
const prev = readFileSync(p, "utf8");
writeFileSync(p, prev + " [edited-by-real]", "utf8");
`, "utf8");

  const tempFile = join(base, "draft.md");
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memoryHome,
    CODEX_HOME: codexHome,
    PATHOS_CLI: fakeCli,
    PATHOS_REAL_EDITOR: `"${process.execPath}" "${realEditor}"`,
  };
  delete env.CODEX_THREAD_ID;

  const run = (stdin, extraEnv = {}, useCmd = false) => {
    if (useCmd && process.platform === "win32") {
      return spawnSync(wrapperCmd, [tempFile], {
        cwd, env: { ...env, ...extraEnv }, input: stdin, encoding: "utf8", shell: true,
      });
    }
    return spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", wrapper, tempFile], {
      cwd, env: { ...env, ...extraEnv }, input: stdin, encoding: "utf8",
    });
  };
  const calls = () => {
    try {
      return readFileSync(logFile, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  return { base, cwd, tempFile, env, run, calls };
}

test("confirmation writes the drafted prompt to the temporary file", (t) => {
  const box = sandbox(t);
  writeFileSync(box.tempFile, "", "utf8");

  const res = box.run("s\n");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Hash \(sha256\): [a-f0-9]{64}/);
  assert.match(res.stdout, /Check the Windows shim next\?|Run the wrapper unit test/);
  assert.equal(readFileSync(box.tempFile, "utf8"), "Check the Windows shim next.");
  assert.ok(box.calls().some((argv) => argv.includes("--send-reviewed")));
});

test("declining confirmation keeps original text and never calls --send-reviewed", (t) => {
  const box = sandbox(t);
  writeFileSync(box.tempFile, "", "utf8");

  const res = box.run("n\n");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(box.tempFile, "utf8"), "");
  assert.equal(box.calls().some((argv) => argv.includes("--send-reviewed")), false);
});

test("abstention preserves original text and exits with 0", (t) => {
  const box = sandbox(t);
  writeFileSync(box.tempFile, "Existing note", "utf8");

  const res = box.run("1\ns\n", { FAKE_ENGINE_MODE: "abstain" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(box.tempFile, "utf8"), "Existing note");
  assert.match(res.stdout, /absteve/i);
});

test("engine error preserves original text intact and exits with 0", (t) => {
  const box = sandbox(t);
  writeFileSync(box.tempFile, "Keep me intact", "utf8");

  const res = box.run("1\ns\n", { FAKE_ENGINE_MODE: "error" });
  assert.equal(res.status, 0);
  assert.equal(readFileSync(box.tempFile, "utf8"), "Keep me intact");
  assert.match(res.stderr, /Simulated provider failure/);

  const missingBox = sandbox(t, { skipRollout: true });
  writeFileSync(missingBox.tempFile, "Still intact", "utf8");
  const missingRes = missingBox.run("1\ns\n");
  assert.equal(missingRes.status, 0);
  assert.equal(readFileSync(missingBox.tempFile, "utf8"), "Still intact");
});

test("non-empty composer lets user fall back to PATHOS_REAL_EDITOR", (t) => {
  const box = sandbox(t);
  writeFileSync(box.tempFile, "My manual draft", "utf8");

  const res = box.run("2\n");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(box.tempFile, "utf8"), "My manual draft [edited-by-real]");
  assert.equal(box.calls().length, 0);
});

test("Windows .cmd shim delegates arguments and produces draft on confirmation", { skip: process.platform !== "win32" }, (t) => {
  const box = sandbox(t);
  writeFileSync(box.tempFile, "", "utf8");

  const res = box.run("s\n", {}, true);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(box.tempFile, "utf8"), "Check the Windows shim next.");
});
