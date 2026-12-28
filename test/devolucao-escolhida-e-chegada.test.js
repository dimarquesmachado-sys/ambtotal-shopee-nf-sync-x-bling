'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHAS A272 E A273 (a rota /:loja/devolucao, que o Devolucoes da AMB consulta):
   A272 "O detalhe ignora a devolução escolhida quando a venda tem mais de uma": a rota pegava a primeira da lista;
   A273 "Falha de entrega pode virar a data física de chegada ao estoque": qualquer texto com "deliver" valia como chegada.
   Duas partes: as funcoes do modulo (escolherDevolucao, donaDoDetalhe, horaDaChegada) e a ROTA DE VERDADE — o server.js no
   ar, com a Shopee falsa (test/_shopee-falsa.js).
   Roda com: node test/devolucao-escolhida-e-chegada.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net'); const http = require('http');
const { spawn } = require('child_process');
const c = require('../modules/shopee-consulta-devolucao');
const D = 1796000000;   /* (um dia qualquer, em segundos) */
const h = 3600;

/* ═══ qual devolucao ═══ */
const R = (return_sn, order_sn, status, create_time) => ({ return_sn, order_sn, status, create_time, update_time: create_time + h });
const L = [R('R1', 'V1', 'CLOSED', D), R('R2', 'V1', 'PROCESSING', D + 10 * h), R('R9', 'V2', 'PROCESSING', D)];
let e = c.escolherDevolucao(L, 'V1', 'R2');
assert.deepStrictEqual([e.tipo, e.returnSn, e.achado.status, e.outras.map((x) => x.return_sn)], ['uma', 'R2', 'PROCESSING', ['R1']], 'A272: a pedida manda, mesmo sendo a segunda da lista');
e = c.escolherDevolucao(L, 'V1', '');
assert.deepStrictEqual([e.tipo, e.opcoes.map((x) => [x.return_sn, x.status])], ['ambigua', [['R1', 'CLOSED'], ['R2', 'PROCESSING']]], 'sem escolha e com duas: ambigua');
assert.deepStrictEqual(c.escolherDevolucao(L.slice().reverse(), 'V1', ''), e, 'a ordem da lista nao muda o resultado');
assert.deepStrictEqual(c.escolherDevolucao([L[0], L[2], L[0]], ' v1 ', '').returnSn, 'R1', 'a mesma devolucao em duas fatias da busca e uma so');
e = c.escolherDevolucao([R('R1', 'V1', 'CANCELLED', D), R('R2', 'V1', 'ACCEPTED', D)], 'V1', null);
assert.deepStrictEqual([e.tipo, e.returnSn, e.outras], ['uma', 'R2', [{ return_sn: 'R1', status: 'CANCELLED', aberto_em: new Date(D * 1000).toISOString(), atualizado_em: new Date((D + h) * 1000).toISOString() }]], 'a que o comprador cancelou nao concorre — e vai dita');
assert.deepStrictEqual(c.escolherDevolucao([R('R1', 'V1', 'CANCELLED', D)], 'V1', '').returnSn, 'R1', 'a cancelada sozinha e ela');
assert.strictEqual(c.escolherDevolucao([R('R1', 'V1', 'CANCELLED', D), R('R2', 'V1', 'CANCELLED', D)], 'V1', '').tipo, 'ambigua', 'duas canceladas: nao escolho');
assert.deepStrictEqual(c.escolherDevolucao(L, 'V1', 'r9'), { tipo: 'outra_venda', order_sn: 'V2' }, 'a pedida e de outra venda');
e = c.escolherDevolucao(L, 'V1', 'R77');
assert.deepStrictEqual([e.tipo, e.achado, e.returnSn, e.outras.length], ['uma', null, 'R77', 2], 'a pedida que nao esta na lista (antiga) segue pro detalhe, que confere');
assert.deepStrictEqual([c.escolherDevolucao(L, 'V3', '').tipo, c.escolherDevolucao(null, 'V1', '').tipo], ['nenhuma', 'nenhuma']);
assert.strictEqual(c.donaDoDetalhe({ return_sn: 'R2', order_sn: 'V1' }, 'R2', 'V1', false), null);
assert.strictEqual(c.donaDoDetalhe({}, 'R2', 'V1', true), null, 'a lista ja ligou a devolucao a venda');
assert.strictEqual(c.donaDoDetalhe({ return_sn: 'R1', order_sn: 'V1' }, 'R2', 'V1', true).outraVenda, false, 'o detalhe de outra devolucao nao serve');
assert.strictEqual(c.donaDoDetalhe({ return_sn: 'R2', order_sn: 'V9' }, 'R2', 'V1', false).outraVenda, true);
assert.ok(/confirmar/.test(c.donaDoDetalhe({ return_sn: 'R2' }, 'R2', 'V1', false).erro), 'fora da lista e sem o numero da venda no detalhe: nao confirma');

