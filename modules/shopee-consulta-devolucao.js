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

/* ═══ QUAL DEVOLUCAO (28/12/2026 — auditoria do Codex, ficha A272: "O detalhe ignora a devolução escolhida quando a venda tem
   mais de uma"). A rota pegava a PRIMEIRA da lista com o numero da venda, mesmo com `?return_sn=` na consulta — e a ordem da lista
   decidia qual. Agora:
     · a devolucao pedida manda; ela tem que ser DESTA venda (a que nao esta na lista — antiga, ou a lista falhou — e conferida
       depois pelo detalhe: donaDoDetalhe);
     · sem escolha, uma so: e ela. Varias: a cancelada nao concorre (o comprador desistiu, nada volta) — sobrando uma, e ela, e as
       outras vao ditas; sobrando mais, a resposta e "ambigua", com a lista delas, e nenhuma e escolhida pela ordem.
   -> { tipo: 'uma', achado, returnSn, outras } | { tipo: 'ambigua', opcoes } | { tipo: 'outra_venda', order_sn } | { tipo: 'nenhuma' } */
const limpo = (v) => String(v == null ? '' : v).trim().toUpperCase();
const snDaDevolucao = (d) => (d && (d.return_sn || d.returnSn)) || null;
const snDaVenda = (d) => (d && (d.order_sn || d.orderSn)) || null;
const emIso = (s) => (Number(s) > 1e9 ? new Date(Number(s) * 1000).toISOString() : null);
const resumoDaDevolucao = (d) => ({ return_sn: snDaDevolucao(d), status: d.status || d.return_status || null, aberto_em: emIso(d.create_time), atualizado_em: emIso(d.update_time) });
function escolherDevolucao(lista, orderSn, pedida) {
  const vistas = new Set(), daVenda = [];
  for (const d of Array.isArray(lista) ? lista : []) {   // (as fatias da busca podem trazer a mesma devolucao duas vezes)
    const sn = limpo(snDaDevolucao(d));
    if (!sn || limpo(snDaVenda(d)) !== limpo(orderSn) || vistas.has(sn)) continue;
    vistas.add(sn); daVenda.push(d);
  }
  const alvo = limpo(pedida);
  if (alvo) {
    const achado = daVenda.find((d) => limpo(snDaDevolucao(d)) === alvo);
    if (achado) return { tipo: 'uma', achado, returnSn: String(snDaDevolucao(achado)), outras: daVenda.filter((d) => d !== achado).map(resumoDaDevolucao) };
    const deOutra = (Array.isArray(lista) ? lista : []).find((d) => limpo(snDaDevolucao(d)) === alvo && snDaVenda(d));
    if (deOutra) return { tipo: 'outra_venda', order_sn: String(snDaVenda(deOutra)) };
    return { tipo: 'uma', achado: null, returnSn: String(pedida).trim(), outras: daVenda.map(resumoDaDevolucao) };
  }
  if (!daVenda.length) return { tipo: 'nenhuma' };
  const vivas = daVenda.length > 1 ? daVenda.filter((d) => !/CANCEL/i.test(String(d.status || d.return_status || ''))) : daVenda;
  if (vivas.length === 1) return { tipo: 'uma', achado: vivas[0], returnSn: String(snDaDevolucao(vivas[0])), outras: daVenda.filter((d) => d !== vivas[0]).map(resumoDaDevolucao) };
  return { tipo: 'ambigua', opcoes: daVenda.map(resumoDaDevolucao).sort((a, b) => (String(a.return_sn) < String(b.return_sn) ? -1 : 1)) };
}
/* o detalhe que veio e o DESTA devolucao e DESTA venda? null = sim; senao { erro, outraVenda } (o campo que nao veio nao prova nada:
   a devolucao que a lista ja ligou a venda passa; a que so veio na consulta precisa do numero da venda no detalhe) */
function donaDoDetalhe(detalhe, returnSn, orderSn, daLista) {
  const rs = limpo(snDaDevolucao(detalhe)), os = limpo(snDaVenda(detalhe));
  if (rs && rs !== limpo(returnSn)) return { erro: 'a Shopee devolveu o detalhe de outra devolucao (' + rs + ')', outraVenda: false };
  if (os && os !== limpo(orderSn)) return { erro: 'essa devolucao e de outra venda (' + os + ')', outraVenda: true };
  if (!os && !daLista) return { erro: 'nao deu pra confirmar que essa devolucao e desta venda (o detalhe veio sem o numero do pedido)', outraVenda: false };
  return null;
}

