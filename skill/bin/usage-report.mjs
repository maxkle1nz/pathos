import { UNPRICED_LABEL } from "./usage-prices.mjs";
import { readAllUsageEvents } from "./usage-readers.mjs";

export const REPORT_SCHEMA = "pathos-usage-report-v1";
export const DEFAULT_TIMEZONE = "America/Sao_Paulo";
const VALID_MODES = new Set(["daily", "weekly", "monthly", "session", "blocks"]);
const VALID_CLIENTS = new Set(["claude", "codex", "antigravity"]);

function assertTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return timeZone;
  } catch {
    throw new Error(`Fuso horário inválido: ${timeZone}`);
  }
}

export function parseDateInput(raw) {
  if (typeof raw !== "string") return undefined;
  const clean = raw.trim();
  let match = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!match) match = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error(`Data inválida '${raw}'. Use AAAAMMDD ou AAAA-MM-DD.`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error(`Data inexistente '${raw}'.`);
  }
  return { year, month, day, iso: `${match[1]}-${match[2]}-${match[3]}` };
}

function zonedTimeToUtcMs(year, month, day, hour, minute, second, ms, timeZone) {
  let guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
    const h = parts.hour === "24" ? 0 : Number(parts.hour);
    const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), h, Number(parts.minute), Number(parts.second), ms);
    const offset = asUtc - guess;
    guess = targetAsUtc - offset;
  }
  return guess;
}

export function localDateKey(ms, timeZone = DEFAULT_TIMEZONE) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function localWeekKey(ms, timeZone = DEFAULT_TIMEZONE) {
  const iso = localDateKey(ms, timeZone);
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() - date.getUTCDay()); // Sunday start
  return date.toISOString().slice(0, 10);
}

export function localMonthKey(ms, timeZone = DEFAULT_TIMEZONE) {
  return localDateKey(ms, timeZone).slice(0, 7);
}

function createAccumulator() {
  return {
    events: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    cacheCreation5mTokens: 0,
    cacheCreation1hTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    coveredUsd: 0,
    pricedEvents: 0,
    unpricedEvents: 0,
    unpricedModels: new Set(),
  };
}

function addEventToAccumulator(acc, ev) {
  acc.events += 1;
  acc.inputTokens += ev.inputTokens ?? 0;
  acc.cacheReadTokens += ev.cacheReadTokens ?? 0;
  acc.cacheCreationTokens += ev.cacheCreationTokens ?? 0;
  acc.cacheCreation5mTokens += ev.cacheCreation5mTokens ?? 0;
  acc.cacheCreation1hTokens += ev.cacheCreation1hTokens ?? 0;
  acc.outputTokens += ev.outputTokens ?? 0;
  acc.reasoningOutputTokens += ev.reasoningOutputTokens ?? 0;
  acc.totalTokens += ev.totalTokens ?? 0;
  if (ev.unpriced || ev.costUsd === undefined) {
    acc.unpricedEvents += 1;
    acc.unpricedModels.add(ev.model);
  } else {
    acc.pricedEvents += 1;
    acc.coveredUsd += ev.costUsd;
  }
}

function finalizeAccumulator(acc) {
  const unpricedModels = [...acc.unpricedModels].sort();
  const costStatus = unpricedModels.length === 0
    ? "complete"
    : acc.pricedEvents > 0
      ? "partial"
      : "unpriced";
  const costUsd = costStatus === "complete" ? acc.coveredUsd : null;
  return {
    events: acc.events,
    inputTokens: acc.inputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheCreationTokens: acc.cacheCreationTokens,
    cacheCreation5mTokens: acc.cacheCreation5mTokens,
    cacheCreation1hTokens: acc.cacheCreation1hTokens,
    outputTokens: acc.outputTokens,
    reasoningOutputTokens: acc.reasoningOutputTokens,
    totalTokens: acc.totalTokens,
    costUsd,
    coveredUsd: acc.coveredUsd,
    costStatus,
    unpricedModels,
  };
}

function finalizeBucketMap(map) {
  const out = {};
  for (const key of [...map.keys()].sort()) {
    out[key] = finalizeAccumulator(map.get(key));
  }
  return out;
}

function buildRowContainer(meta = {}) {
  return {
    meta,
    acc: createAccumulator(),
    clients: new Map(),
    models: new Map(),
    modelClients: new Map(),
  };
}