/* ═══ a hora da chegada ═══ */
const ev = (t, estado, texto) => Object.assign({ update_time: t }, estado ? { logistics_status: estado } : {}, texto ? { description: texto } : {});
const doPedido = (lista, abertaEm) => c.horaDaChegada({ order_sn: 'V1', logistics_status: 'DELIVERED', tracking_info: lista }, { ligada: false, returnSn: 'R1', abertaEm: abertaEm === undefined ? D : abertaEm, agora: (D + 90 * 24 * h) * 1000 });
const daDevolucao = (lista, extra) => c.horaDaChegada(Object.assign({ return_sn: 'R1', tracking_info: lista }, extra || {}), { ligada: true, returnSn: 'R1', abertaEm: D, agora: (D + 90 * 24 * h) * 1000 });
for (const [nome, evento] of Object.entries({
  'a falha de entrega (o caso da ficha)': ev(D + 9 * h, '', 'delivery failed'),
  'a falha com o estado de falha': ev(D + 9 * h, 'LOGISTICS_DELIVERY_FAILED', 'delivery failed'),
  'o texto de falha com o estado de entregue': ev(D + 9 * h, 'DELIVERED', 'Delivery attempt failed'),
  'a tentativa em portugues': ev(D + 9 * h, '', 'Pacote não entregue: tentativa de entrega'),
  'saiu pra entrega': ev(D + 9 * h, '', 'Saiu para entrega ao vendedor: será devolvido ao vendedor hoje'),
  'out for delivery': ev(D + 9 * h, '', 'Parcel is out for delivery, to be delivered to seller'),
  'o centro de distribuicao': ev(D + 9 * h, '', 'Parcel has arrived at sorting center'),
  'recebido no centro': ev(D + 9 * h, '', 'Received by distribution hub'),
  'entregue ao comprador': ev(D + 9 * h, 'DELIVERED', 'Pedido entregue ao comprador'),
  'entregue a transportadora': ev(D + 9 * h, '', 'Objeto entregue à transportadora'),
  'a coleta': ev(D + 9 * h, 'LOGISTICS_PICKUP_DONE', 'Parcel received'),
  'a volta que so comecou (o estado do evento decide)': ev(D + 9 * h, 'RETURN_STARTED', 'Pacote devolvido ao vendedor'),
  'sem hora': { logistics_status: 'DELIVERED', description: 'delivered to seller' },
  'hora que ainda nao aconteceu': ev(D + 400 * 24 * h, 'RETURNED', 'returned to seller'),
})) assert.deepStrictEqual([doPedido([evento]), daDevolucao([evento])], [null, null], 'A273: ' + nome + ' nao e a chegada');
assert.strictEqual(doPedido([ev(D - 48 * h, 'DELIVERED', 'Parcel has been delivered')]), null, 'a entrega de ANTES de a devolucao abrir e a ida (ao comprador)');
assert.strictEqual(doPedido([ev(D - 48 * h, 'DELIVERED', 'Parcel has been delivered'), ev(D + 9 * h, 'RETURNED', 'Returned to seller'), ev(D + 20 * h, 'LOGISTICS_DELIVERY_FAILED', 'delivery failed')]), D + 9 * h, 'a volta, entre a ida e uma falha');
assert.deepStrictEqual([doPedido([ev(D + 9 * h, 'DELIVERED')], null), doPedido([ev(D + 9 * h, 'RETURNED', 'Devolvido ao vendedor')], null)], [null, D + 9 * h], 'sem a data em que a devolucao abriu, so o texto que diz que voltou pro vendedor');
assert.deepStrictEqual([doPedido([ev(D + 9 * h, '', 'Pedido entregue')]), daDevolucao([{ update_time: D + 9 * h, tracking_description: 'Pacote entregue' }])], [null, D + 9 * h], 'o "entregue" sem estado so vale no rastreio desta devolucao');
assert.strictEqual(daDevolucao([], { reverse_logistics_status: 'LOGISTICS_DELIVERY_DONE', reverse_logistics_update_time: D + 7 * h }), D + 7 * h, 'o estado terminal da volta, com a hora dele');
assert.strictEqual(daDevolucao([], { reverse_logistics_status: 'LOGISTICS_DELIVERY_FAILED', reverse_logistics_update_time: D + 7 * h }), null, 'o estado de falha, nao');
assert.strictEqual(daDevolucao([ev(D + 9 * h, 'DELIVERED')], { return_sn: 'R2' }), null, 'o rastreio de outra devolucao, nao');
assert.deepStrictEqual(['LOGISTICS_DELIVERY_DONE', 'DELIVERED', 'LOGISTICS_NOT_RECEIVED', 'LOGISTICS_DELIVERY_FAILED', 'LOGISTICS_PENDING_WAREHOUSE', '', null].map(c.estadoDizQueChegou), [true, true, false, false, false, false, false], 'chegou: o estado inteiro');

