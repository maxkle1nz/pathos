import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FOUND_MISSION_CAP,
  listRoles,
  parseFoundFile,
  renewRoleForSession,
  ROLE_TTL_MS,
  setRole,
} from "../bin/found.mjs";
import { AGENT_RULES_TEMPLATE } from "../bin/pool.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("../bin/memory-hook.mjs", import.meta.url));
const NODE = process.execPath;
const NODE_ARGS = ["--disable-warning=ExperimentalWarning"];

function sandbox(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pathos-found-"))); // macOS: /var is a link to /private/var
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, "work");
  const memHome = join(base, "memory");
  mkdirSync(cwd, { recursive: true });
  const env = {
    ...process.env,
    PATHOS_MEMORY_HOME: memHome,
    LOCALAPPDATA: join(base, "appdata"),
    CLAUDE_CONFIG_DIR: join(base, "claude-home"),
    CODEX_HOME: join(base, "codex-home"),
  };
  for (const name of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID",
    "CODEX_SANDBOX", "ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID", "PATHOS_MISSION"]) {
    delete env[name];
  }
  execFileSync("git", ["init", "-q"], { cwd, env });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd, env });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd, env });
  writeFileSync(join(cwd, "README.md"), "init\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd, env });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd, env });
  const run = (args) => spawnSync(NODE, [...NODE_ARGS, CLI, ...args], { cwd, env, encoding: "utf8" });
  const ok = (args) => {
    const res = run(args);
    assert.equal(res.status, 0, `${args.join(" ")}\nstderr: ${res.stderr}\nstdout: ${res.stdout}`);
    return res.stdout;
  };
  const json = (args) => JSON.parse(ok([...args, "--json"]));
  const hook = (client, payload) => execFileSync(NODE, [...NODE_ARGS, HOOK, client], {
    env, encoding: "utf8", input: JSON.stringify(payload),
  });
  return { base, cwd, memHome, env, run, ok, json, hook };
}

function withHome(home, fn) {
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = home;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
  }
}

test("role set/list/clear records the delegator per project", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  const set = box.json(["role", "set", "delegador", "--session", "sess-1", "--client", "claude"]);
  assert.equal(set.role.project, "demo");
  assert.equal(set.role.role, "delegador");
  assert.equal(set.role.session, "sess-1");
  assert.equal(set.role.client, "claude");
  assert.equal(set.role.expired, false);

  box.json(["role", "set", "delegador", "--project", "mindblower", "--client", "codex"]);
  const list = box.json(["role", "list"]);
  assert.deepEqual(list.roles.map((role) => role.project), ["demo", "mindblower"]);
  assert.match(box.ok(["role", "list", "--project", "demo"]), /demo · delegador · claude sess-1/);

  const cleared = box.json(["role", "clear", "--project", "mindblower"]);
  assert.equal(cleared.cleared, 1);
  assert.deepEqual(box.json(["role", "list"]).roles.map((role) => role.project), ["demo"]);

  const bad = box.run(["role", "set", "chefe"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown role "chefe"/);
  const badClient = box.run(["role", "set", "delegador", "--client", "gemini"]);
  assert.equal(badClient.status, 1);
  assert.match(badClient.stderr, /Invalid --client/);
});

test("role expires 24 h after the last renewal and only its own session renews it", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  withHome(box.memHome, () => {
    const start = Date.parse("2026-12-09T10:00:00Z");
    setRole({ project: "demo", session: "sess-1", client: "claude", now: start });
    assert.equal(listRoles({ now: start + ROLE_TTL_MS - 1000 }).roles.length, 1);
    assert.equal(listRoles({ now: start + ROLE_TTL_MS + 1000 }).roles.length, 0);
    assert.equal(listRoles({ now: start + ROLE_TTL_MS + 1000, all: true }).roles[0].expired, true);

    // Another session does not renew; the role's own session does.
    assert.equal(renewRoleForSession({ cwd: box.cwd, client: "claude", session: "other", now: start + 20 * 3600e3 }), null);
    const renewed = renewRoleForSession({ cwd: box.cwd, client: "claude", session: "sess-1", now: start + 20 * 3600e3 });
    assert.deepEqual(renewed, { project: "demo", roles: ["delegador"] });
    assert.equal(listRoles({ now: start + ROLE_TTL_MS + 1000 }).roles.length, 1);

    // An expired role is never revived by a session start.
    const later = start + 20 * 3600e3 + ROLE_TTL_MS + 1000;
    assert.equal(renewRoleForSession({ cwd: box.cwd, client: "claude", session: "sess-1", now: later }), null);
  });
});