function pushEventToRow(row, ev) {
  addEventToAccumulator(row.acc, ev);
  let cAcc = row.clients.get(ev.client);
  if (!cAcc) {
    cAcc = createAccumulator();
    row.clients.set(ev.client, cAcc);
  }
  addEventToAccumulator(cAcc, ev);

  let mAcc = row.models.get(ev.model);
  if (!mAcc) {
    mAcc = createAccumulator();
    row.models.set(ev.model, mAcc);
    row.modelClients.set(ev.model, ev.client);
  }
  addEventToAccumulator(mAcc, ev);
}

function finalizeRow(row) {
  const summary = finalizeAccumulator(row.acc);
  const clients = finalizeBucketMap(row.clients);
  const models = {};
  for (const [model, acc] of [...row.models.entries()].sort((a, b) => b[1].coveredUsd - a[1].coveredUsd || b[1].totalTokens - a[1].totalTokens)) {
    models[model] = {
      client: row.modelClients.get(model),
      ...finalizeAccumulator(acc),
    };
  }
  return {
    ...row.meta,
    ...summary,
    clients,
    models,
  };
}

function aggregateByPeriod(events, keyFn, fieldName) {
  const buckets = new Map();
  for (const ev of events) {
    const key = keyFn(ev.timestampMs);
    let row = buckets.get(key);
    if (!row) {
      row = buildRowContainer({ [fieldName]: key, period: key });
      buckets.set(key, row);
    }
    pushEventToRow(row, ev);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, row]) => finalizeRow(row));
}

function aggregateSessions(events, { id, last } = {}) {
  const sessions = new Map();
  for (const ev of events) {
    const key = `${ev.client}:${ev.sessionId}`;
    let row = sessions.get(key);
    if (!row) {
      row = buildRowContainer({
        client: ev.client,
        sessionId: ev.sessionId,
        project: ev.project ?? null,
        firstActivityMs: ev.timestampMs,
        lastActivityMs: ev.timestampMs,
      });
      sessions.set(key, row);
    }
    if (!row.meta.project && ev.project) row.meta.project = ev.project;
    if (ev.timestampMs < row.meta.firstActivityMs) row.meta.firstActivityMs = ev.timestampMs;
    if (ev.timestampMs > row.meta.lastActivityMs) row.meta.lastActivityMs = ev.timestampMs;
    pushEventToRow(row, ev);
  }

  let list = [...sessions.values()].map((row) => {
    const out = finalizeRow({
      ...row,
      meta: {
        client: row.meta.client,
        sessionId: row.meta.sessionId,
        project: row.meta.project,
        firstActivity: new Date(row.meta.firstActivityMs).toISOString(),
        lastActivity: new Date(row.meta.lastActivityMs).toISOString(),
        _lastActivityMs: row.meta.lastActivityMs,
      },
    });
    return out;
  });

  if (id) {
    const needle = String(id).trim();
    list = list.filter((s) => s.sessionId === needle || s.sessionId.startsWith(needle));
  }

  list.sort((a, b) => b._lastActivityMs - a._lastActivityMs);
  if (Number.isInteger(last) && last > 0) {
    list = list.slice(0, last);
  }
  return list.map(({ _lastActivityMs, ...rest }) => rest);
}

