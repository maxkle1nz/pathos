const methods = { literal: "plan", repeated: "route", agents: "dispatch" };

function classify(request) {
  if (typeof request !== "string" || !request.trim()) throw new Error("Expected a nonempty request");
  const t = request.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\b(script|programa|comando|automacao)\b.{0,32}\b(pronto|existente|ready|existing)\b|\b(existing|ready|run|execute|rode|use)\b.{0,20}\bscript\b/.test(t))
    return ["script", "Use the existing script."];
  if (/\b(julg\w*|avalie|avaliar|escolha|escolher|decida|decidir|analise|opine|melhor|melhores|resuma|resumir|reescreva|revise|review|choose|judge|best|evaluate|summari[sz]e|rewrite|decide|judgment|opinion|creative)\b/.test(t))
    return ["judgment", "The request needs judgment."];
  if (/\b(agents|agentes|subagents|subagentes)\b/.test(t) &&
      /\b(lotes?|batch\w*|dispatch|despach\w*|deleg\w*|jobs?|tarefas|tasks|paralel\w*|parallel|\d+)\b/.test(t))
    return ["agents", "Group agent jobs and check the pending work."];
  if (/\b(troque|trocar|edite|editar|edicao|edicoes|edits?|rename|renome\w*|replace|substitu\w*|repita|repeat\w*|aplique|apply|alter\w*|transform\w*|padron\w*)\b/.test(t) &&
      /\b(lote|batch|repita|repet\w*|repeat\w*|mesm[oa]s?|same|cada|each|todos|todas|all|varios|multiple|many|\d+ (arquivos|files|itens|items))\b/.test(t))
    return ["repeated", "Check the catalog for repeated transformations."];
  if (/\b(mont\w*|junt\w*|copi\w*|combin\w*|concaten\w*|extraia|extrair|cole|copy|paste|extract|assemble|merge|join|stitch|combine|verbatim|literal\w*)\b/.test(t) &&
      /\b(secoes|secao|sections?|linhas?|lines?|trechos?|excerpts?|blocos?|blocks?|arquivos?|files?)\b/.test(t))
    return ["literal", "Plan literal spans from the source files."];
  return ["other", "No clear reuse pattern."];
}

function validCost(n) {
  return Number.isSafeInteger(n) && n >= 0;
}

// Only compare the applicable method with direct work and scripts. Charge failed attempts
// to their method and veto automation with unresolved evidence of lower quality.
export function advise(request, history = []) {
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

export function observe({ request, sources = [], output, method, verified, tokens, costNanoUsd, id }, history = []) {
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
  const missed = method === "direct" && verified && family !== "script" && family !== "judgment" &&
    matchedBytes >= 128 && matchedBytes >= outputBytes / 2;
  const event = { id, family, requestBytes, method, verified, tokens, matchedBytes, outputBytes, missed };
  if (costNanoUsd !== undefined) event.costNanoUsd = costNanoUsd;
  return { event, missed, matchedBytes, outputBytes, advice };
}
