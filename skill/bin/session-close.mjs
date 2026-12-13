import { execFileSync } from "node:child_process";
import { defaultSessionStage } from "./session-defaults.mjs";
import { createHash, randomUUID } from "node:crypto";
import { linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unknownSubcommand } from "./cli-diagnostics.mjs";
import { formatFinding, listFindings } from "./found.mjs";
import { assertKnownFlags, boundSession, detectClient, isSensitive, projectForCwd, runMemory } from "./memory.mjs";
import { loadCompletedMissions, missionDataHome } from "./mission.mjs";
import { isReadOnlyCatalog, READ_ONLY_CATALOG } from "./usage-pending.mjs";

export const SESSION_CLOSE_USAGE = 'pathos session close [--project <slug>] [--client codex|claude|antigravity] [--session <id>] [--next "<action>" ...] [--mission <scope>] [--stage <id>] [--summary "<text>"] [--ficha-line "<text>" ...] [--dry-run]';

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

function git(cwd, ...args) {
  return execFileSync("git", ["--no-optional-locks", ...args], { windowsHide: true,
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

function recordedMissions(slug, today) {
  const directory = join(missionDataHome(), "missions");
  let names;
  try {
    names = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    names = [];
  }
  const missions = new Map();
  for (const entry of names) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const mission = JSON.parse(readFileSync(join(directory, entry.name), "utf8"));
      if (typeof mission?.id === "string") missions.set(mission.id, mission);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  for (const mission of loadCompletedMissions()) {
    const ended = mission.completedAt ?? mission.archivedAt;
    if (!missions.has(mission.id) && Date.parse(ended) >= today) missions.set(mission.id, mission);
  }
  return [...missions.values()]
    .filter(({ workspace }) => typeof workspace === "string" && projectForCwd(workspace) === slug)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ id, completedAt, lastKnownState }) => `[${id}] ${completedAt ? "DONE" : lastKnownState ?? "registrada"}`);
}

function renderHandoff(root, cwd, { project, mission, stage, summary, next, origin, date }) {
  const since = new Date(date);
  since.setHours(0, 0, 0, 0);
  const build = git(root, "rev-parse", "--verify", "HEAD");
  const branch = git(root, "rev-parse", "--abbrev-ref", "HEAD");
  const dirty = git(root, "status", "--porcelain=v1", "--untracked-files=no");
  const commits = git(root, "log", "--first-parent", "--since=" + since.toISOString(), "--format=%h %s", "-30");
  const decisions = project ? runMemory({ _: ["memory", "decisions"], project, json: true }, cwd).decisions
    .filter(({ at }) => Date.parse(at) >= since)
    .map(({ id, title, detail }) => `[${id}] ${title}${detail ? " · " + detail : ""}`) : [];
  const findings = project ? listFindings({ project, open: true, cwd }).findings.map(formatFinding) : [];
  const missions = project ? recordedMissions(project, since) : [];
  const section = (title, entries, empty) => [
    "## " + title, "", ...(entries.length ? entries.map((text) => "- " +
      (isSensitive(text) ? "[conteúdo sensível omitido]" : oneLine(text))) : [empty]), "",
  ];
  const content = [
    "# Fechamento da sessão", "", `Projeto: ${project ?? "sem cadastro"}`, `Missão: ${mission}`, `Etapa: ${stage}`,
    `Cliente: ${origin}`, `Git HEAD: ${build}`, `Ramo: ${branch}`,
    `Arquivos rastreados: ${dirty ? "com mudanças locais" : "sem mudanças locais"}`, "",
    "## Resumo", "", summary, "", "## Próximos passos", "",
    ...next.map((action, i) => `${i + 1}. ${action}`), "",
    ...section("Decisões do dia", decisions, "Nenhuma decisão ativa do projeto registrada hoje."),
    ...section("Achados abertos", findings, "Nenhum achado aberto no projeto."),
    ...section("Missões registradas", missions, "Nenhuma missão registrada para o projeto."),
    ...section("Commits e PRs no histórico local de hoje", commits ? commits.split(/\r?\n/) : [], "Nenhum commit no histórico de hoje."),
  ].join("\n");
  return { build, content };
}

