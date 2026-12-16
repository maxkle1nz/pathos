import { basename, resolve, win32, posix } from "node:path";
import { importIndex } from "./map-impact.mjs";
import { inspectTracked, coverage } from "./map-extract.mjs";
import { createHash } from "node:crypto";
import { discoverGit, divergence, pathKey, realPath, unitInputs } from "./map-git.mjs";

function prefix(path, dir) {
  return path === dir || path.startsWith(`${dir}/`);
}

const byPath = (a, b) => a.path.localeCompare(b.path);
const has = (object, key) => Object.hasOwn(object, key);
const total = ({ added, deleted }) => added + deleted;

function summarize(records) {
  return records.reduce((out, row) => ({
    added: out.added + row.added,
    deleted: out.deleted + row.deleted,
    binary: out.binary + Number(row.binary),
  }), { added: 0, deleted: 0, binary: 0 });
}

function inventory(source, declaredUnits, problems) {
  const tracked = source.tracked ?? [];
  const history = source.history?.flat();
  const rootFiles = tracked.filter((file) => !file.includes("/"));
  const names = new Set(tracked.map((file) => file.includes("/") ? file.split("/")[0] : "."));
  for (const path of Object.keys(declaredUnits)) {
    if (source.tracked && !tracked.some((file) => prefix(file, path))) {
      problems.push(`unidades.${path}: unidade sem arquivos rastreados no tronco`);
    }
    names.add(path);
  }
  const units = [...names].sort().map((path) => {
    const matches = (file) => path === "." ? !file.includes("/") : prefix(file, path);
    const current = tracked.filter(matches);
    const delta = source.base?.delta.filter((row) => matches(row.path));
    const head = source.base?.headPaths.filter(matches);
    const inherited = head?.filter((file) => source.base.paths.has(file)).length;
    return {
      path, origin: has(declaredUnits, path) ? "manifesto" : "git", role: declaredUnits[path]?.papel ?? null,
      files: source.tracked ? current.length : null,
      churn30d: history ? { ...summarize(history.filter((row) => matches(row.path))), origin: "git" } : null,
      upstream: delta ? {
        touched: delta.length, ...summarize(delta), inherited, new: head.length - inherited, origin: "git",
      } : null,
    };
  });

  const counts = new Map(units.map(({ path }) => [path, new Map()]));
  for (const commit of source.history ?? []) {
    const touched = units.filter(({ path }) => commit.some((row) =>
      path === "." ? !row.path.includes("/") : prefix(row.path, path)));
    for (const { path: from } of touched) {
      for (const { path: to } of touched) {
        if (prefix(from, to) || prefix(to, from)) continue;
        const neighbors = counts.get(from);
        neighbors.set(to, (neighbors.get(to) ?? 0) + 1);
      }
    }
  }
  const ranked = (a, b) => b.commits - a.commits || a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
  const pairs = [...counts].flatMap(([from, neighbors]) => [...neighbors]
    .filter(([to]) => from < to && !from.includes("/") && !to.includes("/"))
    .map(([to, commits]) => ({ from, to, commits }))).sort(ranked).slice(0, 5);
  for (const unit of units) {
    unit.neighbors = [...counts.get(unit.path)].map(([to, commits]) => ({ to, commits, from: unit.path }))
      .sort(ranked).slice(0, 5).map(({ to, commits }) => ({ unit: to, commits, origin: "git" }));
  }
  return { units, rootFiles, pairs, commits30d: source.history?.length ?? null,
    trackedFiles: source.tracked?.length ?? null, upstreamRef: source.base?.ref ?? null };
}

export function locateMapFile(raw, lines, trunk) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const match = /^(.*?):(\d{1,7})$/.exec(raw.trim());
  let file = (match?.[1] ?? raw.trim()).replaceAll("\\", "/");
  const absolute = /^(?:\/|[a-z]:\/)/i.test(file);
  let line = trunk;
  if (absolute) {
    const pathApi = /^(?:[a-z]:|\/\/)/i.test(file) ? win32 : posix;
    file = pathApi.normalize(realPath(file)).replaceAll("\\", "/");
    const normalized = pathKey(file);
    line = [...lines].sort((a, b) => b.path.length - a.path.length)
      .find(({ path }) => prefix(normalized, pathKey(path)));
    if (!line) return null;
    file = file.slice(line.path.replaceAll("\\", "/").length).replace(/^\//, "");
  }
  const parts = file.split("/").filter((part) => part && part !== ".");
  if (!parts.length || parts.includes("..") || /[:\0]/.test(file)) return null;
  return { path: parts.join("/"), line, abs: absolute, number: match ? Number(match[2]) : null };
}

