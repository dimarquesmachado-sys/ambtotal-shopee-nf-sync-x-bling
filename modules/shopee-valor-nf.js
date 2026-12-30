'use strict';
/* modules/shopee-valor-nf.js — 29/12/2026: O VALOR DA NF-e × O VALOR QUE A SHOPEE ESPERA.
   O aviso da Shopee que o dono trouxe: a partir de 12/01/2027 (a data já foi 01/01 e 06/01) ela passa a conferir o valor total da nota, aos poucos; "divergências significativas" podem bloquear o pedido. O valor que ela
   aceita vem no próprio pedido (get_order_detail › invoice_values.invoice_expected_value, só se pedir), e a nota que ela já tem também (invoice_data.total_value).
   30/12/2026: ela avisou que os campos do invoice_values estão com erro do lado dela, e que avisa quando corrigir: até lá a tela diz que a diferença pode ser da Shopee.
   Quem faz a nota é o Bling, com o que ele importou do pedido (produtos, descontos, frete, juros). Aqui ninguém corrige nota nem segura envio: a conferência mostra, ANTES da data, quantas
   notas sairiam diferentes, de quanto, e com que parcela do pedido a diferença bate — é o que diz qual ajuste fazer no Bling.
   SÓ LEITURA, só a Shopee (nada no Bling). Sem dado de comprador. "Não sei" não vira zero: sem o valor esperado, ou sem a nota, o pedido fica à parte.
     conferir(pedido) → { order_sn, dia, situacao, nota, valor_nota, esperado, diferenca, bate_com, partes } | null (não é pra conferir: cancelado, sem pagar)
        situacao: 'igual' | 'diferente' | 'sem_nota' (a Shopee não tem nota nele) | 'sem_esperado' (a Shopee não disse o valor) | 'full' (a nota é da Shopee)
     rodar(loja, { dias, agora }) → { ok, loja, dias, resumo, pedidos, parcial, motivos }                                                                                                    */
const shopee = require('./shopee-api'), listaAtrasada = require('./shopee-lista-atrasada');
const { quemEnvia } = require('./shopee-nf-conferencia');

const JANELA = 15 * 86400;   /* o maior intervalo que o get_order_list aceita */
const CAMPOS = 'invoice_data,invoice_values,order_status,fulfillment_flag,package_list,shipping_carrier';
const FORA = new Set(['UNPAID', 'CANCELLED', 'IN_CANCEL']);
/* centavos inteiros, ou null. Zero, na Shopee, é o campo que ela não preencheu (o exemplo do aviso vem todo zerado) */
const cent = (v) => { const n = v === null || v === undefined || v === '' || typeof v === 'boolean' ? NaN : Number(v); return Number.isFinite(n) ? Math.round(n * 100) : null; };
const positivo = (v) => { const c = cent(v); return c !== null && c > 0 ? c : null; };
const dia = (s) => (Number(s) > 0 ? new Date(Number(s) * 1000 - 3 * 3600e3).toISOString().slice(0, 10) : null);

/* A conta que a Shopee publicou (aviso 1664): produtos − descontos da loja − o MENOR entre (descontos pagos pela Shopee) e (comissão + taxa de serviço) + frete pago pelo comprador + acréscimo
   do parcelamento. As parcelas vêm no pedido ou por item (invoice_values.item_breakdown, somado aqui). Os nomes mudaram entre os avisos: valem os dois. */
