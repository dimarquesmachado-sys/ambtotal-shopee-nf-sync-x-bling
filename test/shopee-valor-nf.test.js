'use strict';
/* 29/12/2026 — o valor da NF-e × o valor que a Shopee espera (modules/shopee-valor-nf.js), que ela confere a partir de 06/01/2027. O server.js no ar, com a Shopee falsa.
   Roda com: node test/shopee-valor-nf.test.js   (com --servir, deixa a tela no ar pra olhar) */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http');
const { spawn } = require('child_process');
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const { conferir } = require('../modules/shopee-valor-nf');

const T = Math.floor(Date.now() / 1000) - 86400;
const ped = (order_sn, nota, esperado, extra, iv) => Object.assign({ order_sn, create_time: T, order_status: 'READY_TO_SHIP', shipping_carrier: 'Shopee Xpress', invoice_data: nota === null ? {} : { number: '77', access_key: '1'.repeat(44), total_value: nota }, invoice_values: esperado === null ? undefined : Object.assign({ invoice_expected_value: esperado }, iv) }, extra);
const s = (p) => { const r = conferir(p); return r && [r.situacao, r.diferenca, r.bate_com]; };
/* a conta */
assert.deepStrictEqual(s(ped('A', 100, 100)), ['igual', 0, null]);
assert.deepStrictEqual(s(ped('A', 100.01, 100)), ['igual', 1, null], 'um centavo é arredondamento');
assert.deepStrictEqual(s(ped('A', 100.02, 100)), ['diferente', 2, null]);
assert.deepStrictEqual(s(ped('A', '100.00', '90.00', {}, { item_breakdown: [{ item_id: 1000, voucher_from_seller: 6 }, { model_id: 1000, voucher_from_seller: 4 }] })), ['diferente', 1000, 'cupom da loja'], 'soma os itens; número de anúncio não é dinheiro');
assert.deepStrictEqual(s(ped('A', 88, 100, {}, { buyer_paid_shipping_fee: 12 })), ['diferente', -1200, 'frete pago pelo comprador']);
assert.deepStrictEqual(s(ped('A', 115, 100, {}, { shopee_discount: 10, voucher_from_shopee: 5 })), ['diferente', 1500, 'desconto da Shopee + cupom da Shopee']);
assert.deepStrictEqual(s(ped('A', 110, 100, {}, { shopee_discount: 10, voucher_from_seller: 10 })), ['diferente', 1000, null], 'duas parcelas iguais: não dá pra dizer qual');
assert.deepStrictEqual(s(ped('A', 110, 100, {}, { voucher_from_seller: 10, shopee_discount: 6, voucher_from_shopee: 4 })), ['diferente', 1000, null], 'uma parcela e a soma de duas explicam igual (Codex #68): não diz');
assert.deepStrictEqual(s(ped('A', 110, 100, {}, { voucher_from_seller: 10, buyer_paid_shipping_fee: 10 })), ['diferente', 1000, 'cupom da loja'], 'frete que faltou deixa a nota a menos, nunca a mais');
assert.deepStrictEqual(s(ped('A', 90, 100, {}, { voucher_from_seller: 10 })), ['diferente', -1000, null], 'e cupom não descontado, a mais, nunca a menos');
assert.deepStrictEqual(s(ped('A', 118, 100, {}, { shopee_discount: 18, voucher_from_shopee: 7, commission_fee: 14, service_fee: 4 })), ['diferente', 1800, 'desconto da Shopee até o teto da comissão']);
assert.deepStrictEqual(s(ped('A', 93, 100, {}, { shopee_discount: 25, commission_fee: 14, service_fee: 4 })), ['diferente', -700, 'desconto da Shopee acima da comissão'], 'a nota tirou o desconto inteiro, e a Shopee só aceita até o teto');
/* até três causas juntas, com sinal — só quando nada mais simples explica, e só se for a única */
assert.deepStrictEqual(s(ped('A', 88, 100, {}, { buyer_transaction_fee: 7, coins: 3, payment_promotion: 2 })), ['diferente', -1200, 'juros do parcelamento + promoção do meio de pagamento + moedas Shopee']);
assert.deepStrictEqual(s(ped('A', 105, 100, {}, { voucher_from_shopee: 8, coins: 3 })), ['diferente', 500, 'cupom da Shopee + moedas Shopee'], 'o cupom que faltou descontar e a moeda descontada');
assert.deepStrictEqual(s(ped('A', 105, 100, {}, { voucher_from_shopee: 8, voucher_from_seller: 8, coins: 3 })), ['diferente', 500, null], 'dois jeitos de dar 5: não diz');
assert.deepStrictEqual(s(ped('A', 110, 100, {}, { voucher_from_seller: 10, coins: 3, buyer_transaction_fee: 2, voucher_from_shopee: 15 })), ['diferente', 1000, 'cupom da loja'], 'o motivo simples vale antes da combinação');
/* sem motivo claro: os valores que a Shopee mandou, só os conhecidos */
const sem = conferir(ped('A', 90, 100, {}, { coins: 3, buyer_name: 7, item_breakdown: [{ item_id: 55, product_value: 60, commission_fee: 8 }, { product_value: 40 }] }));
assert.deepStrictEqual([sem.bate_com, sem.partes], [null, [['valor dos produtos', 10000], ['comissão', 800], ['moedas Shopee', 300]]]);
assert.strictEqual(conferir(ped('A', 88, 100, {}, { buyer_paid_shipping_fee: 12 })).partes, undefined);
assert.deepStrictEqual(s(ped('A', 100, 0)), ['sem_esperado', null, null], 'zero é campo que ela não preencheu');
assert.deepStrictEqual(s(ped('A', 100, null)), ['sem_esperado', null, null]);
assert.deepStrictEqual(s(ped('A', 100, 100, { invoice_values: [{ invoice_expected_value: 100 }] })), ['igual', 0, null], 'o 1º aviso dizia lista');
assert.deepStrictEqual(s(ped('A', 100, 100, { invoice_values: [{ invoice_expected_value: 60 }, { invoice_expected_value: 40 }] })), ['sem_esperado', null, null]);
assert.deepStrictEqual(s(ped('A', null, 100)), ['sem_nota', null, null]);
assert.deepStrictEqual(s(ped('A', 0, 100)), ['sem_nota', null, null], 'a nota sem valor não é diferença de 100');
assert.deepStrictEqual(s(ped('A', 90, 100, { fulfillment_flag: 'fulfilled_by_shopee' })), ['full', null, null]);
for (const order_status of ['UNPAID', 'CANCELLED', 'IN_CANCEL']) assert.strictEqual(conferir(ped('A', 90, 100, { order_status })), null);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'valornf-')), arq = path.join(dir, 'shopee.json');
  for (const [k, shop] of [['amb', '9'], ['girassol', '8']]) { fs.mkdirSync(path.join(dir, k), { recursive: true }); fs.writeFileSync(path.join(dir, k, 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: shop, expires_at: Date.now() + 864e5 })); }
  const DET = '/api/v2/order/get_order_detail', LISTA = '/api/v2/order/get_order_list', ok200 = (response) => ({ error: '', response });
  const l = (n, more, next_cursor) => ok200({ more: !!more, next_cursor: next_cursor || '', order_list: n.map((order_sn) => ({ order_sn })) });
  const comprador = { buyer_username: 'fulano-de-tal', recipient_address: { name: 'Fulano de Tal' } };
  const amb = [ped('261228AAAAAA01', 219.9, 199.9, comprador, { item_breakdown: [{ voucher_from_shopee: 20 }] }), ped('261228AAAAAA02', 88, 100, {}, { buyer_paid_shipping_fee: 12 }), ped('261228AAAAAA03', 50, 50), ped('261228AAAAAA04', null, 70), ped('261228AAAAAA05', 60, null), ped('261228AAAAAA06', 1, 2, { fulfillment_flag: 'fulfilled_by_shopee' }), ped('261228AAAAAA07', 1, 2, { order_status: 'CANCELLED' })];
  const nomes = amb.map((p) => p.order_sn);
  const cenario = (x) => fs.writeFileSync(arq, JSON.stringify(x));
  const bom = { [LISTA]: [{ se: { shop_id: '8' }, corpo: l([]) }, { se: { cursor: 'c2' }, corpo: l(nomes.slice(4)) }, { corpo: l(nomes.slice(0, 4), true, 'c2') }], [DET]: [{ corpo: ok200({ order_list: amb }) }] };
  cenario(bom); fs.writeFileSync(arq + '.log', '');
  const porta = await new Promise((ok) => { const v = net.createServer(); v.listen(0, () => { const p = v.address().port; v.close(() => ok(p)); }); });
  const loja = (p) => ({ [p + '_SYNC_SHOPEE_PARTNER_ID']: '1001', [p + '_SYNC_SHOPEE_PARTNER_KEY']: 'pk-de-teste', [p + '_SYNC_BLING_CLIENT_ID']: 'c', [p + '_SYNC_BLING_CLIENT_SECRET']: 'segredo-de-teste' });
  const env = Object.assign({ PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: 'America/Sao_Paulo', PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', SHOPEE_FALSA: arq }, loja('AMB'), loja('GIRASSOL'));
  let log = '', morreu = null, fim = false;
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (x) => { morreu = x; });
  const pedir = (cam, chave) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: chave ? { 'x-admin-key': chave } : {}, agent: false }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* página */ } ok({ st: r.statusCode, j, b }); }); }).on('error', nok); });
  process.on('exit', (cod) => { if (!fim && cod === 0) { console.error('FALHOU: parou no meio'); process.exitCode = 1; } });
  const ROTA = '/amb/interno/valor-nf', K = 'chave-do-teste-1', idas = (p) => fs.readFileSync(arq + '.log', 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)).filter((x) => x.p === p);
  try {
    for (let i = 0; ; i++) { if (morreu !== null) throw new Error('o servidor caiu:\n' + log); try { await pedir('/health'); break; } catch (x) { if (i > 150) throw new Error('nao subiu:\n' + log); await dorme(100); } }
    if (process.argv.includes('--servir')) { console.log('http://127.0.0.1:' + porta + '/valor-nf?k=' + K); await dorme(9e8); }
    assert.deepStrictEqual([(await pedir(ROTA)).st, (await pedir(ROTA, 'errada')).st, (await pedir('/valor-nf')).st, (await pedir('/nenhuma/interno/valor-nf', K)).st], [401, 401, 404, 404], 'só com a chave');
    assert.strictEqual(idas(LISTA).length, 0, 'sem a chave não chama a Shopee');
    let r = await pedir(ROTA, K);
    assert.deepStrictEqual([r.st, r.j.resumo, r.j.parcial], [200, { pedidos: 6, iguais: 1, diferentes: 2, maiores: 1, menores: 1, sem_nota: 1, sem_esperado: 1, full: 1, sem_detalhe: 0 }, false], JSON.stringify(r.j));
    assert.strictEqual(r.j.pedidos.find((p) => p.order_sn === nomes[0]).bate_com, 'cupom da Shopee');
    assert.ok(!/fulano/i.test(r.b), 'sem dado de comprador');
    assert.deepStrictEqual([idas(DET).length, idas(DET)[0].q.order_sn_list.split(',').length, idas(DET)[0].q.response_optional_fields.split(',').includes('invoice_values')], [1, 7, true], 'as duas páginas, com o campo novo pedido');
    /* o período em fatias de 15 dias, sem buraco; o teto é 45 */
    fs.writeFileSync(arq + '.log', ''); r = await pedir(ROTA + '?dias=400', K);
    const f = idas(LISTA).filter((x) => !x.q.cursor).map((x) => [Number(x.q.time_from), Number(x.q.time_to)]);
    assert.deepStrictEqual([r.j.dias, f.length, f.every(([a, b]) => b - a <= 15 * 86400), f[0][0] === f[1][1] && f[1][0] === f[2][1], r.j.resumo.pedidos], [45, 3, true, true, 6], 'e o mesmo pedido em duas fatias conta uma vez');
    r = await pedir('/girassol/interno/valor-nf', K); assert.deepStrictEqual([r.st, r.j.resumo.pedidos, r.j.parcial], [200, 0, false], 'loja sem venda');
    /* pedido que não veio no detalhe, e a lista que não termina */
    cenario({ [LISTA]: [{ corpo: l(nomes, true, '') }], [DET]: [{ corpo: ok200({ order_list: amb.slice(0, 5) }) }] });
    r = await pedir(ROTA, K); assert.deepStrictEqual([r.j.parcial, r.j.resumo.sem_detalhe, /havia mais pedidos/.test(r.j.motivos[0])], [true, 2, true]);
    /* "não sei" não é "tudo certo" */
    cenario({ [LISTA]: bom[LISTA], [DET]: [{ corpo: { error: 'error_param', message: 'invoice_values invalid' } }] });
    r = await pedir(ROTA, K); assert.deepStrictEqual([r.st, r.j.ok, /não abriu.*invoice_values invalid/.test(r.j.erro)], [502, false, true], JSON.stringify(r.j));
    cenario({ [LISTA]: { error: 'error_permission', message: 'sem permissao' } });
    r = await pedir(ROTA, K); assert.deepStrictEqual([r.st, /recusou a lista de pedidos: sem permissao/.test(r.j.erro)], [502, true]);
    /* a tela: as lojas configuradas, sem a chave dentro */
    r = await pedir('/valor-nf', K); assert.deepStrictEqual([r.st, r.b.includes('"nome":"AMBTotal"'), r.b.includes('"nome":"Magazine Girassol"'), r.b.includes('GOOD'), r.b.includes(K)], [200, true, true, false, false]);
    new Function(r.b.match(/<script>([\s\S]*)<\/script>/)[1]);
    fim = true; console.log('=== TODOS OS CASOS PASSARAM (o valor da nota × o esperado pela Shopee)');
  } finally { srv.kill('SIGKILL'); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } }
  process.exit(0);
})().catch((e) => { console.error('FALHOU:', (e && e.stack) || e); process.exit(1); });
