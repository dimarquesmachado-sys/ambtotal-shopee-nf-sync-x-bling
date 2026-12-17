'use strict';
// ESCRITA COM RESPOSTA PERDIDA NÃO É REPETIDA (17/12/2026, auditoria do Codex A280). O mesmo retry das leituras cobria as
// escritas: organizar o envio aceito pela Shopee + conexão caindo antes da resposta = o mesmo comando mais 3 vezes.
// Roda o shopeeApiCall e o shipOrder DE PRODUÇÃO (modules/shopee-api) com a Shopee falsa (node-fetch trocado), sem rede.
const fs = require('fs'); const os = require('os'); const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const _st = global.setTimeout; global.setTimeout = (fn, ms, ...a) => _st(fn, Math.min(Number(ms) || 0, 5), ...a);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'escrita-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
process.env.DATA_DIR = dir;
process.env.AMB_SYNC_SHOPEE_PARTNER_ID = '123';
process.env.AMB_SYNC_SHOPEE_PARTNER_KEY = 'chave-de-teste';
fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));

/* a Shopee falsa: `sh.falha[path]` = lista de falhas, uma por chamada ('cai' = conexão cai depois de enviar; 'dns' =
   o DNS não resolveu (nem conectou); 429/503 = HTTP); acabou a lista, responde ok */
const sh = { falha: {}, chamadas: [] };
const resp = (status, corpo) => ({ ok: status < 300, status, text: async () => corpo, json: async () => JSON.parse(corpo) });
const fetchFalso = async (url) => {
  const p = new URL(url).pathname;
  sh.chamadas.push(p);
  const f = (sh.falha[p] || []).shift();
  if (f === 'cai') throw new Error('Premature close');
  if (f === 'dns') throw new Error('getaddrinfo EAI_AGAIN partner.shopeemobile.com');
  if (f === 429) return resp(429, '{}');
  if (f === 503) return resp(503, '{}');
  if (p === '/api/v2/logistics/get_shipping_parameter') return resp(200, JSON.stringify({ error: '', response: { info_needed: {} } }));
  return resp(200, JSON.stringify({ error: '', response: { ok: 1 } }));
};
require.cache[require.resolve('node-fetch')] = { id: 'node-fetch', filename: require.resolve('node-fetch'), loaded: true, exports: fetchFalso };
const shopee = require('../modules/shopee-api');
const { getConfigLoja } = require('../modules/lojas');
const loja = getConfigLoja('amb');
const SHIP = '/api/v2/logistics/ship_order', NOTA = '/api/v2/order/set_note', DOC = '/api/v2/logistics/create_shipping_document',
  FBS = '/api/v2/order/generate_fbs_invoices', LER = '/api/v2/logistics/get_shipping_document_result';
const conta = (p) => sh.chamadas.filter((c) => c === p).length;
const zera = (falha) => { sh.falha = falha; sh.chamadas = []; };

(async () => {
  // ── ESCRITA com a conexão caindo depois de enviar: uma vez só, e o erro diz "incerto" ─────────────────
  for (const [p, nome] of [[SHIP, 'ship_order'], [NOTA, 'set_note'], [DOC, 'create_shipping_document'], [FBS, 'generate_fbs_invoices']]) {
    zera({ [p]: ['cai', 'cai', 'cai'] });
    let e = null; try { await shopee.shopeeApiCall(loja, p, 'POST', { order_sn: 'SN1' }); } catch (x) { e = x; }
    ok(e && e.incerto === true && conta(p) === 1, '⚠️ ' + nome + ' com a resposta perdida: NÃO repete (' + conta(p) + ' chamada) e sobe "incerto"');
  }
  zera({ [SHIP]: [503] });
  let e = null; try { await shopee.shopeeApiCall(loja, SHIP, 'POST', { order_sn: 'SN1' }); } catch (x) { e = x; }
  ok(e && e.incerto === true && conta(SHIP) === 1, '  503 na escrita também é incerto: não repete');

  // ── ESCRITA que com certeza não foi processada: tenta de novo ───────────────────────────────────────
  zera({ [SHIP]: [429, 429] });
  let r = await shopee.shopeeApiCall(loja, SHIP, 'POST', { order_sn: 'SN1' });
  ok(r.ok && conta(SHIP) === 3, '  429 (a Shopee recusou pelo limite): tenta de novo e passa (' + conta(SHIP) + ' chamadas)');
  zera({ [SHIP]: ['dns'] });
  r = await shopee.shopeeApiCall(loja, SHIP, 'POST', { order_sn: 'SN1' });
  ok(r.ok && conta(SHIP) === 2, '  DNS que não resolveu (nem conectou): tenta de novo (' + conta(SHIP) + ' chamadas)');

  // ── LEITURA: as tentativas de sempre ─────────────────────────────────────────────────────────────────
  zera({ [LER]: ['cai', 'cai'] });
  r = await shopee.shopeeApiCall(loja, LER, 'POST', { order_list: [] });
  ok(r.ok && conta(LER) === 3, '⚠️ leitura com a conexão caindo: continua tentando de novo (' + conta(LER) + ' chamadas)');

  // ── o shipOrder (o organizar de verdade): uma escrita só ────────────────────────────────────────────
  zera({ [SHIP]: ['cai', 'cai', 'cai'] });
  e = null; try { await shopee.shipOrder(loja, 'SN1'); } catch (x) { e = x; }
  ok(e && e.incerto === true && conta(SHIP) === 1 && conta('/api/v2/logistics/get_shipping_parameter') === 1, '⚠️ shipOrder com a resposta perdida: 1 ship_order só (' + conta(SHIP) + ')');

  console.log(falhas ? '=== ' + falhas + ' FALHA(S)' : '=== todos passaram');
  process.exit(falhas ? 1 : 0);
})().catch((x) => { console.log('FALHA ' + (x && x.stack || x)); process.exit(1); });