export function findMapUnit(project, file) {
  if (!file || !project.units) return null;
  const ignoreCase = /^(?:[a-z]:|\/\/)/i.test(file.line?.path ?? "");
  const comparable = (path) => ignoreCase ? path.toLowerCase() : path;
  const normalized = comparable(file.path);
  const candidates = project.units.filter(({ path }) => {
    if (path === ".") return project.rootFiles.some((name) => comparable(name) === normalized);
    return prefix(normalized, comparable(path));
  });
  return candidates.sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

function attachCatalog(project, catalog) {
  project.findings = catalog.findings.map((finding) => {
    const file = locateMapFile(finding.file, project.lines, project.trunk);
    const unit = findMapUnit(project, file);
    return {
      id: finding.id, text: finding.text, severity: finding.severity, status: finding.status,
      path: file?.path ?? null, number: finding.line ?? file?.number ?? null,
      unit: unit?.path ?? null, reason: unit ? null : finding.file ? "fora das unidades" : "sem arquivo", origin: "inferido",
    };
  });
  project.decisions = catalog.decisions.flatMap((decision) => {
    const locations = [decision.evidence?.path, decision.check?.cwd, decision.scope?.includes("/") && decision.scope];
    const units = [...new Set(locations.map((path) =>
      findMapUnit(project, locateMapFile(path, project.lines, project.trunk))?.path).filter(Boolean))];
    return units.length ? [{ id: decision.id, title: decision.title, units, origin: "inferido" }] : [];
  });
  project.catalog = { available: catalog.available, decisionsCount: catalog.decisions.length,
    origin: "inferido" };
}

function relations(project, pairs) {
  const group = `projeto:${project.id}`;
  const lineId = (line) => `linha:${line.id}`;
  const unitId = (path) => `unidade:${path}`;
  const edge = (type, from, to, origin, extra) => ({ type, from, to, origin, ...extra });
  return [
    ...project.lines.map((line) => edge("contém", group, lineId(line), "git")),
    ...project.outside.map((folder) => edge("contém", group, `pasta:${folder.folder}`, "manifesto")),
    ...project.lines.filter((line) => line.variant).map((line) =>
      edge("variant_of", lineId(line), `linha:${line.variant.line}`, line.variant.origin, { divergence: line.variant.divergence })),
    ...project.units.map((unit) => {
      const parent = [...project.units].reverse().find(({ path }) => unit.path.startsWith(path + "/"));
      return edge("contém", parent ? unitId(parent.path) : lineId(project.trunk), unitId(unit.path), unit.origin);
    }),
    ...pairs.map(({ from, to, commits }) => edge("co_changes_with", unitId(from), unitId(to), "git", { commits })),
    ...project.findings.filter(({ unit }) => unit).map(({ id, unit }) => edge("toca", `achado:${id}`, unitId(unit), "inferido")),
    ...project.decisions.flatMap(({ id, units }) => units.map((unit) => edge("toca", `decisão:${id}`, unitId(unit), "inferido"))),
  ];
}

function setupProject(project, scan, options, manifest) {
  const { root, now, catalog } = options;
  const { linhas = {}, unidades = {}, fora_do_git = {}, produtos = [], upstream = {} } = manifest ?? {};
  const problems = project.problems;
  project.hasDeclaredLines = Object.keys(linhas).length > 0;
  project.lines.sort((a, b) => Number(b.insideRoot) - Number(a.insideRoot) || byPath(a, b));
  const branches = new Map();
  const localDirs = new Map(scan.dirs.map((path) => [pathKey(path), path]));
  for (const [folder, declaration] of Object.entries(linhas)) {
    const path = pathKey(resolve(root, folder));
    const line = project.lines.find((candidate) => pathKey(candidate.path) === path);
    if (!line) {
      problems.push(`linhas.${folder}: ${localDirs.has(path) ? "sem linha Git verificável no projeto" : "pasta ausente da raiz"}`);
      continue;
    }
    if (declaration.ramo && declaration.ramo !== line.branch) {
      problems.push(`linhas.${folder}.ramo: esperado ${declaration.ramo}, encontrado ${line.branch ?? "HEAD destacado"}`);
    }
    if (declaration.estado) line.state = { value: declaration.estado, origin: "manifesto" };
    line.declaration = { ...declaration, origin: "manifesto" };
  }
  for (const line of project.lines) {
    if (line.branch && !branches.has(line.branch)) branches.set(line.branch, line);
    line.id = line.insideRoot ? line.folder : `externa/${line.branch ?? line.folder}`;
  }
  const ids = new Set();
  for (const line of project.lines) {
    const id = line.id;
    let index = 2;
    while (ids.has(line.id)) line.id = `${id}#${index++}`;
    ids.add(line.id);
  }
  const marked = project.lines.filter(({ declaration }) => /\btronco\b/i.test(declaration?.papel ?? ""));
  const selected = marked.find(({ declaration }) => /\brelease\b/i.test(declaration.papel)) ??
    marked[0] ?? project.lines.find(({ branch, insideRoot }) => branch === "main" && insideRoot) ?? project.lines[0];
  project.trunk = selected ?? null;
  project.trunkOrigin = marked.includes(selected) ? "manifesto" : "inferido";
  project.outside = Object.entries(fora_do_git).map(([folder, value]) => {
    const path = resolve(root, folder);
    const key = pathKey(path);
    const exists = localDirs.has(key);
    const git = scan.lines.some((line) => pathKey(line.path) === key);
    if (!exists) problems.push(`fora_do_git.${folder}: pasta ausente da raiz`);
    if (git) problems.push(`fora_do_git.${folder}: Git detectado, rever declaração`);
    return { folder, path, exists, git: git ? "detectado" : scan.nonGit.some((entry) =>
      pathKey(entry.path) === key) ? "ausente" : "não sei", ...value, origin: "manifesto" };
  });
  project.upstream = Object.keys(upstream).length ? { ...upstream, origin: "manifesto" } : null;
  if (project.upstream && !upstream.ref) problems.push("upstream.ref: referência ausente ou inválida");
  const repoFor = (line) => scan.repos.get(pathKey(line.repo)).run.bind(null, line.path);
  let pairs = [];
  if (selected) {
    const issues = [];
    const stats = unitInputs(selected, repoFor(selected), now, upstream.ref, issues);
    problems.push(...issues.map((issue) => `tronco ${selected.folder}: ${issue}`));
    const { pairs: topPairs, ...metrics } = inventory(stats, unidades, problems);
    pairs = topPairs;
    Object.assign(project, metrics);
    if (stats.tracked) {
      const files = inspectTracked(selected.path, stats.tracked);
      project.importIndex = importIndex(files);
      project.coverage = coverage(files);
      project.extractedFiles = files.filter((file) => file.extractor);
      for (const unit of project.units) unit.coverage = coverage(files.filter(({ path }) =>
        unit.path === "." ? !path.includes("/") : prefix(path, unit.path)));
    }
  } else {
    const { pairs: _, ...metrics } = inventory({ tracked: null, history: null, base: null }, {}, problems);
    Object.assign(project, metrics);
  }
  const historyUnknown = new Set();
  const compare = (base, line) => {
    if (!base || base === line || pathKey(base.repo) !== pathKey(line.repo)) return null;
    if (base.head === line.head) return { ahead: 0, behind: 0 };
    try {
      return divergence(repoFor(line), base.head, line.head);
    } catch (error) {
      historyUnknown.add(error.message);
      return null;
    }
  };
  for (const line of project.lines) {
    const declared = line.declaration?.destino;
    let target = declared ? branches.get(declared) : selected;
    if (declared && !target) {
      try {
        const ref = repoFor(line)("for-each-ref", "--format=%(refname)", `refs/heads/${declared}`)
          .split("\n").includes(`refs/heads/${declared}`);
        problems.push(`linhas.${line.folder}.destino: ${ref ? "ramo local sem worktree mapeada" : "ramo não encontrado"}`);
      } catch (error) {
        problems.push(`linhas.${line.folder}.destino: ${error.message}`);
      }
    }
    const trunkDistance = compare(selected, line);
    let distance = target === selected ? trunkDistance : compare(target, line);
    if (target === selected && line !== selected && line.declaration?.estado === "aposentar" && trunkDistance?.ahead > 0) {
      for (const candidate of project.lines) {
        if (!candidate.declaration || candidate === line || candidate === selected || candidate.declaration.estado === "aposentar") continue;
        const comparison = compare(candidate, line);
        if (comparison?.ahead === 0 && (target === selected || comparison.behind < distance.behind)) {
          target = candidate;
          distance = comparison;
        }
      }
    }
    if (!target || target === line) continue;
    line.variant = { line: target.id, origin: declared ? "manifesto" : "inferido", divergence: distance };
    if (target !== selected && trunkDistance) line.trunkDistance = { ...trunkDistance, origin: "git" };
  }
  for (const reason of historyUnknown) problems.push(`comparação com a linha de destino: ${reason}`);
  project.products = produtos.map((product, i) => {
    for (const path of product.de ?? []) {
      if (!findMapUnit(project, { path })) problems.push(`produtos.${i + 1}.de: ${path} sem unidade rastreada`);
    }
    return { ...product, origin: "manifesto" };
  });
  attachCatalog(project, catalog(project.id));
  project.relations = relations(project, pairs);
}

export function buildMap(options) {
  const { projectId, manifest, manifestProblems, now } = options;
  // Git reports real paths; start from real ones so symlinked or 8.3 temp roots compare equal.
  const root = realPath(options.root);
  const cwd = options.cwd && realPath(options.cwd);
  options = { ...options, root, cwd };
  const scan = discoverGit(root, now, cwd);
  const groups = new Map();
  for (const line of scan.lines) {
    const key = line.roots.join(",");
    if (!groups.has(key)) {
      const identity = line.roots.length === 1 ? line.roots[0] : createHash("sha256").update(key).digest("hex");
      groups.set(key, { id: `git-${identity}`, roots: line.roots, lines: [], origin: "git", private: false, problems: [] });
    }
    groups.get(key).lines.push(line);
  }
  const projects = [...groups.values()];
  const problems = [...manifestProblems];
  if (projectId && manifest?.projeto && projectId !== manifest.projeto) {
    problems.push(`projeto: --project ${projectId} difere do manifesto (${manifest.projeto})`);
  }
  const declaredName = projectId ?? manifest?.projeto;
  const hits = manifest?.raiz ? projects.filter(({ roots }) => roots.some((ref) =>
    ref.startsWith(manifest.raiz.toLowerCase()))) : [];
  if (manifest?.raiz && hits.length !== 1) problems.push(`raiz ${manifest.raiz}: ${hits.length ? "ambígua" : "não encontrada"}`);
  const byName = projects.filter(({ lines }) => lines.some(({ folder }) => folder.toLowerCase() === declaredName));
  const byFolders = projects.filter(({ lines }) => lines.some(({ folder }) => has(manifest?.linhas ?? {}, folder)));
  let selected = hits.length === 1 ? hits[0] : byFolders.length === 1 ? byFolders[0] : byName.length === 1 ? byName[0] :
    projects.find(({ lines }) => lines.some((line) => pathKey(line.path) === pathKey(cwd))) ??
    (projects.length === 1 ? projects[0] : null);
  if (!selected && declaredName) {
    problems.push(`projeto ${declaredName}: nenhuma raiz Git atribuída`);
    selected = { id: declaredName, roots: [], lines: [], origin: "manifesto", private: false, problems: [] };
    projects.push(selected);
  }
  if (selected) {
    if (declaredName) {
      selected.id = declaredName;
      selected.origin = manifest?.projeto === declaredName ? "manifesto" : "inferido";
    }
    selected.private = manifest?.privado ?? false;
  }
  for (const project of projects) setupProject(project, scan, options, project === selected ? manifest : null);
  const folderPaths = new Set(scan.dirs.map(pathKey));
  return {
    schema: "pathos-system-map-v1", builtAt: new Date(now).toISOString(), root,
    id: selected?.id ?? "ecossistema", selected: selected?.id ?? null, private: manifest?.privado ?? false,
    counts: { folders: scan.dirs.length, gitFolders: scan.lines.filter(({ path }) => folderPaths.has(pathKey(path))).length },
    projects, nonGit: scan.nonGit, blind: scan.blind.map((item) => ({ ...item, folder: basename(item.path) })), problems,
  };
}

export const churnLines = (unit) => unit.churn30d ? total(unit.churn30d) : null;
