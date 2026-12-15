import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { catalogCommand } from "../bin/janitor-catalog.mjs";

const read = path => readFileSync(path, "utf8");

function setup(t) {
  const base = mkdtempSync(join(realpathSync(tmpdir()), "janitor-catalog-"));
  const home = join(base, "private");
  for (const [name, value] of Object.entries({ PATHOS_MEMORY_HOME: base, PATHOS_JANITOR_HOME: home })) {
    const prior = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (prior === undefined) delete process.env[name];
      else process.env[name] = prior;
    });
  }
  const db = new DatabaseSync(join(base, "state.sqlite"));
  db.exec("CREATE TABLE projects(slug TEXT PRIMARY KEY, locator TEXT); CREATE TABLE workspaces(project TEXT,locator TEXT)");
  t.after(() => db.close());
  const enroll = (slug, path) => db.prepare("INSERT OR REPLACE INTO projects VALUES (?,?)").run(slug, path);
  const alias = (slug, path) => db.prepare("INSERT INTO workspaces VALUES (?,?)").run(slug, path);
  const project = name => {
    const root = join(base, name);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "README.md"), "local");
    return root;
  };
  const lines = [];
  t.mock.method(console, "log", text => lines.push(JSON.parse(text)));
  const run = async (action, code = 0) => {
    const size = lines.length;
    assert.equal(await catalogCommand(action), code, JSON.stringify(lines.at(-1)));
    assert.equal(lines.length, size + 1);
    return lines.at(-1);
  };
  return { base, home, catalog: join(home, "catalog.json"), enroll, alias, project, run, lines };
}

test("enable selects only distinct, local, safe leaf roots and their workspace aliases", async t => {
  const { base, home, catalog, enroll, alias, project, run } = setup(t);
  const root = project("group/one");
  const second = project("group/two");
  const linked = join(base, "link");
  symlinkSync(root, linked, "junction");
  enroll("group", join(base, "group"));
  enroll("one", join(root, ".git"));
  alias("one", second);
  enroll("volume", parse(base).root);
  enroll("home", homedir());
  enroll("network", "//invalid.example/share");
  enroll("z-duplicate", root);
  enroll("link", linked);
  enroll("relative", "../relative");
  enroll("missing", join(base, "missing"));
  assert.equal((await run("status")).enabled, false);
  assert.equal(existsSync(home), false);
  const result = await run("enable");
  assert.equal(result.enabled, true);
  assert.deepEqual(result.indexes.map(({ slug, root }) => ({ slug, root })), [
    { slug: "one", root }, { slug: "one", root: second },
  ]);
  assert.deepEqual(JSON.parse(read(catalog)).roots, [{ slug: "one", root }, { slug: "one", root: second }]);
  assert.deepEqual(result.skipped.map(row => row.reason).sort(),
    ["broad", "broad", "duplicate", "missing", "non-local", "non-local", "parent", "unsafe-or-inaccessible"]);
  assert.ok(result.indexes.every(row => row.changed && row.count === 1 && existsSync(row.path)));
  assert.deepEqual(readdirSync(root), ["README.md"]);
  assert.deepEqual(readdirSync(second), ["README.md"]);
});

test("status is read-only, refresh needs both the approved slug and directory, re-enable replaces the snapshot", async t => {
  const { catalog, project, enroll, alias, run } = setup(t);
  const root = project("one");
  enroll("one", root);
  const { path } = (await run("enable")).indexes[0];
  const snapshot = read(catalog);
  const old = read(path);
  writeFileSync(join(root, "change.md"), "new");
  assert.equal((await run("status")).indexes[0].changed, true);
  assert.equal(read(path), old);
  assert.equal((await run("refresh")).indexes[0].changed, true);
  assert.notEqual(read(path), old);
  assert.equal((await run("refresh")).indexes[0].changed, false);
  enroll("one", project("moved"));
  alias("one", project("alias"));
  enroll("other", root);
  const result = await run("refresh");
  assert.equal(result.indexes.length, 0);
  assert.ok(result.skipped.some(s => s.reason === "no-longer-enrolled"));
  assert.equal(read(catalog), snapshot);
  assert.equal((await run("enable")).indexes.length, 3);
  assert.equal((await run("disable")).enabled, false);
  assert.equal((await run("refresh")).indexes.length, 0);
  assert.ok(existsSync(path));
  assert.equal(JSON.parse(read(catalog)).enabled, false);
});

test("a new nested project suspends an authorized parent, and conflict in one index leaves the others usable", async t => {
  const { project, enroll, run } = setup(t);
  enroll("a", project("a"));
  enroll("b", project("b"));
  enroll("c", project("c"));
  const [first] = (await run("enable")).indexes;
  writeFileSync(first.path, "manual");
  enroll("new", join(first.root, "..", "b", "missing"));
  const result = await run("refresh", 2);
  assert.equal(result.errors[0].slug, "a");
  assert.deepEqual(result.indexes.map(row => row.slug), ["c"]);
  assert.equal(read(first.path), "manual");
  assert.ok(result.skipped.some(s => s.slug === "b" && s.reason === "parent"));
});

test("linked or overlapping private directories and linked catalog files cannot authorize writes", async t => {
  const { base, home, catalog, project, enroll, run } = setup(t);
  const root = project("one");
  enroll("one", root);
  process.env.PATHOS_JANITOR_HOME = join(root, "unsafe");
  await run("enable", 2);
  process.env.PATHOS_JANITOR_HOME = join(base, "linked");
  symlinkSync(root, process.env.PATHOS_JANITOR_HOME, "junction");
  await run("enable", 2);
  process.env.PATHOS_JANITOR_HOME = home;
  mkdirSync(home);
  linkSync(join(root, "README.md"), catalog);
  await run("enable", 2);
  assert.deepEqual(readdirSync(root), ["README.md"]);
  assert.equal(read(catalog), "local");
});

test("watch refreshes immediately, waits 60 seconds and exits after disable", async t => {
  const { project, enroll, run, lines } = setup(t);
  const root = project("one");
  enroll("one", root);
  const { path } = (await run("enable")).indexes[0];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  writeFileSync(join(root, "change.md"), "new");
  const watching = catalogCommand("watch");
  assert.match(read(path), /change\.md/);
  writeFileSync(join(root, "second.md"), "new");
  t.mock.timers.tick(59_999);
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(read(path), /second\.md/);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(read(path), /second\.md/);
  await run("disable");
  t.mock.timers.tick(60_000);
  assert.equal(await watching, 0);
  assert.equal(lines.at(-1).enabled, false);
});
