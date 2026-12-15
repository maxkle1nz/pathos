import {test} from "node:test";
import assert from "node:assert/strict";
import {splitMission} from "../bin/n1nd-split.mjs";

const ok = c => /^(conte|calcule|localize|count|compute|locate)\b/i.test(c);

test("ponto e virgula e ponto seguido de espaco", () => {
  assert.deepEqual(splitMission("Conte as linhas de a.py; calcule o SHA256 de b.js", ok),
    ["Conte as linhas de a.py", "calcule o SHA256 de b.js"]);
  assert.deepEqual(splitMission("Conte as linhas de a.py. Calcule o SHA256 de b.js.", ok),
    ["Conte as linhas de a.py", "Calcule o SHA256 de b.js"]);
});

test("conjuncao e/and separa clausulas, preserva listas de arquivos", () => {
  assert.deepEqual(splitMission("Conte as linhas de a.py e calcule o SHA256 de b.js", ok),
    ["Conte as linhas de a.py", "calcule o SHA256 de b.js"]);
  assert.deepEqual(splitMission("Count lines in a.py and compute SHA256 of b.js", ok),
    ["Count lines in a.py", "compute SHA256 of b.js"]);
  assert.equal(splitMission("Calcule o SHA256 de a.py e b.js", ok), undefined); // 1 clausula
  assert.deepEqual(splitMission("Calcule o SHA256 de a.py e b.js; conte as linhas de c.py", ok),
    ["Calcule o SHA256 de a.py e b.js", "conte as linhas de c.py"]);
});

test("literais entre aspas preservados", () => {
  assert.deepEqual(splitMission('Localize "a; b e c. d" em a.py; localize \'x e y\' em b.js', ok),
    ['Localize "a; b e c. d" em a.py', "localize 'x e y' em b.js"]);
  assert.equal(splitMission('Localize "total em a.py; conte b.js', ok), undefined);
});

test("lista numerada e linhas simples", () => {
  assert.deepEqual(splitMission("1. Conte a.py\n2. Conte b.py", ok), ["Conte a.py", "Conte b.py"]);
  assert.deepEqual(splitMission("1) Conte a.py 2) Conte b.py", ok), ["Conte a.py", "Conte b.py"]);
  assert.deepEqual(splitMission("Conte a.py\r\nConte b.py\n", ok), ["Conte a.py", "Conte b.py"]);
  assert.equal(splitMission("1. Conte a.py\n3. Conte b.py", ok), undefined);
  assert.equal(splitMission("1. Conte a.py\nConte b.py", ok), undefined);
});

test("prefixos neutros", () => {
  assert.deepEqual(splitMission("Por favor, conte a.py; conte b.py", ok), ["conte a.py", "conte b.py"]);
  assert.deepEqual(splitMission("Faça estas verificações:\n1. Conte a.py\n2. Conte b.py", ok),
    ["Conte a.py", "Conte b.py"]);
  assert.deepEqual(splitMission("Please do these checks: count a.py; count b.py", ok),
    ["count a.py", "count b.py"]);
});

test("bullets, dependencia, negacao, execucao e restricao recusados", () => {
  assert.equal(splitMission("- Conte a.py\n- Conte b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; depois conte b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; then count b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; não conte b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; rode os testes", ok), undefined);
  assert.equal(splitMission("Conte a.py; conte somente b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; conte b.py | sort", ok), undefined);
});

test("limites, controle, tipos e elegibilidade", () => {
  const twelve = Array.from({length: 12}, (_, i) => `Conte f${i}.py`);
  assert.equal(splitMission(twelve.join("; "), ok).length, 12);
  assert.equal(splitMission([...twelve, "Conte g.py"].join("; "), ok), undefined);
  assert.equal(splitMission("Conte a.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; conte b.py\u0000", ok), undefined);
  assert.equal(splitMission("Conte a.py; " + "x".repeat(4096), ok), undefined);
  assert.equal(splitMission(42, ok), undefined);
  assert.equal(splitMission("Conte a.py; conte b.py", null), undefined);
  assert.equal(splitMission("Conte a.py; explique b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; conte b.py", () => 1), undefined);
  assert.equal(splitMission("Conte a.py;; conte b.py", ok), undefined);
  assert.equal(splitMission("Conte a.py; conte b.py", () => { throw new Error("x"); }), undefined);
});
