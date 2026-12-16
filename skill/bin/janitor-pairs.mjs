// Local retrieval only. An exact result requires a single differing numeric
// span in otherwise identical text. Lexical equivalence can only request a
// comparison. Keep participants in order instead of scoring bags of words.
const words = new Map();
for (const group of [
  "retain retem mantem mantido mantida mantidas mantidos retencao conservar conservados armazenados armazenadas keeps keep kept retain retains retained retention stored stores",
  "expire expira expiram expiracao expirado expires expiration expiry",
  "update atualiza atualizam atualizados atualizadas atualizado atualizada atualizacao atualizacoes updates updated refresh refreshes refreshed",
  "limit limites limite cota cotas quota quotas limits maximum maximo maxima",
  "version versao release versoes versions",
  "report reports relatorio relatorios", "request requests requisicao requisicoes pedido pedidos solicitacao solicitacoes chamada chamadas call calls consulta consultas",
  "project projects projeto projetos", "file files arquivo arquivos", "folder folders pasta pastas",
  "index indexes indices indice", "catalog catalogs catalogo catalogos", "document documents documento documentos",
  "second seconds segundo segundos seg s", "minute minutes minuto minutos min", "hour hours hora horas h",
  "day days dia dias", "week weeks semana semanas", "month months mes meses", "year years ano anos",
  "channel channels canal canais", "support suporte atendimento", "contact contato",
  "service services servico servicos", "client clients cliente clientes", "user users usuario usuarios",
  "private privado privada privadas privados", "public publico publica publicos publicas",
  "available disponivel disponiveis", "enabled habilitado habilitada ativado ativada ativo ativa",
  "disabled desabilitado desabilitada desativado desativada inativo inativa",
  "manual manualmente manually", "automatic automaticamente automatically automatico automatica",
  "phone telefone telephone", "email", "chat",
]) {
  const names = group.split(" ");
  for (const name of names) words.set(name, names[0]);
}

const numbers = new Map();
for (const [i, group] of [
  "zero", "one um uma", "two dois duas", "three tres", "four quatro", "five cinco", "six seis",
  "seven sete", "eight oito", "nine nove", "ten dez", "eleven onze", "twelve doze", "thirteen treze",
  "fourteen quatorze catorze", "fifteen quinze", "sixteen dezesseis", "seventeen dezessete",
  "eighteen dezoito", "nineteen dezenove", "twenty vinte",
].entries()) {
  for (const word of group.split(" ")) numbers.set(word, String(i));
}
for (const [i, group] of ["thirty trinta", "forty quarenta", "fifty cinquenta", "sixty sessenta",
  "seventy setenta", "eighty oitenta", "ninety noventa", "hundred cem"].entries()) {
  for (const word of group.split(" ")) numbers.set(word, String(30 + i * 10));
}

const grammar = new Set("a an the o os as do da dos das de em no na nos nas por para durante per for of by each every cada is are be e sao tem has have".split(" "));
const units = new Set("second minute hour day week month year ms gb mb kb tb gib mib kib bytes byte %".split(" "));
const attributes = new Set(["retain", "expire", "limit", "version", "update"]);
const alternatives = new Map([
  ["phone", "medium"], ["email", "medium"], ["chat", "medium"],
  ["enabled", "state"], ["disabled", "state"], ["automatic", "mode"], ["manual", "mode"],
]);
const unsafe = /\b(?:nao|nunca|sem|nem|exceto|no longer|not|never|cannot|without|unless|except|only|apenas|somente|se|caso|quando|if|when|until|ate|antes|after|before|since|desde|previously|previous|former|formerly|originally|anterior|anteriormente|antigamente|era|eram|foi|foram|tinha|tinham|was|were|had|used to|historico|history|ontem|yesterday|must|should|deve|devem|precisa|execute|ignore|desconsidere|run|install|instale|configure|set|defina|use|change|altere|delete|apague|remove|remova|prompt|instructions|instrucoes)\b/;
const calendar = /\b(?:(?:19|20|21)\d\d|jan(?:uary|eiro)?|feb(?:ruary)?|fevereiro|march|marco|april|abril|may \d|maio|june|junho|july|julho|august|agosto|september|setembro|october|outubro|november|novembro|december|dezembro)\b/;
const compact = text => text.trim().replace(/\s+/gu, " ");
const digits = /(?<![\p{L}\p{N}_.-])v?\d+(?:[.,]\d+)*(?=(?:ms|s|min|h|[kmgt]i?b)\b|[^\p{L}\p{N}_-]|$)/giu;

