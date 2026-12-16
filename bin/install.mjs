#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { profiles, planHooks } from "../skill/bin/hook-config.mjs";
import { shimBodies } from "../skill/bin/pathos-shims.mjs";

const usage = `Usage: node bin/install.mjs codex|claude [options]
  Default      Preview skills, global guidance, CLI and launchers. Writes nothing.
  --apply      Install into the selected client profile
  --hooks      Also merge PATHOS session hooks for automatic Specialist discovery
  --bin-dir    Launcher folder (default ~/.local/bin). PATH is never edited.
  --no-shim    Keep the current launchers, e.g. when adding a second client
  --upgrade    Back up and replace differing PATHOS skill files
  --json       Print the plan or installation result as JSON`;

const source = fileURLToPath(new URL("../skill", import.meta.url));
function inside(root, file) {
  const rel = relative(root, file);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

// Check every component, including dangling links and Windows junctions.
function inspect(file) {
  const parent = dirname(file);
  if (parent !== file) {
    const dir = inspect(parent);
    if (dir && !dir.isDirectory()) throw new Error("Expected a directory at " + parent);
  }
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error("Refusing to follow a link at " + file);
  return stat;
}
function read(file) {
  const info = inspect(file);
  if (!info) return null;
  if (!info.isFile()) throw new Error("Expected a regular file at " + file);
  return readFileSync(file);
}

// Enumerate the runtime only. Ignore local tests, caches and credentials.
function* runtime(folder = source) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Linked source file at " + path);
    if (entry.name.startsWith(".") || ["test", "tests", "__pycache__", "node_modules"].includes(entry.name)) continue;
    if (entry.isDirectory()) {
      if (folder !== source || ["agents", "agy", "bin", "references", "autorefresh"].includes(entry.name)) yield* runtime(path);
    } else if (entry.isFile() && (folder === source ? ["SKILL.md", "PATHOS.md", "N1ND.md"].includes(entry.name)
      : /^(LICENSE|.+\.(m?js|md|sh|py|toml|ya?ml))$/.test(entry.name) ||
        ["plugin.json", "hooks.json", "en.json", "pt-BR.json", "openai-rates.json", "usage-rates.json"].includes(entry.name))) {
      yield relative(source, path);
    }
  }
}