/* o que faz a nota sair A MAIS (o Bling não descontou) e A MENOS (não somou, ou descontou o que não entra na conta) */
const A_MAIS = { seller_discount: 'desconto da loja', voucher_from_seller: 'cupom da loja', pix_discount_seller: 'desconto do Pix pago pela loja', shopee_discount: 'desconto da Shopee', voucher_from_shopee: 'cupom da Shopee', pix_discount_shopee: 'desconto do Pix pago pela Shopee' };
const A_MENOS = { buyer_paid_shipping_fee: 'frete pago pelo comprador', buyer_transaction_fee: 'juros do parcelamento', payment_promotion: 'promoção do meio de pagamento', coins: 'moedas Shopee' };
const DA_SHOPEE = ['shopee_discount', 'voucher_from_shopee', 'pix_discount_shopee'], TAXAS = ['commission_fee', 'commision_fee', 'service_fee'];
/* o valor de um campo em centavos: o do pedido, ou a soma dos itens */
function leitor(iv) { const itens = Array.isArray(iv.item_breakdown) ? iv.item_breakdown.filter(Boolean) : []; return (k) => Math.abs(cent(iv[k]) || itens.reduce((s, x) => s + (cent(x[k]) || 0), 0)); }
/* as parcelas que podem explicar uma diferença daquele lado → [[nome, centavos]] */
function parcelas(iv, aMais) {
  const le = leitor(iv), soma = (l) => l.reduce((s, k) => s + le(k), 0);
  const pago = soma(DA_SHOPEE), teto = soma(TAXAS), passou = teto > 0 && pago > teto;
  /* passou do teto da comissão: o que entra na nota é o teto, e não cada desconto da Shopee inteiro */
  const r = Object.entries(aMais ? A_MAIS : A_MENOS).filter(([k]) => !(passou && DA_SHOPEE.includes(k))).map(([k, nome]) => [nome, le(k)]);
  if (passou) r.push(aMais ? ['desconto da Shopee até o teto da comissão', teto] : ['desconto da Shopee acima da comissão', pago - teto]);
  return r.filter(([, v]) => v > 0);
}
/* a diferença bate com uma parcela, ou com a soma de duas? (Codex #68: as duas buscas, sempre) Com mais de uma explicação, não diz: seria palpite */
function bateCom(dif, iv) {
  const x = parcelas(iv, dif > 0), bate = (v) => Math.abs(v - Math.abs(dif)) <= 1, r = x.filter(([, v]) => bate(v)).map(([n]) => n);
  for (let i = 0; i < x.length; i++) for (let j = i + 1; j < x.length; j++) if (bate(x[i][1] + x[j][1])) r.push(x[i][0] + ' + ' + x[j][0]);
  if (r.length) return r.length === 1 ? r[0] : null;
  /* 29/12: nas maiores diferenças que o dono trouxe, nada sozinho explicava. Só quando é assim: até três causas juntas, com sinal (o cupom que faltou descontar e a moeda descontada a mais) */
  const y = [...parcelas(iv, true).map(([n, v]) => [n, v]), ...parcelas(iv, false).map(([n, v]) => [n, -v])], certo = (v) => Math.abs(v - dif) <= 1, achou = [];
  for (let i = 0; i < y.length; i++) for (let j = i + 1; j < y.length; j++) { const d = y[i][1] + y[j][1]; if (certo(d)) achou.push([y[i][0], y[j][0]]); for (let k = j + 1; k < y.length; k++) if (certo(d + y[k][1])) achou.push([y[i][0], y[j][0], y[k][0]]); }
  return achou.length === 1 ? achou[0].join(' + ') : null;
}
/* sem motivo claro, vai o que a Shopee mandou do pedido: só dinheiro, por nome conhecido (nada de comprador) → [[nome, centavos]] */
const OUTRAS = { original_price: 'produtos (preço cheio)', product_value: 'valor dos produtos', discount_value: 'descontos somados', buyer_total_amount: 'pago pelo comprador', commission_fee: 'comissão', commision_fee: 'comissão', service_fee: 'taxa de serviço', comission_service_fee: 'comissão + taxa de serviço', commission_deducted: 'desconto abatido da comissão',
  service_fee_deducted: 'desconto abatido da taxa de serviço', buyer_service_fee: 'taxa cobrada do comprador', insurance_premium: 'seguro', bulky_handling_fee: 'taxa de volume grande', installation_price: 'instalação' };
function partes(iv) { const le = leitor(iv); return Object.entries({ ...OUTRAS, ...A_MAIS, ...A_MENOS }).map(([k, nome]) => [nome, le(k)]).filter(([, v]) => v > 0); }
/* o 1º aviso dizia lista, o 2º mostra um objeto. Lista com mais de um: não se sabe qual vale */
function valores(p) { const v = p.invoice_values, x = Array.isArray(v) ? (v.length === 1 ? v[0] : null) : v; return x && typeof x === 'object' ? x : {}; }
function conferir(p) {
  if (!p || !p.order_sn || FORA.has(String(p.order_status || '').toUpperCase())) return null;
  const iv = valores(p), nf = p.invoice_data && typeof p.invoice_data === 'object' ? p.invoice_data : {};
  const esperado = positivo(iv.invoice_expected_value), valor = positivo(nf.total_value), temNota = !!(nf.access_key || nf.number);
  const r = { order_sn: String(p.order_sn), dia: dia(p.create_time), nota: nf.number ? String(nf.number) : null, valor_nota: valor, esperado, diferenca: null, bate_com: null };
  if (quemEnvia(p).full) return Object.assign(r, { situacao: 'full' });
  if (esperado === null) return Object.assign(r, { situacao: 'sem_esperado' });
  if (!temNota || valor === null) return Object.assign(r, { situacao: 'sem_nota' });
  r.diferenca = valor - esperado; const igual = Math.abs(r.diferenca) <= 1;   /* 1 centavo é arredondamento */
  if (igual) return Object.assign(r, { situacao: 'igual' });
  r.bate_com = bateCom(r.diferenca, iv); if (!r.bate_com) r.partes = partes(iv);
  return Object.assign(r, { situacao: 'diferente' });
}

