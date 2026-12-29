# Shopee — mudanças nas APIs de NF do Full (FBS): valem a partir de 11/01/2027

Avisos da Shopee: 16/09/2026 (dizia 30/10/2026), depois adiado sem data, e 29/12/2026 com a data nova, **11/01/2027** ("até essa data,
as APIs continuam funcionando normalmente, sem alterações"). O nome deste arquivo ficou com a data antiga.

## O que nos afeta: o CNPJ no pedido das notas

O `generate_fbs_invoices` passa a exigir o CNPJ, um por pedido, de filial registrada. Antes da data a Shopee pode **recusar** o campo (recusou em
16/09, com a importação parada); depois, recusa sem ele.

**Ninguém liga nem desliga nada** (29/12/2026, `modules/fbs-nf.js` › `fbsGerar`):

- até 10/01 o pedido vai sem o CNPJ; de 11/01 em diante, com ele (meia-noite de São Paulo);
- se a Shopee recusar esse jeito, vai do outro, uma vez, e a busca seguinte já começa pelo que serviu. Se a data mudar de novo, a busca segue;
- recusa de login, permissão, limite ou sistema ocupado não gasta outro pedido; resposta perdida também não (a Shopee pode ter gerado);
- a env `FBS_ENVIAR_CNPJ` **não é mais lida**: pode ficar como está, ou ser apagada do Render.

O CNPJ o sistema descobre: é o do emitente mais frequente nas notas de saída já importadas (posições 7 a 20 da chave de acesso; o dono confirmou que não há
CNPJ separado de filial). `FBS_CNPJ_<LOJA>` ganha do descoberto, se um dia for outro. O aviso no painel só aparece pra loja que usa o Full e de quem não se sabe
o CNPJ, a partir de 5 dias antes.

**Nota de outra empresa no pacote** (A241): a que não é da loja fica fora do lote, do de-para e do CNPJ aprendido, e aparece em `outro_emitente`, com o motivo.
Saída: o emitente tem que ser a empresa (mesma raiz de CNPJ). Entrada: o emissor pode ser de fora, mas o destinatário tem que ser a empresa.

## O que NÃO nos afeta

| mudança do aviso | por que não afeta |
|---|---|
| novo `file_name` `{CNPJ}FULLInvoiceXML{n}.zip` | nós mesmos nomeamos os zips que salvamos (`<loja>-saida-atual.zip`) |
| novos `document_type`: 8 exportação, 9 cancelamento, 10 devolução de exportação, 11 transferência, 12 remessa de transferência, 13 transferência reversa | só pedimos os tipos que já usamos; nenhum vira obrigatório |
| `document_status = 3` (inutilizada) | só vem se pedir. Pode servir um dia pra contabilidade, na sequência da série |
| push `fbs_br_invoice_issued_push` | não usamos |
| `download_fbs_invoices` | o aviso diz que não muda |

## Empresa que passar a ter Full depois

O serviço não guarda "esta empresa não tem Full": cada rodada pergunta à Shopee. No dia em que a Girassol ou a GOOD ligarem o Full: com `<PREFIXO>_FBS=0`, tire a env
(ou ponha `1`); no modo automático, nada. De 11/01 em diante, porém, a **primeira** busca de uma loja nova não tem nota de onde tirar o CNPJ: defina `FBS_CNPJ_<LOJA>`
(o painel pede).
