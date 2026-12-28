'use strict';
/* Roda com: node test/rota-devolucoes-nao-duplica.test.js

   Guarda o bug medido em 28/08/2026 na GOOD. Em 06/08 um "Update server.js" acrescentou uma SEGUNDA rota /:loja/interno/devolucoes ACIMA da que ja
   existia. No Express a primeira declarada vence: ela passou a atender tudo, devolvendo a resposta CRUA da Shopee, sem o campo `devolucoes`. O
   painel de Devolucoes le `d.devolucoes || []`: lista vazia SEM ERRO, e nenhuma etiqueta Shopee casava, nas TRES empresas.

   28/12/2026 (auditoria do Codex, ficha A282 "O teste da rota de devolucoes pode passar com a rota real quebrada"): este teste montava um Express
   proprio, com as duas rotas escritas aqui dentro — o server.js podia estar quebrado. Agora e o server.js DE VERDADE no ar, com a Shopee falsa. */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), { spawn } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rota-dev-')), arq = path.join(dir, 'shopee.json');
const LOJAS = { amb: '91', girassol: '92', good: '93' }, AGORA = Math.floor(Date.now() / 1000);
for (const [l, shop_id] of Object.entries(LOJAS)) { fs.mkdirSync(path.join(dir, l)); fs.writeFileSync(path.join(dir, l, 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id, expires_at: Date.now() + 86400000 })); }
const ok200 = (response) => ({ error: '', response });
const dev = (return_sn, order_sn, dias) => ({ return_sn, order_sn, status: 'PROCESSING', reason: 'x', create_time: AGORA - dias * 86400, update_time: AGORA - dias * 86400, item: [{ name: 'Lixa', item_sku: 'SKU-' + return_sn, amount: 1 }] });
const RETORNO = '/api/v2/returns/get_return_list', PEDIDO = '/api/v2/order/get_order_detail', CANCELADOS = '/api/v2/order/get_order_list', RASTREIO = '/api/v2/logistics/get_tracking_number';
const pedidoDe = (corpo) => ok200({ order_list: [Object.assign({ create_time: AGORA - 9 * 86400, update_time: AGORA - 5 * 86400, item_list: [{ item_name: 'Lixa', item_sku: 'S1', model_quantity_purchased: 2 }] }, corpo)] });
fs.writeFileSync(arq, JSON.stringify({
  [RETORNO]: ok200({ more: false, return: [dev('R1', 'V1', 3), dev('R2', 'V2', 5)] }),
  [PEDIDO]: [{ se: { order_sn_list: 'VENVIADO' }, corpo: pedidoDe({ order_sn: 'VENVIADO', order_status: 'SHIPPED' }) }, { corpo: pedidoDe({ order_sn: 'VCANC', order_status: 'CANCELLED', package_list: [{ logistics_status: 'LOGISTICS_DELIVERY_FAILED' }] }) }],
  [CANCELADOS]: ok200({ more: false, order_list: [{ order_sn: 'VCANC' }] }),
  [RASTREIO]: ok200({ tracking_number: 'BR260514290476K' }),
}));
fs.writeFileSync(arq + '.log', '');
const chamadas = () => fs.readFileSync(arq + '.log', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });

(async () => {
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', SHOPEE_FALSA: arq };
  for (const p of ['AMB', 'GIRASSOL', 'GOOD']) Object.assign(env, { [p + '_SYNC_SHOPEE_PARTNER_ID']: '1001', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-de-teste' });
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '', caiu = null; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (c) => { caiu = c; });
  const pedir = (cam, chave = 'chave-do-teste-2') => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: chave ? { 'x-internal-key': chave } : {}, agent: false }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { try { ok({ st: r.statusCode, j: JSON.parse(b) }); } catch (e) { nok(new Error(cam + ': ' + b.slice(0, 200))); } }); }).on('error', nok); });
  try {
    for (let i = 0; ; i++) { try { await pedir('/health'); break; } catch (e) { if (caiu !== null || i > 150) throw new Error('nao subiu:\n' + log); await new Promise((r) => setTimeout(r, 100)); } }
    for (const loja of Object.keys(LOJAS)) {
      const base = '/' + loja + '/interno/devolucoes';
      /* o caso que quebrou o galpao: o painel le (d.devolucoes || []) */
      let r = await pedir(base + '?dias=20');
      assert.deepStrictEqual([r.st, r.j.ok, (r.j.devolucoes || []).map((d) => d.return_sn).sort(), r.j.resposta], [200, true, ['R1', 'R2'], undefined], loja + ': a chamada normal traz `devolucoes`, e nao a resposta crua: ' + JSON.stringify(r.j).slice(0, 300));
      assert.strictEqual((await pedir(base)).j.devolucoes.length, 2, loja + ': e sem nenhum parametro');
      /* o modo cru, pra quem usa */
      r = await pedir(base + '?cru=1&dias=5');
      assert.deepStrictEqual([r.st, r.j.loja, r.j.resposta.response.return.length, r.j.devolucoes], [200, loja, 2, undefined], loja + ': ?cru=1 entrega a resposta da Shopee');
      /* os outros modos, que tambem eram engolidos */
      r = await pedir(base + '?pedido=VCANC'); assert.deepStrictEqual([r.st, r.j.encontrado, r.j.tipo, r.j.devolucao.order_sn, r.j.devolucao.itens[0].qtd], [200, true, 'pedido_cancelado', 'VCANC', 2], loja + ': ?pedido=');
      r = await pedir(base + '?pedido=VENVIADO'); assert.deepStrictEqual([r.j.encontrado, /status=SHIPPED/.test(r.j.motivo)], [false, true], loja + ': ?pedido= de um pedido que nao voltou');
      r = await pedir(base + '?tracking=BR260514290476K'); assert.deepStrictEqual([r.st, r.j.encontrado, (r.j.devolucao || {}).order_sn], [200, true, 'VCANC'], loja + ': ?tracking= — ' + JSON.stringify(r.j).slice(0, 300));
      r = await pedir(base + '?procurar=V2&dias=14'); assert.deepStrictEqual([r.st, r.j.alvo, r.j.encontrado, r.j.achados[0].return_sn], [200, 'V2', true, 'R2'], loja + ': ?procurar=');
      r = await pedir(base + '?detalhe=R1'); assert.ok('detalhe_bruto' in r.j, loja + ': ?detalhe=');
      /* sem a chave, nenhuma das duas responde */
      for (const q of ['', '?cru=1']) assert.deepStrictEqual([(await pedir(base + q, null)).st, (await pedir(base + q, 'outra-chave-qualquer')).st], [401, 401], loja + ': sem chave' + q);
    }
    assert.ok(chamadas().length > 0, 'a Shopee falsa foi usada');
    console.log('=== TODOS OS CASOS PASSARAM (a rota de devolucoes de verdade, nas tres lojas)');
  } finally { srv.kill('SIGKILL'); }
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
