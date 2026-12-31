# Shopee: o valor total da NF-e passa a ser conferido em 12/01/2027

**O aviso** (30/12/2026; a data já foi 01/01, no 1664, e 06/01): a Shopee compara o valor total da nota com o valor que ela espera, aos poucos, e "divergências significativas" podem bloquear o
pedido. Quanto é "significativa" ela não disse.

**O valor esperado está com erro** (o mesmo aviso de 30/12): a Shopee achou "inconsistências" nos campos do `invoice_values`, sem dizer quais nem em que pedidos, e avisa quando corrigir. Até lá, a
diferença que `/valor-nf` mostra pode ser dela: não mudar nada no Bling só por causa da tela. Quando ela corrigir, conferir de novo os pedidos dos últimos 45 dias (o valor vem na hora, da API).

**A conta dela** (aviso 1664):

    produtos (preço cheio)
    − descontos da loja (desconto do anúncio, cupom da loja, Pix pago pela loja)
    − o MENOR entre: descontos pagos pela Shopee (desconto, cupom, Pix) e comissão + taxa de serviço
    + frete pago pelo comprador
    + acréscimo do parcelamento

O resultado vem pronto no pedido: `get_order_detail`, pedindo `invoice_values` em `response_optional_fields` → `invoice_values.invoice_expected_value`.

**Aqui:** quem faz a nota é o Bling, com o que ele importa do pedido; este serviço só envia o XML. `/valor-nf` (tela, ADMIN_KEY) mostra, por loja, as notas que saem diferentes do esperado, de quanto e
com que parcela a diferença bate. Não corrige nota, não segura envio e não chama o Bling. Pedido em que a Shopee não disse o valor fica à parte, nunca como "igual". Pedido do Full: a nota é da Shopee.

**No Bling** (ajuda dele, "Como emitir NF-e complementar de valor para pedidos de marketplace"): na integração do marketplace, a importação do frete e a dos juros do marketplace precisam estar ligadas,
senão ficam fora da nota.
