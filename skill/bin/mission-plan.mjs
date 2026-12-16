import { integrationQuestion } from "./n1nd-integration.mjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join, resolve } from "node:path";
import { codexBlockedByPlatform, collectPoolStatus, refusalRecovery, WINDOWS_UAC_FLAG } from "./pool.mjs";
import { listModels } from "./usage-models.mjs";
import { loadRatesCatalog, lookupRate } from "./usage-prices.mjs";
import { captureMissionQuota, CURRENT_WINDOWS, missionModel } from "./mission-measurement.mjs";
import { acceptanceCosts } from "./mission-acceptance.mjs";

export const MISSION_PLAN_SCHEMA = "pathos-mission-plan-v1";
const TASKS = ["code", "review", "summary"];
const ESTIMATE_LABEL = "estimativa sem histórico";
const PLAN_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/;
const FIT = ["cabe", "aperta", "não cabe"];
// Measured 2026-12-08: five agent missions used 5.9M–9.6M tokens, mostly cached reads.
const ESTIMATE_TOKENS = { min: 3_000_000, max: 15_000_000 };
// Provided Hydrogen runs. The failed run was observed to cost 85% more after two drops.
const HYDROGEN_RUNS = [
  { totalTokens: 8_500_000, costUsd: 2.91, failures: 2 },
  { totalTokens: 9_600_000, costUsd: 1.57, failures: 0 },
  { totalTokens: 7_400_000, costUsd: 1.50, failures: 0 },
];

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function estimateModel(client, model, history, rates) {
  const measured = history.filter((item) => item.finalState === "DONE" && item.usage?.totalTokens > 0);
  const seed = client === "antigravity" && model === "gemini-4-hydrogen";
  const source = measured.length ? "missões concluídas" : seed ? "missões Hydrogen de referência" : ESTIMATE_LABEL;
  const data = measured.length ? measured.map((item) => item.usage) : seed ? HYDROGEN_RUNS : [];
  const tokens = median(data.map((item) => item.totalTokens));
  const usd = median(data.map((item) => item.costUsd));
  const failureCounts = history.map((item) => item.failures).filter(Number.isFinite);
  const failures = failureCounts.length ? failureCounts : seed ? HYDROGEN_RUNS.map((item) => item.failures) : [];
  const penalty = failures.length ? 0.425 * failures.reduce((sum, count) => sum + count, 0) / failures.length : 0;
  // Blend measured on 2026-12-08 agent missions: ~90% cached reads, ~9.5% input, ~0.5% output.
  const cacheRate = rates?.cacheReadTokens ?? rates?.inputTokens;
  const blended = [cacheRate, rates?.inputTokens, rates?.outputTokens].every(Number.isFinite)
    ? 0.9 * cacheRate + 0.095 * rates.inputTokens + 0.005 * rates.outputTokens : null;
  const usdRange = usd === null && blended !== null
    ? { min: ESTIMATE_TOKENS.min / 1e6 * blended, max: ESTIMATE_TOKENS.max / 1e6 * blended }
    : null;
  return {
    source, samples: data.length, tokens, usd, penalty, usdEstimated: usd === null,
    tokensRange: tokens === null ? ESTIMATE_TOKENS : null, usdRange,
  };
}

function quotaForecast(account, history) {
  if (account.paid) return { windows: {}, headroomPercent: null, projectedPercent: null, verdict: null };
  const windows = {};
  for (const [name, current] of Object.entries(account.quota ?? {})) {
    const delta = median(history.map((item) => item.quotaDelta?.[name]));
    windows[name] = {
      usedPercent: current.usedPercent,
      headroomPercent: 100 - current.usedPercent,
      resetsAt: current.resetsAt ?? null,
      predictedDeltaPercent: delta,
      projectedPercent: delta === null ? null : current.usedPercent + delta,
      projectedRange: delta === null ? { min: current.usedPercent, max: current.usedPercent + 100 } : null,
    };
  }
  const values = Object.values(windows);
  const used = values.length ? Math.max(...values.map((item) => item.usedPercent)) : null;
  const known = values.map((item) => item.projectedPercent).filter(Number.isFinite);
  const highestKnown = known.length ? Math.max(...known) : null;
  const projectedPercent = known.length > 0 && known.length === values.length ? highestKnown : null;
  const verdict = highestKnown > 100 ? FIT[2] : projectedPercent === null || projectedPercent > 85 ? FIT[1] : FIT[0];
  return { windows, headroomPercent: used === null ? null : 100 - used, projectedPercent, verdict };
}

