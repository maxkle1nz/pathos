[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

![PATHOS · Seus agentes mudam. O projeto continua.](docs/images/hero-pt.svg)

**Coordene uma equipe de agentes de IA sem passar o dia levando recados de um chat para outro.**

O Claude está mexendo no código. O Codex precisa saber quando já pode revisar a mudança. Foi num terceiro chat que vocês decidiram o que a entrega precisa cumprir. Quem vai juntar tudo isso?

O PATHOS dá aos agentes um catálogo local compartilhado. Você define o objetivo e os limites. Um agente coordenador divide o trabalho, confere as provas e traz para você as decisões que ainda dependem do seu julgamento. Consulte o que mudou, quem está esperando e quanto trabalho a entrega consumiu, conforme as medições disponíveis.

[Experimentar sem instalar](#primeiros-passos) · [Instalar](#instalação) · [Ver os números](#piloto) · [Guia de operações](docs/guide.pt-BR.md) · [Manual dos agentes](skill/PATHOS.md) · [MIT](LICENSE)

**Experimente agora, sem conta de IA.** Com Node.js 24 e Git, abra a pasta extraída do PATHOS e peça duas coisas de uma vez.

```sh
node bin/pathos.mjs mission plan --light --line "Compute SHA256 of package.json" --line "Explain README.md"
```

Procure `"local":1` e `"pending":1`. O computador calculou o hash do arquivo. Só a explicação do README ficou para um agente. O plano termina aqui, sem chamar um modelo.

## Comece com uma conta do Claude

![Um perfil Claude, contas separadas para os agentes e conexões com outros clientes](docs/images/accounts-pt.svg)

| O que você tem | Como dá para trabalhar |
| --- | --- |
| **Uma assinatura do Claude Code com login OAuth** | Uma conta basta. Retome decisões, use o N1ND para conferir arquivos e mantenha uma área com o Specialist. O Guard pode avisar sobre comandos arriscados. Em perfis compatíveis com credenciais em arquivo, a barra de status pode mostrar a cota do plano antes da primeira resposta. |
| **Duas contas do Claude** | Mantenha seu perfil sob controle manual. Dê ao agente que trabalha em segundo plano um login separado, regras próprias e uma pasta de trabalho. Confira o relatório dele no seu chat. |
| **Três contas do Claude** | Deixe uma para você, uma para as tarefas do dia a dia e uma de reserva. O **pool** considera a cota disponível e dá preferência às assinaturas regulares antes de recorrer à reserva. |
| **Também usa o Codex?** | Tanto o Codex quanto o Claude Code podem coordenar. Por exemplo, o Codex assume a preparação da versão, passa uma tarefa delimitada ao Claude e confere a alteração na volta. Os dois aceitam perfis isolados no pool. |
| **Usa o Antigravity?** | Pela ponte `agy`, o coordenador consulta a cota, inicia uma tarefa autorizada e acompanha a conversa e o relatório com `pathos agent`. |
| **Trabalha com o Hermes?** | O Hermes é outro cliente de agentes. Seu hook tem configuração própria e pode sugerir de onde retomar. Hermes e Antigravity têm integrações separadas da rotação de contas do pool. |

**E se a cota acabar?** Em tarefas de segundo plano, o pool pode tentar outra conta elegível do mesmo cliente e retomar pelo arquivo da sessão. Se esse arquivo faltar e a missão estiver registrada, pode recorrer ao resumo de passagem. Em um chat interativo, abra uma nova sessão com `pathos mission handoff`. O uso de API paga exige autorização à parte.

[Configurar perfis](docs/install.md) · [Planejar e alternar contas](docs/guide.pt-BR.md) · [Conhecer a ponte agy](skill/agy/VENDORED.md)

## Uma missão dentro do próprio PATHOS

**Com 52% do contexto ocupado, o agente deve retomar a sessão ou compactá-la?** Fizemos a mesma pergunta duas vezes ao testar o código do PATHOS que orienta essa escolha. Os dados de entrada eram idênticos. A resposta correta mudou.

![Da decisão ao aceite, com mapa do sistema, trabalho local, distribuição e revisão](docs/images/mission-pt.svg)

Para reproduzir a mudança sem tocar no produto, usamos uma cópia de teste chamada `router.mjs`. Os limites abaixo pertencem ao ensaio. O desenho mostra como as peças se conectam no projeto.

1. **Definimos o critério de aceite.** Cada agente deveria devolver apenas um valor obtido do código de roteamento. A primeira resposta foi `resume`. Nesse exemplo, o código começava a considerar a compactação a partir de 61%.
2. **Deixamos a contagem com o computador.** Uma das quatro perguntas pedia o tamanho de `router.mjs`. Na estratégia combinada, o N1ND contou 42 linhas localmente. O modelo ficou com as perguntas sobre o comportamento do código.
3. **Mudamos a fonte.** Baixamos o limite para 47%, registramos um novo checkpoint no Specialist e abrimos uma sessão com o código atualizado. Com os mesmos 52% de contexto, a resposta passou a ser `compact`.
4. **Conferimos o revisor também.** As 20 respostas finais dessa estratégia batiam com o gabarito. A revisão estrita dos lotes liberou só 11. Ao repetir a comparação localmente, identificamos problemas de formatação e erros do próprio revisor.

Para respostas exatas, o PATHOS também oferece uma verificação local. Se houver um gabarito independente, o coordenador pode registrar os hashes da pergunta e da resposta esperada **antes** da leitura. O Specialist confere a resposta contra essa referência e a prova vigente. Em outro ensaio, recusou tanto um gabarito propositalmente errado quanto um recibo adulterado. O restante da missão ainda exige revisão.

## Como a equipe trabalha

| Quando você precisa… | O que o coordenador e a equipe podem fazer |
| --- | --- |
| **Manter uma decisão entre chats** | Defina o norte com `pathos memory norte set` e registre decisões, compromissos e um checkpoint por etapa. O próximo agente abre a prova ou segue a instrução de recuperação se ela faltar. Revisões conflitantes ficam disponíveis para conferência. |
| **Preservar seu jeito de trabalhar** | A **Sintonia** guarda preferências pessoais e por projeto. Uma delas pode ser “me mostre as alterações antes de publicar”. Com o Cerebras configurado, o **Headlight** pode extrair compromissos e sugerir ajustes de preferência a partir de trechos das conversas. Confira o que ele captou. |
| **Medir o alcance de uma mudança** | O **System Map** liga arquivos, funções de cada módulo, importações e dependentes. Confira caminhos dinâmicos à parte. Em projetos que mantêm o **OVERLOOK**, `pathos map overlook` compara a última rodada com o número da entrega. Leia os dois registros para conferir o conteúdo. |
| **Coordenar sem repassar recados** | O **Specialist** reúne responsável, provas, dependências e próxima ação de cada área. Os agentes trocam mensagens e combinam reservas de arquivos. Coordenadores usam `pathos tell` entre projetos, `pathos inbox` para revisões e `pathos found` para achados fora da missão. O recado aguarda a próxima consulta do destinatário. |
| **Controlar o orçamento** | O coordenador define limites de chamadas e tokens, reserva capacidade e compara o que reservou com o consumo medido. O `pathos mission plan` ajuda a escolher a conta. O coordenador decide se despacha o trabalho. |
| **Aceitar uma build** | A execução terminada continua sem verificação. O `pathos mission verify` liga a execução arquivada e o commit final a um teste aprovado e a um arquivo local de prova. A decisão de publicar continua com você. |
| **Proteger a pasta de trabalho** | O **Guard** avisa sobre comandos arriscados, como uma remoção que atravessa um link de diretório. O aviso não bloqueia a execução. O **Custodian** lista sobras com `pathos custodian scan --dry-run`. Confira os caminhos antes de autorizar o envio à lixeira local. |

## Deixe para a IA só o que exige análise

![O N1ND resolve o cálculo local e o L1GHT mostra o que falta responder](docs/images/reuse-pt.svg)

Peça o hash de `package.json` e uma explicação do README. O **N1ND** pode calcular o hash localmente e anexar o recibo. O **L1GHT** mostra no plano qual pergunta sobrou. Confira a prova e, se quiser, passe a explicação ao agente.

O mesmo vale na hora de escrever. Monte trechos aprovados por referência, peça ao agente o parágrafo que falta e confira o resultado com as fontes. Se uma fonte mudar, valide o plano novamente antes de usá-lo.

**Experimente com código.** No [exemplo de montagem](docs/n1nd/GUIA.md), a instrução cabe em uma linha, mesmo quando o trecho reaproveitado cresce.

~~~text
src.py   →   linhas 1 a 2   →   novo.py
~~~

O N1ND criou o arquivo a partir da referência. Conferimos os bytes e o SHA-256 dos dois arquivos. Depois, executamos a função copiada e confirmamos que `soma(2, 3)` devolveu `5`. São duas perguntas diferentes. O trecho chegou intacto? Ele funciona no destino?

[Experimentar um plano misto](#reaproveite-trabalho-com-o-n1nd) · [Conhecer o N1ND](docs/n1nd/README.md)

## Uma mudança de versão, três manuais em dia

![Uma fonte aprovada atualiza trechos escolhidos nos dois idiomas](docs/images/janitor-pt.svg)

Quando o projeto acumula centenas de documentos, como descobrir quais ainda ensinam o comando antigo ou apontam para a versão errada? Com o **JANITOR**, você indica a fonte uma vez e escolhe os trechos que devem acompanhá-la. Neste repositório, [um manifesto](.pathos/janitor.json) liga a versão do pacote aos dois READMEs e ao manual dos agentes. Os três arquivos também compartilham [uma única lista de comandos](docs/janitor-usage.md).

**Testamos a regra em uma cópia isolada com um manifesto reduzido aos três arquivos acima.** O manifesto completo também atualiza a versão em `docs/janitor.md` e a lista de comandos em `skill/SKILL.md`. Ao mudar a versão de `0.2.0` para `0.2.1` em `package.json`, só os três blocos de versão mudaram. O restante ficou intacto. Na segunda conferência, havia zero alterações pendentes. A versão `0.2.1` foi apenas um valor de teste.

Comece pelo inventário. Confira a prévia e habilite só as regras que revisou. Em projetos autorizados, os hooks e as entregas concluídas com sucesso podem atualizar o conteúdo selecionado. O JANITOR guarda cópias de segurança e sinaliza conflitos. Documentos fora das regras continuam precisando de revisão.

[Ver os blocos mantidos abaixo](#mantenha-a-documentação-em-dia-com-o-janitor) · [Regras e recuperação](docs/janitor.md)

## Piloto

![Consumo de tokens nas três estratégias com a revisão dos lotes](docs/images/pilot-pt.svg)

Com o Claude Sonnet 5.5, rodamos cinco sequências de quatro perguntas sobre o roteador do PATHOS por estratégia. Todas chegaram a **20 respostas finais corretas em 20**. Cada sequência teve uma chamada própria de revisão.

| Estratégia | Chamadas de execução | Tokens com revisão | Equivalente de API (US$) | Tempo somado | Liberadas na revisão estrita |
| --- | ---: | ---: | ---: | ---: | ---: |
| A · Sessão nova por pergunta | 20 | 148.653 | 0,474502 | 207,14 s | 15/20 |
| B · Retomada com a fonte completa | 21 | 228.897 | 0,351212 | 192,69 s | 17/20 |
| C · Specialist, referências e contagens locais | 15 | 119.572 | 0,177480 | 250,17 s | 11/20 |

As contagens locais evitaram cinco chamadas ao modelo em C. Na comparação com B, C teve **49,47% menos custo equivalente de API** e levou **29,83% mais tempo somado**. B precisou de uma correção. Nas três estratégias, quebras de linha explicaram 12 das 17 recusas indevidas. O revisor errou nas outras cinco.

Foi um ensaio controlado em uma tarefa com cache compartilhado. Os totais incluem a revisão dos lotes e excluem a supervisão externa. Os valores em dólar estimam o equivalente de API de um trabalho feito por assinatura. O ensaio não mede a fatura, a economia de cota ou o desempenho no seu projeto. [Veja o método e os limites](docs/benchmarks.md).

## O que o PATHOS registra

Abra o **Panorama** para ver o que ainda pede sua atenção. Na demonstração Lighthouse, o teste de recuperação passou, mas a equipe ainda deve a verificação pelo atalho da área de trabalho. Nos [primeiros passos](#primeiros-passos), você recupera essa passagem de uma sessão para outra.

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama · Lighthouse · demo"></p>

*Panorama · Demonstração Lighthouse com dados sintéticos*

| Pergunta | Por onde começar |
| --- | --- |
| O que decidimos? | `pathos memory norte` mostra o objetivo. `pathos memory decisions --all` lista as decisões. |
| O que ainda pede atenção? | `pathos memory promises` lista compromissos. `pathos inbox` reúne pedidos de revisão. |
| O que mais pode mudar? | `pathos map impact` rastreia dependências em um projeto mapeado. Confira importações dinâmicas e subprocessos à parte. |
| A build pode ser aceita? | `pathos mission verify` liga uma build concluída a um checkpoint com teste aprovado e um arquivo local. Confira a prova antes do aceite. |

Use `pathos panorama serve` para abrir o [painel local](docs/guide.pt-BR.md#panorama) em loopback.

## Telemetria e PATHOS PANNEL

Quanto trabalho foi preciso até o aceite? Inclua planejamento, tentativas, verificação e correções. O `pathos n1nd stats --all` separa medições comparáveis de execuções com dados incompletos. O valor `null` indica que faltam dados.

![Estado do terminal com leituras de demonstração](docs/images/statusline.svg)

O `pathos usage sample` lê a telemetria disponível no cliente. O contexto se refere a uma requisição. Os tokens se acumulam na sessão. O provedor define a cota do plano. O custo equivalente de API é uma estimativa separada da fatura. Use `pathos statusline` no terminal ou compare sessões no [PATHOS PANNEL para Windows](windows/).

<details>
<summary>Encontre um comando por tarefa</summary>

| Tarefa | Comandos |
| --- | --- |
| Conhecer o ambiente | `pathos projects` · `pathos status` · `pathos map` |
| Passar a sessão adiante | `pathos session` · `pathos handoff` · `pathos next-prompt` |
| Distribuir trabalho e coordenar agentes | `pathos pool` · `pathos role` · `pathos agent` · `pathos tell` · `pathos found` |
| Conferir proteções e artefatos | `pathos guard` · `pathos credentials` · `pathos custodian` |

Use `pathos <grupo> --help` ou o [guia de operações](docs/guide.md).

</details>

## Primeiros passos

Experimente essa passagem de trabalho. Um agente interrompeu uma gravação e recuperou o último estado salvo. Abra uma sessão nova para descobrir o que ainda falta conferir antes de publicar.

Use **Node.js 24** e **Git**. Extraia o ZIP do código-fonte ou clone o [PATHOS](https://github.com/maxkle1nz/pathos). A demonstração usa o [exemplo Lighthouse](docs/examples/) incluído no pacote e um catálogo separado. Dispensa instalação de pacotes npm, conta e modelo.

### 1. Abra um terminal novo na raiz do código-fonte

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

### 2. Recupere a decisão e o teste pendente

Em qualquer um dos terminais, carregue os eventos de exemplo e o [checkpoint](docs/examples/lighthouse-checkpoint.json). O último comando pede só a etapa `restart-check` da missão `main`.

```sh
node ../../bin/pathos.mjs memory init lighthouse-demo
node ../../bin/pathos.mjs memory norte set "Keep the last checkpoint readable after interruption"
node ../../bin/pathos.mjs memory record --file lighthouse-events.json
node ../../bin/pathos.mjs memory checkpoint --file lighthouse-checkpoint.json
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

Resumo da saída e do [teste de reinício pelo atalho](docs/examples/lighthouse-events.json) que continua pendente.

> **`proof.result`** · O estado salvo anteriormente abriu na versão `demo-1` depois de uma interrupção simulada.
>
> **`next`** · Abra o [relatório](docs/examples/checkpoint-proof.txt) e teste o atalho da área de trabalho.
>
> **`ifUnavailable`** · Se o relatório sumiu, recupere-o ou repita o teste de interrupção antes de usar o resultado.

### 3. Deixe um ponto de partida para a próxima sessão

Leia o relatório antes de registrar sua referência. Na primeira execução, `proofCoverage.status` deve passar de `no-baseline` para `verified`. Isso indica que o arquivo confere com a versão que você leu. O teste do atalho continua pendente.

```sh
node ../../bin/pathos.mjs memory drift --pin
node ../../bin/pathos.mjs memory resume --mission main --stage restart-check
```

Agora vincule a área de recuperação à missão. O Specialist registra a próxima ação e o critério de aceite. Confira a prévia e procure `proof` no painel.

```sh
node ../../bin/pathos.mjs specialist assign recovery --mission main --proof checkpoint-proof.txt --next "Test the desktop shortcut" --accept "The saved checkpoint opens"
node ../../bin/pathos.mjs specialist plan recovery --mission main --dry-run
node ../../bin/pathos.mjs specialist dashboard --mission main --json
```

Feche o terminal para sair do catálogo de demonstração. Os registros ficam no disco. Para voltar, defina a mesma variável, entre em `docs/examples` e repita os comandos de consulta.

## Instalação

Abra outro terminal na raiz do código-fonte. **O Specialist já vem com a CLI e o guia dos agentes.** O exemplo também ativa os hooks opcionais de sessão. Confira [o que roda automaticamente](docs/guide.pt-BR.md#o-que-roda-sozinho) e leia a prévia do primeiro comando antes de aplicar. Para Claude Code, troque `codex` por `claude` nos dois comandos. Para uso manual, remova `--hooks` dos dois.

```sh
node bin/install.mjs codex --hooks --json
node bin/install.mjs codex --hooks --apply
```

O instalador copia os arquivos para o perfil escolhido e coloca os lançadores em `~/.local/bin`. O `PATH` permanece como estava. Se o terminal não encontrar `pathos`, use o comando direto que o instalador exibe. Ao instalar um segundo cliente, acrescente `--no-shim` para manter o primeiro lançador. Veja [perfis, atualizações e recuperação](docs/install.md).

### Comece no seu projeto

Entre na **raiz do seu projeto**. Para cadastrar um projeto novo, substitua o identificador e o objetivo pelos seus. Se já houver cadastro, pule estes dois comandos.

```sh
pathos memory init my-project
pathos memory norte set "Keep the last checkpoint readable after interruption"
```

```sh
pathos memory norte
pathos memory resume
pathos specialist status
```

Se você vai abrir uma nova frente de documentação, troque `m1` pela missão e `package.json` pela prova a acompanhar. Escolha um arquivo UTF-8 de até 8.192 bytes, com conteúdo e sem dados sensíveis. **A área `docs` já existe?** Pule o `assign` e use a missão correspondente.

```sh
pathos specialist assign docs --mission m1 --proof package.json
pathos specialist plan docs --mission m1 --dry-run
pathos specialist dashboard --mission m1 --json
```

Reabra o cliente, confira o pedido de confiança e inicie uma sessão nesse projeto. Com os hooks ativos e uma única área aplicável com prova válida, o Codex ou o Claude Code pode sugerir a prévia. Se houver várias, escolha a pertinente pelo `status`. A CLI funciona mesmo se a sugestão não aparecer.

## PATHOS Specialist

Uma área pode durar mais que o chat que a criou. O Specialist reúne sua função, decisões, prova e próxima ação. Por padrão, o vínculo vale para uma missão. Use `--scope project` quando ele precisar atravessar várias missões.

```text
nova sessão → conferir prova ┬─ atual → ver a próxima ação
                             └─ mudou → revisar o checkpoint
```

A prévia roda localmente. Ela não autoriza editar arquivos, enviar provas ou chamar um modelo. Se o relatório ou o objetivo do projeto mudou, confira os novos fatos antes de atualizar o checkpoint com a versão e a revisão anterior que você leu.

<details>
<summary>Coordene a equipe, confira uma resposta e revise uma edição proposta</summary>

- **Coordenação.** A equipe pode trocar mensagens, acompanhar dependências e reservar arquivos. As reservas são acordos entre agentes. Confira os bloqueios no painel e compare a capacidade reservada com o uso medido em `pathos specialist ledger`.
- **Leitura.** Um agente com reserva pode tentar `pathos specialist read` com `--prefer-local`. Sem `--share-proof`, a pergunta sem resposta fica na máquina. Compartilhar uma prova autorizada com uma assinatura Claude elegível exige reserva e permissão explícita.
- **Verificação.** Se houver um gabarito independente, registre o hash dele e o da pergunta com `expect` antes da leitura. Execute `verify-read` e compare o hash retornado com o da resposta recebida. O aceite vale só para essa leitura.
- **Revisão.** Um agente pode propor uma alteração literal. O coordenador pode conferir, guardar e desfazer o rascunho em privado. O arquivo original do projeto permanece intacto.

Consulte o [manual do Specialist](skill/PATHOS.md#pathos-specialist) para credenciais, orçamentos, reaproveitamento de sessões e recuperação.

</details>

## Reaproveite trabalho com o N1ND

Imagine que você prepara uma versão. Precisa contar as linhas de um arquivo, conferir seu hash e explicar o produto aos usuários. Consulte primeiro o N1ND. Na raiz do código-fonte do PATHOS, experimente uma leitura e um plano com duas tarefas.

```sh
pathos n1nd advise "Count lines in package.json"
pathos mission plan --light --line "Compute SHA256 of package.json" --line "Explain README.md"
```

| Pedido | Onde conferir |
| --- | --- |
| Contar linhas | Confira `answer` e o recibo, inclusive na rota `direct`. A rota sozinha não traz o resultado. |
| Calcular SHA-256 | Confira o resultado local em `routing.results`. Antes de reutilizá-lo, repita o plano na mesma pasta com `--verify-plan ID`. |
| Explicar o README | Procure em `routing.remaining`. O plano deixa a decisão de chamar um modelo com você. |

Os planos L1GHT aceitam de 2 a 12 leituras independentes. Mantenha pedidos dependentes juntos. Em tarefas de escrita, o N1ND pode montar trechos aprovados por referência para o agente escrever só o que falta. Confira os hashes das fontes e o resultado montado.

Para `pathos n1nd recipe syntax --files script.py`, se necessário, defina `PATHOS_PYTHON` com o caminho absoluto de um interpretador Python 3.10+ confiável fora do projeto. No Windows, use `python.exe` com a DLL da versão correspondente. A verificação de sintaxe não executa o programa nem os testes.

[Como funciona o N1ND](docs/n1nd/README.md) · [Exemplos avançados](docs/n1nd-examples.pt-BR.md) · [Referência técnica](docs/n1nd.md) · [Plano de produto](docs/n1nd/PLANO.md)

## Mantenha a documentação em dia com o JANITOR

Os dois READMEs mostram abaixo a versão do pacote. O [JANITOR](docs/janitor.md) lê o valor de `package.json` e copia os mesmos comandos de um [arquivo comum](docs/janitor-usage.md). A equipe pode editar o texto ao redor em cada idioma.

<!-- janitor:version -->
0.2.0
<!-- /janitor:version -->

<!-- janitor:usage -->
```sh
pathos janitor status --json
pathos janitor check --json
pathos n1nd advise "Status do JANITOR"
```
<!-- /janitor:usage -->

A consulta ao N1ND acima recupera a última revisão registrada. Use `pathos janitor check` para uma prévia atual. Confira fontes e destinos em `.pathos/janitor.json` antes de habilitar um projeto. Com autorização, `pathos janitor enable` aplica as mudanças de imediato e permite atualizações futuras.

<details>
<summary>Quando as atualizações rodam e o que pode sair da máquina</summary>

- Os hooks dos clientes usam regras locais e decisões em cache. Entregas concluídas podem iniciar uma revisão mais ampla. Confira `hooks` e `systemMap` em `pathos janitor status` para saber o que rodou. A regra `systemMap` pode atualizar unidades rastreadas e preservar descrições manuais.
- Um worktree Git vinculado pode herdar autorização de outro checkout habilitado com manifesto idêntico byte a byte. Confira `inheritedFrom`. Cada worktree mantém seus backups. A indexação de documentos por si só não autoriza edições.
- A revisão de documentos inteiros é local. O processamento pago de dados filtrados em `semantic` e `diffReview` exige autorizações distintas, `--allow-cerebras` e `--allow-diffs`, respectivamente. As duas regras dividem o limite de duas consultas por projeto a cada hora fixa UTC. Veja [regras e recuperação](docs/janitor.md).

</details>

## Limites conhecidos

- Use apenas contas autorizadas pelos provedores. No Windows, o pool recusa `pathos pool run codex` por padrão. A opção `--allow-windows-uac` pode abrir uma janela de permissão. Esse limite de execução em segundo plano não impede instalar a CLI.
- Um hash igual confirma que os bytes conferem com a referência. Confira versão, ambiente e cobertura do teste antes de usar um resultado antigo.
- A integração varia por versão e sistema operacional. Ainda falta validar os hooks ao vivo no macOS e o ciclo completo de telemetria no Antigravity. Os hooks do Hermes exigem configuração própria. Após o primeiro aviso, o Hermes dispensa a consulta repetida na mesma pasta, sessão e missão. Sem identificador de sessão, esse intervalo dura 15 minutos. Veja a [cobertura das integrações](docs/guide.pt-BR.md#limites-conhecidos).

## Segurança

Mantenha segredos e transcrições brutas fora do catálogo SQLite local. Revise exportações, verificações executáveis de decisões e configurações de hooks. Passe as credenciais da equipe Specialist apenas pela entrada padrão. Mantenha-as fora de prompts, argumentos e logs.

O despacho de agentes e a consulta de contas ao vivo podem contatar provedores. Com uma chave Cerebras configurada, recursos opcionais e hooks de sessão podem enviar trechos ao Cerebras. Consulte a [política de segurança](SECURITY.md) e o [guia de privacidade](docs/guide.pt-BR.md#privacidade-e-o-que-fica-local) antes de ativar integrações.

## Apoie o PATHOS

Se o PATHOS poupou uma rodada de explicações, [apoie o desenvolvimento no GitHub Sponsors](https://github.com/sponsors/maxkle1nz). Uma contribuição única de US$ 10 ajuda a manter os testes entre clientes.

## Repositório e contribuição

Comece pelo [mapa do sistema](docs/system-map.yml), pela [CLI](skill/bin/) e pelos [testes](skill/test/). O [site](src/) usa dados de demonstração. Siga o [guia de contribuição](CONTRIBUTING.md), mantenha os dois READMEs e o manual dos agentes em sincronia, execute as [verificações](docs/install.md#contributing) e informe quantos testes passaram, falharam ou foram pulados.

O PATHOS usa a [licença MIT](LICENSE). A [ponte agy](skill/agy/VENDORED.md) incluída no pacote tem seu [próprio aviso MIT](skill/agy/LICENSE). Inclua os dois avisos ao distribuir o pacote.
