// modules/shopee-api.js
// Interface com Shopee Open Platform, por loja.
// Cada funcao recebe o objeto "loja" (config de modules/lojas.js).

const fetch = require('node-fetch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');
const zlib = require('zlib');   // v2.6.0: a Shopee entrega a etiqueta ZPL dentro de um ZIP
const { SHOPEE_BASE } = require('./lojas');
const conf = require('./shopee-nf-conferencia');   // 28/12: as decisoes de antes de escrever (Codex A256/A257/A259)

// Agent HTTPS que NAO reusa conexoes (keepAlive:false). O reuso de socket e a
// causa comum do erro "Premature close" no node-fetch em alguns ambientes (Render).
// Forcamos IPv4 tambem (alguns hosts tem egress IPv6 instavel).
const httpsAgent = new https.Agent({ keepAlive: false, family: 4 });

/* 17/12/2026 — O TOKEN DA SHOPEE VAI NA URL, E A URL IA NA MENSAGEM DE ERRO.
   Toda chamada à Shopee leva `…&access_token=<token>&shop_id=…&sign=<assinatura>` na URL (é o protocolo dela), e o
   node-fetch escreve a URL INTEIRA no erro de rede: "request to https://partner.shopeemobile.com/…access_token=… failed",
   "network timeout at: https://…", "Invalid response body while trying to fetch https://…". Essa mensagem subia até a
   resposta das rotas (`erro: e.message`) e ia pro log — a sonda de 17/12 (o servidor de verdade, com sentinelas no lugar
   dos tokens e a rede cortada) achou o token saindo em 52 rotas, inclusive nas /interno/* que o checkout chama e mostra.
   O dono: "Jamais pode entregar a admin key ou outras senhas."
   Agora o erro é limpo NA ORIGEM: o valor de access_token, refresh_token, sign e code vira *** (o resto da mensagem — o
   caminho da API, o motivo — fica, que é o que o diagnóstico usa). A mensagem e a pilha são trocadas NO MESMO erro: o
   tipo, o `code` e o que mais quem chamou confere continuam lá. */
