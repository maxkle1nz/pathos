import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { codexUsage } from "./usage-codex.mjs";
import { codexEntries, lines, sessionRoots, tokenFields, usageByMessage } from "./usage-native.mjs";
import { loadRatesCatalog, priceUsageEvent } from "./usage-prices.mjs";
import { defaultAccountHome, loadPoolConfig } from "./pool.mjs";

const ALL_CLIENTS = ["claude", "codex", "antigravity"];
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Verified against ~/.gemini/{antigravity,antigravity-cli}/brain/*/transcript.jsonl model mappings.
const ANTIGRAVITY_MODEL_ENUMS = {
  1319: "gemini-3.8-flash-medium",
  1320: "gemini-3.8-flash-low",
  1417: "gemini-4-argon",
  1427: "gemini-4-carbon-high",
  1461: "gemini-4-hydrogen-high",
  1462: "gemini-4-hydrogen-medium",
  1463: "gemini-4-hydrogen-low",
  1465: "gemini-4-neon-low",
  1467: "gemini-4-neon-high",
  1525: "gemini-4-hydrogen-high",
  1526: "gemini-4-hydrogen-medium",
  1528: "gemini-4-hydrogen-xhigh",
  1530: "gemini-4-hydrogen-tiered-high",
  1532: "gemini-4-neon-high",
  1533: "gemini-4-neon-medium",
  1535: "gemini-4-neon-xhigh",
};

function parseJson(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

function walkFiles(root, predicate, out = [], depth = 0, maxDepth = 10) {
  if (depth > maxDepth || !existsSync(root)) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isFile() && predicate(entry.name, full)) out.push(full);
    else if (entry.isDirectory()) walkFiles(full, predicate, out, depth + 1, maxDepth);
  }
  return out;
}

function safeStat(file) {
  try { return statSync(file); } catch { return undefined; }
}

function toMs(ts, fallbackMs) {
  if (typeof ts === "number" && Number.isFinite(ts)) return ts;
  if (typeof ts === "string" && ts) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs;
}

function readVarint(buf, pos) {
  let val = 0n;
  let shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    val |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7n;
  }
  return [Number(val), pos];
}

function parseProto(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const [tag, p1] = readVarint(buf, pos);
    pos = p1;
    const fn = tag >>> 3;
    const wt = tag & 7;
    if (fn === 0) break;
    if (wt === 0) {
      const [v, p2] = readVarint(buf, pos);
      pos = p2;
      fields.push([fn, wt, v]);
    } else if (wt === 2) {
      const [len, p2] = readVarint(buf, pos);
      pos = p2;
      if (len < 0 || pos + len > buf.length) break;
      fields.push([fn, wt, buf.subarray(pos, pos + len)]);
      pos += len;
    } else if (wt === 1) {
      if (pos + 8 > buf.length) break;
      fields.push([fn, wt, buf.subarray(pos, pos + 8)]);
      pos += 8;
    } else if (wt === 5) {
      if (pos + 4 > buf.length) break;
      fields.push([fn, wt, buf.subarray(pos, pos + 4)]);
      pos += 4;
    } else {
      break;
    }
  }
  return fields;
}

function parseProtoTimestampMs(buf) {
  if (!(buf instanceof Uint8Array)) return undefined;
  const sub = parseProto(buf);
  const seconds = sub.find(([fn, wt]) => fn === 1 && wt === 0)?.[2];
  const nanos = sub.find(([fn, wt]) => fn === 2 && wt === 0)?.[2] ?? 0;
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return seconds * 1000 + Math.floor(nanos / 1e6);
}

function parseClaudeEvents({ roots, sinceMs, untilMs, catalog, sessionId, warnings }) {
  const events = [];
  const messages = new Map(); // Cross-file deduplication for message.id (streaming chunks / subagents).
  const rootList = normalizeRoots(roots ?? sessionRoots("claude"));

  for (const { root, account } of rootList) {
    const files = walkFiles(root, (name) => name.endsWith(".jsonl"));
    for (const file of files) {
      const st = safeStat(file);
      if (sinceMs !== undefined && st && st.mtimeMs < sinceMs - ONE_DAY_MS) continue;
      const relParts = relative(root, file).split(sep).filter(Boolean);
      const projectDir = relParts.length >= 2 ? relParts[0] : basename(dirname(file));
      const subagentIdx = relParts.indexOf("subagents");
      const isSubagent = subagentIdx >= 0 || basename(file).startsWith("agent-");
      const pathSessionId = subagentIdx >= 1
        ? relParts[subagentIdx - 1]
        : basename(file, ".jsonl");

      try {
        for (const line of lines(file)) {
          if (!line.includes("usage") && !line.includes("input_tokens")) continue;
          const item = parseJson(line);
          if (!item || item.type !== "assistant") continue;
          if (sessionId && (item.sessionId ?? pathSessionId) !== sessionId) continue;
          const message = item.message;
          const usage = message?.usage;
          const model = message?.model;
          const id = message?.id ?? item.requestId ?? `${file}:${messages.size}`;
          if (!usage || typeof model !== "string" || model === "<synthetic>" || model === "synthetic") continue;
          const fields = tokenFields(usage);
          if (!Object.keys(fields).length) continue;

          const dedupeKey = typeof message?.id === "string" ? message.id : `${file}:${id}`;
          const prev = messages.get(dedupeKey);
          const merged = { ...prev?.fields };
          for (const [k, v] of Object.entries(fields)) merged[k] = Math.max(merged[k] ?? 0, v);
          messages.set(dedupeKey, {
            fields: merged,
            model,
            timestamp: item.timestamp ?? prev?.timestamp,
            fallbackMs: st?.mtimeMs,
            sessionId: item.sessionId ?? prev?.sessionId ?? pathSessionId,
            cwd: item.cwd ?? prev?.cwd,
            projectDir: projectDir ?? prev?.projectDir,
            isSubagent: prev?.isSubagent ?? isSubagent,
            // A session copied between pool homes keeps its message ids: the first home read owns it.
            account: prev ? prev.account : account,
          });
        }
      } catch (err) {
        warnings.push(`claude: falha ao ler ${basename(file)}: ${err.message}`);
      }
    }
  }

  for (const rec of messages.values()) {
    const timestampMs = toMs(rec.timestamp, rec.fallbackMs);
    if (!Number.isFinite(timestampMs)) continue;
    if (sinceMs !== undefined && timestampMs < sinceMs) continue;
    if (untilMs !== undefined && timestampMs > untilMs) continue;

    const inputTokens = rec.fields.inputTokens ?? 0;
    const cacheReadTokens = rec.fields.cacheReadTokens ?? 0;
    const cacheCreationTokens = rec.fields.cacheCreationTokens ?? 0;
    const outputTokens = rec.fields.outputTokens ?? 0;
    const reasoningOutputTokens = rec.fields.reasoningOutputTokens ?? 0;
    const totalTokens = inputTokens + cacheReadTokens + cacheCreationTokens + outputTokens;

    const priced = priceUsageEvent("claude", { model: rec.model, ...rec.fields }, catalog);
    events.push({
      client: "claude",
      sessionId: rec.sessionId,
      project: rec.cwd ? basename(rec.cwd) : rec.projectDir,
      projectPath: rec.cwd ?? rec.projectDir,
      isSubagent: rec.isSubagent,
      account: rec.account ?? null,
      timestamp: new Date(timestampMs).toISOString(),
      timestampMs,
      model: rec.model,
      tier: "standard",
      inputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      cacheCreation5mTokens: rec.fields.cacheCreation5mTokens ?? 0,
      cacheCreation1hTokens: rec.fields.cacheCreation1hTokens ?? 0,
      outputTokens,
      reasoningOutputTokens,
      totalTokens,
      costUsd: priced.unpriced ? undefined : priced.costUsd,
      unpriced: priced.unpriced,
      compaction: false,
    });
  }
  return events;
}

// Roots may be plain paths (no account) or { root, account } entries from the pool.
function normalizeRoots(roots) {
  return roots.map((item) => typeof item === "string" ? { root: item, account: null } : item);
}

function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// Every pool account of the client plus the default home, so usage report covers every account.
// Returns [{ account, home, roots, readable }]; an account whose session folders are missing is "sem leitura".
export function poolUsageAccounts(client, env = process.env) {
  if (client !== "claude" && client !== "codex") return [];
  const out = [];
  const push = (account, home) => {
    if (!home || out.some((item) => samePath(item.home, home))) return;
    const roots = client === "codex" ? [join(home, "sessions"), join(home, "archived_sessions")] : [join(home, "projects")];
    out.push({ account, home, roots, readable: roots.some((root) => existsSync(root)) });
  };
  let accounts = [];
  try { accounts = loadPoolConfig(env)[client] ?? []; } catch { /* unreadable pool config: default home only */ }
  for (const item of accounts) push(item.name, item.home);
  const envHome = env[client === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR"];
  const fallback = envHome || defaultAccountHome(client, "a", env);
  push(accounts.length ? "padrão" : "a", fallback);
  return out;
}

