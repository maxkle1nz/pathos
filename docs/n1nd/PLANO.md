# PATHOS e N1ND · plano de produto

## O que merece a atenção de uma pessoa?

**PATHOS** existe porque trocar de agente não deveria transformar quem pediu o trabalho em gerente de contexto. Nosso norte é levar cada pedido até uma entrega verificável, preservando decisões e trazendo à pessoa apenas as escolhas que precisam dela. Mediremos intervenções do dono por entrega aceita, retomadas sem reexplicação e provas válidas na revisão atual.

**N1ND** existe porque repetir conteúdo e operações já verificados consome contexto e cria novas oportunidades de erro. Nosso norte é ser a primeira escolha dos agentes nas tarefas em que o computador preserva a qualidade com menor custo total. Mediremos trabalho eliminado, falsos acertos e custo por entrega aceita. Uma recusa correta é preferível a uma resposta inventada.

**JANITOR** mantém a orientação dos agentes próxima do produto. Cada fonte e destino precisa de autorização. Um documento sincronizado ainda pode conter uma orientação errada.

## Sequência e condições de aceite

| Etapa | Entrega | Como decidir se avançamos |
|---|---|---|
| 1 · Base comum | Instalador que confere N1ND e JANITOR, manuais em dois idiomas | Instalações isoladas dos dois clientes e consulta pelo Hermes compartilhado |
| 2 · Compilador de leitura | Resolver os itens conhecidos antes e depois de uma exceção | A ordem de itens independentes preserva respostas e índices. Uma dependência ou escrita impede a separação |
| 3 · Coordenação compacta | Guardar recibos localmente e transmitir só as exceções autorizadas | Comparar tokens, tempo e correções até o aceite com registro por braço, sem reimprimir o plano |
| 4 · Aprendizado coletivo | Converter repetições comprovadas em receitas revogáveis | Outro cliente resolve um caso novo e recusa uma variante incompatível |
| 5 · Uso cotidiano | Observar missões sem instruções sobre a ferramenta | Economia líquida positiva e qualidade equivalente em projetos distintos, incluindo as falhas |

## Evidências locais de 15 de dezembro de 2026

As duas primeiras etapas têm provas locais. A ativação de hooks em sessões já abertas e a publicação de uma versão única são verificações separadas.

Em 30 pares construídos sobre arquivos reais, o planejador anterior resolveu 45 de 135 itens e o novo resolveu 90. Das 45 pendências finais, 35 exigiam interpretação e dez leituras foram recusadas pelo filtro de conteúdo. O volume projetado para encaminhamento passou de 5.975 para 3.350 bytes. Pedido, resposta completa do CLI e encaminhamento projetado passaram de 67.004 para 112.652 bytes. O ganho depende de manter os recibos fora do contexto do modelo.

Em dois lotes adicionais de seis missões por braço, quatro sessões independentes do mesmo GPT executaram o trabalho. Conferimos 96 resultados mecânicos e lemos 24 explicações. O novo planejador resolveu 48 leituras e o antigo nenhuma. Os dois conjuntos favorecem a correção de ordem e grafia. Uma falha inicial de preparação afetou o primeiro braço antigo. As comparações não medem adoção espontânea.

O custo de coordenação compartilhado não foi isolado por braço. Não use volume de tokens como promessa de economia financeira. A próxima rodada deve medir a coordenação em sessões separadas, alternar a ordem de partida e comparar também com um script disponível.

## L1GHT e recuperação de decisões · 15 de dezembro de 2026

Dois coordenadores GPT-6.3 Astra receberam um lote de 30 escolhas de testes cada. Ambos acertaram as 30 na primeira tentativa. Dos 90 pedidos mecânicos por braço, 79 foram resolvidos e 11 recusados. A saída do CLI caiu de 82.990 para 13.631 bytes incluindo revalidação. Os dois coordenadores receberam os mesmos 5.321 bytes após filtragem. Incluindo os despachos individuais, o total passou de 170.682 para 170.964 tokens. A preparação comum e a análise ficaram separadas. É um empate prático sem estimativa financeira.

