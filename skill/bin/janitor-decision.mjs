import { createHash } from "node:crypto";

// The caller holds the root lock. Only digests, counters and a bounded result
// are persisted. Reserve calls before invoking a model, even if it crashes.
const limit = 8;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const localModel = "Qwen3-1.7B-Q8_0";
const cloudModel = "qwen-3.8-27b";
const outcomes = ["pending", "running", "selected", "uncertain", "unavailable", "budget"];
const date = () => new Date().toISOString().slice(0, 10);
const local = async input => (await import("./janitor-model.mjs")).chooseSentence(input);
const cloud = async input => (await import("./janitor-cerebras.mjs")).chooseCerebras(input);
const valid = n => Number.isSafeInteger(n) && n >= 0;

function daily(previous, day) {
  if (previous === null || previous === undefined) return { day, local: 0, cerebras: 0, inputTokens: 0, outputTokens: 0 };
  if (previous.version !== 1 || !/^\d{4}-\d\d-\d\d$/.test(previous.day) ||
      ![previous.local, previous.cerebras, previous.inputTokens, previous.outputTokens].every(valid)) {
    throw Error("Invalid JANITOR decision ledger. Review before using a model.");
  }
  if (previous.day < day) return daily(null, day);
  const { local, cerebras, inputTokens, outputTokens } = previous;
  return { day: previous.day, local, cerebras, inputTokens, outputTokens };
}

export function usage(previous, allowCerebras, day = date()) {
  return { localModel, allowCerebras, dailyLimit: limit, ...daily(previous, day) };
}

export async function decide(input, {
  digest, previous, save, allowCerebras = false, infer = false, retry = false,
  choose = local, fallback = cloud, reserve, day = date(),
}) {
  const { topic, current, candidates } = input;
  const signature = hash(input);
  const key = hash([1, digest, signature, allowCerebras, localModel, cloudModel]);
  let counts = daily(previous, day);
  const make = (status, choice = 0, model = null, cached = false) => ({
    semantic(value) {
      if (hash(value) !== signature) throw Error("Semantic source or target changed during selection");
      return choice;
    },
    summary: { ...usage({ ...counts, version: 1 }, allowCerebras, day), status, model, cached,
      pending: status !== "matched" && status !== "selected" },
  });
  // Exact membership is a stronger signal than any generated answer.
  if (candidates.includes(current)) return make("matched");
  const validChoice = choice => valid(choice) && choice <= candidates.length;
  if (previous?.key === key && outcomes.includes(previous.status) && validChoice(previous.choice)
      && (previous.status === "selected") === (previous.choice > 0)
      && !(previous.status === "budget" && previous.day < day)
      && !(retry && ["unavailable", "running"].includes(previous.status))) {
    return make(previous.status, previous.choice, previous.model, true);
  }
  if (!infer) return make("pending");
  function record(status, choice = 0, model = null) {
    save({ version: 1, ...counts, key, status, model, choice, at: new Date().toISOString() });
    return make(status, choice, model);
  }
  if (counts.local >= limit) return record("budget");
  counts.local++;
  record("running", 0, localModel);
  let choice;
  try { choice = await choose(input); }
  catch { return record("unavailable", 0, localModel); }
  if (!validChoice(choice)) return record("unavailable", 0, localModel);
  if (choice) return record("selected", choice, localModel);
  if (!allowCerebras) return record("uncertain", 0, localModel);
  const { validateCerebrasInput } = await import("./janitor-cerebras.mjs");
  let safe;
  try { safe = validateCerebrasInput({ topic, candidates }); }
  catch { return record("uncertain", 0, localModel); }
  if (counts.cerebras >= limit || !reserve?.(day)) return record("budget");
  counts.cerebras++;
  record("running", 0, cloudModel);
  let result;
  try { result = await fallback(safe); }
  catch { return record("unavailable", 0, cloudModel); }
  if (!validChoice(result?.choice) || !valid(result.inputTokens) || !valid(result.outputTokens)) {
    return record("unavailable", 0, cloudModel);
  }
  counts.inputTokens += result.inputTokens;
  counts.outputTokens += result.outputTokens;
  const { conflictingFacts } = await import("./janitor-model.mjs");
  const picked = result.choice && !conflictingFacts(candidates, result.choice, topic) ? result.choice : 0;
  return record(picked ? "selected" : "uncertain", picked, cloudModel);
}