function defaultCodexRoots() {
  const base = dirname(sessionRoots("codex")[0]);
  return [join(base, "sessions"), join(base, "archived_sessions")];
}

function codexSessionMeta(file, entries) {
  let sessionId;
  let cwd;
  for (const entry of entries) {
    if (entry.type === "session_meta" && entry.payload) {
      sessionId = entry.payload.id ?? entry.payload.session_id;
      cwd = entry.payload.cwd;
      break;
    }
  }
  if (!sessionId) {
    const stem = basename(file).replace(/\.jsonl(?:\.zst)?$/, "");
    const match = stem.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    sessionId = match ? match[1] : stem;
  }
  return { sessionId, cwd };
}

function parseCodexEvents({ roots, sinceMs, untilMs, catalog, sessionId: expectedSession, warnings }) {
  const events = [];
  const seenFiles = new Set();
  // copySessionToAccount() copies a rollout into the next pool home: the same event then exists in two
  // files. Dedupe by session + event (timestamp and counters), not only by path.
  const seenEvents = new Set();
  const rootList = normalizeRoots(roots ?? defaultCodexRoots());

  for (const { root, account } of rootList) {
    const files = walkFiles(root, (name) => name.endsWith(".jsonl") || name.endsWith(".jsonl.zst"));
    for (const file of files) {
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      const st = safeStat(file);
      if (sinceMs !== undefined && st && st.mtimeMs < sinceMs - ONE_DAY_MS) continue;

      try {
        const entries = [...codexEntries(file)];
        if (!entries.length) continue;
        const { sessionId, cwd } = codexSessionMeta(file, entries);
        if (expectedSession && sessionId !== expectedSession) continue;
        const parsed = codexUsage(entries, { collectEvents: true, catalog });
        if (!parsed?.events?.length) continue;

        for (const ev of parsed.events) {
          const timestampMs = toMs(ev.timestamp, st?.mtimeMs);
          if (!Number.isFinite(timestampMs)) continue;
          if (sinceMs !== undefined && timestampMs < sinceMs) continue;
          if (untilMs !== undefined && timestampMs > untilMs) continue;
          const eventKey = [sessionId, timestampMs, ev.model, ev.inputTokens, ev.cacheReadTokens,
            ev.cacheCreationTokens, ev.outputTokens, ev.reasoningOutputTokens, ev.totalTokens].join("|");
          if (seenEvents.has(eventKey)) continue;
          seenEvents.add(eventKey);
          events.push({
            client: "codex",
            sessionId,
            project: cwd ? basename(cwd) : undefined,
            projectPath: cwd,
            isSubagent: false,
            account: account ?? null,
            timestamp: new Date(timestampMs).toISOString(),
            timestampMs,
            model: ev.model,
            tier: ev.tier ?? "standard",
            inputTokens: ev.inputTokens ?? 0,
            cacheReadTokens: ev.cacheReadTokens ?? 0,
            cacheCreationTokens: ev.cacheCreationTokens ?? 0,
            cacheCreation5mTokens: 0,
            cacheCreation1hTokens: 0,
            outputTokens: ev.outputTokens ?? 0,
            reasoningOutputTokens: ev.reasoningOutputTokens ?? 0,
            totalTokens: ev.totalTokens ?? 0,
            costUsd: ev.costUsd,
            unpriced: !!ev.unpriced,
            compaction: !!ev.compaction,
          });
        }
      } catch (err) {
        warnings.push(`codex: falha ao ler ${basename(file)}: ${err.message}`);
      }
    }
  }
  return events;
}