test("SessionStart hook renews the delegator role and shows open findings", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  const hourAgo = Date.now() - 3600e3;
  const set = withHome(box.memHome, () => setRole({ project: "demo", session: "sess-h", client: "antigravity", now: hourAgo }));
  box.ok(["found", "crash ao abrir menu", "--severity", "baixa"]);
  box.ok(["found", "build quebra sem env", "--severity", "alta"]);
  const out = box.hook("antigravity", { hook_event_name: "SessionStart", conversationId: "sess-h", workspacePaths: [box.cwd] });
  const context = JSON.parse(out).injectSteps[0].systemMessage.systemMessage;
  assert.match(context, /# PATHOS · Achados abertos \(2\)\n· alta \[fnd-2\] build quebra sem env\n· baixa \[fnd-1\] crash ao abrir menu/);
  const after = box.json(["role", "list"]).roles[0];
  assert.equal(after.client, "agy");
  assert.ok(Date.parse(after.at) > Date.parse(set.role.at) + 3000e3, `renewed at ${after.at}`);
});

test("found records data with cap, no duplicates and a target project", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "pathos"]);
  const first = box.json(["found", "build falha sem VITE_BASE", "--severity", "media", "--mission", "m1", "--from", "codex"]);
  assert.equal(first.duplicate, false);
  assert.equal(first.finding.id, "fnd-1");
  assert.equal(first.finding.project, "pathos");
  assert.equal(first.finding.from, "codex");

  // Same text (case and spacing aside) while open is not repeated and does not count again.
  const dup = box.json(["found", "Build  falha sem VITE_BASE", "--severity", "media", "--mission", "m1"]);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.finding.id, "fnd-1");

  // Another project: the PATHOS agent reports a Mindblower bug to mindblower.
  const other = box.json(["found", "deploy sem rollback", "--severity", "baixa", "--project", "mindblower", "--mission", "m1"]);
  assert.equal(other.finding.project, "mindblower");
  assert.equal(box.json(["found", "list", "--project", "mindblower"]).total, 1);
  assert.equal(box.json(["found", "list"]).total, 1, "default list is the current folder's project");

  for (let i = 3; i <= FOUND_MISSION_CAP; i += 1) box.ok(["found", `achado ${i}`, "--severity", "baixa", "--mission", "m1"]);
  const sixth = box.run(["found", "achado seis", "--severity", "baixa", "--mission", "m1"]);
  assert.equal(sixth.status, 1);
  assert.match(sixth.stderr, /already has 5 findings \(the cap\)/);
  assert.equal(box.json(["found", "list", "--mission", "m1"]).total, FOUND_MISSION_CAP);

  // The mission can also come from PATHOS_MISSION (set by pool run --mission).
  const viaEnv = spawnSync(NODE, [...NODE_ARGS, CLI, "found", "outro", "--severity", "baixa"], {
    cwd: box.cwd, env: { ...box.env, PATHOS_MISSION: "m1" }, encoding: "utf8",
  });
  assert.equal(viaEnv.status, 1);
  assert.match(viaEnv.stderr, /the cap/);

  const missing = box.run(["found", "sem severidade"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /--severity/);
  const loose = box.run(["found", "duas", "palavras", "--severity", "baixa"]);
  assert.equal(loose.status, 1);
  assert.match(loose.stderr, /one quoted text/);
});