Em laboratório, o seletor do JANITOR sem adaptação escolheu corretamente em 5 dos 30 casos na ordem original, sempre a segunda opção. Ao exigir que a escolha se mantivesse após inverter as opções, sobrou 1 acerto, 26 abstenções e 3 bloqueios de entrada. Em 15 perguntas cujo requisito adicional não constava nos títulos, houve 12 abstenções e 3 bloqueios. Os dois conjuntos levaram cerca de 153 segundos em CPU. Isso avalia títulos, sem provar cobertura pelo corpo do teste.

Um protótipo separado guardou apenas hashes de decisões conferidas. Outro processo releu as fontes atuais e recuperou 30 de 30 escolhas em 67 ms, incluindo a inicialização. Acertou também 30 inversões de ordem e recusou 195 variações negativas ou conflitantes. A memória vazia não respondeu a nenhuma. O teste reutilizou as mesmas decisões. Ainda falta medir demanda espontânea, revogação e custo de aprender antes de ativar nos clientes.

## Cerebras como seletor experimental · 15 de dezembro de 2026

Com os mesmos 30 temas e 15 casos sem suporte no título, o qwen-3.8-27b no Cerebras recebeu apenas perguntas e títulos revisados, em duas ordens. Exigimos concordância ao inverter os candidatos. A primeira tentativa de compactar a resposta em nove dígitos devolveu oito. Passamos a exigir um campo por caso.

| Configuração | Acertos estáveis em 30 | Falsos positivos em 15 | Tempo somado das chamadas |
| --- | ---: | ---: | ---: |
| Lotes de nove | 24 | 12 | 3,49 s |
| Lotes com instruções mais restritivas | 8 | 4 | 3,84 s |
| Perguntas individuais com instruções ajustadas | 16 | 3 | 35,59 s |

Os ajustes reutilizaram a mesma amostra. Modelo, prompt e agrupamento diferem do piloto local. O ensaio mede triagem por títulos. Ainda faltam uma amostra independente e validação do conteúdo antes de qualquer aceite. As 111 chamadas incluindo a tentativa inválida consumiram 46.901 tokens de entrada e 2.512 de saída. Estimativa de US$ 0,0502 pelas tarifas locais do Headlight, sem incluir trabalho de coordenação ou significar desconto na fatura.

## Seleção de funções e documentação · 15 de dezembro de 2026

Em 30 pedidos sintéticos com duas descrições por pedido, exigimos a mesma escolha com as opções invertidas. Jev 1.14.0 e Qwen 3.8 27B no Cerebras acertaram os 15 alvos únicos, recusaram 10 ausências e aceitaram indevidamente 2 de 5 ambiguidades cada. Exigir concordância entre provedores ainda deixou um falso positivo. A mediana por chamada foi 170 ms no Jev e 350 ms no Qwen. O Jev informou 24.808 tokens de entrada e 3.575 de saída. O Qwen informou 13.952 e 420. O custo estimado de 60 chamadas foi US$ 0,00104 para o Jev considerando apenas entrada, conforme o medidor histórico, e US$ 0,01444 para o Qwen. Não inclui coordenação.

Em uma variação exploratória, o Qwen avaliou cada descrição separadamente. Aceitar somente uma resposta positiva recuperou 14 de 15 alvos únicos sem falso positivo nas 15 negativas. Repetir com amostra independente antes de adotar.

Em outro piloto, oito diffs sintéticos curtos pediram revisão de uma frase de manual em português. Inkling 2 Small preservou a opção depreciada e a nova, a exigência de --apply e o escopo limitado do SHA-256 para YAML. GPT-OSS 120B omitiu a opção nova e Qwen a depreciação. Ambos mantiveram a frase sobre JSON sem mencionar o novo suporte ao hash de YAML. A instrução permitia manter a frase quando ainda era válida. A mediana foi 387 ms no Inkling, 308 ms no GPT-OSS e 294 ms no Qwen, em chamadas concorrentes. Os dois primeiros usaram esforço baixo e o último, sem raciocínio. Sem medição de PR longo, saturação ou revisão de imagens. Nenhuma troca automática do JANITOR.

