import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkExcerpt, validateProposals } from "../bin/memory-extract.mjs";

test("proposal contains an observed quote and always needs review", () => {
  const excerpt = checkExcerpt("Synthetic run, no production scope.\nThe visual check still needs to be run.");
  const result = validateProposals(excerpt, { proposals: [{
    kind: "pending", title: "Visual check", quote: "The visual check still needs to be run.",
  }] });
  assert.deepEqual(result[0], { kind: "pending", title: "Visual check",
    quote: "The visual check still needs to be run.", line: 2, review: "pending" });
  assert.throws(() => validateProposals(excerpt, {
    proposals: [{ kind: "test", title: "Test ran", quote: "The test passed successfully." }],
  }), /absent/);
  assert.throws(() => checkExcerpt("token=fixture-only-secret"), /private patterns/);
  assert.throws(() => checkExcerpt(["csk", "example".repeat(6)].join("-")), /private patterns/);
  assert.throws(() => checkExcerpt("Example at /Users/sample/project"), /private patterns/);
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
