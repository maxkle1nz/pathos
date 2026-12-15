import { dependencyLookup, impactSummary } from "./map-impact.mjs";
import { lineHead } from "./map-git.mjs";
import { churnLines, findMapUnit, locateMapFile } from "./map-model.mjs";

const UNKNOWN = "não sei";
const distance = (value) => value ? `+${value.ahead}/−${value.behind}` : UNKNOWN;
const number = (value) => value == null ? UNKNOWN : String(value);
const clean = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");

function redact(text) {
  // Free-form text can contain an absolute path even when the structured file key was normalized.
  return text.replace(
    /(?<![\p{L}\d_./\\-])(?:file:\/\/[^\s"'<>]*|(?:[a-z]:[\\/]|[\\/]{2}|[\\/](?=[^\\/\s]))[^\s"'<>|,;)\]}]*)/giu,
    "[caminho privado]",
  );
}

export function mapView(value, isPrivate) {
  if (typeof value === "string") return clean(isPrivate ? redact(value) : value);
  if (Array.isArray(value)) return value.map((item) => mapView(item, isPrivate));
  if (!value || typeof value !== "object") return value;
  const absolute = /^(?:[a-z]:[\\/]|[\\/]|file:\/\/)/i;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    if (isPrivate && typeof item === "string" && absolute.test(item)) return [];
    return [[mapView(key, isPrivate), mapView(item, isPrivate)]];
  }));
}

function summarizeSection(title, rows, limit) {
  if (!rows.length) return [];
  const suffix = rows.length > limit ? [`  … ${rows.length - limit} outros (map build --json)`] : [];
  return [title, ...rows.slice(0, limit), ...suffix];
}

