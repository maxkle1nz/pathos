import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModel, DEFAULT_PATHOS_BIN, readLiveModel, readProjectSlice, readSharedProbes } from "../bin/panorama-model.mjs";

const quotaHelpers = {
  quotaEntries: (q) => Object.entries(q ?? {}),
  windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
  resetLabel: () => "ter 13:00",
};

test("DEFAULT_PATHOS_BIN resolves dynamically without hardcoded personal paths", () => {
  assert.equal(DEFAULT_PATHOS_BIN, fileURLToPath(new URL("../bin/", import.meta.url)));
  const binDir = fileURLToPath(new URL("../bin/", import.meta.url));
  for (const name of readdirSync(binDir)) {
    if (!name.startsWith("panorama") || !name.endsWith(".mjs")) continue;
    const src = readFileSync(join(binDir, name), "utf8");
    assert.doesNotMatch(src, /[A-Za-z]:[/\\]Users[/\\]/i, `${name} contains user path`);
    assert.doesNotMatch(src, /[A-Za-z]:[/\\]Projects[/\\]/i, `${name} contains project path`);
    assert.doesNotMatch(src, /\.codex[/\\]skills[/\\]pathos/i, `${name} contains hardcoded skill install path`);
    assert.doesNotMatch(src, /[/\\]PATHOS-PANORAMA[/\\]/i, `${name} contains source repo path`);
  }
});

test("readLiveModel never creates state.sqlite or writes to PATHOS_MEMORY_HOME", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "pathos-panorama-ro-"));
  const claudeRoot = mkdtempSync(join(tmpdir(), "pathos-panorama-cl-"));
  const codexRoot = mkdtempSync(join(tmpdir(), "pathos-panorama-cx-"));
  const prevHome = process.env.PATHOS_MEMORY_HOME;
  process.env.PATHOS_MEMORY_HOME = home;
  t.after(() => {
    if (prevHome === undefined) delete process.env.PATHOS_MEMORY_HOME;
    else process.env.PATHOS_MEMORY_HOME = prevHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(claudeRoot, { recursive: true, force: true });
    rmSync(codexRoot, { recursive: true, force: true });
  });

  const model = await readLiveModel({
    cwd: home,
    claudeProjectsRoot: claudeRoot,
    codexSessionsRoot: codexRoot,
    agyProbe: { status: null, ledger: null, error: "skip" },
    agyQuota: { raw: null, observedAtMs: null, error: "skip" },
    // Isola o teste: sem isto o modelo dispara `pathos usage report` em segundo plano com cwd=home.
    gastosProbe: { status: "missing_pathos", source: "sem-pathos", footerLabel: "sem pathos", fetchedAt: 0, durationMs: 0, report: null },
  });

  assert.equal(model.schema, "pathos-panorama-v1");
  assert.equal(model.enrolled, false);
  assert.deepEqual(readdirSync(home), []);
});

function spyModules() {
  const calls = [];
  const modules = {
    runMemory(args, _cwd, runOptions) {
      calls.push({ args, runOptions });
      const [, command] = args._;
      if (args._[0] === "memory" && command === "status") {
        return { project: args.project ?? "demo", records: [{ id: "a" }, { id: "b" }] };
      }
      if (command === "show") {
        return runOptions?.showIds ? Object.fromEntries(runOptions.showIds.map((id) => [id, []])) : [];
      }
      return null;
    },
    listInbox: () => ({ items: [] }),
    loadQuota: () => undefined,
    quotaEntries: () => [],
    windowLabel: () => "",
    resetLabel: () => "",
    headlightErrorNotice: () => "",
    pathosCli: null,
  };
  return { calls, modules };
}

const frozenProbes = {
  claudeProbe: { sessions: [], error: null },
  codexProbe: { sessions: [], error: null },
  agyProbe: { status: null, ledger: null, error: "skip" },
  agyQuota: { raw: null, observedAtMs: null, error: "skip" },
  gastosProbe: { status: "missing_pathos", source: "sem-pathos", footerLabel: "sem pathos", fetchedAt: 0, durationMs: 0, report: null },
  promiseOrigins: {},
};

