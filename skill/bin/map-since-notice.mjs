import { mapGitRepo, pathKey } from "./map-git.mjs";
import { loadMap } from "./map.mjs";
import { liveMapLines } from "./map-since.mjs";
import { detectMemoryProject, openMemoryDb } from "./memory.mjs";

// The caller bounds the whole subprocess. Also bound each Git child so a slow
// repo cannot outlive the notice process.
const deadline = performance.now() + 175;
const cwd = process.argv[2];

function sinceLastClose() {
  const db = openMemoryDb(false);
  if (!db) return "";
  let projectId, close;
  try {
    projectId = detectMemoryProject(db, cwd);
    if (!projectId) return "";
    close = db.prepare(
      "SELECT json_extract(payload, '$.build') AS build FROM events WHERE project=? " +
      "AND json_extract(payload, '$.checkpoint.run') GLOB 'fechamento-*' " +
      "AND json_extract(payload, '$.evidence.label') GLOB 'FECHAMENTO-*.md' " +
      "ORDER BY json_extract(payload, '$.at') DESC, rowid DESC LIMIT 1",
    ).get(projectId);
  } finally {
    db.close();
  }
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(close?.build ?? "")) return "";
  const snapshot = loadMap(projectId, true);
  const project = snapshot?.projects.find(({ id }) => id === projectId);
  if (!project) return "";
  const lines = liveMapLines(project);
  if (!lines.length || lines.some(({ shallow }) => shallow)) return "";
  const repos = new Map();
  for (const line of lines) {
    const branch = line.declaration?.ramo ?? line.branch;
    const key = pathKey(branch ? line.repo ?? line.path : line.path);
    if (!repos.has(key)) repos.set(key, { path: line.path, refs: [] });
    repos.get(key).refs.push(branch ? `refs/heads/${branch}` : "HEAD");
  }
  const commits = new Set();
  for (const { path, refs } of repos.values()) {
    const remaining = deadline - performance.now();
    if (remaining <= 0) return "";
    const git = mapGitRepo(remaining);
    const output = git(path, "log", "--format=%H", "--no-merges", "--max-count=2001", `^${close.build}`, ...refs, "--");
    const shas = output.trim().split(/\r?\n/).filter(Boolean);
    if (shas.length > 2000) return "";
    for (const sha of shas) commits.add(sha);
  }
  if (performance.now() >= deadline) return "";
  return `Desde o último fechamento: ${commits.size} commits em ${lines.length} linhas · \`pathos map since ${close.build}\``;
}

try {
  const notice = sinceLastClose();
  if (notice) console.log(notice);
} catch {
  // SessionStart is best effort, including unavailable catalog or Git refs.
}
