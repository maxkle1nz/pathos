import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readClaudeSessions } from "../bin/panorama-claude.mjs";
import { buildModel } from "../bin/panorama-model.mjs";
import { renderTrilhoHtml } from "../bin/panorama-page.mjs";
import { buildDataPayload } from "../bin/panorama.mjs";

const workingTool = readFileSync(new URL("./fixtures/panorama/claude-working-tool.jsonl", import.meta.url), "utf8").trimEnd();
const workingUser = readFileSync(new URL("./fixtures/panorama/claude-working-user.jsonl", import.meta.url), "utf8").trimEnd();
const finished = readFileSync(new URL("./fixtures/panorama/claude-finished.jsonl", import.meta.url), "utf8").trimEnd();

const now = Date.parse("2026-12-07T18:07:00.000Z");
const quotaHelpers = {
  quotaEntries: Object.entries,
  windowLabel: (e) => (e.windowMinutes === 300 ? "5h" : "sem"),
  resetLabel: () => "",
};

function fixtureProjectsStore(t) {
  const root = mkdtempSync(join(tmpdir(), "pathos-panorama-claude-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    save(projectSlug, fileName, contents, mtime = now, subdir = "") {
      const folder = subdir ? join(root, projectSlug, subdir) : join(root, projectSlug);
      mkdirSync(folder, { recursive: true });
      const path = join(folder, fileName);
      writeFileSync(path, contents);
      utimesSync(path, new Date(mtime), new Date(mtime));
    },
  };
}

const claudeRow = (probe, clock = now) =>
  buildModel(
    { claudeProbe: probe, usageReport: [{ client: "claude", measuredAt: new Date(clock).toISOString() }] },
    { now: clock, ...quotaHelpers }
  ).agents.find((a) => a.client === "claude");

test("Claude reads open turns (tool_use and unanswered user) and closed turns from fixtures", (t) => {
  const store = fixtureProjectsStore(t);
  store.save("D--Demo-Projeto-Claude-Ativo", "00000000-0000-4000-9000-000000000001.jsonl", workingTool + "\n");
  store.save("D--Demo-Projeto-Claude-Espera", "00000000-0000-4000-9000-000000000002.jsonl", workingUser + "\n");
  store.save("D--Demo-Projeto-Claude-Fim", "00000000-0000-4000-9000-000000000003.jsonl", finished + "\n");

  const probe = readClaudeSessions({ root: store.root, now });
  assert.equal(probe.failed, false);
  assert.deepEqual(
    probe.sessions.map(({ project, model, state }) => [project, model, state]),
    [
      ["Projeto Claude Ativo", "claude-opus-5-5", "working"],
      ["Projeto Claude Fim", "claude-opus-5-5", "idle"],
      ["Projeto Claude Espera", "claude-sonnet-4-5", "working"],
    ]
  );

  const activeRow = claudeRow(probe);
  assert.equal(activeRow.project, "Projeto Claude Ativo");
  assert.equal(activeRow.name, "Claude · Opus 5.5");
  assert.equal(activeRow.state, "working");

  const finishedRow = claudeRow({ sessions: [probe.sessions[1]], failed: false });
  assert.equal(finishedRow.state, "idle");
  assert.equal(finishedRow.stateText, "terminou 15:01");

  const near = readClaudeSessions({ root: store.root, now: Date.parse("2026-12-07T18:03:00.000Z") });
  const nearFinished = near.sessions.find((s) => s.id === "00000000-0000-4000-9000-000000000003");
  assert.equal(nearFinished.state, "working");
});

