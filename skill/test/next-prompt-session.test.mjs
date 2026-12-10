import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gitSpawnCount } from "../bin/memory.mjs";
import { findLatestCodexRollout, prepareNextPromptSession, resolveMissionRecords } from "../bin/next-prompt-session.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const node = process.execPath;
const nodeArgs = ["--disable-warning=ExperimentalWarning"];
const line = (obj) => JSON.stringify(obj) + "\n";

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-np-session-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "project");
  const otherCwd = join(base, "other-project");
  const home = join(base, "memory");
  const codexHome = join(base, "codex-home");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(otherCwd, { recursive: true });
  mkdirSync(codexHome, { recursive: true });
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: home,
    CODEX_HOME: codexHome,
  };
  delete env.CODEX_THREAD_ID;
  const run = (args, opts = {}) => spawnSync(node, [...nodeArgs, cli, ...args], {
    cwd: opts.cwd ?? cwd,
    env: { ...env, ...opts.env },
    input: opts.input,
    encoding: "utf8",
  });
  return { base, cwd, otherCwd, home, codexHome, env, run };
}

test("prepareNextPromptSession reads Claude transcript, scrubs local paths, and selects up to 3 exact-scope records", (t) => {
  const box = sandbox(t);
  assert.equal(box.run(["memory", "init", "np-session-fixture"]).status, 0);

  const records = [
    { id: "r-one", kind: "decision", state: "approved", origin: "fixture", scope: "feat/proximo", title: "Keep draft editable.", detail: "Never auto-submit." },
    { id: "r-two", kind: "test", state: "fail", origin: "fixture", scope: "feat/proximo", title: "Quote case fails.", detail: "Reproduce quote handling.", build: "944681a", environment: "win32", evidence: { label: "parser-test" } },
    { id: "r-three", kind: "pending", state: "open", origin: "fixture", scope: "feat/proximo", title: "Check wrapper.", detail: "Verify fallback." },
    { id: "r-four", kind: "decision", state: "approved", origin: "fixture", scope: "feat/proximo", title: "Fourth record.", detail: "Should be capped at 3." },
    { id: "r-other", kind: "decision", state: "approved", origin: "fixture", scope: "other/mission", title: "Wrong scope.", detail: "Must stay excluded." },
    { id: "r-closed", kind: "pending", state: "closed", origin: "fixture", scope: "feat/proximo", title: "Closed item.", detail: "Must stay excluded." },
  ];
  const recRes = box.run(["memory", "record", "--file", "-"], { input: JSON.stringify(records) });
  assert.equal(recRes.status, 0, recRes.stderr);

  const transcript = join(box.base, "claude-session.jsonl");
  writeFileSync(transcript, [
    line({ type: "user", message: { role: "user", content: "<system-reminder>skip</system-reminder>" } }),
    line({ type: "user", message: { role: "user", content: "Inspect D:\\Projects\\secret-repo\\app.mjs and fix it." } }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Checking file." }] } }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }] } }),
    line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "RAW TOOL" }] } }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Test server at 127.0.0.1:28515. Found the issue in C:\\Users\\dev\\file.js." }] } }),
    line({ type: "assistant", isSidechain: true, message: { role: "assistant", content: [{ type: "text", text: "SIDECHAIN MUST VANISH" }] } }),
  ].join(""), "utf8");

  const prep = box.run(["next-prompt", "prepare", "--client", "claude", "--transcript", transcript, "--mission", "feat/proximo", "--json"]);
  assert.equal(prep.status, 0, prep.stderr);
  const prepared = JSON.parse(prep.stdout);
  assert.equal(prepared.client, "claude");
  assert.equal(prepared.mission, "feat/proximo");
  assert.equal(prepared.memoryIds.length, 3);
  assert.ok(!prepared.memoryIds.includes("r-other"));
  assert.ok(!prepared.memoryIds.includes("r-closed"));
  assert.deepEqual(prepared.input.messages, [
    { role: "user", content: "Inspect [local path] and fix it." },
    { role: "assistant", content: "Checking file.\nTest server at [ip]:28515. Found the issue in [local path]" },
  ]);

  const preview = box.run([
    "next-prompt", "--file", "-",
    "--mission", prepared.mission,
    "--memory-ids", prepared.memoryIds.join(","),
    "--json",
  ], { input: JSON.stringify(prepared.input) });
  assert.equal(preview.status, 0, preview.stderr);
  const previewJson = JSON.parse(preview.stdout);
  assert.match(previewJson.hash, /^[a-f0-9]{64}$/);
  const sent = JSON.parse(previewJson.payload.messages[1].content);
  assert.equal(sent.memory.length, 3);
});

