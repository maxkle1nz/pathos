import { listProjects } from "./memory.mjs";

const USAGE = "pathos projects list [--json]";

function line(project) {
  return [
    project.slug,
    project.enrolled ? "enrolled" : "not-enrolled",
    project.records + " records",
    project.lastEventAt ? "last " + project.lastEventAt : "no events",
    project.roots.join(", "),
  ].join("  ");
}

// Read-only view of the memory catalog: which projects exist, where they live and how recently they moved.
export function runProjectsCli(args, subcommand, out = (text) => console.log(text)) {
  if (args.help) {
    out("Usage:\n  " + USAGE + "\n\nExample:\n  pathos projects list --json");
    return 0;
  }
  if (subcommand !== undefined && subcommand !== "list") {
    process.stderr.write("Unknown subcommand: projects " + subcommand + ". Usage: " + USAGE + "\n");
    return 1;
  }
  const unknown = Object.keys(args).filter((name) => args[name] !== undefined && !["_", "help", "json"].includes(name));
  if (unknown.length) {
    process.stderr.write("Unknown flag: --" + unknown[0] + ". Usage: " + USAGE + "\n");
    return 1;
  }
  const projects = listProjects();
  if (args.json) out(JSON.stringify(projects, null, 2));
  else out(projects.length ? projects.map(line).join("\n") : "No project is enrolled yet. Try: pathos memory init <slug>");
  return 0;
}
