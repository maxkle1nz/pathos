import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policyHint, projectKey, runN1nd } from "../bin/n1nd.mjs";
import { readMetrics } from "../bin/n1nd-metrics.mjs";
import { netReport } from "../bin/n1nd-net.mjs";

test("a merge-file exercise without copy ranges stays direct", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "n1nd-merge-file-"));
  const env = { PATHOS_MEMORY_HOME: join(cwd, "state"), PATHOS_N1ND_REPORTS: "0" };
  const output = t.mock.method(console, "log", () => {});
  const request = "Ensaio git merge-file com três arquivos de teste";

  assert.equal(await runN1nd(["advise", "--brief", request], cwd, env), 0);
  const decision = JSON.parse(output.mock.calls[0].arguments[0]);
  assert.equal(decision.choice, "direct");
  assert.equal(decision.plan, undefined);
  assert.equal(decision.proposal, undefined);
  assert.equal(policyHint(cwd, env, request), "");

  assert.equal(await runN1nd(["advise", "Copiar linhas dos arquivos de origem"], cwd, env), 0);
  assert.equal(JSON.parse(output.mock.calls[1].arguments[0]).choice, "plan");
});

test("brief batch returns the requested SHA-256 and counts one local receipt", async t => {
  const cwd = mkdtempSync(join(tmpdir(), "n1nd-batch-sha256-"));
  const env = { PATHOS_MEMORY_HOME: join(cwd, "state"), PATHOS_N1ND_REPORTS: "0" };
  const file = "demo.cfg";
  const contents = "synthetic marker for verifying that source bytes never appear in answers\n";
  writeFileSync(join(cwd, file), contents);
  const output = t.mock.method(console, "log", () => {});

  assert.equal(await runN1nd(["--client", "hermes", "advise", "--brief", "--batch",
    `Calcule SHA-256 de ${file}`, "Revisar escopo"], cwd, env), 0);
  const rows = output.mock.calls.map(call => JSON.parse(call.arguments[0]));
  assert.deepEqual(rows.map(row => row.index), [0, 1]);
  assert.equal(rows[1].answer, "direct");
  const result = JSON.parse(rows[0].answer);
  const digest = value => createHash("sha256").update(value).digest("hex");
  assert.deepEqual(result.answer, { [file]: digest(contents) });
  assert.equal(result.receipt.route, "local");
  assert.equal(result.receipt.operation, "sha256/v1");
  assert.equal(result.receipt.answerSha256, digest(JSON.stringify(result.answer)));
  assert.ok(!rows[0].answer.includes(contents.trim()));

  const directory = join(env.PATHOS_MEMORY_HOME, "n1nd-metrics", projectKey(cwd, env));
  const stats = readMetrics(directory);
  assert.equal(stats.completedLocal, 1);
  assert.equal(stats.catalogReceipts, 1);
  assert.equal(stats.answerEvidence.linked, 1);
  assert.ok(!readFileSync(join(directory, "metrics.sqlite")).includes(contents.trim()));
  const queries = netReport(env.PATHOS_MEMORY_HOME).projects[0].recentQueries;
  assert.equal(queries.length, 2);
  const hashQuery = queries.find(query => query.id === result.queryId);
  assert.equal(hashQuery.position, 0);
  assert.equal(hashQuery.size, 2);
  assert.equal(hashQuery.state, "completed");
});