function briefFingerprint(input, cwd) {
  if (typeof input !== "string" || !input.trim()) throw new Error("Informe um brief ou o caminho de um arquivo.");
  const path = resolve(cwd, input);
  let stat;
  if (!/[\r\n\0]/.test(input)) {
    try {
      stat = statSync(path, { throwIfNoEntry: false });
    } catch (error) {
      if (!["ENAMETOOLONG", "EINVAL", "ENOTDIR"].includes(error.code)) throw error;
    }
  }
  if (stat && !stat.isFile()) throw new Error("O caminho do brief precisa apontar para um arquivo.");
  const content = stat ? readFileSync(path) : Buffer.from(input);
  const brief = { kind: stat ? "file" : "text", bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") };
  const text = stat && /\.(md|txt)$/i.test(input) && content.length <= 16384 && !content.includes(0)
    ? content.toString("utf8").trim() : "";
  return { brief, text };
}

// Only constant suggestions may enter the serialized plan for a private brief.
async function fileHint(cwd, env, text) {
  if (!text || text.includes("\uFFFD")) return "";
  try {
    const { policyFor, trackAdvice } = await import("./n1nd.mjs");
    const decision = policyFor(cwd, env, text);
    return trackAdvice(cwd, env, "brief", decision, ({
      plan: "PATHOS · pathos n1nd --root . plan · preview literal spans only. Validate separately.",
      route: "PATHOS · pathos n1nd route work.jobs.json · verify proposals before acceptance.",
      dispatch: "PATHOS · pathos n1nd dispatch manifest.json · trusted independent batches only.",
    })[decision.choice] || "");
  } catch { return ""; }
}

export async function buildMissionPlan(input, {
  task = "code", risk = null, cwd, env, history = [], now = Date.now(), runAgyFn,
  platform = process.platform, allowWindowsUac = false, light = false,
  catalog = loadRatesCatalog(env.PATHOS_USAGE_RATES),
}) {
  if (!TASKS.includes(task)) throw new Error("--task aceita code, review ou summary.");
  if (risk !== null && !["low", "med", "high"].includes(risk)) throw new Error("--risk aceita low, med ou high.");
  const { brief, text } = briefFingerprint(input, cwd);
  let checklist;
  if (brief.kind === "text" && env.PATHOS_N1ND_AUTO !== "0" && input.length <= 4096) {
    const { splitReadMission, analysisRequest, janitorRequest, catalogRequest, localCatalog } = await import("./n1nd.mjs");
    const { symbolRequest } = await import("./n1nd-symbol.mjs");
    const { compileReadList } = await import("./n1nd-brief.mjs");
    const { npmCommandRequest } = await import("./n1nd-gold.mjs");
    const clauses=splitReadMission(input);
    checklist = compileReadList(clauses?clauses.map(q=>"- "+q).join("\n"):input, {
      specialized: request => janitorRequest(request) || analysisRequest(request) || symbolRequest(request) || npmCommandRequest(request),
      catalogRequest, resolveRead: request => localCatalog(cwd, env, request),
    });
    if (checklist && (light || !checklist.pending)) return {
      schema: MISSION_PLAN_SCHEMA, command: "plan", id: randomUUID(),
      createdAt: new Date(now).toISOString(), task, risk, brief, routing: checklist, options: [], excluded: [],
    };
  }
  if (light) throw new Error("Sem routing de leituras para --light. Use o modo normal, sem --light, com o pedido completo.");
  const hint = checklist ? "" : brief.kind === "text" ? (await import("./n1nd.mjs")).policyHint(cwd, env, input, "inline") : await fileHint(cwd, env, text);
  let routing=checklist;
  if (brief.kind === "file" && input.endsWith(".jobs.json")) {
    const { routeBatch } = await import("./n1nd.mjs");
    const result = routeBatch("route", [input], cwd, env);
    if (result.batch !== brief.sha256) throw new Error("Batch changed during planning.");
    routing = { local: result.local.length, pending: result.pending.length };
    if (!routing.pending) return { schema: MISSION_PLAN_SCHEMA, command: "plan", id: randomUUID(),
      createdAt: new Date(now).toISOString(), task, risk, brief, routing, options: [], excluded: [] };
  }
  const pool = collectPoolStatus({ env, nowMs: now, quotaOptions: CURRENT_WINDOWS });
  const agy = await captureMissionQuota("antigravity", { name: "agy" }, { cwd, env, now, runAgyFn });
  const accounts = pool.accounts.filter((account) => account.loggedIn);
  if (Object.keys(agy.windows).length) accounts.push({ tool: "antigravity", name: "agy", quota: agy.windows });

  const byModel = new Map();
  for (const item of history) {
    const client = item.quotaEnd?.client;
    const model = item.usage?.model ?? item.model;
    if (!client || !model) continue;
    if (item.usage?.models?.length > 1) continue;
    const key = `${client}:${missionModel(client, model, catalog)}`;
    if (!byModel.has(key)) byModel.set(key, []);
    byModel.get(key).push(item);
  }

  const options = [];
  const excluded = [];
  for (const account of accounts) {
    const { tool: client, name } = account;
    if (account.providerRefusal) {
      excluded.push({ client, account: name, reason: refusalRecovery(client, name, account.providerRefusal) });
      continue;
    }
    if (account.exhaustedUntil || Object.values(account.quota ?? {}).some((window) => window.usedPercent >= 100)) {
      excluded.push({ client, account: name, reason: "cota esgotada", blockedUntil: account.exhaustedUntil ?? null });
      continue;
    }
    if (codexBlockedByPlatform(client, { platform, allowWindowsUac })) {
      excluded.push({ client, account: name, reason: `Windows: o sandbox do Codex pede UAC ou falha; o pool não despacha Codex aqui sem ${WINDOWS_UAC_FLAG}` });
      continue;
    }
    const taskModels = listModels({ client, task }, catalog).models;
    const models = account.models?.map((model) => missionModel(client, model, catalog))
      ?? (taskModels.length ? taskModels : listModels({ client }, catalog).models).map((row) => row.model);
    for (const model of new Set(models)) {
      const runs = byModel.get(`${client}:${model}`) ?? [];
      const comparable = runs.filter((run) => run.finalState === "DONE" && run.quotaEnd?.account === name);
      const acceptedCosts = risk === null ? [] : acceptanceCosts(history, task, risk, (run) =>
        run.quotaEnd?.client === client && missionModel(client, run.usage?.model ?? run.model, catalog) === model &&
        !(run.usage?.models?.length > 1));
      options.push({
        client, account: name, model, paid: Boolean(account.paid), reserve: Boolean(account.reserve),
        manual: Boolean(account.manual), approval: account.paid ? "pedir OK do dono" : null,
        estimate: estimateModel(client, model, runs, lookupRate(client, model, {}, catalog)?.rates),
        costUntilAcceptance: { usd: median(acceptedCosts), samples: acceptedCosts.length, task, risk,
          source: acceptedCosts.length ? "missões aceitas com retrabalho medido" : "desconhecido" },
        quota: quotaForecast(account, comparable),
      });
    }
  }
  const tier = (option) => option.paid ? 3 : option.reserve ? 2 : option.manual ? 1 : 0;
  const cost = ({ estimate, costUntilAcceptance }) => costUntilAcceptance.usd ?? (estimate.usd ?? estimate.usdRange?.max ?? Infinity) * (1 + estimate.penalty);
  options.sort((a, b) => tier(a) - tier(b)
    || FIT.indexOf(a.quota.verdict) - FIT.indexOf(b.quota.verdict)
    || cost(a) - cost(b)
    || (b.quota.headroomPercent ?? -1) - (a.quota.headroomPercent ?? -1));
  return { schema: MISSION_PLAN_SCHEMA, command: "plan", id: randomUUID(), createdAt: new Date(now).toISOString(), task, risk, brief, ...(hint ? { hint } : {}), ...(routing ? { routing } : {}), options, excluded };
}

const digest = value => createHash("sha256").update(value).digest("hex");

// complete: answer only when every line resolved locally; otherwise return null before saving or counting anything.
export async function lightMissionPlan(home, input, { cwd, env, task, risk, verifyPlan, complete = false, onPartial, deferCount }) {
  const { PROTOCOL: protocol } = await import("./n1nd-brief.mjs");
  let saved;
  if (verifyPlan !== undefined) {
    if (typeof verifyPlan !== "string" || !PLAN_ID.test(verifyPlan)) throw new Error("--verify-plan exige um UUID.");
    try {
      saved = JSON.parse(readFileSync(join(home, "missions", "plans", `${verifyPlan}.json`), "utf8"));
    } catch {
      throw new Error("Plano --light indisponível para verificação.");
    }
    if (saved?.id !== verifyPlan || saved.protocol !== protocol || saved.schema !== MISSION_PLAN_SCHEMA ||
        saved.command !== "plan") throw new Error("Plano --light inválido.");
  }
  const root = realpathSync(cwd);
  const rootSha256 = digest(root);
  if (saved && saved.rootSha256 !== rootSha256) throw new Error("Pasta diferente da usada no plano --light.");
  const plan = await buildMissionPlan(input, { cwd: root, env, task, risk, light: true });
  const refs = new Map();
  const { local, pending, results, remaining } = plan.routing;
  const compact = results.map(result => {
    const { item, answer, receipt } = result;
    const key = JSON.stringify(answer);
    if (digest(key) !== receipt.answerSha256) throw new Error("Resposta local sem prova válida.");
    const previous = refs.get(key);
    const ref = previous ?? `@${refs.size + 1}`;
    refs.set(key, ref);
    result.ref = ref;
    return previous ? { item, ref } : { item, ref, answer };
  });
  if (complete && (remaining.length || pending || results.length !== local || results.length < 2)) {
    if (local && pending) onPartial?.(plan);
    return null;
  }
  const full = { ...plan, protocol, rootSha256 };
  if (saved) {
    const expected = sanitizedPlan(full);
    if (!isDeepStrictEqual(saved.brief, expected.brief) ||
        !isDeepStrictEqual(saved.routing, expected.routing)) throw new Error("Pedido ou provas divergentes do plano --light.");
    return { verified: true, id: verifyPlan };
  }
  saveMissionPlan(home, full);
  // Count answers actually delivered, once per compact reference. Verification
  // returns above, and a failed save never reaches the telemetry path.
  const count = async () => {
    if (env.PATHOS_N1ND_METRICS !== "0" && results.length) {
      const { metric } = await import("./n1nd.mjs");
      const seen = new Set();
      for (const { ref, receipt } of results) {
        if (seen.has(ref)) continue;
        seen.add(ref);
        metric(root, env, "advice", {
          query: randomUUID().replaceAll("-", ""), channel: "light", elapsed: null,
          status: "completed", detected: true, suggested: false,
          localOperation: receipt.operation,
        });
      }
    }
  };
  if (complete && deferCount) deferCount(count);
  else await count();
  const routing = { local, pending, results: compact, remaining };
  return complete
    ? { protocol, id: plan.id, routing, resultSha256: digest(JSON.stringify(compact)) }
    : { protocol, id: plan.id, routing };
}

// Mixed L1GHT list: local reads stay local; only simple independent questions go to the model.
// eslint-disable-next-line no-control-regex
const BAD_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F�]/;
const MIXED_LIMITS = { answerChars: 4096, outputChars: 65536 };

