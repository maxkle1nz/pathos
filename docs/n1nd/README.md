# N1ND

**A IA escreve o que falta. O computador preserva o que já está certo.**

[English](README.en.md) · [Teste em poucos minutos](GUIA.md) · [Referência técnica](../n1nd.md) · [Resultados](#quanto-custa-chegar-ao-resultado-certo) · [Plano de produto](PLANO.md)

N1ND é o motor de execução local do [PATHOS](../../README.pt-BR.md). Ele transforma referências em arquivos, resolve leituras verificáveis e separa as perguntas que ainda exigem julgamento.

**Por que existe?** Cada vez que um modelo redigita um trecho aprovado, você paga pela geração e precisa conferir se algo mudou. Quando o computador copia os bytes da fonte e confere a versão, a revisão pode se concentrar na mudança.

**Nosso norte** é fazer do N1ND a primeira escolha dos agentes quando o reaproveitamento entrega a mesma qualidade com menos trabalho total. Isso inclui o custo de descobrir, coordenar, verificar e corrigir.

## Uma missão, duas formas de trabalhar

Imagine que você precise revisar uma versão. O agente recebe três pedidos independentes na raiz do PATHOS.

```sh
node bin/pathos.mjs mission plan --json "- Count lines in package.json
- Explain README.md
- Compute SHA256 of package.json"
```

```text
1. Contar linhas ──▶ computador ──▶ resultado 1
2. Explicar README ─▶ agente     ──▶ resposta 2
3. Conferir hash ──▶ computador ──▶ resultado 3
```

O compilador de missões tenta cada leitura independente. Confira os recibos em `routing.results`, encaminhe apenas `routing.remaining` e reúna as respostas pelo número original. O comando planeja a missão. A delegação continua a cargo de quem chamou o planejador.

Uma lista pode ter de 2 a 12 itens. Se uma instrução altera um arquivo, depende de outra ou foge das formas reconhecidas, mantenha o pedido inteiro para revisão. Se um arquivo não puder ser lido, confira a pendência antes de repassar qualquer conteúdo.

**L1GHT para leituras independentes.** Use `pathos mission plan --light --line "Conte as linhas de package.json" --line "Explique README.md"` com 2 a 12 pedidos. Cada resposta aparece uma vez. Resolva `@1` pelo primeiro `answer` com essa referência no mesmo plano. Na mesma pasta, repita o comando com `--verify-plan <id>` para conferir as provas locais. Delegue só os itens autorizados de `routing.remaining` e reúna por `item`. Se a verificação falhar, descarte o resultado. Use `pathos mission plan --json` para opções de conta e recibos detalhados. Preserve pedidos dependentes inteiros. Nenhum agente é despachado.

## Quando a entrega é um arquivo

Você pede a um agente que prepare as notas de uma versão. A introdução já foi aprovada. A lista de correções está em outro arquivo. Só falta explicar uma mudança incompatível entre as duas partes.

Por que pedir ao modelo que escreva de novo o que já está certo?

```text
  O que já existe          O que a IA escreve          Entrega
  ─────────────────        ──────────────────         ──────────────────
  abertura.md  1–3 ────────────────────────────────▶  Texto aprovado
                           Aviso de migração ──────▶  Aviso novo
  correcoes.md ────────────────────────────────────▶  Lista original
                                                      ──────────────────
                                                      versao.md
```

O N1ND é a ferramenta de execução local do [PATHOS](../../README.pt-BR.md) para montar arquivos por referência, reaproveitar operações verificadas e entregar ao agente as partes que ainda precisam de julgamento. O agente decide o que serve. O N1ND localiza, monta e confere o que consegue verificar.

**Em teste.** A montagem funciona hoje. A descoberta de referências e o aprendizado têm escopos específicos. A economia depende do tipo de trabalho e do custo de corrigir os erros.

## Da ideia ao arquivo

No exemplo acima, este é o plano que o agente pode enviar a `pathos n1nd --root DIR plan` pela entrada padrão.

```json
{
  "out": "versao.md",
  "use": [
    ["abertura.md", 1, 3],
    "\nAntes de atualizar, exporte as configurações.\n\n",
    ["correcoes.md"]
  ]
}
```

O trecho novo pode entrar no começo, no meio ou no fim. A ordem da lista determina a ordem da montagem. O agente pode usar a mesma fonte mais de uma vez sem transcrevê-la.

```text
  plan ──▶ prévia ──▶ conferir fontes e destino ──▶ apply autorizado
                            │                            │
                     algo mudou?                      recibo
                            │                            │
                       refazer plano              testar a entrega
                                                         │
                                              undo se for necessário
```

Se alguém alterar uma fonte depois da prévia, o plano antigo perde a validade. O recibo identifica a aplicação e permite pedir a reversão. A conferência de bytes garante a cópia fiel. Ainda cabe ao agente verificar se o aviso está correto, se as seções se encaixam e, no caso de código, se o programa funciona.

[Execute uma montagem completa com dois arquivos Python.](GUIA.md)

## E se ninguém souber as linhas?

Considere o pedido **“Copie a função soma para novo.py”**. Há três situações bem diferentes.

| O que o N1ND encontra | O que acontece |
|---|---|
| Uma definição inequívoca no escopo suportado | Pode preparar uma proposta com arquivo e intervalo verificados. |
| Duas definições plausíveis | O agente precisa resolver a ambiguidade antes de aceitar a cópia. |
| Nenhuma definição na amostra | O agente amplia a busca. Só uma inspeção completa do escopo pode sustentar uma conclusão de ausência. |

Quando o pedido descreve comportamento sem mencionar nomes, existe também um caminho experimental de busca semântica. Ele ordena trechos candidatos por relevância. Um índice incremental permite reaproveitar o trabalho sobre fontes inalteradas. Uma posição alta na lista é uma pista. A decisão de usar o trecho ainda depende de validação.

Essa distinção importa em uma migração de código. Localizar funções, reaproveitar tabelas e conferir resultados intermediários ajuda a reduzir trabalho. Traduzir um projeto inteiro para outra linguagem em uma passada continua sem demonstração.

## Onde o N1ND entra no trabalho do agente

```text
                          Pedido do usuário
                                  │
                     PATHOS organiza o trabalho
                                  │
                    Codex · Claude · Hermes
                                  │
                        N1ND avalia cada parte
                                  │
               ┌──────────────────┼──────────────────┐
               ▼                  ▼                  ▼
         Leitura segura     Montagem possível   Decisão em aberto
         linhas, hashes     prévia e fontes     ambiguidade, lógica
               │                  │                  │
         conferir agora     pedir validação     agente ou modelo
               └──────────────────┼──────────────────┘
                                  ▼
                        Verificar a entrega
                                  │
                      Registrar resultado e custo
```

O **PATHOS** coordena agentes, projetos, decisões e provas. O **N1ND** trabalha sobre os arquivos e o catálogo de operações. **O agente** continua responsável por entender o pedido e aceitar a entrega.

Com as integrações configuradas, há três momentos em que o trabalho pode ser reaproveitado.

1. **Na entrada do pedido.** Uma busca literal explícita ou uma comparação SHA-256 pode voltar pronta. Em um pedido composto, até três verificações iniciais elegíveis podem ser antecipadas. O resultado parcial indica o que ainda falta.
2. **Durante a investigação.** No Codex e no Claude, uma leitura pode revelar a fonte que faltava. Por exemplo, ao investigar uma função, o N1ND pode procurar o nome nos arquivos que o agente acabou de abrir. O Hermes recebe o pedido atual na entrada e pode solicitar uma inspeção explícita.
3. **Na próxima tarefa.** Um cliente pode aproveitar uma operação aprovada ou uma referência aprendida por outro cliente no mesmo escopo.

O agente também pode seguir diretamente. Revisar a arquitetura, escolher uma política de privacidade ou decidir se uma mudança atende ao usuário exige julgamento. Uma rota `direct` faz sentido nesses casos.

## O que um agente pode deixar para o próximo?

Imagine três agentes trabalhando na mesma pasta, com o mesmo catálogo local. Este exemplo foi reproduzido com os três clientes configurados em uma bancada isolada.

```text
  Codex     localize "alpha" em base.cfg    → linha 1
  Hermes    localize "beta" em base.cfg     → linha 2
                        │
                 duas buscas distintas
                 mesma versão da fonte
                        │
  Claude    localize "gamma"                → linha 3 de base.cfg
                                              resultado parcial
```

Na terceira consulta, o agente omitiu o nome do arquivo. O N1ND inferiu uma fonte provável, conferiu a versão e procurou o termo de verdade. Ele não concluiu que aquela era a única ocorrência do projeto.

Se aparecer outra fonte conflitante, a inferência para. Se o arquivo mudar, a nova versão precisa de evidência própria. A busca aprendida compartilha caminho relativo e hashes no catálogo local. Use `PATHOS_N1ND_REPEAT=0` para desativá-la.

### Três formas de reaproveitar trabalho

| Mecanismo | O que sobrevive | Quando ajuda |
|---|---|---|
| Leitor compartilhado | Um processo local em 127.0.0.1 por até 90 segundos de inatividade | Vários clientes consultam a mesma pasta e catálogo em sequência. |
| Memória de busca | Evidências sobre uma fonte e sua versão | O próximo agente conhece o termo, mas omite o arquivo. |
| Catálogo de operações | Transformações aprovadas e condições de aplicação | Chegam novos dados com uma estrutura que o sistema já conhece. |

O aprendizado operacional acontece fora dos pesos do modelo. Por exemplo, uma equipe pode fornecer exemplos de como transforma registros em itens de um relatório. Quando o catálogo encontra uma operação compatível, aplica o que consegue validar e separa os casos novos. Transferir uma operação entre projetos exige verificar as condições no destino.

## Quando só uma parte precisa de IA

Imagine que um lote contém doze registros. Nove seguem uma operação aprovada, dois têm campos novos e um está incompleto. A divisão abaixo ilustra o método. Os números são hipotéticos.

```text
  12 registros
   ├─ 9 compatíveis ───────▶ execução local ──────────────┐
   ├─ 2 com campo novo ────▶ agrupar e resolver em lote ──┤
   └─ 1 incompleto ────────▶ pedir a informação ausente   │
                                                          ▼
                                          validar por ID e reunir
```

O comando `route` separa resultados e pendências. A fila permite reunir exceções independentes. O agente confere cada resposta e usa `accept` com o lote e os IDs correspondentes. Uma correção pode usar o diagnóstico, a proposta anterior e os trechos relevantes, poupando o reenvio de arquivos inteiros.

Em experimentos de edição, **Jev** ajudou a selecionar ou ampliar trechos antes do **GPT** resolver a parte difícil. O uso de um serviço externo depende de configuração, autorização e custo. Um seletor rápido só compensa quando a redução de contexto e retrabalho cobre o preço da etapa adicional.

[Veja o protocolo de lotes e o diagrama de aprendizado.](GUIA.md) · [Consulte os experimentos de seleção e correção.](../n1nd.md)

## Quanto custa chegar ao resultado certo?

O indicador principal é o custo total por entrega aceita sob o mesmo critério de qualidade. Uma primeira resposta barata pode virar uma entrega cara depois de três correções.

Em uma [bancada com 30 tarefas inéditas de Python](../n1nd-expand-20261213.json), os três caminhos usaram GPT-6.1 Terra low. Os testes e os alvos ficaram ocultos para o modelo.

| Caminho | Acertos de primeira | Entregas aceitas | Chamadas GPT | Custo equivalente medido |
|---|---:|---:|---:|---:|
| Fonte completa | 29 | 30 | 11 | US$ 0,209467 |
| Três candidatos locais | 25 | 30 | 11 | US$ 0,160987 |
| Seleção local com expansão por Jev | 27 | 30 | 11 | US$ 0,159891 |

Os três caminhos passaram em 456 verificações aplicáveis cada. O último incluiu 30 chamadas adicionais ao Jev. A maior parte da redução veio da seleção local. O agrupamento juntou três reparos em uma chamada, mas no total os três caminhos usaram a mesma quantidade de chamadas GPT.

Com o cache igualado, a redução estimada do terceiro caminho frente ao primeiro foi de **23,67%**. A vantagem sobre a seleção local foi de **0,68%**. O cálculo inclui as tentativas e correções dos modelos medidos. Tempo local e coordenação compartilhada sem tarifa verificada ficaram separados.

Em [outra rodada de edição](../n1nd.md#editing-experiment-2026-12-13), o caminho com Jev custou **3,56% a mais** até a aceitação. Esse resultado explica por que o N1ND precisa aprender quando entrar em ação.

### Como ler o uso real

```text
  consulta → sugestão → aplicação com recibo → validação → custo comparável
       │          │                │
       │          │                └─ pode haver reversão
       │          └─ pode ser ignorada
       └─ uma leitura local também pode terminar aqui
```

`pathos n1nd stats` mostra atividade. `pathos n1nd net --all` ajuda a acompanhar consultas, operações, resultados e coordenação. Uma leitura concluída pode ser útil sem gerar um recibo de escrita. Para atribuir economia, compare entregas equivalentes e some descoberta, modelos, validação, correções e coordenação de cada caminho uma única vez.

**A economia líquida no uso espontâneo ainda está em medição.** Os números da bancada não são uma previsão da conta de uma equipe.

## Onde começar

| Se você quer… | Comece por… |
|---|---|
| Entender o produto executando uma tarefa | [Guia em português](GUIA.md) |
| Integrar um agente | [Manual do N1ND](../../skill/N1ND.md) |
| Montar arquivos, operar a fila ou medir resultados | [Contratos da CLI](../n1nd.md) |
| Investigar o código | [Mapa do sistema](../system-map.yml) |

O objetivo é que o N1ND seja a primeira escolha quando uma operação verificável puder poupar trabalho. O próximo avanço precisa aparecer no uso diário, quando um agente recebe uma tarefa nova, aproveita o que outro já resolveu e entrega o resultado certo por um custo total menor.