test("readLiveModel resolves the cwd project once and names it in every later catalog read", async () => {
  const { calls, modules } = spyModules();
  const model = await readLiveModel({ cwd: tmpdir(), modules, now: Date.parse("2026-12-07T19:00:00.000Z"), ...frozenProbes });
  assert.equal(model.schema, "pathos-panorama-v1");
  const unscoped = calls.filter(({ args }) => args.project === undefined && !args.user);
  // Only the first status read looks the folder up (the git lookup); ficha list keeps --all.
  assert.deepEqual(unscoped.map(({ args }) => args._.join(" ")), ["memory status", "memory ficha list"]);
  const shows = calls.filter(({ args }) => args._[1] === "show");
  assert.equal(shows.length, 1, "records are read in one batch");
  assert.deepEqual(shows[0].runOptions.showIds, ["a", "b"]);
});

test("readProjectSlice reuses one shared read for several projects", async () => {
  const { calls, modules } = spyModules();
  const shared = await readSharedProbes({ cwd: tmpdir(), modules, now: Date.parse("2026-12-07T19:00:00.000Z"), ...frozenProbes });
  const sharedCalls = calls.length;
  const models = await Promise.all(["alpha", "beta"].map((slug) => readProjectSlice(slug, shared, { cwd: tmpdir() })));
  assert.equal(calls.length - sharedCalls > 0, true);
  assert.equal(calls.slice(0, sharedCalls).every(({ args }) => args.user === true), true, "shared probes read only the user card");
  for (const [index, slug] of ["alpha", "beta"].entries()) {
    assert.equal(models[index].project, slug);
  }
  const statusReads = calls.filter(({ args }) => args._.join(" ") === "memory status");
  assert.deepEqual(statusReads.map(({ args }) => args.project), ["alpha", "beta"]);
});

test("readProjectSlice falls back to one show per record when the batch is unknown", async () => {
  const { calls, modules } = spyModules();
  const legacy = { ...modules, runMemory: (args, cwd) => modules.runMemory(args, cwd) };
  await readLiveModel({ cwd: tmpdir(), modules: legacy, now: Date.parse("2026-12-07T19:00:00.000Z"), ...frozenProbes });
  const shows = calls.filter(({ args }) => args._[1] === "show").map(({ args }) => args._[2]);
  assert.deepEqual(shows, [undefined, "a", "b"]);
});

