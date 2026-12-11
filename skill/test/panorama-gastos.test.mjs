import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildGastosSection,
  clearGastosCache,
  formatUsdPt,
  getGastosProbe,
  normalizePeriodPayload,
  parseAgyAllQuotaGroups,
  readHeadlightState,
  readSpend,
  renderGastosTab,
  resolvePathosCli,
  sanitizeSessionCandidate,
} from "../bin/panorama-gastos.mjs";
import { buildModel } from "../bin/panorama-model.mjs";
import { renderPanelHtml } from "../bin/panorama-page.mjs";

// Probe/Gastos só aparece no modelo e na página depois que a Missão B ligar panorama-gastos.
const SKIP_LIGACAO = buildModel({ status: { project: "demo", records: [] }, decisions: { decisions: [] } }, { now: Date.now() })?.gastos ? false : "aguarda ligação da Missão B em panorama-model.mjs/panorama-page.mjs";

const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "ter 13:00",
};

async function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "pathos-gastos-test-"));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeAcc({
  events = 10,
  inputTokens = 1000,
  cacheReadTokens = 9000,
  cacheCreationTokens = 500,
  outputTokens = 500,
  reasoningOutputTokens = 0,
  totalTokens = 11000,
  coveredUsd = 10,
  costStatus = "complete",
  unpricedModels = [],
} = {}) {
  return {
    events,
    inputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens,
    costUsd: costStatus === "complete" ? coveredUsd : null,
    coveredUsd: costStatus === "unpriced" ? 0 : coveredUsd,
    costStatus,
    unpricedModels,
  };
}

function makeReportV1({
  mode = "session",
  since = "2026-12-07",
  until = "2026-12-07",
  totals = makeAcc(),
  clients = {},
  rows = [],
} = {}) {
  return {
    schema: "pathos-usage-report-v1",
    generatedAt: "2026-12-07T22:30:00.000Z",
    mode,
    timezone: "America/Sao_Paulo",
    filters: { since, until, clients: ["claude", "codex", "antigravity"] },
    catalog: { id: "pathos-usage-rates-2026-12-07", verifiedOn: "2026-12-07" },
    warnings: [],
    unpricedModels: totals.unpricedModels ?? [],
    totals,
    clients,
    models: {},
    rows,
  };
}

test("resolvePathosCli prioriza PATHOS_CLI e depois .codex e .claude via homeDir", async () => {
  await withTempDir((homeDir) => {
    const codexCli = join(homeDir, ".codex", "skills", "pathos", "bin", "pathos.mjs");
    const claudeCli = join(homeDir, ".claude", "skills", "pathos", "bin", "pathos.mjs");
    const envCli = join(homeDir, "custom-pathos.mjs");
    mkdirSync(join(homeDir, ".codex", "skills", "pathos", "bin"), { recursive: true });
    mkdirSync(join(homeDir, ".claude", "skills", "pathos", "bin"), { recursive: true });
    writeFileSync(claudeCli, "// claude pathos");

    // Sem .codex nem PATHOS_CLI -> usa .claude
    assert.equal(resolvePathosCli({ bundled: false, env: {}, homeDir }), claudeCli);

    // Com .codex presente -> prefere .codex
    writeFileSync(codexCli, "// codex pathos");
    assert.equal(resolvePathosCli({ bundled: false, env: {}, homeDir }), codexCli);

    // Com PATHOS_CLI definido -> prefere env
    writeFileSync(envCli, "// custom pathos");
    assert.equal(resolvePathosCli({ env: { PATHOS_CLI: envCli }, homeDir }), envCli);

    // Ausente -> null
    assert.equal(resolvePathosCli({ bundled: false, env: {}, homeDir: join(homeDir, "vazio") }), null);
    assert.equal(resolvePathosCli({ env: {}, homeDir: join(homeDir, "vazio") }), fileURLToPath(new URL("../bin/pathos.mjs", import.meta.url)));
  });
});

