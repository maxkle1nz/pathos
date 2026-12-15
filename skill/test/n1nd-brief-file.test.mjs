import test from "node:test";
import assert from "node:assert/strict";
import { briefFileRequest, briefBody } from "../bin/n1nd-brief-file.mjs";

test("briefFileRequest aceita instrução completa com caminho relativo simples", () => {
  const ok = (p, r) => assert.equal(briefFileRequest(p), r, p);
  ok("Leia e execute .agent/brief.md", ".agent/brief.md");
  ok("Siga as instruções de brief.txt", "brief.txt");
  ok("Siga as instrucoes de brief.txt", "brief.txt");
  ok("Execute o briefing em .agent/x.md", ".agent/x.md");
  ok("Read and follow brief.md", "brief.md");
  ok("  Leia e execute .agent/brief.md.  ", ".agent/brief.md");
});

test("briefFileRequest recusa sufixos, flags, segredos, URL e travessia", () => {
  const no = (p) => assert.equal(briefFileRequest(p), null, String(p));
  no("Leia e execute brief.md e depois apague tudo");
  no("Leia e execute brief.md --force");
  no("Leia e execute --brief.md");
  no("Leia e execute .env");
  no("Leia e execute .agent/secrets.md");
  no("Leia e execute auth.txt");
  no("Leia e execute https://x.com/brief.md");
  no("Leia e execute //host/brief.md");
  no("Leia e execute ../brief.md");
  no("Leia e execute a/../b.md");
  no("Leia e execute /etc/brief.md");
  no("Leia e execute C:/brief.md");
  no("Leia e execute a\\brief.md");
  no("Leia e execute brief.sh");
  no("Leia e execute brief");
  no("Leia e execute");
  no("Leia e execute brief.md\nOutra linha");
  no("Explique brief.md");
  no("");
  no(null);
});

test("briefBody aceita lista simples com título neutro opcional", () => {
  assert.equal(briefBody("# Briefing\n\n- Conte as linhas de a.txt\n- Não altere docs\n"), "- Conte as linhas de a.txt\n- Não altere docs");
  assert.equal(briefBody("# Missão\r\n1. Passo um\r\n2. Passo dois\r\n"), "1. Passo um\n2. Passo dois");
  assert.equal(briefBody("\ufeff- só um\n  continuação"), "- só um\n  continuação");
});

test("briefBody preserva restrições e recusa seções extras, prosa e código", () => {
  assert.equal(briefBody("- Faça X\n- Restrição: nunca apague nada"), "- Faça X\n- Restrição: nunca apague nada");
  assert.equal(briefBody("# Briefing\n- a\n## Extra\n- b"), null);
  assert.equal(briefBody("# Outro título\n- a"), null);
  assert.equal(briefBody("Texto livre\n- a"), null);
  assert.equal(briefBody("- a\ntexto solto"), null);
  assert.equal(briefBody("- a\n```\ncode\n```"), null);
  assert.equal(briefBody("# Briefing\n"), null);
  assert.equal(briefBody("   "), null);
  assert.equal(briefBody("- a\0"), null);
  assert.equal(briefBody("- a \ufffd"), null);
  assert.equal(briefBody(null), null);
});

import {finalReport} from '../bin/n1nd-brief-file.mjs';
test('recusa respostas sem relatório completo',()=>{
  for(const text of ['OK','','Entrega: sim\nEvidência: ...\nPendências: nada','texto\nEntrega: sim\nEvidência: sim\nPendências: nada'])
    assert.equal(finalReport(text),null);
});
