// Janitor prose rules: update one literal value inside a line of a doc, with no markers.
// Pure data transformation. Never executes or interpolates anything.
// Replace a semver, a file count, or the rest of a sentence after a literal prefix.
// Any ambiguity (0 or >1 matches, malformed markers, overlapping prefixes) fails.

export const PROSE_KINDS = new Set(["inline-version", "inline-count", "sentence", "semantic"]);

const OPEN_RE = /^<!-- janitor:([a-z0-9][a-z0-9-]{0,63}) -->$/;
const CLOSE_RE = /^<!-- \/janitor:([a-z0-9][a-z0-9-]{0,63}) -->$/;
const MARKER_ANY = /<!--\s*\/?\s*janitor\s*:/i;
const HISTORY_HEADING = /\b(change ?logs?|history|hist[oó]rico|release notes|notas de vers[aã]o|what'?s new|novidades)\b/i;
const HISTORY_FILE = /(change-?logs?|history|hist[oó]rico|historico|release-?notes|changes)/i;
// A final period belongs to the surrounding sentence, even for prereleases.
const SEMVER = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?![0-9A-Za-z_+-]|\.[0-9A-Za-z-])/;
function versionAtStart(value) {
  const version = SEMVER.exec(value)?.[1];
  if (!version || version.length > 128) return null;
  const prerelease = version.split("+")[0].split("-").slice(1).join("-");
  return prerelease.split(".").some(part => /^0\d+$/.test(part)) ? null : version;
}
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;

function fail(message) {
  throw new Error(`janitor: ${message}`);
}

export function isProseKind(kind) {
  return PROSE_KINDS.has(kind);
}

// Config-time check of the literal prefix. Returns nothing, throws on problems.
export function validateProsePrefix(prefix, label) {
  if (typeof prefix !== "string") fail(`${label}: prefix obrigatorio e textual`);
  if (prefix.length > 200) fail(`${label}: prefix longo demais`);
  if (prefix.trim().length < 6 || prefix.length < 6) fail(`${label}: prefix curto demais (minimo 6 caracteres)`);
  if (CONTROL.test(prefix)) fail(`${label}: prefix com caracteres de controle`);
  if (/^\s/.test(prefix)) fail(`${label}: prefix nao pode comecar com espaco`);
  if (prefix.includes("<!--") || prefix.includes("-->") || MARKER_ANY.test(prefix)) fail(`${label}: prefix com comentario ou marcador`);
  if (/^(#|`{3}|~{3}|---|\.\.\.|>)/.test(prefix)) fail(`${label}: prefix nao pode iniciar titulo, cerca, frontmatter ou citacao`);
}

export function validateProseTarget(target, label) {
  if (!target.toLowerCase().endsWith(".md")) fail(`${label}: alvo de prosa deve ser .md`);
  const base = target.split("/").pop();
  if (HISTORY_FILE.test(base)) fail(`${label}: alvo de changelog ou historico recusado`);
}

// Config-time: prefixes of the same target must not overlap (one line could match two rules).
export function checkProseOverlap(blocks) {
  const byTarget = new Map();
  for (const b of blocks) {
    if (!isProseKind(b.kind)) continue;
    const k = b.target.toLowerCase();
    if (!byTarget.has(k)) byTarget.set(k, []);
    byTarget.get(k).push(b);
  }
  for (const list of byTarget.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i].prefix;
        const c = list[j].prefix;
        if (a.startsWith(c) || c.startsWith(a)) fail(`${list[i].target}: prefixos sobrepostos (${list[i].id} e ${list[j].id})`);
      }
    }
  }
}

function splitLines(text) {
  return text.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
}

function eolOf(line) {
  const m = /(\r\n|\n|\r)$/.exec(line);
  return m ? m[1] : "";
}

