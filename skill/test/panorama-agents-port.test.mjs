import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readLiveAgents, buildModel } from "../bin/panorama-model.mjs";
import { createPanoramaServer, overlayLatestAgents } from "../bin/panorama.mjs";

function makeTempAgyEnv(convId, { stepStatus = 2, stepType = 132, transcriptAt = null, daemonPid = process.pid, ranModel = "gemini-4-hydrogen", title = "Teste AGY" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pathos-agy-test-"));
  const ledgerPath = join(root, "ledger.jsonl");
  const agyHome = join(root, "antigravity");
  const convDir = join(agyHome, "conversations");
  const daemonDir = join(agyHome, "daemon");
  const logsDir = join(agyHome, "brain", convId, ".system_generated", "logs");

  mkdirSync(convDir, { recursive: true });
  mkdirSync(daemonDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });

  if (daemonPid !== null) {
    writeFileSync(
      join(daemonDir, "hub_55555.json"),
      JSON.stringify({ pid: daemonPid, lsVersion: "2.38.0", csrfToken: "tok" }),
      "utf8"
    );
  }

  writeFileSync(
    ledgerPath,
    [
      JSON.stringify({
        ts: "2026-12-07T22:50:00Z",
        event: "dispatched",
        conversationId: convId,
        requested_model: ranModel,
        ran_model: null,
        title,
      }),
      JSON.stringify({
        ts: "2026-12-07T22:50:02Z",
        event: "verified",
        conversationId: convId,
        ran_model: ranModel,
      }),
    ].join("\n") + "\n",
    "utf8"
  );

  const db = new DatabaseSync(join(convDir, `${convId}.db`));
  db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER);");
  db.prepare("INSERT INTO steps (idx, step_type, status) VALUES (?, ?, ?)").run(1, 15, 3);
  db.prepare("INSERT INTO steps (idx, step_type, status) VALUES (?, ?, ?)").run(2, stepType, stepStatus);
  db.close();

  if (transcriptAt) {
    const tp = join(logsDir, "transcript.jsonl");
    writeFileSync(
      tp,
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", created_at: transcriptAt }) + "\n",
      "utf8"
    );
    const pastSec = Math.floor(Date.parse(transcriptAt) / 1000);
    if (Number.isFinite(pastSec)) {
      utimesSync(tp, pastSec, pastSec);
    }
  }

  return { root, ledgerPath, agyHome };
}


// Ported from the private panel. Needs modules from mission A; skipped until they land.
const missingA = ["panorama-i18n.mjs", "panorama-agy.mjs"].filter((name) => !existsSync(new URL(`../bin/${name}`, import.meta.url)));
const agyModule = existsSync(new URL("../bin/panorama-agy.mjs", import.meta.url))
  ? await import("../bin/panorama-agy.mjs")
  : {};
const { readAgyFastState, foldAgyLedger } = agyModule;
const skipA = missingA.length ? `aguarda ${missingA.join(", ")} (integração A)` : false;
test("readAgyFastState lê ledger, hub_*.json, SQLite e transcript em < 1 s sem spawnar CLI", { skip: skipA }, () => {
  const convId = "90ab7d9b-f5c8-47c2-b641-d53e3cb895c3";
  const envDir = makeTempAgyEnv(convId, {
    stepStatus: 2,
    stepType: 132,
    transcriptAt: "2026-12-07T22:51:00Z",
    daemonPid: process.pid,
  });

  try {
    const t0 = performance.now();
    const fast = readAgyFastState({
      ledgerPath: envDir.ledgerPath,
      agyHome: envDir.agyHome,
    });
    const elapsedMs = performance.now() - t0;

    assert.ok(elapsedMs < 1000, `readAgyFastState demorou ${elapsedMs.toFixed(1)} ms`);
    assert.equal(fast.status?.daemonUp, true);
    assert.equal(fast.chosen?.conversationId, convId);
    assert.equal(fast.chosen?.ran_model, "gemini-4-hydrogen");
    assert.equal(fast.chosen?.title, "Teste AGY");
    assert.equal(fast.show?.steps?.length, 2);
    assert.equal(fast.show?.steps?.at(-1)?.status, 2);
    assert.equal(fast.transcriptMeta?.at, "2026-12-07T22:51:00Z");

    const model = buildModel(
      { status: { project: "demo", records: [] }, decisions: { decisions: [] }, agyProbe: fast },
      { now: Date.parse("2026-12-07T23:00:00Z") }
    );
    const agyRow = model.agents.find((a) => a.client === "antigravity");
    assert.equal(agyRow.state, "working");
    assert.equal(agyRow.model, "gemini-4-hydrogen");
  } finally {
    rmSync(envDir.root, { recursive: true, force: true });
  }
});

test("readAgyFastState ignora entradas reconciliadas/deletadas no foldAgyLedger", { skip: skipA }, () => {
  const folded = foldAgyLedger(
    [
      JSON.stringify({ ts: "2026-12-07T10:00:00Z", event: "dispatched", conversationId: "11111111-1111-4111-8111-111111111111", title: "Antiga" }),
      JSON.stringify({ ts: "2026-12-07T11:00:00Z", event: "reconciled", conversationId: "11111111-1111-4111-8111-111111111111" }),
      JSON.stringify({ ts: "2026-12-07T12:00:00Z", event: "dispatched", conversationId: "22222222-2222-4222-8222-222222222222", title: "Atual", ran_model: "gemini-4-neon" }),
    ].join("\n")
  );
  assert.equal(folded.length, 2);
  assert.equal(folded.find((e) => e.conversationId.startsWith("1111"))?.deleted, true);
  assert.equal(folded.find((e) => e.conversationId.startsWith("2222"))?.title, "Atual");
});

