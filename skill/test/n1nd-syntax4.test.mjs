import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordMetric, syntaxDiagnosis, syntaxLink } from "../bin/n1nd-metrics.mjs";

const dirOf = () => join(mkdtempSync(join(tmpdir(), "syntax4-")), "catalog");
const ID = "a".repeat(32), BIND = "b".repeat(64), OTHER = "c".repeat(64);
const advise = (dir, extra = {}) => recordMetric(dir, "advice", {
  channel: "manual", detected: true, suggested: false, elapsed: 1, query: ID, status: "partial",
  syntaxLink: BIND, ...extra,
}, { PATHOS_N1ND_CLIENT: "codex", PATHOS_N1ND_ORIGIN: "work" });

test("diagnosis separates missing catalog, unknown id and malformed id", () => {
  const dir = dirOf();
  assert.equal(syntaxDiagnosis(dir, ID, BIND), "no-catalog");
  advise(dir);
  assert.equal(syntaxDiagnosis(dir, "d".repeat(32), BIND), "unknown");
  assert.equal(syntaxDiagnosis(dir, "x", BIND), "unknown");
});

test("diagnosis reports stale binding without granting the link", () => {
  const dir = dirOf();
  advise(dir);
  assert.equal(syntaxDiagnosis(dir, ID, OTHER), "stale");
  assert.equal(syntaxLink(dir, ID, OTHER), false);
  assert.equal(syntaxDiagnosis(dir, ID, BIND), "pending");
});

test("diagnosis follows the link lifecycle and a claimed link cannot be claimed twice", () => {
  const dir = dirOf();
  advise(dir);
  assert.equal(syntaxLink(dir, ID, BIND), true);
  assert.equal(syntaxDiagnosis(dir, ID, BIND), "running");
  assert.equal(syntaxLink(dir, ID, BIND), false);
  assert.equal(syntaxLink(dir, ID, BIND, "codex", { syntaxOk: true }), true);
  assert.equal(syntaxDiagnosis(dir, ID, BIND), "compiled");
  assert.equal(syntaxLink(dir, ID, BIND), false);
});

test("failed and unavailable outcomes are distinguishable", () => {
  for (const [proof, state] of [[{ syntaxOk: false }, "failed"], [{ unavailable: true }, "unavailable"]]) {
    const dir = dirOf();
    advise(dir);
    syntaxLink(dir, ID, BIND);
    syntaxLink(dir, ID, BIND, "codex", proof);
    assert.equal(syntaxDiagnosis(dir, ID, BIND), state);
  }
});

import {writeFileSync} from 'node:fs';
import {runN1nd} from '../bin/n1nd.mjs';
test('a failed catalog write never hands out a dead validation command',async()=>{
  const cwd=mkdtempSync(join(tmpdir(),'syntax-no-link-'));
  const home=mkdtempSync(join(tmpdir(),'syntax-home-'));
  writeFileSync(join(cwd,'test_demo.py'),'raise RuntimeError()');
  writeFileSync(join(home,'n1nd-metrics'),'not a directory');
  const env={PATHOS_MEMORY_HOME:home,PATHOS_N1ND_CLIENT:'codex',PATHOS_N1ND_REPORTS:'0'};
  const log=console.log;
  let answer;
  try{
    console.log=x=>{answer=JSON.parse(x);};
    await runN1nd(['advise','--brief','Validar fixture offline'],cwd,env);
  }finally{console.log=log;}
  assert.equal(answer.choice,'hybrid');
  assert.equal(answer.followup,undefined);
});