const recusa = (r) => String((r && r.data && (r.data.message || r.data.error)) || 'a Shopee não respondeu a lista').slice(0, 160);
async function listar(loja, de, ate, motivos) {
  const sns = [], vistos = new Set(); let cursor = '';
  for (let pg = 0; ; pg++) {
    if (pg === 40) { motivos.push('mais pedidos do que cabe numa conferência'); break; }
    const r = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_list', 'GET', null, 'time_range_field=create_time&time_from=' + de + '&time_to=' + ate + '&page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    const x = r.ok && r.data && r.data.response, velha = r.ok && listaAtrasada.aviso(r.data); if (velha && !motivos.includes(listaAtrasada.MOTIVO)) motivos.push(listaAtrasada.MOTIVO);
    if (velha && !(x && Array.isArray(x.order_list))) break;   /* (só o aviso, sem lista) */
    if (!x || !Array.isArray(x.order_list)) throw new Error('a Shopee recusou a lista de pedidos: ' + recusa(r));
    for (const o of x.order_list) if (o && o.order_sn) sns.push(String(o.order_sn));
    if (!x.more) break; cursor = x.next_cursor || ''; if (!cursor || vistos.has(cursor)) { motivos.push('a Shopee disse que havia mais pedidos e não deu como chegar neles'); break; } vistos.add(cursor);
  }
  return sns;
}
async function rodar(loja, { dias, agora } = {}) {
  const n = Math.min(Math.max(parseInt(dias, 10) || 15, 1), 45), fim = Math.floor((agora || Date.now()) / 1000), motivos = [], sns = new Set();
  for (let ate = fim, ini = fim - n * 86400; ate > ini; ate -= JANELA) for (const s of await listar(loja, Math.max(ini, ate - JANELA), ate, motivos)) sns.add(s);
  const todos = [...sns], pedidos = []; let semDetalhe = 0;
  for (let i = 0; i < todos.length; i += 50) {
    const lote = todos.slice(i, i + 50); let r; try { r = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_detail', 'GET', null, 'order_sn_list=' + encodeURIComponent(lote.join(',')) + '&response_optional_fields=' + CAMPOS); } catch (e) { r = { ok: false, data: { message: String((e && e.message) || e) } }; }
    const l = r.ok && r.data && r.data.response && r.data.response.order_list; if (!Array.isArray(l)) { semDetalhe += lote.length; if (!motivos.some((m) => m.startsWith('a Shopee não abriu'))) motivos.push('a Shopee não abriu parte dos pedidos: ' + recusa(r)); continue; }
    const veio = new Set(l.filter(Boolean).map((p) => String(p.order_sn))); semDetalhe += lote.filter((s) => !veio.has(s)).length;
    for (const p of l) { const x = conferir(p); if (x) pedidos.push(x); }
  }
  if (todos.length && semDetalhe === todos.length) throw new Error(motivos.pop() || 'a Shopee não abriu nenhum pedido');
  const quantos = (s) => pedidos.filter((p) => p.situacao === s).length, dif = pedidos.filter((p) => p.situacao === 'diferente');
  const resumo = { pedidos: pedidos.length, iguais: quantos('igual'), diferentes: dif.length, maiores: dif.filter((p) => p.diferenca > 0).length, menores: dif.filter((p) => p.diferenca < 0).length, sem_nota: quantos('sem_nota'), sem_esperado: quantos('sem_esperado'), full: quantos('full'), sem_detalhe: semDetalhe };
  return { ok: true, loja: loja.key, dias: n, resumo, pedidos, parcial: motivos.length > 0 || semDetalhe > 0, motivos };
}

module.exports = { conferir, rodar };
