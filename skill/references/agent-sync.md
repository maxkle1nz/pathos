<!-- pathos-guidance -->
## PATHOS e N1ND · uso pelos agentes

Consulte as skills pathos e n1nd e o manual skills/pathos/PATHOS.md. Em projeto cadastrado, retome com `pathos memory resume` se necessário. Antes de cada brief leia `pathos memory norte` e `pathos memory decisions --all`. Confirme comandos com `pathos --help`.

Em todos os projetos, considere Cerebras e Jev ao escolher modelos para desenvolvimento. Compare qualidade, latência e custo total com as demais opções. Preserve as autorizações de gasto e de envio de dados de cada serviço.

**N1ND em teste.** Antes de gerar, montar ou delegar, consulte skills/n1nd/SKILL.md e avalie cada operação reutilizável. Use pedidos concretos na pasta correta. Repasse a regra aos executores.
- `pathos n1nd advise --brief "Conte as linhas e calcule o SHA256 de package.json"`. Para 2 a 12 arquivos, use `Localize "total" em a.py e b.js` ou `Calcule o SHA256 de a.py e b.js`. Valide e reutilize `answer` com recibo, mesmo em `direct`. Sem resposta, siga pelo método normal. Nunca infira permissão de escrita.
- `pathos n1nd --client codex advise --brief --batch "Verificar testes offline" "Verificar build"`. Identifique o cliente real. Com repetições, use `--batch --light`. Resolva sameAs pelo índice anterior do mesmo lote (base zero), mantendo o queryId atual. Antes da integração, use `pathos n1nd preflight test` e `pathos n1nd recipe find build`. Inventário e sintaxe não executam testes. Confira elegibilidade e pendências.
- `pathos mission plan --light --line "Conte as linhas de package.json" --line "Explique README.md"`. Para 2 a 12 leituras independentes, valide o mesmo plano com `--verify-plan ID`, resolva `@1` pela primeira resposta e delegue só `routing.remaining`. Preserve pedidos dependentes inteiros.
- Em missões de leitura, separe tarefas independentes por ponto e vírgula. Exemplo: “Conte as linhas de a.txt; calcule o SHA256 de b.txt; explique README.md”. O pool em `--leitura` combina as respostas e delega apenas perguntas pendentes elegíveis. Em `advise --brief`, confira resultados e remaining antes de delegar. Preserve dependências e restrições.
- No pool, use `--leitura --report novo.json -- -p --model MODELO "Conte as linhas de README.md"` com Claude ou `exec -m MODELO` com Codex. Em `--leitura`, use `-s read-only` no Codex ou `--permission-mode plan` no Claude. Listas locais de 2 a 12 linhas com `- ` dispensam relatório. Para lotes mistos, indique relatório novo ou missão aberta. Se só restarem perguntas simples independentes, apenas elas vão ao modelo. Leia o relatório combinado e revise as respostas do modelo. Valide o relatório. Feche missão explícita com `mission done`.
- `pathos n1nd advise "Status do JANITOR"` consulta o último recibo. Para conferir o conteúdo use `pathos janitor check`. `janitorUsage` conta respostas.
- `pathos n1nd stats --all` separa uso de economia em `netAccounting`. `null` indica falta de prova. Não some janelas do delegador à coordenação. Marque ensaios com PATHOS_N1ND_ORIGIN=lab.
- Reporte falhas com `pathos n1nd report <cliente> <projeto> <operação> "resumo sanitizado"` e confirme o ID em pathos-next-prompt. A cada atualização de PATHOS ou N1ND, faça backup, sincronize e confira manuais, skills e orientação global de todos os perfis instalados. Preserve instruções locais.
<!-- /pathos-guidance -->