test("readLiveAgents lê sessões sintéticas temporárias em < 1 s e /agentes.json não bloqueia na pesada", { skip: skipA }, async () => {
  const root = mkdtempSync(join(tmpdir(), "pathos-live-agents-"));
  const claudeRoot = join(root, "claude-projects", "demo");
  const now = Date.now();
  const nowIso = new Date(now - 2000).toISOString();
  const convId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const agyEnv = makeTempAgyEnv(convId, { stepStatus: 3, stepType: 15, transcriptAt: new Date(now - 600000).toISOString(), daemonPid: process.pid });

  try {
    mkdirSync(claudeRoot, { recursive: true });
    writeFileSync(
      join(claudeRoot, "sess-fast-1.jsonl"),
      JSON.stringify({
        type: "user",
        sessionId: "sess-fast-1",
        cwd: root,
        timestamp: nowIso,
        message: { role: "user", content: "Rodando leitura leve", model: "claude-opus-5-5" },
      }) + "\n",
      "utf8"
    );

    const t0 = performance.now();
    const agentsModel = readLiveAgents({
      cwd: root,
      now,
      claudeProjectsRoot: join(root, "claude-projects"),
      codexSessionsRoot: join(root, "codex-missing"),
      agyLedgerPath: agyEnv.ledgerPath,
      agyHome: agyEnv.agyHome,
    });
    const readMs = performance.now() - t0;

    assert.ok(readMs < 1000, `readLiveAgents demorou ${readMs.toFixed(1)} ms`);
    assert.equal(agentsModel.schema, "pathos-agents-v1");
    assert.equal(agentsModel.agents.find((a) => a.client === "claude")?.state, "working");
    assert.equal(agentsModel.agents.find((a) => a.client === "antigravity")?.state, "idle");

    let releaseHeavy;
    const heavyGate = new Promise((r) => {
      releaseHeavy = r;
    });
    const heavyTime = new Date(now - 5000).toISOString();
    const server = createPanoramaServer({
      cwd: root,
      port: 0,
      cacheMs: 4000,
      agentsRefreshMs: 0,
      agentsCacheMs: 0,
      loadModel: async () => {
        await heavyGate;
        return buildModel(
          { status: { project: "demo", records: [] }, decisions: { decisions: [] } },
          { now: Date.parse(heavyTime) }
        );
      },
      loadAgents: () =>
        readLiveAgents({
          cwd: root,
          now: Date.now(),
          claudeProjectsRoot: join(root, "claude-projects"),
          codexSessionsRoot: join(root, "codex-missing"),
          agyLedgerPath: agyEnv.ledgerPath,
          agyHome: agyEnv.agyHome,
        }),
    });

    await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const { port } = server.address();
    try {
      // Dispara /data.json pesada (ficará aguardando heavyGate)
      const heavyPromise = fetch(`http://127.0.0.1:${port}/data.json`);

      // /agentes.json precisa responder em < 1 s mesmo com a pesada em curso
      const tReq = performance.now();
      const lightResp = await fetch(`http://127.0.0.1:${port}/agentes.json`);
      const lightMs = performance.now() - tReq;
      assert.equal(lightResp.status, 200);
      const lightJson = await lightResp.json();
      assert.ok(lightMs < 1000, `/agentes.json levou ${lightMs.toFixed(1)} ms durante pesada em curso`);
      assert.equal(lightJson.agents.find((a) => a.client === "claude")?.state, "working");
      assert.ok(typeof lightJson.agentsListHtml === "string" && lightJson.agentsListHtml.includes("claude:sess-fast-1"));
      assert.ok(typeof lightJson.railAgentsHtml === "string");

      releaseHeavy();
      const heavyResp = await heavyPromise;
      assert.equal(heavyResp.status, 200);
      const heavyJson = await heavyResp.json();
      // A leitura pesada antiga (-5s) recebeu os agentes mais novos de lightJson via overlayLatestAgents!
      assert.equal(heavyJson.agents.find((a) => a.client === "claude")?.state, "working");
      assert.equal(heavyJson.agentsGeneratedAt, lightJson.agentsGeneratedAt);
    } finally {
      releaseHeavy(); // never leave the heavy read pending, or server.close waits for it
      await new Promise((resolveClose) => server.close(resolveClose));
    }
  } finally {
    rmSync(agyEnv.root, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});

test("overlayLatestAgents respeita ordem monotônica de agentsGeneratedAt", { skip: skipA }, () => {
  const olderLight = {
    agentsGeneratedAt: "2026-12-07T20:00:00.000Z",
    agents: [{ client: "claude", state: "idle" }],
  };
  const newerHeavy = {
    generatedAt: "2026-12-07T20:00:05.000Z",
    agentsGeneratedAt: "2026-12-07T20:00:05.000Z",
    agents: [{ client: "claude", state: "working", sessionKey: "claude:x" }],
  };
  const kept = overlayLatestAgents(newerHeavy, olderLight);
  assert.equal(kept.agents[0].state, "working");
  assert.equal(kept.agentsGeneratedAt, "2026-12-07T20:00:05.000Z");
});
