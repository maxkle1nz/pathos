import { openSync, closeSync, readSync, fstatSync, lstatSync, existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { runAgy } from "./agy-bridge.mjs";
import { defaultAccountHome, loadPoolConfig, readAccountQuota } from "./pool.mjs";
import { sessionRoots } from "./usage-native.mjs";
import { buildUsageReport } from "./usage-report.mjs";
import { loadRatesCatalog, lookupRate, normalizeModelName, priceUsageEvent } from "./usage-prices.mjs";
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

const STREAM_LOG_MAX_BYTES = 64 * 1024 * 1024;

const keys = ["inputTokens","outputTokens","cacheReadInputTokens","cacheCreationInputTokens"];
const validCount = n => Number.isSafeInteger(n) && n >= 0;

function snapshot(models, usd) {
  if (!models || typeof models !== "object" || Array.isArray(models) || !Number.isFinite(usd) || usd < 0) return;
  const rows = Object.values(models);
  if (!rows.length || rows.some(m => !keys.every(k => validCount(m?.[k])))) return;
  const counters = keys.map(k => rows.reduce((n,m) => n + m[k], 0));
  if (!counters.every(validCount)) return;
  const verified = rows.every(m => Number.isFinite(m.costUSD) && m.costUSD >= 0)
    && Math.abs(rows.reduce((n,m) => n + m.costUSD, 0) - usd) < 1e-7;
  return {models, counters, usd, verified};
}

// Explicit resume only. Read the final record before spawn. Never search by recency.
export function resumeState(home, cwd, args) {
  const id = args[args.indexOf("--resume") + 1];
  if (!home || !cwd || args.indexOf("--resume") < 0 || args.lastIndexOf("--resume") !== args.indexOf("--resume")
    || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
  let fd;
  try {
    const projects = join(home,"projects");
    const dir = join(projects,resolve(cwd).replace(/[^a-z0-9]/gi,"-"));
    const file = join(dir,id+".jsonl");
    if ([home,projects,dir].some(p => !lstatSync(p).isDirectory()) || !lstatSync(file).isFile()) return;
    fd = openSync(file,"r");
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return;
    const buf = Buffer.alloc(Math.min(st.size,65536));
    if (readSync(fd,buf,0,buf.length,st.size-buf.length) !== buf.length || buf.at(-1) !== 10) return;
    const tail = buf.toString().trimEnd();
    if (st.size > buf.length && !tail.includes("\n")) return;
    const v = JSON.parse(tail.slice(tail.lastIndexOf("\n")+1));
    if (v.type !== "cost-state" || v.sessionId !== id || v.hasUnknownModelCost !== false) return;
    const state = snapshot(v.modelUsage,v.totalCostUSD);
    if (state?.verified) return {id,state};
  } catch { /* no reliable baseline */ }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function createMissionStream(model, env = process.env) {
  const out = { format: null, sessionId: null, results: 0, models: Object.create(null), usage: null, costUsd: null, pricedResults: 0 };
  let catalog;
  const add = (fields) => {
    out.usage ??= { inputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0 };
    for (const [key, value] of Object.entries(fields)) if (Number.isFinite(value)) out.usage[key] += value;
    return fields;
  };
  const addModel = (name) => {
    if (typeof name !== "string") return;
    out.models[name] = (out.models[name] ?? 0) + 1;
  };
  const addCost = (usd) => {
    if (!Number.isFinite(usd)) return;
    out.costUsd = (out.costUsd ?? 0) + usd;
    out.pricedResults += 1;
  };
  // Claude emits per-attempt usage but can repeat the whole session cost.
  // Only subtract a prior amount when all four model counters prove accumulation.
  const previous=new Map();
  const boundaries = new Map();
  function seedResume(home,cwd,args) {
    boundaries.clear();
    const prior = resumeState(home,cwd,args);
    if (prior && !previous.has(prior.id)) previous.set(prior.id,prior.state);
  }
  function claudeCost(event,sid){
    const marker = boundaries.get(sid);
    boundaries.delete(sid);
    const usd = event.total_cost_usd;
    const unknown = marker === undefined ? undefined : null;
    if (!Number.isFinite(usd) || usd < 0) { previous.delete(sid); return unknown; }
    if (typeof sid !== "string" || !SESSION_ID.test(sid)) return addCost(usd);
    const delta = ["input_tokens","output_tokens","cache_read_input_tokens","cache_creation_input_tokens"].map(k=>event.usage[k]);
    const last = previous.get(sid);
    const now = snapshot(event.modelUsage,usd);
    if (!now) {
      previous.delete(sid);
      if (marker === undefined) addCost(usd);
      return unknown;
    }
    previous.set(sid,now);
    if (!delta.every(validCount)) return unknown;
    const {counters} = now;
    if (last && counters.every((n,i)=>n===last.counters[i]+delta[i])) {
      if (usd >= last.usd) addCost(usd-last.usd);
    } else if (counters.every((n,i)=>n===delta[i])) addCost(usd);
    else if (marker && last?.verified && now.verified && usd > last.usd) {
      // Claude may omit the summary call from usage but include it in modelUsage.
      const extra = counters.map((n,i)=>n-last.counters[i]-delta[i]);
      if (!extra.every(validCount) || !Object.entries(last.models).every(([name,m])=>{
        const next = now.models[name];
        return next?.costUSD >= m.costUSD && keys.every(k=>next[k]>=m[k]);
      })) return null;
      const tokens = extra.reduce((n,x)=>n+x,0);
      if (!validCount(tokens)) return null;
      add({inputTokens:extra[0], outputTokens:extra[1], cacheReadTokens:extra[2], cacheCreationTokens:extra[3]});
      addCost(usd-last.usd);
      out.compactionTokens = (out.compactionTokens ?? 0) + tokens;
      return tokens;
    } else return unknown;
  }
  const line = (raw) => {
    raw = raw.trimStart();
    if (!raw.startsWith("{")) return;
    let event;
    try { event = JSON.parse(raw); } catch { return; }
    if (!event || typeof event !== "object") return;
    const sid = event.session_id ?? (event.type === "thread.started" ? event.thread_id : null);
    if (!out.sessionId && typeof sid === "string" && SESSION_ID.test(sid)) out.sessionId = sid;
    if (event.type === "system" && event.subtype === "compact_boundary" && typeof sid === "string" && SESSION_ID.test(sid)) {
      const m = event.compact_metadata;
      boundaries.set(sid,!boundaries.has(sid) && [m?.pre_tokens,m?.post_tokens].every(n=>validCount(n) && n>0));
      return;
    }
    if (event.type === "result" && !event.usage) { boundaries.delete(sid); previous.delete(sid); }
    if (event.type === "assistant" && typeof event.message?.model === "string") {
      out.format = "claude-stream-json";
      addModel(event.message.model);
    } else if (event.type === "result" && event.usage && typeof event.usage === "object") {
      out.format = "claude-stream-json";
      out.results += 1;
      add({
        inputTokens: event.usage.input_tokens, cacheReadTokens: event.usage.cache_read_input_tokens,
        cacheCreationTokens: event.usage.cache_creation_input_tokens, outputTokens: event.usage.output_tokens,
      });
      const extra = claudeCost(event,sid);
      for (const name of Object.keys(event.modelUsage ?? {})) addModel(name);
      return extra;
    } else if (event.type === "turn.completed" && event.usage && typeof event.usage === "object") {
      out.format = "codex-json";
      out.results += 1;
      const fields = add({
        inputTokens: event.usage.input_tokens, cacheReadTokens: event.usage.cached_input_tokens,
        outputTokens: event.usage.output_tokens,
      });
      if (model) {
        addModel(model);
        catalog ??= loadRatesCatalog(env.PATHOS_USAGE_RATES);
        addCost(priceUsageEvent("codex", { model, ...fields, rawInputTokens: fields.inputTokens }, catalog).costUsd);
      }
    } else if (event.type === "thread.started") {
      out.format ??= "codex-json";
    }
  };
  return { out, line, seedResume };
}

// Reads the headless stream a pool run wrote (Claude stream-json or Codex exec --json).
// Returns the session ID it announced and the usage its closing events reported.
export function readStreamLog(path) {
  if (!path || !existsSync(path)) return null;
  let text;
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size > STREAM_LOG_MAX_BYTES) return null;
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const { out, line } = createMissionStream();
  for (const raw of text.split(/\r?\n/)) line(raw);
  return out.format || out.sessionId ? out : null;
}

function streamUsage(client, stream, sessionId) {
  if (!stream?.usage || stream.results === 0) return null;
  const models = Object.keys(stream.models).sort((a, b) => stream.models[b] - stream.models[a]).map((name) => missionModel(client, name));
  const unique = [...new Set(models)];
  const u = stream.usage;
  // Claude reports fresh input apart from the cache; Codex counts the cache inside input_tokens.
  const totalTokens = client === "codex"
    ? u.inputTokens + u.outputTokens
    : u.inputTokens + u.cacheReadTokens + u.cacheCreationTokens + u.outputTokens;
  const coveredUsd = Number.isFinite(stream.costUsd) ? Math.round(stream.costUsd * 1e6) / 1e6 : 0;
  const priced = stream.pricedResults === stream.results;
  return {
    sessionId: sessionId ?? stream.sessionId, model: unique[0] ?? null, models: unique, totalTokens,
    inputTokens: u.inputTokens, cacheReadTokens: u.cacheReadTokens, cacheCreationTokens: u.cacheCreationTokens,
    outputTokens: u.outputTokens, reasoningOutputTokens: 0,
    costUsd: priced ? coveredUsd : null, coveredUsd,
    costStatus: priced ? (client === "codex" ? "complete" : "reported") : stream.pricedResults ? "partial" : "unpriced",
    source: "stream-json",
  };
}

function homeRoots(client, home) {
  return client === "codex" ? [join(home, "sessions"), join(home, "archived_sessions")] : [join(home, "projects")];
}

// Resolves the account that actually ran the mission: the pool run record wins, then the registered
// name looked up in the current pool config, then the registered home.
export function missionRunAccount(client, mission, env = process.env) {
  if (client === "antigravity") return mission.account ?? { name: "agy" };
  const ran = mission.poolRun?.client === client ? mission.poolRun.account : null;
  const registered = ran ?? mission.account ?? null;
  if (!registered) return null;
  let accounts = [];
  try { accounts = loadPoolConfig(env)[client] ?? []; } catch { /* unreadable config: keep the stored home */ }
  const byName = registered.name ? accounts.find((item) => item.name === registered.name) : null;
  return byName
    ? { name: byName.name, home: byName.home, paid: Boolean(byName.paid) }
    : registered;
}

// Every place a session of this client may live: the account's own home first, then the other pool homes.
export function missionUsageRoots(client, home, env = process.env) {
  if (client === "antigravity") return [sessionRoots(client, env)];
  const homes = [];
  const push = (value) => {
    if (value && !homes.some((item) => pathKey(item) === pathKey(value))) homes.push(value);
  };
  push(home);
  try { for (const item of loadPoolConfig(env)[client] ?? []) push(item.home); } catch { /* ignore */ }
  push(defaultAccountHome(client, "a", env));
  return homes.map((item) => homeRoots(client, item));
}

// One receipt per registered paid run. A token receipt is not an invoice.
function paidReceipt(mission, now) {
  const log = mission.agent.log;
  const end = mission.archivedAt ? Date.parse(mission.archivedAt) : now ?? Date.now();
  if (!mission.account?.paid || mission.automaticPool || mission.log?.baseline?.present !== false ||
      mission.log.path !== log || basename(log) !== mission.id + ".usage" ||
      !Number.isFinite(mission.startedAtMs) || !Number.isFinite(end)) return null;
  try {
    const st = lstatSync(log);
    if (!st.isFile() || st.size > 16384 || st.mtimeMs < mission.startedAtMs ||
        Math.floor(st.mtimeMs) > end) return null;
    const data = JSON.parse(readFileSync(log, "utf8"));
    if (!Array.isArray(data) || data.length !== 3) return null;
    const [model, u, status] = data;
    if (typeof model !== "string" || !model || model !== mission.model ||
        !["completed", "incomplete"].includes(status)) return null;
    const inputTokens = u.input_tokens, outputTokens = u.output_tokens, totalTokens = u.total_tokens;
    const cacheReadTokens = u.input_tokens_details?.cached_tokens;
    const cacheCreationTokens = u.input_tokens_details?.cache_write_tokens ?? 0;
    const reasoningOutputTokens = u.output_tokens_details?.reasoning_tokens;
    if (![inputTokens, outputTokens, totalTokens, cacheReadTokens, cacheCreationTokens, reasoningOutputTokens]
        .every(n => Number.isSafeInteger(n) && n >= 0) || !totalTokens ||
        inputTokens + outputTokens !== totalTokens || cacheReadTokens + cacheCreationTokens > inputTokens ||
        reasoningOutputTokens > outputTokens) return null;
    return { source: "api-receipt", receiptStatus: status, sessionId: null, model, models: [model],
      totalTokens, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, reasoningOutputTokens,
      costStatus: "unpriced", costUsd: null, coveredUsd: 0 };
  } catch { return null; }
}

export function missionUsage(mission, sessionId, { now, env = process.env, stream: liveStream } = {}) {
  const client = missionClient(mission.agent);
  if (client === "codex" && !liveStream && !sessionId && !mission.sessionId &&
      !mission.poolRun?.sessionId && mission.agent.log?.endsWith(".usage"))
  {
    const receipt = paidReceipt(mission, now);
    if (receipt) return receipt;
  }
  // An archived mission cannot own a stream modified after it was closed.
  // A live stream is captured by the running pool and is not a reread.
  if (!liveStream && mission.archivedAt && mission.agent?.log) {
    const ended = Date.parse(mission.archivedAt);
    try {
      if (Number.isFinite(ended) && statSync(mission.agent.log).mtimeMs > ended) return null;
    } catch { /* A missing log may still have native telemetry. */ }
  }
  const stream = liveStream ?? (client === "antigravity" ? null : readStreamLog(mission.agent?.log));
  const expected = sessionId ?? mission.poolRun?.sessionId ?? mission.sessionId;
  if (expected && stream?.sessionId && expected !== stream.sessionId) return null;
  const id = sessionId ?? (liveStream ? mission.poolRun?.sessionId : stream?.sessionId ?? mission.poolRun?.sessionId) ?? null;
  // Claude's stream-json result already carries the run's usage and cost: it is the source when present.
  if (client === "claude") {
    const fromStream = streamUsage(client, stream, id);
    if (fromStream) return fromStream;
  }
  if (!id) return streamUsage(client, stream, id);
  const home = mission.account?.home;
  const roots = mission.automaticPool && home ? [homeRoots(client, home)] : missionUsageRoots(client, home, env);
  for (const paths of roots) {
    const report = buildUsageReport({
      mode: "session", clients: [client], id, exactSession: true, roots: { [client]: paths }, now,
      ...(mission.automaticPool ? { sinceMs: mission.startedAtMs, untilMs: now } : {}),
    });
    const row = report.rows.find((item) => item.sessionId === id);
    if (!row) continue;
    const models = [...new Set(Object.keys(row.models).sort((a, b) => row.models[b].totalTokens - row.models[a].totalTokens)
      .map((name) => missionModel(client, name)))];
    if (mission.automaticPool && client === "codex") {
      const fromStream = streamUsage(client, stream, id);
      if (fromStream?.totalTokens > row.totalTokens) return fromStream;
    }
    return {
      sessionId: id, model: models[0] ?? null, models, totalTokens: row.totalTokens,
      inputTokens: row.inputTokens, cacheReadTokens: row.cacheReadTokens, cacheCreationTokens: row.cacheCreationTokens,
      outputTokens: row.outputTokens, reasoningOutputTokens: row.reasoningOutputTokens,
      costUsd: row.costUsd, coveredUsd: row.coveredUsd, costStatus: row.costStatus,
      source: "telemetry", root: paths[0],
    };
  }
  return streamUsage(client, stream, id);
}

// Names the measurement fields a finished mission left empty. Paid accounts have no quota to read.
export function incompleteMeasurement({ usage, quotaDelta, account }) {
  const missing = [];
  if (!usage) missing.push("usage");
  if (!account?.paid && (!quotaDelta || Object.keys(quotaDelta).length === 0)) missing.push("quotaDelta");
  return missing;
}
