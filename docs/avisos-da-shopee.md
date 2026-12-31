# Os avisos da Shopee (Open Platform) e o que cada um muda pra nós

O dono recebe os informes da Shopee por e-mail e traz pra conversa. Cada um entra aqui, com o que foi feito ou por que não precisa de nada. Vale pras três empresas (o serviço é um só).

| Aviso | Vale desde | Muda pra nós? | O que foi feito |
|---|---|---|---|
| Lista de pedidos atrasada no pico (02/12/2026) | 02/11/2026 | **Sim** | `modules/shopee-lista-atrasada.js` (abaixo) |
| Canais Locker 90029 e 90031 (03/12/2026) | 26/01/2027 | Não agora | Conferir a 1ª venda (abaixo) |
| Etiqueta por link, arquivos acima de 16 MB (16/10/2026) | sem prazo | Não | Nada: baixamos uma etiqueta por vez |
| Cancelamento parcial, canal Turbo (22/10/2026) | 28/09/2026 | Um acerto | A peça cancelada por falta de estoque não é devolução |
| Valor da NF-e conferido pela Shopee | 12/01/2027, aos poucos (era 01/01, depois 06/01) | **Sim** | `docs/shopee-valor-da-nota-2027.md` |
| Notas do Full: CNPJ obrigatório, inutilizadas, tipos 8 a 13, nome do arquivo (16/09, 07/11 e 25/11/2026) | era 30/10, 30/11 e 14/12; hoje 11/01/2027 | **Sim**, só o CNPJ | Pronto: `docs/shopee-fbs-mudancas-30-10-2026.md` |
| Indicador de presença na nota, `indPres` (24 e 26/11/2026) | 18/01/2027 (era 14/12) | Depende do Bling | O motor avisa antes da data (abaixo) |
| Declaração de acesso a dado do comprador, no lugar da lista de IPs (19/10/2026) | 23/10/2026 | O dono confere no console | Não usamos: deixar **desligado** (abaixo) |

## A lista atrasada no pico

No pico das campanhas o `get_order_list` responde com o campo `warning` ("Search result might be outdated…"): a lista vem velha, ou nem vem. Lido como resposta normal, isso é "nenhum pedido".

- **Prontos pra envio:** o motor completa com o `get_shipment_list`, que a Shopee diz estar em dia. Lido inteiro, a lista conta como completa.
- **Esperando a nota:** não há outra consulta. O motor faz o que veio, e o resto entra quando a Shopee atualizar. Depois de 30 min o admin vê o aviso "a Shopee está atrasando a lista de pedidos".
- **Vendas do dia, cancelados e valor da nota:** a resposta sai como incompleta, nunca como zero.
- **O canário do Mover** (venda que não chegou no Bling): fica "não verificado" naquela rodada.
- **Notificações (push) repetidas:** não usamos push da Shopee.

O que não se sabe: a cara real da resposta no pico (o código aceita o aviso no topo ou dentro de `response`, com lista ou sem) e se o `get_shipment_list` traz também os pedidos que esperam a nota.

## Locker (90029 pessoa física, 90031 empresa), a partir de 26/01/2027

São uma divisão da Retirada pelo Comprador de hoje (90023/90024). Nenhum código nosso decide pelo número do canal: o envio é organizado pelo que a própria Shopee diz que o pedido precisa
(`info_needed`: coleta ou postagem, e postagem quando dá pra escolher). Na 1ª venda de cada empresa, conferir:

1. com que nome o envio chega no Bling e no checkout. Na GOOD, o rótulo "Logistica Shopee" conta como Flex (`SHOPEE_LOGISTICA_FLEX_EMPRESAS`, no Mover);
2. se a etiqueta baixa e se o horário de coleta marcado faz sentido pro galpão.

## Etiqueta por link

O fluxo novo (`create_shipping_document_job` → `get_shipping_document_job_status` → `download_shipping_document_job`) existe pra arquivo acima de 16 MB. Pedimos uma etiqueta por pedido, muito menor que isso, e o fluxo
de hoje segue funcionando sem data pra acabar. Quando a Shopee marcar a data, a troca é em `modules/shopee-api.js` (`_docCreate`, `_docStatus`, `_docDownload`).

## Cancelamento parcial (só no canal Turbo)

O vendedor pode cancelar só o item que faltou no estoque; o resto do pedido segue. Quem decide é uma pessoa, no Seller Center: nenhum robô nosso cancela.

- Devoluções: o pedido que segue com uma peça cancelada (`cancelled_qty`) não é retorno. Só conta o que voltou (`returned_qty`).
- Margem: a tarifa já é dividida só pelo que seguiu (`active_qty`), no Mover, `lib/shopee-escrow.js`.

## Indicador de presença da nota (`indPres`), a partir de 18/01/2027

A nota que a gente manda pela API é recusada se o campo disser outra coisa que não 2 (internet) ou 9 (a distância, outros meios). Sem o campo, passa. Quem preenche é o Bling.

- O motor lê o campo em toda nota que baixa do Bling. Saiu diferente, o admin já vê agora: "a nota X saiu do Bling como venda presencial…". A nota segue sendo enviada: quem recusa é a Shopee, e a data já mudou uma vez.
- Se ela recusar, o pedido fica parado com o motivo em português (`nf_presenca_recusada`) e o envio não é organizado. Volta a andar sozinho quando a nota do pedido no Bling for outra, certa.
- Sem aviso nenhum na tela, as notas estão saindo certas.

## Dado do comprador (PII Necessity Declaration)

No console da Shopee (App List → o app → Go Live), a pergunta "Does this App require buyer PII access?" fica em **OFF** pros nossos apps. Ligada, só os IPs declarados acessam a API, e o endereço de saída do Render é
dividido e pode mudar: a integração pararia. Nada nosso precisa do dado do comprador sem máscara: a nota sai do Bling, que tem o app dele.

- O serviço não pede mais o endereço do comprador (`recipient_address`): pedia por hábito, ninguém usava, e a rota de conferência `margem-pedidos?raw=1` o devolvia.
- O único dado do comprador que lemos é o apelido (`buyer_username`), pra mostrar na venda do dia até o Bling importar. Se vier com asteriscos, não muda nada.