test("findLatestCodexRollout picks the newest rollout matching cwd and prepareNextPromptSession bounds oversized messages", (t) => {
  const box = sandbox(t);
  const dayDir = join(box.codexHome, "sessions", "2026", "12", "07");
  mkdirSync(dayDir, { recursive: true });

  const oldRollout = join(dayDir, "rollout-2026-12-07T10-00-00-11111111-1111-4111-8111-111111111111.jsonl");
  const newRollout = join(dayDir, "rollout-2026-12-07T11-00-00-22222222-2222-4222-8222-222222222222.jsonl");
  const otherRollout = join(dayDir, "rollout-2026-12-07T12-00-00-33333333-3333-4333-8333-333333333333.jsonl");

  const codexMsg = (role, text) => line({
    timestamp: "2026-12-07T11:01:00.000Z",
    type: "response_item",
    payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] },
  });

  writeFileSync(oldRollout, [
    line({ type: "session_meta", payload: { id: "11111111-1111-4111-8111-111111111111", cwd: box.cwd } }),
    codexMsg("user", "Old message"),
    codexMsg("assistant", "Old reply"),
  ].join(""));
  writeFileSync(newRollout, [
    line({ type: "session_meta", payload: { id: "22222222-2222-4222-8222-222222222222", cwd: box.cwd } }),
    codexMsg("developer", "System instructions"),
    codexMsg("user", "# AGENTS.md instructions\nskip"),
    codexMsg("user", "Run targeted parser tests. " + "a ".repeat(1400)),
    codexMsg("assistant", "First reply. " + "b ".repeat(1400)),
    codexMsg("user", "Now test quote edge case."),
    codexMsg("assistant", "Ready to run the quote edge case."),
  ].join(""));
  writeFileSync(otherRollout, [
    line({ type: "session_meta", payload: { id: "33333333-3333-4333-8333-333333333333", cwd: box.otherCwd } }),
    codexMsg("user", "Other project"),
    codexMsg("assistant", "Other reply"),
  ].join(""));

  const now = Date.now();
  utimesSync(oldRollout, new Date(now - 10000), new Date(now - 10000));
  utimesSync(newRollout, new Date(now - 5000), new Date(now - 5000));
  utimesSync(otherRollout, new Date(now), new Date(now));

  const picked = findLatestCodexRollout(box.cwd, { env: box.env, root: join(box.codexHome, "sessions") });
  assert.equal(picked, newRollout);

  const byThread = findLatestCodexRollout(box.cwd, {
    env: { ...box.env, CODEX_THREAD_ID: "11111111-1111-4111-8111-111111111111" },
    root: join(box.codexHome, "sessions"),
  });
  assert.equal(byThread, oldRollout);

  const prepared = prepareNextPromptSession({
    client: "codex",
    cwd: box.cwd,
    env: box.env,
    codexRoot: join(box.codexHome, "sessions"),
  });
  assert.equal(prepared.transcript, newRollout);
  assert.equal(prepared.input.messages.at(-1).content, "Ready to run the quote edge case.");
  assert.ok(Buffer.byteLength(JSON.stringify(prepared.input), "utf8") <= 8192);
});

