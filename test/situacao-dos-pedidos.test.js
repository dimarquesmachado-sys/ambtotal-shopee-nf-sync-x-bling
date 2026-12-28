'use strict';
/* 28/12/2026 (Codex #61) — o pedido que o motor acompanha e saiu das listas: só a Shopee dizendo que andou o tira de lá. O shopee-api de produção,
   com a Shopee falsa. Roda com: node test/situacao-dos-pedidos.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'situacao-')); process.env.DATA_DIR = dir;
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { AMB_SYNC_SHOPEE_PARTNER_ID: '123', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk' });
fs.mkdirSync(path.join(dir, 'amb')); fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 1e8 }));
const idas = []; let responde;
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async (url) => { const u = new URL(url), sns = u.searchParams.get('order_sn_list').split(','); idas.push([sns.length, u.searchParams.get('response_optional_fields')]); const j = responde(sns); return { ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) }; } };
const S = require('../modules/shopee-api'), loja = require('../modules/lojas').getConfigLoja('amb');
console.warn = () => {}; const calado = console.log; console.log = () => {};
(async () => {
  const v = (...st) => st.map((x) => (x === true ? { is_shipment_arranged: true } : x === null ? {} : { logistics_status: x })), UM = v('LOGISTICS_READY');
  const ped = { A: ['READY_TO_SHIP', UM], B: ['INVOICE_PENDING', UM], C: ['RETRY_SHIP', UM], D: ['SHIPPED', UM], E: ['COMPLETED'], F: ['CANCELLED'], G: ['IN_CANCEL', UM], H: ['PROCESSED', UM], I: ['TO_CONFIRM_RECEIVE', UM], J: ['TO_RETURN'], K: ['UM_ESTADO_NOVO', UM], L: ['', UM],
    /* (Codex #61) mais de um volume: "processado" com um por organizar não é resolvido */
    M: ['PROCESSED', v(true, 'LOGISTICS_READY')], N: ['PROCESSED', v(true, 'LOGISTICS_REQUEST_CREATED')], O: ['SHIPPED', v('LOGISTICS_PICKUP_DONE', 'LOGISTICS_DELIVERY_DONE')], P: ['SHIPPED', v('LOGISTICS_PICKUP_DONE', null)], Q: ['COMPLETED', v(null, null)], R: ['PROCESSED'], S: ['PROCESSED', []] };
  responde = (sns) => ({ error: '', response: { order_list: sns.filter((s) => s !== 'Z').map((order_sn) => ({ order_sn, order_status: ped[order_sn][0], package_list: ped[order_sn][1] })).concat({ order_sn: 'DE_OUTRO', order_status: 'SHIPPED' }) } });
  assert.deepStrictEqual(Object.fromEntries(await S.situacaoDosPedidos(loja, [...Object.keys(ped), 'Z'])), { A: 'aberto', B: 'aberto', C: 'aberto', D: 'fechado', E: 'fechado', F: 'fechado', G: 'aberto', H: 'fechado', I: 'fechado', J: 'fechado', K: 'aberto', L: 'nao_sei', M: 'aberto', N: 'fechado', O: 'fechado', P: 'aberto', Q: 'fechado', R: 'nao_sei', S: 'nao_sei', Z: 'nao_sei' }, 'estado que não conheço não é "resolvido"; o que não veio é "não sei"');
  idas.length = 0;
  responde = (sns) => ({ error: '', response: { order_list: sns.map((order_sn) => ({ order_sn, order_status: 'COMPLETED' })) } });
  const m = await S.situacaoDosPedidos(loja, Array.from({ length: 120 }, (_, i) => 'P' + i));
  assert.deepStrictEqual([idas, m.size, m.get('P49')], [[[50, 'order_status,package_list']], 50, 'fechado'], 'uma consulta por vez: os outros ficam pro próximo ciclo');
  responde = () => ({ error: 'error_server' }); assert.deepStrictEqual([...(await S.situacaoDosPedidos(loja, ['A']))], [['A', 'nao_sei']], 'a Shopee fora do ar não derruba o ciclo');
  /* a mesma regra no pedido que está nas listas: o volume já coletado conta como organizado */
  responde = () => ({ error: '', response: { order_list: [{ order_sn: 'O', order_status: 'READY_TO_SHIP', package_list: ped.O[1] }] } });
  assert.strictEqual((await S.checarProntidaoEnvio(loja, 'O')).jaArranjado, true);
  calado('=== TODOS OS CASOS PASSARAM (a situação dos pedidos acompanhados)');
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
