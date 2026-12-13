import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runMemoryChecks } from "./memory-checks.mjs";
import { loadProjectChecksContext, memoryDataHome } from "./memory.mjs";

// SessionStart never runs a check itself. It shows the last result and starts a
// detached refresh when that result is older than FRESH_MS, so a slow command
// can never delay a session.
const FRESH_MS = 120_000;
const MAX_LINES = 6;
const CHECK_TIMEOUT_SECONDS = "5";

function cacheFile(cwd) {
  const key = createHash("sha1").update(resolve(cwd).toLowerCase()).digest("hex").slice(0, 16);
  return join(memoryDataHome(), "checks-notice", `${key}.json`);
}

function readCache(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export async function refreshChecksCache(cwd, now = () => Date.now(), passiveProject) {
  const report = passiveProject
    ? { project: passiveProject, summary: { passed: 0 }, results: [] }
    : await runMemoryChecks({ _: ["memory", "checks"], timeout: CHECK_TIMEOUT_SECONDS }, cwd);
  // Share the detached refresh, never hash evidence on the SessionStart path.
  let drift;
  try {
    const { readProjectDrift } = await import("./memory-drift.mjs");
    const result = readProjectDrift(report.project);
    if (result.project === report.project) {
      drift = {
        pinned: result.pinned,
        skipped: result.skipped.length,
        review: result.review.filter(item => item.kind !== "promise-open").length,
        count: result.issues.length,
        first: result.issues.slice(0, 2).map(({ kind, id }) => ({ kind, id })),
      };
    }
  } catch {
    drift = { unavailable: true };
  }
  const file = cacheFile(cwd);
  mkdirSync(join(file, ".."), { recursive: true });
  const bad = report.results.filter((item) => item.status === "fail" || item.status === "timeout");
  writeFileSync(file, JSON.stringify({
    at: now(), drift,
    project: report.project,
    summary: report.summary,
    bad: bad.map((item) => ({ id: item.id, title: item.title, status: item.status })),
  }), "utf8");
}

export function formatChecksNotice(cache, now = Date.now()) {
  if (!cache?.bad?.length) return "";
  const { summary, project } = cache;
  const ageMin = Math.max(0, Math.round((now - cache.at) / 60_000));
  const lines = [`PATHOS checks · ${project} (${summary.passed} respeitadas, ${cache.bad.length} violadas · leitura de ${ageMin} min atrás)`];
  const room = MAX_LINES - 1;
  const shown = cache.bad.length > room ? room - 1 : cache.bad.length;
  for (const item of cache.bad.slice(0, shown)) {
    lines.push(`${item.status === "timeout" ? "⏱" : "✖"} [${item.id}] ${item.title}`);
  }
  if (cache.bad.length > shown) lines.push(`… e mais ${cache.bad.length - shown} (pathos memory checks)`);
  return lines.join("\n");
}

export function formatDriftNotice(drift) {
  if (drift?.unavailable) return "PATHOS drift · última leitura indisponível · pathos memory drift";
  const legacy = drift && (drift.pinned === undefined || drift.skipped === undefined);
  const coverage = legacy ? "cobertura desconhecida" : drift && (!drift.pinned || drift.skipped) ?
    [!drift.pinned ? "sem baseline: não checado" : "", drift.skipped ? `${drift.skipped} prova(s) ignorada(s)` : ""].filter(Boolean).join(", ") : "";
  if (coverage && !drift.count && !drift.review) return "PATHOS drift · cobertura parcial: " + coverage + " · pathos memory drift";
  if (!drift?.count && !drift?.review) return "";
  const examples = (drift.first ?? []).map(({ kind, id }) => kind + " " + id).join(", ");
  return "PATHOS drift · última leitura · " + drift.count + " divergência(s), " + drift.review + " para revisar" +
    (examples ? " · " + examples : "") + (coverage ? " · cobertura parcial: " + coverage : "") + " · pathos memory drift";
}

export function checksNotice(cwd, { now = Date.now(), spawnRefresh = true } = {}) {
  if (!cwd) return "";
  const file = cacheFile(cwd);
  const old = readCache(file);
  let project, decisions;
  try { ({ project, decisions } = loadProjectChecksContext(cwd, {})); } catch { return ""; }
  const cache = old?.project === project ? old : null;
  if (spawnRefresh && (!cache || now - cache.at > FRESH_MS)) {
    try {
      const script = fileURLToPath(import.meta.url);
      const args = ["--disable-warning=ExperimentalWarning", script, "--refresh", resolve(cwd)];
      if (!decisions.some(decision => decision.check)) args.push(project);
      spawn(process.execPath, args, {
        // Inheriting the project directory locks it on Windows until the refresh exits.
        // The project travels as an absolute argument. Resolve the catalog before moving.
        cwd: dirname(process.execPath),
        detached: true, stdio: "ignore", windowsHide: true,
        env: { ...process.env, PATHOS_MEMORY_HOME: memoryDataHome() },
      }).unref();
    } catch {
      // The refresh is advisory.
    }
  }
  return [formatChecksNotice(cache, now), formatDriftNotice(cache?.drift)].filter(Boolean).join("\n");
}

if (process.argv[2] === "--refresh" && process.argv[3] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    await refreshChecksCache(process.argv[3], undefined, process.argv[4]);
  } catch {
    // A project without a catalog or checks leaves no cache.
  }
  process.exit(0);
}
