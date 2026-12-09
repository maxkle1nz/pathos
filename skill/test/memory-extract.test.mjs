import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkExcerpt, extract, validateProposals } from "../bin/memory-extract.mjs";

test("proposal contains an observed quote and always needs review", () => {
  const excerpt = checkExcerpt("Synthetic run, no production scope.\nThe visual check still needs to be run.");
  const result = validateProposals(excerpt, { proposals: [
    { kind: "pending", title: "Visual check", quote: "The visual check still needs to be run." },
    { kind: "test", title: "Test ran", quote: "The test passed successfully." },
  ] });
  assert.deepEqual(result.proposals[0], { kind: "pending", title: "Visual check",
    quote: "The visual check still needs to be run.", line: 2, review: "pending" });
  assert.equal(result.discarded, 1);
  assert.equal(result.proposals.length, 1);
  assert.throws(() => checkExcerpt("token=fixture-only-secret"), /private patterns/);
  assert.throws(() => checkExcerpt(["csk", "example".repeat(6)].join("-")), /private patterns/);
  assert.throws(() => checkExcerpt("Example at /Users/sample/project"), /private patterns/);
});

test("reviewed requests share the configured output cap with the cost estimate", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pathos-propose-"));
  const file = join(directory, "excerpt.txt");
  writeFileSync(file, "Synthetic notes for proposal extraction.");
  const originalKey = process.env.CEREBRAS_API_KEY;
  process.env.CEREBRAS_API_KEY = "offline-fixture";
  t.after(() => {
    if (originalKey === undefined) delete process.env.CEREBRAS_API_KEY;
    else process.env.CEREBRAS_API_KEY = originalKey;
    rmSync(directory, { recursive: true, force: true });
  });
  const mockFetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ finish_reason: "stop", message: { content: '{"proposals":[]}' } }],
  }));
  const { sha256 } = await extract({ file });
  const args = {
    file, sendReviewed: sha256, model: "fixture", inputUsdPerMillion: "1",
    outputUsdPerMillion: "1", maxUsd: "0.02",
  };
  await extract(args);
  await extract({ ...args, maxOutput: "12000" });
  await assert.rejects(extract({ ...args, maxOutput: "20000" }), /estimate exceeds --max-usd/);
  assert.equal(mockFetch.mock.callCount(), 2);
  const bodies = mockFetch.mock.calls.map(({ arguments: [, request] }) => JSON.parse(request.body));
  assert.deepEqual(bodies.map((body) => body.max_completion_tokens), [8000, 12000]);
  assert.equal(bodies[0].reasoning_effort, "low");
  assert.match(bodies[0].messages[0].content, /decision, test, pending, next, idea/);
});

test("Windows credential CLI stores per-user ciphertext and never prints the value", {
  skip: process.platform !== "win32" ? "Windows only"
    : process.env.GITHUB_ACTIONS === "true" ? "DPAPI needs an interactive user profile; GitHub runners reject it"
    : false,
}, (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pathos-credential-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const fixture = ["csk", "test-value".repeat(4)].join("-");
  const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
  const env = { ...process.env, LOCALAPPDATA: directory };
  const written = spawnSync(process.execPath, [cli, "credentials", "set", "cerebras", "--stdin"], {
    input: fixture, env, encoding: "utf8",
  });
  assert.equal(written.status, 0, written.stderr);
  assert.deepEqual(JSON.parse(written.stdout), { provider: "cerebras", backend: "windows-dpapi", configured: true });
  const ciphertext = readFileSync(join(directory, ".pathos", "credentials", "cerebras.dpapi"), "utf8");
  assert.ok(ciphertext.length > fixture.length);
  assert.ok(!ciphertext.includes(fixture));
  const module = new URL("../bin/credentials.mjs", import.meta.url);
  const verify = spawnSync(process.execPath, [
    "--input-type=module", "-e",
    "import {readCredential} from " + JSON.stringify(module.href) + "; " +
    "import {readFileSync} from 'node:fs'; if (readCredential('cerebras') !== readFileSync(0, 'utf8')) process.exit(1);",
  ], { input: fixture, env, encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
  assert.equal(verify.stdout, "");
});
