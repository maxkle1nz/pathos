import test from "node:test";
import assert from "node:assert/strict";
import { createMatcher } from "../bin/janitor-pairs.mjs";

const monitor = "O monitor atualiza o índice privado a cada 60 segundos.";
const stale = monitor.replace("60", "30");
const retention = "O prazo de retenção dos relatórios é de trinta dias.";
const reports = "Os relatórios são mantidos por dez dias.";
const quota = "Each project may use eight Cerebras requests per day.";
const limit = "The daily Cerebras limit is four requests per project.";
const channel = "O canal de suporte funciona por correio eletrônico.";
const phone = "O canal de suporte funciona por telefone.";

test("original text follows the fact, even when claims are extracted from separate paragraphs", () => {
  const facts = [monitor, retention, quota, channel];
  const match = createMatcher(facts);
  const paragraphs = [stale, reports, limit, phone, "Este parágrafo não tem uma fonte."].join("\n\n");
  const pairs = paragraphs.split("\n\n").map(match);
  assert.deepEqual(pairs.map(p => p.kind), ["exact", "compare", "compare", "compare", "unmatched"]);
  assert.deepEqual(pairs.slice(0, 4).map(p => p.fact), facts);
  assert.ok(pairs.every(p => typeof p.reason === "string" && p.reason.length));
  assert.deepEqual(facts.map(fact => match(fact).kind), facts.map(() => "current"));
});

test("only an isolated numeral or version can give an exact replacement", () => {
  for (const [claim, fact] of [
    [stale, monitor],
    ["The catalog monitor refreshes every 30s.", "The catalog monitor refreshes every 60s."],
    ["Current release: v1.0.2.", "Current release: v1.12.0."],
    ["A versão atual é 0.1.7.", "A versão atual é 0.2.0."],
    ["The cache stores 1.5 GB.", "The cache stores 2.5 GB."],
    ["O servidor mantém 20 arquivos.", "O servidor mantém 22 arquivos."],
  ]) {
    assert.equal(createMatcher([fact])(claim).kind, "exact", claim);
  }
  const match = createMatcher([monitor, monitor]);
  assert.equal(match(monitor.replace("índice privado", "índice\nprivado")).kind, "current");
  assert.equal(match(stale).kind, "exact");
  assert.notEqual(match(stale.replace("índice", "indice")).kind, "exact");
});

test("competition is ambiguous even for a current value, nearby topics remain independent", () => {
  for (const facts of [[monitor, stale], [stale, monitor]]) {
    const match = createMatcher(facts);
    assert.equal(match(monitor).kind, "ambiguous");
    assert.equal(match(stale.replace("30", "10")).kind, "ambiguous");
    assert.equal(match(stale).fact, undefined);
  }
  assert.equal(createMatcher([retention, "Os relatórios são mantidos por vinte dias."])(reports).kind, "ambiguous");
  const files = "O monitor de arquivos verifica mudanças a cada 5 segundos.";
  const catalog = "O monitor do catálogo verifica mudanças a cada 60 segundos.";
  assert.equal(createMatcher([files])(catalog).kind, "unmatched");
  assert.equal(createMatcher([files, catalog])(catalog.replace("60", "5")).fact, catalog);
});

test("differences in people, objects, units, periods, qualifications or polarity do not pair", () => {
  for (const [claim, fact] of [
    [reports, retention.replace("relatórios", "arquivos")],
    [reports, retention.replace("dias", "semanas")],
    [limit, quota.replace("project", "user")],
    [limit, quota.replace("per day", "per week")],
    [phone, channel.replace("suporte", "vendas")],
    ["Alice sends Bob 5 reports.", "Bob sends Alice 8 reports."],
    ["The cache stores 3 MB.", "The cache stores 5 GB."],
    ["The cache stores 3 MB.", "The cache stores 5 Mb."],
    ["The cache stores 3MB.", "The cache stores 5Mb."],
    ["The monitor runs every 3 days.", "The monitor runs for 5 days."],
    ["The retention period of reports is 10 days.", "The expiry period of reports is 30 days."],
    ["The client stores 7 reports.", "The client does not store 3 reports."],
    ["O agente não guarda 2 arquivos.", "O agente guarda 3 arquivos."],
    [stale, monitor.replace("privado", "público")],
    [stale, monitor.replace(".", " se houver mudanças.")],
    ["The cache stores 20 files offline.", "The cache stores 30 files online."],
    ["The file monitor checks every 5 seconds.", "The catalog monitor checks every 60 seconds."],
  ]) {
    assert.equal(createMatcher([fact])(claim).kind, "unmatched", claim);
    assert.equal(createMatcher([claim])(fact).kind, "unmatched", fact);
  }
});

test("never update historical records, instructions, conditions or identifier changes by numeric similarity", () => {
  for (const text of [
    "In 2025 the catalog stored 8 reports.", "Os registros eram mantidos por 8 dias.",
    "The default was 8 days.", "The logs expire on May 8.", "A revisão ocorreu em 8 de maio.",
    "Run the service every 8 minutes.", "Use 8 requests per day.", "Configure o limite em 8 dias.",
    "Keep reports for 8 days.", "Atualize o catálogo a cada 8 segundos.",
    "Se houver falha o cliente tenta 8 vezes.", "If offline the server keeps 8 logs.",
    "O servidor 8 envia alertas.", "Step 8 is complete.", "The system stores 8 files for 2 days.",
    "O agente 8 envia alertas.", "The host address is 127.0.0.8.",
  ]) {
    assert.equal(createMatcher([text])(text.replace("8", "9")).kind, "unmatched", text);
  }
});

test("a semantic candidate cannot authorize a rewrite and queries are bounded", () => {
  const hourly = createMatcher(["O limite horário do Cerebras é de duas consultas por projeto."]);
  assert.equal(hourly("O limite horário do Cerebras é de uma consulta por projeto.").kind, "compare");
  assert.equal(hourly("O limite diário do Cerebras é de uma consulta por projeto.").kind, "unmatched");
  const backend = createMatcher(["O banco de dados principal usa PostgreSQL."]);
  assert.equal(backend("O banco de dados principal usa SQLite.").kind, "compare");
  assert.equal(backend("O banco de dados secundário usa SQLite.").kind, "unmatched");
  const facts = ["Reports are retained for 30 days.", "The backup service is enabled."];
  const match = createMatcher(facts);
  assert.equal(match("The retention period of reports is ten days.").kind, "compare");
  assert.equal(match("The backup service is disabled.").kind, "compare");
  assert.equal(match("A".repeat(351)).kind, "unmatched");
  assert.throws(() => createMatcher(["A".repeat(351)]));
  assert.throws(() => createMatcher([123]));
  assert.equal(createMatcher([])(stale).kind, "unmatched");
});
