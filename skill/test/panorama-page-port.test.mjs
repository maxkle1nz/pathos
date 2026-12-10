import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { buildModel } from "../bin/panorama-model.mjs";
import { renderPanelHtml, renderTrilhoHtml } from "../bin/panorama-page.mjs";
import { buildDataPayload, createPanoramaServer } from "../bin/panorama.mjs";

const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "ter 13:00",
};


// Ported from the private panel. Needs modules from mission A; skipped until they land.
function makeFixtureModel({ pendingDecision = false, failure = false, claudePercent = 42 } = {}) {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  return buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          {
            id: "etapa-atual",
            scope: "panorama",
            environment: "",
            checkpoint: true,
            conflict: false,
            revisions: [{ revision: "rev-1", state: "open", title: "Etapa em curso" }],
          },
        ],
      },
      decisions: {
        decisions: [
          {
            id: "norte-confianca",
            project: "user",
            scope: "project",
            title: "Norte: 'confiança no final das contas'",
            detail: "",
            origin: "claude",
            state: "approved",
            at: "2026-12-07T07:39:00.000Z",
          },
          ...(pendingDecision
            ? [
                {
                  id: "decisao-aberta",
                  project: "pathos-panorama",
                  scope: "project",
                  title: "Confirmar borda do trilho",
                  detail: "",
                  origin: "claude",
                  state: "proposed",
                  at: "2026-12-07T19:44:00.000Z",
                },
              ]
            : []),
        ],
      },
      showsById: {
        "etapa-atual": [
          {
            id: "etapa-atual",
            kind: "next",
            state: "open",
            scope: "panorama",
            origin: "claude",
            title: "Etapa em curso",
            detail: "",
            build: "",
            environment: "",
            evidence: { label: "", status: "unavailable" },
            checkpoint: { version: 1, run: "run-1", next: "fechar" },
            revision: "rev-1",
            at: "2026-12-07T19:40:00.000Z",
          },
        ],
      },
      headlightError: failure
        ? "⚠ Último headlight falhou em 2026-12-07T19:40Z (sessão abcd): timeout. Refaça com: pathos memory headlight --client claude --session abcd"
        : "",
      promises: [
        { id: "prom-1", title: "Promessa aberta 1", ageDays: 1, at: "2026-12-06T12:00:00.000Z" },
        { id: "prom-2", title: "Promessa aberta 2", ageDays: 0, at: "2026-12-07T12:00:00.000Z" },
      ],
      quotas: {
        claude: { seven_day: { usedPercent: claudePercent, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } },
      },
    },
    { now, ...quotaHelpers }
  );
}

