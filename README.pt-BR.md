[English](README.md) · [Português (Brasil)](README.pt-BR.md)

# PATHOS

**Continue de onde a prova termina.**

O agente diz que o teste de recuperação passou. Amanhã, outro agente assume o trabalho. Alguém chegou a reiniciar o aplicativo pelo atalho da área de trabalho?

O PATHOS mantém um registro local do projeto que Codex, Claude Code e Antigravity podem consultar a cada sessão. No [exemplo Lighthouse](docs/examples/lighthouse-checkpoint.json), o próximo agente recebe uma passagem de trabalho assim.

> **Passou** · Na versão `demo-1`, o último checkpoint sobreviveu a uma interrupção durante a gravação.
>
> **Falta verificar** · A reinicialização pelo atalho da área de trabalho.
>
> **Primeira ação** · Ler o [relatório do teste](docs/examples/checkpoint-proof.txt) e verificar a reinicialização. Se o relatório sumiu, repetir primeiro o teste de recuperação.

Você pode fechar o chat. Essa diferença fica registrada.

[Experimentar](#primeiros-passos) · [Instalar](#instalação) · [Guia de operação](docs/guide.pt-BR.md) · [Manual dos agentes](skill/PATHOS.md) · [MIT](LICENSE)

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

## Reaproveite trabalho com o N1ND

O instalador local confere os arquivos do N1ND e informa a versão do motor na prévia. Adicione `--hooks` para sugestões no Codex ou Claude Code. Defina `PATHOS_PYTHON` se o Python 3.10+ estiver fora do PATH.

Use `pathos n1nd advise "Copie linhas de dois arquivos"` para obter uma recomendação local. Hooks de prompt e planos de missão em texto podem sugerir uma rota. Após validar, envie as medições a `pathos n1nd observe` para aprender quando um script ou o trabalho direto custa menos.

[Escolha a operação](docs/n1nd.md#system-map) antes de delegar trabalho repetitivo. O [mapa do sistema](docs/system-map.yml) inclui o N1ND como produto do PATHOS. Gere o mapa na raiz do checkout e use `pathos map context --project pathos --files skill/bin/n1nd/agent.py` para consultar o papel de um módulo.

O PATHOS inclui o [N1ND](docs/n1nd.md) para agentes que montam textos ou repetem edições estruturadas. Use `pathos agent route work.jobs.json` para separar propostas locais das tarefas que precisam de um modelo. Depois de conferir o resultado, ensine a operação com `pathos n1nd accept work.jobs.json verified.json`. Agentes vinculados ao mesmo projeto PATHOS podem reutilizá-la. Quando o N1ND cobre o lote `@jobs:` inteiro, o PATHOS dispensa o provedor. Jobs também podem conter apenas ID e pedido; resultados elegíveis e conferidos de forma independente podem ser aprendidos e reutilizados por referência. Pedidos comuns seguem o fluxo habitual.

Para agentes confiáveis do mesmo projeto, `pathos n1nd dispatch manifest.json` intercala seus lotes independentes preparados e agrupa somente pendências para envio manual. Valide as propostas e aceite respostas verificadas por lote original. Para lotes independentes já preparados, `pathos n1nd queue a.jobs.json b.jobs.json` agrupa pendências para envio manual. Valide as propostas locais à parte e aceite respostas conferidas independentemente por arquivo original. Dois exemplos aprovados podem confirmar um padrão limitado de sintaxe JavaScript quando um exemplo não comprova suas palavras fixas. Consulte o guia para os limites e mapeamentos.

O motor incluído requer Python 3.10+ quando usado. A CLI e o servidor MCP por entrada e saída padrão permitem montar arquivos com referências e texto novo, conferir a prévia e desfazer a escrita pelo recibo. O roteador nunca aplica a edição proposta.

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
