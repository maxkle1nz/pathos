import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCodexSessions } from "../bin/panorama-codex.mjs";
import { buildModel } from "../bin/panorama-model.mjs";

const desktop = readFileSync(new URL("./fixtures/panorama/codex-desktop.jsonl", import.meta.url), "utf8").trimEnd();
const exec = readFileSync(new URL("./fixtures/panorama/codex-exec.jsonl", import.meta.url), "utf8").trimEnd();
const now = Date.parse("2026-12-07T18:07:00.000Z");
const quotaHelpers = {
  quotaEntries: Object.entries,
  windowLabel: (e) => e.windowMinutes === 300 ? "5h" : "sem",
  resetLabel: () => "",
};

function fixtureStore(t) {
  const root = mkdtempSync(join(tmpdir(), "pathos-panorama-codex-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    save(name, contents, mtime = now) {
      const day = new Date(mtime);
      const folder = join(root, String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"));
      mkdirSync(folder, { recursive: true });
      const path = join(folder, `rollout-${name}.jsonl`);
      writeFileSync(path, contents);
      utimesSync(path, new Date(mtime), new Date(mtime));
    },
  };
}

const codexRow = (probe, clock = now) =>
  buildModel({ codexProbe: probe, usageReport: [{ client: "codex", measuredAt: new Date(clock).toISOString() }] }, { now: clock, ...quotaHelpers }).agents.find((a) => a.client === "codex");

test("Codex reads open and closed turns from Exec and Desktop formats", (t) => {
  const store = fixtureStore(t);
  store.save("desktop", desktop + "\n");
  store.save("exec", exec + "\n");
  const probe = readCodexSessions({ root: store.root, now });
  assert.equal(probe.failed, false);
  assert.deepEqual(probe.sessions.map(({ project, model, state }) => [project, model, state]), [
    ["Projeto Exec", "gpt-6.2-sol", "working"],
    ["Projeto Desktop", "gpt-6.2-sol", "idle"],
  ]);
  assert.equal(codexRow(probe).project, "Projeto Exec");
  assert.equal(codexRow({ sessions: probe.sessions.slice(1) }).stateText, "terminou 15:01");
  const near = readCodexSessions({ root: store.root, now: Date.parse("2026-12-07T18:03:00Z") });
  assert.equal(near.sessions[1].state, "working");
});

test("Codex skips old content and partial tail lines, and reads headers above 16 KiB", (t) => {
  const store = fixtureStore(t);
  const [head, ...events] = desktop.split("\n");
  const meta = JSON.parse(head);
  meta.payload.base_instructions = { text: "a".repeat(24000) };
  const large = JSON.stringify({ type: "response_item", timestamp: "2026-12-07T18:01:20Z", payload: { content: "b".repeat(18000) } });
  store.save("bounded", [JSON.stringify(meta), large, ...events.slice(-3), '{"timestamp":'].join("\n"));
  const probe = readCodexSessions({ root: store.root, now });
  assert.equal(probe.failed, false);
  assert.equal(probe.sessions[0].model, "gpt-6.2-sol");
  assert.equal(probe.sessions[0].state, "idle");
  assert.equal(probe.sessions[0].at, Date.parse("2026-12-07T18:01:35Z"));
  assert.equal("base_instructions" in probe.sessions[0], false);
});

test("Codex distinguishes no recent session from read failure", (t) => {
  const store = fixtureStore(t);
  store.save("old", exec.replaceAll("2026-12-07", "2026-12-05") + "\n", now - 2 * 86400000);
  assert.equal(codexRow(readCodexSessions({ root: store.root, now })).state, "idle");
  store.save("invalid", "{corrompido}\n");
  assert.equal(codexRow(readCodexSessions({ root: store.root, now })).state, "unknown");
  assert.equal(codexRow(readCodexSessions({ root: join(store.root, "inexistente"), now })).state, "unknown");
});

test("Codex quota uses real token_count timestamp and distinguishes 5h and weekly windows", (t) => {
  const store = fixtureStore(t);
  store.save("desktop", desktop + "\n");
  const codexProbe = readCodexSessions({ root: store.root, now });
  const { quotas } = buildModel({ codexProbe, quotas: { codex: {
    primary: { usedPercent: 75, windowMinutes: 300, observedAt: now / 1000 },
  } } }, { now, ...quotaHelpers });
  assert.deepEqual(quotas.codex.map((q) => [q.label, q.usedPercent, q.observedClock]), [
    ["Codex · 5 h usadas", 21, "15:01"],
    ["Codex · semana usada", 16, "15:01"],
  ]);
  assert.equal(quotas.codex[0].observedAt, "2026-12-07T18:01:31.000Z");
  assert.equal(quotas.codex[0].source, "Codex · token_count · 15:01");
});

test("Codex quota does not merge accounts, ignores model-specific limits, and drops expired windows", (t) => {
  const store = fixtureStore(t);
  store.save("desktop", desktop + "\n");
  const weekly = { used_percent: 0, window_minutes: 10080, resets_at: now / 1000 + 600 };
  const limits = (timestamp, limit_id, primary) => JSON.stringify({
    timestamp, type: "event_msg", payload: { type: "token_count", rate_limits: { limit_id, primary } },
  });
  store.save("exec", [exec, limits("2026-12-07T18:03:00Z", "codex", weekly),
    limits("2026-12-07T18:04:00Z", "codex-model", { ...weekly, used_percent: 98 }), ""].join("\n"));
  const probe = readCodexSessions({ root: store.root, now });
  assert.deepEqual(Object.keys(probe.quota), ["seven_day"]);
  assert.equal(probe.quota.seven_day.usedPercent, 0);
  const { quotas } = buildModel({ codexProbe: probe }, { now, ...quotaHelpers });
  assert.deepEqual(quotas.codex.map(({ window, usedPercent, source }) => [window, usedPercent, source]), [
    ["five_hour", null, "sem leitura"],
    ["seven_day", 0, "Codex · token_count · 15:03"],
  ]);
  const expired = readCodexSessions({ root: store.root, now: now + 700000 });
  assert.deepEqual(expired.quota, {});
  assert.equal(buildModel({ codexProbe: expired }, { now, ...quotaHelpers }).quotas.codex[0].source, "sem leitura");
  assert.equal(readCodexSessions({ root: store.root, now: now + 3600000 }).quota, null);
});
