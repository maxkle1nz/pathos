import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addInboxItem,
  classifyOpenTarget,
  doneInboxItem,
  dropInboxItem,
  INBOX_SCHEMA,
  listInbox,
  openInboxItem,
  openTargetSpec,
} from "../bin/inbox.mjs";
import { buildModel, readLiveModel } from "../bin/panorama-model.mjs";
import { renderPanelHtml, renderTrilhoHtml } from "../bin/panorama-page.mjs";
import { buildDataPayload, formatPanoramaSummary } from "../bin/panorama.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const NODE = process.execPath;

const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "",
};

function sandbox(t) {
  const base = mkdtempSync(join(tmpdir(), "pathos-inbox-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "work");
  const memHome = join(base, "memory");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(memHome, { recursive: true });
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memHome,
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
  delete env.CLAUDE_SESSION_ID;
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CODEX_THREAD_ID;
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  delete env.ANTIGRAVITY_AGENT;
  delete env.ANTIGRAVITY_CONVERSATION_ID;

  const run = (args, opts = {}) =>
    spawnSync(NODE, ["--disable-warning=ExperimentalWarning", CLI, ...args], {
      cwd,
      env,
      encoding: "utf8",
      ...opts,
    });

  return { base, cwd, memHome, env, run };
}

test("add, list, done, drop lifecycle and oldest-first order", (t) => {
  const { cwd, memHome, run } = sandbox(t);
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = memHome;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
  });

  // Read-only list on empty store does not create state.sqlite.
  const emptyList = run(["inbox", "--json"]);
  assert.equal(emptyList.status, 0, emptyList.stderr);
  const emptyParsed = JSON.parse(emptyList.stdout);
  assert.equal(emptyParsed.schema, INBOX_SCHEMA);
  assert.equal(emptyParsed.total, 0);
  assert.deepEqual(emptyParsed.items, []);
  assert.deepEqual(readdirSync(memHome), []);

  // Add items with explicit timestamps out of seq order to verify createdAt ASC ordering.
  const newer = addInboxItem({
    cwd,
    title: "Segundo mais novo",
    project: "alpha",
    kind: "decide",
    from: "codex",
    now: Date.parse("2026-12-08T12:00:00.000Z"),
  });
  const oldest = addInboxItem({
    cwd,
    title: "Primeiro mais velho",
    project: "beta",
    kind: "test",
    open: "https://example.com/build/1",
    from: "claude",
    now: Date.parse("2026-12-08T10:00:00.000Z"),
  });
  const middle = addInboxItem({
    cwd,
    title: "Item do meio",
    project: "alpha",
    kind: "review",
    from: "antigravity",
    now: Date.parse("2026-12-08T11:00:00.000Z"),
  });

  assert.equal(newer.schema, INBOX_SCHEMA);
  assert.equal(oldest.item.openKind, "url");

  // Default list (via `pathos inbox`) returns oldest first.
  const listed = listInbox({ now: Date.parse("2026-12-08T14:30:00.000Z") });
  assert.equal(listed.schema, INBOX_SCHEMA);
  assert.deepEqual(
    listed.items.map((i) => i.id),
    [oldest.item.id, middle.item.id, newer.item.id]
  );
  assert.equal(listed.items[0].age, "4h");
  assert.equal(listed.items[0].project, "beta");

  // Filter by --project via CLI (`pathos inbox list --project alpha --json` and `pathos inbox --project alpha`).
  const alphaCli = run(["inbox", "list", "--project", "alpha", "--json"]);
  assert.equal(alphaCli.status, 0, alphaCli.stderr);
  const alphaParsed = JSON.parse(alphaCli.stdout);
  assert.equal(alphaParsed.schema, INBOX_SCHEMA);
  assert.equal(alphaParsed.total, 2);
  assert.deepEqual(
    alphaParsed.items.map((i) => i.title),
    ["Item do meio", "Segundo mais novo"]
  );

  const betaBare = run(["inbox", "--project", "beta"]);
  assert.equal(betaBare.status, 0, betaBare.stderr);
  assert.match(betaBare.stdout, /Primeiro mais velho/);
  assert.match(betaBare.stdout, /beta · test/);
  assert.doesNotMatch(betaBare.stdout, /Item do meio/);

  // Close one with done and one with drop.
  const doneRes = run(["inbox", "done", oldest.item.id, "--note", "Build aprovado", "--json"]);
  assert.equal(doneRes.status, 0, doneRes.stderr);
  const doneParsed = JSON.parse(doneRes.stdout);
  assert.equal(doneParsed.schema, INBOX_SCHEMA);
  assert.equal(doneParsed.item.status, "done");
  assert.equal(doneParsed.item.note, "Build aprovado");

  const dropRes = run(["inbox", "drop", middle.item.id, "--note", "Duplicado", "--json"]);
  assert.equal(dropRes.status, 0, dropRes.stderr);
  const dropParsed = JSON.parse(dropRes.stdout);
  assert.equal(dropParsed.item.status, "dropped");

  // Open list now has only `newer`.
  const openAfter = run(["inbox", "--json"]);
  assert.equal(openAfter.status, 0, openAfter.stderr);
  assert.deepEqual(
    JSON.parse(openAfter.stdout).items.map((i) => i.id),
    [newer.item.id]
  );

  // `--all` includes closed items too.
  const allAfter = run(["inbox", "list", "--all", "--json"]);
  assert.equal(allAfter.status, 0, allAfter.stderr);
  assert.equal(JSON.parse(allAfter.stdout).total, 3);
});