function semSegredoNaUrl(texto) {
  return String(texto == null ? '' : texto).replace(/([?&](?:access_token|refresh_token|sign|partner_key|code)=)[^&\s"'<>)]+/g, '$1***');
}
function semSegredoNoErro(e) {
  try {
    if (e && typeof e.message === 'string') e.message = semSegredoNaUrl(e.message);
    if (e && typeof e.stack === 'string') e.stack = semSegredoNaUrl(e.stack);
  } catch (x) { /* erro congelado: segue como veio (a rede da saída ainda cobre) */ }
  return e;
}
/* o fetch das chamadas à Shopee: o mesmo node-fetch, com o erro (de rede e de leitura do corpo) limpo */
async function fetchSemSegredoNoErro(url, opcoes) {
  opcoes = Object.assign({ timeout: 30000 }, opcoes);   // 28/12 (Codex A275): toda chamada tem prazo — listagem, detalhe e envio da NF nao tinham
  let resp;
  try { resp = await fetch(url, opcoes); } catch (e) { throw semSegredoNoErro(e); }
  for (const metodo of ['json', 'text', 'buffer', 'arrayBuffer']) {
    const original = resp[metodo];
    if (typeof original === 'function') resp[metodo] = function () { return original.apply(resp, arguments).catch((e) => { throw semSegredoNoErro(e); }); };
  }
  return resp;
}

// fetch com retry para chamadas a Shopee. Resiliente a "Premature close",
// ECONNRESET, socket hang up e timeouts. Tenta ate maxTentativas vezes.
/* 17/12/2026 (auditoria do Codex A280: "escritas podem ser repetidas automaticamente após perda de resposta"): o mesmo
   retry das leituras cobria as ESCRITAS (organizar o envio, gerar documento, gravar a nota, gerar a NF do Full). Se a
   Shopee recebeu e a conexão caiu antes da resposta, o comando ia de novo mais três vezes. Agora, na escrita
   (`modo.escrita`), só repete o que com certeza NÃO foi processado: 429 (limite — a Shopee recusou) e o DNS que não
   resolveu (EAI_AGAIN: nem conectou). Resultado incerto (resposta perdida, corpo vazio, 5xx, timeout) sobe com
   `incerto: true` e NÃO repete — quem chamou relê o estado antes de escrever de novo (o motor relê a prontidão a cada ciclo;
   a nota do pedido é lida antes de gravar). As leituras seguem com as tentativas de sempre. */
const ESCRITAS_SHOPEE = new Set([
  '/api/v2/logistics/ship_order',
  '/api/v2/logistics/create_shipping_document',
  '/api/v2/order/set_note',
  '/api/v2/order/generate_fbs_invoices',
]);
const _naoChegou = (msg) => /EAI_AGAIN|^HTTP 429 /.test(msg);   /* (DNS que não resolveu e limite: o pedido não foi processado) */
async function fetchShopeeComRetry(url, opcoes = {}, maxTentativas = 4, modo = {}) {
  let ultimoErro;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    try {
      const resp = await fetchSemSegredoNoErro(url, {
        agent: httpsAgent,
        timeout: 30000,
        headers: { 'Connection': 'close', ...(opcoes.headers || {}) },
        ...opcoes
      });
      const texto = await resp.text();
      if (!texto || texto.length < 2) {
        throw new Error(`resposta vazia (${texto ? texto.length : 0} bytes)`);
      }
      let json;
      try {
        json = JSON.parse(texto);
      } catch (e) {
        throw new Error(`resposta nao-JSON: ${texto.slice(0, 120)}`);
      }
      /* 15/12 (auditoria do Codex A252: "HTTP 503 pode registrar sucesso no envio da nota e na organização do envio") a
         resposta HTTP de erro SEM o erro da Shopee no corpo (503 com `{}`, por exemplo) não é resposta: antes ela voltava
         como JSON sem `error`, e quem chamava lia "deu certo". Agora é falha — 5xx e 429 tentam de novo como a rede. O erro
         de negócio da Shopee (corpo com `error`) continua voltando pra quem chamou decidir, em qualquer status. */
      const st = Number(resp.status) || 200;
      if ((st < 200 || st > 299) && !(json && json.error)) {
        throw new Error(`HTTP ${st} sem resposta da Shopee: ${texto.slice(0, 80)}`);
      }
      if (tentativa > 1) console.log(`[fetchShopeeComRetry] sucesso na tentativa ${tentativa}`);
      return json;
    } catch (e) {
      semSegredoNoErro(e);   /* 17/12: nada daqui pra baixo (o log, o erro que sobe) leva a URL com o token */
      ultimoErro = e;
      const msg = String(e.message || '');
      const ehErroRede = msg.includes('Premature close') || msg.includes('ECONNRESET') ||
                         msg.includes('socket hang up') || msg.includes('network') ||
                         msg.includes('timeout') || msg.includes('ETIMEDOUT') ||
                         msg.includes('resposta vazia') || msg.includes('EAI_AGAIN') ||
                         /^HTTP (5\d\d|429) /.test(msg);   // (15/12, A252) indisponível ou limite: tenta de novo
      console.log(`[fetchShopeeComRetry] tentativa ${tentativa}/${maxTentativas} falhou: ${msg}`);
      if (modo.escrita && ehErroRede && !_naoChegou(msg)) {
        const inc = new Error(`resultado incerto da escrita (nao repeti — releia o estado antes de tentar de novo): ${msg}`);
        inc.incerto = true;
        throw inc;
      }
      if (!ehErroRede || tentativa === maxTentativas) {
        if (tentativa === maxTentativas) break;
        throw e; // erro nao-recuperavel: nao adianta repetir
      }
      await new Promise(r => setTimeout(r, 1200 * tentativa)); // 1.2s, 2.4s, 3.6s
    }
  }
  throw new Error(`falha apos ${maxTentativas} tentativas: ${ultimoErro && ultimoErro.message}`);
}

// =============================================================================
// TOKEN MANAGEMENT (por loja) — a renovação mora em login-da-loja.js
// =============================================================================

const login = require('./login-da-loja'), listaAtrasada = require('./shopee-lista-atrasada');
function ensureDir(file) {
  const dir = path.dirname(file);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadShopeeTokens(loja) {
  const file = loja.shopee.tokenFile;
  const guardado = login.daMemoria({ arquivo: file, gravar: (t) => saveShopeeTokens(loja, t) });
  if (guardado) return guardado;
  ensureDir(file);
  if (!fs.existsSync(file)) {
    const initial = { access_token: '', refresh_token: '', shop_id: '', expires_at: 0 };
    saveShopeeTokens(loja, initial);
    return initial;
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function saveShopeeTokens(loja, tokens) {
  const file = loja.shopee.tokenFile;
  ensureDir(file);
  require('./gravar-inteiro').gravarInteiro(file, JSON.stringify(tokens, null, 2));   /* 26/12: uma queda no meio não estraga o login */
  login.gravou(file);
}

function generateSign(loja, apiPath, timestamp, accessToken = null, shopId = null) {
  const partnerId = loja.shopee.partnerId;
  const partnerKey = loja.shopee.partnerKey;

  let baseString = `${partnerId}${apiPath}${timestamp}`;
  if (accessToken && shopId) {
    baseString += `${accessToken}${shopId}`;
  }
  return crypto.createHmac('sha256', partnerKey).update(baseString).digest('hex');
}

/* 28/12/2026 (Codex A281): uma renovação por conta (modules/login-da-loja.js). `recusado` = o login de acesso que venceu */
function refreshShopeeToken(loja, recusado) {
  return login.renovar({ loja: loja.key, qual: 'Shopee', arquivo: loja.shopee.tokenFile, ler: () => loadShopeeTokens(loja), gravar: (t) => saveShopeeTokens(loja, t), pedir: (tokens) => pedirRenovacaoShopee(loja, tokens) }, recusado);
}
async function pedirRenovacaoShopee(loja, tokens) {
  if (!tokens.refresh_token || !tokens.shop_id) {
    throw new Error(`[${loja.key}] Shopee tokens ausentes. Faca OAuth inicial via /${loja.key}/setup-shopee.`);
  }

  const apiPath = '/api/v2/auth/access_token/get';
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp);

  const url = `${SHOPEE_BASE}${apiPath}?partner_id=${partnerId}&timestamp=${timestamp}&sign=${sign}`;
  const body = {
    refresh_token: tokens.refresh_token,
    partner_id: partnerId,
    shop_id: parseInt(tokens.shop_id)
  };

  const response = await fetchSemSegredoNoErro(url, {
    method: 'POST', timeout: 90000,   // (o login e de uso unico: prazo largo, pra nao largar uma renovacao que a Shopee ja fez)
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await response.json().catch(() => null);
  if (!data || data.error || Number(response.status) > 299) throw new Error(`[${loja.key}] Shopee refresh falhou: ${login.motivoDaRecusa(data, response.status)}`);
  return login.conferirResposta(data, { prazo: 'expire_in', antigo: tokens, status: response.status });
}

async function getValidShopeeToken(loja) {
  let tokens = loadShopeeTokens(loja);
  if (!tokens.access_token || Date.now() >= tokens.expires_at) {
    tokens = await refreshShopeeToken(loja, tokens.access_token);
  }
  return tokens;
}

// =============================================================================
// HELPER autenticado (JSON)
// =============================================================================

async function shopeeApiCall(loja, apiPath, method = 'GET', body = null, extraQuery = null) {
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);

  const queryParams = [
    `partner_id=${partnerId}`,
    `timestamp=${timestamp}`,
    `access_token=${tokens.access_token}`,
    `shop_id=${tokens.shop_id}`,
    `sign=${sign}`
  ].join('&');

  // extraQuery: parametros de negocio (page_no, create_time_from etc).
  // NAO entram na assinatura (base = partner+path+ts+token+shop) - seguro.
  const url = `${SHOPEE_BASE}${apiPath}?${queryParams}` + (extraQuery ? `&${extraQuery}` : '');
  const options = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) options.body = JSON.stringify(body);

  const data = await fetchShopeeComRetry(url, options, 4, { escrita: ESCRITAS_SHOPEE.has(apiPath) });   /* 17/12 (A280) */
  return { ok: !data.error, data };
}

// =============================================================================
// ORDER LISTING
// =============================================================================

/* 13/09 — LISTAGEM COMPLETA POR STATUS (Codex #19): a versão antiga fazia UMA chamada com
   a janela inteira e sem paginar. Dois furos sérios pra achar cancelados:
     · a Shopee limita o intervalo de get_order_list a 15 dias — pedir 30 ou 45 devolve
       erro ou nada, e a varredura concluiria "nenhum cancelado" com cara de sucesso;
     · com mais de 100 pedidos no período, o resto ficava pra trás em silêncio (more /
       next_cursor eram ignorados).
   Agora a janela é fatiada de 15 em 15 dias e cada fatia é paginada até o fim. O filtro é
   por UPDATE time: cancelamento é evento de atualização — um pedido criado há 40 dias e
   cancelado ontem tem que aparecer numa varredura de 7 dias. */
/* 17/12/2026 (auditoria do Codex A266: "varredura de cancelados pode encerrar sem cobrir a janela"): além do teto de
   páginas, agora também é fatia INCOMPLETA (em `truncado`, com o motivo):
     · "tem mais" sem cursor, ou o MESMO cursor de novo (antes: encerrava a fatia calado);
     · resposta sem a lista, ou HTTP de erro sem o erro da Shopee no corpo (antes: lista vazia = "nenhum cancelado") —
       com `opts.tolerante` a fatia que falhou vira trecho incompleto e as outras seguem (o chamador aproveita o que veio);
       sem ele, o erro sobe como sempre (o cron de NF/envio quer saber).
   `opts.ini`/`opts.fim` (epoch s): refazer SÓ um trecho, em vez dos `diasAtras`.
   29/12/2026: a lista que a Shopee diz estar atrasada (no pico das campanhas — shopee-lista-atrasada.js) vale pelo que trouxe, e a fatia fica incompleta. */
async function listarPedidosPorStatus(loja, orderStatus, diasAtras = 7, opts = {}) {
  const porAtualizacao = opts.porAtualizacao === true || (opts.porAtualizacao !== false && String(orderStatus).toUpperCase() === 'CANCELLED');
  const fim0 = Number(opts.fim) > 0 ? Math.floor(Number(opts.fim)) : Math.floor(Date.now() / 1000);
  const ini0 = Number(opts.ini) > 0 ? Math.floor(Number(opts.ini)) : fim0 - (Math.max(1, diasAtras) * 86400);
  const JANELA = 15 * 86400;                       /* teto da Shopee */
  const todos = [];
  const vistos = new Set();
  const truncadas = [];
  for (let de = ini0; de < fim0; de += JANELA) {
    const ate = Math.min(de + JANELA - 1, fim0);
    let cursor = '';
    const cursores = new Set();
    const fatia = (motivo) => truncadas.push({ de: new Date(de * 1000).toISOString().slice(0, 10), ate: new Date(ate * 1000).toISOString().slice(0, 10), ini: de, fim: ate, motivo });
    for (let pg = 0; pg < 50; pg++) {               /* teto de segurança: 50 páginas por fatia */
      let lote;
      try { lote = opts.pedirPagina ? await opts.pedirPagina(de, ate, cursor) : await _listarPedidosBruto(loja, orderStatus, de, ate, cursor, porAtualizacao); }   /* (28/12, A269) o indice de rastreio pede por outra porta */
      catch (e) { if (!opts.tolerante) throw e; fatia('falhou: ' + String((e && e.message) || e).slice(0, 120)); break; }
      if (lote.atrasada && !(truncadas.length && truncadas[truncadas.length - 1].ini === de)) { fatia(listaAtrasada.MOTIVO); todos.atrasada = true; }
      for (const p of (lote.lista || [])) {
        const sn = typeof p === 'string' ? p : (p && p.order_sn);
        if (sn && !vistos.has(sn)) { vistos.add(sn); todos.push(p); }
      }
      if (!lote.more) break;
      if (!lote.cursor || cursores.has(lote.cursor)) { fatia(lote.cursor ? 'cursor repetido' : 'tem mais sem cursor'); break; }   /* (A266) */
      cursores.add(lote.cursor);
      cursor = lote.cursor;
      /* Codex #19 r2: bater no teto de 50 páginas com `more` ainda true significa que a
         fatia foi TRUNCADA — e devolver a lista curta em silêncio faria a varredura
         concluir com menos cancelados do que existem, exatamente o tipo de número
         faltando que passa despercebido. Marca e deixa o chamador ver. */
      if (pg === 49 && lote.more) fatia('teto de 50 paginas');
    }
  }
  if (truncadas.length) todos.truncado = truncadas;
  return todos;
}

async function _listarPedidosBruto(loja, orderStatus, timeFrom, timeTo, cursor, porAtualizacao) {
  const inicio = timeFrom, agora = timeTo;

  const apiPath = `/api/v2/order/get_order_list`;
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);

  const queryParams = [
    `partner_id=${partnerId}`,
    `timestamp=${timestamp}`,
    `access_token=${tokens.access_token}`,
    `shop_id=${tokens.shop_id}`,
    `sign=${sign}`,
    `time_range_field=${porAtualizacao ? 'update_time' : 'create_time'}`,
    `time_from=${inicio}`,
    `time_to=${agora}`,
    `page_size=100`,
    (cursor ? `cursor=${encodeURIComponent(cursor)}` : ''),
    `order_status=${orderStatus}`
  ].filter(Boolean).join('&');

  const url = `${SHOPEE_BASE}${apiPath}?${queryParams}`;
  const response = await fetchSemSegredoNoErro(url);
  const data = await response.json();

  if (data.error) throw new Error(`[${loja.key}] Shopee get_order_list (${orderStatus}) erro: ${JSON.stringify(data)}`);
  /* 17/12 (A266): HTTP de erro sem o erro no corpo (503 com `{}`) e resposta sem a lista NÃO são "nenhum pedido" */
  const stL = Number(response.status) || 200;
  if (stL < 200 || stL > 299) throw new Error(`[${loja.key}] Shopee get_order_list (${orderStatus}) HTTP ${stL} sem resposta`);
  const atrasada = !!listaAtrasada.aviso(data);   /* (no pico pode vir SÓ o aviso, sem lista nenhuma) */
  if (!atrasada && (!data.response || !Array.isArray(data.response.order_list))) throw new Error(`[${loja.key}] Shopee get_order_list (${orderStatus}) sem a lista na resposta`);
  return {
    atrasada,
    lista: Array.isArray(data.response?.order_list) ? data.response.order_list : [],
    more: !!data.response?.more,
    cursor: data.response?.next_cursor || '',
  };
}

/* 28/12/2026 (Codex A262): pela data da ATUALIZACAO, e nao da compra — a venda de 8 dias que ficou pronta hoje tambem vem (e toda compra dos ultimos
   N dias foi atualizada neles: nenhuma sai). Se a Shopee recusar a busca assim, a de sempre, pela compra: a operacao nao para por isso. */
async function _listarDoMotor(loja, status, dias) {
  try { return await listarPedidosPorStatus(loja, status, dias, { porAtualizacao: true }); }
  catch (e) {
    console.warn(`[shopee-api][${loja.key}] ${status} pela data da atualizacao falhou (${String(e.message || e).slice(0, 160)}): lendo pela da compra`);
    return listarPedidosPorStatus(loja, status, dias);
  }
}

// Pedidos aguardando NF (precisam ter a NF enviada)
async function listarPedidosPendentesNf(loja, diasAtras = 7) {
  return _listarDoMotor(loja, 'INVOICE_PENDING', diasAtras);
}

// Pedidos prontos pra enviar (ja tem NF, podem precisar organizar envio/coleta)
/* 29/12/2026: a lista atrasada do pico é completada pela consulta que a Shopee indica (get_shipment_list: todos os prontos pra envio, sem filtro de data). Com ela lida
   inteira, a lista está em dia; se ela falhar, fica o que veio, dito como incompleto */
async function listarPedidosReadyToShip(loja, diasAtras = 7) {
  const lista = await _listarDoMotor(loja, 'READY_TO_SHIP', diasAtras);
  if (!lista.atrasada) return lista;
  try {
    const emDia = await _prontosPraEnvio(loja), vistos = new Set(lista.map((p) => p.order_sn)), novos = emDia.filter((p) => !vistos.has(p.order_sn));
    console.warn(`[shopee-api][${loja.key}] ${listaAtrasada.MOTIVO}: +${novos.length} pronto(s) pelo get_shipment_list`);
    return lista.slice().concat(novos);
  } catch (e) {
    console.warn(`[shopee-api][${loja.key}] ${listaAtrasada.MOTIVO}, e o get_shipment_list falhou: ${String(e.message || e).slice(0, 160)}`);
    return lista;
  }
}
/* todos os pedidos prontos pra envio → [{ order_sn }]. Pela metade não serve: sobe o erro */
async function _prontosPraEnvio(loja) {
  const sns = new Set(), cursores = new Set();
  for (let cursor = '', pg = 0; ; pg++) {
    if (pg === 50) throw new Error('get_shipment_list passou de 50 paginas');
    const { ok, data } = await shopeeApiCall(loja, '/api/v2/order/get_shipment_list', 'GET', null, 'page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    const r = ok && data && data.response;
    if (!r || !Array.isArray(r.order_list)) throw new Error('get_shipment_list: ' + String((data && (data.error || data.message)) || 'sem a lista na resposta').slice(0, 160));
    for (const p of r.order_list) if (p && p.order_sn) sns.add(String(p.order_sn));
    if (!r.more) return [...sns].map((order_sn) => ({ order_sn }));
    cursor = r.next_cursor || '';
    if (!cursor || cursores.has(cursor)) throw new Error('get_shipment_list: tem mais, sem dizer onde');
    cursores.add(cursor);
  }
}

/* o volume já foi organizado? A Shopee marca `is_shipment_arranged`, ou o estado dele já passou da organização (coletado, entregue…) */
const VOLUME_ORGANIZADO = new Set(['LOGISTICS_REQUEST_CREATED', 'LOGISTICS_PICKUP_DONE', 'LOGISTICS_PICKUP_RETRY', 'LOGISTICS_DELIVERY_DONE', 'LOGISTICS_DELIVERY_FAILED', 'LOGISTICS_LOST']);
const volumeOrganizado = (p) => p.is_shipment_arranged === true || VOLUME_ORGANIZADO.has(p.fulfillment_status || p.logistics_status);

/* 28/12/2026 (Codex #61): o pedido que o motor acompanha e saiu das listas foi mesmo resolvido? As listas só cobrem 7 dias de criação: não aparecer
   nelas não quer dizer enviado. Até LOTE_SITUACAO pedidos por vez (uma consulta) → Map(order_sn → 'aberto' | 'fechado' | 'nao_sei') */
const LOTE_SITUACAO = 50;
const ACABOU = new Set(['COMPLETED', 'CANCELLED', 'TO_RETURN']), ANDOU = new Set(['PROCESSED', 'SHIPPED', 'TO_CONFIRM_RECEIVE']);
function situacaoDoPedido(p) {
  const st = String((p && p.order_status) || '').toUpperCase();
  if (!st) return 'nao_sei';
  if (ACABOU.has(st)) return 'fechado';
  if (!ANDOU.has(st)) return 'aberto';   // (IN_CANCEL também: o cancelamento pode ser negado)
  /* com mais de um volume, o pedido "processado" ainda pode ter um por organizar (a mesma regra do checarProntidaoEnvio) */
  const vol = Array.isArray(p.package_list) ? p.package_list.filter(Boolean) : [];
  if (!vol.length) return 'nao_sei';
  return vol.length === 1 || vol.every(volumeOrganizado) ? 'fechado' : 'aberto';
}
async function situacaoDosPedidos(loja, sns) {
  const lote = sns.slice(0, LOTE_SITUACAO), m = new Map(lote.map((s) => [s, 'nao_sei']));
  try { for (const p of await buscarDetalhesPedidos(loja, lote, 'order_status,package_list')) if (p && m.has(p.order_sn)) m.set(p.order_sn, situacaoDoPedido(p)); }
  catch (e) { console.warn(`[shopee-api][${loja.key}] situação dos pedidos acompanhados: ${String(e.message || e).slice(0, 160)}`); }
  return m;
}

async function buscarDetalhesPedidos(loja, orderSnList, campos = 'invoice_data,item_list,shipping_carrier,recipient_address') {
  if (orderSnList.length === 0) return [];
  if (orderSnList.length > 50) orderSnList = orderSnList.slice(0, 50);

  const apiPath = `/api/v2/order/get_order_detail`;
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);

  const queryParams = [
    `partner_id=${partnerId}`,
    `timestamp=${timestamp}`,
    `access_token=${tokens.access_token}`,
    `shop_id=${tokens.shop_id}`,
    `sign=${sign}`,
    `order_sn_list=${orderSnList.join(',')}`,
    `response_optional_fields=${campos}`
  ].join('&');

  const url = `${SHOPEE_BASE}${apiPath}?${queryParams}`;
  const response = await fetchSemSegredoNoErro(url);
  const data = await response.json();

  if (data.error) throw new Error(`[${loja.key}] Shopee get_order_detail erro: ${JSON.stringify(data)}`);
  return data.response?.order_list || [];
}

// =============================================================================
// UPLOAD INVOICE (NF-e)  -- endpoint /api/v2/order/upload_invoice_doc, file_type 4 (xml)
// =============================================================================

async function uploadInvoice(loja, orderSn, xmlConteudo, chaveAcesso, numeroNf) {
  const FormData = require('form-data');
  const apiPath = `/api/v2/order/upload_invoice_doc`;

  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);

  const queryParams = [
    `partner_id=${partnerId}`,
    `timestamp=${timestamp}`,
    `access_token=${tokens.access_token}`,
    `shop_id=${tokens.shop_id}`,
    `sign=${sign}`
  ].join('&');

  const xmlBuffer = Buffer.from(xmlConteudo, 'utf8');
  if (xmlBuffer.length > 1024 * 1024) {
    throw new Error(`[${loja.key}] XML da NF excede 1MB (${xmlBuffer.length} bytes)`);
  }

  const xmlInicio = xmlBuffer.toString('utf8', 0, 120);
  console.log(`[uploadInvoice][${loja.key}] order_sn=${orderSn} chave=${chaveAcesso} bytes=${xmlBuffer.length} header=${xmlInicio.includes('<?xml')}`);

  const form = new FormData();
  form.append('order_sn', orderSn);
  form.append('file_type', '4');
  form.append('file', xmlBuffer, {
    filename: `NFe${chaveAcesso || numeroNf || orderSn}.xml`,
    contentType: 'application/xml'
  });

  const url = `${SHOPEE_BASE}${apiPath}?${queryParams}`;
  const response = await fetchSemSegredoNoErro(url, {
    method: 'POST', timeout: 60000,
    headers: form.getHeaders(),
    body: form
  });

  const data = await response.json();
  console.log(`[uploadInvoice][${loja.key}] resposta: HTTP ${response.status} | ${JSON.stringify(data)}`);
  if (data.error) throw Object.assign(new Error(`[${loja.key}] Shopee uploadInvoice erro: ${JSON.stringify(data)}`), { recusa: { error: data.error, message: data.message || '' } });   /* 28/12 (A257): o codigo e o texto da recusa, separados do resto do JSON */
  /* 15/12 (A252) HTTP de erro sem o erro da Shopee no corpo não é "NF enviada" */
  const stU = Number(response.status) || 200;
  if (stU < 200 || stU > 299) throw new Error(`[${loja.key}] Shopee uploadInvoice HTTP ${stU} sem resposta: ${JSON.stringify(data).slice(0, 120)}`);
  return data;
}

// =============================================================================
// SHIP ORDER (Organizar Envio / Coleta)
// =============================================================================

async function getShippingParameter(loja, orderSn) {
  const apiPath = `/api/v2/logistics/get_shipping_parameter`;
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);

  const queryParams = [
    `partner_id=${partnerId}`,
    `timestamp=${timestamp}`,
    `access_token=${tokens.access_token}`,
    `shop_id=${tokens.shop_id}`,
    `sign=${sign}`,
    `order_sn=${orderSn}`
  ].join('&');

  const url = `${SHOPEE_BASE}${apiPath}?${queryParams}`;
  const data = await fetchShopeeComRetry(url);

  if (data.error) throw new Error(`[${loja.key}] Shopee get_shipping_parameter erro: ${JSON.stringify(data)}`);
  console.log(`[getShippingParameter][${loja.key}] order=${orderSn} retorno: ${JSON.stringify(data.response)}`);
  return data.response;
}

