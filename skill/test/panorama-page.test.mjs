import test from "node:test";
import assert from "node:assert/strict";
import { buildModel } from "../bin/panorama-model.mjs";
import { renderPanelHtml, renderTrilhoHtml } from "../bin/panorama-page.mjs";
import { buildDataPayload, createPanoramaServer } from "../bin/panorama.mjs";

const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "ter 13:00",
};

test("panel and trilho show up to 3 Codex sessions without duplicating client in agents", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const sessions = Array.from({ length: 4 }, (_, i) => ({
    id: `anon-${i}`, project: `Projeto Codex ${i}`, model: "gpt-6.2-sol", at: now - i * 1000, state: "working",
  }));
  const model = buildModel({ codexProbe: { sessions } }, { now, ...quotaHelpers });
  const payload = buildDataPayload(model);
  const trilho = renderTrilhoHtml(model, { staticMode: true });
  assert.equal(payload.agents.filter((a) => a.client === "codex").length, 1);
  assert.equal(payload.codexSessionRows.length, 3);
  for (const fragment of [payload.agoraHtml, payload.railHtml, trilho]) {
    for (const i of [0, 1, 2]) assert.match(fragment, new RegExp(`Projeto Codex ${i}`));
    assert.doesNotMatch(fragment, /Projeto Codex 3/);
  }
  assert.match(payload.railHtml, /Codex · gpt-6\.2-sol/);
  assert.match(payload.railHtml, /trabalhando há [0-2] s/);
  assert.match(payload.railHtml, /sessões locais do Codex · 16:45/);
});

test("data.json contract exposes stable sessionKeys, sessionStates, and failed-probe unknown states", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const s1Working = { id: "claude-a", project: "PANORAMA", model: "claude-opus-4-6", at: now - 10000, state: "working" };
  const s2Working = { id: "claude-b", project: "SDK", model: "claude-sonnet-4-6", at: now - 1000, state: "working" };
  const s1Finished = { id: "claude-a", project: "PANORAMA", model: "claude-opus-4-6", at: now - 180000, state: "idle" };

  const twoActive = buildDataPayload(
    buildModel({ claudeProbe: { failed: false, sessions: [s1Working, s2Working] } }, { now, ...quotaHelpers })
  );
  assert.deepEqual(
    twoActive.claudeSessionRows.map((r) => r.sessionKey),
    ["claude:claude-a", "claude:claude-b"]
  );
  assert.equal(twoActive.sessionStates["claude:claude-a"], "working");
  assert.equal(twoActive.sessionStates["claude:claude-b"], "working");

  const oneFinished = buildDataPayload(
    buildModel({ claudeProbe: { failed: false, sessions: [s2Working, s1Finished] } }, { now, ...quotaHelpers })
  );
  assert.deepEqual(oneFinished.claudeSessionRows.map((r) => r.sessionKey), ["claude:claude-b"]);
  assert.equal(oneFinished.sessionStates["claude:claude-a"], "idle");
  assert.equal(oneFinished.sessionStates["claude:claude-b"], "working");

  const probeFailed = buildDataPayload(
    buildModel(
      {
        claudeProbe: { failed: true, sessions: [] },
        agyProbe: {
          status: { daemonUp: true },
          ledger: [{ ts: "2026-12-07T19:44:00Z", conversationId: "f6497529-063b-4344-a552-d192483700c9", ran_model: "gemini-4-hydrogen", title: "Sem show", status: "active" }],
          show: null,
          showError: "timeout",
        },
      },
      { now, ...quotaHelpers }
    )
  );
  assert.equal(probeFailed.agents.find((a) => a.client === "claude").state, "unknown");
  assert.equal(probeFailed.agents.find((a) => a.client === "antigravity").state, "unknown");
  assert.equal(probeFailed.sessionStates["antigravity:f6497529-063b-4344-a552-d192483700c9"], "unknown");
});

// hotQuota: a quota above the alert threshold is a signal on its own (terracotta), like a decision or failure.
function makeFixtureModel({ pendingDecision = false, failure = false, hotQuota = false } = {}) {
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
        claude: { seven_day: { usedPercent: hotQuota ? 94 : 62, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } },
      },
    },
    { now, ...quotaHelpers }
  );
}

