#!/usr/bin/env node
// Fails when a PATHOS capability exists in the CLI but agents and readers cannot learn about it:
// every command group must be in both READMEs and in the agent field manual, and the system map must
// cover every tracked top-level folder. Run by `npm run lint:docs` and CI.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(join(root, file), "utf8");
const problems = [];

// CI never grants local write access. Compare all maintained copies with their sources.
const { runJanitor } = await import(pathToFileURL(join(root, "skill/bin/janitor-engine.mjs")).href);
const janitor = runJanitor(root, JSON.parse(read(".pathos/janitor.json")));
for (const file of janitor.changed) {
  problems.push(file + " is stale. Review the manifest and run pathos janitor apply in an enabled checkout.");
}

const help = execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "skill/bin/pathos.mjs", "--help"],
  { windowsHide: true, cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const groups = [...new Set([...help.matchAll(/^\s+pathos ([a-z][a-z0-9-]*)/gm)].map((match) => match[1]))].sort();
if (groups.length < 10) problems.push("could not read the command groups from `pathos --help` (" + groups.length + " found)");

// 1. Every command group is documented where humans and agents look.
const documents = ["README.md", "README.pt-BR.md", "skill/PATHOS.md"];
for (const file of documents) {
  const body = read(file);
  for (const group of groups) {
    if (!new RegExp("pathos " + group + "(?![a-z0-9-])").test(body)) problems.push(file + " does not mention `pathos " + group + "`");
  }
}

// 2. The system map is valid and covers every tracked top-level folder.
const { parseManifest, validateManifest } = await import(pathToFileURL(join(root, "skill/bin/map-manifest.mjs")).href);
const parsed = parseManifest(read("docs/system-map.yml"));
const mapProblems = [...parsed.problems];
const manifest = validateManifest(parsed.manifest, mapProblems);
for (const issue of mapProblems) problems.push("docs/system-map.yml: " + issue);
const tracked = execFileSync("git", ["ls-tree", "-d", "--name-only", "HEAD"], { windowsHide: true, cwd: root, encoding: "utf8" })
  .split(/\r?\n/).filter(Boolean);
for (const dir of tracked) {
  if (!Object.hasOwn(manifest.unidades, dir)) problems.push("docs/system-map.yml has no unit for the top-level folder " + dir);
}
for (const unit of Object.keys(manifest.unidades)) {
  if (!existsSync(join(root, unit))) problems.push("docs/system-map.yml lists " + unit + ", which does not exist");
}

// N1ND is a product within PATHOS. Every tracked engine module must be discoverable.
const modules = execFileSync("git", ["ls-files", "--", "skill/bin/n1nd/*.py"],
  { windowsHide: true, cwd: root, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
const n1nd = manifest.produtos.find(product => product.nome === "n1nd");
for (const unit of ["skill/bin/n1nd", "skill/bin/n1nd.mjs", "docs/n1nd.md", "skill/test/n1nd"]) {
  if (!n1nd?.de?.includes(unit)) problems.push("Missing N1ND product entry for " + unit);
}
for (const file of modules) {
  if (!manifest.unidades[file]?.papel) problems.push("Missing N1ND map role for " + file);
}

// 3. Local-only parity between the Claude and Codex global rules (CI machines do not have them).
const globals = [join(homedir(), ".claude", "CLAUDE.md"), join(homedir(), ".codex", "AGENTS.md")];
const warnings = [];
if (globals.every((file) => existsSync(file))) {
  const [claude, codex] = globals.map((file) => readFileSync(file, "utf8"));
  for (const group of groups) {
    const inClaude = claude.includes("pathos " + group);
    const inCodex = codex.includes("pathos " + group);
    if (inClaude !== inCodex) warnings.push("global rules differ on `pathos " + group + "`: " + (inClaude ? "only CLAUDE.md" : "only AGENTS.md"));
  }
  for (const [file, body] of [[globals[0], claude], [globals[1], codex]]) {
    if (!body.includes("PATHOS.md")) warnings.push(file + " does not point agents to the PATHOS.md field manual");
  }
}

for (const warning of warnings) console.warn("warning: " + warning);
if (problems.length) {
  console.error(problems.map((problem) => "- " + problem).join("\n"));
  console.error("\nUpdate README.md, README.pt-BR.md, skill/PATHOS.md and docs/system-map.yml in the same PR as the capability.");
  process.exit(1);
}
console.log("Agent docs cover " + groups.length + " command groups; the system map covers " + tracked.length + " top-level folders.");