test("resolving the mission scope spawns a bounded number of git processes however many records match", (t) => {
  const box = sandbox(t);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: box.cwd }).status, 0);
  assert.equal(box.run(["memory", "init", "np-session-spawns"]).status, 0);
  const records = Array.from({ length: 40 }, (_, i) => ({
    id: `r-${i}`, kind: "decision", state: "approved", origin: "fixture", scope: "project",
    title: `Decision ${i}.`, detail: "Eligible record in the project scope.",
  }));
  assert.equal(box.run(["memory", "record", "--file", "-"], { input: JSON.stringify(records) }).status, 0);

  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = box.home;
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
  });
  const before = gitSpawnCount();
  const resolved = resolveMissionRecords(box.cwd, { client: "claude" });
  const spawned = gitSpawnCount() - before;
  assert.equal(resolved.mission, "project");
  assert.ok(resolved.memoryIds.length > 0, "records of the project scope are selected");
  // The lookups for 40 records used to cost about 2 spawns each (80+).
  assert.ok(spawned <= 12, `expected a bounded number of git spawns, got ${spawned}`);
});

test("the prompt scrubber keeps URLs and versions readable and still masks real paths and IPv4", async () => {
  const { scrubForPrompt, boundMessages } = await import("../bin/next-prompt-session.mjs");
  const { checkExcerpt } = await import("../bin/memory-extract.mjs");
  const cases = [
    ["PR https://github.com/x/y/pull/99 aberto.", "PR github.com/x/y/pull/99 aberto."],
    ["veja https://user:pw@example.com/a/b?token=abc#frag.", "veja example.com/a/b."],
    ["fix: x e feat:/api", "fix: x e feat: /api"],
    ["versão 0.16.5.1 pronta", "versão v0.16.5.1 pronta"],
    ["release 10.2.3.4 saiu", "release v10.2.3.4 saiu"],
    ["tag v0.16.5.1 ok", "tag v0.16.5.1 ok"],
    ["servidor 10.0.0.1:8080", "servidor [ip]:8080"],
    ["http://192.168.1.20/admin", "[ip]/admin"],
    ["abra C:\\Users\\x\\a.txt e D:/Games/q", "abra [local path] e [local path]"],
    ["na unidade D:/ cabe", "na unidade [local path] cabe"],
    ["em /home/dev/repo e ~/notas.md", "em [local path] e [local path]"],
    ["rota /api/v1/users", "rota /api/v1/users"],
    ["file:///C:/x.txt", "[local path]"],
  ];
  for (const [input, expected] of cases) {
    const out = scrubForPrompt(input);
    assert.equal(out, expected, input);
    assert.doesNotThrow(() => checkExcerpt(out), out);
  }
  const bounded = boundMessages([{ role: "user", content: "a" }, { role: "assistant", content: cases.map((c) => c[0]).join("\n") }]);
  assert.doesNotThrow(() => checkExcerpt(bounded.at(-1).content));
});

test("cutting the last assistant reply keeps its start, the decision line and the footer", async () => {
  const { boundMessages } = await import("../bin/next-prompt-session.mjs");
  const reply = [
    "Resumo: a primeira frase explica o que foi feito.",
    "x ".repeat(1200),
    "❓ **Decisão sua:** publicar a 0.16.6 hoje ou esperar o teste?",
    "y ".repeat(1200),
    "---",
    "- 🔄 **Em andamento:** nada.",
    "- ⏭️ **Próximos passos:** rodar o teste real.",
    "- 💡 **Minha opinião:** testar antes.",
  ].join("\n");
  const [, assistant] = boundMessages([{ role: "user", content: "e agora?" }, { role: "assistant", content: reply }]);
  assert.ok(assistant.content.length <= 2000, String(assistant.content.length));
  assert.ok(assistant.content.startsWith("Resumo: a primeira frase"));
  assert.match(assistant.content, /❓ \*\*Decisão sua:\*\* publicar a v?0\.16\.6 hoje ou esperar o teste\?/);
  assert.ok(assistant.content.endsWith("- 💡 **Minha opinião:** testar antes."));
  assert.match(assistant.content, /---\n- 🔄/);

  const plain = "início " + "z ".repeat(1500) + "fim";
  const [, cut] = boundMessages([{ role: "user", content: "a" }, { role: "assistant", content: plain }]);
  assert.ok(cut.content.startsWith("…") && cut.content.endsWith("fim") && cut.content.length <= 2000);
});