// Returns a boolean[] marking lines the prose rules may touch.
function eligibleLines(lines, label) {
  const ok = new Array(lines.length).fill(false);
  let i = 0;
  // frontmatter
  if (lines.length && /^---\s*$/.test(lines[0].replace(/(\r\n|\n|\r)$/, ""))) {
    let end = -1;
    for (let j = 1; j < lines.length; j++) {
      if (/^(---|\.\.\.)\s*$/.test(lines[j].replace(/(\r\n|\n|\r)$/, ""))) {
        end = j;
        break;
      }
    }
    if (end === -1) fail(`${label}: frontmatter sem fechamento`);
    i = end + 1;
  }
  let open = null; // fence
  let inComment = false;
  let inGenerated = null;
  let skipLevel = 0; // history section heading level (0 = none)
  for (; i < lines.length; i++) {
    const content = lines[i].replace(/(\r\n|\n|\r)$/, "");
    if (inComment) {
      if (content.includes("-->")) inComment = false;
      continue;
    }
    const fm = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    if (open) {
      if (fm && fm[1][0] === open.ch && fm[1].length >= open.len && fm[2].trim() === "") open = null;
      continue;
    }
    if (fm) {
      open = { ch: fm[1][0], len: fm[1].length };
      continue;
    }
    if (MARKER_ANY.test(content)) {
      const mo = OPEN_RE.exec(content);
      const mc = CLOSE_RE.exec(content);
      if (!mo && !mc) fail(`${label}:${i + 1}: marcador janitor malformado ou injetado`);
      if (mo) {
        if (inGenerated) fail(`${label}:${i + 1}: marcador aninhado`);
        inGenerated = mo[1];
      } else {
        if (inGenerated !== mc[1]) fail(`${label}:${i + 1}: fechamento sem abertura correspondente`);
        inGenerated = null;
      }
      continue;
    }
    if (inGenerated) continue;
    const hm = /^ {0,3}(#{1,6})\s+(.*)$/.exec(content);
    if (hm) {
      const level = hm[1].length;
      if (skipLevel && level <= skipLevel) skipLevel = 0;
      if (!skipLevel && HISTORY_HEADING.test(hm[2])) skipLevel = level;
      continue;
    }
    // html comment state (single or multi line)
    const o = content.lastIndexOf("<!--");
    const c = content.lastIndexOf("-->");
    if (o !== -1 && o > c) {
      inComment = true;
      continue;
    }
    if (skipLevel) continue;
    ok[i] = true;
  }
  return ok;
}

function locate(text, b, label) {
  if (!isProseKind(b?.kind)) fail(`${label}: kind de prosa invalido`);
  validateProsePrefix(b.prefix, label);
  const lines = splitLines(text);
  const ok = eligibleLines(lines, label);
  let hit = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!ok[i]) continue;
    const content = lines[i].replace(/(\r\n|\n|\r)$/, "");
    if (!content.startsWith(b.prefix)) continue;
    if (hit !== -1) fail(`${label}: prefixo ambiguo (mais de uma ocorrencia)`);
    hit = i;
  }
  if (hit === -1) fail(`${label}: prefixo nao encontrado em linha elegivel`);
  const content = lines[hit].replace(/(\r\n|\n|\r)$/, "");
  if (content.includes("<!--") || content.includes("-->")) fail(`${label}: linha alvo contem comentario HTML`);
  const rest = content.slice(b.prefix.length);
  let value;
  if (b.kind === "inline-version") {
    value = versionAtStart(rest);
    if (!value) fail(`${label}: versao semver nao encontrada apos o prefixo`);
  } else if (b.kind === "inline-count") {
    // Do not replace the leading digits of a version, fraction, range or identifier.
    value = /^\d+(?![\p{L}\p{N}_]|[.,:/+-]\d)/u.exec(rest)?.[0];
    if (!value) fail(`${label}: contagem inteira nao encontrada apos o prefixo`);
  } else {
    value = rest;
  }
  return { lines, hit, value, start: b.prefix.length, content };
}

// The string governed by the rule (only the replaceable value, no prefix or suffix).
export function proseValue(text, b) {
  if (typeof text !== "string") fail("proseValue: texto esperado");
  const label = `${b?.target ?? "?"}#${b?.id ?? "?"}`;
  return locate(text, b, label).value;
}