/* ═══ a rota, com o servidor no ar ═══ */
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a272-')), arq = path.join(dir, 'shopee.json');
  fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));
  const porta = await new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });
  const LISTA = '/api/v2/returns/get_return_list', DET = '/api/v2/returns/get_return_detail', REV = '/api/v2/returns/get_reverse_tracking_info', PED = '/api/v2/logistics/get_tracking_info';
  const ok200 = (response) => ({ error: '', response });
  const A = Math.floor(Date.now() / 1000) - 20 * 24 * h;   /* (a devolucao, 20 dias atras) */
  const det = (sn, os, st, extra) => ({ se: { return_sn: sn }, corpo: ok200(Object.assign({ return_sn: sn, order_sn: os, status: 'ACCEPTED', create_time: A, update_time: A + h, reverse_logistics_status: st }, extra || {})) });
  const cenario = (o) => { fs.writeFileSync(arq, JSON.stringify(o)); fs.writeFileSync(arq + '.log', ''); };
  const chamadas = (p) => fs.readFileSync(arq + '.log', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.p === p);
  cenario({});
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: 'America/Sao_Paulo', PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2',
    AMB_SYNC_SHOPEE_PARTNER_ID: '1001', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk-de-teste', SHOPEE_FALSA: arq };
  let log = '', morreu = null;
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (x) => { morreu = x; });
  const pedir = (cam) => new Promise((ok, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: { 'x-internal-key': 'chave-do-teste-2' }, agent: false }, (r) => { let b = ''; r.on('data', (d) => { b += d; }); r.on('end', () => { try { ok({ st: r.statusCode, j: JSON.parse(b) }); } catch (x) { nok(new Error(r.statusCode + ' ' + b.slice(0, 200))); } }); }).on('error', nok); });
  let fim = false;
  process.on('exit', (cod) => { if (!fim && cod === 0) { console.error('FALHOU: parou no meio'); process.exitCode = 1; } });
  try {
    for (let i = 0; ; i++) { if (morreu !== null) throw new Error('o servidor caiu:\n' + log); try { await pedir('/health'); break; } catch (x) { if (i > 150) throw new Error('nao subiu:\n' + log); await new Promise((r) => setTimeout(r, 100)); } }
    const listaDe = (...r) => [{ corpo: ok200({ more: false, return: r }) }];
    const nada = [{ update_time: A + 5 * h, tracking_description: 'delivery failed' }];
    /* a escolhida e a segunda da venda; a primeira ja chegou, ela nao */
    cenario({ [LISTA]: listaDe(R('R1', 'V1', 'CLOSED', A), R('R2', 'V1', 'PROCESSING', A)), [DET]: [det('R1', 'V1', 'LOGISTICS_DELIVERY_DONE'), det('R2', 'V1', 'LOGISTICS_PICKUP_DONE')] });
    let r = await pedir('/amb/devolucao?order_sn=V1&return_sn=R2&dias=30');
    assert.deepStrictEqual([r.st, r.j.ok, r.j.return_sn, r.j.chegou_no_estoque, r.j.chegou_em, r.j.outras_devolucoes.map((x) => x.return_sn)], [200, true, 'R2', false, null, ['R1']], 'A272 na rota: a escolhida (antes: a R1, com a chegada dela)');
    r = await pedir('/amb/devolucao?order_sn=V1&dias=30');
    assert.deepStrictEqual([r.st, r.j.ok, r.j.ambigua, r.j.devolucoes.map((x) => x.return_sn), chamadas(DET).length], [409, false, true, ['R1', 'R2'], 1], 'sem escolha: ambigua, com as opcoes (e sem consultar o detalhe de nenhuma)');
    /* uma so: a falha de entrega no historico nao vira a data; a busca segue ate a consulta que tem o evento */
    cenario({ [LISTA]: listaDe(R('R1', 'V1', 'ACCEPTED', A)), [DET]: [det('R1', 'V1', 'LOGISTICS_DELIVERY_DONE')], [REV]: ok200({ return_sn: 'R1', tracking_info: nada }),
      [PED]: ok200({ order_sn: 'V1', tracking_info: [ev(A - 90 * h, 'DELIVERED', 'Pedido entregue'), ev(A + 60 * h, 'RETURNED', 'Devolvido ao vendedor')] }) });
    r = await pedir('/amb/devolucao?order_sn=V1&dias=30');
    assert.deepStrictEqual([r.st, r.j.chegou_no_estoque, r.j.chegou_em, r.j.outras_devolucoes, r.j.aviso], [200, true, new Date((A + 60 * h) * 1000).toISOString(), undefined, undefined], 'A273 na rota: passou pela falha e achou a volta');
    cenario({ [LISTA]: listaDe(R('R1', 'V1', 'ACCEPTED', A)), [DET]: [det('R1', 'V1', 'LOGISTICS_DELIVERY_DONE')], [PED]: ok200({ order_sn: 'V1', tracking_info: [ev(A - 90 * h, 'DELIVERED', 'Pedido entregue'), ev(A + 5 * h, '', 'delivery failed')] }) });
    r = await pedir('/amb/devolucao?order_sn=V1&dias=30');
    assert.deepStrictEqual([r.j.ok, r.j.chegou_no_estoque, r.j.chegou_em, /data exata nao veio/.test(r.j.dica)], [true, true, null, true], 'so a ida e uma falha: chegou, sem a hora exata');
    /* duas na venda, a escolhida chegou: o rastreio do pedido inteiro nao serve; o dela, sim */
    const dela = { [LISTA]: listaDe(R('R1', 'V1', 'CLOSED', A), R('R2', 'V1', 'ACCEPTED', A)), [DET]: [det('R1', 'V1', 'LOGISTICS_DELIVERY_DONE'), det('R2', 'V1', 'LOGISTICS_DELIVERY_DONE')], [PED]: ok200({ order_sn: 'V1', tracking_info: [ev(A + 60 * h, 'RETURNED', 'Devolvido ao vendedor')] }) };
    cenario(dela);
    r = await pedir('/amb/devolucao?order_sn=V1&return_sn=R2&dias=30');
    assert.deepStrictEqual([r.j.chegou_no_estoque, r.j.chegou_em, chamadas(PED).length], [true, null, 0], 'com duas, o rastreio do pedido nao diz de qual e');
    cenario(Object.assign({}, dela, { [REV]: [{ se: { return_sn: 'R2' }, corpo: ok200({ return_sn: 'R2', reverse_logistics_status: 'LOGISTICS_DELIVERY_DONE', reverse_logistics_update_time: A + 70 * h }) }] }));
    r = await pedir('/amb/devolucao?order_sn=V1&return_sn=R2&dias=30');
    assert.strictEqual(r.j.chegou_em, new Date((A + 70 * h) * 1000).toISOString(), 'o rastreio dela');
    /* a pedida de outra venda; e a que nao esta na lista */
    r = await pedir('/amb/devolucao?order_sn=V5&return_sn=R2&dias=30');
    assert.deepStrictEqual([r.st, r.j.ok, r.j.outra_venda], [409, false, true]);
    cenario({ [LISTA]: listaDe(), [DET]: [det('R7', 'V7', 'LOGISTICS_DELIVERY_DONE'), { se: { return_sn: 'R8' }, corpo: ok200({ return_sn: 'R8', status: 'ACCEPTED' }) }] });
    r = await pedir('/amb/devolucao?order_sn=V1&return_sn=R7&dias=30');
    assert.deepStrictEqual([r.st, r.j.outra_venda], [409, true], 'fora da lista: o detalhe diz de quem e');
    r = await pedir('/amb/devolucao?order_sn=V7&return_sn=R7&dias=30');
    assert.deepStrictEqual([r.st, r.j.ok, r.j.return_sn, r.j.chegou_no_estoque], [200, true, 'R7', true], 'e a desta venda responde');
    r = await pedir('/amb/devolucao?order_sn=V1&return_sn=R8&dias=30');
    assert.deepStrictEqual([r.st, r.j.indisponivel, r.j.etapa], [502, true, 'get_return_detail'], 'sem o numero da venda, nao afirma');
    /* um trecho da lista falhou e achei uma: responde, com o aviso */
    cenario({ [LISTA]: listaDe(R('R1', 'V1', 'ACCEPTED', A)).map((x) => ({ corpo: Object.assign({}, x.corpo, { response: Object.assign({}, x.corpo.response, { more: true }) }) })), [DET]: [det('R1', 'V1', 'LOGISTICS_PICKUP_DONE')] });
    r = await pedir('/amb/devolucao?order_sn=V1&dias=30');
    assert.deepStrictEqual([r.st, r.j.return_sn, /pode haver outra/.test(r.j.aviso)], [200, 'R1', true]);
    fim = true;
    console.log('=== TODOS OS CASOS PASSARAM (devolucao escolhida e hora da chegada)');
  } finally { srv.kill('SIGKILL'); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (x) { /* segue */ } }
})().catch((x) => { console.error('FALHOU:', (x && x.stack) || x); process.exit(1); });
