'use strict';
/* 29/12/2026 — os avisos da Shopee que o dono trouxe:
     · 02/12: no pico das campanhas a lista de pedidos vem atrasada, ou SÓ com o aviso — não é "nenhum pedido"; os prontos saem do get_shipment_list (modules/shopee-lista-atrasada.js);
     · 22/10: cancelamento parcial — a peça que faltou no estoque nunca saiu daqui, não é devolução.
   O shopee-api, o estado do ciclo e o server.js de produção, com a Shopee falsa.   Roda com: node test/shopee-lista-atrasada.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), { spawn } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atrasada-')), arq = path.join(dir, 'shopee.json');
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
const ENV = { DATA_DIR: dir, SHOPEE_FALSA: arq, SHOPEE_SYNC_LOG_ARQ: path.join(dir, 'log.json'), AMB_SYNC_SHOPEE_PARTNER_ID: '1', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk', AMB_SYNC_BLING_CLIENT_ID: 'c', AMB_SYNC_BLING_CLIENT_SECRET: 's' };
Object.assign(process.env, ENV); for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'BLING_RITMO_URL']) delete process.env[k];
fs.mkdirSync(path.join(dir, 'amb')); fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 1e10 }));
require('./_shopee-falsa');
const calado = console.warn; console.warn = () => {};
const S = require('../modules/shopee-api'), E = require('../modules/estado-do-ciclo'), L = require('../modules/shopee-lista-atrasada'), V = require('../modules/shopee-valor-nf'), D = require('../modules/shopee-consulta-devolucao');
const amb = require('../modules/lojas').getConfigLoja('amb');

const LISTA = '/api/v2/order/get_order_list', DET = '/api/v2/order/get_order_detail', ENVIO = '/api/v2/order/get_shipment_list';
const AVISO = 'Search result might be outdated. Query v2.order.get_shipment_list for more up-to-date information';
const l = (sns, x) => ({ error: '', response: Object.assign({ more: false, next_cursor: '', order_list: sns.map((order_sn) => ({ order_sn, package_number: 'P' + order_sn })) }, x) });
const velha = (sns) => Object.assign(l(sns), { warning: AVISO }), soAviso = { error: '', message: '', warning: AVISO };
const poe = (o) => { fs.writeFileSync(arq, JSON.stringify(o)); fs.writeFileSync(arq + '.log', ''); };
const idas = () => fs.readFileSync(arq + '.log', 'utf8').trim().split('\n').filter(Boolean).map((x) => JSON.parse(x)), quantas = (p) => idas().filter((x) => x.p === p).length;
const sns = (x) => x.map((p) => p.order_sn), motivos = (x) => (x.truncado || []).map((t) => t.motivo);

(async () => {
  /* ═══ o aviso ═══ */
  assert.deepStrictEqual([L.aviso(soAviso), L.aviso({ response: { warning: AVISO, order_list: [] } }), L.aviso({ warning: [AVISO] })], [AVISO, AVISO, JSON.stringify([AVISO])]);
  for (const d of [null, 'x', {}, { warning: '' }, { warning: null }, { warning: [] }, { warning: 'The field x is deprecated' }, l(['A'])]) assert.strictEqual(L.aviso(d), null, JSON.stringify(d));

  /* ═══ os prontos pra envio ═══ */
  poe({ [LISTA]: l(['A']), [ENVIO]: l(['Z']) }); let r = await S.listarPedidosReadyToShip(amb);
  assert.deepStrictEqual([sns(r), motivos(r), quantas(ENVIO)], [['A'], [], 0], 'fora do pico, nada muda');
  poe({ [LISTA]: velha(['A']), [ENVIO]: [{ se: { cursor: 'c1' }, corpo: l(['C']) }, { corpo: l(['A', 'B'], { more: true, next_cursor: 'c1' }) }] }); r = await S.listarPedidosReadyToShip(amb);
  assert.deepStrictEqual([sns(r), motivos(r), quantas(ENVIO)], [['A', 'B', 'C'], [], 2], 'a lista atrasada é completada pela que está em dia, com todas as páginas');
  assert.deepStrictEqual(idas().filter((x) => x.p === ENVIO).map((x) => x.q), [{ page_size: '100' }, { page_size: '100', cursor: 'c1' }]);
  poe({ [LISTA]: soAviso, [ENVIO]: l(['B']) }); r = await S.listarPedidosReadyToShip(amb); assert.deepStrictEqual([sns(r), motivos(r), quantas(LISTA)], [['B'], [], 1], 'só o aviso, sem lista nenhuma (e não tenta de novo pela data da compra)');
  /* a outra consulta também falhou, ou veio pela metade: fica o que se tem, dito */
  for (const [porque, corpo] of [['recusou', { error: 'error_param', message: 'x' }], ['sem lista', { error: '', response: {} }], ['tem mais e não diz onde', l(['B'], { more: true })], ['o mesmo lugar de novo', l(['B'], { more: true, next_cursor: 'c1' })]]) {
    poe({ [LISTA]: velha(['A']), [ENVIO]: corpo }); r = await S.listarPedidosReadyToShip(amb); assert.deepStrictEqual([sns(r), motivos(r)], [['A'], [L.MOTIVO]], porque);
  }

  /* ═══ as que não têm outra consulta ═══ */
  poe({ [LISTA]: velha(['A']), [ENVIO]: l(['B']) }); r = await S.listarPedidosPendentesNf(amb, 20);
  assert.deepStrictEqual([sns(r), motivos(r), quantas(ENVIO)], [['A'], [L.MOTIVO, L.MOTIVO], 0], 'os que esperam a nota: o que veio, e um trecho incompleto por janela');
  poe({ [LISTA]: { error: '', response: {} } }); await assert.rejects(() => S.listarPedidosPendentesNf(amb), /sem a lista na resposta/, 'sem lista e sem aviso continua sendo erro');
  poe({ [LISTA]: soAviso }); r = await S.listarPedidosPorStatus(amb, 'CANCELLED', 7, { tolerante: true }); assert.deepStrictEqual([sns(r), motivos(r)], [[], [L.MOTIVO]], 'os cancelados: não é "nenhum"');

  /* ═══ o aviso do admin ═══ */
  const incompleta = 'a lista veio incompleta (' + L.MOTIVO + ')', HA = (min) => new Date(Date.now() - min * 60000).toISOString();
  const aviso = (listas, min) => { E.anotar('amb', { listas }); const f = path.join(dir, 'amb', 'estado-ciclo.json'), j = JSON.parse(fs.readFileSync(f, 'utf8')); j.lista_falha_desde = HA(min); fs.writeFileSync(f, JSON.stringify(j)); return E.resumo(amb).alertas.map((a) => [a.tipo, a.texto.replace(/\d\d\/\d\d \d\d:\d\d/, 'X')]); };
  assert.deepStrictEqual(aviso({ aguardando_nf: incompleta, prontos: null }, 31), [['lista_atrasada', 'a Shopee está atrasando a lista de pedidos desde X (pico de campanha): a nota e o envio de pedido novo podem demorar, e entram sozinhos quando ela atualizar']]);
  assert.deepStrictEqual(aviso({ aguardando_nf: incompleta, prontos: null }, 29), [], 'meia hora de tolerância');
  assert.deepStrictEqual([aviso({ aguardando_nf: incompleta, prontos: 'HTTP 502' }, 31)[0][0], aviso({ aguardando_nf: 'HTTP 502', prontos: null }, 31)[0][0]], ['lista', 'lista'], 'a outra falhou de verdade: é falha');
  assert.strictEqual(E.ler('amb').ultimo_completo, null, 'a lista atrasada não fecha o ciclo: depois do pico, pede mais dias pra trás');

  /* ═══ a conferência do valor da nota ═══ */
  poe({ [LISTA]: velha([]) }); let v = await V.rodar(amb, { dias: 20 }); assert.deepStrictEqual([v.resumo.pedidos, v.parcial, v.motivos], [0, true, [L.MOTIVO]]);
  poe({ [LISTA]: soAviso }); v = await V.rodar(amb, { dias: 5 }); assert.deepStrictEqual([v.parcial, v.motivos], [true, [L.MOTIVO]]);

  /* ═══ o índice dos cancelados (o bipe do pacote que volta): só a lista vazia faz falta ═══ */
  poe({ [LISTA]: velha([]) }); let ix = await D.construirIndiceTracking(amb, 15); assert.ok(ix.incompleto.some((x) => x.includes(L.MOTIVO)), 'vazia com o aviso não é "nenhum cancelado"');
  poe({ [LISTA]: velha(['A']), [DET]: { error: '', response: { order_list: [{ order_sn: 'A', item_list: [] }] } }, '/api/v2/logistics/get_tracking_number': { error: '', response: { tracking_number: 'BR1' } } });
  ix = await D.construirIndiceTracking(amb, 15); assert.ok(!ix.incompleto.some((x) => x.includes(L.MOTIVO)), 'com lista, o de horas atrás não importa: ' + ix.incompleto);

  /* ═══ as rotas ═══ */
  const porta = await new Promise((ok) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); }), K = 'interna-de-teste-123456789';
  const filho = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, ENV, { PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', INTERNAL_KEY: K }), stdio: 'ignore' });
  process.on('exit', () => filho.kill());
  const rota = async (p) => { const x = await fetch('http://127.0.0.1:' + porta + '/amb/interno/' + p, { headers: { 'x-internal-key': K } }); return Object.assign({ http: x.status }, await x.json()); };
  poe({}); for (let i = 0; ; i++) { try { await fetch('http://127.0.0.1:' + porta + '/'); break; } catch (e) { if (i > 80) throw new Error('o server não subiu'); await new Promise((ok) => setTimeout(ok, 250)); } }
  const P = (order_sn, extra) => Object.assign({ order_sn, create_time: 1, order_status: 'READY_TO_SHIP', total_amount: 50, item_list: [{ model_sku: 'S1', model_quantity_purchased: 2, model_discounted_price: 25 }] }, extra), det = (...p) => ({ error: '', response: { order_list: p } });
  poe({ [LISTA]: velha([]) }); r = await rota('pedidos-do-dia'); assert.deepStrictEqual([r.http, r.ok], [502, false], 'as vendas do dia: vazia com o aviso não é "nenhuma venda"'); assert.ok(r.erro.includes(L.MOTIVO), r.erro);
  poe({ [LISTA]: soAviso }); assert.strictEqual((await rota('pedidos-do-dia')).http, 502);
  poe({ [LISTA]: { error: '', response: {} } }); assert.strictEqual((await rota('pedidos-do-dia')).http, 502, 'sem lista, com ou sem aviso');
  poe({ [LISTA]: velha(['A']), [DET]: det(P('A')) }); r = await rota('pedidos-do-dia'); assert.deepStrictEqual([r.ok, r.parcial, r.erro_lista, r.pedidos.length], [true, true, L.MOTIVO, 1], 'com pedidos: entram, e a lista é parcial');
  poe({ [LISTA]: l(['A']), [DET]: det(P('A')) }); r = await rota('pedidos-do-dia'); assert.deepStrictEqual([r.ok, r.parcial, r.erro_lista], [true, false, undefined]);
  poe({ [LISTA]: l([]) }); r = await rota('pedidos-do-dia'); assert.deepStrictEqual([r.ok, r.parcial, r.pedidos], [true, false, []], 'vazia de verdade continua valendo');
  /* o cancelamento parcial */
  const itens = [{ model_sku: 'FALTOU', model_quantity_purchased: 3, cancelled_qty: 1, active_qty: 2 }, { model_sku: 'SEGUIU', model_quantity_purchased: 1, active_qty: 1 }];
  const volta = async (p) => { poe({ [DET]: det(p) }); const x = await rota('devolucoes?pedido=' + p.order_sn); return x.encontrado ? x.devolucao.itens.map((i) => [i.sku, i.qtd]) : x.encontrado; };
  assert.strictEqual(await volta(P('A', { order_status: 'SHIPPED', item_list: itens })), false, 'a peça que faltou no estoque não é devolução');
  assert.deepStrictEqual(await volta(P('A', { order_status: 'COMPLETED', item_list: [itens[0], Object.assign({ returned_qty: 1 }, itens[1])] })), [['SEGUIU', 1]], 'só a que voltou');
  assert.deepStrictEqual(await volta(P('A', { order_status: 'COMPLETED', item_list: [Object.assign({}, itens[0], { returned_qty: 2 })] })), [['FALTOU', 2]], 'a quantidade é a que voltou');
  assert.deepStrictEqual(await volta(P('A', { order_status: 'CANCELLED', item_list: [{ model_sku: 'X', model_quantity_purchased: 3, cancelled_qty: 3 }] })), [['X', 3]], 'o pedido cancelado inteiro (o insucesso) segue como era');
  assert.deepStrictEqual(await volta(P('A', { order_status: 'CANCELLED', item_list: [{ model_sku: 'X', model_quantity_purchased: 3 }] })), [['X', 3]]);
  console.warn = calado; console.log('✓ a lista atrasada da Shopee não é "nenhum pedido", os prontos saem da consulta em dia, e o cancelamento parcial não é devolução');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