// Returns null when the request is not an eligible mixed list; never sends refused local reads to the model.
export async function prepareMixedLight(input, { cwd, env, partialPlan }) {
  if (typeof input !== "string" || input.length > 4096) return null;
  const {splitReadMission}=await import("./n1nd.mjs");
  const lines = splitReadMission(input)?.map(q=>"- "+q) ?? input.trim().split(/\r?\n/);
  if (lines.length < 2 || lines.length > 12 || !lines.every(line => /^[-*] \S/.test(line))) return null;
  let root, plan;
  try {
    root = realpathSync(cwd);
    plan = partialPlan ?? await buildMissionPlan(input, { cwd: root, env, light: true });
  } catch { return null; }
  const { local, pending, results, remaining } = plan.routing ?? {};
  if (!Array.isArray(results) || !Array.isArray(remaining) || !results.length || !remaining.length ||
      local !== results.length || pending !== remaining.length || results.length + remaining.length !== lines.length) return null;
  const { analysisRequest, janitorRequest, catalogRequest } = await import("./n1nd.mjs");
  const { symbolRequest } = await import("./n1nd-symbol.mjs");
  const { pendingRead } = await import("./n1nd-brief.mjs");
  const simple = request => typeof request === "string" && (pendingRead.test(request)||integrationQuestion(request)) && !BAD_TEXT.test(request) &&
    !catalogRequest(request) && !janitorRequest(request) && !analysisRequest(request) && !symbolRequest(request);
  if (!remaining.every(({ request }) => simple(request))) return null;
  // Identical questions share a model answer within this single verified snapshot.
  const unique=new Map();
  for(const {item,request} of remaining)if(!unique.has(request))unique.set(request,item);
  const questions=Array.from(unique,([question,id])=>({id,question}));
  const prompt = [
    "L1GHT/1.0 mixed. Responda cada pergunta de forma independente, sem executar nem alterar nada.",
    'Saída: somente JSON {"answers":[{"id":<número>,"answer":"<texto>"}]}, um objeto por id, sem texto fora do JSON.',
    "Perguntas:", JSON.stringify(questions),
  ].join("\n");
  return { input, root, prompt, ids: questions.map(({ id }) => id), items: lines.length, local, snapshot: snapshotOf(plan) };
}

