// Intervalos históricos nativos: função pura, sem IO. Não soma com economia.
const HASH = /^[0-9a-f]{64}$/;
const DONE = new Set(['exit-ok', 'receipt']);

const isInt = (v) => Number.isSafeInteger(v) && v >= 0;

function validSample(s) {
  return !!s && typeof s === 'object' && HASH.test(s.parent ?? '') && HASH.test(s.project ?? '') &&
    isInt(s.at) && isInt(s.n) && typeof s.model === 'string' && s.model !== '' &&
    ['claude','codex','hermes'].includes(s.client) && s.source === `native-${s.client}`;
}

function runShape(r) {
  // null = malformada (invalida qualquer intervalo)
  if (!r || typeof r !== 'object' || !isInt(r.started)) return null;
  const ended = isInt(r.ended) && r.ended >= r.started ? r.ended : null;
  return { r, started: r.started, ended };
}

function clean(r, s, a, b) {
  return r.ended !== null && r.started > a.at && r.ended < b.at &&
    DONE.has(r.r.state) && r.r.coverage === 'pending' && r.r.project === s.project &&
    r.r.parent === s.parent && HASH.test(r.r.project ?? '') &&
    typeof r.r.id === 'string' && r.r.id !== '' &&
    r.r.missing === 0 && isInt(r.r.attempts) && isInt(r.r.tokens);
}

export function nativeIntervals(runs, samples, destinationAllowed = null) {
  const R = Array.isArray(runs) ? runs.map(runShape) : [];
  const S = Array.isArray(samples) ? samples : [];
  if (R.some((x) => x === null)) return [];
  const groups = new Map();
  const state = new Map(); // parent -> {prev, hwN, hwAt}

  for (const s of S) {
    if (!validSample(s)) {
      const old = state.get(s?.parent);
      if (old) old.prev = null;
      continue;
    }
    const st = state.get(s.parent);
    state.set(s.parent, {
      prev: s,
      hwN: st ? Math.max(st.hwN, s.n) : s.n,
      hwAt: st ? Math.max(st.hwAt, s.at) : s.at,
    });
    if (!st || !st.prev) continue;
    const a = st.prev;
    const b = s;
    if (a.project !== b.project || a.model !== b.model || a.client !== b.client) continue;
    if (!(b.at > a.at) || !(b.n > a.n)) continue;
    // a precisa estar no high water; b precisa superá-lo (sem reset/overlap)
    if (a.n !== st.hwN || a.at !== st.hwAt || !(b.n > st.hwN) || !(b.at > st.hwAt)) continue;

    const rel = R.filter((x) => x.r.parent === b.parent && x.started <= b.at && (x.ended === null || x.ended >= a.at));
    if (rel.length === 0) continue;
    // Never split mixed intervals or charge a coordinator to the outside project.
    const destination = rel[0].r.project;
    const external = destination !== b.project;
    if (external && !destinationAllowed?.(destination,b.project)) continue;
    const target = external ? {...b,project:destination} : b;
    const ids = new Set();
    let ok = true;
    for (const x of rel) {
      if (!clean(x, target, a, b) || ids.has(x.r.id)) { ok = false; break; }
      ids.add(x.r.id);
    }
    if (!ok) continue;

    const key = JSON.stringify([destination,b.client,external]);
    const g = groups.get(key) ?? { ...(external?{external:true}:{}), project: destination, client: b.client, windows: 0, runs: 0, attempts: 0, observedTokens: 0, streamTokens: 0 };
    g.windows++;
    g.runs += rel.length;
    for (const x of rel) { g.attempts += x.r.attempts; g.streamTokens += x.r.tokens; }
    g.observedTokens += b.n - a.n;
    groups.set(key, g);
  }
  return [...groups.values()].sort((x, y) =>
    x.project < y.project ? -1 : x.project > y.project ? 1 : x.client < y.client ? -1 : x.client > y.client ? 1 : 0);
}