function aggregateBlocks(events, { sessionLengthHours = 5, activeOnly = false, recentOnly = false, now = Date.now() } = {}) {
  const durationMs = sessionLengthHours * 3600 * 1000;
  const blocks = [];
  let current = null;

  for (const ev of events) {
    if (!current || ev.timestampMs >= current.endMs) {
      if (current && ev.timestampMs - current.actualEndMs >= durationMs) {
        // Record implicit gap metadata when a full billing window had zero activity.
        blocks.push({
          id: `${new Date(current.endMs).toISOString()}__gap`,
          startTime: new Date(current.endMs).toISOString(),
          endTime: new Date(Math.floor(ev.timestampMs / 3600000) * 3600000).toISOString(),
          actualEndTime: null,
          isActive: false,
          isGap: true,
          events: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          cacheCreation5mTokens: 0,
          cacheCreation1hTokens: 0,
          outputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
          costUsd: 0,
          coveredUsd: 0,
          costStatus: "complete",
          unpricedModels: [],
          clients: {},
          models: {},
        });
      }
      const startMs = Math.floor(ev.timestampMs / 3600000) * 3600000;
      const endMs = startMs + durationMs;
      current = {
        startMs,
        endMs,
        actualEndMs: ev.timestampMs,
        row: buildRowContainer({
          id: new Date(startMs).toISOString(),
          startTime: new Date(startMs).toISOString(),
          endTime: new Date(endMs).toISOString(),
          isGap: false,
        }),
      };
      blocks.push(current);
    }
    if (ev.timestampMs > current.actualEndMs) current.actualEndMs = ev.timestampMs;
    pushEventToRow(current.row, ev);
  }

  let finalized = blocks.map((entry) => {
    if (entry.isGap) return entry;
    const isActive = now >= entry.startMs && now < entry.endMs;
    const base = finalizeRow({
      ...entry.row,
      meta: {
        ...entry.row.meta,
        actualEndTime: new Date(entry.actualEndMs).toISOString(),
        isActive,
        _startMs: entry.startMs,
        _endMs: entry.endMs,
      },
    });
    const elapsedMinutes = Math.max(1, (Math.min(now, entry.endMs) - entry.startMs) / 60000);
    const remainingMinutes = Math.max(0, Math.round((entry.endMs - now) / 60000));
    const tokensPerMinute = Math.round(base.totalTokens / elapsedMinutes);
    const costPerHour = base.costUsd !== null ? (base.costUsd / elapsedMinutes) * 60 : null;
    const projection = isActive
      ? {
        totalTokens: Math.round(tokensPerMinute * (sessionLengthHours * 60)),
        costUsd: costPerHour !== null ? costPerHour * sessionLengthHours : null,
        remainingMinutes,
      }
      : null;
    return {
      ...base,
      burnRate: { tokensPerMinute, costPerHour },
      projection,
    };
  });

  if (activeOnly) {
    finalized = finalized.filter((b) => !b.isGap && b.isActive);
  } else if (recentOnly) {
    const cutoff = now - 3 * 24 * 3600 * 1000;
    finalized = finalized.filter((b) => !b.isGap && (b.isActive || b._startMs >= cutoff));
  }

  return finalized.map(({ _startMs, _endMs, ...rest }) => rest);
}

