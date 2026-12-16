const methods = { literal: "plan", repeated: "route", agents: "dispatch" };

// Parse the whole instruction. A fragment in an example, a diagnostic or a
// larger edit request cannot by itself specify a faithful assembly.
export function literalPlan(request) {
  if (typeof request !== "string" || request.length > 16384 || /[\x00-\x1f]/.test(request)) return null;
  const instruction = request.trim().replace(/ +/g, " ").replace(
    /^(?:copie|copiar) (?:as )?linhas (\d+) a (\d+) de ([a-z0-9_./-]+) para ([a-z0-9_./-]+\.[a-z0-9]+)[.!]?$/i,
    "Crie $4 com $3:$1-$2"
  );
  const match = /^(?:crie|gere|monte|create|build|assemble) (?:(?:o arquivo|o módulo|the file|the module) )?(\x60?)((?:[a-z0-9_][a-z0-9_-]*\/)*[a-z0-9_][a-z0-9_.-]*\.[a-z0-9]+)\1 (?:com|de|a partir de|from|using) (.+)$/i.exec(instruction);
  if (!match) return null;
  const [, , out, body] = match;
  const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
  const unsafe = path => path.length > 512 || path.includes("..") || path.split("/").some(s => reserved.test(s));
  if (unsafe(out)) return null;
  const spans = body.replace(/[.!]$/, "")
    .replace(/,? +(?:sem alterações|sem alteracoes|sem mudanças|unchanged|verbatim)$/i, "")
    .replace(/,? +(?:nessa ordem|nesta ordem|in that order|in order)$/i, "")
    .split(/ *, *(?:(?:e|and) +)?| +(?:e|and|\+) +/i);
  if (spans.length > 32) return null;
  const use = [];
  for (const span of spans) {
    const part = /^(\x60?)((?:[a-z0-9_][a-z0-9_-]*\/)*[a-z0-9_][a-z0-9_.-]*\.[a-z0-9]+):([1-9]\d{0,6})-([1-9]\d{0,6})\1$/i.exec(span);
    if (!part) return null;
    const [, , file, first, last] = part;
    if (unsafe(file) ||
        file.toLowerCase() === out.toLowerCase() || Number(last) < Number(first)) return null;
    use.push([file, Number(first), Number(last)]);
  }
  return { out, use };
}

