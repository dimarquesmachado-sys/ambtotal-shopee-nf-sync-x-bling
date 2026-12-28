'use strict';
/* 28/12/2026 — AUDITORIA DO CODEX DE DEZ/2026, FICHA A262: "Pedido antigo que se torna pronto sai da recuperação automática".
   As listas da Shopee eram dos últimos 7 dias pela data da COMPRA: a venda de 8 dias que ficou pronta hoje, ou a que ficou presa numa parada longa,
   ninguém mais organizava. O shopee-api, o motor, a busca do Bling e o estado de produção; a rede é falsa.
   Roda com: node test/pedido-antigo-volta.test.js */
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'antigo-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* segue */ } });
Object.assign(process.env, { DATA_DIR: dir, SHOPEE_SYNC_LOG_ARQ: path.join(dir, 'log.json'), AMB_SYNC_SHOPEE_PARTNER_ID: '1', AMB_SYNC_SHOPEE_PARTNER_KEY: 'pk', AMB_SYNC_BLING_CLIENT_ID: 'c', AMB_SYNC_BLING_CLIENT_SECRET: 's' });
for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'BLING_RITMO_URL']) delete process.env[k];
fs.mkdirSync(path.join(dir, 'amb')); const longe = Date.now() + 1e10;
fs.writeFileSync(path.join(dir, 'amb', 'tokens-shopee.json'), JSON.stringify({ access_token: 'tk', refresh_token: 'rf', shop_id: '9', expires_at: longe })); fs.writeFileSync(path.join(dir, 'amb', 'tokens-bling.json'), JSON.stringify({ access_token: 'tb', refresh_token: 'rb', expires_at: longe }));
const DIA = 864e5, MIN = 60000; let relogio = Date.now();
const _D = Date; global.Date = class extends _D { constructor(...a) { if (a.length) super(...a); else super(relogio); } static now() { return relogio; } };   /* o relógio na mão */
const real = global.setTimeout; global.setTimeout = (fn, ms, ...a) => real(fn, ms >= 100 ? 0 : ms, ...a);
const sn = (diasAtras, fim) => new Date(relogio - diasAtras * DIA).toISOString().slice(2, 10).replace(/-/g, '') + fim;

/* a Shopee e o Bling de mentira: pedidos com a compra, a última atualização e o estado; o Bling, com a data da venda */
let ped = [], recusaAtual = false, idas = [];
const J = (status, o) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => o, text: async () => JSON.stringify(o) });
require.cache[require.resolve('node-fetch')] = { id: 'nf', filename: 'nf', loaded: true, exports: async (url) => {
  const u = new URL(String(url)), q = (k) => u.searchParams.get(k); idas.push(u);
  if (/get_order_list/.test(u.pathname)) {
    const campo = q('time_range_field'); assert.ok(q('time_to') - q('time_from') <= 15 * 86400);
    if (recusaAtual === 'tudo' || (recusaAtual && campo === 'update_time')) return J(200, { error: 'error_param', message: 'x' });
    const l = ped.filter((p) => p.st === q('order_status') && (campo === 'update_time' ? p.mudou : p.comprado) / 1000 >= Number(q('time_from')) && (campo === 'update_time' ? p.mudou : p.comprado) / 1000 <= Number(q('time_to')));
    return J(200, { error: '', response: { more: false, order_list: l.map((p) => ({ order_sn: p.sn })) } });
  }
  if (/get_order_detail/.test(u.pathname)) return J(200, { error: '', response: { order_list: q('order_sn_list').split(',').map((x) => ped.find((p) => p.sn === x)).filter(Boolean).map((p) => ({ order_sn: p.sn, order_status: p.st, package_list: [{ logistics_status: 'LOGISTICS_READY' }] })) } });
  if (/\/pedidos\/vendas\/\d+$/.test(u.pathname)) return J(200, { data: { id: Number(u.pathname.split('/').pop()), notaFiscal: null } });
  if (/\/pedidos\/vendas$/.test(u.pathname)) { if (q('numeroLoja')) return J(200, { data: [] }); const pg = Number(q('pagina')); return J(200, { data: ped.filter((p) => p.bling && p.bling >= q('dataInicial') && p.bling <= q('dataFinal')).slice((pg - 1) * 100, pg * 100).map((p) => ({ id: p.id, numeroLoja: p.sn })) }); }
  throw new Error('não simulado: ' + u.pathname);
} };
const calado = console.log; console.log = () => {}; console.warn = () => {}; console.error = () => {};
const S = require('../modules/shopee-api'), engine = require('../modules/sync-engine'), E = require('../modules/estado-do-ciclo');
S.ehPedidoFull = async () => ({ full: false }); S.logisticaDosPedidos = async () => new Map();
const amb = require('../modules/lojas').getConfigLoja('amb'), dia = (t) => new Date(t).toISOString().slice(0, 10);
const novo = (diasAtras, fim, o) => Object.assign({ sn: sn(diasAtras, fim), comprado: relogio - diasAtras * DIA, mudou: relogio - diasAtras * DIA, st: 'READY_TO_SHIP', bling: dia(relogio - diasAtras * DIA), id: Math.round(diasAtras * 10) + 1 }, o);
const ciclo = async () => { idas = []; const r = (await engine.cicloTodasLojas({})).lojas.amb; return Object.fromEntries((r.detalhes || []).map((d) => [d.order_sn, d])); };
const listas = () => idas.filter((u) => /get_order_list/.test(u.pathname)), janelas = () => idas.filter((u) => u.searchParams.has('dataInicial')).map((u) => u.searchParams.get('dataInicial') + '..' + u.searchParams.get('dataFinal'));

