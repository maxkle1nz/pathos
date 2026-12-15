import test from "node:test";
import assert from "node:assert/strict";
import { reportBatch } from "../bin/n1nd-group.mjs";

test("retry simples devolve o objeto do lote mais retry", () => {
  const r = reportBatch("sprint.auto2.retry1.md");
  assert.deepEqual(r, { ...reportBatch("sprint.auto2.md"), retry: 1 });
  assert.equal(reportBatch("sprint.auto2.retry2.md").retry, 2);
});

test("retry com pasta e total 12", () => {
  const r = reportBatch("pasta/sprint.auto12.retry11.md");
  assert.equal(r.retry, 11);
  assert.equal(r.total, 12);
  assert.equal(r.summary, "pasta/sprint.summary.md");
  assert.equal(r.files[11], "pasta/sprint.12of12.md");
  assert.equal(reportBatch("pasta/sprint.auto12.retry12.md").retry, 12);
});

test("formato normal não tem propriedade retry", () => {
  assert.equal("retry" in reportBatch("sprint.auto3.md"), false);
});

test("retry fora de 1 a total ou malformado é recusado", () => {
  for (const v of ["a.auto2.retry0.md", "a.auto2.retry3.md", "a.auto12.retry13.md", "a.auto2.retry01.md",
    "a.auto2.retry00.md", "a.auto2.retry.md", "a.auto2.retry-1.md", "a.auto2.retry1.5.md", "a.auto2.retryx.md",
    "a.auto2.RETRY1.md", "a.auto2.retry1.retry1.md", "a.auto2.retry1", "a.auto2.retry1.txt",
    "a.auto2.retry99999999999999999999.md", "a.auto2.retry+1.md", "a.auto2.retry 1.md", "a.retry1.auto2.md"]) {
    assert.throws(() => reportBatch(v), v);
  }
});

test("retry mantém restrições de grupo e caminho", () => {
  for (const v of ["../a.auto2.retry1.md", "/abs/a.auto2.retry1.md", "token.auto2.retry1.md", "con.auto2.retry1.md",
    "a/b/c.auto2.retry1.md", "a.auto1.retry1.md", "a.auto13.retry1.md", "a.auto02.retry1.md"]) {
    assert.throws(() => reportBatch(v), v);
  }
});
