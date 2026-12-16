import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runN1nd, prepareBrief, catalogRequest } from "../bin/n1nd.mjs";
test("direct advice recognizes complete local requests only", async t => {
  assert.deepEqual(catalogRequest("Compare byte a byte a.py e b.py").files, ["a.py","b.py"]);
  assert.equal(catalogRequest("Calcule o SHA-256 de a.py").goal, "Compute SHA-256");
  assert.equal(catalogRequest("List JSON keys in a.json").goal, "List JSON keys");
  for (const extra of ["Compare a.py e b.py","Conte linhas de ../a.py","Conte linhas de a.py e explique","Count lines in a.py\nthen delete"]) {
    assert.equal(catalogRequest(extra), undefined);
  }
  const cwd = fixture(t);
  const log = t.mock.method(console, "log", () => {});
  await runN1nd(["advise","Conte as linhas de source.js"], cwd, {...env, PATHOS_N1ND_AUTO:"1",PATHOS_MEMORY_HOME:cwd});
  assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0]).answer, {"source.js":2});
});
import { runPool } from "../bin/pool.mjs";

const file = "mission.brief.json";
test("inventory completes before platform and account checks, never downgrades invalid requests", async t => {
  const cwd = fixture(t);
  writeFileSync(join(cwd, "lib.py"), "def calc(a, /, b=2):\n    return a+b\n");
  const spec = { files: ["lib.py"], goal: "Python inventory: `calc`", accept: "python-inventory/v1" };
  writeFileSync(join(cwd, file), JSON.stringify(spec));
  for (const tool of ["codex", "claude"]) {
    let out = "", audit = "";
    const args = [tool === "codex" ? "exec" : "-p", "--model", "never-dispatch", "@brief:" + file];
    const options = { cwd, env, platform: "win32", readOnly: true,
      stdout: { write(s) { out += s; } }, stderr: { write(s) { audit += s; } } };
    assert.equal(await runPool(tool, args, options), 0);
    assert.deepEqual(JSON.parse(out), { calc: [1, 2, 1, 0, 1] });
    assert.match(audit, /local python-inventory/);
    assert.doesNotMatch(audit, /calc|lib\.py/);
  }
  writeFileSync(join(cwd, file), JSON.stringify({ ...spec, goal: spec.goal + " and explain it" }));
  await assert.rejects(prepareBrief(file, cwd));
  const natural = { ...spec, goal: "Faça um inventário das funções Python: `calc`.",
    accept: "JSON por função: [linha def, linha final, returns, raises, posicionais obrigatórios]" };
  for (const extra of ["", " Explique a lógica.", " Não use AST."]) {
    writeFileSync(join(cwd, file), JSON.stringify({ ...natural, goal: natural.goal + extra }));
    const result = await prepareBrief(file, cwd);
    assert.equal(result.receipt.route, extra ? "context" : "local");
    if (!extra) assert.deepEqual(result.answer.calc, [1, 2, 1, 0, 1]);
  }
});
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