test("generated HTML without pending decision or failure contains no terracotta", () => {
  const model = makeFixtureModel({ pendingDecision: false, failure: false });
  assert.equal(model.hasSignal, false);

  const panelHtml = renderPanelHtml(model);
  const trilhoHtml = renderTrilhoHtml(model);

  assert.doesNotMatch(panelHtml, /#C84B1C|#E58A54/i, "panel must not contain terracotta without signal");
  assert.doesNotMatch(trilhoHtml, /#C84B1C|#E58A54/i, "trilho must not contain terracotta without signal");
  // The client dictionary ships every label inside <script>; only the visible markup must stay clean.
  assert.doesNotMatch(panelHtml.replace(/<script[\s\S]*?<\/script>/g, ""), /DECISÃO SUA|FALHA ATIVA/);
  assert.match(panelHtml, /Norte do projeto: não definido/);
  assert.match(panelHtml, /sem leitura/);
  assert.doesNotMatch(panelHtml, /calibratedRatio|certo · errado/);
});

test("generated HTML with pending decision or failure uses terracotta only for signal", () => {
  const modelDecision = makeFixtureModel({ pendingDecision: true });
  const htmlDecision = renderPanelHtml(modelDecision);
  assert.match(htmlDecision, /#C84B1C/i);
  assert.match(htmlDecision, /#E58A54/i);
  assert.match(htmlDecision, /DECISÃO SUA/);
  assert.match(htmlDecision, /Confirmar borda do trilho/);

  const modelFail = makeFixtureModel({ failure: true });
  const htmlFail = renderPanelHtml(modelFail);
  assert.match(htmlFail, /#C84B1C/i);
  assert.match(htmlFail, /FALHA ATIVA/);
});

test("HTTP server responds to /, /trilho, and /data.json from fixtures", async (t) => {
  const model = makeFixtureModel({ pendingDecision: false, failure: false });
  const boundServer = createPanoramaServer({
    port: 0,
    loadModel: async () => model,
  });
  await new Promise((resolve) => boundServer.listen(0, "127.0.0.1", resolve));
  const { port } = boundServer.address();
  t.after(() => boundServer.close());

  const [rRoot, rTrilho, rData] = await Promise.all([
    fetch(`http://127.0.0.1:${port}/`),
    fetch(`http://127.0.0.1:${port}/trilho`),
    fetch(`http://127.0.0.1:${port}/data.json`),
  ]);

  assert.equal(rRoot.status, 200);
  assert.equal(rTrilho.status, 200);
  assert.equal(rData.status, 200);

  const rootText = await rRoot.text();
  const trilhoText = await rTrilho.text();
  const dataJson = await rData.json();

  assert.doesNotMatch(rootText, /#C84B1C|#E58A54/i);
  assert.doesNotMatch(trilhoText, /#C84B1C|#E58A54/i);
  assert.equal(dataJson.schema, "pathos-panorama-v1");
  assert.equal(dataJson.signalPalette, undefined);
  assert.equal(buildDataPayload(makeFixtureModel({ pendingDecision: true })).signalPalette.day.signal, "#C84B1C");
});

test("trilho omits promise counter while panel keeps total", () => {
  const modelClean = makeFixtureModel({ pendingDecision: false, failure: false });
  const panelClean = renderPanelHtml(modelClean);
  const trilhoClean = renderTrilhoHtml(modelClean);

  assert.doesNotMatch(panelClean, /rail-promise-count/);
  assert.doesNotMatch(trilhoClean, /rail-promise-count/);
  assert.match(panelClean, /Falado e não feito/);
  assert.match(panelClean, />2 abertos</);
  const railClean = trilhoClean.match(/<aside class="rail"[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.ok(railClean.length > 0);
  assert.doesNotMatch(railClean, /rail-promise-count/);
  assert.doesNotMatch(railClean, /signal-rail-badge/);

  const modelWithDecision = makeFixtureModel({ pendingDecision: true });
  const trilhoWithDecision = renderTrilhoHtml(modelWithDecision);
  const railWithDecision = trilhoWithDecision.match(/<aside class="rail"[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.doesNotMatch(trilhoWithDecision, /rail-promise-count/);
  assert.match(railWithDecision, /class="signal-rail-badge stop2go"[^>]*>1</);
});

test("HTML renders Antigravity idle, working (vernier), and unknown states", () => {
  const now = Date.parse("2026-12-07T19:50:00.000Z");
  const renderWithAgyProbe = (agyProbe) =>
    renderPanelHtml(
      buildModel(
        {
          status: { project: "pathos-panorama", records: [] },
          decisions: { decisions: [] },
          agyProbe,
        },
        { now, ...quotaHelpers }
      )
    );

  const idleHtml = renderWithAgyProbe({
    status: { daemonUp: true },
    ledger: [{ ts: "2026-12-07T19:38:51Z", conversationId: "f6497529-063b-4344-a552-d192483700c9", ran_model: "gemini-4-hydrogen", title: "PANORAMA painel vivo", status: "active" }],
    show: { steps: [{ idx: 120, step_type: 15, status: 3 }], finishedAt: "2026-12-07T19:46:06Z" },
  });
  assert.match(idleHtml, /agent-token is-idle" title="Antigravity · gemini-4-hydrogen · ocioso"/);
  assert.match(idleHtml, /terminou 16:46/);

  const workingHtml = renderWithAgyProbe({
    status: { daemonUp: true },
    ledger: [{ ts: "2026-12-07T19:48:47Z", conversationId: "c361caa3-99db-45ac-8223-33a57461a331", ran_model: "gemini-4-hydrogen", title: "Em andamento", status: "active" }],
    show: { steps: [{ idx: 32, step_type: 132, status: 2 }] },
  });
  assert.match(workingHtml, /agent-token is-working vernier" title="Antigravity · gemini-4-hydrogen · trabalhando"/);

  const unknownHtml = renderWithAgyProbe({
    status: { daemonUp: true },
    ledger: [{ ts: "2026-12-07T19:38:51Z", conversationId: "f6497529-063b-4344-a552-d192483700c9", ran_model: "gemini-4-hydrogen", title: "Sem show", status: "active" }],
    show: null,
    showError: "timeout",
  });
  assert.match(unknownHtml, /agent-token is-unknown" title="Antigravity · gemini-4-hydrogen · estado desconhecido"/);
  assert.match(unknownHtml, /estado desconhecido/);
});

test("HTML displays live Gemini quota without duplicating clock", () => {
  const now = Date.parse("2026-12-07T19:54:00.000Z");
  const htmlLive = renderPanelHtml(
    buildModel(
      {
        status: { project: "pathos-panorama", records: [] },
        decisions: { decisions: [] },
        agyQuota: {
          observedAtMs: now,
          error: null,
          raw: {
            response: {
              groups: [
                {
                  displayName: "Gemini Models",
                  buckets: [
                    { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5, resetTime: "2026-12-12T21:57:42Z" },
                    { bucketId: "gemini-5h", window: "5h", remainingFraction: 1, resetTime: "2026-12-08T00:43:53Z" },
                  ],
                },
              ],
            },
          },
        },
      },
      {
        now,
        quotaEntries: (q) => Object.entries(q ?? {}),
        windowLabel: (e) => (e?.windowMinutes === 300 ? "5h" : "sem"),
        resetLabel: () => "sáb 18:57",
      }
    )
  );
  assert.match(htmlLive, /Gemini \(Antigravity\) · semana usada/);
  assert.match(htmlLive, />50%</);
  assert.match(htmlLive, /renova sáb 18:57 · agy quota · 16:54</);
  assert.doesNotMatch(htmlLive, /16:54 · 16:54/);
});

test("O que mudou displays Portuguese labels with raw identifier only in title attribute", () => {
  const now = Date.parse("2026-12-07T19:55:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          { id: "dec-ok", scope: "project", revisions: [{ revision: "rev-d1", state: "approved" }] },
          { id: "etapa-open", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-o1", state: "open" }] },
          { id: "prova-pass", scope: "panorama", environment: "local", revisions: [{ revision: "rev-p1", state: "pass" }] },
          { id: "ref-unv", scope: "project", revisions: [{ revision: "rev-r1", state: "unverified" }] },
        ],
      },
      decisions: { decisions: [] },
      showsById: {
        "dec-ok": [{ id: "dec-ok", kind: "decision", state: "approved", scope: "project", origin: "claude", title: "Decisão X", detail: "", build: "", environment: "", evidence: { label: "", status: "unavailable" }, revision: "rev-d1", at: "2026-12-07T19:50:00Z" }],
        "etapa-open": [{ id: "etapa-open", kind: "next", state: "open", scope: "panorama", origin: "claude", title: "Etapa Y", detail: "", build: "", environment: "", evidence: { label: "", status: "unavailable" }, checkpoint: { version: 1, run: "r1", next: "x" }, revision: "rev-o1", at: "2026-12-07T19:51:00Z" }],
        "prova-pass": [{ id: "prova-pass", kind: "test", state: "pass", scope: "panorama", origin: "codex", title: "Prova Z", detail: "", build: "b1", environment: "local", evidence: { label: "log", status: "available" }, revision: "rev-p1", at: "2026-12-07T19:52:00Z" }],
        "ref-unv": [{ id: "ref-unv", kind: "reference", state: "unverified", scope: "project", origin: "claude", title: "Ref W", detail: "", build: "", environment: "", evidence: { label: "", status: "unavailable" }, revision: "rev-r1", at: "2026-12-07T19:49:00Z" }],
      },
    },
    { now, ...quotaHelpers }
  );

  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  assert.ok(agoraBlock.length > 0);

  // Approved decisions live in Regras ativas, not in O que mudou (private panel, 07/12).
  assert.doesNotMatch(agoraBlock, /<span title="approved">aprovada<\/span>/);
  assert.match(agoraBlock, /<span title="open">aberta sem prova<\/span>/);
  assert.match(agoraBlock, /<span title="pass">provada<\/span>/);
  assert.match(agoraBlock, /<span title="unverified">não verificada<\/span>/);

  const strippedTitles = agoraBlock.replace(/title="[^"]*"/g, "");
  assert.doesNotMatch(strippedTitles, /·\s*(approved|open|pass|unverified)\s*·/);
});

test("hover tooltip exists for every rail cell with role=tooltip and aria-describedby", () => {
  const modelClean = makeFixtureModel({ pendingDecision: false, failure: false });
  const railCleanHtml = renderTrilhoHtml(modelClean);

  assert.match(railCleanHtml, /aria-describedby="rail-tip-mandala"/);
  assert.match(railCleanHtml, /id="rail-tip-mandala"[^>]*role="tooltip"|role="tooltip"[^>]*id="rail-tip-mandala"/);
  for (let i = 0; i < modelClean.agents.length; i += 1) {
    assert.match(railCleanHtml, new RegExp(`aria-describedby="rail-tip-agent-${i}"`));
    assert.match(railCleanHtml, new RegExp(`id="rail-tip-agent-${i}"`));
  }
  const tooltipMatches = railCleanHtml.match(/role="tooltip"/g) ?? [];
  assert.equal(tooltipMatches.length, 1 + modelClean.agents.length);
  assert.doesNotMatch(railCleanHtml, /#C84B1C|#E58A54/i);
  assert.match(railCleanHtml, /rail-plumb/);
  assert.match(railCleanHtml, /etapa:/);
  assert.match(railCleanHtml, /última prova:/);

  const modelSig = makeFixtureModel({ pendingDecision: true, failure: false });
  const railSigHtml = renderPanelHtml(modelSig);
  assert.match(railSigHtml, /aria-describedby="rail-tip-signal"/);
  assert.match(railSigHtml, /id="rail-tip-signal"/);
  assert.match(railSigHtml, /DECISÃO SUA · 1/);
});

test("Agora hides signal and quota when clean and places mandala in Trabalho", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          {
            id: "etapa-atual",
            scope: "panorama",
            checkpoint: true,
            revisions: [{ revision: "rev-1", state: "open", title: "Etapa em curso" }],
          },
        ],
      },
      decisions: { decisions: [] },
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
      quotas: {
        claude: { seven_day: { usedPercent: 42, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } },
      },
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.hasSignal, false);
  assert.equal(model.quotaAlerts.length, 0);

  const html = renderPanelHtml(model);
  const agoraBlock = html.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  const trabalhoBlock = html.match(/<div class="tab-view" data-view="trabalho"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="sintonia"/)?.[1] ?? "";

  assert.doesNotMatch(html, /#C84B1C|#E58A54/i);
  assert.doesNotMatch(agoraBlock, /DECISÃO SUA|FALHA ATIVA|id="signal-section"/);
  assert.doesNotMatch(agoraBlock, /Contexto e cota/);
  assert.doesNotMatch(agoraBlock, /id="mandala-card"/);
  assert.match(trabalhoBlock, /id="mandala-card"/);
});

test("Agora displays Contexto e cota when quota > 80% or reading > 1h old", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const modelStale = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      quotas: {
        claude: { seven_day: { usedPercent: 35, windowMinutes: 10080, observedAt: Math.floor((now - 90 * 60 * 1000) / 1000) } },
      },
    },
    { now, ...quotaHelpers }
  );
  assert.equal(modelStale.quotaAlerts.length, 1);
  assert.equal(modelStale.quotaAlerts[0].reason, "stale");

  const htmlStale = renderPanelHtml(modelStale);
  const agoraBlock = htmlStale.match(/<div class="tab-view is-active" data-view="agora"[^>]*>([\s\S]*?)<\/div>\s*<div class="tab-view" data-view="trabalho"/)?.[1] ?? "";
  assert.match(agoraBlock, /Contexto e cota/);
  assert.match(agoraBlock, /sem leitura há &gt; 1 h/);
});

test("O que mudou in Agora shows at most 3 items, groups by mission, and collapses today decisions", () => {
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

  assert.equal(primaryCount, 3, "Agora must show at most 3 primary work items");
  assert.match(agoraBlock, /missão infra/);
  assert.match(agoraBlock, /missão panorama/);
  assert.match(agoraBlock, /ver todos \(6\)/);
  assert.doesNotMatch(agoraBlock, /decisões gravadas hoje/);
  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  const visibleAgoraText = agoraBlock.replace(/title="[^"]*"/g, "");
  assert.doesNotMatch(visibleAgoraText, /rev-[1-6]|fonte:/);
  assert.doesNotMatch(visibleAgoraText, /rev-d-[1-3]/);
});

test("Ethos tab renders real ficha items without terracotta or prohibited ratio strings and exposes ethosHtml", () => {
  const now = Date.parse("2026-12-07T20:05:00.000Z");
  const modelEmpty = buildModel({ status: { project: "demo", records: [] }, fichas: [] }, { now, ...quotaHelpers });
  const htmlEmpty = renderPanelHtml(modelEmpty);
  assert.match(htmlEmpty, /pathos memory ficha add --project/);
  assert.doesNotMatch(htmlEmpty, /#C84B1C|#E58A54/i);

  const modelWithFichas = buildModel(
    {
      status: { project: "pathos-sintonia", records: [] },
      fichas: [
        {
          id: "ficha-111122223333",
          project: "pathos-sintonia",
          mission: "m2",
          stage: "fechamento",
          title: "Sessão Delegador (Claude Opus 5.5)",
          origin: "claude",
          at: "2026-12-07T20:00:00.000Z",
          lines: [
            { text: "Certo: rodou servidor real antes de entregar", verdict: "right" },
            { text: "Errado: deixou texto estático passar sem aviso", verdict: "wrong" },
          ],
        },
      ],
    },
    { now, ...quotaHelpers }
  );
  assert.equal(modelWithFichas.hasSignal, false);
  const htmlWithFichas = renderPanelHtml(modelWithFichas);
  const payload = buildDataPayload(modelWithFichas);

  assert.doesNotMatch(htmlWithFichas, /#C84B1C|#E58A54/i);
  assert.doesNotMatch(htmlWithFichas, /calibratedRatio|certo · errado/);
  assert.match(htmlWithFichas, /Sessão Delegador \(Claude Opus 5\.5\)/);
  // Verdict labels come from the dictionary (ethos.right / ethos.wrong) when panorama-i18n.mjs is present.
  assert.match(htmlWithFichas, /acertou|ethos\.right/);
  assert.match(htmlWithFichas, /errou|ethos\.wrong/);
  assert.match(htmlWithFichas, /pathos-sintonia · m2 · fechamento · claude/);
  assert.equal(typeof payload.ethosHtml, "string");
  assert.match(payload.ethosHtml, /Sessão Delegador \(Claude Opus 5\.5\)/);
});