test("a finding's file is never a command and never opened", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  writeFileSync(join(box.cwd, "deploy.ps1"), "Write-Host hi\n", "utf8");
  const script = box.json(["found", "deploy.ps1 apaga dist", "--severity", "alta", "--file", "deploy.ps1:4"]);
  assert.equal(script.finding.fileExists, true);
  assert.equal(script.finding.file, join(box.cwd, "deploy.ps1"));
  assert.equal(script.finding.line, 4);

  // High severity opens a review item with no target: the script stays text in the title.
  const inbox = box.json(["inbox", "list"]);
  assert.equal(inbox.items.length, 1);
  assert.equal(inbox.items[0].kind, "review");
  assert.equal(inbox.items[0].project, "demo");
  assert.equal(inbox.items[0].open, "");
  assert.equal(inbox.items[0].openKind, "");
  assert.match(inbox.items[0].title, /^\[achado alta\] deploy\.ps1 apaga dist \(.*deploy\.ps1:4\)$/);
  assert.equal(script.finding.inbox, inbox.items[0].id);
  const opened = box.run(["inbox", "open", inbox.items[0].id]);
  assert.equal(opened.status, 1);
  assert.match(opened.stderr, /has no --open target/);

  // A missing file and a shell-looking value are kept as plain text.
  const ghost = box.json(["found", "rodar isto", "--severity", "media", "--file", "rm -rf / && calc.exe"]);
  assert.equal(ghost.finding.fileExists, false);
  assert.equal(ghost.finding.file, "rm -rf / && calc.exe");
  assert.equal(ghost.finding.line, null);
  assert.equal(box.json(["inbox", "list"]).items.length, 1, "only alta reaches the inbox");

  assert.deepEqual(parseFoundFile("nao/existe.ts:9", box.cwd), { file: "nao/existe.ts:9", line: null, fileExists: false });
  assert.deepEqual(parseFoundFile(undefined, box.cwd), { file: "", line: null, fileExists: false });
});

test("high findings go to the target project's inbox", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "pathos"]);
  box.ok(["found", "crash no boss final", "--severity", "alta", "--project", "mindblower"]);
  assert.equal(box.json(["inbox", "list", "--project", "mindblower"]).items.length, 1);
  assert.equal(box.json(["inbox", "list", "--project", "pathos"]).items.length, 0);
});

test("triage closes the finding and its inbox item", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  box.ok(["found", "a", "--severity", "alta"]);
  box.ok(["found", "b", "--severity", "baixa"]);
  box.ok(["found", "c", "--severity", "media"]);
  assert.equal(box.json(["found", "triage", "fnd-1", "issue"]).finding.status, "issue");
  assert.equal(box.json(["inbox", "list"]).items.length, 0);
  assert.equal(box.json(["inbox", "list", "--all"]).items[0].status, "done");
  assert.equal(box.json(["found", "triage", "2", "descartar"]).finding.status, "descartado");
  assert.match(box.ok(["found", "triage", "fnd-3", "missao"]), /triado: \[fnd-3\] media .* missao/);

  const again = box.run(["found", "triage", "fnd-1", "missao"]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already triaged as issue/);
  const bad = box.run(["found", "triage", "fnd-2", "talvez"]);
  assert.equal(bad.status, 1);
  assert.equal(box.json(["found", "list", "--open"]).total, 0);
  assert.equal(box.json(["found", "list"]).total, 3);

  // A triaged text can be reported again.
  assert.equal(box.json(["found", "a", "--severity", "alta"]).duplicate, false);
});

