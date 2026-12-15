import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseManifest, validateManifest } from "../bin/map-manifest.mjs";
import { locateMapFile } from "../bin/map-model.mjs";
import { mapView } from "../bin/map-view.mjs";

const cli = fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "pathos-map-"));
const root = join(temp, "repos");
const main = join(root, "game");
const release = join(root, "rc");
const other = join(root, "other");
const env = { ...process.env, PATHOS_MEMORY_HOME: join(temp, "catalog") };
const project = "map-example";
const manifestPath = join(temp, "map.yml");
let snapshot;

function run(program, args, cwd = temp) {
  return execFileSync(program, args, { cwd, env, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
const git = (cwd, ...args) => run("git", args, cwd);
const pathos = (...args) => run(process.execPath, [cli, ...args]);

function init(cwd, branch) {
  mkdirSync(cwd, { recursive: true });
  git(cwd, "init", "--initial-branch", branch);
  git(cwd, "config", "user.name", "Map Test");
  git(cwd, "config", "user.email", "map@example.invalid");
  git(cwd, "config", "commit.gpgsign", "false");
  git(cwd, "config", "core.autocrlf", "false");
}

before(() => {
  init(main, "main");
  mkdirSync(join(main, "src"));
  mkdirSync(join(main, "tools"));
  writeFileSync(join(main, "src", "code.c"), "base\n");
  writeFileSync(join(main, "tools", "build.sh"), "build\n");
  writeFileSync(join(main, "README.md"), "base\n");
  git(main, "add", ".");
  git(main, "commit", "-m", "Upstream");
  const upstream = git(main, "rev-parse", "HEAD");
  git(main, "tag", "upstream", upstream);
  git(main, "worktree", "add", "-b", "release/test", release);
  mkdirSync(join(release, "vampire", "tests"), { recursive: true });
  writeFileSync(join(release, "vampire", "tests", "smoke case.c"), "test\n");
  writeFileSync(join(release, "src", "code.c"), "base\nextra\n");
  git(release, "add", ".");
  git(release, "commit", "-m", `Release from ${release}`);
  writeFileSync(join(release, "local.tmp"), "untracked\n");
  git(main, "commit", "--allow-empty", "-m", "main has moved");
  init(other, "legacy");
  git(other, "commit", "--allow-empty", "-m", "Independent history");
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "broken"));
  writeFileSync(join(root, "broken", ".git"), "gitdir: ../nowhere\n");
  writeFileSync(manifestPath, `
versao: 1
projeto: ${project}
raiz: ${upstream.slice(0, 7)}
upstream: { nome: Test Upstream, ref: upstream }
linhas:
  rc: { ramo: release/test, estado: viva, papel: tronco da release }
  ghost: { ramo: inexistente, estado: viva }
fora_do_git:
  data: { papel: fixture, acao: preservar, dados locais }
unidades:
  vampire/tests: { papel: testes }
  tools/build.sh: { papel: compilar localmente }
produtos:
  - { nome: jogo, de: [src, vampire/tests] }
privacidade: privado
`);
  run(process.execPath, [cli, "memory", "init", project], main);
  pathos("found", `Um achado em ${main}`, "--severity", "media", "--project", project,
    "--file", join(main, "src", "code.c") + ":12");
  const decision = join(temp, "decision.json");
  writeFileSync(decision, JSON.stringify({
    id: "map-decision", kind: "decision", state: "approved", scope: "map-test", origin: "codex",
    title: "Política do código", detail: "Decisão sobre a unidade.",
    evidence: { label: "Código", path: join(main, "src", "code.c") },
  }));
  pathos("memory", "record", "--project", project, "--file", decision);
  snapshot = JSON.parse(pathos("map", "build", "--root", root, "--manifest", manifestPath, "--project", project, "--json"));
});

after(() => rmSync(temp, { recursive: true, force: true }));

test("parses block maps, lists, comments and pilot-style inline descriptions", () => {
  const { manifest, problems } = parseManifest(`
versao: 1
upstream:
  ref: HEAD~1 # comment
fora_do_git:
  data: { papel: "archive #1", acao: preservar, dados locais }
produtos:
  - nome: 'jogo'
    de:
      - src
      - vampire/tests
  - { nome: outro, de: [src, tools] }
unidades:
  ../invalid: { papel: invalid }
  src: { papel: ? }
duplicate: 1
duplicate: 2
privacidade: privado
`);
  const value = validateManifest(manifest, problems);
  assert.equal(value.upstream.ref, "HEAD~1");
  assert.equal(value.fora_do_git.data.papel, "archive #1");
  assert.equal(value.fora_do_git.data.acao, "preservar, dados locais");
  assert.deepEqual(value.produtos.map(({ de }) => de), [["src", "vampire/tests"], ["src", "tools"]]);
  assert.deepEqual(Object.keys(value.unidades), ["src"]);
  assert.match(problems.join("\n"), /duplicado[\s\S]*caminho inválido[\s\S]*valor inválido/);
  assert.equal(value.privado, true);
});

test("groups worktrees by history, reports independent Git and records invalid repositories", () => {
  assert.equal(snapshot.projects.length, 2);
  assert.equal(snapshot.counts.folders, 5);
  assert.equal(snapshot.counts.gitFolders, 3);
  assert.deepEqual(snapshot.nonGit.map(({ folder }) => folder), ["data"]);
  assert.equal(snapshot.blind[0].folder, "broken");
  const map = snapshot.projects.find(({ id }) => id === project);
  assert.equal(map.lines.length, 2);
  assert.deepEqual(map.trunk.main, { ahead: 1, behind: 1 });
  assert.equal(map.trunk.dirty, true);
  assert.equal(map.trunk.origin, "git");
  assert.equal(map.trunk.state.origin, "manifesto");
  assert.match(map.problems.join("\n"), /ghost.*pasta ausente/);
  assert.equal(snapshot.projects.find(({ id }) => id !== project).lines[0].main, null);
});

test("file units count exact paths and expose their role within the context budget", () => {
  const map = snapshot.projects.find(({ id }) => id === project);
  const unit = map.units.find(({ path }) => path === "tools/build.sh");
  assert.equal(unit.files, 1);
  assert.equal(unit.upstream.inherited, 1);
  assert.equal(unit.churn30d.added, 1);
  assert.ok(!map.problems.some(problem => problem.includes("tools/build.sh")));
  const context = pathos("map", "context", "--files", "tools/build.sh", "--project", project);
  assert.match(context, /papel: compilar localmente/);
  assert.match(pathos("map", "context", "--files", "tools/build.sh.bak", "--project", project), /unidade tools /);
  const problems = [];
  const root = validateManifest({versao: "1", linhas: {".": {papel: "tronco"}, "..": {}}}, problems);
  assert.deepEqual(Object.keys(root.linhas), ["."]);
  assert.equal(problems.length, 1);
});

test("counts tracked paths, churn, top co-changes and upstream per trunk unit", () => {
  const map = snapshot.projects.find(({ id }) => id === project);
  const src = map.units.find(({ path }) => path === "src");
  const tests = map.units.find(({ path }) => path === "vampire/tests");
  assert.equal(map.trackedFiles, 4);
  assert.equal(map.commits30d, 2);
  assert.equal(src.files, 1);
  assert.deepEqual(src.churn30d, { added: 2, deleted: 0, binary: 0, origin: "git" });
  assert.deepEqual(src.upstream, { touched: 1, added: 1, deleted: 0, binary: 0, inherited: 1, new: 0, origin: "git" });
  assert.equal(tests.upstream.inherited, 0);
  assert.equal(tests.upstream.new, 1);
  assert.ok(map.relations.some(({ type, from, to, commits }) => type === "co_changes_with" &&
    from === "unidade:src" && to === "unidade:vampire" && commits === 1));
  assert.ok(map.relations.some(({ type, from, to }) => type === "contém" && from === "unidade:vampire" && to === "unidade:vampire/tests"));
  assert.ok(map.relations.some(({ type, from, to }) => type === "variant_of" && from === "linha:game" && to === "linha:rc"));
});

test("joins absolute findings and decisions onto relative units across sibling worktrees", () => {
  const map = snapshot.projects.find(({ id }) => id === project);
  assert.equal(map.findings.length, 1);
  assert.equal(map.findings[0].path, "src/code.c");
  assert.equal(map.findings[0].number, 12);
  assert.equal(map.findings[0].unit, "src");
  assert.deepEqual(map.decisions.map(({ id, units }) => [id, units]), [["map-decision", ["src"]]]);
  assert.equal(map.relations.filter(({ type }) => type === "toca").length, 2);
  const win = { path: "D:/Games/game" };
  assert.deepEqual(locateMapFile("d:\\games\\GAME\\src\\miss.c:42", [win], null),
    { path: "src/miss.c", line: win, abs: true, number: 42 });
  assert.equal(locateMapFile("D:/Games/game-copy/src/a.c", [win], null), null);
});

test("keeps absolute paths out of private JSON, show and context", () => {
  const publicJson = JSON.stringify(snapshot);
  assert.equal(snapshot.root, undefined);
  assert.ok(!publicJson.includes(temp.replaceAll("\\", "\\\\")));
  assert.match(publicJson, /caminho privado/);
  const text = pathos("map", "show", "--project", project);
  assert.match(text, /Unidades do tronco rc/);
  assert.match(text, /sem main|Pontos cegos/);
  assert.ok(!text.includes(temp));
  assert.ok(!pathos("map", "context", "--files", join(other, "unknown"), "--project", project).includes(temp));
  assert.deepEqual(mapView({ path: "C:\\User\\secret name", text: "at /tmp/private file, or file:///C:/private" }, true),
    { text: "at [caminho privado] file, or [caminho privado]" });
  assert.equal(mapView("arquivo:C:\\User\\private.txt", true), "arquivo:[caminho privado]");
});

test("reads from the catalog in another process and caps context within four characters per token", () => {
  const args = ["map", "context", "--files", "src/code.c,unknown.file", "--project", project];
  const full = pathos(...args);
  assert.match(full, /HEADs consultados iguais/);
  assert.match(full, /herdado\/novo: 1\/0/);
  assert.match(full, /fnd-\d+/);
  assert.match(full, /map-decision/);
  assert.match(full, /unknown\.file · unidade: não sei/);
  const short = pathos(...args, "--budget", "35");
  assert.ok(short.length <= 140, short);
  assert.match(short, /\[corte\]/);
});

test("detects HEAD drift and missing upstream without losing the rest of the map", () => {
  git(release, "commit", "--allow-empty", "-m", "Release moved after scan");
  const context = pathos("map", "context", "--files", "src/code.c", "--project", project);
  assert.match(context, /rc: defasada/);
  writeFileSync(manifestPath, `versao: 1\nprojeto: ${project}\nupstream: { ref: missing }\n`);
  const next = JSON.parse(pathos("map", "build", "--root", main, "--manifest", manifestPath, "--json"));
  const map = next.projects.find(({ id }) => id === project);
  assert.match(map.problems.join("\n"), /ref não resolve/);
  assert.equal(map.units.find(({ path }) => path === "src").upstream, null);
  assert.equal(map.units.find(({ path }) => path === "src").files, 1);
});

test("a resolved finding is omitted when the map is rebuilt", () => {
  const id = JSON.parse(pathos("found", "list", "--project", project, "--open", "--json")).findings[0].id;
  pathos("found", "triage", id, "resolvido", "--ref", "#83");
  const next = JSON.parse(pathos("map", "build", "--root", main, "--manifest", manifestPath, "--project", project, "--json"));
  assert.ok(!next.projects.find((p) => p.id === project).findings.some((f) => f.id === id));
  assert.match(pathos("found", "list", "--project", project), /resolvido \(#83\)/);
});

test("impact CLI validates inputs, reads the saved index and distinguishes unsupported files", () => {
  const args = ["map", "impact", "--project", project, "--files", "src/code.c"];
  const report = JSON.parse(pathos(...args, "--json"));
  assert.equal(report.targets[0].status, "unknown");
  assert.ok(pathos(...args, "--budget", "30").length <= 120);
  assert.throws(() => pathos("map", "impact", "--project", project));
  assert.throws(() => pathos(...args, "--budget", "0"));
});
