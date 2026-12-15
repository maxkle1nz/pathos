// Extrai as leituras explicitas que antecedem a escrita numa missao de escrita (PT/EN).
// Funcao pura: sem E/S. Retorna as clausulas de leitura (dedupe) ou [] ao menor duvida.

const MAX_INPUT = 4000;
const MAX_READS = 6;

const READ_RE = new RegExp(
  "^(?:(?:conte|calcule)\\s+(?:as\\s+linhas|os\\s+bytes|o\\s+sha-?256)\\s+de" +
  "|(?:count|compute)\\s+(?:the\\s+)?(?:lines|bytes|sha-?256)\\s+(?:in|of))\\s+(\\S+)$", "i");
const READ_VERB_RE = /\b(conte|calcule|localize|count|compute|locate|liste|leia|read|list|explique|explain)\b/i;
const WRITE_RE = /^(atualize|grave|escreva|crie|salve|gere|registre|update|write|create|save|generate|record)\b/i;
const NEGATION_RE = /\b(n[aã]o|nunca|jamais|sem|nem|nenhum|don'?t|do\s+not|never|without|no|not|neither)\b/i;
const CONDITIONAL_RE = /\b(se|caso|quando|enquanto|a\s+menos|sen[aã]o|if|when|unless|whether|otherwise|while)\b/i;
const COMMAND_RE = /\b(rode|execute|executar|run|exec|git|npm|npx|node|pnpm|yarn|pip|python|bash|powershell|cmd|curl|wget|delete|apague|remova|remove|rm|rmdir|mate|kill|push|merge|commit|instale|install|teste|test|build|deploy|publique|publish|delegue|delegate)\b/i;
const RESTRICTION_RE = /\b(somente|apenas|s[oó]|only|exceto|except|limite|limit|no\s+m[aá]ximo|at\s+most|at\s+least|no\s+m[ií]nimo|m[aá]ximo|minimum|maximum)\b/i;
const ORDER_RE = /\b(depois|ap[oó]s|antes|then|after|before|em\s+seguida|afterwards|finalmente|finally)\b/i;
const PROTECTED_RE = /(^|[\/._-])(env|auth|credentials?|secrets?|tokens?|keys?|pem|vault|cofre|backups?|catalog|catalogo|cat[aá]logo|toolchain|node_modules|claude|codex|gemini|agy|pathos)([\/._-]|$)|(^|\/)tc-|^\.|\/\./;
const SIMPLE_PATH_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;

function opOf(clause) {
  const c = clause.toLowerCase();
  if (/sha-?256/.test(c)) return "sha256";
  if (/bytes/.test(c)) return "bytes";
  return "lines";
}

function safePath(p) {
  if (!SIMPLE_PATH_RE.test(p)) return false;
  if (/\.\.|\.$|\/$/.test(p)) return false;
  if (PROTECTED_RE.test(p.toLowerCase())) return false;
  return true;
}

function clauses(input) {
  const out = [];
  for (const raw of input.replace(/\r\n?/g, "\n").split(/[;\n]+/)) {
    let c = raw.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "").trim();
    c = c.replace(/\.$/, "").trim();
    if (c) out.push(c);
  }
  return out;
}

export function writeReads(input) {
  if (typeof input !== "string" || !input.trim() || input.length > MAX_INPUT) return [];
  if (/["'`<>|&$(){}\[\]\\]/.test(input)) return [];
  const list = clauses(input);
  if (list.length < 2) return [];

  let firstWrite = -1;
  for (let i = 0; i < list.length; i++) {
    if (!READ_RE.test(list[i])) { firstWrite = i; break; }
  }
  if (firstWrite < 1) return [];            // nenhuma leitura antes da escrita (ou sem escrita)
  if (firstWrite > MAX_READS) return [];

  const writes = list.slice(firstWrite);
  for (const w of writes) {
    if (!WRITE_RE.test(w)) return [];        // clausula nao reconhecida: comando/ambigua
    if (READ_VERB_RE.test(w)) return [];     // leitura pos-escrita ou misturada
    if (NEGATION_RE.test(w) || CONDITIONAL_RE.test(w) || COMMAND_RE.test(w)
      || RESTRICTION_RE.test(w) || ORDER_RE.test(w)) return [];
  }

  const seen = new Set();
  const reads = [];
  for (const c of list.slice(0, firstWrite)) {
    const m = READ_RE.exec(c);
    if (!m) return [];
    if (NEGATION_RE.test(c) || CONDITIONAL_RE.test(c) || RESTRICTION_RE.test(c) || ORDER_RE.test(c)) return [];
    const path = m[1];
    if (!safePath(path)) return [];
    const key = opOf(c.slice(0,-path.length)) + "\0" + path;
    if (seen.has(key)) continue;
    seen.add(key);
    reads.push(c);
  }
  return reads;
}