function readTranscriptStepMap(transcriptPath) {
  const stepMap = new Map();
  if (!transcriptPath || !existsSync(transcriptPath)) return stepMap;
  try {
    for (const line of lines(transcriptPath)) {
      if (!line.trim()) continue;
      const item = parseJson(line);
      if (item && Number.isInteger(item.step_index)) {
        stepMap.set(item.step_index, {
          model: typeof item.model === "string" ? item.model : undefined,
          timestamp: item.timestamp,
        });
      }
    }
  } catch {
    // Best-effort transcript sidecar enrichment only.
  }
  return stepMap;
}

function resolveAntigravityRoots(roots) {
  const sourceRoots = roots ?? sessionRoots("antigravity");
  const resolved = [];
  for (const r of sourceRoots) {
    if (basename(r) === "brain") {
      resolved.push({ base: dirname(r), brainDir: r, convDir: join(dirname(r), "conversations") });
    } else {
      resolved.push({ base: r, brainDir: join(r, "brain"), convDir: join(r, "conversations") });
    }
  }
  return resolved;
}

function parseAntigravityEvents({ roots, sinceMs, untilMs, catalog, sessionId: expectedSession, warnings }) {
  const events = [];
  const seenSessions = new Set();
  const rootGroups = resolveAntigravityRoots(roots);

  for (const { brainDir, convDir } of rootGroups) {
    if (existsSync(convDir)) {
      let dbFiles = [];
      try {
        dbFiles = expectedSession ? [`${expectedSession}.db`].filter((name) => existsSync(join(convDir, name)))
          : readdirSync(convDir).filter((name) => name.endsWith(".db"));
      } catch {
        dbFiles = [];
      }
      for (const name of dbFiles) {
        const dbPath = join(convDir, name);
        const sessionId = name.slice(0, -3);
        const st = safeStat(dbPath);
        if (sinceMs !== undefined && st && st.mtimeMs < sinceMs - ONE_DAY_MS) {
          seenSessions.add(sessionId);
          continue;
        }
        const transcriptPath = [
          join(brainDir, sessionId, ".system_generated", "logs", "transcript.jsonl"),
          join(brainDir, sessionId, "transcript.jsonl"),
        ].find((p) => existsSync(p));
        const transcriptSteps = readTranscriptStepMap(transcriptPath);

        let db;
        try {
          db = new DatabaseSync(dbPath, { readOnly: true });
          db.exec("PRAGMA busy_timeout = 1000");
          const hasSteps = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='steps'").get();
          if (!hasSteps) {
            seenSessions.add(sessionId);
            continue;
          }
          const rows = db.prepare("SELECT idx, metadata FROM steps ORDER BY idx").all();
          seenSessions.add(sessionId);

          for (const row of rows) {
            if (!row.metadata) continue;
            const top = parseProto(row.metadata);
            const usageField = top.find(([fn, wt]) => fn === 9 && wt === 2)?.[2];
            if (!usageField) continue;
            const sub = parseProto(usageField);
            const intField = (id) => sub.find(([fn, wt]) => fn === id && wt === 0)?.[2] ?? 0;
            const modelEnum = sub.find(([fn, wt]) => fn === 1 && wt === 0)?.[2];

            const inputTokens = intField(2);
            const totalOutputRaw = intField(3);
            const cacheReadTokens = intField(5);
            const reasoningOutputTokens = intField(9);
            const visibleExplicit = sub.find(([fn, wt]) => fn === 10 && wt === 0)?.[2];
            const outputTokens = visibleExplicit !== undefined
              ? visibleExplicit
              : Math.max(0, totalOutputRaw - reasoningOutputTokens);
            const totalTokens = inputTokens + cacheReadTokens + outputTokens + reasoningOutputTokens;
            if (totalTokens === 0) continue;

            const sidecar = transcriptSteps.get(row.idx);
            const model = sidecar?.model
              ?? ANTIGRAVITY_MODEL_ENUMS[modelEnum]
              ?? (modelEnum !== undefined ? `antigravity-model-${modelEnum}` : "indisponível");

            let timestampMs;
            for (const tsFieldId of [7, 8, 6, 1, 32]) {
              const rawTs = top.find(([fn, wt]) => fn === tsFieldId && wt === 2)?.[2];
              const candidate = parseProtoTimestampMs(rawTs);
              if (candidate) {
                timestampMs = candidate;
                break;
              }
            }
            if (!timestampMs) timestampMs = toMs(sidecar?.timestamp, st?.mtimeMs);
            if (!Number.isFinite(timestampMs)) continue;
            if (sinceMs !== undefined && timestampMs < sinceMs) continue;
            if (untilMs !== undefined && timestampMs > untilMs) continue;

            const priced = priceUsageEvent("antigravity", {
              model,
              inputTokens,
              cacheReadTokens,
              outputTokens,
              reasoningOutputTokens,
            }, catalog);

            events.push({
              client: "antigravity",
              sessionId,
              project: "antigravity",
              isSubagent: false,
              timestamp: new Date(timestampMs).toISOString(),
              timestampMs,
              model,
              tier: "standard",
              inputTokens,
              cacheReadTokens,
              cacheCreationTokens: 0,
              cacheCreation5mTokens: 0,
              cacheCreation1hTokens: 0,
              outputTokens,
              reasoningOutputTokens,
              totalTokens,
              costUsd: priced.unpriced ? undefined : priced.costUsd,
              unpriced: priced.unpriced,
              compaction: false,
            });
          }
        } catch (err) {
          if (/locked/i.test(err.message)) {
            try { db?.close(); } catch {}
            try {
              const immutableUri = `${pathToFileURL(dbPath).href}?immutable=1`;
              db = new DatabaseSync(immutableUri, { readOnly: true });
              const hasSteps = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='steps'").get();
              if (hasSteps) {
                const rows = db.prepare("SELECT idx, metadata FROM steps ORDER BY idx").all();
                seenSessions.add(sessionId);
                for (const row of rows) {
                  if (!row.metadata) continue;
                  const top = parseProto(row.metadata);
                  const usageField = top.find(([fn, wt]) => fn === 9 && wt === 2)?.[2];
                  if (!usageField) continue;
                  const sub = parseProto(usageField);
                  const intField = (id) => sub.find(([fn, wt]) => fn === id && wt === 0)?.[2] ?? 0;
                  const modelEnum = sub.find(([fn, wt]) => fn === 1 && wt === 0)?.[2];
                  const inputTokens = intField(2);
                  const totalOutputRaw = intField(3);
                  const cacheReadTokens = intField(5);
                  const reasoningOutputTokens = intField(9);
                  const visibleExplicit = sub.find(([fn, wt]) => fn === 10 && wt === 0)?.[2];
                  const outputTokens = visibleExplicit !== undefined
                    ? visibleExplicit
                    : Math.max(0, totalOutputRaw - reasoningOutputTokens);
                  const totalTokens = inputTokens + cacheReadTokens + outputTokens + reasoningOutputTokens;
                  if (totalTokens === 0) continue;
                  const sidecar = transcriptSteps.get(row.idx);
                  const model = sidecar?.model
                    ?? ANTIGRAVITY_MODEL_ENUMS[modelEnum]
                    ?? (modelEnum !== undefined ? `antigravity-model-${modelEnum}` : "indisponível");
                  let timestampMs;
                  for (const tsFieldId of [7, 8, 6, 1, 32]) {
                    const rawTs = top.find(([fn, wt]) => fn === tsFieldId && wt === 2)?.[2];
                    const candidate = parseProtoTimestampMs(rawTs);
                    if (candidate) {
                      timestampMs = candidate;
                      break;
                    }
                  }
                  if (!timestampMs) timestampMs = toMs(sidecar?.timestamp, st?.mtimeMs);
                  if (!Number.isFinite(timestampMs)) continue;
                  if (sinceMs !== undefined && timestampMs < sinceMs) continue;
                  if (untilMs !== undefined && timestampMs > untilMs) continue;
                  const priced = priceUsageEvent("antigravity", {
                    model,
                    inputTokens,
                    cacheReadTokens,
                    outputTokens,
                    reasoningOutputTokens,
                  }, catalog);
                  events.push({
                    client: "antigravity",
                    sessionId,
                    project: "antigravity",
                    isSubagent: false,
                    timestamp: new Date(timestampMs).toISOString(),
                    timestampMs,
                    model,
                    tier: "standard",
                    inputTokens,
                    cacheReadTokens,
                    cacheCreationTokens: 0,
                    cacheCreation5mTokens: 0,
                    cacheCreation1hTokens: 0,
                    outputTokens,
                    reasoningOutputTokens,
                    totalTokens,
                    costUsd: priced.unpriced ? undefined : priced.costUsd,
                    unpriced: priced.unpriced,
                    compaction: false,
                  });
                }
                continue;
              }
            } catch (immutableErr) {
              warnings.push(`antigravity: falha ao ler ${name}: ${immutableErr.message}`);
            }
          } else {
            warnings.push(`antigravity: falha ao ler ${name}: ${err.message}`);
          }
        } finally {
          try { db?.close(); } catch {}
        }
      }
    }

    // Fallback for transcript.jsonl-only fixtures or sessions without a .db file.
    if (existsSync(brainDir)) {
      const transcripts = walkFiles(
        expectedSession ? join(brainDir, expectedSession) : brainDir,
        (name) => name === "transcript.jsonl" || name === "transcript_full.jsonl",
        [],
        0,
        5,
      );
      const bestBySession = new Map();
      for (const file of transcripts) {
        const relParts = relative(brainDir, file).split(sep).filter(Boolean);
        const sessionId = relParts[0];
        if (!sessionId || seenSessions.has(sessionId)) continue;
        if (!bestBySession.has(sessionId) || basename(file) === "transcript.jsonl") {
          bestBySession.set(sessionId, file);
        }
      }
      for (const [sessionId, file] of bestBySession) {
        const st = safeStat(file);
        if (sinceMs !== undefined && st && st.mtimeMs < sinceMs - ONE_DAY_MS) continue;
        try {
          const parsed = usageByMessage(file, "antigravity", { collectEvents: true, catalog });
          if (!parsed?.events?.length) continue;
          seenSessions.add(sessionId);
          for (const ev of parsed.events) {
            const timestampMs = toMs(ev.timestamp, st?.mtimeMs);
            if (!Number.isFinite(timestampMs)) continue;
            if (sinceMs !== undefined && timestampMs < sinceMs) continue;
            if (untilMs !== undefined && timestampMs > untilMs) continue;
            const totalTokens = (ev.inputTokens ?? 0) + (ev.cacheReadTokens ?? 0) +
              (ev.outputTokens ?? 0) + (ev.reasoningOutputTokens ?? 0);
            events.push({
              client: "antigravity",
              sessionId,
              project: "antigravity",
              isSubagent: false,
              timestamp: new Date(timestampMs).toISOString(),
              timestampMs,
              model: ev.model,
              tier: "standard",
              inputTokens: ev.inputTokens ?? 0,
              cacheReadTokens: ev.cacheReadTokens ?? 0,
              cacheCreationTokens: 0,
              cacheCreation5mTokens: 0,
              cacheCreation1hTokens: 0,
              outputTokens: ev.outputTokens ?? 0,
              reasoningOutputTokens: ev.reasoningOutputTokens ?? 0,
              totalTokens,
              costUsd: ev.costUsd,
              unpriced: !!ev.unpriced,
              compaction: false,
            });
          }
        } catch (err) {
          warnings.push(`antigravity: falha ao ler ${basename(file)}: ${err.message}`);
        }
      }
    }
  }

  return events;
}

