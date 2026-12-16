import { directReason } from "./n1nd-reasons.mjs";
import { isReadRefusal } from "./n1nd-brief.mjs";
import { writePromptIndex, readPromptIndex, readArgReason } from "./n1nd-read-args.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  readdirSync,
  readFileSync,
  readSync,
  fstatSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { codexUsage } from "./usage-codex.mjs";
import { codexEntries } from "./usage-native.mjs";
import { readTailLines } from "./panorama-tail.mjs";
import { claudeQuotaFromRateLimitEvent, readClaudeAccountQuota, resetSeconds, saveClaudeAccountQuota } from "./usage-quota.mjs";
import {
  archiveMission, assertLocalDeliveryEligible, recordLocalDelivery, startMission, assertSlug, createMissionHandoff, isMissionActive, isPidAlive, missionDataHome, prepareMeasuredMission,
  recordMissionProfile, recordMissionRun, registerMeasuredMission,
} from "./mission.mjs";
import { createMissionStream } from "./mission-measurement.mjs";
import { GUARD_PROMPT_BLOCK } from "./guard.mjs";
import { extractAgentCommands, guardWarnings, reportGuardWarnings } from "./guard-report.mjs";
import {
  childExpectsWrites,
  createWatch,
  expectsJsonStream,
  formatWatchSignal,
  permissionHint,
  WATCH_BLIND_LINES,
  WATCH_DEFAULT_SILENCE_SEC,
  WATCH_INITIAL_READ_LIMIT,
  WATCH_LOOP_REPEAT,
  WATCH_NO_WRITE_LIMIT,
  WATCH_WARN_INTERVAL,
} from "./pool-watch.mjs";
import { readCredential } from "./credentials.mjs";

export const POOL_SCHEMA = "pathos-pool-v1";
export const POOL_ACCOUNTS_SCHEMA = "pathos-pool-accounts-v1";
export const TOOLS = ["codex", "claude"];
export const CONTINUATION_TEXT = "A conta anterior esgotou a cota. Continue exatamente de onde parou.";
export const EXHAUSTED_DURATION_SECONDS = 3600;
export const SILENCE_CONTINUATION_TEXT = "A execução ficou parada; continue de onde parou.";
export const MAX_SILENCE_RESUMES = 2;
// 77 = EX_NOPERM (sysexits): o agente ficou sem permissão; 124 = timeout, como no coreutils.
export const POOL_EXIT_PERMISSION = 77;
export const POOL_EXIT_SILENCE = 124;
export const DOCTOR_LIVE_HINT = "rode pathos pool doctor --live";
export const DEFAULT_LOCK_STALE_MS = 10_000;
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

export const EXHAUSTED_RE =
  /usage limit|model is not supported|usage_limit|hit your limit|limit reached|rate_limit_exceeded|quota exceeded|insufficient_quota|out of (?:extra )?usage/i;

const CREDENTIAL_FILE = { codex: "auth.json", claude: ".credentials.json" };
const ENV_VAR = { codex: "CODEX_HOME", claude: "CLAUDE_CONFIG_DIR" };
const LINK_DIRS = ["skills", "plugins"];
const ACCOUNT_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SESSION_ID_HINT_RE = /(?:session[_\s-]?id|thread[_\s-]?id)["'\s:=]+([a-zA-Z0-9._-]{6,120})/gi;

const CODEX_RESUME_VALUE_FLAGS = new Set([
  "-c", "--config", "--enable", "--disable", "-i", "--image",
  "--remote", "--remote-auth-token-env", "-m", "--model",
  "--thread-source", "--cyber-access-program", "--output-schema",
  "-o", "--output-last-message",
]);

const CODEX_RESUME_BOOLEAN_FLAGS = new Set([
  "--dangerously-bypass-approvals-and-sandbox",
  "--dangerously-bypass-hook-trust",
  "--worktree",
  "--skip-git-repo-check",
  "--trust",
  "--ephemeral",
  "--ignore-user-config",
  "--ignore-rules",
  "--json",
]);

const CODEX_EXEC_ONLY_VALUE_FLAGS = new Set([
  "-s", "--sandbox", "-C", "--cd", "-p", "--profile",
  "--local-provider", "--add-dir", "--color",
]);

const CODEX_EXEC_ONLY_BOOLEAN_FLAGS = new Set([
  "--full-auto", "--approve-for-me", "--oss", "--strict-config",
]);

const CLAUDE_VALUE_FLAGS = new Set([
  "--setting-sources",
  "--effort",
  "--model", "--output-format", "--input-format", "--system-prompt",
  "--append-system-prompt", "--permission-mode", "--permission-prompt-tool",
  "--autocompact", "--max-turns", "--max-budget-usd", "--json-schema", "--fallback-model",
  "--agents", "--mcp-config", "--plugin-dir", "--plugin-url",
  "--session-id", "--add-dir", "--allowedTools", "--allowed-tools",
  "--disallowedTools", "--disallowed-tools", "--tools",
]);

export const PROFILES = ["completo", "enxuto"];
export const PROFILE_DEFAULT_NOTICE = "[pool] perfil enxuto (padrao): o agente roda sem MCP, sem skills e com 6 ferramentas (Bash, Read, Edit, Write, Grep, Glob), saida em stream-json. Se a missao precisar de navegador, MCP, skill ou busca web, relance com --profile completo.\n";
const PROFILE_ALIASES = { completo: "completo", full: "completo", enxuto: "enxuto", lean: "enxuto" };
export const LEAN_CLAUDE_TOOLS = "Bash,Read,Edit,Write,Grep,Glob";
const AGENT_RULES_FILE = { claude: "CLAUDE.md", codex: "AGENTS.md" };

// The agent rules live in skill/references so docs and `pool rules init` share one text.
export const AGENT_RULES_TEMPLATE = readFileSync(new URL("../references/agent-rules.md", import.meta.url), "utf8");

export const POOL_HELP = `PATHOS pool (contas Codex e Claude que se revezam)

Usage:
  pathos pool status [--json]
  pathos pool add codex|claude <nome> [--home <dir>] [--manual] [--reserve|--no-reserve] [--agent-only|--no-agent-only] [--models a,b] [--teto N] [--paid] [--key <nome>] [--json]
  pathos pool import <contas.json> [--json]
  pathos pool setup codex|claude <nome> [--json]
  pathos pool login codex|claude <nome>
  pathos pool env codex|claude [--account <nome>] [--json]
  pathos pool run codex|claude [--account <nome>] [--allow-paid] [--allow-windows-uac] [--mission <id> | --no-mission] [--profile enxuto|completo] [--no-watch] [--watch-silence <s>] [--leitura] [--report <arquivo>] -- <args...>
  pathos pool rules [path|show|init [--force]]
  pathos pool watch set --project <slug> --silence <s>
  pathos pool watch show
  pathos pool doctor [--live] [--include-paid] [--json]

Notas:
  - Config padrão: <PATHOS_MEMORY_HOME>/pool/accounts.json (sobrescreva com PATHOS_POOL_CONFIG).
  - POOL_CONTA=<nome> funciona como sinônimo de --account <nome>.
  - Para agentes headless (codex exec, claude -p). Sessões interativas trocam via pathos mission handoff.
`;

const SUBCOMMAND_HELP = {
  status: `Usage:
  pathos pool status [--json]

Mostra conta, login (sem ler credenciais), plano, cota e bloqueio por esgotamento.
Lê a cota do Codex em CODEX_HOME/sessions e a do Claude no cache do statusline por CLAUDE_CONFIG_DIR.`,

  add: `Usage:
  pathos pool add codex|claude <nome> [--home <dir>] [--manual] [--reserve|--no-reserve] [--agent-only|--no-agent-only] [--models a,b] [--teto N] [--paid] [--key <nome>] [--json]

Cadastra ou atualiza uma conta no pool. Use --reserve para deixar a conta como opção automática antes das contas pagas.
Use --agent-only numa conta só de agentes: ela recebe as regras de agente (pathos pool rules) como CLAUDE.md ou AGENTS.md
em vez da cópia das instruções globais da conta principal.`,

  import: `Usage:
  pathos pool import <contas.json> [--json]

Migra o arquivo contas.json do pool.py para o catálogo do PATHOS.`,

  setup: `Usage:
  pathos pool setup codex|claude <nome> [--json]

Cria o diretório da conta, espelha configs da conta principal (sem credenciais) e cria junções para skills/ e plugins/.`,

  login: `Usage:
  pathos pool login codex|claude <nome>

Executa o login do próprio CLI com o ambiente isolado da conta.`,

  env: `Usage:
  pathos pool env codex|claude [--account <nome>] [--json]

Mostra a variável de ambiente da conta escolhida.`,

  run: `Usage:
  pathos pool run codex|claude [--account <nome>] [--allow-paid] [--allow-windows-uac] [--mission <id> | --no-mission] [--profile enxuto|completo] [--no-watch] [--watch-silence <s>] [--leitura] [--report <arquivo>] -- <args...>

@assemble:<arquivo.jobs.json> autoriza criar novos arquivos locais e envia apenas exceções ao modelo.
Com um único pedido @jobs:<arquivo.jobs.json>, PATHOS busca operações aceitas antes de chamar o modelo.
Para @jobs, @brief e @assemble use exec -m <modelo> ou -p --model <modelo> sem --mission e --report. Em --leitura use -s read-only no Codex ou --permission-mode plan no Claude. Lotes locais aceitam saída direta. Para lotes mistos use --report novo ou --mission aberta. Consulte pathos n1nd --help.
Executa o CLI na conta com mais folga e troca automaticamente se a cota esgotar, retomando a mesma sessão quando possível.
Por padrão, registra uma missão e arquiva o uso na saída. --mission <id> vincula uma missão existente para fechamento manual. --no-mission dispensa o registro.

--profile enxuto (ou lean) no Claude acrescenta, sem repetir o que você já passou:
  --strict-mcp-config --mcp-config <json vazio>, --disable-slash-commands, --tools ${LEAN_CLAUDE_TOOLS}
  e --output-format stream-json --verbose quando você não escolheu formato. A saída fica em JSON (uma linha por evento)
  e a cota da conta é gravada pelo rate_limit_event.
No Codex, enxuto não muda flags: o ganho vem da conta --agent-only, que troca o AGENTS.md global pelas regras de agente.
O padrão vem de defaultProfile no config do pool, ou completo. A retomada mantém o perfil; com --mission o perfil fica gravado na missão.

Vigia (ligado por padrão; --no-watch desliga). Lê o stream do filho sem chamar modelo e escreve avisos [vigia] no stderr
(com --mission, também no pathos inbox, sem repetir):
  permissao    erro de permissão/sandbox numa ferramenta; avisa na 1a vez e para na 3a seguida (saída ${POOL_EXIT_PERMISSION},
               com o comando certo: -s workspace-write no Codex, --permission-mode acceptEdits no Claude)
  sem-escrita  ${WATCH_NO_WRITE_LIMIT} chamadas seguidas sem Edit, Write, MultiEdit ou apply_patch,
               contadas depois da primeira escrita ou das primeiras ${WATCH_INITIAL_READ_LIMIT} chamadas (aviso)
               Missão de leitura não recebe este aviso: --leitura (ou --read-only) antes do --, Codex com
               -s read-only ou sem -s/--sandbox (o padrão do codex exec é só leitura), Claude com --permission-mode plan.
               No Codex, --full-auto, -c sandbox_mode=... e --profile contam como escrita.
  loop         a mesma chamada com o mesmo input ${WATCH_LOOP_REPEAT} vezes (aviso)
               sem-escrita e loop avisam uma vez por tipo a cada ${WATCH_WARN_INTERVAL} chamadas
  silencio     nenhuma linha pelo limite configurado; encerra o filho e retoma a sessão
               ("${SILENCE_CONTINUATION_TEXT}"), até ${MAX_SILENCE_RESUMES} vezes; depois sai com ${POOL_EXIT_SILENCE}
  formato-desconhecido  ${WATCH_BLIND_LINES} linhas do stream JSON sem nenhum evento conhecido: o vigia está cego (aviso, uma vez)
Com --mission, o pool grava na missão a conta que rodou e o ID da sessão; o mission done lê os tokens na pasta dessa conta.
Limite de silêncio: --watch-silence > configuração do projeto PATHOS da missão ou da pasta atual > ${WATCH_DEFAULT_SILENCE_SEC} s.
Se o doctor gravou a versão do CLI e ela mudou, o run avisa no stderr: ${DOCTOR_LIVE_HINT}.
Relatório: em leitura, o pool grava a resposta final em --report (ou no relatório da missão).
Com escrita, se o filho sair com 0 e o relatório não existir ou não mudar, o pool pede uma retomada curta.
Codex fora de Git recebe --skip-git-repo-check. Em Git, o pool mostra o status e avisa sobre identidade e commit.`,

  doctor: `Usage:
  pathos pool doctor [--live] [--include-paid] [--json]

Confere o pool, uma linha por item (ok ou falha com o motivo):
  config do pool, login de cada conta (só se o arquivo existe, sem ler), regras de agente e versão dos CLIs
  (claude --version, codex --version). A versão vista fica gravada; se mudar, o próximo pool run avisa.
--live roda a menor tarefa em cada conta Claude e Codex logada e não esgotada, e confere se o stream ainda traz
  o que o PATHOS lê (Claude: rate_limit_event e result com usage; Codex: turn.completed com usage) e se a cota foi gravada.
  Contas manual ficam sempre de fora; contas paid só entram com --include-paid.
Toda falha vai para o pathos inbox (kind review, sem repetir). Sai com 1 se houver falha.`,

  watch: `Usage:
  pathos pool watch set --project <slug> --silence <s>
  pathos pool watch show

Grava ou mostra o limite de silêncio em segundos por projeto em accounts.json.`,

  rules: `Usage:
  pathos pool rules [path|show|init [--force]]

Regras das contas --agent-only, em <PATHOS_MEMORY_HOME>/pool/agent-rules.md (fora do repositório).
  path   mostra o caminho do arquivo
  show   imprime o conteúdo
  init   cria um modelo genérico (use --force para sobrescrever)`,
};

export function poolHelp(subcommand) {
  if (subcommand && Object.hasOwn(SUBCOMMAND_HELP, subcommand)) {
    return SUBCOMMAND_HELP[subcommand];
  }
  return POOL_HELP;
}

export function poolDataHome(env = process.env) {
  return resolve(env.PATHOS_MEMORY_HOME || join(env.LOCALAPPDATA || homedir(), ".pathos", "memory"));
}

export function resolveConfigPath(env = process.env) {
  if (env.PATHOS_POOL_CONFIG && String(env.PATHOS_POOL_CONFIG).trim()) {
    return resolve(String(env.PATHOS_POOL_CONFIG).trim());
  }
  return join(poolDataHome(env), "pool", "accounts.json");
}

export function resolveStatePath(env = process.env) {
  if (env.PATHOS_POOL_STATE && String(env.PATHOS_POOL_STATE).trim()) {
    return resolve(String(env.PATHOS_POOL_STATE).trim());
  }
  return join(dirname(resolveConfigPath(env)), "state.json");
}

export const WINDOWS_UAC_FLAG = "--allow-windows-uac";

// Decision codex-windows-pool (2026-12-10): on Windows the Codex sandbox either asks for UAC (elevated)
// or fails every command (unelevated, error 5), so the pool does not dispatch Codex there unless asked.
export function codexBlockedByPlatform(tool, { platform = process.platform, allowWindowsUac = false } = {}) {
  return tool === "codex" && platform === "win32" && !allowWindowsUac;
}

export function windowsCodexRefusal() {
  return `pool: o pool nao despacha Codex no Windows por padrao. O sandbox do Codex no Windows ou abre a janela de UAC (modo elevated) ou falha todo comando com erro 5 (modo unelevated), e o pedido de UAC aparece na tela do dono. Use "pathos pool run claude -- -p <prompt> --model <modelo>". Se voce aceita a janela de UAC, relance com ${WINDOWS_UAC_FLAG}.`;
}

// Reads only [windows] sandbox from <home>/config.toml. Never writes.
export function readWindowsSandbox(home) {
  if (!home) return null;
  let text;
  try {
    text = readFileSync(join(home, "config.toml"), "utf8");
  } catch {
    return null;
  }
  let inWindows = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const table = /^\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$/.exec(line);
    if (table) { inWindows = table[1] === "windows"; continue; }
    if (!inWindows) continue;
    const m = /^sandbox\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (m) return m[1] ?? m[2];
  }
  return null;
}

function assertTool(tool) {
  if (!TOOLS.includes(tool)) {
    throw new Error(`Ferramenta inválida "${tool ?? ""}". Use codex ou claude.`);
  }
  return tool;
}

function assertAccountName(name) {
  if (typeof name !== "string" || !ACCOUNT_NAME_RE.test(name)) {
    throw new Error(`Nome de conta inválido "${name ?? ""}". Use letras minúsculas, dígitos, '.', '_' ou '-'.`);
  }
  return name;
}

