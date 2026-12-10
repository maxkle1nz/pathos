import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { buildModel } from "../bin/panorama-model.mjs";

const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "ter 13:00",
};


// Ported from the private panel. Needs modules from mission A; skipped until they land.
const missingA = ["panorama-i18n.mjs"].filter((name) => !existsSync(new URL(`../bin/${name}`, import.meta.url)));
const skipA = missingA.length ? `aguarda ${missingA.join(", ")} (integração A)` : false;
test("buildModel escolhe a etapa aberta mais recente como etapa ativa da missão", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T20:10:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          {
            id: "etapa-antiga-aberta",
            scope: "panorama",
            checkpoint: true,
            revisions: [{ revision: "rev-1", state: "open", title: "Etapa antiga" }],
          },
          {
            id: "etapa-meio-fechada",
            scope: "panorama",
            checkpoint: true,
            revisions: [{ revision: "rev-2", state: "closed", title: "Etapa fechada" }],
          },
          {
            id: "etapa-recente-aberta",
            scope: "panorama",
            checkpoint: true,
            revisions: [{ revision: "rev-3", state: "open", title: "Etapa recente" }],
          },
        ],
      },
      decisions: { decisions: [] },
      showsById: {
        "etapa-antiga-aberta": [
          {
            id: "etapa-antiga-aberta",
            kind: "next",
            state: "open",
            scope: "panorama",
            origin: "claude",
            title: "Etapa antiga",
            detail: "",
            build: "",
            environment: "",
            evidence: { label: "", status: "unavailable" },
            checkpoint: { version: 1, run: "r1", next: "a" },
            revision: "rev-1",
            at: "2026-12-07T10:00:00.000Z",
          },
        ],
        "etapa-meio-fechada": [
          {
            id: "etapa-meio-fechada",
            kind: "next",
            state: "closed",
            scope: "panorama",
            origin: "claude",
            title: "Etapa fechada",
            detail: "",
            build: "",
            environment: "",
            evidence: { label: "", status: "unavailable" },
            checkpoint: { version: 1, run: "r2", next: "b" },
            revision: "rev-2",
            at: "2026-12-07T15:00:00.000Z",
          },
        ],
        "etapa-recente-aberta": [
          {
            id: "etapa-recente-aberta",
            kind: "next",
            state: "open",
            scope: "panorama",
            origin: "claude",
            title: "Etapa recente",
            detail: "",
            build: "",
            environment: "",
            evidence: { label: "", status: "unavailable" },
            checkpoint: { version: 1, run: "r3", next: "c" },
            revision: "rev-3",
            at: "2026-12-07T19:00:00.000Z",
          },
        ],
      },
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.mission.activeStageId, "etapa-recente-aberta");
  assert.equal(model.mission.activeStageTitle, "Etapa recente");
});

test("buildModel calcula idade real da origem (02/12 · 5 d) e ordena pede você primeiro depois mais antigo", { skip: skipA }, () => {
  const now = Date.parse("2026-12-08T00:55:00.000Z"); // 21:55 BRT de 07/12
  const model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      promiseOrigins: {
        "01a237b1": { at: "2026-12-02T16:58:21.454Z", cwd: "C:\\nQuake" },
        "01a2449d": { at: "2026-12-05T05:11:50.000Z", cwd: "C:\\nQuake" },
      },
      promises: [
        {
          id: "agent-antiga",
          title: "Conferir headlight",
          by: "agent",
          at: "2026-12-07T09:20:00.000Z",
          detail: "capturado pelo headlight headlight-01a2449d-1",
        },
        {
          id: "user-nova",
          title: "Enviar pack v2 ao Tiba",
          by: "user",
          at: "2026-12-07T09:25:00.000Z",
        },
        {
          id: "user-antiga",
          title: "Substituir rifle por rail",
          by: "user",
          at: "2026-12-07T21:21:41.944Z",
          detail: "capturado pelo headlight headlight-01a237b1-1",
        },
        {
          id: "pede-voce-titulo",
          title: "Fechar firewall (decisao do usuario)",
          by: "agent",
          at: "2026-12-07T09:21:00.000Z",
        },
      ],
    },
    { now, ...quotaHelpers }
  );

  assert.deepEqual(
    model.promises.items.map((p) => p.id),
    ["user-antiga", "pede-voce-titulo", "user-nova", "agent-antiga"]
  );
  assert.equal(model.promises.items[0].originLabel, "02/12 · 5 d");
  assert.equal(model.promises.items[0].ageDays, 5);
  assert.equal(model.promises.items[3].originLabel, "05/12 · 2 d");
  assert.equal(model.promises.items[1].asksHuman, true);
});

