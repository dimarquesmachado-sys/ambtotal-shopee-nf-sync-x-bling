'use strict';
// A ETIQUETA QUE A SHOPEE NUNCA GEROU (10/12/2026, AMB, pedido 7796 — 261209EW6VAGM4): o envio estava organizado, mas o
// documento nunca tinha sido gerado; o download respondia "logistics.shipping_document_should_print_first — The package
// should print first" e o modo RAPIDO (o do ciclo do checkout) so baixava — nenhum ciclo resolvia. Roda o etiquetaPedido
// DE PRODUCAO (modules/shopee-api) com a Shopee falsa (node-fetch trocado), sem rede.
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etq-gera-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
process.env.SHOPEE_ESPERA_DOC_MS = '1';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));

/* a Shopee falsa: `doc` diz se o documento do pacote existe; create o gera; result responde READY depois de `prontoEm` voltas */
const sh = { doc: false, criados: [], downloads: 0, prontoEm: 1, voltas: 0, chamadas: [] };
const ZPL = '^XA' + 'x'.repeat(400) + '^XZ';
const resp = (status, corpo) => ({ ok: status < 300, status, text: async () => corpo, buffer: async () => Buffer.from(corpo), json: async () => JSON.parse(corpo) });
const fetchFalso = async (url, op) => {
  const p = new URL(url).pathname, body = op && op.body ? JSON.parse(op.body) : null;
  sh.chamadas.push(p);
  if (p === '/api/v2/logistics/get_shipping_document_parameter') return resp(200, JSON.stringify({ error: '', response: { result_list: [{ order_sn: 'SN1', suggest_shipping_document_type: 'THERMAL_AIR_WAYBILL', selectable_shipping_document_type: ['NORMAL_AIR_WAYBILL', 'THERMAL_AIR_WAYBILL'] }] } }));
  if (p === '/api/v2/order/get_order_detail') return resp(200, JSON.stringify({ error: '', response: { order_list: [{ package_list: [{ package_number: 'PKG1' }] }] } }));
  if (p === '/api/v2/logistics/download_shipping_document') {
    sh.downloads++;
    if (sh.doc) return resp(200, ZPL);
    return resp(200, JSON.stringify({ error: sh.erroDownload || 'logistics.shipping_document_should_print_first', message: 'The package should print first. Detail: these orders: SN1 should print', request_id: 'r' }));
  }
  if (p === '/api/v2/logistics/create_shipping_document') { sh.criados.push(body.order_list[0].shipping_document_type + (body.order_list[0].package_number ? '+pkg' : '')); sh.voltas = 0; return resp(200, JSON.stringify({ error: '', response: { result_list: [{ order_sn: 'SN1' }] } })); }
  if (p === '/api/v2/logistics/get_shipping_document_result') {
    sh.voltas++;
    const pronto = sh.criados.length > 0 && sh.voltas >= sh.prontoEm;
    if (pronto) sh.doc = true;
    return resp(200, JSON.stringify({ error: '', response: { result_list: [{ order_sn: 'SN1', status: pronto ? 'READY' : 'PROCESSING' }] } }));
  }
  return resp(404, JSON.stringify({ error: 'rota falsa', message: p }));
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: fetchFalso };
const shopee = require('../modules/shopee-api');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
const zera = (o) => { Object.assign(sh, { doc: false, criados: [], downloads: 0, prontoEm: 1, voltas: 0, chamadas: [], erroDownload: null }, o || {}); };

(async () => {
  /* 1) RAPIDO, documento nunca gerado: gera UMA vez (o tipo sugerido, com o pacote) e baixa */
  zera();
  let r = await shopee.etiquetaPedido(loja, 'SN1', null, true);
  ok(r && r.formato === 'zpl' && r.origem === 'gerada_agora' && r.tipo === 'THERMAL_AIR_WAYBILL' && r.pkg === 'PKG1', 'rapido + "should print first": gera e baixa a etiqueta (' + (r && r.origem) + ')');
  ok(sh.criados.length === 1 && sh.criados[0] === 'THERMAL_AIR_WAYBILL+pkg', '  gera uma vez so, o tipo sugerido com o pacote: ' + JSON.stringify(sh.criados));
  /* 2) RAPIDO, documento ja existe: so baixa (nada de gerar) */
  zera({ doc: true });
  r = await shopee.etiquetaPedido(loja, 'SN1', null, true);
  ok(r && r.origem === 'ja_existia' && sh.criados.length === 0, 'rapido com o documento pronto: so baixa');
  /* 3) RAPIDO, outro erro no download (nao e o "should print first"): nao gera — segue como antes (so baixa) */
  zera({ erroDownload: 'logistics.package_not_ready' });
  let erro = null;
  try { await shopee.etiquetaPedido(loja, 'SN1', null, true); } catch (e) { erro = e; }
  ok(erro && /nao consegui a etiqueta/.test(erro.message) && sh.criados.length === 0, 'rapido com outro erro: nao gera nada (' + JSON.stringify(sh.criados) + ')');
  /* 4) RAPIDO, gerou mas nao ficou pronto na espera curta: nao gera de novo pros outros tipos nesta chamada; o proximo ciclo baixa */
  zera({ prontoEm: 99 });
  erro = null;
  try { await shopee.etiquetaPedido(loja, 'SN1', null, true); } catch (e) { erro = e; }
  ok(erro && sh.criados.length === 1 && sh.voltas === 4, 'rapido: gera no maximo uma vez e espera pouco (4 voltas): ' + JSON.stringify({ criados: sh.criados, voltas: sh.voltas }));
  const passos = (erro && erro.passos) || [];
  ok(passos.some((x) => x.passo === 'create') && passos.some((x) => x.passo === 'result' && x.pronto === false), '  os passos dizem que gerou e nao ficou pronto');
  /* 5) o modo COMPLETO (o diagnostico) continua gerando como sempre */
  zera();
  r = await shopee.etiquetaPedido(loja, 'SN1', null, false);
  ok(r && r.origem === 'gerada_agora' && sh.criados.length === 1, 'completo: gera e baixa, como antes');

  console.log('');
  console.log(falhas === 0 ? '=== TODOS OS CASOS PASSARAM' : '=== ' + falhas + ' FALHA(S)');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA (excecao):', e && e.stack); process.exit(1); });