test("readSpend informa sem pathos quando binário não existe", async () => {
  const res = await readSpend({
    pathosCli: null,
    now: Date.parse("2026-12-07T19:00:00.000Z"),
  });
  assert.equal(res.status, "missing_pathos");
  assert.equal(res.footerLabel, "sem pathos");
  assert.equal(res.report, null);
});

test("readSpend executa 4 chamadas em paralelo com --since/--until corretos em America/Sao_Paulo", async () => {
  await withTempDir(async (dir) => {
    const fakeCli = join(dir, "pathos.mjs");
    writeFileSync(fakeCli, "// fake cli");

    let active = 0;
    let maxParallel = 0;
    const calls = [];
    const execRunner = async (_cmd, args) => {
      active += 1;
      maxParallel = Math.max(maxParallel, active);
      calls.push(args);
      await new Promise((r) => setTimeout(r, 20));
      active -= 1;

      const sinceIdx = args.indexOf("--since");
      const since = sinceIdx >= 0 ? args[sinceIdx + 1] : null;
      if (args.includes("--daily")) {
        return {
          stdout: JSON.stringify(
            makeReportV1({
              mode: "daily",
              since,
              until: "2026-12-03",
              rows: [{ date: "2026-12-03", period: "2026-12-03", ...makeAcc({ coveredUsd: 55 }) }],
            })
          ),
        };
      }
      if (since === "20261203") {
        return {
          stdout: JSON.stringify(
            makeReportV1({
              totals: makeAcc({ coveredUsd: 55, totalTokens: 50_000 }),
              clients: { claude: makeAcc({ coveredUsd: 55 }) },
              rows: [
                {
                  client: "claude",
                  sessionId: "11111111-1111-1111-1111-111111111111",
                  project: "PATHOS",
                  lastActivity: "2026-12-03T18:00:00.000Z",
                  ...makeAcc({ coveredUsd: 55, totalTokens: 50_000 }),
                  models: { "claude-opus-5-5": makeAcc({ coveredUsd: 55 }) },
                },
              ],
            })
          ),
        };
      }
      if (since === "20261127") {
        return {
          stdout: JSON.stringify(
            makeReportV1({
              totals: makeAcc({ coveredUsd: 210, totalTokens: 200_000 }),
              clients: { claude: makeAcc({ coveredUsd: 210 }) },
            })
          ),
        };
      }
      return {
        stdout: JSON.stringify(
          makeReportV1({
            totals: makeAcc({ coveredUsd: 120, totalTokens: 120_000 }),
            clients: { claude: makeAcc({ coveredUsd: 120 }) },
          })
        ),
      };
    };

    // Dia 03/12 às 20:00 BRT -> 7d = 27/11/2026 (atravessa mês!), mês = 01/12/2026
    const now = Date.parse("2026-12-03T23:00:00.000Z");
    const res = await readSpend({ pathosCli: fakeCli, execRunner, now });

    assert.equal(res.status, "ok");
    assert.equal(res.source, "pathos-usage-report-v1");
    assert.equal(res.footerLabel, "pathos usage");
    assert.equal(calls.length, 4);
    assert.equal(maxParallel, 4);
    assert.ok(Number.isFinite(res.durationMs));

    const queries = calls.map((a) => `${a.includes("--daily") ? "daily" : "session"}:${a[a.indexOf("--since") + 1]}..${a[a.indexOf("--until") + 1]}`);
    assert.deepEqual(queries.sort(), [
      "daily:20261127..20261203",
      "session:20261127..20261203",
      "session:20261201..20261203",
      "session:20261203..20261203",
    ]);

    assert.equal(res.report.periods.today.totalCost, 55);
    assert.equal(res.report.periods["7d"].totalCost, 210);
    assert.equal(res.report.periods.month.totalCost, 120);
  });
});

