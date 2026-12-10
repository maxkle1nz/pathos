import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CONFIG,
  filterModelByClients,
  loadConfig,
  saveConfigPatch,
  setQuotaAlertPercent,
  validateConfigPatch,
} from "../bin/panorama-config.mjs";
import { setLocale, t } from "../bin/panorama-i18n.mjs";
import * as modelMod from "../bin/panorama-model.mjs";
import * as serverMod from "../bin/panorama.mjs";

const { buildModel, relativeAgeLabel } = modelMod;
const { createPanoramaServer } = serverMod;
// Testes de integração só valem depois que a Missão B ligar config/i18n/gastos em panorama-model/panorama.
const LIGADO_MODELO = typeof relativeAgeLabel === "function";
const SKIP_MODELO = LIGADO_MODELO ? false : "aguarda ligação da Missão B em panorama-model.mjs";
const SKIP_SERVIDOR = LIGADO_MODELO ? false : "aguarda ligação da Missão B em panorama.mjs (POST /config.json)";

function tempConfig(tt, content) {
  const dir = mkdtempSync(join(tmpdir(), "panorama-cfg-"));
  tt.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "config.json");
  if (content !== undefined) writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  return path;
}

test("carregador de ajustes: padrões iguais aos de hoje, campo inválido cai no padrão e gravação preserva chaves do Rust", (tt) => {
  const missing = loadConfig(tempConfig(tt));
  assert.equal(missing.language, "pt-BR");
  assert.equal(missing.timeZone, "America/Sao_Paulo");
  assert.equal(missing.port, 4317);
  assert.equal(missing.quotaAlertPercent, 80);
  assert.equal(missing.theme, "auto");
  assert.equal(missing.soundsEnabled, true);
  assert.equal(missing.paused, false);
  assert.deepEqual(missing.clients.codex, { enabled: true, dir: "" });

  const path = tempConfig(tt, {
    paused: true,
    soundsEnabled: false,
    repoPath: "D:/x",
    projectsRoot: "D:/p",
    port: 80,
    language: "fr",
    timeZone: "Marte/Olympus",
  });
  const cfg = loadConfig(path);
  assert.equal(cfg.paused, true);
  assert.equal(cfg.soundsEnabled, false);
  assert.equal(cfg.port, DEFAULT_CONFIG.port, "porta fora da faixa volta ao padrão");
  assert.equal(cfg.language, "pt-BR");
  assert.equal(cfg.timeZone, "America/Sao_Paulo");

  saveConfigPatch({ language: "en", clients: { codex: { enabled: false } } }, path);
  const raw = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(raw.repoPath, "D:/x");
  assert.equal(raw.projectsRoot, "D:/p");
  assert.equal(raw.paused, true);
  assert.equal(raw.language, "en");
  assert.equal(raw.clients.codex.enabled, false);
  assert.equal(loadConfig(path).clients.claude.enabled, true);
});

test("validação do patch recusa chave desconhecida e valores fora da faixa", () => {
  assert.equal(validateConfigPatch({ quotaAlertPercent: 150 }).ok, false);
  assert.equal(validateConfigPatch({ port: 99 }).ok, false);
  assert.equal(validateConfigPatch({ theme: "roxo" }).ok, false);
  assert.equal(validateConfigPatch({ language: "de" }).ok, false);
  assert.equal(validateConfigPatch({ repoPath: "C:/" }).ok, false);
  assert.equal(validateConfigPatch({ clients: { cursor: { enabled: true } } }).ok, false);
  assert.equal(validateConfigPatch({ clients: { claude: { dir: "Z:/nao/existe/mesmo" } } }).ok, false);
  const ok = validateConfigPatch({ quotaAlertPercent: 60, theme: "dark", language: "en", timeZone: "Europe/Lisbon" });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.patch, { quotaAlertPercent: 60, theme: "dark", language: "en", timeZone: "Europe/Lisbon" });
});

