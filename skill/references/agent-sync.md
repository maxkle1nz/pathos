<!-- pathos-guidance -->
## PATHOS e N1ND · uso pelos agentes
Consulte as skills pathos e n1nd do perfil. Em projeto cadastrado, retome com `pathos memory resume` se o hook não carregou o contexto. Antes do brief, confira `pathos memory norte` e `pathos memory decisions --all`. Use o manual skills/pathos/PATHOS.md e confirme comandos em `pathos --help`.
Antes de gerar, montar ou delegar, consulte skills/n1nd/SKILL.md e avalie cada subtarefa reutilizável com `pathos n1nd advise "pedido"`. Exemplo: `Conte as linhas de package.json`. Se houver answer e recibo local, valide e reutilize mesmo com direct. Sem resposta local, siga pelo método normal. Use `pathos n1nd mine` para descobrir verificadores sem executá-los. Repasse a regra aos executores.
Em pathos n1nd stats, completedLocal conta consultas concluídas localmente, catalogReceipts detalha novos recibos do catálogo e apply conta alterações. Compare scope.catalog entre pastas. stats, net e mine aceitam --project apenas na pasta correspondente. Em pathos mission plan use uma leitura por linha com "- ". Após dois sha256sum verificados no mesmo arquivo, tente "hash arquivo.cfg".

pathos n1nd bind-root <projeto> <work|lab|proof> associa a pasta e subpastas somente à biblioteca de receitas. Confira scope.library e recipeEvidence em stats. Após duas leituras integrais verificadas, tente "linhas arquivo.cfg". O destino é relido. Use PATHOS_N1ND_ORIGIN=lab nos ensaios.

Em stats, directReasons agrupa motivos e learnedAnswers conta respostas por atalho aprendido, sem inferir economia. Use advise --brief "Verificar testes offline" para inventário parcial. Confira módulos irmãos e sys.path com Python -I antes de confiar no resultado.

Para scripts descobertos, pathos n1nd advise "Verificar sintaxe Python" compila sem executar e reaproveita provas válidas. Em inventários parciais use o followup indicado (pathos n1nd recipe syntax --query <queryId>) uma vez na mesma pasta. stats.syntaxLinks distingue consulta, executor e resultado. Sintaxe não prova testes nem economia.

Use pathos mission plan "Analisar contexto dados.json" ou pathos n1nd analyze context dados.json antes de delegar com base conhecida. Também aceita manifest, regression, economy e routing. Somente leitura na pasta atual, sem envio ao Jev. Veja docs/n1nd.md para os formatos. stats.syntaxAdoption conta reutilizações entre clientes identificados. Use pathos n1nd stats --all para ver syntaxAdoption nos catálogos de trabalho, inclusive consultas parciais. Reuso por si só não comprova economia. O preflight sinaliza __init__.py e um nível de submódulos .py locais sem importá-los. Também verifica mais um nível de imports entre arquivos .py irmãos. Na pasta comum, “Verificar sintaxe Python em app1 e app2” agrupa as verificações automaticamente. Hooks e --brief resumem o lote com hashes do inventário. Use advise sem --brief para provas completas. Para lote explícito use pathos n1nd recipe syntax --batch app1 app2 para 2 a 8 subpastas diretas. Confira cada prova. Qualquer falha gera saída diferente de zero. stats.syntaxRecipes conta verificações diretas por pasta, incluindo batchItems. Exclui --query.

Na raiz do repositório, pathos mission plan "Contexto Git" compara HEAD ao primeiro pai. Use "Contexto Git desde <SHA completo>" para outra base ancestral. Considere somente commits. Sem a base no agente receptor, forneça contexto completo. Se a prova de sintaxe já veio na consulta, não repita --query.

Use pathos n1nd recipe syntax para compartilhar a verificação de sintaxe dos scripts Python descobertos. --fresh ignora o cache. Não executa testes nem garante isolamento.

Use pathos n1nd advise "Encontrar teste de regressão do executor job" para localizar candidatos Python por palavras do nome. “Erro children_remaining” busca o código literal em assertRaisesRegex e indica arquivo e linha. Para processos persistentes ou prazo excedido, tente “O compilador deixou um processo ativo”. A sugestão usa nomes de métodos de teste. Em stats, processShadow conta previsões experimentais em consultas direct curtas com 30 exemplos sintéticos fixos. Grava só a classe, sem mudar sugestões ou medir economia. Após diagnóstico independente, use pathos n1nd review-process <queryId> <child|timeout|other> na pasta original. child indica subprocesso sobrevivente, timeout indica prazo excedido e other indica nenhum deles. Na dúvida, pule. stats.processReviews conta relatos, sem provar execução ou economia. Confira cobertura e isolamento. Nenhum teste roda.

stats.answerEvidence liga recibos locais às consultas. repeats conta repetições da mesma operação, entradas e resposta após a primeira por catálogo. crossClientGroups conta grupos entre clientes conhecidos distintos. Não prova economia.

Em missões de API Codex paga sem sessão, registre --agent codex:/pasta/ID.usage antes de criar o arquivo. Grave um JSON [modelo, usage, status] por missão com mesmo ID e modelo. mission done conta recibos completed e incomplete no intervalo da execução, sem inferir preço.

Antes de validar uma integração, use `pathos n1nd preflight test` e `pathos n1nd recipe find build`. Com `choice=hybrid`, aproveite o inventário e confira as pendências em `remaining`. `pathos n1nd recipe verify <answerSha256>` compara o inventário atual. Um hash igual não prova aprovação, isolamento ou sucesso dos testes.

O N1ND combina duas leituras locais validadas, por exemplo `Conte linhas em package.json e identifique o executor de testes npm`. Reutilize os dois resultados em `answer.operations`. Se faltar uma resposta, confira cada parte separadamente. Nenhum script é executado.

N1ND em teste. Consulte `pathos n1nd --help`. Reporte falhas com `pathos n1nd report <cliente> <projeto> <operação> "esperado e observado sem dados privados"` e confirme o ID em pathos-next-prompt. A cada atualização de PATHOS ou N1ND, sincronize e confira manuais, skills e orientação global de todos os perfis instalados. Preserve instruções locais e faça backup.
Use `pathos n1nd advise "Conte as linhas e calcule o SHA256 de package.json"` para receber ambas as leituras em `answer.operations`. O par usa uma única leitura. Para .ini, apenas contagem de linhas e SHA-256.
Codex e Claude usam stats.afterDirect para contar a primeira leitura ou SHA256 verificado em até 120 s após pathos n1nd advise manual isolado com direct sem resposta, na mesma sessão e pasta. Sequência não prova economia.
Os hooks de Codex e Claude também aprendem `hash demo.cfg` após dois resultados verificados de `(Get-FileHash demo.cfg).Hash`.
<!-- /pathos-guidance -->