/* ═══ A HORA DA CHEGADA (28/12/2026 — ficha A273: "Falha de entrega pode virar a data física de chegada ao estoque"). A busca aceitava
   qualquer texto com "deliver", "arrived", "entregue"… — inclusive "delivery failed", "out for delivery", a chegada no centro de
   distribuicao e a ENTREGA AO COMPRADOR — e parava na primeira consulta que respondesse. Agora so vale o evento TERMINAL da volta:
     · com o estado no evento, ele decide: DELIVERY_DONE, DELIVERED ou RETURNED (e nenhum outro) — e o texto nao pode dizer que falhou, que ainda vai, nem outro
       lugar (centro de distribuicao, transportadora, comprador);
     · sem o estado, so o texto que diz que a volta terminou com o VENDEDOR ("devolvido ao vendedor", "returned to seller"…) — no
       rastreio desta devolucao, tambem o "entregue" simples (ali o destino e a loja);
     · o rastreio pelo numero do PEDIDO tambem conta a ida (a entrega ao comprador): dele so vale o que aconteceu DEPOIS de a
       devolucao ser aberta, e so se a venda tem uma devolucao so (com duas, nao da pra saber de qual e). `ligada` = o rastreio e desta
       devolucao (a consulta foi pelo return_sn).
   Sem evento assim, a data fica vazia: "chegou, sem a hora exata" e melhor que a hora errada. -> segundos | null */
const TERMINOU = /^(LOGISTICS_)?(DELIVERY_DONE|DELIVERED|RETURNED)$/i;
const FALHOU = /fail|falh|unsuccess|insucess|attempt|tentativa|unable|\bn[aã]o\b|\bnot\b|\blost\b|extravi/i;
const VOLTOU_PRO_VENDEDOR = /(returned|delivered)( back)? to( the)? (seller|sender|merchant|shipper)|received by( the)? (seller|sender|merchant)|(devolvid[oa]|entregue|retornad[oa]) (ao|para o|pro) (vendedor|remetente|lojista)|recebid[oa] pel[oa] (vendedor|remetente|loja)/i;
const AINDA_VAI = /out for|saiu para|em rota|will be|to be |ser[aá] |previs|expected|aguard|pending|on (the|its) way|a caminho/i;
// (no meio do caminho, ou com o comprador: nao e a chegada aqui)
const OUTRO_LUGAR = /sorting|distribution|distribui|\bhub\b|facility|unidade de tratamento|transportadora|carrier|courier|ag[eê]ncia|ponto de coleta|drop.?off|comprador|cliente|buyer|customer/i;
const ENTREGUE = /\b(delivered|entregue)\b/i;
const textoDoEvento = (o) => [o.description, o.tracking_description, o.message, typeof o.tracking_info === 'string' ? o.tracking_info : ''].filter(Boolean).map(String).join(' ');
const estadoDoEvento = (o) => String(o.logistics_status || o.reverse_logistics_status || o.status || '').trim();
function eventoTerminal(o, ligada) {
  const estado = estadoDoEvento(o), texto = textoDoEvento(o);
  if (FALHOU.test(texto) || AINDA_VAI.test(texto) || OUTRO_LUGAR.test(texto)) return false;
  if (estado) return TERMINOU.test(estado);
  return VOLTOU_PRO_VENDEDOR.test(texto) || (ligada && ENTREGUE.test(texto));
}
function horaDaChegada(resposta, { ligada, returnSn, abertaEm, agora }) {
  if (!resposta || typeof resposta !== 'object') return null;
  const rs = limpo(snDaDevolucao(resposta));
  if (ligada && rs && rs !== limpo(returnSn)) return null;   // (o rastreio de outra devolucao)
  const teto = (agora || Date.now()) / 1000 + 86400, desde = Number(abertaEm) > 1e9 ? Number(abertaEm) : null;
  let melhor = null;
  const vale = (t, o) => {
    const n = Number(t);
    if (!(n > 1e9 && n < teto)) return;
    if (desde ? n < desde : (!ligada && !VOLTOU_PRO_VENDEDOR.test(textoDoEvento(o)))) return;   // (sem a abertura da devolucao, o "entregue" do pedido pode ser a ida)
    if (!melhor || n > melhor) melhor = n;
  };
  if (ligada && TERMINOU.test(String(resposta.reverse_logistics_status || '')) && resposta.reverse_logistics_update_time) vale(resposta.reverse_logistics_update_time, {});
  (function varre(o, prof) {
    if (!o || prof > 7 || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach((x) => varre(x, prof + 1)); return; }
    const t = o.update_time || o.timestamp || o.ctime || o.time || o.status_update_time || null;
    if (t && eventoTerminal(o, ligada)) vale(t, o);
    for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') varre(o[k], prof + 1);
  })(resposta, 0);
  return melhor;
}
/* a devolucao chegou? o estado TERMINAL da volta, inteiro (antes: qualquer estado com "RECEIVED" ou "WAREHOUSE" no meio) */
function estadoDizQueChegou(estado) { return TERMINOU.test(String(estado || '').trim()) || /^(LOGISTICS_)?(RECEIVED|ARRIVED_AT_WAREHOUSE)$/i.test(String(estado || '').trim()); }