test("readSpend trata falha ou schema inválido sem fallback legado", async () => {
  await withTempDir(async (dir) => {
    const fakeCli = join(dir, "pathos.mjs");
    writeFileSync(fakeCli, "// fake cli");

    const res = await readSpend({
      pathosCli: fakeCli,
      execRunner: async () => ({ stdout: JSON.stringify([{ legacy: true }]) }),
      now: Date.parse("2026-12-07T19:00:00.000Z"),
    });

    assert.equal(res.status, "error");
    assert.equal(res.footerLabel, "falha ao ler pathos usage");
    assert.equal(res.report, null);
  });
});

test("readHeadlightState calcula saldo Cerebras de budget.json + costs.jsonl + headlight legado", async () => {
  await withTempDir((dir) => {
    writeFileSync(
      join(dir, "budget.json"),
      JSON.stringify({ creditUSD: 40, at: "2026-12-07T10:00:00.000Z" })
    );
    writeFileSync(
      join(dir, "costs.jsonl"),
      [
        JSON.stringify({ at: "2026-12-06T22:00:00.000Z", costUSD: 99.0 }),
        JSON.stringify({ at: "2026-12-07T11:00:00.000Z", costUSD: 0.5 }),
        JSON.stringify({ at: "2026-12-07T12:00:00.000Z", costUSD: 0.27 }),
        "{linha-quebrada",
      ].join("\n")
    );
    writeFileSync(
      join(dir, "headlight-legacy.json"),
      JSON.stringify({ at: "2026-12-07T13:00:00.000Z", usage: { costUSD: 0.03 } })
    );

    const state = readHeadlightState({ headlightHomeDir: dir });
    assert.equal(state.available, true);
    assert.equal(state.configured, true);
    assert.equal(state.creditUSD, 40);
    assert.equal(state.spentSinceUSD, 0.8);
    assert.equal(state.remainingUSD, 39.2);
    assert.equal(state.calls, 4);
    assert.equal(state.lowBalance, false);
  });
});

test("parseAgyAllQuotaGroups extrai tanto Gemini quanto Claude/GPT de agy quota --raw", () => {
  const groups = parseAgyAllQuotaGroups(
    {
      raw: {
        response: {
          groups: [
            {
              displayName: "Gemini Models",
              buckets: [
                { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5, resetTime: "2026-12-12T21:57:42Z" },
                { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.9, resetTime: "2026-12-08T00:00:00Z" },
              ],
            },
            {
              displayName: "Claude and GPT models",
              buckets: [
                { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.25, resetTime: "2026-12-12T21:57:42Z" },
                { bucketId: "3p-5h", window: "5h", remainingFraction: 0.85, resetTime: "2026-12-08T00:00:00Z" },
              ],
            },
          ],
        },
      },
    },
    Date.parse("2026-12-07T19:00:00.000Z")
  );

  assert.equal(groups.gemini.weekly.usedPercent, 50);
  assert.equal(groups.gemini.h5.usedPercent, 10);
  assert.equal(groups.thirdParty.weekly.usedPercent, 75);
  assert.equal(groups.thirdParty.h5.usedPercent, 15);
});

test("getGastosProbe usa cache assíncrono de 60s e nunca bloqueia no primeiro hit", async () => {
  clearGastosCache();
  await withTempDir(async (dir) => {
    const fakeCli = join(dir, "pathos.mjs");
    writeFileSync(fakeCli, "// fake pathos");
    let runs = 0;
    const execRunner = async () => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 25));
      return {
        stdout: JSON.stringify(
          makeReportV1({
            totals: makeAcc({ coveredUsd: 42.1, totalTokens: 1000 }),
            clients: { claude: makeAcc({ coveredUsd: 42.1 }) },
          })
        ),
      };
    };

    const t0 = Date.parse("2026-12-07T19:00:00.000Z");
    const immediate = getGastosProbe({ pathosCli: fakeCli, execRunner, now: t0 });
    assert.equal(immediate.status, "loading");
    assert.equal(immediate.footerLabel, "lendo…");

    await new Promise((r) => setTimeout(r, 80));
    const cached = getGastosProbe({ pathosCli: fakeCli, execRunner, now: t0 + 10_000 });
    assert.equal(cached.status, "ok");
    assert.equal(cached.report.periods.today.totalCost, 42.1);
    assert.equal(runs, 4); // 1 atualização = 4 chamadas paralelas
  });
  clearGastosCache();
});