function writeJsonAtomic(targetPath, data) {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmp = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tmp, targetPath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function normalizeAccount(raw, tool, env = process.env) {
  if (!raw || typeof raw !== "object") throw new Error("Entrada de conta inválida.");
  const name = assertAccountName(raw.name);
  const homeDir = raw.home
    ? resolve(String(raw.home))
    : defaultAccountHome(tool, name, env);
  const entry = { name, home: homeDir };
  if (raw.manual) entry.manual = true;
  if (raw.paid) entry.paid = true;
  if (raw.reserve === true) entry.reserve = true;
  if (raw.agentOnly === true) entry.agentOnly = true;
  if (Array.isArray(raw.models) && raw.models.length > 0) {
    entry.models = raw.models.map((m) => String(m).trim()).filter(Boolean);
  }
  // --teto 0 (or none/off) removes the ceiling; it never means "block at 0%".
  const clearsTeto = typeof raw.teto === "string" && ["none", "off", "sem"].includes(raw.teto.trim().toLowerCase());
  if (raw.teto !== undefined && raw.teto !== null && raw.teto !== "" && !clearsTeto) {
    const teto = Number(raw.teto);
    if (!Number.isFinite(teto) || teto < 0 || teto > 100) {
      throw new Error(`Teto inválido para ${tool}/${name}: ${raw.teto}`);
    }
    if (teto > 0) entry.teto = teto;
  }
  if (typeof raw.key === "string" && raw.key.trim()) {
    entry.key = raw.key.trim();
  }
  return entry;
}

export function normalizeProfile(value) {
  const key = String(value ?? "").trim().toLowerCase();
  if (!Object.hasOwn(PROFILE_ALIASES, key)) {
    throw new Error(`Perfil inválido "${value ?? ""}". Use enxuto (lean) ou completo (full).`);
  }
  return PROFILE_ALIASES[key];
}

export function agentRulesPath(env = process.env) {
  return join(poolDataHome(env), "pool", "agent-rules.md");
}

export function initAgentRules({ env = process.env, force = false } = {}) {
  const path = agentRulesPath(env);
  if (existsSync(path) && !force) {
    return { path, created: false };
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, AGENT_RULES_TEMPLATE, { encoding: "utf8", mode: 0o600 });
  return { path, created: true };
}

function emptyMcpConfigPath() {
  const path = join(tmpdir(), "pathos-pool-empty-mcp.json");
  if (!existsSync(path)) writeFileSync(path, '{"mcpServers":{}}\n', "utf8");
  return path;
}

function hasCliFlag(args, ...names) {
  for (const arg of args) {
    if (arg === "--") return false;
    if (names.some((name) => arg === name || arg.startsWith(`${name}=`))) return true;
  }
  return false;
}

// Lean profile: trims the Claude startup context; Codex keeps its flags because its MCPs already load on demand.
export function applyProfileArgs(tool, args, profile) {
  if (profile !== "enxuto" || tool !== "claude") return [...args];
  const extra = [];
  if (!hasCliFlag(args, "--strict-mcp-config")) extra.push("--strict-mcp-config");
  if (!hasCliFlag(args, "--mcp-config")) extra.push("--mcp-config", emptyMcpConfigPath());
  if (!hasCliFlag(args, "--disable-slash-commands")) extra.push("--disable-slash-commands");
  if (!hasCliFlag(args, "--tools")) extra.push("--tools", LEAN_CLAUDE_TOOLS);
  if (!hasCliFlag(args, "--output-format")) {
    extra.push("--output-format", "stream-json");
    if (!hasCliFlag(args, "--verbose")) extra.push("--verbose");
  }
  // Injected first and ending on a boolean flag, so the variadic --tools/--mcp-config never swallow the prompt.
  if (extra.length && !extra.at(-1).startsWith("--")) {
    const boolIdx = extra.findIndex((flag) => flag === "--strict-mcp-config" || flag === "--disable-slash-commands" || flag === "--verbose");
    if (boolIdx >= 0) extra.push(...extra.splice(boolIdx, 1));
  }
  return [...extra, ...args];
}

export function defaultAccountHome(tool, name, env = process.env) {
  const userHome = env.USERPROFILE || env.HOME || homedir();
  return name === "a" ? join(userHome, `.${tool}`) : join(userHome, `.${tool}-${name}`);
}

export function loadPoolConfig(env = process.env) {
  const configPath = resolveConfigPath(env);
  if (!existsSync(configPath)) {
    return { schema: POOL_ACCOUNTS_SCHEMA, codex: [], claude: [] };
  }
  const parsed = readJsonSafe(configPath);
  if (!parsed || typeof parsed !== "object") {
    throw new Error(`Arquivo de configuração do pool ilegível: ${configPath}`);
  }
  const defaultProfile = parsed.defaultProfile === undefined ? undefined : normalizeProfile(parsed.defaultProfile);
  return {
    schema: parsed.schema || POOL_ACCOUNTS_SCHEMA,
    ...(defaultProfile ? { defaultProfile } : {}),
    ...(parsed.watch ? { watch: parsed.watch } : {}),
    codex: Array.isArray(parsed.codex) ? parsed.codex.map((a) => normalizeAccount(a, "codex", env)) : [],
    claude: Array.isArray(parsed.claude) ? parsed.claude.map((a) => normalizeAccount(a, "claude", env)) : [],
  };
}

export function savePoolConfig(config, env = process.env) {
  const configPath = resolveConfigPath(env);
  const payload = {
    schema: POOL_ACCOUNTS_SCHEMA,
    ...(config.defaultProfile ? { defaultProfile: normalizeProfile(config.defaultProfile) } : {}),
    ...(config.watch ? { watch: config.watch } : {}),
    codex: Array.isArray(config.codex) ? config.codex : [],
    claude: Array.isArray(config.claude) ? config.claude : [],
  };
  writeJsonAtomic(configPath, payload);
  return configPath;
}

export function loadPoolState(env = process.env) {
  const statePath = resolveStatePath(env);
  const parsed = readJsonSafe(statePath);
  if (!parsed || typeof parsed !== "object") return { codex: {}, claude: {} };
  return {
    codex: parsed.codex && typeof parsed.codex === "object" ? parsed.codex : {},
    claude: parsed.claude && typeof parsed.claude === "object" ? parsed.claude : {},
  };
}

function sleepSyncOrAsync(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function withStateLock(statePath, fn, {
  staleMs = DEFAULT_LOCK_STALE_MS,
  timeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
} = {}) {
  const lockPath = `${statePath}.lock`;
  mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;

  while (true) {
    try {
      const payload = JSON.stringify({ pid: process.pid, createdAt: Date.now(), token });
      writeFileSync(lockPath, payload, { flag: "wx", encoding: "utf8", mode: 0o600 });
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      let shouldBreak = false;
      const info = readJsonSafe(lockPath);
      const now = Date.now();
      if (info && Number.isFinite(info.createdAt)) {
        const age = now - info.createdAt;
        if (age > staleMs) {
          shouldBreak = true;
        } else if (age > 500 && Number.isInteger(info.pid) && !isPidAlive(info.pid)) {
          shouldBreak = true;
        }
      } else {
        const st = statSync(lockPath, { throwIfNoEntry: false });
        if (!st || now - st.mtimeMs > staleMs) {
          shouldBreak = true;
        }
      }

      if (shouldBreak) {
        rmSync(lockPath, { force: true });
        continue;
      }
      if (now >= deadline) {
        throw new Error(`Timeout aguardando lock de estado do pool: ${lockPath}`);
      }
      await sleepSyncOrAsync(15 + Math.floor(Math.random() * 25));
    }
  }

  try {
    return await fn();
  } finally {
    const current = readJsonSafe(lockPath);
    if (!current || current.token === token) {
      rmSync(lockPath, { force: true });
    }
  }
}

// Login fingerprint: mtime of the credential file. Stat only; never opens the credential.
export function accountLoginStamp(tool, acc, env = process.env) {
  if (!acc?.home) return null;
  const candidates = [join(acc.home, CREDENTIAL_FILE[tool])];
  if (acc.key && process.platform === "win32" && env.LOCALAPPDATA) {
    candidates.push(join(env.LOCALAPPDATA, ".pathos", "credentials", `${acc.key}.dpapi`));
  }
  for (const path of candidates) {
    const st = statSync(path, { throwIfNoEntry: false });
    if (st) return String(Math.floor(st.mtimeMs));
  }
  return null;
}

// A block is a number (legacy) or { until, login }. A block stamped with a login that
// no longer matches the current one belongs to a previous account: it does not apply.
export function activeBlockUntil(entry, tool, acc, env = process.env) {
  if (entry && typeof entry === "object") {
    if (entry.login && accountLoginStamp(tool, acc, env) !== entry.login) return null;
    return Number.isFinite(entry.until) ? entry.until : null;
  }
  return Number.isFinite(entry) ? entry : null;
}

export async function markAccountExhausted(tool, name, untilSec, options = {}) {
  const env = options.env ?? process.env;
  const statePath = resolveStatePath(env);
  return withStateLock(statePath, () => {
    const current = readJsonSafe(statePath) || {};
    const next = {
      codex: current.codex && typeof current.codex === "object" ? { ...current.codex } : {},
      claude: current.claude && typeof current.claude === "object" ? { ...current.claude } : {},
    };
    const refusal = next[tool][name]?.providerRefusal;
    next[tool][name] = options.login || refusal
      ? { until: untilSec, ...(options.login && { login: options.login }), ...(refusal && { providerRefusal: refusal }) }
      : untilSec;
    writeJsonAtomic(statePath, next);
    return next;
  }, options);
}

// Recognize provider diagnostics from a failed process, never general conversation text.
export function providerRefusal(stderrText, stdoutText = "") {
  for (const line of String(stderrText ?? "").split(/\r?\n/)) {
    const text = line.trim();
    if (/^Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at [^\r\n]+$/i.test(text)) return "assinatura indisponível no provedor";
    if (/^(?:error:\s*)?(?:authentication_error|invalid_api_key|invalid authentication credentials|authentication failed|unauthorized)(?:[.:]|$)/i.test(text)) return "autenticação recusada pelo provedor";
    if (/^(?:error:\s*)?(?:subscription (?:is )?(?:inactive|expired|unavailable)|no active subscription|your subscription (?:is )?(?:inactive|expired))(?:[.:]|$)/i.test(text)) return "assinatura indisponível no provedor";
  }
  // Claude emits this CLI diagnostic as plain stdout in -p mode. Require a single
  // unquoted line, never JSON events or an agent's multi-line response.
  const output = String(stdoutText ?? "").trim();
  if (/^Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at [^\r\n]+$/i.test(output)) return "assinatura indisponível no provedor";
  return null;
}

export function accountRefusal(entry) {
  return typeof entry?.providerRefusal?.reason === "string" ? entry.providerRefusal.reason : null;
}

export async function setAccountRefusal(tool, name, reason, { env = process.env, nowMs = Date.now(), startedAtMs = Infinity } = {}) {
  const statePath = resolveStatePath(env);
  return withStateLock(statePath, () => {
    const state = loadPoolState(env);
    const previous = state[tool][name];
    if (!reason && !previous?.providerRefusal) return;
    const entry = previous && typeof previous === "object" ? { ...previous } : Number.isFinite(previous) ? { until: previous } : {};
    if (reason) entry.providerRefusal = { reason, observedAt: new Date(nowMs).toISOString() };
    else if (!entry.providerRefusal?.observedAt || Date.parse(entry.providerRefusal.observedAt) <= startedAtMs) delete entry.providerRefusal;
    state[tool][name] = entry;
    writeJsonAtomic(statePath, state);
  });
}

export function refusalRecovery(tool, name, reason) {
  return `${reason}. Confira o login e a assinatura. Para confirmar, use pathos pool doctor --live ou pathos pool run ${tool} --account ${name}`;
}

// Checks credential existence ONLY; never opens or reads credential contents.
export function isAccountLoggedIn(tool, acc, env = process.env) {
  if (!acc?.home) return false;
  if (existsSync(join(acc.home, CREDENTIAL_FILE[tool]))) return true;
  if (acc.key && process.platform === "win32" && env.LOCALAPPDATA) {
    const dpapi = join(env.LOCALAPPDATA, ".pathos", "credentials", `${acc.key}.dpapi`);
    if (existsSync(dpapi)) return true;
  }
  return false;
}

function collectMatchingFiles(root, predicate, out = [], depth = 0, maxDepth = 6) {
  if (depth > maxDepth || !existsSync(root)) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isFile() && predicate(entry.name, full)) {
      out.push(full);
    } else if (entry.isDirectory()) {
      collectMatchingFiles(full, predicate, out, depth + 1, maxDepth);
    }
  }
  return out;
}

