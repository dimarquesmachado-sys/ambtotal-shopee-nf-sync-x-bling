'use strict';
/* modules/shopee-consulta-devolucao.js — 23/12/2026, auditoria do Codex de 14/12, ficha A267:
   "Consulta recusada vira pedido inexistente ou retorno ainda em trânsito".

   As consultas que o Devoluções faz na hora do bipe (o pedido cancelado por insucesso, o índice rastreio → pedido) e a da
   chegada no estoque respondiam "não encontrado" / "ainda não chegou" também quando a Shopee RECUSAVA a consulta (token,
   403, erro no corpo, resposta sem a lista). O estoquista via "não é Shopee" numa devolução da Shopee.

   A regra daqui: só é "não existe" o que a Shopee RESPONDEU que não existe. Consulta que falhou é `indisponivel`, com a
   ETAPA e o código do erro da Shopee (código não é segredo) — o Devoluções mostra e deixa tentar de novo.

   ⚠️ O que eu NÃO sei (sem resposta real em mãos): qual código a Shopee devolve no get_order_detail e no
   get_tracking_number pra um pedido que não é da loja. Por isso: `error_not_found` (o código que este serviço já viu a
   Shopee usar pra "não existe") vale como ausência conferida; e no rastreio de UM pedido, só erro com cara de acesso
   (token, permissão, limite, servidor) marca o índice como incompleto — os outros ficam CONTADOS por código em
   `sem_rastreio_por_erro`, pra gente ver os códigos de verdade e ajustar. */
const shopee = require('./shopee-api');

function erroDaShopee(data) {
  if (!data || typeof data !== 'object') return 'resposta que nao da pra ler';
  return (String(data.error || 'erro sem codigo') + (data.message ? ' / ' + String(data.message) : '')).slice(0, 200);
}
/* erro que significa "a consulta nao aconteceu" (e nao "a Shopee respondeu sobre este pedido") */
function falhaDeAcesso(data) {
  const t = String((data && data.error) || '') + ' ' + String((data && data.message) || '');
  return /auth|permi|token|sign|access|rate|limit|too many|busy|server|inner|internal|timeout|system|unavailable/i.test(t);
}
const NAO_EXISTE = /^error_not_found$/i;

/* O PEDIDO (a rota ?pedido=): { tipo: 'pedido', ped } | { tipo: 'ausente', motivo } | { tipo: 'indisponivel', etapa, erro, shopee_erro } */
function lerPedido(ro, osn) {
  const alvo = String(osn || '').trim().toUpperCase();
  if (!ro || !ro.ok) {
    const cod = String((ro && ro.data && ro.data.error) || '');
    if (NAO_EXISTE.test(cod)) return { tipo: 'ausente', motivo: 'pedido nao existe nesta loja' };
    return { tipo: 'indisponivel', etapa: 'get_order_detail', erro: 'Shopee get_order_detail: ' + erroDaShopee(ro && ro.data), shopee_erro: cod || null };
  }
  const lista = ro.data && ro.data.response && ro.data.response.order_list;
  if (!Array.isArray(lista)) return { tipo: 'indisponivel', etapa: 'get_order_detail', erro: 'Shopee get_order_detail: resposta sem a lista de pedidos', shopee_erro: null };
  const ped = lista.find((p) => p && String(p.order_sn || '').trim().toUpperCase() === alvo);
  if (!ped) return { tipo: 'ausente', motivo: 'pedido nao existe nesta loja' };
  return { tipo: 'pedido', ped };
}

/* A fatia da lista de devolucoes veio CORTADA? (so a 1a pagina de cada fatia e lida.) Quem manda e o `more` da Shopee:
   true = tem mais; false = acabou, mesmo com a pagina cheia (Codex #49: 100 exatas com `more: false` e fatia INTEIRA).
   So sem o `more` na resposta a pagina cheia (100) conta como "pode ter mais". */
function listaCortada(data, parte) {
  const more = data && data.response && data.response.more;
  if (more === true) return true;
  if (more === false) return false;
  return Array.isArray(parte) && parte.length >= 100;
}

/* A CHEGADA (a rota /:loja/devolucao): com o que as etapas devolveram, diz se da pra afirmar alguma coisa.
   null = pode responder; senao { etapa, erro } = indisponivel. */