// Verifica se o pedido esta PRONTO pra organizar envio, seguindo a recomendacao
// oficial da Shopee (FAQ 727). Retorna { pronto, jaArranjado, status, motivo }.
// - pronto=true  -> pode chamar ship_order
// - jaArranjado=true -> envio ja foi organizado (nao precisa chamar)
// - pronto=false e jaArranjado=false -> ainda nao esta pronto (tentar no proximo ciclo)
// Checa prontidao de envio. Tenta o metodo de PACOTE (fulfillment_status +
// is_shipment_arranged, recomendado pela FAQ 727) e, se nao der, cai pro
// order_status. Nunca lanca excecao - sempre retorna um objeto.
// 15/12 (auditoria do Codex A253 e A254) "NAO SEI" NAO E "PRONTO", E CANCELADO NAO E "ORGANIZADO":
//   - a consulta que falha (rede, HTTP, erro da API, pedido que nao veio) devolvia `pronto: true` ("melhor tentar enviar do
//     que travar") e o motor chamava ship_order sem conferir nada. Agora devolve `desconhecido: true`, `pronto: false`: o
//     motor nao organiza e tenta de novo no proximo ciclo. O "campo nao suportado" que motivou o fallback antigo continua
//     coberto: com erro da API, consulta de novo SO com order_status (sem package_list) e decide por ele;
//   - cancelado ou em cancelamento (o pedido pode cancelar nos 30 s da validacao da NF) contava como "envio ja organizado"
//     — o motor dava SUCESSO — ou, com o pacote ainda pronto, liberava o ship_order. Agora vem ANTES de tudo, como
//     `impedido: true`: nada de organizar, e o motor registra o impedimento.
const STATUS_IMPEDIDO = ['IN_CANCEL', 'CANCELLED'];
async function _consultarPedidoEnvio(loja, orderSn, campos) {
  const apiPath = `/api/v2/order/get_order_detail`;
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);
  const queryParams = [
    `partner_id=${partnerId}`,
    `timestamp=${timestamp}`,
    `access_token=${tokens.access_token}`,
    `shop_id=${tokens.shop_id}`,
    `sign=${sign}`,
    `order_sn_list=${orderSn}`,
    `response_optional_fields=${campos}`
  ].join('&');
  return fetchShopeeComRetry(`${SHOPEE_BASE}${apiPath}?${queryParams}`);
}
async function checarProntidaoEnvio(loja, orderSn) {
  const naoSei = (status) => ({ pronto: false, jaArranjado: false, desconhecido: true, status });
  let data;
  try {
    data = await _consultarPedidoEnvio(loja, orderSn, 'order_status,package_list');
  } catch (e) {
    console.log(`[checarProntidao][${loja.key}] erro ao checar (${e.message}): nao organiza agora, tenta no proximo ciclo`);
    return naoSei('check_rede_falhou');
  }

  if (data && data.error) {
    // A API respondeu com erro (ex: campo nao suportado): consulta de novo so com o order_status
    console.log(`[checarProntidao][${loja.key}] API retornou erro (${JSON.stringify(data).slice(0,200)}), consultando so o order_status`);
    try { data = await _consultarPedidoEnvio(loja, orderSn, 'order_status'); }
    catch (e) { return naoSei('check_rede_falhou'); }
    if (!data || data.error) return naoSei('check_api_erro');
  }

  const pedido = data && data.response && Array.isArray(data.response.order_list)
    ? data.response.order_list.find(o => o && o.order_sn === orderSn) || null : null;
  if (!pedido || typeof pedido.order_status !== 'string' || !pedido.order_status) return naoSei('check_sem_pedido');
  const orderStatus = pedido.order_status;
  const pkg = (pedido.package_list && pedido.package_list[0]) || {};
  const fulfillment = pkg.fulfillment_status;
  const arranjado = pkg.is_shipment_arranged;

  console.log(`[checarProntidao][${loja.key}] order=${orderSn} order_status=${orderStatus} fulfillment_status=${fulfillment} is_shipment_arranged=${arranjado}`);

  // 0) cancelado ou em cancelamento: nunca organiza, e nao e "ja organizado"
  if (STATUS_IMPEDIDO.includes(orderStatus)) {
    return { pronto: false, jaArranjado: false, impedido: true, status: orderStatus };
  }

  /* 17/12/2026 (auditoria do Codex A255: "só o primeiro pacote decide a conclusão"): pedido com MAIS DE UM volume — o 1º
     organizado encerrava o pedido mesmo com o 2º ainda por enviar, e o ship_order só com o order_sn não diz qual pacote.
     Agora: todos organizados = já organizado; qualquer outro caso = multiVolume (não organiza sozinho, não conclui) —
     o motor registra pra conferência no Seller Center, com quantos volumes e quantos já estão organizados. */
  const pacotes = Array.isArray(pedido.package_list) ? pedido.package_list.filter(Boolean) : [];
  if (pacotes.length > 1) {
    const organizados = pacotes.filter(volumeOrganizado).length;
    console.log(`[checarProntidao][${loja.key}] order=${orderSn} ${pacotes.length} volumes, ${organizados} organizado(s)`);
    if (organizados === pacotes.length) return { pronto: false, jaArranjado: true, status: 'todos_volumes_organizados', volumes: pacotes.length };
    return { pronto: false, jaArranjado: false, multiVolume: true, volumes: pacotes.length, organizados, status: 'multi_volume' };
  }

  // 1) Metodo preciso (pacote), se a API trouxe os campos
  if (typeof fulfillment === 'string' || typeof arranjado === 'boolean') {
    if (arranjado === true || fulfillment === 'LOGISTICS_REQUEST_CREATED') {
      return { pronto: false, jaArranjado: true, status: fulfillment || orderStatus };
    }
    if (fulfillment === 'LOGISTICS_READY' && arranjado === false) {
      return { pronto: true, jaArranjado: false, status: fulfillment };
    }
    // fulfillment veio mas nao é READY nem arranjado.
    // Se o order_status diz READY_TO_SHIP, confia nele e tenta enviar (evita travar).
    if (orderStatus === 'READY_TO_SHIP') {
      return { pronto: true, jaArranjado: false, status: orderStatus };
    }
    return { pronto: false, jaArranjado: false, status: fulfillment || orderStatus };
  }

  // 2) Fallback por order_status (metodo antigo, comprovado)
  if (orderStatus === 'READY_TO_SHIP') {
    return { pronto: true, jaArranjado: false, status: orderStatus };
  }
  if (['PROCESSED', 'SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED'].includes(orderStatus)) {
    return { pronto: false, jaArranjado: true, status: orderStatus };
  }
  return { pronto: false, jaArranjado: false, status: orderStatus };
}