const missingA = ["panorama-i18n.mjs"].filter((name) => !existsSync(new URL(`../bin/${name}`, import.meta.url)));
const skipGastos = existsSync(new URL("../bin/panorama-gastos.mjs", import.meta.url)) ? false : "aguarda panorama-gastos.mjs (integração A)";
const skipA = missingA.length ? `aguarda ${missingA.join(", ")} (integração A)` : false;
test('"O que mudou" no Agora mostra no máximo 3 itens, agrupa por missão e recolhe decisões gravadas hoje', { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:55:00.000Z");
  const records = [];
  const showsById = {};
  for (let i = 1; i <= 6; i += 1) {
    const id = `work-${i}`;
    const scope = i % 2 === 0 ? "panorama" : "infra";
    records.push({ id, scope, revisions: [{ revision: `rev-${i}`, state: "pass" }] });
    showsById[id] = [
      {
        id,
        kind: "test",
        state: "pass",
        scope,
        origin: "codex",
        title: `Prova ${i}`,
        detail: "",
        build: "",
        environment: "local",
        evidence: { label: "ok", status: "available" },
        revision: `rev-${i}`,
        at: `2026-12-07T19:${40 + i}:00.000Z`,
      },
    ];
  }
  for (let j = 1; j <= 3; j += 1) {
    const id = `dec-${j}`;
    records.push({ id, scope: "project", revisions: [{ revision: `rev-d-${j}`, state: "approved" }] });
    showsById[id] = [
      {
        id,
        kind: "decision",
        state: "approved",
        scope: "project",
        origin: "claude",
        title: `Decisão gravada ${j}`,
        detail: "",
        build: "",
        environment: "",
        evidence: { label: "", status: "unavailable" },
        revision: `rev-d-${j}`,
        at: `2026-12-07T18:0${j}:00.000Z`,
      },
    ];
  }

  const model = buildModel(
    {
      status: { project: "pathos-panorama", records },
      decisions: { decisions: [] },
      showsById,
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  const primaryList = agoraBlock.match(/id="changes-primary-list">([\s\S]*?)<\/ol>/)?.[1] ?? "";
  const primaryCount = (primaryList.match(/data-change-work="true"/g) ?? []).length;

  assert.equal(primaryCount, 3, "Agora deve exibir no máximo 3 itens principais");
  assert.match(agoraBlock, /(?:missão|mission) infra/);
  assert.match(agoraBlock, /(?:missão|mission) panorama/);
  assert.match(agoraBlock, /(?:ver todos|show all) \(6\)/);
  assert.doesNotMatch(agoraBlock, /decisões gravadas hoje/);
  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  const visibleAgoraText = agoraBlock.replace(/title="[^"]*"/g, "");
  assert.doesNotMatch(visibleAgoraText, /rev-[1-6]|fonte:/);
  assert.doesNotMatch(visibleAgoraText, /rev-d-[1-3]/);
});

test("linhas de agentes recebem data-session-key e resolveFocusTargetId mapeia célula, mandala e sinal", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: {
        decisions: [
          {
            id: "dec-1",
            project: "pathos-panorama",
            title: "Decidir",
            detail: "",
            origin: "claude",
            state: "proposed",
            at: "2026-12-07T19:44:00.000Z",
          },
        ],
      },
      claudeProbe: {
        failed: false,
        sessions: [
          { id: "c-1", project: "Projeto A", model: "claude-opus-5-5", at: now - 1000, state: "working" },
          { id: "c-2", project: "Projeto B", model: "claude-sonnet-4-5", at: now - 2000, state: "working" },
        ],
      },
      codexProbe: {
        failed: false,
        sessions: [
          { id: "x-1", project: "Projeto C", model: "gpt-6.2-sol", at: now - 3000, state: "working" },
        ],
      },
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  assert.match(html, /id="agent-row-0" data-session-key="claude:c-1"/);
  assert.match(html, /id="agent-row-1" data-session-key="claude:c-2"/);
  assert.match(html, /id="agent-row-2" data-session-key="antigravity"/);
  assert.match(html, /id="agent-row-3" data-session-key="codex:x-1"/);

  const rowIds = [...html.matchAll(/<div class="agent-row" id="(agent-row-\d+)" data-session-key="([^"]*)"/g)]
    .map((m) => ({ id: m[1], key: m[2] }));
  const scriptStart = html.indexOf("<script>");
  const scriptEnd = html.lastIndexOf("</script>");
  const scriptCode = html.slice(scriptStart + 8, scriptEnd);

  const fakeWindow = { matchMedia: () => ({ matches: false }), location: { search: "" } };
  const rows = rowIds.map(({ id, key }) => ({
    id,
    getAttribute: (name) => (name === "data-session-key" ? key : null),
  }));
  const fakeDoc = {
    getElementById: (id) => (id === "signal-section" ? { id } : null),
    querySelectorAll: (sel) => {
      if (sel === ".agent-row[data-session-key]") return rows;
      return [];
    },
    addEventListener: () => {},
  };
  runInNewContext(scriptCode, {
    window: fakeWindow,
    document: fakeDoc,
    localStorage: { getItem: () => null, setItem: () => {} },
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  });

  assert.equal(fakeWindow.__pathosResolveFocusTargetId({ target: "agent", sessionKey: "claude:c-2" }), "agent-row-1");
  assert.equal(fakeWindow.__pathosResolveFocusTargetId({ target: "agent", sessionKey: "codex:x-1" }), "agent-row-3");
  assert.equal(fakeWindow.__pathosResolveFocusTargetId({ target: "agent", sessionKey: "antigravity" }), "agent-row-2");
  assert.equal(fakeWindow.__pathosResolveFocusTargetId({ target: "mandala", sessionKey: null }), "mandala-card");
  assert.equal(fakeWindow.__pathosResolveFocusTargetId({ target: "signal", sessionKey: null }), "signal-section");
});

test('"O que mudou" sempre mantém as 3 últimas mesmo após marcar visita, destacando só as novas', { skip: skipA }, () => {
  const model = makeFixtureModel({ pendingDecision: false, failure: false });
  const html = renderPanelHtml(model);
  const scriptStart = html.indexOf("<script>");
  const scriptEnd = html.lastIndexOf("</script>");
  const scriptCode = html.slice(scriptStart + 8, scriptEnd);

  assert.doesNotMatch(scriptCode, /Nada novo desde/);

  function makeClassList() {
    const set = new Set();
    return {
      add: (c) => set.add(c),
      remove: (c) => set.delete(c),
      contains: (c) => set.has(c),
      toggle: (c, force) => {
        const next = force === undefined ? !set.has(c) : Boolean(force);
        if (next) set.add(c);
        else set.delete(c);
        return next;
      },
    };
  }

  function makeItem(at, scope = "panorama") {
    return {
      attributes: { "data-change-work": "true", "data-at": at, "data-scope": scope },
      classList: makeClassList(),
      getAttribute(name) {
        return this.attributes[name] ?? null;
      },
    };
  }

  const items = [
    makeItem("2026-12-07T19:40:00.000Z"),
    makeItem("2026-12-07T19:30:00.000Z"),
    makeItem("2026-12-07T19:20:00.000Z"),
    makeItem("2026-12-07T19:10:00.000Z"),
  ];
  let primaryChildren = items.slice(0, 3);
  let overflowChildren = items.slice(3);
  const primaryList = {
    get innerHTML() {
      return "";
    },
    set innerHTML(v) {
      if (v === "") primaryChildren = [];
    },
    appendChild(node) {
      primaryChildren.push(node);
    },
    querySelectorAll: (sel) => (sel === "[data-change-work]" ? primaryChildren.filter((n) => n.attributes?.["data-change-work"]) : []),
  };
  const overflowList = {
    hidden: true,
    get innerHTML() {
      return "";
    },
    set innerHTML(v) {
      if (v === "") overflowChildren = [];
    },
    appendChild(node) {
      overflowChildren.push(node);
    },
    querySelectorAll: (sel) => (sel === "[data-change-work]" ? overflowChildren.filter((n) => n.attributes?.["data-change-work"]) : []),
  };
  const expandBtn = { hidden: false, textContent: "", setAttribute() {} };

  const store = { "pathos.panorama.lastVisitAt": "2026-12-07T19:25:00.000Z" };
  let scheduledFn = null;
  const fakeWindow = {
    __PATHOS_PANEL_VISIBLE__: true,
    matchMedia: () => ({ matches: false }),
    location: { search: "" },
  };
  const fakeDoc = {
    visibilityState: "visible",
    createElement: (tag) => ({ tagName: tag, className: "", textContent: "" }),
    getElementById: (id) => {
      if (id === "changes-primary-list") return primaryList;
      if (id === "changes-overflow-list") return overflowList;
      if (id === "changes-expand-btn") return expandBtn;
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === "[data-at]") return items;
      if (sel === ".is-unseen") return items.filter((n) => n.classList.contains("is-unseen"));
      return [];
    },
    addEventListener: () => {},
  };

  runInNewContext(scriptCode, {
    window: fakeWindow,
    document: fakeDoc,
    localStorage: {
      getItem: (k) => store[k] ?? null,
      setItem: (k, v) => {
        store[k] = String(v);
      },
    },
    URLSearchParams,
    setTimeout: (fn) => {
      scheduledFn = fn;
      return 1;
    },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
  });

  // Inicialmente 2 itens mais recentes que 19:25 ficam marcados com .is-unseen e os 3 últimos permanecem visíveis.
  assert.deepEqual(
    items.map((it) => it.classList.contains("is-unseen")),
    [true, true, false, false]
  );
  assert.equal(primaryChildren.filter((n) => n.attributes?.["data-change-work"]).length, 3);
  assert.equal(overflowChildren.length, 1);

  // Depois dos 10 s: limpa .is-unseen, grava visita atual e ao reaplicar continua exibindo os 3 últimos itens.
  assert.ok(typeof scheduledFn === "function");
  scheduledFn();
  fakeWindow.__pathosApplyUnseenMarks();

  assert.deepEqual(
    items.map((it) => it.classList.contains("is-unseen")),
    [false, false, false, false]
  );
  assert.equal(primaryChildren.filter((n) => n.attributes?.["data-change-work"]).length, 3);
  assert.equal(overflowChildren.length, 1);
  assert.equal(expandBtn.hidden, false);
});

