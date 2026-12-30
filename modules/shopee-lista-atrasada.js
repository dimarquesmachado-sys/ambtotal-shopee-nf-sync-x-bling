'use strict';
/* modules/shopee-lista-atrasada.js — 29/12/2026: A LISTA DE PEDIDOS QUE A PRÓPRIA SHOPEE DIZ ESTAR ATRASADA.
   O aviso da Shopee de 02/12/2026 (vale desde 02/11/2026): no pico das campanhas o get_order_list e o search_package_list podem responder com o campo novo `warning` —
   "Search result might be outdated. Query v2.order.get_shipment_list for more up-to-date information" —, com a lista velha ou sem lista nenhuma. Quem não lê o campo entende
   "nenhum pedido". Os prontos pra envio têm outra consulta, em dia: o get_shipment_list. Pros que esperam a nota, pras vendas do dia e pros cancelados não há outra: a lista vale
   pelo que trouxe e fica dita como incompleta.
     aviso(data) → o texto do aviso, ou null. Só o da lista atrasada: outro `warning` da Shopee não muda nada aqui
     MOTIVO      → como isso é dito a quem consome a lista */
const MOTIVO = 'a Shopee avisou que a lista de pedidos pode estar atrasada';
const ATRASADA = /outdated|up-to-date|get_shipment_list/i;
function aviso(data) {
  if (!data || typeof data !== 'object') return null;
  const textos = [data.warning, data.response && data.response.warning].map((w) => (w == null || w === '' ? '' : typeof w === 'string' ? w : JSON.stringify(w)));
  return textos.find((t) => ATRASADA.test(t)) || null;
}
module.exports = { aviso, MOTIVO };
