# Guia rápido do N1ND

[English](GUIDE.md) · [Visão geral](README.md) · [Referência técnica](../n1nd.md)

Se a função `soma` já existe no projeto, o agente pode indicar onde ela está e deixar o N1ND copiar os bytes. O agente ainda precisa decidir se aquela função serve e testar o resultado no destino.

## Monte um arquivo em duas linhas

Em uma pasta de teste confiável, com o PATHOS instalado, salve este conteúdo em `src.py` e deixe o nome `novo.py` livre.

```python
def soma(a, b):
    return a + b
```

Para descobrir a fonte pelo nome, consulte o N1ND na mesma pasta.

```sh
pathos n1nd advise "Copie a função soma para novo.py"
```

Confira a definição encontrada e o destino. A consulta pode preparar uma prévia sem criar `novo.py`. Se houver duas definições, identifique a correta antes de prosseguir.

Para reproduzir a cópia com linhas explícitas, salve o pedido abaixo em `work.jobs.json`.

```json
{
  "schema": "pathos-assemble-v1",
  "jobs": [
    {"id": "soma", "request": "Build novo.py from src.py:1-2 unchanged."}
  ]
}
```

Com autorização para criar o arquivo, execute a montagem e confira o recibo.

```sh
pathos n1nd assemble --write work.jobs.json
pathos n1nd compare src.py novo.py
```

Neste exemplo, as duas linhas formam o arquivo inteiro. Espere `equal: true` e hashes SHA-256 iguais. Se copiar só parte de uma fonte maior, compare com o trecho escolhido. O recibo registra a aplicação. A igualdade de bytes deixa em aberto dependências e comportamento. Teste, por exemplo, se `soma(2, 3)` retorna `5` no novo módulo.

## Como o agente decide o que reaproveitar

```mermaid
flowchart TD
    P[PATHOS] --> A[Agente separa as tarefas]
    A --> N[N1ND consulta fontes e operações locais]
    N -->|Referência exata| L[Montagem autorizada]
    N -->|Pedido ambíguo ou novo| E[Agente reúne as exceções]
    E -->|Se autorizado| M[Jev ou GPT propõe uma resposta]
    E -->|Revisão local| V[Verificação independente]
    M --> V
    L --> V
    V -->|Passou| R[Entrega com prova]
    V -->|Falhou| E
```

Com os hooks configurados, Codex e Claude podem receber uma proposta na entrada do pedido ou após uma leitura simples. Hermes consulta na entrada. Se a fonte aparecer durante a análise, use `pathos n1nd inspect src.py "Copie a função soma para novo.py"`. O hook apenas propõe a cópia. Um pedido composto pode voltar com `partial`. Confira o que falta e repita as verificações afetadas por edições.

Use caminhos relativos dentro da raiz confiável, sem links nem `..`. Se a fonte mudar, refaça a prévia. Preserve arquivos existentes e interrompa a montagem quando a validação falhar.

## Busca aprendida em um único arquivo

Suponha que `base.cfg` contenha os três termos abaixo. Execute as consultas no mesmo projeto, sem alterar o arquivo entre elas. Os exemplos usam um shell POSIX.

```sh
pathos n1nd advise 'localize "alpha" em base.cfg'
pathos n1nd advise 'localize "beta" em base.cfg'
pathos n1nd advise 'localize "gamma"'
```

Depois de dois acertos distintos no mesmo arquivo, o N1ND pode inferir onde procurar `gamma`. A terceira consulta só retorna um acerto se encontrar o termo. Se as fontes forem ambíguas ou o arquivo mudar, informe o caminho novamente. Defina `PATHOS_N1ND_REPEAT=0` para desativar essa inferência. Em `pathos n1nd net`, consulte `directReasons` para saber por que pedidos ficaram com o agente.

## O que fica na memória

Para repetir uma transformação com valores diferentes, use um lote `pathos-jobs-v1`. Esse formato separa o pedido dos campos variáveis. Veja o [exemplo de duas passagens](../n1nd.md#try-two-passes).

```mermaid
sequenceDiagram
    participant A as Agente
    participant N as N1ND local
    participant C as Catálogo do projeto
    A->>N: route com o lote
    N->>C: Procurar operação compatível
    C-->>N: Operação ou ausência
    N-->>A: Resultados e pendências com ID do lote
    opt Há pendências
        A->>A: Resolver e validar cada resposta
        A->>N: accept com o mesmo batch e respostas por ID
        N->>C: Registrar operação aprovada
    end
```

Na próxima chamada, confira a saída com os novos campos. Guarde o ID da operação para rastrear a decisão. Mantenha segredos e transcrições fora do catálogo.

## Quanto custou chegar ao resultado certo?

`pathos n1nd stats` mostra atividade. Para estimar economia, compare a mesma tarefa com e sem N1ND, sob o mesmo critério de aceite. Registre as tentativas com `observe`, usando o mesmo `pair` e IDs distintos. Inclua descoberta, coordenação, validação, falhas e correções. Evite contar duas vezes o consumo de sessões sobrepostas.

Consulte `pathos n1nd net`. Sem um par validado e cobertura da coordenação, o saldo permanece desconhecido. Menos chamadas podem sair mais caras se a preparação exigir várias rodadas.

## Experimental e próximos passos

**Experimental.** O comando `pathos n1nd group trusted.json` agrupa pendências de inventários confiáveis localmente. No [roteamento adaptativo](../n1nd.md#adaptive-routing-and-preview-size), um coordenador pode consultar Jev para escolher candidatos e encaminhar dúvidas ao GPT. O envio de dados e os custos externos exigem autorização explícita. Verifique cada escolha na versão original. Só conclua que uma função está ausente se o inventário for completo e a ausência tiver sido verificada.

**A validar.** Medir em projetos novos quando a descoberta e a calibração se pagam, incluindo o trabalho do coordenador e o custo de corrigir escolhas erradas.