test("buildModel does not invent metrics when fields are missing", () => {
  const now = Date.parse("2026-12-07T19:00:00.000Z");
  const model = buildModel(
    {
      status: { enrolled: false, project: null, records: [] },
      decisions: { decisions: [] },
      showsById: {},
      rotateStatus: { bindings: [], pending: [] },
      usageReport: [],
      promises: [],
      userSintoniaText: "",
      projectSintoniaText: "",
      headlightError: "",
      quotas: { claude: undefined, antigravity: undefined, codex: undefined },
      agyProbe: { status: null, ledger: null, error: "timeout" },
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.hasSignal, false);
  assert.equal(model.north.userQuote, null);
  assert.equal(model.north.projectNorth, null);
  assert.equal(model.decisionsPending.length, 0);
  assert.equal(model.failures.length, 0);

  for (const agent of model.agents) {
    assert.equal(agent.state, "unknown");
    assert.match(agent.detail, /estado desconhecido/);
  }
  assert.equal(model.gastos.context.available, false);
  assert.equal(model.quotas.claude[0].usedPercent, null);
  assert.equal(model.quotas.antigravity[0].usedPercent, null);
  assert.equal(model.promises.total, 0);
});

test("buildModel sorts records newest-first and requires matching revision + evidence for pass status", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "demo-proj",
        records: [
          {
            id: "etapa-1",
            scope: "m1",
            environment: "",
            checkpoint: true,
            conflict: false,
            revisions: [{ revision: "rev-stage-1", state: "open", title: "Etapa aberta" }],
          },
          {
            id: "prova-ok",
            scope: "m1",
            environment: "local",
            conflict: false,
            revisions: [{ revision: "rev-pass-1", state: "pass", title: "Suíte verde" }],
          },
          {
            id: "prova-sem-arquivo",
            scope: "m1",
            environment: "local",
            conflict: false,
            revisions: [{ revision: "rev-pass-missing", state: "pass", title: "Arquivo sumiu" }],
          },
        ],
      },
      decisions: {
        decisions: [
          {
            id: "norte-confianca",
            project: "user",
            scope: "project",
            title: "Norte: 'confiança no final das contas'",
            detail: "",
            origin: "claude",
            state: "approved",
            at: "2026-12-07T10:00:00.000Z",
          },
        ],
      },
      showsById: {
        "etapa-1": [
          {
            id: "etapa-1",
            kind: "next",
            state: "open",
            scope: "m1",
            origin: "claude",
            title: "Etapa aberta",
            detail: "",
            build: "",
            environment: "",
            evidence: { label: "", status: "unavailable" },
            checkpoint: { version: 1, run: "r1", next: "terminar" },
            revision: "rev-stage-1",
            at: "2026-12-07T19:40:00.000Z",
          },
        ],
        "prova-ok": [
          {
            id: "prova-ok",
            kind: "test",
            state: "pass",
            scope: "m1",
            origin: "codex",
            title: "Suíte verde",
            detail: "99/99",
            build: "abc123",
            environment: "local",
            evidence: { label: "log", status: "available" },
            revision: "rev-pass-1",
            at: "2026-12-07T19:42:00.000Z",
          },
        ],
        "prova-sem-arquivo": [
          {
            id: "prova-sem-arquivo",
            kind: "test",
            state: "pass",
            scope: "m1",
            origin: "codex",
            title: "Arquivo sumiu",
            detail: "faltando",
            build: "abc123",
            environment: "local",
            evidence: { label: "log", status: "unavailable" },
            revision: "rev-pass-missing",
            at: "2026-12-07T19:30:00.000Z",
          },
        ],
      },
      rotateStatus: { bindings: [], pending: [] },
      usageReport: [
        {
          session: "aaaa1111bbbb2222",
          client: "claude",
          source: "native-claude",
          currentModel: "claude-opus-5-5",
          totalTokens: 1000,
          context: { inputTokens: 120000, windowTokens: 200000 },
          measuredAt: "2026-12-07T19:44:00.000Z",
        },
        {
          session: "cccc3333dddd4444",
          client: "codex",
          source: "native-codex",
          currentModel: "gpt-6.2-sol",
          totalTokens: 500,
          measuredAt: "2026-12-06T06:13:00.000Z",
        },
      ],
      promises: [
        { id: "p3", title: "Mais recente", ageDays: 0, at: "2026-12-07T12:00:00.000Z" },
        { id: "p1", title: "Mais antigo", ageDays: 8, at: "2026-11-29T12:00:00.000Z" },
        { id: "p2", title: "Do meio", ageDays: 2, at: "2026-12-05T12:00:00.000Z" },
        { id: "p4", title: "Quarto", ageDays: 0, at: "2026-12-07T13:00:00.000Z" },
      ],
      quotas: {
        claude: {
          seven_day: { usedPercent: 92, windowMinutes: 10080, observedAt: Math.floor(now / 1000) },
        },
        antigravity: undefined,
      },
      agyProbe: {
        status: { daemonUp: true, conversations: "10 readable" },
        ledger: [
          {
            ts: "2026-12-07T19:43:00.000Z",
            conversationId: "11111111-1111-4111-8111-111111111111",
            ran_model: "gemini-4-hydrogen",
            title: "teste",
            status: "active",
          },
        ],
        show: {
          steps: [
            { idx: 1, step_type: 15, status: 3 },
            { idx: 2, step_type: 132, status: 2 },
          ],
        },
      },
      claudeProbe: {
        sessions: [
          {
            id: "aaaa1111bbbb2222",
            project: "demo-proj",
            model: "claude-opus-5-5",
            at: Date.parse("2026-12-07T19:44:00.000Z"),
            state: "working",
          },
        ],
        failed: false,
      },
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.north.userQuote, "confiança no final das contas");
  assert.equal(model.north.projectNorth, null);

  assert.deepEqual(model.changes.map((c) => c.id), ["prova-ok", "etapa-1", "prova-sem-arquivo"]);
  assert.equal(model.changes[0].proofStatus, "pass");
  assert.equal(model.changes[1].proofStatus, "open");
  assert.equal(model.changes[2].proofStatus, "open");

  assert.equal(model.agents[0].state, "working");
  assert.equal(model.agents[1].state, "working");
  assert.equal(model.agents[2].state, "unknown");
  assert.match(model.agents[2].detail, /falha ao ler sessões/);

  assert.equal(model.promises.total, 4);
  assert.deepEqual(model.promises.top3.map((p) => p.id), ["p1", "p2", "p3"]);

  assert.equal(model.quotas.claude[0].usedPercent, 92);
  assert.equal(model.quotas.claude[0].label, "Claude · semana usada");
  assert.equal(model.quotas.antigravity[0].usedPercent, null);
  assert.equal(model.gastos.context.usedPercent, 60);
});

