// Janitor diff lines: pick simple declarative sentences that state one integer.
// Pure function, no I/O. Offsets are UTF-16 positions over the original text.
import { readDocument } from "./janitor-reader.mjs";
import { publicText } from "./janitor-cerebras.mjs";

const LIMIT = 240;
const NEGATION = /\b(?:not|no|never|none|nor|neither|cannot|without|n[ãa]o|nunca|jamais|nem|sem|nenhum|nenhuma|ningu[ée]m)\b|n[’']t\b/iu;
const HISTORY = /\b(?:versions?|vers[ãa]o|vers[õo]es|releases?|changelog|history|hist[óo]rico|since|desde|before|after|antes|depois|previously|formerly|anteriormente|used to|was|were|foi|foram|era|eram|will|ser[áa]|date|data|today|hoje|yesterday|ontem|january|february|march|april|may|june|july|august|september|october|november|december|janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b/iu;
const EXAMPLE = /\b(?:examples?|exemplos?|exemplo|e\.g|i\.e|such as|for instance|por exemplo|como por|sample|demo|test)\b/iu;
const DIRECTIVE = /\b(?:must|should|shall|need|needs|please|always|use|set|change|update|deve|devem|precisa|precisam|sempre|use|usar|defina|altere|ajuste|favor|if|unless|when|whenever|but|however|se|caso|quando|mas|porém|todavia|exceto|except)\b/iu;
const DECLARATIVE = /(?<!\p{L})(?:is|are|has|have|equals|é|são|tem|têm|possui|vale|fica|ficam|stays|can upload|pode enviar|defaults to|sets|atribui|vem configurada|uses|começa com)(?!\p{L})/iu;
const DISTRACTOR = /\b(?:minimum|maximum allowed|mínim[oa]|menor valor|limite (?:inferior|superior)|delay between|intervalo entre|amostra|demonstração|proposed|anterior|antig[oa]|previous|earlier|originally|exercício|piloto|protótipo|ocorrências|exemplifica)\b/iu;
const DEFAULT = /(?:\bdefaults?\b|padrão|de fábrica|configuração inicial|sem ajustes|sem configuração explícita|unless specified otherwise|unspecified|omite )/iu;
// Exceptions are narrowly scoped to sentences describing an omitted setting.
// Keep conditional instructions, historical settings and negative claims out.
function implicitDefault(t) {
  return t.replace(/^(?:Sem (?:--[a-z][a-z-]*|ajustes|configuração explícita)|(?:Quando|Se) [\p{L} ]+ omite [a-z-]+), /u, "")
    .replace(/^(Ao abrir [\p{L} ]+) sem personalizar /u, "$1 ")
    .replace(/ unless specified otherwise\.$| when (?:the [a-z ]+ leaves it|its [a-z ]+ is) unspecified\.$/u, ".");
}
const QUOTES = /["'“”‘’«»()]/u;

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

function singleNumber(text, value) {
  const found = [...text.matchAll(/\d+/g)];
  if (found.length !== 1) return false;
  const m = found[0];
  if (m[0] !== String(value)) return false;
  const before = text[m.index - 1] ?? " ";
  const after = text[m.index + m[0].length] ?? " ";
  if (/[\p{L}\d.,\-/:]/u.test(before)) return false;
  if (/[\p{L}\d\-/:]/u.test(after)) return false;
  if (/[.,]/.test(after) && /\d/.test(text[m.index + m[0].length + 1] ?? "")) return false;
  return true;
}

export function diffLines(text, anchor, value, topic = "") {
  if (typeof text !== "string" || typeof anchor !== "string") return [];
  if (!Number.isSafeInteger(value) || value < 0) return [];
  const key = anchor.trim();
  if (key.length === 0 || key.length > 60 || /[\r\n]/.test(key)) return [];
  const anchorRe = new RegExp(`(?<![\\p{L}\\d_-])${escapeRegExp(key)}(?![\\p{L}\\d_-])`, "giu");
  const out = [];
  for (const s of readDocument(text).sentences) {
    const t = s.text;
    if (t.length > LIMIT || /[\r\n]/.test(t)) continue;
    if (!t.endsWith(".") || t.indexOf(".") !== t.length - 1) continue;
    if (!/^\p{Lu}/u.test(t)) continue;
    if ((t.match(anchorRe) || []).length !== 1) continue;
    if (!singleNumber(t, value)) continue;
    const claim = implicitDefault(t);
    const implicit = claim !== t;
    const prose = /^--[a-z][a-z-]*$/.test(key) ? t.replace("(" + key + ")", key) : t;
    if (QUOTES.test(prose) || NEGATION.test(claim) || HISTORY.test(t) || EXAMPLE.test(t) ||
        DIRECTIVE.test(claim) || DISTRACTOR.test(t)) continue;
    if (DEFAULT.test(topic) && !implicit && !DEFAULT.test(t)) continue;
    if (!DECLARATIVE.test(t) && !implicit) continue;
    try { publicText(t, LIMIT); } catch { continue; }
    out.push({ text: t, start: s.start, end: s.end, line: s.line });
  }
  return out;
}