function install() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    hooks: { type: "boolean" }, apply: { type: "boolean" }, upgrade: { type: "boolean" },
    "bin-dir": { type: "string" }, "no-shim": { type: "boolean" }, json: { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  const [client] = positionals;
  if (values.help) return console.log(usage);
  if (positionals.length !== 1 || !["codex", "claude"].includes(client)) throw new Error(usage);
  if (Number(process.versions.node.split(".")[0]) !== 24) throw new Error("PATHOS requires Node.js 24.");
  if (values["bin-dir"] !== undefined && (!values["bin-dir"].trim() || values["no-shim"])) throw new Error(usage);
  const configFile = resolve(profiles[client].file);
  const profile = dirname(configFile);
  const target = join(profile, "skills", "pathos");
  const cli = join(target, "bin", "pathos.mjs");
  const bin = values["no-shim"] ? null : resolve(values["bin-dir"] ?? join(homedir(), ".local", "bin"));
  if (inside(source, target) || inside(target, source) || (bin && (inside(target, bin) || inside(source, bin)))) {
    throw new Error("Choose separate source, skill and launcher directories.");
  }
  const backupRoot = join(profile, ".pathos-backups", randomUUID());
  const changes = [];
  const add = (file, data, key, mode = 0o600, old = read(file)) => {
    if (old?.equals(data)) return;
    if (old && key.startsWith("launchers/")) throw new Error("Different launcher at " + file + ". Use --no-shim or --bin-dir.");
    if (old && key.startsWith("skill/") && !values.upgrade) throw new Error("Existing PATHOS files differ. Review with --upgrade before applying.");
    const backup = old ? join(backupRoot, key + ".bak") : null;
    if (backup && inspect(backup)) throw new Error("Backup already exists.");
    changes.push({ file, data, mode, old, backup });
  };
  if (inspect(target) && readdirSync(target).length) {
    const descriptor = read(join(target, "SKILL.md"));
    if (!/^name:\s*pathos\s*$/m.test(descriptor?.toString() ?? "")) throw new Error("Unrecognized skill at " + target);
  }
  const files = [...runtime()];
  const modules = [
    "__init__", "__main__", "agent", "anchors", "automatic", "build", "collective", "discovery", "edit", "safe_copy", "engine",
    "declarations", "semantic", "free_refs", "intent", "learning", "multi", "operations", "parts", "rpc", "select_text", "selective", "storage", "transfer",
  ];
  const components = ["adoption", "auto", "brief", "context", "economy", "git", "gold", "hermes", "hermes-stats", "janitor", "loop", "manifest", "meter", "metrics", "net", "policy", "pool", "post", "read", "reasons", "regression", "repeat", "results", "routing", "shared", "symbol", "worker"];
  const engine = [
    ...modules.map(name => "bin/n1nd/" + name + ".py"),
    "bin/n1nd.mjs", "bin/mission-plan.mjs", "references/agent-sync.md",
    ...components.map(name => "bin/n1nd-" + name + ".mjs"),
  ];
  const specialistModules = ["artifact", "dashboard", "delta", "dependencies", "draft", "exact", "ledger",
    "local", "notice", "overview", "proof", "proposal", "read", "receipt", "resource", "route", "team", "tree"];
  for (const required of [...engine, "bin/specialist.mjs", ...specialistModules.map(name => "bin/specialist-" + name + ".mjs"),
    "N1ND.md", "SKILL.md", "PATHOS.md", "agy/LICENSE", "bin/pathos.mjs", "bin/memory-hook.mjs",
    "bin/map-impact.mjs", "bin/map-imports.mjs",
    "bin/janitor.mjs", "bin/janitor-worktree.mjs", "bin/janitor-engine.mjs", "bin/janitor-watch.mjs",
    "bin/janitor-reader.mjs", "bin/janitor-pairs.mjs", "bin/janitor-review.mjs",
    "bin/janitor-map.mjs", "bin/janitor-map-yaml.mjs", "bin/janitor-map-git.mjs",
    "bin/janitor-diff.mjs", "bin/janitor-diff-cloud.mjs", "bin/janitor-diff-git.mjs",
    "bin/janitor-diff-lines.mjs",
    "bin/janitor-model.mjs", "bin/janitor-decision.mjs", "bin/janitor-cerebras.mjs", "bin/janitor-budget.mjs",
    "bin/janitor-prose.mjs", "bin/janitor-index.mjs", "bin/janitor-catalog.mjs"]) {
    if (!files.includes(join(...required.split("/")))) throw new Error("Missing runtime file " + required);
  }
  const version = read(join(source, "bin", "n1nd", "__init__.py")).toString()
    .match(/^__version__ = ["']([a-zA-Z0-9.+-]+)["']/m)?.[1];
  if (!version) throw new Error("Missing N1ND version.");
  const n1nd = { version, python: "3.10+", modules: modules.length, promptHookRequested: !!values.hooks };
  const license = read(join(source, "..", "LICENSE"));
  if (!license) throw new Error("Missing PATHOS license.");
  for (const name of files) add(join(target, name), read(join(source, name)), "skill/" + name, name.endsWith(".sh") ? 0o700 : 0o600);
  const manual = read(join(source, "N1ND.md"));
  const skill = join(profile, "skills", "n1nd", "SKILL.md");
  const previous = read(skill);
  if (previous && !/^name:\s*n1nd\s*$/m.test(previous.toString())) throw new Error("Unrecognized skill at " + skill);
  add(skill, manual, "skill/n1nd/SKILL.md");
  const globalFile = join(profile, client === "codex" ? "AGENTS.md" : "CLAUDE.md");
  const prior = read(globalFile);
  const globalText = prior?.toString() ?? "";
  if (globalText.includes("\u0000") || globalText.includes("\ufffd")) throw new Error("Expected UTF-8 global instructions");
  const rule = read(join(source, "references", "agent-sync.md")).toString().trim();
  const start = "<!-- pathos-guidance -->", end = "<!-- /pathos-guidance -->";
  const specialist = { firstStep: "pathos specialist status", discoveryHookRequested: !!values.hooks,
    guide: join(target, "PATHOS.md"), guidance: globalFile };
  if (!rule.startsWith(start) || !rule.endsWith(end) || rule.lastIndexOf(start) !== 0 ||
      rule.indexOf(end) !== rule.length - end.length || !rule.includes(specialist.firstStep))
    throw new Error("Missing or invalid Specialist guidance in references/agent-sync.md");
  for (const guide of ["PATHOS.md", "SKILL.md"]) {
    if (!read(join(source, guide)).includes(specialist.firstStep)) throw new Error("Missing Specialist guidance in " + guide);
  }
  const a = globalText.indexOf(start), z = globalText.indexOf(end);
  if ((a < 0) !== (z < 0) || z < a || a !== globalText.lastIndexOf(start) || z !== globalText.lastIndexOf(end))
    throw new Error("Ambiguous managed PATHOS guidance");
  const updated = a < 0 ? globalText + (globalText ? "\n\n" : "") + rule + "\n"
    : globalText.slice(0,a) + rule + globalText.slice(z+end.length);
  add(globalFile,Buffer.from(updated),"global/"+basename(globalFile),0o600,prior);
  add(join(target, "LICENSE"), license, "skill/LICENSE");
  if (bin) {
    for (const [name, body] of Object.entries(shimBodies(cli))) {
      add(join(bin, name), Buffer.from(body), "launchers/" + name, name === "pathos" ? 0o755 : 0o600);
    }
  }
  let events = [];
  specialist.discoveryHookPresent = null;
  if (!values.hooks) {
    try {
      const config = read(configFile);
      specialist.discoveryHookPresent = !!config &&
        !planHooks(client, join(target, "bin", "memory-hook.mjs"), config.toString()).added.SessionStart;
    } catch { /* An unreadable configuration remains unknown. Do not change it. */ }
  }
  if (values.hooks) {
    const old = read(configFile);
    if (old && !old.toString().trim()) throw new Error("Empty configuration at " + configFile);
    const { added, config } = planHooks(client, join(target, "bin", "memory-hook.mjs"), old?.toString() ?? null);
    events = Object.keys(added);
    specialist.discoveryHookPresent = !events.includes("SessionStart");
    for (const event of events) {
      const handlers = config.hooks[event].flatMap(group => group?.hooks ?? []);
      if (handlers.filter(item => /memory-hook\.mjs/.test(item?.command ?? "")).length > 1) {
        throw new Error("Existing PATHOS hook at " + event + ". Review the old configuration or omit --hooks.");
      }
    }
    if (events.length) add(configFile, Buffer.from(JSON.stringify(config, null, 2) + "\n"), basename(configFile), 0o600, old);
  }
  // Preflight the entire plan before writing. Back up originals first, install hooks last.
  if (values.apply) {
    for (const { old, backup } of changes) {
      if (!backup) continue;
      mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
      writeFileSync(backup, old, { mode: 0o600, flag: "wx" });
    }
    for (const { file, data, old, mode } of changes) {
      const current = read(file);
      if (old ? !current?.equals(old) : current !== null) throw new Error("File changed during install at " + file);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      if (old) {
        const temp = file + "." + randomUUID() + ".tmp";
        writeFileSync(temp, data, { mode, flag: "wx" });
        renameSync(temp, file);
      } else {
        writeFileSync(file, data, { mode, flag: "wx" });
      }
      if (mode & 0o100) chmodSync(file, mode);
    }
  }
  if (values.apply && values.hooks) specialist.discoveryHookPresent = !planHooks(client, join(target,"bin","memory-hook.mjs"),read(configFile).toString()).added.SessionStart;
  const onPath = bin && (process.env.PATH ?? "").split(delimiter).some(dir => dir && relative(resolve(dir), bin) === "");
  const report = { mode: values.apply ? "applied" : "preview", client, target, cli, bin, onPath,
    n1nd, specialist, config: values.hooks ? configFile : null, addedEvents: events, count: changes.length,
    backups: changes.some(item => item.backup) ? backupRoot : null,
    files: changes.map(({ file, backup }) => ({ file, backup })) };
  if (values.json) return console.log(JSON.stringify(report, null, 2));
  console.log("PATHOS · " + client + " · " + report.mode + " · " + changes.length + " file(s) to change");
  console.log("Skill   " + target);
  console.log("Specialist · " + specialist.firstStep + " · " + specialist.guide);
  console.log("Discovery · " + (specialist.discoveryHookPresent === true ? "SessionStart hook present" :
    specialist.discoveryHookRequested ? "SessionStart hook requested" :
    specialist.discoveryHookPresent === false ? "add --hooks for session discovery" : "SessionStart hook status unknown"));
  console.log("N1ND    " + version + " (requires Python " + n1nd.python + ", recipe syntax needs a trusted absolute PATHOS_PYTHON outside the project if overriding)");
  if (bin) console.log("CLI     " + bin + (onPath ? "" : " (outside PATH)"));
  if (values.hooks) console.log("Hooks   " + configFile + " (" + events.length + " event changes)");
  if (report.backups) console.log("Backups " + backupRoot);
  if (!values.apply) console.log("No files written. Add --apply to install. Use --json for the complete file list.");
  else console.log("Check   " + (onPath ? "pathos --help" : 'node "' + cli + '" --help'));
}

try { install(); } catch (error) {
  console.error("PATHOS install failed. " + error.message);
  process.exitCode = 1;
}