/* 13/09 — PEDIDO DO SHOPEE FULL (FBS) NÃO É NOSSO PRA ENVIAR. O dono investigou três
   `sem_nf_bling` e todos eram Full: nesses, quem guarda, embala e despacha é a Shopee, e a
   NF-e é emitida por ELA — nós só importamos o XML pro Bling depois (por isso a nota existe
   sem estar vinculada ao pedido, e o robô a dava por ausente). Não há envio a organizar nem
   NF a subir; insistir só gera alarme falso e esconde os pedidos que REALMENTE travaram. */
/* 28/12/2026 (Codex A256): a pergunta agora vem ANTES de qualquer escrita, com ou sem NF no Bling (o motor), e pede à Shopee os campos que o
   classificador lê — antes o marcador (`fulfillment_flag`) e os pacotes não eram pedidos. `desconhecido`: a consulta falhou, ou o pedido
   veio sem marcador nenhum — não dá pra dizer de quem é o envio; o motor não escreve e confere de novo no próximo ciclo. */
const CAMPOS_LOGISTICA = 'order_status,fulfillment_flag,package_list,shipping_carrier';
/* a trava contra parar tudo por engano: se a Shopee nunca mandou marcador nenhum e já são 5 pedidos lidos sem ele, o que falta é o campo na
   resposta dela, não a identificação de um pedido — segue como envio próprio (o que se fazia até hoje), e o log diz */