test("inbox add infers enrolled project or falls back to geral", (t) => {
  const { cwd, run } = sandbox(t);

  const fallbackRes = run(["inbox", "add", "--title", "Sem init ainda", "--json"]);
  assert.equal(fallbackRes.status, 0, fallbackRes.stderr);
  assert.equal(JSON.parse(fallbackRes.stdout).item.project, "geral");

  const initRes = run(["memory", "init", "mindblower"]);
  assert.equal(initRes.status, 0, initRes.stderr);

  const enrolledRes = run(["inbox", "add", "--title", "Com projeto enrolado", "--json"]);
  assert.equal(enrolledRes.status, 0, enrolledRes.stderr);
  assert.equal(JSON.parse(enrolledRes.stdout).item.project, "mindblower");
});

test("inbox open never executes commands and dispatches OS opener only for files/URLs", (t) => {
  const { cwd, memHome, run } = sandbox(t);
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = memHome;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
  });

  const sentinel = join(cwd, "must-not-exist.txt");
  const evilCmd = `node -e "require('fs').writeFileSync('must-not-exist.txt','pwned')"`;

  const addedCmd = run(["inbox", "add", "--title", "Rodar se quiser", "--open", evilCmd, "--kind", "test", "--json"]);
  assert.equal(addedCmd.status, 0, addedCmd.stderr);
  const cmdItem = JSON.parse(addedCmd.stdout).item;
  assert.equal(cmdItem.openKind, "command");

  // Running `pathos inbox open <id>` MUST NOT execute the command.
  const openedCmd = run(["inbox", "open", cmdItem.id, "--json"]);
  assert.equal(openedCmd.status, 0, openedCmd.stderr);
  const openJson = JSON.parse(openedCmd.stdout);
  assert.equal(openJson.action, "show-command");
  assert.equal(openJson.executed, false);
  assert.equal(openJson.open, evilCmd);
  assert.equal(existsSync(sentinel), false);

  const openedCmdText = run(["inbox", "open", cmdItem.id]);
  assert.equal(openedCmdText.status, 0, openedCmdText.stderr);
  assert.match(openedCmdText.stdout, /não executado/);
  assert.match(openedCmdText.stdout, /must-not-exist\.txt/);
  assert.equal(existsSync(sentinel), false);

  // Target classification checks.
  const docFile = join(cwd, "notes.md");
  writeFileSync(docFile, "# Notes\n");
  assert.equal(classifyOpenTarget("https://example.com/a?x=1&y=2", cwd).openKind, "url");
  assert.equal(classifyOpenTarget("notes.md", cwd).openKind, "file");
  assert.equal(classifyOpenTarget("scripts/build.bat", cwd).openKind, "command");
  assert.equal(classifyOpenTarget("notes.md && calc", cwd).openKind, "command");
  assert.equal(classifyOpenTarget("calc", cwd).openKind, "command");

  // OS opener command selection per platform.
  // Windows never goes through cmd.exe: & in a URL must stay data, not a second command.
  assert.deepEqual(openTargetSpec("https://example.com/?a=1&calc", "win32"), {
    command: "rundll32.exe",
    args: ["url.dll,FileProtocolHandler", "https://example.com/?a=1&calc"],
  });
  assert.deepEqual(openTargetSpec("/tmp/a.md", "darwin"), {
    command: "open",
    args: ["/tmp/a.md"],
  });
  assert.deepEqual(openTargetSpec("/tmp/a.md", "linux"), {
    command: "xdg-open",
    args: ["/tmp/a.md"],
  });

  // Injectable spawn verification for file/URL vs command.
  const urlAdded = addInboxItem({ cwd, title: "Abrir PR", open: "https://example.com/pr/1", kind: "review" });
  const spawned = [];
  const fakeSpawn = (command, args, opts) => {
    spawned.push({ command, args, opts });
    return { unref() {} };
  };
  const openedUrl = openInboxItem(urlAdded.item.id, { platform: "linux", spawnFn: fakeSpawn });
  assert.equal(openedUrl.action, "opened");
  assert.equal(openedUrl.openedWith, "xdg-open");
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ["https://example.com/pr/1"]);

  // Re-check command never triggers spawnFn.
  const spawnedBefore = spawned.length;
  const cmdCheck = openInboxItem(cmdItem.id, { platform: "win32", spawnFn: fakeSpawn });
  assert.equal(cmdCheck.action, "show-command");
  assert.equal(spawned.length, spawnedBefore);
});

