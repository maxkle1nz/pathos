import { createHash } from "node:crypto";
import { diffLines } from "./janitor-diff-lines.mjs";
import { readSetting } from "./janitor-diff-git.mjs";
import { validateDiff, reviewDiff } from "./janitor-diff-cloud.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const primary = "inkling-2-small";
const fallback = "gpt-oss-120b";
const currentHour = () => new Date().toISOString().slice(0, 13);

// A new heading can change the meaning of an otherwise identical sentence.
function matches(text, { anchor, aliases = [], topic }, value) {
  const unique = new Map();
  for (const term of [anchor, ...aliases]) {
    for (const row of diffLines(text, term, value, topic)) unique.set(row.start, row);
  }
  const lines = [...unique.values()].sort((a, b) => a.start - b.start);
  return { lines, signature: digest(text.replace(/\r\n/g, "\n")) };
}

export async function prepareDiff(root, rule, {
  previous, read, guard, reserve, enabled, enrolling, preview, retry,
  select = reviewDiff, setting = readSetting, clock = currentHour,
}) {
  const { source, symbol, topic, target } = rule;
  const original = read();
  const inspect = () => setting(root, source, symbol, previous?.base);
  const change = inspect();
  const { head, before, after } = change;
  const { lines, signature } = matches(original, rule, before);
  function verify() {
    guard();
    if (read() !== original || digest(inspect()) !== digest(change)) throw Error("Diff evidence changed during review");
  }
  const initial = { base: head, signature, enabled: Boolean(enabled) };
  const attempts = [];
  function finish(status, pending, state = previous ?? initial, text = original, line) {
    const report = { target, enabled: Boolean(enabled), status, pending, candidates: lines.length,
      head, base: state.base, line: line ?? state.suggestedLine, attempts, primary, fallback,
      last: attempts.length ? { head, before, after, status, line, attempts } : previous?.report?.last };
    const receipt = { files: 1, checked: lines.length, pending: Number(pending),
      updated: Number(text !== original), at: new Date().toISOString() };
    return { target, before: original, after: text, verify, report, state: { ...state, ...receipt, report } };
  }
  if (!enabled && !preview) return finish("disabled", false, { enabled: false });
  if (!enrolling && previous?.enabled && previous.signature !== signature) return finish("manual", true);
  if (!lines.length && enrolling) throw Error("Review diffReview: no eligible sentence");
  if (!lines.length) return finish("no-match", true);
  // Validate even during enrollment, before accepting the baseline. The
  // synthetic alternative is only used for local input validation.
  const payload = validateDiff({ symbol, topic, before, after: before === after ? (before === 0 ? 1 : 0) : after,
    excerpts: lines.map(l => l.text) });
  if (enrolling || !previous?.enabled) return finish(preview ? "preview" : "enrolled", false, initial);
  if (before === after) return finish("current", false, initial);
  const key = digest(payload);
  const blocked = (status, extra = {}) => finish(status, true, { ...previous, suggestedLine: undefined, key, status, ...extra }, original, extra.suggestedLine);
  if (previous.key === key && (previous.status === "uncertain" ||
      (["unavailable", "suggested"].includes(previous.status) && !retry && previous.hour === clock()) ||
      (previous.status === "budget" && previous.hour === clock()))) {
    return finish(previous.status, true);
  }
  if (preview) return finish("pending", true);
  // Never send an entire document, even a very short one, as a list of excerpts.
  if (lines.map(l => l.text).join(" ") === original.trim().replace(/\s+/g, " ")) return blocked("refused");
  const hour = clock();
  const models = hour.slice(0, 10) > "2027-01-13" ? [fallback] : [primary, fallback];
  for (const model of models) {
    verify();
    if (hour !== clock() || !reserve(hour)) return blocked("budget", { hour });
    let result;
    try { result = await select(payload, { model, hour }); }
    catch {
      attempts.push({ model, status: "unavailable" });
      continue;
    }
    verify();
    const { choice, inputTokens, outputTokens } = result;
    if (!Number.isInteger(choice) || choice < 0 || choice > lines.length) return blocked("uncertain");
    attempts.push({ model, inputTokens, outputTokens, status: choice ? "selected" : "uncertain" });
    if (!choice) return blocked("uncertain");
    const row = lines[choice - 1];
    const replacement = row.text.replace(/\d+/, String(after));
    const text = original.slice(0, row.start) + replacement + original.slice(row.end);
    const updated = matches(text, rule, after);
    // Never authorize disclosure of a different line just because it already
    // contained the new value. Only the changed sentence can roll forward.
    if (updated.lines.length !== 1 || updated.lines[0].text !== replacement) return blocked("uncertain");
    if (model === fallback) return blocked("suggested", { hour, suggestedLine: row.line });
    return finish("updated", false, { ...initial, signature: updated.signature }, text, row.line);
  }
  return blocked("unavailable", { hour });
}