test("layout do painel usa .shell fluido até 432 px e .panel com min-width: 0", { skip: skipA }, () => {
  const html = renderPanelHtml(makeFixtureModel({ pendingDecision: false, failure: false }));
  assert.match(html, /\.shell\s*\{[^}]*width:\s*100%[^}]*max-width:\s*432px/s);
  assert.match(html, /\.panel\s*\{[^}]*min-width:\s*0/s);
});

test("html[data-force-theme] cobre todas as variáveis de buildBaseCss e buildSignalCss", { skip: skipA }, () => {
  const htmlSignal = renderPanelHtml({
    project: "pathos-panorama",
    clockLabel: "10:00",
    hasSignal: true,
    decisionsPending: [{ id: "d1", title: "Decisão", source: "dec", timeLabel: "agora" }],
    failures: [],
    agents: [],
    changes: [],
    decisionsAll: [],
    promises: { items: [] },
    mission: { id: "m1", mandala: { missionId: "m1", stageRings: [], polygonPoints: [], meridianAngles: [] } },
  });
  const styleMatch = htmlSignal.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, "deve ter tag <style>");
  const css = styleMatch[1];

  const extractVars = (block) => [...block.matchAll(/(--pathos-[a-z-]+)\s*:/g)].map((m) => m[1]).sort();
  const mediaMatches = [...css.matchAll(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/g)];
  assert.equal(mediaMatches.length, 2, "deve ter dois blocos @media (signal e base)");
  const darkVars = mediaMatches.flatMap((m) => extractVars(m[1])).sort();

  const lightBlocks = [...css.matchAll(/html\[data-force-theme="light"\]\s*\{([\s\S]*?)\}/g)];
  const darkBlocks = [...css.matchAll(/html\[data-force-theme="dark"\]\s*\{([\s\S]*?)\}/g)];
  assert.equal(lightBlocks.length, 2, "deve ter dois blocos data-force-theme=light");
  assert.equal(darkBlocks.length, 2, "deve ter dois blocos data-force-theme=dark");

  assert.deepEqual(lightBlocks.flatMap((m) => extractVars(m[1])).sort(), darkVars);
  assert.deepEqual(darkBlocks.flatMap((m) => extractVars(m[1])).sort(), darkVars);
});

