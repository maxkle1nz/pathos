import test from "node:test";
import assert from "node:assert/strict";
import { advise } from "../bin/n1nd-policy.mjs";
import { directReason, DIRECT_REASONS } from "../bin/n1nd-reasons.mjs";

test("direct diagnostics classify actual decisions without changing them", () => {
  for (const [request, reason] of [
    ["Use o script pronto", "script"],
    ["Analise o script pronto", "analysis"],
    ["Investigate src.js", "analysis"],
    ["N\u00e3o copie a fun\u00e7\u00e3o", "blocked"],
    ["Copy the directory", "directory"],
    ["Implemente uma rotina", "new_logic"],
    ["Copie a fun\u00e7\u00e3o soma", "missing_refs"],
    ["Compare SHA256", "missing_refs"],
    ["Inspecionar resultados", "analysis"],
    ["Revisar integração", "analysis"],
    ["Executar testes locais", "test_run"],
    ["Reparar contrato", "new_logic"],
    ["Bom dia", "other"],
    ["Build out.md from src.md:1-3 unchanged.", null]
  ]) {
    const decision = Object.freeze(advise(request));
    assert.equal(directReason(request, decision), reason, request);
  }
});

test("direct after observations takes priority over unresolved operations", () => {
  assert.equal(directReason("copy files", { family: "literal", choice: "direct", samples: 2 }), "evidence");
});

test("unknown input cannot contribute arbitrary labels", () => {
  assert.ok(Object.isFrozen(DIRECT_REASONS));
  for (const family of ["private.txt", "__proto__", "constructor"]) {
    const label = directReason(family, { choice: "direct", family, reason: family });
    assert.equal(label, "other");
    assert.ok(DIRECT_REASONS.includes(label));
  }
  assert.equal(directReason(null, null), null);
});

test('fixed diagnostic categories never imply execution',()=>{
 for(const [q,r] of [['validar fixture offline','validation'],['integrar cli','integration'],['leitura local','inspection'],['video-santana','short_label'],['nao validar','blocked']])
   assert.equal(directReason(q,{choice:'direct'}),r);
});

test("topic fallback distinguishes unresolved tasks without changing prior decisions", () => {
  const decision = Object.freeze({choice:"direct",family:"other"});
  for(const [request,expected] of [
    ["Qual branch contém este commit?", "git"], ["Atualize a documentação", "documentation"],
    ["Quais fixtures faltam?", "tests"], ["Quantas linhas tem o arquivo?", "file_metadata"],
    ["Não altere o README", "blocked"], ["Revisar documentação", "analysis"],
    ["Verificar o Git", "validation"], ["git-status", "inspection"],
    ["video-santana", "short_label"], ["legitimately", "other"]
  ]) assert.equal(directReason(request,decision),expected,request);
});