export function listCodexRollouts(codexHome) {
  const sessionsRoot = join(codexHome, "sessions");
  const files = collectMatchingFiles(
    sessionsRoot,
    (name) => /^rollout-.*\.jsonl(?:\.zst)?$/.test(name),
    [],
    0,
    6,
  );
  return files
    .map((path) => ({ path, mtimeMs: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function normalizeAccountQuota(rawRates, nowMs, { ignoreExpired = false } = {}) {
  if (!rawRates || typeof rawRates !== "object") return null;
  const nowSec = nowMs / 1000;
  const out = {};
  for (const key of ["primary", "secondary"]) {
    const entry = rawRates[key] ?? rawRates[key === "primary" ? "five_hour" : "seven_day"];
    if (!entry) continue;
    const rawUsed = typeof entry.usedPercent === "number" ? entry.usedPercent : entry.used_percent;
    const windowMinutes = typeof entry.windowMinutes === "number" ? entry.windowMinutes : entry.window_minutes;
    const resetsAt = resetSeconds(entry.resetsAt ?? entry.resets_at);
    if (typeof rawUsed !== "number" || !Number.isFinite(rawUsed)) continue;
    const expired = resetsAt !== undefined && resetsAt <= nowSec;
    if (ignoreExpired && expired) continue;
    out[key] = {
      usedPercent: expired ? 0 : rawUsed,
      ...(Number.isFinite(windowMinutes) ? { windowMinutes } : {}),
      ...(resetsAt !== undefined && !expired ? { resetsAt } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

export function readCodexAccountQuota(codexHome, nowMs = Date.now(), options) {
  const rollouts = listCodexRollouts(codexHome)
    .filter(({ path }) => !options?.tailBytes || !path.endsWith(".zst")).slice(0, 5);
  for (const { path } of rollouts) {
    try {
      let entries;
      if (options?.tailBytes) {
        const fd = openSync(path, "r");
        try {
          entries = readTailLines(fd, fstatSync(fd).size, options.tailBytes).map((line) => {
            if (!line.includes('"rate_limits"')) return null;
            try { return JSON.parse(line); } catch { return null; }
          });
        } finally {
          closeSync(fd);
        }
      } else {
        entries = [...codexEntries(path)];
      }
      if (!entries.length) continue;
      let lastRateLimits = null;
      let lastPlan = null;
      for (const ev of entries) {
        if (ev?.type === "event_msg" && ev.payload?.type === "token_count" && ev.payload.rate_limits) {
          const rl = ev.payload.rate_limits;
          if (!rl.limit_id || rl.limit_id === "codex" || !lastRateLimits) {
            lastRateLimits = rl;
            if (typeof rl.plan_type === "string" && rl.plan_type) {
              lastPlan = rl.plan_type;
            }
          }
        }
      }
      const rawQuota = options?.tailBytes || normalizeAccountQuota(lastRateLimits, nowMs)
        ? lastRateLimits : codexUsage(entries)?.quota;
      const normalized = normalizeAccountQuota(rawQuota, nowMs, options);
      if (normalized) {
        return {
          plan: lastPlan,
          quota: normalized,
        };
      }
      if (options?.ignoreExpired && normalizeAccountQuota(rawQuota, nowMs)) return null;
    } catch {
      // Ignore unreadable rollout file and try next newest.
    }
  }
  return null;
}

export function readAccountQuota(tool, home, nowMs, env, options) {
  if (tool === "codex") return readCodexAccountQuota(home, nowMs, options);
  const quota = normalizeAccountQuota(readClaudeAccountQuota(home, env), nowMs, options);
  return quota ? { quota } : null;
}

function maxQuotaPercent(quota) {
  if (!quota) return null;
  const vals = [quota.primary?.usedPercent, quota.secondary?.usedPercent].filter((v) => typeof v === "number" && Number.isFinite(v));
  return vals.length ? Math.max(...vals) : null;
}

export function rankAccounts(tool, config, state, { nowMs = Date.now(), env = process.env, retry = null } = {}) {
  const nowSec = nowMs / 1000;
  const blocked = state?.[tool] ?? {};
  const logged = (config[tool] ?? []).filter((acc) => isAccountLoggedIn(tool, acc, env));

  const scored = logged.map((acc, index) => {
    if (acc.name !== retry && accountRefusal(blocked[acc.name])) return { acc, tier: 4, score: 0, index };
    if (activeBlockUntil(blocked[acc.name], tool, acc, env) > nowSec) return { acc, tier: 4, score: 0, index };
    if (acc.paid) return { acc, tier: 2, score: 0, index };
    const reading = readAccountQuota(tool, acc.home, nowMs, env);
    const used = maxQuotaPercent(reading?.quota);
    // A reading at 100% means the account cannot serve this run: skip it outright.
    if (used !== null && used >= 100) return { acc, tier: 4, score: used, index };
    return { acc, tier: acc.reserve ? 1 : 0, score: used ?? 50, index };
  });

  scored.sort((a, b) => a.tier - b.tier || a.score - b.score || a.index - b.index);
  return scored.filter((item) => item.tier < 4).map((item) => item.acc);
}

export function extractModelFromArgs(tool, args) {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if ((arg === "-m" || arg === "--model") && i + 1 < args.length) {
      return args[i + 1];
    }
    if (arg.startsWith("--model=")) return arg.slice("--model=".length);
    if (arg.startsWith("-m=") && tool === "codex") return arg.slice("-m=".length);
  }
  return null;
}

function injectModelArg(tool, args, model) {
  if (tool === "codex") {
    if (args[0] === "exec") return ["exec", "-m", model, ...args.slice(1)];
    return ["-m", model, ...args];
  }
  return ["--model", model, ...args];
}

export function selectAccountOrder(tool, rawChildArgs, {
  config,
  state,
  wantAccount = null,
  allowPaid = false,
  nowMs = Date.now(),
  env = process.env,
  stderr = process.stderr,
} = {}) {
  let childArgs = [...rawChildArgs];
  let model = extractModelFromArgs(tool, childArgs);
  const allAccounts = config[tool] ?? [];
  const wantedAccountObj = wantAccount ? allAccounts.find((a) => a.name === wantAccount) : null;

  if (wantedAccountObj?.paid && !allowPaid) return { order: [], childArgs, model };

  // If the caller explicitly asked for a manual account, never silently fall back to others.
  if (wantAccount && wantedAccountObj?.manual) {
    if (!isAccountLoggedIn(tool, wantedAccountObj, env)) {
      return { order: [], childArgs, model };
    }
    if (wantedAccountObj.teto !== undefined && tool === "codex") {
      const reading = readCodexAccountQuota(wantedAccountObj.home, nowMs);
      const used = maxQuotaPercent(reading?.quota);
      if (used !== null && used >= wantedAccountObj.teto) {
        stderr?.write(`[pool] conta ${wantedAccountObj.name} no teto de ${wantedAccountObj.teto}%; nao uso\n`);
        return { order: [], childArgs, model };
      }
    }
    if (model === null && Array.isArray(wantedAccountObj.models) && wantedAccountObj.models.length > 0) {
      model = wantedAccountObj.models[0];
      childArgs = injectModelArg(tool, childArgs, model);
    }
    if (Array.isArray(wantedAccountObj.models) && wantedAccountObj.models.length > 0 && (!model || !wantedAccountObj.models.includes(model))) {
      return { order: [], childArgs, model };
    }
    return { order: [wantedAccountObj], childArgs, model };
  }

  // An explicit retry only lifts the refusal. Quota and account restrictions still apply.
  let order = rankAccounts(tool, config, state, { nowMs, env, retry: wantAccount });
  order = order.filter((acc) => {
    if (acc.paid && !allowPaid) return false;
    if (acc.manual && acc.name !== wantAccount) return false;
    if (acc.teto !== undefined && tool === "codex") {
      const reading = readCodexAccountQuota(acc.home, nowMs);
      const used = maxQuotaPercent(reading?.quota);
      if (used !== null && used >= acc.teto) {
        stderr?.write(`[pool] conta ${acc.name} no teto de ${acc.teto}%; nao uso\n`);
        return false;
      }
    }
    if (Array.isArray(acc.models) && acc.models.length > 0 && (!model || !acc.models.includes(model))) {
      return false;
    }
    return true;
  });

  if (wantAccount) {
    order.sort((a, b) => (a.name === wantAccount ? 0 : 1) - (b.name === wantAccount ? 0 : 1));
  }
  return { order, childArgs, model };
}

// API-key accounts: the key goes only into the child's environment, never to stdout or files.
const KEY_ENV = { codex: "CODEX_API_KEY", claude: "ANTHROPIC_API_KEY" };

export function envForAccount(tool, acc, baseEnv = process.env, { withKey = false, readKey = readCredential } = {}) {
  const env = { ...baseEnv };
  if (withKey && acc.key) {
    const secret = readKey(acc.key);
    if (!secret) throw new Error(`Conta ${tool}/${acc.name}: chave "${acc.key}" ausente no cofre. Try: pathos credentials set ${acc.key} --clipboard`);
    env[KEY_ENV[tool]] = secret;
  } else if (withKey) {
    // Subscription accounts must not be billed through a key left in the parent shell.
    delete env[KEY_ENV[tool]];
  }
  const defHome = defaultAccountHome(tool, "a", baseEnv);
  const norm = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  if (norm(acc.home) === norm(defHome)) {
    delete env[ENV_VAR[tool]];
  } else {
    env[ENV_VAR[tool]] = acc.home;
  }
  return env;
}

function findMainHome(tool, config) {
  const list = config[tool] ?? [];
  if (!list.length) return null;
  const a = list.find((item) => item.name === "a");
  return (a ?? list[0]).home;
}

function mirrorFileNames(tool, mainHome) {
  if (!existsSync(mainHome)) return [];
  if (tool === "claude") {
    return ["CLAUDE.md", "settings.json"].filter((f) => existsSync(join(mainHome, f)));
  }
  const names = new Set();
  for (const name of readdirSync(mainHome)) {
    if (name === CREDENTIAL_FILE.codex || name === CREDENTIAL_FILE.claude) continue;
    if (name === "AGENTS.md" || name === "config.toml" || name.endsWith(".config.toml")) {
      const st = statSync(join(mainHome, name), { throwIfNoEntry: false });
      if (st?.isFile()) names.add(name);
    }
  }
  return [...names];
}

// Only the managed block comes from the runtime. Never replace a custom
// agent policy or copy the owner's global rules into an agent-only profile.
function currentAgentRules(text) {
  const open = "<!-- pathos-guidance -->", close = "<!-- /pathos-guidance -->";
  const start = text.indexOf(open), end = text.indexOf(close);
  if (start < 0 && end < 0) return text;
  if (start < 0 || end < start || start !== text.lastIndexOf(open) || end !== text.lastIndexOf(close))
    throw Error("Ambiguous managed PATHOS guidance in agent rules");
  const block = readFileSync(new URL("../references/agent-sync.md", import.meta.url), "utf8").trim();
  if (!block.startsWith(open) || !block.endsWith(close)) throw Error("Invalid PATHOS guidance");
  const eol = text.slice(start, end).includes("\r\n") ? "\r\n" : "\n";
  return text.slice(0, start) + block.replace(/\r?\n/g, eol) + text.slice(end + close.length);
}

export function syncToolConfigs(tool, config, { env = process.env, stderr = process.stderr } = {}) {
  const list = config[tool] ?? [];
  const mainHome = findMainHome(tool, config);
  if (!mainHome || !existsSync(mainHome)) return [];
  const files = mirrorFileNames(tool, mainHome);
  const synced = [];
  const norm = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));
  const rulesFile = AGENT_RULES_FILE[tool];
  let rulesText = null;
  let warned = false;

  for (const acc of list) {
    if (norm(acc.home) === norm(mainHome)) continue;
    if (!existsSync(acc.home)) continue;
    let accFiles = files;
    if (acc.agentOnly) {
      if (rulesText === null) {
        rulesText = existsSync(agentRulesPath(env)) ? currentAgentRules(readFileSync(agentRulesPath(env), "utf8")) : false;
      }
      if (rulesText === false) {
        if (!warned) {
          stderr.write(`[pool] regras de agente ausentes em ${agentRulesPath(env)}; conta só de agentes recebe a cópia global (crie com: pathos pool rules init)\n`);
          warned = true;
        }
      } else {
        accFiles = files.filter((file) => file !== rulesFile);
        const dst = join(acc.home, rulesFile);
        const current = existsSync(dst) ? readFileSync(dst, "utf8") : null;
        if (current !== rulesText) {
          writeFileSync(dst, rulesText, "utf8");
          synced.push({ account: acc.name, file: rulesFile, source: "agent-rules" });
        }
      }
    }
    for (const file of accFiles) {
      if (file === CREDENTIAL_FILE.codex || file === CREDENTIAL_FILE.claude) continue;
      const src = join(mainHome, file);
      const dst = join(acc.home, file);
      const srcStat = statSync(src, { throwIfNoEntry: false });
      if (!srcStat?.isFile()) continue;
      const dstStat = statSync(dst, { throwIfNoEntry: false });
      if (!dstStat || srcStat.mtimeMs > dstStat.mtimeMs) {
        copyFileSync(src, dst);
        utimesSync(dst, srcStat.atime, srcStat.mtime);
        synced.push({ account: acc.name, file });
      }
    }
  }
  return synced;
}

export function setupAccount(tool, name, { env = process.env } = {}) {
  assertTool(tool);
  assertAccountName(name);
  const config = loadPoolConfig(env);
  const acc = config[tool].find((a) => a.name === name);
  if (!acc) {
    throw new Error(`Conta ${tool}/${name} não cadastrada. Use: pathos pool add ${tool} ${name}`);
  }
  mkdirSync(acc.home, { recursive: true, mode: 0o700 });
  const synced = syncToolConfigs(tool, config, { env });
  const mainHome = findMainHome(tool, config);
  const linked = [];
  const norm = (p) => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p));

  if (mainHome && norm(mainHome) !== norm(acc.home)) {
    for (const dirName of LINK_DIRS) {
      const src = join(mainHome, dirName);
      const dst = join(acc.home, dirName);
      const srcStat = statSync(src, { throwIfNoEntry: false });
      const dstLstat = lstatSync(dst, { throwIfNoEntry: false });
      if (srcStat?.isDirectory() && !dstLstat) {
        symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
        linked.push(dirName);
      }
    }
  }

  return {
    schema: POOL_SCHEMA,
    command: "setup",
    tool,
    name: acc.name,
    home: acc.home,
    loggedIn: isAccountLoggedIn(tool, acc, env),
    synced: synced.filter((s) => s.account === acc.name).map((s) => s.file),
    linked,
  };
}

function readSmallText(filePath, maxBytes = 8192) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const size = Math.min(fstatSync(fd).size, maxBytes);
    const buf = Buffer.alloc(size);
    if (size > 0) readSync(fd, buf, 0, size, 0);
    return buf.toString("utf8");
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function resolveBatchVar(rawTarget, cmdDir) {
  let out = rawTarget.replace(/%dp0%[\\/]?/gi, cmdDir + "/").replace(/%~dp0[\\/]?/gi, cmdDir + "/");
  return resolve(out);
}

export function unwrapWindowsCmd(cmdPath) {
  const dir = dirname(cmdPath);
  const content = readSmallText(cmdPath);
  const localNode = join(dir, "node.exe");
  const nodeBin = existsSync(localNode) ? localNode : process.execPath;

  const nodeScriptMatch = content.match(/(?:"%_prog%"|"%~dp0[^"]*node\.exe"|"[^"]*\\node\.exe"|node(?:\.exe)?)(?:\s+--?[A-Za-z0-9_.=-]+)*\s+"([^"]+\.(?:js|mjs|cjs))"\s+%\*/i)
    || content.match(/(?:"%_prog%"|"%~dp0[^"]*node\.exe"|node(?:\.exe)?)(?:\s+--?[A-Za-z0-9_.=-]+)*\s+(\S+\.(?:js|mjs|cjs))\s+%\*/i);
  if (nodeScriptMatch) {
    const scriptPath = resolveBatchVar(nodeScriptMatch[1], dir);
    if (existsSync(scriptPath)) {
      return { command: nodeBin, prefixArgs: [scriptPath], kind: "node-shim" };
    }
  }

  const exeMatch = content.match(/"([^"]+\.exe)"\s+%\*/i);
  if (exeMatch) {
    const exePath = resolveBatchVar(exeMatch[1], dir);
    if (existsSync(exePath)) {
      return { command: exePath, prefixArgs: [], kind: "exe-shim" };
    }
  }

  throw new Error(`Não foi possível resolver ${basename(cmdPath)} sem shell; instale o binário nativo ou um shim Node.`);
}

export function resolveCliBinary(tool, env = process.env) {
  const overrideKey = tool === "codex" ? "PATHOS_POOL_CODEX_BIN" : "PATHOS_POOL_CLAUDE_BIN";
  const explicit = env[overrideKey];
  if (explicit && String(explicit).trim()) {
    const target = resolve(String(explicit).trim());
    if (!existsSync(target)) {
      throw new Error(`${overrideKey} aponta para arquivo inexistente: ${target}`);
    }
    if (/\.(?:mjs|js|cjs)$/i.test(target)) {
      return { command: process.execPath, prefixArgs: [target], resolvedFrom: target };
    }
    if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(target)) {
      const unwrapped = unwrapWindowsCmd(target);
      return { ...unwrapped, resolvedFrom: target };
    }
    return { command: target, prefixArgs: [], resolvedFrom: target };
  }

  const pathValue = env.PATH || env.Path || "";
  const dirs = pathValue.split(process.platform === "win32" ? ";" : ":").filter(Boolean);

  if (process.platform === "win32") {
    const rawExt = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const exts = [...new Set(rawExt.map((e) => (e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`)))];
    for (const dir of dirs) {
      for (const ext of exts) {
        const candidate = join(dir, `${tool}${ext}`);
        const st = statSync(candidate, { throwIfNoEntry: false });
        if (!st?.isFile()) continue;
        if (ext === ".cmd" || ext === ".bat") {
          const unwrapped = unwrapWindowsCmd(candidate);
          return { ...unwrapped, resolvedFrom: candidate };
        }
        return { command: candidate, prefixArgs: [], resolvedFrom: candidate };
      }
    }
    throw new Error(`Executável "${tool}" não encontrado no PATH.`);
  }

  for (const dir of dirs) {
    const candidate = join(dir, tool);
    const st = statSync(candidate, { throwIfNoEntry: false });
    if (st?.isFile()) {
      return { command: candidate, prefixArgs: [], resolvedFrom: candidate };
    }
  }
  throw new Error(`Executável "${tool}" não encontrado no PATH.`);
}

function extractCandidateIdsFromText(text) {
  const ids = [];
  const seen = new Set();
  const add = (id) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const match of text.matchAll(SESSION_ID_HINT_RE)) add(match[1]);
  for (const match of text.matchAll(UUID_RE)) add(match[0]);
  return ids;
}

function readFirstLine(filePath, maxBytes = 8192) {
  let fd;
  try {
    fd = openSync(filePath, "r");
    const size = Math.min(fstatSync(fd).size, maxBytes);
    const buf = Buffer.alloc(size);
    if (size > 0) readSync(fd, buf, 0, size, 0);
    const nl = buf.indexOf(10);
    return (nl >= 0 ? buf.subarray(0, nl) : buf).toString("utf8").trim();
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function extractCodexSessionIdFromFile(filePath) {
  const base = basename(filePath).replace(/\.jsonl(?:\.zst)?$/, "");
  const uuidMatches = base.match(UUID_RE);
  if (uuidMatches?.length) return uuidMatches.at(-1);
  if (!filePath.endsWith(".zst")) {
    const first = readFirstLine(filePath);
    if (first) {
      const parsed = (() => { try { return JSON.parse(first); } catch { return null; } })();
      const id = parsed?.payload?.id ?? parsed?.payload?.session_id ?? parsed?.session_id;
      if (typeof id === "string" && id) return id;
    }
  }
  const stem = base.replace(/^rollout-/, "");
  return stem || null;
}

function listClaudeSessions(claudeDir) {
  const projectsRoot = join(claudeDir, "projects");
  if (!existsSync(projectsRoot)) return [];
  const found = [];
  for (const dir of readdirSync(projectsRoot, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const dirPath = join(projectsRoot, dir.name);
    let entries;
    try {
      entries = readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl") || entry.name.startsWith("agent-")) continue;
      const full = join(dirPath, entry.name);
      const mtimeMs = statSync(full, { throwIfNoEntry: false })?.mtimeMs ?? 0;
      found.push({ path: full, id: entry.name.slice(0, -".jsonl".length), mtimeMs });
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function snapshotSessionFiles(tool, home) {
  const map = new Map();
  if (tool === "codex") {
    for (const r of listCodexRollouts(home)) {
      if (r.path.endsWith(".jsonl")) map.set(r.path, r.mtimeMs);
    }
  } else {
    for (const s of listClaudeSessions(home)) {
      map.set(s.path, s.mtimeMs);
    }
  }
  return map;
}

export function locateSessionForCopy(tool, home, {
  outputText = "",
  startedAtMs = 0,
  previousSessionId = null,
  preRunSnapshot = null,
  exact = false,
} = {}) {
  const candidateIds = exact
    ? [...outputText.matchAll(SESSION_ID_HINT_RE)].map((match) => match[1])
    : extractCandidateIdsFromText(outputText);
  if (previousSessionId && !candidateIds.includes(previousSessionId)) {
    candidateIds.push(previousSessionId);
  }
  const isNewOrUpdated = (item) => {
    if (preRunSnapshot) {
      const prev = preRunSnapshot.get(item.path);
      return prev === undefined || item.mtimeMs > prev;
    }
    return item.mtimeMs >= startedAtMs - 1000;
  };

  if (tool === "codex") {
    const sessionsRoot = join(home, "sessions");
    const rollouts = listCodexRollouts(home).filter((item) => item.path.endsWith(".jsonl"));
    for (const id of candidateIds) {
      const byName = rollouts.find((r) => {
        const name = basename(r.path);
        return name.endsWith(`-${id}.jsonl`) || name === `${id}.jsonl` || name === `rollout-${id}.jsonl`;
      });
      if (byName) {
        return { id, sourcePath: byName.path, relPath: relative(sessionsRoot, byName.path) };
      }
      const byMeta = rollouts.find((r) => extractCodexSessionIdFromFile(r.path) === id);
      if (byMeta) {
        return { id, sourcePath: byMeta.path, relPath: relative(sessionsRoot, byMeta.path) };
      }
    }
    const updated = rollouts.filter(isNewOrUpdated);
    const newest = !exact || updated.length === 1 ? updated[0] : null;
    if (newest) {
      const id = extractCodexSessionIdFromFile(newest.path);
      if (id) {
        return { id, sourcePath: newest.path, relPath: relative(sessionsRoot, newest.path) };
      }
    }
    return null;
  }

  const projectsRoot = join(home, "projects");
  const sessions = listClaudeSessions(home);
  for (const id of candidateIds) {
    const match = sessions.find((s) => s.id === id);
    if (match) {
      return { id: match.id, sourcePath: match.path, relPath: relative(projectsRoot, match.path) };
    }
  }
  const updated = sessions.filter(isNewOrUpdated);
  const newest = !exact || updated.length === 1 ? updated[0] : null;
  if (newest) {
    return { id: newest.id, sourcePath: newest.path, relPath: relative(projectsRoot, newest.path) };
  }
  return null;
}

export function copySessionToAccount(tool, sessionInfo, targetHome) {
  const rootDir = tool === "codex" ? join(targetHome, "sessions") : join(targetHome, "projects");
  const dest = join(rootDir, sessionInfo.relPath);
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  if (resolve(sessionInfo.sourcePath) !== resolve(dest)) {
    copyFileSync(sessionInfo.sourcePath, dest);
  }
  return dest;
}

export function buildResumeArgs(tool, originalArgs, sessionId, continuation) {
  if (tool === "codex") {
    const flags = [];
    let body = [...originalArgs];
    if (body[0] === "exec") body = body.slice(1);
    if (body[0] === "resume") body = body.slice(1);
    let cwdOverride = null;

    let afterDash = false;
    for (let i = 0; i < body.length; i += 1) {
      const arg = body[i];
      if (!afterDash && arg === "--") {
        afterDash = true;
        continue;
      }
      if (!afterDash && (arg === "-C" || arg === "--cd") && i + 1 < body.length) {
        cwdOverride = body[i + 1];
        i += 1;
        continue;
      }
      if (!afterDash && arg.startsWith("--cd=")) {
        cwdOverride = arg.slice("--cd=".length);
        continue;
      }
      if (!afterDash && CODEX_RESUME_VALUE_FLAGS.has(arg) && i + 1 < body.length) {
        flags.push(arg, body[i + 1]);
        i += 1;
        continue;
      }
      if (!afterDash && [...CODEX_RESUME_VALUE_FLAGS].some((f) => f.startsWith("--") && arg.startsWith(`${f}=`))) {
        flags.push(arg);
        continue;
      }
      if (!afterDash && CODEX_RESUME_BOOLEAN_FLAGS.has(arg)) {
        flags.push(arg);
        continue;
      }
      // resume has no -s/--sandbox: carry the sandbox through config so a resumed run keeps write access.
      if (!afterDash && (arg === "-s" || arg === "--sandbox") && i + 1 < body.length) {
        flags.push("-c", `sandbox_mode="${body[i + 1]}"`);
        i += 1;
        continue;
      }
      if (!afterDash && arg.startsWith("--sandbox=")) {
        flags.push("-c", `sandbox_mode="${arg.slice("--sandbox=".length)}"`);
        continue;
      }
      if (!afterDash && arg === "--full-auto") {
        flags.push("-c", 'sandbox_mode="workspace-write"');
        continue;
      }
      if (!afterDash && CODEX_EXEC_ONLY_VALUE_FLAGS.has(arg) && i + 1 < body.length) {
        i += 1;
        continue;
      }
      if (!afterDash && [...CODEX_EXEC_ONLY_VALUE_FLAGS].some((f) => f.startsWith("--") && arg.startsWith(`${f}=`))) {
        continue;
      }
      if (!afterDash && CODEX_EXEC_ONLY_BOOLEAN_FLAGS.has(arg)) {
        continue;
      }
      // Drop positional prompt / old session id.
    }
    return { args: ["exec", "resume", ...flags, sessionId, continuation], cwdOverride };
  }

  // Claude: claude -p --resume <id> [other flags] "<continuação>"
  const flags = [];
  let afterDash = false;
  for (let i = 0; i < originalArgs.length; i += 1) {
    const arg = originalArgs[i];
    if (!afterDash && arg === "--") {
      afterDash = true;
      continue;
    }
    if (!afterDash && (arg === "-p" || arg === "--print" || arg === "-c" || arg === "--continue")) {
      continue;
    }
    if (!afterDash && (arg === "-r" || arg === "--resume")) {
      if (i + 1 < originalArgs.length && !originalArgs[i + 1].startsWith("-")) i += 1;
      continue;
    }
    if (!afterDash && arg.startsWith("--resume=")) {
      continue;
    }
    if (!afterDash && CLAUDE_VALUE_FLAGS.has(arg) && i + 1 < originalArgs.length) {
      flags.push(arg, originalArgs[i + 1]);
      i += 1;
      continue;
    }
    if (!afterDash && arg.startsWith("-") && !arg.startsWith("- ")) {
      flags.push(arg);
    }
  }
  return { args: ["-p", "--resume", sessionId, ...flags, continuation], cwdOverride: null };
}

function findPromptIndex(tool, out) {
  let promptIdx = -1;
  let afterDash = false;
  const valueFlags = tool === "codex"
    ? new Set([...CODEX_RESUME_VALUE_FLAGS, ...CODEX_EXEC_ONLY_VALUE_FLAGS])
    : new Set([...CLAUDE_VALUE_FLAGS, "-r", "--resume"]);

  const startIdx = tool === "codex" && out[0] === "exec" ? 1 : 0;
  for (let i = startIdx; i < out.length; i += 1) {
    const arg = out[i];
    if (!afterDash && arg === "--") {
      afterDash = true;
      continue;
    }
    if (!afterDash && valueFlags.has(arg)) {
      i += 1;
      continue;
    }
    if (!afterDash && arg.startsWith("-") && !arg.startsWith("- ")) continue;
    promptIdx = i;
  }
  return promptIdx;
}

// Only disclose the already requested, new workspace report to its writer.
// Do not change tool permissions, routing, read-only output or the retry policy.
export function earlyReportIndex(tool,args){
  if(tool!=="claude")return writePromptIndex(tool,args);
  const kept=[],indices=[],seen=new Set();
  for(let i=0;i<args.length;i++){
    const a=args[i];
    if(["--verbose","--output-format","--tools"].includes(a)){
      if(seen.has(a))return -1;
      seen.add(a);
      if(a==="--output-format" && args[++i]!=="stream-json")return -1;
      if(a==="--tools"){
        const names=args[++i]?.split(",")??[];
        if(!names.includes("Write") || new Set(names).size!==names.length ||
           names.some(n=>!["Read","Write","Edit","Glob","Grep","Bash"].includes(n)) ||
           (args[i+1]!==undefined && !args[i+1].startsWith("-")))return -1;
      }
      continue;
    }
    kept.push(a);indices.push(i);
  }
  if(seen.has("--verbose")!==seen.has("--output-format"))return -1;
  const idx=indices[writePromptIndex(tool,kept)];
  return idx!==undefined && idx===findPromptIndex(tool,args)?idx:-1;
}
export function reportHint(root,target){
  if(!target)return "";
  const rel=relative(root,target).replaceAll("\\","/");
  if(rel.length>200 || !/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.(json|md|txt)$/i.test(rel) ||
     rel.includes("..") || rel.split("/").some(p=>/[. ]$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)))return "";
  try{checkNewReport(target);}catch{return "";}
  const format=/\.json$/i.test(rel)?" em JSON válido":"";
  return "\n\nPATHOS --report: grave também "+rel+format+" antes de encerrar, com entrega, números e pendências. Preserve o formato e os limites do briefing. Se houver conflito ou o arquivo já existir, não sobrescreva e avise.";
}

// Phase 1 of the destructive guard: every mission prompt carries the delete/kill rules. Stdin prompts ("-") are left alone.
export function injectGuardBlock(tool, args) {
  const out = [...args];
  const promptIdx = findPromptIndex(tool, out);
  if (promptIdx === -1 || out[promptIdx] === "-") return { args: out, injected: false };
  if (!out[promptIdx].includes(GUARD_PROMPT_BLOCK)) out[promptIdx] = `${out[promptIdx]}\n\n---\n${GUARD_PROMPT_BLOCK}`;
  return { args: out, injected: true };
}

function defaultGuardInbox(warnings, info) {
  return reportGuardWarnings(warnings, info);
}

// Guard notice: only warns the delegator through the inbox; never changes the run or its exit code.
export async function noticeGuardWarnings(commands, guardInbox, { cwd, agent, env, stderr }) {
  try {
    const warnings = guardWarnings(commands, { cwd, env });
    if (!warnings.length) return [];
    const items = await guardInbox(warnings, { agent, cwd });
    stderr.write(`[guarda] ${warnings.length} aviso(s) alto(s) nos comandos do agente; ${items?.length ?? 0} no inbox do delegador (pathos inbox list).
`);
    return items ?? [];
  } catch (err) {
    stderr.write(`[guarda] aviso ao inbox falhou: ${err?.message ?? err}
`);
    return [];
  }
}

export function injectMissionRestartArgs(tool, originalArgs, handoffMarkdown) {
  const block = `Retomada após esgotamento da conta anterior (sem sessão anterior para retomar).\n\n${handoffMarkdown}`;
  const out = [...originalArgs];
  const promptIdx = findPromptIndex(tool, out);
  if (promptIdx !== -1 && out[promptIdx] !== "-") {
    out[promptIdx] = `${out[promptIdx]}\n\n---\n${block}`;
  } else {
    out.push(block);
  }
  return out;
}

function spawnAttempt(resolvedBin, args, {
  cwd, env, stdout = process.stdout, stderr = process.stderr, onStdoutLine = null, onSpawn = null,
  watch = null, onWatchSignal = null, nowFn = () => Date.now(),
}) {
  return new Promise((resolvePromise, rejectPromise) => {
    let child;
    try {
      child = spawn(resolvedBin.command, [...resolvedBin.prefixArgs, ...args], {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ["inherit", "pipe", "pipe"],
      });
    } catch (err) {
      rejectPromise(err);
      return;
    }

    const registration = child.pid ? onSpawn?.(child.pid) : null;
    let watchStop = null;
    let timer = null;
    const handleSignals = (signals) => {
      for (const signal of signals) {
        onWatchSignal?.(signal);
        if (signal.level === "stop" && !watchStop) {
          watchStop = signal;
          if (timer) clearInterval(timer);
          // Encerra só o processo que o pool abriu.
          try { child.kill(); } catch { /* já saiu */ }
        }
      }
    };
    if (watch) {
      const period = Math.min(5000, Math.max(50, Math.floor((watch.silenceMs ?? 600_000) / 4)));
      timer = setInterval(() => handleSignals(watch.tick(nowFn())), period);
      timer.unref?.();
    }

    const tailLines = [];
    const stdoutLines = [];
    const stderrLines = [];
    const outDecoder = new StringDecoder("utf8");
    const errDecoder = new StringDecoder("utf8");
    let outPartial = "";
    let errPartial = "";

    const pushLines = (text, partialRef) => {
      const combined = partialRef.value + text;
      const parts = combined.split(/\r?\n/);
      partialRef.value = parts.pop() ?? "";
      for (const line of parts) {
        if (partialRef === errRef) { stderrLines.push(line); if (stderrLines.length > 60) stderrLines.shift(); }
        if (partialRef === outRef && stdoutLines.length < 2) stdoutLines.push(line);
        if (partialRef === outRef && onStdoutLine) onStdoutLine(line);
        if (partialRef === outRef && watch) handleSignals(watch.line(line, nowFn()));
        tailLines.push(line);
        if (tailLines.length > 60) tailLines.shift();
      }
    };
    const outRef = { value: outPartial };
    const errRef = { value: errPartial };

    child.stdout?.on("data", (chunk) => {
      stdout.write(chunk);
      pushLines(outDecoder.write(chunk), outRef);
    });
    child.stderr?.on("data", (chunk) => {
      watch?.activity(nowFn());
      stderr.write(chunk);
      pushLines(errDecoder.write(chunk), errRef);
    });
    child.on("error", (err) => {
      if (timer) clearInterval(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      if (timer) clearInterval(timer);
      const remOut = outRef.value + outDecoder.end();
      const remErr = errRef.value + errDecoder.end();
      if (remOut) onStdoutLine?.(remOut);
      if (remOut) tailLines.push(...remOut.split(/\r?\n/));
      if (remOut && stdoutLines.length < 2) stdoutLines.push(...remOut.split(/\r?\n/).slice(0, 2 - stdoutLines.length));
      if (remErr) tailLines.push(...remErr.split(/\r?\n/));
      if (remErr) stderrLines.push(...remErr.split(/\r?\n/));
      const finalTail = tailLines.slice(-60).join("\n");
      Promise.resolve(registration).then(() => {
        resolvePromise({ exitCode: typeof code === "number" ? code : 1, tailText: finalTail, stdoutText: stdoutLines.join("\n"), stderrText: stderrLines.slice(-60).join("\n"), watchStop });
      }, rejectPromise);
    });
  });
}

function fileFingerprint(path) {
  try {
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st?.isFile()) return null;
    return { mtimeMs: st.mtimeMs, sha256: createHash("sha256").update(readFileSync(path)).digest("hex") };
  } catch {
    return null;
  }
}

function readPoolMission(mission, env) {
  try {
    return readJsonSafe(join(missionDataHome(env), "missions", `${assertSlug(mission, "mission")}.json`));
  } catch {
    return null;
  }
}

export function missionReportPath(mission, env = process.env) {
  const path = readPoolMission(mission, env)?.report?.path;
  return typeof path === "string" ? path : null;
}

function isSilenceSeconds(value) {
  return Number.isFinite(value) && value > 0;
}

function parseWatchSilence(value, flag) {
  const seconds = typeof value === "string" ? Number(value) : NaN;
  if (!isSilenceSeconds(seconds)) throw new Error(`${flag} espera segundos > 0, recebeu '${value ?? ""}'.`);
  return seconds;
}

export async function resolveWatchSilence({ config, watchSilenceSec, mission, cwd, env }) {
  if (watchSilenceSec != null) return watchSilenceSec;
  const projects = config.watch?.projects;
  if (!projects || !Object.keys(projects).length) return WATCH_DEFAULT_SILENCE_SEC;

  const { detectMemoryProject, openMemoryDb } = await import("./memory.mjs");
  const db = openMemoryDb(false, poolDataHome(env));
  try {
    const workspace = mission ? readPoolMission(mission, env)?.workspace : null;
    const missionProject = typeof workspace === "string" && statSync(workspace, { throwIfNoEntry: false })?.isDirectory()
      ? detectMemoryProject(db, workspace)
      : null;
    const project = missionProject ?? detectMemoryProject(db, cwd);
    const seconds = project && Object.hasOwn(projects, project) ? projects[project]?.silenceSeconds : null;
    return isSilenceSeconds(seconds) ? seconds : WATCH_DEFAULT_SILENCE_SEC;
  } finally {
    db?.close();
  }
}

// Abre um item no inbox do PATHOS do catálogo de `env`, sem repetir um item aberto com o mesmo título.
export async function sendPoolInbox(title, kind, { env = process.env, cwd = process.cwd(), from = "pool" } = {}) {
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  // Always point the inbox at the catalog of the env we were given, never at the parent's.
  const swap = env !== process.env;
  try {
    const { addInboxItem, listInbox } = await import("./inbox.mjs");
    if (swap) process.env.PATHOS_MEMORY_HOME = missionDataHome(env);
    if (listInbox({}).items.some((item) => item.title === title)) return false;
    addInboxItem({ title, kind, from, cwd });
    return true;
  } catch {
    return false;
  } finally {
    if (swap) {
      if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
      else process.env.PATHOS_MEMORY_HOME = prevHome;
    }
  }
}

// Leva o aviso do vigia ao inbox do PATHOS, sem repetir um item aberto com o mesmo título.
export async function sendWatchToInbox(mission, signal, { env = process.env, cwd = process.cwd() } = {}) {
  const title = `[vigia] ${mission}: ${signal.reason}${signal.level === "stop" ? " (parada)" : ""}`;
  return sendPoolInbox(title, signal.reason === "permissao" ? "decide" : "review", { env, cwd, from: "pool-vigia" });
}

export function cliVersionsPath(env = process.env) {
  return join(dirname(resolveStatePath(env)), "cli-versions.json");
}

export function readCliVersions(env = process.env) {
  const parsed = readJsonSafe(cliVersionsPath(env));
  return parsed && typeof parsed === "object" ? parsed : {};
}

export function saveCliVersion(tool, version, env = process.env, nowMs = Date.now()) {
  const next = { ...readCliVersions(env), [tool]: { version, seenAt: new Date(nowMs).toISOString() } };
  writeJsonAtomic(cliVersionsPath(env), next);
  return next;
}

// Runs `<tool> --version` without a shell and returns the first line, or null when the CLI is missing.
export function probeCliVersion(tool, env = process.env, { timeoutMs = 15_000 } = {}) {
  let bin;
  try {
    bin = resolveCliBinary(tool, env);
  } catch {
    return null;
  }
  const res = spawnSync(bin.command, [...bin.prefixArgs, "--version"], {
    env, encoding: "utf8", shell: false, windowsHide: true, timeout: timeoutMs,
  });
  if (res.error || res.status !== 0) return null;
  const line = String(res.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  return line ? line.slice(0, 120) : null;
}

// Only checks once the doctor recorded a version: a changed CLI may stream a format the pool no longer reads.
export function warnIfCliVersionChanged(tool, { env = process.env, stderr = process.stderr } = {}) {
  const seen = readCliVersions(env)[tool]?.version;
  if (!seen) return null;
  const now = probeCliVersion(tool, env);
  if (!now || now === seen) return null;
  stderr.write(`[pool] versão do ${tool} mudou (${seen} -> ${now}); ${DOCTOR_LIVE_HINT}
`);
  return { tool, previous: seen, current: now };
}

function sniffSessionId(line) {
  if (!line.includes("session_id") && !line.includes("thread.started")) return null;
  try {
    const event = JSON.parse(line);
    const sid = event?.session_id ?? (event?.type === "thread.started" ? event.thread_id : null);
    return typeof sid === "string" && sid ? sid : null;
  } catch {
    return null;
  }
}

async function noteMissionRun(mission, fields, { env, stderr, nowFn }) {
  try {
    await recordMissionRun(mission, fields, { env, now: nowFn() });
  } catch (err) {
    if(err.code==="N1ND_DELIVERED")throw err;
    stderr.write(`[pool] conta não gravada na missão ${mission}: ${err.message}
`);
  }
}

function poolWorkspace(tool, args, cwd) {
  if (tool !== "codex") return cwd;
  let workspace = cwd;
  for (let i = 0; i < args.length && args[i] !== "--"; i += 1) {
    const arg = args[i];
    if ((arg === "-C" || arg === "--cd") && args[i + 1]) workspace = args[++i];
    else if (arg.startsWith("--cd=") || arg.startsWith("-C=")) workspace = arg.slice(arg.indexOf("=") + 1);
    else if (CODEX_RESUME_VALUE_FLAGS.has(arg) || CODEX_EXEC_ONLY_VALUE_FLAGS.has(arg)) i += 1;
  }
  return resolve(cwd, workspace);
}

// Obligations of a local N1ND delivery. Throws before anything is written: a promise that cannot be kept fails closed.
function planLocalDelivery({ tool, mission, noMission, report, cwd, env }) {
  if (noMission && mission !== null) throw new Error("Use --mission ou --no-mission.");
  let reportPath = report ? resolve(cwd, report) : null;
  let explicit = null;
  let registrationId = null;
  if (mission !== null) {
    assertSlug(mission, "mission");
    if (!isMissionActive(mission, env)) throw new Error(`Missão ${mission} não está ativa; a entrega local exige missão aberta.`);
    const active=readPoolMission(mission,env);
    if(!active?.workspace || resolve(active.workspace)!==resolve(cwd)) throw new Error("O workspace da missão difere da pasta atual.");
    assertLocalDeliveryEligible(active,{client:tool,workspace:cwd});
    registrationId=active.registrationId;
    const registered = missionReportPath(mission, env);
    if (!registered) throw new Error(`Missão ${mission} sem relatório registrado; a entrega local não tem onde gravar.`);
    const key = (p) => process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p);
    if (reportPath && key(reportPath) !== key(registered)) throw new Error(`--report difere do relatório da missão ${mission}.`);
    reportPath = registered;
    explicit = mission;
  }
  if (reportPath) checkNewReport(reportPath);
  return { explicit, registrationId, report: reportPath, auto: mission === null && !noMission && reportPath !== null };
}

function checkNewReport(reportPath) {
    if (lstatSync(reportPath, { throwIfNoEntry: false })) throw new Error(`Relatório já existe e não será sobrescrito: ${reportPath}`);
    for(let dirName=dirname(reportPath);;dirName=dirname(dirName)){
      const dir = lstatSync(dirName, { throwIfNoEntry: false });
      if (!dir || dir.isSymbolicLink() || !dir.isDirectory()) throw new Error(`Pasta do relatório ausente ou é um link: ${dirname(reportPath)}`);
      if(dirname(dirName)===dirName)break;
    }
}

// "wx" creates exclusively and never follows a link at the final component.
function writeLocalReport(path, text) {
  checkNewReport(path);
  writeFileSync(path, text, { encoding: "utf8", flag: "wx", mode: 0o600 });
  if (!lstatSync(path).isFile()) throw new Error(`Relatório não é um arquivo regular: ${path}`);
}

// Registers the automatic mission the model flow would have: file, workspace and pid, but no account, model or session.
async function openLocalAutoMission({ tool, plan, cwd, env, nowFn }) {
  const hash = createHash("sha256").update(JSON.stringify([tool, plan.report])).update(randomUUID()).digest("hex").slice(0, 12);
  const id = `pool-${tool}-${nowFn().toString(36)}-${hash}`;
  const record=startMission({
    id, workspace: cwd, agent: `${tool}:${process.pid}`, automaticPool: true, report: plan.report,
  }, { cwd, env });
  return record;
}

// Shared by single reads and formal lists: obligations first, then report/mission receipt, then stdout.
async function deliverLocalText({delivery,tool,mission,noMission,report,cwd,env,stdout,stderr,nowFn,request,text,operation,receiptHash,label}){
  const {recipeScope}=await import("./n1nd.mjs");
  const pm=await import("./n1nd-pool.mjs");
  const meter=pm.attempt(tool,cwd,env,true,await pm.coordinator(env));
  let delivered=false;
  try{
    const plan=planLocalDelivery({tool,mission,noMission,report,cwd,env});
    if(env.n1ndRun)env.n1ndRun.receipt=receiptHash;
    const auto=plan.auto?await openLocalAutoMission({tool,plan,cwd,env,nowFn}):null;
    try{
      if(plan.explicit || auto){
        env.n1ndRun?.bindMission?.(plan.explicit ?? auto.id,plan.registrationId ?? auto?.registrationId);
        await recordLocalDelivery(plan.explicit ?? auto.id,{
          client:tool, workspace:cwd, registrationId:plan.registrationId ?? auto.registrationId,
          reportPath:plan.report, text, request, operation,
          origin:recipeScope(cwd,env).origin, write:writeLocalReport
        },{env,now:nowFn()});
      }else if(plan.report)writeLocalReport(plan.report,text);
      stderr.write("[n1nd local] "+label+"\n");
      stdout.write(text);
      delivered=true;
    }finally{
      if(auto){
        delivery.registered = true;
        try{await archiveMission(auto.id,{env,exitCode:delivered?0:1,local:true,stderr});}
        catch(err){delivered=false;throw err;}
      }
    }
    if(plan.report)stderr.write(`[pool] relatório local gravado em ${plan.report} (sha256:${createHash("sha256").update(text).digest("hex")}).\n`);
    if(plan.explicit)stderr.write(`[pool] missão ${plan.explicit} segue aberta: feche com pathos mission done ${plan.explicit} após conferir o relatório.\n`);
  }finally{await meter.finish(delivered);}
}

// JANITOR-POOL-BEGIN
export async function runPool(tool, rawChildArgs, options = {}) {
  const { runResult } = await import("./n1nd-results.mjs");
  const workspace = poolWorkspace(tool, rawChildArgs, options.cwd ?? process.cwd());
  const delivery = { registered: Boolean(options.mission) };
  const code = await runResult(tool, workspace, options.env ?? process.env,
    env => runPoolMeasured(tool, rawChildArgs, { ...options, env, delivery,
      guardInbox: options.guardInbox === undefined ?
        ((options.env ?? process.env) === process.env && process.env.PATHOS_GUARD_INBOX !== "0" ?
          defaultGuardInbox : null) : options.guardInbox }));
  if (code === 0 && !delivery.registered) {
    const stderr = options.stderr ?? process.stderr;
    try {
      const { poolDelivery } = await import("./janitor.mjs");
      await poolDelivery(workspace, "PoolDone", stderr);
    } catch { stderr.write("PATHOS warning: JANITOR delivery review incomplete.\n"); }
  }
  return code;
}
// JANITOR-POOL-END

async function runPoolMeasured(tool, rawChildArgs, {
  specialistPermit = null,
  delivery,
  account = null,
  allowPaid = false,
  allowWindowsUac = false,
  platform = process.platform,
  mission = null,
  noMission = false,
  profile = null,
  watch = true,
  watchSilenceSec = null,
  readOnly = false,
  report = null,
  cwd = process.cwd(),
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
  nowFn = () => Date.now(),
  // (warnings, info) => items. Default: write to the real inbox only for the real environment (tests pass their own env).
  guardInbox = env === process.env && env.PATHOS_GUARD_INBOX !== "0" ? defaultGuardInbox : null,
} = {}) {
  assertTool(tool);
  // A mission or report obligation joins the local path only with plain options; anything else keeps the model flow.
  const plainOptions = (readOnly && !allowPaid && watchSilenceSec === null && (profile === null || normalizeProfile(profile)) &&
    (account === null || loadPoolConfig(env)[tool]?.some(a=>a.name===account && !a.paid)));
  const promptIndex = readOnly && !allowPaid && plainOptions && env.PATHOS_N1ND_AUTO !== "0"
    ? readPromptIndex(tool,rawChildArgs) : -1;
  const canonicalRead = promptIndex >= 0;
  const readRequest = canonicalRead ? rawChildArgs[promptIndex] : "";
  // Record one routing decision per run, even if an account fails and the pool retries.
  const route=(reason,local=0,remote=0)=>{
    if(env.n1ndRun)env.n1ndRun.route=reason==="child-args"
      ? {reason,kind:readArgReason(tool,rawChildArgs)}
      : reason==="no-match" ? {reason,kind:directReason(readRequest,{choice:"direct"})}
      : {reason,local,remote};
  };
  const prose=canonicalRead && readRequest.length<=4096 &&
    (await import("./n1nd.mjs")).splitReadMission(readRequest);
  const list=canonicalRead && (Boolean(prose) || /^[-*] \S/.test(readRequest));
  route(env.PATHOS_N1ND_AUTO==="0"?"disabled":!readOnly?"write-or-unspecified":
    allowPaid||!plainOptions?"options":!canonicalRead?"child-args":
    list?(mission||report?"list-unresolved":"list-no-report"):"no-match");
  let collectWriteReport = false, teamSlot;
  const { groupSlot,groupRequest,reportBatch,nextSlot,discoverTeam } = await import("./n1nd-group.mjs");
  const { teamKey,teamMembers,reserveBatch,identity,noteCandidate } = await import("./n1nd-results.mjs");
  const candidate=!report && !mission && !noMission && !readOnly && !allowPaid && watch &&
    env.n1ndRun && env.PATHOS_N1ND_AUTO!=="0" && identity(env) ? writePromptIndex(tool,rawChildArgs) : -1;
  const team=candidate>=0 ? discoverTeam(rawChildArgs[candidate]) : null;
  if(candidate>=0 && !team && noteCandidate(missionDataHome(env),env.n1ndRun))
    stderr.write("[N1ND] Escritas simultâneas. Se forem da mesma equipe, use Equipe: nome 1/2 na primeira linha da próxima delegação.\n");
  const batch=team ? {...reportBatch(team.group+"-team.auto"+team.total+".md"),position:team.index} : reportBatch(report);
  if(batch){
    if(mission || readOnly || allowPaid || !watch || !env.n1ndRun || env.PATHOS_N1ND_AUTO==="0" ||
       writePromptIndex(tool,rawChildArgs)<0)
      throw Error("Lote automático requer escrita explícita, vigia e métricas do N1ND em uma nova missão.");
    const home=missionDataHome(env), key=teamKey(cwd,batch.group,env.PATHOS_N1ND_ORIGIN);
    const {compareLocal}=await import("./n1nd.mjs");
    const {briefFileRequest}=await import("./n1nd-brief-file.mjs");
    const prompt=rawChildArgs[writePromptIndex(tool,rawChildArgs)];
    const brief=briefFileRequest(prompt);
    let source=null;
    if(brief) try { source=compareLocal(cwd,[brief],1,[],65536n,true).sha256[0]; } catch {}
    if(team && brief && !source) throw Error("Briefing de equipe indisponível. Confira o arquivo antes de delegar.");
    const fingerprint=brief && !source ? null :
      createHash("sha256").update(JSON.stringify([prompt,source])).digest("hex");
    report=reserveBatch(home,key,batch,env.n1ndRun,nextSlot,
      file=>checkNewReport(resolve(cwd,file)),fingerprint,(file,digest)=>{
        if(compareLocal(cwd,[file],1,[],32768n).sha256[0]!==digest)
          throw Error("Relatório já entregue diverge do recibo. Revise antes de retomar.");
      });
    stderr.write("[N1ND] report-slot "+report+"\n");
    env.n1ndRun.batch=async()=>{
      const {combineReports}=await import("./n1nd-brief-file.mjs");
      const expected=teamMembers(home,key);
      const text=await combineReports(cwd,"Consolide entregas: "+batch.files.join(", "),expected);
      writeLocalReport(resolve(cwd,batch.summary),text);
      stderr.write("[N1ND] auto-summary "+batch.summary+"\n");
      return createHash("sha256").update(text).digest("hex");
    };
  }
  // Preserve the entire write instruction and its permissions. No script or edit runs here.
  if (!readOnly && !allowPaid && env.PATHOS_N1ND_AUTO !== "0") {
    const index = writePromptIndex(tool, rawChildArgs);
    if (index >= 0) {
      route("write");
      const { writeReads } = await import("./n1nd-write-split.mjs");
      const { readBrief, reportInstruction } = await import("./n1nd-brief-file.mjs");
      const body = await readBrief(cwd, rawChildArgs[index]);
      const reads = writeReads(body ?? rawChildArgs[index]);
      const target = report ? resolve(cwd, report) : mission ? missionReportPath(mission, env) : null;
      if (batch && lstatSync(target,{throwIfNoEntry:false})) throw Error("Relatório reservado já existe.");
      if (watch && target && !lstatSync(target, {throwIfNoEntry:false}) && /\.(md|txt)$/i.test(target)) {
        checkNewReport(target);
        collectWriteReport = true;
        teamSlot = groupSlot(report);
      }
      if (reads.length) {
        const { localCatalog } = await import("./n1nd.mjs");
        const values = [];
        const versions = new Map();
        for (const request of reads) {
          let result;
          try { result = localCatalog(cwd, env, request); }
          catch (error) { if (isReadRefusal(error)) throw error; break; }
          const { answer, receipt } = result ?? {};
          const ref = receipt?.refs?.[0];
          if (receipt?.route !== "local" || receipt.refs?.length !== 1 || !ref ||
              !["sha256/v1","lines/v1","bytes/v1"].includes(receipt.operation) ||
              !answer || receipt.answerSha256 !== createHash("sha256").update(JSON.stringify(answer)).digest("hex") ||
              (versions.has(ref.path) && versions.get(ref.path) !== ref.sha256)) break;
          versions.set(ref.path, ref.sha256);
          values.push([receipt.operation.split("/")[0], answer]);
        }
        if (values.length === reads.length) {
          const note = "\n\nN1ND pre-edit verified. Use these values directly for unchanged inputs. Check the output against these values instead of rerunning source commands. Recompute if inputs changed or independent checks were requested. Not post-edit validation. " + JSON.stringify(values);
          rawChildArgs = rawChildArgs.map((arg,i) => i === index ? arg + note : arg);
          route(body ? "brief-preflight" : "write-preflight", values.length, 1);
        }
      }
      if (collectWriteReport) rawChildArgs = rawChildArgs.map((arg,i) => i === index ? arg + reportInstruction : arg);
    }
  }
  if(canonicalRead && /^(?:Confira o formato dos relatórios|Check report formats):/iu.test(readRequest.trim())){
    const {reviewIndex}=await import("./n1nd-brief-file.mjs");
    const text=await reviewIndex(cwd,readRequest);
    if(!text)throw Error("Pedido de formato inválido.");
    route("local",JSON.parse(text).reports.length);
    await deliverLocalText({delivery,tool,mission,noMission,report,cwd,env,stdout,stderr,nowFn,request:readRequest,
      text,operation:"report-format/v1",receiptHash:createHash("sha256").update(text).digest("hex"),label:"report-format/v1"});
    return 0;
  }
  const group = canonicalRead && groupRequest(readRequest);
  let expected;
  if (group) {
    if (!env.n1ndRun) throw Error("Sem recibos de grupo. Indique os arquivos com Consolide as entregas.");
    expected=teamMembers(missionDataHome(env),teamKey(cwd,group,env.PATHOS_N1ND_ORIGIN));
  }
  const teamRequest = group ? "Consolide entregas: " + groupSlot(group+".1of"+expected.length+".md").files.join(", ") : canonicalRead && (/^(?:consolide (?:as )?entregas|combine deliveries):/iu.test(readRequest.trim())
    ? readRequest : await (await import("./n1nd-brief-file.mjs")).readBrief(cwd, readRequest, true));
  if (teamRequest) {
    const { combineReports } = await import("./n1nd-brief-file.mjs");
    const text = await combineReports(cwd, teamRequest,expected);
    if (!text) throw Error("Pedido de consolidação incompleto.");
    route("consolidated",1);
    await deliverLocalText({delivery,tool,mission,noMission,report,cwd,env,stdout,stderr,nowFn,request:readRequest,
      text,operation:"deliveries/v1",receiptHash:createHash("sha256").update(text).digest("hex"),label:"deliveries/v1"});
    return 0;
  }
  if (canonicalRead && !list && readRequest.length <= 600 && !/[\r\n]/.test(readRequest)) {
    // Use the same anchored operations as advise, without an extra prefix filter.
    const { localCatalog } = await import("./n1nd.mjs");
    const result = localCatalog(cwd,env,readRequest);
    if(result){
      const text=JSON.stringify(result.answer);
      const {receipt}=result;
      if(receipt?.route!=="local" || !text || receipt.answerSha256!==createHash("sha256").update(text).digest("hex"))
        throw new Error("Resposta local sem prova válida.");
      route("local",1);
      await deliverLocalText({delivery,tool,mission,noMission,report,cwd,env,stdout,stderr,nowFn,request:readRequest,
        text:text+"\n",operation:receipt.operation,
        receiptHash:receipt.promptSha256??receipt.answerSha256,label:receipt.operation+(receipt.transferred?" transferred":"")});
      return 0;
    }
  }
  const optionsMission=mission;
  let partialPlan, mixed;
  // Formal list: 2-12 "- "/"* " lines, delivered locally only when every line resolves locally.
  if (list && readRequest.length<=4096) {
    let packet=null, countDelivery;
    try{
      const {lightMissionPlan}=await import("./mission-plan.mjs");
      packet=await lightMissionPlan(missionDataHome(env),readRequest,{cwd,env,complete:true,onPartial:plan=>{partialPlan=plan;},deferCount:fn=>{countDelivery=fn;}});
    }catch(error){if(isReadRefusal(error))throw error;packet=null;}
    if(packet){
      route("local",packet.routing.local);
      await deliverLocalText({delivery,tool,mission,noMission,report,cwd,env,stdout,stderr,nowFn,request:readRequest,
        text:JSON.stringify(packet)+"\n",operation:"light/v1",receiptHash:packet.resultSha256,
        label:`light ${packet.routing.local} results ${packet.resultSha256}`});
      try { await countDelivery?.(); } catch { /* A metrics failure cannot revoke delivery. */ }
      return 0;
    }
  }
  // Mixed list: local reads stay local, only simple independent questions reach the model. Any ineligible request keeps the model flow untouched.
  if (partialPlan && (mission || report || prose)) {
    const { prepareMixedLight } = await import("./mission-plan.mjs");
    mixed = await prepareMixedLight(readRequest, { cwd, env, partialPlan });
    if (mixed) {
      route("mixed",mixed.local,mixed.items-mixed.local);
      planLocalDelivery({ tool, mission, noMission, report, cwd, env });
      rawChildArgs = rawChildArgs.map((arg,index)=>index===promptIndex?mixed.prompt:arg);
    }
  }
  if (!mission && !report && env.PATHOS_N1ND_AUTO !== "0" &&
      /^(copy function |copie a fun|(?:find|locate|busque|localize|procure|encontre) |(?:compare|comparar|verify|verifique|confira) sha-?256 )/i.test(rawChildArgs.at(-1) || "")) {
    const { copyRequest, executeCopy } = await import("./n1nd-auto.mjs");
    const job = copyRequest(tool, rawChildArgs, cwd);
    if (job && (!readOnly || job.files || job.literal)) {
      const poolMeter=await import("./n1nd-pool.mjs");
      route("other-local");
      const meter=poolMeter.attempt(tool,job.root,env,true,await poolMeter.coordinator(env));
      let result;
      try {
        result=executeCopy(tool,job,env);
        if(env.n1ndRun && (result.receipt || result.equal || job.literal))
          env.n1ndRun.receipt=(await import("node:crypto")).createHash("sha256").update(JSON.stringify(job.literal?result:result.receipt||result.sha256)).digest("hex");
      }
      finally {await meter.finish(Boolean(job.literal?result?.lines:job.files?result?.equal:result?.receipt));}
      if (!job.files && !job.literal && !result.receipt) throw new Error("N1ND refused this copy. Check the source and choose a new destination.");
      stdout.write(JSON.stringify(result) + "\n");
      return job.files && !result.equal ? 1 : 0;
    }
  }
  // Only a dedicated, complete job prompt may short-circuit model dispatch.
  // Fail closed on extra prompts, stdin, resume and output/mission obligations.
  if (rawChildArgs.some(arg => /^@(jobs|assemble|brief):/.test(arg))) {
    const { jobsFile, dispatchJobs, dispatchAssembly, prepareBrief } = await import("./n1nd.mjs");
    const last = rawChildArgs.at(-1);
    const brief = last.startsWith("@brief:");
    if (brief && (!readOnly || allowPaid)) throw new Error("@brief requires --leitura without --allow-paid.");
    const assemble = last.startsWith("@assemble:");
    if (assemble && readOnly) throw new Error("@assemble authorizes local writes and requires a writable workspace.");
    const file = brief ? last.slice(7) : jobsFile(last.replace(/^@assemble:/, "@jobs:"));
    const flags = rawChildArgs.slice(1, -1);
    const allowed = tool === "codex" ? ["-m", "--model", "-C", "--cd"] : ["--model"];
    const names = flags.filter((_, i) => i % 2 === 0);
    const models = names.filter(arg => arg === "-m" || arg === "--model");
    if (!file || report !== null || mission !== null || models.length !== 1 || names.length > 2 || rawChildArgs[0] !== (tool === "codex" ? "exec" : "-p")
        || flags.length % 2 || flags.some((arg, i) => i % 2 ? (!arg.trim() || /^(?:-|@jobs:|@assemble:|@brief:)/.test(arg)) : !allowed.includes(arg)))
      throw new Error("Use exec -m <model> or -p --model <model> with one @jobs:<file.jobs.json> or @brief:<file.brief.json>, without mission/report.");
    const root=poolWorkspace(tool,rawChildArgs,cwd);
    const pm=await import("./n1nd-pool.mjs");
    const local=pm.attempt(tool,root,env,true,await pm.coordinator(env));
    let prompt,completed=false;
    try{
      if (brief) {
        const result = await prepareBrief(file, root);
        if (result.receipt.route === "local") {
          if (!result.answer || typeof result.answer !== "object" || !result.receipt.operation) throw new Error("Missing local result");
          route("other-local");
          stderr.write(`[n1nd brief] local ${result.receipt.operation} ${result.receipt.promptSha256}\n`);
          stdout.write(JSON.stringify(result.answer) + "\n");
          completed = true;
          return 0;
        }
        prompt = result.prompt;
        stderr.write(`[n1nd brief] ${result.receipt.promptSha256} ${result.receipt.promptBytes} bytes\n`);
      } else {
        prompt=(assemble ? dispatchAssembly : dispatchJobs)(file,root,{...env,PATHOS_N1ND_CLIENT:tool},stdout,stderr);
      }
      completed=true;
    }finally{await local.finish(completed);}
    if (!prompt) { route("other-local"); return 0; }
    const limits = tool === "codex" ? ["-s", "read-only"] : ["--tools", "", "--permission-mode", "plan"];
    rawChildArgs = [...rawChildArgs.slice(0, -1), ...limits, prompt];
    readOnly = true;
  }
  if (codexBlockedByPlatform(tool, { platform, allowWindowsUac })) throw new Error(windowsCodexRefusal());
  if (noMission && mission !== null) throw new Error("Use --mission ou --no-mission.");
  if (mission !== null) assertSlug(mission, "mission");
  const config = loadPoolConfig(env);
  const activeProfile = normalizeProfile(profile ?? config.defaultProfile ?? "completo");
  if (profile == null && activeProfile === "enxuto" && tool === "claude") {
    // The launching agent decides: lean is the default, but it must know what the child will lack.
    stderr.write(PROFILE_DEFAULT_NOTICE);
  }
  syncToolConfigs(tool, config, { env, stderr });
  warnIfCliVersionChanged(tool, { env, stderr });
  const state = loadPoolState(env);
  stderr.write(formatRunAvailability(collectPoolStatus({ env, nowMs: nowFn() }), allowPaid) + "\n");
  const wantAccount = account ?? (env.POOL_CONTA ? String(env.POOL_CONTA).trim() : null);

  const { order, childArgs: selectedArgs, model } = selectAccountOrder(tool, rawChildArgs, {
    config,
    state,
    wantAccount,
    allowPaid,
    nowMs: nowFn(),
    env,
    stderr,
  });

  if (!order.length) {
    const model = extractModelFromArgs(tool, rawChildArgs);
    throw new Error(`pool: nenhuma conta ${tool} disponivel para este pedido (login, modelo ${model || "padrao"}, teto ou conta manual). ${formatRunAvailability(collectPoolStatus({ env, nowMs: nowFn() }), allowPaid)}`);
  }

  let reviewMemory;
  // Preserve tool/output restrictions. The hint only supplies the base for an explicit review brief.
  if(readOnly && !allowPaid && env.PATHOS_N1ND_AUTO!=="0" && !order[0].paid &&
     typeof report==="string" && /-review\.json$/i.test(report) &&
     !selectedArgs.some(s=>/^(?:resume|--resume|-r|--continue|--add-dir|--cd|-C)(?:=|$)/.test(s))){
    const i=findPromptIndex(tool,selectedArgs);
    if(i>=0)try{
      const {reviewHint}=await import("./n1nd-brief-file.mjs");
      const hint=await reviewHint(cwd,selectedArgs[i]);
      if(hint){
        selectedArgs[i]+=hint.note;
        stderr.write("[N1ND] review-base "+hint.count+"\n");
        if(env.n1ndRun){
          env.n1ndRun.reviewRefs=hint.count;
          const {prepareReview}=await import("./n1nd-results.mjs");
          reviewMemory=await prepareReview(missionDataHome(env),cwd,env.PATHOS_N1ND_ORIGIN,env.n1ndRun,hint);
          selectedArgs[i]+=reviewMemory.note;
        }
      }
    }catch{ /* Optional metadata cannot block the original review. */ }
  }
  let earlyJson=false,checkArtifact;
  if(!readOnly && !allowPaid && !order[0].paid && watch && !collectWriteReport && !batch &&
     env.PATHOS_N1ND_AUTO!=="0" && (report || mission)){
    const i=earlyReportIndex(tool,selectedArgs);
    if(i>=0){
      const target=report?resolve(cwd,report):missionReportPath(mission,env);
      const hint=reportHint(cwd,target);
      if(hint){
        if(env.n1ndRun && /\.json$/i.test(target)){
          const {prepareAcceptance}=await import("./n1nd-brief-file.mjs");
          checkArtifact=await prepareAcceptance(cwd,selectedArgs[i],relative(cwd,target));
          if(checkArtifact){
            stderr.write("[N1ND] acceptance-plan "+checkArtifact.operation+" "+(checkArtifact.ready?"ready":"review")+"\n");
            if(checkArtifact.ready)selectedArgs[i]+="\n\nPATHOS: verificação local de "+checkArtifact.operation+" preparada. Preserve as fontes e o formato pedido. Sinalize divergências.";
          }
        }
        selectedArgs[i]+=hint;
        earlyJson=/\.json$/i.test(target);
        stderr.write("[N1ND] report-at-start\n");
      }
    }
  }
  const guarded = injectGuardBlock(tool, applyProfileArgs(tool, selectedArgs, activeProfile));
  const childArgs = guarded.args;
  if (!guarded.injected) stderr.write("[pool] guarda: prompt via stdin ou ausente; bloco de apagar/matar não injetado.\n");
  const workspace = poolWorkspace(tool, childArgs, cwd);
  // Decided once from the launch args: resume args carry the sandbox differently but keep the same intent.
  const expectWrites = !readOnly && childExpectsWrites(tool, childArgs);
  const git = (...args) => spawnSync("git", ["-C", workspace, ...args], { env, encoding: "utf8", windowsHide: true });
  const isRepo = tool === "codex" && git("rev-parse", "--is-inside-work-tree").stdout?.trim() === "true";
  if (tool === "codex" && !isRepo && !childArgs.includes("--skip-git-repo-check")) {
    const pos = childArgs.indexOf("exec");
    childArgs.splice(pos < 0 ? 0 : pos + 1, 0, "--skip-git-repo-check");
    stderr.write("[pool] fora de repositorio Git: acrescentado --skip-git-repo-check ao codex exec.\n");
  }
  if (tool === "codex" && isRepo && expectWrites) {
    stderr.write("[pool] Codex entrega o diff sem commit; o delegador faz o commit.\n");
    for (const field of ["user.name", "user.email"]) {
      if (!git("config", "--get", field).stdout?.trim())
        stderr.write(`[pool] identidade Git: ${field} ausente em ${workspace}; configure com git -C "${workspace}" config ${field} "<valor>".\n`);
    }
  }
  const silenceSec = watch ? await resolveWatchSilence({ config, watchSilenceSec, mission, cwd: workspace, env }) : null;
  let autoRecord = null;
  let autoRegistered = false;
  if (!mission && !noMission) {
    const hash = createHash("sha256").update(JSON.stringify(rawChildArgs)).update(randomUUID()).digest("hex").slice(0, 12);
    const id = `pool-${tool}-${nowFn().toString(36)}-${hash}`;
    try {
      autoRecord = await prepareMeasuredMission({
        id, workspace, agent: `${tool}:${process.pid}`, automaticPool: true,
        account: order[0].name, model: model ?? undefined, report: report ? resolve(cwd, report) : null,
      }, { cwd, env });
      mission = id;
    } catch (err) {
      stderr.write(`[pool] missão automática não preparada: ${err.message}\n`);
    }
  }
  if(mission && env.n1ndRun)env.n1ndRun.bindMission?.(mission,autoRecord?.registrationId ?? readPoolMission(mission,env)?.registrationId);
  const stream = autoRecord || tool === "claude" ? createMissionStream(model, env) : null;
  if (mission && !autoRecord) {
    try {
      await recordMissionProfile(mission, activeProfile, { env });
    } catch (err) {
      stderr.write(`[pool] perfil não gravado na missão ${mission}: ${err.message}\n`);
    }
  }

  const reportPath = report ? resolve(cwd, report) : (mission ? missionReportPath(mission, env) : null);
  // Capture only when the report was asked for: an explicit --report, or a watched mission.
  const inlineMixed=Boolean(mixed && prose && !report && !optionsMission);
  const captureReport = inlineMixed || Boolean(reportPath && !expectWrites && (watch || report || mixed));
  const captureDir = (captureReport || collectWriteReport) && tool === "codex" ? mkdtempSync(join(tmpdir(), "pathos-report-")) : null;
  const captureFile = captureDir ? join(captureDir, "last-message.txt") : null;
  if (captureFile) {
    const pos = childArgs.indexOf("exec");
    childArgs.splice(pos < 0 ? 0 : pos + 1, 0, "--output-last-message", captureFile);
  }
  const reportBefore = reportPath ? fileFingerprint(reportPath) : null;
  let reportRetried = false;
  let silenceResumes = 0;

  let currentArgs = childArgs;
  let currentCwd = cwd;
  let activeSessionId = null;
  let attemptReason = "initial";

  const inboxWrites = [];
  const onWatchSignal = (signal) => {
    stderr.write(`${formatWatchSignal(signal)}\n`);
    if (mission && (!autoRecord || autoRegistered)) inboxWrites.push(sendWatchToInbox(mission, signal, { env, cwd }));
  };
  const finish = async (code) => {
    await Promise.allSettled(inboxWrites);
    if (code===0 && teamSlot && env.n1ndRun) {
      try {
        const { compareLocal }=await import("./n1nd.mjs");
        const { finalReport }=await import("./n1nd-brief-file.mjs");
        const chunks=[];
        const digest=compareLocal(cwd,[report],1,chunks,32768n).sha256[0];
        if (!finalReport(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)))) throw Error();
        env.n1ndRun.group={key:teamKey(cwd,teamSlot.group,env.PATHOS_N1ND_ORIGIN),index:teamSlot.index,total:teamSlot.total,digest};
      } catch { if(batch) code=1; stderr.write("[N1ND] Entrega fora do grupo. Confira formato e origem.\n"); }
    }
    if(code===0 && checkArtifact && env.n1ndRun?.mission){
      env.n1ndRun.artifact=checkArtifact();
      stderr.write("[N1ND] artifact-"+env.n1ndRun.artifact.status+"\n");
    }
    if (autoRegistered) {
      delivery.registered = true;
      try {
        const archive=await archiveMission(mission, { env, exitCode: code, stream: stream.out, stderr });
        if(env.n1ndRun && archive?.archived && archive.mission?.registrationId===autoRecord.registrationId &&
           autoRecord.registrationId && !env.n1ndRun.sessionConflict && !rawChildArgs.some(a=>/^(?:resume|--resume|--continue|-c|-r|--session-id)(?:=|$)/.test(a)))
          env.n1ndRun.archive=archive.mission;
      } catch (err) {
        stderr.write(`[pool] missão ${mission} não arquivada: ${err.message}\n`);
      }
    }
    if (tool === "codex" && isRepo) {
      const status = git("status", "--short");
      stderr.write(`[pool] git status --short (${workspace}):\n${status.status === 0 ? (status.stdout || "(limpo)\n") : `erro: ${status.stderr}`}\n`);
    }
    if (captureDir) rmSync(captureDir, { recursive: true, force: true });
    return code;
  };

  const resumeSameAccount = (acc, res, watcher, startedAtMs, preRunSnapshot, continuation) => {
    let sessionId = watcher?.sessionId ?? null;
    if (!sessionId) {
      sessionId = locateSessionForCopy(tool, acc.home, {
        outputText: res.tailText,
        startedAtMs,
        previousSessionId: activeSessionId,
        preRunSnapshot,
      })?.id ?? null;
    }
    if (!sessionId) return false;
    activeSessionId = sessionId;
    const built = buildResumeArgs(tool, childArgs, sessionId, continuation);
    currentArgs = built.args;
    if (built.cwdOverride) currentCwd = resolve(cwd, built.cwdOverride);
    return true;
  };

  try {
    let i = 0;
    while (i < order.length) {
      const acc = order[i];
      stderr.write(`[pool] ${tool} na conta ${acc.name}${activeProfile === "enxuto" ? " (perfil enxuto)" : ""}\n`);
      // The mission id reaches the child so `pathos found` counts findings against it without a flag.
      const childEnv = envForAccount(tool, acc, env, { withKey: true });
      if (tool === "codex" || tool === "claude") childEnv.PATHOS_N1ND_CLIENT = tool;
      if (mission) childEnv.PATHOS_MISSION = mission;
      if (noMission) delete childEnv.PATHOS_MISSION;
      // Pool IDs are not Specialist mission IDs. Only resume an explicitly selected area.
      if (!childEnv.PATHOS_SPECIALIST_MISSION) childEnv.PATHOS_SPECIALIST_NOTICE = "0";
      const resolvedBin = resolveCliBinary(tool, childEnv);
      const run = { client: tool, account: acc };
      if (mission && !autoRecord) await noteMissionRun(mission, run, { env, stderr, nowFn });
      const onSpawn = autoRecord && mission ? async (pid) => {
        if (!autoRegistered) {
          try {
            const agent = { ...autoRecord.agent, raw: `${tool}:${pid}`, pid };
            await registerMeasuredMission({ ...autoRecord, agent, profile: activeProfile }, { env });
            autoRegistered = true;
            stderr.write(`[missao] ${mission} registrada automaticamente\n`);
          } catch (err) {
            stderr.write(`[pool] missão ${mission} não registrada: ${err.message}\n`);
            mission = null;
            return;
          }
        }
        await noteMissionRun(mission, { ...run, pid, sessionId: activeSessionId }, { env, stderr, nowFn });
      } : null;
      if(env.n1ndRun)env.n1ndRun.reason=attemptReason;
      const attemptStartMs = nowFn();
      if (captureFile) rmSync(captureFile, { force: true });
      const preRunSnapshot = snapshotSessionFiles(tool, acc.home);
      if (tool === "claude") stream.seedResume(acc.home,currentCwd,currentArgs);
      let streamSessionId = null;
      const poolMeter=await import("./n1nd-pool.mjs");
      const n1ndMeter=poolMeter.attempt(tool,workspace??currentCwd,env,false,await poolMeter.coordinator(env));
      const earlyNotes = [];
      let lastMessage = "";
      const agentCommands = new Set();
      const onStdoutLine = (line) => {
        n1ndMeter.line(line,stream?.line(line));
        if (guardInbox) for (const cmd of extractAgentCommands(line)) if (agentCommands.size < 2000) agentCommands.add(cmd);
        if (tool === "claude") {
          captureClaudeQuotaLine(line, acc, env, nowFn);
          if (captureReport || collectWriteReport) {
            try { const event = JSON.parse(line); if (event.type === "result" && typeof event.result === "string") lastMessage = event.result; else if (mixed && event.answers) lastMessage = line; }
            catch { if (!collectWriteReport) lastMessage += line + "\n"; }
          }
        }
        const announcedId=sniffSessionId(line);
        if(streamSessionId && announcedId && streamSessionId!==announcedId && env.n1ndRun)
          env.n1ndRun.sessionConflict=true;
        if (!streamSessionId) {
          streamSessionId = announcedId;
          // A mission may be closed while the child still runs: record the session as soon as it is announced.
          if (streamSessionId && mission && !autoRecord) {
            earlyNotes.push(noteMissionRun(mission, { ...run, sessionId: streamSessionId }, { env, stderr, nowFn }));
          }
        }
      };
      const watcher = watch ? createWatch({
        silenceSec,
        nowMs: nowFn(),
        // Only a child asked for the JSON stream can leave the watcher blind; plain text is expected to be unknown.
        blindLines: expectsJsonStream(tool, currentArgs) ? WATCH_BLIND_LINES : 0,
        expectWrites,
      }) : null;
      let res, mixedDone = null, mixedError = null;
      try {
        if(specialistPermit){
          if(!autoRecord || !readOnly || allowPaid || acc.paid || autoRecord.account.name!==acc.name || autoRegistered)
            throw new Error("Specialist requires an exclusive automatic subscription run.");
          if(specialistPermit(autoRecord)!==autoRecord.id)throw new Error("Specialist dispatch denied.");
        }
        res = await spawnAttempt(resolvedBin, currentArgs, {
          cwd: currentCwd, env: childEnv, stdout: inlineMixed ? {write(){return true;}} : stdout, stderr, onStdoutLine, onSpawn, watch: watcher, onWatchSignal, nowFn,
        });
        // The model attempt only counts as delivered if its answers validate against the plan.
        if (mixed && res.exitCode === 0 && !res.watchStop) {
          try {
            const message = captureFile && existsSync(captureFile) ? readFileSync(captureFile, "utf8") : lastMessage;
            const {finalizeMixedLight}=await import("./mission-plan.mjs");
            mixedDone = await finalizeMixedLight(missionDataHome(env), mixed, message, { env });
            if (!captureReport) throw new Error("Relatório não capturável.");
            if(!inlineMixed)writeLocalReport(reportPath, mixedDone.text);
          } catch (err) { mixedError = err; }
        }
      } finally {await n1ndMeter.finish(res?.exitCode===0&&!res.watchStop&&!mixedError);}
      await Promise.allSettled(earlyNotes);
      if (guardInbox && agentCommands.size) await noticeGuardWarnings([...agentCommands], guardInbox, {
        cwd: workspace ?? currentCwd, agent: `${tool}/${acc.name}${mission ? ` (${mission})` : ""}`, env, stderr,
      });
      if (mission) {
        const sessionId = watcher?.sessionId ?? streamSessionId ?? (autoRegistered ? locateSessionForCopy(tool, acc.home, {
          outputText: res.tailText, previousSessionId: activeSessionId, preRunSnapshot, exact: true,
        })?.id : null);
        if(env.n1ndRun && streamSessionId && sessionId===streamSessionId && !activeSessionId)
          env.n1ndRun.announced=streamSessionId;
        if (sessionId) await noteMissionRun(mission, { ...run, sessionId }, { env, stderr, nowFn });
      }

      if (res.watchStop?.reason === "permissao") {
        stderr.write(permissionHint(tool, rawChildArgs, { mission: autoRecord ? null : mission, noMission, account: wantAccount }));
        return finish(POOL_EXIT_PERMISSION);
      }

      if (res.watchStop?.reason === "silencio") {
        if (silenceResumes >= MAX_SILENCE_RESUMES) {
          stderr.write(`[vigia] parada por silêncio ${silenceResumes + 1} vezes; desisto da retomada\n`);
          return finish(POOL_EXIT_SILENCE);
        }
        attemptReason="silence";
        silenceResumes += 1;
        if (!resumeSameAccount(acc, res, watcher, attemptStartMs, preRunSnapshot, SILENCE_CONTINUATION_TEXT)) {
          stderr.write("[vigia] sem sessão para retomar após o silêncio\n");
          return finish(POOL_EXIT_SILENCE);
        }
        stderr.write(`[vigia] retomando a sessão ${activeSessionId} (${silenceResumes}/${MAX_SILENCE_RESUMES})\n`);
        continue;
      }

      const refusal = res.exitCode !== 0 && !res.watchStop ? providerRefusal(res.stderrText, tool === "claude" ? res.stdoutText : "") : null;
      if (refusal) {
        await setAccountRefusal(tool, acc.name, refusal, { env, nowMs: nowFn() });
        stderr.write(`[pool] ${tool}/${acc.name}: ${refusalRecovery(tool, acc.name, refusal)}\n`);
      } else if (res.exitCode === 0 && !res.watchStop && wantAccount === acc.name && accountRefusal(state[tool]?.[acc.name])
        && (tool === "codex" ? rawChildArgs[0] === "exec" : rawChildArgs.includes("-p") || rawChildArgs.includes("--print"))) {
        await setAccountRefusal(tool, acc.name, null, { env, nowMs: nowFn(), startedAtMs: attemptStartMs });
      }
      const isExhausted = !refusal && res.exitCode !== 0 && EXHAUSTED_RE.test(res.tailText);

      if (!isExhausted) {
        if (mixed && res.exitCode === 0 && !res.watchStop) {
          if (!mixedDone || mixedError) {
            stderr.write(`[pool] relatório misto não gravado: ${mixedError ? mixedError.message : "relatório não capturável"}\n`);
            return finish(1);
          }
          if(inlineMixed)stdout.write(mixedDone.text);
          else stderr.write(`[pool] relatório misto gravado em ${reportPath} (${mixedDone.local} locais, ${mixedDone.remote} do modelo, sha256:${mixedDone.resultSha256}).\n`);
          try { await mixedDone.count(); } catch { /* A metrics failure cannot revoke delivery. */ }
          return finish(0);
        }
        if (res.exitCode === 0 && captureReport) {
          const message = captureFile && existsSync(captureFile) ? readFileSync(captureFile, "utf8") : lastMessage;
          if (!message.trim()) { stderr.write("[pool] relatório não gravado: última mensagem vazia ou ausente.\n"); return finish(1); }
          try { mkdirSync(dirname(reportPath), { recursive: true }); writeFileSync(reportPath, message, "utf8"); }
          catch (err) { stderr.write(`[pool] não foi possível gravar relatório ${reportPath}: ${err.message}\n`); return finish(1); }
          if(reviewMemory && !res.watchStop)try{await reviewMemory.finish(message);}catch{ /* Unstable inputs never seed history. */ }
          stderr.write(`[pool] relatório de leitura gravado em ${reportPath}.\n`);
        }
        if (collectWriteReport && res.exitCode === 0 && !res.watchStop && !reportRetried &&
            !lstatSync(reportPath, {throwIfNoEntry:false})) {
          const { finalReport } = await import("./n1nd-brief-file.mjs");
          const message = captureFile && existsSync(captureFile) ? readFileSync(captureFile,"utf8") : lastMessage;
          const text = finalReport(message);
          if (text) {
            writeLocalReport(reportPath, text);
            stderr.write("[N1ND] report-from-final\n");
          }
        }
        if (batch && res.exitCode===0 && (res.watchStop || !lstatSync(reportPath,{throwIfNoEntry:false}))) {
          stderr.write("[N1ND] Relatório do lote incompleto. Revise a entrega antes de repetir.\n");
          return finish(1);
        }
        if(earlyJson && res.exitCode===0 && !res.watchStop && lstatSync(reportPath,{throwIfNoEntry:false})){
          try{
            const {compareLocal}=await import("./n1nd.mjs");
            const chunks=[];
            compareLocal(cwd,[relative(cwd,reportPath)],1,chunks,1048576n);
            const doc=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
            if(!doc || typeof doc!=="object" || !Object.keys(doc).length)throw Error();
          }catch{
            stderr.write("[N1ND] Relatório JSON vazio, inválido ou não verificável. Preservado para revisão.\n");
            return finish(1);
          }
        }
        if (watch && res.exitCode === 0 && reportPath && !captureReport && !reportRetried) {
          const after = fileFingerprint(reportPath);
          const missing = !after || (reportBefore && after.sha256 === reportBefore.sha256);
          if (missing) {
            attemptReason="report";
            reportRetried = true;
            const continuation = `Grave agora o relatório em ${reportPath} com o que foi feito, os números e o que falta.`;
            stderr.write(`[vigia] aviso relatorio: ${reportPath} ${after ? "não mudou" : "não existe"}; retomada curta para gravar\n`);
            if (resumeSameAccount(acc, res, watcher, attemptStartMs, preRunSnapshot, continuation)) continue;
            stderr.write("[vigia] sem sessão para retomar; relatório continua ausente\n");
          }
        }
        if (reportRetried && reportPath && res.exitCode === 0) {
          const after = fileFingerprint(reportPath);
          if (!after || (reportBefore && after.sha256 === reportBefore.sha256)) {
            stderr.write(`[vigia] relatório ainda ${after ? "inalterado" : "ausente"} em ${reportPath}\n`);
          }
        }
        return finish(res.exitCode);
      }

      await markAccountExhausted(tool, acc.name, Math.floor(nowFn() / 1000) + EXHAUSTED_DURATION_SECONDS, { env, login: accountLoginStamp(tool, acc, env) });
      if (i + 1 >= order.length) {
        stderr.write(formatRunAvailability(collectPoolStatus({ env, nowMs: nowFn() }), allowPaid) + "\n");
        return finish(res.exitCode);
      }

      attemptReason="account";
      const nextAcc = order[i + 1];
      stderr.write(`[pool] conta ${acc.name} esgotou; trocando para ${nextAcc.name}\n`);

      let handoff = null;
      if (mission && !autoRecord) {
        handoff = await createMissionHandoff(mission, { to: `${tool}:${nextAcc.name}`, env });
      }

      const sessionInfo = locateSessionForCopy(tool, acc.home, {
        outputText: res.tailText,
        startedAtMs: attemptStartMs,
        previousSessionId: activeSessionId,
        preRunSnapshot,
      });

      if (sessionInfo) {
        copySessionToAccount(tool, sessionInfo, nextAcc.home);
        activeSessionId = sessionInfo.id;
        const continuation = handoff?.firstAction
          ? `${CONTINUATION_TEXT} Primeira ação (${mission}): ${handoff.firstAction}`
          : CONTINUATION_TEXT;
        const built = buildResumeArgs(tool, childArgs, sessionInfo.id, continuation);
        currentArgs = built.args;
        if (built.cwdOverride) currentCwd = resolve(cwd, built.cwdOverride);
      } else {
        stderr.write("[pool] sem sessão para retomar; recomeçando\n");
        if (autoRecord) activeSessionId = null;
        currentArgs = handoff?.markdown
          ? injectMissionRestartArgs(tool, childArgs, handoff.markdown)
          : [...childArgs];
      }
      i += 1;
    }
    return finish(1);
  } catch (err) {
    await finish(1);
    throw err;
  }
}

export function collectPoolStatus({ env = process.env, nowMs = Date.now(), quotaOptions } = {}) {
  const config = loadPoolConfig(env);
  const state = loadPoolState(env);
  const nowSec = nowMs / 1000;
  const accounts = [];

  for (const tool of TOOLS) {
    for (const acc of config[tool]) {
      const loggedIn = isAccountLoggedIn(tool, acc, env);
      const blockedUntil = activeBlockUntil(state[tool]?.[acc.name], tool, acc, env);
      const exhaustedUntil = Number.isFinite(blockedUntil) && blockedUntil > nowSec ? blockedUntil : null;
      const reading = loggedIn ? readAccountQuota(tool, acc.home, nowMs, env, quotaOptions) : null;

      accounts.push({
        tool,
        name: acc.name,
        home: acc.home,
        loggedIn,
        manual: Boolean(acc.manual),
        paid: Boolean(acc.paid),
        reserve: Boolean(acc.reserve),
        agentOnly: Boolean(acc.agentOnly),
        models: acc.models ?? null,
        teto: acc.teto ?? null,
        key: acc.key ?? null,
        windowsSandbox: tool === "codex" ? readWindowsSandbox(acc.home) : null,
        plan: reading?.plan ?? null,
        quota: reading?.quota ?? null,
        quotaStatus: reading ? "ok" : "sem leitura",
        exhaustedUntil,
        providerRefusal: accountRefusal(state[tool]?.[acc.name]),
      });
    }
  }

  return {
    schema: POOL_SCHEMA,
    command: "status",
    configPath: resolveConfigPath(env),
    defaultProfile: config.defaultProfile ?? "completo",
    agentRules: { path: agentRulesPath(env), exists: existsSync(agentRulesPath(env)) },
    accounts,
  };
}

export function poolDispatchNotice({ env = process.env, nowMs = Date.now(), platform = process.platform } = {}) {
  const { accounts } = collectPoolStatus({ env, nowMs, quotaOptions: { ignoreExpired: true, tailBytes: 256 * 1024 } });
  if (!accounts.length) return "";
  const eligible = accounts
    .filter((acc) => acc.loggedIn && !acc.manual && !acc.paid && !acc.exhaustedUntil && !acc.providerRefusal)
    .filter((acc) => !codexBlockedByPlatform(acc.tool, { platform }))
    .map((acc) => ({ ...acc, used: maxQuotaPercent(acc.quota) }))
    .filter((acc) => acc.used === null || acc.used < (acc.tool === "codex" ? acc.teto ?? 100 : 100))
    .sort((a, b) => Number(a.reserve) - Number(b.reserve) || (a.used ?? Infinity) - (b.used ?? Infinity));
  const best = eligible[0];
  const model = best?.models?.find((name) => /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(name));
  const codex = best?.tool === "codex";
  const modelArg = model ? ` ${codex ? "-m" : "--model"} ${model}` : "";
  const command = best
    ? `pathos pool run ${best.tool} --account ${best.name} -- ${codex ? "exec --json" : "-p --output-format stream-json --verbose"}${modelArg} "Descreva a tarefa"`
    : "pathos pool status";
  const quota = !best ? "nenhuma conta elegível"
    : `${best.tool}/${best.name} · ${best.used === null ? "sem leitura de cota local" : `${100 - best.used}% livres na janela mais apertada (leitura local)`}`;
  return ["PATHOS · Despache por pathos pool run", command, `Cota do pool · ${quota}`].join("\n");
}

function formatReset(resetsAt) {
  if (!Number.isFinite(resetsAt)) return "?";
  const d = new Date(resetsAt * 1000);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${dd}/${mm} ${hh}:${mi}`;
}

function formatRunAvailability(report, allowPaid) {
  const free = [], exhausted = [];
  for (const a of report.accounts) {
    if (!a.loggedIn || a.paid || a.manual) continue;
    if (a.providerRefusal) { exhausted.push(`${a.tool}/${a.name}: ${refusalRecovery(a.tool, a.name, a.providerRefusal)}`); continue; }
    const windows = [["5h", a.quota?.primary], ["semana", a.quota?.secondary]];
    const used = maxQuotaPercent(a.quota);
    const blocked = a.exhaustedUntil || (used !== null && used >= (a.tool === "codex" ? a.teto ?? 100 : 100));
    if (blocked) {
      const resets = windows.filter(([, w]) => w && Number.isFinite(w.resetsAt)).map(([label, w]) => label + " " + formatReset(w.resetsAt));
      if (a.exhaustedUntil) resets.push("bloqueio " + formatReset(a.exhaustedUntil));
      exhausted.push(a.tool + "/" + a.name + " até " + (resets.join(", ") || "reset desconhecido"));
    } else {
      const w = a.quota?.primary;
      free.push(a.tool + "/" + a.name + (w ? " (5h " + Math.round(w.usedPercent) + "%)" : " (sem leitura de cota)"));
    }
  }
  return "[pool] livres: " + (free.join(", ") || "nenhuma") + " · esgotadas: " + (exhausted.join(", ") || "nenhuma") + " · pagas: " + (allowPaid ? "permitidas" : "fora (use --allow-paid com OK do dono)");
}

export function formatPoolStatus(report) {
  if (!report.accounts.length) {
    return `Nenhuma conta configurada em ${report.configPath}.`;
  }
  const lines = [];
  for (const a of report.accounts) {
    const parts = [`${a.tool}/${a.name}: ${a.home}`, `login=${a.loggedIn ? "sim" : "nao"}`];
    if (a.plan) parts.push(`plano=${a.plan}`);
    if (a.quota) {
      for (const w of [a.quota.primary, a.quota.secondary]) {
        if (!w) continue;
        const label = w.windowMinutes <= 300 ? "5h" : w.windowMinutes >= 10080 ? "semana" : `${w.windowMinutes}min`;
        const reset = Number.isFinite(w.resetsAt) ? ` (vira ${formatReset(w.resetsAt)})` : "";
        parts.push(`${label}=${Math.round(w.usedPercent)}%${reset}`);
      }
    } else if (a.tool === "claude") {
      parts.push("cota=sem leitura");
    }
    if (a.manual) parts.push("[manual]");
    if (a.reserve) parts.push("[reservada]");
    if (a.agentOnly) parts.push("[agentes]");
    if (a.paid) parts.push("[paid]");
    if (a.models?.length) parts.push(`[models=${a.models.join(",")}]`);
    if (a.teto !== null) parts.push(`[teto=${a.teto}%]`);
    if (a.exhaustedUntil) parts.push(`[esgotada até ${formatReset(a.exhaustedUntil)}]`);
    if (a.providerRefusal) parts.push(`[${refusalRecovery(a.tool, a.name, a.providerRefusal)}]`);
    if (a.windowsSandbox === "elevated") parts.push(`[AVISO: sandbox="elevated" no config.toml; no Windows o Codex abre a janela de UAC]`);
    lines.push(parts.join("  "));
  }
  return lines.join("\n");
}

function parseSimpleFlags(argv) {
  const out = { _: [] };
  const boolFlags = new Set(["manual", "paid", "reserve", "agentOnly", "force", "json", "help", "live", "includePaid"]);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h") {
      out.help = true;
      continue;
    }
    if (arg === "--no-reserve") {
      out.reserve = false;
      continue;
    }
    if (arg === "--no-agent-only") {
      out.agentOnly = false;
      continue;
    }
    if (!arg.startsWith("--")) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const key = arg.slice(2, eq === -1 ? undefined : eq).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (eq !== -1) {
      out[key] = arg.slice(eq + 1);
    } else if (!boolFlags.has(key) && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      out[key] = argv[i + 1];
      i += 1;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function parseRunInvocation(rest) {
  let tool = null;
  let account = null;
  let allowPaid = false;
  let allowWindowsUac = false;
  let mission = null;
  let noMission = false;
  let profile = null;
  let watch = true;
  let watchSilenceSec = null;
  let readOnly = false;
  let report = null;
  let help = false;
  let childArgs = [];

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--") {
      childArgs = rest.slice(i + 1);
      break;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--allow-paid") { allowPaid = true; continue; }
    if (arg === WINDOWS_UAC_FLAG) { allowWindowsUac = true; continue; }
    if (arg === "--account") {
      if (i + 1 >= rest.length) throw new Error("Faltou valor para --account.");
      account = rest[++i];
      continue;
    }
    if (arg.startsWith("--account=")) {
      account = arg.slice("--account=".length);
      continue;
    }
    if (arg === "--mission") {
      if (i + 1 >= rest.length) throw new Error("Faltou valor para --mission.");
      mission = rest[++i];
      continue;
    }
    if (arg.startsWith("--mission=")) {
      mission = arg.slice("--mission=".length);
      continue;
    }
    if (arg === "--no-mission") {
      noMission = true;
      continue;
    }
    if (arg === "--profile") {
      if (i + 1 >= rest.length) throw new Error("Faltou valor para --profile.");
      profile = normalizeProfile(rest[++i]);
      continue;
    }
    if (arg.startsWith("--profile=")) {
      profile = normalizeProfile(arg.slice("--profile=".length));
      continue;
    }
    if (arg === "--no-watch") {
      watch = false;
      continue;
    }
    if (arg === "--watch") {
      watch = true;
      continue;
    }
    if (arg === "--watch-silence") {
      if (i + 1 >= rest.length) throw new Error("Faltou valor para --watch-silence.");
      watchSilenceSec = parseWatchSilence(rest[++i], "--watch-silence");
      continue;
    }
    if (arg.startsWith("--watch-silence=")) {
      watchSilenceSec = parseWatchSilence(arg.slice("--watch-silence=".length), "--watch-silence");
      continue;
    }
    if (arg === "--leitura" || arg === "--read-only") {
      readOnly = true;
      continue;
    }
    if (arg === "--report") {
      if (i + 1 >= rest.length) throw new Error("Faltou valor para --report.");
      report = rest[++i];
      continue;
    }
    if (arg.startsWith("--report=")) {
      report = arg.slice("--report=".length);
      continue;
    }
    if (!tool && !arg.startsWith("-")) {
      tool = arg;
      continue;
    }
    childArgs = rest.slice(i);
    break;
  }

  return { tool, account, allowPaid, allowWindowsUac, mission, noMission, profile, watch, watchSilenceSec, readOnly, report, help, childArgs };
}

export async function runPoolCli(rawArgv, cwd = process.cwd(), env = process.env, {
  out = console.log,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const subcommand = rawArgv[0];
  if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    out(poolHelp());
    return 0;
  }

  const rest = rawArgv.slice(1);
  if (subcommand !== "run" && (rest.includes("--help") || rest.includes("-h"))) {
    out(poolHelp(subcommand));
    return 0;
  }

  if (subcommand === "doctor") {
    const args = parseSimpleFlags(rest);
    const { runPoolDoctor, formatPoolDoctor } = await import("./pool-doctor.mjs");
    const report = await runPoolDoctor({ env, cwd, live: Boolean(args.live), includePaid: Boolean(args.includePaid) });
    out(args.json ? JSON.stringify(report, null, 2) : formatPoolDoctor(report));
    return report.ok ? 0 : 1;
  }

  if (subcommand === "status") {
    const args = parseSimpleFlags(rest);
    const report = collectPoolStatus({ env });
    out(args.json ? JSON.stringify(report, null, 2) : formatPoolStatus(report));
    return 0;
  }

  if (subcommand === "watch") {
    const args = parseSimpleFlags(rest);
    const [action = "show"] = args._;
    if (action === "show") {
      const { watch } = loadPoolConfig(env);
      const projects = Object.entries(watch?.projects ?? {})
        .filter(([, rule]) => isSilenceSeconds(rule?.silenceSeconds))
        .sort(([first], [second]) => first.localeCompare(second));
      out([`Silêncio padrão: ${WATCH_DEFAULT_SILENCE_SEC} s`, ...projects.map(([project, rule]) => `${project}: ${rule.silenceSeconds} s`)].join("\n"));
      return 0;
    }
    if (action === "set") {
      if (typeof args.project !== "string") throw new Error("Faltou --project <slug>.");
      const project = assertSlug(args.project, "project");
      const silenceSeconds = parseWatchSilence(args.silence, "--silence");
      await withStateLock(resolveConfigPath(env), () => {
        const config = loadPoolConfig(env);
        const projects = config.watch?.projects;
        config.watch = {
          ...config.watch,
          projects: { ...projects, [project]: { ...projects?.[project], silenceSeconds } },
        };
        savePoolConfig(config, env);
      });
      out(`Silêncio de ${project}: ${silenceSeconds} s`);
      return 0;
    }
    throw new Error(poolHelp("watch"));
  }

  if (subcommand === "add") {
    const args = parseSimpleFlags(rest);
    const [toolRaw, nameRaw] = args._;
    const tool = assertTool(toolRaw);
    const name = assertAccountName(nameRaw);
    const configPath = resolveConfigPath(env);
    const entry = await withStateLock(configPath, () => {
      const config = loadPoolConfig(env);
      const idx = config[tool].findIndex((a) => a.name === name);
      const previous = config[tool][idx];
      // A reserve toggle on an existing account keeps settings that were not supplied.
      const defaults = args.reserve === undefined && args.agentOnly === undefined ? undefined : previous;
      const account = normalizeAccount({
        name,
        home: args.home ? resolve(cwd, String(args.home)) : defaults?.home,
        manual: args.manual ?? defaults?.manual,
        paid: args.paid ?? defaults?.paid,
        reserve: args.reserve ?? previous?.reserve,
        agentOnly: args.agentOnly ?? previous?.agentOnly,
        models: typeof args.models === "string" ? args.models.split(",") : defaults?.models,
        teto: args.teto ?? defaults?.teto,
        key: typeof args.key === "string" ? args.key : defaults?.key,
      }, tool, env);

      if (idx >= 0) config[tool][idx] = account;
      else config[tool].push(account);
      savePoolConfig(config, env);
      return account;
    });
    const result = { schema: POOL_SCHEMA, command: "add", tool, account: entry, configPath };
    out(args.json ? JSON.stringify(result, null, 2) : `${tool}/${name} salvo em ${configPath}`);
    return 0;
  }

  if (subcommand === "import") {
    const args = parseSimpleFlags(rest);
    const srcRaw = args._[0];
    if (!srcRaw) throw new Error("Uso: pathos pool import <contas.json>");
    const srcPath = resolve(cwd, srcRaw);
    const raw = readJsonSafe(srcPath);
    if (!raw || typeof raw !== "object") {
      throw new Error(`Arquivo inválido para importação: ${srcPath}`);
    }
    const config = {
      schema: POOL_ACCOUNTS_SCHEMA,
      codex: Array.isArray(raw.codex) ? raw.codex.map((a) => normalizeAccount(a, "codex", env)) : [],
      claude: Array.isArray(raw.claude) ? raw.claude.map((a) => normalizeAccount(a, "claude", env)) : [],
    };
    const configPath = await withStateLock(resolveConfigPath(env), () => {
      config.watch = raw.watch ?? readJsonSafe(resolveConfigPath(env))?.watch;
      return savePoolConfig(config, env);
    });
    const result = {
      schema: POOL_SCHEMA,
      command: "import",
      configPath,
      imported: { codex: config.codex.length, claude: config.claude.length },
    };
    out(args.json ? JSON.stringify(result, null, 2) : `importado: ${config.codex.length} codex, ${config.claude.length} claude -> ${configPath}`);
    return 0;
  }

  if (subcommand === "setup") {
    const args = parseSimpleFlags(rest);
    const [toolRaw, nameRaw] = args._;
    const result = setupAccount(toolRaw, nameRaw, { env });
    if (args.json) {
      out(JSON.stringify(result, null, 2));
    } else {
      const loginHint = result.loggedIn ? "sim" : `falta (pathos pool login ${result.tool} ${result.name})`;
      out(`${result.tool}/${result.name}: ${result.home} pronto; login: ${loginHint}`);
    }
    return 0;
  }

  if (subcommand === "login") {
    const args = parseSimpleFlags(rest);
    const [toolRaw, nameRaw] = args._;
    const tool = assertTool(toolRaw);
    const name = assertAccountName(nameRaw);
    const config = loadPoolConfig(env);
    const acc = config[tool].find((a) => a.name === name);
    if (!acc) throw new Error(`Conta ${tool}/${name} não cadastrada.`);
    mkdirSync(acc.home, { recursive: true, mode: 0o700 });
    const childEnv = envForAccount(tool, acc, env);
    const resolvedBin = resolveCliBinary(tool, childEnv);
    const loginArgs = tool === "codex" ? ["login", ...args._.slice(2)] : ["auth", "login", ...args._.slice(2)];
    const res = spawnSync(resolvedBin.command, [...resolvedBin.prefixArgs, ...loginArgs], {
      windowsHide: true,
      cwd,
      env: childEnv,
      shell: false,
      stdio: "inherit",
    });
    return typeof res.status === "number" ? res.status : 1;
  }

  if (subcommand === "env") {
    const args = parseSimpleFlags(rest);
    const tool = assertTool(args._[0]);
    const config = loadPoolConfig(env);
    const state = loadPoolState(env);
    const want = typeof args.account === "string" ? args.account : (env.POOL_CONTA ? String(env.POOL_CONTA).trim() : null);
    const { order } = selectAccountOrder(tool, [], { config, state, wantAccount: want, env, stderr });
    if (!order.length) {
      throw new Error(`Nenhuma conta ${tool} disponível.`);
    }
    const acc = order[0];
    const childEnv = envForAccount(tool, acc, env);
    const varName = ENV_VAR[tool];
    const value = childEnv[varName] ?? null;
    if (args.json) {
      out(JSON.stringify({ schema: POOL_SCHEMA, command: "env", tool, account: acc.name, var: varName, value }, null, 2));
    } else {
      out(value ? `${varName}=${value}` : `(conta ${acc.name}: padrao)`);
    }
    return 0;
  }

  if (subcommand === "rules") {
    const args = parseSimpleFlags(rest);
    const action = args._[0] ?? "path";
    const path = agentRulesPath(env);
    if (action === "path") {
      out(path);
      return 0;
    }
    if (action === "show") {
      if (!existsSync(path)) throw new Error(`Regras de agente ausentes em ${path}. Crie com: pathos pool rules init`);
      out(readFileSync(path, "utf8").trimEnd());
      return 0;
    }
    if (action === "init") {
      const result = initAgentRules({ env, force: Boolean(args.force) });
      if (args.json) out(JSON.stringify({ schema: POOL_SCHEMA, command: "rules", ...result }, null, 2));
      else out(result.created ? `regras de agente criadas em ${result.path}` : `já existe: ${result.path} (use --force para sobrescrever)`);
      return 0;
    }
    throw new Error(`Ação desconhecida '${action}'. Use: pathos pool rules [path|show|init [--force]]`);
  }

  if (subcommand === "run") {
    const parsed = parseRunInvocation(rest);
    if (parsed.help) {
      out(poolHelp("run"));
      return 0;
    }
    if (!parsed.tool) {
      throw new Error(`Uso: pathos pool run codex|claude [--account <nome>] [--allow-paid] [--allow-windows-uac] [--mission <id> | --no-mission] [--profile enxuto|completo] [--no-watch] [--watch-silence <s>] [--leitura] [--report <arquivo>] -- <args...>`);
    }
    return runPool(parsed.tool, parsed.childArgs, {
      account: parsed.account,
      allowPaid: parsed.allowPaid,
      allowWindowsUac: parsed.allowWindowsUac,
      mission: parsed.mission,
      noMission: parsed.noMission,
      profile: parsed.profile,
      watch: parsed.watch,
      watchSilenceSec: parsed.watchSilenceSec,
      readOnly: parsed.readOnly,
      report: parsed.report,
      cwd,
      env,
      stdout,
      stderr,
    });
  }

  throw new Error(`Subcomando pool desconhecido '${subcommand}'.\n\n${POOL_HELP}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runPoolCli(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      console.error(`PATHOS error: ${err.message}`);
      process.exitCode = 1;
    },
  );
}

export function captureClaudeQuotaLine(line, acc, env = process.env, nowFn = () => Date.now()) {
  if (!line.includes("rate_limit_event")) return false;
  try {
    const quota = claudeQuotaFromRateLimitEvent(JSON.parse(line), nowFn());
    return quota ? saveClaudeAccountQuota(acc.home, quota, env) : false;
  } catch {
    return false;
  }
}