## Manuais extensos e trechos verificados · 15 de dezembro de 2026

Três manuais sintéticos de 216 linhas e aproximadamente 24 KB cada continham 12 mudanças esperadas no total. Um simulador local procurou nomes de opções do diff, incluindo repetições, e passou as linhas ao N1ND para montagem por referência com conferência de SHA-256. Os recortes tinham 6, 30 e 6 linhas. O segundo exigiu três grupos de referências. Cada modelo recebeu os três manuais completos e depois os recortes, alternando a ordem por caso. Foram 18 chamadas ao Cerebras. A saída era um mapa de números de linha e frases, com teto de 1.800 tokens. O avaliador recusou respostas truncadas, descartou linhas byte a byte iguais ao original e comparou a edição inteira com o gabarito preparado antes do ensaio.

| Modelo e entrada | Manuais exatos | Linhas corretas de 12 | Edições indevidas | Tokens de entrada + saída |
| --- | ---: | ---: | ---: | ---: |
| Inkling 2 Small integral | 3/3 | 12 | 0 | 20.580 + 2.099 |
| Inkling 2 Small trechos | 2/3 | 8 | 0, uma resposta truncada | 2.058 + 2.809 |
| GPT-OSS 120B integral | 1/3 | 11 | 2 | 19.496 + 1.209 |
| GPT-OSS 120B trechos | 1/3 | 12 | 2 | 1.959 + 1.185 |
| Qwen 3.8 27B integral | 0/3 | 8 | 3 | 21.335 + 1.226 |
| Qwen 3.8 27B trechos | 3/3 | 12 | 0 | 1.944 + 283 |

O Qwen com trechos devolveu duas linhas redundantes. Sem descartá-las, apenas dois pacotes eram exatos. A reconstrução local produziu o mesmo texto final dos três resultados integrais aceitos do Inkling. O Qwen usou esforço desativado e os demais esforço baixo. As tarifas diferem. Tokens da API não incluem coordenação. O ensaio favorece correspondências literais, com nomes das opções presentes em todas as frases afetadas. Ainda faltam referências indiretas, alterações espalhadas entre documentos e revisão independente. Nenhuma edição automática foi habilitada.

### Referências indiretas em dois manuais · 15/12/2026

Cinco diffs sintéticos de padrões numéricos, dois manuais de seis linhas por caso, nove mudanças esperadas e um caso já atualizado. A busca literal pela opção alcançou 4/9 edições. Buscar também pelo valor antigo permite recuperar as outras cinco nesta amostra. Comparamos texto integral e linhas com o número antigo, com referências verificadas pelo N1ND. As mesmas cinco tarefas passaram pelos três modelos em cada condição, totalizando 30 chamadas. Aceite exige todas as alterações exatas e nenhuma alteração extra, descartando linhas idênticas.

| Modelo | Casos exatos integral / recortes | Edições extras integral / recortes | Tokens totais integral / recortes |
|---|---|---|---|
| Inkling 2 Small | 5/5 e 5/5 | 0 e 0 | 4.919 e 5.035 |
| GPT-OSS 120B | 0/5 e 0/5 | 11 e 14 | 4.041 e 3.611 |
| Qwen 3.8 27B | 3/5 e 1/5 | 5 e 6 | 2.195 e 2.106 |

Só Inkling preservou o caso sem mudanças. No integral, todos acertaram as nove edições necessárias. GPT-OSS também modificou exemplos e histórico. Sugestão para o JANITOR em textos curtos com referências indiretas autorizadas e filtradas é preservar o contexto e revisar propostas de reserva antes de gravar. Recortar reduziu a entrada do Inkling de 1.826 para 1.596 tokens, mas a saída aumentou de 3.093 para 3.439. Uma execução por condição, sem inferência de custo líquido, integração ou garantia em documentos reais. A seleção numérica não cobre números escritos por extenso.

[Voltar ao N1ND](README.md) · [Conhecer o PATHOS](../../README.pt-BR.md)