test("decisões legíveis humanizam slug, promovem detail, permitem expandir longo e mostram ver todas (N) em Trabalho", { skip: skipA }, () => {
  const longDetail = "A".repeat(140) + " fim do texto";
  const decisionsAll = Array.from({ length: 15 }, (_, idx) => ({
    id: `dec-${idx}`,
    project: "pathos-panorama",
    scope: "panorama",
    title: idx === 0
      ? "panorama-aba-gastos"
      : idx === 1
        ? "panorama-prova-no-app"
        : idx === 2
          ? "Título humano explícito"
          : `decisao-item-${idx}`,
    detail: idx === 0
      ? "Mostra gasto diário real na aba Consumo"
      : idx === 2
        ? longDetail
        : "",
    origin: "claude",
    state: "approved",
    at: "2026-12-07T19:00:00.000Z",
    dateLabel: "07/12",
  }));

  const html = renderPanelHtml({
    project: "pathos-panorama",
    clockLabel: "10:00",
    generatedAt: "2026-12-07T19:10:00.000Z",
    hasSignal: false,
    decisionsPending: [],
    failures: [],
    agents: [],
    changes: [
      {
        id: "panorama-aba-gastos",
        kind: "decision",
        state: "approved",
        scope: "panorama",
        title: "panorama-aba-gastos",
        detail: "Mostra gasto diário real na aba Consumo",
        at: "2026-12-07T19:00:00.000Z",
        timeLabel: "19:00",
        source: "claude",
        proofStatus: "neutral",
      },
      {
        id: "panorama-prova-no-app",
        kind: "decision",
        state: "approved",
        scope: "panorama",
        title: "panorama-prova-no-app",
        detail: "",
        at: "2026-12-07T18:55:00.000Z",
        timeLabel: "18:55",
        source: "codex",
        proofStatus: "neutral",
      },
      {
        id: "dec-long",
        kind: "decision",
        state: "approved",
        scope: "panorama",
        title: "Título humano explícito",
        detail: longDetail,
        at: "2026-12-07T18:50:00.000Z",
        timeLabel: "18:50",
        source: "claude",
        proofStatus: "neutral",
      },
    ],
    decisionsAll,
    promises: { items: [] },
    mission: { id: "m1", mandala: { missionId: "m1", stageRings: [], polygonPoints: [], meridianAngles: [] } },
  });

  // Slug com detail: detail é o texto principal e slug aparece em mono pequeno
  assert.match(html, /Mostra gasto diário real na aba Consumo/);
  assert.match(html, /class="mono row-source"[^>]*>pathos-panorama · dec-0 · panorama-aba-gastos<\/span>/);

  // Slug sem detail: hífens viram espaços
  assert.match(html, /panorama prova no app/);

  // Detail longo tem preview + full + botão ver mais em Regras ativas (Trabalho)
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  assert.doesNotMatch(agoraBlock, /Mostra gasto diário|decisões gravadas/);
  assert.match(html, /data-detail-full="true" hidden>A{140} fim do texto</);
  assert.match(html, /data-detail-toggle="trab-dec-det:dec-2"[^>]*>ver mais</);

  // Trabalho mostra "Regras ativas (15)", 5 visíveis e "ver todas (15)"
  assert.match(html, /Regras ativas \(15\)/);
  assert.match(html, /id="decisions-expand-btn"[^>]*>ver todas \(15\)</);
  assert.match(html, /id="trabalho-decisions-overflow" hidden/);
  assert.match(html, /decisao item 14/);
});

