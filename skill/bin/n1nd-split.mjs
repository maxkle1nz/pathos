// Decompoe um pedido de 2-12 leituras independentes em clausulas.
// Funcao pura: sem E/S, sem rede, sem estado. Em duvida devolve undefined.
const MAX_CHARS = 4096;
const MIN_CLAUSES = 2;
const MAX_CLAUSES = 12;
const OPEN = "";
const CLOSE = "";

const strip = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const words = (list) => new Set(list.split(/\s+/).filter(Boolean));

// dependencia, restricao, negacao e instrucao de execucao (sem acento, minusculas)
const REFUSED = words(`
depois entao antes apos seguida caso se conforme baseado baseada resultado resultados anterior anteriores
then after before if once based previous result results afterwards next later finally
somente apenas exceto menos only except unless until
nao nunca sem nem jamais nenhum nenhuma not never without none don't dont can't cannot
execute executar executando rode rodar roda run running instale instalar install
apague apagar delete remova remover remove escreva escrever write edite editar edit
crie criar create altere alterar modify commit push merge compile
kill mate baixe download delegue delegate inicie start bash powershell shell sudo
`);

const ARTICLES = words("o a os as um uma uns umas the an this that esse essa este esta");

const FRAME_POLITE = /^\s*(?:por favor|please)\s*[,:]?\s+/i;
const FRAME_LIST =
  /^\s*(?:fa[cç]a|realize|fazer|do|make|perform)\s+(?:estas|essas|as seguintes|these|the following)\s+(?:verifica[cç][õo]es|leituras|consultas|checks|reads|lookups|queries)\s*:\s*/i;

function mask(text) {
  const literals = [];
  const put = (m) => {
    literals.push(m);
    return OPEN + (literals.length - 1) + CLOSE;
  };
  let s = text
    .replace(/"[^"\n]*"|`[^`\n]*`|“[^”\n]*”/g, put)
    .replace(/(^|[\s(\[])('[^'\n]*')(?=$|[\s.,;:)\]!?])/g, (m, a, b) => a + put(b));
  if (/["`“”]/.test(s) || /(^|[\s(\[])'/.test(s)) return undefined;
  return { s, literals };
}

const restore = (s, literals) => s.replace(/(\d+)/g, (m, i) => literals[Number(i)]);

function refused(masked) {
  if (/[|&<>$]/.test(masked)) return true;
  // nomes de arquivo (a.py, src/x.js) nao contam como palavras
  const plain = strip(masked).replace(/[\w-]+(?:[./\\][\w-]+)+/g, " ");
  const tokens = plain.match(/[a-z']+/g) || [];
  return tokens.some((t) => REFUSED.has(t));
}

function splitSentences(s) {
  const parts = s.split(/;|[.!?](?=\s|$)/);
  if (parts.length && parts[parts.length - 1].trim() === "") parts.pop();
  const out = parts.map((p) => p.trim());
  return out.some((p) => !p) || !out.length ? undefined : out;
}

// numeracao 1. / 1) sequencial; devolve itens sem marcador ou undefined
function stripNumbers(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const m = /^(\d{1,2})[.)]\s+(\S[\s\S]*)$/.exec(items[i]);
    if (!m || Number(m[1]) !== i + 1) return undefined;
    out.push(m[2].trim());
  }
  return out;
}

// divide em "e"/"and" apenas onde comeca nova clausula (verbo), preservando listas
function splitConjunctions(clause) {
  const re = /\s+(?:e|and)\s+/gi;
  const cuts = [];
  let m;
  while ((m = re.exec(clause))) {
    const rest = clause.slice(m.index + m[0].length);
    const toks = rest.split(/\s+/).filter(Boolean);
    const first = toks[0] || "";
    const starts =
      toks.length >= 2 &&
      !/[./\\"'`@:\d]/.test(first) &&
      !ARTICLES.has(strip(first));
    if (starts) cuts.push([m.index, m.index + m[0].length]);
  }
  if (!cuts.length) return [clause];
  const out = [];
  let from = 0;
  for (const [a, b] of cuts) {
    out.push(clause.slice(from, a));
    from = b;
  }
  out.push(clause.slice(from));
  return out;
}

export function splitMission(input, eligible) {
  try {
    if (typeof input !== "string" || typeof eligible !== "function") return undefined;
    if (input.length === 0 || input.length > MAX_CHARS) return undefined;
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input)) return undefined;

    if (/\r(?!\n)/.test(input)) return undefined;
    const mk = mask(input.replace(/\r\n?/g, "\n"));
    if (!mk) return undefined;
    const { literals } = mk;
    let s = mk.s;
    if (refused(s)) return undefined;
    // pedidos ja em bullets nao sao alterados
    if (/(^|\n)\s*[-*•–]\s/.test(s)) return undefined;

    s = s.replace(FRAME_POLITE, "").replace(FRAME_LIST, "");
    const lines = s.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return undefined;

    let raw;
    if (lines.length > 1) {
      const numbered = lines.map((l) => /^\d{1,2}[.)]\s/.test(l));
      let items = lines;
      if (numbered.some(Boolean)) {
        if (!numbered.every(Boolean)) return undefined;
        items = stripNumbers(lines);
        if (!items) return undefined;
      }
      raw = [];
      for (const it of items) {
        const p = splitSentences(it);
        if (!p || p.length !== 1) return undefined;
        raw.push(p[0]);
      }
    } else if (/^\d{1,2}[.)]\s/.test(lines[0]) && /^1[.)]\s/.test(lines[0])) {
      const items = stripNumbers(lines[0].split(/\s+(?=\d{1,2}[.)]\s)/).map((x) => x.trim()));
      if (!items) return undefined;
      raw = [];
      for (const it of items) {
        const p = splitSentences(it);
        if (!p || p.length !== 1) return undefined;
        raw.push(p[0]);
      }
    } else {
      raw = splitSentences(lines[0]);
      if (!raw) return undefined;
    }
    if (raw.length > MAX_CLAUSES) return undefined;

    const clauses = [];
    for (const r of raw) {
      for (const c of splitConjunctions(r)) {
        const t = c.trim().replace(/[.;,]+$/, "").trim();
        if (!t || /:$/.test(t)) return undefined;
        clauses.push(t);
        if (clauses.length > MAX_CLAUSES) return undefined;
      }
    }
    if (clauses.length < MIN_CLAUSES) return undefined;

    const result = clauses.map((c) => restore(c, literals));
    for (const c of result) if (eligible(c) !== true) return undefined;
    return result;
  } catch {
    return undefined;
  }
}
