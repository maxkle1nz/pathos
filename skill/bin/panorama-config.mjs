/**
 * PATHOS PANORAMA — Ajustes do usuário.
 *
 * Fonte única: config.json na pasta "pathos-panorama" dentro de %APPDATA% (o mesmo arquivo que o app
 * desktop em Rust lê e grava). PANORAMA_CONFIG troca o caminho (testes, builds
 * de prova). Chaves desconhecidas e as do Rust (paused, repoPath, ...) são
 * preservadas ao gravar. Os padrões são os valores que o painel já usava.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, renameSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SUPPORTED_LOCALES } from "./panorama-i18n.mjs";

export const CLIENT_IDS = ["claude", "codex", "antigravity"];
export const THEMES = ["auto", "light", "dark"];

export const DEFAULT_CONFIG = Object.freeze({
  paused: false,
  soundsEnabled: true,
  language: "pt-BR",
  timeZone: "America/Sao_Paulo",
  theme: "auto",
  quotaAlertPercent: 80,
  port: 4317,
  clients: Object.freeze({
    claude: Object.freeze({ enabled: true, dir: "" }),
    codex: Object.freeze({ enabled: true, dir: "" }),
    antigravity: Object.freeze({ enabled: true, dir: "" }),
  }),
});

/** Variável de ambiente que cada cliente já respeitava; a pasta do ajuste vira esse valor. */
export const CLIENT_DIR_ENV = Object.freeze({
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  antigravity: "AGY_BRIDGE_HOME",
});

export function defaultClientDirs(homeDir = homedir()) {
  return {
    claude: join(homeDir, ".claude"),
    codex: join(homeDir, ".codex"),
    antigravity: join(homeDir, ".gemini", "antigravity"),
  };
}

export function resolveConfigPath(env = process.env) {
  if (typeof env.PANORAMA_CONFIG === "string" && env.PANORAMA_CONFIG.trim()) {
    return env.PANORAMA_CONFIG.trim();
  }
  // Sob `node --test`, nunca ler o config.json real do usuário: testes ficam nos padrões.
  if (env.NODE_TEST_CONTEXT) return join(tmpdir(), "pathos-panorama-test-none", "config.json");
  const base = env.APPDATA || join(homedir(), "AppData", "Roaming");
  return join(base, "pathos-panorama", "config.json");
}

function isValidTimeZone(tz) {
  if (typeof tz !== "string" || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function readRaw(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Mescla o arquivo com os padrões, ignorando valores inválidos campo a campo. */
export function normalizeConfig(raw = {}) {
  const out = { ...raw };
  const pick = (key, ok) => (ok(raw[key]) ? raw[key] : DEFAULT_CONFIG[key]);
  out.paused = pick("paused", (v) => typeof v === "boolean");
  out.soundsEnabled = pick("soundsEnabled", (v) => typeof v === "boolean");
  out.language = pick("language", (v) => SUPPORTED_LOCALES.includes(v));
  out.timeZone = pick("timeZone", isValidTimeZone);
  out.theme = pick("theme", (v) => THEMES.includes(v));
  out.quotaAlertPercent = pick("quotaAlertPercent", (v) => Number.isInteger(v) && v >= 1 && v <= 100);
  out.port = pick("port", (v) => Number.isInteger(v) && v >= 1024 && v <= 65535);
  const clients = {};
  const rawClients = raw.clients && typeof raw.clients === "object" ? raw.clients : {};
  for (const id of CLIENT_IDS) {
    const c = rawClients[id] && typeof rawClients[id] === "object" ? rawClients[id] : {};
    clients[id] = {
      enabled: typeof c.enabled === "boolean" ? c.enabled : true,
      dir: typeof c.dir === "string" ? c.dir : "",
    };
  }
  out.clients = clients;
  return out;
}

const cache = { path: null, mtimeMs: -1, value: null };

export function loadConfig(path = resolveConfigPath()) {
  let mtimeMs = 0;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    mtimeMs = 0;
  }
  if (cache.path === path && cache.mtimeMs === mtimeMs && cache.value) return cache.value;
  const value = normalizeConfig(existsSync(path) ? readRaw(path) : {});
  Object.assign(cache, { path, mtimeMs, value });
  return value;
}

/**
 * Valida um pedido de mudança. Só aceita as chaves da página de Configurações;
 * devolve { ok, errors, patch } com o patch já limpo.
 */
export function validateConfigPatch(input) {
  const errors = [];
  const patch = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, errors: ["corpo deve ser um objeto JSON"], patch };
  }
  const allowed = new Set(["soundsEnabled", "paused", "language", "timeZone", "theme", "quotaAlertPercent", "port", "clients"]);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) errors.push(`chave não permitida: ${key}`);
  }
  const v = input;
  if ("soundsEnabled" in v) {
    if (typeof v.soundsEnabled === "boolean") patch.soundsEnabled = v.soundsEnabled;
    else errors.push("soundsEnabled deve ser booleano");
  }
  if ("paused" in v) {
    if (typeof v.paused === "boolean") patch.paused = v.paused;
    else errors.push("paused deve ser booleano");
  }
  if ("language" in v) {
    if (SUPPORTED_LOCALES.includes(v.language)) patch.language = v.language;
    else errors.push(`language deve ser ${SUPPORTED_LOCALES.join(" ou ")}`);
  }
  if ("timeZone" in v) {
    if (isValidTimeZone(v.timeZone)) patch.timeZone = v.timeZone.trim();
    else errors.push("timeZone inválido");
  }
  if ("theme" in v) {
    if (THEMES.includes(v.theme)) patch.theme = v.theme;
    else errors.push(`theme deve ser ${THEMES.join(", ")}`);
  }
  if ("quotaAlertPercent" in v) {
    if (Number.isInteger(v.quotaAlertPercent) && v.quotaAlertPercent >= 1 && v.quotaAlertPercent <= 100) {
      patch.quotaAlertPercent = v.quotaAlertPercent;
    } else errors.push("quotaAlertPercent deve ser inteiro entre 1 e 100");
  }
  if ("port" in v) {
    if (Number.isInteger(v.port) && v.port >= 1024 && v.port <= 65535) patch.port = v.port;
    else errors.push("port deve ser inteiro entre 1024 e 65535");
  }
  if ("clients" in v) {
    if (!v.clients || typeof v.clients !== "object" || Array.isArray(v.clients)) {
      errors.push("clients deve ser um objeto");
    } else {
      patch.clients = {};
      for (const [id, c] of Object.entries(v.clients)) {
        if (!CLIENT_IDS.includes(id)) {
          errors.push(`cliente desconhecido: ${id}`);
          continue;
        }
        if (!c || typeof c !== "object") {
          errors.push(`clients.${id} deve ser um objeto`);
          continue;
        }
        const entry = {};
        if ("enabled" in c) {
          if (typeof c.enabled === "boolean") entry.enabled = c.enabled;
          else errors.push(`clients.${id}.enabled deve ser booleano`);
        }
        if ("dir" in c) {
          if (typeof c.dir !== "string" || c.dir.length > 400 || /[\0\r\n]/.test(c.dir)) {
            errors.push(`clients.${id}.dir inválido`);
          } else if (c.dir.trim() && !existsSync(c.dir.trim())) {
            errors.push(`clients.${id}.dir não existe: ${c.dir.trim()}`);
          } else entry.dir = c.dir.trim();
        }
        patch.clients[id] = entry;
      }
    }
  }
  return { ok: errors.length === 0, errors, patch };
}

