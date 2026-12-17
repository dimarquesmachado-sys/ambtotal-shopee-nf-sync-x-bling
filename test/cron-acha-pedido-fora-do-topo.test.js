'use strict';
// O PEDIDO QUE SAIU DO TOPO DO BLING (10/12/2026, AMB): o cron procurava cada pedido so nos 10 mais RECENTES do Bling.
// Pedido que esperava a NF ficava pendente e, nos ciclos seguintes, ja tinha saido do topo — 11 pedidos em
// "pedido_bling_nao_encontrado" a cada 10 min das 18:40 a 01:00 (o 7796 = 261209EW6VAGM4 entre eles, e ele esta no
// Bling). Sem o pedido do Bling o cron nunca sobe a NF nem organiza o envio ("Enviar NF-e" / "Organizar Envio" parados).
// Roda o cicloLoja DE PRODUCAO (sync-engine + bling-api) com Bling falso (node-fetch trocado) e Shopee/log falsos.
const path = require('path');
let falhas = 0;
const ok = (c, o) => { if (!c) falhas++; console.log((c ? 'ok  ' : 'FALHA ') + o); };
// as esperas de producao (2 s entre pedidos, respiro do Bling) nao mudam o resultado: encurtadas pra bateria nao arrastar
const _st = global.setTimeout; global.setTimeout = (fn, ms, ...a) => _st(fn, Math.min(Number(ms) || 0, 5), ...a);
const MOD = (n) => path.join(__dirname, '..', 'modules', n);
const falso = (arq, exports) => { const f = require.resolve(arq); require.cache[f] = { id: f, filename: f, loaded: true, exports }; };

/* ---- Bling falso: o topo (numeroLoja=, ignorado pela API) devolve 10 pedidos de outros canais; a janela de datas
   devolve as paginas de `bl.paginas`; o detalhe do pedido nao tem NF (o cron para em sem_nf_bling — basta pra provar
   que ACHOU). `bl.falhaPagina` faz a pagina N responder 500 uma vez. */
const outro = (i) => ({ id: 900 + i, numeroLoja: 'ML-' + i });
const bl = { paginas: [], chamadas: [], falhaPagina: 0, semLista: false };
const resp = (status, corpo) => ({ ok: status < 300, status, headers: { get: () => '' }, json: async () => corpo });
falso('node-fetch', async (url) => {
  const u = new URL(String(url));
  bl.chamadas.push(u.pathname + u.search);
  if (/\/pedidos\/vendas\/\d+$/.test(u.pathname)) return resp(200, { data: { id: Number(u.pathname.split('/').pop()), notaFiscal: null } });
  if (u.pathname.endsWith('/pedidos/vendas') && u.searchParams.has('numeroLoja')) return resp(200, { data: Array.from({ length: 10 }, (_, i) => outro(i)) });
  if (u.pathname.endsWith('/pedidos/vendas') && u.searchParams.has('dataInicial')) {
    const n = Number(u.searchParams.get('pagina'));
    if (bl.falhaPagina === n) { bl.falhaPagina = 0; return resp(500, { error: { type: 'server' } }); }
    if (bl.semLista) return resp(200, { nada: 1 });
    return resp(200, { data: bl.paginas[n - 1] || [] });
  }
  return resp(404, { erro: 'rota nao simulada: ' + u.pathname });
});
falso(MOD('token-manager.js'), { getValidBlingToken: async () => 'tk', refreshBlingToken: async () => ({ access_token: 'tk' }) });

/* ---- Shopee e log falsos ---- */
const shp = { pendentes: [] };
falso(MOD('shopee-api.js'), {
  listarPedidosPendentesNf: async () => shp.pendentes.map((s) => ({ order_sn: s })),
  listarPedidosReadyToShip: async () => [],
  ehPedidoFull: async () => ({ full: false }),
});
const logs = [];
falso(MOD('supabase-log.js'), { jaSincronizado: async () => false, logSync: async (x) => { logs.push(x); } });
falso(MOD('lojas.js'), { lojasConfiguradas: () => [], getConfigLoja: () => ({ key: 'amb' }) });

