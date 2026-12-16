import assert from "node:assert/strict";
import { test } from "node:test";
import { npmNamedTarget } from "../bin/n1nd-npm-target.mjs";

test("aceita perguntas PT e EN com nome literal", () => {
  assert.equal(npmNamedTarget("Qual o comando npm para test:cli?"), "test:cli");
  assert.equal(npmNamedTarget("What is the npm command for lint:docs?"), "lint:docs");
  assert.equal(npmNamedTarget("Como rodar test:unit?"), "test:unit");
  assert.equal(npmNamedTarget("Como rodar build:web:Prod"), "build:web:Prod");
  assert.equal(npmNamedTarget("  What is the npm command to run verify:x_1-y.  "), "verify:x_1-y");
});

test("preserva a caixa exata do nome", () => {
  assert.equal(npmNamedTarget("Como rodar check:MyApp?"), "check:MyApp");
});

test("recusa nomes inferidos, sem dois pontos ou fora da lista", () => {
  for (const q of [
    "Qual o comando npm para testes?", "Como rodar test?", "Como rodar test:",
    "Como rodar deploy:prod?", "Como rodar start:dev?", "Como rodar test:1a?",
    "Como rodar test:a:b:c?", "Como rodar test::cli?", "Como rodar test:cli:?",
    "Como rodar test:clí?",
  ]) assert.equal(npmNamedTarget(q), null, q);
});

test("recusa flags, argumentos, metacaracteres e alternativas", () => {
  for (const q of [
    "Como rodar test:cli --watch?", "Como rodar test:cli -- --grep x?",
    "Como rodar test:cli;rm?", "Como rodar test:cli && test:unit?",
    "Como rodar test:cli ou test:unit?", "What is the npm command for lint:a or lint:b?",
    "Como rodar test:cli | cat", "Como rodar `test:cli`?", "Como rodar $test:cli?",
    "Como rodar test:cli\nrm -rf", "Como rodar test:cli test:unit?",
  ]) assert.equal(npmNamedTarget(q), null, q);
});

test("recusa verbos de execução no imperativo e frases fora do padrão", () => {
  for (const q of [
    "Rode test:cli", "Execute test:cli", "Run test:cli", "npm run test:cli",
    "Qual o comando npm para testes de integração do cliente?",
    "Qual o comando npm para test:cli de integração?",
    "Como rodar os testes do cliente test:cli?",
    "What is the npm command for the client tests test:cli?",
  ]) assert.equal(npmNamedTarget(q), null, q);
});

test("respeita o limite de 64 caracteres e tipos inválidos", () => {
  const ok = "test:" + "a".repeat(59);
  assert.equal(ok.length, 64);
  assert.equal(npmNamedTarget(`Como rodar ${ok}?`), ok);
  assert.equal(npmNamedTarget(`Como rodar ${ok}a?`), null);
  for (const v of [null, undefined, 1, {}, [], ""]) assert.equal(npmNamedTarget(v), null);
  assert.equal(npmNamedTarget("Como rodar test:cli? ".repeat(20)), null);
});

import {mkdtempSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {hybrid,preflight} from '../bin/n1nd-gold.mjs';

test('suggest bounded, related names only and resolve literal scripts from the same receipt',()=>{
  const root=mkdtempSync(join(tmpdir(),'n1nd-scoped-'));
  const scripts={'test:cli':'private-body','test:ui':'','build:Web':'x','lint:docs':'y','test:a':'1','test:b':'1','test:c':'1','test:z':'1','test:x;unsafe':'do not emit'};
  writeFileSync(join(root,'package.json'),JSON.stringify({scripts}));
  const ask=q=>hybrid(root,q);
  const generic=ask('Verificar testes offline');
  assert.equal(generic.commands,undefined);
  assert.deepEqual(generic.relatedScripts,['test:a','test:b','test:c','test:cli']);
  assert.deepEqual(ask('Check build').relatedScripts,['build:Web']);
  for(const name of ['test:cli','lint:docs','build:Web']){
    const result=ask('Como rodar '+name+'?');
    assert.deepEqual(result.commands,['npm run '+name]);
    assert.deepEqual(result.receipt,preflight(root).receipt);
    assert.equal(result.answer.executed,false);
    assert.ok(!JSON.stringify(result).includes('private-body'));
  }
  for(const name of ['test:ui','build:web','test:missing','test:K','test:cli --watch']){
    assert.equal(ask('Como rodar '+name+'?'),undefined);
  }
  assert.equal(npmNamedTarget('Como rodar test:K?'),null);
});
