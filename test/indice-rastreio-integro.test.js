'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A268: "Um índice parcial substitui o índice de rastreio válido". O índice
   rastreio → pedido cancelado (o bipe da etiqueta "SPX Insucesso" no Devoluções):
     1. o módulo de produção com a Shopee falsa: a construção com buraco soma ao índice inteiro e não apaga; só a inteira troca; o
        pedido sem detalhe vai pro rastreio e não vira "nunca postou"; a rede caindo não estoura;
     2. a ROTA DE VERDADE (/amb/interno/devolucoes?tracking=), com o server.js no ar (test/_shopee-falsa.js): o índice bom, a Shopee
        recusando tudo, e a que só não detalha os pedidos.
   Roda com: node test/indice-rastreio-integro.test.js */
const assert = require('assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const net = require('net'); const http = require('http');
const { spawn } = require('child_process');
const LISTA = '/api/v2/order/get_order_list', DET = '/api/v2/order/get_order_detail', TRK = '/api/v2/logistics/get_tracking_number';
const esperaReal = global.setTimeout;

const shopee = require('../modules/shopee-api');
const cons = require('../modules/shopee-consulta-devolucao');
const loja = { key: 'amb' };
let R = {}, chamadas = [];
shopee.shopeeApiCall = async (l, ep, m, b, q) => { chamadas.push(ep); const u = new URLSearchParams(q); const x = R[ep](u); if (x instanceof Error) throw x; return x; };
const ok = (response) => ({ ok: true, data: { error: '', response } }), nega = (error) => ({ ok: false, data: { error, message: 'x' } });
let deQuem = {};   /* pedido → estado do pacote ('' = pacote sem estado; null = sem pacote) */
const listaDe = (sns) => { let foi = false; return () => { const r = ok({ order_list: foi ? [] : sns.map((s) => ({ order_sn: s })), more: false }); foi = true; return r; }; };
const detalhe = (u) => ok({ order_list: u.get('order_sn_list').split(',').map((s) => ({ order_sn: s, order_status: 'CANCELLED', item_list: [{ item_sku: 'SKU-' + s }], package_list: deQuem[s] === null ? [] : [{ logistics_status: deQuem[s] || 'LOGISTICS_DELIVERY_FAILED' }] })) });
const rastreio = (u) => ok({ tracking_number: 'BR0000' + u.get('order_sn') });
const montar = async (sns, det, trk, lst) => { R = { [LISTA]: lst || listaDe(sns), [DET]: det || detalhe, [TRK]: trk || rastreio }; chamadas = []; global.setTimeout = (fn, ms) => esperaReal(fn, ms >= 200 ? 0 : ms); try { return await cons.construirIndiceTracking(loja, 60); } finally { global.setTimeout = esperaReal; } };
const chaves = (i) => Object.keys(i.mapa).sort();
const vale = () => global._idxTrackingCancelados.amb;

(async () => {
  /* ═══ 1 — o módulo ═══ */
  deQuem = { P3: 'LOGISTICS_INVALID', P4: null };
  let i = await montar(['P1', 'P2', 'P3', 'P4']);
  assert.deepStrictEqual([chaves(i), i.incompleto, i.total, i.comRemessa, i.nuncaPostaram, i.semDetalhe, i.ultimo_integro_em === i.ts], [['BR0000P1', 'BR0000P2'], [], 4, 2, 2, 0, true], 'o índice inteiro');
  assert.deepStrictEqual(i.cobertura, { fatias: 4, fatias_lidas: 4, detalhes_pedidos: 4, detalhes_lidos: 4, rastreios_pedidos: 2, rastreios_respondidos: 2, rastreios_nao_consultados: 0 });
  const bomEm = i.ts;
  await new Promise((r) => esperaReal(r, 5));
  /* a Shopee recusa tudo */
  i = await montar([], null, null, () => nega('error_auth'));
  assert.deepStrictEqual([chaves(vale()), vale() === i, i.incompleto.length > 0, i.total, i.do_anterior, i.ultimo_integro_em, i.cobertura.fatias_lidas], [['BR0000P1', 'BR0000P2'], true, true, 0, 2, bomEm, 0], 'A268: a recusa não apaga o que o índice bom sabia (antes: zero rastreios por até 30 min)');
  /* uma página recusada no meio: soma o que leu */
  await new Promise((r) => esperaReal(r, 5));
  let n = 0;
  i = await montar([], null, null, () => (++n === 1 ? ok({ order_list: [{ order_sn: 'P5' }], more: false }) : n === 2 ? nega('error_server') : ok({ order_list: [], more: false })));
  assert.deepStrictEqual([chaves(i), i.ultimo_integro_em, i.cobertura.fatias_lidas], [['BR0000P1', 'BR0000P2', 'BR0000P5'], bomEm, 3], 'uma fatia recusada: o novo soma, o velho fica');
  /* 28/12 (Codex A269): pela data da atualização (a compra antiga cancelada ontem entra), e todas as páginas */
  { const pedidas = [], antiga = 'P61'; const guarda = vale();
    i = await montar([], null, null, (u) => { pedidas.push([u.get('time_range_field'), Number(u.get('time_to')) - Number(u.get('time_from')) <= 15 * 86400, u.get('cursor')]);
      if (pedidas.length > 8) return ok({ order_list: [], more: false });
      return ok({ order_list: [{ order_sn: pedidas.length === 8 ? antiga : 'Q' + pedidas.length }], more: pedidas.length < 8, next_cursor: 'c' + pedidas.length }); });
    assert.deepStrictEqual([i.total, !!i.mapa['BR0000' + antiga], i.incompleto, pedidas.every((p) => p[0] === 'update_time' && p[1]), pedidas[1][2]], [8, true, [], true, 'c1'], 'A269: a 8ª página (antes parava na 6ª), pela data da atualização');
    /* o teto é dito, e o que já se sabia continua */
    let k = 0; i = await montar([], null, null, () => ok({ order_list: [{ order_sn: 'T' + (k++ % 3) }], more: true, next_cursor: 'c' + k }));
    assert.ok(/a lista dos cancelados: teto de 50 paginas/.test(i.incompleto.join('|')) && i.mapa['BR0000' + antiga] && i.cobertura.fatias_lidas === 0, i.incompleto.join('|'));
    i = await montar([], null, null, () => ok({ order_list: [], more: true })); assert.ok(/tem mais sem cursor/.test(i.incompleto.join('|')));
    global._idxTrackingCancelados.amb = guarda; }
  /* a rede cai na lista e no detalhe: não estoura */
  i = await montar([], null, null, () => new Error('socket hang up'));
  assert.ok(/lista dos cancelados: rede \/ socket hang up/.test(i.incompleto.join('|')) && chaves(i).length === 3, 'a queda da rede é "não li": ' + i.incompleto.join(' | '));
  /* sem detalhe: vai pro rastreio, e não troca o que já tinha detalhe */
  await new Promise((r) => esperaReal(r, 5));
  i = await montar(['P1', 'P6'], () => new Error('timeout'));
  assert.deepStrictEqual([i.semDetalhe, i.nuncaPostaram, i.comRemessa, !!i.mapa.BR0000P6, i.mapa.BR0000P1.item_list[0].item_sku, i.cobertura.detalhes_lidos], [2, 0, 0, true, 'SKU-P1', 0], 'A268: sem detalhe não é "nunca postou"');
  /* o acesso recusado no rastreio: não insiste com os sem detalhe */
  i = await montar(Array.from({ length: 60 }, (_, k) => 'S' + k), () => nega('error_server'), () => nega('error_auth'));
  assert.deepStrictEqual([chamadas.filter((x) => x === TRK).length, i.cobertura.rastreios_nao_consultados, i.cobertura.rastreios_pedidos], [5, 55, 5], 'só a 1ª leva de 5: o resto fica contado como não consultado');
  /* a inteira troca */
  await new Promise((r) => esperaReal(r, 5));
  deQuem = {};
  i = await montar(['P7']);
  assert.deepStrictEqual([chaves(i), i.do_anterior, i.ultimo_integro_em === i.ts], [['BR0000P7'], 0, true], 'só a construção inteira troca o índice');
  /* uma inteira que terminou enquanto a incompleta rodava */
  const cheia = Object.assign({}, i, { ts: i.ts + 1000 });
  assert.strictEqual(cons.publicarIndice(cheia, { ts: i.ts + 2000, dias: 60, incompleto: ['x'], mapa: {} }, i.ts + 500), cheia, 'fica a inteira, que é mais nova que o começo desta');
  /* (Codex #55) a de 60 dias que terminou no meio da de 90 não apaga o que a de 90 achou */
  const larga = cons.publicarIndice(cheia, { ts: i.ts + 2000, dias: 90, incompleto: ['x'], mapa: { BRVELHO: { order_sn: 'V75' } } }, i.ts + 500);
  assert.deepStrictEqual([chaves(larga), larga.dias, larga.incompleto, larga.ultimo_integro_dias], [['BR0000P7', 'BRVELHO'], 90, ['x'], 60], 'a janela maior continua valendo, incompleta, com o que as duas acharam');
  assert.strictEqual(cons.publicarIndice(null, { ts: 5, incompleto: ['x'], mapa: { A: {} } }, 1).ultimo_integro_em, null);

  /* ═══ 2 — a rota, com o servidor no ar ═══ */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a268-')), arq = path.join(dir, 'shopee.json');
  fs.mkdirSync(path.join(dir, 'amb'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: Date.now() + 86400000 }));
  const porta = await new Promise((r) => { const sv = net.createServer(); sv.listen(0, () => { const p = sv.address().port; sv.close(() => r(p)); }); });
  const c200 = (response) => ({ error: '', response }), recusado = { status: 403, corpo: { error: 'error_auth', message: 'Invalid access_token' } };
  const det = (sn) => ({ se: { order_sn_list: sn }, corpo: c200({ order_list: [{ order_sn: sn, order_status: 'CANCELLED', create_time: 1, item_list: [{ item_name: 'Taça', item_sku: 'TC', model_quantity_purchased: 2 }], package_list: [{ logistics_status: 'LOGISTICS_DELIVERY_FAILED' }] }] }) });
  const cenario = (o) => fs.writeFileSync(arq, JSON.stringify(o));
  const BOM = { [LISTA]: [{ corpo: c200({ more: false, order_list: [{ order_sn: 'V1' }] }) }], [DET]: [det('V1')], [TRK]: [{ se: { order_sn: 'V1' }, corpo: c200({ tracking_number: 'BR11112222' }) }] };
  cenario(BOM);
  const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TZ: 'America/Sao_Paulo', PORT: String(porta), NODE_ENV: 'test', PULAR_CRON: '1', DATA_DIR: dir, ADMIN_KEY: 'chave-do-teste-1', INTERNAL_KEY: 'chave-do-teste-2', AMB_SYNC_SHOPEE_PARTNER_ID: '1001', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk-de-teste', SHOPEE_FALSA: arq };
  let log = '', morreu = null, fim = false;
  const srv = spawn(process.execPath, ['-r', path.join(__dirname, '_shopee-falsa.js'), 'server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; }); srv.on('exit', (x) => { morreu = x; });
  process.on('exit', (cod) => { if (!fim && cod === 0) { console.error('FALHOU: parou no meio'); process.exitCode = 1; } });
  const pedir = (cam) => new Promise((r, nok) => { http.get({ host: '127.0.0.1', port: porta, path: cam, headers: { 'x-internal-key': 'chave-do-teste-2' }, agent: false }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => { try { r({ st: x.statusCode, j: JSON.parse(b) }); } catch (e) { nok(new Error(x.statusCode + ' ' + b.slice(0, 200))); } }); }).on('error', nok); });
  try {
    for (let k = 0; ; k++) { if (morreu !== null) throw new Error('o servidor caiu:\n' + log); try { await pedir('/health'); break; } catch (e) { if (k > 150) throw new Error('nao subiu:\n' + log); await new Promise((r) => esperaReal(r, 100)); } }
    const bipe = (trk, mais) => pedir('/amb/interno/devolucoes?tracking=' + trk + (mais || ''));
    let r = await bipe('BR11112222');
    assert.deepStrictEqual([r.st, r.j.encontrado, r.j.devolucao.order_sn, r.j.devolucao.itens[0].qtd], [200, true, 'V1', 2]);
    r = await bipe('BR99998888');
    assert.deepStrictEqual([r.st, r.j.encontrado, r.j.indice.cobertura.fatias_lidas], [200, false, 4], 'com o índice inteiro, "não está" é resposta');
    cenario({ [LISTA]: [recusado], [DET]: [recusado], [TRK]: [recusado] });
    r = await bipe('BR11112222', '&refresh=1');
    assert.deepStrictEqual([r.st, r.j.encontrado, r.j.devolucao && r.j.devolucao.order_sn], [200, true, 'V1'], 'A268 na rota: a Shopee recusando tudo, o pacote continua achado');
    r = await bipe('BR99998888');
    assert.deepStrictEqual([r.st, r.j.indisponivel, r.j.etapa, !!r.j.indice.ultimo_integro_em], [502, true, 'indice-tracking', true], 'e o que não está pede nova conferência, com a hora do último índice inteiro');
    /* só o detalhe não vem na construção; na hora do bipe, vem */
    cenario(Object.assign({}, BOM, { [LISTA]: [{ corpo: c200({ more: false, order_list: [{ order_sn: 'V2' }] }) }], [DET]: [recusado], [TRK]: [{ se: { order_sn: 'V2' }, corpo: c200({ tracking_number: 'BR33334444' }) }] }));
    r = await bipe('BR33334444', '&refresh=1');
    assert.deepStrictEqual([r.st, r.j.indisponivel, r.j.etapa, r.j.order_sn], [502, true, 'get_order_detail', 'V2'], 'achou o pedido, mas não os itens: diz isso (antes: "não encontrado")');
    r = await pedir('/amb/interno/indice-status');
    assert.deepStrictEqual([r.j.nunca_postaram, r.j.sem_detalhe, r.j.incompleto.length > 0], [0, 1, true], 'o estado do índice não diz que ele nunca postou');
    cenario({ [LISTA]: [recusado], [DET]: [det('V2')], [TRK]: [recusado] });
    r = await bipe('BR33334444');
    assert.deepStrictEqual([r.st, r.j.encontrado, r.j.devolucao.order_sn, r.j.devolucao.itens[0].sku, r.j.devolucao.tracking_number], [200, true, 'V2', 'TC', 'BR33334444'], 'e lê o detalhe na hora do bipe');
    /* a consulta de janela curta não troca o índice de 60 dias */
    cenario(BOM);
    await bipe('BR11112222', '&refresh=1&dias=5');
    assert.strictEqual((await pedir('/amb/interno/indice-status')).j.dias, 60);
    fim = true;
    console.log('=== TODOS OS CASOS PASSARAM (o índice de rastreio íntegro)');
  } finally { srv.kill('SIGKILL'); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } }
})().catch((x) => { console.error('FALHOU:', (x && x.stack) || x); process.exit(1); });
