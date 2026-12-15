import { createHash } from "node:crypto";

// The caller holds the root lock. Only digests, counters and a bounded result
// are persisted. Reserve calls before invoking a model, even if it crashes.
const hourlyLimit = 2;
const dailyLimit = 24 * hourlyLimit;
const localDailyLimit = 48;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const localModel = "Qwen3-1.7B-Q8_0";
const cloudModel = "qwen-3.8-27b";
const outcomes = ["pending", "running", "selected", "uncertain", "unavailable", "budget"];
const utcHour = day => {
  const now = new Date().toISOString();
  return (day ?? now.slice(0, 10)) + now.slice(10, 13);
};
const local = async input => (await import("./janitor-model.mjs")).chooseSentence(input);
const cloud = async (input, reservedHour) => (await import("./janitor-cerebras.mjs")).chooseCerebras(input, reservedHour);
const valid = n => Number.isSafeInteger(n) && n >= 0;

function daily(previous, day, hour) {
  if (!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3])$/.test(hour) || hour.slice(0, 10) !== day) {
    throw Error("Invalid JANITOR decision hour.");
  }
  if (previous === null || previous === undefined) return { day, hour, local: 0, cerebras: 0,
    hourCerebras: 0, inputTokens: 0, outputTokens: 0 };
  if (previous.version !== 1 || !/^\d{4}-\d\d-\d\d$/.test(previous.day) ||
      (previous.hour !== undefined && (!valid(previous.hourCerebras) ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3])$/.test(previous.hour) || previous.hour.slice(0, 10) !== previous.day)) ||
      ![previous.local, previous.cerebras, previous.inputTokens, previous.outputTokens].every(valid)) {
    throw Error("Invalid JANITOR decision ledger. Review before using a model.");
  }
  if (previous.day < day) return daily(null, day, hour);
  const { local, cerebras, inputTokens, outputTokens } = previous;
  // Existing v1 daily ledgers lack hourly information. Their actual project
  // reservations, including legacy slots, are checked separately on disk.
  const hourCerebras = previous.hour === hour ? previous.hourCerebras : 0;
  return { day, hour, local, cerebras, hourCerebras, inputTokens, outputTokens };
}

export function usage(previous, allowCerebras, day, hour = utcHour(day)) {
  return { localModel, allowCerebras, dailyLimit, hourlyLimit, localDailyLimit,
    ...daily(previous, day ?? hour.slice(0, 10), hour) };
}

export async function decide(input, {
  digest, previous, save, allowCerebras = false, infer = false, retry = false,
  choose = local, fallback = cloud, reserve, day, hour,
}) {
  const { topic, current, candidates } = input;
  const signature = hash(input);
  const key = hash([1, digest, signature, allowCerebras, localModel, cloudModel]);
  const start = hour ?? utcHour(day);
  let counts = daily(previous, day ?? start.slice(0, 10), start);
  const make = (status, choice = 0, model = null, cached = false) => ({
    semantic(value) {
      if (hash(value) !== signature) throw Error("Semantic source or target changed during selection");
      return choice;
    },
    summary: { ...usage({ ...counts, version: 1 }, allowCerebras, counts.day, counts.hour), status, model, cached,
      pending: status !== "matched" && status !== "selected" },
  });
  // Exact membership is a stronger signal than any generated answer.
  if (candidates.includes(current)) return make("matched");
  const validChoice = choice => valid(choice) && choice <= candidates.length;
  let resumeCloud = false;
  if (previous?.key === key && outcomes.includes(previous.status) && validChoice(previous.choice)
      && (previous.status === "selected") === (previous.choice > 0)) {
    const resumeBudget = previous.status === "budget" && (!previous.hour ||
      (previous.model === cloudModel ? previous.hour < start : previous.day < counts.day));
    if (!resumeBudget && !(retry && ["unavailable", "running"].includes(previous.status))) {
      return make(previous.status, previous.choice, previous.model, true);
    }
    // An identical input already abstained locally. A new cloud window, or an
    // explicit retry after a failed cloud call, only needs remote validation.
    resumeCloud = previous.model === cloudModel;
  }
  if (!infer) return make("pending");
  function record(status, choice = 0, model = null) {
    save({ version: 1, ...counts, key, status, model, choice, at: new Date().toISOString() });
    return make(status, choice, model);
  }
  if (previous?.day > counts.day || previous?.hour > start) throw Error("JANITOR decision clock moved backwards.");
  if (!resumeCloud) {
    if (counts.local >= localDailyLimit) return record("budget", 0, localModel);
    counts.local++;
    record("running", 0, localModel);
    let choice;
    try { choice = await choose(input); }
    catch { return record("unavailable", 0, localModel); }
    if (!validChoice(choice)) return record("unavailable", 0, localModel);
    if (choice) return record("selected", choice, localModel);
  }
  if (!allowCerebras) return record("uncertain", 0, localModel);
  const { validateCerebrasInput } = await import("./janitor-cerebras.mjs");
  let safe;
  try { safe = validateCerebrasInput({ topic, candidates }); }
  catch { return record("uncertain", 0, localModel); }
  // Local inference can span an hour or midnight. Charge the actual UTC
  // reservation window, not the one in which the local model started.
  const window = hour ?? utcHour(day);
  if (window < counts.hour) throw Error("JANITOR decision clock moved backwards.");
  counts = daily({ version: 1, ...counts }, window.slice(0, 10), window);
  if (counts.cerebras >= dailyLimit || counts.hourCerebras >= hourlyLimit ||
      !reserve?.(counts.day, counts.hour)) return record("budget", 0, cloudModel);
  counts.cerebras++;
  counts.hourCerebras++;
  record("running", 0, cloudModel);
  let result;
  try { result = await fallback(safe, counts.hour); }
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
