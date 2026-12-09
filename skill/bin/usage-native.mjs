import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { StringDecoder } from "node:string_decoder";
import * as zlib from "node:zlib";
import { codexUsage } from "./usage-codex.mjs";
import { loadRatesCatalog, priceUsageEvent } from "./usage-prices.mjs";
import { loadQuota } from "./usage-quota.mjs";

const COUNTERS = {
  inputTokens: "input_tokens",
  cacheReadTokens: "cache_read_input_tokens",
  cacheCreationTokens: "cache_creation_input_tokens",
  outputTokens: "output_tokens",
  reasoningOutputTokens: "reasoning_output_tokens",
};
const ID = /^[a-zA-Z0-9._-]{1,120}$/;
const number = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export function sessionRoots(client, env = process.env) {
  const home = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
  if (client === "codex") return [join(env.CODEX_HOME || join(home, ".codex"), "sessions")];
  if (client === "claude") return [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects")];
  return ["antigravity-cli", "antigravity", "antigravity-ide"].map((name) => join(home, ".gemini", name, "brain"));
}

const roots = sessionRoots;

function portablePath(path, root) {
  if (!existsSync(root) || !existsSync(path)) return false;
  const leaf = relative(realpathSync(root), realpathSync(path));
  return !!leaf && !isAbsolute(leaf) && !/^\.\.(?:[\\/]|$)/.test(leaf);
}

function find(folder, predicate, depth) {
  if (depth < 0 || !existsSync(folder)) return undefined;
  const children = readdirSync(folder, { withFileTypes: true });
  for (const child of children) if (child.isFile() && predicate(child.name)) return join(folder, child.name);
  for (const child of children) {
    if (child.isDirectory()) {
      const nested = find(join(folder, child.name), predicate, depth - 1);
      if (nested) return nested;
    }
  }
}

function sourceFile(client, id, supplied) {
  const dirs = roots(client);
  const name = (leaf) =>
    leaf === id + ".jsonl" ||
    leaf.endsWith("-" + id + ".jsonl") ||
    leaf === id + ".jsonl.zst" ||
    leaf.endsWith("-" + id + ".jsonl.zst");
  if (supplied && typeof supplied === "string") {
    const match = client === "antigravity" ? /transcript(?:_full)?\.jsonl$/.test(supplied) &&
      supplied.split(/[\\/]/).includes(id) : name(basename(supplied));
    if (match && dirs.some((root) => portablePath(supplied, root))) return supplied;
  }
  for (const dir of dirs) {
    const result = client === "antigravity"
      ? find(join(dir, id), (leaf) => leaf === "transcript.jsonl" || leaf === "transcript_full.jsonl", 5)
      : find(dir, name, 8);
    if (result) return result;
  }
}

function parse(line) {
  try { return JSON.parse(line); } catch { return undefined; }
}

const CODEX_USEFUL_RE =
  /"type"\s*:\s*"(?:session_meta|turn_context|token_usage_record|compacted|token_count|task_started|thread_settings_applied)"/;

function* iterBufferLines(buffer, useful) {
  for (let start = 0; start < buffer.length;) {
    const split = buffer.indexOf(10, start);
    const end = split < 0 ? buffer.length : split;
    const part = buffer.subarray(start, end);
    if (part.length && useful.test(part.subarray(0, 256).toString("utf8"))) {
      const entry = parse(part.toString("utf8"));
      if (entry) yield entry;
    }
    if (split < 0) break;
    start = split + 1;
  }
}

export function* codexEntries(file) {
  if (file.endsWith(".zst")) {
    if (typeof zlib.zstdDecompressSync !== "function") return;
    let raw;
    try {
      raw = zlib.zstdDecompressSync(readFileSync(file));
    } catch {
      return;
    }
    yield* iterBufferLines(raw, CODEX_USEFUL_RE);
    return;
  }
  const fd = openSync(file, "r");
  const block = Buffer.allocUnsafe(1024 * 1024);
  let remaining = fstatSync(fd).size, parts = [], selected, length = 0;
  try {
    while (remaining > 0) {
      const size = readSync(fd, block, 0, Math.min(block.length, remaining), null);
      if (!size) break;
      remaining -= size;
      const bytes = block.subarray(0, size);
      for (let start = 0; start < size;) {
        const split = bytes.indexOf(10, start);
        const part = bytes.subarray(start, split < 0 ? size : split);
        if (selected === undefined && !parts.length && (split >= 0 || part.length >= 256)) {
          selected = CODEX_USEFUL_RE.test(part.subarray(0, 256).toString("utf8"));
        }
        if (selected !== false) length += part.length;
        if (split < 0) {
          if (selected !== false) parts.push(Buffer.from(part));
          break;
        }
        if (selected !== false && length) {
          const line = parts.length ? Buffer.concat([...parts, part]) : part;
          if (selected || CODEX_USEFUL_RE.test(line.subarray(0, 256).toString("utf8"))) {
            const entry = parse(line.toString("utf8"));
            if (entry) yield entry;
          }
        }
        selected = undefined;
        parts = [];
        length = 0;
        start = split + 1;
      }
    }
  } finally { closeSync(fd); }
}

export function* lines(file) {
  const fd = openSync(file, "r");
  const block = Buffer.alloc(65536);
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let count;
  try {
    while ((count = readSync(fd, block, 0, block.length, null)) > 0) {
      const complete = (rest + decoder.write(block.subarray(0, count))).split("\n");
      rest = complete.pop();
      if (rest.length > 8 * 1024 * 1024) rest = "";
      for (const line of complete) yield line;
    }
    yield rest + decoder.end();
  } finally { closeSync(fd); }
}

export function tokenFields(usage) {
  const fields = Object.fromEntries(Object.entries(COUNTERS).flatMap(([key, field]) => {
    const value = number(usage[field] ?? usage[key]);
    return value === undefined ? [] : [[key, value]];
  }));
  const cwDetail = usage.cache_creation;
  if (cwDetail && typeof cwDetail === "object") {
    const m5 = number(cwDetail.ephemeral_5m_input_tokens);
    const h1 = number(cwDetail.ephemeral_1h_input_tokens);
    if (m5 !== undefined) fields.cacheCreation5mTokens = m5;
    if (h1 !== undefined) fields.cacheCreation1hTokens = h1;
  }
  return fields;
}

export function usageByMessage(file, client, options = {}) {
  const catalog = options.catalog ?? loadRatesCatalog();
  const collectEvents = !!options.collectEvents;
  const messages = new Map();
  let lastModel;
  for (const line of lines(file)) {
    if (!line.includes("usage") && !line.includes("tokenUsage") && !line.includes("input_tokens")) continue;
    const item = parse(line);
    if (!item) continue;
    if (client === "claude" && item.type !== "assistant") continue;
    const message = client === "claude" ? item.message : item;
    const usage = client === "antigravity" && Number.isInteger(message.step_index)
      ? { ...message, cache_read_input_tokens: message.cache_read_tokens, reasoning_output_tokens: message.thinking_tokens }
      : message?.usage ?? message?.tokenUsage;
    const id = message?.id ?? message?.stepId ?? item.requestId ??
      (client === "antigravity" && Number.isInteger(message.step_index) ? String(message.step_index) : undefined);
    const model = message?.model ?? message?.modelName;
    if (typeof id !== "string" || !usage || typeof model !== "string" || model === "<synthetic>") continue;
    const fields = tokenFields(usage);
    if (!Object.keys(fields).length) continue;
    const previous = messages.get(id);
    const merged = { ...previous?.fields };
    for (const [key, amount] of Object.entries(fields)) merged[key] = Math.max(merged[key] ?? 0, amount);
    messages.set(id, {
      model,
      fields: merged,
      timestamp: item.timestamp ?? previous?.timestamp,
      sessionId: item.sessionId ?? previous?.sessionId,
      cwd: item.cwd ?? previous?.cwd,
    });
    lastModel = model;
  }
  if (!messages.size) return undefined;
  const models = Object.create(null);
  const total = { totalTokens: 0 };
  const unpricedModels = new Set();
  const events = collectEvents ? [] : null;
  let coveredUsd = 0;
  let pricedTokens = 0;
  let coveredTokens = 0;

  for (const { model, fields, timestamp, sessionId, cwd } of messages.values()) {
    const breakdown = models[model] ??= { totalTokens: 0 };
    let msgTokens = 0;
    for (const [key, value] of Object.entries(fields)) {
      if (key === "cacheCreation5mTokens" || key === "cacheCreation1hTokens") continue;
      breakdown[key] = (breakdown[key] ?? 0) + value;
      total[key] = (total[key] ?? 0) + value;
      if (key !== "reasoningOutputTokens") {
        breakdown.totalTokens += value;
        total.totalTokens += value;
        msgTokens += value;
      }
    }
    if (fields.cacheCreation5mTokens) breakdown.cacheCreation5mTokens = (breakdown.cacheCreation5mTokens ?? 0) + fields.cacheCreation5mTokens;
    if (fields.cacheCreation1hTokens) breakdown.cacheCreation1hTokens = (breakdown.cacheCreation1hTokens ?? 0) + fields.cacheCreation1hTokens;

    coveredTokens += msgTokens;
    const priced = priceUsageEvent(client, { model, ...fields }, catalog);
    if (priced.unpriced || priced.costUsd === undefined) {
      unpricedModels.add(model);
    } else {
      breakdown.estimatedUsd = (breakdown.estimatedUsd ?? 0) + priced.costUsd;
      coveredUsd += priced.costUsd;
      pricedTokens += msgTokens;
    }
    if (events) {
      events.push({
        timestamp,
        sessionId,
        cwd,
        model,
        tier: "standard",
        inputTokens: fields.inputTokens ?? 0,
        cacheReadTokens: fields.cacheReadTokens ?? 0,
        cacheCreationTokens: fields.cacheCreationTokens ?? 0,
        cacheCreation5mTokens: fields.cacheCreation5mTokens ?? 0,
        cacheCreation1hTokens: fields.cacheCreation1hTokens ?? 0,
        outputTokens: fields.outputTokens ?? 0,
        reasoningOutputTokens: fields.reasoningOutputTokens ?? 0,
        totalTokens: msgTokens,
        costUsd: priced.unpriced ? undefined : priced.costUsd,
        unpriced: priced.unpriced,
        compaction: false,
      });
    }
  }

  const latest = [...messages.values()].at(-1).fields;
  const tokenInputs = ["inputTokens", "cacheReadTokens", "cacheCreationTokens"];
  const inputTokens = tokenInputs.some((key) => latest[key] !== undefined)
    ? tokenInputs.reduce((sum, key) => sum + (latest[key] ?? 0), 0) : undefined;
  const unpricedList = [...unpricedModels];
  const complete = unpricedList.length === 0 && pricedTokens === coveredTokens;

  return {
    currentModel: lastModel,
    ...total,
    models,
    context: { inputTokens },
    ...(complete ? { totalCost: coveredUsd } : {}),
    pricing: {
      basis: `${client}-api-estimate`,
      method: `${client}-message-v1`,
      catalog: catalog.id,
      status: complete ? "complete" : "partial",
      ...(pricedTokens > 0 || complete ? { coveredUsd } : {}),
      ...(unpricedList.length ? { unpricedModels: unpricedList } : {}),
      pricedTokens,
      coveredTokens,
    },
    ...(events ? { events } : {}),
  };
}

export function nativeUsage(args) {
  const client = args.client ?? "codex";
  if (!["codex", "claude", "antigravity"].includes(client)) throw new Error("Cliente PATHOS desconhecido.");
  const id = args.session ?? (client === "codex" ? process.env.CODEX_THREAD_ID : undefined);
  if (typeof id !== "string" || !ID.test(id)) throw new Error("Informe o ID da sessão com --session <id> (no Codex vem de CODEX_THREAD_ID; no Claude Code use --client claude, que descobre a sessão).");
  const file = sourceFile(client, id, args.transcript);
  if (!file) throw new Error("Telemetria nativa indisponível para essa sessão.");
  const catalog = loadRatesCatalog();
  const result = client === "codex"
    ? codexUsage(codexEntries(file), { catalog })
    : usageByMessage(file, client, { catalog });
  if (!result || result.totalTokens === undefined) throw new Error("Esse log ainda não tem contadores nativos reconhecidos.");
  // Claude logs carry no plan quota; the status line caches the last account-wide reading.
  if (client !== "codex" && !result.quota) {
    const quota = loadQuota(client);
    if (quota) result.quota = quota;
  }
  return { ...result, client, sessionId: id, source: "native-" + client };
}

export function parseNativeFixture(client, file) {
  return client === "codex" ? codexUsage(codexEntries(file)) : usageByMessage(file, client);
}