const engine = require(MOD('sync-engine.js'));
const bling = require(MOD('bling-api.js'));
const loja = { key: 'amb' };
const cheia = (base) => Array.from({ length: 100 }, (_, i) => outro(base + i));
const janelas = () => bl.chamadas.filter((c) => /dataInicial=/.test(c));
const statusDe = (r, sn) => (r.detalhes.find((d) => d.order_sn === sn) || {}).status;

(async () => {
  // ── a janela de datas sai do order_sn (AAMMDD) ──────────────────────────────────────────────────────────
  {
    const agora = new Date('2026-12-11T01:00:00Z');   // 22:00 de 10/12 em SP
    const j = engine.janelaDosPedidos(['261210G0KGMYJE', '261209EW6VAGM4', '261211JBBKANRE'], agora);
    ok(j.dataInicial === '2026-12-07' && j.dataFinal === '2026-12-12', '⚠️ janela: do pedido mais antigo (09/12) - 2 dias ate amanha (' + j.dataInicial + '..' + j.dataFinal + ')');
    const lixo = engine.janelaDosPedidos(['XYZ', '', null, '269999AAAA'], agora);
    ok(lixo.dataInicial === '2026-12-01' && lixo.dataFinal === '2026-12-12', '  sem data legivel: os 8 dias da lista da Shopee + 2 (' + lixo.dataInicial + ')');
    const velho = engine.janelaDosPedidos(['250101AAAAAA', '261210G0KGMYJE'], agora);
    ok(velho.dataInicial === '2026-12-01', '  data mais velha que 8 dias nao abre janela de um ano (' + velho.dataInicial + ')');
    const futuro = engine.janelaDosPedidos(['271230AAAAAA'], agora);
    ok(futuro.dataInicial === '2026-12-01' && futuro.dataFinal === '2026-12-12', '  data no futuro e ignorada, nao vira janela invertida (' + futuro.dataInicial + ')');
  }

  // ── ⚠️ o caso real: os pedidos estao no Bling, fora do topo ─────────────────────────────────────────────
  {
    shp.pendentes = ['261210G0KGMYJE', '261209EW6VAGM4', '261210NAOTEM01'];
    bl.paginas = [cheia(0), cheia(100).slice(0, 60).concat([{ id: 7796, numeroLoja: '261209EW6VAGM4' }, { id: 7801, numeroLoja: ' 261210G0KGMYJE ' }, { id: 5, numeroLoja: '261210NAOTEM01X' }])];
    bl.chamadas.length = 0; logs.length = 0;
    const r = await engine.cicloLoja(loja);
    ok(statusDe(r, '261210G0KGMYJE') === 'sem_nf_bling' && statusDe(r, '261209EW6VAGM4') === 'sem_nf_bling',
      '⚠️ os pedidos fora do topo sao ACHADOS no Bling (seguem pra NF) (' + statusDe(r, '261210G0KGMYJE') + ', ' + statusDe(r, '261209EW6VAGM4') + ')');
    ok((r.detalhes.find((d) => d.order_sn === '261209EW6VAGM4') || {}).pedido_bling_id === 7796, '  com o pedido CERTO do Bling (7796)');
    ok(statusDe(r, '261210NAOTEM01') === 'pedido_bling_nao_encontrado', '⚠️ pedido que nao esta no Bling continua "nao encontrado" (numeroLoja parecido nao casa)');
    const js = janelas();
    ok(js.length === 2 && /pagina=1/.test(js[0]) && /pagina=2/.test(js[1]), '⚠️ cada pagina da janela e lida UMA vez no ciclo, nao uma vez por pedido (' + js.length + ')');
    ok(js.every((c) => /dataInicial=\d{4}-\d{2}-\d{2}&dataFinal=\d{4}-\d{2}-\d{2}&limite=100/.test(c)), '  janela com datas e 100 por pagina');
  }

  // ── achou cedo: nao pagina o resto (so a seguinte, A258) ──────────────────────────────────────────────────────────────────────
  {
    shp.pendentes = ['261210G0KGMYJE'];
    bl.paginas = [cheia(0).slice(0, 99).concat([{ id: 7801, numeroLoja: '261210G0KGMYJE' }]), cheia(100), cheia(200)];
    bl.chamadas.length = 0;
    const r = await engine.cicloLoja(loja);
    /* 17/12 (Codex A258): achou na 1a pagina → le so mais UMA (a copia duplicada do pedido costuma cair ao lado), nunca o resto */
    ok(statusDe(r, '261210G0KGMYJE') === 'sem_nf_bling' && janelas().length === 2, '  achou na 1a pagina: le so mais uma (a duplicada ao lado), nao as outras (' + janelas().length + ')');
  }

  // ── ⚠️ erro do Bling nao vira "nao encontrado" e a pagina nao e pulada ──────────────────────────────────
  {
    shp.pendentes = ['261210AAAAAAA1', '261210BBBBBBB2'];
    bl.paginas = [cheia(0), [{ id: 11, numeroLoja: '261210AAAAAAA1' }, { id: 12, numeroLoja: '261210BBBBBBB2' }]];
    bl.falhaPagina = 2; bl.chamadas.length = 0; logs.length = 0;
    const r = await engine.cicloLoja(loja);
    ok(statusDe(r, '261210AAAAAAA1') === 'erro' && /janela/.test((r.detalhes[0] || {}).erro || ''), '⚠️ Bling com erro na janela: o pedido fica com "erro" (com a mensagem), nunca "nao encontrado" (' + statusDe(r, '261210AAAAAAA1') + ')');
    ok(logs.some((l) => l.order_sn === '261210AAAAAAA1' && l.status === 'erro'), '  e o erro vai pro log');
    ok(statusDe(r, '261210BBBBBBB2') === 'sem_nf_bling', '⚠️ o pedido seguinte rele a pagina que falhou e acha (' + statusDe(r, '261210BBBBBBB2') + ')');
    const p2 = janelas().filter((c) => /pagina=2/.test(c)).length;
    ok(p2 === 2, '  a pagina 2 foi pedida de novo, nao pulada (' + p2 + ')');
  }

  // ── resposta sem lista e erro, nao "acabou" ─────────────────────────────────────────────────────────────
  {
    bl.semLista = true;
    let msg = '';
    try { await bling.criarBuscaPorJanela(loja, { dataInicial: '2026-12-01', dataFinal: '2026-12-12' })('261210X'); } catch (e) { msg = e.message; }
    bl.semLista = false;
    ok(/resposta sem lista/.test(msg), '  Bling respondendo sem lista: erro, nao "nao encontrado" (' + (msg || 'nao lancou') + ')');
  }

  // ── teto de paginas ─────────────────────────────────────────────────────────────────────────────────────
  {
    bl.paginas = [cheia(0), cheia(100), cheia(200), [{ id: 1, numeroLoja: '261210LONGE01' }]];
    bl.chamadas.length = 0;
    const achar = bling.criarBuscaPorJanela(loja, { dataInicial: '2026-12-01', dataFinal: '2026-12-12', maxPaginas: 2 });
    const a = await achar('261210LONGE01');
    const b = await achar('261210OUTRO02');
    ok(a === null && b === null && janelas().length === 2, '  para no teto de paginas e nao recomeca no pedido seguinte (' + janelas().length + ')');
  }

  // ── a rota manual (sem a busca do ciclo) nao muda ───────────────────────────────────────────────────────
  {
    bl.chamadas.length = 0;
    const r = await engine.processarPedido(loja, '261210G0KGMYJE');
    ok(r.status === 'pedido_bling_nao_encontrado' && janelas().length === 0, '  processarPedido sem a busca do ciclo: so o topo, como antes');
  }

  console.log('');
  console.log(falhas === 0 ? '=== TODOS OS CASOS PASSARAM' : '=== ' + falhas + ' FALHA(S)');
  process.exit(falhas ? 1 : 0);
})().catch((e) => { console.log('FALHA (excecao):', e && e.stack); process.exit(1); });
