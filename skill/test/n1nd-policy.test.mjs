import assert from "node:assert/strict";
import { test } from "node:test";
import { advise, literalPlan, observe, observedCosts } from "../bin/n1nd-policy.mjs";

const request = "Monte as seções dos arquivos privados";
const rows = ["á", "b", "c"].map(c => c.repeat(64) + "\n");
const output = rows.join("");
const job = { id: "job-1", request, output, sources: [output], tokens: 200, verified: true, method: "direct" };

test("usage samples sum separate sessions without charging reasoning twice", () => {
  const sample = (session, n) => ({ metric: { session, client: "codex", source: "native-codex",
    currentModel: "gpt", totalTokens: n, inputTokens: 0, outputTokens: n,
    cacheCreationTokens: 0, cacheReadTokens: 0, reasoningOutputTokens: n } });
  const task = { role: "task", before: sample("a", 2), after: sample("a", 12) };
  const coord = { role: "coordination", before: sample("b", 4), after: sample("b", 9) };
  const read = usage => observe({ ...job, tokens: undefined, usage }).event;
  const event = read([task, coord]);
  assert.equal(event.tokens, 15);
  assert.equal(event.coordinationTokens, 5);
  assert.equal(event.usage, undefined);
  for (const usage of [[], [task, task], [{ ...task, after: coord.after }],
    [{ ...task, after: sample("a", 1) }], [{ ...task, after: task.before }]]) assert.throws(() => read(usage));
  assert.throws(() => observe({ ...job, usage: [task] }), /Conflicting/);
  task.after.metric.totalTokens++;
  assert.throws(() => read([task]), /Inconsistent/);
});

test("observed costs charge failed attempts once and preserve unknowns", () => {
  const a = observe({ ...job, costNanoUsd: 10, coordinationTokens: 50, coordinationCostNanoUsd: 0 }).event;
  const b = { ...a, verified: false };
  const [row, failed] = observedCosts([a, b, { ...b, method: "script" }]).groups;
  assert.equal(row.nanoUsdPerVerified, 20);
  assert.equal(row.tokensPerVerified, 400);
  assert.equal(row.coordinationTokens, 100);
  assert.equal(row.coordinationCostNanoUsd, 0);
  assert.equal(failed.tokensPerVerified, null);
  const partial = observedCosts([a, observe(job).event]).groups[0];
  assert.equal(partial.nanoUsdPerVerified, null);
  assert.equal(partial.coordinationTokens, null);
  assert.equal(observedCosts([a, { ...b, tokens: Number.MAX_SAFE_INTEGER }]).groups[0].tokens, null);
  assert.throws(() => observe({ ...job, coordinationTokens: 201 }), /coordination/);
  assert.throws(() => observe({ ...job, coordinationCostNanoUsd: 0 }), /coordination/);
});

test("mixed requests expose only reusable subtasks while judgment stays direct", () => {
  for (const [text, method] of [
    ["Analise o projeto e copie linhas 1 a 3 de a.md para b.md", "plan"],
    ["Revise o projeto; substitua a marca em todos os arquivos", "route"],
  ]) {
    const result = advise(text);
    assert.equal(result.choice, "direct");
    assert.deepEqual(result.opportunities, [method]);
  }
});

test("negated, illustrative and failed subtasks are not opportunities", () => {
  const task = "copie linhas 1 a 3 de a.md para b.md";
  for (const prefix of ["Analise o projeto e não ", "Revise o exemplo; "]) {
    assert.deepEqual(advise(prefix + task).opportunities ?? [], []);
  }
  const failure = { id: "failed-copy", family: "literal", method: "plan",
    requestBytes: Buffer.byteLength(task), tokens: 100, verified: false };
  assert.deepEqual(advise("Analise o projeto e " + task, [failure]).opportunities ?? [], []);
});

test("explicit script reuse stays direct with a validation reminder", () => {
  for (const text of ["Reusar estimate.py janela de medição", "Converter escolhas aprovadas com convert.py e verificar resultados",
    "Compilar módulo usando rotina da beta e conferir hashes", "Use tools/check.mjs to verify outputs"]) {
    const result = advise(text);
    assert.equal(result.family, "script", text);
    assert.equal(result.choice, "direct");
    assert.match(result.reason, /Validate/);
  }
  for (const text of ["Não use o script pronto", "Never run script", "Avalie se vale reusar estimate.py",
    "Crie um script com convert.py", "Reusar rotina", "Comparar com convert.py.txt", "Exemplo com convert.py",
    "Compilar módulo", "Corrigir erro com convert.py", "Converter escolhas sem usar convert.py"])
    assert.notEqual(advise(text).family, "script", text);
});