function snapshotOf({ routing }) {
  return {
    results: routing.results.map(({ item, receipt }) => ({ item, proofSha256: digest(JSON.stringify(receipt)) })),
    remaining: routing.remaining.map(({ item, request }) => ({ item, request })),
  };
}

function parseModelAnswers(output, ids) {
  let raw = typeof output === "string" ? output.trim() : "";
  const fence = /^```(?:json)?\s*\n([\s\S]*)\n```$/.exec(raw);
  if (fence) raw = fence[1].trim();
  if (!raw || raw.length > MIXED_LIMITS.outputChars) throw new Error("Saída do modelo vazia ou grande demais.");
  let data;
  try { data = JSON.parse(raw); } catch { throw new Error("Saída do modelo não é JSON válido."); }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).join() !== "answers" ||
      !Array.isArray(data.answers)) throw new Error("Saída do modelo fora do formato esperado.");
  const expected = new Set(ids), answers = new Map();
  for (const entry of data.answers) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || Object.keys(entry).sort().join() !== "answer,id")
      throw new Error("Resposta do modelo com campos inesperados.");
    const { id, answer } = entry;
    if (!Number.isInteger(id) || !expected.has(id)) throw new Error(`ID inesperado na saída do modelo: ${String(id)}.`);
    if (answers.has(id)) throw new Error(`ID duplicado na saída do modelo: ${id}.`);
    if (typeof answer !== "string" || !answer.trim() || answer.length > MIXED_LIMITS.answerChars || BAD_TEXT.test(answer))
      throw new Error(`Resposta inválida para o ID ${id}.`);
    answers.set(id, answer.trim());
  }
  for (const id of ids) if (!answers.has(id)) throw new Error(`ID ausente na saída do modelo: ${id}.`);
  return answers;
}

