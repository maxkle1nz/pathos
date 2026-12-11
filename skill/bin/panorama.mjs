#!/usr/bin/env node
/**
 * PATHOS PANORAMA — Concise agent summary, JSON model, local server, and static HTML exporter.
 *
 * Server routes (pathos panorama serve):
 *   GET /             -> open panel (360 px + 64 px rail)
 *   GET /data.json    -> live JSON model (memory + quotas + agents)
 *   GET /agentes.json -> light, fast (< 100 ms) snapshot of the live agents
 *   GET /trilho       -> collapsed rail (64 px)
 *   GET /config.json  -> user settings (needs panorama-config.mjs)
 *   POST /config.json -> saves validated settings (JSON, same origin)
 */

import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleClosedPipes } from "./cli-stdio.mjs";
import { readLiveAgents, readLiveModel } from "./panorama-model.mjs";
import {
  SIGNAL_PALETTE,
  renderAgentsFragmentFields,
  renderLiveFragmentFields,
  renderPanelHtml,
  renderTrilhoHtml,
} from "./panorama-page.mjs";

export const DEFAULT_PORT = 4317;
const MAX_CONFIG_BODY = 16 * 1024;

// TODO(integração A): panorama-config.mjs e panorama-i18n.mjs chegam pela missão A.
// Até lá, o painel roda sem ajustes de usuário: os substitutos abaixo não filtram
// nada, não gravam nada e recusam POST /config.json com um erro explícito.
const optionalModule = async (name) => {
  try {
    return await import(name);
  } catch (error) {
    if (error?.code === "ERR_MODULE_NOT_FOUND" && String(error.message).includes(name.slice(2))) return null;
    throw error;
  }
};
const configModule = await optionalModule("./panorama-config.mjs");
const i18nModule = await optionalModule("./panorama-i18n.mjs");
const CONFIG_UNAVAILABLE = "ajustes indisponíveis: panorama-config.mjs ausente";
const configFallback = {
  applyClientDirsToEnv: () => {},
  filterModelByClients: (model) => model,
  loadConfig: () => ({ port: DEFAULT_PORT }),
  publicConfig: () => ({ available: false }),
  resolveConfigPath: () => null,
  saveConfigPatch: () => {
    throw Object.assign(new Error(CONFIG_UNAVAILABLE), { status: 501 });
  },
  setQuotaAlertPercent: () => {},
  validateConfigPatch: () => ({ ok: false, errors: [CONFIG_UNAVAILABLE] }),
};
const {
  applyClientDirsToEnv,
  filterModelByClients,
  loadConfig,
  publicConfig,
  resolveConfigPath,
  saveConfigPatch,
  setQuotaAlertPercent,
  validateConfigPatch,
} = { ...configFallback, ...(configModule ?? {}) };
const setLocale = i18nModule?.setLocale ?? (() => {});

