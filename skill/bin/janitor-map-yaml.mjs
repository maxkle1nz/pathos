// Pure renderer for the generated `unidades` block of a System Map manifest.
import { parseManifest, validateManifest, manifestPath } from "./map-manifest.mjs";

const BEGIN = "  # janitor:units";
const END = "  # /janitor:units";
const KEY = /^[\p{L}\p{N}_.][\p{L}\p{N}._/-]*$/u;
const SECRET = /(^|[/._-])(\.?env|secrets?|tokens?|credentials?|passwords?|passwd|id_rsa|id_ed25519|apikey|api[-_]key|private[-_]key)([/._-]|$)|\.(pem|key|p12|pfx)$/i;
const ENTRY = /^ {2}([\p{L}\p{N}._/-]+): \{ papel: (?:Pasta de topo|Módulo) \}$/u;

const role = (name) => (name.includes("/") ? "Módulo" : "Pasta de topo");
const line = (name) => `  ${name}: { papel: ${role(name)} }`;

function check(text, label) {
  const { manifest, problems } = parseManifest(text);
  const all = [...problems];
  const validated = validateManifest(manifest, all);
  if (all.length) throw new Error(`manifesto ${label} inválido: ${all.join("; ")}`);
  return validated;
}

function safeUnit(unit) {
  if (typeof unit !== "string" || !KEY.test(unit) || !manifestPath(unit) || SECRET.test(unit)) {
    throw new Error(`unidade insegura: ${JSON.stringify(unit)}`);
  }
  return unit;
}

export function renderUnits(text, units) {
  if (typeof text !== "string" || !Array.isArray(units)) throw new Error("entrada inválida");
  const wanted = [...new Set(units.map(safeUnit))];
  const before = check(text, "de entrada");
  if (/\r(?!\n)/.test(text) || (text.includes("\r\n") && /(?<!\r)\n/.test(text))) throw Error("Mixed YAML line endings");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const endsWithEol = lines.at(-1) === "";
  if (endsWithEol) lines.pop();

  const begins = lines.flatMap((l, i) => (l === BEGIN ? [i] : []));
  const ends = lines.flatMap((l, i) => (l === END ? [i] : []));
  if (begins.length > 1 || ends.length > 1 || begins.length !== ends.length
    || (begins.length && begins[0] > ends[0])) throw new Error("bloco janitor:units adulterado");
  const old = [];
  if (lines.some(l => /#\s*\/?janitor:units/.test(l) && l !== BEGIN && l !== END)) throw Error("bloco janitor:units adulterado");
  if (begins.length) {
    const parent = lines.slice(0, begins[0]).reverse().find(l => /^[^\s#]/.test(l));
    if (parent?.trimEnd() !== "unidades:") throw Error("bloco janitor:units adulterado");
    for (const l of lines.slice(begins[0] + 1, ends[0])) {
      const m = ENTRY.exec(l);
      if (!m || l !== line(m[1])) throw new Error("bloco janitor:units adulterado");
      old.push(safeUnit(m[1]));
    }
    if (old.some((n, i) => i && old[i - 1] >= n)) throw new Error("bloco janitor:units adulterado");
  }

  const manual = new Set(Object.keys(before.unidades).filter((k) => !old.includes(k)));
  const managed = wanted.filter((n) => !manual.has(n)).sort();
  const added = managed.filter((n) => !old.includes(n));
  const removed = old.filter((n) => !managed.includes(n));
  const result = { text, managed, added, removed, staleManual: [] };
  if (!added.length && !removed.length) return result;

  const block = managed.length ? [BEGIN, ...managed.map(line), END] : [];
  let out;
  if (begins.length) {
    out = [...lines.slice(0, begins[0]), ...block, ...lines.slice(ends[0] + 1)];
  } else {
    const heads = lines.flatMap((l, i) => (/^unidades\s*:/.test(l) ? [i] : []));
    if (heads.length > 1) throw new Error("seção unidades ambígua");
    if (heads.length) {
      if (lines[heads[0]].replace(/\s+$/, "") !== "unidades:") throw new Error("seção unidades em forma ambígua");
      let at = heads[0];
      for (let i = heads[0] + 1; i < lines.length; i += 1) {
        if (!lines[i].trim()) continue;
        if (/^\s/.test(lines[i])) at = i;
        else break;
      }
      out = [...lines.slice(0, at + 1), ...block, ...lines.slice(at + 1)];
    } else {
      out = [...lines, "unidades:", ...block];
    }
  }
  const next = out.join(eol) + (endsWithEol ? eol : "");
  const after = check(next, "de saída");
  for (const name of managed) {
    if (!Object.hasOwn(after.unidades, name)) throw new Error(`unidade não aplicada: ${name}`);
  }
  return { ...result, text: next };
}