const _marcador = { vistos: 0, sem: 0 };
function _classificar(loja, d) {
  const q = conf.quemEnvia(d);
  if (d) { if (q.desconhecido) _marcador.sem++; else _marcador.vistos++; }
  if (q.desconhecido && d && !_marcador.vistos && _marcador.sem >= 5) {
    console.warn(`[quemEnvia][${loja.key}] a Shopee nao esta mandando o marcador de Full (${_marcador.sem} pedidos sem ele): seguindo como envio proprio`);
    return { full: false, motivo: 'a Shopee nao manda o marcador' };
  }
  return q;
}
/* a API que recusa a lista de campos (já aconteceu com outro campo opcional) não pode deixar todo pedido "desconhecido": tenta sem o marcador
   — os pacotes e a transportadora também dizem se é Full */
async function _detalhesDaLogistica(loja, sns) {
  try { return await buscarDetalhesPedidos(loja, sns, CAMPOS_LOGISTICA); }
  catch (e) {
    if (!/get_order_detail erro/.test(String(e && e.message))) throw e;   // (rede: não adianta trocar os campos)
    return buscarDetalhesPedidos(loja, sns, 'order_status,package_list,shipping_carrier');
  }
}
async function ehPedidoFull(loja, orderSn) {
  try {
    const dets = await _detalhesDaLogistica(loja, [orderSn]);
    return _classificar(loja, (Array.isArray(dets) ? dets : []).find(d => d && String(d.order_sn) === String(orderSn)) || null);
  } catch (e) {
    return { full: false, desconhecido: true, motivo: 'erro: ' + String(e.message || e).slice(0, 120) };
  }
}
/* a mesma pergunta pros pedidos do ciclo, 50 por chamada. → Map order_sn → { full, desconhecido, motivo } (o que não veio fica de fora do
   Map: o motor pergunta de novo, por pedido) */
async function logisticaDosPedidos(loja, orderSns) {
  const mapa = new Map();
  for (let i = 0; i < orderSns.length; i += 50) {
    try {
      for (const d of await _detalhesDaLogistica(loja, orderSns.slice(i, i + 50))) if (d && d.order_sn) mapa.set(String(d.order_sn), _classificar(loja, d));
    } catch (e) { console.warn(`[quemEnvia][${loja.key}] lote de ${Math.min(50, orderSns.length - i)} pedido(s) nao lido: ${String(e.message || e).slice(0, 160)}`); }
  }
  return mapa;
}
/* 28/12 (A257): a nota que a Shopee tem neste pedido (invoice_data), ou null se ela não disse. A consulta que falha SOBE. */
async function notaDoPedido(loja, orderSn) {
  const dets = await buscarDetalhesPedidos(loja, [orderSn], 'invoice_data');
  const d = (Array.isArray(dets) ? dets : []).find(x => x && String(x.order_sn) === String(orderSn));
  return (d && d.invoice_data) || null;
}