/** Lê o config.json e aplica ao processo: idioma, limiar de cota e pastas dos clientes. */
export function applyRuntimeConfig(configPath) {
  const config = loadConfig(configPath);
  setLocale(config.language);
  setQuotaAlertPercent(config.quotaAlertPercent);
  applyClientDirsToEnv(config);
  return config;
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_CONFIG_BODY) {
        reject(Object.assign(new Error("corpo grande demais"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"));
      } catch {
        reject(Object.assign(new Error("JSON inválido"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}
export const DEFAULT_HOST = "127.0.0.1";
export const SUMMARY_MAX_BYTES = 1200;
export const DEFAULT_AGENTS_REFRESH_MS = 2000;
export const DEFAULT_AGENTS_MAX_AGE_MS = 500;

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const EMOJI_RE = /[\p{Extended_Pictographic}\uFE0F\u200D]/gu;
const ONE_HOUR_MS = 60 * 60 * 1000;

const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com",
  "script-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
].join("; ");

export function parseCliArgs(argv) {
  const out = {
    _: [],
    port: undefined,
    once: false,
    html: false,
    json: false,
    serve: false,
    out: null,
    trilho: false,
    cwd: process.cwd(),
    since: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--") && arg !== "-h") {
      out._.push(arg);
      continue;
    }
    if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--once") out.once = true;
    else if (arg === "--html") out.html = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--serve") out.serve = true;
    else if (arg === "--trilho") out.trilho = true;
    else if (arg === "--port" && argv[i + 1]) out.port = Number(argv[++i]);
    else if (arg.startsWith("--port=")) out.port = Number(arg.slice("--port=".length));
    else if (arg === "--out" && argv[i + 1]) out.out = argv[++i];
    else if (arg.startsWith("--out=")) out.out = arg.slice("--out=".length);
    else if (arg === "--cwd" && argv[i + 1]) out.cwd = argv[++i];
    else if (arg.startsWith("--cwd=")) out.cwd = arg.slice("--cwd=".length);
    else if (arg === "--since" && argv[i + 1]) out.since = argv[++i];
    else if (arg.startsWith("--since=")) out.since = arg.slice("--since=".length);
  }
  return out;
}

function cleanPlain(value, maxChars = 0) {
  const stripped = String(value ?? "")
    .replace(ANSI_RE, "")
    .replace(EMOJI_RE, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!maxChars || stripped.length <= maxChars) return stripped;
  return `${stripped.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

function trimUtf8ToBytes(text, maxBytes) {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const lines = text.split("\n");
  while (lines.length > 1 && Buffer.byteLength(lines.join("\n"), "utf8") > maxBytes) {
    lines.pop();
  }
  let result = lines.join("\n");
  if (Buffer.byteLength(result, "utf8") <= maxBytes) return result;
  const ellipsis = "...";
  const target = Math.max(0, maxBytes - Buffer.byteLength(ellipsis, "utf8"));
  let end = result.length;
  while (end > 0 && Buffer.byteLength(result.slice(0, end), "utf8") > target) {
    end -= 1;
  }
  return result.slice(0, end) + ellipsis;
}

function collectWorkingAgents(model) {
  const claudeRows = Array.isArray(model?.claudeSessionRows) ? model.claudeSessionRows : [];
  const codexRows = Array.isArray(model?.codexSessionRows) ? model.codexSessionRows : [];
  const seenKeys = new Set();
  const working = [];

  for (const row of [...claudeRows, ...codexRows]) {
    if (row?.state !== "working") continue;
    const key = row.sessionKey || `${row.client}:${row.sessionId || row.project || working.length}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    working.push(row);
  }

  for (const agent of model?.agents ?? []) {
    if (agent?.state !== "working") continue;
    if (agent.client === "claude" && claudeRows.some((r) => r.state === "working")) continue;
    if (agent.client === "codex" && codexRows.some((r) => r.state === "working")) continue;
    const key = agent.sessionKey || agent.client;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    working.push(agent);
  }
  return working;
}

function collectQuotaWarnings(model) {
  const nowMs = Date.parse(model?.generatedAt ?? "") || Date.now();
  const allMeters = [
    ...(model?.quotas?.claude ?? []),
    ...(model?.quotas?.antigravity ?? []),
    ...(model?.quotas?.codex ?? []),
  ];
  const warnings = [];
  for (const m of allMeters) {
    const label = cleanPlain(m.label || m.client || "cota", 42);
    if (!Number.isFinite(m.usedPercent)) {
      warnings.push(`${label}: sem leitura`);
    } else if (m.usedPercent > 80) {
      warnings.push(`${label}: ${Math.round(m.usedPercent)}%`);
    } else if (m.observedAt) {
      const obsMs = Date.parse(m.observedAt);
      if (Number.isFinite(obsMs) && nowMs - obsMs > ONE_HOUR_MS) {
        warnings.push(`${label}: sem leitura (> 1h)`);
      }
    }
  }
  const ctx = model?.gastos?.context;
  if (ctx?.available && Number.isFinite(ctx.usedPercent) && ctx.usedPercent > 80) {
    warnings.push(`Contexto sessao: ${Math.round(ctx.usedPercent)}%`);
  }
  return warnings;
}

/**
 * Formats a concise, plain-text, color-free, emoji-free summary for agents (<= 1200 UTF-8 bytes).
 */
export function formatPanoramaSummary(model, options = {}) {
  const maxBytes = Number.isFinite(options.maxBytes) ? options.maxBytes : SUMMARY_MAX_BYTES;
  const sinceMs = typeof options.since === "string" && options.since ? Date.parse(options.since) : NaN;

  const renderWithCap = (titleCap, projectCap, cmdCap) => {
    const lines = [];
    const proj = cleanPlain(model?.project || "sem projeto", projectCap);
    const missionId = cleanPlain(model?.mission?.id || "sem-missao", projectCap);
    const missionState = model?.mission?.sealed ? "selada" : "aberta";
    const stage = cleanPlain(model?.mission?.activeStageId || "sem etapa", projectCap);
    lines.push(`PANORAMA | ${proj} | missao: ${missionId} (${missionState}) | etapa: ${stage}`);

    const pending = Array.isArray(model?.decisionsPending) ? model.decisionsPending : [];
    const failures = Array.isArray(model?.failures) ? model.failures : [];
    if (pending.length > 0) {
      const first = pending[0];
      const extra = pending.length > 1 ? ` (+${pending.length - 1})` : "";
      const cmd = first.command ? ` | cmd: ${cleanPlain(first.command, cmdCap)}` : "";
      lines.push(`Decisao sua (${pending.length}): ${cleanPlain(first.title, titleCap)}${extra}${cmd}`);
    } else {
      lines.push("Decisao sua: nenhuma");
    }
    if (failures.length > 0) {
      const extra = failures.length > 1 ? ` (+${failures.length - 1})` : "";
      lines.push(`Falha ativa (${failures.length}): ${cleanPlain(failures[0].title, titleCap)}${extra}`);
    }
    const inbox = Array.isArray(model?.inbox) ? model.inbox : [];
    if (inbox.length > 0) {
      const first = inbox[0];
      const extra = inbox.length > 1 ? ` (+${inbox.length - 1})` : "";
      const projTag = first.project ? ` [${cleanPlain(first.project, 20)}]` : "";
      lines.push(`Precisa de voce (${inbox.length}): ${cleanPlain(first.title, titleCap)}${projTag}${extra}`);
    }

    const working = collectWorkingAgents(model);
    if (working.length > 0) {
      lines.push("Trabalhando agora:");
      for (const ag of working) {
        const client = cleanPlain(ag.clientLabel || ag.client || "agente", 20);
        const where = cleanPlain(ag.project || ag.task || "-", projectCap);
        const age = cleanPlain(ag.timeLabel || ag.stateText || ag.clock || "agora", 24);
        lines.push(`- ${client}: ${where} (${age})`);
      }
    } else {
      lines.push("Trabalhando agora: nenhum");
    }

    const allChanges = Array.isArray(model?.changes) ? model.changes : [];
    const filteredChanges = Number.isFinite(sinceMs)
      ? allChanges.filter((c) => c?.at && Date.parse(c.at) > sinceMs)
      : allChanges;
    const workChanges = filteredChanges.filter((c) => c.kind !== "decision");
    const topChanges = (workChanges.length ? workChanges : filteredChanges).slice(0, 3);
    if (topChanges.length > 0) {
      lines.push("O que mudou (ultimos 3):");
      for (const ch of topChanges) {
        const scope = cleanPlain(ch.scope || "geral", 24);
        const title = cleanPlain(ch.title || ch.id, titleCap);
        const stateTag = ch.proofStatus === "pass"
          ? "provada"
          : ch.proofStatus === "fail"
            ? "falha"
            : cleanPlain(ch.state || ch.proofStatus || "aberta", 16);
        const time = cleanPlain(ch.timeLabel || "sem horario", 18);
        lines.push(`- [${scope}] ${title} (${stateTag}, ${time})`);
      }
    } else {
      lines.push("O que mudou: nada recente");
    }

    const quotaWarnings = collectQuotaWarnings(model);
    if (quotaWarnings.length > 0) {
      lines.push("Cotas (>80% ou sem leitura):");
      for (const w of quotaWarnings) {
        lines.push(`- ${cleanPlain(w, titleCap)}`);
      }
    }

    return lines.join("\n");
  };

  for (const [titleCap, projectCap, cmdCap] of [
    [72, 36, 72],
    [48, 28, 48],
    [32, 20, 32],
    [22, 14, 0],
  ]) {
    const candidate = renderWithCap(titleCap, projectCap, cmdCap);
    if (Buffer.byteLength(candidate, "utf8") <= maxBytes) return candidate;
  }

  return trimUtf8ToBytes(renderWithCap(20, 12, 0), maxBytes);
}

export function buildDataPayload(model) {
  const agentsGeneratedAt = model.agentsGeneratedAt ?? model.generatedAt ?? null;
  return {
    ...model,
    agentsGeneratedAt,
    ...renderLiveFragmentFields(model),
    ...(model.hasSignal ? { signalPalette: SIGNAL_PALETTE } : {}),
  };
}

export function buildAgentsPayload(agentsModel) {
  const agentsGeneratedAt = agentsModel.agentsGeneratedAt ?? agentsModel.generatedAt ?? null;
  return {
    ...agentsModel,
    agentsGeneratedAt,
    ...renderAgentsFragmentFields(agentsModel),
  };
}

function extractMissionContext(model) {
  if (!model || typeof model !== "object") return {};
  const agy = Array.isArray(model.agents)
    ? model.agents.find((a) => a?.client === "antigravity")
    : null;
  const pendingClients = [];
  for (const dec of model.decisionsPending ?? []) {
    if (dec?.kind === "rotate" && typeof dec.source === "string") {
      const m = dec.source.match(/\(([^)]+)\)/);
      if (m) pendingClients.push(m[1]);
    }
  }
  return {
    project: model.project && model.project !== "sem projeto" ? model.project : null,
    stageLabel: agy?.stage ?? model.mission?.activeStageId ?? null,
    latestProofText: agy?.lastProof ?? null,
    pendingClients,
  };
}

export function overlayLatestAgents(heavyModel, agentsSnap) {
  if (!heavyModel || !agentsSnap) return heavyModel;
  const heavyTs = Date.parse(heavyModel.agentsGeneratedAt ?? heavyModel.generatedAt ?? 0) || 0;
  const lightTs = Date.parse(agentsSnap.agentsGeneratedAt ?? agentsSnap.generatedAt ?? 0) || 0;
  if (lightTs < heavyTs) return heavyModel;

  const heavyAgy = Array.isArray(heavyModel.agents)
    ? heavyModel.agents.find((a) => a?.client === "antigravity")
    : null;

  const nextAgents = Array.isArray(agentsSnap.agents)
    ? agentsSnap.agents.map((a) =>
        a?.client === "antigravity"
          ? {
              ...a,
              ...(a.stage ?? heavyAgy?.stage ?? heavyModel.mission?.activeStageId
                ? { stage: a.stage ?? heavyAgy?.stage ?? heavyModel.mission?.activeStageId }
                : {}),
              ...(a.lastProof ?? heavyAgy?.lastProof
                ? { lastProof: a.lastProof ?? heavyAgy?.lastProof }
                : {}),
            }
          : a
      )
    : heavyModel.agents;

  return {
    ...heavyModel,
    agents: nextAgents,
    claudeSessionRows: agentsSnap.claudeSessionRows ?? heavyModel.claudeSessionRows,
    codexSessionRows: agentsSnap.codexSessionRows ?? heavyModel.codexSessionRows,
    sessionStates: agentsSnap.sessionStates ?? heavyModel.sessionStates,
    agentsGeneratedAt:
      agentsSnap.agentsGeneratedAt ?? agentsSnap.generatedAt ?? heavyModel.agentsGeneratedAt ?? heavyModel.generatedAt,
  };
}

export function createPanoramaServer(options = {}) {
  const {
    cwd = process.cwd(),
    port = DEFAULT_PORT,
    cacheMs = 0,
    agentsRefreshMs = DEFAULT_AGENTS_REFRESH_MS,
    agentsCacheMs = DEFAULT_AGENTS_MAX_AGE_MS,
    configPath = resolveConfigPath(),
  } = options;
  let currentConfig = applyRuntimeConfig(configPath);
  const runtimeOpts = () => {
    currentConfig = applyRuntimeConfig(configPath);
    return { cwd, timeZone: currentConfig.timeZone };
  };
  const hasCustomLoadModel = typeof options.loadModel === "function";
  const hasCustomLoadAgents = typeof options.loadAgents === "function";
  const loadModel = options.loadModel ?? ((opts) => readLiveModel(opts));

  // Montar o modelo completo leva segundos (chamadas ao PATHOS). Com cacheMs > 0,
  // entregamos a última leitura e renovamos em segundo plano sem bloquear a rota leve /agentes.json.
  let cached = null;
  let cachedAt = 0;
  let inflight = null;
  const refresh = () => {
    inflight ??= Promise.resolve(loadModel(runtimeOpts()))
      .then((model) => {
        cached = model;
        cachedAt = Date.now();
        return model;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  let agentsCached = null;
  let agentsCachedAt = 0;
  let agentsInflight = null;

  const refreshAgents = () => {
    agentsInflight ??= (async () => {
      if (hasCustomLoadAgents) {
        return options.loadAgents({ ...runtimeOpts(), missionContext: extractMissionContext(cached) });
      }
      if (hasCustomLoadModel) {
        const m = cached ?? (await getRawModel());
        const agentsGeneratedAt = m.agentsGeneratedAt ?? m.generatedAt ?? new Date().toISOString();
        return {
          schema: "pathos-agents-v1",
          generatedAt: agentsGeneratedAt,
          agentsGeneratedAt,
          clockLabel: m.clockLabel ?? "",
          project: m.project ?? "sem projeto",
          agents: m.agents ?? [],
          claudeSessionRows: m.claudeSessionRows ?? [],
          codexSessionRows: m.codexSessionRows ?? [],
          sessionStates: m.sessionStates ?? {},
          hasWorking: [...(m.agents ?? []), ...(m.claudeSessionRows ?? []), ...(m.codexSessionRows ?? [])].some(
            (a) => a?.state === "working"
          ),
        };
      }
      return readLiveAgents({ ...runtimeOpts(), missionContext: extractMissionContext(cached) });
    })()
      .then((snap) => {
        agentsCached = snap;
        agentsCachedAt = Date.now();
        return snap;
      })
      .finally(() => {
        agentsInflight = null;
      });
    return agentsInflight;
  };

  const getAgents = async () => {
    if (hasCustomLoadModel && !hasCustomLoadAgents) {
      return refreshAgents();
    }
    if (!agentsCached || agentsCacheMs <= 0 || Date.now() - agentsCachedAt > agentsCacheMs) {
      return refreshAgents();
    }
    return agentsCached;
  };

  const getRawModel = async () => {
    if (cacheMs <= 0) return loadModel(runtimeOpts());
    if (!cached) return refresh();
    if (Date.now() - cachedAt > cacheMs) refresh().catch(() => {});
    return cached;
  };

  const getModel = async () => {
    const model = await getRawModel();
    if (hasCustomLoadModel && !hasCustomLoadAgents) return filterModelByClients(model, currentConfig);
    if (!agentsCached) {
      await refreshAgents().catch(() => {});
    }
    return filterModelByClients(overlayLatestAgents(model, agentsCached), currentConfig);
  };

  const server = createServer(async (req, res) => {
    const activePort = server.address()?.port ?? port;
    const expectedHosts = new Set([`${DEFAULT_HOST}:${activePort}`, `localhost:${activePort}`]);
    const pathname = (req.url ?? "/").split("?")[0];
    const isConfigPost = req.method === "POST" && pathname === "/config.json";
    if ((req.method !== "GET" && !isConfigPost) || !expectedHosts.has(String(req.headers.host ?? ""))) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }

    if (pathname === "/config.json") {
      const sendJson = (status, payload) => {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
        res.end(JSON.stringify(payload, null, 2));
      };
      if (req.method === "GET") {
        currentConfig = applyRuntimeConfig(configPath);
        sendJson(200, publicConfig(currentConfig, { path: configPath, activePort }));
        return;
      }
      // Gravação: só JSON e só da própria origem (bloqueia formulário de outro site).
      const origin = req.headers.origin;
      const contentType = String(req.headers["content-type"] ?? "");
      if ((origin && !expectedHosts.has(origin.replace(/^https?:\/\//, ""))) || !contentType.includes("application/json")) {
        sendJson(403, { ok: false, errors: ["origem ou tipo de conteúdo recusado"] });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = validateConfigPatch(body);
        if (!result.ok) {
          sendJson(400, { ok: false, errors: result.errors });
          return;
        }
        saveConfigPatch(result.patch, configPath);
        currentConfig = applyRuntimeConfig(configPath);
        // Rótulos e filtros mudam com o ajuste: descarta as leituras em cache.
        cached = null;
        cachedAt = 0;
        agentsCached = null;
        agentsCachedAt = 0;
        sendJson(200, { ok: true, config: publicConfig(currentConfig, { path: configPath, activePort }) });
      } catch (error) {
        sendJson(error?.status ?? 500, { ok: false, errors: [error?.message ?? "erro desconhecido"] });
      }
      return;
    }

    if (!["/", "/data.json", "/agentes.json", "/trilho"].includes(pathname)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
      return;
    }

    try {
      if (pathname === "/agentes.json") {
        const agentsModel = await getAgents();
        const body = JSON.stringify(buildAgentsPayload(agentsModel), null, 2);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(body);
        return;
      }

      const model = await getModel();
      if (pathname === "/data.json") {
        const body = JSON.stringify(buildDataPayload(model), null, 2);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(body);
        return;
      }

      const pageOpts = { staticMode: false, config: publicConfig(currentConfig, { path: configPath, activePort }) };
      const html =
        pathname === "/trilho"
          ? renderTrilhoHtml(model, pageOpts)
          : renderPanelHtml(model, pageOpts);

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": CSP,
      });
      res.end(html);
    } catch (error) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`PATHOS indisponível: ${error?.message ?? "erro desconhecido"}`);
    }
  });

  if (agentsRefreshMs > 0 && !(hasCustomLoadModel && !hasCustomLoadAgents)) {
    const timer = setInterval(() => {
      refreshAgents().catch(() => {});
    }, agentsRefreshMs);
    timer.unref();
    server.on("close", () => clearInterval(timer));
  }

  return server;
}

/**
 * Reads the live model with the user settings applied (time zone, hidden clients).
 * One-shot CLI reads never start the Gastos refresh: its first answer is always
 * "loading", so waiting for the usage-report children only held the exit.
 */
async function readConfiguredModel(cwd) {
  const cfg = applyRuntimeConfig(resolveConfigPath());
  return filterModelByClients(await readLiveModel({ cwd, timeZone: cfg.timeZone, gastosRefresh: false }), cfg);
}

export function panoramaHelp() {
  console.log(`PATHOS panorama (read-only)

Usage:
  pathos panorama [--since <iso>] [--cwd <dir>]
  pathos panorama --json [--cwd <dir>]
  pathos panorama serve [--port 4317] [--cwd <dir>]
  pathos panorama --html --out <file.html> [--trilho] [--cwd <dir>]
`);
}

export async function runPanoramaCli(args = {}, subcommand = undefined, rootCwd = process.cwd()) {
  if (subcommand === "help" || args.help) {
    panoramaHelp();
    return;
  }

  const cwd = args.cwd && typeof args.cwd === "string" ? resolve(rootCwd, args.cwd) : rootCwd;

  if (subcommand === "serve" || args.serve === true) {
    const port = args.port === undefined || args.port === null
      ? Number(loadConfig(resolveConfigPath())?.port ?? DEFAULT_PORT)
      : Number(args.port);
    if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
      throw new Error("Specify a valid local port (1024-65535).");
    }
    const server = createPanoramaServer({ cwd, port, cacheMs: 4000, agentsRefreshMs: DEFAULT_AGENTS_REFRESH_MS });
    await new Promise((resolveListen, rejectListen) => {
      server.once("error", (err) => {
        rejectListen(new Error(`PATHOS PANORAMA unavailable on port ${port}: ${err.message}`));
      });
      server.listen(port, DEFAULT_HOST, () => {
        console.log(`PATHOS PANORAMA http://${DEFAULT_HOST}:${port}/`);
        resolveListen();
      });
    });
    return server;
  }

  if (subcommand !== undefined) {
    throw new Error(`Unknown panorama subcommand: ${subcommand}`);
  }

  if (args.html === true || args.once === true) {
    if (!args.out || typeof args.out !== "string") {
      throw new Error("Specify an output file with --out <file.html>.");
    }
    const model = await readConfiguredModel(cwd);
    const html = args.trilho
      ? renderTrilhoHtml(model, { staticMode: true })
      : renderPanelHtml(model, { staticMode: true });
    const target = resolve(rootCwd, args.out);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, html, "utf8");
    console.log(target);
    return;
  }

  const model = await readConfiguredModel(cwd);
  if (args.json === true) {
    console.log(JSON.stringify(model, null, 2));
    return;
  }

  console.log(formatPanoramaSummary(model, { since: args.since }));
}

const isEntrypoint = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  handleClosedPipes();
  const args = parseCliArgs(process.argv.slice(2));
  runPanoramaCli(args, args._[0], process.cwd()).catch((err) => {
    console.error(`PATHOS error: ${err?.message ?? err}`);
    process.exitCode = 1;
  });
}