(async () => {
  /* ═══ as contas ═══ */
  const agora = new Date('2026-12-28T15:00:00Z'), T = agora.getTime();
  assert.deepStrictEqual([null, T - 10 * MIN, T - 23 * 36e5, T - 8 * DIA, T - 400 * DIA].map((x) => engine.diasDasListas(x ? { ultimo_completo: new Date(x).toISOString() } : {}, T)), [15, 7, 7, 15, 45], 'de quantos dias');
  assert.deepStrictEqual([engine.janelaDoAntigo('261210AAAA', agora), engine.janelaDoAntigo('261220AAAA', agora), engine.janelaDoAntigo('250101AAAA', agora), engine.janelaDoAntigo('XYZ', agora)], [{ dataInicial: '2026-12-08', dataFinal: '2026-12-18' }, null, null, null]);
  assert.strictEqual(engine.janelaDoAntigo('261219AAAA', agora).dataFinal, '2026-12-27');
  const P = { A: { aberto: true, visto_em: new Date(T - 3 * 36e5).toISOString() }, B: { visto_em: new Date(T - 3 * 36e5).toISOString() }, C: { aberto: true, visto_em: new Date(T - 10 * MIN).toISOString() }, D: { aberto: true, visto_em: new Date(T - 5 * 36e5).toISOString() }, L: { aberto: true, visto_em: new Date(T - 9 * 36e5).toISOString() } };
  assert.deepStrictEqual(engine.antigosPraTentar(P, (x) => x === 'L', T), ['D', 'A'], 'os abertos fora das listas, de hora em hora, o que espera mais na frente');
  assert.strictEqual(engine.antigosPraTentar(Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['X' + i, P.A])), () => false, T).length, 10, 'dez por ciclo');

  /* ═══ a compra antiga que ficou pronta hoje ═══ */
  const velha = novo(12, 'VELHA', { mudou: relogio - 3600e3 }), hoje = novo(0.2, 'HOJE');
  ped = [velha, hoje]; let r = await ciclo();
  assert.deepStrictEqual([r[velha.sn].status, r[velha.sn].pedido_bling_id, r[hoje.sn].status], ['sem_nf_bling', velha.id, 'sem_nf_bling'], 'A262: ela entra no ciclo, e é achada no Bling');
  assert.ok(listas().every((u) => u.searchParams.get('time_range_field') === 'update_time'));
  r = await ciclo(); assert.strictEqual(listas().length, 2, 'com o ciclo em dia: sete dias, uma consulta por lista');
  /* a janela larga é só dela */
  const j = new Set(janelas()); assert.ok(j.size === 2 && [...j].some((x) => x.startsWith(dia(Date.parse('20' + velha.sn.slice(0, 2) + '-' + velha.sn.slice(2, 4) + '-' + velha.sn.slice(4, 6)) - 2 * DIA))), 'uma janela pra ela, outra pros do dia: ' + [...j]);
  const D0 = Date.parse(dia(hoje.comprado) + 'T00:00:00Z'); assert.ok(j.has(dia(D0 - 2 * DIA) + '..' + dia(relogio + DIA)), 'e a dos do dia continua curta: ' + [...j]);
  /* a Shopee recusou a busca pela atualização: pela compra, como sempre foi */
  recusaAtual = true; ped = [novo(1, 'ONTEM')]; r = await ciclo(); assert.strictEqual(r[ped[0].sn].status, 'sem_nf_bling', 'a operação não para'); assert.ok(E.ler('amb').ultimo_completo && !E.ler('amb').lista_falha_desde);
  recusaAtual = 'tudo'; await ciclo(); assert.ok(E.ler('amb').lista_falha_desde, 'as duas recusadas: aí é falha'); recusaAtual = false;

  /* ═══ parada de oito dias, com um pedido que não mudou desde então ═══ */
  ped = []; await ciclo(); const preso = novo(1, 'PRESO'); ped = [preso];
  relogio += 8 * DIA; r = await ciclo();
  assert.strictEqual(r[preso.sn].status, 'sem_nf_bling', 'A262: a lista cobre a parada'); assert.ok(listas().length >= 2);

  /* ═══ o acompanhado que saiu das listas e segue aberto ═══ */
  relogio += 30 * MIN; await ciclo(); preso.mudou = relogio - 9 * DIA; preso.comprado = relogio - 9 * DIA;
  r = await ciclo(); assert.deepStrictEqual([r[preso.sn], E.ler('amb').pendentes[preso.sn].aberto], [undefined, true], 'saiu das listas: a Shopee diz que segue aberto');
  r = await ciclo(); assert.strictEqual(r[preso.sn], undefined, 'não a cada ciclo');
  relogio += 56 * MIN; r = await ciclo(); assert.strictEqual(r[preso.sn].status, 'sem_nf_bling', 'A262: de hora em hora o motor tenta');
  relogio += 10 * MIN; preso.st = 'SHIPPED'; r = await ciclo(); assert.strictEqual(E.ler('amb').pendentes[preso.sn], undefined, 'enviado à mão: sai');
  calado('=== TODOS OS CASOS PASSARAM (o pedido antigo volta pra recuperação)');
  process.exit(0);
})().catch((e) => { process.stderr.write('FALHOU: ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