/** Grava o patch sobre o arquivo cru (preserva paused, repoPath e chaves extras). */
export function saveConfigPatch(patch, path = resolveConfigPath()) {
  const raw = readRaw(path);
  const next = { ...raw, ...patch };
  if (patch.clients) {
    const prev = raw.clients && typeof raw.clients === "object" ? raw.clients : {};
    next.clients = { ...prev };
    for (const [id, c] of Object.entries(patch.clients)) {
      next.clients[id] = { ...(prev[id] ?? {}), ...c };
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
  cache.path = null;
  return loadConfig(path);
}

// Valor original de cada variável que nós sobrescrevemos, para restaurar quando a pasta for limpa.
const OVERRIDDEN = new Map();

/** Aplica as pastas dos clientes às variáveis que os leitores já usam; vazio volta ao original. */
export function applyClientDirsToEnv(config, env = process.env) {
  for (const id of CLIENT_IDS) {
    const name = CLIENT_DIR_ENV[id];
    const dir = config?.clients?.[id]?.dir;
    if (typeof dir === "string" && dir.trim()) {
      if (!OVERRIDDEN.has(name)) OVERRIDDEN.set(name, env[name]);
      env[name] = dir.trim();
    } else if (OVERRIDDEN.has(name)) {
      const original = OVERRIDDEN.get(name);
      OVERRIDDEN.delete(name);
      if (original === undefined) delete env[name];
      else env[name] = original;
    }
  }
}

/** Esconde do modelo os clientes desligados (agentes, linhas de sessão e medidores). */
export function filterModelByClients(model, config) {
  if (!model || typeof model !== "object") return model;
  const off = new Set(CLIENT_IDS.filter((id) => config?.clients?.[id]?.enabled === false));
  if (off.size === 0) return model;
  const keep = (row) => !off.has(row?.client);
  const out = { ...model };
  if (Array.isArray(model.agents)) out.agents = model.agents.filter(keep);
  if (off.has("claude") && Array.isArray(model.claudeSessionRows)) out.claudeSessionRows = [];
  if (off.has("codex") && Array.isArray(model.codexSessionRows)) out.codexSessionRows = [];
  if (Array.isArray(model.quotaAlerts)) out.quotaAlerts = model.quotaAlerts.filter(keep);
  out.hiddenClients = [...off];
  return out;
}

/** O que o front recebe: ajustes + o que ele precisa para desenhar a página. */
export function publicConfig(config, { path = resolveConfigPath(), activePort = null, homeDir = homedir() } = {}) {
  const { repoPath, ...rest } = config;
  return {
    ...rest,
    configPath: path,
    activePort,
    restartNeeded: Number.isInteger(activePort) && activePort !== config.port,
    defaultClientDirs: defaultClientDirs(homeDir),
    supportedLanguages: [...SUPPORTED_LOCALES],
    themes: [...THEMES],
  };
}

// Limiar de alerta de cota usado pelo modelo (estado do módulo, como o locale).
let quotaAlertPercent = DEFAULT_CONFIG.quotaAlertPercent;
export function setQuotaAlertPercent(value) {
  quotaAlertPercent = Number.isInteger(value) && value >= 1 && value <= 100 ? value : DEFAULT_CONFIG.quotaAlertPercent;
  return quotaAlertPercent;
}
export function getQuotaAlertPercent() {
  return quotaAlertPercent;
}
