// Diagnostic only. Never forward request text, family names or policy messages.
export const DIRECT_REASONS = Object.freeze([
  "script", "analysis", "blocked", "directory", "evidence", "new_logic", "missing_refs", "test_run", "validation", "integration", "inspection", "short_label", "git", "documentation", "tests", "file_metadata", "other"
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
  // Resolve only prior "other" outcomes. A topic is not an execution plan.
  if (/\b(?:git|commits?|branches|branch|rebase|pull request|cherry-pick|worktrees?)\b/.test(text)) return "git";
  if (/\b(?:documenta\w*|docs?|readme|manuais|manual|changelog|janitor)\b/.test(text)) return "documentation";
  if (/\b(?:testes?|tests?|pytest|vitest|jest|unittest|regressao|regression|fixtures?)\b/.test(text)) return "tests";
  if (/\b(?:hash(?:es)?|sha-256|checksum|linhas|lines|bytes|tamanho|file size|wc -l)\b/.test(text)) return "file_metadata";
  return "other";
}

// Frozen bilingual synthetic examples. Never add live requests to this set.
const examples = [
  ["child", "A compilação terminou, mas um processo auxiliar ainda está vivo."],
  ["child", "O build concluiu e deixou um subprocesso rodando."],
  ["child", "Tudo compilou, porém o processo filho não encerrou."],
  ["child", "A etapa de compilação acabou, mas o auxiliar segue ativo."],
  ["child", "O projeto foi compilado e ainda há um processo auxiliar em execução."],
  ["timeout", "A execução do job ultrapassou o prazo definido."],
  ["timeout", "O job demorou mais que o limite permitido."],
  ["timeout", "A tarefa excedeu o tempo máximo de execução."],
  ["timeout", "O prazo do processamento acabou antes de o job concluir."],
  ["timeout", "A execução passou do limite de tempo configurado."],
  ["other", "A compilação terminou e não deixou processo auxiliar ativo."],
  ["other", "O job concluiu dentro do prazo, sem exceder o limite."],
  ["other", "A compilação falhou antes de iniciar o processo auxiliar."],
  ["other", "O job foi cancelado pelo usuário, não por excesso de tempo."],
  ["other", "O processo auxiliar encerrou normalmente após a compilação."],
  ["child", "The build finished, but a helper process is still running."],
  ["child", "Compilation completed successfully while a spawned worker stayed alive."],
  ["child", "The compiler is done, yet its auxiliary process refuses to exit."],
  ["child", "Build output is complete, but a child process remains active."],
  ["child", "The compile step ended; a background helper is still lingering."],
  ["timeout", "The job ran past its allotted time and was stopped."],
  ["timeout", "Execution exceeded the deadline before the job could finish."],
  ["timeout", "The task timed out while waiting for completion."],
  ["timeout", "The job failed to finish within the configured time limit."],
  ["timeout", "The execution window expired before the work was done."],
  ["other", "The build finished, with no lingering helper and no timeout."],
  ["other", "The job stopped early, but it did not time out or leave a child running."],
  ["other", "Compilation failed; no auxiliary process remained alive and no deadline was exceeded."],
  ["other", "The task completed slowly, but it did not time out or leave a worker running."],
  ["other", "The build awaits review; it has no live helper and did not exceed its deadline."],
];
function features(text){
  const words=text.normalize('NFKD').toLowerCase().replace(/[^\x00-\x7f]/g,'').match(/[a-z]{3,}/g)??[];
  const set=new Set(words);
  for(const word of words)for(let i=0;i+2<word.length;i++)set.add(word.slice(i,i+3));
  return set;
}
let corpus;
export function processShadow(text){
  if(typeof text!=='string'||!text||text.length>180||/[\r\n]/.test(text))return;
  if(/\b(sem|não|nao|nenhum|never|no|not|without|didn't|isn't|hasn't)\b/i.test(text))return 'other';
  const x=features(text);
  if(!x.size)return 'other';
  corpus??=examples.map(([label,q])=>[label,features(q)]);
  const scores={child:0,timeout:0,other:0};
  for(const [label,y] of corpus){
    let hit=0;
    for(const t of y)if(x.has(t))hit++;
    scores[label]+=hit**2/(x.size*y.size);
  }
  const [[label,a],[,b]]=Object.entries(scores).sort((x,y)=>y[1]-x[1]);
  return a>=.12&&a>1.6*b?label:'other';
}