function falhaDaChegada({ listErro, achado, returnSn, detErro, detalhe }) {
  if (!achado && !returnSn && listErro) return { etapa: 'get_return_list', erro: 'Shopee get_return_list: ' + String(listErro).slice(0, 200) };
  if (returnSn && (detErro || !detalhe)) return { etapa: 'get_return_detail', erro: 'Shopee get_return_detail: ' + String(detErro || 'resposta sem o detalhe').slice(0, 200) };
  return null;
}

// =============================================================================
// O INDICE rastreio -> pedido cancelado (veio do server.js, igual — com as marcas de "incompleto" do A267).
// Construcao pesada (lista + detail + get_tracking_number) roda em
// background - pre-aquecida no boot e renovada a cada 25min. O bipe do
// estoquista sempre encontra indice quente (~2s).
// =============================================================================
async function construirIndiceTracking(loja, diasIdx = 60) {
  const _t0 = Date.now();
  const agora = Math.floor(Date.now() / 1000);
  const FATIA_T = 14 * 86400;
  const detalhesPorSn = {};
  const incompleto = [];            // (A267) o que NAO deu pra ler: com isto, "nao esta no indice" nao e "nao existe"
  const semRastreioPorErro = {};    // (A267) codigo do erro da Shopee -> quantos pedidos ficaram sem rastreio por ele
  let fimT = agora;
  // 1) lista pedidos CANCELLED em fatias de 14d
  while (fimT > agora - diasIdx * 86400) {
    const iniT = Math.max(agora - diasIdx * 86400, fimT - FATIA_T);
    let cursor = '';
    for (let pg = 0; pg < 6; pg++) {
      await new Promise(s => setTimeout(s, 250));
      const rl = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_list', 'GET', null,
        `time_range_field=create_time&time_from=${iniT}&time_to=${fimT}&page_size=100&order_status=CANCELLED${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (!rl.ok) { incompleto.push('a lista dos cancelados: ' + erroDaShopee(rl.data)); break; }
      if (!Array.isArray(rl.data?.response?.order_list)) { incompleto.push('a lista dos cancelados: resposta sem a lista'); break; }
      for (const o of rl.data.response.order_list) detalhesPorSn[o.order_sn] = null;
      if (!rl.data?.response?.more) break;
      cursor = rl.data?.response?.next_cursor || '';
      if (!cursor) { incompleto.push('a lista dos cancelados: a Shopee disse que tem mais e nao mandou o cursor'); break; }
      if (pg === 5) incompleto.push('a lista dos cancelados: mais de 600 num trecho de 14 dias (li so os 600 primeiros)');
    }
    fimT = iniT - 1;
  }
  // 2) detail em lotes de 50 - so pra montar itens (item_list/status).
  // NOTA (v2.2.5): confirmado via JSON cru que pedidos CANCELADOS por
  // insucesso NAO trazem tracking no package_list (so package_number,
  // logistics_status...). O tracking vem SO do get_tracking_number.
  // v2.2.7 - se o detail nao retornar um pedido, guardamos um placeholder
  // {order_sn} mesmo assim, pra ele NAO sumir do passo 3 (o tracking vem
  // do get_tracking_number por order_sn, independe do detail).
  const sns = Object.keys(detalhesPorSn);
  for (const osn of sns) detalhesPorSn[osn] = { order_sn: osn, _tracking: null }; // garante objeto p/ todos
  for (let i = 0; i < sns.length; i += 50) {
    await new Promise(s => setTimeout(s, 300));
    const lote = sns.slice(i, i + 50);
    const rd = await shopee.shopeeApiCall(loja, '/api/v2/order/get_order_detail', 'GET', null,
      `order_sn_list=${encodeURIComponent(lote.join(','))}&response_optional_fields=item_list,order_status,package_list`);
    if (!rd.ok) incompleto.push('o detalhe de ' + lote.length + ' pedido(s): ' + erroDaShopee(rd.data));
    else if (!Array.isArray(rd.data?.response?.order_list)) incompleto.push('o detalhe de ' + lote.length + ' pedido(s): resposta sem a lista');
    for (const ped of (rd.ok && Array.isArray(rd.data?.response?.order_list) ? rd.data.response.order_list : [])) {
      ped._tracking = null; // preenchido no passo 3 (fonte real)
      detalhesPorSn[ped.order_sn] = ped; // enriquece com item_list/status
    }
  }
  // 3) get_tracking_number e a FONTE PRIMARIA do BR pros cancelados.
  // v2.3.0 - DIAGNOSTICO CONFIRMADO: cancelados tem 2 tipos de logistica:
  //   LOGISTICS_DELIVERY_FAILED = pacote postado que falhou entrega -> TEM BR
  //     (sao os "insucessos" reais que voltam pra bancada)
  //   LOGISTICS_INVALID = cancelado antes de postar -> NUNCA teve pacote/BR
  // Entao so consultamos get_tracking_number pros que tiveram remessa real -
  // pular os INVALID economiza a maioria das chamadas (construcao bem mais
  // rapida) sem perder nenhum pacote de verdade.
  const teveRemessa = (ped) => {
    const st = (ped.package_list || [])[0]?.logistics_status || '';
    // aceita qualquer status que NAO seja INVALID (failed, delivered-then-
    // returned, in transit reverso, etc) - so exclui o que nunca postou
    return st && st !== 'LOGISTICS_INVALID';
  };
  const todosParaTrk = Object.values(detalhesPorSn).filter(p => p && teveRemessa(p));
  const buscaTrk = async (ped, tentativa = 1) => {
    try {
      const rt = await shopee.shopeeApiCall(loja, '/api/v2/logistics/get_tracking_number', 'GET', null,
        `order_sn=${encodeURIComponent(ped.order_sn)}`);
      const tn = rt.ok ? rt.data?.response?.tracking_number : null;
      if (tn) { ped._tracking = tn; return; }
      // rate limit / erro transitorio -> 1 retry apos pausa
      const msg = JSON.stringify(rt.data || {});
      if (tentativa === 1 && /rate|limit|too many|busy/i.test(msg)) {
        await new Promise(s => setTimeout(s, 1200));
        return buscaTrk(ped, 2);
      }
      /* (A267) sem rastreio: a Shopee RESPONDEU que nao tem (ok, ou um erro so daquele pedido) — e resposta, fica contada
         por codigo; ou a consulta nao aconteceu (token, permissao, limite, servidor) — ai o indice ficou com buraco */
      if (!rt.ok) {
        const cod = String((rt.data && rt.data.error) || 'sem codigo').slice(0, 60);
        semRastreioPorErro[cod] = (semRastreioPorErro[cod] || 0) + 1;
        if (falhaDeAcesso(rt.data)) incompleto.push('o rastreio de pedido(s) cancelado(s): ' + erroDaShopee(rt.data));
      }
    } catch (e) {
      if (tentativa === 1) { await new Promise(s => setTimeout(s, 1200)); return buscaTrk(ped, 2); }
      incompleto.push('o rastreio de pedido(s) cancelado(s): ' + String((e && e.message) || e).slice(0, 120));
    }
  };
  for (let i = 0; i < todosParaTrk.length; i += 5) {
    const lote = todosParaTrk.slice(i, i + 5);
    await Promise.all(lote.map(p => buscaTrk(p)));
    await new Promise(s => setTimeout(s, 220)); // respira entre lotes (rate limit)
  }
  // 4) mapa tracking -> pedido
  const mapa = {};
  for (const ped of Object.values(detalhesPorSn)) {
    if (ped && ped._tracking) {
      mapa[String(ped._tracking).toUpperCase().replace(/[^A-Z0-9]/g, '')] = ped;
    }
  }
  const comRemessa = Object.values(detalhesPorSn).filter(p => p && teveRemessa(p)).length;
  const idx = { ts: Date.now(), mapa, total: sns.length, comTracking: Object.keys(mapa).length, dias: diasIdx, duracaoSeg: Math.round((Date.now() - _t0) / 1000), _hidratados: Object.values(detalhesPorSn).filter(p => p && p.item_list).length, comRemessa,
    incompleto: [...new Set(incompleto)].slice(0, 6), sem_rastreio_por_erro: semRastreioPorErro };
  if (!global._idxTrackingCancelados) global._idxTrackingCancelados = {};
  global._idxTrackingCancelados[loja.key] = idx;
  console.log(`[indice-tracking][${loja.key}] ${idx.comTracking}/${comRemessa} com rastreio (de ${sns.length} cancelados, ${sns.length - comRemessa} nunca postaram) em ${idx.duracaoSeg}s` + (idx.incompleto.length ? ' — INCOMPLETO: ' + idx.incompleto.join(' | ') : ''));
  return idx;
}

module.exports = { construirIndiceTracking, lerPedido, falhaDaChegada, listaCortada, falhaDeAcesso, erroDaShopee };