async function shipOrder(loja, orderSn) {
  const sp = await getShippingParameter(loja, orderSn);

  const apiPath = `/api/v2/logistics/ship_order`;
  const body = { order_sn: orderSn };

  // A Shopee informa em "info_needed" quais campos sao obrigatorios pra ESTE pedido.
  // Se info_needed.pickup existir -> e coleta (pickup). Se .dropoff -> e dropoff/postagem.
  const infoNeeded = sp.info_needed || {};
  const temPickup = Array.isArray(infoNeeded.pickup);
  const temDropoff = Array.isArray(infoNeeded.dropoff);

  /* 10/09 — REGRA DO DONO: sempre que POSTAR for uma opção, a loja POSTA. Os dois
     modos juntos ("Postagem / Coleta" — caso Retirada pelo Comprador) derrubavam o
     ship_order porque a prioridade cega escolhia coleta; agora o empate é sempre
     POSTAGEM, sem consulta nenhuma. Coleta só quando for o ÚNICO modo que a Shopee
     oferece (Entrega Direta do motoboy — aí não existe escolha). */
  const usarPickup = temPickup && !temDropoff;
  if (temPickup && temDropoff) console.log(`[shipOrder][${loja.key}] Postagem/Coleta disponíveis — POSTAGEM (regra da loja)`);

  if (usarPickup) {
    // COLETA (Entrega Direta): pega o primeiro endereco e o primeiro horario disponivel
    const addr = sp.pickup?.address_list?.[0];
    const pickup = {};
    if (addr) {
      pickup.address_id = addr.address_id;
      const slot = addr.time_slot_list?.[0];
      if (slot?.pickup_time_id) pickup.pickup_time_id = slot.pickup_time_id;
    }
    body.pickup = pickup;
    console.log(`[shipOrder][${loja.key}] modo PICKUP (coleta) body.pickup=${JSON.stringify(pickup)}`);
  } else if (temDropoff) {
    // POSTAGEM (Xpress/dropoff)
    const dropoff = {};
    const branch = sp.dropoff?.branch_list?.[0];
    if (branch?.branch_id) dropoff.branch_id = branch.branch_id;
    body.dropoff = dropoff;
    console.log(`[shipOrder][${loja.key}] modo DROPOFF (postagem) body.dropoff=${JSON.stringify(dropoff)}`);
  } else {
    // Alguns canais (ex: Shopee Xpress ja roteirizado) nao precisam de pickup/dropoff:
    // basta chamar ship_order so com order_sn. Mandamos dropoff vazio como padrao seguro.
    body.dropoff = {};
    console.log(`[shipOrder][${loja.key}] sem info_needed pickup/dropoff, enviando dropoff vazio`);
  }

  const { ok, data } = await shopeeApiCall(loja, apiPath, 'POST', body);
  console.log(`[shipOrder][${loja.key}] resposta: ${JSON.stringify(data)}`);
  if (!ok) throw new Error(`[${loja.key}] Shopee ship_order erro: ${JSON.stringify(data)}`);
  return data;
}

// =============================================================================
// ETIQUETA (waybill) DIRETO DA SHOPEE -- v2.5.0
// Existe pra um caso real: quando o Bling importa o pedido DEPOIS do envio ja
// organizado na Shopee (ou a NF trava a edicao antes da logistica entrar), o pedido
// fica sem logistica no Bling e /logisticas/etiquetas da 404 PRA SEMPRE. Ai o checkout
// pede a etiqueta aqui. Fluxo oficial: parameter -> create -> result(READY) -> download.
// =============================================================================

// helper: nº do(s) pacote(s) do pedido — a Shopee exige package_number em varios
// fluxos de documento; sem ele o batch falha com erro generico.
async function _pacotes(loja, orderSn) {
  try {
    const r = await shopeeApiCall(loja, '/api/v2/order/get_order_detail', 'GET', null,
      `order_sn_list=${encodeURIComponent(orderSn)}&response_optional_fields=package_list`);
    const ol = (((r.data && r.data.response) || {}).order_list || [])[0] || {};
    return (ol.package_list || []).map(p => p.package_number || p.packageNumber).filter(Boolean);
  } catch (e) { return []; }
}

// v2.6.1: a etiqueta pode vir em 3 formatos. Na conta do Diego (impressao TERMICA) a Shopee
// devolve um ZIP com thermal_zpl_shipping_label.txt dentro -- ZPL, que e o formato nativo das
// impressoras do checkout. Dois cuidados que a v2.6.0 nao tinha:
//  1) o ZIP vem em modo streaming (tamanhos zerados no header) -> le pelo DIRETORIO CENTRAL;
//  2) o ZPL termico comeca com um bloco grande de grafico (~DG do logo) e o ^XA aparece bem depois.
/* 16/12/2026 (auditoria do Codex A260): "etiqueta interrompida é entregue ao checkout como documento válido". Bastava UM marcador
   de ZPL (^XA ou ~DG ou ^FO ou ^FD) e o PDF só precisava começar com %PDF; dentro do ZIP o NOME .txt bastava, só o 1º arquivo era
   lido (um aviso em texto antes da etiqueta ganhava), a leitura pelo cabeçalho local aceitava ZIP cortado, e o HTTP do download
   não decidia nada. Agora:
   · ZPL só inteiro: tem ^XA, cada ^XA fecha com o seu ^XZ e o arquivo termina num ^XZ (o logotipo ~DG antes do 1º ^XA segue valendo);
   · PDF só inteiro: começa com %PDF- e tem o %%EOF no fim;
   · ZIP íntegro: lido SÓ pelo diretório central (é ele que tem os tamanhos no modo streaming), cada arquivo descompacta inteiro e
     confere com o tamanho (e o CRC) do diretório — e procura, entre TODOS os arquivos, o que é etiqueta inteira;
   · o download precisa de HTTP 2xx (o _docDownload). */
function _zplInteiro(b) {
  if (!b || b.length < 20) return false;
  const t = b.toString('latin1');
  const abre = (t.match(/\^XA/g) || []).length;
  if (!abre) return false;
  const blocos = (t.match(/\^XA[\s\S]*?\^XZ/g) || []).length;
  return blocos === abre && t.lastIndexOf('^XZ') > t.lastIndexOf('^XA');
}
function _pdfInteiro(b) {
  if (!b || b.length < 100 || b.slice(0, 5).toString('latin1') !== '%PDF-') return false;
  return b.slice(Math.max(0, b.length - 1024)).toString('latin1').indexOf('%%EOF') >= 0;
}

/* todos os arquivos do ZIP, pelo diretório central — ZIP sem diretório (cortado) ou arquivo que não confere = erro */
function _zipArquivos(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; } }
  if (eocd < 0) throw new Error('ZIP sem o diretorio central (cortado?)');
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < total; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('diretorio central invalido');
    const metodo = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const tamComp = buf.readUInt32LE(off + 20), tamReal = buf.readUInt32LE(off + 24);
    const fnLen = buf.readUInt16LE(off + 28), exLen = buf.readUInt16LE(off + 30), cmLen = buf.readUInt16LE(off + 32);
    const nome = buf.slice(off + 46, off + 46 + fnLen).toString('utf8');
    const loc = buf.readUInt32LE(off + 42);
    off += 46 + fnLen + exLen + cmLen;
    if (/\/$/.test(nome)) continue;   // pasta
    if (loc + 30 > buf.length || buf.readUInt32LE(loc) !== 0x04034b50) throw new Error('cabecalho local invalido (' + nome + ')');
    const lfn = buf.readUInt16LE(loc + 26), lex = buf.readUInt16LE(loc + 28);
    const ini = loc + 30 + lfn + lex;
    if (ini + tamComp > buf.length) throw new Error('arquivo cortado dentro do ZIP (' + nome + ')');
    const dados = buf.slice(ini, ini + tamComp);
    let conteudo;
    if (metodo === 0) conteudo = dados;
    else if (metodo === 8) conteudo = zlib.inflateRawSync(dados);   // inteiro: sem o "sync flush" que aceitava pedaço
    else throw new Error('compressao nao suportada (' + metodo + ') em ' + nome);
    if (conteudo.length !== tamReal) throw new Error('tamanho nao confere (' + nome + ')');
    if (typeof zlib.crc32 === 'function' && (zlib.crc32(conteudo) >>> 0) !== crc) throw new Error('CRC nao confere (' + nome + ')');
    out.push({ nome, conteudo });
  }
  return out;
}