export function buildUsageReport(options = {}) {
  const mode = options.mode ?? "daily";
  if (!VALID_MODES.has(mode)) {
    throw new Error(`Modo de relatório inválido: ${mode}. Use daily, weekly, monthly, session ou blocks.`);
  }
  const timeZone = assertTimeZone(options.timezone ?? DEFAULT_TIMEZONE);
  const clients = options.clients?.length ? options.clients : undefined;
  if (clients) {
    for (const c of clients) {
      if (!VALID_CLIENTS.has(c)) throw new Error(`Cliente inválido '${c}'. Use claude, codex ou antigravity.`);
    }
  }

  const sinceDate = parseDateInput(options.since);
  const untilDate = parseDateInput(options.until);
  const sinceMs = sinceDate
    ? zonedTimeToUtcMs(sinceDate.year, sinceDate.month, sinceDate.day, 0, 0, 0, 0, timeZone)
    : options.sinceMs;
  const untilMs = untilDate
    ? zonedTimeToUtcMs(untilDate.year, untilDate.month, untilDate.day, 23, 59, 59, 999, timeZone)
    : options.untilMs;
  if (sinceMs !== undefined && untilMs !== undefined && sinceMs > untilMs) {
    throw new Error("Intervalo inválido: --since é posterior a --until.");
  }

  const sessionLengthHours = options.sessionLength !== undefined ? Number(options.sessionLength) : 5;
  if (!Number.isFinite(sessionLengthHours) || sessionLengthHours <= 0 || sessionLengthHours > 24) {
    throw new Error("--session-length deve estar entre 1 e 24 horas.");
  }
  const last = options.last !== undefined ? Number(options.last) : undefined;
  if (last !== undefined && (!Number.isInteger(last) || last <= 0)) {
    throw new Error("--last deve ser um inteiro positivo.");
  }

  const now = options.now ?? Date.now();
  const { events, warnings, catalog, accounts: accountsRead } = readAllUsageEvents({
    clients,
    sinceMs,
    untilMs,
    roots: options.roots,
    env: options.env,
    pool: options.pool,
    catalog: options.catalog,
    sessionId: mode === "session" && options.exactSession ? options.id : undefined,
  });

  const totalsAcc = createAccumulator();
  const clientMap = new Map();
  const modelMap = new Map();
  const modelClients = new Map();
  // Per pool account, split into the main session and in-session subagents (Agent tool).
  const accountMap = new Map();
  const roleMap = new Map();
  const roleOf = (ev) => ev.isSubagent ? "subagente" : "principal";
  const bump = (map, key) => {
    let acc = map.get(key);
    if (!acc) map.set(key, acc = createAccumulator());
    return acc;
  };
  for (const item of accountsRead ?? []) {
    if (!accountMap.has(`${item.client}/${item.account}`)) {
      accountMap.set(`${item.client}/${item.account}`, { client: item.client, account: item.account, readable: item.readable, roles: new Map() });
    }
  }

  for (const ev of events) {
    addEventToAccumulator(bump(roleMap, roleOf(ev)), ev);
    const accountKey = `${ev.client}/${ev.account ?? "-"}`;
    if (ev.client !== "antigravity") {
      let entry = accountMap.get(accountKey);
      if (!entry) accountMap.set(accountKey, entry = { client: ev.client, account: ev.account ?? null, readable: true, roles: new Map() });
      addEventToAccumulator(bump(entry.roles, "total"), ev);
      addEventToAccumulator(bump(entry.roles, roleOf(ev)), ev);
    }
    addEventToAccumulator(totalsAcc, ev);
    let cAcc = clientMap.get(ev.client);
    if (!cAcc) {
      cAcc = createAccumulator();
      clientMap.set(ev.client, cAcc);
    }
    addEventToAccumulator(cAcc, ev);

    let mAcc = modelMap.get(ev.model);
    if (!mAcc) {
      mAcc = createAccumulator();
      modelMap.set(ev.model, mAcc);
      modelClients.set(ev.model, ev.client);
    }
    addEventToAccumulator(mAcc, ev);
  }

  let rows;
  if (mode === "daily") {
    rows = aggregateByPeriod(events, (ms) => localDateKey(ms, timeZone), "date");
  } else if (mode === "weekly") {
    rows = aggregateByPeriod(events, (ms) => localWeekKey(ms, timeZone), "week");
  } else if (mode === "monthly") {
    rows = aggregateByPeriod(events, (ms) => localMonthKey(ms, timeZone), "month");
  } else if (mode === "session") {
    rows = aggregateSessions(events, { id: options.id, last });
  } else {
    rows = aggregateBlocks(events, {
      sessionLengthHours,
      activeOnly: !!options.active,
      recentOnly: !!options.recent,
      now,
    });
  }

  const totals = finalizeAccumulator(totalsAcc);
  const clientSummary = finalizeBucketMap(clientMap);
  const modelSummary = {};
  for (const [model, acc] of [...modelMap.entries()].sort((a, b) => b[1].coveredUsd - a[1].coveredUsd || b[1].totalTokens - a[1].totalTokens)) {
    modelSummary[model] = {
      client: modelClients.get(model),
      ...finalizeAccumulator(acc),
    };
  }

  const accountSummary = {};
  for (const key of [...accountMap.keys()].sort()) {
    const entry = accountMap.get(key);
    const roles = Object.fromEntries([...entry.roles].map(([role, acc]) => [role, finalizeAccumulator(acc)]));
    accountSummary[key] = {
      client: entry.client,
      account: entry.account,
      status: entry.readable ? "lida" : "sem leitura",
      ...(roles.total ?? finalizeAccumulator(createAccumulator())),
      principal: roles.principal ?? null,
      subagente: roles.subagente ?? null,
    };
  }

  return {
    schema: REPORT_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    mode,
    timezone: timeZone,
    filters: {
      since: sinceDate?.iso ?? null,
      until: untilDate?.iso ?? null,
      clients: clients ?? ["claude", "codex", "antigravity"],
      id: options.id ?? null,
      last: last ?? null,
      active: !!options.active,
      recent: !!options.recent,
      sessionLengthHours,
    },
    catalog: {
      id: catalog.id,
      verifiedOn: catalog.verifiedOn,
    },
    warnings,
    unpricedModels: totals.unpricedModels,
    totals,
    clients: clientSummary,
    accounts: accountSummary,
    agents: finalizeBucketMap(roleMap),
    models: modelSummary,
    rows,
  };
}

