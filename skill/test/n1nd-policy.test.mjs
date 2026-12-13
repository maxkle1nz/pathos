import assert from "node:assert/strict";
import { test } from "node:test";
import { advise, observe } from "../bin/n1nd-policy.mjs";

const request = "Monte as seções dos arquivos privados";
const rows = ["á", "b", "c"].map(c => c.repeat(64) + "\n");
const output = rows.join("");
const job = { id: "job-1", request, output, sources: [output], tokens: 200, verified: true, method: "direct" };

test("PT and EN requests select only the applicable method", () => {
  for (const [choice, pt, en] of [
    ["plan", request, "Copy lines 7-11 from file A"],
    ["route", "Aplique a mesma edição em cada arquivo", "Replace the prefix in all files"],
    ["dispatch", "Despache os lotes dos agentes", "Batch jobs for 3 agents"],
    ["direct", "Avalie e junte as melhores seções", "Choose the best lines and copy them"],
    ["direct", "Monte as linhas com o script pronto", "Use the existing script to join files"],
    ["direct", "Olá", "Hello"],
  ]) for (const text of [pt, en]) assert.equal(advise(text).choice, choice, text);
});

test("contiguous pairs count UTF-8 bytes once without persisting content", () => {
  const r = observe({ ...job, sources: [output, output], output: "head\n" + output });
  assert.equal(r.matchedBytes, Buffer.byteLength(output));
  assert.equal(r.missed, true);
  assert.equal(r.event.tokens, 200);
  assert.doesNotMatch(JSON.stringify(r), /privados|áá/);
  assert.equal(observe({ ...job, sources: rows }).matchedBytes, 0);
  assert.equal(observe({ ...job, output: [...rows].reverse().join("") }).matchedBytes, 0);
  assert.equal(observe({ ...job, output: output.replaceAll("\n", "\r\n") }).matchedBytes, 0);
});

test("scripts, judgment, unverified output and incidental overlap do not imply waste", () => {
  for (const changes of [{ method: "script" }, { request: "Use o script pronto" },
    { request: "Avalie as seções" }, { verified: false }, { output: output + "x".repeat(300) },
    { output: "x\ny\n", sources: ["x\ny\n"] }])
    assert.equal(observe({ ...job, ...changes }).missed, false);
});

test("compare full cost within family and size, avoid duplicate evidence and penalize failures", () => {
  const direct = observe(job).event;
  const plan = observe({ ...job, method: "plan", tokens: 100, id: "2" }).event;
  const other = observe({ ...job, request: "Apply the same change to all files", id: "3" }).event;
  const large = observe({ ...job, request: request.repeat(10), id: "4" }).event;
  const h = [direct, plan, plan, other, large];
  assert.equal(advise(request, h).samples, 2);
  assert.equal(advise(request, h).choice, "plan");
  assert.equal(advise(request, [direct, { ...plan, tokens: 300 }]).choice, "direct");
  assert.equal(advise(request, [...h, { ...plan, id: "5", verified: false }]).choice, "direct");
  assert.throws(() => observe(job, h), /Duplicate/);
  for (const changes of [{ id: "some text" }, { tokens: -1 }, { method: "other" }, { verified: "false" }])
    assert.throws(() => observe({ ...job, ...changes }));
});

test("paragraph pairs preserve every intervening blank line and require two content lines", () => {
  const text = rows.join("\n");
  const check = output => observe({ ...job, output, sources: [text] }).matchedBytes;
  assert.equal(check(text), Buffer.byteLength(text));
  assert.equal(check(output), 0);
  assert.equal(check(rows[0] + "\n"), 0);
  assert.equal(check(text.replaceAll("\n\n", "\n \n")), 0);
});
