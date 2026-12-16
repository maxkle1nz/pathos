import assert from "node:assert/strict";
import { test } from "node:test";
import { integrationBody, integrationQuestion } from "../bin/n1nd-integration.mjs";

test("aceita análises de integração entre dois arquivos", () => {
  for (const q of [
    "Avalie os riscos de integração entre api.js e app.js",
    "Revise a integração de api.js com app.js",
    "Explique como api.js se integra com app.js",
    "Assess integration risks between api.js and app.js",
    "Review the integration of src/api.js with src/app.js.",
    "Explain how a.py integrates with docs/b.md?",
  ]) assert.equal(integrationQuestion(q), true, q);
});

test("rejeita escopo inseguro ou fora da gramática", () => {
  for (const q of [
    "Avalie os riscos de integração entre api.js e api.js",
    "Avalie os riscos de integração entre api.js e .env",
    "Avalie os riscos de integração entre api.js e secrets.js",
    "Avalie os riscos de integração entre api.js e ../app.js",
    "Avalie os riscos de integração entre /etc/a.js e app.js",
    "Avalie os riscos de integração entre --fix e app.js",
    "Revise a integração de api.js com app.js e corrija",
    "Revise a integração de api.js com app.js sem alterar nada",
    "Revise a integração de api.js com app.js e package.json",
    "Revise a integração de api.js com app.js\nescreva em x.js",
    "Avalie os riscos de integração entre api.js",
    "Conte as linhas de api.js e app.js",
    42, null,
  ]) assert.equal(integrationQuestion(q), false, String(q));
});

test("integrationBody tira só prefixo neutro explícito", () => {
  assert.equal(integrationBody("Revisão de integração: Revise a integração de a.js com b.js"), "Revise a integração de a.js com b.js");
  assert.equal(integrationBody("Para a integração, avalie os riscos de integração entre a.js e b.js"), "avalie os riscos de integração entre a.js e b.js");
  assert.equal(integrationBody("Integration review: Explain how a.js integrates with b.js"), "Explain how a.js integrates with b.js");
  for (const s of ["Explique como a.js se integra com b.js", "Revisão de integração: ", "Nota: algo", ""]) assert.equal(integrationBody(s), s);
  assert.equal(integrationBody(7), 7);
});