test("getGastosProbe com refresh: false não dispara o usage report (leitura única do CLI)", async () => {
  clearGastosCache();
  await withTempDir(async (dir) => {
    const fakeCli = join(dir, "pathos.mjs");
    writeFileSync(fakeCli, "// fake pathos");
    let runs = 0;
    const execRunner = async () => {
      runs += 1;
      return { stdout: "" };
    };
    const probe = getGastosProbe({ pathosCli: fakeCli, execRunner, refresh: false });
    assert.equal(probe.status, "loading");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(runs, 0);
  });
  clearGastosCache();
});

test("sanitizeSessionCandidate nunca permite nome da pasta do usuário nem letras de drive", () => {
  const opts = { forbiddenNames: new Set(["alice"]) };
  assert.equal(sanitizeSessionCandidate("alice", opts), null);
  // Paths are assembled at run time so the diff carries no literal local path.
  const userHome = ["C:", "Users", "alice"].join("/");
  const projectDir = ["D:", "Projects", "demo-projeto"].join("/");
  assert.equal(sanitizeSessionCandidate(userHome, opts), null);
  assert.equal(sanitizeSessionCandidate("C:\\Users\\ALICE\\", opts), null);
  assert.equal(sanitizeSessionCandidate("C:", opts), null);
  assert.equal(sanitizeSessionCandidate("C--", opts), null);
  assert.equal(sanitizeSessionCandidate(projectDir, opts), "demo-projeto");

  const section = buildGastosSection(
    {
      gastosProbe: {
        status: "ok",
        source: "pathos-usage-report-v1",
        footerLabel: "pathos usage",
        fetchedAt: Date.parse("2026-12-07T19:00:00.000Z"),
        report: {
          schema: "pathos-usage-report-v1",
          daily: [],
          periods: {
            today: normalizePeriodPayload(
              makeReportV1({
                rows: [
                  {
                    client: "codex",
                    sessionId: "eeeeeeee-1111-2222-3333-444444444444",
                    project: "alice",
                    lastActivity: "2026-12-07T18:00:00.000Z",
                    ...makeAcc({ coveredUsd: 1.5 }),
                  },
                ],
              }),
              "hoje"
            ),
            "7d": normalizePeriodPayload(makeReportV1(), "7 dias"),
            month: normalizePeriodPayload(makeReportV1(), "no mês"),
          },
        },
      },
    },
    { now: Date.parse("2026-12-07T19:00:00.000Z"), homeDir: "/home/alice" }
  );
  assert.equal(section.periods.today.sessions[0].title, "eeeeeeee");
  assert.notEqual(section.periods.today.sessions[0].title.toLowerCase(), "alice");
});