test("t() resolve plural simples, variáveis, idioma e cai para pt-BR e depois para a chave", () => {
  assert.equal(t("common.itemsWaiting", { n: 1 }, "pt-BR"), "1 item aguardando você");
  assert.equal(t("common.itemsWaiting", { n: 3 }, "pt-BR"), "3 itens aguardando você");
  assert.equal(t("common.itemsWaiting", { n: 1 }, "en"), "1 item waiting for you");
  assert.equal(t("common.itemsWaiting", { n: 0 }, "en"), "0 items waiting for you");
  assert.equal(t("common.ago.minutes", { n: 7 }, "en"), "7 min ago");
  assert.equal(t("common.ago.minutes", { n: 7 }, "pt-BR"), "há 7 min");
  assert.equal(t("chave.que.nao.existe", {}, "en"), "chave.que.nao.existe");
  const en = JSON.parse(readFileSync(new URL("../bin/panorama-i18n/en.json", import.meta.url), "utf8"));
  const pt = JSON.parse(readFileSync(new URL("../bin/panorama-i18n/pt-BR.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(pt).sort(), "en.json e pt-BR.json com as mesmas chaves");
});

test("modelo devolve rótulo comum como chave + variáveis e o texto segue o idioma ativo", { skip: SKIP_MODELO }, (tt) => {
  tt.after(() => setLocale("pt-BR"));
  const now = Date.parse("2026-12-07T18:07:00.000Z");
  assert.deepEqual(relativeAgeLabel(now - 30_000, now), { key: "common.ago.seconds", vars: { n: 30 } });
  assert.deepEqual(relativeAgeLabel(NaN, now), { key: "common.now", vars: {} });

  const raw = { status: { project: "demo", records: [] }, decisions: { decisions: [] } };
  const quotaHelpers = { quotaEntries: Object.entries, windowLabel: () => "5h", resetLabel: () => "" };
  setLocale("pt-BR");
  const ptAgent = buildModel(raw, { now, ...quotaHelpers }).agents.find((a) => a.client === "codex");
  assert.equal(ptAgent.stateLabel.key, "agent.state.unknown");
  assert.equal(ptAgent.stateText, "estado desconhecido");
  setLocale("en");
  const enAgent = buildModel(raw, { now, ...quotaHelpers }).agents.find((a) => a.client === "codex");
  assert.equal(enAgent.stateLabel.key, "agent.state.unknown");
  assert.equal(enAgent.stateText, "unknown state");
});

test("limiar de alerta de cota vem do ajuste e clientes desligados somem do modelo", { skip: SKIP_MODELO }, (tt) => {
  tt.after(() => setQuotaAlertPercent(80));
  const now = Date.parse("2026-12-07T18:07:00.000Z");
  const raw = {
    status: { project: "demo", records: [] },
    decisions: { decisions: [] },
    quotas: { claude: { seven_day: { usedPercent: 70, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } } },
  };
  const quotaHelpers = { quotaEntries: Object.entries, windowLabel: () => "sem", resetLabel: () => "" };
  setQuotaAlertPercent(80);
  assert.equal(buildModel(raw, { now, ...quotaHelpers }).quotaAlerts.filter((a) => a.reason === "hot").length, 0);
  setQuotaAlertPercent(60);
  const hot = buildModel(raw, { now, ...quotaHelpers });
  assert.equal(hot.quotaAlerts.filter((a) => a.reason === "hot").length, 1);

  const filtered = filterModelByClients(hot, { clients: { codex: { enabled: false }, claude: { enabled: true } } });
  assert.ok(!filtered.agents.some((a) => a.client === "codex"));
  assert.ok(filtered.agents.some((a) => a.client === "claude"));
  assert.deepEqual(filtered.hiddenClients, ["codex"]);
});

test("POST /config.json grava valor válido e recusa inválido, origem estranha e tipo errado", { skip: SKIP_SERVIDOR }, async (tt) => {
  const configPath = tempConfig(tt, { paused: true, repoPath: "D:/repo" });
  tt.after(() => setLocale("pt-BR"));
  const model = buildModel({ status: { project: "demo", records: [] }, decisions: { decisions: [] } }, { now: Date.now() });
  const probe = createPanoramaServer({ port: 0, configPath, loadModel: async () => model });
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const server = createPanoramaServer({ port, configPath, loadModel: async () => model });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  tt.after(() => server.close());
  const url = `http://127.0.0.1:${port}/config.json`;
  const post = (body, headers = {}) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  const bad = await post({ quotaAlertPercent: 0 });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).errors.join(" "), /quotaAlertPercent/);
  const badKey = await post({ repoPath: "C:/" });
  assert.equal(badKey.status, 400);
  const foreign = await post({ theme: "dark" }, { Origin: "http://evil.example" });
  assert.equal(foreign.status, 403);
  const form = await fetch(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" });
  assert.equal(form.status, 403);
  assert.equal(JSON.parse(readFileSync(configPath, "utf8")).theme, undefined, "nada gravado pelos pedidos recusados");

  const good = await post({ quotaAlertPercent: 65, language: "en", port: 4400 }, { Origin: `http://127.0.0.1:${port}` });
  assert.equal(good.status, 200);
  const body = await good.json();
  assert.equal(body.config.quotaAlertPercent, 65);
  assert.equal(body.config.restartNeeded, true);
  const saved = JSON.parse(readFileSync(configPath, "utf8"));
  assert.equal(saved.paused, true);
  assert.equal(saved.repoPath, "D:/repo");
  assert.equal(saved.port, 4400);

  const got = await (await fetch(url)).json();
  assert.equal(got.language, "en");
  assert.equal(got.repoPath, undefined, "repoPath não vai para a página");
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  assert.match(html, /<html lang="en">/);
  assert.match(html, /id="cfg-open"/);
  assert.match(html, /data-view="config"/);
});