function _extraiEtiqueta(buf) {
  if (!buf || buf.length < 20) return { erro: 'resposta vazia/curta' };
  /* Codex #39: o ZIP vem ANTES — um ZIP "stored" com o ZPL lá dentro também tem ^XA...^XZ no corpo e seria entregue inteiro
     (o contêiner, não a etiqueta) */
  if (buf[0] === 0x50 && buf[1] === 0x4B && buf[2] === 0x03 && buf[3] === 0x04) {   // ZIP "PK\x03\x04"
    let arqs;
    try { arqs = _zipArquivos(buf); } catch (e) { return { erro: 'zip nao abriu inteiro (' + String(e.message || e).slice(0, 100) + ')' }; }
    for (const a of arqs) {
      if (_pdfInteiro(a.conteudo)) return { formato: 'pdf', conteudo: a.conteudo, arquivo: a.nome };
      if (_zplInteiro(a.conteudo)) return { formato: 'zpl', conteudo: a.conteudo, arquivo: a.nome };
    }
    return { erro: 'zip sem etiqueta inteira (' + arqs.map(a => a.nome + ' ' + a.conteudo.length + 'b').join(', ').slice(0, 160) + ')' };
  }
  if (_pdfInteiro(buf)) return { formato: 'pdf', conteudo: buf };
  if (_zplInteiro(buf)) return { formato: 'zpl', conteudo: buf };
  const t = buf.slice(0, 8000).toString('latin1');
  if (t.indexOf('^XA') >= 0 || t.indexOf('~DG') >= 0) return { erro: 'ZPL cortado (etiqueta sem o ^XZ do fim)' };
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return { erro: 'PDF cortado (sem o %%EOF do fim)' };
  return { erro: 'formato nao reconhecido' };
}

const _corta = o => { try { return JSON.stringify(o).slice(0, 420); } catch (e) { return String(o).slice(0, 200); } };

// helper: status do documento. Devolve tambem a resposta CRUA (o motivo real de um
// batch_api_all_failed vem por item, dentro de result_list, nao no erro do topo).
async function _docStatus(loja, orderSn, tipo, pkg) {
  const item = { order_sn: orderSn, shipping_document_type: tipo };
  if (pkg) item.package_number = pkg;
  try {
    const rs = await shopeeApiCall(loja, '/api/v2/logistics/get_shipping_document_result', 'POST', { order_list: [item] });
    const it = (((rs.data && rs.data.response) || {}).result_list || [])[0] || {};
    return { status: it.status || null, erro: (rs.data && rs.data.error) || null, cru: _corta(rs.data) };
  } catch (e) { return { status: null, erro: String(e.message || e).slice(0, 140), cru: null }; }
}

// helper: baixa o PDF (resposta BINARIA -> fetch cru; o helper de retry parseia JSON)
async function _docDownload(loja, orderSn, tipo, pkg) {
  const apiPath = '/api/v2/logistics/download_shipping_document';
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);
  const url = `${SHOPEE_BASE}${apiPath}?partner_id=${partnerId}&timestamp=${timestamp}&access_token=${tokens.access_token}&shop_id=${tokens.shop_id}&sign=${sign}`;
  const item = { order_sn: orderSn };
  if (pkg) item.package_number = pkg;
  const resp = await fetchSemSegredoNoErro(url, {
    method: 'POST', agent: httpsAgent, timeout: 60000,
    headers: { 'Content-Type': 'application/json', 'Connection': 'close' },
    body: JSON.stringify({ shipping_document_type: tipo, order_list: [item] })
  });
  const buf = await resp.buffer();
  /* 16/12/2026 (Codex A260): o HTTP decide — resposta de erro não é etiqueta, por mais que o corpo pareça uma */
  const r = (resp.status >= 200 && resp.status < 300) ? _extraiEtiqueta(buf) : { erro: 'download HTTP ' + resp.status };   // v2.6.1: aceita ZIP(ZPL), ZPL cru e PDF — e diz o motivo quando nao da
  const ok = !!(r && r.formato && r.conteudo);
  return {
    etiqueta: ok ? r : null, http: resp.status, bytes: buf ? buf.length : 0,
    formato: ok ? r.formato : null, arquivo: (r && r.arquivo) || null,
    conteudo_bytes: ok ? r.conteudo.length : 0,
    motivo: ok ? null : ((r && r.erro) || 'sem etiqueta'),
    amostra: ok ? null : (buf ? buf.toString('utf8').slice(0, 200) : 'vazio')
  };
}

// helper: manda gerar. Guarda a resposta CRUA — em batch_api_all_failed o motivo
// real do pedido vem em result_list[].fail_error / fail_message.
async function _docCreate(loja, orderSn, tipo, pkg) {
  const item = { order_sn: orderSn, shipping_document_type: tipo };
  if (pkg) item.package_number = pkg;
  try {
    const cr = await shopeeApiCall(loja, '/api/v2/logistics/create_shipping_document', 'POST', { order_list: [item] });
    const lst = (((cr.data && cr.data.response) || {}).result_list || []);
    const fail = (((cr.data && cr.data.response) || {}).fail_list || cr.data && cr.data.fail_list) || [];
    return { erro: (cr.data && cr.data.error) || null, itens: _corta(lst.length ? lst : fail), cru: _corta(cr.data) };
  } catch (e) { return { erro: String(e.message || e).slice(0, 140), cru: null }; }
}

// a Shopee respondeu que o documento ainda nao foi gerado pro pacote (o envio organizado sem impressao)
const _precisaGerar = (dl) => /shipping_document_should_print_first/.test(String((dl && dl.amostra) || ''));

// 3b) manda gerar o documento, espera ficar READY (ate `voltas` x 1,5 s) e baixa → { conteudo, formato, arquivo, tipo, pkg } | null
async function _gerarEBaixar(loja, orderSn, t, usarPkg, rotulo, passos, voltas) {
  const cr = await _docCreate(loja, orderSn, t, usarPkg);
  passos.push({ passo: 'create', tipo: rotulo, erro: cr.erro, itens: cr.itens, cru: cr.cru });

  let pronto = false, ultimo = null;
  for (let i = 0; i < voltas && !pronto; i++) {
    await new Promise(r => setTimeout(r, ESPERA_DOC_MS));
    const st = await _docStatus(loja, orderSn, t, usarPkg);
    ultimo = st.status || st.erro;
    const su = String(st.status || '').toUpperCase();
    if (su === 'READY') pronto = true;
    else if (su === 'FAILED') { passos.push({ passo: 'result', tipo: rotulo, status: su, cru: st.cru }); break; }
  }
  passos.push({ passo: 'result', tipo: rotulo, pronto, ultimo_status: ultimo });
  if (!pronto) return null;
  const dl = await _docDownload(loja, orderSn, t, usarPkg);
  passos.push({ passo: 'download', tipo: rotulo, http: dl.http, bytes: dl.bytes, formato: dl.formato, arquivo: dl.arquivo, conteudo_bytes: dl.conteudo_bytes, motivo: dl.motivo, amostra: dl.amostra });
  return dl.etiqueta ? { conteudo: dl.etiqueta.conteudo, formato: dl.etiqueta.formato, arquivo: dl.arquivo, tipo: t, pkg: usarPkg } : null;
}
const ESPERA_DOC_MS = Number(process.env.SHOPEE_ESPERA_DOC_MS) > 0 ? Number(process.env.SHOPEE_ESPERA_DOC_MS) : 1500;   /* (os testes encurtam) */

