const states = new Set(["reserved", "sending", "unknown", "observed", "done", "cancelled"]);
const identifier = value => typeof value === "string" && value.length > 0 && value.trim() === value;
const count = value => Number.isSafeInteger(value) && value >= 0;
function requireTree(condition, reason) {
  if (!condition) throw new Error("Invalid specialist tree: " + reason);
}

// One project and root per query. SQLite row order has no significance.
function validate(nodes) {
  requireTree(Array.isArray(nodes) && nodes.length && nodes[0], "missing root");
  const {project, root} = nodes[0];
  requireTree(identifier(project) && identifier(root), "scope");
  const parents = new Map(), attempts = new Set(), sessions = new Map();
  for (const n of nodes) {
    requireTree(n && n.project === project && n.root === root, "mixed scope");
    requireTree(identifier(n.id) && !parents.has(n.id), "node id");
    requireTree(identifier(n.attemptId) && !attempts.has(n.attemptId), "attempt id");
    requireTree(n.id === root ? n.parent === null : identifier(n.parent), "parent");
    requireTree(identifier(n.kind) && states.has(n.state), "kind or state");
    requireTree(count(n.reserved) && (n.tokens === null || count(n.tokens)), "token count");
    requireTree(n.costUsd === null || (Number.isFinite(n.costUsd) && n.costUsd >= 0), "cost");
    if (n.sessionId != null) {
      const seen=sessions.get(n.sessionId)??new Set();
      requireTree(identifier(n.sessionId) && (!seen.size || (n.interval && !seen.has(null))) &&
        (n.interval===undefined || (count(n.interval)&&n.interval>0)) && !seen.has(n.interval??null),"session id");
      seen.add(n.interval??null);
      sessions.set(n.sessionId,seen);
    }
    if (n.state === "cancelled") {
      requireTree(n.sessionId == null && !n.tokens && !n.costUsd, "cancelled after dispatch");
    }
    parents.set(n.id, n.parent);
    attempts.add(n.attemptId);
  }
  for(const ordinals of sessions.values())if(!ordinals.has(null))
    for(let i=1;i<=ordinals.size;i++)requireTree(ordinals.has(i),"missing interval");
  requireTree(parents.has(root), "missing root");
  // Mark paths reaching the root once, without recursion for deep chains.
  const rooted = new Set([root]);
  for (const start of parents.keys()) {
    const path = new Set();
    for (let id = start; !rooted.has(id); id = parents.get(id)) {
      requireTree(parents.has(id), "orphan");
      requireTree(!path.has(id), "cycle");
      path.add(id);
    }
    for (const id of path) rooted.add(id);
  }
}

function bucket() {
  return {nodes:0, reserved:0, knownTokens:0, knownUsd:0, missingTokens:0, missingUsd:0};
}

function accumulate(t, n) {
  t.nodes++;
  if (n.state === "cancelled") return;
  // Only observed receipts can settle a reservation. An unknown effect may
  // still consume its full allowance, even when a placeholder says zero.
  const measured = n.state === "observed" || n.state === "done";
  if (measured && n.tokens !== null) t.knownTokens += n.tokens;
  else {
    t.reserved += n.reserved;
    t.missingTokens++;
  }
  if (measured && n.costUsd !== null) t.knownUsd += n.costUsd;
  else t.missingUsd++;
  requireTree(count(t.knownTokens + t.reserved) && Number.isFinite(t.knownUsd), "overflow");
}

function finish(t) {
  return {...t, tokens:t.missingTokens ? null : t.knownTokens,
    costUsd:t.missingUsd ? null : t.knownUsd, complete:!t.missingTokens && !t.missingUsd};
}

export function summarizeTree(nodes) {
  validate(nodes);
  const total = bucket(), groups = new Map();
  for (const n of nodes) {
    if (!groups.has(n.kind)) groups.set(n.kind, bucket());
    accumulate(total, n);
    accumulate(groups.get(n.kind), n);
  }
  const byKind = Object.fromEntries([...groups].map(([kind,t]) => [kind,finish(t)]));
  return {...finish(total), byKind};
}
