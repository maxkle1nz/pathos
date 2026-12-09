import { resolve } from "node:path";
import { mapGitRepo, pathKey, realPath } from "./map-git.mjs";
import { findMapUnit, locateMapFile } from "./map-model.mjs";
import { mapView } from "./map-view.mjs";

const UNKNOWN = "não sei";
const DAY_MS = 86_400_000;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const iso = (time) => new Date(time).toISOString();
const sorted = (items) => [...items].sort((a, b) => String(a).localeCompare(String(b), "pt-BR"));
const unitLabel = (unit) => unit ?? "sem arquivos";
const count = (value) => value ?? UNKNOWN;

export function sinceBound(value, flag) {
  if (typeof value !== "string" || !value.trim() || value.startsWith("-") || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new Error(`Informe uma data AAAA-MM-DD ou ref Git para ${flag}.`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { value, time: null };
  const time = Date.parse(value);
  if (!Number.isFinite(time) || iso(time).slice(0, 10) !== value) throw new Error(`Data inválida em ${flag}: ${value}`);
  return { value, time };
}

export function liveMapLines(project) {
  const declared = project.hasDeclaredLines ?? project.lines.some(({ declaration }) => declaration);
  return project.lines.filter(({ state, declaration }) => state?.value === "viva" && (!declared || declaration));
}

function resolveRef(run, ref) {
  const [sha, date] = run("log", "-1", "--no-walk", "--format=%H%x00%cI", "--end-of-options", `${ref}^{commit}`, "--")
    .trim().split("\0");
  if (!SHA.test(sha) || !Number.isFinite(Date.parse(date))) throw new Error("commit indisponível");
  return { sha, time: Date.parse(date) };
}

function readCommits(output) {
  const fields = output.split("\0");
  const commits = [];
  for (let i = 0; i < fields.length - 1;) {
    const marker = fields[i++];
    const sha = fields[i++];
    if (marker !== "" || !SHA.test(sha)) throw new Error("log em formato inesperado");
    const date = fields[i++];
    const subject = fields[i++];
    const files = [];
    while (fields[i]) {
      files.push(files.length ? fields[i++] : fields[i++].replace(/^\n/, ""));
    }
    commits.push({ sha, date, subject, files });
  }
  return commits;
}

function lineHistory(line, start, until, git, warnings, bounds) {
  const run = git.bind(null, line.path);
  let head = line.head;
  try {
    const checkedOut = run("rev-parse", "--abbrev-ref", "HEAD").trim();
    const branch = line.declaration?.ramo ?? line.branch;
    const ref = branch ? `refs/heads/${branch}` : "HEAD";
    const current = run("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
    if (current !== line.head || checkedOut !== (branch ?? "HEAD")) {
      warnings.push(`${line.id}: mapa defasado · usando ${branch ?? "HEAD"} em ${current.slice(0, 8)}`);
    }
    head = current;
  } catch (error) {
    warnings.push(`${line.id}: mapa possivelmente defasado · usando HEAD salvo (${error.message})`);
  }
  const options = [];
  let tips = [head];
  for (const [bound, side] of [[start, "start"], [until, "until"]]) {
    if (!bound) continue;
    if (bound.time !== null) {
      options.push(side === "start" ? `--since-as-filter=${iso(bound.time)}` : `--until=${iso(bound.time + DAY_MS - 1)}`);
      continue;
    }
    let ref;
    try {
      ref = resolveRef(run, bound.value);
    } catch (error) {
      throw new Error(`ref ${bound.value} não resolve nesta linha (${error.message})`);
    }
    bounds[side].add(ref.time);
    if (side === "start") options.push(`^${ref.sha}`);
    else {
      // Every returned commit must be reachable from both the line and the upper ref.
      tips = run("merge-base", "--all", head, ref.sha).trim().split(/\r?\n/);
      if (tips.some((sha) => !SHA.test(sha))) throw new Error("limite superior sem ancestral comum");
    }
  }
  if (line.shallow) warnings.push(`${line.id}: histórico raso · contagem parcial`);
  return readCommits(run("log", "--no-merges", "--format=%x00%H%x00%cI%x00%s", "--name-only", "-z",
    "--no-renames", "--no-ext-diff", "--no-textconv", ...options, ...tips, "--"));
}

function unitFor(project, file, line) {
  return findMapUnit(project, { path: file, line })?.path ?? (file.includes("/") ? file.split("/")[0] : ".");
}

function catalogRange(start, until, bounds, warnings) {
  const timeOf = (bound, values) => bound.time ?? (values.size === 1 ? [...values][0] : null);
  const low = timeOf(start, bounds.start);
  const high = until ? timeOf(until, bounds.until) : Infinity;
  if (low === null || high === null || high < low) {
    warnings.push("Catálogo: intervalo temporal indisponível ou ambíguo para as refs fornecidas.");
    return null;
  }
  const last = until?.time != null ? high + DAY_MS - 1 : high;
  return (date) => {
    const time = Date.parse(date);
    return (start.time === null ? time > low : time >= low) && time <= last;
  };
}

function datedCatalog(projectId, project, catalog, inRange) {
  if (!inRange) return { missions: null, decisions: null, findings: null };
  const lines = project?.lines ?? [];
  const workspaceProjects = new Map();
  const missions = catalog.missions?.flatMap((mission) => {
    const date = [mission.archivedAt, mission.completedAt].find(inRange);
    if (!date) return [];
    const workspace = typeof mission.workspace === "string" && mission.workspace ? realPath(resolve(mission.workspace)) : null;
    const line = workspace && lines.find((candidate) => pathKey(workspace) === pathKey(realPath(candidate.path)));
    if (!mission.project && !line && workspace && !workspaceProjects.has(workspace)) {
      workspaceProjects.set(workspace, catalog.projectForWorkspace(workspace));
    }
    if ((mission.project ?? (line ? projectId : workspaceProjects.get(workspace))) !== projectId) return [];
    const units = mission.filesTouched && project
      ? sorted(new Set(mission.filesTouched.map((file) => unitFor(project, file, line)))) : null;
    const filesTouchedTotal = mission.filesTouchedTotal ?? mission.filesTouched?.length ?? null;
    return [{
      id: mission.id, state: mission.finalState ?? (mission.completedAt ? "DONE" : null), date,
      filesTouchedTotal, units, unitsPartial: units !== null && filesTouchedTotal > mission.filesTouched.length,
    }];
  }) ?? null;
  const revisions = new Map(catalog.decisions?.map((event) => [event.revision, event]));
  const decisions = new Map();
  for (const event of catalog.decisions ?? []) {
    if (!inRange(event.at)) continue;
    const parents = (event.parents ?? []).map((revision) => revisions.get(revision));
    const created = !parents.some((parent) => parent?.id === event.id && parent.scope === event.scope) && event.state !== "superseded";
    const closed = event.state === "superseded";
    if (!created && !closed) continue;
    const key = JSON.stringify([event.id, event.scope]);
    const item = decisions.get(key) ?? { id: event.id, scope: event.scope, createdAt: null, closedAt: null };
    item.title = event.title;
    item.state = event.state;
    if (created) item.createdAt = event.at;
    if (closed) item.closedAt = event.at;
    decisions.set(key, item);
  }
  const findings = catalog.findings?.flatMap((finding) => {
    const createdAt = inRange(finding.createdAt) ? finding.createdAt : null;
    const closedAt = finding.status !== "open" && inRange(finding.updatedAt) ? finding.updatedAt : null;
    if (!createdAt && !closedAt) return [];
    const file = locateMapFile(finding.file, lines, project?.trunk);
    const unit = file && project ? unitFor(project, file.path, file.line) : null;
    return [{ id: finding.id, text: finding.text, state: finding.status, unit, createdAt, closedAt }];
  }) ?? null;
  return { missions, decisions: catalog.decisions ? [...decisions.values()] : null, findings };
}

export function mapSince(snapshot, projectId, start, until, catalog) {
  const project = snapshot?.projects.find(({ id }) => id === projectId);
  const warnings = [];
  if (!project) warnings.push("Mapa ausente para o projeto. Rode pathos map build.");
  if (catalog.missionWarning) warnings.push(catalog.missionWarning);
  warnings.push(...(snapshot?.problems ?? []), ...(project?.problems ?? []).filter((msg) => msg.startsWith("linhas.")));
  const lines = [];
  const commits = new Map();
  const repos = new Map();
  const bounds = { start: new Set(), until: new Set() };
  for (const line of project ? liveMapLines(project) : []) {
    const key = pathKey(line.repo ?? line.path);
    if (!repos.has(key)) repos.set(key, mapGitRepo());
    const entry = { id: line.id, branch: line.declaration?.ramo ?? line.branch, destination: line.declaration?.destino ?? null,
      commits: null, shallow: Boolean(line.shallow) };
    lines.push(entry);
    let history;
    try {
      history = lineHistory(line, start, until, repos.get(key), warnings, bounds);
    } catch (error) {
      warnings.push(`${line.id}: ${error.message}`);
      continue;
    }
    entry.commits = history.length;
    for (const { sha, subject, date, files } of history) {
      if (!commits.has(sha)) commits.set(sha, { sha, subject, date, lines: [], units: new Set() });
      const commit = commits.get(sha);
      commit.lines.push(line.id);
      for (const file of files) commit.units.add(unitFor(project, file, line));
    }
  }
  const measured = lines.some(({ commits }) => commits !== null);
  const groups = new Map();
  const ordered = [...commits.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date) || a.sha.localeCompare(b.sha))
    .map((commit) => ({ ...commit, units: commit.units.size ? sorted(commit.units) : [null] }));
  for (const commit of ordered) {
    for (const unit of commit.units) {
      if (!groups.has(unit)) groups.set(unit, []);
      groups.get(unit).push(commit.sha);
    }
  }
  const units = sorted(groups.keys()).map((unit) => ({ unit, commits: groups.get(unit) }));
  const temporal = catalogRange(start, until, bounds, warnings);
  const { missions, decisions, findings } = datedCatalog(projectId, project, catalog, temporal);
  const totals = {
    commits: measured ? commits.size : null, lines: lines.length, linesMeasured: lines.filter(({ commits }) => commits !== null).length,
    missions: missions?.length ?? null, decisions: decisions?.length ?? null, findings: findings?.length ?? null,
  };
  return mapView({
    schema: "pathos-map-since-v1", project: projectId, since: start.value, until: until?.value ?? null,
    builtAt: snapshot?.builtAt ?? null, totals, lines, units, commits: ordered, missions, decisions, findings, warnings,
  }, snapshot?.private ?? true);
}

export function formatMapSince(report, budget) {
  const { totals, lines, units, commits, missions, decisions, findings, warnings } = report;
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const out = [
    `PATHOS map since · ${report.project ?? UNKNOWN} · desde ${report.since}${report.until ? ` até ${report.until}` : ""}`,
    `Mapa de ${report.builtAt ?? UNKNOWN} · ${count(totals.commits)} commits únicos sem merges · ${totals.linesMeasured}/${totals.lines} linhas consultadas`,
    `Por linha · ${lines.map(({ id, destination, commits: n, shallow }) =>
      `${id} ${count(n)}${shallow ? " (parcial)" : ""}${destination ? ` → ${destination}` : ""}`).join(" · ") || UNKNOWN}`,
    `Por unidade · ${units.map(({ unit, commits: shas }) => `${unitLabel(unit)} ${shas.length}`).join(" · ") ||
      (totals.commits === 0 ? "nenhum commit" : UNKNOWN)}`,
    `Catálogo · ${count(totals.missions)} missões · ${count(totals.decisions)} decisões · ${count(totals.findings)} achados`,
    ...warnings.map((warning) => `Aviso · ${warning}`),
  ];
  const sections = [
    ...units.map(({ unit, commits: shas }) => [unitLabel(unit), shas.map((sha) => {
      const { subject, lines: members } = bySha.get(sha);
      return `${sha.slice(0, 8)} ${subject} · ${members.join(", ")}`;
    })]),
    ["Missões", missions?.map(({ id, state, filesTouchedTotal, units: touched, unitsPartial }) =>
      `${id} · ${state ?? UNKNOWN} · ${count(filesTouchedTotal)} arquivos · ${touched ? touched.join(", ") || "nenhuma unidade" : UNKNOWN}${unitsPartial ? " (parcial)" : ""}`)],
    ["Decisões", decisions?.map(({ id, title, state, createdAt, closedAt }) =>
      `${id} ${title} · ${state} · ${[createdAt && "criada", closedAt && "fechada"].filter(Boolean).join(" e ")}`)],
    ["Achados", findings?.map(({ id, text, state, createdAt, closedAt }) =>
      `${id} ${text} · ${state} · ${[createdAt && "criado", closedAt && "fechado"].filter(Boolean).join(" e ")}`)],
  ];
  let remaining = sections.reduce((total, [, rows]) => total + (rows?.length ?? 0), 0);
  let used = Buffer.byteLength(out.join("\n"));
  for (const [heading, rows] of sections) {
    let printedHeading = false;
    for (const row of rows ?? []) {
      const detail = `${printedHeading ? "" : `\n${heading}`}\n  ${row}`;
      const bytes = Buffer.byteLength(detail);
      const suffix = remaining > 1 ? Buffer.byteLength(`\n+${remaining - 1} omitidos`) : 0;
      if (used + bytes + suffix > budget * 4) return out.join("\n") + `\n+${remaining} omitidos`;
      if (!printedHeading) out.push(heading);
      out.push(`  ${row}`);
      used += bytes;
      printedHeading = true;
      remaining--;
    }
  }
  return out.join("\n");
}
