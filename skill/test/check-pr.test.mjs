import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkPr, extractRouterCommands } from "../../scripts/check-pr.mjs";

const checkPrScript = fileURLToPath(new URL("../../scripts/check-pr.mjs", import.meta.url));
const realRouterPath = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));

const BASE_ROUTER = `function help() {
  console.log(\`PATHOS

Usage:
  pathos status [--json]
  pathos usage <sample|report>
\`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const [command, subcommand] = args._;
  if (!command || command === "help" || args.help) return help();
  if (command === "status") return;
  if (command === "usage") return;
}

main();
`;

const BASE_MANUAL = `# PATHOS field manual

- \`pathos status --json\` prints status.
- \`pathos usage report\` prints usage.
`;

function git(repo, ...args) {
  const res = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function writeRepoFile(repo, relPath, content) {
  const full = join(repo, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function commitAll(repo, message) {
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", message);
}

function createFixtureRepo(t, extraFiles = {}) {
  const root = mkdtempSync(join(tmpdir(), "pathos-check-pr-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  writeRepoFile(root, "README.md", "# PATHOS\n");
  writeRepoFile(root, "README.pt-BR.md", "# PATHOS\n");
  writeRepoFile(root, "skill/bin/pathos.mjs", BASE_ROUTER);
  writeRepoFile(root, "skill/PATHOS.md", BASE_MANUAL);
  for (const [relPath, content] of Object.entries(extraFiles)) {
    writeRepoFile(root, relPath, content);
  }
  commitAll(root, "base");
  git(root, "checkout", "-q", "-b", "feat/test");
  return root;
}

test("README sync fails when only one README changes and passes when both change", (t) => {
  const repo = createFixtureRepo(t);
  writeRepoFile(repo, "README.md", "# PATHOS\n\nUpdated English.\n");
  commitAll(repo, "only en");

  const failEn = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(failEn.ok, false);
  assert.match(failEn.errors.join("\n"), /README\.pt-BR\.md/);

  writeRepoFile(repo, "README.pt-BR.md", "# PATHOS\n\nUpdated Portuguese.\n");
  commitAll(repo, "sync pt");

  const passBoth = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(passBoth.ok, true, passBoth.errors.join("\n"));
});

test("README sync fails when only README.pt-BR.md changes", (t) => {
  const repo = createFixtureRepo(t);
  writeRepoFile(repo, "README.pt-BR.md", "# PATHOS\n\nSomente PT.\n");
  commitAll(repo, "only pt");

  const res = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(res.ok, false);
  assert.match(res.errors.join("\n"), /README\.md/);
});

test("skill/bin/*.mjs change requires skill/test/ update", (t) => {
  const repo = createFixtureRepo(t);
  writeRepoFile(repo, "skill/bin/helper.mjs", "export const x = 1;\n");
  commitAll(repo, "bin without test");

  const fail = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(fail.ok, false);
  assert.match(fail.errors.join("\n"), /skill\/test\//);

  writeRepoFile(repo, "skill/test/helper.test.mjs", "// test\n");
  commitAll(repo, "add test");

  const pass = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(pass.ok, true, pass.errors.join("\n"));
});

test("new router command in skill/bin/pathos.mjs fails without skill/PATHOS.md mention and passes once documented", (t) => {
  const repo = createFixtureRepo(t);
  const updatedRouter = BASE_ROUTER
    .replace("  pathos usage <sample|report>", "  pathos usage <sample|report|pace>\n  pathos doctor [--json]")
    .replace('  if (command === "status") return;', '  if (command === "status") return;\n  if (command === "doctor") return;');
  writeRepoFile(repo, "skill/bin/pathos.mjs", updatedRouter);
  writeRepoFile(repo, "skill/test/router.test.mjs", "// test\n");
  commitAll(repo, "add undocumented commands");

  const fail = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(fail.ok, false);
  assert.match(fail.errors.join("\n"), /pathos doctor/);
  assert.match(fail.errors.join("\n"), /pathos usage pace/);

  writeRepoFile(
    repo,
    "skill/PATHOS.md",
    `${BASE_MANUAL}- \`pathos doctor --json\` checks setup.\n- \`pathos usage pace\` checks quota pace.\n`,
  );
  commitAll(repo, "document commands in PATHOS.md");

  const pass = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(pass.ok, true, pass.errors.join("\n"));
});

test("forbidden .agent/ files in diff fail check-pr", (t) => {
  const repo = createFixtureRepo(t);
  writeRepoFile(repo, ".agent/BRIEF-secret.md", "# Private brief\n");
  commitAll(repo, "accidentally commit agent brief");

  const res = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(res.ok, false);
  assert.match(res.errors.join("\n"), /\.agent\//);
});

test("forbidden local paths in added diff fail while pre-existing paths in base are ignored", (t) => {
  const winUser = ["C:", "Users", "sample", "work"].join("/");
  const macUser = ["", "Users", "sample", "work"].join("/");
  const projDir = ["D:", "Projects", "secret"].join("/");

  const repo = createFixtureRepo(t, {
    "legacy.txt": `Pre-existing ${winUser} line.\n`,
  });

  // Unrelated change should pass even though legacy.txt on base contains winUser.
  writeRepoFile(repo, "notes.md", "Clean change.\n");
  commitAll(repo, "clean change");
  const clean = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(clean.ok, true, clean.errors.join("\n"));

  // Adding forbidden paths in diff must fail for all three patterns.
  writeRepoFile(repo, "bad-win.txt", `path=${winUser}\n`);
  writeRepoFile(repo, "bad-mac.txt", `path=${macUser}\n`);
  writeRepoFile(repo, "bad-proj.txt", `path=${projDir}\n`);
  commitAll(repo, "add forbidden local paths");

  const res = checkPr({ base: "main", head: "HEAD", cwd: repo });
  assert.equal(res.ok, false);
  const combined = res.errors.join("\n");
  assert.match(combined, /bad-win\.txt/);
  assert.match(combined, /bad-mac\.txt/);
  assert.match(combined, /bad-proj\.txt/);
});

test("more than 800 added lines emits a warning and exits 0 via CLI", (t) => {
  const repo = createFixtureRepo(t);
  const bigContent = Array.from({ length: 820 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  writeRepoFile(repo, "docs/large.txt", bigContent);
  commitAll(repo, "large diff");

  const cli = spawnSync(process.execPath, [checkPrScript, "--base", "main"], {
    cwd: repo,
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /WARNING:.*820 lines/);
  assert.match(cli.stdout, /PR hygiene ok/);
});

test("extractRouterCommands parses real skill/bin/pathos.mjs cleanly", () => {
  const source = readFileSync(realRouterPath, "utf8");
  const parsed = extractRouterCommands(source);
  for (const cmd of ["status", "handoff", "memory", "usage", "mission", "panorama", "agent", "custodian"]) {
    assert.ok(parsed.topLevel.has(cmd), `missing top-level command ${cmd}`);
  }
  assert.ok(parsed.subcommands.get("usage")?.has("pace"));
  assert.ok(parsed.subcommands.get("usage")?.has("models"));
  assert.ok(parsed.subcommands.get("usage")?.has("rates"));
  assert.ok(parsed.subcommands.get("memory")?.has("idea"));
  assert.ok(parsed.subcommands.get("mission")?.has("start"));
});