test("resolved findings require a reference and remain visible outside open lists", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  for (let i = 1; i <= 3; i++) box.ok(["found", `fix ${i}`, "--severity", i === 1 ? "alta" : "baixa"]);
  for (const ref of [undefined, "abc123", "#0", "https://example.com/not-a-pr", "--bad"]) {
    const result = box.run(["found", "triage", "fnd-1", "resolvido", ...(ref === undefined ? [] : ["--ref", ref])]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /--ref/);
    assert.equal(box.json(["found", "list", "--open"]).total, 3);
  }
  for (const [id, ref] of [["fnd-1", "abcdef1"], ["fnd-2", "#83"], ["fnd-3", "https://github.com/example/repo/pull/123"]]) {
    const finding = box.json(["found", "triage", id, "resolvido", "--ref", ref]).finding;
    assert.equal(finding.status, "resolvido");
    assert.equal(finding.ref, ref);
  }
  assert.equal(box.json(["found", "list", "--open"]).total, 0);
  assert.deepEqual(box.json(["found", "list"]).findings.map((f) => f.ref), ["abcdef1", "#83", "https://github.com/example/repo/pull/123"]);
  assert.match(box.ok(["found", "list"]), /resolvido \(#83\)/);
  assert.equal(box.json(["inbox", "list"]).items.length, 0);
  assert.doesNotMatch(box.ok(["memory", "resume"]), /fix 1/);
});

test("a finding already sent to a mission or issue can still be resolved, a discarded one cannot", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  for (let i = 1; i <= 4; i++) box.ok(["found", `late fix ${i}`, "--severity", "baixa"]);
  box.ok(["found", "triage", "fnd-1", "missao"]);
  box.ok(["found", "triage", "fnd-2", "issue"]);
  box.ok(["found", "triage", "fnd-3", "descartar"]);
  const blocked = box.run(["found", "triage", "fnd-1", "issue"]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /already triaged as missao.*resolvido/);
  assert.equal(box.json(["found", "triage", "fnd-1", "resolvido", "--ref", "17c5254"]).finding.status, "resolvido");
  assert.equal(box.json(["found", "triage", "fnd-2", "resolvido", "--ref", "#83"]).finding.ref, "#83");
  const discarded = box.run(["found", "triage", "fnd-3", "resolvido", "--ref", "#83"]);
  assert.equal(discarded.status, 1);
  assert.match(discarded.stderr, /already triaged as descartado/);
  const again = box.run(["found", "triage", "fnd-1", "resolvido", "--ref", "#84"]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already triaged as resolvido/);
  assert.equal(box.json(["found", "list", "--open"]).total, 1);
});

test("memory resume lists open findings, highest first, at most 5 lines", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  for (const [text, severity] of [["b1", "baixa"], ["m1", "media"], ["a1", "alta"], ["b2", "baixa"], ["m2", "media"], ["a2", "alta"]]) {
    box.ok(["found", text, "--severity", severity]);
  }
  const resume = box.ok(["memory", "resume"]);
  const block = resume.slice(resume.indexOf("# PATHOS · Achados abertos")).trim().split("\n");
  assert.equal(block.length, 5);
  assert.equal(block[0], "# PATHOS · Achados abertos (6)");
  assert.match(block[1], /^· alta \[fnd-6\] a2$/);
  assert.match(block[2], /^· alta \[fnd-3\] a1$/);
  assert.match(block[3], /^· media \[fnd-5\] m2$/);
  assert.match(block[4], /^· media \[fnd-2\] m1 · \+2: pathos found list --open$/);
});

test("mission done shows the mission's findings and lists the high ones", (t) => {
  const box = sandbox(t);
  box.ok(["memory", "init", "demo"]);
  box.ok(["mission", "start", "--id", "m-done", "--workspace", box.cwd, "--agent", `codex:${process.pid}`, "--report", "REPORT.md"]);
  box.ok(["found", "bug de build", "--severity", "alta", "--mission", "m-done", "--file", "README.md:1"]);
  box.ok(["found", "doc velha", "--severity", "baixa", "--mission", "m-done"]);
  box.ok(["found", "fora", "--severity", "alta", "--mission", "outra"]);
  const res = box.run(["mission", "done", "m-done", "--force"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^mission m-done archived/m);
  assert.match(res.stdout, /^achados: 2$/m);
  assert.match(res.stdout, /^ {2}\[fnd-1\] alta · demo · bug de build · arquivo: .*README\.md:1 · missão m-done$/m);
  assert.doesNotMatch(res.stdout, /doc velha|fora/);

  box.ok(["mission", "start", "--id", "m-json", "--workspace", box.cwd, "--agent", `codex:${process.pid}`, "--report", "REPORT.md"]);
  const done = box.json(["mission", "done", "m-json", "--force"]);
  assert.deepEqual(done.findings, { count: 0, high: [] });
});

test("agent rules carry the found line and pool rules init writes it", (t) => {
  const box = sandbox(t);
  const reference = readFileSync(new URL("../references/agent-rules.md", import.meta.url), "utf8");
  assert.equal(AGENT_RULES_TEMPLATE, reference);
  assert.match(reference, /Achou algo fora da missão\? `pathos found "\.\.\." --severity .* --file .*` e volte à missão\./);
  box.ok(["pool", "rules", "init"]);
  assert.match(box.ok(["pool", "rules", "show"]), /pathos found/);
});