test("buildModel move provas > 24 h, etapas fechadas, decisões substituídas e sessões idle > 2 h para resolvedHistory", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T22:00:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-panorama",
        records: [
          { id: "etapa-aberta", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-1", state: "open" }] },
          { id: "etapa-fechada", scope: "panorama", checkpoint: true, revisions: [{ revision: "rev-2", state: "closed" }] },
          { id: "prova-antiga", scope: "pathos-panorama", environment: "local", revisions: [{ revision: "rev-3", state: "pass" }] },
          { id: "prova-nova", scope: "pathos-panorama", environment: "local", revisions: [{ revision: "rev-4", state: "pass" }] },
        ],
      },
      decisions: {
        decisions: [
          { id: "dec-old", project: "pathos-panorama", title: "Antiga substituída", state: "superseded", at: "2026-12-06T12:00:00.000Z" },
        ],
      },
      showsById: {
        "etapa-aberta": [{ id: "etapa-aberta", kind: "next", state: "open", scope: "panorama", title: "Etapa aberta", revision: "rev-1", at: "2026-12-07T20:00:00.000Z", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r1", next: "fim" } }],
        "etapa-fechada": [{ id: "etapa-fechada", kind: "next", state: "closed", scope: "panorama", title: "Etapa fechada", revision: "rev-2", at: "2026-12-07T15:00:00.000Z", evidence: { status: "unavailable" }, checkpoint: { version: 1, run: "r0", next: "ok" } }],
        "prova-antiga": [{ id: "prova-antiga", kind: "test", state: "pass", scope: "pathos-panorama", title: "Prova > 24h", revision: "rev-3", at: "2026-12-06T06:00:00.000Z", evidence: { label: "log", status: "available" } }],
        "prova-nova": [{ id: "prova-nova", kind: "test", state: "pass", scope: "pathos-panorama", title: "Prova recente", revision: "rev-4", at: "2026-12-07T21:00:00.000Z", evidence: { label: "log", status: "available" } }],
      },
      codexProbe: {
        failed: false,
        sessions: [{ id: "x-idle", project: "outro", model: "gpt-6-luna", at: now - 3 * 60 * 60 * 1000, state: "idle" }],
      },
    },
    { now, ...quotaHelpers }
  );

  assert.deepEqual(model.changes.map((c) => c.id), ["prova-nova", "etapa-aberta"]);
  assert.equal(model.changes[0].seenRetract, true);
  assert.equal(model.changes[1].seenRetract, false);

  const histIds = model.resolvedHistory.map((h) => h.id);
  assert.ok(histIds.includes("etapa-fechada"));
  assert.ok(histIds.includes("prova-antiga"));
  assert.ok(histIds.includes("dec-old"));
  assert.ok(histIds.includes("session-codex:x-idle"));
  // Mandala continua enxergando etapa fechada no scope
  assert.equal(model.mission.stages.some((s) => s.id === "etapa-fechada" && s.closed), true);
});

test("buildModel: etapa com stageClosed e prova válida sai provada; mesmo id em duas missões não some", { skip: skipA }, () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const show = (id, scope, extra) => ({
    id, scope, origin: "claude", title: `${id} ${scope}`, detail: "", build: "b1", environment: "local",
    evidence: { label: "", status: "unavailable" }, at: "2026-12-07T19:40:00.000Z", ...extra,
  });
  const model = buildModel(
    {
      status: {
        project: "demo-proj",
        records: [
          { id: "etapa", scope: "m1", checkpoint: true, conflict: false, stageClosed: true,
            revisions: [{ revision: "rev-m1", state: "open" }] },
          { id: "etapa", scope: "m2", checkpoint: true, conflict: false,
            revisions: [{ revision: "rev-m2", state: "open" }] },
          { id: "prova", scope: "m1", conflict: false, revisions: [{ revision: "rev-proof", state: "pass" }] },
        ],
      },
      decisions: { decisions: [] },
      showsById: {
        etapa: [
          show("etapa", "m1", { kind: "next", state: "open", revision: "rev-m1",
            checkpoint: { version: 1, run: "r", next: "", proof: "rev-proof" } }),
          show("etapa", "m2", { kind: "next", state: "open", revision: "rev-m2",
            checkpoint: { version: 1, run: "r", next: "" } }),
        ],
        prova: [show("prova", "m1", { kind: "test", state: "pass", revision: "rev-proof",
          evidence: { label: "log", status: "available" }, at: "2026-12-07T19:30:00.000Z" })],
      },
      rotateStatus: { bindings: [], pending: [] },
      usageReport: [], promises: [], userSintoniaText: "", projectSintoniaText: "", headlightError: "",
      quotas: {}, agyProbe: { status: null, ledger: null, error: "" },
    },
    { now, ...quotaHelpers }
  );
  const etapas = model.changes.filter((c) => c.id === "etapa");
  assert.deepEqual(etapas.map((c) => c.scope).sort(), ["m1", "m2"]);
  assert.equal(etapas.find((c) => c.scope === "m1").proofStatus, "pass");
  assert.equal(etapas.find((c) => c.scope === "m2").proofStatus, "open");
});