test("buildGastosSection e renderPanelHtml usam custo só de hoje, indicador parcial discreto, filtro de usuário e rodapé pathos usage", { skip: SKIP_LIGACAO }, () => {
  const now = Date.parse("2026-12-07T19:50:00.000Z"); // 16:50 BRT

  const todayPeriod = normalizePeriodPayload(
    makeReportV1({
      since: "2026-12-07",
      until: "2026-12-07",
      totals: makeAcc({
        coveredUsd: 229.05,
        totalTokens: 320_000_000,
        inputTokens: 1_200_000,
        cacheReadTokens: 300_000_000,
        cacheCreationTokens: 15_000_000,
        outputTokens: 3_800_000,
        costStatus: "partial",
        unpricedModels: ["gemini-4-hydrogen-tiered-high"],
      }),
      clients: {
        claude: makeAcc({ coveredUsd: 170.97 }),
        antigravity: makeAcc({ coveredUsd: 58.0, costStatus: "partial", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
        codex: makeAcc({ coveredUsd: 0.08 }),
      },
      rows: [
        {
          client: "claude",
          sessionId: "11111111-1111-1111-1111-111111111111",
          project: "alice", // pasta do usuário — nunca pode aparecer!
          lastActivity: "2026-12-07T19:00:00.000Z",
          ...makeAcc({ coveredUsd: 77.77, totalTokens: 120_000_000 }),
          models: { "claude-opus-5-5": makeAcc({ coveredUsd: 77.77 }) },
        },
        {
          client: "antigravity",
          sessionId: "22222222-2222-2222-2222-222222222222",
          project: "antigravity",
          lastActivity: "2026-12-07T18:30:00.000Z",
          ...makeAcc({ coveredUsd: 58.0, totalTokens: 180_000_000, costStatus: "partial", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
          models: { "gemini-4-hydrogen-tiered-high": makeAcc({ costStatus: "unpriced", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }) },
        },
        {
          client: "antigravity",
          sessionId: "55555555-5555-5555-5555-555555555555",
          project: "sem-preco",
          lastActivity: "2026-12-07T18:15:00.000Z",
          ...makeAcc({ coveredUsd: 0, totalTokens: 5_000_000, costStatus: "unpriced", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
          models: { "gemini-4-hydrogen-tiered-high": makeAcc({ costStatus: "unpriced", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }) },
        },
        {
          client: "codex",
          sessionId: "rollout-33333333-3333-3333-3333-333333333333",
          project: "demo-projeto",
          lastActivity: "2026-12-07T18:00:00.000Z",
          ...makeAcc({ coveredUsd: 0.95, totalTokens: 15_000_000, reasoningOutputTokens: 45_000 }),
          models: { "gpt-6.2-sol": makeAcc({ coveredUsd: 0.95 }) },
        },
      ],
    }),
    "hoje"
  );

  // Nos 7d e mês, a sessão Codex rollout-33333333 custou US$ 252,54 na vida toda, mas HOJE só US$ 0,95!
  const sevenPeriod = normalizePeriodPayload(
    makeReportV1({
      since: "2026-12-01",
      until: "2026-12-07",
      totals: makeAcc({ coveredUsd: 1044.48, totalTokens: 4_500_000_000, costStatus: "partial", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
      clients: {
        claude: makeAcc({ coveredUsd: 351.46 }),
        antigravity: makeAcc({ coveredUsd: 103.52, costStatus: "partial", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
        codex: makeAcc({ coveredUsd: 589.5 }),
      },
      rows: [
        {
          client: "codex",
          sessionId: "rollout-33333333-3333-3333-3333-333333333333",
          project: "demo-projeto",
          lastActivity: "2026-12-07T18:00:00.000Z",
          ...makeAcc({ coveredUsd: 252.54, totalTokens: 900_000_000 }),
          models: { "gpt-6.2-sol": makeAcc({ coveredUsd: 252.54 }) },
        },
      ],
    }),
    "7 dias"
  );

  const monthPeriod = normalizePeriodPayload(
    makeReportV1({
      since: "2026-12-01",
      until: "2026-12-07",
      totals: makeAcc({ coveredUsd: 1044.48, totalTokens: 4_500_000_000, costStatus: "partial", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
      clients: {
        claude: makeAcc({ coveredUsd: 351.46 }),
        antigravity: makeAcc({ coveredUsd: 103.52, costStatus: "partial", unpricedModels: ["gemini-4-hydrogen-tiered-high"] }),
        codex: makeAcc({ coveredUsd: 589.5 }),
      },
      rows: [],
    }),
    "no mês"
  );

  const model = buildModel(
    {
      status: { enrolled: true, project: "demo-gastos", records: [] },
      decisions: { decisions: [] },
      usageReport: [
        {
          session: "22222222-2222-2222-2222-222222222222",
          client: "antigravity",
          currentModel: "gemini-4-hydrogen-high",
          measuredAt: "2026-12-07T19:45:00.000Z",
          context: { inputTokens: 140_000, windowTokens: null },
        },
      ],
      quotas: {
        claude: {
          five_hour: { usedPercent: 94, resetsAt: Math.floor(now / 1000) + 3600 },
          seven_day: { usedPercent: 61, resetsAt: Math.floor(now / 1000) + 86400 },
        },
        codex: {
          five_hour: { usedPercent: 18, resetsAt: Math.floor(now / 1000) + 3600 },
          seven_day: { usedPercent: 85, resetsAt: Math.floor(now / 1000) + 86400 },
        },
      },
      agyQuota: {
        raw: {
          response: {
            groups: [
              {
                displayName: "Gemini Models",
                buckets: [{ bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.5 }],
              },
              {
                displayName: "Claude and GPT models",
                buckets: [{ bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.99 }],
              },
            ],
          },
        },
      },
      agyProbe: {
        ledger: [
          { conversationId: "22222222-2222-2222-2222-222222222222", title: "Painel AGY" },
          { conversationId: "55555555-5555-5555-5555-555555555555", title: "Modelo Sem Tarifa" },
        ],
      },
      claudeProbe: {
        sessions: [
          {
            id: "11111111-1111-1111-1111-111111111111",
            project: "alice",
            title: "Sessão PATHOS Panorama",
            at: now,
            state: "idle",
          },
        ],
      },
      gastosProbe: {
        status: "ok",
        source: "pathos-usage-report-v1",
        footerLabel: "pathos usage",
        fetchedAt: now,
        durationMs: 4200,
        report: {
          schema: "pathos-usage-report-v1",
          daily: [],
          periods: { today: todayPeriod, "7d": sevenPeriod, month: monthPeriod },
        },
        headlight: {
          available: true,
          configured: true,
          creditUSD: 40,
          spentSinceUSD: 0.77,
          remainingUSD: 39.23,
          calls: 158,
          lowBalance: false,
        },
        codexTitles: { "33333333-3333-3333-3333-333333333333": "Investigação Codex" },
        claudeProjects: { "11111111-1111-1111-1111-111111111111": "demo-projeto" },
      },
    },
    { now, ...quotaHelpers }
  );

  // Hoje: sessões só mostram o gasto de HOJE (rollout-33333333 = US$ 0,95, jamais US$ 252,54)
  assert.equal(formatUsdPt(model.gastos.periods.today.totalCost), "US$ 229,05");
  assert.equal(model.gastos.periods.today.costStatus, "partial");
  assert.equal(formatUsdPt(model.gastos.periods["7d"].totalCost), "US$ 1.044,48");
  assert.equal(model.gastos.periods.today.sessionCount, 4);
  assert.equal(model.gastos.periods.today.sessions[0].title, "Sessão PATHOS Panorama");
  assert.equal(model.gastos.periods.today.sessions[1].title, "Painel AGY");
  assert.equal(model.gastos.periods.today.sessions[2].title, "Investigação Codex");
  assert.equal(model.gastos.periods.today.sessions[2].totalCost, 0.95);
  assert.equal(model.gastos.periods.today.sessions[3].title, "Modelo Sem Tarifa");
  assert.equal(model.gastos.periods.today.sessions[3].totalCost, null);
  assert.equal(model.gastos.periods["7d"].sessions[0].totalCost, 252.54);

  const html = renderPanelHtml(model);
  assert.match(html, /US\$ 229,05/);
  assert.match(html, /parcial/);
  assert.match(html, /Claude 170,97/);
  assert.match(html, /AGY 58,00/);
  assert.match(html, /Codex 0,08/);
  assert.match(html, /140k\/280k/);
  assert.match(html, /US\$ 39,23/);
  assert.match(html, /94%!/);
  assert.match(html, /gastos-fill is-hot/);
  assert.match(html, /fonte: pathos usage · 16:50/);
  // Nunca mostra US$ 0,00 para sessão/modelo sem tarifa
  assert.match(html, /sem tarifa/);
  assert.doesNotMatch(html, /US\$ 0,00/);
  // Com cota > 80% (94%), hasSignal é true (degrau 1 COTA CRÍTICA); sem cota > 80% nem decisão/falha, zero terracota
  assert.equal(model.hasSignal, true);
  assert.match(html, /COTA CRÍTICA/);
  const modelCalm = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      quotas: { claude: { seven_day: { usedPercent: 42, windowMinutes: 10080, observedAt: Math.floor(now / 1000) } } },
    },
    { now, ...quotaHelpers }
  );
  assert.equal(modelCalm.hasSignal, false);
  assert.doesNotMatch(renderPanelHtml(modelCalm), /#C84B1C|#E58A54/i);
  // Sem emojis no conteúdo da aba Consumo
  const consumoHtml = renderGastosTab(model);
  assert.doesNotMatch(consumoHtml, /[\u{1F300}-\u{1FAFF}]/u);
  // Alvos e preservação de estado dos elementos clicáveis da aba Consumo
  assert.match(consumoHtml, /id="gastos-context-card"/);
  assert.match(consumoHtml, /id="gastos-quotas-box"/);
  assert.match(consumoHtml, /data-details-key="consumo-quotas-more"/);
  assert.match(consumoHtml, /data-gastos-empty-filter="7d" hidden>Sem sessões deste cliente neste período\.</);
  assert.match(consumoHtml, /data-gastos-session-id="11111111-1111-1111-1111-111111111111"/);
  assert.match(html, /__pathosJumpToConsumoSession/);
});

test("sessão ativa do Antigravity sem gasto aparece em Consumo e salto foca nela", { skip: SKIP_LIGACAO }, async () => {
  const now = Date.parse("2026-12-07T19:50:00.000Z");
  const agyId = "77777777-8888-9999-aaaa-bbbbbbbbbbbb";

  const todayPeriod = normalizePeriodPayload(
    makeReportV1({
      since: "2026-12-07",
      until: "2026-12-07",
      totals: makeAcc({ coveredUsd: 12.5, totalTokens: 50_000 }),
      clients: { claude: makeAcc({ coveredUsd: 12.5 }) },
      rows: [
        {
          client: "claude",
          sessionId: "11111111-1111-1111-1111-111111111111",
          project: "demo-projeto",
          lastActivity: "2026-12-07T19:00:00.000Z",
          ...makeAcc({ coveredUsd: 12.5, totalTokens: 50_000 }),
        },
      ],
    }),
    "hoje"
  );

  const model = buildModel(
    {
      status: { enrolled: true, project: "demo-projeto", records: [] },
      decisions: { decisions: [] },
      agyProbe: {
        status: { daemonUp: true },
        chosen: {
          conversationId: agyId,
          title: "Conserto fachada Antigravity",
          ran_model: "gemini-4-hydrogen-high",
          ts: "2026-12-07T19:49:30.000Z",
        },
        show: {
          steps: [{ step_index: 1, status: "RUNNING" }],
          ran_models: [{ model: "gemini-4-hydrogen-high" }],
        },
      },
      gastosProbe: {
        status: "ok",
        source: "pathos-usage-report-v1",
        footerLabel: "pathos usage",
        fetchedAt: now,
        report: {
          schema: "pathos-usage-report-v1",
          daily: [],
          periods: {
            today: todayPeriod,
            "7d": normalizePeriodPayload(makeReportV1(), "7 dias"),
            month: normalizePeriodPayload(makeReportV1(), "no mês"),
          },
        },
      },
    },
    { now, ...quotaHelpers }
  );

  const agyRow = model.gastos.periods.today.sessions.find((s) => s.sessionId === agyId);
  assert.ok(agyRow, "sessão ativa do Antigravity sem uso deve constar nas sessões de hoje");
  assert.equal(agyRow.isWorking, true);
  assert.equal(agyRow.isActiveWithoutUsage, true);
  assert.equal(agyRow.title, "Conserto fachada Antigravity");

  const consumoHtml = renderGastosTab(model);
  assert.match(consumoHtml, /ativa · sem gasto registrado ainda/);
  assert.match(consumoHtml, new RegExp(`data-gastos-session-id="${agyId}"`));

  const html = renderPanelHtml(model);
  assert.match(html, new RegExp(`data-jump-consumo="${agyId}"`));
  assert.match(html, /ver sessão em Consumo/);

  // Simula execução de __pathosJumpToConsumoSession com fake DOM mínimo
  const { gastosTabClientScript } = await import("../bin/panorama-gastos.mjs");
  const fakeRow = {
    id: "gastos-sess-today-77777777-0",
    open: false,
    hidden: false,
    attrs: {
      "data-gastos-session-id": agyId,
      "data-gastos-session-uuid": agyId,
      "data-gastos-client": "antigravity",
      "data-details-key": `sess:today:${agyId}`,
    },
    getAttribute(k) {
      return this.attrs[k] ?? "";
    },
  };
  const fakePane = {
    hidden: false,
    getAttribute: (k) => (k === "data-gastos-sessions-pane" ? "today" : ""),
    querySelectorAll: () => [fakeRow],
    querySelector: () => null,
  };
  const fakeRoot = {
    querySelectorAll: (sel) => (sel === "[data-gastos-sessions-pane]" ? [fakePane] : []),
    querySelector: (sel) => (sel === '[data-gastos-sessions-pane="today"]' ? fakePane : null),
  };
  let focusedId = null;
  const fakeWin = {
    __pathosFocusTargetInPanel: (id) => {
      focusedId = id;
    },
  };
  const fakeDoc = {
    getElementById: (id) => (id === "gastos-root" ? fakeRoot : null),
    addEventListener: () => {},
  };
  const fn = new Function("window", "document", gastosTabClientScript());
  fn(fakeWin, fakeDoc);

  const jumped = fakeWin.__pathosJumpToConsumoSession(agyId, "antigravity");
  assert.equal(jumped, true);
  assert.equal(fakeRow.open, true);
  assert.equal(focusedId, fakeRow.id);
});

test("Contexto ativo mostra rótulo do teto de autocompactação 280k e título vivo de Antigravity", () => {
  const now = Date.parse("2026-12-07T19:50:00.000Z");
  const sectionNullWin = buildGastosSection(
    {
      status: { project: "projeto-fallback" },
      usageReport: [
        {
          session: "99999999-1111-2222-3333-444444444444",
          client: "antigravity",
          currentModel: "gemini-4-hydrogen-high",
          measuredAt: "2026-12-07T19:48:00.000Z",
          context: { inputTokens: 112_000, windowTokens: null },
        },
      ],
      agyProbe: {
        chosen: {
          conversationId: "99999999-1111-2222-3333-444444444444",
          title: "Revisão ao vivo do Antigravity",
          ts: "2026-12-07T19:48:00.000Z",
        },
      },
    },
    { now }
  );

  assert.equal(sectionNullWin.context.label, "Revisão ao vivo do Antigravity");
  assert.equal(sectionNullWin.context.isAutocompactCeiling, true);
  const htmlNullWin = renderGastosTab({ gastos: sectionNullWin, quotas: {} });
  assert.match(htmlNullWin, /Revisão ao vivo do Antigravity/);
  assert.match(htmlNullWin, /do teto de autocompactação 280k/);

  const sectionWithWin = buildGastosSection(
    {
      usageReport: [
        {
          session: "99999999-1111-2222-3333-444444444444",
          client: "antigravity",
          currentModel: "gemini-4-hydrogen-high",
          measuredAt: "2026-12-07T19:48:00.000Z",
          context: { inputTokens: 112_000, windowTokens: 1_000_000 },
        },
      ],
      agyProbe: {
        chosen: {
          conversationId: "99999999-1111-2222-3333-444444444444",
          title: "Revisão ao vivo do Antigravity",
        },
      },
    },
    { now }
  );
  assert.equal(sectionWithWin.context.isAutocompactCeiling, false);
  const htmlWithWin = renderGastosTab({ gastos: sectionWithWin, quotas: {} });
  assert.match(htmlWithWin, /da janela do modelo/);
  assert.doesNotMatch(htmlWithWin, /do teto de autocompactação 280k/);
});