export function readAllUsageEvents(options = {}) {
  const catalog = options.catalog ?? loadRatesCatalog();
  const clients = options.clients?.length ? options.clients : ALL_CLIENTS;
  const warnings = [];
  const all = [];
  const filters = { sinceMs: options.sinceMs, untilMs: options.untilMs, sessionId: options.sessionId, catalog, warnings };
  if (filters.sessionId && !/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(filters.sessionId)) {
    throw new Error("Invalid exact telemetry session ID.");
  }

  const accounts = [];
  const clientRoots = (client) => {
    if (options.roots?.[client]) return options.roots[client];
    if (options.roots || options.pool === false) return undefined;
    const list = poolUsageAccounts(client, options.env ?? process.env);
    for (const item of list) accounts.push({ client, account: item.account, readable: item.readable });
    return list.flatMap((item) => item.roots.map((root) => ({ root, account: item.account })));
  };
  for (const client of clients) {
    if (client === "claude") {
      all.push(...parseClaudeEvents({ ...filters, roots: clientRoots("claude") }));
    } else if (client === "codex") {
      all.push(...parseCodexEvents({ ...filters, roots: clientRoots("codex") }));
    } else if (client === "antigravity") {
      all.push(...parseAntigravityEvents({ ...filters, roots: options.roots?.antigravity }));
    } else {
      throw new Error(`Cliente PATHOS desconhecido: ${client}`);
    }
  }

  all.sort((a, b) => a.timestampMs - b.timestampMs);
  return { events: all, warnings, catalog, accounts };
}