test("buildModel formats quota window labels cleanly", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: { project: "demo-proj", records: [] },
      decisions: { decisions: [] },
      quotas: {
        claude: {
          five_hour: { usedPercent: 16, windowMinutes: 300, observedAt: Math.floor(now / 1000) },
          seven_day: { usedPercent: 94, windowMinutes: 10080, observedAt: Math.floor(now / 1000) },
          seven_day_opus: { usedPercent: 40, windowMinutes: 10080, observedAt: Math.floor(now / 1000) },
        },
        codex: {
          primary: { usedPercent: 5, windowMinutes: 1440, observedAt: Math.floor(now / 1000) },
        },
      },
    },
    {
      now,
      quotaEntries: (q) => Object.entries(q ?? {}),
      windowLabel: (e, name) => {
        if (name === "seven_day_opus") return "sem·opus";
        if (e?.windowMinutes === 300) return "5h";
        if (e?.windowMinutes === 10080) return "sem";
        if (e?.windowMinutes === 1440) return "1d";
        return name;
      },
      resetLabel: () => "ter 13:00",
    }
  );

  assert.deepEqual(
    model.quotas.claude.map((m) => m.label),
    ["Claude · 5 h usadas", "Claude · semana usada", "Claude · semana (opus) usada"]
  );
  assert.equal(model.quotas.codex[0].label, "Codex · 1 dia usado");
});

test("buildModel sets hasSignal only on pending decision or failure and redacts secrets", () => {
  const now = Date.parse("2026-12-07T19:45:00.000Z");
  const model = buildModel(
    {
      status: { project: "demo-proj", records: [] },
      decisions: {
        decisions: [
          {
            id: "dec-pendente",
            project: "demo-proj",
            title: "Escolher borda com token=sk-secret1234567890",
            detail: "",
            origin: "claude",
            state: "proposed",
            at: "2026-12-07T19:44:00.000Z",
          },
        ],
      },
      headlightError: "⚠ Último headlight falhou em 2026-12-07T19:40Z (sessão 1234): erro de rede. Refaça com: pathos memory headlight --client claude --session 1234",
      quotas: {},
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.hasSignal, true);
  assert.equal(model.decisionsPending.length, 1);
  assert.equal(model.failures.length, 1);
  assert.doesNotMatch(model.decisionsPending[0].title, /sk-secret/);
  assert.match(model.decisionsPending[0].title, /\[redigido\]/);
});

test("buildModel detects Antigravity state via agy show steps (working, idle HH:MM, unknown)", () => {
  const now = Date.parse("2026-12-07T20:03:00.000Z");

  const finishedModel = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      agyProbe: {
        status: { daemonUp: true, conversations: "62 readable" },
        ledger: [
          {
            ts: "2026-12-07T19:38:51Z",
            conversationId: "f6497529-063b-4344-a552-d192483700c9",
            ran_model: "gemini-4-hydrogen",
            title: "PANORAMA painel vivo",
            status: "active",
          },
        ],
        show: {
          conversationId: "f6497529-063b-4344-a552-d192483700c9",
          total_steps: 121,
          steps: [
            { idx: 119, step_type: 132, status: 3 },
            { idx: 120, step_type: 15, status: 3 },
          ],
          finishedAt: "2026-12-07T19:46:06Z",
        },
        transcriptMeta: {
          at: "2026-12-07T19:46:06Z",
          lastStep: { step_index: 120, type: "PLANNER_RESPONSE", status: "DONE", hasToolCalls: false },
        },
      },
    },
    { now, ...quotaHelpers }
  );
  const agyFinished = finishedModel.agents.find((a) => a.client === "antigravity");
  assert.equal(agyFinished.state, "idle");
  assert.match(agyFinished.detail, /^terminou 16:46/);
  assert.equal(agyFinished.timeLabel, "16:46");

  const liveStatus8Model = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      agyProbe: {
        status: { daemonUp: true, conversations: "65 readable" },
        ledger: [
          {
            ts: "2026-12-07T19:54:46Z",
            conversationId: "78a1a172-b93c-4fdf-8bbc-90cc11f6d46c",
            ran_model: "gemini-4-neon",
            title: "PANORAMA visualizador desenho",
            status: "active",
          },
        ],
        show: {
          conversationId: "78a1a172-b93c-4fdf-8bbc-90cc11f6d46c",
          total_steps: 35,
          steps: [
            { idx: 33, step_type: 132, status: 3 },
            { idx: 34, step_type: 15, status: 8 },
          ],
        },
        transcriptMeta: {
          at: "2026-12-07T19:58:30Z",
          lastStep: { step_index: 33, type: "GENERIC", status: "DONE", hasToolCalls: false },
        },
      },
    },
    { now, ...quotaHelpers }
  );
  const agyNeon8 = liveStatus8Model.agents.find((a) => a.client === "antigravity");
  assert.equal(agyNeon8.state, "working");
  assert.equal(agyNeon8.model, "gemini-4-neon");

  const liveRecentModel = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      agyProbe: {
        status: { daemonUp: true },
        ledger: [
          {
            ts: "2026-12-07T19:54:46Z",
            conversationId: "78a1a172-b93c-4fdf-8bbc-90cc11f6d46c",
            ran_model: "gemini-4-neon",
            title: "PANORAMA visualizador desenho",
            status: "active",
          },
        ],
        show: {
          conversationId: "78a1a172-b93c-4fdf-8bbc-90cc11f6d46c",
          total_steps: 44,
          steps: [
            { idx: 42, step_type: 15, status: 3 },
            { idx: 43, step_type: 132, status: 3 },
          ],
        },
        transcriptMeta: {
          at: "2026-12-07T20:02:46Z",
          lastStep: { step_index: 43, type: "GENERIC", status: "DONE", hasToolCalls: false },
        },
      },
    },
    { now, ...quotaHelpers }
  );
  const agyNeonRecent = liveRecentModel.agents.find((a) => a.client === "antigravity");
  assert.equal(agyNeonRecent.state, "working");

  const unknownModel = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      agyProbe: {
        status: { daemonUp: true },
        ledger: [
          {
            ts: "2026-12-07T19:38:51Z",
            conversationId: "f6497529-063b-4344-a552-d192483700c9",
            ran_model: "gemini-4-hydrogen",
            title: "PANORAMA painel vivo",
            status: "active",
          },
        ],
        show: null,
        showError: "timeout",
      },
    },
    { now, ...quotaHelpers }
  );
  const agyUnknown = unknownModel.agents.find((a) => a.client === "antigravity");
  assert.equal(agyUnknown.state, "unknown");
  assert.match(agyUnknown.detail, /estado desconhecido/);
});

