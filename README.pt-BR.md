[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

**Dê o próximo passo sem reconstruir a conversa.**

Você fecha o computador com uma correção aprovada. De manhã, outro agente assume. Ele precisa saber o que mudou, qual teste passou e o que ainda pode dar errado. Por que você teria de explicar tudo outra vez?

PATHOS é um sistema local de coordenação para quem constrói software com agentes de IA. Ele guarda as decisões do projeto, prepara missões e liga entregas às provas. Você escolhe o rumo e intervém quando uma decisão realmente precisa de você.

[Comece em minutos](#primeiros-passos) · [Conheça o N1ND](docs/n1nd/README.md) · [Manual técnico](skill/PATHOS.md) · [MIT](LICENSE) · [Plano de produto](docs/n1nd/PLANO.md)

```text
Seu pedido
    │
    ▼
 PATHOS ── recupera objetivo, decisões e pendências
    │
    ├── N1ND resolve as leituras que consegue verificar
    │
    ├── O agente investiga o que ficou em aberto
    │
    └── Você confere a entrega e a prova
                    │
                    ▼
          A próxima sessão retoma daqui
```

## Uma equipe, três responsabilidades

| Quando você quer… | Use | O que recebe |
|---|---|---|
| Passar uma entrega a outro agente | PATHOS | Estado, evidência e primeira ação |
| Evitar repetir uma leitura ou reescrever um trecho | [N1ND](docs/n1nd/README.md) | Resultado local ou prévia com referências |
| Manter uma informação em vários manuais | [JANITOR](docs/janitor.md) | Atualizações delimitadas em projetos autorizados |

**Nosso norte** é reduzir a atenção que a coordenação exige sem perder o controle da entrega. Por isso uma pendência visível vale mais que uma conclusão sem prova.

## Como isso muda uma entrega

No [exemplo Lighthouse](docs/examples/lighthouse-checkpoint.json), um agente testa a recuperação após uma interrupção. O próximo recebe três informações.

> **Passou** · Na versão `demo-1`, o último checkpoint sobreviveu à interrupção durante a gravação.
>
> **Falta verificar** · A reinicialização pelo atalho da área de trabalho.
>
> **Primeira ação** · Ler o [relatório do teste](docs/examples/checkpoint-proof.txt) e conferir o atalho. Se a prova sumiu, repetir o teste de recuperação.

O mesmo registro local pode ser consultado em outra sessão. [Veja o guia de operação](docs/guide.pt-BR.md).

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama · Lighthouse · demo"></p>

*Panorama com dados de demonstração. O painel e o terminal consultam o mesmo catálogo local.*

## Primeiros passos

Você precisa de **Node.js 24** e **Git**. Extraia o ZIP do código ou clone [o repositório](https://github.com/maxkle1nz/pathos). Abra um terminal novo na pasta raiz. A demonstração usa um catálogo próprio e dispensa conta, instalação de pacotes e chamadas a modelos.

**Bash / zsh**

```sh
export PATHOS_MEMORY_HOME="$PWD/.pathos/lighthouse-demo"
cd docs/examples
```

**PowerShell**

```powershell
$env:PATHOS_MEMORY_HOME = Join-Path $PWD '.pathos/lighthouse-demo'
Set-Location docs/examples
```

A partir daqui, os comandos são iguais nos dois terminais. Cadastre o projeto de exemplo, carregue os registros e peça a retomada de uma etapa específica.

```sh
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

Leia `proof.result` junto com `next`. O resultado vale para um teste, uma versão e um ambiente. A reinicialização continua pendente. Na primeira leitura, `proofCoverage.status` deve indicar `no-baseline`. Abra o relatório acima e fixe como referência a prova local que acabou de conferir.

```sh
node ../../bin/pathos.mjs memory drift --pin
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

A segunda leitura deve indicar `verified`. Altere uma palavra no relatório de demonstração e repita o último comando para ver `changed`. Um hash igual confirma que o arquivo permaneceu intacto. Só um teste confirma o comportamento do aplicativo. Feche o terminal para sair do catálogo de demonstração.

## Instalação

Abra outro terminal na raiz do código. O primeiro comando mostra os destinos. O segundo copia a skill e o CLI para o perfil do Codex e cria os lançadores em `~/.local/bin`. Para instalar no Claude Code, troque `codex` por `claude`.

```sh
node bin/install.mjs codex
node bin/install.mjs codex --apply
```

Por padrão, o instalador preserva o PATH e os hooks. Se a pasta dos lançadores estiver fora do PATH, ele mostra o comando direto. Para adicionar um segundo cliente, mantenha o primeiro lançador e, se quiser retomada automática, habilite os hooks.

```sh
node bin/install.mjs claude --no-shim --hooks
node bin/install.mjs claude --no-shim --hooks --apply
```

Confira a solicitação de confiança do cliente e verifique se a próxima sessão recebeu o projeto certo. `--json` lista as alterações por arquivo. `--upgrade` guarda uma cópia dos arquivos substituídos. Consulte [destinos, atualização e recuperação](docs/install.md) para perfis personalizados, Antigravity e reversão.

No repositório de trabalho, rode `pathos memory init meu-projeto` uma vez. Registre uma decisão com `pathos memory decide "Usar SQLite no catálogo" --id catalog-store`. Abra outro terminal na mesma pasta e rode `pathos memory resume`. Use um identificador estável por projeto.

## PATHOS Specialist

O Specialist faz parte da instalação padrão. Comece com pathos specialist status na raiz cadastrada. Com --hooks, o início da sessão no Codex e Claude sugere a prévia da missão quando há uma única área ativa aplicável com prova válida. Confira a missão antes de retomar. Uma sugestão nunca envia dados, chama um modelo ou autoriza escrita.

Na raiz cadastrada com norte, mantenha a identidade de uma área e confira a próxima ação em uma sessão nova. Use um texto local não sensível como prova. A prévia exige leitura da versão atual e não chama modelos.

Em leituras com gabarito independente, o delegador pode fixar os hashes antes da execução com pathos specialist expect e revalidar a resposta com pathos specialist verify-read. Só a leitura é conferida. A missão continua sob revisão.

Na raiz cadastrada, use pathos specialist assign docs --mission m1 --proof package.json para criar uma nova área ativa com a primeira prova. A prova deve ser texto UTF-8 não vazio de até 8192 bytes. A área fica restrita à missão por padrão. Use --scope project para mantê-la em outras missões. A operação é local e não autoriza chamadas ou escrita no projeto.

~~~sh
pathos specialist create bots
pathos specialist activate bots --if-version 1
pathos specialist checkpoint bots --if-version 2 --mission m1 --next review --accept tests --proof README.md
pathos specialist plan bots --mission m1 --dry-run
pathos mission plan review --area bots --mission m1 --dry-run
pathos specialist status bots --json
~~~

Passe --scope mission --mission m1 ao criar para limitar a uma missão. Confira a versão antes de editar e informe --parent com a última revisão para substituir um checkpoint. Se mudar a prova, a função ou o norte, revise a fonte. A rota permanece bloqueada sem confirmação de alvo e orçamento. A identidade não autoriza escrita.

O registro local do Specialist separa saldo reservado de custo medido. Configure limites de chamadas e tokens com pathos specialist budget para projeto, conta e missão. Use pathos specialist reserve para registrar uma intenção, pathos specialist ledger --mission m1 para consultar e pathos specialist cancel para devolver uma reserva antes do envio. A reserva não chama o modelo. Consulte pathos specialist --help.

Com uma reserva Claude de assinatura, pathos specialist read exige --share-proof para enviar uma prova textual autorizada, norte, papel, decisão e pergunta. Use --resume-from NODE em outra reserva da mesma missão para reutilizar a sessão sem reenviar a fonte. A leitura não oferece ferramentas ao modelo. O resultado exige revisão.

Em uma equipe local confiável, pathos specialist bind associa uma área ou delegator à missão. Proteja a credencial retornada como segredo e forneça pela entrada padrão. Use send, inbox e ack para conversar e team para arbitrar impasses. As reservas de arquivos com claim são consultivas. Não autorizam escrita. Consulte pathos specialist --help.

O comando pathos specialist propose usa um worker Claude sem ferramentas para sugerir uma troca literal. O delegador confere o resultado virtual pelo SHA256 esperado, com draft, accept-draft e undo-draft. O arquivo original permanece intacto. Use finish-local para encerrar um coordenador sem chamada ao modelo depois dos filhos.

Com pathos specialist read e --prefer-local, um worker pode resolver localmente leituras exatas da prova pelo N1ND. Sem --share-proof, uma pergunta sem resposta local deixa a reserva intacta. Confira local, verification, receipt e o ledger. Uma resposta local mede zero tokens de modelo nessa operação.

O delegador pode usar stage-draft para materializar a base e a versão aceita em uma pasta privada do catálogo. show-draft verifica a versão ativa. undo-draft volta à base sem apagar a candidata. Nenhuma dessas ações escreve no projeto.

Veja a missão com pathos specialist dashboard --mission m1 --json ou gere o HTML na saída padrão com pathos specialist dashboard --mission m1. O instantâneo mostra provas, consumo medido, reservas, limites e leituras locais. Registros antigos podem não ter origem identificada. Cada leitura consulta o catálogo local sem chamar um modelo.

Para fechar a pendência use pathos specialist close bots --mission m1 --parent REV --if-version 2. Confira pending no status JSON. Limite de 600 caracteres nos metadados combinados. A missão identifica trabalho local e não implica registro no pool.

## Reaproveite trabalho com o N1ND

**Última revisão do JANITOR.** Na raiz habilitada, use `pathos n1nd advise "Status do JANITOR"` ou inclua o pedido no L1GHT. O recibo resume a última execução registrada sem reler os documentos. Para conferir o conteúdo atual, use `pathos janitor check`. Em uma mesma revisão, o N1ND reaproveita decisões locais sobre pares de frases idênticos entre documentos elegíveis. `stats.janitorUsage` conta respostas por cliente e canal. No L1GHT, cada referência entregue conta uma vez. Reverificar o plano não soma uso. O pool atualiza o bloco gerenciado nas instruções dos executores e preserva as regras locais. O agregado de trabalho exclui laboratório e provas. Uma consulta não comprova economia.

O modo `advise --brief --batch` resolve leituras duplas e identifica o executor npm declarado sem rodar testes. `stats.batchEvidence` conta itens direct e repetições entre lotes na mesma pasta por HMAC local, sem guardar o texto nem atribuir uma leitura posterior a um item.

Em `stats --all`, `directReasons` agrupa motivos por cliente e canal, separando lotes. Os temas são indícios. Só as novas consultas recebem as novas categorias.

**Missões de leitura.** No pool use `--leitura --report novo.json -- -p --model MODELO "Conte as linhas de README.md"` com Claude ou `exec -m MODELO` com Codex. Use a pasta do projeto e um modelo válido. O N1ND pode resolver pedidos exatos localmente. Confira o recibo e o resultado. Missão explícita fica aberta até `mission done`. Em `n1nd stats --all`, `netAccounting` separa pares com coordenação de chamadas sem comparação. `null` indica falta de prova.

**Lotes no pool.** Em `--leitura`, passe um único pedido com 2 a 12 linhas independentes iniciadas por `- `. Use `exec -m MODELO -s read-only` no Codex ou `-p PEDIDO --model MODELO --permission-mode plan` no Claude. Pedidos locais também funcionam sem relatório. Para separar um lote misto, indique um relatório novo ou uma missão aberta. Se todas forem locais, o relatório L1GHT contém uma resposta por referência. Se restarem apenas perguntas simples independentes, como `Explique guia.md`, só elas seguem para o modelo. Leia o relatório final em ordem. O pool confere fontes locais, formato e IDs. Revise o conteúdo das respostas do modelo. Outros pedidos seguem inteiros. `netAccounting.pool.routing` distingue missões locais, mistas e sem classificação. `coordinators` separa a sessão atual das demais e `byOrigin` identifica registros antigos sem marca. Não trate uma tentativa como uma missão nem uma sessão diferente como adoção espontânea. Se faltar o evento de encerramento, `pathos n1nd net --all --intervals` cruza as missões pendentes com amostras nativas consecutivas, sem alterar o histórico. `streamTokens` mede os executores. `observedTokens` inclui a atividade do coordenador no intervalo, que pode abranger outras tarefas. Nunca some esses intervalos à economia. `netAccounting.pool.delegationWindows` mostra consumo observado entre dois marcos manuais distintos de `usage sample --session` do mesmo projeto. Não some essa janela à economia.

**Missões em prosa.** Em `--leitura`, experimente “Conte as linhas de a.txt; calcule o SHA256 de b.txt; explique README.md”. O N1ND resolve as duas leituras locais, envia só a pergunta sobre o README ao modelo e confere as fontes antes de reunir as respostas. Sem relatório ou missão explícita, leia o resultado combinado na saída. Use de 2 a 12 leituras independentes reconhecidas, separadas por pontuação, conjunções simples ou numeração. Se houver dependências, escrita ou instruções desconhecidas, mantenha o pedido inteiro. O hook prepara as leituras antes da resposta. `advise --brief` lista o que falta em `remaining`. Esses dois caminhos não despacham modelos por conta própria.

**Revisão de integração.** Em uma missão de leitura como “Conte as linhas de api.js; avalie os riscos de integração entre api.js e app.js”, o pool resolve a contagem localmente e envia apenas a avaliação ao modelo. Perguntas pendentes idênticas no mesmo lote misto são enviadas uma vez. O campo `reusedFrom` aponta para a posição original. Confira a análise do modelo. Pedidos dependentes ou fora dos formatos reconhecidos seguem inteiros.

**Leituras antes da escrita.** No pool, com Codex `-s workspace-write` ou Claude `--permission-mode acceptEdits`, use “Conte as linhas de api.js; calcule o SHA256 de app.js; crie dados.txt com os resultados”. O N1ND anexa ao pedido original até seis contagens de linhas, bytes ou hashes validados antes da edição. Separe as etapas com ponto e vírgula ou novas linhas. A rota `write-preflight` registra o preparo, sem garantir que o agente usou os valores. Confira novamente entradas alteradas. A escrita e os testes continuam com o agente.

**Briefing e relatório.** Use “Leia e execute .agent/brief.md” em uma missão de escrita do pool. Um arquivo local UTF-8 .md ou .txt de até 64 KiB com lista de tarefas e título opcional “# Briefing” permite antecipar as mesmas leituras (`brief-preflight`). O agente ainda lê o pedido original. Com vigia e relatório novo .md ou .txt, a resposta final em três linhas (Entrega, Evidência, Pendências) pode virar o relatório diretamente. Confira a prova da entrega. Se o formato faltar, o pool mantém a tentativa de recuperação.

**Consolidação de entregas.** O briefing também aceita frases simples como “Conte as linhas de api.js. Calcule o SHA256 de app.js, crie dados.txt com os resultados.” O relatório aceita marcadores e negrito. Em `--leitura`, peça `Consolide as entregas: a.md, b.md`. O pool reúne localmente de 2 a 12 relatórios distintos de três linhas (.md ou .txt, até 32 KiB cada), com nome e SHA256 de cada fonte. A rota `consolidated` preserva divergências e pendências para revisão. Um relatório incompleto interrompe a consolidação local. Confira as provas antes de aceitar. Essa instrução também pode ser a única tarefa de um briefing de leitura.

**Relatórios por missão.** No mesmo diretório e catálogo, use novos relatórios `--report sprint.1of2.md` e `--report sprint.2of2.md` em duas missões de escrita com vigia. Em `--leitura`, peça “Consolide a missão sprint”. Use um nome único por lote de 2 a 12. O pool verifica os recibos e hashes e recusa grupos ambíguos, incompletos ou alterados. Sem métricas, indique os arquivos. Em `netAccounting.pool.teamTurns`, o consumo do turno entre dois eventos Stop compatíveis inclui o delegador e as execuções medidas, inclusive tentativas falhas. Pode incluir outras atividades do turno. Não some esse valor a outras janelas ou ao total do pool.

**Sintaxe incremental.** Em pathos n1nd recipe syntax, o N1ND reaproveita a sintaxe Python por arquivo quando coincidem a raiz, a origem, o verificador, a identidade do compilador, o conteúdo e as dependências detectadas. Consulte filesReused e filesCompiled no recibo e syntaxFiles em stats. Use --fresh para recompilar tudo. A checagem não executa testes nem valida comportamento.

**Passagem entre agentes.** Na raiz mapeada, use pathos map overlook --project SLUG --json. Compare a última rodada indicada por ## bancada N, rodada N ou round N em docs/DELTA-OVERLOOK.md ou build/qa-dev1/DELTA-OVERLOOK-SLUG-v1.md com ENTREGA-VN.md da mesma pasta. O comando retorna 1 se exigir revisão. Com mapa autorizado, janitor status e check mostram overlook. A coincidência de números não valida conteúdo, playtest nem consolidação. O manual mestre permanece separado.

**Sintaxe avulsa.** Se recipe syntax --batch indicar no-python-recipe ou inventory-incomplete, use pathos n1nd recipe syntax --files script.py para 1 a 32 arquivos locais. Compila sem executar testes nem verificar dependências. Consulte netAccounting.pool.measurement em n1nd stats --all. Sem pares válidos, a economia permanece desconhecida. Não some janelas manuais. Em n1nd stats --all, netAccounting.pool.externalIntervals separa a atividade do delegador observada entre leituras nativas de outro projeto, com um único destino de trabalho por janela. Consulte n1nd net --all --intervals por destino. Pode incluir outras tarefas. Não some ao custo nem à economia. Restaurar uma cópia de segurança exige revisão. Na pasta da missão, consulte pathos n1nd net --mission ID para novas execuções vinculadas. Confira tokens do executor por tentativa e motivo de retomada. Uma tentativa sem contador fica com valor desconhecido. Só uma execução automática única com sessão confirmada e contagem nativa completa pode substituir o fluxo incompleto. Em stats --all, netAccounting.pool.attemptReasons separa tentativas iniciais, locais, relatório, silêncio e troca de conta. Não some ao total do pool. O custo exclusivo de coordenação e a economia permanecem desconhecidos. Com vigia e escrita explícita no pool por assinatura, use --report resultado.json para um relatório novo na pasta da missão. Nos formatos aceitos, o pool informa o destino ao agente na primeira chamada (report-at-start). Se faltar o arquivo, mantém a retomada. Para esse JSON exige objeto ou lista não vazios de até 1 MiB. Confira conteúdo e formato exigidos pela missão. JSON inválido fica preservado para revisão. Quando os quatro contadores do modelo confirmam o acumulado do Claude, a missão conta só o acréscimo de custo na retomada. O pool do Claude preserva --effort medium e --effort=medium ao inserir a guarda ou retomar uma sessão. Com --resume UUID explícito no Claude, o pool pode recuperar tokens de compactação omitidos usando o último cost-state local, o evento de compactação e contadores e custos acumulados coerentes. Sem prova suficiente a diferença fica desconhecida. Retome cada sessão em série. Para entregas determinísticas use escrita por assinatura com vigia e métricas, Leia e execute brief.md e --report result.json. Termine o brief com `Aceite local: soma dados.json n -> resumo.txt` para `{"n":[1,2]}`. Grave apenas 3 e em result.json `{"valor":3,"arquivo":"resumo.txt","pendencias":"nenhuma"}`. Também aceita min, max, amplitude e contagem sobre uma lista não vazia de inteiros seguros, bytes e sha256 sem campo sobre texto UTF-8. Use saídas novas, nomes simples na raiz e arquivos até 64 KiB. Em n1nd net --mission ID dispense outro modelo apenas para o artefato exato com artifactAcceptance.status accepted na entrega. Revise ausência de prova, divergências, edições posteriores e demais critérios separadamente. O aceite do dono permanece independente. netAccounting.pool.artifactAcceptance conta recibos de trabalho. Antes de delegar, acceptance-plan identifica a verificação pela última linha do brief. Use somente JSON de origem confiável já disponível. O aceite confere arquivos e resumos na entrega. A origem do recibo, a compilação e a execução dos testes ficam sob responsabilidade do produtor da prova. Use uma das frases `Confira a build em dados.json e grave os bytes em resumo.txt.`, `Confira o manifesto em dados.json e grave a quantidade de arquivos em resumo.txt.`, `Confira os testes em dados.json e grave o total aprovado em resumo.txt.` ou `Confira a regressão em dados.json e grave a diferença em resumo.txt.`. O manifesto associa 1 a 12 nomes de arquivos a SHA256 em minúsculas, com 1 byte a 4 MiB por arquivo. Os demais recibos planos exigem revision (7 a 64 dígitos hexadecimais minúsculos) e env. Build inclui exitCode 0, file e sha256. Testes incluem exitCode 0, expected igual a passed acima de zero, failed, skipped, cancelled e todo zerados. Regressão inclui baselineRevision, baselineEnv igual a env, metric, unit, direction (lower/higher), before, after e tolerance em unidades absolutas. Informe after menos before. Use entradas numéricas inteiras não negativas. Revise provas alteradas ou sem suporte. No PowerShell via pathos.cmd, escape aspas internas e confira read.matches. Ex. pathos n1nd advise 'Localize \"total\" em calc.py'.

**Revisões.** No pool com --leitura, peça “Confira o formato dos relatórios: a.json, b.json” para obter SHA256 e validJson de 1 a 12 arquivos locais de até 64 KiB cada, sem IA. A sintaxe não comprova o parecer. Para revisão por modelo, use “Leia e execute brief.md” com --report nome-review.json. Se o briefing de revisão citar caminhos relativos de código verificáveis, o pool pode fornecer a pasta base ao revisor sem alterar suas permissões. A extensão não converte a resposta em JSON. netAccounting.pool.reviewHints conta orientações de caminho, sem atribuir economia. Nas revisões elegíveis com métricas, o N1ND compara até 12 fontes locais explícitas de até 1 MiB cada, inclusive src/{a.py,b.py}. Registra hashes quando o pool entrega o relatório e as fontes e o briefing coincidem no início e no fim. Priorize os arquivos alterados e confira o escopo completo. Conteúdo idêntico não valida um parecer. Consulte netAccounting.pool.reviewDelta para entregas e referências novas, iguais e alteradas.

**Equipes.** Em escritas do pool com sessão do delegador identificada, vigia e métricas, sem missão ou relatório explícito, use Leia e execute .agent/sprint.1of2.md e Leia e execute .agent/sprint.2of2.md ou comece cada pedido com Equipe: sprint 1/2 ou Equipe: sprint 2/2 e a tarefa na linha seguinte. Mesmo delegador, pasta e catálogo, nome novo por lote de 2 a 12. O pool cria sprint-team.1of2.md, sprint-team.2of2.md e sprint-team.summary.md. Para retomar a primeira posição após conferir edições parciais, repita o pedido com --report sprint-team.auto2.retry1.md. Escritas simultâneas sem identificação de equipe só recebem uma sugestão. Consulte netAccounting.pool.teamDiscovery para separar sugestões e reservas detectadas.

**Fechamento automático.** Passe o mesmo `--report sprint.auto2.md` a dois executores de escrita no pool, no mesmo diretório e catálogo, com vigia e métricas ativos. O pool reserva um número por execução. A última entrega válida cria `sprint.summary.md` com os relatórios e hashes, sem outra chamada. Use um nome novo por lote de 2 a 12. O número indica a ordem de reserva. Se um agente falhar, as reservas ficam preservadas. Confira edições parciais. Se a posição 1 falhou, repita só o pedido original dela com --report sprint.auto2.retry1.md. Exige relatório ausente e recibos anteriores intactos. Lotes antigos sem hash do pedido exigem revisão manual. Consulte `netAccounting.pool.autoBatches` para reservas e resumos publicados.

Em `advise --brief` ou no pool, use `Localize "total" em a.py e b.js` para receber linhas por arquivo, a partir de 1. A busca é literal e diferencia maiúsculas. Uma lista vazia indica ausência no arquivo lido. Para 2 a 12 caminhos relativos, também funcionam `Calcule o SHA256 de a.py e b.js` e `Conte as linhas de a.py e b.js`. Em `stats --all`, `localByOperation` conta recibos do catálogo, sem estimar economia.

Em `advise --brief --batch`, leituras consecutivas de arquivos em comum também compartilham os dados. “Conte os bytes de a.js e b.py” mede cada arquivo UTF-8, incluindo BOM e quebras de linha. “Conte linhas e bytes de a.js” reutiliza uma leitura. Cada consulta mantém seu índice e seu recibo ou erro. Um pedido fora desse grupo encerra o reuso. Leitores persistentes e índices separam work, lab e proof. sharedReads inclui só work desde essa separação. legacySharedReadsExcluded indica que a base anterior ficou preservada fora da soma. Use `advise --brief --batch --light` se houver repetição. Dentro de answer, sameAs aponta para o índice da primeira resposta idêntica neste lote, começando em zero. Reutilize essa resposta com o queryId atual. Consultas consecutivas como “Verificar testes offline” e “Verificar build” compartilham um inventário, sem executar scripts. Se o script exato existir no package.json da raiz, commands indica npm test ou npm run build. Confira o script, os hooks e o isolamento antes de executar. Sem o script padrão, relatedScripts mostra até quatro nomes relacionados. “Como rodar test:cli?” consulta esse nome exato. Um teste parcial não comprova a suíte completa. O pool em leitura e o plano L1GHT também respondem a perguntas exatas sobre comandos npm da raiz. O recibo npm-command/v1 identifica o manifesto. Revalide o plano após mudanças. Dentro de uma lista L1GHT, leituras de catálogo podem compartilhar até 12 arquivos e 4 MiB por passagem. A identidade dos arquivos é conferida no reuso e no fechamento. Se houver recusa por possível segredo, revise a fonte localmente. O pool interrompe a lista reconhecida antes de chamar o modelo.

O Claude pode manter `--autocompact 150000` e `--max-turns` de 1 a 1000. Para restringir ferramentas, use `--tools Read,Glob,Grep --permission-mode plan` antes do pedido. Read é obrigatório nessa lista. Glob e Grep são opcionais. Em `routing.childArgs`, o pool conta a categoria da primeira opção incompatível sem gravar valores. Registros antigos sem categoria ficam em `unclassified`. `routing.noMatch` agrupa pedidos individuais sem resposta local por tema, sem guardar o pedido nessa métrica. Um tema indica o que investigar, sem provar que seria possível evitar a chamada. Em `netAccounting.pool.results.byOutcome`, compare falhas por cliente e origem. withoutAttempt conta execuções com zero tentativas registradas, retries conta tentativas além da primeira em cada execução. exit-ok indica saída normal. Tokens já constam nos totais.

**L1GHT para leituras independentes.** Use `pathos mission plan --light --line "Conte as linhas de package.json" --line "Explique README.md"` com 2 a 12 pedidos. Cada resposta aparece uma vez. Resolva `@1` pelo primeiro `answer` com essa referência no mesmo plano. Na mesma pasta, repita o comando com `--verify-plan <id>` para conferir as provas locais. Delegue só os itens autorizados de `routing.remaining` e reúna por `item`. Se a verificação falhar, descarte o resultado. Use `pathos mission plan --json` para opções de conta e recibos detalhados. Preserve pedidos dependentes inteiros. Nenhum agente é despachado.

[Como funciona o N1ND](docs/n1nd/README.md) · [Guia rápido](docs/n1nd/GUIA.md)

Vai delegar uma revisão? Confira a prévia local com `pathos n1nd brief mission.brief.json` e passe `@brief:mission.brief.json` como pedido no pool. O N1ND verifica os hashes dos arquivos e inclui as linhas sobrepostas uma única vez. Para Python, liste os arquivos candidatos e coloque os nomes das funções entre crases no objetivo. O N1ND encontra as linhas. Para um briefing `python-inventory/v1`, o pool devolve o inventário de funções localmente sem chamar o modelo. [Formato do briefing](docs/n1nd.md#brief-by-reference)

Use `pathos n1nd capabilities` para listar as operações locais em JSON. O pool pode calcular SHA-256, comparar dois arquivos, contar linhas, listar chaves JSON e localizar texto literal sem chamar um modelo. [Operações em arquivos](docs/n1nd.md#local-file-operations)

Em pathos n1nd stats, completedLocal conta consultas concluídas localmente, catalogReceipts detalha novos recibos do catálogo e apply conta alterações. Compare scope.catalog entre pastas. stats, net e mine aceitam --project apenas na pasta correspondente. Em pathos mission plan use uma leitura por linha com "- ". Após dois sha256sum verificados no mesmo arquivo, tente "hash arquivo.cfg".

pathos n1nd bind-root <projeto> <work|lab|proof> associa a pasta e subpastas somente à biblioteca de receitas. Confira scope.library e recipeEvidence em stats. Após duas leituras integrais verificadas, tente "linhas arquivo.cfg". O destino é relido. Use PATHOS_N1ND_ORIGIN=lab nos ensaios.

Em stats, directReasons agrupa motivos e learnedAnswers conta respostas por atalho aprendido, sem inferir economia. Use advise --brief "Verificar testes offline" para inventário parcial. Confira módulos irmãos e sys.path com Python -I antes de confiar no resultado.

Para scripts descobertos, pathos n1nd advise "Verificar sintaxe Python" compila sem executar e reaproveita provas válidas. Em inventários parciais use o followup indicado (pathos n1nd recipe syntax --query <queryId>) uma vez na mesma pasta. stats.syntaxLinks distingue consulta, executor e resultado. Sintaxe não prova testes nem economia.

Use pathos mission plan "Analisar contexto dados.json" ou pathos n1nd analyze context dados.json antes de delegar com base conhecida. Também aceita manifest, regression, economy e routing. Somente leitura na pasta atual, sem envio ao Jev. Veja docs/n1nd.md para os formatos. stats.syntaxAdoption conta reutilizações entre clientes identificados. Use pathos n1nd stats --all para ver syntaxAdoption nos catálogos de trabalho, inclusive consultas parciais. Reuso por si só não comprova economia. O preflight sinaliza __init__.py e um nível de submódulos .py locais sem importá-los. Também verifica mais um nível de imports entre arquivos .py irmãos. Na pasta comum, “Verificar sintaxe Python em app1 e app2” agrupa as verificações automaticamente. Hooks e --brief resumem o lote com hashes do inventário. Use advise sem --brief para provas completas. Para lote explícito use pathos n1nd recipe syntax --batch app1 app2 para 2 a 8 subpastas diretas. Confira cada prova. Qualquer falha gera saída diferente de zero. stats.syntaxRecipes conta verificações diretas por pasta, incluindo batchItems. Exclui --query.

Na raiz do repositório, pathos mission plan "Contexto Git" compara HEAD ao primeiro pai. Use "Contexto Git desde <SHA completo>" para outra base ancestral. Considere somente commits. Sem a base no agente receptor, forneça contexto completo. Se a prova de sintaxe já veio na consulta, não repita --query.

Use pathos n1nd recipe syntax para compartilhar a verificação de sintaxe dos scripts Python descobertos. --fresh ignora o cache. Não executa testes nem garante isolamento.

Use pathos n1nd advise "Encontrar teste de regressão do executor job" para localizar candidatos Python por palavras do nome. “Erro children_remaining” busca o código literal em assertRaisesRegex e indica arquivo e linha. Para processos persistentes ou prazo excedido, tente “O compilador deixou um processo ativo”. A sugestão usa nomes de métodos de teste. Em stats, processShadow conta previsões experimentais em consultas direct curtas com 30 exemplos sintéticos fixos. Grava só a classe, sem mudar sugestões ou medir economia. Após diagnóstico independente, use pathos n1nd review-process <queryId> <child|timeout|other> na pasta original. child indica subprocesso sobrevivente, timeout indica prazo excedido e other indica nenhum deles. Na dúvida, pule. stats.processReviews conta relatos, sem provar execução ou economia. Confira cobertura e isolamento. Nenhum teste roda.

stats.answerEvidence liga recibos locais às consultas. repeats conta repetições da mesma operação, entradas e resposta após a primeira por catálogo. crossClientGroups conta grupos entre clientes conhecidos distintos. Não prova economia.

Em stats e stats --all, requestEvidence conta pedidos direct manuais ou brief isolados na mesma pasta a partir desta atualização. linked conta consultas, repeats conta repetições após a primeira e crossClientGroups conta grupos com clientes conhecidos distintos. O catálogo local guarda uma chave e impressões HMAC, sem texto. Exclui hooks e lotes. Repetição não autoriza reutilização. Para sintaxe Python, só use --query se houver followup explícito.

Em stats e stats --all, sequenceEvidence vincula consultas isoladas de requestEvidence à primeira leitura integral ou SHA-256 verificado pelo hook em até 120 segundos. repeats exige o mesmo pedido, operação, caminho e conteúdo. crossClientGroups conta grupos entre clientes conhecidos. conflicts conta pedidos associados a mais de uma operação ou fonte. A sequência não comprova solução nem economia.

Em missões de API Codex paga sem sessão, registre --agent codex:/pasta/ID.usage antes de criar o arquivo. Grave um JSON [modelo, usage, status] por missão com mesmo ID e modelo. mission done conta recibos completed e incomplete no intervalo da execução, sem inferir preço.

Antes de validar uma integração, use `pathos n1nd preflight test` e `pathos n1nd recipe find build`. Com `choice=hybrid`, aproveite o inventário e confira as pendências em `remaining`. `pathos n1nd recipe verify <answerSha256>` compara o inventário atual. Um hash igual não prova aprovação, isolamento ou sucesso dos testes.

O N1ND combina duas leituras locais validadas, por exemplo `Conte linhas em package.json e identifique o executor de testes npm`. Reutilize os dois resultados em `answer.operations`. Se faltar uma resposta, confira cada parte separadamente. Nenhum script é executado.

Use `pathos n1nd mine` para listar verificações npm e Makefile sem executá-las. Tente `Identifique o executor de testes npm` ou `Conte as linhas de package.json` no `n1nd advise` ou em pedido único ao pool com `--leitura`. A resposta identifica apenas o executor declarado. [Evidências, limites e custo](docs/n1nd.md#local-evidence).

O instalador mostra e atualiza as skills PATHOS e N1ND e uma seção delimitada nas instruções globais do perfil escolhido. Arquivos alterados recebem backup.


Use `advise --brief --batch` para consultas independentes em um processo. `net` identifica os lotes em `adviceBatches`. `complete` confirma apenas o registro de todos os itens.

`pathos n1nd stats` mostra em `literalPlans` planos distintos sugeridos e montados por `assemble` ou `plan` + `apply` com recibo visto pela primeira vez na mesma pasta em até 30 minutos. A correlação usa hashes, contadores e horários. Não prova causalidade, acerto ou economia. `clients` conta consultas, sugestões e primeiros recibos desde a ativação. `literalLinks` associa a última sugestão à primeira aplicação correspondente por plano. Os rótulos vêm do hook ou ambiente, sem autenticação. Defina `PATHOS_N1ND_CLIENT` como `codex`, `claude` ou `hermes` para identificar o processo explicitamente. Sinais ausentes ou conflitantes viram `unknown`.

Para comparar arquivos locais sem script pronto, use `pathos n1nd compare a.bin b.bin` diretamente após a orientação do hook, sem repetir a consulta. Aceita 2 a 32 caminhos relativos, sem links. Confira `equal` (diferença também retorna sucesso) e `sha256` na ordem informada. Preserve scripts já validados. `stats --all` separa `comparisons` dos recibos de montagem.

Com os hooks locais n1nd-post.mjs configurados em UserPromptSubmit e PostToolUse (Codex e Claude), “Depois de ler o arquivo, copie a função soma para novo.py” permite uma proposta após Read ou leitura simples com cat/Get-Content. Com a fonte explícita, “Copie a função soma de src.py para novo.py” já pode devolver a prévia na entrada, sem incluir o corpo no contexto. Confirme a fonte e o destino. O hook não aplica a mudança. Guarda só tipo, símbolo e destino por sessão em ~/.pathos/n1nd-post, válidos por 15 minutos, removidos no próximo pedido ou ao propor. Hermes consulta na entrada.

Antes do modelo, pedidos exatos como `localize "volume" em base.cfg` e `compare SHA256 a.txt e b.txt` retornam linhas ou hashes locais, sem texto do arquivo. O pool pode resolver localização explícita sem chamar modelo. Confira `net` em operations e results, sem somar leituras à mesma execução. Em terminais sem identificação, use `pathos n1nd --client codex advise` (ou claude, hermes). Desative com PATHOS_N1ND_AUTO=0.

Em pedidos compostos, o hook e `advise` antecipam até três buscas literais ou verificações SHA-256 explícitas no início. Param na primeira etapa desconhecida ou de edição. `partial` indica que ainda cabe ao agente concluir a tarefa e repetir verificações após alterações. Em `net`, confira `mixedPrompt` e `mixedManual`.

Durante a execução no Codex e Claude, `investigue a função soma` dispara busca literal em até três arquivos distintos abertos pelo agente. `compare SHA256 dos dois arquivos que você ler` usa os dois primeiros arquivos elegíveis distintos. Só leitura. Hermes usa o pedido atual e pode chamar `inspect` explicitamente. Em `net`, consulte `consultations` e `recentQueries` por ID. Preserve a chave da proposta para atribuir `apply`. `completed` confirma a operação local. Economia exige pares validados com coordenação.

Para buscas repetidas, use `pathos n1nd --client codex read-stream` (substitua codex por claude ou hermes conforme o executor). Envie uma linha JSON por consulta, como `{"file":"module.js","query":"render"}`. Confira matches, truncated e hash. Clientes da mesma pasta real e catálogo compartilham o leitor em 127.0.0.1 por até 90 s de inatividade. `read` e a busca literal de `advise` aproveitam o leitor ativo. `PATHOS_N1ND_SHARED=0` isola o lote. Em `net`, results vincula tentativas à saída e ao recibo disponível. turn-window mede o turno inteiro de um coordenador identificado entre dois eventos Stop. Não some aos intervalos do pool nem atribua economia sem par validado. No pool, `net` separa tentativas locais, tokens do fluxo do modelo e intervalos do coordenador dedicado. Lacunas ou sobreposição impedem atribuição completa. Não some deltas de sessão aos do pool.

No saldo de `pathos n1nd net [--all]`, confira atividade, leituras e pares por projeto e cliente. Em `observe`, use o mesmo `pair` opaco nos dois braços, IDs de tentativa distintos, `usage` nativo de tarefa e coordenação e `coordinationComplete:true` só se cobrir tudo. Com `--meter` e `meter:true`, defina `PATHOS_N1ND_COORD_SESSION` e `PATHOS_N1ND_COORD_CLIENT` nos dois limites para medir um coordenador dedicado. Inclua falhas. Sem par verificado, saldo desconhecido. Preços informados incluem coordenação. Após três pares comparáveis, confira a recomendação antes de montar. Tempos do índice local não medem economia de tokens.

Antes de reler um arquivo, use `pathos n1nd read sala.js render` ou `pathos n1nd advise 'Busque "render" em sala.js'`. Confira linhas, SHA e truncated. Busca literal UTF-8 até 4 MiB, 40 linhas e 16 KiB de texto. Entre agentes na mesma raiz, reutiliza posições após reler e validar o conteúdo. Em pasta sem cadastro, --project conhecido serve de contexto declarado, com armazenamento local isolado. Projeto conflitante continua bloqueado. `stats --all` mostra sharedReads por cliente, sem converter bytes em economia financeira.

No pool, `Compare SHA256 de a.zip e b.zip` e `Confira SHA256 de a.zip = <64 hex>` rodam localmente também em leitura (`read-only` ou `plan`), sem `-C`. Divergência retorna `equal:false` e código 1. `n1nd stats --all` separa `autoHashes` por agente. `advise` também devolve `localHash` para esses pedidos exatos com caminhos relativos simples. Leia `equal` antes de prosseguir.

O pool pode atender `Copie a função soma de src.py para result.py` antes do modelo. Exige pedido único, modelo explícito, Codex `exec -s workspace-write` ou Claude `-p --permission-mode acceptEdits`, sem missão ou relatório. Cria apenas arquivo Python novo na raiz, verifica o conteúdo e devolve recibo. Se a validação falhar, para. `PATHOS_N1ND_AUTO=0` mantém o fluxo normal. Hooks e Hermes apenas propõem.

Durante a execução, assim que identificar a fonte, antes de ler o corpo ou gerar texto, use `pathos n1nd inspect src.py "Copie a função soma para novo.py"` se ainda não recebeu prévia. O pedido `Leia src.py e copie a função soma para novo.py` também ativa essa busca no hook de entrada. Confira `plan`, `validation` e envie só `proposal` no stdin de `pathos n1nd --root . --write apply` se autorizado. Sem proposta, siga a leitura normal. A inspeção limita a busca ao arquivo indicado e não monitora outras ferramentas.

Sem linhas, tente `pathos n1nd advise "Copie a função digest para novo.py"` ou `"Extraia a seção Uso para guia.md"`. `Crie pacote.py com soma e dobro. Depois escreva testes.` prepara só a montagem e sinaliza testes pendentes. Busca na pasta e subpastas de fontes (6 níveis, 32 arquivos, 4 MiB, sem pastas ocultas, vendor, node_modules, build, dist, venv ou __pycache__), funções Python e JS simples, classes Python e títulos Markdown. Para função, `que` seguido de frase literal de pelo menos três palavras no resumo também funciona. Exija correspondência única e confira o destino antes de aplicar. O hash valida a cópia, sem garantir dependências ou comportamento.

Para copiar trechos, informe destino novo e intervalos exatos, como `Build out.md from src.md:1-3 unchanged.` Consulte na pasta da tarefa. Omita `--project` se a pasta não estiver vinculada. `advise` e o hook podem preparar a prévia no diário local `.n1nd` sem escrever o destino. Confira os intervalos, destino, bytes e SHA-256. Só se autorizado, envie apenas o objeto `proposal` por stdin para `pathos n1nd --root . --write apply`. Valide a saída. Sem prévia, confira fontes e escopo. `ready` conta ofertas, `uniqueReady` planos distintos e `readyMatched` coincidências de aplicação em 30 minutos.

`pathos n1nd stats --all` agrega os catálogos locais, inclusive testes. `dailyUTC` começa na atualização e separa clientes e canais. Uma consulta com subtarefas conta uma sugestão. Recibo único por catálogo indica aplicação. Confira reversões e valide a entrega. `savingsUsd: null` significa economia desconhecida. Registre custo total com coordenação e controle comparável via `observe` em sessões dedicadas.

Para consulta manual, prefira `pathos n1nd advise --brief "pedido completo"`. Em modo breve, palavras separadas também funcionam. Em `direct; subtasks only`, avalie só as partes sugeridas (`opportunities` no JSON). Por exemplo, revise o HUD manualmente e valide a receita de compilação antes de reutilizá-la. Nenhuma sugestão executa o pedido. `direct` indica que não há montagem sugerida. Se houver uma rotina existente, confira entradas, permissões e saída antes de reutilizar. Para JSON ou `--meter`, omita `--brief`.

`pathos n1nd advise "pedido completo"` recebe um pedido entre aspas. `--project <slug>` é opcional e apenas confere o cadastro da pasta atual. Em outra pasta, entre primeiro na raiz correta. Para conferir a sintaxe, use `pathos n1nd advise --help`.

`Build reports/out.js from src.js:1-2 unchanged.` aceita um arquivo novo em subpasta existente. Use `/` e evite pastas ocultas ou links.

Desde a atualização, `stats.genericActivity.calls` conta sugestões de plano genérico. `repeatsWithin30m` conta repetições do mesmo pedido na mesma pasta em até 30 minutos desde a sugestão anterior, inclusive após descarte. Esses totais não medem abandono.

`pathos n1nd skip <format|scope|safety> "<pedido literal>"` registra o motivo de descarte em até 30 minutos. Nova sugestão limpa o motivo. `stats.unmatched` separa motivos declarados, uso verificado de script, possível repetição detectada por `observe` e casos desconhecidos. Nenhuma dessas categorias comprova gasto evitável. Para copiar uma pasta inteira, `advise` indica ferramentas nativas e conferência de caminhos e hashes. `stats.observedCosts` agrupa os últimos 512 registros de `observe` por família e método. Inclua falhas nos totais. Os campos opcionais `coordinationTokens` e `coordinationCostNanoUsd` já integram `tokens` e `costNanoUsd`. Totais incompletos ou nenhuma entrega validada geram taxas nulas. A medida indica consumo informado, sem comprovar economia. Em lugar dos totais de tokens, `observe` aceita uma lista `usage` com `role` (`task` ou `coordination`) e respostas JSON completas de `pathos usage sample` em `before` e `after`. Dedique uma sessão por entrada. Intervalos sobrepostos no mesmo projeto são recusados. Trabalho simultâneo dentro da mesma sessão é inseparável. Para captura nativa, abra com `advise "<pedido>" --meter <id>` (acrescente `claude <uuid-da-sessão>` no Claude). Feche com `observe` usando o mesmo pedido e id, `meter: true`, method, output e verified, sem usage ou totais de tokens. Para Hermes acrescente `hermes <id-da-sessão>` em vez de Claude. O Hermes consulta o modelo e quatro contadores no `state.db` local em modo somente leitura. No Claude e no Hermes inclua também client e session no JSON final. Só a sessão dedicada à tarefa entra na conta. O Hermes pode executar `skill/bin/n1nd-hermes.mjs` via Node como hook `pre_llm_call` autorizado individualmente. Ele avalia só o pedido atual na pasta do processo, ignora o histórico e devolve orientação local quando aplicável. Acima de 8 MiB a consulta é omitida. `skip` também aceita sugestão genérica de `plan` em até 30 minutos na mesma pasta com o mesmo pedido. `stats.genericSkips` conta o último motivo por sugestão genérica distinta, separado dos planos exatos.

N1ND em teste. Consulte o [manual dos agentes](skill/N1ND.md) para reaproveitar, validar e informar falhas com `pathos n1nd report` na caixa `pathos-next-prompt`. Com `bin/n1nd-feedback.enabled`, algumas falhas são registradas automaticamente. `PATHOS_N1ND_REPORTS=0` desativa o aviso automático.

O instalador local confere os arquivos do N1ND e informa a versão do motor na prévia. Adicione `--hooks` para sugestões no Codex ou Claude Code. Defina `PATHOS_PYTHON` se o Python 3.10+ estiver fora do PATH.

`pathos n1nd stats` separa consultas, padrões detectados e sugestões geradas por canal (prompt, arquivo, plano em texto e consulta manual). São contagens locais independentes de execução. `PATHOS_N1ND_METRICS=0` desativa a coleta.

O planejamento de missões lê briefs `.md` e `.txt` de até 16 KiB para sugerir o N1ND sem incluir o texto no plano. Copiar dados de manifestos é separado da validação dos hashes.

Use `pathos n1nd advise "Copie linhas de dois arquivos"` para obter uma recomendação local. Hooks de prompt e planos de missão em texto podem sugerir uma rota. Após validar, envie as medições a `pathos n1nd observe` para aprender quando um script ou o trabalho direto custa menos.

Em pedidos exatos como `Crie helper.js com source.js:15-74 sem alterações.`, o hook pode sugerir um plano para prévia antes de gerar código. Ele ignora destinos existentes. Confira a prévia antes de aplicar. Um pedido explícito de script ou o histórico desfavorável do projeto pode impedir a sugestão.

Para pedidos independentes de confiança, `pathos n1nd assemble --write work.jobs.json` cria arquivos novos a partir de linhas exatas e confere os bytes localmente. `pathos pool run codex -- exec -m MODEL @assemble:work.jobs.json` autoriza essas gravações e envia só as pendências para propostas em modo de leitura. Se o lote inteiro passar, o modelo não é chamado. Pedidos comuns continuam recebendo apenas sugestões. Em pedidos como `Copie a função normalize para clean.py`, o N1ND encontra definições Python únicas pelo nome, sem exigir caminho ou linhas. Aceita português e inglês, até 32 arquivos Python na raiz e 4 MiB no total. Copia decoradores e definições sem resolver imports. Nomes ambíguos e frases não reconhecidas ficam para revisão.

`pathos n1nd correct review.json` registra uma revisão explícita no projeto. Use `request` com o pedido original e `target` com o símbolo aprovado ou `null` para abstenção. Aprovações locais exigem a mesma descrição e fonte inalterada.

`pathos n1nd edit` prepara uma visão numerada de código Python ou mostra a prévia de edições sobre uma cópia fornecida pela entrada padrão. Um coordenador autorizado pode usar o Jev para selecionar candidatos. Use `acceptedSnapshot` após verificar uma prévia ou `verifiedTarget` para um alvo conhecido. Reutilize `lessons` localmente na mesma revisão do arquivo. A opção `economics` dispensa a expansão pelo Jev quando os custos pareados indicam que não há ganho líquido. Use `session.resolve(job, verify)` para reaplicar uma edição aprovada após nova validação local, inclusive refatorações e cópias entre arquivos quando os blocos Python mudam de linha e permanecem intactos. Use `economics.cohorts` para calcular esses custos a partir dos recibos pareados. O coordenador `editSession` mantém as lições verificadas em memória por padrão. Se três funções excederem o tamanho da visão original, uma lição compatível pode entrar junto com a primeira escolha local. Coordenadores confiáveis podem compartilhá-las por meio de um banco SQLite dedicado e um identificador de projeto. A expansão dispensa consultas quando o contexto já está completo e pode aprender com resultados anteriores quando pular uma chamada. Use `repairs` para agrupar correções com trechos numerados. Revise e teste o resultado antes de salvar. Veja [o protocolo de edição](docs/n1nd.md#preview-python-edits).

`pathos n1nd group trusted.json` agrupa pendências de funções entre projetos de confiança. O histórico verificado determina quais propostas ficam locais. Use `contextBytes` para limitar cada lote e `complete: true` apenas em inventários completos que permitem detectar ausências. O campo opcional `adaptive` aprende o tamanho das prévias para o GPT e escolhe entre Jev e GPT com resultados verificados. Consulte `docs/n1nd.md` para o formato e o adaptador opcional do Jev.

Para reutilizar entre projetos, aponte `PATHOS_N1ND_TRANSFER` para o mesmo diretório privado com caminho absoluto fora dos dois projetos e habilite o codificador local. Inclua `"share":true` apenas em aprovações confiáveis de Python. Uma paráfrase pode selecionar uma única função local após renomeação ou mudança de formatação. Revise o resultado. Consulte os limites em `docs/n1nd.md`.

Para buscar por comportamento, configure `PATHOS_N1ND_ENCODER` com um diretório absoluto confiável de E5 local e use `Copie a função que remove espaços comuns no início das linhas para trecho.py`. O índice incremental cobre funções Python e JavaScript simples na raiz. A seleção é probabilística. Confira a função escolhida antes de integrar. Veja `docs/n1nd.md`.

`pathos n1nd stats` mostra contagens locais automáticas da CLI por projeto para roteamento, aprendizado, gravações e reversões. Repetir a chamada com o mesmo recibo conta um único recibo. As métricas guardam apenas contagens e hashes. Use `PATHOS_N1ND_METRICS=0` para parar a coleta. Chamadas MCP ficam de fora. Propostas e recibos sozinhos não comprovam economia.

[Escolha a operação](docs/n1nd.md#system-map) antes de delegar trabalho repetitivo. O [mapa do sistema](docs/system-map.yml) inclui o N1ND como produto do PATHOS. Gere o mapa na raiz do checkout e use `pathos map context --project pathos --files skill/bin/n1nd/agent.py` para consultar o papel de um módulo.

Antes de editar um módulo, consulte o impacto direto no mapa salvo com `pathos map context --project pathos --files skill/bin/n1nd-read-args.mjs`. Use `pathos map impact --project pathos --files skill/bin/n1nd-read-args.mjs` para ver importações, consumidores diretos e indiretos e testes relacionados. A estimativa segue importações ESM e referências `new URL` com caminhos relativos literais em arquivos locais `.js` e `.mjs` rastreados pelo Git. Chamadas por subprocesso e caminhos calculados podem ficar de fora. Execute os testes à parte. Se o HEAD divergir ou houver edições locais, reconstrua o mapa com `pathos map build --manifest docs/system-map.yml --project pathos`.

O PATHOS inclui o [N1ND](docs/n1nd.md) para agentes que montam textos ou repetem edições estruturadas. Use `pathos agent route work.jobs.json` para separar propostas locais das tarefas que precisam de um modelo. Depois de conferir o resultado, ensine a operação com `pathos n1nd accept work.jobs.json verified.json`. Agentes vinculados ao mesmo projeto PATHOS podem reutilizá-la. Quando o N1ND cobre o lote `@jobs:` inteiro, o PATHOS dispensa o provedor. Jobs também podem conter apenas ID e pedido; resultados elegíveis e conferidos de forma independente podem ser aprendidos e reutilizados por referência. Pedidos comuns seguem o fluxo habitual.

Para agentes confiáveis do mesmo projeto, `pathos n1nd dispatch manifest.json` intercala seus lotes independentes preparados e agrupa somente pendências para envio manual. Valide as propostas e aceite respostas verificadas por lote original. Para lotes independentes já preparados, `pathos n1nd queue a.jobs.json b.jobs.json` agrupa pendências para envio manual. Valide as propostas locais à parte e aceite respostas conferidas independentemente por arquivo original. Dois exemplos aprovados podem confirmar um padrão limitado de sintaxe JavaScript quando um exemplo não comprova suas palavras fixas. Consulte o guia para os limites e mapeamentos.

O motor incluído requer Python 3.10+ quando usado. A CLI e o servidor MCP por entrada e saída padrão permitem montar arquivos com referências e texto novo, conferir a prévia e desfazer a escrita pelo recibo. O roteador nunca aplica a edição proposta.

## Mantenha a documentação em dia com o JANITOR

O [JANITOR](docs/janitor.md) atualiza trechos marcados a partir de arquivos locais. Em Markdown, um [prefixo único no início da linha](docs/janitor.md#update-a-line-without-markers) também permite atualizar a versão (`inline-version`), a [contagem de arquivos por extensão](docs/janitor.md#count-files-by-extension) (`inline-count`) ou o restante da linha (`sentence`). Neste repositório, a versão do pacote alimenta os dois READMEs e o manual dos agentes, e a ajuda da CLI alimenta a [referência de comandos](docs/janitor.md#command-reference).

Para a [revisão de documentos inteiros](docs/janitor.md#review-whole-documents), liste cada destino e suas fontes em `documents`. O JANITOR confere localmente a prosa em português e inglês sem exigir marcas ou prefixos. Ele copia a frase exata da fonte quando há uma correção numérica inequívoca ou uma paráfrase confirmada pelo modelo local. Preserva conflitos e trechos sem correspondência. Os pares de frases ficam na máquina.

A [regra independente `semantic`](docs/janitor.md#choose-a-reviewed-sentence) seleciona uma frase de uma lista revisada. Só `pathos janitor enable --allow-cerebras` permite uma segunda opinião paga quando o modelo local se abstém. O Cerebras recebe a pergunta e as opções filtradas. A frase atual fica na máquina. Cada projeto pode fazer até duas consultas pequenas por hora cheia em UTC e 48 por dia UTC.

Confira `.pathos/janitor.json` e veja a prévia com `pathos janitor check` sem acionar um modelo. Execute `pathos janitor enable` na raiz do projeto para aplicar as mudanças e autorizar as próximas atualizações durante o uso do PATHOS. Use `pathos janitor watch` para acompanhar mudanças continuamente.

Um [worktree vinculado pelo Git](docs/janitor.md#linked-git-worktrees) herda automaticamente a autorização de uma raiz habilitada explicitamente no mesmo repositório quando os manifestos são idênticos byte a byte. Confira `inheritedFrom` em `pathos janitor status`. Cada worktree mantém seu estado e suas cópias de segurança. A cota paga é compartilhada pelo projeto. Execute `pathos janitor disable` no worktree para desativar a herança local ou na origem para revogar a autorização concedida por ela.

Quando um [commit altera uma constante inteira](docs/janitor.md#review-a-committed-constant-change), a regra opcional `diffReview` pode atualizar um número no guia. Confira se o identificador, o tema e as frases elegíveis são públicos antes de autorizar o processamento pago com `pathos janitor enable --allow-diffs --project SLUG`. Essa permissão é independente de `--allow-cerebras`. As duas compartilham a cota do projeto. O modelo pode selecionar uma frase. O código local troca apenas o número.

Quando o pool ou `pathos mission done` registra `DONE` sem forçar o encerramento, o JANITOR pode usar inferência na pasta habilitada da missão. Procure `pathos` / `MissionDone` em `hooks` na saída de `pathos janitor status`. Os hooks dos clientes, como Stop, usam apenas regras e decisões em cache.

Com [`systemMap`](docs/janitor.md#refresh-the-system-map), a cada `MissionDone` bem-sucedido o JANITOR também atualiza o mapa YAML revisado e recompila a entrada no catálogo local sem IA. Ele preserva as descrições manuais e inclui as pastas e os arquivos elegíveis rastreados pelo Git. Confira `systemMap` em `pathos janitor status`. Os hooks de prompt e o `watch` pulam o mapa.

Para localizar documentos sem editá-los, execute `pathos janitor index`. Ele cria um índice Markdown privado fora do projeto com os metadados dos arquivos da raiz e do primeiro nível de `docs/`. Para projetos cadastrados, [confira as raízes](docs/janitor.md#index-documents-without-editing-them) antes de executar `pathos janitor catalog enable`. Use `pathos janitor catalog watch` para atualizar os índices autorizados a cada 60 segundos. A indexação não dá permissão para editar documentos.

Versão do pacote nesta cópia do repositório

<!-- janitor:version -->
0.1.0
<!-- /janitor:version -->

<!-- janitor:usage -->
```sh
pathos janitor status --json
pathos janitor check --json
pathos n1nd advise "Status do JANITOR"
```
<!-- /janitor:usage -->

## O que o PATHOS registra

| Pergunta | Onde procurar |
| --- | --- |
| O que combinamos? | `pathos memory norte` guarda o objetivo do projeto. As decisões preservam o histórico de revisões e podem ter verificações executáveis. |
| O que ainda depende de mim? | O início da sessão prioriza o projeto atual e destaca pedidos de decisão humana. `pathos memory promises` mostra a lista. |
| Posso confiar na retomada? | `pathos memory drift` mostra arquivos alterados, conflitos, ausência de referência e provas ignoradas. A etapa aponta para a revisão exata do teste. |
| O agente resolveu o pedido? | `pathos mission done` arquiva a execução. `pathos mission verify` vincula a versão concluída a um teste aprovado e a um arquivo local. A autorização humana continua separada. |
| Quanto custou chegar até aqui? | `pathos mission plan` com `--task` e `--risk` compara custos medidos até a verificação, incluindo o retrabalho vinculado. Sem prova ou com custo incompleto, o valor fica desconhecido. |

![O PATHOS reúne decisões, compromissos e provas dos clientes em um catálogo local](docs/images/pathos-map.svg)

## Telemetria e PATHOS PANNEL

`pathos usage sample` consulta a telemetria nativa. A janela de contexto mede uma requisição, a sessão acumula tokens e o provedor define a cota. O custo equivalente de API é uma estimativa à parte. `pathos statusline` leva as leituras disponíveis ao terminal.

![Exemplo da linha de status com dados sintéticos de cota](docs/images/statusline.svg)

O [PATHOS PANNEL para Windows](windows/) compara sessões e rodadas locais. `pathos panorama serve` disponibiliza o painel do projeto em loopback. `pathos pool` acompanha a disponibilidade das contas e tira da seleção automática uma conta recusada pelo provedor até uma verificação bem-sucedida.

<details>
<summary>Encontre o comando pela tarefa</summary>

| Tarefa | Comandos |
| --- | --- |
| Entender o projeto | `pathos projects` · `pathos status` · `pathos map` |
| Conferir atualizações automáticas e resultados recentes dos hooks | `pathos janitor status` · `pathos janitor check` |
| Encerrar uma sessão ou preparar a próxima | `pathos session` · `pathos handoff` · `pathos next-prompt` |
| Coordenar o trabalho | `pathos role` · `pathos agent` · `pathos inbox` · `pathos tell` · `pathos found` |
| Conferir proteções e arquivos locais | `pathos guard` · `pathos credentials` · `pathos custodian` |

Use `pathos <grupo> --help` ou consulte os exemplos do [guia completo](docs/guide.pt-BR.md).

</details>

## Limites conhecidos

O CLI funciona com os hooks desligados. A integração varia por versão e sistema. Ainda faltam validar os hooks ao vivo no macOS e o ciclo completo de telemetria do Antigravity. No Windows, o lançador pode ocultar o console que cria, mas programas externos controlam as próprias janelas. Veja a [cobertura por cliente](docs/guide.pt-BR.md#limites-conhecidos).

## Segurança

O catálogo fica em SQLite local. Mantenha segredos e transcrições brutas fora dos registros. Revise exportações e comandos de verificação. Com uma chave da Cerebras configurada, recursos opcionais e hooks podem enviar trechos à Cerebras. Despachar agentes e consultar contas ao vivo envolve comunicação com os provedores. Leia a [política de segurança](SECURITY.md) e os [detalhes de privacidade](docs/guide.pt-BR.md#privacidade-e-o-que-fica-local) antes de habilitar integrações.

## Apoie o PATHOS

O PATHOS te poupou de explicar o projeto de novo? [Apoie o desenvolvimento pelo GitHub Sponsors](https://github.com/sponsors/maxkle1nz). Um apoio único de US$ 10 ajuda a manter os testes de retomada entre agentes. O PATHOS continua gratuito sob a MIT.

## Repositório e contribuição

Comece pelo [CLI](skill/bin/), pelos [testes](skill/test/) ou pelo [mapa do sistema](docs/system-map.yml). O [site](src/) usa exemplos. Ao contribuir, atualize os dois READMEs e o manual, rode as [verificações](docs/install.md#contributing) e informe quantos testes passaram, falharam e foram pulados.

O PATHOS é distribuído sob a [licença MIT](LICENSE). A [integração agy](skill/agy/VENDORED.md) tem seu [próprio aviso MIT](skill/agy/LICENSE). Preserve os dois avisos ao redistribuir o pacote.

O comando `pathos n1nd advise "Conte as linhas de src/a.py"` também resolve pedidos completos sem criar um brief. Outros exemplos são `Calcule o SHA-256 de a.py`, `Liste as chaves JSON de package.json` e `Compare byte a byte a.py e b.py`. Requer execução automática ativa e caminho local. Confira `receipt.route` e `answer`.

Use `pathos n1nd advise "Conte as linhas e calcule o SHA256 de package.json"` para receber ambas as leituras em `answer.operations`. O par usa uma única leitura. Para .ini, .yml e .yaml, apenas contagem de linhas e SHA-256.
Codex e Claude usam stats.afterDirect para contar a primeira leitura ou SHA256 verificado em até 120 s após pathos n1nd advise manual isolado com direct sem resposta, na mesma sessão e pasta. Sequência não prova economia.
Nos três clientes, envie de 2 a 12 leituras independentes em linhas iniciadas por `- ` (linhas, SHA-256, comparação de arquivos, até uma função Python). Reutilize `results` e trate apenas `remaining`. Durante a tarefa, agrupe as verificações da mesma pasta com `pathos n1nd --client codex advise --brief --batch "Verificar testes offline" "Verificar build"`. Substitua codex pelo cliente real (codex, claude ou hermes). Prefira uma consulta específica para uma dúvida, por exemplo `pathos n1nd advise "Mostre o trecho da função calcular em app.py"`. O inventário de testes e build não executa scripts.

Em `stats.usageByClient`, `calls` conta invocações, `queries` conta pedidos e `callsWithCompletion` conta invocações com alguma conclusão. `promptBatch` é automático e `batch` foi pedido pelo agente. `stats.inventoryByClient` detalha preflight, find e verify. Codex e Claude ligam também lotes inteiros em direct à primeira leitura ou SHA-256 verificado em até 120 s. No Hermes, `pathos n1nd after-direct hermes --hours 24` faz auditoria local sob demanda (1 a 48 h) da próxima rodada na sessão. Separa vínculo por ID de coincidência temporal e só devolve agregados. A sequência não mede economia. Use `pathos n1nd advise --brief "Conte as linhas de app.py"` para uma leitura isolada. SHA-256 e comparação byte a byte também aceitam um pedido por vez. “Verifique os testes offline” e “Valide o build” preparam um inventário parcial quando há receitas locais. Confira o que falta em `remaining`. O inventário inclui scripts npm build simples. Confira `eligible:false` antes de agir. Nenhum script é executado. Codex e Claude vinculam leituras integrais com `Get-Content -Raw` após direct, inclusive em lotes inteiramente direct. O hash precisa conferir, descontando no máximo uma quebra de linha de saída do sistema. Quando o Claude Read converte CRLF em LF, só vinculamos a leitura integral se restaurar CRLF reproduzir o hash do arquivo. No Codex, o N1ND confere localmente leituras e hashes mesmo quando o hook Bash entrega apenas texto. Pergunte “Qual comando roda os testes?” ou “Qual o comando de build?” e confira em `commands` os comandos npm encontrados no package.json. Revise os scripts antes de executar. No Windows, se Claude e Codex forem detectados juntos, o N1ND verifica o processo cliente mais próximo. Prefira um comando isolado com identificação explícita, como `pathos n1nd --client claude advise "Conte as linhas de app.py"`. Para 1 a 12 arquivos relativos distintos, use `pathos n1nd advise "wc -l app.py notas.md"`. Conta LF por arquivo, sem total e sem executar o shell. Já “Conte as linhas” inclui a última linha mesmo sem LF.
Os hooks de Codex e Claude também aprendem `hash demo.cfg` após dois resultados verificados de `(Get-FileHash demo.cfg).Hash`.
