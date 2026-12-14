// Diagnostic only. Never forward request text, family names or policy messages.
export const DIRECT_REASONS = Object.freeze([
  "script", "analysis", "blocked", "directory", "evidence", "new_logic", "missing_refs", "test_run", "validation", "integration", "inspection", "short_label", "other"
]);

export function directReason(request, decision) {
  if (decision?.choice !== "direct") return null;
  if (decision.family === "script") return "script";
  if (decision.family === "directory") return "directory";
  if (decision.family === "judgment") return "analysis";
  if (decision.samples > 0 && ["literal", "agents", "repeated"].includes(decision.family))
    return "evidence";

  const text = typeof request === "string"
    ? request.slice(0, 16384).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase() : "";
  if (/\b(nao|nunca|never|not|don['?]t|proibid\w*|forbidden|avoid|evite)\b/.test(text))
    return "blocked";
  if (/\b(analis\w*|analy[sz]\w*|investig\w*|expli\w*|explain|diagnos\w*)\b/.test(text))
    return "analysis";
  if (/\b(corrij\w*|corrigir|conserte|fix|debug|implement\w*|invent\w*)\b/.test(text))
    return "new_logic";
  // An unresolved operation is a candidate for better references, not proof of a miss.
  if (/\b(copi\w*|copy|extrai\w*|extract|mont\w*|assemble|concatene|join|busque|localize|find|locate|compare|sha256|substitua|replace|renomeie|rename)\b/.test(text))
    return "missing_refs";
  if (/\b(revisar|revise|review|inspecionar|inspecione|inspect|auditar|audit)\b/.test(text)) return "analysis";
  if (/\b(reparar|repare|repair)\b/.test(text)) return "new_logic";
  if (/\b(executar|execute|rodar|rode|run)\b/.test(text) && /\b(testes?|tests?|suite|descoberta|discovery)\b/.test(text)) return "test_run";
  if (/\b(valida\w*|verific\w*|verifique\w*|conferir|confira|checar|check|validate|verify|preflight|smoke)\b/.test(text)) return "validation";
  if (/\b(integr\w*|build|compil\w*|empacot\w*|merge)\b/.test(text)) return "integration";
  if (/\b(leitura|ler|leia|read|listar|liste|consult\w*|status|inventario|diff)\b/.test(text)) return "inspection";
  if (/^[a-z0-9]+(?:-[a-z0-9]+){1,6}$/.test(text.trim())) return "short_label";
  return "other";
}