test("invalid IDs, missing flags, secrets, and per-subcommand --help teach the right usage", (t) => {
  const { run } = sandbox(t);

  // Per-subcommand --help.
  for (const [args, needle] of [
    [["inbox", "--help"], "pathos inbox [list]"],
    [["inbox", "help"], "pathos inbox add --title"],
    [["inbox", "add", "--help"], "pathos inbox add --title <text>"],
    [["inbox", "list", "-h"], "pathos inbox [list] [--project <slug>]"],
    [["inbox", "open", "--help"], "pathos inbox open <id>"],
    [["inbox", "done", "--help"], "pathos inbox done <id>"],
    [["inbox", "drop", "-h"], "pathos inbox drop <id>"],
  ]) {
    const res = run(args);
    assert.equal(res.status, 0, args.join(" ") + ": " + res.stderr);
    assert.match(res.stdout, /^Usage:\n/);
    assert.ok(res.stdout.includes(needle), args.join(" ") + "\n" + res.stdout);
    assert.match(res.stdout, /\nExample:\n {2}pathos inbox /);
  }

  // Invalid IDs & missing IDs.
  for (const [args, pattern] of [
    [["inbox", "open"], /Missing inbox <id>.*Usage: pathos inbox open <id>/],
    [["inbox", "done"], /Missing inbox <id>.*Usage: pathos inbox done <id>/],
    [["inbox", "drop"], /Missing inbox <id>.*Usage: pathos inbox drop <id>/],
    [["inbox", "open", "bad id!"], /Invalid inbox id/],
    [["inbox", "done", "../evil"], /Invalid inbox id/],
    [["inbox", "open", "inb-999"], /Inbox item not found: inb-999.*pathos inbox list/],
    [["inbox", "done", "inb-999"], /Inbox item not found: inb-999.*pathos inbox list/],
    [["inbox", "drop", "inb-999"], /Inbox item not found: inb-999.*pathos inbox list/],
    [["inbox", "done", "999"], /Inbox item not found: inb-999.*pathos inbox list/],
    [["inbox", "add"], /Missing --title.*Usage: pathos inbox add --title/],
    [["inbox", "add", "Positional"], /Pass it with --title: pathos inbox add --title "Positional"/],
    [["inbox", "add", "--title", "Bad kind", "--kind", "bogus"], /Use one of: test, decide, review/],
    [["inbox", "add", "--title", "Bad proj", "--project", "Bad Slug!"], /Invalid --project slug/],
    [["inbox", "bogus"], /Unknown inbox subcommand "bogus".*Usage:/s],
    [["inbox", "list", "--bogus"], /Unknown flag: --bogus\. Usage:/],
  ]) {
    const res = run(args);
    assert.notEqual(res.status, 0, args.join(" ") + " should fail");
    assert.match(res.stderr, pattern, args.join(" ") + "\n" + res.stderr);
  }

  // Closing an already closed item fails with a helpful hint.
  const added = JSON.parse(run(["inbox", "add", "--title", "Fechar uma vez", "--json"]).stdout).item;
  assert.equal(run(["inbox", "done", added.id]).status, 0);
  const twice = run(["inbox", "done", added.id]);
  assert.notEqual(twice.status, 0);
  assert.match(twice.stderr, /already done.*pathos inbox list --all/);

  // Secrets are rejected without echoing the secret.
  const secretToken = "sk-secret1234567890abcdef";
  const secretAdd = run(["inbox", "add", "--title", `Token ${secretToken}`]);
  assert.notEqual(secretAdd.status, 0);
  assert.ok(!secretAdd.stderr.includes(secretToken), "stderr must not echo secret");
});

