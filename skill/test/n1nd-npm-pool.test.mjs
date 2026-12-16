// Contrato da integração local de comandos npm (npm-command/v1) via
// runPool e lightMissionPlan reais. Tudo offline, em diretório temporário:
// os clientes são shims que gravam um marcador se alguém os executar.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPool } from "../bin/pool.mjs";
import { localCatalog } from "../bin/n1nd.mjs";
import { lightMissionPlan } from "../bin/mission-plan.mjs";

const OP = "npm-command/v1";
const BODIES = {
  "test:cli": "node SEGREDO_CORPO_CLI --flag",
  test: "node SEGREDO_CORPO_TEST",
  build: "node SEGREDO_CORPO_BUILD",
};
const sha = text => createHash("sha256").update(text).digest("hex");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "n1nd-npm-pool-"));
  const cwd = join(root, "work");
  const bin = join(root, "bin");
  const home = join(root, "memory");
  const marker = join(root, "spawned.txt");
  for (const dir of [cwd, bin, home]) mkdirSync(dir);
  // Qualquer execução de cliente deixa rastro no marcador.
  for (const name of ["codex", "claude", "hermes", "npm", "node"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> "${marker}"\nexit 9\n`, { mode: 0o755 });
    writeFileSync(join(bin, name + ".cmd"), `@echo ${name}>> "${marker}"\r\n@exit /b 9\r\n`);
  }
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0", scripts: BODIES }, null, 2));
  const env = {
    PATH: bin, Path: bin, PATHOS_MEMORY_HOME: home, PATHOS_N1ND_CLIENT: "codex",
    PATHOS_N1ND_ORIGIN: "lab", PATHOS_N1ND_METRICS: "0", PATHOS_N1ND_REPORTS: "0",
    PATHOS_GUARD_INBOX: "0",
  };
  return { root, cwd, home, marker, env };
}

async function pool(tool, request, { cwd, env }, extra = {}) {
  let out = "", audit = "";
  const args = [tool === "codex" ? "exec" : "-p", "--model", "never-dispatch", request];
  const code = await runPool(tool, args, {
    cwd, env, platform: "win32", readOnly: true, ...extra,
    stdout: { write(s) { out += s; } }, stderr: { write(s) { audit += s; } },
  });
  return { code, out, audit };
}

const noBodies = text => { for (const body of Object.values(BODIES)) assert.ok(!text.includes(body) && !text.includes("SEGREDO_CORPO"), "corpo de script vazou"); };

test("pergunta nomeada resolve localmente via runPool, sem spawn e sem vazar corpo", async t => {
  const f = fixture(t);
  const q = "Como rodar test:cli?";
  const direct = localCatalog(f.cwd, f.env, q);
  assert.equal(direct?.receipt.operation, OP);
  assert.equal(direct.receipt.route, "local");
  assert.equal(direct.receipt.answerSha256, sha(JSON.stringify(direct.answer)));
  assert.deepEqual(direct.answer.commands, ["npm run test:cli"]);
  assert.equal(direct.answer.executed, false);
  assert.equal(direct.answer.passed, null);
  noBodies(JSON.stringify(direct));

  for (const tool of ["codex", "claude"]) {
    const { code, out, audit } = await pool(tool, q, f);
    assert.equal(code, 0);
    const answer = JSON.parse(out);
    assert.deepEqual(answer.commands, ["npm run test:cli"]);
    assert.equal(answer.executed, false);
    assert.equal(answer.passed, null);
    assert.deepEqual(answer, direct.answer);
    assert.match(audit, /\[n1nd local\] npm-command\/v1/);
    noBodies(out + audit);
  }
  assert.equal(existsSync(f.marker), false, "nenhum processo deve ser criado");
});

test("pergunta natural sobre testes resolve para npm test e grava relatório sem corpo", async t => {
  const f = fixture(t);
  const q = "Qual comando roda os testes?";
  const report = join(f.root, "relatorio-npm.json");
  const { code, out, audit } = await pool("codex", q, f, { report });
  assert.equal(code, 0);
  const answer = JSON.parse(out);
  assert.deepEqual(answer.commands, ["npm test"]);
  assert.equal(answer.executed, false);
  assert.equal(answer.passed, null);
  assert.equal(readFileSync(report, "utf8"), out);
  assert.match(audit, /npm-command\/v1/);
  noBodies(out + audit + readFileSync(report, "utf8"));
  assert.equal(existsSync(f.marker), false);
});

test("lista L1GHT usa recibo npm-command/v1 e a revalidação falha se o manifesto mudar", async t => {
  const f = fixture(t);
  const list = "- Como rodar test:cli?\n- Qual comando roda os testes?";
  const packet = await lightMissionPlan(f.home, list, { cwd: f.cwd, env: f.env, complete: true });
  assert.ok(packet, "lista inteira deveria resolver localmente");
  assert.equal(packet.routing.local, 2);
  assert.equal(packet.routing.pending, 0);
  assert.deepEqual(packet.routing.remaining, []);
  assert.deepEqual(packet.routing.results.map(r => r.answer.commands), [["npm run test:cli"], ["npm test"]]);
  for (const r of packet.routing.results) {
    assert.equal(r.answer.executed, false);
    assert.equal(r.answer.passed, null);
  }
  assert.equal(packet.resultSha256, sha(JSON.stringify(packet.routing.results)));
  noBodies(JSON.stringify(packet));

  // Mesmo manifesto: a revalidação confere.
  const ok = await lightMissionPlan(f.home, list, { cwd: f.cwd, env: f.env, complete: true, verifyPlan: packet.id });
  assert.deepEqual(ok, { verified: true, id: packet.id });

  // Manifesto alterado: mudar somente o corpo derruba a prova.
  writeFileSync(join(f.cwd, "package.json"), JSON.stringify({
    name: "demo", version: "1.0.0", scripts: { ...BODIES, "test:cli": "node OUTRO_CORPO", test: "node OUTRO" },
  }, null, 2));
  await assert.rejects(
    lightMissionPlan(f.home, list, { cwd: f.cwd, env: f.env, complete: true, verifyPlan: packet.id }),
    /divergentes|inválido|indisponível/);
  assert.equal(existsSync(f.marker), false);
});

test("lista via runPool entrega local com recibo light e zero spawn", async t => {
  const f = fixture(t);
  const report = join(f.root, "relatorio-light.json");
  const { code, out, audit } = await pool("claude",
    "- Como rodar test:cli?\n- Qual comando roda os testes?", f, { report });
  assert.equal(code, 0);
  const packet = JSON.parse(out);
  assert.equal(packet.routing.local, 2);
  assert.ok(packet.routing.results.every(r => r.answer.executed === false && r.answer.passed === null));
  assert.equal(packet.resultSha256, sha(JSON.stringify(packet.routing.results)));
  assert.match(audit, /\[n1nd local\] light 2 results/);
  noBodies(out + audit + readFileSync(report, "utf8"));
  assert.equal(existsSync(f.marker), false);
});

test("pedidos de ação, ausentes ou qualificados não são dados como resolvidos localmente", async t => {
  const f = fixture(t);
  const negatives = [
    "Verificar testes offline",
    "Rode o build",
    "Como rodar test:ausente?",
    "Como rodar build:web?",
    "Qual o comando npm para lint:docs?",
    "Qual o comando npm para test:cli em CI?",
    "Como rodar test:cli --watch?",
    "Como rodar test:cli e apague o cache?",
    "Como rodar test:cli no pacote web?",
    "Qual comando roda os testes unitarios em CI?",
    "Qual comando roda os testes sem cache e depois publica?",
  ];
  for (const q of negatives) {
    const result = localCatalog(f.cwd, f.env, q);
    assert.notEqual(result?.receipt?.operation, OP, q);
    assert.ok(!result || result.receipt.route !== "local" || result.answer?.executed !== true, q);
    // Uma lista com o pedido negativo nunca fecha localmente por inteiro.
    const resultPlan=await lightMissionPlan(f.home,"- Como rodar test:cli?\n- "+q,
      {cwd:f.cwd,env:f.env,complete:true}).catch(error=>{
        if(!/Sem routing/.test(error.message))throw error;
        return null;
      });
    assert.equal(resultPlan,null,q);
  }
  assert.equal(existsSync(f.marker), false);
});

test("sem package.json ou com script vazio nada é resolvido localmente", async t => {
  const f = fixture(t);
  writeFileSync(join(f.cwd, "package.json"), JSON.stringify({ name: "demo", scripts: { "test:cli": "  ", build: "x" } }));
  assert.notEqual(localCatalog(f.cwd, f.env, "Como rodar test:cli?")?.receipt?.operation, OP);
  rmSync(join(f.cwd, "package.json"));
  assert.notEqual(localCatalog(f.cwd, f.env, "Como rodar test:cli?")?.receipt?.operation, OP);
  assert.notEqual(localCatalog(f.cwd, f.env, "Qual comando roda os testes?")?.receipt?.operation, OP);
  assert.equal(existsSync(f.marker), false);
});