function classify(request) {
  if (typeof request !== "string" || !request.trim()) throw new Error("Expected a nonempty request");
  const t = request.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\b(julg\w*|avalie|avaliar|escolha|escolher|decida|decidir|analise|opine|melhor|melhores|resuma|resumir|reescreva|revise|review|choose|judge|best|evaluate|summari[sz]e|rewrite|decide|judgment|opinion|creative)\b/.test(t))
    return ["judgment", "The request needs judgment."];
  if (literalPlan(request)) return ["literal", "Plan explicit line ranges before generating code."];
  if (/\b(nao|nunca|never|not|don['’]t|corrij\w*|corrigir|conserte|fix|debug|implemente|implement|invente|invent)\b/.test(t))
    return ["other", "The request may prohibit reuse or require new logic."];
  if (/\b(?:restaur\w*|recuper\w*|restore|restoring|recover)\b/.test(t) &&
      /\b(?:copias? de seguranca|backups?)\b/.test(t))
    return ["other", "Restoring a backup needs a separate review."];
  const existing = /\b(script|programa|comando|automacao)\b.{0,32}\b(pronto|existente|ready|existing)\b|\b(existing|ready|run|execute|rode|use)\b.{0,20}\bscript\b/.test(t);
  const namedScript = /\b(reusar|reuse|reutilizar|reutilize|usar|use|using|with|com|usando|via|rode|run)\s+(?:(?:o|the|script)\s+){0,2}[\w/-]+\.(?:py|mjs|js|cjs|sh|ps1|cmd)(?=$|[\s,;!]|[.](?:\s|$))/.test(t);
  const routine = /\b(?:usando|com|reusar|reutilizar|use)\s+(?:a\s+)?(?:rotina|receita)\s+(?:existente|pronta|d[ao]\s+[\w-]+)\b/.test(t);
  if ((existing || namedScript || routine) &&
      !/\b(crie|criar|create|escreva|escrever|write|develop|desenvolv\w*|gere|gerar|generate|sem|without|avoid|evite|exemplo|example)\b/.test(t))
    return ["script", "Validate the referenced script or routine before reuse. Check its output."];
  if (/\b(copie|copiar|copia|copy|duplicate|duplique|duplicar|clonar|clone)\b(?:\s+(?:literalmente|verbatim|recursivamente|recursively|a|o|the|toda|todo|entire|whole|da|do|de|of|uma|um|an|as|os|todas|todos)){0,5}\s+(?:pastas?|diretorios?|folders?|director(?:y|ies))\b/.test(t))
    return ["directory", "N1ND plans file spans only. For an authorized directory copy use native tools, avoid links and overwrites, and verify relative paths and byte hashes."];
  if (/\b(agents|agentes|subagents|subagentes)\b/.test(t) &&
      /\b(lotes?|batch\w*|dispatch|despach\w*|deleg\w*|jobs?|tarefas|tasks|paralel\w*|parallel|\d+)\b/.test(t))
    return ["agents", "Group agent jobs and check the pending work."];
  if (/\b(troque|trocar|edite|editar|edicao|edicoes|edits?|rename|renome\w*|replace|substitu\w*|repita|repeat\w*|aplique|apply|alter\w*|transform\w*|padron\w*)\b/.test(t) &&
      /\b(lote|batch|repita|repet\w*|repeat\w*|mesm[oa]s?|same|cada|each|todos|todas|all|varios|multiple|many|\d+ (arquivos|files|itens|items))\b/.test(t))
    return ["repeated", "Check the catalog for repeated transformations."];
  if (/\b(manifestos?|manifests?|relatorios?|reports?)\b/.test(t) &&
      /\b(copi\w*|copy|copying|extraia|extrair|extract|concaten\w*)\b/.test(t) &&
      /\b(nomes?|names?|hash(?:es)?|sha256|campos?|fields?|registros?|records?)\b/.test(t) &&
      !/\b(compare|compar\w*|verifique|valid\w*|verify|check|calculate|calcul\w*|recompute)\b/.test(t))
    return ["literal", "Plan only verbatim spans from reports. Verify derived values separately."];
  if (/\b(mont\w*|junt\w*|copi\w*|combin\w*|concaten\w*|extraia|extrair|cole|copy|paste|extract|assemble|merge|join|stitch|combine|verbatim|literal\w*)\b/.test(t) &&
      /\b(secoes|secao|sections?|linhas?|lines?|trechos?|excerpts?|blocos?|blocks?|arquivos?|files?)\b/.test(t))
    return ["literal", "Plan literal spans from the source files."];
  return ["other", "No clear reuse pattern."];
}

function validCost(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

export function observedCosts(history) {
  const groups = new Map();
  for (const event of history) {
    const { family, method, verified } = event;
    const key = JSON.stringify([family, method]);
    if (!groups.has(key)) groups.set(key, { family, method, attempts: 0, verified: 0,
      tokens: 0, costNanoUsd: 0, coordinationTokens: 0, coordinationCostNanoUsd: 0 });
    const group = groups.get(key);
    group.attempts++;
    if (verified === true) group.verified++;
    for (const field of ["tokens", "costNanoUsd", "coordinationTokens", "coordinationCostNanoUsd"]) {
      const total = group[field];
      group[field] = validCost(total) && validCost(event[field]) && validCost(total + event[field])
        ? total + event[field] : null;
    }
  }
  return { limit: 512, observations: history.length, groups: Array.from(groups.values(), group => ({
    ...group,
    tokensPerVerified: group.verified && group.tokens !== null ? group.tokens / group.verified : null,
    nanoUsdPerVerified: group.verified && group.costNanoUsd !== null ? group.costNanoUsd / group.verified : null
  })) };
}

// Only compare the applicable method with direct work and scripts. Charge failed attempts
// to their method and veto automation with unresolved evidence of lower quality.
export function advise(request, history = []) {
  const result = singleAdvice(request, history);
  if (result.choice !== "direct" || !["other", "judgment"].includes(result.family) ||
      request.length > 16384 || /["`?]|\b(n[aã]o|nunca|sem|evite|never|not|don['’]t|without|avoid|exemplo|example|se|if)\b/i.test(request)) return result;
  const normalized = request.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (result.family === "other" && /\b(?:comparar?|compare|cruzar?|conferir|verificar?|check)\b.{0,70}\b(?:hash(?:es)?|sha-?256)\b/.test(normalized) &&
      /\b(?:arquivos?|files?|bsp|exe|dll|zip|assets?|copias?|instalacoes|local|locais)\b/.test(normalized) &&
      !/\b(?:url|remot\w*|md5|sha1|sha-1|senha\w*|password\w*|script\w*|exemplos?|ignore|evitar|proibid\w*)\b/.test(normalized))
    return { ...result, opportunities: ["compare"], reason: "Compare local file bytes only with pathos n1nd compare file-a file-b. Verify other work separately." };
  const parts = request.split(/[\r\n;]+|\s+(?:e|and|depois|then)\s+/i);
  if (parts.length < 2 || parts.length > 32) return result;
  const methods = new Set();
  for (const part of parts) {
    const task = part.trim();
    if (!/^(?:copie|copiar|copy|crie|build|create|monte|assemble|extraia|extract|substitua|replace|renomeie|rename|aplique|apply|delegue|delegate|rode|run|use|reus\w*|reutiliz\w*|(?:re)?compil\w*)\s/i.test(task)) continue;
    const sub = singleAdvice(task, history);
    if (sub.choice !== "direct") methods.add(sub.choice);
    else if (sub.family === "script" || /^(?:(?:re)?compil\w* com (?:a receita|o comando)|reusar o comando de compila[cç][aã]o) [\w.-]+$/i.test(task))
      methods.add("script");
    if (methods.size === 3) break;
  }
  return methods.size ? { ...result, opportunities: [...methods] } : result;
}

function singleAdvice(request, history = []) {
  const [family, reason] = classify(request);
  const requestBytes = Buffer.byteLength(request);
  const choice = methods[family] ?? "direct";
  const base = { family, choice, reason, requestBytes, samples: 0 };
  if (choice === "direct") return base;
  const seen = new Set();
  const stats = new Map([choice, "direct", "script"].map(m => [m, { count: 0, passed: 0, sum: 0, cost: 0 }]));
  for (const e of history) {
    if (!e?.id || seen.has(e.id) || e.family !== family || !stats.has(e.method) ||
        !validCost(e.tokens) || typeof e.verified !== "boolean" || !validCost(e.requestBytes) ||
        e.requestBytes < requestBytes / 2 || e.requestBytes > requestBytes * 2) continue;
    seen.add(e.id);
    const s = stats.get(e.method);
    s.count++;
    s.passed += Number(e.verified);
    s.sum += e.tokens;
    s.cost += validCost(e.costNanoUsd) ? e.costNanoUsd : NaN;
    base.samples++;
  }
  const a = stats.get(choice);
  const alternatives = [stats.get("direct"), stats.get("script")].filter(d => d.passed);
  if (a.count && (!a.passed || alternatives.some(d => a.passed * d.count < d.passed * a.count)))
    return { ...base, choice: "direct", reason: "Comparable attempts show verification failures." };
  if (a.passed && alternatives.length) {
    const money = [a, ...alternatives].every(s => validCost(s.cost));
    const unit = money ? "cost" : "sum";
    const cheaper = alternatives.every(d => a[unit] / a.passed < d[unit] / d.passed);
    return { ...base, choice: cheaper ? choice : "direct",
      reason: "Compared " + (money ? "USD" : "total tokens") + " per verified result, including failed attempts." };
  }
  return base;
}

// Include line terminators in equality. Each output line is counted at most
// once, even when adjacent pairs overlap or the sources contain duplicates.
function matchingBytes(sources, output) {
  function* pairsOf(text) {
    let previous;
    for (const row of text.matchAll(/[^\n]*\n|[^\n]+$/g)) {
      if (!row[0].trim()) continue;
      const end = row.index + row[0].length;
      if (previous !== undefined) yield { start: previous, end, span: text.slice(previous, end) };
      previous = row.index;
    }
  }
  const pairs = new Set();
  for (const source of sources) {
    for (const { span } of pairsOf(source)) pairs.add(span);
  }
  let bytes = 0, last = 0;
  for (const { start, end, span } of pairsOf(output)) {
    if (!pairs.has(span)) continue;
    bytes += Buffer.byteLength(output.slice(Math.max(start, last), end));
    last = end;
  }
  return bytes;
}

export function measureUsage(usage) {
  if (!Array.isArray(usage) || !usage.length || usage.length > 128) throw new Error("Invalid usage");
  const sessions = new Set();
  let tokens = 0, coordinationTokens = 0;
  for (const item of usage) {
    const a = item?.before?.metric, b = item?.after?.metric;
    if (!["task", "coordination"].includes(item?.role) || !a || !b ||
        ["session", "client", "source", "currentModel"].some(k =>
          typeof a[k] !== "string" || !a[k].trim() || a[k] !== b[k]) ||
        sessions.has(a.session)) throw new Error("Mixed or duplicate usage session");
    sessions.add(a.session);
    let delta = 0;
    for (const k of ["inputTokens", "cacheReadTokens", "cacheCreationTokens", "outputTokens", "totalTokens"]) {
      if (!validCost(a[k]) || !validCost(b[k]) || b[k] < a[k]) throw new Error("Invalid usage counter");
      if (k !== "totalTokens") delta += b[k] - a[k];
    }
    if (delta !== b.totalTokens - a.totalTokens || !delta || !validCost(tokens + delta))
      throw new Error("Inconsistent or empty usage interval");
    tokens += delta;
    if (item.role === "coordination") coordinationTokens += delta;
  }
  return { tokens, coordinationTokens };
}

export function observe({ usage, request, sources = [], output, method, verified, tokens, costNanoUsd, coordinationTokens, coordinationCostNanoUsd, id }, history = []) {
  if (usage !== undefined) {
    if (tokens !== undefined || coordinationTokens !== undefined) throw new Error("Conflicting usage totals");
    ({ tokens, coordinationTokens } = measureUsage(usage));
  }
  if (typeof id !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(id)) throw new Error("Expected an opaque id");
  if (history.some(e => e?.id === id)) throw new Error("Duplicate observation id");
  if (!["direct", "script", "plan", "route", "dispatch"].includes(method) ||
      typeof verified !== "boolean" || !validCost(tokens)) throw new Error("Invalid method, verified or total tokens");
  if (typeof output !== "string" || !Array.isArray(sources) || sources.some(s => typeof s !== "string"))
    throw new Error("Expected text output and an array of source texts");
  if (costNanoUsd !== undefined && !validCost(costNanoUsd)) throw new Error("Invalid costNanoUsd");
  const advice = advise(request, history);
  const { family, requestBytes } = advice;
  const matchedBytes = matchingBytes(sources, output);
  const outputBytes = Buffer.byteLength(output);
  const missed = method === "direct" && verified && family !== "directory" && family !== "script" && family !== "judgment" &&
    matchedBytes >= 128 && matchedBytes >= outputBytes / 2;
  const event = { id, family, requestBytes, method, verified, tokens, matchedBytes, outputBytes, missed };
  for (const [field, value, total] of [["coordinationTokens", coordinationTokens, tokens],
    ["coordinationCostNanoUsd", coordinationCostNanoUsd, costNanoUsd]]) {
    if (value === undefined) continue;
    if (!validCost(value) || !validCost(total) || value > total) throw new Error("Invalid " + field);
    event[field] = value;
  }
  if (costNanoUsd !== undefined) event.costNanoUsd = costNanoUsd;
  return { event, missed, matchedBytes, outputBytes, advice };
}
