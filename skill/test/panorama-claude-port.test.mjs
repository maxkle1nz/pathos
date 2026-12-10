import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  const root = mkdtempSync(fileURLToPath(new URL("./claude-test-", import.meta.url)));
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


// Ported from the private panel. Needs modules from mission A; skipped until they land.
const missingA = ["panorama-i18n.mjs"].filter((name) => !existsSync(new URL(`../bin/${name}`, import.meta.url)));
const skipA = missingA.length ? `aguarda ${missingA.join(", ")} (integração A)` : false;
test("Claude extrai custom-title, ai-title/summary e primeiro prompt curto (máx 60 chars) sem ler ruído de comando", { skip: skipA }, (t) => {
  const store = fixtureProjectsStore(t);

  // 1. custom-title / ai-title / summary
  store.save(
    "D--Projects-PATHOS-PANORAMA",
    "00000000-0000-4000-9000-000000000011.jsonl",
    [
      JSON.stringify({ type: "summary", summary: "Resumo inicial" }),
      JSON.stringify({ type: "ai-title", aiTitle: "Título gerado pela IA" }),
      JSON.stringify({ type: "custom-title", customTitle: "Revisão do painel ao vivo" }),
      workingTool,
    ].join("\n") + "\n"
  );

  // 2. Primeiro prompt humano curto ignorando wrappers de comando locais e truncando <= 60 chars
  store.save(
    "D--Projects-OutroRepo",
    "00000000-0000-4000-9000-000000000012.jsonl",
    [
      JSON.stringify({ type: "user", timestamp: "2026-12-07T18:00:00.000Z", sessionId: "00000000-0000-4000-9000-000000000012", cwd: "D:\\Projects\\Mindblower", message: { role: "user", content: "<local-command-caveat>ignorar isto</local-command-caveat>" } }),
      JSON.stringify({ type: "user", timestamp: "2026-12-07T18:01:00.000Z", sessionId: "00000000-0000-4000-9000-000000000012", cwd: "D:\\Projects\\Mindblower", message: { role: "user", content: "Refatorar o fanout de workers para evitar travamento na inicialização da fila" } }),
      JSON.stringify({ type: "assistant", timestamp: "2026-12-07T18:02:00.000Z", sessionId: "00000000-0000-4000-9000-000000000012", cwd: "D:\\Projects\\Mindblower", message: { model: "claude-sonnet-4-5", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", name: "Bash" }] } }),
    ].join("\n") + "\n"
  );

  const probe = readClaudeSessions({ root: store.root, now });
  assert.equal(probe.failed, false);
  const byId = Object.fromEntries(probe.sessions.map((s) => [s.id, s]));
  assert.equal(byId["00000000-0000-4000-9000-000000000001"].title, "Revisão do painel ao vivo");
  const s2 = byId["00000000-0000-4000-9000-000000000012"];
  assert.ok(s2.title.length > 10 && s2.title.length <= 60);
  assert.match(s2.title, /^Refatorar o fanout/);
  assert.doesNotMatch(s2.title, /local-command-caveat/);
});
