import {test} from "node:test";
import assert from "node:assert/strict";
import {writeReads} from "../bin/n1nd-write-split.mjs";

test("extrai leituras antes da escrita (PT)", () => {
  assert.deepEqual(
    writeReads("Conte as linhas de api.js; Calcule o SHA256 de app.js; Conte os bytes de x.txt; Atualize relatorio.md com os resultados"),
    ["Conte as linhas de api.js", "Calcule o SHA256 de app.js", "Conte os bytes de x.txt"]);
});

test("EN, novas linhas e lista", () => {
  assert.deepEqual(
    writeReads("- Count the lines in src/a.js\n- Compute SHA256 of b.js\n- Update report.md with the results."),
    ["Count the lines in src/a.js", "Compute SHA256 of b.js"]);
});

test("dedupe preserva a primeira", () => {
  assert.deepEqual(writeReads("Conte as linhas de a.js; conte as linhas de a.js; Grave out.md"),
    ["Conte as linhas de a.js"]);
});

test("recusa sem escrita, sem leitura ou acima de 6", () => {
  assert.deepEqual(writeReads("Conte as linhas de a.js; Calcule o SHA256 de b.js"), []);
  assert.deepEqual(writeReads("Atualize r.md"), []);
  assert.deepEqual(writeReads("Atualize r.md; Conte as linhas de a.js"), []);
  const sete = [1, 2, 3, 4, 5, 6, 7].map(i => `Conte as linhas de f${i}.js`).join("; ");
  assert.deepEqual(writeReads(sete + "; Grave r.md"), []);
  assert.equal(writeReads(Array.from({length: 6}, (_, i) => `Conte as linhas de f${i}.js`).join("; ") + "; Grave r.md").length, 6);
});

test("recusa pos-escrita, negacao, condicional, comando, restricao", () => {
  assert.deepEqual(writeReads("Conte as linhas de a.js; Atualize r.md e depois conte as linhas de r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Atualize r.md; Conte os bytes de r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Atualize r.md sem apagar o resto"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Atualize r.md se houver mudanca"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Atualize r.md; Rode npm test"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Atualize somente r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Update r.md if it exists"), []);
});

test("recusa ambiguidade de leitura e caminhos inseguros", () => {
  assert.deepEqual(writeReads("Conte as linhas de a.js e b.js; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de ../a.js; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de /etc/passwd; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de .env; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de auth.json; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de .toolchain/x.js; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de tc-a/x.js; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de C:/a.js; Grave r.md"), []);
  assert.deepEqual(writeReads("Localize total em a.js; Grave r.md"), []);
  assert.deepEqual(writeReads("Conte as linhas de a.js; Grave r.md; "), ["Conte as linhas de a.js"]);
});

test("entradas invalidas", () => {
  for (const v of [undefined, null, 5, "", "   ", "x".repeat(5000)]) assert.deepEqual(writeReads(v), []);
});

test("operação independe do nome e protege maiúsculas", () => {
  assert.equal(writeReads("Conte as linhas de bytes.txt; Conte os bytes de bytes.txt; Crie r.md").length, 2);
  assert.deepEqual(writeReads("Conte os bytes de SECRET.js; Crie r.md"), []);
});