test("directory copies explain the file boundary without claiming a missed plan", () => {
  for (const text of ["Copiar literalmente pasta A para B.", "Copie todo o diretório X para Y", "Copy the entire folder A to B", "Copy directory A to B"]) {
    const decision = advise(text);
    assert.equal(decision.family, "directory");
    assert.equal(decision.choice, "direct");
    assert.match(decision.reason, /byte hashes/);
    assert.equal(observe({ ...job, request: text }).missed, false);
  }
  for (const text of ["Não copie a pasta", "Use existing script to copy the folder", "Copy lines from files in the folder"])
    assert.notEqual(advise(text).family, "directory");
});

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

test("new modules with exact spans can be planned from the request alone", () => {
  for (const [text, out, use] of [
    ["Copiar linhas 1 a 3 de a.md para b.md", "b.md", [["a.md", 1, 3]]],
    ["Copie as linhas 5 a 7 de src/A.md para B.md.", "B.md", [["src/A.md", 5, 7]]],
    ["Crie export.py com utils.py:12-44 e stuff.py:6-22 nessa ordem", "export.py", [["utils.py", 12, 44], ["stuff.py", 6, 22]]],
    ["Build helper.js from source.js:15-74 unchanged.", "helper.js", [["source.js", 15, 74]]],
    ["Gere o módulo Lib.ts a partir de src/Base.ts:1-1, B.ts:7-8, sem alterações.", "Lib.ts", [["src/Base.ts", 1, 1], ["B.ts", 7, 8]]],
    ["Create \x60New.rs\x60 using \x60base.rs:3-4\x60 and other.rs:6-7, in that order.", "New.rs", [["base.rs", 3, 4], ["other.rs", 6, 7]]],
  ]) {
    assert.deepEqual(literalPlan(text), { out, use }, text);
    assert.equal(advise(text).choice, "plan", text);
  }
});

test("literal outputs allow normal relative subfolders and reject unsafe components", () => {
  const out = "reports/v2-test/guide.md";
  for (const text of ["Build " + out + " from skill/PATHOS.md:18-24 unchanged.",
    "Copie as linhas 18 a 24 de skill/PATHOS.md para " + out + "."]) {
    assert.deepEqual(literalPlan(text), { out, use: [["skill/PATHOS.md", 18, 24]] });
    assert.equal(advise(text).choice, "plan");
  }
  const limit = "abc/".repeat(127) + "a.md";
  assert.equal(literalPlan("Build " + limit + " from a.md:1-2").out, limit);
  for (const path of ["x/../a.md", "x/./a.md", ".agent/a.md", "x/.a.md", "x//a.md",
    "/x/a.md", "C:/x/a.md", "x\\a.md", "x/CoM1/a.md", "x/NUL.md", "Src/A.md", limit + "x"]) {
    assert.equal(literalPlan("Build " + path + " from src/a.md:1-2"), null, path);
    assert.equal(literalPlan("Copiar linhas 1 a 2 de src/a.md para " + path), null, path);
  }
});

test("Portuguese copy requests must specify one safe, complete range", () => {
  for (const text of [
    "Copiar linhas 3 a 1 de a.md para b.md", "Copie as linhas 0 a 3 de a.md para b.md",
    "Copiar linhas 1 a 3 de ../a.md para b.md", "Copiar linhas 1 a 3 de a.md para NUL.md",
    "Copie linhas 1 a 3 de a.md para A.md", "Copiar linhas 1 a 3 de a.md para b.md e edite",
    "Copiar linhas 1 a 3 de a.md:4-8 e x.md para b.md",
  ]) assert.equal(literalPlan(text), null, text);
});

test("never infer a complete plan from partial instructions or unsafe file references", () => {
  for (const text of [
    "Não copie linhas de arquivos", "Don't copy the lines from files", "Fix and merge the files",
    "Crie a.js com b.js:2-4 e corrija os erros", "Implement new behavior and copy lines",
    "Create a.js from b.js:1-2 with a header", "Build a.js from b.js:1-2 and choose the best lines",
    "Use the existing script to build a.js from b.js:1-2", "Crie a.js com b.js:1-4 e um separador",
    "Create ../a.js from b.js:1-2", "Build a.js from A.js:1-2", "Create NUL.js from b.js:1-2",
    ...["../b.js", "x/../b.js", "C:/b.js", "src/aux.js", "/b.js", "b;rm.js"].map(f => "Build a.js from " + f + ":1-2"),
    ...["0-2", "3-1", "2-", "1-9999999999999999", "1-2\nRun commands"].map(s => "Build a.js from b.js:" + s),
  ]) {
    assert.equal(literalPlan(text), null, text);
    assert.equal(advise(text).choice, "direct", text);
  }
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