export function showMap(snapshot, requested) {
  const map = mapView(snapshot, snapshot.private);
  const project = map.projects.find(({ id }) => id === (requested ?? map.selected));
  const out = [
    `PATHOS System Map · ${project?.id ?? "ecossistema"} · ${map.builtAt}`,
    `Ecossistema · ${map.counts.folders} pastas de 1º nível · ${map.counts.gitFolders} com Git verificável · ${map.projects.length} projetos · ${map.blind.length} pontos cegos`,
    ...summarizeSection("Projetos por raiz", map.projects.map((group) => {
      const roots = group.roots.map((root) => root.slice(0, 8)).join(", ") || UNKNOWN;
      const inside = group.lines.filter(({ insideRoot }) => insideRoot).length;
      const name = group.id.startsWith("git-") ? group.trunk?.folder ?? group.id : group.id;
      return `  ${roots} · ${name} · ${inside} locais + ${group.lines.length - inside} worktrees externas${group.lines.some(({ shallow }) => shallow) ? " · histórico raso" : ""}`;
    }), 8),
  ];
  if (project) {
    if (project.importIndex) {
      const { entries, edges, skipped, unresolved } = project.importIndex;
      out.push(`Impacto ESM · ${entries.length} módulos · ${edges} ligações locais · ${skipped} fora do índice · ${unresolved} referências sem destino indexado`);
    }
    const ordered = [...project.lines].sort((a, b) =>
      Number(b.id === project.trunk?.id) - Number(a.id === project.trunk?.id) ||
      Number(Boolean(b.declaration)) - Number(Boolean(a.declaration)) ||
      Number(b.insideRoot) - Number(a.insideRoot) || b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
    const rows = ordered.map((line) => {
      const branch = line.branch ?? "HEAD destacado";
      const main = line.main ? distance(line.main) : "sem main";
      const variant = line.variant ? ` · vs ${line.variant.line} ${distance(line.variant.divergence)}` : "";
      const trunk = line.trunkDistance ? ` · vs ${project.trunk.id} ${distance(line.trunkDistance)}` : "";
      const role = line.declaration?.papel ? ` · ${line.declaration.papel}` : "";
      return `  ${line.id} · ${branch} · ${line.date.slice(0, 10)} ${line.subject.slice(0, 64)} · main ${main} · ${line.state.value} [${line.state.origin}]${line.dirty ? " *" : ""}${role}${variant}${trunk}`;
    });
    out.push(...summarizeSection("Linhas de trabalho (* suja)", rows, 18));
    const units = [...project.units].sort((a, b) =>
      Number(a.path.includes("/")) - Number(b.path.includes("/")) || (churnLines(b) ?? -1) - (churnLines(a) ?? -1));
    if (project.trunk) {
      const title = `Unidades do tronco ${project.trunk.folder} [${project.trunkOrigin}] · ${number(project.trackedFiles)} arquivos · ${number(project.commits30d)} commits sem merges em 30d`;
      const upstream = project.upstream ? `Upstream · ${project.upstream.nome ?? ""} ${project.upstreamRef?.slice(0, 8) ?? UNKNOWN}` : "";
      if (upstream) out.push(upstream);
      out.push(...summarizeSection(title, units.map((unit) => {
        const base = unit.upstream;
        const note = base ? ` · ${base.inherited} herdados / ${base.new} novos · Δ ${base.touched} arquivos +${base.added}/−${base.deleted}` : "";
        return `  ${unit.path} [${unit.origin}] · ${number(unit.files)} arquivos · ${number(churnLines(unit))} linhas em 30d${note}${unit.role ? " · " + unit.role : ""}`;
      }), 10));
      if (project.coverage) {
        const formatCoverage = (coverage) => Object.entries(coverage).map(([ext, c]) =>
          `${ext}: ${c.files} arquivos, ${c.lines} linhas, ${c.bytes} bytes, extrator ${c.extractor ?? "não"} (${c.extracted} extraídos, ${c.unreadable} falhas)`).join("; ");
        out.push(`Cobertura total · ${formatCoverage(project.coverage)}`);
        for (const unit of units) out.push(`  ${unit.path} · ${formatCoverage(unit.coverage ?? {})}`);
      }
      const pairs = project.relations.filter(({ type }) => type === "co_changes_with");
      if (pairs.length) out.push(`Co-mudanças · ${pairs.map(({ from, to, commits }) =>
        `${from.slice(8)}+${to.slice(8)} ${commits}`).join(" · ")}`);
    }
    out.push(...summarizeSection("Pastas declaradas fora do Git", project.outside.map((entry) =>
      `  ${entry.folder} · Git ${entry.git}${entry.papel ? ` · ${entry.papel}` : ""}`), 4));
    out.push(...summarizeSection("Achados", project.findings.map((item) =>
      `  ${item.id} ${item.severity} · ${item.unit ?? item.reason} · ${item.text}`), 8));
    out.push(...summarizeSection("Decisões ligadas a unidades", project.decisions.map((entry) =>
      `  ${entry.id} · ${entry.units.join(", ")} · ${entry.title}`), 4));
  }
  out.push(...summarizeSection("Validação", [...map.problems, ...(project?.problems ?? [])].map((item) => `  ${item}`), 5));
  out.push(...summarizeSection("Pontos cegos", map.blind.map(({ path, folder, reason }) =>
    `  ${path ?? folder} · ${reason}`), 4));
  return out.join("\n");
}

function budgetText(lines, budget) {
  const limit = budget * 4;
  const whole = lines.join("\n");
  if (whole.length <= limit) return whole;
  if (limit <= 7) return UNKNOWN.slice(0, limit);
  const suffix = "\n… [corte]";
  return whole.slice(0, limit - suffix.length).replace(/[\uD800-\uDBFF]$/, "") + suffix;
}

function related(unit, ancestor) {
  return Boolean(ancestor && (unit === ancestor || unit.startsWith(ancestor + "/")));
}

export function mapContext(snapshot, projectId, files, budget, readHead = lineHead) {
  const project = snapshot.projects.find(({ id }) => id === (projectId ?? snapshot.selected)) ??
    (snapshot.projects.length === 1 ? snapshot.projects[0] : null);
  if (!project) return budgetText([`${UNKNOWN}: selecione um projeto do mapa com --project`], budget);
  const locations = files.map((file) => locateMapFile(file, project.lines, project.trunk));
  const lines = new Set([project.trunk, ...locations.map((file) => file?.line)].filter(Boolean));
  const freshness = [];
  for (const line of lines) {
    let head;
    try { head = readHead(line.path); } catch { head = null; }
    if (!head) freshness.push(`${line.id}: ${UNKNOWN}`);
    else if (head !== line.head) freshness.push(`${line.id}: defasada (${line.head.slice(0, 8)} → ${head.slice(0, 8)})`);
  }
  const current = lines.size ? "HEADs consultados iguais ao snapshot" : UNKNOWN;
  const output = [`${project.id} · defasagem: ${freshness.length ? freshness.join("; ") : current} · mapa de ${snapshot.builtAt}`];
  const lookup = dependencyLookup(project.importIndex, /^(?:[a-z]:|\/\/)/i.test(project.trunk?.path ?? ""));
  for (const [index, file] of locations.entries()) {
    const unit = findMapUnit(project, file);
    const label = file?.path ?? files[index];
    if (!unit) {
      output.push(`${label} · unidade: ${UNKNOWN}`);
      continue;
    }
    const base = unit.upstream;
    output.push(`${label} · unidade ${unit.path} [${unit.origin}] · herdado/novo: ${base ?
      `${base.inherited}/${base.new} arquivos no tronco, Δ +${base.added}/−${base.deleted}` : UNKNOWN}`);
    if (file && /\.m?js$/.test(file.path)) {
      const result = file.line?.id === project.trunk?.id ? lookup(file.path, false) : { status: "other-line" };
      output.push("  impacto ESM · " + impactSummary(result));
    }
    if (unit.role) output.push(`  papel: ${unit.role}`);
    const neighbors = unit.neighbors.map(({ unit, commits }) => `${unit} (${commits})`);
    output.push(`  co-mudanças: ${neighbors.join(", ") || (unit.churn30d ? "nenhuma observada" : UNKNOWN)}`);
    const findings = project.findings.filter((item) => related(unit.path, item.unit));
    const decisions = project.decisions.filter((item) => item.units.some((path) => related(unit.path, path)));
    output.push(`  achados: ${findings.map(({ id, text }) => `${id} ${text}`).join(" | ") ||
      (project.catalog.available ? "nenhum ligado" : UNKNOWN)}`);
    output.push(`  decisões: ${decisions.map(({ id, title }) => `${id} ${title}`).join(" | ") || `${UNKNOWN} (sem vínculo por caminho)`}`);
  }
  return budgetText(output.map((line) => mapView(line, snapshot.private)), budget);
}

export function mapImpact(snapshot, projectId, files, budget, json = false, readHead = lineHead) {
  const project = snapshot.projects.find(({ id }) => id === (projectId ?? snapshot.selected));
  if (!project?.trunk) throw Error("Selecione um projeto com tronco Git no mapa.");
  const { trunk, importIndex: index } = project;
  if (!index) throw Error("Mapa anterior ao índice de importações. Reconstrua com pathos map build.");
  let current = null;
  try { current = readHead(trunk.path); } catch { /* unavailable checkout */ }
  const status = !current ? "unknown" : current === trunk.head ? "same-head" : "stale";
  const lookup = dependencyLookup(index, /^(?:[a-z]:|\/\/)/i.test(trunk.path));
  const targets = [...new Set(files)].map(name => {
    const file = locateMapFile(name, project.lines, trunk);
    if (!file) return { status: "unknown" };
    if (file.line?.id !== trunk.id) return { status: "other-line", path: file.path };
    const result = lookup(file.path);
    const unit = findMapUnit(project, file);
    return { path: file.path, role: unit?.path === file.path ? unit.role : null, ...result };
  });
  const report = mapView({
    project: project.id, builtAt: snapshot.builtAt, head: trunk.head, currentHead: current,
    status, dirtyAtBuild: Boolean(trunk.dirty), scope: "tracked-relative-esm-and-url-literals", testsExecuted: false,
    indexed: index.entries.length, edges: index.edges, skipped: index.skipped, unresolved: index.unresolved, targets,
  }, snapshot.private);
  if (json) return JSON.stringify(report, null, 2);
  const freshness = status === "same-head" ? "mesmo HEAD" :
    status === "stale" ? "HEAD defasado, reconstrua o mapa" : "HEAD indisponível";
  const lines = [
    "Impacto ESM · " + report.project + " · " + freshness + " · " + report.builtAt,
    "Imports e URLs locais literais. Processos e caminhos calculados podem faltar. Testes sugeridos, sem execução. Reconstrua após edições locais.",
  ];
  if (report.skipped || report.unresolved) {
    lines.push("Fora do índice · " + report.skipped + " arquivos · " + report.unresolved + " referências sem destino indexado");
  }
  function group(title, items, cap = 6) {
    const more = items.length > cap ? " · +" + (items.length - cap) + " em --json" : "";
    return "  " + title + " (" + items.length + ") " + items.slice(0, cap).join(", ") + more;
  }
  for (const target of report.targets) {
    lines.push(target.path ?? UNKNOWN);
    if (target.status !== "indexed") { lines.push("  " + impactSummary(target)); continue; }
    if (target.role) lines.push("  " + target.role.slice(0, 180) + (target.role.length > 180 ? "…" : ""));
    const via = hit => hit.path + (hit.url ? " [URL]" : "") + (hit.depth > 1 ? " via " + hit.via : "");
    lines.push(group("Consumidores diretos", target.direct.map(path => path + (target.referencedBy.includes(path) ? " [URL]" : ""))));
    lines.push(group("Testes diretos", target.tests.filter(hit => hit.depth === 1).map(via)));
    lines.push(group("Importa", target.imports));
    if (target.urls.length) lines.push(group("Referências por URL", target.urls));
    lines.push(group("Consumidores indiretos", target.indirect.map(via)));
    lines.push(group("Testes indiretos", target.tests.filter(hit => hit.depth > 1).map(via)));
  }
  return budgetText(lines, budget);
}