test("Claude ignores subagents/, tool-results/, agent-*.jsonl, pre-tail lines, and partial tail lines", (t) => {
  const store = fixtureProjectsStore(t);
  const largeOld = JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-07T17:50:00.000Z",
    sessionId: "00000000-0000-4000-9000-000000000004",
    cwd: "D:\\Demo\\Antigo",
    message: { model: "claude-haiku-5-5", stop_reason: "tool_use", content: [{ type: "tool_use", text: "x".repeat(18000) }] },
  });
  const synthetic = JSON.stringify({
    type: "assistant",
    timestamp: "2026-12-07T18:01:20.000Z",
    sessionId: "00000000-0000-4000-9000-000000000004",
    cwd: "D:\\Demo\\Projeto Cauda",
    message: { model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "..." }] },
  });
  const tailEvents = finished.split("\n").slice(-5).map((l) =>
    l.replaceAll("00000000-0000-4000-9000-000000000003", "00000000-0000-4000-9000-000000000004")
      .replaceAll("Projeto Claude Fim", "Projeto Cauda")
  );
  store.save(
    "D--Demo-Projeto-Cauda",
    "00000000-0000-4000-9000-000000000004.jsonl",
    [largeOld, synthetic, ...tailEvents, '{"timestamp":'].join("\n")
  );
  store.save("D--Demo-Projeto-Cauda", "agent-a1b2c3.jsonl", workingTool + "\n");
  store.save("D--Demo-Projeto-Cauda", "00000000-0000-4000-9000-000000000099.jsonl", workingTool + "\n", now, "subagents");
  store.save("D--Demo-Projeto-Cauda", "00000000-0000-4000-9000-000000000098.jsonl", workingTool + "\n", now, "tool-results");

  const probe = readClaudeSessions({ root: store.root, now });
  assert.equal(probe.failed, false);
  assert.equal(probe.sessions.length, 1);
  assert.equal(probe.sessions[0].id, "00000000-0000-4000-9000-000000000004");
  assert.equal(probe.sessions[0].project, "Projeto Cauda");
  assert.equal(probe.sessions[0].model, "claude-opus-5-5");
  assert.equal(probe.sessions[0].state, "idle");
});

test("Claude distinguishes no recent session in 24h (idle) from read error (unknown)", (t) => {
  const store = fixtureProjectsStore(t);
  store.save(
    "D--Demo-Antigo",
    "00000000-0000-4000-9000-000000000005.jsonl",
    finished.replaceAll("2026-12-07", "2026-12-05") + "\n",
    now - 2 * 86400000
  );
  assert.equal(claudeRow(readClaudeSessions({ root: store.root, now })).state, "idle");
  assert.equal(claudeRow(readClaudeSessions({ root: store.root, now })).stateText, "ocioso");

  store.save("D--Demo-Corrompido", "00000000-0000-4000-9000-000000000006.jsonl", "{corrompido}\n");
  assert.equal(claudeRow(readClaudeSessions({ root: store.root, now })).state, "unknown");
  assert.equal(claudeRow(readClaudeSessions({ root: join(store.root, "inexistente"), now })).state, "unknown");
});

test("panel and trilho show up to 3 live Claude sessions while keeping 1 summary in agents", () => {
  const sessions = Array.from({ length: 4 }, (_, i) => ({
    id: `claude-anon-${i}`,
    project: `Projeto Claude ${i}`,
    model: "claude-opus-5-5",
    at: now - i * 1000,
    state: "working",
  }));
  const model = buildModel({ claudeProbe: { sessions, failed: false } }, { now, ...quotaHelpers });
  const payload = buildDataPayload(model);
  const trilho = renderTrilhoHtml(model, { staticMode: true });

  assert.equal(payload.agents.filter((a) => a.client === "claude").length, 1);
  assert.equal(payload.claudeSessionRows.length, 3);
  for (const fragment of [payload.agoraHtml, payload.railHtml, trilho]) {
    for (const i of [0, 1, 2]) assert.match(fragment, new RegExp(`Projeto Claude ${i}`));
    assert.doesNotMatch(fragment, /Projeto Claude 3/);
  }
  assert.match(payload.railHtml, /Claude · Opus 5\.5/);
  assert.match(payload.railHtml, /trabalhando há [0-2] s/);
  assert.match(payload.railHtml, /sessões locais do Claude · 15:07/);
});
