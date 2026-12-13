[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

O PATHOS é o control plane local de quem trabalha sozinho com muitos agentes de IA de código. Ele lembra o que você decidiu, o que os agentes prometeram e o que foi provado, acompanha quanto cada sessão custou e entrega a cada chat novo o estado de que ele precisa, no Claude Code, no Codex e no Antigravity.

<p align="center"><img src="docs/images/panorama.png" width="360" alt="Painel PATHOS Panorama, 360 px de largura, tema escuro, com dados sintéticos de demonstração de um projeto chamado lighthouse: Claude trabalhando no lighthouse, Codex ocioso, um norte curto do usuário, dois checkpoints de release, cinco decisões gravadas hoje e duas promessas abertas."></p>

A base é prova e confiança. O PATHOS aprende como você trabalha, cobra dos agentes o que eles disseram que fariam, mede o que cada sessão gastou e só considera um trabalho pronto quando há um teste registrado por trás. Tudo fica num catálogo SQLite local, operado por um CLI, uma skill e hooks opcionais nos clientes.

## O que ele faz por você

![Diagrama: você no centro, o PATHOS como camada local ao seu redor que guarda decisões, promessas, prova e custo, com Claude Code, Codex e Antigravity ligados a ela.](docs/images/pathos-map.svg)

**Continuidade entre chats e clientes.** Decisões, resultados de teste e checkpoints sobrevivem ao `/clear`, à compactação e à troca de cliente. O checkpoint diz a etapa, a prova e a primeira ação, e o próximo chat retoma sem reler a transcrição. Anexe uma checagem executável a uma decisão com `decide --check "<cmd>"` (`--check-cwd <dir>` opcional) e verifique as regras ativas com `pathos memory checks` (`--dry-run`, `--id`, `--timeout`, `--json`, `schema: "pathos-memory-checks-v1"`). O SessionStart mostra as checagens violadas da última rodada (no máximo 6 linhas) e as atualiza num processo separado, então uma checagem lenta nunca atrasa a sessão. Guarde ideias futuras fora das decisões ativas com `memory idea` e liste com `memory ideas` (ou mova uma decisão existente com `--from-decision <id>`).

```sh
pathos memory decide "Use SQLite for the catalog" --id catalog-store --check "npm run lint:docs"
pathos memory checks --dry-run
pathos memory idea "Add an offline bundle diff view" --id bundle-diff
pathos memory ideas
pathos memory resume --mission main --stage restart-check
```

**Confira a passagem de trabalho.** Rode `pathos memory drift [--project <slug> | --all] [--json]` para localizar referências quebradas em checkpoints, revisões em conflito e provas locais ausentes. Se o checkpoint ainda citar uma prova substituída, o comando bloqueia `--pin` até que o checkpoint seja atualizado. A consulta lê o catálogo sem executar comandos gravados. Após a revisão, use `pathos memory drift --pin` para salvar uma referência privada do projeto com as revisões das decisões ativas e os hashes das provas locais. As consultas seguintes apontam decisões alteradas ou removidas e arquivos modificados. Novas decisões, novas provas e promessas abertas entram em `review`. O SessionStart mostra os avisos em cache e os atualiza em segundo plano.

**Promessas.** Quando um agente diz que vai fazer algo, registre. As promessas em aberto aparecem no início de cada sessão e antes da compactação até alguém fechá-las com prova ou descartá-las com um motivo.

```sh
pathos memory promise "Write the release notes" --id release-notes --by agent
pathos memory promise --done release-notes --proof "CHANGELOG.md updated in the release commit"
```

O texto de uma promessa aceita até 600 caracteres. A validação lista os campos ausentes de um registro juntos e identifica trechos sensíveis pelo tipo e posição, sem revelar seu conteúdo; reescreva o campo e tente novamente.

`pathos memory promises verify [--project <slug>|--all] [--json]` lista as promessas abertas que a evidência local aponta como provavelmente feitas: um achado citado (`fnd-N`) já triado, uma PR, commit ou ramo citado já mesclado, ou as palavras do título no assunto de um commit posterior. Listar não fecha nada; essas promessas ganham `(conferir: <evidência>)` no bloco do início de sessão e da pré-compactação. Feche uma por vez com `pathos memory promises verify --apply <id>` (a evidência vira a prova) ou marque a evidência como errada com `--reject <id>`. Para casos fracos, `--judge <id>` imprime um recorte revisável e o hash; só `--send-reviewed <hash>` envia ao juiz Cerebras, cuja resposta vale como proposta apenas se citar uma linha literal do recorte. `--score` mostra propostas confirmadas, rejeitadas e pendentes. A captura do headlight ignora compromissos genéricos de agente sem id, arquivo, comando ou PR.

**Custo, cota e escolha de modelo.** Tire amostras do consumo nativo nos marcos, veja relatórios de tokens e custo estimado de API entre clientes e escolha o modelo mais barato que dá conta da tarefa. A statusline do Claude Code mostra contexto e cota do plano enquanto você trabalha.

```sh
pathos usage sample opening --client claude
pathos usage models --task code
```

![Saída de terminal do pathos statusline com dados de demonstração: modelo Sonnet, contexto 68k de 200k (34%), rótulo de ritmo, cota de cinco horas em 38%, cota semanal em 71% com horários de reinício; segunda linha com o pool de contas inteiro.](docs/images/statusline.svg)

**Sua frota de agentes.** O `pathos agent` despacha e acompanha agentes do Antigravity, com um `--yes` explícito antes de qualquer início, um registro do que rodou e a consulta de cota. Despachos podem registrar uma missão automaticamente com `--mission <id> --report <file>` (ou apenas `--report`, derivando o slug a partir de `--title`). No Claude Code, o [plugin `/proximo`](integrations/claude-code/pathos-proximo/), opcional, rascunha o seu próximo prompt a partir do fim da conversa e da memória do projeto.

```sh
pathos agent quota
pathos agent ledger
pathos agent new --yes --model flash_lite --here --mission feat-x --report REPORT.md "Implement task"
```

**Estado real de missões em agentes externos.** O `pathos mission` acompanha execuções do Codex e do Antigravity pelo processo, pela conversa, pela worktree Git e pela linha de base do relatório (hash e mtime na partida, ou `"ausente"`), separando `RUNNING`, `DONE`, `STALE` e `DEAD` (`schema: "pathos-mission-v1"`). Conversas terminando em `ERROR_MESSAGE` viram `DEAD` após `--error-grace-minutes` (padrão 5) sem um novo relatório, enquanto erros recentes permanecem em `RUNNING` para nova tentativa, e falhas de ferramentas (status 7) nunca encerram conversas ativas. Use `wait` no lugar de loops manuais, `handoff` para gravar um pacote enxuto de continuação (`<missions>/<id>.handoff.md`) e `done` para arquivar missões encerradas.

```sh
pathos mission start --id feat-x --workspace . --agent codex:4242 --report REPORT.md
pathos mission status
pathos mission wait feat-x --timeout 30m
pathos mission handoff feat-x --to codex:b
pathos mission done feat-x
```

**Arquivar missão viva.** O `mission done` recusa uma missão ainda `RUNNING` (saída 1; `--json` devolve `{ archived: false, state, reason }`). Espere com `pathos mission wait` ou use `--force` para arquivar mesmo assim; o arquivo da missão passa a registrar `forcedWhileAlive: true`. Uma missão `STALE` é arquivada com um aviso de uma linha.

**Commits e arquivos da missão.** `mission start` grava o `startCommit` e a `branch` do workspace. O primeiro `mission wait` que detecta `DONE`, ou `mission done` ao arquivar, grava o `endCommit` e reúne as diferenças entre os dois commits com os caminhos em stage, modificados ou não rastreados presentes no encerramento. `mission status --json` expõe a lista `filesTouched` de caminhos relativos ao repositório (até 500, em ordem) e o total `filesTouchedTotal` sem duplicatas. Campos indisponíveis ficam nulos. Em missões novas, `gitReason` explica a ausência de dados do Git.

**Planejamento e calibração de missões.** Rode `pathos mission plan ./BRIEF.md --task code --json` para comparar contas de assinatura pela folga de cota, renovação e estimativa em tokens e US$. Contas esgotadas ficam fora, contas reserva vêm depois das outras assinaturas e opções de API exigem aprovação do dono. Passe o ID retornado em `--plan <id>` e o modelo escolhido em `--model <id>` no `mission start` ou no `agent new`. Use `mission start --account <nome> --session <id>` quando a conta ou a sessão exata de telemetria precisar ser informada. `mission done` arquiva o consumo da sessão e a variação de cota entre leituras da mesma janela. `pathos mission plan --history` mostra os erros de previsão e a cobertura das faixas. `mission start` também aceita `--task <texto>`, `--risk low|med|high` e `--rework-of <id>` (a tarefa vem do plano quando omitida), e toda missão arquivada, inclusive as que o `pool run` arquiva, tem `verification.status = "unverified"`: agente terminar não é aprovação.

**Revezamento de contas para agentes headless.** O `pathos pool` (`status`, `add`, `import`, `setup`, `login`, `env`, `run`, `rules`, `watch`, `doctor`) isola contas Codex (`CODEX_HOME`) e Claude (`CLAUDE_CONFIG_DIR`), escolhe a conta com mais folga (mantendo contas `manual` só por nome e contas `paid` excluídas, salvo com `--allow-paid` e OK do dono) e troca sozinho ao esgotar a cota — copiando o arquivo da sessão para a conta nova e retomando (`codex exec resume` / `claude -p --resume`), ou recomeçando com o `mission handoff` quando `--mission <id>` é passado e não há sessão. O pool serve a agentes headless (`codex exec`, `claude -p`); a sessão interativa troca de conta abrindo uma sessão nova com `pathos mission handoff`.

**Codex no Windows.** O sandbox do Codex no Windows ou abre a janela de UAC na sua tela (`elevated`) ou falha todo comando (`unelevated`, erro 5); por isso o `pathos pool run codex` recusa no Windows e aponta para o `pathos pool run claude`. Passe `--allow-windows-uac` para aceitar a janela. O `pathos mission plan` deixa as contas Codex fora do plano no Windows (e diz o motivo), salvo com a mesma flag, e o `pathos pool status` avisa por conta Codex cujo `config.toml` tenha `[windows] sandbox = "elevated"` (o PATHOS só lê essa chave).

Cada execução mostra no stderr contas disponíveis e renovações; sem conta elegível, informa alternativas de outros clientes.

Use `pathos pool add claude a --reserve` para deixar a conta A como reserva automática antes das contas pagas e `--no-reserve` para restaurar sua prioridade. A linha de status do Claude guarda a cota por diretório da conta para `pool status` e `pool run`. Execuções headless com `--output-format stream-json` também gravam a cota da conta a partir da linha `rate_limit_event`. Quando o perfil enxuto vem do `defaultProfile`, o pool avisa o agente que lança o que falta ao filho, para ele relançar com `--profile completo` se precisar.

**Agentes enxutos.** `pathos pool run claude --profile enxuto` (sinônimo `lean`; `completo`/`full` é o padrão, salvo `defaultProfile` no config do pool) acrescenta `--strict-mcp-config` com um config de MCP vazio, `--disable-slash-commands`, `--tools Bash,Read,Edit,Write,Grep,Glob` e, quando nenhum formato foi escolhido, `--output-format stream-json --verbose`, sem repetir flags que você passou. Numa primeira chamada com a tarefa "ok", isso levou o Claude de 49,4 mil para 25,0 mil tokens. O perfil sobrevive à retomada e fica gravado na `--mission`, para o `mission plan --history` comparar execuções. `pathos pool add <ferramenta> <nome> --agent-only` marca uma conta só de agentes: ela recebe o `pathos pool rules` (um `agent-rules.md` local, fora do repositório; `rules init` grava um modelo genérico) como `CLAUDE.md` ou `AGENTS.md`, em vez das instruções globais do dono. No Codex, o perfil enxuto não muda flags; o ganho vem do `--agent-only`.

Para Codex fora de Git, o pool acrescenta `--skip-git-repo-check`. Em workspace Git com escrita, confere `user.name` e `user.email`, lembra que o delegador faz o commit e mostra `git status --short` ao final. Em leitura com relatório, o pool grava a resposta final.

**Vigia.** O `pool run` lê o stream do filho linha por linha, sem chamar modelo, e escreve avisos `[vigia]` no stderr (com `--mission`, também no `pathos inbox`, sem duplicar). Uma ferramenta bloqueada por permissão, sandbox ou aprovação gera aviso na primeira vez e para o filho na terceira seguida, saindo com 77 e o comando para relançar (`-s workspace-write` no Codex, `--permission-mode acceptEdits` no Claude). O vigia começa a contar chamadas sem escrita depois da primeira escrita ou das primeiras 40 chamadas de ferramenta, o que vier antes. Ele avisa após 15 chamadas seguidas sem escrita. Missões de leitura (revisão, varredura, veredito) não recebem esse aviso: passe `--leitura` (ou `--read-only`) antes do `--`, ou lance o Codex com `-s read-only` ou sem `-s`/`--sandbox` (o padrão do `codex exec` é só leitura), ou o Claude com `--permission-mode plan`. Também avisa quando a mesma chamada se repete três vezes. Cada um desses tipos de aviso aparece no máximo uma vez a cada 30 chamadas de ferramenta. Cinquenta linhas do stream JSON sem nenhum evento conhecido avisam uma vez que o vigia está cego, porque o CLI pode ter mudado o formato. O silêncio pelo limite configurado encerra o filho e retoma a mesma sessão, no máximo duas vezes (depois sai com 124). Com `--report <arquivo>` ou o relatório da missão, uma execução com escrita que deixa o relatório ausente ou inalterado ganha uma retomada curta. `--no-watch` desliga tudo isso.

Configure o limite de silêncio por projeto com `pathos pool watch set --project <slug> --silence <s>` e liste os limites com `pathos pool watch show`. O pool usa primeiro `--watch-silence <s>`, depois `watch.projects["<slug>"].silenceSeconds` em `accounts.json` e, por fim, 600 segundos. Ele consulta o projeto PATHOS cadastrado para o workspace de `--mission` e usa a pasta atual quando a missão não identifica um projeto.

**Missões automáticas.** O `pathos pool run` escreve `[missao] <id> registrada automaticamente` no stderr ao iniciar o filho. Ele registra o workspace (a pasta atual ou o `-C` do Codex), o PID, a conta e o modelo quando conhecido. Na saída, arquiva o resultado e mede o uso e as janelas comparáveis de cota pelo fluxo do `mission done`. Consulte as medições com `pathos mission plan --history --json`. Use `--mission <id>` para vincular uma missão existente e fechá-la com `pathos mission done <id>`, ou `--no-mission` para dispensar o registro. O ID vinculado ou gerado chega ao filho em `PATHOS_MISSION`.

**Abertura do delegador.** Com o pool configurado, o SessionStart exibe um cartão de três linhas para a sessão com papel ativo de `delegador` no projeto. O cartão traz um comando para copiar e a folga de cota em leituras locais, medida pela janela ativa mais apertada. Contas regulares têm prioridade sobre reservas.

**Garantia do pool.** A missão guarda a conta que rodou e a sessão que ela anunciou, e o `mission done` lê os tokens na pasta dessa conta. No Claude, o resultado do `stream-json` fornece `usage` e `total_cost_usd` quando disponível. Um `mission done` que termina com `usage` ou `quotaDelta` vazios escreve `PATHOS warning: medicao incompleta (<campo>)` e abre um item de revisão no `pathos inbox`. O `pathos pool doctor` confere o config, os logins (só a existência do arquivo), as regras de agente e a versão dos CLIs, e grava a versão vista; `--live` roda a menor tarefa (`responda so: ok`, Haiku no Claude, o modelo mais barato permitido no Codex) em cada conta logada e não esgotada e confere se o stream ainda traz o que o PATHOS lê. Contas `manual` ficam fora da checagem; contas `paid` só entram com `--include-paid`. Toda falha vai para o inbox e, quando a versão gravada de um CLI muda, o próximo `pool run` pede `pathos pool doctor --live`.

```sh
pathos pool add codex a
pathos pool setup codex b
pathos pool status
pathos pool doctor --live
pathos pool run codex --mission feat-x -- exec -m gpt-6 "Implement task"
```

**Como trabalhar com você.** A ficha de sintonia, uma sua e uma por projeto, leva suas preferências de trabalho para cada sessão nova. Com uma chave do Cerebras, os hooks também propõem atualizações a partir das transcrições recentes, para você revisar.

```sh
pathos memory sintonia show --user
```

Agentes que chamam o CLI devem ler o [manual de campo](skill/PATHOS.md): notas curtas sobre os erros de sintaxe que os agentes de fato cometeram.

## O que roda sozinho

Com os hooks instalados, você não precisa lembrar de nenhum desses comandos para manter a continuidade:

- **Abertura da sessão.** O chat novo recebe sua ficha de sintonia, as decisões ativas, as promessas em aberto e o checkpoint para retomar. Depois de um `/clear`, recebe só a retomada enxuta da etapa em que você estava.
- **Antes da compactação.** Decisões, promessas e checkpoint são injetados de novo para sobreviver ao resumo.
- **Fim de cada turno.** Uma amostra de consumo é gravada e aparece uma linha curta de uso. Defina `PATHOS_USAGE_LINE=0` para escondê-la; no Antigravity ela só aparece com `1`.
- **Varredura na abertura da sessão.** Com chave do Cerebras, o SessionStart lê em segundo plano as sessões que a passada de sintonia ainda não leu. Defina `PATHOS_HEADLIGHT_SWEEP=0` para pular, por exemplo num laboratório com `PATHOS_MEMORY_HOME` novo.
- **Fim da sessão (Claude Code).** As rotações de sessão pendentes são conferidas e, com chave do Cerebras, roda a passada de sintonia.
- **Statusline (Claude Code).** Aponte o `statusLine` das configurações do Claude Code para `pathos statusline` e veja duas linhas. Linha 1: contexto, cota do plano e um rótulo de ritmo da conta atual (`ritmo ok`, `acelerado` ou `vai faltar`). Linha 2: o pool inteiro (`pool · claude/b ⛔ até 01:20 (sem 86%) · claude/a 5h 47% sem 59% · codex a 12% b 3% · agy gemini sem 94% ⚠`), em que todos os percentuais indicam cota usada. ⛔ é conta esgotada com a hora de volta e ⚠ é menos de 10% restante. A linha 2 só lê um cache na pasta de dados do PATHOS (`statusline/pool.json`); quando ele passa de 2 minutos, um processo destacado o atualiza a partir do `pool status` (com trava, para renders paralelos dispararem uma só atualização) e lê o `agy quota` no máximo a cada 10 minutos. Cache com mais de 5 minutos mostra a idade (`há 7 min`); sem cache ainda, a linha diz `pool · atualizando…`. Antes da primeira resposta do modelo, o cabeçalho pode consultar a cota da assinatura ativa na Anthropic para perfis OAuth com credenciais em arquivo. `PATHOS_STATUSLINE_REFRESH=off` desliga essa consulta e a atualização do pool. A leitura da cota também fica em cache para o `usage sample` e os painéis.

Os hooks rodam no Claude Code, no Codex e no Antigravity, com os eventos que cada cliente oferece. O PATHOS não tem agendador próprio.

A ligação automática é opcional por projeto: `pathos memory rotate policy --auto-bind on` liga uma sessão principal Claude sem ligação no Stop à etapa `<projeto>/session` / `session-close` no seu worktree. Use `--auto-bind off` para desligar e `pathos memory rotate status` para consultar a política. Uma sessão principal Claude aberta fora da pasta de qualquer projeto também é ligada quando tem um papel de delegador ativo (`pathos role set delegador --project <slug> --session <id> --client claude`) em exatamente um projeto com a opção ligada; ela passa a usar a raiz registrada desse projeto, e `pathos session close --client claude --session <id>` segue a ligação a partir dessa pasta externa. Papéis em dois projetos deixam a sessão sem ligação (`ambiguous-role`). Codex, Antigravity e subagentes não são ligados automaticamente. Um handoff solicitado usa `pathos session close` antes da rotação. Enquanto os mesmos problemas do handoff persistem, o pedido se repete em até três Stops, caso o cliente tenha descartado algum. O aviso de que a etapa pode ser rotacionada também aparece em até três Stops, contando só os Stops que o mostram (não os que o próprio PATHOS continuou); as repetições vão só para o usuário e nunca bloqueiam nem continuam o agente. Uma sucessora não rotaciona de novo a revisão que retomou: precisa de um handoff mais novo, e o contexto dela só conta depois que cresce além do próprio início.

## Primeiros passos

Use Node.js 24 e Git. O exemplo usa dados sintéticos num banco local separado. Um teste comprova que o checkpoint foi recuperado após uma interrupção no build de bancada. O próximo chat ainda precisa verificar o reinício pelo atalho.

### Shells POSIX

```sh
git clone https://github.com/maxkle1nz/pathos.git
cd pathos
export PATHOS_MEMORY_HOME="$PWD/.pathos/lighthouse-checkpoint-demo"
cd docs/examples
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
node ../../bin/pathos.mjs memory show checkpoint-interruption
```

### PowerShell

```powershell
git clone https://github.com/maxkle1nz/pathos.git
Set-Location pathos
$env:PATHOS_MEMORY_HOME = Join-Path $PWD '.pathos/lighthouse-checkpoint-demo'
Set-Location docs/examples
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
node ../../bin/pathos.mjs memory show checkpoint-interruption
```

O `resume` retorna a visão do projeto. Com `--mission` e `--stage`, ele devolve a etapa exata, sua revisão vigente, o teste vinculado e uma proposta de próxima ação. Experimente rodar a retomada em outro chat. Abra a prova e confira o build antes de aplicar o resultado.

## Instalação

O CLI funciona direto com Node.js. Na pasta do projeto, use `node /caminho/absoluto/pathos/bin/pathos.mjs` e cadastre o projeto com `memory init <project>`. Em outro terminal, deixe `PATHOS_MEMORY_HOME` sem o valor usado na demonstração para trabalhar com o catálogo local padrão.

Para ensinar o fluxo ao cliente, copie o conteúdo de `skill/` para `~/.codex/skills/pathos` no Codex ou `~/.claude/skills/pathos` no Claude Code. Depois, confira a prévia e aplique o hook do cliente que você usa. Rode o instalador a partir da cópia instalada: o hook chama o `memory-hook.mjs` da pasta de onde o instalador rodou, então um instalador rodado no checkout prende todas as sessões ao checkout, e não à cópia que você atualiza.

```sh
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --preview
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --apply
node ~/.codex/skills/pathos/bin/memory-install.mjs claude --preview
node ~/.codex/skills/pathos/bin/memory-install.mjs claude --apply
```

Para chamar `pathos` direto no cmd, no PowerShell, no Git Bash e nos shells de agentes, acrescente `--shim-dir <pasta>` a uma execução com `--apply`. O instalador grava nessa pasta o `pathos.cmd` e um script POSIX `pathos` sem extensão, os dois apontando para o `pathos.mjs` instalado. Coloque essa pasta no `PATH` do usuário (o Git Bash e os subagentes herdam); sem isso, o shell responde `command not found` e a saída é `node <caminho>/bin/pathos.mjs`. A mesma execução grava também os atalhos `agy` e `agy.cmd`, que chamam o `agy.py` vendorizado com o Python encontrado (`py -3`, `python3` ou `python`); o `pathos agent doctor` avisa quando o `agy` não está no `PATH` e mostra este comando como conserto.

O script do Git Bash preserva argumentos entre aspas e repassa caminhos POSIX tal como foram digitados.

```sh
node ~/.codex/skills/pathos/bin/memory-install.mjs codex --apply --shim-dir ~/bin
```

Para atualizar, faça `git pull` no checkout e copie `skill/` de novo sobre as pastas instaladas. Os hooks usam a versão nova a partir da próxima sessão.

Habilite o hook pelo fluxo de confiança do cliente e confirme que o próximo chat recebe o checkpoint. O instalador também aceita `antigravity`. Para reverter, remova as entradas do PATHOS ou restaure o backup do instalador se a configuração não tiver mudado desde então. Os comandos manuais funcionam com os hooks desligados. [Guia de configuração e comandos](skill/references/continuous-memory.md)

## No dia a dia

1. **Comece ou retome.** Leia `memory resume`. Quando houver um handoff, consulte a missão e a etapa específicas.
2. **Registre o marco.** Grave o resultado do teste com `memory record`. Inclua escopo, ambiente, build e artefato. Guarde os acordos de trabalho e critérios de aceite em `PATHOS.md`.
3. **Deixe a primeira ação.** Use `memory checkpoint` quando houver mudança relevante, na passagem de trabalho ou antes de compactar uma sessão longa. O checkpoint pode apontar para a revisão de um teste e indicar o que fazer se a prova estiver indisponível.
4. **Continue em outro cliente.** Dê um ID próprio para cada etapa que possa avançar de forma independente. Ao atualizar a mesma etapa, use a revisão que você leu. Um conflito nessa revisão ainda permite consultar outras etapas.

O próximo agente precisa abrir a prova antes de se apoiar nela. Um arquivo presente pode estar desatualizado ou ter mudado no mesmo caminho. Um resultado de teste ou próximo passo vale dentro do escopo registrado. A autorização para publicar ou implantar precisa vir do responsável pela ação.

### Proponha registros de memória

Rode `pathos memory propose --file excerpt.txt` para revisar localmente o trecho validado e seu hash. Acrescente `--response proposals.json` para testar com um arquivo de resposta offline. Para chamar o Cerebras, passe o hash revisado com `--send-reviewed`, um `--model`, as duas tarifas por milhão de tokens e um teto em `--max-usd`. O padrão é de 8.000 tokens de saída. Use `--max-output` para ajustar esse limite, inclusive quando o provedor retornar conteúdo vazio por ter atingido o teto.

O comando retorna propostas pendentes dos tipos `decision`, `test`, `pending`, `next` e `idea`, cada uma apoiada por uma citação literal. Ele verifica as primeiras 32 candidatas e informa quantas eram inválidas e quantas excederam o limite. Veja as opções e o formato do arquivo de teste no [manual de campo](skill/PATHOS.md#propose-memory-entries).

### Norte do projeto

`pathos memory norte [--project <slug>]` mostra o norte do projeto e o norte do usuário, com data e origem. A retomada geral com `pathos memory resume` abre com o norte do projeto e orienta o agente a pedir a frase ao usuário quando ela estiver ausente.

`pathos memory norte set "<frase literal do usuário>" [--project <slug>]` registra a frase escrita ou confirmada pelo usuário. Use `--vision "<texto>"`, `--proven "<texto>"` ou repita `--non-claim "<texto>"` para registrar a visão, os resultados comprovados e as afirmações a evitar. Cada edição preserva a revisão anterior em `pathos memory show norte`. O Panorama lê a mesma decisão ativa.

### Feche uma sessão

```sh
pathos session close --next "Open the test log"
pathos session close --next "Open the test log" --dry-run
```

O comando grava `.agent/FECHAMENTO-<AAAAMMDD>.md` na raiz do worktree. O arquivo reúne o estado do Git, as decisões ativas de hoje, os achados abertos, as missões registradas, o histórico local de commits do dia (incluindo PRs mesclados) e os próximos passos. O checkpoint guarda a primeira ação. Use `--summary`, `--mission` e `--stage` para descrever um handoff específico e repita `--next` para incluir mais ações.

Use `--project` para escolher um projeto cadastrado e `--client` ou `--session` para selecionar a fonte da amostra de uso nativo. Informe observações verificadas com uma ou mais opções `--ficha-line`, ou use o comando de ficha mostrado no fechamento. Repetir o mesmo fechamento reaproveita o handoff, o checkpoint, a ficha idêntica e a amostra para aquela sessão nativa. Um handoff que mudou no mesmo dia recebe um sufixo numérico. O `--dry-run` mostra as etapas e o Markdown sem gravar. Se uma etapa falhar, o comando tenta as demais e termina com código diferente de zero. Com o catálogo em modo somente leitura, a amostra fica na fila até a próxima gravação.

Rode `pathos memory resume --mission lighthouse/session --stage session-close` para localizar a etapa padrão do projeto `lighthouse`. No JSON do checkpoint, `proof` recebe o UUID da revisão de teste retornado por `memory record`. Para usar um arquivo local como handoff, preencha `evidence.label`, `evidence.path` e `ifUnavailable`.

## O que o PATHOS registra

```mermaid
flowchart LR
    Guide["PATHOS.md"] --> Chat["Agent / Agente"]
    Chat -->|"record / checkpoint"| CLI["PATHOS CLI"]
    CLI --> DB[("Local SQLite / SQLite local")]
    DB -->|"resume"| CLI
    CLI --> Hooks["Hooks"]
    Hooks --> Chat
    CLI -->|"reviewed export / exportação revisada"| Transfer["JSON"]
```

- **Guia do projeto.** Guarde objetivos, preferências de trabalho e padrão de prova em `PATHOS.md`. No cadastro, o arquivo pode entrar como referência ainda sem verificação. Comece pelo [modelo de handoff](skill/references/pathos-handoff-template.md).
- **Registros de trabalho.** Decisões, resultados de testes, pendências e próximos passos ficam no SQLite local. O checkpoint de uma etapa pode apontar para a revisão de um teste. A visão geral tem limite de cerca de 8 KB.
- **Revisões e trabalho paralelo.** Reimportar um evento é idempotente. Um pai explícito cria uma revisão. Duas revisões incompatíveis do mesmo pai ficam visíveis até a resolução com `memory resolve`. Worktrees compartilham o projeto pelo diretório comum do Git. Testes em ambientes diferentes mantêm resultados próprios.
- **Provas e transferência.** A exportação JSON revisada leva os registros portáteis. No destino, cadastre o mesmo ID de projeto antes de importar. A prova armazenada só na origem aparece como indisponível. Pacotes com checkpoints usam a versão 2 e exigem o CLI atualizado.

No diretório do exemplo, gere a prévia, revise o conteúdo e só então grave um novo arquivo de exportação:

```sh
node ../../bin/pathos.mjs memory export
node ../../bin/pathos.mjs memory export --out ../../.pathos/lighthouse-transfer.json --reviewed
```

Use `memory import --file <bundle>` no projeto de destino. Veja os [comandos e contratos da memória](skill/references/continuous-memory.md) e a [implementação em SQLite](skill/bin/memory.mjs).

## Telemetria e PATHOS PANNEL

`pathos usage pace [--client claude|codex|antigravity] [--json]` compara a cota usada com o tempo decorrido em cada janela de cinco horas ou semanal (`schema: "pathos-usage-pace-v1"`) e diz se há folga, se está no ritmo ou se vai estourar antes de renovar (com a hora, e o dia quando não for hoje); com menos de 10% da janela decorridos, diz que é cedo para projetar. Cobre também o Antigravity e imprime `cota baixa: <motor> X%` quando algum motor tem menos de 15% restantes (`pathos usage models` mostra o mesmo aviso). A statusline do Claude mostra a marca `estoura ~HH:MM` apenas quando uma janela deve acabar antes da renovação. Cada conta Claude e Codex do pool ganha linhas próprias (`accounts` no JSON); conta sem leitura em cache aparece como `sem leitura`.

```sh
pathos usage pace
pathos usage pace --client claude --json
```

`pathos usage sample opening` lê a telemetria nativa do cliente em um marco. O Codex pode identificar o chat atual por `CODEX_THREAD_ID`. Para um registro específico, use `--client` e `--session`. Compare deltas dentro da mesma sessão. Entrada, cache lido, cache gravado e saída ficam separados. Raciocínio faz parte da saída. Contexto mede a ocupação da janela, e a cota vem do limite de conta informado pelo cliente.

Se você omitir o marco, `pathos usage sample` usa a hora local no formato `sample-HHMM` e emite um aviso. Se o SQLite estiver em modo somente leitura, o PATHOS coloca a amostra na pasta `pending` do catálogo ou na pasta temporária do sistema. A próxima gravação bem-sucedida nesse catálogo incorpora as amostras da fila.

Para relatórios consolidados de tokens e custo equivalente em API entre Claude Code, Codex e Antigravity, passe um modo (`--daily`, `--weekly`, `--monthly`, `--session` ou `--blocks`) com `--since`, `--until`, `--client` e `--json` opcionais (`schema: "pathos-usage-report-v1"`). As estimativas em dólar usam o [catálogo multi-cliente de tarifas](skill/references/usage-rates.json) e o [catálogo da API OpenAI](skill/references/openai-rates.json) (sobrescrevíveis via `PATHOS_USAGE_RATES`), enquanto `pathos usage report` sem flags continua listando os marcos salvos no SQLite. Modelos sem tarifa aparecem explicitamente como `"sem tarifa"`. Os modos leem todas as contas Claude e Codex do pool mais a pasta padrão; sessão copiada entre contas pelo pool conta uma vez só (Claude pelo ID da mensagem, Codex por sessão e evento), e a tabela `Por conta (principal vs subagente)` (`accounts` e `agents` no JSON) separa subagentes da sessão principal e marca conta sem pasta de sessões como `sem leitura`. No Codex, o cálculo considera modelo, modalidade e faixa de contexto, associando compactações uma única vez pelo ID de resposta. Veja o [cálculo do Codex](skill/bin/usage-codex.mjs), o [motor de relatórios](skill/bin/usage-report.mjs) e o [formato da amostra](skill/references/continuous-memory.md).

Para escolher um modelo pelo custo e pela tarefa, rode `pathos usage models [--client claude|codex|antigravity] [--task <palavra>] [--all] [--json]` (`schema: "pathos-usage-models-v1"`). Ele lista cada modelo atual com sua linha, o preço padrão por 1M de tokens de entrada e saída e a função indicada, do mais barato ao mais caro.

![Saída de terminal do pathos usage models --task summary: tabela de cliente, modelo, linha, preço por milhão de tokens de entrada e saída e uso indicado, do mais barato ao mais caro.](docs/images/usage-models.svg)

Para atualizar tarifas pelo catálogo público do LiteLLM sem sobrescrever `line` nem `bestFor`, rode `pathos usage rates update [--dry-run] [--json] [--source <url|arquivo>]`.

```sh
pathos usage report --daily --since 20261201
pathos usage report --session --last 10 --json
pathos usage report --blocks --active
```

O painel no navegador mostra os marcos salvos. O **PATHOS PANNEL** é o navegador de sessões e rodadas no Windows x64. Na raiz do repositório, com Tkinter disponível:

```powershell
Set-Location windows
python -m pip install -r requirements.txt
python painel.pyw
```

Selecione Codex, uma sessão e uma rodada. A conferência mostra o relatório histórico, os tokens nativos, os tokens separados de compactação e o saldo daquela rodada.

![PATHOS PANNEL com sessão sintética do Codex e conciliação por rodada](docs/pathos-pannel-example.png)

### Panorama

`pathos panorama` imprime um resumo enxuto e somente leitura (<= 1.200 bytes, texto puro) com a etapa da missão, decisões pendentes do usuário, sessões ativas (Claude, Codex e Antigravity), últimas entregas e alertas de cota (`> 80%` ou sem leitura). Use `--json` para o modelo estruturado, `serve [--port 4317]` para o painel local em loopback (`/`, `/data.json`, `/agentes.json`, `/trilho`, `/config.json`) ou `--html --out <arquivo>` para gerar um HTML estático. O painel tem a aba Consumo (gasto por dia, sessão e cliente, lido de `pathos usage report`), uma página de ajustes e textos em pt-BR e en. O Panorama nunca altera o SQLite nem o estado da memória; a única gravação é o próprio arquivo de ajustes (`POST /config.json`, só da mesma origem), em `%APPDATA%/pathos-panorama/config.json` ou no caminho de `PANORAMA_CONFIG`.

```sh
pathos panorama
pathos panorama --json
pathos panorama serve --port 4317
pathos panorama --html --out .pathos/panorama.html
```

### Catálogo de projetos

`pathos projects list [--json]` é uma visão somente leitura do catálogo de memória (abre em modo leitura, nunca escreve no `state.sqlite`). Cada projeto matriculado sai como `{slug, roots[], enrolled, lastEventAt, records}`: onde ele mora (o checkout principal e os apelidos de workspace anexados), quando registrou o último evento e quantos registros vigentes tem. O Panorama e outras telas de estado usam o comando, junto com uma busca de projeto por pasta que resolve cada pasta (ou worktree) distinta com git uma única vez, para decidir a que projeto uma sessão pertence.

```sh
pathos projects list --json
```

### Fila de revisão (inbox)

`pathos inbox` mantém uma fila única no SQLite local (`schema: "pathos-inbox-v1"`) para o que depende de teste, decisão ou revisão humana (`--kind test|decide|review`), ordenada do mais antigo ao mais novo e exibida no Panorama em **Precisa de você** (`/data.json` e `pathos panorama --json`). `open <id>` abre arquivos e URLs com o abridor do sistema (`start`/`open`/`xdg-open`), enquanto alvos que são comandos são apenas mostrados e nunca executados.

```sh
pathos inbox add --title "Check new build" --project demo --kind test --open build.log
pathos inbox list --project demo --json
pathos inbox open inb-1
pathos inbox done inb-1 --note "Verified locally"
```

### Guarda de comandos destrutivos

`pathos guard check "<comando>" [--worktree <dir>] [--json]` classifica o texto de um comando sem executá-lo e responde `ok` ou `warn` com a regra e a forma certa. Na fase 1 só avisa e sai sempre com 0. Apagamento recursivo (`rm -r`, `Remove-Item -Recurse`, `rmdir /s`, `shutil.rmtree` em `python -c`, `git worktree remove --force`) gera aviso quando o alvo passa por junção ou symlink, contém uma, fica fora do worktree (padrão: raiz Git da pasta atual) ou dentro de caminho protegido; `git clean -x`, `taskkill /IM` ou `/FI`, `pkill -f`, `killall` e `Stop-Process -Name` geram aviso sempre. Os caminhos protegidos padrão são `.toolchain`, `tc-*`, pastas de backup, o perfil do usuário e o catálogo do PATHOS; `pathos guard paths add|remove|list` mantém a lista do usuário num JSON no home do PATHOS. O `pool run` acrescenta ao prompt de cada missão um bloco curto com o que o agente pode apagar ou matar.

O check acompanha `cd`, `Set-Location` e `pushd` dentro do comando (um `cd` para outro repositório faz dele o worktree, a menos que `--worktree` tenha sido dado), traduz caminhos do Git Bash como `/d/...` e `/tmp`, resolve variáveis definidas antes no mesmo comando (inclusive `$(mktemp)`), trata a pasta temporária do sistema como rascunho e ignora o corpo de heredocs. `pkill -f` ou `killall` com padrão literal estreito (uma palavra específica mais porta ou arquivo) vira só nota. Quando o comando executa um script em arquivo (`python x.py`, `node x.mjs`, `bash x.sh`, `pwsh -File x.ps1`, `cmd /c x.bat`, `x.ps1` ou um heredoc em `python -`), a guarda lê o arquivo sem executá-lo e olha só as linhas de risco (`rmtree`, `rm -rf` em `subprocess`/`execSync`, `Remove-Item -Recurse`, `rmSync` com `recursive`, `unlink` em laço, `git clean -x`, kill amplo). Cada alvo é classificado como constante, derivado do repositório, argumento ou dinâmico. Só a confiança alta avisa: alvo constante que falha nas regras acima, ou pasta em que o próprio script cria junção ou symlink e depois apaga recursivamente, com o repositório tendo links (o padrão que já apagou uma toolchain). Achados de confiança média e baixa são notas e nunca mudam o veredito. A varredura fica em cache pelo hash do arquivo em `<home do PATHOS>/guard/cache` (`PATHOS_GUARD_CACHE=0` desliga o cache em disco). Scripts de `npm`/`pnpm`/`yarn` e receitas de `make` ainda não são lidos.

Rascunho do agente fora do worktree (pastas `mb-*`, `tmp-*`, `scratch`/`scratchpad`, um `tmp` na raiz do disco ou a pasta temporária do sistema) vira só nota, a menos que a pasta `mb-*`/`tmp-*` seja um repositório. Variáveis de laço (`for d in a b`, `foreach($c in 'a','b')`) se expandem em cada valor listado. Remover links sem seguir antes, no mesmo comando (`rmdir <link>` sem `/s`, `unlink`, `fsutil reparsepoint delete` ou uma listagem `ReparsePoint` passada a `[IO.Directory]::Delete`), transforma o `contains-link` correspondente em nota. Script chamado com `--help` ou `-h` não é lido. `pathos guard report --log <arquivo> [--cwd <dir>] [--worktree <dir>] [--agent <nome>] [--project <slug>] [--dry-run] [--json]` lê o log de um agente (Codex `--json`, Claude `stream-json` ou transcrição), classifica cada comando de shell e grava no `pathos inbox` cada aviso alto como item `review`, com regra, agente, pasta e comando. O `pool run` faz o mesmo ao fim de cada tentativa quando o filho imprime um stream JSON (`PATHOS_GUARD_INBOX=0` desliga). Só avisa o delegador; nada é bloqueado. Saída de agente em texto puro não traz os comandos, então não é checada.

### Comandos de apoio

`pathos status [--json]` lê o estado do projeto da pasta atual. `pathos handoff --write docs/PATHOS.md` grava o arquivo de handoff para o próximo chat. `pathos next-prompt prepare --client claude|codex --transcript <caminho>` monta um payload revisado do próximo prompt (menos de 12 KB, sem caminhos privados) depois de uma resposta completa. `pathos custodian scan --dry-run` faz o inventário de restos de sessão e artefatos não versionados, `custodian backup` guarda uma cópia sanitizada e `custodian clean --dry-run` mostra o que `custodian clean --apply --yes` moveria para `.pathos/trash`; nada é apagado. `pathos credentials status <provedor>` e `credentials set <provedor> --clipboard|--stdin` cuidam das chaves de provedor fora do catálogo. `pathos panorama serve` e `pathos statusline` alimentam o painel local e a linha de status do Claude Code.

### Papel de delegador e achados

`pathos role set delegador [--project <slug>] [--session <id>] [--client claude|codex|agy]` grava no catálogo quem delega em cada projeto agora; `role list` e `role clear` leem e removem. O papel expira 24 h depois da última renovação, e o SessionStart da mesma sessão (ou do mesmo cliente, quando não houve sessão) num projeto cadastrado renova o papel. `pathos found "<texto>" --severity baixa|media|alta` registra algo que um agente achou fora da missão (`--project` vem do projeto da pasta atual e pode apontar outro; `--file <caminho[:linha]>`, `--mission <id>`, `--from <agente>`). Texto e arquivo são só dados: nada é aberto nem executado, e arquivo inexistente vira texto. Cada missão aceita no máximo 5 achados e um texto aberto não se repete; o `pool run --mission` passa a missão como `PATHOS_MISSION`. Severidade `alta` também abre um item `review` no inbox do projeto destino, sem alvo para abrir. `found list [--project] [--mission] [--open]` lista, `found triage <id> missao|issue|descartar` fecha (com o item do inbox ligado), o `mission done` mostra `achados: N` com os altos, e o `memory resume` e o SessionStart mostram os achados abertos do projeto, mais altos primeiro, em no máximo 5 linhas. As regras de agente (`pathos pool rules init`, texto em `skill/references/agent-rules.md`) mandam registrar e voltar à missão.

```sh
pathos role set delegador --project demo --client claude
pathos found "build breaks without VITE_BASE" --severity alta --project demo --file vite.config.ts:12
pathos found list --project demo --open
pathos found triage fnd-1 issue
pathos found triage fnd-2 resolvido --ref '#83'
```

`pathos tell <projeto> "<texto>" [--from <agente>] [--to <cliente>] [--urgent]` deixa um recado no catálogo do projeto destino. Sem `--to`, qualquer cliente do projeto exceto o remetente pode agir sobre ele; com `--to`, apenas o cliente indicado. `--from` é um rótulo de exibição. A CLI detecta o cliente (ou usa `cli`); use `--client <cliente>` ou `PATHOS_TELL_CLIENT` para rótulos como `hermes` e `codex-delegator`.

- `pathos tell list [--project <slug>|--all]` mostra seus recados abertos sem marcá-los como lidos. Use `--history --json` para consultar enviados, resolvidos, respostas, autores das transições e horários no catálogo local. O endereçamento serve para roteamento, não para controle de acesso.
- `pathos tell read <id>` muda de `novo` para `lido` e preserva quem leu primeiro. `pathos tell done <id> [--note "<resposta>"]` muda para `resolvido` e registra quem resolveu; resolver um recado novo também o marca como lido. Recados antigos já encerrados continuam fechados. Recados e respostas passam pela checagem de segredos; trate-os como dados de colegas, nunca como ordens.
- O SessionStart e o `pathos memory resume` geral mostram apenas a contagem de não lidos e até cinco IDs mais recentes. A barra do Claude mostra `✉ N` quando há não lidos. Urgentes ainda não lidos depois de quatro horas são destacados em `tell list` e na barra como `✉! atrasados/total` (um número só se todos estiverem atrasados). Defina `PATHOS_TELL_URGENT_HOURS` com um número positivo para alterar o limite.

Use `resolvido --ref <commit|PR>` para um achado corrigido (vale também depois de `missao` ou `issue`, não depois de `descartar`): a referência é um SHA de commit com pelo menos sete dígitos hexadecimais, um número de PR como `#83` ou uma URL de PR. Ele continua no `found list` com a referência, mas sai dos achados abertos e dos mapas reconstruídos.

### System Map

Gere um mapa local dos repositórios Git de uma pasta e de suas worktrees registradas. O mapa agrupa linhas de trabalho pelos commits raiz e mostra os arquivos rastreados no tronco, as linhas alteradas em 30 dias e as co-mudanças em commits que não são merges. O `.pathos/map.yml` opcional declara papéis de projeto e unidade, ramos de destino e o ref upstream usado para identificar arquivos herdados e novos. As consultas Git têm um limite de tempo por repositório e registram pontos cegos. O mapa fica no catálogo local do PATHOS.

```sh
pathos map build --root . --manifest .pathos/map.yml --project demo
pathos map show --project demo
pathos map context --files src/main.c,tools/build.sh --budget 800 --project demo
pathos map since v1.0 --until 2026-12-09 --budget 800 --project demo
```

`build --json` expõe o mapa completo. `show` resume o mapa salvo. `context` cruza co-mudanças, achados e decisões por caminho de arquivo e consulta os HEADs correspondentes para checar defasagem. Com `privacidade: privado`, as saídas omitem caminhos absolutos.

O mapa informa arquivos rastreados na árvore de trabalho, linhas e bytes por extensão, no total e por unidade. Extratores heurísticos listam funções, tipos nomeados e includes de C/H, e títulos e links de Markdown. Outros textos e binários são apenas contados; arquivos ilegíveis e falhas de extração são informados. O resultado não é um índice de compilador.

`since` lê commits sem merges nas linhas vivas do último mapa, conta SHAs compartilhados uma vez e agrupa as mudanças por unidade. Use refs Git ou datas em UTC para delimitar o intervalo. O relatório inclui fechamentos de missão, decisões e achados datados do catálogo local. Refs ausentes e defasagem aparecem como avisos. `--budget` limita os detalhes em texto e preserva os totais, e `--json` retorna o relatório completo. Com um mapa disponível, o SessionStart pode exibir uma contagem curta desde o último fechamento registrado.

## Limites conhecidos

| Cliente | Integração verificada |
| --- | --- |
| Codex Desktop no Windows | Abertura real, retomada após compactação e amostra nativa. Conciliação de sessão e rodada verificada no painel Windows. |
| Claude Code no Windows | Checkpoint de abertura verificado ao vivo numa configuração de teste separada. Saída de pré-compactação testada com dados sintéticos. |
| Antigravity | Checkpoint de abertura recebido numa execução real. Resposta completa e leitura de uso na mesma rodada ainda pendentes. Contratos de saída dos hooks testados com dados sintéticos. |
| macOS | O CLI portátil e o fluxo manual estão disponíveis. Transferência do PATHOS e ensaio dos hooks num Mac ainda pendentes. |

O painel Windows lista Codex e Claude Code. A conciliação por rodada acima se aplica ao Codex. O CLI também lê a telemetria compatível do Antigravity. Os esquemas e hooks dos clientes podem mudar. Confirme a retomada num chat novo antes de depender de um hook automático. Se um hook falhar, o último checkpoint válido continua acessível pelo CLI.

## Privacidade e o que fica local

- **Na sua máquina.** O catálogo, as decisões, as promessas, os checkpoints, as amostras de uso e as fichas de sintonia ficam num SQLite local. O PATHOS lê os logs nativos de consumo que os clientes já gravam e não os envia a lugar nenhum. O painel no navegador escuta apenas em loopback.
- **O que usa a rede.** A passada de sintonia dos hooks, o `memory propose`, o `memory assist` e o `next-prompt` mandam trechos de transcrição ou de registros para o Cerebras, e só quando há uma chave do Cerebras configurada. Sem chave, eles não fazem nada. O custo de cada chamada fica registrado localmente. O `memory assist` e o `next-prompt` também exigem o hash do trecho que você revisou. O `pathos agent` entrega o seu prompt ao Antigravity, que o executa no seu plano.
- **Credenciais.** No Windows, `pathos credentials set cerebras --clipboard` guarda a chave com proteção DPAPI por usuário, fora do catálogo do projeto.
- **Transferências.** Exportações revisadas levam registros estruturados e omitem logs nativos de consumo e caminhos locais de evidência. Confira a prévia antes de transferir. Mantenha segredos e transcrições completas fora dos registros.

## Segurança

Veja a [política de segurança](SECURITY.md) e a [configuração da credencial e do extrator](skill/references/continuous-memory.md). O Custodian começa pelo inventário: rode `custodian scan --dry-run` e confira os caminhos antes que uma aplicação explícita mova artefatos para um arquivo local, com recibo. Veja o [procedimento do Custodian](skill/SKILL.md).

## Repositório e contribuição

| Local | Responsabilidade |
| --- | --- |
| [`skill/`](skill/) | Skill, runtime, instalador de hooks, referências e testes |
| [`bin/`](bin/) | Comando de entrada público do CLI |
| [`windows/`](windows/) | Painel Windows e comparação por rodada |
| [`docs/examples/`](docs/examples/) | Registros e prova sintéticos do início rápido |
| [`src/`](src/) | Site público |

Antes de abrir um PR, rode `npm run lint:docs`, `npm run test:cli`, `node --test skill/test/*.test.mjs`, `python -m unittest skill/agy/tests/test_offline.py`, `npm run build` e `node scripts/check-pr.mjs --base origin/main`, mantendo `README.md` e `README.pt-BR.md` em sincronia. Registre no modelo de PR o ambiente e o resultado observado (inclusive os testes pulados). Veja o [guia de contribuição](CONTRIBUTING.md), o [site do projeto](https://maxkle1nz.github.io/pathos/) e a [licença MIT](LICENSE).