// =============================================================================
// O INDICE rastreio -> pedido cancelado (veio do server.js, igual — com as marcas de "incompleto" do A267).
//
// 28/12/2026 (Codex A268 — "Um índice parcial substitui o índice de rastreio válido"): com a Shopee recusando as chamadas, a construção
// que saía vazia ou com buraco era publicada POR CIMA da boa: o pacote que ontem o bipe achava, hoje "não é Shopee". Agora:
//   · a construção INCOMPLETA soma ao que já se sabia (rastreio de pedido cancelado não deixa de valer) e nunca apaga; só a INTEIRA
//     troca o índice. Continua marcada `incompleto`: o que não está nela pede nova conferência (502), não é "não existe";
//   · o pedido SEM DETALHE (a Shopee não deixou ler) vai mesmo assim pro rastreio — o estado do pacote dele é DESCONHECIDO, não
//     "nunca postou" — e não entra na conta dos que nunca postaram;
//   · `cobertura` diz o que cada etapa leu, e `ultimo_integro_em`, de quando é o último índice inteiro;
//   · a queda da rede no meio da lista ou do detalhe é "não li" (antes estourava, e o bipe perdia até o que o índice já sabia).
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
  const cobertura = { fatias: 0, fatias_lidas: 0, detalhes_pedidos: 0, detalhes_lidos: 0, rastreios_pedidos: 0, rastreios_respondidos: 0, rastreios_nao_consultados: 0 };   // (A268)
  const pedir = async (ep, q) => { try { return await shopee.shopeeApiCall(loja, ep, 'GET', null, q); } catch (e) { return { ok: false, data: { error: 'rede', message: String((e && e.message) || e).slice(0, 120) } }; } };
  const semRastreioPorErro = {};    // (A267) codigo do erro da Shopee -> quantos pedidos ficaram sem rastreio por ele
  let fimT = agora;
  // 1) lista pedidos CANCELLED em fatias de 14d
  while (fimT > agora - diasIdx * 86400) {
    const iniT = Math.max(agora - diasIdx * 86400, fimT - FATIA_T);
    let cursor = '';
    const antesDaFatia = incompleto.length;
    cobertura.fatias++;
    for (let pg = 0; pg < 6; pg++) {
      await new Promise(s => setTimeout(s, 250));
      const rl = await pedir('/api/v2/order/get_order_list',
        `time_range_field=create_time&time_from=${iniT}&time_to=${fimT}&page_size=100&order_status=CANCELLED${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      if (!rl.ok) { incompleto.push('a lista dos cancelados: ' + erroDaShopee(rl.data)); break; }
      if (!Array.isArray(rl.data?.response?.order_list)) { incompleto.push('a lista dos cancelados: resposta sem a lista'); break; }
      for (const o of rl.data.response.order_list) detalhesPorSn[o.order_sn] = null;
      if (!rl.data?.response?.more) break;
      cursor = rl.data?.response?.next_cursor || '';
      if (!cursor) { incompleto.push('a lista dos cancelados: a Shopee disse que tem mais e nao mandou o cursor'); break; }
      if (pg === 5) incompleto.push('a lista dos cancelados: mais de 600 num trecho de 14 dias (li so os 600 primeiros)');
    }
    if (incompleto.length === antesDaFatia) cobertura.fatias_lidas++;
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
    cobertura.detalhes_pedidos += lote.length;
    const rd = await pedir('/api/v2/order/get_order_detail',
      `order_sn_list=${encodeURIComponent(lote.join(','))}&response_optional_fields=item_list,order_status,package_list`);
    if (!rd.ok) incompleto.push('o detalhe de ' + lote.length + ' pedido(s): ' + erroDaShopee(rd.data));
    else if (!Array.isArray(rd.data?.response?.order_list)) incompleto.push('o detalhe de ' + lote.length + ' pedido(s): resposta sem a lista');
    for (const ped of (rd.ok && Array.isArray(rd.data?.response?.order_list) ? rd.data.response.order_list : [])) {
      ped._tracking = null; // preenchido no passo 3 (fonte real)
      ped._detalhe = true;  // (A268) este a Shopee detalhou; sem a marca, o estado do pacote e desconhecido
      detalhesPorSn[ped.order_sn] = ped; // enriquece com item_list/status
      cobertura.detalhes_lidos++;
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
    if (!ped._detalhe) return true;   // (A268) sem o detalhe nao da pra dizer que nunca postou: pergunta o rastreio
    const st = (ped.package_list || [])[0]?.logistics_status || '';
    // aceita qualquer status que NAO seja INVALID (failed, delivered-then-
    // returned, in transit reverso, etc) - so exclui o que nunca postou
    return st && st !== 'LOGISTICS_INVALID';
  };
  /* (A268) os sem detalhe por ultimo; e, se a Shopee recusar o ACESSO no rastreio, nao insisto com eles (seriam centenas de chamadas
     recusadas): ficam contados como nao consultados — o indice ja esta marcado como incompleto */
  const todosParaTrk = Object.values(detalhesPorSn).filter(p => p && teveRemessa(p)).sort((a, b) => (b._detalhe ? 1 : 0) - (a._detalhe ? 1 : 0));
  let acessoRecusado = false;
  const buscaTrk = async (ped, tentativa = 1) => {
    if (acessoRecusado && !ped._detalhe) { cobertura.rastreios_nao_consultados++; return; }
    if (tentativa === 1) cobertura.rastreios_pedidos++;
    try {
      const rt = await shopee.shopeeApiCall(loja, '/api/v2/logistics/get_tracking_number', 'GET', null,
        `order_sn=${encodeURIComponent(ped.order_sn)}`);
      const tn = rt.ok ? rt.data?.response?.tracking_number : null;
      if (tn) { ped._tracking = tn; cobertura.rastreios_respondidos++; return; }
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
        if (falhaDeAcesso(rt.data)) { acessoRecusado = true; incompleto.push('o rastreio de pedido(s) cancelado(s): ' + erroDaShopee(rt.data)); return; }
      }
      cobertura.rastreios_respondidos++;   // (a Shopee respondeu sobre este pedido: nao tem rastreio)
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
  const todos = Object.values(detalhesPorSn).filter(Boolean);
  const semDetalhe = todos.filter(p => !p._detalhe).length;                          // (A268) nao se sabe se postaram
  const comRemessa = todos.filter(p => p._detalhe && teveRemessa(p)).length;
  const idx = { ts: Date.now(), mapa, total: sns.length, comTracking: Object.keys(mapa).length, dias: diasIdx, duracaoSeg: Math.round((Date.now() - _t0) / 1000), _hidratados: Object.values(detalhesPorSn).filter(p => p && p.item_list).length, comRemessa,
    semDetalhe, nuncaPostaram: todos.length - comRemessa - semDetalhe, cobertura,
    incompleto: [...new Set(incompleto)].slice(0, 6), sem_rastreio_por_erro: semRastreioPorErro };
  if (!global._idxTrackingCancelados) global._idxTrackingCancelados = {};
  const publicado = publicarIndice(global._idxTrackingCancelados[loja.key] || null, idx, _t0);
  global._idxTrackingCancelados[loja.key] = publicado;
  console.log(`[indice-tracking][${loja.key}] ${idx.comTracking}/${comRemessa} com rastreio (de ${sns.length} cancelados, ${idx.nuncaPostaram} nunca postaram${semDetalhe ? ', ' + semDetalhe + ' sem detalhe' : ''}) em ${idx.duracaoSeg}s` + (idx.incompleto.length ? ' — INCOMPLETO: ' + idx.incompleto.join(' | ') : ''));
  return publicado;
}
/* (A268) o que passa a valer: a construcao INTEIRA troca o indice; a incompleta soma ao anterior, sem apagar nada. Outra construcao
   inteira que terminou enquanto esta (incompleta) rodava e mais nova que ela: fica a outra. */
function publicarIndice(anterior, novo, comecouEm) {
  if (!novo.incompleto.length) { novo.ultimo_integro_em = novo.ts; novo.ultimo_integro_dias = novo.dias; novo.do_anterior = 0; return novo; }
  // (Codex #55) so se ela cobre a janela desta: a de 60 dias que terminou no meio da de 90 jogava fora o que a de 90 achou de 61 a 90
  if (anterior && !anterior.incompleto.length && anterior.ts > comecouEm && anterior.dias >= novo.dias) return anterior;
  const mapa = Object.assign({}, (anterior && anterior.mapa) || {});
  for (const k of Object.keys(novo.mapa)) if (novo.mapa[k]._detalhe || !mapa[k] || !mapa[k]._detalhe) mapa[k] = novo.mapa[k];   // (o sem detalhe nao troca o detalhado)
  novo.do_anterior = Object.keys(mapa).length - Object.keys(novo.mapa).length;
  novo.mapa = mapa;
  novo.ultimo_integro_em = (anterior && anterior.ultimo_integro_em) || null;
  novo.ultimo_integro_dias = (anterior && anterior.ultimo_integro_dias) || null;   // (de quantos dias ele era)
  return novo;
}

module.exports = { publicarIndice, construirIndiceTracking, lerPedido, falhaDaChegada, listaCortada, falhaDeAcesso, erroDaShopee, escolherDevolucao, donaDoDetalhe, horaDaChegada, estadoDizQueChegou };