test("open inbox items surface in Panorama Precisa de voce section, rail, summary, and JSON", async (t) => {
  const { cwd, memHome } = sandbox(t);
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = memHome;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
  });

  const now = Date.parse("2026-12-08T18:00:00.000Z");
  const item1 = addInboxItem({
    cwd,
    title: "Testar novo som de tiro",
    project: "mindblower",
    kind: "test",
    open: "npm test",
    from: "claude",
    now: now - 30 * 60 * 1000,
  }).item;

  const liveModel = await readLiveModel({
    cwd,
    now,
    claudeProbe: { failed: false, sessions: [] },
    codexProbe: { failed: false, sessions: [] },
    agyProbe: { status: null, ledger: null, error: "skip" },
    agyQuota: { raw: null, observedAtMs: null, error: "skip" },
    // Isola o teste da sonda de gastos em segundo plano (ela segura o cwd temporário no Windows).
    gastosProbe: { status: "missing_pathos", source: "sem-pathos", footerLabel: "sem pathos", fetchedAt: 0, durationMs: 0, report: null },
  });

  assert.equal(liveModel.hasSignal, true);
  assert.equal(liveModel.inbox.length, 1);
  assert.equal(liveModel.needs.total, 1);
  assert.equal(liveModel.needs.items[0].id, item1.id);

  const payload = buildDataPayload(liveModel);
  assert.equal(payload.signalPalette.day.signal, "#C84B1C");
  assert.match(payload.agoraHtml, /PRECISA DE VOCÊ/);
  assert.match(payload.agoraHtml, /Testar novo som de tiro/);
  assert.match(payload.railHtml, /class="signal-rail-badge stop2go"[^>]*>1</);

  const panelHtml = renderPanelHtml(liveModel);
  const trilhoHtml = renderTrilhoHtml(liveModel);
  assert.match(panelHtml, /PRECISA DE VOCÊ/);
  assert.match(trilhoHtml, /PRECISA DE VOCÊ/);

  const summary = formatPanoramaSummary(liveModel);
  assert.match(summary, /Precisa de voce \(1\): Testar novo som de tiro \[mindblower\]/);

  // Multiple inbox items render the list view and (+N) summary.
  const item2 = addInboxItem({
    cwd,
    title: "Decidir icone do trilho",
    project: "pathos",
    kind: "decide",
    open: "https://example.com/ui",
    from: "codex",
    now: now - 10 * 60 * 1000,
  }).item;
  const multiModel = buildModel(
    {
      status: { enrolled: false, project: null, records: [] },
      decisions: { decisions: [] },
      inbox: listInbox({ now }),
    },
    { now, ...quotaHelpers }
  );
  assert.equal(multiModel.inbox.length, 2);
  assert.match(renderPanelHtml(multiModel), /2 na fila/);
  assert.match(renderPanelHtml(multiModel), /Decidir icone do trilho/);
  assert.match(formatPanoramaSummary(multiModel), /Precisa de voce \(2\): Testar novo som de tiro \[mindblower\] \(\+1\)/);
  dropInboxItem(item2.id, { now });

  // Closing the item clears it from Panorama signal.
  doneInboxItem(item1.id, { now });
  const clearedModel = buildModel(
    {
      status: { enrolled: false, project: null, records: [] },
      decisions: { decisions: [] },
      inbox: listInbox({ now }),
    },
    { now, ...quotaHelpers }
  );
  assert.equal(clearedModel.hasSignal, false);
  assert.equal(clearedModel.inbox.length, 0);
  assert.doesNotMatch(renderPanelHtml(clearedModel), /PRECISA DE VOCÊ/);
});