// Revalidates plan and local content, then merges model answers in original item order.
// Saves the plan; returns the report text and a `count` to run only after delivery.
export async function finalizeMixedLight(home, prepared, output, { env }) {
  const { PROTOCOL: protocol } = await import("./n1nd-brief.mjs");
  const answers = parseModelAnswers(output, prepared.ids);
  const root = realpathSync(prepared.root);
  const plan = await buildMissionPlan(prepared.input, { cwd: root, env, light: true });
  if (!isDeepStrictEqual(snapshotOf(plan), prepared.snapshot)) throw new Error("Conteúdo local ou pedido mudou desde o plano.");
  const { local, results, remaining } = plan.routing;
  const refs = new Map(), merged = new Map();
  for (const result of results) {
    const { item, answer, receipt } = result;
    const key = JSON.stringify(answer);
    if (digest(key) !== receipt.answerSha256) throw new Error("Resposta local sem prova válida.");
    const previous = refs.get(key);
    const ref = previous ?? `@${refs.size + 1}`;
    refs.set(key, ref);
    result.ref = ref;
    merged.set(item, previous ? { item, ref } : { item, ref, answer });
  }
  const first=new Map();
  for (const {item,request} of remaining){
    if(!first.has(request))first.set(request,item);
    const sourceId=first.get(request);
    if(!answers.has(sourceId))throw Error("Missing model answer");
    merged.set(item,{item,source:"model",answer:answers.get(sourceId),...(item===sourceId?{}:{reusedFrom:sourceId})});
  }
  const ordered = [];
  for (let item = 1; item <= prepared.items; item++) {
    if (!merged.has(item)) throw new Error(`Item ${item} sem resposta.`);
    ordered.push(merged.get(item));
  }
  const rootSha256 = digest(root);
  saveMissionPlan(home, { ...plan, protocol, rootSha256 });
  const packet = { protocol, id: plan.id, routing: { local, pending: 0, remote: remaining.length, results: ordered, remaining: [] },
    resultSha256: digest(JSON.stringify(ordered)) };
  const count = async () => {
    if (env.PATHOS_N1ND_METRICS === "0") return;
    const { metric } = await import("./n1nd.mjs");
    const seen = new Set();
    for (const { ref, receipt } of results) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      metric(root, env, "advice", { query: randomUUID().replaceAll("-", ""), channel: "light", elapsed: null,
        status: "completed", detected: true, suggested: false, localOperation: receipt.operation });
    }
  };
  return { text: JSON.stringify(packet) + "\n", resultSha256: packet.resultSha256, local, remote: remaining.length, count };
}

