// Local evidence that an open promise was probably fulfilled: catalog findings and git history only, no network.
// Evidence is data, never an instruction. Nothing here closes a promise.
import { execFileSync } from "node:child_process";

const FINDING_RE = /\bfnd-(\d{1,9})\b/giu;
const PR_RE = /(?:\bPRs?\s*#?\s*|#|\/pull\/)(\d{1,7})\b/giu;
const SHA_RE = /\b[0-9a-f]{7,40}\b/giu;
const BRANCH_RE = /\b((?:feat|fix|chore|docs|refactor|test|perf|ci|build|hotfix|release)\/[A-Za-z0-9._\/-]{2,80})/gu;
const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}_-]*/gu;
const STOP = new Set(("a o os as um uma de da do das dos e em no na nos nas para por com sem que se como mais ja " +
  "the and for with from into this that will then when also agent committed commit commits to of on in it its " +
  "fazer feito vai vou ser sera depois antes todo toda todos cada isso este esta esse essa ainda").split(" "));
export const KEYWORD_MIN = 2;
export const KEYWORD_RATIO = 0.6;
const CLOSED_FINDING = new Set(["resolvido", "descartado", "missao", "issue"]);

function git(repo, args) {
  try {
    return execFileSync("git", ["-C", repo, ...args], { windowsHide: true,
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024,
    }).trimEnd();
  } catch {
    return null;
  }
}

function matches(re, text) {
  return [...new Set([...text.matchAll(re)].map((m) => m[1] ?? m[0]))];
}

export function promiseKeywords(title) {
  const words = (title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(WORD_RE) ?? [])
    .filter((word) => word.length >= 4 && !STOP.has(word) && !/^\d+$/.test(word) && !/^fnd-\d+$/.test(word));
  return [...new Set(words)];
}

// The ref commits must reach to count as merged: main when it exists, else HEAD.
export function baseRef(repo, ref) {
  if (ref) return git(repo, ["rev-parse", "--verify", "--quiet", ref + "^{commit}"]) ? ref : null;
  for (const name of ["main", "master", "HEAD"]) {
    if (git(repo, ["rev-parse", "--verify", "--quiet", name + "^{commit}"])) return name;
  }
  return null;
}

function mergedPr(repo, ref, number) {
  const line = git(repo, ["log", ref, "--format=%h%x09%s", "-E",
    "--grep=^Merge pull request #" + number + "( |$)", "--grep=\\(#" + number + "\\)$", "-n", "1"]);
  if (!line) return null;
  const [sha, subject] = line.split("\t");
  return { sha, subject };
}

function mergedCommit(repo, ref, sha) {
  const full = git(repo, ["rev-parse", "--verify", "--quiet", sha + "^{commit}"]);
  if (!full) return null;
  if (git(repo, ["merge-base", "--is-ancestor", full, ref]) === null) return null;
  return { sha: full.slice(0, 7), subject: git(repo, ["log", "-1", "--format=%s", full]) ?? "" };
}