test("teto de itens por bloco limita 3 no Agora e 5 no Trabalho com ver todos", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:55:00.000Z");
  const records = [];
  const showsById = {};
  for (let i = 1; i <= 7; i += 1) {
    const id = `etapa-${i}`;
    records.push({ id, scope: "panorama", checkpoint: true, revisions: [{ revision: `rev-${i}`, state: "open" }] });
    showsById[id] = [{
      id,
      kind: "next",
      state: "open",
      scope: "panorama",
      origin: "claude",
      title: `Etapa ${i}`,
      revision: `rev-${i}`,
      at: `2026-12-07T19:${40 + i}:00.000Z`,
      evidence: { status: "unavailable" },
      checkpoint: { version: 1, run: "r1", next: "fim" },
    }];
  }
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records },
      decisions: {
        decisions: Array.from({ length: 7 }, (_, i) => ({
          id: `regra-${i}`,
          project: "pathos-panorama",
          title: `Regra ${i}`,
          state: "approved",
          at: `2026-12-07T18:0${i}:00.000Z`,
        })),
      },
      showsById,
      claudeProbe: {
        failed: false,
        sessions: Array.from({ length: 3 }, (_, i) => ({
          id: `c-${i}`,
          project: "pathos-panorama",
          model: "claude-opus-5-5",
          at: now - i * 1000,
          state: "working",
        })),
      },
      codexProbe: {
        failed: false,
        sessions: [{ id: "x-0", project: "pathos-panorama", model: "gpt-6-luna", at: now - 5000, state: "working" }],
      },
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  const trabalhoBlock = html.match(/<div class="tab-view" data-view="trabalho"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="sintonia"/)?.[1] ?? "";

  assert.match(agoraBlock, /data-overflow-toggle="agora-agents"[^>]*>ver todos \(5\)</);
  assert.match(agoraBlock, /data-overflow-list="agora-agents" hidden/);
  assert.match(agoraBlock, /id="changes-expand-btn"[^>]*>ver todos \(7\)</);

  assert.match(trabalhoBlock, /data-overflow-toggle="trabalho-stages"[^>]*>ver todas \(7\)</);
  assert.match(trabalhoBlock, /data-overflow-list="trabalho-stages" hidden/);
  assert.match(trabalhoBlock, /data-overflow-toggle="trabalho-changes"[^>]*>ver todos \(7\)</);
  assert.match(trabalhoBlock, /data-overflow-list="trabalho-changes" hidden/);
  assert.match(trabalhoBlock, /id="decisions-expand-btn"[^>]*>ver todas \(7\)</);
});

