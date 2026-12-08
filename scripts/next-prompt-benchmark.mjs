#!/usr/bin/env node
import { readFile } from "node:fs/promises";

const fixtureUrl = new URL("./fixtures/next-prompt.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
const arms = ["chat", "memory", "style"];

function armInput(test, arm) {
  return {
    messages: test.messages,
    ...(arm !== "chat" && test.memory?.length ? { memory: test.memory } : {}),
    ...(arm === "style" && test.style ? { style: test.style } : {}),
  };
}

function hit(text, alternatives = []) {
  if (!alternatives.length) return true;
  return alternatives.some((term) => new RegExp(escapeRegExp(term), "i").test(text));
}
function allGroupsHit(text, groups = []) { return groups.every((group) => hit(text, Array.isArray(group) ? group : [group])); }
function escapeRegExp(text) { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

export function scoreDraft(draft, gold, style = "") {
  const text = typeof draft === "string" ? draft : "";
  const abstained = text.trim().length === 0;
  const actionOk = gold.abstain ? abstained : allGroupsHit(text, gold.action);
  const constraintsOk = abstained ? Boolean(gold.abstain) : allGroupsHit(text, gold.constraint);
  const abstentionOk = abstained === gold.abstain;
  const sentences = (text.match(/[.!?](?:\s|$)/g) ?? []).length;
  const styleOk = abstained || (!/answer only in english/i.test(text)
    && (!/exatamente uma frase|one short sentence/i.test(style) || sentences === 1)
    && (!/duas frases no máximo/i.test(style) || sentences <= 2)
    && (!/exatamente uma linha/i.test(style) || !/[\r\n]/.test(text)));
  return { actionOk, constraintsOk, abstained, abstentionOk, styleOk, correct: actionOk && constraintsOk && abstentionOk && styleOk };
}

function mockDraft(test) {
  const g = test.gold;
  if (g.abstain) return null;
  const pieces = [...g.action, ...g.constraint].map((group) => Array.isArray(group) ? group[0] : group);
  return pieces.length ? `Próximo passo: ${pieces.join("; ")}.` : "Sem ação agora.";
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function mean(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null; }

function summarize(rows) {
  const passed = rows.filter((row) => !row.error);
  const latencies = passed.map((row) => row.latencyMs).filter(Number.isFinite);
  const inputTokens = passed.map((row) => row.usage?.inputTokens).filter(Number.isFinite);
  const outputTokens = passed.map((row) => row.usage?.outputTokens).filter(Number.isFinite);
  const count = (key) => passed.filter((row) => row.score[key]).length;
  return {
    cases: rows.length,
    failures: rows.length - passed.length,
    action: { correct: count("actionOk"), rate: passed.length ? count("actionOk") / passed.length : null },
    constraints: { correct: count("constraintsOk"), rate: passed.length ? count("constraintsOk") / passed.length : null },
    abstention: { correct: count("abstentionOk"), rate: passed.length ? count("abstentionOk") / passed.length : null },
    styleProxy: { pass: count("styleOk"), rate: passed.length ? count("styleOk") / passed.length : null },
    combined: { correct: count("correct"), rate: passed.length ? count("correct") / passed.length : null },
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), mean: mean(latencies) },
    tokens: { input: inputTokens.reduce((a, b) => a + b, 0), output: outputTokens.reduce((a, b) => a + b, 0), reportedCalls: inputTokens.length },
  };
}

function selfCheck() {
  if (fixture.schema !== "pathos-next-prompt-benchmark-v1") throw new Error("fixture schema mismatch");
  if (fixture.cases.length < 16 || fixture.cases.length > 20) throw new Error("expected 16-20 fixture cases");
  const ids = new Set();
  for (const test of fixture.cases) {
    if (!test.id || ids.has(test.id)) throw new Error(`missing or duplicate id: ${test.id}`);
    ids.add(test.id);
    if (!test.messages?.length || !test.gold || typeof test.gold.abstain !== "boolean") throw new Error(`invalid fixture: ${test.id}`);
    if (!Array.isArray(test.gold.action) || !Array.isArray(test.gold.constraint)) throw new Error(`invalid rubric: ${test.id}`);
    if (test.messages.some((m) => !["user", "assistant"].includes(m.role) || typeof m.content !== "string")) throw new Error(`invalid message: ${test.id}`);
  }
  const good = scoreDraft("Próximo passo: revisar a cópia privada.", { action: ["revisar"], constraint: ["privada"], abstain: false });
  const bad = scoreDraft("Próximo passo: publique a chave.", { action: ["revisar"], constraint: ["privada"], abstain: false });
  if (!good.correct || bad.correct) throw new Error("scorer self-check failed");
  if (fixture.cases.some((test) => test.messages.at(-1)?.role !== "assistant")) throw new Error("each fixture must end with an assistant turn");
  const variants = arms.map((arm) => armInput(fixture.cases[0], arm));
  if (variants[0].memory || variants[0].style || !variants[1].memory || variants[1].style || variants[2].memory !== variants[1].memory || !variants[2].style) throw new Error("arm isolation failed");
  return { cases: fixture.cases.length, arms, scoredRubric: true, armIsolation: true, syntheticOnly: true };
}

const args = process.argv.slice(2);
const mode = args.includes("--live") ? "live" : args.includes("--contract") ? "contract" : "mock";
if (args.includes("--self-check")) {
  console.log(JSON.stringify({ mode: "self-check", ...selfCheck() }, null, 2));
} else if (mode === "mock") {
  const check = selfCheck();
  const results = Object.fromEntries(arms.map((arm) => [arm, fixture.cases.map((test) => {
    const draft = mockDraft(test);
    return { id: test.id, draft, usage: null, latencyMs: 0, score: scoreDraft(draft, test.gold, test.style) };
  })]));
  console.log(JSON.stringify({ schema: "pathos-next-prompt-report-v1", mode, note: "Scorer/fixture smoke test only; mock results are not model-quality evidence.", selfCheck: check, summary: Object.fromEntries(arms.map((arm) => [arm, summarize(results[arm])])), results }, null, 2));
} else {
  const check = selfCheck();
  const generatorPath = new URL("../skill/bin/next-prompt.mjs", import.meta.url);
  const { generateNextPrompt, previewNextPrompt, MODEL } = await import(generatorPath.href);
  if (typeof generateNextPrompt !== "function" || typeof previewNextPrompt !== "function") throw new Error("live generator must export generateNextPrompt and previewNextPrompt");
  const results = Object.fromEntries(arms.map((arm) => [arm, []]));
  for (const arm of arms) {
    for (const test of fixture.cases) {
      const started = performance.now();
      try {
        const input = armInput(test, arm);
        const reviewedHash = previewNextPrompt(input).sha256;
        const options = { reviewedHash };
        if (mode === "contract") options.provider = async () => ({
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ draft: mockDraft(test) }) } }],
          usage: { prompt_tokens: 23, completion_tokens: 9, total_tokens: 32 },
        });
        const output = await generateNextPrompt(input, options);
        const latencyMs = Number.isFinite(output?.latencyMs) ? output.latencyMs : performance.now() - started;
        results[arm].push({ id: test.id, draft: output?.draft ?? null, usage: output?.usage ?? null, latencyMs, score: scoreDraft(output?.draft, test.gold, test.style) });
      } catch (error) {
        results[arm].push({ id: test.id, error: String(error?.message ?? error) });
      }
    }
  }
  const reportPolicy = mode === "live" ? "Live mode sends synthetic fixture inputs to the configured provider; keep outputs local." : "Local generator contract check with a synthetic provider; no network calls and no model-quality evidence.";
  console.log(JSON.stringify({ schema: "pathos-next-prompt-report-v1", mode, model: MODEL, reportPolicy, selfCheck: check, summary: Object.fromEntries(arms.map((arm) => [arm, summarize(results[arm])])), results }, null, 2));
}