function sanitizedPlan(plan) {
  // Neither instructions, answers nor raw refs belong in mission history.
  let saved = plan;
  if (plan.routing?.results) {
    const { local, pending, results, remaining = [] } = plan.routing;
    saved = { ...plan, routing: {
      local, pending, remaining: remaining.map(({ item }) => ({ item })),
      results: results.map(({ item, ref, receipt }) => {
        const { operation, route, answerSha256, sourceSha256, promptSha256 } = receipt;
        if (plan.protocol) {
          const proofSha256 = digest(JSON.stringify(receipt));
          return { item, ref, receipt: { operation, route, answerSha256, proofSha256,
            ...(sourceSha256 && { sourceSha256 }), ...(promptSha256 && { promptSha256 }) } };
        }
        return { item, receipt: { operation, route, answerSha256, sourceSha256, promptSha256 } };
      }),
    } };
  }
  return saved;
}

export function saveMissionPlan(home, plan) {
  const path = join(home, "missions", "plans", `${plan.id}.json`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const saved = sanitizedPlan(plan);
  writeFileSync(path, JSON.stringify(saved, null, 2) + "\n", { mode: 0o600, flag: "wx" });
}

export function missionPrediction(home, id, client, account, model) {
  if (id === undefined) return null;
  if (typeof id !== "string" || !PLAN_ID.test(id)) throw new Error("--plan precisa do ID retornado por 'pathos mission plan'.");
  const path = join(home, "missions", "plans", `${id}.json`);
  let plan;
  try {
    plan = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(`Plano '${id}' indisponível. Gere outro com 'pathos mission plan'.`);
  }
  const options = plan.options?.filter((option) => option.client === client && option.account === account
    && (!model || option.model === model));
  if (plan.schema !== MISSION_PLAN_SCHEMA || options?.length !== 1) {
    throw new Error("O plano precisa de uma opção correspondente. Confira o motor, --account e --model no JSON do plano.");
  }
  const option = options[0];
  return { planId: id, task: plan.task ?? null, model: option.model, estimate: option.estimate, quota: option.quota };
}

export function missionCalibration(predicted, usage, quotaDelta) {
  if (!predicted) return null;
  const error = (expected, actual) => Number.isFinite(expected) && Number.isFinite(actual) ? actual - expected : null;
  const quota = Object.fromEntries(Object.entries(predicted.quota.windows).map(([name, window]) =>
    [name, error(window.predictedDeltaPercent, quotaDelta[name])]));
  const inRange = (range, actual) => range && Number.isFinite(actual) ? actual >= range.min && actual <= range.max : null;
  const comparable = usage?.models.length === 1 && usage.model === predicted.model;
  return {
    predicted, actual: { usage, quotaDelta },
    modelMatched: usage ? comparable : null,
    error: { tokens: error(predicted.estimate.tokens, usage?.totalTokens), usd: error(predicted.estimate.usd, usage?.costUsd), quota },
    withinRange: { tokens: inRange(predicted.estimate.tokensRange, usage?.totalTokens), usd: inRange(predicted.estimate.usdRange, usage?.costUsd) },
  };
}

export function missionPlanHistory(history) {
  const rows = history.filter((mission) => mission.calibration).map(({ id, archivedAt, finalState, profile, calibration }) =>
    ({ id, archivedAt, finalState, profile: profile ?? null, ...calibration }));
  const observed = history.filter((mission) => mission.automaticPool).map((mission) => ({
    id: mission.id, archivedAt: mission.archivedAt, finalState: mission.finalState, profile: mission.profile,
    client: mission.poolRun?.client, account: mission.account?.name, model: mission.model,
    tokens: mission.usage?.totalTokens ?? null, usd: mission.usage?.costUsd ?? null, quota: mission.quotaDelta ?? {},
  }));
  const absoluteMedian = (values) => median(values.filter(Number.isFinite).map(Math.abs));
  const coverage = (key) => {
    const checked = rows.map((row) => row.withinRange?.[key]).filter((value) => typeof value === "boolean");
    return { inside: checked.filter(Boolean).length, measured: checked.length };
  };
  return {
    schema: MISSION_PLAN_SCHEMA, command: "history", rows, observed,
    medianAbsoluteError: {
      tokens: absoluteMedian(rows.map((row) => row.error.tokens)),
      usd: absoluteMedian(rows.map((row) => row.error.usd)),
      quotaPoints: absoluteMedian(rows.flatMap((row) => Object.values(row.error.quota))),
    },
    rangeCoverage: { tokens: coverage("tokens"), usd: coverage("usd") },
  };
}

export function formatMissionPlan(plan) {
  const label = (plan.hint ? plan.hint + "\n" : "") + (plan.routing ? "N1ND · " + plan.routing.local + " locais, " + plan.routing.pending + " para o agente. " : "") +
    (plan.routing?.results ? JSON.stringify(plan.routing.results.map(({item,answer})=>({item,answer})))+"\n" : "") +
    (plan.routing?.remaining?.length ? "Delegar somente " + JSON.stringify(plan.routing.remaining) + "\n" : "");
  if(plan.routing?.results && !plan.routing.pending)return label+"Leituras locais concluídas. Plano "+plan.id;
  if (plan.routing?.pending === 0) return label + "Confira com pathos agent route. Plano " + plan.id;
  const numbers = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 2 });
  const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const range = (value, bounds, formatter) => value !== null ? formatter.format(value)
    : bounds ? `${formatter.format(bounds.min)}–${formatter.format(bounds.max)}` : "?";
  const paid = plan.options.find((option) => option.paid);
  const shown = plan.options.filter((option) => !option.paid)
    .filter((option, i, all) => all.findIndex((row) => row.client === option.client && row.account === option.account) === i)
    .slice(0, 3);
  if (paid) shown.push(paid);
  const lines = shown.map(({ client, account, model, approval, estimate, quota, costUntilAcceptance }) => {
    const tokens = range(estimate.tokens, estimate.tokensRange, numbers);
    const usd = range(estimate.usd, estimate.usdRange, money);
    const quotaText = quota.projectedPercent !== null ? `${numbers.format(quota.projectedPercent)}%`
      : quota.headroomPercent !== null ? `${numbers.format(quota.headroomPercent)}% livre, projeção incerta` : "cota sem leitura";
    const fit = approval ?? `${quota.verdict} · ${quotaText}`;
    const accepted = costUntilAcceptance?.usd == null ? "aceite: custo desconhecido" : `até aceite: US$ ${money.format(costUntilAcceptance.usd)} (${costUntilAcceptance.samples} amostras)`;
    return `${client}/${account} ${model} · ${fit} · ${tokens} tok, US$ ${usd}${estimate.usdEstimated || estimate.source === ESTIMATE_LABEL ? ` · ${ESTIMATE_LABEL}` : ""} · ${accepted}`;
  });
  const windows = plan.excluded.filter((item) => item.reason.startsWith("Windows:") || item.reason.includes("recusada pelo provedor") || item.reason.includes("indisponível no provedor"))
    .map((item) => `${item.client}/${item.account} fora do plano · ${item.reason}`);
  return [label + `Plano ${plan.id} · ${plan.task} · detalhes em --json`, ...(lines.length ? lines : ["Nenhuma conta disponível."]), ...windows].join("\n");
}

export function formatMissionPlanHistory(history) {
  const error = history.medianAbsoluteError;
  const { tokens, usd } = history.rangeCoverage;
  return [
    `${history.rows.length} missão(ões) com plano vinculado`,
    ...(history.observed?.length ? [`${history.observed.length} missão(ões) registradas pelo pool · medições em --json`] : []),
    `Mediana do erro absoluto · ${error.tokens ?? "—"} tokens · US$ ${error.usd?.toFixed(4) ?? "—"} · ${error.quotaPoints ?? "—"} pp de cota`,
    ...(tokens.measured || usd.measured ? [`Dentro da faixa · tokens ${tokens.inside}/${tokens.measured} · US$ ${usd.inside}/${usd.measured}`] : []),
    "Previsto e real por missão em --json.",
  ].join("\n");
}
