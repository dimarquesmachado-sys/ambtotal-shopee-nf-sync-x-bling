'use strict';
// O MESMO NÚMERO DA LOJA EM DOIS PEDIDOS DO BLING (17/12/2026, auditoria do Codex A258): a venda importada duas vezes no
// Bling (uma cópia cancelada e a outra ativa) — a busca pegava o PRIMEIRO que casava e a janela do ciclo guardava só um
// por número: a ORDEM da resposta decidia de qual pedido saía a NF pra Shopee.
// Roda o buscarPedidoPorNumeroLoja, o criarBuscaPorJanela e o processarPedido DE PRODUÇÃO com o Bling falso (node-fetch
// trocado) e Shopee/log falsos — sem rede.
const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
const _st = global.setTimeout; global.setTimeout = (fn, ms, ...a) => _st(fn, Math.min(Number(ms) || 0, 5), ...a);
const MOD = (n) => path.join(__dirname, '..', 'modules', n);
const falso = (arq, exports) => { const f = require.resolve(arq); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };

/* Bling falso: `bl.topo` é a lista do numeroLoja= (ignorado pela API); `bl.paginas` as da janela de datas; o detalhe do
   pedido tem a NF `nf<id>` */
const bl = { topo: [], paginas: [], chamadas: [] };
const resp = (status, corpo) => ({ ok: status < 300, status, headers: { get: () => '' }, json: async () => corpo });
falso('node-fetch', async (url) => {
  const u = new URL(String(url));
  bl.chamadas.push(u.pathname + u.search);
  if (/\/pedidos\/vendas\/\d+$/.test(u.pathname)) { const id = Number(u.pathname.split('/').pop()); return resp(200, { data: { id, notaFiscal: { id: 5000 + id } } }); }
  if (u.pathname.endsWith('/pedidos/vendas') && u.searchParams.has('numeroLoja')) return resp(200, { data: bl.topo });
  if (u.pathname.endsWith('/pedidos/vendas') && u.searchParams.has('dataInicial')) return resp(200, { data: bl.paginas[Number(u.searchParams.get('pagina')) - 1] || [] });
  return resp(404, { erro: 'rota nao simulada: ' + u.pathname });
});
falso(MOD('token-manager.js'), { getValidBlingToken: async () => 'tk', refreshBlingToken: async () => ({ access_token: 'tk' }) });
const enviadas = [];
falso(MOD('shopee-api.js'), {
  ehPedidoFull: async () => ({ full: false }),
  uploadInvoice: async (l, sn, xml, chave) => { enviadas.push(sn + ':' + chave); return {}; },
  checarProntidaoEnvio: async () => ({ pronto: false, jaArranjado: true, status: 'x' }),
});
falso(MOD('supabase-log.js'), { jaSincronizado: async () => false, logSync: async () => {} });
const bling = require(MOD('bling-api.js'));
bling.baixarXmlAutorizado = async (l, nfeId) => ({ xmlConteudo: '<x/>', chave: 'NF' + nfeId, numero: String(nfeId) });
const engine = require(MOD('sync-engine.js'));
const loja = { key: 'amb' };
const SN = '261215ABCDEF01';
const ped = (id, sit, numero) => ({ id, numero: numero || String(id), numeroLoja: SN, situacao: { id: sit, valor: sit } });
const outro = (i) => ({ id: 900 + i, numeroLoja: 'ML-' + i, situacao: { id: 9 } });
const erroDe = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

