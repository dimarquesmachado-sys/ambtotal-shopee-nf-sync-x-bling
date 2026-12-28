'use strict';
/* 28/12/2026 (Codex #61) — o pedido que o motor acompanha e saiu das listas: só a Shopee dizendo que andou o tira de lá. O shopee-api de produção,
   com a Shopee falsa. Roda com: node test/situacao-dos-pedidos.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'situacao-')); process.env.DATA_DIR = dir;
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { AMB_SYNC_SHOPEE_PARTNER_ID: '123', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk' });
fs.mkdirSync(path.join(dir, 'amb')); fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 1e8 }));
const idas = []; let responde;
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async (url) => { const u = new URL(url), sns = u.searchParams.get('order_sn_list').split(','); idas.push([sns.length, u.searchParams.get('response_optional_fields')]); return { ok: true, status: 200, json: async () => responde(sns, idas.length) }; } };
const S = require('../modules/shopee-api'), loja = require('../modules/lojas').getConfigLoja('amb');
console.warn = () => {};
(async () => {
  const st = { A: 'READY_TO_SHIP', B: 'INVOICE_PENDING', C: 'RETRY_SHIP', D: 'SHIPPED', E: 'COMPLETED', F: 'CANCELLED', G: 'IN_CANCEL', H: 'PROCESSED', I: 'TO_CONFIRM_RECEIVE', J: 'TO_RETURN', K: 'UM_ESTADO_NOVO', L: '' };
  responde = (sns) => ({ error: '', response: { order_list: sns.filter((s) => s !== 'Z').map((order_sn) => ({ order_sn, order_status: st[order_sn] })) } });
  assert.deepStrictEqual(Object.fromEntries(await S.situacaoDosPedidos(loja, [...Object.keys(st), 'Z'])), { A: 'aberto', B: 'aberto', C: 'aberto', D: 'fechado', E: 'fechado', F: 'fechado', G: 'fechado', H: 'fechado', I: 'fechado', J: 'fechado', K: 'aberto', L: 'nao_sei', Z: 'nao_sei' }, 'estado que não conheço não é "resolvido"; o que não veio é "não sei"');
  idas.length = 0; responde = (sns, n) => (n === 2 ? { error: 'error_server' } : { error: '', response: { order_list: sns.map((order_sn) => ({ order_sn, order_status: 'SHIPPED' })) } });
  const m = await S.situacaoDosPedidos(loja, Array.from({ length: 120 }, (_, i) => 'P' + i));
  assert.deepStrictEqual([idas, [...m.values()].filter((x) => x === 'fechado').length, m.get('P60')], [[[50, 'order_status'], [50, 'order_status'], [20, 'order_status']], 70, 'nao_sei'], 'de 50 em 50, e o pedaço que falhou não derruba os outros');
  console.log('=== TODOS OS CASOS PASSARAM (a situação dos pedidos acompanhados)');
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
