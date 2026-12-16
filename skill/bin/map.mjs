import { createHash } from "node:crypto";
import { lstatSync, realpathSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { listFindings } from "./found.mjs";
import { activeDecisions, assertKnownFlags, detectMemoryProject, openMemoryDb, validateMemoryKey } from "./memory.mjs";
import { parseManifest, validateManifest } from "./map-manifest.mjs";
import { buildMap } from "./map-model.mjs";
import { formatMapSince, mapSince, sinceBound } from "./map-since.mjs";
import { mapContext, mapImpact, mapView, showMap } from "./map-view.mjs";
import { loadCompletedMissions } from "./mission.mjs";

const USAGE = {
  overlook: "pathos map overlook --project <slug> [--json]",
  build: "pathos map build [--root <dir>] [--manifest <yml>] [--project <slug>] [--json]",
  show: "pathos map show [--project <slug>]",
  impact: "pathos map impact --files a,b [--budget 800] [--project <slug>] [--json]",
  context: "pathos map context --files a,b [--budget 800] [--project <slug>]",
  since: "pathos map since <ref|AAAA-MM-DD> [--project <slug>] [--until <ref|data>] [--budget <tokens>] [--json]",
};
const FLAGS = {
  overlook: ["project","json"],
  build: ["root", "manifest", "project", "json"],
  show: ["project"],
  impact: ["files", "budget", "project", "json"],
  context: ["files", "budget", "project"],
  since: ["project", "until", "budget", "json"],
};

function tableExists(db, table) {
  return db && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function catalogFor(db, project, cwd) {
  if (project.startsWith("git-") || !db) return { available: false, findings: [], decisions: [] };
  const findings = listFindings({ project, cwd }).findings.filter((finding) => finding.status !== "resolvido");
  const known = tableExists(db, "projects") && db.prepare("SELECT 1 FROM projects WHERE slug=?").get(project);
  const decisions = known && tableExists(db, "events") ? activeDecisions(db, project).map(({ event }) => event) : [];
  return { available: Boolean(known || findings.length), findings, decisions };
}

function save(snapshot) {
  const db = openMemoryDb(true);
  try {
    db.exec("CREATE TABLE IF NOT EXISTS system_maps (id TEXT PRIMARY KEY, built_at TEXT NOT NULL, payload TEXT NOT NULL)");
    db.prepare("INSERT INTO system_maps VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET " +
      "built_at=excluded.built_at, payload=excluded.payload WHERE excluded.built_at >= system_maps.built_at")
      .run(snapshot.id, snapshot.builtAt, JSON.stringify(snapshot));
  } finally {
    db.close();
  }
}

export function loadMap(project, latest = false) {
  const db = openMemoryDb(false);
  try {
    if (!tableExists(db, "system_maps")) return null;
    const matching = "SELECT payload FROM system_maps WHERE id=? OR EXISTS " +
      "(SELECT 1 FROM json_each(payload, '$.projects') WHERE value ->> '$.id' = ?) ORDER BY built_at DESC, id LIMIT 1";
    const row = project ? (latest ? null : db.prepare("SELECT payload FROM system_maps WHERE id=?").get(project)) ??
        db.prepare(matching).get(project, project) : db.prepare("SELECT payload FROM system_maps ORDER BY built_at DESC, id LIMIT 1").get();
    return row ? JSON.parse(row.payload) : null;
  } finally {
    db?.close();
  }
}

function sinceCatalog(db, project, cwd, mapped) {
  const known = project && tableExists(db, "projects") && db.prepare("SELECT 1 FROM projects WHERE slug=?").get(project);
  const decisions = known && tableExists(db, "events") ? db.prepare(
    "SELECT payload FROM events WHERE project=? AND json_extract(payload, '$.kind')='decision' ORDER BY rowid",
  ).all(project).map(({ payload }) => JSON.parse(payload)) : null;
  const findings = project && tableExists(db, "findings") ? listFindings({ project, cwd }).findings : null;
  let missions = null;
  let missionWarning = null;
  if (mapped || known) {
    try {
      missions = loadCompletedMissions();
    } catch (error) {
      missionWarning = `Missões do catálogo: leitura indisponível (${error.code ?? "erro"}).`;
    }
  }
  return {
    missions, missionWarning,
    projectForWorkspace: (workspace) => known ? detectMemoryProject(db, workspace) : null,
    decisions,
    findings: known || findings?.length ? findings ?? [] : null,
  };
}

function since(args, cwd, projectId) {
  const start = sinceBound(args._[2], "o início");
  const until = args.until === undefined ? null : sinceBound(args.until, "--until");
  if (start.time !== null && until?.time != null && start.time > until.time) {
    throw new Error("A data de --until é anterior ao início.");
  }
  const budget = args.budget === undefined ? Infinity : Number(args.budget);
  if (args.budget !== undefined && (budget < 1 || !Number.isInteger(budget) || !Number.isSafeInteger(budget * 4))) {
    throw new Error("Informe um --budget inteiro positivo.");
  }
  const db = openMemoryDb(false);
  try {
    const project = projectId ?? detectMemoryProject(db, cwd);
    const snapshot = loadMap(project, true);
    const target = project ?? snapshot?.selected ?? null;
    const catalog = sinceCatalog(db, target, cwd, snapshot?.projects.some(({ id }) => id === target));
    const report = mapSince(snapshot, target, start, until, catalog);
    return args.json ? JSON.stringify(report, null, 2) : formatMapSince(report, budget);
  } finally {
    db?.close();
  }
}

function loadManifest(filename, explicit) {
  let text;
  try {
    text = readFileSync(filename, "utf8");
  } catch (error) {
    if (!explicit && error.code === "ENOENT") return { manifest: null, problems: [] };
    return { manifest: { privado: true }, problems: [`manifesto: leitura falhou (${error.code ?? "erro"})`] };
  }
  const { manifest: raw, problems } = parseManifest(text);
  const manifest = validateManifest(raw, problems);
  if (problems.length && !manifest.privacidade) manifest.privado = true;
  return { manifest, problems };
}

function build(args, cwd, projectId) {
  const root = resolve(cwd, args.root ?? ".");
  const filename = args.manifest ? resolve(cwd, args.manifest) : join(root, ".pathos", "map.yml");
  const { manifest, problems } = loadManifest(filename, Boolean(args.manifest));
  const db = openMemoryDb(false);
  let snapshot;
  try {
    const name = projectId ?? (root === cwd && !manifest?.projeto ? detectMemoryProject(db, cwd) : null);
    snapshot = buildMap({
      root, cwd, projectId: name, manifest, manifestProblems: problems, now: Date.now(),
      catalog: (id) => catalogFor(db, id, cwd),
    });
  } finally {
    db?.close();
  }
  save(snapshot);
  return snapshot;
}

// JANITOR-BEGIN
// Prepare a complete snapshot before replacing any project file. A delivery
// with a broken checkout must never displace the last usable catalog entry.
export function prepareDeliveryMap(root, projectId, manifest) {
  validateMemoryKey(projectId, "project");
  const db = openMemoryDb(false);
  let snapshot;
  try {
    snapshot = buildMap({ root, cwd: root, projectId, manifest, manifestProblems: [], now: Date.now(),
      catalog: id => catalogFor(db, id, root) });
  } finally { db?.close(); }
  const selected = snapshot.projects.find(p => p.id === projectId);
  if (snapshot.id !== projectId || snapshot.problems.length || !selected?.trunk ||
      selected.trunk.path !== snapshot.root || !Number.isInteger(selected.trackedFiles)) {
    throw Error("System Map could not verify the delivery workspace");
  }
  const previous = loadMap(projectId);
  const identity = previous?.projects.find(p => p.id === projectId);
  if (identity?.roots.length && !identity.roots.some(id => selected.roots.includes(id))) {
    throw Error("System Map project belongs to a different Git history");
  }
  return {
    builtAt: snapshot.builtAt, units: selected.units.length, head: selected.trunk.head,
    warnings: selected.problems.length + snapshot.blind.length,
    publish() { save(snapshot); },
  };
}
// JANITOR-END
// Local handoff metadata only. Never read the external manual or follow a link.
export function overlookIndex(root, project) {
  if (!/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(project)) return;
  const base = realpathSync(root);
  function local(name, directory = false) {
    let path = base;
    for (const part of name.split("/")) {
      path = join(path, part);
      let st;
      try { st = lstatSync(path); } catch (e) { if (e.code === "ENOENT") return false; throw e; }
      if (st.isSymbolicLink() || realpathSync(path) !== path) throw Error("unsafe");
      if (path === join(base, name) && !directory) {
        if (!st.isFile() || st.nlink !== 1 || st.size > 1048576) throw Error("unsupported");
      } else if (!st.isDirectory()) throw Error("unsupported");
    }
    return path;
  }
  try {
    const choices = ["docs/DELTA-OVERLOOK.md", "build/qa-dev1/DELTA-OVERLOOK-" + project + "-v1.md"].filter(f => local(f));
    if (!choices.length) return;
    if (choices.length !== 1) return { status:"review", reason:"multiple-deltas" };
    const delta = choices[0], dir = delta.slice(0,delta.lastIndexOf("/"));
    const data = readFileSync(local(delta));
    const lines = new TextDecoder("utf8",{fatal:true}).decode(data).split(/\r?\n/);
    const rounds = new Map(), duplicates = new Set();
    let fence;
    for (const [i,line] of lines.entries()) {
      if (fence) { if (fence.test(line)) fence = null; continue; }
      const open = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
      if (open) { fence = new RegExp("^ {0,3}"+open[1][0]+"{"+open[1].length+",}\\s*$"); continue; }
      const match = /^##\s+.*?\b(?:bancada|rodada|round)\s+([1-9]\d{0,6})\b/i.exec(line);
      if (!match) continue;
      const n = Number(match[1]);
      if (rounds.has(n)) duplicates.add(n);
      rounds.set(n,i+1);
    }
    const latest = Math.max(0,...rounds.keys());
    const deliveries = readdirSync(local(dir,true)).filter(f=>/^ENTREGA-V[1-9]\d{0,6}\.md$/.test(f))
      .map(f=>Number(f.slice(9,-3))).sort((a,b)=>b-a);
    const last = deliveries[0], delivery = last && dir+"/ENTREGA-V"+last+".md";
    const aligned = latest && latest===last && local(delivery) && !duplicates.size && !fence;
    const guide = "docs/"+project.toUpperCase()+"-CAPACIDADES.md";
    return {status:aligned?"aligned":"review",scope:"latest-local-round-only",delta,
      sha256:createHash("sha256").update(data).digest("hex"),round:latest||null,line:rounds.get(latest),
      duplicateRounds:[...duplicates],delivery,deliveryRound:last||null,
      capabilities:local(guide)?guide:undefined,playtestVerified:false};
  } catch { return {status:"review",reason:"unsafe-or-unreadable"}; }
}

export function runMapCli(args, cwd, out = console.log) {
  const subcommand = args._[1];
  if (args.help || !subcommand) {
    out(subcommand && Object.hasOwn(USAGE, subcommand) ? `Usage: ${USAGE[subcommand]}` :
      `Usage:\n  ${Object.values(USAGE).join("\n  ")}`);
    return 0;
  }
  if (!Object.hasOwn(USAGE, subcommand) || args._.length > (subcommand === "since" ? 3 : 2)) {
    throw new Error("Use pathos map build, show, context, impact ou since. Consulte pathos map --help.");
  }
  const usage = USAGE[subcommand];
  assertKnownFlags(args, FLAGS[subcommand], usage);
  for (const flag of FLAGS[subcommand]) {
    if (flag !== "json" && args[flag] !== undefined && (typeof args[flag] !== "string" || !args[flag].trim())) {
      throw new Error(`Falta valor para --${flag}. ${usage}`);
    }
  }
  const project = args.project === undefined ? null : validateMemoryKey(args.project, "project");
  if (subcommand === "since") {
    out(since(args, cwd, project));
    return 0;
  }
  if (subcommand === "build") {
    const snapshot = build(args, cwd, project);
    out(args.json ? JSON.stringify(mapView(snapshot, snapshot.private), null, 2) : showMap(snapshot));
    return 0;
  }
  const files = args.files?.split(",").map((file) => file.trim()).filter(Boolean);
  const budget = Number(args.budget ?? 800);
  if (["impact", "context"].includes(subcommand) && (!files?.length || !Number.isSafeInteger(budget * 4) || budget < 2 || !Number.isInteger(budget))) {
    throw new Error(`Informe --files e um --budget inteiro de pelo menos 2. ${usage}`);
  }
  const snapshot = loadMap(project);
  if (!snapshot) throw new Error("Sem mapa no catálogo local. Rode pathos map build.");
  if (subcommand === "overlook") {
    if (!project || snapshot.id!==project || realpathSync(cwd)!==realpathSync(snapshot.root)) throw Error("Execute na raiz do projeto mapeado. "+usage);
    const index = overlookIndex(cwd,project) ?? {status:"missing"};
    out(args.json ? JSON.stringify(index) : [index.status,index.delta,index.line && "L"+index.line,index.delivery,index.capabilities,index.reason].filter(Boolean).join(" · "));
    return index.status==="aligned" ? 0 : 1;
  }
  if (subcommand === "impact") {
    if (files.length > 32) throw new Error("Consulte até 32 arquivos por vez.");
    out(mapImpact(snapshot, project, files, budget, args.json));
    return 0;
  }
  out(subcommand === "show" ? showMap(snapshot, project) : mapContext(snapshot, project, files, budget));
  return 0;
}