async function etiquetaPedido(loja, orderSn, tipoForcado = null, rapido = false) {
  const passos = [];
  let geradoNoRapido = false;   /* (o rapido gera no maximo UMA vez por chamada) */

  // 1) tipos aceitos por ESTE pedido
  let sugerido = null, selec = [];
  try {
    const par = await shopeeApiCall(loja, '/api/v2/logistics/get_shipping_document_parameter', 'POST', { order_list: [{ order_sn: orderSn }] });
    const info = ((par.data && par.data.response && par.data.response.result_list) || [])[0] || {};
    sugerido = info.suggest_shipping_document_type || null;
    selec = (info.selectable_shipping_document_type || []).map(x => (typeof x === 'string' ? x : x.shipping_document_type)).filter(Boolean);
    passos.push({ passo: 'parameter', sugerido, selecionaveis: selec, cru: _corta(par.data) });
  } catch (e) { passos.push({ passo: 'parameter', erro: String(e.message || e).slice(0, 160) }); }

  // 2) nº do pacote — varios fluxos de documento exigem, e sem ele a Shopee erra de forma generica
  const pkgs = await _pacotes(loja, orderSn);
  passos.push({ passo: 'pacotes', encontrados: pkgs });
  /* 17/12/2026 (auditoria do Codex A255: "a etiqueta escolhe o primeiro número e devolve o primeiro documento válido"): com
     MAIS DE UM volume, entregar a etiqueta de um só deixava o outro fora da conferência do checkout sem ninguém saber. O
     checkout recebe um arquivo por pedido — então aqui não sai etiqueta nenhuma: sai o aviso de que são N volumes, pra
     conferir no Seller Center (o checkout mostra o motivo no card). */
  if (pkgs.length > 1) {
    const err = new Error('pedido com ' + pkgs.length + ' volumes na Shopee — a etiqueta sai por volume: conferir e imprimir pelo Seller Center');
    err.passos = passos; err.volumes = pkgs.length;
    throw err;
  }
  const pkg = pkgs[0] || null;

  const tipos = [...new Set([tipoForcado, sugerido, ...selec, 'THERMAL_AIR_WAYBILL', 'NORMAL_AIR_WAYBILL'].filter(Boolean))];

  // 3) tenta o ciclo completo por tipo, COM e SEM package_number (a exigencia varia por canal logistico)
  for (const t of tipos) {
    for (const usarPkg of (pkg ? [pkg, null] : [null])) {
      const rotulo = t + (usarPkg ? ' +pkg' : '');

      // 3a) o documento ja existe? tenta baixar direto (na pratica e AQUI que resolve)
      const dl0 = await _docDownload(loja, orderSn, t, usarPkg);
      passos.push({ passo: 'download-direto', tipo: rotulo, http: dl0.http, bytes: dl0.bytes, formato: dl0.formato, arquivo: dl0.arquivo, conteudo_bytes: dl0.conteudo_bytes, motivo: dl0.motivo, amostra: dl0.amostra });
      if (dl0.etiqueta) return { conteudo: dl0.etiqueta.conteudo, formato: dl0.etiqueta.formato, arquivo: dl0.arquivo, tipo: t, pkg: usarPkg, passos, origem: 'ja_existia' };
      /* modo rapido (usado pelo ciclo do checkout): so baixa o que ja existe, sem create/polling — MENOS quando a Shopee
         diz que o documento nunca foi gerado (10/12/2026, AMB, pedido 7796: "logistics.shipping_document_should_print_first —
         The package should print first", 6+ ciclos seguidos com o envio ja organizado). Sem gerar, nenhum ciclo baixava
         nunca: o rapido gera UMA vez (o primeiro tipo que pedir), com espera curta, e baixa */
      if (rapido && (geradoNoRapido || !_precisaGerar(dl0))) continue;
      if (rapido) geradoNoRapido = true;

      // 3b) manda gerar e espera
      const g = await _gerarEBaixar(loja, orderSn, t, usarPkg, rotulo, passos, rapido ? 4 : 8);
      if (g) return Object.assign(g, { passos, origem: 'gerada_agora' });
    }
  }

  const err = new Error('nao consegui a etiqueta na Shopee (veja os passos)');
  err.passos = passos;
  throw err;
}

// =============================================================================
// ESCROW (tarifas REAIS por pedido) -- /api/v2/payment/get_escrow_detail
// v2.4.0 - alimenta o dashboard de margem da Girassol (comissao + taxas de verdade)
// =============================================================================

/* 17/12/2026 (auditoria do Codex A264: "a margem pode receber o repasse de outra venda"): o repasse era atribuído ao
   número PEDIDO mesmo quando a resposta da Shopee dizia que era de outra venda — e a rota de margem só devolvia os valores,
   jogando fora a prova da troca. Agora o repasse só vale se a resposta disser que é DESTE pedido (response.order_sn) e
   trouxer o order_income; senão sobe erro com o motivo e o pedido fica pendente (o dashboard não troca o valor que tem). */
function conferirEscrow(orderSn, resposta) {
  const alvo = String(orderSn || '').trim();
  if (!resposta || typeof resposta !== 'object') return { ok: false, motivo: 'repasse sem resposta' };
  const sn = resposta.order_sn != null ? String(resposta.order_sn).trim() : '';
  if (!sn) return { ok: false, motivo: 'repasse sem o número do pedido na resposta — não confirmo de quem é' };
  if (sn !== alvo) return { ok: false, motivo: 'repasse de OUTRA venda (' + sn + ') na resposta do ' + alvo };
  if (!resposta.order_income || typeof resposta.order_income !== 'object') return { ok: false, motivo: 'repasse sem order_income' };
  return { ok: true };
}

async function escrowPedido(loja, orderSn) {
  const apiPath = `/api/v2/payment/get_escrow_detail`;
  const tokens = await getValidShopeeToken(loja);
  const timestamp = Math.floor(Date.now() / 1000);
  const partnerId = parseInt(loja.shopee.partnerId);
  const sign = generateSign(loja, apiPath, timestamp, tokens.access_token, tokens.shop_id);
  const url = `${SHOPEE_BASE}${apiPath}?partner_id=${partnerId}&timestamp=${timestamp}&access_token=${tokens.access_token}&shop_id=${tokens.shop_id}&sign=${sign}&order_sn=${encodeURIComponent(orderSn)}`;
  const data = await fetchShopeeComRetry(url);   // v2.4.3: o helper JA devolve o JSON parseado (nao e um Response)
  if (data.error) throw new Error(`get_escrow_detail erro: ${data.error} ${data.message || ''}`);
  const conf = conferirEscrow(orderSn, data.response);   /* 17/12 (A264) */
  if (!conf.ok) throw new Error(conf.motivo);
  return data.response;
}

module.exports = {
  ehPedidoFull, logisticaDosPedidos, notaDoPedido,
  etiquetaPedido,
  escrowPedido,
  conferirEscrow,
  refreshShopeeToken,
  situacaoDosPedidos,
  getValidShopeeToken,
  loadShopeeTokens,
  saveShopeeTokens,
  generateSign,
  shopeeApiCall,
  listarPedidosPendentesNf,
  listarPedidosReadyToShip,
  listarPedidosPorStatus,
  buscarDetalhesPedidos,
  uploadInvoice,
  getShippingParameter,
  checarProntidaoEnvio,
  shipOrder,
  // 16/12/2026 (Codex A260): exposto pro teste da etiqueta inteira
  _extraiEtiqueta,
  // 17/12/2026: o fetch e a limpeza do erro (a URL da Shopee leva o token) — o server.js usa na troca do code
  fetchSemSegredoNoErro, semSegredoNaUrl
};
