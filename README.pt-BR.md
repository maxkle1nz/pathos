[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

**O próximo agente precisa saber qual teste ainda falta rodar.**

Você pediu a um agente que verificasse se o aplicativo se recupera de uma falha. Ele interrompeu uma gravação e conseguiu abrir o arquivo anterior. Você muda de chat. Já dá para publicar?

**Falta uma verificação.** Ninguém abriu o aplicativo pelo atalho da área de trabalho. O PATHOS leva essa pendência para a sessão seguinte, junto com a decisão, o relatório do teste e a próxima ação.

O PATHOS coordena o trabalho de agentes de IA em um catálogo local. Você define o objetivo, cada agente assume uma parte do trabalho e você pode conferir as provas antes de aceitar a entrega.

[Experimentar sem instalar](#primeiros-passos) · [Instalar no Codex ou Claude Code](#instalação) · [Manual dos agentes](skill/PATHOS.md) · [MIT](LICENSE)

![O PATHOS reúne as verificações locais do N1ND, a continuidade do Specialist e as atualizações de documentação do JANITOR](docs/images/pathos-flow.svg)

| No projeto de recuperação | O que acontece |
| --- | --- |
| **O PATHOS guarda a decisão** | Gravar em um arquivo temporário antes de substituir o último estado válido. |
| **O Specialist mantém a responsabilidade pela área** | Outra sessão pode assumir a recuperação, conferir o relatório e testar o atalho. |
| **O N1ND resolve leituras exatas** | O computador calcula o hash do relatório. O agente ainda precisa avaliar o que o teste cobre. |
| **O JANITOR mantém a documentação autorizada** | Em um projeto habilitado, os dois manuais podem receber a nova versão a partir da mesma fonte. |

## Primeiros passos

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

Abra outro terminal na raiz do código-fonte. **O Specialist já vem com a CLI e o guia dos agentes.** O exemplo também ativa os hooks opcionais de sessão. Confira [o que roda automaticamente](docs/guide.md#what-runs-on-its-own) e leia a prévia do primeiro comando antes de aplicar. Para Claude Code, troque `codex` por `claude` nos dois comandos. Para uso manual, remova `--hooks` dos dois.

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

## O que o PATHOS registra

<p align="center"><img src="docs/images/panorama.png" width="360" alt="PATHOS Panorama · Lighthouse · demo"></p>

*Panorama com dados de demonstração. A recuperação tem prova. O reinício pelo atalho segue em aberto. A mesma tela lista os compromissos que ainda precisam de ação.*

| Pergunta | Por onde começar |
| --- | --- |
| O que decidimos? | `pathos memory norte` mostra o objetivo. `pathos memory decisions --all` lista as decisões. |
| O que ainda pede atenção? | `pathos memory promises` lista compromissos. `pathos inbox` reúne pedidos de revisão. |
| O que mais pode mudar? | `pathos map impact` rastreia dependências em um projeto mapeado. Confira importações dinâmicas e subprocessos à parte. |
| A build pode ser aceita? | `pathos mission verify` liga uma build concluída a um checkpoint com teste aprovado e um arquivo local. Confira a prova antes do aceite. |

Use `pathos panorama serve` para abrir o [painel local](docs/guide.md#panorama) em loopback.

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

## Limites conhecidos

- Um hash igual confirma que os bytes conferem com a referência. Confira versão, ambiente e cobertura do teste antes de usar um resultado antigo.
- A integração varia por versão e sistema operacional. Ainda falta validar os hooks ao vivo no macOS e o ciclo completo de telemetria no Antigravity. Os hooks do Hermes exigem configuração própria. Após o primeiro aviso, o Hermes dispensa a consulta repetida na mesma pasta, sessão e missão. Sem identificador de sessão, esse intervalo dura 15 minutos. Veja a [cobertura das integrações](docs/guide.md#known-limits).

## Segurança

Mantenha segredos e transcrições brutas fora do catálogo SQLite local. Revise exportações, verificações executáveis de decisões e configurações de hooks. Passe as credenciais da equipe Specialist apenas pela entrada padrão. Mantenha-as fora de prompts, argumentos e logs.

O despacho de agentes e a consulta de contas ao vivo podem contatar provedores. Com uma chave Cerebras configurada, recursos opcionais e hooks de sessão podem enviar trechos ao Cerebras. Consulte a [política de segurança](SECURITY.md) e o [guia de privacidade](docs/guide.md#privacy-and-what-stays-local) antes de ativar integrações.

## Apoie o PATHOS

Se o PATHOS poupou uma rodada de explicações, [apoie o desenvolvimento no GitHub Sponsors](https://github.com/sponsors/maxkle1nz). Uma contribuição única de US$ 10 ajuda a manter os testes entre clientes.

## Repositório e contribuição

Comece pelo [mapa do sistema](docs/system-map.yml), pela [CLI](skill/bin/) e pelos [testes](skill/test/). O [site](src/) usa dados de demonstração. Siga o [guia de contribuição](CONTRIBUTING.md), mantenha os dois READMEs e o manual dos agentes em sincronia, execute as [verificações](docs/install.md#contributing) e informe quantos testes passaram, falharam ou foram pulados.

O PATHOS usa a [licença MIT](LICENSE). A [ponte agy](skill/agy/VENDORED.md) incluída no pacote tem seu [próprio aviso MIT](skill/agy/LICENSE). Inclua os dois avisos ao distribuir o pacote.
