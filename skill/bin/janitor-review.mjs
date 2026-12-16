// The model judges pairs locally. It never supplies replacement text or file names.
import { createHash } from "node:crypto";
import { readDocument } from "./janitor-reader.mjs";
import { createMatcher } from "./janitor-pairs.mjs";
import { compareFacts } from "./janitor-model.mjs";
import { semanticText } from "./janitor-prose.mjs";

const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const scope = /\b(?:prod(?:uction)?|staging|development|teste|test|dev|homologa[cç][aã]o|produ[cç][aã]o|free|pro|enterprise|premium|basic|windows|macos|linux|android|ios|beta|legacy|legado)\b/gi;
const context = heading => (heading.toLowerCase().match(scope) ?? []).sort().join(" ");
const clean = text => {
  const value = text.replace(/\s+/gu, " ").trim();
  if (/[?!]$/.test(value) || /[\r\n] {4}| {2}\r?\n/.test(text)) return null;
  try { semanticText(value, "document", 350); return value; }
  catch { return null; }
};

export function reviewDocument(text, { target, sources, blocks }, review) {
  const prior = review.previous?.[target];
  const fingerprint = hash(2, text, sources);
  const next = review.next ??= {};
  if (prior?.fingerprint === fingerprint && !prior.report.pending && !prior.report.updated) {
    next[target] = prior;
    return { text, report: prior.report };
  }
  const facts = new Map();
  for (const source of sources) {
    for (const s of readDocument(source.text).sentences) {
      const fact = clean(s.text);
      if (!fact || !fact.endsWith(".")) continue;
      const where = { source: source.path, sourceLine: s.line, context: context(s.heading) };
      if (facts.has(fact) && facts.get(fact).context !== where.context) where.context = null;
      facts.set(fact, where);
      if (facts.size > 10000) throw Error("JANITOR document source limit exceeded");
    }
  }
  const match = createMatcher([...facts.keys()]);
  const parsed = readDocument(text);
  if (parsed.sentences.length > 5000) throw Error("JANITOR document sentence limit exceeded");
  const rows = text.split(/\r\n?|\n/);
  const prefixes = blocks.map(b => b.prefix).filter(Boolean);
  const report = { target, lines: parsed.lines, skippedLines: parsed.skipped, facts: facts.size,
    sentences: parsed.sentences.length, current: 0, protected: 0, unmatched: 0, manual: 0,
    ambiguous: 0, compared: 0, cached: 0, pending: 0, updated: 0, findings: [] };
  const baseline = new Map();
  for (const id of prior?.base ?? []) baseline.set(id, (baseline.get(id) ?? 0) + 1);
  const base = [], cache = {}, pending = new Map(), items = [];
  for (const s of parsed.sentences) {
    const claim = clean(s.text);
    if (!claim || prefixes.some(p => rows[s.line - 1].includes(p) || claim.includes(p))) {
      report.protected++;
      continue;
    }
    const id = hash(s.heading, s.text);
    const allowed = !prior || baseline.get(id) > 0;
    if (allowed) baseline.set(id, (baseline.get(id) ?? 1) - 1);
    const { kind, fact } = match(claim);
    const evidence = facts.get(fact);
    const item = { s, id, allowed, kind, fact, evidence };
    items.push(item);
    if (kind === "current" || kind === "unmatched") continue;
    if (!allowed) item.kind = "manual";
    else if (evidence && evidence.context !== context(s.heading)) item.kind = "ambiguous";
    else if (kind === "compare") {
      item.key = hash(1, claim, fact);
      const value = prior?.cache?.[item.key];
      if ([0, 1, 2].includes(value) || (value === -1 && !review.retry)) {
        cache[item.key] = value;
        report.cached++;
      } else pending.set(item.key, { claim, fact });
    }
  }
  // Deduplicate only eligible pairs in this pass. Local provenance and
  // enrollment checks above still apply independently to every destination.
  for (const key of pending.keys()) {
    if (!review.n1ndPairs?.has(key)) continue;
    cache[key] = review.n1ndPairs.get(key);
    pending.delete(key);
    report.reusedPairs = (report.reusedPairs ?? 0) + 1;
  }
  const batch = review.infer ? [...pending].slice(0, review.remaining ?? 5) : [];
  if (batch.length) {
    review.remaining = (review.remaining ?? 5) - batch.length;
    report.compared = batch.length;
    let decisions;
    try { decisions = (review.compare ?? compareFacts)(batch.map(([, pair]) => pair)); }
    catch { /* Leave unavailable decisions pending until explicit retry. */ }
    const valid = Array.isArray(decisions) && decisions.length === batch.length && decisions.every(n => [0, 1, 2].includes(n));
    batch.forEach(([key], i) => {
      cache[key] = valid ? decisions[i] : -1;
      if (valid) review.n1ndPairs?.set(key, cache[key]);
    });
  }
  const parts = [];
  let cursor = 0;
  for (const { s, id, allowed, kind, fact, evidence, key } of items) {
    const value = cache[key];
    const replace = kind === "exact" || (kind === "compare" && value === 1);
    if (allowed) base.push(replace ? hash(s.heading, fact) : id);
    if (replace) {
      parts.push(text.slice(cursor, s.start), fact);
      cursor = s.end;
      report.updated++;
    } else if (kind === "current" || value === 2) { report.current++; continue; }
    else if (kind === "unmatched") { report.unmatched++; continue; }
    else {
      if (kind === "ambiguous" || kind === "manual") report[kind]++;
      report.pending++;
    }
    if (report.findings.length < 50) report.findings.push({ line: s.line, source: evidence?.source,
      sourceLine: evidence?.sourceLine, result: replace ? (key ? "semantic" : "numeric") :
        !key ? kind : value === -1 ? "unavailable" : value === 0 ? "uncertain" : "queued" });
  }
  parts.push(text.slice(cursor));
  next[target] = { fingerprint, base, cache, report };
  return { text: parts.join(""), report };
}