// Validates a new value for the rule. Returns the value.
export function checkProseNew(kind, value, label) {
  if (typeof value !== "string" || value === "") fail(`${label}: valor novo vazio`);
  if (kind === "inline-version") {
    if (value.length > 128 || versionAtStart(value) !== value) fail(`${label}: versao da fonte nao e semver`);
    return value;
  }
  if (value.length > 1000) fail(`${label}: frase longa demais`);
  if (CONTROL.test(value)) fail(`${label}: frase com caracteres de controle`);
  if (value !== value.trim()) fail(`${label}: frase com espacos nas pontas`);
  if (value.includes("<") || value.includes("`") || value.includes("${") || value.includes("](") || /javascript:/i.test(value)) {
    fail(`${label}: frase com marcacao perigosa`);
  }
  if (MARKER_ANY.test(value) || value.includes("-->")) fail(`${label}: frase contem marcador`);
  return value;
}

// Only this restricted subset of prose may be shown to a selector. Never put
// rejected text in diagnostics, even for the existing value in the target.
export function semanticText(value, label, limit = 240) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || value !== value.trim()) {
    fail(`${label}: texto semantic invalido (1 a ${limit} caracteres)`);
  }
  const plain = value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/ +/g, " ");
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .,!?'"’“”():%–—-]*$/u.test(plain) ||
      /\p{C}|\p{Zl}|\p{Zp}/u.test(value) || /^\d+[.)] /.test(plain)) {
    fail(`${label}: semantic exige texto simples sem marcacao ou controles`);
  }
  const secrets = /\b(?:passwords?|passwd|senhas?|segredos?|secrets?|credentials?|credenciais|credencial|bearer|tokens?|api[ -]?key|private key|chave privada|authorization|cookies?)\b/;
  const keys = /(?:sk-|akia|asia|ghp-|github-pat-|xox[baprs]-)[a-z0-9-]{8,}|\b(?=[a-z0-9]*\d)[a-z0-9]{32,}\b/;
  const instruct = /\b(?:ignore|ignorar|desconsidere|esqueca|disregard|override|bypass|jailbreak|prompt|system message|developer message|instrucoes anteriores|previous instructions|revele|reveal|responda|return only|output only|escolha a opcao|choose option)\b/;
  const command = /\b(?:execute|executar|rode|run|sudo|powershell|pwsh|bash|cmd\.exe|curl|wget|invoke-command|iex|rm -|del |npm (?:run|install|test)|git (?:push|pull|clone|status|reset|add|commit)|node -e|python -c|pathos (?:memory|janitor|pool|n1nd))\b/;
  const role = /^(?:system|developer|assistant|user|sistema|assistente) ?:/;
  if (secrets.test(plain) || keys.test(plain) || instruct.test(plain) || command.test(plain) || role.test(plain)) {
    fail(`${label}: texto sensivel ou instrucao recusada em semantic`);
  }
  return value;
}

// Applies prose rules to a decoded text. rules: [{block, value}]. Preserves EOLs.
export function applyProse(text, rules, target) {
  let lines = splitLines(text);
  // Resolve every rule on the ORIGINAL text first, then edit (no rule sees another's edit).
  const edits = [];
  for (const { block, value } of rules) {
    const label = `${target}#${block.id}`;
    const loc = locate(text, block, label);
    if (edits.some((e) => e.hit === loc.hit)) fail(`${label}: duas regras na mesma linha`);
    edits.push({ hit: loc.hit, start: loc.start, oldLen: loc.value.length, value });
  }
  lines = lines.slice();
  for (const e of edits) {
    const line = lines[e.hit];
    const eol = eolOf(line);
    const content = line.slice(0, line.length - eol.length);
    lines[e.hit] = content.slice(0, e.start) + e.value + content.slice(e.start + e.oldLen) + eol;
  }
  return lines.join("");
}