test("Falado e não feito agrupa por projeto com verbo em destaque, marca você/agente e recolhe outros projetos", { skip: skipA }, () => {
  const now = Date.parse("2026-12-08T00:55:00.000Z");
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      promiseOrigins: {
        "01a237b1": { at: "2026-12-02T16:58:21.454Z", cwd: "C:\\nQuake" },
      },
      promises: [
        { id: "norte-por-projeto", title: "Gravar cartão de Norte por projeto", by: "agent", project: "_user", at: "2026-12-07T09:20:00.000Z" },
        { id: "promise-9096da562b37", title: "Substituir rifle por rail", by: "user", project: "_user", detail: "capturado pelo headlight headlight-01a237b1-1", at: "2026-12-07T21:21:00.000Z" },
        { id: "firewall-publico", title: "Fechar regras do firewall (decisao do usuario)", by: "agent", project: "_user", at: "2026-12-07T09:21:00.000Z" },
      ],
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  const trabalhoBlock = html.match(/<div class="tab-view" data-view="trabalho"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="sintonia"/)?.[1] ?? "";
  // Public build: no owner-specific guesses. A promise goes to its explicit project, else to the
  // folder it came from (origin cwd), else to the current project when the text names it.
  assert.match(trabalhoBlock, /data-promises-group="nquake" data-current-project="false"/);
  assert.match(trabalhoBlock, /data-promises-group="_user" data-current-project="false"/);
  assert.doesNotMatch(trabalhoBlock, /data-promises-group="(mindblower|infra)"/);
  assert.match(trabalhoBlock, /<span class="verb">Gravar<\/span> cartão de Norte por projeto/);
  assert.match(trabalhoBlock, /<span class="verb">Substituir<\/span> rifle por rail/);
  assert.match(trabalhoBlock, /<span class="actor-tag">agente<\/span>/);
  assert.match(trabalhoBlock, /<span class="actor-tag is-human">você<\/span>/);
  assert.match(trabalhoBlock, /<span class="actor-tag is-human">pede você<\/span>/);
  assert.doesNotMatch(html, /#C84B1C|#E58A54/i, "tags de você não podem vazar terracota em dark cockpit");
});

test("Agora segue 3 degraus: Precisa de você agora (com cota > 80%), Andando agora (< 2 h) e Mudou / Falado", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          { id: "etapa-viva", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-1", state: "open", title: "Etapa viva" }] },
        ],
      },
      decisions: { decisions: [] },
      showsById: {
        "etapa-viva": [
          { id: "etapa-viva", kind: "next", state: "open", scope: "panorama", title: "Etapa viva", revision: "rev-1", at: "2026-12-07T19:40:00.000Z", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r1", next: "fim" } },
        ],
      },
      claudeProbe: {
        failed: false,
        sessions: [{ id: "c1", project: "pathos-panorama", model: "claude-opus-5-5", at: now - 10000, state: "working" }],
      },
      codexProbe: {
        failed: false,
        sessions: [{ id: "x1", project: "outro", model: "gpt-6-luna", at: now - 3 * 60 * 60 * 1000, state: "idle" }],
      },
      promises: [{ id: "prom-1", title: "Gravar Norte", project: "pathos-panorama", at: "2026-12-07T18:00:00.000Z" }],
      quotas: {
        claude: { seven_day: { usedPercent: 98, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } },
      },
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.hasSignal, true);
  assert.equal(model.hotQuotaAlerts.length, 1);
  assert.equal(model.agents[2].isStaleIdle, true);

  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  const idxSignal = agoraBlock.indexOf("Precisa de você agora");
  const idxAgents = agoraBlock.indexOf("Andando agora");
  const idxChanges = agoraBlock.indexOf("Mudou e segue vivo");
  const idxPromises = agoraBlock.indexOf("Falado e não feito");
  assert.ok(idxSignal > -1 && idxAgents > idxSignal && idxChanges > idxAgents && idxPromises > idxChanges, "Agora deve seguir os 3 degraus na ordem");
  assert.match(agoraBlock, /COTA CRÍTICA/);
  assert.match(agoraBlock, /98%/);
  assert.doesNotMatch(agoraBlock, /gpt-6-luna/, "sessão idle > 2 h não deve poluir Andando agora");
});

test("Agora exibe contagem honesta N neste projeto · M no total com salto para Trabalho", { skip: skipA }, () => {
  const now = Date.parse("2026-12-08T00:55:00.000Z");
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      promises: [
        { id: "norte-por-projeto", title: "Gravar cartão de Norte por projeto", project: "pathos-panorama", at: "2026-12-07T18:00:00.000Z" },
        { id: "p-outro-1", title: "Substituir rifle por rail", project: "mindblower", at: "2026-12-02T16:58:00.000Z" },
        { id: "p-outro-2", title: "Fechar firewall", project: "infra", at: "2026-12-07T09:20:00.000Z" },
      ],
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.promises.currentProjectCount, 1);
  assert.equal(model.promises.total, 3);
  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  assert.match(agoraBlock, /data-go-tab="trabalho" data-go-target="trabalho-promises-section">1 neste projeto · 3 no total</);
  assert.match(agoraBlock, /<span class="verb">Gravar<\/span> cartão de Norte por projeto/);
  assert.doesNotMatch(agoraBlock, /Substituir/);
});

