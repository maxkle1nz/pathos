import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runN1nd, prepareBrief } from "../bin/n1nd.mjs";
import { runPool } from "../bin/pool.mjs";

const file = "mission.brief.json";
const env = { PATHOS_N1ND_METRICS: "0", PATHOS_N1ND_REPORTS: "0" };
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "brief-wire-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const content = "selected line\nomitted line\n";
  writeFileSync(join(cwd, "source.js"), content);
  writeFileSync(join(cwd, file), JSON.stringify({
    goal: "Review", accept: ["Report inconsistencies"],
    refs: [{ path: "source.js", start: 1, end: 1, sha256: createHash("sha256").update(content).digest("hex") }],
  }));
  return cwd;
}

test("CLI preview and pool use the same local brief, Windows dispatch guard stays active", async t => {
  const cwd = fixture(t);
  const log = t.mock.method(console, "log", () => {});
  assert.equal(await runN1nd(["brief", file], cwd, env), 0);
  const preview = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.match(preview.prompt, /selected line/);
  assert.doesNotMatch(preview.prompt, /omitted line/);
  let audit = "";
  await assert.rejects(runPool("codex", ["exec", "-m", "example", "-C", cwd, "@brief:" + file],
    { env, platform: "win32", readOnly: true, stderr: { write(s) { audit += s; } } }), /UAC/);
  assert.ok(audit.includes(preview.receipt.promptSha256));
  assert.doesNotMatch(audit, /selected line|source.js/);
});

test("refuse unsafe dispatch and malformed specs before account selection", async t => {
  const cwd = fixture(t);
  const args = ["-p", "--model", "example", "@brief:" + file];
  await assert.rejects(runPool("claude", args, { env, cwd }), /leitura/);
  await assert.rejects(runPool("claude", args, { env, cwd, readOnly: true, allowPaid: true }), /allow-paid/);
  await assert.rejects(prepareBrief("../" + file, cwd), /local UTF-8/);
  writeFileSync(join(cwd, file), "private-broken");
  await assert.rejects(runPool("claude", args, { env, cwd, readOnly: true }), /local UTF-8/);
});