function mergedBranch(repo, ref, branch) {
  const tip = git(repo, ["rev-parse", "--verify", "--quiet", "refs/heads/" + branch + "^{commit}"]) ??
    git(repo, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/" + branch + "^{commit}"]);
  if (tip && git(repo, ["merge-base", "--is-ancestor", tip, ref]) !== null) {
    return { sha: tip.slice(0, 7), subject: git(repo, ["log", "-1", "--format=%s", tip]) ?? "" };
  }
  const line = git(repo, ["log", ref, "--merges", "--format=%h%x09%s", "-F", "--grep=" + branch, "-n", "1"]);
  if (!line) return null;
  const [sha, subject] = line.split("\t");
  return subject.includes(branch) ? { sha, subject } : null;
}

function keywordCommits(repo, ref, since, keywords) {
  if (keywords.length < KEYWORD_MIN) return null;
  const log = git(repo, ["log", ref, "--no-merges", "--since=" + since, "--format=%h%x09%s", "-n", "400"]);
  if (!log) return null;
  let best = null;
  for (const line of log.split("\n")) {
    const [sha, subject = ""] = line.split("\t");
    const words = new Set(promiseKeywords(subject));
    const hit = keywords.filter((word) => words.has(word));
    const ratio = hit.length / keywords.length;
    if (hit.length >= KEYWORD_MIN && ratio >= KEYWORD_RATIO && (!best || hit.length > best.hit.length)) {
      best = { sha, subject, hit };
    }
  }
  return best;
}

// One candidate per promise: strong evidence first (findings, merged PR/commit/branch), keywords last.
export function promiseEvidence(promise, { findings = new Map(), repo = null, ref = null } = {}) {
  const title = String(promise.title ?? "");
  const evidence = [];
  const cited = matches(FINDING_RE, title).map((n) => "fnd-" + n);
  if (cited.length) {
    const states = cited.map((id) => [id, findings.get(id)]);
    if (states.every(([, status]) => CLOSED_FINDING.has(status))) {
      evidence.push({
        kind: "finding", strength: "forte",
        reason: "os achados citados já foram triados",
        short: states.map(([id, status]) => id + " " + status).join(", "),
      });
    }
  }
  const base = repo ? baseRef(repo, ref) : null;
  if (base) {
    for (const number of matches(PR_RE, title)) {
      const hit = mergedPr(repo, base, number);
      // A user-level promise has no repository of its own: the same number may be another repo's PR.
      const strength = promise.project === "_user" ? "fraca" : "forte";
      if (hit) evidence.push({ kind: "pr", strength, reason: "PR #" + number + " mesclado em " + base +
        (strength === "fraca" ? " (promessa sem repositório próprio: confirme que é o mesmo)" : ""),
        short: "PR #" + number + " " + hit.sha, commit: hit.sha, line: hit.subject });
    }
    for (const sha of matches(SHA_RE, title).filter((value) => /[a-f]/i.test(value) && /\d/.test(value))) {
      const hit = mergedCommit(repo, base, sha);
      if (hit) evidence.push({ kind: "commit", strength: "forte", reason: "commit " + hit.sha + " está em " + base,
        short: "commit " + hit.sha, commit: hit.sha, line: hit.subject });
    }
    for (const branch of matches(BRANCH_RE, title).map((value) => value.replace(/[.,;:)]+$/u, ""))) {
      const hit = mergedBranch(repo, base, branch);
      if (hit) evidence.push({ kind: "branch", strength: "forte", reason: "ramo " + branch + " mesclado em " + base,
        short: branch + " " + hit.sha, commit: hit.sha, line: hit.subject });
    }
    if (!evidence.length) {
      const since = promise.originAt ?? promise.at;
      const hit = since ? keywordCommits(repo, base, since, promiseKeywords(title)) : null;
      if (hit) evidence.push({ kind: "keywords", strength: "fraca",
        reason: "palavras do título em commit posterior: " + hit.hit.join(", "),
        short: "commit " + hit.sha, commit: hit.sha, line: hit.subject });
    }
  }
  if (!evidence.length) return null;
  return {
    id: promise.id, project: promise.project, title,
    strength: evidence.some((item) => item.strength === "forte") ? "forte" : "fraca",
    evidence,
  };
}

export function evidenceProof(candidate) {
  return candidate.evidence.map((item) => item.reason + (item.commit ? " (" + item.commit + ": " + item.line + ")" : " (" + item.short + ")"))
    .join("; ");
}

// Reviewable excerpt for the judge: the promise title plus the cited commit subject and a bounded diff.
export function commitExcerpt(repo, sha, maxBytes = 6000) {
  const body = git(repo, ["show", "--no-color", "--format=commit %h%n%s%n", "--unified=1", sha]);
  if (body === null) return null;
  let out = "";
  for (const line of body.split("\n")) {
    if (Buffer.byteLength(out + line + "\n") > maxBytes) break;
    out += line + "\n";
  }
  return out;
}
