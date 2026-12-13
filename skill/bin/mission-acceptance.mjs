// A checkpoint's current test head and its local evidence must still be available.
export function acceptanceFromCheckpoint(checkpoint, expected = {}) {
  const proof = checkpoint?.proof;
  const coverage = checkpoint?.proofCoverage;
  if (checkpoint?.status !== "ready" || proof?.status !== "present" || proof.result !== "pass" ||
      !proof.revision || !checkpoint.revision || !checkpoint.build || !checkpoint.environment ||
      !["verified", "no-baseline", "untracked"].includes(coverage?.status) ||
      !/^[a-f0-9]{64}$/i.test(coverage?.hash ?? "") ||
      (expected.project && checkpoint.project !== expected.project) ||
      (expected.scope && checkpoint.mission !== expected.scope) ||
      (expected.stage && checkpoint.stage !== expected.stage) ||
      (expected.build && checkpoint.build !== expected.build) ||
      (expected.environment && checkpoint.environment !== expected.environment) ||
      (expected.checkpointRevision && checkpoint.revision !== expected.checkpointRevision) ||
      (expected.proofRevision && proof.revision !== expected.proofRevision)) return null;
  const proofHash = coverage.hash.toLowerCase();
  if (expected.proofHash && expected.proofHash !== proofHash) return null;
  return { status: "passed", checkExit: null, proofRevision: proof.revision, ownerVerdict: null,
    project: checkpoint.project, scope: checkpoint.mission, stage: checkpoint.stage,
    checkpointRevision: checkpoint.revision, proofHash, build: checkpoint.build, environment: checkpoint.environment };
}

// Count the entire rework chain once, and only when every cost is measured.
export function acceptanceCosts(history, task, risk, matches = () => true) {
  const byId = new Map();
  for (const run of history) {
    if (!byId.has(run.id)) byId.set(run.id, []);
    byId.get(run.id).push(run);
  }
  const costs = [];
  const children = new Map();
  for (const { reworkOf } of history) {
    if (reworkOf) children.set(reworkOf, (children.get(reworkOf) ?? 0) + 1);
  }
  for (const run of history) {
    if (run.reopened || byId.get(run.id).length !== 1 || children.has(run.id) || run.verification?.status !== "passed" || !run.verification?.proofCurrent || run.task !== task || run.risk !== risk || !matches(run)) continue;
    let cursor = run, total = 0;
    const seen = new Set();
    while (cursor && !cursor.reopened && !seen.has(cursor.id) && ["complete", "reported"].includes(cursor.usage?.costStatus) && Number.isFinite(cursor.usage?.costUsd) && cursor.usage.costUsd >= 0) {
      seen.add(cursor.id);
      total += cursor.usage.costUsd;
      if (!cursor.reworkOf) { costs.push(total); break; }
      if (children.get(cursor.reworkOf) !== 1) break; // A fork has no unique cost attribution.
      const parents = byId.get(cursor.reworkOf) ?? [];
      cursor = parents.length === 1 ? parents[0] : null;
    }
  }
  return costs;
}
