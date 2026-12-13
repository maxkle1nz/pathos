#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LINE_WARN_THRESHOLD = 800;

const FORBIDDEN_PATTERNS = [
  {
    label: "Windows local user path",
    regex: new RegExp(["c:", "users", ""].join("[/\\\\]"), "i"),
  },
  {
    label: "macOS local user path",
    regex: new RegExp(["", "Users", ""].join("/")),
  },
  {
    label: "local Projects path",
    regex: new RegExp(["d:", "projects"].join("[/\\\\]") + "(?=[/\\\\]|$|\\b)", "i"),
  },
];

function git(args, cwd, options = {}) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
      windowsHide: true,
      cwd,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (options.allowFail) return null;
    const detail = (error.stderr || error.message || "").trim();
    throw new Error(`git ${args.join(" ")} failed: ${detail}`);
  }
}

function gitShow(rev, file, cwd) {
  const out = git(["show", `${rev}:${file}`], cwd, { allowFail: true });
  return out ?? "";
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractMainBlock(source) {
  const idx = source.search(/(?:async\s+)?function\s+main\s*\(/);
  return idx === -1 ? source : source.slice(idx);
}

function extractHelpBlock(source) {
  const match = source.match(/function\s+help(?:Text)?\s*\([^)]*\)\s*\{[\s\S]*?(?:console\.log\(|return\s+)`([\s\S]*?)`/);
  return match ? match[1] : "";
}

function scanIfConditions(code) {
  const conditions = [];
  const re = /\bif\s*\(/g;
  let match;
  while ((match = re.exec(code)) !== null) {
    let depth = 1;
    let i = match.index + match[0].length;
    const start = i;
    let quote = null;
    while (i < code.length && depth > 0) {
      const ch = code[i];
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0) break;
      }
      i += 1;
    }
    if (depth === 0) {
      conditions.push(code.slice(start, i));
    }
  }
  return conditions;
}

export function extractRouterCommands(source) {
  const topLevel = new Set();
  const subcommands = new Map();
  const addSub = (group, sub) => {
    if (!group || !sub || sub === "help") return;
    if (!subcommands.has(group)) subcommands.set(group, new Set());
    subcommands.get(group).add(sub);
  };

  const mainCode = extractMainBlock(source);
  for (const cond of scanIfConditions(mainCode)) {
    const cmds = [...cond.matchAll(/\bcommand\s*===\s*["']([a-z0-9-]+)["']/g)]
      .map((m) => m[1])
      .filter((cmd) => cmd !== "help");
    if (cmds.length === 0) continue;
    const subs = [...cond.matchAll(/\bsubcommand\s*===\s*["']([a-z0-9-]+)["']/g)]
      .map((m) => m[1])
      .filter((sub) => sub !== "help");
    for (const cmd of cmds) {
      topLevel.add(cmd);
      for (const sub of subs) {
        addSub(cmd, sub);
      }
    }
  }

  const helpText = extractHelpBlock(source);
  for (const rawLine of helpText.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = line.match(/^pathos\s+([a-z0-9-]+)(?:\s+(\S+))?/);
    if (!match) continue;
    const [, cmd, second] = match;
    if (!cmd || cmd === "help") continue;
    topLevel.add(cmd);
    if (!second) continue;
    const groupMatch = second.match(/^<([a-z0-9-]+(?:\|[a-z0-9-]+)+)>$/);
    if (groupMatch) {
      for (const sub of groupMatch[1].split("|")) {
        addSub(cmd, sub);
      }
    } else if (/^[a-z][a-z0-9-]*$/.test(second)) {
      addSub(cmd, second);
    }
  }

  return { topLevel, subcommands };
}

function isTopLevelMentioned(manualText, cmd) {
  const e = escapeRegExp(cmd);
  return new RegExp(`(?:\\bpathos\\s+${e}\\b|\\\`[^\\\`]*\\b${e}\\b[^\\\`]*\\\`)`).test(manualText);
}

function isSubcommandMentioned(manualText, group, sub, isNewGroup) {
  const g = escapeRegExp(group);
  const s = escapeRegExp(sub);
  if (new RegExp(`\\b${g}\\s+${s}\\b`).test(manualText)) return true;
  if (isNewGroup && new RegExp(`\\\`[^\\\`]*\\b${s}\\b[^\\\`]*\\\``).test(manualText)) return true;
  return false;
}

function parseNameStatus(output) {
  const entries = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const status = line.slice(0, tab).trim();
    const path = line.slice(tab + 1).trim().replaceAll("\\", "/");
    entries.push({ status, path });
  }
  return entries;
}

function parseAddedLineCount(numstatOutput) {
  let total = 0;
  for (const line of numstatOutput.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [added] = line.split("\t");
    const count = Number.parseInt(added, 10);
    if (Number.isFinite(count)) total += count;
  }
  return total;
}

function findForbiddenInAddedDiff(diffOutput) {
  const hits = [];
  let currentFile = null;
  for (const line of diffOutput.split(/\r?\n/)) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      currentFile = target === "/dev/null" ? null : target.replace(/^b\//, "").replaceAll("\\", "/");
      continue;
    }
    if (line.startsWith("--- ") || line.startsWith("diff --git ") || line.startsWith("@@ ")) {
      continue;
    }
    if (!line.startsWith("+") || !currentFile) continue;
    const text = line.slice(1);
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (pattern.regex.test(text)) {
        hits.push({ file: currentFile, label: pattern.label, line: text.trim().slice(0, 140) });
      }
    }
  }
  return hits;
}

export function checkPr({ base = "origin/main", head = "HEAD", cwd = process.cwd() } = {}) {
  const mergeBase = git(["merge-base", base, head], cwd).trim();
  const entries = parseNameStatus(git(["diff", "--name-status", "--no-renames", mergeBase, head], cwd));
  const changedFiles = entries.map((e) => e.path);
  const addedOrModified = entries.filter((e) => !e.status.startsWith("D")).map((e) => e.path);

  const errors = [];
  const warnings = [];

  // 1. README.md and README.pt-BR.md must change together.
  const hasEnReadme = changedFiles.includes("README.md");
  const hasPtReadme = changedFiles.includes("README.pt-BR.md");
  if (hasEnReadme !== hasPtReadme) {
    const changed = hasEnReadme ? "README.md" : "README.pt-BR.md";
    const missing = hasEnReadme ? "README.pt-BR.md" : "README.md";
    errors.push(`README sync: ${changed} changed without updating ${missing}.`);
  }

  // 2. Changes in skill/bin/*.mjs require changes in skill/test/.
  const changedBin = changedFiles.filter((file) => /^skill\/bin\/[^/]+\.mjs$/.test(file));
  const changedTests = changedFiles.filter((file) => file.startsWith("skill/test/"));
  if (changedBin.length > 0 && changedTests.length === 0) {
    errors.push(`Missing tests: ${changedBin.join(", ")} changed without any change in skill/test/.`);
  }

  // 3. New router commands in skill/bin/pathos.mjs must be mentioned in skill/PATHOS.md.
  if (changedFiles.includes("skill/bin/pathos.mjs")) {
    const baseRouter = gitShow(mergeBase, "skill/bin/pathos.mjs", cwd);
    const headRouter = gitShow(head, "skill/bin/pathos.mjs", cwd);
    const baseCommands = extractRouterCommands(baseRouter);
    const headCommands = extractRouterCommands(headRouter);
    const manualText = gitShow(head, "skill/PATHOS.md", cwd);

    const newTopLevel = new Set();
    for (const cmd of headCommands.topLevel) {
      if (!baseCommands.topLevel.has(cmd)) {
        newTopLevel.add(cmd);
        if (!isTopLevelMentioned(manualText, cmd)) {
          errors.push(`Undocumented router command: "pathos ${cmd}" added in skill/bin/pathos.mjs without mention in skill/PATHOS.md.`);
        }
      }
    }

    for (const [group, subs] of headCommands.subcommands) {
      const baseSubs = baseCommands.subcommands.get(group);
      const isNewGroup = newTopLevel.has(group);
      for (const sub of subs) {
        if (!baseSubs?.has(sub)) {
          if (!isSubcommandMentioned(manualText, group, sub, isNewGroup)) {
            errors.push(`Undocumented router command: "pathos ${group} ${sub}" added in skill/bin/pathos.mjs without mention in skill/PATHOS.md.`);
          }
        }
      }
    }
  }

  // 4. Forbid .agent/ files and local user/project paths in the added diff.
  for (const file of addedOrModified) {
    if (/(?:^|\/)\.agent(?:\/|$)/.test(file)) {
      errors.push(`Forbidden file in PR diff: ${file} (.agent/ files must not be committed).`);
    }
  }

  const addedDiff = git(["diff", "-U0", "--no-color", "--no-renames", mergeBase, head], cwd);
  for (const hit of findForbiddenInAddedDiff(addedDiff)) {
    errors.push(`Forbidden local path (${hit.label}) added in ${hit.file}: ${hit.line}`);
  }

  // 5. Warn (without failing) above 800 added lines.
  const addedLines = parseAddedLineCount(git(["diff", "--numstat", "--no-renames", mergeBase, head], cwd));
  if (addedLines > LINE_WARN_THRESHOLD) {
    warnings.push(`PR adds ${addedLines} lines (> ${LINE_WARN_THRESHOLD}); consider splitting smaller PRs.`);
  }

  return {
    ok: errors.length === 0,
    base,
    head,
    mergeBase,
    changedFiles,
    addedLines,
    warnings,
    errors,
  };
}

function parseCliArgs(argv) {
  const opts = { base: "origin/main", head: "HEAD", json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--base" && argv[i + 1]) {
      opts.base = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--base=")) {
      opts.base = arg.slice("--base=".length);
    } else if (arg === "--head" && argv[i + 1]) {
      opts.head = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--head=")) {
      opts.head = arg.slice("--head=".length);
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = checkPr(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const warning of result.warnings) {
      console.warn(`WARNING: ${warning}`);
    }
    for (const error of result.errors) {
      console.error(`ERROR: ${error}`);
    }
    if (result.ok) {
      console.log(`PR hygiene ok (${result.changedFiles.length} files changed, +${result.addedLines} lines).`);
    }
  }
  process.exitCode = result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
