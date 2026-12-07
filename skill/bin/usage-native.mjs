import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { codexUsage } from "./usage-codex.mjs";
import { loadQuota } from "./usage-quota.mjs";

const COUNTERS = {
  inputTokens: "input_tokens", cacheReadTokens: "cache_read_input_tokens",
  cacheCreationTokens: "cache_creation_input_tokens", outputTokens: "output_tokens",
  reasoningOutputTokens: "reasoning_output_tokens",
};
const ID = /^[a-zA-Z0-9._-]{1,120}$/;
const number = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export function sessionRoots(client) {
  if (client === "codex") return [join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions")];
  if (client === "claude") return [join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects")];
  return ["antigravity-cli", "antigravity", "antigravity-ide"].map((name) => join(homedir(), ".gemini", name, "brain"));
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
  const name = (leaf) => leaf === id + ".jsonl" || leaf.endsWith("-" + id + ".jsonl");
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

function* codexEntries(file) {
  const fd = openSync(file, "r");
  const block = Buffer.allocUnsafe(1024 * 1024);
  const useful = /"type"\s*:\s*"(?:turn_context|token_usage_record|compacted|token_count|task_started|thread_settings_applied)"/;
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
          selected = useful.test(part.subarray(0, 256).toString("utf8"));
        }
        if (selected !== false) length += part.length;
        if (split < 0) {
          if (selected !== false) parts.push(Buffer.from(part));
          break;
        }
        if (selected !== false && length) {
          const line = parts.length ? Buffer.concat([...parts, part]) : part;
          if (selected || useful.test(line.subarray(0, 256).toString("utf8"))) {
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

function* lines(file) {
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

function tokenFields(usage) {
  return Object.fromEntries(Object.entries(COUNTERS).flatMap(([key, field]) => {
    const value = number(usage[field] ?? usage[key]);
    return value === undefined ? [] : [[key, value]];
  }));
}

function usageByMessage(file, client) {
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
    messages.set(id, { model, fields: merged });
    lastModel = model;
  }
  if (!messages.size) return undefined;
  const models = Object.create(null);
  const total = { totalTokens: 0 };
  for (const { model, fields } of messages.values()) {
    const breakdown = models[model] ??= { totalTokens: 0 };
    for (const [key, value] of Object.entries(fields)) {
      breakdown[key] = (breakdown[key] ?? 0) + value;
      total[key] = (total[key] ?? 0) + value;
      if (key !== "reasoningOutputTokens") {
        breakdown.totalTokens += value;
        total.totalTokens += value;
      }
    }
  }
  const latest = [...messages.values()].at(-1).fields;
  const tokenInputs = ["inputTokens", "cacheReadTokens", "cacheCreationTokens"];
  const inputTokens = tokenInputs.some((key) => latest[key] !== undefined)
    ? tokenInputs.reduce((sum, key) => sum + (latest[key] ?? 0), 0) : undefined;
  return { currentModel: lastModel, ...total, models, context: { inputTokens } };
}

export function nativeUsage(args) {
  const client = args.client ?? "codex";
  if (!["codex", "claude", "antigravity"].includes(client)) throw new Error("Cliente PATHOS desconhecido.");
  const id = args.session ?? (client === "codex" ? process.env.CODEX_THREAD_ID : undefined);
  if (typeof id !== "string" || !ID.test(id)) throw new Error("Informe o ID da sessão com --session.");
  const file = sourceFile(client, id, args.transcript);
  if (!file) throw new Error("Telemetria nativa indisponível para essa sessão.");
  const result = client === "codex" ? codexUsage(codexEntries(file)) : usageByMessage(file, client);
  if (!result || result.totalTokens === undefined) throw new Error("Esse log ainda não tem contadores nativos reconhecidos.");
  // Claude logs carry no plan quota; the status line caches the last account-wide reading.
  if (client !== "codex" && !result.quota) {
    const quota = loadQuota(client);
    if (quota) result.quota = quota;
  }
  const catalog = process.env.PATHOS_USAGE_RATES;
  if (client !== "codex" && catalog && result.models && Object.keys(result.models).length) {
    const pricing = parse(readFileSync(catalog, "utf8"))?.[client];
    const perModel = Object.entries(result.models).map(([model, counts]) => {
      const pairs = Object.keys(COUNTERS).filter((field) => field !== "reasoningOutputTokens" && counts[field] > 0);
      if (!pairs.every((field) => number(pricing?.[model]?.[field]) !== undefined)) return undefined;
      return pairs.reduce((cost, field) => cost + counts[field] * pricing[model][field] / 1e6, 0);
    });
    if (perModel.every((cost) => cost !== undefined)) result.totalCost = perModel.reduce((a, b) => a + b, 0);
  }
  return { ...result, client, sessionId: id, source: "native-" + client };
}

export function parseNativeFixture(client, file) {
  return client === "codex" ? codexUsage(codexEntries(file)) : usageByMessage(file, client);
}