test("decisões approved ficam fora de O que mudou e vivem só em Regras ativas com 5 visíveis", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:55:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          { id: "dec-dup", scope: "project", revisions: [{ revision: "rev-d1", state: "approved" }] },
          { id: "etapa-1", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-e1", state: "open" }] },
        ],
      },
      decisions: {
        decisions: Array.from({ length: 8 }, (_, i) => ({
          id: i === 0 ? "dec-dup" : `regra-${i}`,
          project: "pathos-panorama",
          title: i === 0 ? "Decisão aprovada sem duplicar" : `Regra ativa ${i}`,
          state: "approved",
          at: `2026-12-07T19:0${i}:00.000Z`,
        })),
      },
      showsById: {
        "dec-dup": [{ id: "dec-dup", kind: "decision", state: "approved", scope: "project", title: "Decisão aprovada sem duplicar", revision: "rev-d1", at: "2026-12-07T19:50:00.000Z", evidence: { status: "unavailable" } }],
        "etapa-1": [{ id: "etapa-1", kind: "next", state: "open", scope: "panorama", title: "Etapa viva", revision: "rev-e1", at: "2026-12-07T19:45:00.000Z", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r1", next: "fim" } }],
      },
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.changes.some((c) => c.kind === "decision"), false);
  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  const trabalhoBlock = html.match(/<div class="tab-view" data-view="trabalho"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="sintonia"/)?.[1] ?? "";
  assert.doesNotMatch(agoraBlock, /Decisão aprovada sem duplicar|decisões gravadas/);
  assert.match(trabalhoBlock, /Regras ativas \(8\)/);
  const primaryDecs = trabalhoBlock.match(/id="trabalho-decisions-primary">([\s\S]*?)<\/ul>/)?.[1] ?? "";
  assert.equal((primaryDecs.match(/data-trabalho-decision="true"/g) ?? []).length, 5);
  assert.match(trabalhoBlock, /id="decisions-expand-btn"[^>]*>ver todas \(8\)</);
  const changesSectionTrabalho = trabalhoBlock.match(/O que mudou e o que ficou provado[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.doesNotMatch(changesSectionTrabalho, /Decisão aprovada sem duplicar/);
});

test("Trabalho exibe único details Histórico resolvido (N) no rodapé com itens recolhidos", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T22:00:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          { id: "etapa-aberta", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-1", state: "open" }] },
          { id: "etapa-fechada", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-2", state: "closed" }] },
          { id: "prova-antiga", scope: "pathos-panorama", environment: "local", revisions: [{ revision: "rev-3", state: "pass" }] },
        ],
      },
      decisions: { decisions: [] },
      showsById: {
        "etapa-aberta": [{ id: "etapa-aberta", kind: "next", state: "open", scope: "panorama", title: "Etapa viva", revision: "rev-1", at: "2026-12-07T20:00:00.000Z", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r1", next: "fim" } }],
        "etapa-fechada": [{ id: "etapa-fechada", kind: "next", state: "closed", scope: "panorama", title: "Etapa concluída", revision: "rev-2", at: "2026-12-07T15:00:00.000Z", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r0", next: "ok" } }],
        "prova-antiga": [{ id: "prova-antiga", kind: "test", state: "pass", scope: "pathos-panorama", title: "Piloto de 06/12", revision: "rev-3", at: "2026-12-06T06:00:00.000Z", evidence: { label: "log", status: "available" } }],
      },
      codexProbe: {
        failed: false,
        sessions: [{ id: "x-old", project: "outro", model: "gpt-6-luna", at: now - 4 * 60 * 60 * 1000, state: "idle" }],
      },
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  const trabalhoBlock = html.match(/<div class="tab-view" data-view="trabalho"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="sintonia"/)?.[1] ?? "";

  const changesSectionAgora = agoraBlock.match(/<section class="section" aria-label="Mudou e segue vivo">[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.doesNotMatch(changesSectionAgora, /Piloto de 06\/12|Etapa concluída/);
  assert.match(agoraBlock, /data-go-tab="trabalho" data-go-target="trabalho-resolved-history"[^>]*>histórico \(3\)</);

  const histMatches = trabalhoBlock.match(/id="trabalho-resolved-history"/g) ?? [];
  assert.equal(histMatches.length, 1);
  assert.match(trabalhoBlock, /Histórico resolvido \(3\)/);
  assert.match(trabalhoBlock, /Piloto de 06\/12/);
  assert.match(trabalhoBlock, /Etapa concluída/);
  assert.match(trabalhoBlock, /sessão idle &gt; 2 h/);
  // Não abre por padrão
  assert.doesNotMatch(trabalhoBlock, /<details[^>]*id="trabalho-resolved-history"[^>]*open/);
});

test("Dark cockpit: sem decisão, falha ou cota > 80% o degrau 1 some e não há terracota; com cota > 80% entra no degrau 1", { skip: skipA }, () => {
  const calm = makeFixtureModel({ pendingDecision: false, failure: false, claudePercent: 80 });
  assert.equal(calm.hasSignal, false);
  const calmHtml = renderPanelHtml(calm);
  assert.doesNotMatch(calmHtml, /id="signal-section"|#C84B1C|#E58A54|#9A3812|#FDF3EE|#2D1F17/i);

  const hot = makeFixtureModel({ pendingDecision: false, failure: false, claudePercent: 81 });
  assert.equal(hot.hasSignal, true);
  const hotHtml = renderPanelHtml(hot);
  assert.match(hotHtml, /Precisa de você agora/);
  assert.match(hotHtml, /COTA CRÍTICA/);
  assert.match(hotHtml, /81%/);
  assert.match(hotHtml, /#C84B1C/i);
});

test("Sintonia recolhe regras além das 5 primeiras do cartão em details", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const lines = Array.from({ length: 8 }, (_, i) => `- Regra de sintonia ${i + 1}`).join("\n");
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      userSintoniaText: `## Sintonia (2026-12-07)\n${lines}\n`,
    },
    { now, ...quotaHelpers }
  );
  const html = renderPanelHtml(model);
  const sintBlock = html.match(/<div class="tab-view" data-view="sintonia"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="ethos"/)?.[1] ?? "";
  assert.match(sintBlock, /Regra de sintonia 1/);
  assert.match(sintBlock, /Regra de sintonia 5/);
  assert.match(sintBlock, /data-details-key="sintonia-more-user"/);
  assert.match(sintBlock, /Mais regras do cartão \(3\)/);
  assert.match(sintBlock, /Regra de sintonia 8/);
});

test("Consumo e movimentos calmos preservados (3 sessões visíveis e apenas animações permitidas)", { skip: skipA || skipGastos }, () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      gastosProbe: {
        status: "ok",
        source: "pathos-usage-report-v1",
        footerLabel: "pathos usage",
        fetchedAt: now,
        report: {
          schema: "pathos-usage-report-v1",
          daily: [],
          periods: {
            today: {
              label: "hoje",
              totalCost: 12.34,
              totalTokens: 1000,
              sessions: Array.from({ length: 5 }, (_, i) => ({
                sessionId: `s-${i}`,
                client: "claude",
                title: `Sessão ${i}`,
                totalCost: 5 - i,
                totalTokens: 200,
                lastActivity: new Date(now - i * 60000).toISOString(),
              })),
            },
            "7d": { label: "7 dias", totalCost: 50, totalTokens: 5000, sessions: [] },
            month: { label: "no mês", totalCost: 100, totalTokens: 10000, sessions: [] },
          },
        },
        headlight: { available: true, configured: true, remainingUSD: 39.17, spentSinceUSD: 0.83, calls: 10 },
      },
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  const consumoBlock = html.match(/<div class="tab-view" data-view="consumo"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<footer/)?.[1] ?? "";
  assert.match(consumoBlock, /id="gastos-root"/);
  assert.match(consumoBlock, /id="gastos-context-card"/);
  assert.match(consumoBlock, /id="gastos-cerebras-card"/);
  assert.match(consumoBlock, /id="gastos-quotas-box"/);
  assert.match(consumoBlock, /data-gastos-more="today"[^>]*>ver todas \(5\)</);
  const extraCount = (consumoBlock.match(/data-gastos-extra="true" hidden/g) ?? []).length;
  assert.equal(extraCount, 2, "Consumo deve manter 3 sessões visíveis e 2 ocultas no bloco Hoje");

  const keyframes = [...html.matchAll(/@keyframes\s+([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
  assert.deepEqual(keyframes.sort(), ["focusHighlight", "poise", "ringSeal", "stop2go", "vernier"]);
  assert.match(html, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(html, /html\.is-panel-hidden\s*\*/);
});

test("rodapé exibe cadência real de agentes 2 s e painel 15 s no HTML e no refresh ao vivo", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T13:00:00.000Z"); // 10:00 BRT
  const model = buildModel(
    { status: { project: "pathos-panorama", records: [] }, decisions: { decisions: [] } },
    { now, ...quotaHelpers }
  );
  const html = renderPanelHtml(model);
  assert.match(html, /id="live-clock-label">agentes 2 s · painel 15 s · 10:00</);
  assert.match(html, /t\("agora\.footer\.live", \{ a: 2, p: 15, clock: String\(data\.clockLabel \|\| ""\) \}\)/);
});
