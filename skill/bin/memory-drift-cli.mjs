import { assertKnownFlags, listProjects, MEMORY_FLAG_SPECS } from "./memory.mjs";
import { runDrift } from "./memory-drift.mjs";

function format(report) {
  if (report.error) return report.project + " · " + report.error;
  const { project, issues, review, tracked, pinned } = report;
  const lines = [
    project + " · " + (pinned ? "referência fixada" : "sem referência") +
      " · " + tracked + " rastreados · " + issues.length + " divergências · " + review.length + " para revisar · " + report.skipped.length + " sem verificação",
  ];
  for (const [prefix, entries] of [["!", issues], ["?", review]]) {
    for (const { kind, id } of entries.slice(0, 6)) lines.push(prefix + " " + kind + " · " + id);
    if (entries.length > 6) lines.push("… +" + (entries.length - 6) + " · --json");
  }
  return lines.join("\n");
}

export async function runDriftCli(args, cwd) {
  const spec = MEMORY_FLAG_SPECS.memory.drift;
  assertKnownFlags(args, spec.allowed, spec.usage);
  if (args._.length !== 2 || (args.all && (args.pin || args.project)) ||
      [args.all, args.pin, args.json].some(value => value !== undefined && value !== true)) {
    throw new Error(spec.usage + " (pin one project at a time)");
  }
  const reports = [];
  if (args.all) {
    for (const { slug } of listProjects()) {
      try { reports.push(await runDrift({ cwd, project: slug })); }
      catch { reports.push({ project: slug, error: "unavailable" }); }
    }
  } else {
    reports.push(await runDrift({ cwd, project: args.project, pin: args.pin === true }));
  }
  const data = args.all ? { schema: "pathos-memory-drift-all-v1", reports } : reports[0];
  console.log(args.json ? JSON.stringify(data, null, 2) : reports.map(format).join("\n\n"));
  if (reports.some(report => report.error)) return 2;
  return reports.some(report => report.issues.length) ? 1 : 0;
}
