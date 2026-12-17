'use strict';
// VARREDURA DE CANCELADOS QUE NÃO COBRE A JANELA (17/12/2026, auditoria do Codex A266): 503 com JSON vazio dava "zero
// cancelados" sem alerta; "tem mais" sem cursor dava um registro só sem alerta. Roda o listarPedidosPorStatus DE PRODUÇÃO
// (modules/shopee-api) com a Shopee falsa (node-fetch trocado), sem rede.
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cancel-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));
/* `sh.respostas` = [status, corpo] por chamada, em ordem (acabou: lista vazia sem mais) */
const sh = { respostas: [], urls: [] };
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: async (url) => {
  sh.urls.push(String(url));
  const [st, corpo] = sh.respostas.shift() || [200, { error: '', response: { order_list: [], more: false } }];
  return { ok: st < 300, status: st, json: async () => corpo };
} };
const shopee = require('../modules/shopee-api');
const loja = require('../modules/lojas').getConfigLoja('amb');
const L = (sns, more, cursor) => [200, { error: '', response: { order_list: sns.map((order_sn) => ({ order_sn })), more, next_cursor: cursor } }];
const zera = (r) => { sh.respostas = r; sh.urls = []; };

(async () => {
  zera([[503, {}]]);
  let l = await shopee.listarPedidosPorStatus(loja, 'CANCELLED', 10, { tolerante: true });
  ok(l.length === 0 && l.truncado && l.truncado.length === 1 && /falhou.*HTTP 503/.test(l.truncado[0].motivo), '⚠️ 503 com JSON vazio: não é "zero cancelados" — o trecho fica incompleto (' + JSON.stringify(l.truncado) + ')');
  zera([L(['A'], true, '')]);
  l = await shopee.listarPedidosPorStatus(loja, 'CANCELLED', 10, { tolerante: true });
  ok(l.length === 1 && l.truncado && l.truncado[0].motivo === 'tem mais sem cursor', '⚠️ "tem mais" sem cursor: o que veio vale (A) e o trecho fica incompleto');
  zera([L(['A'], true, 'C1'), L(['B'], true, 'C1')]);
  l = await shopee.listarPedidosPorStatus(loja, 'CANCELLED', 10, { tolerante: true });
  ok(l.length === 2 && l.truncado && l.truncado[0].motivo === 'cursor repetido', '  o mesmo cursor de novo: incompleto, sem rodar em círculo');
  zera([[200, { error: '', response: { more: false } }]]);
  l = await shopee.listarPedidosPorStatus(loja, 'CANCELLED', 10, { tolerante: true });
  ok(l.truncado && /sem a lista/.test(l.truncado[0].motivo), '  resposta sem a lista: incompleto');
  zera([L(['A'], false, '')]);
  l = await shopee.listarPedidosPorStatus(loja, 'CANCELLED', 30, { tolerante: true });
  ok(l.length === 1 && !l.truncado && sh.urls.length === 2, '  lista completa (2 fatias de 15 dias): sem marca, como sempre (' + sh.urls.length + ' fatias)');
  zera([[503, {}]]);
  let e = null; try { await shopee.listarPedidosPorStatus(loja, 'INVOICE_PENDING', 7); } catch (x) { e = x; }
  ok(e && /HTTP 503/.test(e.message), '  sem "tolerante" (o cron de NF/envio): o erro sobe, não vira lista vazia');
  zera([L(['Z'], false, '')]);
  l = await shopee.listarPedidosPorStatus(loja, 'CANCELLED', 400, { tolerante: true, ini: 1765000000, fim: 1765500000 });
  ok(sh.urls.length === 1 && /time_from=1765000000/.test(sh.urls[0]) && /time_to=1765500000/.test(sh.urls[0]) && l.length === 1, '  ini/fim: refaz só o trecho pedido (1 fatia, não 400 dias)');
  console.log(falhas ? '=== ' + falhas + ' FALHA(S)' : '=== todos passaram');
  process.exit(falhas ? 1 : 0);
})().catch((x) => { console.log('FALHA ' + (x && x.stack || x)); process.exit(1); });
