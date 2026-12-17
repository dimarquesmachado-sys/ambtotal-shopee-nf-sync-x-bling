'use strict';
// PEDIDO COM MAIS DE UM VOLUME (17/12/2026, auditoria do Codex A255: "só o primeiro pacote decide a conclusão e recebe
// etiqueta"). Antes, num pedido com dois pacotes, o 1º já organizado encerrava o pedido com o 2º ainda por enviar, e a
// etiqueta saía só do 1º número — o outro volume ficava fora da conferência do checkout sem ninguém saber.
// Roda o checarProntidaoEnvio, o etiquetaPedido e o ehPedidoFull DE PRODUÇÃO (modules/shopee-api) com a Shopee falsa
// (node-fetch trocado), e o processarPedido DE PRODUÇÃO (sync-engine) com Bling/Shopee/log falsos — sem rede.
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const _st = global.setTimeout; global.setTimeout = (fn, ms, ...a) => _st(fn, Math.min(Number(ms) || 0, 5), ...a);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-vol-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
process.env.SHOPEE_ESPERA_DOC_MS = '1';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));

/* a Shopee falsa: `sh.pacotes` é a package_list do pedido; o documento de qualquer pacote existe (ZPL) */
const sh = { status: 'READY_TO_SHIP', pacotes: [], chamadas: [] };
const ZPL = '^XA' + 'x'.repeat(400) + '^XZ';
const resp = (status, corpo) => ({ ok: status < 300, status, text: async () => corpo, buffer: async () => Buffer.from(corpo), json: async () => JSON.parse(corpo) });
const fetchFalso = async (url, op) => {
  const p = new URL(url).pathname;
  sh.chamadas.push(p + (op && op.body ? ' ' + op.body : ''));
  if (p === '/api/v2/order/get_order_detail') return resp(200, JSON.stringify({ error: '', response: { order_list: [{ order_sn: 'SN1', order_status: sh.status, package_list: sh.pacotes }] } }));
  if (p === '/api/v2/logistics/get_shipping_document_parameter') return resp(200, JSON.stringify({ error: '', response: { result_list: [{ order_sn: 'SN1', suggest_shipping_document_type: 'THERMAL_AIR_WAYBILL', selectable_shipping_document_type: ['THERMAL_AIR_WAYBILL'] }] } }));
  if (p === '/api/v2/logistics/download_shipping_document') return resp(200, ZPL);
  return resp(404, JSON.stringify({ error: 'rota falsa', message: p }));
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: fetchFalso };
const shopee = require('../modules/shopee-api');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
const P = (n, arr, extra) => Object.assign({ package_number: n, fulfillment_status: arr ? 'LOGISTICS_REQUEST_CREATED' : 'LOGISTICS_READY', is_shipment_arranged: !!arr }, extra || {});