(async () => {
  // ── busca direta (topo do Bling) ──────────────────────────────────────────────────────────────────────
  bl.topo = [ped(11, 12), ped(22, 6)];
  let p = await bling.buscarPedidoPorNumeroLoja(loja, SN);
  ok(p && p.id === 22, '⚠️ cancelado em 1º, ativo em 2º: usa o ATIVO (' + (p && p.id) + ')');
  bl.topo = [ped(22, 6), ped(11, 12)];
  p = await bling.buscarPedidoPorNumeroLoja(loja, SN);
  ok(p && p.id === 22, '  a ordem trocada dá o mesmo (' + (p && p.id) + ')');
  bl.topo = [ped(22, 6), ped(33, 9)];
  let e = await erroDe(() => bling.buscarPedidoPorNumeroLoja(loja, SN));
  ok(e && e.codigo === 'pedido_bling_ambiguo' && e.candidatos.length === 2 && /2 pedidos no Bling/.test(e.message), '⚠️ dois ativos: NÃO escolhe — ambíguo, com os 2 candidatos (' + (e && e.message) + ')');
  bl.topo = [ped(11, 12), ped(44, 12)];
  e = await erroDe(() => bling.buscarPedidoPorNumeroLoja(loja, SN));
  ok(e && e.codigo === 'pedido_bling_ambiguo', '  os dois cancelados: também não escolhe');
  bl.topo = [ped(11, 12)];
  p = await bling.buscarPedidoPorNumeroLoja(loja, SN);
  ok(p && p.id === 11, '  um só (mesmo cancelado): ele, como sempre');
  bl.topo = [ped(22, 6), ped(22, 6)];
  p = await bling.buscarPedidoPorNumeroLoja(loja, SN);
  ok(p && p.id === 22, '  o mesmo pedido repetido na lista não é ambiguidade');
  bl.topo = [outro(1), outro(2)];
  p = await bling.buscarPedidoPorNumeroLoja(loja, SN);
  ok(p === null, '  nenhum casa: null, como sempre');

  // ── janela do ciclo: a cópia na página seguinte também entra ──────────────────────────────────────────
  const cheia = (base) => Array.from({ length: 100 }, (_, i) => outro(base + i));
  bl.paginas = [cheia(0).slice(0, 99).concat([ped(22, 6)]), cheia(100).slice(0, 99).concat([ped(11, 12)]), cheia(200)];
  bl.chamadas.length = 0;
  let achar = bling.criarBuscaPorJanela(loja, { dataInicial: '2026-12-10', dataFinal: '2026-12-16' });
  p = await achar(SN);
  ok(p && p.id === 22 && bl.chamadas.filter((c) => /dataInicial/.test(c)).length === 2, '⚠️ janela: a cópia cancelada na página seguinte também é vista — usa a ativa (' + (p && p.id) + ', páginas ' + bl.chamadas.length + ')');
  bl.paginas = [cheia(0).slice(0, 99).concat([ped(22, 6)]), cheia(100).slice(0, 99).concat([ped(33, 9)]), cheia(200)];
  achar = bling.criarBuscaPorJanela(loja, { dataInicial: '2026-12-10', dataFinal: '2026-12-16' });
  e = await erroDe(() => achar(SN));
  ok(e && e.codigo === 'pedido_bling_ambiguo', '  janela com dois ativos em páginas vizinhas: ambíguo');

  // ── o motor: ambíguo não sobe NF nenhuma ─────────────────────────────────────────────────────────────
  bl.topo = [ped(22, 6), ped(33, 9)];
  const r = await engine.processarPedido(loja, SN);
  ok(r.status === 'pedido_bling_ambiguo' && enviadas.length === 0 && Array.isArray(r.candidatos) && r.candidatos.length === 2,
    '⚠️ o motor: ambíguo vira "pedido_bling_ambiguo" com os candidatos e NENHUMA NF sobe pra Shopee (' + r.status + ')');
  bl.topo = [ped(11, 12), ped(22, 6)];
  const r2 = await engine.processarPedido(loja, SN);
  ok(r2.status === 'sucesso' && enviadas.join() === SN + ':NF5022', '  cancelado + ativo: sobe a NF do ATIVO (' + enviadas.join() + ')');

  console.log(falhas ? '=== ' + falhas + ' FALHA(S)' : '=== todos passaram');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA ' + (e && e.stack || e)); process.exit(1); });
