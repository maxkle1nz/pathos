import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unknownSubcommand } from "./cli-diagnostics.mjs";
import { formatFinding, listFindings } from "./found.mjs";
import { assertKnownFlags, detectClient, isSensitive, projectForCwd, runMemory } from "./memory.mjs";
import { isReadOnlyCatalog, READ_ONLY_CATALOG } from "./usage-pending.mjs";

export const SESSION_CLOSE_USAGE = 'pathos session close [--project <slug>] --mission <scope> --stage <id> --summary "<text>" --next "<action>" [--next "<action>" ...] [--ficha-line "<text>" ...] [--client codex|claude|antigravity] [--session <id>] [--dry-run]';

function oneLine(value) {
  return String(value).replace(/\s*\r?\n\s*/g, " ");
}

function argument(value, flag, max) {
  if (typeof value !== "string" || !value.trim() || value.length > max ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value) || isSensitive(value)) {
    throw new Error(`Invalid or sensitive --${flag}. Expected one non-empty line up to ${max} characters. Try: ${SESSION_CLOSE_USAGE}`);
  }
  return value.trim();
}

function values(value) {
  return Array.isArray(value) ? value : [value];
}

function dateStamp(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("");
}

function handoffFile(cwd, name, { project, mission, stage, summary, next }) {
  const [root, build] = execFileSync("git", ["rev-parse", "--show-toplevel", "--verify", "HEAD"], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim().split(/\r?\n/);
  const slug = project ?? projectForCwd(cwd);
  const findings = slug ? listFindings({ project: slug, open: true, cwd }).findings : [];
  const content = [
    "# Fechamento da sessão", "", `Projeto: ${slug ?? "sem cadastro"}`, `Missão: ${mission}`, `Etapa: ${stage}`,
    `Git HEAD: ${build}`, "", "## Resumo", "", summary, "", "## Próximos passos", "",
    ...next.map((action, i) => `${i + 1}. ${action}`), "", "## Achados abertos", "",
    ...(findings.length ? findings.map((finding) => "- " + formatFinding(finding)) :
      [slug ? "Nenhum achado aberto." : "Projeto não cadastrado para consultar achados."]), "",
  ].join("\n");

  const directory = join(root, ".agent");
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error(".agent must be a real directory inside the worktree.");
  for (let suffix = 1; ; suffix += 1) {
    const filename = name + (suffix === 1 ? "" : `-${suffix}`) + ".md";
    const path = join(directory, filename);
    try {
      writeFileSync(path, content, { flag: "wx", mode: 0o600 });
      return { filename, path, build };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

export function runSessionCli(args, cwd = process.cwd(), out = console.log) {
  const [, action] = args._;
  if (!action || action === "help" || args.help) {
    out(`Usage:\n  ${SESSION_CLOSE_USAGE}\n\nExample:\n  pathos session close --mission demo/release --stage smoke --summary "Build checked" --next "Review the test log" --dry-run`);
    return 0;
  }
  if (action !== "close") throw new Error(unknownSubcommand("session", action, ["close"]));
  assertKnownFlags(args, ["project", "mission", "stage", "summary", "next", "fichaLine", "client", "session", "dryRun"], SESSION_CLOSE_USAGE);
  if (args._.length !== 2 || args.json !== undefined || (args.dryRun !== undefined && args.dryRun !== true)) {
    throw new Error(`Unexpected arguments. Try: ${SESSION_CLOSE_USAGE}`);
  }

  const mission = argument(args.mission, "mission", 110);
  const stage = argument(args.stage, "stage", 96);
  const summary = argument(args.summary, "summary", 600);
  const next = values(args.next).map((value) => argument(value, "next", 400));
  const fichaLines = args.fichaLine === undefined ? [] : values(args.fichaLine);
  const project = args.project === undefined ? undefined : argument(args.project, "project", 96);
  const name = "FECHAMENTO-" + dateStamp(new Date());
  if (args.dryRun) {
    out(`handoff: dry-run (.agent/${name}.md)`);
    out(`checkpoint: dry-run (${mission}/${stage})`);
    out(`ficha: dry-run (${fichaLines.length} lines)`);
    out("usage: dry-run (session-close)");
    return 0;
  }

  let failed = false;
  const step = (label, operation) => {
    try {
      const detail = operation();
      out(`${label}: ok (${oneLine(detail)})`);
    } catch (error) {
      failed = true;
      out(`${label}: failed (${oneLine(isReadOnlyCatalog(error) ? READ_ONLY_CATALOG : error.message)})`);
    }
  };
  let handoff;
  step("handoff", () => {
    handoff = handoffFile(cwd, name, { project, mission, stage, summary, next });
    return handoff.path;
  });
  const title = `Fechamento da sessão · ${stage}`;
  const origin = detectClient();
  step("checkpoint", () => {
    if (!handoff) throw new Error("Handoff unavailable. Fix the handoff step and run session close again.");
    const current = runMemory({ _: ["memory", "resume"], project, mission, stage }, cwd);
    if (current?.status === "conflict") {
      throw new Error(`Checkpoint has conflicting revisions. Try: pathos memory status${project ? " --project " + project : ""}`);
    }
    const recordInput = {
      id: stage, scope: mission, title, detail: summary, next: next[0], origin,
      run: handoff.filename.slice(0, -3).toLowerCase(), build: handoff.build, environment: process.platform + "-local",
      evidence: { label: handoff.filename, path: handoff.path },
      ifUnavailable: `Recupere .agent/${handoff.filename} antes de retomar a etapa.`,
      ...(current?.revision ? { parents: [current.revision] } : {}),
    };
    return runMemory({ _: ["memory", "checkpoint"], project }, cwd, { recordInput }).revision;
  });
  step("ficha", () => {
    if (!fichaLines.length) return "skipped: no --ficha-line";
    const result = runMemory({ _: ["memory", "ficha", "add"], project, title, mission, stage, origin, line: fichaLines }, cwd);
    return [result.id, result.warning].filter(Boolean).join("; ");
  });
  step("usage", () => {
    const result = runMemory({ _: ["usage", "sample", "session-close"], project, client: args.client, session: args.session }, cwd);
    return result.warning ?? `${result.metric.client}, ${result.metric.totalTokens} tokens`;
  });
  return failed ? 1 : 0;
}