(async () => {
  // ── prontidão: todos os pacotes decidem ──────────────────────────────────────────────────────────────
  sh.pacotes = [P('PKG1', true), P('PKG2', false)];
  let r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.multiVolume === true && r.jaArranjado === false && r.pronto === false && r.volumes === 2 && r.organizados === 1,
    '⚠️ 2 volumes, só o 1º organizado: NÃO conclui nem organiza sozinho — multiVolume (' + JSON.stringify(r) + ')');
  sh.pacotes = [P('PKG1', false), P('PKG2', true)];
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.multiVolume === true && r.organizados === 1, '  a ordem dos pacotes não muda nada (o organizado em 2º)');
  sh.pacotes = [P('PKG1', false), P('PKG2', false)];
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.multiVolume === true && r.pronto === false && r.organizados === 0, '  2 volumes prontos, nenhum organizado: não manda o ship_order só com o order_sn');
  sh.pacotes = [P('PKG1', true), P('PKG2', true)];
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.jaArranjado === true && !r.multiVolume && r.volumes === 2, '  os 2 organizados: aí sim está organizado');
  sh.pacotes = [P('PKG1', false)];
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.pronto === true && !r.multiVolume, '  1 volume só: como sempre (pronto)');
  sh.pacotes = [P('PKG1', true), P('PKG2', false)]; sh.status = 'IN_CANCEL';
  r = await shopee.checarProntidaoEnvio(loja, 'SN1');
  ok(r.impedido === true && !r.multiVolume, '  em cancelamento segue impedido, mesmo com 2 volumes');
  sh.status = 'READY_TO_SHIP';

  // ── etiqueta: com 2 volumes não sai a do 1º como se fosse a do pedido ──────────────────────────────────
  sh.pacotes = [P('PKG1', true), P('PKG2', true)]; sh.chamadas = [];
  let e = null; try { await shopee.etiquetaPedido(loja, 'SN1', null, true); } catch (x) { e = x; }
  ok(e && e.volumes === 2 && /2 volumes/.test(e.message) && !sh.chamadas.some((c) => /download_shipping_document/.test(c)),
    '⚠️ 2 volumes: nenhuma etiqueta parcial sai — o erro diz que são 2 volumes (' + (e && e.message) + ')');
  sh.pacotes = [P('PKG1', true)];
  const et = await shopee.etiquetaPedido(loja, 'SN1', null, true);
  ok(et && et.formato === 'zpl' && et.pkg === 'PKG1', '  1 volume: a etiqueta sai como sempre');

  // ── Full: qualquer pacote marcado ──────────────────────────────────────────────────────────────────────
  sh.pacotes = [P('PKG1', true), P('PKG2', true, { fulfillment_flag: 'fulfilled_by_shopee' })];
  const ff = await shopee.ehPedidoFull(loja, 'SN1');
  ok(ff.full === true, '  Full marcado só no 2º pacote também é Full (' + ff.motivo + ')');

  // ── o motor: multi-volume não é sucesso nem chama o ship_order ──────────────────────────────────────────
  const MOD = (n) => path.join(__dirname, '..', 'modules', n);
  const falso = (arq, exports) => { const f = require.resolve(arq); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };
  const envios = [];
  const pront = { v: null };
  falso(MOD('shopee-api.js'), {
    ehPedidoFull: async () => ({ full: false }), uploadInvoice: async () => ({}),
    checarProntidaoEnvio: async () => pront.v, shipOrder: async (l, sn) => { envios.push(sn); return {}; },
  });
  falso(MOD('bling-api.js'), { buscarPedidoPorNumeroLoja: async () => ({ id: 77 }), buscarNfPorPedido: async () => 88, baixarXmlAutorizado: async () => ({ xmlConteudo: '<x/>', chave: 'CH', numero: '1' }) });
  const logs = [];
  falso(MOD('supabase-log.js'), { jaSincronizado: async () => false, logSync: async (x) => { logs.push(x); } });
  delete require.cache[require.resolve(MOD('sync-engine.js'))];
  const engine = require(MOD('sync-engine.js'));
  pront.v = { pronto: false, jaArranjado: false, multiVolume: true, volumes: 2, organizados: 1, status: 'multi_volume' };
  const res = await engine.processarPedido({ key: 'amb' }, 'SN1');
  ok(res.status === 'multi_volume_conferir' && /1 de 2 volumes organizados/.test(res.detalhe || '') && envios.length === 0 && !logs.some((l) => l.etapa === 'ship_order'),
    '⚠️ o motor: 2 volumes com 1 organizado fica "multi_volume_conferir" (não sucesso, sem ship_order) — ' + JSON.stringify({ s: res.status, d: res.detalhe }));
  pront.v = { pronto: true, jaArranjado: false, status: 'LOGISTICS_READY' };
  const res1 = await engine.processarPedido({ key: 'amb' }, 'SN2');
  ok(res1.status === 'sucesso' && envios.join() === 'SN2', '  1 volume pronto: organiza como sempre');

  console.log(falhas ? '=== ' + falhas + ' FALHA(S)' : '=== todos passaram');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA ' + (e && e.stack || e)); process.exit(1); });
