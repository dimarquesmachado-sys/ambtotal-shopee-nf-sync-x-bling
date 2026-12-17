'use strict';
// O REPASSE DE OUTRA VENDA (17/12/2026, auditoria do Codex A264): pedi o repasse de A e a resposta dizia ser de B — o valor
// ia pra A (a rota de margem só devolvia os números, sem a prova). Roda o escrowPedido e o conferirEscrow DE PRODUÇÃO
// (modules/shopee-api) com a Shopee falsa (node-fetch trocado), sem rede.
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repasse-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));
const sh = { resposta: null };
const fetchFalso = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(sh.resposta) });
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: fetchFalso };
const shopee = require('../modules/shopee-api');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
const OI = { commission_fee: 7, escrow_amount: 50 };
const erroDe = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

(async () => {
  sh.resposta = { error: '', response: { order_sn: 'B', order_income: OI } };
  let e = await erroDe(() => shopee.escrowPedido(loja, 'A'));
  ok(e && /OUTRA venda \(B\)/.test(e.message), '⚠️ pedi A, veio o repasse de B: NÃO vira o repasse de A (' + (e && e.message) + ')');
  sh.resposta = { error: '', response: { order_income: OI } };
  e = await erroDe(() => shopee.escrowPedido(loja, 'A'));
  ok(e && /sem o número do pedido/.test(e.message), '  resposta sem o número do pedido: não confirmo de quem é');
  sh.resposta = { error: '', response: { order_sn: 'A' } };
  e = await erroDe(() => shopee.escrowPedido(loja, 'A'));
  ok(e && /sem order_income/.test(e.message), '  sem order_income: não é repasse');
  sh.resposta = { error: '', response: { order_sn: 'A', order_income: OI } };
  const r = await shopee.escrowPedido(loja, 'A');
  ok(r && r.order_income && r.order_income.commission_fee === 7, '  o repasse de A, com o número de A: vale como sempre');
  sh.resposta = { error: '', response: { order_sn: ' A ', order_income: OI } };
  ok(!!(await shopee.escrowPedido(loja, 'A')), '  espaço nas pontas do número não é outra venda');
  ok(shopee.conferirEscrow('A', null).ok === false && shopee.conferirEscrow('A', { order_sn: 'A', order_income: {} }).ok === true, '  conferirEscrow: sem resposta recusa; a do pedido certo passa');
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  ok(/const conf = shopee\.conferirEscrow\(orderSn, r\.data && r\.data\.response\);/.test(srv), '  o contrato individual (/interno/escrow/:orderSn) confere a mesma identidade');
  console.log(falhas ? '=== ' + falhas + ' FALHA(S)' : '=== todos passaram');
  process.exit(falhas ? 1 : 0);
})().catch((x) => { console.log('FALHA ' + (x && x.stack || x)); process.exit(1); });
