import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { listFindings } from "./found.mjs";
import { activeDecisions, assertKnownFlags, detectMemoryProject, openMemoryDb, validateMemoryKey } from "./memory.mjs";
import { parseManifest, validateManifest } from "./map-manifest.mjs";
import { buildMap } from "./map-model.mjs";
import { mapContext, mapView, showMap } from "./map-view.mjs";

const USAGE = {
  build: "pathos map build [--root <dir>] [--manifest <yml>] [--project <slug>] [--json]",
  show: "pathos map show [--project <slug>]",
  context: "pathos map context --files a,b [--budget 800] [--project <slug>]",
};
const FLAGS = {
  build: ["root", "manifest", "project", "json"],
  show: ["project"],
  context: ["files", "budget", "project"],
};

function tableExists(db, table) {
  return db && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

function catalogFor(db, project, cwd) {
  if (project.startsWith("git-") || !db) return { available: false, findings: [], decisions: [] };
  const findings = listFindings({ project, cwd }).findings;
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

function load(project) {
  const db = openMemoryDb(false);
  try {
    if (!tableExists(db, "system_maps")) return null;
    const row = project ? db.prepare("SELECT payload FROM system_maps WHERE id=?").get(project) ??
      db.prepare("SELECT payload FROM system_maps WHERE EXISTS " +
        "(SELECT 1 FROM json_each(payload, '$.projects') WHERE value ->> '$.id' = ?) ORDER BY built_at DESC LIMIT 1").get(project)
      : db.prepare("SELECT payload FROM system_maps ORDER BY built_at DESC, id LIMIT 1").get();
    return row ? JSON.parse(row.payload) : null;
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

export function runMapCli(args, cwd, out = console.log) {
  const subcommand = args._[1];
  if (args.help || !subcommand) {
    out(subcommand && Object.hasOwn(USAGE, subcommand) ? `Usage: ${USAGE[subcommand]}` :
      `Usage:\n  ${Object.values(USAGE).join("\n  ")}`);
    return 0;
  }
  if (!Object.hasOwn(USAGE, subcommand) || args._.length > 2) {
    throw new Error("Use pathos map build, show ou context. Consulte pathos map --help.");
  }
  const usage = USAGE[subcommand];
  assertKnownFlags(args, FLAGS[subcommand], usage);
  for (const flag of FLAGS[subcommand]) {
    if (flag !== "json" && args[flag] !== undefined && (typeof args[flag] !== "string" || !args[flag].trim())) {
      throw new Error(`Falta valor para --${flag}. ${usage}`);
    }
  }
  const project = args.project === undefined ? null : validateMemoryKey(args.project, "project");
  if (subcommand === "build") {
    const snapshot = build(args, cwd, project);
    out(args.json ? JSON.stringify(mapView(snapshot, snapshot.private), null, 2) : showMap(snapshot));
    return 0;
  }
  const files = args.files?.split(",").map((file) => file.trim()).filter(Boolean);
  const budget = Number(args.budget ?? 800);
  if (subcommand === "context" && (!files?.length || !Number.isSafeInteger(budget * 4) || budget < 2 || !Number.isInteger(budget))) {
    throw new Error(`Informe --files e um --budget inteiro de pelo menos 2. ${usage}`);
  }
  const snapshot = load(project);
  if (!snapshot) throw new Error("Sem mapa no catálogo local. Rode pathos map build.");
  out(subcommand === "show" ? showMap(snapshot, project) : mapContext(snapshot, project, files, budget));
  return 0;
}
