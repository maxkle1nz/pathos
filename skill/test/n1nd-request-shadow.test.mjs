import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { policyHint, projectKey, runN1nd } from "../bin/n1nd.mjs";

test("direct request evidence spans manual and brief clients without changing advice or retaining text", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "n1nd-request-shadow-"));
  // Simulate a work catalog in a private home because stats --all excludes lab catalogs.
  const env = { PATHOS_MEMORY_HOME: join(cwd, "state"), PATHOS_N1ND_REPORTS: "0" };
  const output = t.mock.method(console, "log", () => {});
  async function cli(args, options = env) {
    const start = output.mock.callCount();
    assert.equal(await runN1nd(args, cwd, options), 0);
    return output.mock.calls.slice(start).map(call => call.arguments[0]);
  }

  const marker = "sentinela932715";
  const request = `Revisar escopo ${marker}`;
  const [manual] = await cli(["--client", "codex", "advise", request]);
  assert.equal(JSON.parse(manual).choice, "direct");
  const brief = ["--client", "claude", "advise", "--brief"];
  assert.deepEqual(await cli([...brief, request]), ["direct"]);

  assert.equal(policyHint(cwd, { ...env, PATHOS_N1ND_CLIENT: "hermes" }, request), "");
  const batch = await cli([...brief, "--batch", request, "Revisar escopo"]);
  assert.deepEqual(batch.map(row => JSON.parse(row).answer), ["direct", "direct"]);
  assert.deepEqual(await cli([...brief, request], { ...env, PATHOS_N1ND_METRICS: "0" }), ["direct"]);

  await cli(["--client","hermes","advise","--brief","--batch",request,request]);
  for (const args of [["stats"], ["stats", "--all"]]) {
    const [raw] = await cli(args);
    const stats = JSON.parse(raw);
    assert.deepEqual(stats.batchEvidence, { linked: 4, repeats: 1, crossClientGroups: 1 });
    assert.equal(stats.sequenceEvidence.linked, 0);
    assert.deepEqual(stats.requestEvidence, { linked: 2, repeats: 1, crossClientGroups: 1 });
    assert.deepEqual(stats.answerEvidence, { linked: 0, repeats: 0, crossClientGroups: 0 });
    assert.ok(!raw.includes(marker));
  }
  const dir = join(env.PATHOS_MEMORY_HOME, "n1nd-metrics", projectKey(cwd, env));
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (file.isFile()) assert.ok(!readFileSync(join(dir, file.name)).includes(marker), file.name);
  }
});

test("brief batch resolves paired metadata and a declared npm runner without running it", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "n1nd-batch-local-"));
  const env = { PATHOS_MEMORY_HOME: join(cwd, "state"), PATHOS_N1ND_REPORTS: "0", PATHOS_N1ND_ORIGIN:"lab" };
  const output = t.mock.method(console, "log", () => {});
  writeFileSync(join(cwd,"package.json"), JSON.stringify({scripts:{test:"node --test"}}));
  const pair = "Conte as linhas e calcule o SHA256 de package.json";
  const runner = "Identifique o executor de testes npm";
  const args = ["--client","codex","advise","--brief","--batch",pair,runner,"Revisar escopo"];
  assert.equal(await runN1nd(args,cwd,env),0);
  const rows = output.mock.calls.map(row=>JSON.parse(row.arguments[0]));
  assert.equal(rows.length,3);
  const first=JSON.parse(rows[0].answer),second=JSON.parse(rows[1].answer);
  assert.equal(first.receipt.operation,"compound/v1");
  assert.equal(first.answer.operations[0].answer["package.json"],1);
  assert.equal(second.receipt.operation,"npm-runner/v1");
  assert.deepEqual(second.answer,{declaredRunner:"node --test",executed:false});
  assert.equal(rows[2].answer,"direct");
  writeFileSync(join(cwd,"package.json"), JSON.stringify({scripts:{test:"node --test && echo unapproved"}}));
  await runN1nd(["advise","--brief",runner],cwd,env);
  assert.doesNotMatch(output.mock.calls.at(-1).arguments[0],/npm-runner|unapproved/);
});
