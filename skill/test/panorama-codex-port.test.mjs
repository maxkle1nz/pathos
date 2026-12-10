import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
  const root = mkdtempSync(fileURLToPath(new URL("./codex-test-", import.meta.url)));
  t.after(() => rmSync(root, { recursive: true }));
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


// Ported from the private panel. Needs modules from mission A; skipped until they land.
const missingA = ["panorama-i18n.mjs"].filter((name) => !existsSync(new URL(`../bin/${name}`, import.meta.url)));
const skipA = missingA.length ? `aguarda ${missingA.join(", ")} (integração A)` : false;
test("Codex lê thread_name de session_index.jsonl com limite de 60 caracteres", { skip: skipA }, (t) => {
  const store = fixtureStore(t);
  store.save("desktop", desktop + "\n");
  store.save("exec", exec + "\n");
  const indexPath = join(store.root, "..", "custom-session-index.jsonl");
  t.after(() => rmSync(indexPath, { force: true }));

  const execId = JSON.parse(exec.split("\n")[0]).payload.id;
  const desktopId = JSON.parse(desktop.split("\n")[0]).payload.id;
  writeFileSync(
    indexPath,
    [
      JSON.stringify({ id: execId, thread_name: "Nome antigo ignorado", updated_at: "2026-12-07T18:00:00Z" }),
      JSON.stringify({ id: execId, thread_name: "Corrigir hovers e foco do painel", updated_at: "2026-12-07T18:05:00Z" }),
      JSON.stringify({ id: desktopId, thread_name: "Titulo extremamente longo para testar o corte exato em sessenta caracteres da interface", updated_at: "2026-12-07T18:04:00Z" }),
    ].join("\n") + "\n"
  );

  const probe = readCodexSessions({ root: store.root, sessionIndexPath: indexPath, now });
  assert.equal(probe.failed, false);
  const byId = Object.fromEntries(probe.sessions.map((s) => [s.id, s]));
  assert.equal(byId[execId].title, "Corrigir hovers e foco do painel");
  assert.ok(byId[desktopId].title.length <= 60);
  assert.ok(byId[desktopId].title.endsWith("…"));

  const row = codexRow(probe);
  assert.equal(row.task, "Corrigir hovers e foco do painel");
});