test("memory ranking follows the subject of the latest message, pins the north and breaks ties stably", async (t) => {
  const { rankMemory } = await import("../bin/next-prompt-session.mjs");
  const base = { state: "approved", checkpoint: false, at: "2026-12-01T00:00:00.000Z" };
  const items = [
    { ...base, id: "a-agy-pausa", text: "[decision / approved] Não despachar nada no agy." },
    { ...base, id: "b-conexao", text: "[decision / approved] Pronto para jogar exige conexão real do cliente." },
    { ...base, id: "c-rc016", text: "[decision / approved] RC 0.16 usa porta separada para o servidor." },
    { ...base, id: "d-tie", text: "[decision / approved] Sem relação alguma." },
    { ...base, id: "e-tie", text: "[decision / approved] Também sem relação nenhuma." },
  ];
  const ranked = rankMemory(items, ["algo antigo", "vamos testar", "Prove que o cliente consegue conexão real para jogar"]);
  assert.equal(ranked[0].id, "b-conexao");
  const again = rankMemory([...items].reverse(), ["algo antigo", "vamos testar", "Prove que o cliente consegue conexão real para jogar"]);
  assert.deepEqual(again.map((i) => i.id), ranked.map((i) => i.id));
  const ties = rankMemory(items.filter((i) => i.id.endsWith("tie")), []);
  assert.deepEqual(ties.map((i) => i.id), ["d-tie", "e-tie"]);
  const newer = rankMemory([{ ...items[3] }, { ...items[4], at: "2026-12-09T00:00:00.000Z" }], []);
  assert.equal(newer[0].id, "e-tie");

  // End to end: the north from the project scope is pinned and the CLI accepts it for the mission.
  const box = sandbox(t);
  assert.equal(box.run(["memory", "init", "np-rank"]).status, 0);
  const records = [
    { id: "norte", kind: "decision", state: "approved", origin: "fixture", scope: "project", title: "Jogo online estável.", detail: "Norte do projeto." },
    ...items.map((i) => ({ id: i.id, kind: "decision", state: "approved", origin: "fixture", scope: "feat/x", title: i.text.replace(/^\[[^\]]*\] /, ""), detail: "Registro." })),
    { id: "z-long", kind: "pending", state: "open", origin: "fixture", scope: "feat/x", title: "Conexão real do cliente longa " + "c".repeat(100), detail: "conexão ".repeat(70) },
  ];
  const recorded = box.run(["memory", "record", "--file", "-"], { input: JSON.stringify(records) });
  assert.equal(recorded.status, 0, recorded.stderr);
  const transcript = join(box.base, "rank.jsonl");
  writeFileSync(transcript, [
    line({ type: "user", message: { role: "user", content: "Prove que o cliente consegue conexão real para jogar." } }),
    line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Vou provar com cliente real." }] } }),
  ].join(""));
  const prep = box.run(["next-prompt", "prepare", "--client", "claude", "--transcript", transcript, "--mission", "feat/x", "--json"]);
  assert.equal(prep.status, 0, prep.stderr);
  const prepared = JSON.parse(prep.stdout);
  assert.equal(prepared.memoryIds[0], "norte");
  assert.equal(prepared.memoryIds[1], "b-conexao");
  assert.equal(prepared.memoryIds.length, 3);
  assert.ok(!prepared.memoryIds.includes("z-long"), "records over 700 characters are skipped");
  const preview = box.run(["next-prompt", "--file", "-", "--mission", "feat/x", "--memory-ids", prepared.memoryIds.join(","), "--json"],
    { input: JSON.stringify(prepared.input) });
  assert.equal(preview.status, 0, preview.stderr);
});
