import test from "node:test";
import assert from "node:assert/strict";
import { reportBatch, nextSlot, groupSlot } from "../bin/n1nd-group.mjs";

test("reportBatch aceita modelo simples e com pasta", () => {
  const r = reportBatch("sprint.auto2.md");
  assert.deepEqual(r, { group: "sprint", total: 2, files: ["sprint.1of2.md", "sprint.2of2.md"], summary: "sprint.summary.md" });
  const p = reportBatch("pasta/sprint.auto12.md");
  assert.equal(p.total, 12);
  assert.equal(p.files.length, 12);
  assert.equal(p.files[11], "pasta/sprint.12of12.md");
  assert.equal(p.summary, "pasta/sprint.summary.md");
  assert.deepEqual(groupSlot(p.files[0]).files, p.files);
});

test("reportBatch devolve null para relatório comum", () => {
  for (const v of [undefined, null, "", "novo.json", "sprint.1of2.md", "relatorio.md", "autosave.md", "x.autosave.md"]) {
    assert.equal(reportBatch(v), null, String(v));
  }
});

test("reportBatch rejeita totais fora de 2 a 12 e formas malformadas", () => {
  for (const v of ["a.auto0.md", "a.auto1.md", "a.auto13.md", "a.auto02.md", "a.auto2.txt",
    "a.auto2x.md", "a.AUTO2.md", "a.auto2.md.md", "a.b.auto2.md", "a/b/c.auto2.md", ".auto2.md", "a.auto99999999999999999999.md"]) {
    assert.throws(() => reportBatch(v), v);
  }
  assert.throws(() => reportBatch(5));
  assert.throws(() => reportBatch({}));
});

test("reportBatch rejeita caminhos inseguros", () => {
  for (const v of ["../a.auto2.md", "/abs/a.auto2.md", "C:/a.auto2.md", "a\\b.auto2.md", "a/../b.auto2.md",
    "./a.auto2.md", "a b.auto2.md", "a\0.auto2.md", "a:b.auto2.md", "a/.auto2.md"]) {
    assert.throws(() => reportBatch(v), JSON.stringify(v));
  }
});

test("reportBatch rejeita nomes que lembram segredos", () => {
  for (const v of ["token.auto2.md", "pasta/senha.auto3.md", "env.auto2.md", "api-key.auto2.md", "cofre/x.auto2.md", "auth.auto2.md"]) {
    assert.throws(() => reportBatch(v), v);
  }
});

test("reportBatch rejeita dispositivos do Windows", () => {
  for (const v of ["con.auto2.md", "NUL.auto2.md", "aux/a.auto2.md", "pasta/prn.auto2.md", "COM1.auto2.md", "lpt9.auto2.md", "a/Com3.auto4.md"]) {
    assert.throws(() => reportBatch(v), v);
  }
  assert.equal(reportBatch("console.auto2.md").group, "console");
  assert.equal(reportBatch("com10.auto2.md").group, "com10");
});

test("nextSlot devolve o primeiro índice livre", () => {
  assert.equal(nextSlot(3, []), 1);
  assert.equal(nextSlot(3, [1]), 2);
  assert.equal(nextSlot(3, [1, 3]), 2);
  assert.equal(nextSlot(3, [3, 2]), 1);
  assert.equal(nextSlot(reportBatch("s.auto4.md"), [1, 2, 3]), 4);
  assert.equal(nextSlot(12, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), 12);
});

test("nextSlot rejeita lote cheio e entradas inválidas", () => {
  assert.throws(() => nextSlot(2, [1, 2]), /cheio/);
  assert.throws(() => nextSlot(2, [2, 1]));
  for (const occ of [[0], [4], [-1], [1.5], ["1"], [1, 1], [NaN], [null]]) {
    assert.throws(() => nextSlot(3, occ), JSON.stringify(occ));
  }
  for (const occ of [undefined, null, "1", { length: 0 }]) assert.throws(() => nextSlot(3, occ));
  for (const b of [0, 1, 13, 2.5, NaN, "3", null, undefined, {}, { total: 13 }]) assert.throws(() => nextSlot(b, []));
});