function handoffFile(directory, name, content, dryRun) {
  if (!dryRun) mkdirSync(directory, { recursive: true });
  const entry = lstatSync(directory, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error(".agent must be a real directory inside the worktree.");
  const staging = join(directory, `.session-close-${randomUUID()}.tmp`);
  try {
    if (!dryRun) writeFileSync(staging, content, { flag: "wx", mode: 0o600 });
    for (let suffix = 1; ; suffix += 1) {
      const filename = name + (suffix === 1 ? "" : `-${suffix}`) + ".md";
      const path = join(directory, filename);
      const existing = lstatSync(path, { throwIfNoEntry: false });
      if (existing?.isFile() && readFileSync(path, "utf8") === content) return { filename, path, reused: true };
      if (existing) continue;
      try {
        if (!dryRun) linkSync(staging, path);
        return { filename, path, reused: false };
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
        suffix -= 1; // Check the published file from the concurrent close.
      }
    }
  } finally {
    if (!dryRun) rmSync(staging, { force: true });
  }
}

export function runSessionCli(args, cwd = process.cwd(), out = console.log) {
  const [, action] = args._;
  if (!action || action === "help" || args.help) {
    out(`Usage:\n  ${SESSION_CLOSE_USAGE}\n\nExample:\n  pathos session close --next "Review the test log" --dry-run`);
    return 0;
  }
  if (action !== "close") throw new Error(unknownSubcommand("session", action, ["close"]));
  assertKnownFlags(args, ["project", "mission", "stage", "summary", "next", "fichaLine", "client", "session", "dryRun"], SESSION_CLOSE_USAGE);
  if (args._.length !== 2 || args.json !== undefined || (args.dryRun !== undefined && args.dryRun !== true)) {
    throw new Error(`Unexpected arguments. Try: ${SESSION_CLOSE_USAGE}`);
  }

  let project = args.project === undefined ? projectForCwd(cwd) : argument(args.project, "project", 96);
  // Outside any project (the delegator's chat at C:\), the session's rotation binding names project, stage and worktree.
  const bound = project || args.session === undefined || !["codex", "claude", "antigravity"].includes(args.client)
    ? null : boundSession(args.client, argument(args.session, "session", 240));
  if (bound) {
    project = bound.project;
    cwd = bound.worktree;
  }
  const defaults = bound && args.mission === undefined && args.stage === undefined
    ? { mission: bound.mission, stage: bound.stage } : defaultSessionStage(project);
  const mission = argument(args.mission ?? defaults.mission, "mission", 110);
  const stage = argument(args.stage ?? defaults.stage, "stage", 96);
  if ((project && !/^[a-z0-9][a-z0-9._-]*$/.test(project)) || !/^[a-z0-9][a-z0-9._-]*$/.test(stage) ||
      !/^[a-z0-9][a-z0-9/._-]*$/i.test(mission) || mission === "project" ||
      mission.split("/").some((part) => ["", ".", ".."].includes(part))) {
    throw new Error(`Invalid project, mission or stage. Try: ${SESSION_CLOSE_USAGE}`);
  }
  const summary = argument(args.summary ?? "Estado do projeto no fechamento da sessão.", "summary", 600);
  const next = values(args.next ?? "Revise o handoff e confirme a próxima ação.").map((value) => argument(value, "next", 400));
  const fichaLines = args.fichaLine === undefined ? [] : values(args.fichaLine);
  const detected = detectClient();
  const client = args.client ?? (detected === "cli" ? "codex" : detected);
  if (!["codex", "claude", "antigravity"].includes(client)) {
    throw new Error(`Invalid --client. Try: ${SESSION_CLOSE_USAGE}`);
  }
  const session = args.session === undefined ? undefined : argument(args.session, "session", 240);
  const origin = args.client ?? detected;
  const date = new Date();
  const root = git(cwd, "rev-parse", "--show-toplevel");
  const directory = join(root, ".agent");
  const name = "FECHAMENTO-" + dateStamp(date);
  const { build, content } = renderHandoff(root, cwd, { project, mission, stage, summary, next, origin, date });
  const mark = "session-close-" + createHash("sha256").update(name + "\n" + content).digest("hex").slice(0, 24);
  const title = `Fechamento da sessão · ${stage}`;
  const fichaReminder = `pathos memory ficha add${project ? " --project " + project : ""} --mission ${mission} --stage ${stage} --title "${title}" --line "<Certo/Errado e como foi verificado>"`;
  if (args.dryRun) {
    const { filename, reused } = handoffFile(directory, name, content, true);
    out(`handoff: dry-run (.agent/${filename}${reused ? "; reuse" : ""})`);
    out(`checkpoint: dry-run (${mission}/${stage})`);
    out(`ficha: dry-run (${fichaLines.length ? fichaLines.length + " lines" : fichaReminder})`);
    out(`usage: dry-run (${client}, ${mark})`);
    out("\n" + content);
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
    handoff = handoffFile(directory, name, content, false);
    return handoff.path + (handoff.reused ? "; reused" : "");
  });
  step("checkpoint", () => {
    if (!handoff) throw new Error("Handoff unavailable. Fix the handoff step and run session close again.");
    const recordInput = {
      id: stage, scope: mission, title, detail: summary, next: next[0], origin,
      run: handoff.filename.slice(0, -3).toLowerCase(), build, environment: process.platform + "-local",
      evidence: { label: handoff.filename, path: handoff.path },
      ifUnavailable: `Recupere .agent/${handoff.filename} antes de retomar a etapa.`,
    };
    return runMemory({ _: ["memory", "checkpoint"], project: project ?? undefined }, cwd,
      { recordInput, checkpointFromHead: true }).revision;
  });
  step("ficha", () => {
    if (!fichaLines.length) return "pending; try " + fichaReminder;
    const result = runMemory({ _: ["memory", "ficha", "add"], project: project ?? undefined, title, mission, stage, origin, line: fichaLines }, cwd);
    return [result.id, result.warning].filter(Boolean).join("; ");
  });
  step("usage", () => {
    const result = runMemory({ _: ["usage", "sample", mark], project: project ?? undefined, client, session }, cwd, { sampleOnce: true });
    return result.warning ?? `${result.metric.client}, ${result.metric.totalTokens} tokens${result.unchanged ? "; reused" : ""}`;
  });
  return failed ? 1 : 0;
}
