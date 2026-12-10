import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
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

export async function refreshChecksCache(cwd, now = () => Date.now()) {
  const report = await runMemoryChecks({ _: ["memory", "checks"], timeout: CHECK_TIMEOUT_SECONDS }, cwd);
  const file = cacheFile(cwd);
  mkdirSync(join(file, ".."), { recursive: true });
  const bad = report.results.filter((item) => item.status === "fail" || item.status === "timeout");
  writeFileSync(file, JSON.stringify({
    at: now(),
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

// A project with no decision that carries a check never needs a refresh process.
function hasChecks(cwd) {
  try {
    return loadProjectChecksContext(cwd, {}).decisions.some((decision) => decision.check);
  } catch {
    return false;
  }
}

export function checksNotice(cwd, { now = Date.now(), spawnRefresh = true } = {}) {
  if (!cwd) return "";
  const file = cacheFile(cwd);
  const cache = readCache(file);
  if (spawnRefresh && (!cache || now - cache.at > FRESH_MS) && hasChecks(cwd)) {
    try {
      const script = fileURLToPath(import.meta.url);
      spawn(process.execPath, ["--disable-warning=ExperimentalWarning", script, "--refresh", resolve(cwd)], {
        detached: true, stdio: "ignore", windowsHide: true, env: process.env,
      }).unref();
    } catch {
      // The refresh is advisory.
    }
  }
  return formatChecksNotice(cache, now);
}

if (process.argv[2] === "--refresh" && process.argv[3] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    await refreshChecksCache(process.argv[3]);
  } catch {
    // A project without a catalog or checks leaves no cache.
  }
  process.exit(0);
}
