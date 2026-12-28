'use strict';
// O PEDIDO QUE SAIU DO TOPO DO BLING (10/12/2026, AMB): o cron procurava cada pedido so nos 10 mais RECENTES do Bling.
// Pedido que esperava a NF ficava pendente e, nos ciclos seguintes, ja tinha saido do topo — 11 pedidos em
// "pedido_bling_nao_encontrado" a cada 10 min das 18:40 a 01:00 (o 7796 = 261209EW6VAGM4 entre eles, e ele esta no
// Bling). Sem o pedido do Bling o cron nunca sobe a NF nem organiza o envio ("Enviar NF-e" / "Organizar Envio" parados).
// Roda o cicloLoja DE PRODUCAO (sync-engine + bling-api) com Bling falso (node-fetch trocado) e Shopee/log falsos.
const path = require('path');
/* (28/12, A262) o pedido com mais de 8 dias tem a janela dele: o relogio do teste fica em 10/12, que e a data dos numeros daqui */
const _D = Date, _DIF = _D.parse('2026-12-11T01:00:00Z') - _D.now();
global.Date = class extends _D { constructor(...a) { if (a.length) super(...a); else super(_D.now() + _DIF); } static now() { return _D.now() + _DIF; } };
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
const DIR = require('fs').mkdtempSync(path.join(require('os').tmpdir(), 'cron-topo-')); process.on('exit', () => { try { require('fs').rmSync(DIR, { recursive: true, force: true }); } catch (e) { /* segue */ } });
falso(MOD('lojas.js'), { DATA_DIR: DIR, lojasConfiguradas: () => [], getConfigLoja: () => ({ key: 'amb' }) });

const engine = require(MOD('sync-engine.js')), estado = require(MOD('estado-do-ciclo.js'));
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
    const cod = async (sn, o) => { try { const p = await achar(sn, o); return p && p.id; } catch (e) { return [e.codigo, e.continua_de]; } };
    const a = await cod('261210LONGE01'), b = await cod('261210OUTRO02');
    /* 28/12 (Codex A261): parou no teto = "ainda nao cheguei nele", com a pagina — e nao "nao existe" */
    ok(String(a) === 'busca_incompleta,2' && String(b) === 'busca_incompleta,2' && janelas().length === 2, '⚠️ A261: para no teto de paginas (sem recomecar no pedido seguinte) e diz de onde continuar (' + a + ' / ' + b + ', ' + janelas().length + ')');
  }

  // ── ⚠️ 28/12 (Codex A261): o ciclo seguinte continua de onde parou ─────────────────────────────────────
  {
    const alvo = '261210LONGE01', novo = '261211NOVO0001', nunca = '261210NUNCA001';
    bl.paginas = Array.from({ length: 20 }, (_, i) => cheia(i * 100)); bl.paginas[16][50] = { id: 1501, numeroLoja: alvo }; bl.paginas[1][3] = { id: 1600, numeroLoja: novo }; bl.paginas.push([]);
    const paginasLidas = () => janelas().map((c) => Number(/pagina=(\d+)/.exec(c)[1]));
    const rodar = async (sns) => { shp.pendentes = sns; bl.chamadas.length = 0; const r = await engine.cicloLoja(loja); estado.anotar(loja.key, r); return r; };
    let r = await rodar([alvo]);
    ok(statusDe(r, alvo) === 'busca_bling_incompleta' && Math.max(...paginasLidas()) === 15, '⚠️ A261: 1o ciclo para na 15a pagina e diz que nao chegou nele (' + statusDe(r, alvo) + ')');
    ok(estado.ler(loja.key).pendentes[alvo].continua_de === 15, '  a pagina fica guardada em disco');
    r = await rodar([alvo, novo]);
    ok(statusDe(r, alvo) === 'sem_nf_bling' && (r.detalhes.find((d) => d.order_sn === alvo) || {}).pedido_bling_id === 1501, '⚠️ A261: 2o ciclo continua dali e acha o da 17a pagina');
    ok(statusDe(r, novo) === 'sem_nf_bling' && String(paginasLidas()) === '1,2,3,15,16,17,18', '  relendo so a ultima, e o pedido novo procura do alto (' + paginasLidas() + ')');
    ok(estado.ler(loja.key).pendentes[alvo].continua_de === undefined, '  achado: a marca sai');
    /* o que nao existe: chega no fim em alguns ciclos, e ai sim "nao encontrado" */
    const vistas = []; for (let i = 0; i < 5; i++) { r = await rodar([nunca]); vistas.push(statusDe(r, nunca)); ok(paginasLidas().length <= 15, '  o teto por ciclo e o mesmo (' + paginasLidas().length + ')'); if (vistas[i] === 'pedido_bling_nao_encontrado') break; }
    ok(String(vistas) === 'busca_bling_incompleta,pedido_bling_nao_encontrado', '⚠️ so com a lista lida ate o fim diz que nao esta no Bling (' + vistas + ')');
    r = await rodar([nunca]); ok(paginasLidas()[0] === 1, '  e depois recomeca do alto');
    /* quem continuou ja sabe onde a lista acaba: o do alto ainda le o meio */
    { bl.paginas = [cheia(0), cheia(100), [{ id: 77, numeroLoja: '261210MEIO001' }].concat(cheia(200).slice(1)), cheia(300), []];
      const achar = bling.criarBuscaPorJanela(loja, { dataInicial: '2026-12-01', dataFinal: '2026-12-12', continuando: true });
      ok((await achar(nunca, { de: 4 })) === null && ((await achar('261210MEIO001')) || {}).id === 77, '  saber o fim da lista nao dispensa ler o meio');
      bl.paginas = Array.from({ length: 20 }, (_, i) => cheia(i * 100)); bl.paginas.push([]); }
    /* alguem continuando: quem comeca do alto fica com metade do teto */
    r = await rodar([nunca, '261210NUNCA002']); const l = paginasLidas(); ok(l.length <= 15 && l.includes(1) && l.includes(15), '  os dois andam no mesmo teto (' + l + ')');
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