function fmtInt(value) {
  return Number.isFinite(value) ? value.toLocaleString("pt-BR") : "—";
}

export function fmtUsd(summary) {
  if (!summary) return "—";
  if (summary.costStatus === "complete" && Number.isFinite(summary.costUsd)) {
    return `$${summary.costUsd.toFixed(2)}`;
  }
  if (summary.costStatus === "partial" && Number.isFinite(summary.coveredUsd)) {
    return `$${summary.coveredUsd.toFixed(2)} (+ ${UNPRICED_LABEL})`;
  }
  return UNPRICED_LABEL;
}

function renderTable(headers, rows, alignments) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i] ?? "").length)));
  const pad = (val, i) => (alignments[i] === "r" ? String(val).padStart(widths[i]) : String(val).padEnd(widths[i]));
  const line = (cells) => cells.map(pad).join("  ");
  const sepLine = widths.map((w) => "-".repeat(w)).join("  ");
  return [line(headers), sepLine, ...rows.map(line)].join("\n");
}

export function formatUsageReport(report) {
  const out = [];
  const filterBits = [`fuso=${report.timezone}`, `clientes=${report.filters.clients.join(",")}`];
  if (report.filters.since) filterBits.push(`desde=${report.filters.since}`);
  if (report.filters.until) filterBits.push(`até=${report.filters.until}`);
  out.push(`PATHOS · Relatório de Uso & Custo API (${report.mode}) · ${filterBits.join(" · ")}`);
  out.push("");

  if (!report.rows.length) {
    out.push("Nenhum evento encontrado para os filtros selecionados.");
  } else {
    const labelHeader = report.mode === "daily" ? "Data"
      : report.mode === "weekly" ? "Semana"
      : report.mode === "monthly" ? "Mês"
      : report.mode === "session" ? "Sessão"
      : "Janela (UTC/ISO)";
    const tableRows = report.rows.map((row) => {
      if (row.isGap) {
        return [`${row.startTime.slice(0, 16)} (intervalo)`, "-", "0", "0", "0", "0", "0", "$0.00"];
      }
      const key = row.date ?? row.week ?? row.month
        ?? (row.sessionId ? `${row.client}:${row.sessionId.slice(0, 14)}` : `${row.startTime.slice(0, 16)}${row.isActive ? "*" : ""}`);
      const clientList = Object.keys(row.clients ?? {}).join(",") || row.client || "-";
      return [
        key,
        clientList,
        fmtInt(row.inputTokens),
        fmtInt(row.cacheReadTokens),
        fmtInt(row.cacheCreationTokens),
        fmtInt(row.outputTokens),
        fmtInt(row.totalTokens),
        fmtUsd(row),
      ];
    });
    if (report.mode !== "blocks") {
      tableRows.push([
        "TOTAL",
        Object.keys(report.clients).join(",") || "-",
        fmtInt(report.totals.inputTokens),
        fmtInt(report.totals.cacheReadTokens),
        fmtInt(report.totals.cacheCreationTokens),
        fmtInt(report.totals.outputTokens),
        fmtInt(report.totals.totalTokens),
        fmtUsd(report.totals),
      ]);
    }
    out.push(renderTable(
      [labelHeader, "Clientes", "Entrada", "Cache Lido", "Cache Grav.", "Saída", "Total Tok", "Est. API"],
      tableRows,
      ["l", "l", "r", "r", "r", "r", "r", "r"],
    ));
  }

  const clientEntries = Object.entries(report.clients);
  if (clientEntries.length) {
    out.push("");
    out.push("Por cliente:");
    out.push(renderTable(
      ["Cliente", "Eventos", "Entrada", "Cache Lido", "Cache Grav.", "Saída", "Total Tok", "Est. API"],
      clientEntries.map(([client, s]) => [
        client,
        fmtInt(s.events),
        fmtInt(s.inputTokens),
        fmtInt(s.cacheReadTokens),
        fmtInt(s.cacheCreationTokens),
        fmtInt(s.outputTokens),
        fmtInt(s.totalTokens),
        fmtUsd(s),
      ]),
      ["l", "r", "r", "r", "r", "r", "r", "r"],
    ));
  }

  const accountEntries = Object.entries(report.accounts ?? {});
  if (accountEntries.length) {
    out.push("");
    out.push("Por conta (principal vs subagente):");
    const share = (part, whole) => whole > 0
      ? `${(Math.round((part / whole) * 1000) / 10).toLocaleString("pt-BR")}%` : "—";
    out.push(renderTable(
      ["Conta", "Status", "Total Tok", "Est. API", "Principal Tok", "Subagente Tok", "Subagente API", "% Sub."],
      accountEntries.map(([key, s]) => [
        key,
        s.status,
        fmtInt(s.totalTokens),
        fmtUsd(s),
        s.principal ? fmtInt(s.principal.totalTokens) : "—",
        s.subagente ? fmtInt(s.subagente.totalTokens) : "—",
        s.subagente ? fmtUsd(s.subagente) : "—",
        share(s.subagente?.totalTokens ?? 0, s.totalTokens),
      ]),
      ["l", "l", "r", "r", "r", "r", "r", "r"],
    ));
  }

  const modelEntries = Object.entries(report.models);
  if (modelEntries.length) {
    out.push("");
    out.push("Por modelo:");
    out.push(renderTable(
      ["Modelo", "Cliente", "Entrada", "Cache Lido", "Cache Grav.", "Saída", "Total Tok", "Est. API"],
      modelEntries.map(([model, s]) => [
        model,
        s.client ?? "-",
        fmtInt(s.inputTokens),
        fmtInt(s.cacheReadTokens),
        fmtInt(s.cacheCreationTokens),
        fmtInt(s.outputTokens),
        fmtInt(s.totalTokens),
        fmtUsd(s),
      ]),
      ["l", "l", "r", "r", "r", "r", "r", "r"],
    ));
  }

  if (report.unpricedModels.length) {
    out.push("");
    out.push(`Aviso: modelos ${UNPRICED_LABEL} (${report.unpricedModels.join(", ")}) foram mantidos fora do total exato em dólar.`);
  }
  if (report.warnings.length) {
    out.push("");
    for (const w of report.warnings) out.push(`Aviso: ${w}`);
  }
  out.push("");
  out.push(`Catálogo: ${report.catalog.id} (verificado em ${report.catalog.verifiedOn}) · valores em US$ são estimativas equivalentes de API.`);
  return out.join("\n");
}

