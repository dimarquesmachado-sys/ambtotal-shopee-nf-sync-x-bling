# Shopee: o valor total da NF-e passa a ser conferido em 06/01/2027

**O aviso** (chegou em 29/12/2026; o anterior, 1664, dizia 01/01/2027): a Shopee compara o valor total da nota com o valor que ela espera, aos poucos, e "divergências significativas" podem bloquear o
pedido. Quanto é "significativa" ela não disse.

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
