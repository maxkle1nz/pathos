import { basename, join, resolve } from "node:path";
import { runAgy } from "./agy-bridge.mjs";
import { defaultAccountHome, loadPoolConfig, readAccountQuota } from "./pool.mjs";
import { sessionRoots } from "./usage-native.mjs";
import { buildUsageReport } from "./usage-report.mjs";
import { lookupRate, normalizeModelName } from "./usage-prices.mjs";
import { loadQuota } from "./usage-quota.mjs";
import { parseGeminiQuotaRaw, probeAntigravityQuota } from "./panorama-model.mjs";

export const CURRENT_WINDOWS = { ignoreExpired: true };
const SESSION_ID = /^[a-z0-9][a-z0-9._-]{0,119}$/i;
const SESSION_FILE = /^(?:rollout-.*)?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl(?:\.zst)?$/i;

export function missionClient(agent) {
  return agent.client === "agy" ? "antigravity" : agent.client;
}

export function missionModel(client, model, catalog) {
  return lookupRate(client, model, {}, catalog)?.model ?? normalizeModelName(client, model);
}

export function missionSession(agent, explicit) {
  if (explicit !== undefined && (typeof explicit !== "string" || !SESSION_ID.test(explicit))) {
    throw new Error("Invalid --session. Use the exact telemetry session ID.");
  }
  if (agent.client === "agy") {
    if (explicit && explicit !== agent.conversationId) throw new Error("--session must match the agy conversation ID.");
    return SESSION_ID.test(agent.conversationId) ? agent.conversationId : null;
  }
  return explicit ?? (agent.log && basename(agent.log).match(SESSION_FILE)?.[1]) ?? null;
}

function pathKey(path) {
  return process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);
}

export function missionAccount(client, name, env) {
  if (client === "antigravity") {
    if (name !== undefined && name !== "agy") throw new Error("Use --account agy for Antigravity.");
    return { name: "agy" };
  }
  const home = resolve(env[client === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"] || defaultAccountHome(client, "a", env));
  const accounts = loadPoolConfig(env)[client];
  const account = name === undefined
    ? accounts.find((item) => pathKey(item.home) === pathKey(home))
    : accounts.find((item) => item.name === name);
  if (!account && name !== undefined) throw new Error(`Unknown ${client} account '${name}'. See 'pathos pool status'.`);
  return account ? { name: account.name, home: account.home, paid: Boolean(account.paid) } : { name: null, home };
}

export async function readAgyMissionQuota({ env, cwd, now, runAgyFn = runAgy }) {
  const probe = await probeAntigravityQuota({ cwd, runAgyFn: (command, args, options) => runAgyFn(command, args, { ...options, env }) });
  const live = parseGeminiQuotaRaw(probe.raw, probe.observedAtMs);
  if (live) return live;
  const cached = loadQuota("antigravity", now, undefined, { env });
  return Object.fromEntries(Object.entries(cached ?? {}).filter(([window]) => /^gemini_(5h|weekly)$/.test(window)));
}

export async function captureMissionQuota(client, account, { env, cwd, now = Date.now(), runAgyFn } = {}) {
  let quota = null;
  try {
    quota = client === "antigravity"
      ? await readAgyMissionQuota({ env, cwd, now, runAgyFn })
      : account?.home && !account.paid
        ? readAccountQuota(client, account.home, now, env, CURRENT_WINDOWS)?.quota
        : null;
  } catch {
    // Optional telemetry must not prevent registering or archiving the mission.
  }
  const windows = Object.fromEntries(Object.entries(quota ?? {}).filter(([, value]) =>
    Number.isFinite(value.usedPercent) && !(value.resetsAt <= now / 1000)));
  return { client, account: account?.name ?? null, capturedAt: new Date(now).toISOString(), windows };
}

export function missionQuotaDelta(start, end) {
  if (!start || start.client !== end.client || start.account !== end.account) return {};
  const deltas = {};
  for (const [name, before] of Object.entries(start.windows)) {
    const after = end.windows[name];
    // An intervening reset or correction makes the net consumption unknowable.
    if (before.resetsAt && before.resetsAt === after?.resetsAt && after.usedPercent >= before.usedPercent) {
      deltas[name] = Math.round((after.usedPercent - before.usedPercent) * 100) / 100;
    }
  }
  return deltas;
}

export function missionUsage(mission, sessionId, { now, env = process.env } = {}) {
  if (!sessionId) return null;
  const client = missionClient(mission.agent);
  const home = mission.account?.home;
  const paths = client === "antigravity" || !home ? sessionRoots(client, env)
    : client === "codex" ? [join(home, "sessions"), join(home, "archived_sessions")] : [join(home, "projects")];
  const report = buildUsageReport({
    mode: "session", clients: [client], id: sessionId, exactSession: true, roots: { [client]: paths }, now,
  });
  const row = report.rows.find((item) => item.sessionId === sessionId);
  if (!row) return null;
  const models = [...new Set(Object.keys(row.models).sort((a, b) => row.models[b].totalTokens - row.models[a].totalTokens)
    .map((name) => missionModel(client, name)))];
  return {
    sessionId, model: models[0] ?? null, models, totalTokens: row.totalTokens,
    inputTokens: row.inputTokens, cacheReadTokens: row.cacheReadTokens, cacheCreationTokens: row.cacheCreationTokens,
    outputTokens: row.outputTokens, reasoningOutputTokens: row.reasoningOutputTokens,
    costUsd: row.costUsd, coveredUsd: row.coveredUsd, costStatus: row.costStatus,
  };
}
