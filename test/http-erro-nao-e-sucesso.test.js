'use strict';
// 15/12 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A252, A253 E A254 ("HTTP 503 pode registrar sucesso no envio da nota e na
// organização do envio"; "A checagem de prontidão libera o envio quando a consulta falha"; "Cancelamento durante a validação
// da NF vira sucesso ou libera organização"). Roda o shopee-api e o sync-engine DE PRODUCAO com a Shopee e o Bling falsos
// (node-fetch e bling-api trocados), sem rede:
//   - HTTP de erro sem o erro da Shopee no corpo (503 com `{}`) e falha — na NF (uploadInvoice) e no organizar (ship_order),
//     e no motor o pedido NAO termina em sucesso; o erro de negocio da Shopee (corpo com `error`) continua chegando a quem chamou;
//   - a checagem de prontidao que nao consegue consultar diz "nao sei" (nunca "pronto"), e o motor nao organiza;
//     com erro da API, tenta so o order_status e decide por ele (o caso do "campo nao suportado");
//   - cancelado ou em cancelamento e "impedido": nem "ja organizado" (sucesso) nem "pronto" (organizar).
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-erro-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));

/* a Shopee falsa: cada caminho responde o que o cenario mandar (status, corpo) */
const sh = { rotas: {}, chamadas: [] };
const resp = (status, corpo) => ({ ok: status < 300, status, text: async () => corpo, buffer: async () => Buffer.from(corpo), json: async () => JSON.parse(corpo) });
const fetchFalso = async (url, op) => {
  const u = new URL(url), p = u.pathname;
  sh.chamadas.push(p + (u.searchParams.get('response_optional_fields') ? '?' + u.searchParams.get('response_optional_fields') : ''));
  const r = sh.rotas[p];
  if (typeof r === 'function') return r(u, op);
  if (r) return resp(r[0], r[1]);
  return resp(404, JSON.stringify({ error: 'rota falsa', message: p }));
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: fetchFalso };
/* o Bling falso: o pedido e a NF autorizada existem; o registrador de mentira guarda o que foi registrado */
const registros = [];
const falso = (arq, exports) => { const f = require.resolve(arq); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
falso('../modules/bling-api', {
  buscarPedidoPorNumeroLoja: async () => ({ id: 777 }), buscarNfPorPedido: async () => 888,
  baixarXmlAutorizado: async () => ({ xmlConteudo: '<nfe/>', chave: 'CHAVE', numero: '6930' }), criarBuscaPorJanela: () => async () => null,
});
falso('../modules/supabase-log', { logSync: async (r) => { registros.push(r); }, jaSincronizado: async () => false });
const shopee = require('../modules/shopee-api');
const engine = require('../modules/sync-engine');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
/* (o motor espera 30 s pela validacao da NF: aqui, nada) */
const setTimeoutReal = global.setTimeout;
global.setTimeout = (fn, ms) => setTimeoutReal(fn, ms >= 1000 ? 0 : ms);

const DET = '/api/v2/order/get_order_detail', UP = '/api/v2/order/upload_invoice_doc', SP = '/api/v2/logistics/get_shipping_parameter', SHIP = '/api/v2/logistics/ship_order';
const pedido = (order_status, pkg) => JSON.stringify({ error: '', response: { order_list: [Object.assign({ order_sn: 'SN1', order_status, fulfillment_flag: 'fulfilled_by_local_seller' }, pkg ? { package_list: [pkg] } : {})] } });
const pronto = pedido('READY_TO_SHIP', { fulfillment_status: 'LOGISTICS_READY', is_shipment_arranged: false });

(async () => {
  /* ═══ A252 — HTTP de erro sem o erro da Shopee nao e sucesso ═══ */
  sh.rotas = { [UP]: [503, '{}'] };
  let erro = null; try { await shopee.uploadInvoice(loja, 'SN1', '<nfe/>', 'CHAVE', '6930'); } catch (e) { erro = e.message; }
  ok(erro && /HTTP 503/.test(erro), 'uploadInvoice com 503 `{}`: falha (' + erro + ')');
  sh.rotas = { [SP]: [200, JSON.stringify({ error: '', response: { info_needed: {} } })], [SHIP]: [503, '{}'] };
  erro = null; try { await shopee.shipOrder(loja, 'SN1'); } catch (e) { erro = e.message; }
  ok(erro && /HTTP 503/.test(erro), 'ship_order com 503 `{}`: falha (' + erro + ')');
  /* 17/12 (Codex A280): o ship_order e ESCRITA — 503 e resultado incerto (pode ter organizado): NAO repete (antes: 4 vezes) */
  ok(sh.chamadas.filter((c) => c === SHIP).length === 1, '  o 503 na escrita nao repete (1 vez): ' + sh.chamadas.filter((c) => c === SHIP).length);
  /* o erro de negocio da Shopee continua chegando a quem chamou, mesmo com HTTP de erro */
  sh.rotas = { [SP]: [200, JSON.stringify({ error: '', response: { info_needed: {} } })], [SHIP]: [400, JSON.stringify({ error: 'logistics.order_already_arranged', message: 'already arranged' })] };
  erro = null; try { await shopee.shipOrder(loja, 'SN1'); } catch (e) { erro = e.message; }
  ok(erro && /already/.test(erro), 'erro de negocio com HTTP 400: chega a quem chamou como antes (' + (erro || '').slice(0, 80) + ')');
  /* o motor inteiro: NF e organizar com 503 → o pedido NAO termina em sucesso */
  registros.length = 0;
  sh.rotas = { [UP]: [503, '{}'], [DET]: [200, pronto], [SP]: [200, JSON.stringify({ error: '', response: { info_needed: {} } })], [SHIP]: [503, '{}'] };
  erro = null; let r = null; try { r = await engine.processarPedido(loja, 'SN1'); } catch (e) { erro = e.message; }
  ok(!r && erro && registros.every((x) => x.status !== 'sucesso'), 'o motor com a NF em 503: erro, nenhum sucesso registrado (' + (erro || JSON.stringify(r)).slice(0, 80) + ')');
  sh.rotas = { [UP]: [200, JSON.stringify({ error: '', response: {} })], [DET]: [200, pronto], [SP]: [200, JSON.stringify({ error: '', response: { info_needed: {} } })], [SHIP]: [503, '{}'] };
  registros.length = 0; erro = null; r = null; try { r = await engine.processarPedido(loja, 'SN1'); } catch (e) { erro = e.message; }
  /* 17/12 (A280): o organizar incerto vira 'envio_incerto' (o proximo ciclo rele a prontidao) — continua sem sucesso do envio */
  ok(r && r.status === 'envio_incerto' && registros.filter((x) => x.status === 'sucesso').map((x) => x.etapa).join() === 'upload_invoice', 'NF aceita e organizar em 503: so a NF vira sucesso, o envio fica incerto (' + (r && r.status) + ' ' + registros.map((x) => x.etapa + ':' + x.status).join() + ')');

  /* ═══ A253 — "nao sei" nao e "pronto" ═══ */
  sh.rotas = { [DET]: [503, '{}'] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.pronto === false && r.desconhecido === true, 'consulta com 503: nao sei, nao pronto (' + JSON.stringify(r) + ')');
  sh.chamadas.length = 0;
  sh.rotas = { [DET]: (u) => resp(200, u.searchParams.get('response_optional_fields') === 'order_status' ? pedido('READY_TO_SHIP') : JSON.stringify({ error: 'error_param', message: 'campo nao suportado' })) };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.pronto === true && sh.chamadas.join() === DET + '?order_status,package_list,' + DET + '?order_status', 'erro da API (campo nao suportado): consulta so o order_status e decide por ele (' + JSON.stringify(r) + ' ' + sh.chamadas.join() + ')');
  sh.rotas = { [DET]: [200, JSON.stringify({ error: 'error_param', message: 'x' })] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.pronto === false && r.desconhecido === true, 'erro da API nas duas consultas: nao sei (' + JSON.stringify(r) + ')');
  sh.rotas = { [DET]: [200, JSON.stringify({ error: '', response: { order_list: [] } })] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.pronto === false && r.desconhecido === true, 'pedido que nao veio na resposta: nao sei (' + JSON.stringify(r) + ')');
  sh.rotas = { [DET]: [200, pedido('READY_TO_SHIP', { fulfillment_status: 'LOGISTICS_READY', is_shipment_arranged: false }).replace('"SN1"', '"OUTRO"')] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.pronto === false && r.desconhecido === true, 'a resposta de OUTRO pedido nao decide este (' + JSON.stringify(r) + ')');
  /* o motor com a consulta falhando: nao organiza */
  sh.chamadas.length = 0; registros.length = 0;
  /* (28/12, Codex A256: a 1a leitura do pedido e a de quem envia; a que falha aqui e a da prontidao) */
  sh.rotas = { [UP]: [200, JSON.stringify({ error: '', response: {} })], [DET]: (u) => (/fulfillment_flag/.test(u.searchParams.get('response_optional_fields')) ? resp(200, pronto) : resp(503, '{}')), [SP]: [200, JSON.stringify({ error: '', response: { info_needed: {} } })], [SHIP]: [200, JSON.stringify({ error: '', response: {} })] };
  r = await engine.processarPedido(loja, 'SN1');
  ok(r.status === 'aguardando_prontidao' && !sh.chamadas.includes(SHIP), 'o motor sem conseguir conferir: aguarda o proximo ciclo, zero ship_order (' + r.status + ')');

  /* ═══ A254 — cancelado nao e "organizado" nem "pronto" ═══ */
  sh.rotas = { [DET]: [200, pedido('CANCELLED')] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.impedido === true && r.jaArranjado === false && r.pronto === false, 'cancelado sem pacote: impedido (antes: ja organizado) ' + JSON.stringify(r));
  sh.rotas = { [DET]: [200, pedido('IN_CANCEL', { fulfillment_status: 'LOGISTICS_READY', is_shipment_arranged: false })] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.impedido === true && r.pronto === false, 'em cancelamento com o pacote pronto: impedido (antes: pronto) ' + JSON.stringify(r));
  sh.chamadas.length = 0; registros.length = 0;
  sh.rotas = { [UP]: [200, JSON.stringify({ error: '', response: {} })], [DET]: [200, pedido('IN_CANCEL', { fulfillment_status: 'LOGISTICS_READY', is_shipment_arranged: false })], [SHIP]: [200, JSON.stringify({ error: '', response: {} })] };
  r = await engine.processarPedido(loja, 'SN1');
  ok(r.status === 'impedido_cancelamento' && !sh.chamadas.includes(SHIP), 'o motor com o pedido em cancelamento: impedido, sem sucesso e sem ship_order (' + r.status + ')');

  /* o que NAO muda: pronto organiza; ja organizado e sucesso */
  sh.chamadas.length = 0;
  sh.rotas = { [UP]: [200, JSON.stringify({ error: '', response: {} })], [DET]: [200, pronto], [SP]: [200, JSON.stringify({ error: '', response: { info_needed: {} } })], [SHIP]: [200, JSON.stringify({ error: '', response: {} })] };
  r = await engine.processarPedido(loja, 'SN1');
  ok(r.status === 'sucesso' && sh.chamadas.includes(SHIP), 'pedido pronto: organiza e e sucesso, como antes');
  sh.rotas = { [DET]: [200, pedido('READY_TO_SHIP', { fulfillment_status: 'LOGISTICS_REQUEST_CREATED', is_shipment_arranged: true })] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.jaArranjado === true, 'ja organizado continua ja organizado');
  sh.rotas = { [DET]: [200, pedido('SHIPPED')] };
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.jaArranjado === true, 'enviado (sem pacote) continua ja organizado');

  console.log(falhas ? '\n' + falhas + ' FALHA(S)' : '\nok — HTTP de erro nao e sucesso; "nao sei" nao e pronto; cancelado nao e organizado');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA: ' + (e && e.stack)); process.exit(1); });
