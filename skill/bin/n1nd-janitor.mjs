import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { inheritedReceiptValid } from "./janitor.mjs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve, sep } from "node:path";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const count = n => Number.isSafeInteger(n) && n >= 0;
const timestamp = s => typeof s === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const pairs = [
  ["pathos", "PoolDone"], ["codex", "SubagentStop"], ["claude", "SubagentStop"],
  ["pathos", "MissionDone"], ["codex", "Stop"], ["codex", "UserPromptSubmit"],
  ["claude", "Stop"], ["antigravity", "Stop"], ["hermes", "pre_llm_call"],
];
const fields = ["lines", "skippedLines", "facts", "sentences", "current", "protected",
  "unmatched", "manual", "ambiguous", "compared", "cached", "reusedPairs", "pending", "updated"];

// Mirror JANITOR's private state layout without starting the engine or any hooks.
function read(dir, name, limit) {
  let cursor = parse(dir).root;
  for (const part of dir.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    if (!lstatSync(cursor).isDirectory()) throw Error("Unsafe directory");
  }
  const file = join(dir, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) throw Error("Unsafe file");
  return readFileSync(file);
}

function summary(value, keys, date) {
  const result = {};
  for (const key of keys) if (count(value[key])) result[key] = value[key];
  if (timestamp(value[date])) result[date] = value[date];
  return Object.keys(result).length ? result : undefined;
}

export function janitorReceipt(cwd) {
  try {
    const root = realpathSync(cwd);
    const base = process.env.PATHOS_JANITOR_HOME || join(homedir(), ".pathos", "janitor");
    if (!isAbsolute(base)) return;
    const bytes = read(join(resolve(base), sha(root)), "state.json", 8 * 1024 * 1024);
    const state = JSON.parse(bytes.toString("utf8"));
    if (state.version !== 1 || state.root !== root || state.enabled !== true || !timestamp(state.at)) return;
    if (state.digest !== sha(read(join(root, ".pathos"), "janitor.json", 256 * 1024))) return;

    if (state.inheritedFrom && !inheritedReceiptValid(root, state.inheritedFrom)) return;
    const documents = { count: 0 };
    if (state.review !== undefined && (!state.review || typeof state.review !== "object" || Array.isArray(state.review))) return;
    for (const { report } of Object.values(state.review ?? {})) {
      if (!count(report.pending) || !count(report.updated)) return;
      documents.count++;
      for (const key of fields) {
        if (report[key] === undefined) continue;
        const total = (documents[key] ?? 0) + report[key];
        if (!count(report[key]) || !count(total)) return;
        documents[key] = total;
      }
    }
    const hooks = { lab: [], work: [] };
    if (Array.isArray(state.hooks)) for (const [client, event] of pairs) {
      const row = state.hooks.findLast(r => r?.client === client && r.event === event);
      if (!timestamp(row?.at) || !count(row.changed) || typeof row.lab !== "boolean") continue;
      hooks[row.lab ? "lab" : "work"].push({ client, event, at: row.at, changed: row.changed });
    }
    const answer = { scope: "last-recorded-run", currentCheck: false, at: state.at, documents, hooks };
    const map = state.systemMap && summary(state.systemMap, ["managed", "added", "removed", "units", "warnings"], "builtAt");
    const diff = state.diffReview && summary(state.diffReview.report ?? state.diffReview, ["candidates", "files", "added", "removed", "changed", "checked", "pending", "updated"], "at");
    if (map) answer.systemMap = map;
    if (diff) {
      answer.diffReview = diff;
      const report = state.diffReview.report;
      if (typeof report?.pending === "boolean") diff.pending = report.pending;
      if (["updated","no-match","manual","current","uncertain","suggested","budget","unavailable","refused","enrolled","pending"].includes(report?.status)) diff.status = report.status;
    }
    return { answer, receipt: { operation: "janitor-status/v1", route: "local",
      sourceSha256: sha(bytes), answerSha256: sha(JSON.stringify(answer)) } };
  } catch {
    return undefined;
  }
}
