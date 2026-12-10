import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { clearProjectForCwdCache, projectForCwd } from "../bin/memory.mjs";

const CLI = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));

function box(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "pathos-projects-")));
  const home = join(base, "memory");
  mkdirSync(home);
  const previous = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = home;
  clearProjectForCwdCache();
  t.after(() => {
    if (previous === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = previous;
    clearProjectForCwdCache();
    rmSync(base, { recursive: true, force: true });
  });
  const git = (cwd, args) => {
    const run = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  };
  const repo = (name) => {
    const dir = join(base, name);
    mkdirSync(dir);
    git(dir, ["init", "-q"]);
    writeFileSync(join(dir, "a.txt"), "a");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-q", "-m", "init"]);
    return dir;
  };
  const cli = (cwd, ...args) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env: { ...process.env, PATHOS_MEMORY_HOME: home } });
  return { base, home, git, repo, cli };
}

test("projects list reports slug, roots, enrolled, lastEventAt and records for 3 projects and one worktree", (t) => {
  const b = box(t);
  const [one, two, three] = ["one", "two", "three"].map(b.repo);
  for (const [dir, slug] of [[one, "alpha"], [two, "beta"], [three, "gamma"]]) {
    assert.equal(b.cli(dir, "memory", "init", slug).status, 0);
  }
  const record = join(b.base, "rec.json");
  writeFileSync(record, JSON.stringify({ id: "r1", kind: "decision", state: "approved", origin: "codex", title: "t" }));
  assert.equal(b.cli(one, "memory", "record", "--file", record).status, 0, "record must succeed");
  const linked = join(b.base, "linked");
  b.git(one, ["worktree", "add", "-q", "-b", "side", linked]);

  const listed = b.cli(b.base, "projects", "list", "--json");
  assert.equal(listed.status, 0, listed.stderr);
  const rows = JSON.parse(listed.stdout);
  assert.deepEqual(rows.map((row) => row.slug), ["alpha", "beta", "gamma"]);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row), ["slug", "roots", "enrolled", "lastEventAt", "records"]);
    assert.equal(row.enrolled, true);
    assert.equal(row.roots.length, 1);
  }
  assert.equal(rows[0].records, 1);
  assert.match(rows[0].lastEventAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(rows[1].records, 0);
  assert.equal(rows[1].lastEventAt, null);

  const text = b.cli(b.base, "projects", "list");
  assert.match(text.stdout, /alpha .*1 records/);
  assert.equal(b.cli(b.base, "projects", "--help").status, 0);
  assert.match(b.cli(b.base, "projects", "--help").stdout, /pathos projects list \[--json\]/);
  assert.equal(b.cli(b.base, "projects", "nope").status, 1);

  // Resolution: main checkout and its worktree map to the same project; an unrelated folder maps to none.
  process.env.PATHOS_MEMORY_HOME = b.home;
  assert.equal(projectForCwd(one), "alpha");
  assert.equal(projectForCwd(linked), "alpha");
  assert.equal(projectForCwd(two), "beta");
  assert.equal(projectForCwd(b.base), null);
});

test("projects list on an empty catalog is an empty array and never creates state.sqlite", (t) => {
  const b = box(t);
  const run = b.cli(b.base, "projects", "list", "--json");
  assert.equal(run.status, 0);
  assert.deepEqual(JSON.parse(run.stdout), []);
  assert.equal(spawnSync("node", ["-e", "process.exit(require('fs').existsSync(process.argv[1])?1:0)", join(b.home, "state.sqlite")]).status, 0);
});

test("projectForCwd resolves a cwd once: a hit survives the folder vanishing, a miss is retried after enrolling", (t) => {
  const b = box(t);
  const dir = b.repo("solo");
  assert.equal(projectForCwd(dir), null);
  assert.equal(b.cli(dir, "memory", "init", "solo").status, 0);
  // The miss is cached briefly (other processes can enroll), so this process forgets it explicitly, as memory init does.
  clearProjectForCwdCache();
  assert.equal(projectForCwd(dir), "solo");
  rmSync(dir, { recursive: true, force: true });
  assert.equal(projectForCwd(dir), "solo", "served from the cache without touching git");
});