test("buildModel extracts weekly and 5h Gemini quota from agy quota --raw", () => {
  const now = Date.parse("2026-12-07T19:54:00.000Z");
  const modelOk = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      agyQuota: {
        observedAtMs: now,
        error: null,
        raw: {
          response: {
            groups: [
              {
                displayName: "Gemini Models",
                buckets: [
                  {
                    bucketId: "gemini-weekly",
                    window: "weekly",
                    remainingFraction: 0.50068593,
                    resetTime: "2026-12-12T21:57:42Z",
                  },
                  {
                    bucketId: "gemini-5h",
                    window: "5h",
                    remainingFraction: 1,
                    resetTime: "2026-12-08T00:43:53Z",
                  },
                ],
              },
              {
                displayName: "Claude and GPT models",
                buckets: [
                  { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.1 },
                  { bucketId: "3p-5h", window: "5h", remainingFraction: 0.2 },
                ],
              },
            ],
          },
        },
      },
    },
    {
      now,
      quotaEntries: (q) => Object.entries(q ?? {}).sort(([, a], [, b]) => a.windowMinutes - b.windowMinutes),
      windowLabel: (e, name) => (e?.windowMinutes === 300 ? "5h" : e?.windowMinutes === 10080 ? "sem" : name),
      resetLabel: (resetsAt) => (resetsAt ? "sáb 18:57" : ""),
    }
  );

  assert.equal(modelOk.quotas.antigravity.length, 4);
  const q5h = modelOk.quotas.antigravity.find((m) => m.window === "gemini_5h");
  const qWeekly = modelOk.quotas.antigravity.find((m) => m.window === "gemini_weekly");
  assert.equal(q5h.label, "Gemini (Antigravity) · 5 h usadas");
  assert.equal(q5h.usedPercent, 0);
  assert.equal(q5h.source, "agy quota · 16:54");
  assert.equal(qWeekly.label, "Gemini (Antigravity) · semana usada");
  assert.equal(qWeekly.usedPercent, 50);
  assert.equal(qWeekly.source, "agy quota · 16:54");
  assert.equal(qWeekly.resetLabel, "renova sáb 18:57");

  const modelFail = buildModel(
    {
      status: { project: "pathos-panorama", records: [] },
      decisions: { decisions: [] },
      agyQuota: { raw: null, observedAtMs: null, error: "timeout" },
    },
    { now, ...quotaHelpers }
  );
  assert.equal(modelFail.quotas.antigravity[0].usedPercent, null);
  assert.equal(modelFail.quotas.antigravity[0].source, "sem leitura");
});

