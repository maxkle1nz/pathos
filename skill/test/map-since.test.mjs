import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "pathos-map-since-"));
const root = join(temp, "repos");
const main = join(root, "mainline");
const side = join(root, "sideline");
const env = { ...process.env, PATHOS_MEMORY_HOME: join(temp, "catalog"), GIT_NO_LAZY_FETCH: "1" };
const project = "since-example";
const manifest = join(temp, "map.yml");
let base, shared, mainChange, sideChange, empty, merge, closedFinding, newFinding;

function run(program, args, cwd = main, extraEnv = {}) {
  return execFileSync(program, args, {
    windowsHide: true, cwd, env: { ...env, ...extraEnv }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

const pathos = (...args) => run(process.execPath, [cli, ...args]);
const git = (cwd, ...args) => run("git", args, cwd);
const since = (...args) => pathos("map", "since", ...args, "--project", project);
const json = (...args) => JSON.parse(since(...args, "--json"));
const at = (day) => `2024-01-${day}T00:00:00Z`;

function commit(cwd, day, subject) {
  git(cwd, "add", ".");
  run("git", ["-c", "user.name=Since Test", "-c", "user.email=since@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "--allow-empty", "-m", subject], cwd, { GIT_AUTHOR_DATE: at(day), GIT_COMMITTER_DATE: at(day) });
  return git(cwd, "rev-parse", "HEAD");
}

before(() => {
  mkdirSync(join(main, "src"), { recursive: true });
  mkdirSync(join(main, "tools", "scripts"), { recursive: true });
  git(main, "init", "--initial-branch=main");
  writeFileSync(join(main, "src", "main.c"), "base\n");
  writeFileSync(join(main, "tools", "scripts", "run"), "base\n");
  base = commit(main, "01", "Base");
  git(main, "tag", "base-release", base);
  writeFileSync(join(main, "src", "main.c"), "shared\n");
  shared = commit(main, "02", "Shared change");
  git(main, "clone", "--no-local", main, side);
  git(side, "checkout", "-b", "feature/side");
  git(main, "tag", "main-only", shared);
  writeFileSync(join(main, "src", "extra.c"), "main\n");
  mainChange = commit(main, "03", "Main change");
  empty = commit(main, "04", "Empty commit");
  const tree = git(main, "rev-parse", "HEAD^{tree}");
  merge = run("git", ["-c", "user.name=Since Test", "-c", "user.email=since@example.invalid", "commit-tree",
    tree, "-p", empty, "-p", shared, "-m", "Merge excluded"], main, { GIT_AUTHOR_DATE: at("05"), GIT_COMMITTER_DATE: at("05") });
  git(main, "update-ref", "refs/heads/main", merge);
  writeFileSync(join(side, "tools", "scripts", "run"), "side\n");
  sideChange = commit(side, "04", `Side change in ${side}`);
  writeFileSync(manifest, `
projeto: ${project}
linhas:
  mainline: { ramo: main, estado: viva, papel: tronco }
  sideline: { ramo: feature/side, estado: viva, destino: main }
unidades:
  tools/scripts: { papel: build }
privacidade: privado
`);
  pathos("memory", "init", project);
  const created = JSON.parse(pathos("memory", "decide", "Decision created", "--id", "new-decision", "--project", project, "--json"));
  const oldDecision = JSON.parse(pathos("memory", "decide", "Decision closed", "--id", "old-decision", "--project", project, "--json"));
  closedFinding = JSON.parse(pathos("found", "Old finding", "--severity", "media", "--project", project, "--json")).finding.id;
  pathos("found", "triage", closedFinding, "descartar");
  newFinding = JSON.parse(pathos("found", "New finding", "--severity", "baixa", "--project", project, "--json")).finding.id;
  const db = new DatabaseSync(join(env.PATHOS_MEMORY_HOME, "state.sqlite"));
  try {
    const changeDate = db.prepare("UPDATE events SET payload=json_set(payload, '$.at', ?) WHERE revision=?");
    changeDate.run(at("02"), created.revision);
    changeDate.run(at("01"), oldDecision.revision);
    db.prepare("INSERT INTO events(project, revision, payload) VALUES (?, ?, ?)").run(project, "fixture-close",
      JSON.stringify({ ...oldDecision, revision: "fixture-close", parents: [oldDecision.revision], state: "superseded", at: at("03") }));
    db.prepare("UPDATE findings SET created_at=?, updated_at=? WHERE id=?").run(at("01"), at("03"), closedFinding);
    db.prepare("UPDATE findings SET created_at=?, updated_at=? WHERE id=?").run(at("02"), at("02"), newFinding);
  } finally {
    db.close();
  }
  const missions = join(env.PATHOS_MEMORY_HOME, "missions");
  const archive = join(missions, "archive");
  mkdirSync(archive, { recursive: true });
  writeFileSync(join(archive, "build.json"), JSON.stringify({
    id: "build", workspace: side, archivedAt: at("03"), finalState: "DONE",
    filesTouched: ["src/main.c", "tools/scripts/run"], filesTouchedTotal: 501,
  }));
  writeFileSync(join(missions, "checked.json"), JSON.stringify({
    id: "checked", workspace: main, completedAt: at("03"), filesTouched: ["src/main.c"],
  }));
  writeFileSync(join(archive, "other.json"), JSON.stringify({
    id: "other", workspace: temp, archivedAt: at("03"), finalState: "DONE",
  }));
  pathos("map", "build", "--root", root, "--manifest", manifest, "--project", project);
});

after(() => rmSync(temp, { recursive: true, force: true }));

test("tag range deduplicates shared commits, honors units and destination, and omits merges", () => {
  const result = json("base-release");
  assert.equal(result.totals.commits, 4);
  assert.deepEqual(result.lines.map(({ id, commits, destination }) => [id, commits, destination]),
    [["mainline", 3, null], ["sideline", 2, "main"]]);
  assert.deepEqual(new Set(result.commits.map(({ sha }) => sha)), new Set([shared, mainChange, empty, sideChange]));
  assert.ok(!result.commits.some(({ sha }) => sha === merge));
  assert.deepEqual(result.commits.find(({ sha }) => sha === shared).lines, ["mainline", "sideline"]);
  assert.deepEqual(result.commits.find(({ sha }) => sha === sideChange).units, ["tools/scripts"]);
  assert.deepEqual(result.commits.find(({ sha }) => sha === empty).units, [null]);
  assert.match(result.commits.find(({ sha }) => sha === sideChange).subject, /caminho privado/);
});

test("date interval is inclusive in UTC and selects historical catalog records", () => {
  const result = json("2024-01-02", "--until", "2024-01-03");
  assert.deepEqual(result.commits.map(({ sha }) => sha), [mainChange, shared]);
  assert.deepEqual(result.missions.find(({ id }) => id === "build"), {
    id: "build", state: "DONE", date: at("03"), filesTouchedTotal: 501, units: ["src", "tools/scripts"], unitsPartial: true,
  });
  assert.equal(result.missions.find(({ id }) => id === "checked").filesTouchedTotal, 1);
  assert.equal(result.totals.missions, 2);
  assert.deepEqual(result.decisions.map(({ id, createdAt, closedAt }) => [id, createdAt, closedAt]),
    [["new-decision", at("02"), null], ["old-decision", null, at("03")]]);
  assert.deepEqual(result.findings.map(({ id, createdAt, closedAt }) => [id, createdAt, closedAt]),
    [[closedFinding, null, at("03")], [newFinding, at("02"), null]]);
});

test("upper ref caps each line at its common history and a missing ref leaves other lines usable", () => {
  const capped = json("base-release", "--until", "main-only");
  assert.deepEqual(capped.commits.map(({ sha }) => sha), [shared]);
  assert.equal(capped.lines[1].commits, null);
  const cappedOnBoth = json("base-release", "--until", shared);
  assert.deepEqual(cappedOnBoth.commits[0].lines, ["mainline", "sideline"]);
  const missing = json("main-only");
  assert.equal(missing.totals.commits, 2);
  assert.equal(missing.lines[1].commits, null);
  assert.match(missing.warnings.join("\n"), /sideline: ref main-only não resolve nesta linha/);
});

test("text budget preserves all five summary lines and discloses the cut", () => {
  const full = since("base-release");
  const short = since("base-release", "--budget", "1");
  assert.deepEqual(short.split("\n").slice(0, 5), full.split("\n").slice(0, 5));
  assert.match(short, /\n\+\d+ omitidos$/);
  assert.doesNotMatch(short, /Shared change/);
});

test("an absent map still reports dated catalog records", () => {
  const unmapped = join(temp, "unmapped");
  mkdirSync(unmapped);
  run(process.execPath, [cli, "memory", "init", "no-map"], unmapped);
  writeFileSync(join(env.PATHOS_MEMORY_HOME, "missions", "archive", "unmapped.json"), JSON.stringify({
    id: "unmapped", workspace: unmapped, archivedAt: at("03"), finalState: "DONE", filesTouched: ["script.sh"],
  }));
  pathos("found", "Found with no map", "--severity", "media", "--project", "no-map");
  const result = JSON.parse(pathos("map", "since", "2020-01-01", "--project", "no-map", "--json"));
  assert.equal(result.totals.commits, null);
  assert.equal(result.totals.findings, 1);
  assert.equal(result.totals.missions, 1);
  assert.equal(result.missions[0].filesTouchedTotal, 1);
  assert.equal(result.missions[0].units, null);
  assert.match(result.warnings.join("\n"), /Mapa ausente/);
});

test("a moved live HEAD is reported and included without rebuilding the map", () => {
  const later = commit(main, "06", "After map build");
  const result = json(base);
  assert.ok(result.commits.some(({ sha }) => sha === later));
  assert.match(result.warnings.join("\n"), /mainline: mapa defasado/);
});
