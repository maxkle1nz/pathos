import { posix } from "node:path";

// Keep the import index separate from historical co-changes. Nodes are exact
// tracked paths, including tests that do not have their own manifest units.
const sensitive = /(?:^|[\/._-])(?:\.?env|credentials?|passwords?|secrets?|tokens?|api[._-]?key|private[._-]?key|passwd|senha|segredo|ssh|aws|gnupg|kube|netrc|npmrc|id_rsa|id_ed25519)(?:[\/._-]|$)/i;
const testFile = path => /(?:^|\/)(?:tests?|__tests__)\//i.test(path) || /\.(?:test|spec)\.m?js$/i.test(path);
export function eligibleModule(path) {
  return path.length <= 512 && /\.m?js$/.test(path) && !sensitive.test(path) &&
    path.split("/").every(x => x && x !== "." && x !== ".." && /^[\p{L}\p{N}_@.+ -]+$/u.test(x));
}

export function importIndex(rows) {
  const nodes = new Set(rows.filter(row => Array.isArray(row.imports)).map(row => row.path));
  const entries = [];
  let edges = 0, unresolved = 0, skipped = 0;
  for (const row of rows) {
    if (!nodes.has(row.path)) {
      if (/\.m?js$/.test(row.path)) skipped++;
      continue;
    }
    const resolve = specs => {
      const targets = new Set();
      for (const specifier of specs) {
        if (!/^\.\.?\//.test(specifier) || !/\.m?js$/.test(specifier)) continue;
        const path = posix.join(posix.dirname(row.path), specifier);
        if (nodes.has(path)) targets.add(path);
        else unresolved++;
      }
      return [...targets].sort();
    };
    const imports = resolve(row.imports), urls = resolve(row.urls ?? []);
    entries.push({ path: row.path, imports, urls });
    edges += new Set([...imports, ...urls]).size;
  }
  return { entries, edges, skipped, unresolved };
}

export function dependencyLookup(index, ignoreCase = false) {
  if (!index) return () => ({ status: "rebuild" });
  const key = s => ignoreCase ? s.toLowerCase() : s;
  const nodes = new Map(), users = new Map();
  for (const row of index.entries) {
    const k = key(row.path);
    nodes.set(k, nodes.has(k) ? null : row);
    for (const path of new Set([...row.imports, ...(row.urls ?? [])])) {
      if (!users.has(path)) users.set(path, []);
      users.get(path).push(row.path);
    }
  }
  for (const list of users.values()) list.sort();
  return (path, deep = true) => {
    const row = nodes.get(key(path));
    if (!row) return { status: "unknown" };
    const seen = new Set([row.path]);
    const queue = [{ path: row.path, depth: 0 }];
    const direct = [], indirect = [], tests = [];
    for (let i = 0; i < queue.length; i++) {
      const parent = queue[i];
      for (const consumer of users.get(parent.path) ?? []) {
        if (seen.has(consumer)) continue;
        seen.add(consumer);
        const hit = { path: consumer, depth: parent.depth + 1, via: parent.path };
        if (nodes.get(key(consumer))?.urls?.includes(parent.path)) hit.url = true;
        if (testFile(consumer)) tests.push(hit);
        else {
          if (parent.depth) indirect.push(hit);
          else direct.push(consumer);
          if (deep) queue.push(hit);
        }
      }
    }
    const referencedBy = (users.get(row.path) ?? []).filter(p => nodes.get(key(p))?.urls?.includes(row.path));
    return { status: "indexed", imports: row.imports, urls: row.urls ?? [], referencedBy, direct, indirect, tests };
  };
}

export function impactSummary(result) {
  if (result.status === "rebuild") return "reconstrua o mapa para indexar importações";
  if (result.status === "other-line") return "índice de importações disponível apenas no tronco do mapa";
  if (result.status !== "indexed") return "arquivo sem índice de importações";
  const list = items => items.slice(0, 4).join(", ") + (items.length > 4 ? " (+" + (items.length - 4) + ")" : "");
  return "consumidores diretos (" + result.direct.length + ") " + list(result.direct.map(p => p + (result.referencedBy.includes(p) ? " [URL]" : ""))) +
    " · testes diretos (" + result.tests.length + ") " + list(result.tests.map(t => t.path + (t.url ? " [URL]" : ""))) +
    (result.direct.length || result.tests.length ? "" : " · verifique chamadas por processo e caminhos calculados");
}