test("buildModel populates ethos.items from raw.fichas without score and excludes ficha records from changes/mandala", () => {
  const now = Date.parse("2026-12-07T20:00:00.000Z");
  const model = buildModel(
    {
      status: {
        project: "pathos-sintonia",
        records: [
          {
            id: "ficha-abc123def456",
            scope: "m1",
            revisions: [{ revision: "rev-ficha-1", state: "unverified", title: "Ficha do agente: sessão Teste" }],
          },
          {
            id: "prova-real",
            scope: "m1",
            revisions: [{ revision: "rev-prova-1", state: "pass", title: "Teste real" }],
          },
        ],
      },
      showsById: {
        "ficha-abc123def456": [
          {
            id: "ficha-abc123def456",
            kind: "reference",
            state: "unverified",
            scope: "m1",
            origin: "codex",
            title: "Ficha do agente: sessão Teste",
            detail: "- Errado: usou fachada",
            ficha: { version: 1, mission: "m1", stage: "", lines: [{ text: "Errado: usou fachada", verdict: "wrong" }] },
            revision: "rev-ficha-1",
            at: "2026-12-07T19:50:00.000Z",
          },
        ],
        "prova-real": [
          {
            id: "prova-real",
            kind: "test",
            state: "pass",
            scope: "m1",
            origin: "codex",
            title: "Teste real",
            detail: "",
            evidence: { label: "ok", status: "available" },
            revision: "rev-prova-1",
            at: "2026-12-07T19:55:00.000Z",
          },
        ],
      },
      fichas: [
        {
          id: "ficha-abc123def456",
          project: "pathos-sintonia",
          mission: "m1",
          stage: "etapa-2",
          title: "Sessão Teste · Bearer supersecret1234",
          origin: "codex",
          at: "2026-12-07T19:50:00.000Z",
          lines: [
            { text: "Certo: verificou no navegador real", verdict: "right" },
            { text: "Errado: exibiu placeholder com sk-ant-api03-12345678901234567890", verdict: "wrong" },
          ],
        },
      ],
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.changes.some((c) => c.id === "ficha-abc123def456"), false);
  assert.equal(model.changes.some((c) => c.id === "prova-real"), true);
  assert.equal(model.ethos.items.length, 1);
  assert.equal(model.ethos.score, undefined);
  const item = model.ethos.items[0];
  assert.equal(item.id, "ficha-abc123def456");
  assert.equal(item.mission, "m1");
  assert.equal(item.stage, "etapa-2");
  assert.doesNotMatch(item.title, /supersecret1234/);
  assert.equal(item.source, "catalog");
  assert.equal(item.items.length, 2);
  assert.equal(item.items[0].verdict, "certo");
  assert.equal(item.items[1].verdict, "errado");
  assert.doesNotMatch(item.items[1].text, /sk-ant-api03-/);
});

test("buildModel exposes promise originAt, computes ageDays from originAt, and sorts by origin", () => {
  const now = Date.parse("2026-12-08T02:00:00.000Z");
  const model = buildModel(
    {
      status: { project: "mindblower", records: [] },
      decisions: { decisions: [] },
      promises: [
        {
          id: "p-today",
          title: "Promessa manual de ontem",
          project: "_user",
          at: "2026-12-07T01:00:00.000Z",
          ageDays: 1,
        },
        {
          id: "p-origin",
          title: "Promessa antiga varrida hoje",
          project: "mindblower",
          at: "2026-12-08T01:30:00.000Z",
          originAt: "2026-12-05T01:00:00.000Z",
          ageDays: 0,
        },
      ],
    },
    { now, ...quotaHelpers }
  );

  assert.equal(model.promises.total, 2);
  assert.deepEqual(
    model.promises.items.map(({ id, project, at, originAt, ageDays }) => ({ id, project, at, originAt, ageDays })),
    [
      {
        id: "p-origin",
        project: "mindblower",
        at: "2026-12-08T01:30:00.000Z",
        originAt: "2026-12-05T01:00:00.000Z",
        ageDays: 3,
      },
      {
        id: "p-today",
        project: "_user",
        at: "2026-12-07T01:00:00.000Z",
        originAt: null,
        ageDays: 1,
      },
    ]
  );
  assert.equal(model.promises.top3[0].id, "p-origin");
});
