import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runN1nd } from "../bin/n1nd.mjs";

const REASONS = ["folder-unavailable", "inventory-unavailable", "no-python-recipe", "inventory-incomplete", "verifier-failed"];

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "elig-"));
  const home = mkdtempSync(join(tmpdir(), "elig-home-"));
  mkdirSync(join(cwd, "vazia"));
  mkdirSync(join(cwd, "sempy"));
  writeFileSync(join(cwd, "sempy", "README.md"), "nada");
  writeFileSync(join(cwd, "arquivo"), "x");
  const env = { PATHOS_MEMORY_HOME: home, PATHOS_N1ND_CLIENT: "codex", PATHOS_N1ND_REPORTS: "0", PATHOS_N1ND_METRICS: "0" };
  return { cwd, env };
}

async function capture(args, cwd, env) {
  const log = console.log;
  let out;
  try {
    console.log = x => { out = x; };
    await runN1nd(args, cwd, env);
  } finally { console.log = log; }
  return JSON.parse(out);
}

test("recipe syntax --batch keeps error:unavailable and adds a stable reason", async () => {
  const { cwd, env } = fixture();
  const { ok, results } = await capture(["recipe", "syntax", "--batch", "vazia", "sempy", "arquivo"], cwd, env);
  assert.equal(ok, false);
  const by = Object.fromEntries(results.map(r => [r.folder, r]));
  for (const r of results) {
    assert.equal(r.error, "unavailable");
    assert.ok(REASONS.includes(r.reason), r.reason);
    assert.equal(typeof r.suggestion, "string");
    assert.ok(r.suggestion.length > 0 && r.suggestion.length < 120);
  }
  assert.equal(by.vazia.reason, "no-python-recipe");
  assert.equal(by.sempy.reason, "no-python-recipe");
  assert.equal(by.arquivo.reason, "folder-unavailable");
});

test("reason and suggestion never leak paths or error messages", async () => {
  const { cwd, env } = fixture();
  const { results } = await capture(["recipe", "syntax", "--batch", "vazia", "arquivo"], cwd, env);
  const text = JSON.stringify(results);
  assert.ok(!text.includes(cwd));
  assert.ok(!/[\\/]/.test(text.replace(/"folder":"[^"]*"/g, "")));
  assert.ok(!/Error|ENOENT|No complete/.test(text));
});

test("grouped advise reports the same reason without widening eligibility", async () => {
  const { cwd, env } = fixture();
  const answer = await capture(["advise", "--brief", "Verifique sintaxe Python em vazia e sempy"], cwd, env);
  assert.equal(answer.choice, "hybrid");
  assert.deepEqual(answer.remaining, ["vazia", "sempy"]);
  for (const r of answer.answer.results) {
    assert.equal(r.error, "unavailable");
    assert.equal(r.reason, "no-python-recipe");
    assert.equal(r.syntaxOk, undefined);
  }
  assert.equal(answer.testsExecuted, false);
});

test("explicit syntax checks ordinary scripts without running them",async()=>{
  const {cwd,env}=fixture();
  const args=["recipe","syntax","--files"];
  writeFileSync(join(cwd,"run.py"),"raise RuntimeError()");
  const proof=await capture([...args,"run.py"],cwd,env);
  assert.equal(proof.syntaxOk,true);
  assert.equal(proof.testsExecuted,false);
  assert.equal(proof.dependenciesChecked,false);
  writeFileSync(join(cwd,"run.py"),"def invalid(");
  assert.equal((await capture([...args,"run.py"],cwd,env)).syntaxOk,false);
  for(const f of ["../run.py","arquivo",".secret.py"])
    await assert.rejects(capture([...args,f],cwd,env));
});

test("restore language does not plan a literal copy, explicit ranges still plan",async()=>{
  const {cwd,env}=fixture();
  for(const q of ["Testar editor light e restaurar arquivos da cópia de segurança","Restore files from a backup copy","testar editor light e restaurar"]){
    const a=await capture(["advise",q],cwd,env);
    assert.equal(a.choice,"direct");
    assert.ok(!a.opportunities?.includes("plan"));
  }
  assert.equal((await capture(["advise","Copie as linhas 1 a 2 de a.py para b.py"],cwd,env)).choice,"plan");
});