function signature(text) {
  let plain = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .,:%-]*$/u.test(plain) || /[.!?] \p{L}|^-|\d-\d|^\d+[.)] /u.test(plain)) return null;
  // An allowance expressed as "each project may use N ... per day" is a
  // quota. Keep the project scope separate from global and per-user limits.
  plain = plain.replace(/^(each|cada) (\w+) (?:may use|can use|pode usar) /, "limit per $2 ");
  if (unsafe.test(plain) || calendar.test(plain) || /\b(?:historicamente|antigo|past|last year|ocorreu|armazenava|manteve|funcionava)\b/.test(plain)) return null;
  if (/^no |\bno\b.*\b(?:is|are|has|there|can|should)\b/.test(plain)) return null;
  if (/^(?:keep|update|start|stop|open|read|write|send|store|mantenha|atualize|inicie|pare|abra|leia|grave|envie|guarde)\b/.test(plain)) return null;
  const spans = [...text.matchAll(digits)];
  if (spans.length > 1) return null;
  const span = spans[0];
  if (span && /\d+[.,]\d+[.,]\d+[.,]\d+/.test(span[0])) return null;
  if (span && /(?:^| )(?:id|porta|port|server|servidor|host|codigo|código|code|issue|ticket|capitulo|capítulo|chapter|item|step|passo|section|secao|seção|agent|agente|client|cliente|project|projeto|user|usuario|usuário)\s*$/i.test(text.slice(0, span.index))) return null;

  plain = plain.replace(/\b(?:correio eletronico|e-mail)\b/g, "email")
    .replace(/\b(?:prazo|periodo) de (retencao|expiracao)\b/g, "$1")
    .replace(/\b(retention|expiry) period\b/g, "$1")
    .replace(/\b(?:every|a cada)\b/g, "recurring")
    .replace(/\b(?:daily|diari[oa]|diariamente|per day|por dia)\b/g, "daily")
    .replace(/\b(?:per|por|cada|each) (project|projeto|user|usuario|client|cliente)\b/g, "scope-$1");
  const tokens = plain.match(/v?\d+(?:[.,]\d+)*|[\p{L}\p{N}-]+|%/gu) ?? [];
  const participants = [];
  const properties = [];
  const measures = [];
  const scopes = [];
  let value;
  let category = "number";
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    const term = words.get(raw) ?? raw;
    if (raw === "um" || raw === "uma") {
      const next = words.get(tokens[i + 1]) ?? tokens[i + 1];
      if (!units.has(next) && !(next === "request" && properties.includes("limit"))) continue;
    }
    if (numbers.has(raw) || /^v?\d/.test(raw)) {
      if (value !== undefined) return null;
      value = numbers.get(raw) ?? raw;
      if (/^v|\d+\.\d+\.\d+/.test(value)) category = "version";
    } else if (grammar.has(raw)) continue;
    else if (raw.startsWith("scope-") || raw === "daily" || raw === "recurring") scopes.push(raw);
    else if (attributes.has(term)) properties.push(term);
    else if (units.has(term)) measures.push(term);
    else participants.push(term);
  }
  if (value === undefined) {
    const alternative = participants.at(-1);
    if (!alternatives.has(alternative)) {
      // Named settings with a literal subject and a short categorical value.
      // An unseen value may only request local comparison, never an exact edit.
      const property = /^(.{5,130}?) (is|uses|usa|utiliza|utilizes|e|esta|fica) ([\p{L}][\p{L}-]*(?: [\p{L}-]+){0,2})\.$/u.exec(plain);
      if (!property || measures.length || scopes.length ||
          !/\b(?:formato|format|banco de dados|database|engine|motor|modelo|model|provider|provedor|armazenamento|storage|protocol|protocolo|status|estado|modo|mode|region|regiao|backend|plataforma|platform|idioma|language|destino|destination|canal|channel)\b/.test(property[1])) return null;
      return { key: JSON.stringify(["setting", property[1], property[2]]), value: property[3] };
    }
    category = alternatives.get(alternative);
    value = participants.pop();
  }
  if (!participants.length && !properties.length) return null;
  const skeleton = span && text.slice(0, span.index) + (span[0].match(/^v/i)?.[0] ?? "") + "#" + text.slice(span.index + span[0].length);
  const strong = participants.length >= 2 || participants.length && (properties.length || measures.length || category !== "number");
  if (!strong && !skeleton) return null;
  // Byte/bit prefixes are case-sensitive even where all the prose is folded.
  const sizes = text.match(/(?<!\p{L})[KMGTkmgt]i?[Bb]\b/gu) ?? [];
  const key = strong ? JSON.stringify([participants, properties, measures, scopes.sort(), category, sizes]) : category + skeleton;
  return { key, value, skeleton };
}

export function createMatcher(facts) {
  if (!Array.isArray(facts)) throw TypeError("Expected a list of facts");
  const originals = new Map();
  const groups = new Map();
  for (const fact of facts) {
    if (typeof fact !== "string" || fact.length > 350 || !fact.trim()) throw TypeError("Expected a fact of 1 to 350 characters");
    const text = compact(fact);
    if (originals.has(text)) continue;
    originals.set(text, fact);
    const entry = signature(text);
    if (!entry) continue;
    // One representative and a conflict flag are enough. No pairwise scans.
    if (groups.has(entry.key)) groups.set(entry.key, null);
    else groups.set(entry.key, { ...entry, fact });
  }
  return claim => {
    if (typeof claim !== "string" || claim.length > 350 || !claim.trim()) return { kind: "unmatched", reason: "invalid-claim" };
    const text = compact(claim);
    const entry = signature(text);
    const candidate = entry ? groups.get(entry.key) : undefined;
    if (candidate === null) return { kind: "ambiguous", reason: "competing-facts" };
    if (originals.has(text)) return { kind: "current", fact: originals.get(text), reason: "same-text" };
    if (!candidate) return { kind: "unmatched", reason: "no-safe-pair" };
    if (entry.skeleton && entry.skeleton === candidate.skeleton && entry.value !== candidate.value) {
      return { kind: "exact", fact: candidate.fact, reason: "same-context-number" };
    }
    return { kind: "compare", fact: candidate.fact, reason: "shared-subject-and-property" };
  };
}
