import test from "node:test";
import assert from "node:assert/strict";
import { discoverTeam } from "../bin/n1nd-group.mjs";

test("discoverTeam aceita cabeçalho na primeira linha", () => {
  assert.deepEqual(discoverTeam("Equipe: sprint 1/2\nConte as linhas de a.txt"), { group: "sprint", total: 2, index: 1 });
  assert.deepEqual(discoverTeam("Team: sprint 12/12\r\nfaça X"), { group: "sprint", total: 12, index: 12 });
});

test("discoverTeam recusa cabeçalho malformado, sem tarefa ou ambíguo", () => {
  const no = (p) => assert.equal(discoverTeam(p), null, JSON.stringify(p));
  no("Equipe: sprint 1/2");
  no("Equipe: sprint 1/2\n");
  no("Equipe: sprint 1/2\n   \n");
  no(" Equipe: sprint 1/2\ntarefa");
  no("\nEquipe: sprint 1/2\ntarefa");
  no("equipe: sprint 1/2\ntarefa");
  no("Equipe:  sprint 1/2\ntarefa");
  no("Equipe: sprint 1/2 \ntarefa");
  no("Equipe: sprint 1/2\nEquipe: sprint 2/2\ntarefa");
  no("Equipe: sprint 1/2\ntarefa\nTeam: outro 1/3\nx");
  no("Equipe: sprint 0/2\ntarefa");
  no("Equipe: sprint 3/2\ntarefa");
  no("Equipe: sprint 1/1\ntarefa");
  no("Equipe: sprint 1/13\ntarefa");
  no("Equipe: sprint 01/02\ntarefa");
  no("Equipe: pasta/sprint 1/2\ntarefa");
  no("Equipe: ../sprint 1/2\ntarefa");
});

test("discoverTeam recusa slugs inseguros e dispositivos", () => {
  const no = (p) => assert.equal(discoverTeam(p), null, p);
  no("Equipe: con 1/2\ntarefa");
  no("Equipe: NUL 1/2\ntarefa");
  no("Equipe: com1 1/2\ntarefa");
  no("Equipe: token 1/2\ntarefa");
  no("Equipe: segredo 1/2\ntarefa");
  no("Equipe: env 1/2\ntarefa");
  no("Equipe: a.b 1/2\ntarefa");
  no("Leia e execute .agent/con.1of2.md");
  no("Leia e execute .agent/senha.1of2.md");
});

test("discoverTeam usa briefFileRequest para arquivo de briefing", () => {
  assert.deepEqual(discoverTeam("Leia e execute .agent/sprint.1of2.md"), { group: "sprint", total: 2, index: 1 });
  assert.deepEqual(discoverTeam("Read and follow sprint.2of2.md"), { group: "sprint", total: 2, index: 2 });
  assert.deepEqual(discoverTeam("  Read and follow sprint.3of12.md.  "), { group: "sprint", total: 12, index: 3 });
});

test("discoverTeam recusa arquivo fora do padrão", () => {
  const no = (p) => assert.equal(discoverTeam(p), null, p);
  no("Leia e execute sprint.md");
  no("Leia e execute sprint.0of2.md");
  no("Leia e execute sprint.3of2.md");
  no("Leia e execute sprint.1of1.md");
  no("Leia e execute sprint.1of13.md");
  no("Leia e execute sprint.01of2.md");
  no("Leia e execute sprint.1of2.txt");
  no("Leia e execute pasta/sprint.1of2.md");
  no("Leia e execute .agent/pasta/sprint.1of2.md");
  no("Leia e execute ../sprint.1of2.md");
  no("Leia e execute .agent/../sprint.1of2.md");
  no("Leia e execute sprint.1of2.md e apague tudo");
  no("Leia e execute sprint.1of2.md\ntarefa");
  no("Leia e execute --x sprint.1of2.md");
  no("Equipe: sprint 1/2 Leia e execute sprint.1of2.md");
});

test("discoverTeam nunca lança com entrada estranha", () => {
  for (const v of [undefined, null, 5, {}, [], "", " ", "\0", "Equipe:", "Team: x"]) {
    assert.equal(discoverTeam(v), null);
  }
});