export function resolveReportArgs(args) {
  const positionalMode = VALID_MODES.has(args._?.[2]) ? args._[2] : undefined;
  const activeFlags = ["daily", "weekly", "monthly", "session", "blocks"].filter((flag) => Boolean(args[flag]));
  if (activeFlags.length > 1) {
    throw new Error(`Use apenas um modo por vez (${activeFlags.map((f) => `--${f}`).join(", ")}).`);
  }
  const mode = activeFlags[0] ?? positionalMode ?? "daily";
  const isReportQuery = Boolean(
    activeFlags.length ||
    positionalMode ||
    args.since !== undefined ||
    args.until !== undefined ||
    args.client !== undefined ||
    args.timezone !== undefined ||
    args.last !== undefined ||
    args.id !== undefined ||
    args.active ||
    args.recent ||
    args.sessionLength !== undefined ||
    args.offline,
  );
  if (!isReportQuery) return null;

  const clients = typeof args.client === "string"
    ? args.client.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    : undefined;

  return {
    mode,
    since: typeof args.since === "string" ? args.since : undefined,
    until: typeof args.until === "string" ? args.until : undefined,
    timezone: typeof args.timezone === "string" ? args.timezone : DEFAULT_TIMEZONE,
    clients,
    id: typeof args.id === "string" ? args.id : (typeof args.session === "string" ? args.session : undefined),
    last: args.last,
    active: Boolean(args.active),
    recent: Boolean(args.recent),
    sessionLength: args.sessionLength,
  };
}

export function runUsageReportCli(args) {
  if (args.project !== undefined) {
    throw new Error("--project is not supported for usage report.");
  }
  const options = resolveReportArgs(args);
  if (!options) return false;
  const report = buildUsageReport(options);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatUsageReport(report));
  }
  return true;
}
